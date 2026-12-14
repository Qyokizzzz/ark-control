import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentManagementTask, Json, PlayerPresence } from '@ark-control/common';
import { AgentClient } from '@/client';
import { ManagementRuntime, parseCommerceLine, parsePlayerList } from './index';
import { activePermissionGroups, parsePlayerPermissions, parsePoints } from './arkshop-players';
import { ManagedFirewall } from './firewall';
import { databaseSignature, pluginDirectory, publishShop, readShop } from './shop';
import { readArkShopWallet } from './arkshop-coins';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    const name = relative(resolve(tmpdir()), resolve(root));
    if (isAbsolute(name) || name.includes('..') || !name.startsWith('ark-management-test-'))
      throw new Error('拒绝清理非测试目录');
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'ark-management-test-'));
  roots.push(root);
  const config = { root, apiUrl: 'http://127.0.0.1:3000', hostId: randomUUID(), token: 'test' };
  const task = {
    id: randomUUID(),
    kind: 'coins',
    steamId: '76561198000000001',
    payload: { amount: 50 },
    instance: { id: randomUUID(), rconPort: 27020, rconPassword: 'test' },
  } as unknown as AgentManagementTask;
  return { root, config, task };
}
describe('automatic player sampling', () => {
  it('refreshes ArkShopUI with the current wallet total, including zero, on a v2 map', async () => {
    const { root, config, task } = await fixture();
    const id = task.instance.id;
    const dir = pluginDirectory(root, id, 'ArkShop');
    const qq = pluginDirectory(root, id, 'ArkControlQqCommands');
    await mkdir(dir, { recursive: true });
    await mkdir(qq, { recursive: true });
    const path = join(root, 'ArkShop.db');
    await writeFile(
      join(dir, 'config.json'),
      JSON.stringify({ General: { DbPathOverride: path } }),
    );
    await writeFile(join(qq, 'PluginInfo.json'), JSON.stringify({ Version: 2 }));
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE Players (SteamId, Points)');
    db.prepare('INSERT INTO Players VALUES (?,0)').run(BigInt(task.steamId!));
    db.close();
    const wallet = await readArkShopWallet(root, config.hostId, { instanceId: id, payload: {} });
    task.kind = 'wallet-notify';
    task.instanceId = id;
    task.createdAt = new Date().toISOString();
    task.payload = { walletSignature: wallet.descriptor.signature, refresh: true };
    const send = vi.fn(async () => 'ARK_CONTROL_WALLET_REFRESH_V1 refreshed');
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await runtime.runTask(task)).status).toBe('succeeded');
    expect(send).toHaveBeenCalledExactlyOnceWith(
      task.instance,
      'ArkControl.RefreshWallet ' + task.steamId + ' 0',
      2500,
    );
  });
  async function sampling() {
    const { root, config, task } = await fixture();
    const instance = { ...task.instance, status: 'running' as const };
    const client = new AgentClient(config);
    const samples: PlayerPresence[] = [];
    vi.spyOn(client, 'request').mockImplementation(
      async <T>(path: string, data?: unknown): Promise<T> => {
        if (path === '/management/presence')
          samples.push(...(data as { samples: PlayerPresence[] }).samples);
        return (path === '/management/poll' ? [] : {}) as T;
      },
    );
    const send = vi.fn(async (_instance: unknown, command: string) =>
      command === 'ListPlayers' ? 'No Players Connected' : 'Player has 5 points',
    );
    const snapshot = async (id: string, value: unknown) => {
      const logs = join(root, 'instances', id, 'ShooterGame', 'Saved', 'Logs');
      await mkdir(logs, { recursive: true });
      await writeFile(
        join(logs, 'ArkControlPlayers.json'),
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    };
    const runtime = new ManagementRuntime(config, client, new Set(), send);
    return { root, config, instance, samples, send, snapshot, runtime };
  }

  it('uses fresh snapshots, reads exact SQLite IDs without repairs, and falls back only for missing accounts', async () => {
    const { root, config, instance, samples, send, snapshot, runtime } = await sampling();
    const ids = ['76561198000000001', '76561198000000002', '76561198000000003'];
    await snapshot(instance.id, {
      sampledAt: new Date().toISOString(),
      players: ids.map((steamId) => ({ steamId, name: 'Test', ip: '127.0.0.1', balance: 999 })),
    });
    const directory = pluginDirectory(root, instance.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    const path = join(root, 'ArkShop.db');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ General: { DbPathOverride: path } }),
    );
    const wallet = await readArkShopWallet(root, config.hostId, {
      instanceId: instance.id,
      payload: {},
    });
    const db = new DatabaseSync(path);
    try {
      db.exec('CREATE TABLE Players (SteamId, Points)');
      const insert = db.prepare('INSERT INTO Players VALUES (?, ?)');
      insert.run(BigInt(ids[0]!), 0);
      insert.run(ids[0]!, 700);
      insert.run(ids[1]!, '246.50');
      await runtime.cycle([instance]);
      expect(samples[0]).toMatchObject({
        source: 'bridge',
        walletSignature: wallet.descriptor.signature,
      });
      expect(samples[0]?.players.map((player) => player.balance)).toEqual([0, 246, 5]);
      expect(send).toHaveBeenCalledExactlyOnceWith(instance, 'GetPlayerPoints ' + ids[2], 2000);
      expect(db.prepare('SELECT COUNT(*) AS n FROM Players').get()).toEqual({ n: 3 });
      expect(db.prepare('SELECT name FROM sqlite_master').all()).toEqual([{ name: 'Players' }]);
    } finally {
      db.close();
    }
  });

  it('reuses the command plugin scan without the tribe bridge and rejects expired scans', async () => {
    const { root, instance, samples, send, snapshot, runtime } = await sampling();
    const maps = [instance, { ...instance, id: randomUUID() }, { ...instance, id: randomUUID() }];
    const player = { steamId: '76561198000000001', name: '角色', tribeId: '12', tribeName: '海岸' };
    for (const [index, map] of maps.entries()) {
      const dir = join(root, 'instances', map.id, 'ShooterGame', 'Saved', 'ArkControlQqCommands');
      await mkdir(dir, { recursive: true });
      const sampledAt = new Date(Date.now() - (index === 1 ? 16000 : 0)).toISOString();
      await writeFile(join(dir, 'players.json'), JSON.stringify({ sampledAt, players: [player] }));
    }
    await snapshot(maps[2]!.id, {
      sampledAt: new Date().toISOString(),
      players: [{ ...player, ip: '127.0.0.1' }],
    });
    await runtime.cycle(maps);
    expect(samples[0]?.players[0]).toMatchObject(player);
    expect(samples[1]?.source).toBe('rcon');
    expect(samples[2]?.players[0]).toHaveProperty('ip', '127.0.0.1');
    expect(send.mock.calls.filter(([, command]) => command === 'ListPlayers')).toEqual([
      [maps[1], 'ListPlayers'],
    ]);
  });

  it('rejects invalid, stale, future and previous-process snapshots and accepts fresh empty lists', async () => {
    const { instance, samples, send, snapshot, runtime } = await sampling();
    const at = (age: number) => new Date(Date.now() - age).toISOString();
    const values = [
      '{',
      { sampledAt: at(0), players: [{ name: 'bad ID', steamId: '1' }] },
      { sampledAt: at(60000), players: [] },
      { sampledAt: at(-60000), players: [] },
      { sampledAt: at(15000), players: [] },
      { sampledAt: at(0), players: [], walletSignature: 'fake' },
    ];
    const maps = values.map(() => ({ ...instance, id: randomUUID(), startedAt: at(10000) }));
    await Promise.all(values.map((value, index) => snapshot(maps[index]!.id, value)));
    await runtime.cycle(maps);
    expect(send).toHaveBeenCalledTimes(5);
    expect(samples.map(({ source }) => source)).toEqual([
      'rcon',
      'rcon',
      'rcon',
      'rcon',
      'rcon',
      'bridge',
    ]);
    expect(samples[5]).not.toHaveProperty('walletSignature');
  });

  it('defers only automatic RCON balance reads on a busy instance and expires old pressure readings', async () => {
    const { instance, samples, send, snapshot, runtime } = await sampling();
    const now = Date.now();
    const maps = [1, 2, 3, 4].map((pid) => ({ ...instance, pid, id: randomUUID() }));
    const players = [{ steamId: '76561198000000001', name: 'Player' }];
    for (const map of maps)
      await snapshot(map.id, { sampledAt: new Date(now).toISOString(), players });
    runtime.observePerformance(
      maps.slice(0, 3).map((map, index) => ({
        id: map.id,
        pid: index === 1 ? 42 : map.pid,
        performance: [
          {
            version: 1,
            pid: index === 1 ? 42 : map.pid,
            sampledAtMs: now - (index === 2 ? 12000 : 0),
            windowMs: 5000,
            frames: 100,
            fps: 20,
            avgMs: 50,
            p95Ms: 60,
            p99Ms: 70,
            maxMs: 80,
            threadCpuPercent: 50,
            processCpuPercent: 150,
            slowFrames: 0,
            turretWork: { totalMs: 550, peakMs: 25, busyFrames: 5, pausedScans: 4 },
          },
        ],
      })),
    );
    await runtime.cycle(maps);
    expect(samples).toHaveLength(4);
    expect(samples[0]?.players).toEqual(players);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.map(([map]) => map)).toEqual(maps.slice(1));
  });

  it('skips mismatched group bindings and bounds unique fallback requests per round', async () => {
    const { root, config, instance, samples, send, snapshot, runtime } = await sampling();
    const directory = pluginDirectory(root, instance.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'config.json'), '{"Mysql":{"UseMysql":false}}');
    const other = { ...instance, id: randomUUID() };
    instance.arkShopGroup = {
      members: [],
      binding: { hostId: config.hostId, engine: 'sqlite', signature: 'a'.repeat(64) },
    };
    const players = Array.from({ length: 30 }, (_, index) => ({
      steamId: String(76561198000000001n + BigInt(index)),
      name: 'Test',
    }));
    const sampledAt = new Date().toISOString();
    await snapshot(instance.id, { sampledAt, players: [players[0]] });
    await snapshot(other.id, { sampledAt, players: [players[0], ...players] });
    await runtime.cycle([instance, other]);
    expect(samples[0]?.players[0]).not.toHaveProperty('balance');
    expect(send.mock.calls.every(([map]) => map === other)).toBe(true);
    const commands = send.mock.calls.map(([, command]) => command);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.length).toBeLessThanOrEqual(24);
    expect(new Set(commands).size).toBe(commands.length);
  });
});

describe('ArkShop management execution', () => {
  it('disconnects only the target SteamID and verifies the result via RCON', async () => {
    const { config, task } = await fixture();
    task.kind = 'logout';
    task.createdAt = new Date().toISOString();
    task.instance.status = 'running';
    task.instance.startedAt = task.createdAt;
    task.payload = { serverStartedAt: task.instance.startedAt };
    const send = vi.fn(async (_instance: unknown, command: string) =>
      command === 'ListPlayers'
        ? '0. Other Player, 76561198000000002'
        : 'Server received, But no response!!',
    );
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect(await runtime.runTask(task)).toMatchObject({
      status: 'succeeded',
      result: { disconnected: true },
    });
    expect(await runtime.runTask(task)).toMatchObject({ status: 'succeeded' });
    expect(send.mock.calls.map(([, command]) => command)).toEqual([
      `KickPlayer ${task.steamId}`,
      'ListPlayers',
    ]);
  });

  it('leaves late logout tasks and restarted maps untouched', async () => {
    const { config, task } = await fixture();
    task.kind = 'logout';
    task.createdAt = new Date(Date.now() - 120000).toISOString();
    task.instance.status = 'running';
    task.instance.startedAt = task.createdAt;
    task.payload = { serverStartedAt: task.instance.startedAt };
    const send = vi.fn(async () => '');
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect(await runtime.runTask(task)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('过期'),
    });
    expect(
      await runtime.runTask({
        ...task,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        payload: { serverStartedAt: null },
      }),
    ).toMatchObject({ status: 'failed', error: expect.stringContaining('已重启') });
    expect(send).not.toHaveBeenCalled();
  });
  it('replays a persisted receipt after restart without replaying the game mutation', async () => {
    const { config, task } = await fixture();
    task.instanceId = task.instance.id;
    const client = new AgentClient(config);
    let polls = 0,
      receipts = 0,
      mutations = 0;
    vi.spyOn(client, 'request').mockImplementation(
      async <T>(path: string, data?: unknown): Promise<T> => {
        if (path === '/management/poll') return (polls++ === 0 ? [task] : []) as T;
        if ((data as { status?: string })?.status === 'succeeded') {
          receipts++;
          if (receipts === 1) throw new Error('receipt connection lost');
        }
        return {} as T;
      },
    );
    const send = async (_instance: unknown, command: string) => {
      if (command.startsWith('GetPlayerPoints')) return `Player has ${100 + 50 * mutations} points`;
      mutations++;
      return 'Successfully set points';
    };
    await expect(new ManagementRuntime(config, client, new Set(), send).cycle([])).rejects.toThrow(
      'receipt connection lost',
    );
    await new ManagementRuntime(config, client, new Set(), send).cycle([]);
    expect(mutations).toBe(1);
    expect(receipts).toBe(2);
  });
  it('journals non-idempotent mutations and returns the saved outcome without sending twice', async () => {
    const { config, task } = await fixture();
    let balance = 100;
    const commands: string[] = [];
    const runtime = new ManagementRuntime(
      config,
      new AgentClient(config),
      new Set(),
      async (_instance, command) => {
        commands.push(command);
        if (command.startsWith('GetPlayerPoints'))
          return `Player has ${balance} points\nServer received, But no response!!`;
        balance += 50;
        return 'Successfully set points\nServer received, But no response!!';
      },
    );
    const first = await runtime.runTask(task);
    const second = await runtime.runTask(task);
    expect(first).toEqual(second);
    expect(first.status).toBe('succeeded');
    expect(first.result.balance).toBe(150);
    expect(commands.filter((command) => command.startsWith('ChangePoints'))).toHaveLength(1);
  });
  it.each([false, true])(
    'credits live ArkShop check-in rewards with StackRewards=%s',
    async (stack) => {
      const { config, root, task } = await fixture();
      const directory = pluginDirectory(root, task.instance.id, 'ArkShop');
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'config.json'),
        JSON.stringify({
          General: {
            TimedPointsReward: {
              StackRewards: stack,
              Groups: {
                Default: { Amount: 5 },
                vip1: { Amount: 10 },
                vip3: { Amount: 30 },
                svip: { Amount: 50 },
              },
            },
          },
        }),
      );
      task.payload = { shopRewardMultiplier: 2.5 };
      let balance = 100;
      const send = vi.fn(async (_instance: unknown, command: string) => {
        if (command.startsWith('Permissions.PlayerGroups'))
          return 'Default, vip1\nvip3 - Ends in 1 Hr\nsvip - Activates in 1 Hr';
        if (command.startsWith('GetPlayerPoints')) return `Player has ${balance} points`;
        balance += Number(command.split(' ').at(-1));
        return 'Successfully set points';
      });
      const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
      const receipt = await runtime.runTask(task);
      expect(receipt.status).toBe('succeeded');
      expect(receipt.result).toMatchObject({
        shopRewardPoints: stack ? 45 : 30,
        amount: stack ? 112 : 75,
        balance: stack ? 212 : 175,
      });
      expect(await runtime.runTask(task)).toEqual(receipt);
      expect(
        send.mock.calls.filter(([, command]) => command.startsWith('ChangePoints')),
      ).toHaveLength(1);
    },
  );
  it('marks an unchanged balance after a successful reply as uncertain without replaying', async () => {
    const { config, task } = await fixture();
    const send = vi.fn(async (_instance: unknown, command: string) =>
      command.startsWith('GetPlayerPoints') ? 'Player has 100 points' : 'Successfully set points',
    );
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    const first = await runtime.runTask(task);
    expect(first.status).toBe('uncertain');
    expect(first.result).toMatchObject({ before: 100, amount: 50, balance: 100 });
    expect(await runtime.runTask(task)).toEqual(first);
    expect(
      send.mock.calls.filter(([, command]) => command.startsWith('ChangePoints')),
    ).toHaveLength(1);
  });
  it('never retries a mutation after a timeout, including after an agent restart', async () => {
    const { config, task } = await fixture();
    let sends = 0;
    const send = async (_instance: unknown, command: string) => {
      if (command.startsWith('GetPlayerPoints')) return 'Player has 100 points';
      sends++;
      throw new Error('RCON response timeout');
    };
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await runtime.runTask(task)).status).toBe('uncertain');
    const restarted = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await restarted.runTask(task)).status).toBe('uncertain');
    expect(sends).toBe(1);
  });
  it.each([
    { before: 9_999, multiplier: null, error: '金币余额不足' },
    { before: 2_147_483_647, multiplier: 2, error: '结算后的金币余额超出范围' },
  ])('rejects invalid doubling balances before changing points ($before)', async (scenario) => {
    const { config, task } = await fixture();
    task.payload = {
      coinActivity: { kind: 'double', stake: 10_000, multiplier: scenario.multiplier },
    };
    const send = vi.fn(async () => `Player has ${scenario.before} points`);
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect(await runtime.runTask(task)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining(scenario.error),
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(task.instance, `GetPlayerPoints ${task.steamId}`);
  });
  it('keeps a doubling that disagrees with the readback uncertain, without sending it twice', async () => {
    const { config, task } = await fixture();
    task.payload = { coinActivity: { kind: 'double', stake: 10_000, multiplier: null } };
    let balance = 87_111_992;
    const send = vi.fn(async (_instance: unknown, command: string) => {
      if (command.startsWith('GetPlayerPoints')) return `Player has ${balance} points`;
      balance -= 9_999;
      return 'Successfully set points';
    });
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    const first = await runtime.runTask(task);
    expect(first).toMatchObject({
      status: 'uncertain',
      result: { before: 87_111_992, amount: -10_000, balance: 87_101_993 },
    });
    expect(await runtime.runTask(task)).toEqual(first);
    expect(
      send.mock.calls.filter(([, command]) => command.startsWith('ChangePoints')),
    ).toHaveLength(1);
  });
  it('keeps a zero balance when the separate Permissions read fails', async () => {
    const { config, task } = await fixture();
    task.kind = 'sync';
    const runtime = new ManagementRuntime(
      config,
      new AgentClient(config),
      new Set(),
      async (_, command) =>
        command.startsWith('GetPlayerPoints')
          ? 'Player has 0 points'
          : 'Server received, But no response!!',
    );
    await expect(runtime.runTask(task)).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Permissions'),
      result: { balance: 0 },
    });
  });
  it('samples online ArkShop balances without inventing a value on a failed read', async () => {
    const { config, task } = await fixture();
    const instance = { ...task.instance, status: 'running' as const };
    const independent = { ...instance, id: randomUUID(), shopMode: 'independent' as const };
    const client = new AgentClient(config);
    let samples: PlayerPresence[] = [];
    vi.spyOn(client, 'request').mockImplementation(
      async <T>(path: string, data?: unknown): Promise<T> => {
        if (path === '/management/presence')
          samples = (data as { samples: PlayerPresence[] }).samples;
        return (path === '/management/poll' ? [] : {}) as T;
      },
    );
    const send = vi.fn(async (_instance: unknown, command: string) => {
      if (command === 'ListPlayers')
        return '0. Online, 76561198000000001\n1. No balance, 76561198000000002';
      return command.endsWith('001') ? 'Player has 0 points' : "Couldn't get points amount";
    });
    await new ManagementRuntime(config, client, new Set(), send).cycle([instance, independent]);
    expect(samples.find(({ instanceId }) => instanceId === instance.id)?.players).toEqual([
      { steamId: '76561198000000001', name: 'Online', balance: 0 },
      { steamId: '76561198000000002', name: 'No balance' },
    ]);
    expect(
      samples.find(({ instanceId }) => instanceId === independent.id)?.players[0],
    ).not.toHaveProperty('balance');
  });
  it.each(['rcon', 'sqlite', 'missing'])(
    'creates a configured VIP group and requires an active readback (%s)',
    async (source) => {
      const confirmed = source !== 'missing';
      const { config, task, root } = await fixture();
      task.kind = 'vip-grant';
      task.payload = { group: 'Viking', hours: 24 };
      if (source === 'sqlite') {
        const dir = pluginDirectory(root, task.instance.id, 'Permissions');
        await mkdir(dir, { recursive: true });
        const path = join(root, 'permissions.db');
        await writeFile(
          join(dir, 'config.json'),
          JSON.stringify({ UseMysql: false, DbPathOverride: path }),
        );
        const db = new DatabaseSync(path);
        try {
          db.exec('CREATE TABLE Players (SteamId INTEGER, [Groups] TEXT, TimedGroups TEXT)');
          const now = Math.floor(Date.now() / 1000);
          db.prepare('INSERT INTO Players VALUES (?, ?, ?)').run(
            BigInt(task.steamId!),
            'Default,',
            now + ';' + (now + 86400) + ';Viking,',
          );
        } finally {
          db.close();
        }
      }
      const send = vi.fn(async (_instance: unknown, command: string) => {
        if (command === 'Permissions.AddGroup Viking') return 'Successfully added group';
        if (command === `Permissions.AddTimed ${task.steamId} Viking 24 0`)
          return 'Successfully added player to timed group.Server received, But no response!!';
        if (command === `Permissions.PlayerGroups ${task.steamId}`)
          return confirmed
            ? 'Default\nViking - Ends in 23 Hrs, 59 Mins\nTribe Permissions: Others'
            : 'Default\nTribe Permissions: Viking';
        throw new Error(`unexpected ${command}`);
      });
      const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
      const receipt = await runtime.runTask(task);
      expect(receipt.status).toBe(confirmed ? 'succeeded' : 'uncertain');
      expect(receipt.result.groups).toEqual(confirmed ? ['Default', 'Viking'] : ['Default']);
      expect(receipt.result.groupCreated).toBe(true);
      expect(await runtime.runTask(task)).toEqual(receipt);
      expect(send.mock.calls.map(([, command]) => command)).toEqual([
        'Permissions.AddGroup Viking',
        `Permissions.AddTimed ${task.steamId} Viking 24 0`,
        ...(source === 'sqlite' ? [] : [`Permissions.PlayerGroups ${task.steamId}`]),
      ]);
    },
  );
  it('publishes the hotkey and shop together before reloading a running map', async () => {
    const { config, task, root } = await fixture();
    const arkShopDir = pluginDirectory(root, task.instance.id, 'ArkShop');
    const uiDir = pluginDirectory(root, task.instance.id, 'ArkShopUI');
    const shopPath = join(arkShopDir, 'config.json');
    const uiPath = join(uiDir, 'config.json');
    const original = JSON.stringify({ ShopName: 'Fixture Shop', UiKey: 'F2', HideBuffIcon: true });

    await mkdir(arkShopDir, { recursive: true });
    await mkdir(uiDir, { recursive: true });
    await writeFile(shopPath, JSON.stringify({ General: {}, ShopItems: {} }));
    await writeFile(join(uiDir, 'ArkShopUI.dll'), 'fixture');
    await writeFile(uiPath, original);
    const current = await readShop(root, task.instance.id);
    expect(current.shopUi).toMatchObject({ installed: true, key: 'F2' });

    task.kind = 'shop-publish';
    task.instance.status = 'running';
    const nextShop = { General: { ItemsPerPage: 25 }, ShopItems: {} };
    task.payload = {
      config: nextShop,
      expectedHash: current.shopHash,
      uiKey: 'F12',
      expectedUiHash: current.shopUi.hash,
    };
    const send = vi.fn(async (_instance: unknown, command: string) => {
      expect(command).toBe('ArkShop.Reload');
      expect(JSON.parse(await readFile(shopPath, 'utf8'))).toEqual(nextShop);
      expect(JSON.parse(await readFile(uiPath, 'utf8'))).toEqual({
        ShopName: 'Fixture Shop',
        UiKey: 'F12',
        HideBuffIcon: true,
      });
      return 'Successfully reloaded config';
    });

    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    const result = await runtime.runTask(task);
    expect(result.status).toBe('succeeded');
    expect(result.result.shopUi).toMatchObject({ installed: true, key: 'F12' });
    expect(result.result.reloaded).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const backupPath = join(root, 'shop-backups', task.instance.id, task.id + '-ArkShopUI.json');
    expect(await readFile(backupPath, 'utf8')).toBe(original);
  });
  it('creates a hotkey config when the installed UI has no config file', async () => {
    const { task, root } = await fixture();
    const arkShopDir = pluginDirectory(root, task.instance.id, 'ArkShop');
    const uiDir = pluginDirectory(root, task.instance.id, 'ArkShopUI');
    await mkdir(arkShopDir, { recursive: true });
    await writeFile(join(arkShopDir, 'config.json'), '{}');
    expect((await readShop(root, task.instance.id)).shopUi.installed).toBe(false);
    await mkdir(uiDir, { recursive: true });
    await writeFile(join(uiDir, 'ArkShopUI.dll'), 'fixture');
    const current = await readShop(root, task.instance.id);
    expect(current.shopUi).toEqual({ installed: true, key: null, hash: null });
    const result = await publishShop(
      root,
      task.instance.id,
      task.id,
      {},
      current.shopHash,
      undefined,
      {
        key: 'F1',
        expectedHash: null,
      },
    );
    expect(result.shopUi.key).toBe('F1');
    expect(JSON.parse(await readFile(join(uiDir, 'config.json'), 'utf8'))).toEqual({ UiKey: 'F1' });
  });
  it('rejects a changed UI config before writing either file', async () => {
    const { config, task, root } = await fixture();
    const arkShopDir = pluginDirectory(root, task.instance.id, 'ArkShop');
    const uiDir = pluginDirectory(root, task.instance.id, 'ArkShopUI');
    const shopPath = join(arkShopDir, 'config.json');
    const uiPath = join(uiDir, 'config.json');
    await mkdir(arkShopDir, { recursive: true });
    await mkdir(uiDir, { recursive: true });
    await writeFile(shopPath, '{}');
    await writeFile(join(uiDir, 'ArkShopUI.dll'), 'fixture');
    await writeFile(uiPath, '{"UiKey":"F2"}');
    const current = await readShop(root, task.instance.id);
    await writeFile(uiPath, '{"UiKey":"F4"}');
    task.kind = 'shop-publish';
    task.payload = {
      config: { General: { ItemsPerPage: 25 } },
      expectedHash: current.shopHash,
      uiKey: 'F12',
      expectedUiHash: current.shopUi.hash,
    };
    const send = vi.fn(async () => 'Successfully reloaded config');
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await runtime.runTask(task)).status).toBe('failed');
    expect(await readFile(shopPath, 'utf8')).toBe('{}');
    expect(await readFile(uiPath, 'utf8')).toBe('{"UiKey":"F4"}');
    expect(send).not.toHaveBeenCalled();
  });
  it('treats a crash after the durable mutation checkpoint as uncertain', async () => {
    const { config, task, root } = await fixture();
    await mkdir(join(root, 'management-journal'));
    await writeFile(
      join(root, 'management-journal', `${task.id}.json`),
      JSON.stringify({ status: 'mutating' }),
    );
    let called = false;
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), async () => {
      called = true;
      return '';
    });
    expect((await runtime.runTask(task)).status).toBe('uncertain');
    expect(called).toBe(false);
  });
  it('rejects an unknown or missing balance before touching coins', async () => {
    const { config, task } = await fixture();
    const commands: string[] = [];
    const runtime = new ManagementRuntime(
      config,
      new AgentClient(config),
      new Set(),
      async (_instance, command) => {
        commands.push(command);
        return 'Unknown command';
      },
    );
    expect((await runtime.runTask(task)).status).toBe('failed');
    expect(commands).toHaveLength(1);
  });
  it('does not mistake a failed reload containing the word reload for success', async () => {
    const { config, task, root } = await fixture();
    const plugin = pluginDirectory(root, task.instance.id, 'ArkShop');
    await mkdir(plugin, { recursive: true });
    await writeFile(join(plugin, 'config.json'), JSON.stringify({ General: {}, ShopItems: {} }));
    const read = await readShop(root, task.instance.id);
    task.kind = 'shop-publish';
    task.instance.status = 'running';
    task.payload = { config: { General: {}, ShopItems: {} }, expectedHash: read.shopHash };
    const runtime = new ManagementRuntime(
      config,
      new AgentClient(config),
      new Set(),
      async () => "Couldn't reload config",
    );
    const result = await runtime.runTask(task);
    expect(result.status).toBe('failed');
    expect(result.result.filePublished).toBe(true);
  });
  it('parses exact ArkShop balance replies and validates player samples', () => {
    expect(parsePoints('Player has 126 points\n')).toBe(126);
    expect(() => parsePoints("Couldn't get points amount")).toThrow();
    expect(parsePlayerList('0. 中文玩家, 76561198000000001\n')[0]?.name).toBe('中文玩家');
    expect(() => parsePlayerList('Unknown command')).toThrow();
  });
  it('retains raw shop events without inventing a debit or fulfilment', () => {
    const event = parseCommerceLine(
      '[2026-11-05 12:00:00] [TheIsland] 玩家(76561198000000001) Bought kit: starter',
      'map',
      'file:offset',
    );
    expect(event?.kind).toBe('arkshop-log');
    expect(event?.detail.raw).toContain('starter');
    expect(event?.detail.amount).toBeUndefined();
    expect(parseCommerceLine('map started', 'map', 'other')).toBeNull();
  });
});
describe('shop publication boundaries', () => {
  it('keeps host credentials, backs up bytes and rejects a stale file hash', async () => {
    const { root, task } = await fixture();
    const directory = pluginDirectory(root, task.instance.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    const original = {
      Mysql: { UseMysql: true, MysqlHost: 'db.example.test', MysqlDB: 'ark', MysqlPass: 'private' },
      General: { Discord: { WebhookURL: 'private-webhook' } },
      ShopItems: { stone: { Price: 10, Type: 'item' } },
    };
    const path = join(directory, 'config.json');
    await writeFile(path, JSON.stringify(original));
    const info = await readShop(root, task.instance.id);
    expect(JSON.stringify(info)).not.toContain('private');
    const config = { ...info.config, ShopItems: { stone: { Price: 20, Type: 'item' } } } as Record<
      string,
      Json
    >;
    const published = await publishShop(root, task.instance.id, task.id, config, info.shopHash);
    const result = JSON.parse(await readFile(path, 'utf8'));
    expect(result.Mysql.MysqlPass).toBe('private');
    expect(result.General.Discord.WebhookURL).toBe('private-webhook');
    expect(result.ShopItems.stone.Price).toBe(20);
    expect(JSON.parse(await readFile(published.backupPath, 'utf8'))).toEqual(original);
    await expect(
      publishShop(root, task.instance.id, randomUUID(), config, info.shopHash),
    ).rejects.toThrow('已变化');
  });
  it('does not claim independent SQLite or per-host localhost databases are shared', () => {
    expect(databaseSignature({ UseMysql: false }, 'Permissions')).toBeNull();
    expect(
      databaseSignature({ UseMysql: true, MysqlHost: 'localhost', MysqlDB: 'ark' }, 'Permissions'),
    ).toBeNull();
    const first = databaseSignature(
      { UseMysql: true, MysqlHost: 'db.test', MysqlDB: 'ark', MysqlPass: 'a' },
      'Permissions',
    );
    expect(first).toBeTruthy();
    expect(first).toBe(
      databaseSignature({ Database: 'mysql', MysqlHost: 'db.test', MysqlDB: 'ark' }, 'Permissions'),
    );
    expect(
      databaseSignature(
        { Database: 'sqlite', UseMysql: true, MysqlHost: 'db.test', MysqlDB: 'ark' },
        'Permissions',
      ),
    ).toBeNull();
    expect(first).toBe(
      databaseSignature(
        { UseMysql: true, MysqlHost: 'db.test', MysqlDB: 'ark', MysqlPass: 'b' },
        'Permissions',
      ),
    );
    expect(first).not.toBe(
      databaseSignature({ UseMysql: true, MysqlHost: 'db.test', MysqlDB: 'other' }, 'Permissions'),
    );
  });
});

describe('owned Windows firewall rules', () => {
  it('rejects loopback and forwarding addresses before any OS command', async () => {
    const { root, task } = await fixture();
    let calls = 0;
    const rules = new ManagedFirewall(
      root,
      async () => {
        calls++;
      },
      'win32',
    );
    for (const ip of ['127.0.0.1', '10.126.126.1', '10.126.126.2', '0.0.0.0'])
      await expect(rules.apply(task, ip)).rejects.toThrow();
    expect(calls).toBe(0);
  });
  it('persists ownership and cleans only the deleted maps own rule', async () => {
    const { root, task } = await fixture();
    task.instanceId = task.instance.id;
    task.instance.gamePort = 7777;
    task.instance.queryPort = 27015;
    task.kind = 'ban';
    task.payload.banId = randomUUID();
    const calls: { file: string; args: string[] }[] = [];
    const rules = new ManagedFirewall(
      root,
      async (file, args) => {
        calls.push({ file, args });
      },
      'win32',
    );
    await rules.apply(task, '198.51.100.20');
    expect(calls[0]?.args).toContain('localport=7777,7778,27015');
    await rules.release(randomUUID());
    expect(calls).toHaveLength(1);
    await rules.release(task.instanceId);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.file).toBe('powershell.exe');
    const script = Buffer.from(calls[1]!.args.at(-1)!, 'base64').toString('utf16le');
    expect(script).toContain(task.instanceId);
    expect(script).toContain('-ceq');
  });
  it('retains an unknown OS result for later cleanup after a timeout', async () => {
    const { root, task } = await fixture();
    task.instanceId = task.instance.id;
    task.payload.banId = randomUUID();
    task.kind = 'ban';
    const rules = new ManagedFirewall(
      root,
      async () => {
        throw new Error('process timed out');
      },
      'win32',
    );
    await expect(rules.apply(task, '198.51.100.20')).rejects.toThrow();
    let cleaned = 0;
    await new ManagedFirewall(
      root,
      async () => {
        cleaned++;
      },
      'win32',
    ).release(task.instanceId);
    expect(cleaned).toBe(1);
  });
  it('does not retain a rule when Windows explicitly rejects its creation', async () => {
    const { root, task } = await fixture();
    task.instanceId = task.instance.id;
    task.payload.banId = randomUUID();
    task.kind = 'ban';
    const rules = new ManagedFirewall(
      root,
      async () => {
        throw Object.assign(new Error('access denied'), { code: 1 });
      },
      'win32',
    );
    await expect(rules.apply(task, '198.51.100.20')).rejects.toThrow();
    let cleaned = 0;
    await new ManagedFirewall(
      root,
      async () => {
        cleaned++;
      },
      'win32',
    ).release(task.instanceId);
    expect(cleaned).toBe(0);
  });
  it('reports unsupported Permissions replies instead of displaying a false successful sync', () => {
    expect(
      activePermissionGroups(parsePlayerPermissions('Groups: Default, 基础玩家, VIP')),
    ).toEqual(['Default', '基础玩家', 'VIP']);
    expect(
      activePermissionGroups(parsePlayerPermissions('Default\nVIP - Activates in 1 Hrs')),
    ).toEqual(['Default']);
    expect(() => parsePlayerPermissions('Server received')).toThrow('未返回');
    expect(() => parsePlayerPermissions('Unknown command')).toThrow('未返回');
  });
});

describe('configuration diagnostics and concurrent resource ownership', () => {
  it('does not expose credential fragments in malformed JSON errors', async () => {
    const { root, task } = await fixture();
    const directory = pluginDirectory(root, task.instance.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'config.json'),
      '{"MysqlPass":"private-credential-fragment",broken}',
    );
    await expect(readShop(root, task.instance.id)).rejects.toThrow('ArkShop 配置不是有效');
    try {
      await readShop(root, task.instance.id);
    } catch (error) {
      expect(String(error)).not.toContain('private-credential-fragment');
    }
  });
  it('serializes ownership changes from different maps using the same host root', async () => {
    const { root, task } = await fixture();
    task.instanceId = task.instance.id;
    task.payload.banId = randomUUID();
    task.kind = 'ban';
    const other = {
      ...task,
      id: randomUUID(),
      instanceId: randomUUID(),
      payload: { ...task.payload, banId: randomUUID() },
    };
    const executor = async () => {
      await new Promise((yes) => setTimeout(yes, 10));
    };
    await Promise.all([
      new ManagedFirewall(root, executor, 'win32').apply(task, '198.51.100.20'),
      new ManagedFirewall(root, executor, 'win32').apply(other, '198.51.100.21'),
    ]);
    const registry = JSON.parse(await readFile(join(root, 'managed-firewall.json'), 'utf8'));
    expect(registry[task.instanceId]).toHaveLength(1);
    expect(registry[other.instanceId]).toHaveLength(1);
  });
});

describe('partial shop import', () => {
  it('preserves private host settings even when an imported file omits General', async () => {
    const { root, task } = await fixture();
    const directory = pluginDirectory(root, task.instance.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    const path = join(directory, 'config.json');
    await writeFile(
      path,
      JSON.stringify({
        Mysql: { MysqlPass: 'private' },
        General: { Discord: { WebhookURL: 'private-webhook' } },
        ShopItems: {},
      }),
    );
    const current = await readShop(root, task.instance.id);
    await publishShop(root, task.instance.id, task.id, { ShopItems: {} }, current.shopHash);
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.General.Discord.WebhookURL).toBe('private-webhook');
    expect(written.Mysql.MysqlPass).toBe('private');
  });
});
