import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AgentManagementTask, CoinActivity } from '@ark-control/common';
import { settleArkShopCoins } from './arkshop-coins';
import { pluginDirectory } from './shop';

it('settles both ArkShop balances in one SQLite transaction and replays a saved result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ark-coins-'));
  const instanceId = randomUUID();
  const steamId = '76561198000000001';
  const target = '76561198000000002';
  const directory = pluginDirectory(root, instanceId, 'ArkShop');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'config.json'), '{"Mysql":{"UseMysql":false}}');
  const sqlite = new DatabaseSync(join(directory, 'ArkShop.db'));
  try {
    sqlite.exec('CREATE TABLE Players (SteamId INTEGER, Points INTEGER)');
    const insert = sqlite.prepare('INSERT INTO Players VALUES (?, ?)');
    insert.run(BigInt(steamId), 100);
    insert.run(BigInt(target), 1000);
    const task = { id: randomUUID(), instanceId, steamId, payload: {} } as AgentManagementTask;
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
    await expect(settle({ id: randomUUID() }, { ...activity, failureCoins: 200 })).rejects.toThrow(
      '余额不足以支付失败赔付',
    );
    expect(sqlite.prepare('SELECT Points FROM Players ORDER BY SteamId').all()).toEqual([
      { Points: 140 },
      { Points: 960 },
    ]);
  } finally {
    sqlite.close();
    await rm(root, { recursive: true, force: true });
  }
});
