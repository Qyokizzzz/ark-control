import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createConnection } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { CoinActivityRejected } from '@ark-control/common';
import type { Json } from '@ark-control/common';
import { ensureSafeParent } from '@/files';
import { pluginDirectory } from './shop';

export type PermissionsConnection =
  { path: string } | { table: string; mysql: Parameters<typeof createConnection>[0] };

function activeGroups(row: Record<string, unknown> | undefined, now = Date.now() / 1000) {
  const groups = typeof row?.groups === 'string' ? row.groups.split(',').filter(Boolean) : [];
  if (typeof row?.timed !== 'string') return groups;
  for (const entry of row.timed.split(',').filter(Boolean)) {
    const [delay, expires, group] = entry.split(';');
    if (group && Number(delay) <= now && now < Number(expires)) groups.push(group);
  }
  return [...new Set(groups)];
}

export async function arkShopPermissionsConnection(
  root: string,
  instanceId: string,
): Promise<PermissionsConnection> {
  const directory = pluginDirectory(root, instanceId, 'Permissions');
  const configPath = join(directory, 'config.json');
  await ensureSafeParent(root, configPath);
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, '')) as Record<
    string,
    Json
  >;
  const mysql =
    config.Database === undefined ? config.UseMysql === true : config.Database === 'mysql';
  if (mysql) {
    const table = String(config.MysqlPlayersTable ?? 'Players');
    if (!/^[A-Za-z0-9_]{1,64}$/.test(table)) throw new Error('Invalid Permissions table');
    return {
      table,
      mysql: {
        host: String(config.MysqlHost ?? ''),
        port: Number(config.MysqlPort ?? 3306),
        user: String(config.MysqlUser ?? ''),
        password: String(config.MysqlPass ?? ''),
        database: String(config.MysqlDB ?? ''),
        connectTimeout: 5000,
      },
    };
  }
  const path =
    typeof config.DbPathOverride === 'string' && config.DbPathOverride.trim()
      ? resolve(directory, '..', '..', '..', config.DbPathOverride)
      : join(directory, 'ArkDB.db');
  await ensureSafeParent(root, path);
  return { path };
}

export async function readWalletPermissions(
  root: string,
  stored: PermissionsConnection | undefined,
  steam: string,
) {
  try {
    if (!stored) throw new Error('Permissions unavailable');
    if ('mysql' in stored) {
      const db = await createConnection(stored.mysql);
      try {
        const [rows] = await db.execute<RowDataPacket[]>(
          'SELECT PermissionGroups AS `groups`, TimedPermissionGroups AS timed FROM ' +
            db.escapeId(stored.table) +
            ' WHERE SteamId=CAST(? AS UNSIGNED) AND CAST(SteamId AS BINARY)=CAST(? AS BINARY)',
          [steam, steam],
        );
        return activeGroups(rows[0]);
      } finally {
        await db.end().catch(() => {});
      }
    }
    await ensureSafeParent(root, stored.path);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(stored.path, { readOnly: true });
    try {
      return activeGroups(
        db
          .prepare(
            'SELECT "Groups" AS "groups", TimedGroups AS timed FROM Players WHERE SteamId IN (?, ?)',
          )
          .get(BigInt(steam), steam),
      );
    } finally {
      db.close();
    }
  } catch {
    throw new CoinActivityRejected('无法读取互通组的 Permissions 权限组，请核对插件数据库。');
  }
}

export async function readArkShopPermissions(root: string, instanceId: string, steam: string) {
  const connection = await arkShopPermissionsConnection(root, instanceId).catch(() => undefined);
  return readWalletPermissions(root, connection, steam);
}
