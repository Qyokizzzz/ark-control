import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentManagementTask, PlayerPresence } from '@ark-control/common';
import { AgentClient } from '@/client';
import { ManagementRuntime } from './index';
import { ManagedFirewall } from './firewall';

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
  it('pushes a committed zero balance without querying a local database', async () => {
    const { task, config } = await fixture();
    task.kind = 'wallet-notify';
    task.createdAt = new Date().toISOString();
    task.payload = { version: 1, refresh: true, balance: 0 };
    const send = vi.fn(async () => 'ARKSHOP_PLATFORM_OK');
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await runtime.runTask(task)).status).toBe('succeeded');
    expect(send).toHaveBeenCalledWith(
      task.instance,
      'ArkShop.PlatformBalance ' + task.steamId + ' 0 1',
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
});
describe('ArkShop management execution', () => {
  it('warns and kicks on the second anomaly and bans only the SteamID on the third', async () => {
    const { config, task } = await fixture();
    task.createdAt = new Date().toISOString();
    task.instance.status = 'running';
    task.instance.startedAt = task.createdAt;
    task.payload = { serverStartedAt: task.createdAt, shopOrderId: randomUUID() };
    const send = vi.fn(async (_instance: unknown, command: string) =>
      command === 'ListPlayers' ? '0. Other Player, 76561198000000002' : 'Success',
    );
    const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
    expect((await runtime.runTask({ ...task, kind: 'logout' })).status).toBe('succeeded');
    for (const kind of ['ban', 'unban'] as const) {
      const result = await runtime.runTask({
        ...task,
        id: randomUUID(),
        kind,
        payload: { shopOrderId: randomUUID(), banId: randomUUID(), ips: [], devices: [] },
      });
      expect(result.status).toBe('succeeded');
    }
    expect(send.mock.calls.map(([, command]) => command)).toEqual([
      `ServerChatTo ${task.steamId} 检测到连续异常商城交易，请重新登录游戏。`,
      `KickPlayer ${task.steamId}`,
      'ListPlayers',
      `BanPlayer ${task.steamId}`,
      `KickPlayer ${task.steamId}`,
      `UnBanPlayer ${task.steamId}`,
    ]);
  });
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
});

describe('configuration diagnostics and concurrent resource ownership', () => {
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
