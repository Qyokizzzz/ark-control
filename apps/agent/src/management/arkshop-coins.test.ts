import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { AgentManagementTask, ArkShopWallet, CoinActivity } from '@ark-control/common';
import { AgentClient } from '@/client';
import { recycleSharedInstance } from '@/runtime/cleanup';
import { settleArkShopCoinTransfer } from './arkshop-coins';
import { ManagementRuntime } from './index';
import { pluginDirectory } from './shop';
import { removeMapWithWallets } from './arkshop-ledgers';

const steamId = '76561198000000001';
const target = '76561198000000002';

async function withArkShop(
  table: string,
  run: (root: string, sqlite: DatabaseSync, task: AgentManagementTask) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'ark-coins-'));
  const resolved = await realpath(root);
  const name = relative(await realpath(tmpdir()), resolved);
  if (!name.startsWith('ark-coins-') || isAbsolute(name) || /[\\/]/.test(name))
    throw new Error('Refusing to remove a non-test directory');
  const instanceId = randomUUID();
  let sqlite: DatabaseSync | undefined;
  try {
    const directory = pluginDirectory(root, instanceId, 'ArkShop');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'config.json'), '{"Mysql":{"UseMysql":false}}');
    sqlite = new DatabaseSync(join(directory, 'ArkShop.db'));
    sqlite.exec(table);
    const task = { id: randomUUID(), instanceId, steamId, payload: {} } as AgentManagementTask;
    await run(root, sqlite, task);
  } finally {
    if (sqlite?.isOpen) sqlite.close();
    await rm(resolved, { recursive: true, force: true });
  }
}

it('settles both ArkShop balances in one SQLite transaction and replays a saved result', async () => {
  await withArkShop(
    'CREATE TABLE Players (SteamId INTEGER, Points INTEGER)',
    async (root, sqlite, task) => {
      const insert = sqlite.prepare('INSERT INTO Players VALUES (?, ?)');
      insert.run(BigInt(steamId), 100);
      insert.run(BigInt(target), 1000);
      const activity: CoinActivity = {
        kind: 'rob',
        target,
        targetName: '目标',
        percent: 5,
        failureCoins: 10,
        canFail: true,
      };
      const settle = (override?: Partial<AgentManagementTask>, rule = activity) =>
        settleArkShopCoinTransfer(root, 'host', { ...task, ...override }, rule);

      expect(await settle()).toMatchObject({ amount: 50, balance: 150, targetBalance: 950 });
      expect(await settle()).toMatchObject({ amount: 50, balance: 150, targetBalance: 950 });
      expect(await settle({ id: randomUUID() }, { ...activity, percent: null })).toMatchObject({
        amount: -10,
        balance: 140,
        targetBalance: 960,
      });
      await expect(
        settle({ id: randomUUID() }, { ...activity, failureCoins: 200 }),
      ).rejects.toThrow('余额不足以支付失败赔付');
      expect(sqlite.prepare('SELECT Points FROM Players ORDER BY SteamId').all()).toEqual([
        { Points: 140 },
        { Points: 960 },
      ]);
    },
  );
});

it('transfers between exact SteamIDs with text balances and rolls back if the recipient update fails', async () => {
  await withArkShop('CREATE TABLE Players (SteamId, points TEXT)', async (root, sqlite, task) => {
    const insert = sqlite.prepare('INSERT INTO Players VALUES (?, ?)');
    insert.run(steamId, '87111992.00');
    insert.run(BigInt(steamId), '87111992');
    insert.run(target, '50000');
    insert.run('76561198000000003', '60000');
    const activity = { kind: 'transfer', amount: 10000, target, targetName: '目标' } as const;

    expect(await settleArkShopCoinTransfer(root, 'host', task, activity)).toMatchObject({
      before: 87111992,
      amount: -10000,
      balance: 87101992,
      targetBalance: 60000,
    });
    expect(await settleArkShopCoinTransfer(root, 'host', task, activity)).toMatchObject({
      balance: 87101992,
    });
    sqlite.exec(`CREATE TRIGGER reject_credit BEFORE UPDATE ON Players
      WHEN OLD.SteamId = '${target}' BEGIN SELECT RAISE(ABORT, 'Credit failed'); END;`);
    await expect(
      settleArkShopCoinTransfer(root, 'host', { ...task, id: randomUUID() }, activity),
    ).rejects.toThrow('结算未完成');
    expect(
      sqlite.prepare('SELECT CAST(points AS INTEGER) AS balance FROM Players ORDER BY rowid').all(),
    ).toEqual([
      { balance: 87101992 },
      { balance: 87101992 },
      { balance: 60000 },
      { balance: 60000 },
    ]);
  });
});

it('compares a conflicting wallet with live RCON and leaves both balances untouched', async () => {
  await withArkShop(
    'CREATE TABLE Players (SteamId INTEGER, Points INTEGER)',
    async (root, sqlite, task) => {
      const insert = sqlite.prepare('INSERT INTO Players VALUES (?, ?)');
      insert.run(BigInt(steamId), 87111992);
      insert.run(BigInt(steamId), 70000);
      task.kind = 'coins';
      task.instance = { id: task.instanceId, name: '孤岛' } as AgentManagementTask['instance'];
      task.payload = {
        coinActivity: { kind: 'transfer', amount: 10_000, target, targetName: '目标' },
      };
      const config = { root, apiUrl: 'http://127.0.0.1:3000', hostId: 'host', token: 'test' };
      const send = vi.fn(async () => 'Player has 87111992 points');
      const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);

      expect(await runtime.runTask(task)).toMatchObject({
        status: 'failed',
        error: expect.stringContaining(
          '同一 SteamID 有多条余额不同的记录。当前地图 RCON 返回余额 87111992 金币。本次未扣款',
        ),
      });
      expect(send).toHaveBeenCalledExactlyOnceWith(
        task.instance,
        'GetPlayerPoints ' + steamId,
        2000,
      );
      expect(sqlite.prepare('SELECT Points FROM Players ORDER BY rowid').all()).toEqual([
        { Points: 87111992 },
        { Points: 70000 },
      ]);
    },
  );
});

it('distinguishes missing accounts from invalid balances', async () => {
  await withArkShop(
    'CREATE TABLE Players (SteamId TEXT, Points TEXT)',
    async (root, sqlite, task) => {
      const activity = { kind: 'transfer', amount: 10_000, target, targetName: '目标' } as const;
      await expect(settleArkShopCoinTransfer(root, 'host', task, activity)).rejects.toThrow(
        '未找到该 SteamID',
      );
      sqlite.prepare('INSERT INTO Players VALUES (?, ?)').run(steamId, 'not-points');
      await expect(settleArkShopCoinTransfer(root, 'host', task, activity)).rejects.toThrow(
        '余额格式无效',
      );
      expect(sqlite.prepare('SELECT Points FROM Players').get()).toEqual({ Points: 'not-points' });
    },
  );
});

it('binds a stopped map and settles adjustments and VIP check-in from its database', async () => {
  await withArkShop(
    'CREATE TABLE Players (SteamId TEXT, Points TEXT)',
    async (root, sqlite, task) => {
      sqlite.prepare('INSERT INTO Players VALUES (?, ?)').run(steamId, '87111992.50');
      sqlite.prepare('INSERT INTO Players VALUES (?, ?)').run(target, '50000');
      const directory = pluginDirectory(root, task.instanceId, 'ArkShop');
      await writeFile(
        join(directory, 'config.json'),
        JSON.stringify({
          Mysql: { UseMysql: false },
          General: {
            TimedPointsReward: { Groups: { Default: { Amount: 5 }, vip1: { Amount: 15 } } },
          },
        }),
      );
      const perms = pluginDirectory(root, task.instanceId, 'Permissions');
      await mkdir(perms, { recursive: true });
      await writeFile(join(perms, 'config.json'), '{"Database":"sqlite"}');
      const permissions = new DatabaseSync(join(perms, 'ArkDB.db'));
      try {
        permissions.exec('CREATE TABLE Players (SteamId INTEGER, "Groups" TEXT, TimedGroups TEXT)');
        permissions
          .prepare('INSERT INTO Players VALUES (?, ?, ?)')
          .run(
            BigInt(steamId),
            'Default,',
            '0;' + (Math.floor(Date.now() / 1000) + 120) + ';vip1,',
          );
      } finally {
        permissions.close();
      }
      const cfg = { root, apiUrl: 'http://127.0.0.1:3000', hostId: 'host', token: 'test' };
      const send = vi.fn(async () => {
        throw new Error('Unexpected RCON');
      });
      const runtime = new ManagementRuntime(
        cfg,
        new AgentClient(cfg),
        new Set([task.instanceId]),
        send,
      );
      task.instance = { id: task.instanceId, status: 'stopped' } as AgentManagementTask['instance'];
      const bind = await runtime.runTask({ ...task, kind: 'wallet-bind', steamId: null });
      expect(bind).toMatchObject({
        status: 'succeeded',
        result: { wallet: { database: 'ArkShop.db', table: 'Players', engine: 'sqlite' } },
      });
      expect(
        sqlite.prepare("SELECT name FROM sqlite_master WHERE name='ArkControlCoinReceipts'").get(),
      ).toBeUndefined();
      const walletSignature = (bind.result.wallet as ArkShopWallet).signature;
      const coins = (payload: AgentManagementTask['payload']) =>
        runtime.runTask({
          ...task,
          id: randomUUID(),
          kind: 'coins',
          payload: { walletSignature, ...payload },
        });
      expect(await coins({ amount: 10000 })).toMatchObject({
        status: 'succeeded',
        result: { before: 87111992, balance: 87121992 },
      });
      expect(
        await coins({ coinActivity: { kind: 'double', stake: 10000, multiplier: null } }),
      ).toMatchObject({
        status: 'succeeded',
        result: { amount: -10000, balance: 87111992 },
      });
      expect(await coins({ shopRewardMultiplier: 2 })).toMatchObject({
        status: 'succeeded',
        result: { amount: 30, balance: 87112022, shopRewardPoints: 15 },
      });
      expect(await coins({ walletSignature: 'd'.repeat(64), amount: 10000 })).toMatchObject({
        status: 'failed',
      });
      expect(sqlite.prepare('SELECT Points FROM Players ORDER BY SteamId').all()).toEqual([
        { Points: '87112022' },
        { Points: '50000' },
      ]);
      expect(send).not.toHaveBeenCalled();
    },
  );
});

it('keeps the same SQLite balance through removal of the map configuration and files', async () => {
  await withArkShop(
    'CREATE TABLE Players (SteamId INTEGER PRIMARY KEY, Points INTEGER)',
    async (root, sql, mapTask) => {
      const insert = sql.prepare('INSERT INTO Players VALUES (?, ?)');
      insert.setReadBigInts(true);
      insert.run(BigInt(steamId), 90_000);
      const config = { root, apiUrl: 'http://127.0.0.1:3000', hostId: 'host', token: 'test' };
      const rcon = vi.fn(async () => {
        throw new Error('Unexpected RCON');
      });
      const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), rcon);
      const base = {
        ...mapTask,
        instance: undefined,
        instanceId: '',
        scopeId: 'cluster:test',
        walletOnly: true as const,
      };
      const imported = await runtime.runTask({
        ...base,
        kind: 'wallet-bind',
        steamId: null,
        payload: { groupWallet: true, mapIds: [mapTask.instanceId] },
      });
      expect(imported).toMatchObject({ status: 'succeeded' });
      const signature = (imported.result.wallet as ArkShopWallet).signature;
      const adjust = (amount: number, id = randomUUID()) =>
        runtime.runTask({
          ...base,
          id,
          kind: 'coins',
          payload: { groupWallet: true, walletSignature: signature, amount },
        });
      const committed = randomUUID();
      expect(await adjust(200, committed)).toMatchObject({
        status: 'succeeded',
        result: { balance: 90_200 },
      });

      await expect(
        removeMapWithWallets(root, config.hostId, mapTask.instanceId, async () => {
          throw new Error('Map files are in use.');
        }),
      ).rejects.toThrow('Map files are in use.');
      expect(await adjust(100)).toMatchObject({ status: 'succeeded', result: { balance: 90_300 } });
      expect(sql.prepare('SELECT Points FROM Players').get()).toEqual({ Points: 90_300 });
      sql.close();
      await removeMapWithWallets(root, config.hostId, mapTask.instanceId, () =>
        recycleSharedInstance(root, mapTask.instanceId, randomUUID()),
      );

      expect(await adjust(200, committed)).toMatchObject({
        status: 'succeeded',
        result: { balance: 90_200 },
      });
      expect(await adjust(700)).toMatchObject({ status: 'succeeded', result: { balance: 91_000 } });
      expect(
        await runtime.runTask({
          ...base,
          id: randomUUID(),
          kind: 'sync',
          payload: { groupWallet: true, walletSignature: signature },
        }),
      ).toMatchObject({ status: 'succeeded', result: { balance: 91_000 } });
      expect(rcon).not.toHaveBeenCalled();
    },
  );
});

it.each<{ activity: CoinActivity; amount: number; message: string }>([
  {
    activity: { kind: 'double', stake: 10_000, multiplier: 2 },
    amount: 10_000,
    message: '翻倍成功（×2），净赚 10000 金币。',
  },
  {
    activity: { kind: 'double', stake: 10_000, multiplier: null },
    amount: -10_000,
    message: '翻倍失败，扣除 10000 金币。',
  },
  {
    activity: { kind: 'red-packet', amount: 800 },
    amount: 800,
    message: '抢到红包，获得 800 金币。',
  },
  {
    activity: { kind: 'lottery', cost: 150, reward: 30, prize: '30 金币' },
    amount: -120,
    message: '消耗 150 金币。抽中 30 金币。',
  },
  {
    activity: { kind: 'lottery', cost: 150, reward: 150, prize: '150 金币' },
    amount: 0,
    message: '消耗 150 金币。抽中 150 金币。',
  },
])('settles $message through the live ArkShop coin adjustment', async (scenario) => {
  await withArkShop(
    'CREATE TABLE Players (SteamId TEXT, Points TEXT)',
    async (root, sqlite, task) => {
      const rawBalance = '87111992.50';
      sqlite.prepare('INSERT INTO Players VALUES (?, ?)').run(steamId, rawBalance);
      const before = 87_111_992;
      let balance = before;
      task.kind = 'coins';
      task.instance = { id: task.instanceId, name: '孤岛' } as AgentManagementTask['instance'];
      task.payload = { coinActivity: scenario.activity };
      const config = { root, apiUrl: 'http://127.0.0.1:3000', hostId: 'host', token: 'test' };
      const read = `GetPlayerPoints ${steamId}`;
      const change = `ChangePoints ${steamId} ${scenario.amount}`;
      const send = vi.fn(async (_instance: unknown, command: string) => {
        if (command === read) return `Player has ${balance} points`;
        if (command !== change) throw new Error(`Unexpected RCON command: ${command}`);
        balance += scenario.amount;
        return 'Successfully set points';
      });
      const runtime = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
      const outcome = await runtime.runTask(task);
      expect(outcome).toMatchObject({
        status: 'succeeded',
        result: {
          before,
          balance: before + scenario.amount,
          amount: scenario.amount,
          message: scenario.message,
        },
      });
      const restarted = new ManagementRuntime(config, new AgentClient(config), new Set(), send);
      expect(await restarted.runTask(task)).toEqual(outcome);
      expect(send.mock.calls.map(([, command]) => command)).toEqual(
        scenario.amount ? [read, change, read] : [read],
      );
      expect(sqlite.prepare('SELECT Points FROM Players').get()).toEqual({ Points: rawBalance });
    },
  );
});
