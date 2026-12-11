import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { gameConfigSchema, playerScope, publicShopConfig } from '@ark-control/common';
import type { AgentInstance, ArkShopMysqlConnection, Json } from '@ark-control/common';
import { prepareArkShopGroup } from './arkshop-group';
import {
  groupWalletConnection,
  readGroupWalletProfile,
  removeMapWithWallets,
  walletSignatureForMap,
} from './arkshop-ledgers';
import { readArkShopBalance, readArkShopWallet, settleArkShopCoins } from './arkshop-coins';
import { pluginDirectory, publishShop, readShop } from './shop';
import { recycleSharedInstance } from '@/runtime/cleanup';

const steam = '76561198000000001';
const hostId = 'test-host';
async function fixture(run: (env: Awaited<ReturnType<typeof environment>>) => Promise<void>) {
  const env = await environment();
  const name = relative(await realpath(tmpdir()), await realpath(env.root));
  if (isAbsolute(name) || !/^ark-group-[A-Za-z0-9]+$/.test(name))
    throw new Error('Unexpected test path');
  try {
    await run(env);
  } finally {
    await rm(env.root, { recursive: true, force: true });
  }
}
async function environment() {
  const root = await mkdtemp(join(tmpdir(), 'ark-group-'));
  const maps = ['Original', 'Second'].map((name, index) => ({
    id: randomUUID(),
    hostId,
    clusterId: 'shared',
    name,
    pid: null,
    status: 'stopped',
    config: gameConfigSchema.parse({}),
    rconPassword: 'fixture',
    createdAt: new Date(index * 1000).toISOString(),
  })) as AgentInstance[];
  const members = maps.map(({ id, hostId, name, pid, status }) => ({
    id,
    hostId,
    name,
    pid,
    status,
  }));
  for (const map of maps) {
    map.arkShopGroup = { members };
    const directory = pluginDirectory(root, map.id, 'ArkShop');
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        Mysql: { UseMysql: false },
        General: { DefaultKit: 'local-kit' },
        ShopItems: {},
        Kits: {},
        SellItems: {},
      }),
    );
  }
  const file = (map: AgentInstance) =>
    join(pluginDirectory(root, map.id, 'ArkShop'), 'config.json');
  const config = async (map: AgentInstance) =>
    JSON.parse(await readFile(file(map), 'utf8')) as Record<string, Json>;
  const seed = (map: AgentInstance, points: number) => {
    const db = new DatabaseSync(join(pluginDirectory(root, map.id, 'ArkShop'), 'ArkShop.db'));
    try {
      db.exec(
        "CREATE TABLE Players (Id INTEGER PRIMARY KEY AUTOINCREMENT, SteamId INTEGER, Points INTEGER, Kits TEXT DEFAULT '{}', TotalSpent INTEGER DEFAULT 0)",
      );
      db.prepare('INSERT INTO Players (SteamId, Points) VALUES (?,?)').run(BigInt(steam), points);
    } finally {
      db.close();
    }
  };
  const prepare = (
    map: AgentInstance,
    isRunning: (id: string) => Promise<boolean> = async () => false,
  ) => prepareArkShopGroup(root, hostId, map, isRunning, () => {});
  const wallet = (map: AgentInstance) =>
    readArkShopWallet(root, hostId, { instanceId: map.id, payload: {} });
  return { root, maps, seed, config, file, prepare, wallet };
}

it('uses one SQLite file for two new maps, including concurrent starts', async () => {
  await fixture(async ({ maps, prepare, wallet }) => {
    await Promise.all(maps.map((map) => prepare(map)));
    const a = await wallet(maps[0]!);
    const b = await wallet(maps[1]!);
    expect(a).toHaveProperty('path');
    expect(b).toMatchObject({ path: 'path' in a ? a.path : null });
    if (!('path' in a)) throw new Error('Expected SQLite');
    const db = new DatabaseSync(a.path);
    try {
      db.prepare('INSERT INTO Players (SteamId, Points) VALUES (?,?)').run(BigInt(steam), 500);
    } finally {
      db.close();
    }
    expect(await readArkShopBalance(b, steam)).toBe(500);
  });
});

it('keeps existing balances and connection settings through shop publish, source deletion and the next map', async () => {
  await fixture(async ({ root, maps, seed, config, prepare, wallet }) => {
    const [original, second] = maps as [AgentInstance, AgentInstance];
    seed(original, 90000);
    await prepare(second);
    await prepare(original);
    const a = await wallet(original);
    const b = await wallet(second);
    expect(a).toHaveProperty('path');
    expect(b).toMatchObject({ path: 'path' in a ? a.path : null });
    expect(await readArkShopBalance(b, steam)).toBe(90000);

    const read = await readShop(root, second.id, hostId);
    expect(read.config.General).not.toHaveProperty('DbPathOverride');
    await publishShop(
      root,
      second.id,
      randomUUID(),
      {
        ...read.config,
        General: { DefaultKit: 'next-kit', DbPathOverride: 'another.db' },
      },
      read.shopHash,
      hostId,
    );
    expect((await config(second)).General).toMatchObject({
      DefaultKit: 'next-kit',
      DbPathOverride: ((await config(original)).General as Record<string, Json>).DbPathOverride,
    });
    const profile = await readGroupWalletProfile(root, hostId, playerScope(second));
    expect(profile).toBeTruthy();
    expect(await walletSignatureForMap(root, hostId, second)).toBe(
      profile!.wallet.descriptor.signature,
    );
    const connection = await groupWalletConnection(
      root,
      hostId,
      playerScope(second),
      profile!.wallet.descriptor.signature,
    );
    await settleArkShopCoins(connection.wallet, randomUUID(), steam, {
      kind: 'adjust',
      amount: 10000,
    });
    expect(await readArkShopBalance(await wallet(second), steam)).toBe(100000);
    await removeMapWithWallets(root, hostId, original.id, () =>
      recycleSharedInstance(root, original.id, randomUUID()),
    );
    // Reinstalling/resetting a map's plugin config still inherits the retained group database.
    await writeFile(
      join(pluginDirectory(root, second.id, 'ArkShop'), 'config.json'),
      '{"Mysql":{"UseMysql":false},"General":{}}',
    );
    await prepare(second);
    expect(await readArkShopBalance(await wallet(second), steam)).toBe(100000);
  });
});

it('waits for a legacy running source to stop before copying its SQLite ledger', async () => {
  await fixture(async ({ maps, seed, file, prepare }) => {
    const [source, target] = maps as [AgentInstance, AgentInstance];
    seed(source, 90000);
    const before = await readFile(file(target), 'utf8');
    await expect(prepare(target, async (id) => id === source.id)).rejects.toThrow(
      '首次共用时请先停止',
    );
    expect(await readFile(file(target), 'utf8')).toBe(before);
    await expect(prepare(target)).resolves.toBeUndefined();
  });
});

it('preserves an old per-map database while making the original group ledger authoritative', async () => {
  await fixture(async ({ maps, root, seed, prepare, wallet }) => {
    const [source, second] = maps as [AgentInstance, AgentInstance];
    seed(source, 90000);
    seed(second, 30000);
    await prepare(second);
    expect(await readArkShopBalance(await wallet(second), steam)).toBe(90000);
    const previous = new DatabaseSync(
      join(pluginDirectory(root, second.id, 'ArkShop'), 'ArkShop.db'),
      { readOnly: true },
    );
    try {
      expect(previous.prepare('SELECT Points FROM Players').get()).toEqual({ Points: 30000 });
    } finally {
      previous.close();
    }
  });
});

it('inherits the saved MySQL connection on another host without exposing it through the shop editor', async () => {
  await fixture(async ({ maps, prepare, config }) => {
    const second = maps[1]!;
    const mysql: ArkShopMysqlConnection = {
      UseMysql: true,
      MysqlHost: 'mysql.internal',
      MysqlPort: 3306,
      MysqlUser: 'group-user',
      MysqlPass: 'private-password',
      MysqlDB: 'arkshop',
      MysqlPlayersTable: 'SharedPlayers',
    };
    const signature = createHash('sha256')
      .update(
        JSON.stringify(['mysql', mysql.MysqlHost, 3306, mysql.MysqlDB, mysql.MysqlPlayersTable]),
      )
      .digest('hex');
    second.arkShopGroup = {
      members: second.arkShopGroup!.members,
      binding: { hostId: 'other-host', engine: 'mysql', signature },
      mysql,
    };
    await prepare(second);
    const saved = await config(second);
    expect(saved.Mysql).toEqual(mysql);
    expect(publicShopConfig(saved)).not.toHaveProperty('Mysql');
  });
});

it("refuses to open another host's SQLite ledger or reset a missing group ledger", async () => {
  await fixture(async ({ root, maps, seed, prepare }) => {
    const first = maps[0]!;
    first.arkShopGroup!.binding = {
      hostId: 'remote-host',
      engine: 'sqlite',
      signature: 'a'.repeat(64),
    };
    await expect(prepare(first)).rejects.toThrow('SQLite 账本只能在同一台游戏主机上共用');
    delete first.arkShopGroup!.binding;
    seed(first, 90000);
    await prepare(first);
    const profile = (await readGroupWalletProfile(root, hostId, playerScope(first)))!;
    if (!('path' in profile.wallet)) throw new Error('Expected SQLite');
    await rm(profile.wallet.path);
    await expect(prepare(maps[1]!)).rejects.toThrow('账本文件缺失');
  });
});
