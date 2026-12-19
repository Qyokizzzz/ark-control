import { randomUUID } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join, relative, isAbsolute, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CoinActivityRejected, playerScope } from '@ark-control/common';
import type { AgentInstance, Json } from '@ark-control/common';
import { atomicJson, ensureSafeParent, inside } from '@/files';
import {
  arkShopWalletFromConfiguration,
  inspectArkShopWallet,
  readArkShopWallet,
} from './arkshop-coins';
import type { Wallet } from './arkshop-coins';
import {
  groupWalletDirectory,
  keepSQLite,
  readGroupWalletProfile,
  saveGroupWalletProfile,
  withWalletConnection,
} from './arkshop-ledgers';
import type { GroupWalletProfile } from './arkshop-ledgers';
import { arkShopPermissionsConnection } from './arkshop-permissions';
import { pluginDirectory, readArkShopConfiguration } from './shop';

const fileInfo = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
const generalSettings = (config: Record<string, Json>) =>
  config.General && typeof config.General === 'object' && !Array.isArray(config.General)
    ? config.General
    : {};

async function existingProfile(
  root: string,
  hostId: string,
  instance: AgentInstance,
): Promise<GroupWalletProfile> {
  const group = instance.arkShopGroup!;
  const scopeId = playerScope(instance);
  if (group.mysql) {
    if (
      group.binding?.hostId !== hostId &&
      /^(?:localhost\.?$|127\.|::1$)/.test(group.mysql.MysqlHost)
    )
      throw new CoinActivityRejected(
        '组内 MySQL 地址仅允许本机访问，请将互通组原有连接改为其他游戏主机可访问的地址。',
      );
    const wallet = await arkShopWalletFromConfiguration(
      root,
      group.binding?.hostId ?? hostId,
      instance.id,
      { Mysql: group.mysql },
    );
    return { scopeId, wallet };
  }
  if (group.binding && group.binding.hostId !== hostId)
    throw new CoinActivityRejected(
      group.binding.engine === 'sqlite'
        ? 'SQLite 账本只能在同一台游戏主机上共用，跨主机互通组需要共享的 MySQL 连接。'
        : '正在取得互通组的 MySQL 连接，请确认原主机助手已更新并在线。',
    );

  let fallback: { id: string; wallet: Wallet } | undefined;
  let found: { id: string; wallet: Wallet } | undefined;
  for (const member of group.members) {
    if (member.hostId !== hostId) continue;
    const config = join(pluginDirectory(root, member.id, 'ArkShop'), 'config.json');
    if (!(await fileInfo(config))?.isFile()) continue;
    const wallet = await readArkShopWallet(root, hostId, { instanceId: member.id, payload: {} });
    fallback ??= { id: member.id, wallet };
    if ('mysql' in wallet || (await fileInfo(wallet.path))?.isFile()) {
      found = { id: member.id, wallet };
      break;
    }
  }
  found ??= fallback;
  if (!found)
    throw new CoinActivityRejected('没有可沿用的 ArkShop 配置，请先安装组内地图的 ArkShop 插件。');
  const permissions = await arkShopPermissionsConnection(root, found.id).catch(() => undefined);
  return { scopeId, wallet: found.wallet, ...(permissions ? { permissions } : {}) };
}

async function initializeSQLite(root: string, path: string) {
  await ensureSafeParent(root, path);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(`CREATE TABLE IF NOT EXISTS Players (
      Id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      SteamId INTEGER DEFAULT 0,
      Kits TEXT DEFAULT '{}',
      Points INTEGER DEFAULT 0,
      TotalSpent INTEGER DEFAULT 0
    )`);
  } finally {
    db.close();
  }
}

async function retainSQLite(
  root: string,
  hostId: string,
  instance: AgentInstance,
  profile: GroupWalletProfile,
  isRunning: (mapId: string) => Promise<boolean>,
) {
  const wallet = profile.wallet;
  if (!('path' in wallet)) return;
  if (instance.arkShopGroup!.members.some((member) => member.hostId !== hostId))
    throw new CoinActivityRejected(
      'SQLite 账本只能在同一台游戏主机上共用，跨主机互通组需要共享的 MySQL 连接。',
    );
  const directory = groupWalletDirectory(root, hostId, profile.scopeId);
  const rel = relative(directory, wallet.path);
  if (rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) {
    if (!(await fileInfo(wallet.path))?.isFile())
      throw new CoinActivityRejected('互通组 SQLite 账本文件缺失，请恢复原账本后启动。');
    return;
  }

  const origin = wallet.path;
  for (const member of instance.arkShopGroup!.members) {
    if (member.hostId !== hostId || !(await isRunning(member.id))) continue;
    let current: Wallet;
    try {
      current = await readArkShopWallet(root, hostId, { instanceId: member.id, payload: {} });
    } catch {
      throw new CoinActivityRejected(
        '无法确认运行中地图的 ArkShop 连接，请先停止组内地图以保留原账本。',
      );
    }
    if (
      'path' in current &&
      (process.platform === 'win32'
        ? current.path.toLowerCase() === origin.toLowerCase()
        : current.path === origin)
    )
      throw new CoinActivityRejected(
        '组内「' +
          member.name +
          '」正在使用旧位置的 SQLite 账本。首次共用时请先停止该地图，系统会保留余额并自动迁入互通组目录。',
      );
  }
  if ((await fileInfo(origin))?.isFile()) {
    await inspectArkShopWallet(wallet);
    wallet.path = await keepSQLite(root, origin, directory, 'ArkShop');
    await initializeSQLite(root, wallet.path);
  } else {
    if (instance.arkShopGroup!.binding)
      throw new CoinActivityRejected('原互通组 SQLite 账本文件缺失，已保留原连接，请先恢复账本。');
    wallet.path = inside(directory, 'ArkShop.db');
    await initializeSQLite(root, wallet.path);
  }
}

async function applyConnection(root: string, instance: AgentInstance, wallet: Wallet) {
  const path = join(pluginDirectory(root, instance.id, 'ArkShop'), 'config.json');
  const { text, config } = await readArkShopConfiguration(root, instance.id);
  const general = generalSettings(config);
  const next: Record<string, Json> =
    'path' in wallet
      ? {
          ...config,
          Mysql: { ...(config.Mysql as Record<string, Json> | undefined), UseMysql: false },
          General: { ...general, DbPathOverride: wallet.path.replaceAll('\\', '/') },
        }
      : {
          ...config,
          Mysql: {
            ...(config.Mysql as Record<string, Json> | undefined),
            UseMysql: true,
            MysqlHost: wallet.mysql.host ?? '',
            MysqlPort: wallet.mysql.port ?? 3306,
            MysqlUser: wallet.mysql.user ?? '',
            MysqlPass: String(wallet.mysql.password ?? ''),
            MysqlDB: wallet.mysql.database,
            MysqlPlayersTable: wallet.descriptor.table,
          },
        };
  if (isDeepStrictEqual(config, next)) return false;
  const backup = inside(root, 'shop-backups', instance.id, 'connection-' + randomUUID() + '.json');
  await ensureSafeParent(root, backup);
  await writeFile(backup, text, { mode: 0o600, flag: 'wx' });
  if ((await readFile(path, 'utf8')) !== text)
    throw new CoinActivityRejected('ArkShop 配置刚被其他操作修改，请重新启动地图。');
  await ensureSafeParent(root, path);
  await atomicJson(path, next);
  return true;
}

export async function prepareArkShopGroup(
  root: string,
  hostId: string,
  instance: AgentInstance,
  isRunning: (mapId: string) => Promise<boolean>,
  report: (message: string) => void,
) {
  if (!instance.arkShopGroup || (instance.shopMode ?? 'arkshop') !== 'arkshop') return;
  const config = join(pluginDirectory(root, instance.id, 'ArkShop'), 'config.json');
  if (!(await fileInfo(config))?.isFile()) return;
  await withWalletConnection(root, async () => {
    const scopeId = playerScope(instance);
    const profile =
      (await readGroupWalletProfile(root, hostId, scopeId)) ??
      (await existingProfile(root, hostId, instance));
    const expected = instance.arkShopGroup!.binding;
    if (expected && profile.wallet.descriptor.signature !== expected.signature)
      throw new CoinActivityRejected('主机助手保存的连接与互通组账本不同，请核对原连接。');
    await retainSQLite(root, hostId, instance, profile, isRunning);
    const general = generalSettings(profile.wallet.config);
    profile.wallet.config = { General: { TimedPointsReward: general.TimedPointsReward ?? {} } };
    await saveGroupWalletProfile(root, hostId, profile);
    if (await applyConnection(root, instance, profile.wallet))
      report('已自动沿用互通组的 ArkShop 玩家表，原插件配置已备份。');
  });
}
