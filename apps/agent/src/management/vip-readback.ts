import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { createConnection } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { inside } from '@/files';
import type { parsePlayerPermissions } from './arkshop-players';
import { pluginDirectory } from './shop';

type Memberships = ReturnType<typeof parsePlayerPermissions>;
const mysqlConfig = z.object({
  MysqlHost: z.string().min(1),
  MysqlPort: z.number().int().min(1).max(65535).default(3306),
  MysqlDB: z.string().min(1),
  MysqlUser: z.string().min(1),
  MysqlPass: z.string().default(''),
  MysqlPlayersTable: z
    .string()
    .regex(/^[A-Za-z0-9_]{1,64}$/)
    .default('Players'),
});

async function regularFile(path: string) {
  return (await lstat(path)).isFile() && !relative(path, await realpath(path));
}

async function readRows(root: string, instanceId: string, steam: string) {
  const directory = pluginDirectory(root, instanceId, 'Permissions');
  const path = join(directory, 'config.json');
  if (!(await regularFile(path))) return [];
  const config = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as Record<
    string,
    unknown
  >;
  // Require an explicit database type and reject conflicting legacy settings.
  if (
    config.Database !== undefined &&
    config.UseMysql !== undefined &&
    config.UseMysql !== (config.Database === 'mysql')
  )
    return [];
  const engine =
    config.Database === undefined && typeof config.UseMysql === 'boolean'
      ? config.UseMysql
        ? 'mysql'
        : 'sqlite'
      : config.Database;
  if (engine === 'mysql') {
    const settings = mysqlConfig.parse(config);
    const db = await createConnection({
      host: settings.MysqlHost,
      port: settings.MysqlPort,
      database: settings.MysqlDB,
      user: settings.MysqlUser,
      password: settings.MysqlPass,
      connectTimeout: 2000,
    });
    try {
      const [rows] = await db.execute<RowDataPacket[]>(
        {
          sql:
            'SELECT PermissionGroups AS permanent, TimedPermissionGroups AS timed FROM ' +
            db.escapeId(settings.MysqlPlayersTable) +
            ' WHERE SteamId=CAST(? AS UNSIGNED) AND CAST(SteamId AS BINARY)=CAST(? AS BINARY) LIMIT 2',
          timeout: 2000,
        },
        [steam, steam],
      );
      return rows;
    } finally {
      db.destroy();
    }
  }
  if (engine !== 'sqlite') return [];
  const override = z.string().optional().parse(config.DbPathOverride);
  const database = inside(
    root,
    override?.trim() ? resolve(directory, '..', '..', '..', override) : join(directory, 'ArkDB.db'),
  );
  if (!(await regularFile(database))) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    return db
      .prepare(
        'SELECT [Groups] AS permanent, TimedGroups AS timed FROM Players ' +
          'WHERE SteamId IN (?, ?) AND CAST(SteamId AS TEXT) = ? COLLATE BINARY LIMIT 2',
      )
      .all(BigInt(steam), steam, steam);
  } finally {
    db.close();
  }
}

function memberships(row: Record<string, unknown>, target: string): Memberships | null {
  if (typeof row.permanent !== 'string' || typeof row.timed !== 'string') return null;
  const groups: Memberships = new Map();
  const names = new Set<string>();
  const unique = (name: string) => {
    const key = name.toLowerCase();
    if (!/^[^\s,;\p{Cc}\uFFFD]+$/u.test(name) || names.has(key)) return false;
    if (key === target.toLowerCase() && name !== target) return false;
    names.add(key);
    return true;
  };
  const entries = (value: string) => (value ? value.replace(/,$/, '').split(',') : []);
  for (const name of entries(row.permanent)) {
    if (!unique(name)) return null;
    groups.set(name, null);
  }
  const now = Math.floor(Date.now() / 1000);
  for (const entry of entries(row.timed)) {
    const match = entry.match(/^(\d{1,10});(\d{1,10});([^;]+)$/);
    if (!match || !unique(match[3]!)) return null;
    const starts = Number(match[1]);
    const ends = Number(match[2]);
    if (ends <= starts || ends <= now || ends - now > 2147483647) return null;
    const active = starts <= now;
    groups.set(match[3]!, { active, remainingSeconds: (active ? ends : starts) - now });
  }
  return groups.size ? groups : null;
}

/** Only confirm an acknowledged plugin change. Ambiguity always falls back to PlayerGroups. */
export async function readVipReadback(
  root: string,
  instanceId: string,
  steamId: string | null,
  group: string,
  grant: boolean,
  hours?: number,
): Promise<Memberships | null> {
  if (!steamId || !/^765\d{14}$/.test(steamId) || !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(group))
    return null;
  try {
    const rows = await readRows(root, instanceId, steamId);
    if (rows.length !== 1) return null;
    const groups = memberships(rows[0]!, group);
    if (!groups) return null;
    if (!grant) return groups.has(group) ? null : groups;
    const membership = groups.get(group);
    if (!membership?.active || !hours || !Number.isSafeInteger(hours) || hours < 1) return null;
    // Allow for transport delay after AddTimed, and accept extensions of an existing membership.
    return membership.remainingSeconds >= hours * 3600 - 5 ? groups : null;
  } catch {
    return null;
  }
}
