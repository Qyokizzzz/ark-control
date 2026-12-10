import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { AgentManagementTask, CoinActivity } from '@ark-control/common';
import { AgentClient } from '@/client';
import { settleArkShopCoins } from './arkshop-coins';
import { ManagementRuntime } from './index';
import { pluginDirectory } from './shop';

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
    sqlite?.close();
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
        settleArkShopCoins(root, 'host', { ...task, ...override }, rule);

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

it('settles exact text SteamIDs and equivalent text balances without touching a neighboring account', async () => {
  await withArkShop('CREATE TABLE Players (SteamId, points TEXT)', async (root, sqlite, task) => {
    const insert = sqlite.prepare('INSERT INTO Players VALUES (?, ?)');
    insert.run(steamId, '87111992.00');
    insert.run(BigInt(steamId), '87111992');
    insert.run(target, '50000');
    const activity = { kind: 'double', stake: 10000, multiplier: null } as const;

    expect(await settleArkShopCoins(root, 'host', task, activity)).toMatchObject({
      before: 87111992,
      amount: -10000,
      balance: 87101992,
    });
    expect(await settleArkShopCoins(root, 'host', task, activity)).toMatchObject({
      balance: 87101992,
    });
    expect(
      sqlite.prepare('SELECT CAST(points AS INTEGER) AS balance FROM Players ORDER BY rowid').all(),
    ).toEqual([{ balance: 87101992 }, { balance: 87101992 }, { balance: 50000 }]);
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
      task.payload = { coinActivity: { kind: 'double', stake: 10000, multiplier: null } };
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
      const activity = { kind: 'double', stake: 10000, multiplier: null } as const;
      await expect(settleArkShopCoins(root, 'host', task, activity)).rejects.toThrow(
        '未找到该 SteamID',
      );
      sqlite.prepare('INSERT INTO Players VALUES (?, ?)').run(steamId, '87111992.50');
      await expect(settleArkShopCoins(root, 'host', task, activity)).rejects.toThrow(
        '余额格式无效',
      );
      expect(sqlite.prepare('SELECT Points FROM Players').get()).toEqual({ Points: '87111992.50' });
    },
  );
});
