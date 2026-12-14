import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pluginDirectory } from './shop';
import { readVipReadback } from './vip-readback';

const { execute, destroy } = vi.hoisted(() => ({ execute: vi.fn(), destroy: vi.fn() }));
vi.mock('mysql2/promise', () => ({
  createConnection: async () => ({
    execute,
    destroy,
    escapeId: (name: string) => '[' + name + ']',
  }),
}));

const steam = '76561198000000001';
const now = 1800000000;
const grant = '0;' + (now + 3600) + ';VIP,';
let root: string;
let config: string;
let db: DatabaseSync | undefined;

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
  root = await mkdtemp(join(tmpdir(), 'ark-vip-'));
  const directory = pluginDirectory(root, 'map', 'Permissions');
  await mkdir(directory, { recursive: true });
  config = join(directory, 'config.json');
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  db?.close();
  db = undefined;
  if (dirname(resolve(root)) !== resolve(tmpdir()) || !root.startsWith(join(tmpdir(), 'ark-vip-')))
    throw new Error('Unexpected test path');
  await rm(root, { recursive: true, force: true });
});

async function sqlite() {
  const path = join(root, 'permissions.db');
  await writeFile(config, JSON.stringify({ Database: 'sqlite', DbPathOverride: path }));
  db = new DatabaseSync(path);
  db.exec('CREATE TABLE Players (SteamId, [Groups] TEXT, TimedGroups TEXT)');
  return db;
}

const check = (add: boolean) => readVipReadback(root, 'map', steam, 'VIP', add, 1);

it('confirms exact SQLite IDs and preserves permanent, active and pending groups without writing', async () => {
  const db = await sqlite();
  const insert = db.prepare('INSERT INTO Players VALUES (?, ?, ?)');
  insert.run('76561198000000002', 'Default,', '');
  insert.run(BigInt(steam), 'Default,', grant + (now + 120) + ';' + (now + 240) + ';Other,');
  expect(await check(true)).toEqual(
    new Map([
      ['Default', null],
      ['VIP', { active: true, remainingSeconds: 3600 }],
      ['Other', { active: false, remainingSeconds: 120 }],
    ]),
  );
  expect(await check(false)).toBeNull();
  expect(db.prepare('SELECT name FROM sqlite_master').all()).toEqual([{ name: 'Players' }]);
  expect(db.prepare('SELECT COUNT(*) AS n FROM Players').get()).toEqual({ n: 2 });
});

it('requires one unambiguous row for revocation, including mixed SQLite ID types', async () => {
  const db = await sqlite();
  expect(await check(false)).toBeNull();
  const insert = db.prepare('INSERT INTO Players VALUES (?, ?, ?)');
  insert.run(steam, 'Default,', '');
  expect(await check(false)).toEqual(new Map([['Default', null]]));
  expect(await check(true)).toBeNull();
  insert.run(BigInt(steam), 'Default,', grant);
  expect(await check(false)).toBeNull();
  expect(await check(true)).toBeNull();
});

it('falls back for conflicting memberships, invalid times, unknown formats or unconfirmed grants', async () => {
  const db = await sqlite();
  const insert = db.prepare('INSERT INTO Players VALUES (?, ?, ?)');
  for (const [permanent, timed] of [
    ['Default,VIP,', ''],
    ['Default,', '0;wrong;VIP,'],
    ['Default,', grant + grant],
    ['Default,', grant + 'bad,'],
    ['Default,', grant.toLowerCase()],
    ['Default,', '0;' + (now + 60) + ';VIP,'],
    ['Default,', now + 5 + ';' + (now + 3605) + ';VIP,'],
    ['Default,', '0;' + (now - 1) + ';VIP,'],
    ['Default,', null],
    ['', ''],
  ] as const) {
    db.exec('DELETE FROM Players');
    insert.run(steam, permanent, timed);
    expect(await check(true)).toBeNull();
    expect(await check(false)).toBeNull();
  }
});

it('reads only the configured MySQL table using exact IDs and closes on errors', async () => {
  await writeFile(
    config,
    JSON.stringify({
      Database: 'mysql',
      MysqlHost: 'localhost',
      MysqlDB: 'game',
      MysqlUser: 'readonly',
      MysqlPlayersTable: 'PermissionUsers',
    }),
  );
  const row = { permanent: 'Default,', timed: grant };
  execute
    .mockResolvedValueOnce([[row]])
    .mockResolvedValueOnce([[row, row]])
    .mockRejectedValueOnce(new Error('timeout'));
  expect((await check(true))?.get('VIP')).toEqual({ active: true, remainingSeconds: 3600 });
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      sql: expect.stringMatching(
        /^SELECT .* FROM \[PermissionUsers\].*CAST\(SteamId AS BINARY\).* LIMIT 2$/,
      ),
    }),
    [steam, steam],
  );
  expect(await check(true)).toBeNull();
  expect(await check(false)).toBeNull();
  expect(destroy).toHaveBeenCalledTimes(3);
});

it('falls back for missing configuration and unsupported backends', async () => {
  expect(await check(false)).toBeNull();
  await writeFile(config, '{"Database":"other"}');
  expect(await check(false)).toBeNull();
  await writeFile(config, '{"Database":"sqlite","UseMysql":true}');
  expect(await check(false)).toBeNull();
  expect(execute).not.toHaveBeenCalled();
});
