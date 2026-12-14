import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import {
  arkShopMysqlConnectionSchema,
  CoinActivityRejected,
  playerScope,
} from '@ark-control/common';
import type { AgentInstance, Json, ManagementTask } from '@ark-control/common';
import { atomicJson, ensureSafeParent, inside, readJson } from '@/files';
import { inspectArkShopWallet, readArkShopWallet } from './arkshop-coins';
import type { Wallet } from './arkshop-coins';
import { arkShopPermissionsConnection } from './arkshop-permissions';
import { pluginDirectory } from './shop';
import type { PermissionsConnection } from './arkshop-permissions';

export interface GroupWalletProfile {
  scopeId: string;
  wallet: Wallet;
  permissions?: PermissionsConnection;
  retained?: { wallet?: string; permissions?: string };
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
const directoryFor = (root: string, hostId: string) =>
  inside(root, 'arkshop-ledgers', digest(hostId));
const profileFor = (root: string, hostId: string, scopeId: string) =>
  inside(directoryFor(root, hostId), digest(scopeId), 'connection.json');
export const groupWalletDirectory = (root: string, hostId: string, scopeId: string) =>
  inside(directoryFor(root, hostId), digest(scopeId));
const queue = new Map<string, Promise<void>>();
const missing = (error: NodeJS.ErrnoException) => error.code === 'ENOENT';

export async function withWalletConnection<T>(root: string, action: () => Promise<T>): Promise<T> {
  const next = (queue.get(root) ?? Promise.resolve()).then(action);
  const done = next.then(
    () => undefined,
    () => undefined,
  );
  queue.set(root, done);
  try {
    return await next;
  } finally {
    if (queue.get(root) === done) queue.delete(root);
  }
}

async function readProfile(path: string, root: string) {
  await ensureSafeParent(root, path);
  if (
    (
      await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (missing(error)) return null;
        throw error;
      })
    )?.isSymbolicLink()
  )
    throw new CoinActivityRejected('互通组账本配置路径无效。');
  const profile = await readJson<GroupWalletProfile | null>(path, null).catch(() => {
    throw new CoinActivityRejected('无法读取主机助手保存的互通组账本连接。');
  });
  if (profile?.retained) {
    const { wallet, permissions, retained } = profile;
    if ('path' in wallet && retained.wallet && !(await exists(wallet.path)))
      wallet.path = retained.wallet;
    if (
      permissions &&
      'path' in permissions &&
      retained.permissions &&
      !(await exists(permissions.path))
    )
      permissions.path = retained.permissions;
  }
  return profile;
}

async function exists(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (missing(error)) return null;
    throw error;
  });
}

export async function readGroupWalletProfile(root: string, hostId: string, scopeId: string) {
  const profile = await readProfile(profileFor(root, hostId, scopeId), root);
  if (profile && profile.scopeId !== scopeId)
    throw new CoinActivityRejected('互通组账本配置身份不一致。');
  return profile;
}

export function saveGroupWalletProfile(root: string, hostId: string, profile: GroupWalletProfile) {
  return atomicJson(profileFor(root, hostId, profile.scopeId), profile);
}

export async function groupMysqlConnection(root: string, hostId: string, scopeId: string) {
  const profile = await readGroupWalletProfile(root, hostId, scopeId);
  if (!profile || !('mysql' in profile.wallet)) return undefined;
  const { mysql, descriptor } = profile.wallet;
  return arkShopMysqlConnectionSchema.parse({
    UseMysql: true,
    MysqlHost: mysql.host,
    MysqlPort: mysql.port,
    MysqlUser: mysql.user,
    MysqlPass: mysql.password,
    MysqlDB: mysql.database,
    MysqlPlayersTable: descriptor.table,
  });
}

export async function groupWalletConnection(
  root: string,
  hostId: string,
  scopeId: string,
  signature: unknown,
) {
  const profile = await readProfile(profileFor(root, hostId, scopeId), root);
  if (!profile || profile.scopeId !== scopeId || profile.wallet.descriptor.signature !== signature)
    throw new CoinActivityRejected('主机助手尚未保存这个互通组的账本连接。');
  if ('path' in profile.wallet) await ensureSafeParent(root, profile.wallet.path);
  return profile;
}

export async function captureGroupWallet(root: string, hostId: string, task: ManagementTask) {
  const path = profileFor(root, hostId, task.scopeId);
  const saved = await readProfile(path, root);
  const expected = task.payload.expectedSignature;
  if (saved && (!expected || saved.wallet.descriptor.signature === expected)) {
    await inspectArkShopWallet(saved.wallet);
    return saved.wallet.descriptor;
  }
  const candidates = Array.isArray(task.payload.mapIds) ? task.payload.mapIds : [];
  let lastError: unknown;
  for (const id of candidates) {
    if (typeof id !== 'string') continue;
    try {
      if (!(await exists(pluginDirectory(root, id, 'ArkShop')))?.isDirectory()) continue;
      const wallet = await readArkShopWallet(root, hostId, { instanceId: id, payload: {} });
      if (expected && wallet.descriptor.signature !== expected)
        throw new CoinActivityRejected('现有 ArkShop 配置与已使用的账本连接不同。');
      if (wallet.descriptor.engine === 'sqlite' && task.payload.crossHost === true)
        throw new CoinActivityRejected('跨主机互通组需要使用共享的 ArkShop MySQL 玩家表。');
      await inspectArkShopWallet(wallet);
      const permissions = await arkShopPermissionsConnection(root, id).catch(() => undefined);
      const general = wallet.config.General as Record<string, Json> | undefined;
      wallet.config = { General: { TimedPointsReward: general?.TimedPointsReward ?? {} } };
      await atomicJson(path, {
        scopeId: task.scopeId,
        wallet,
        ...(permissions ? { permissions } : {}),
      });
      return wallet.descriptor;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof CoinActivityRejected) throw lastError;
  throw new CoinActivityRejected(
    '主机助手暂时找不到可用的 ArkShop 玩家表，请核对已安装的插件配置。',
  );
}

function under(directory: string, path: string) {
  const rel = relative(directory, path);
  return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

export async function keepSQLite(root: string, source: string, owner: string, name: string) {
  await ensureSafeParent(root, source);
  if (!(await lstat(source)).isFile()) throw new Error('ArkShop SQLite 账本文件不可用。');
  const target = inside(owner, name + '-' + randomUUID().replaceAll('-', '').slice(0, 16) + '.db');
  await ensureSafeParent(root, target);
  const { DatabaseSync, backup } = await import('node:sqlite');
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, target);
    return target;
  } catch (cause) {
    await rm(target, { force: true }).catch(() => {});
    throw new Error('无法保留互通组的 SQLite 数据库，地图清理暂停。', { cause });
  } finally {
    db.close();
  }
}

export function removeMapWithWallets<T>(
  root: string,
  hostId: string,
  instanceId: string,
  removeMap: () => Promise<T>,
) {
  return withWalletConnection(root, async () => {
    const map = inside(root, 'instances', instanceId);
    const directory = directoryFor(root, hostId);
    const folders = await readdir(directory, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (missing(error)) return [];
        throw error;
      },
    );
    const staged: { path: string; profile: GroupWalletProfile }[] = [];
    for (const folder of folders) {
      if (!folder.isDirectory() || !/^[a-f0-9]{24}$/.test(folder.name)) continue;
      const owner = inside(directory, folder.name);
      const path = inside(owner, 'connection.json');
      const profile = await readProfile(path, root);
      if (!profile) continue;
      const { wallet, permissions } = profile;
      const retained: NonNullable<GroupWalletProfile['retained']> = { ...profile.retained };
      let changed = false;
      if ('path' in wallet && under(map, wallet.path)) {
        retained.wallet = await keepSQLite(root, wallet.path, owner, 'ArkShop');
        changed = true;
      }
      if (
        permissions &&
        'path' in permissions &&
        under(map, permissions.path) &&
        (await exists(permissions.path))
      ) {
        retained.permissions = await keepSQLite(root, permissions.path, owner, 'Permissions');
        changed = true;
      }
      if (!changed) continue;
      // Keep the live path authoritative until it is moved. The backup still works if the agent exits mid-cleanup.
      await atomicJson(path, { ...profile, retained });
      if ('path' in wallet && retained.wallet) wallet.path = retained.wallet;
      if (permissions && 'path' in permissions && retained.permissions)
        permissions.path = retained.permissions;
      delete profile.retained;
      staged.push({ path, profile });
    }
    const result = await removeMap();
    for (const { path, profile } of staged) {
      await atomicJson(path, profile).catch(() => {
        // The saved fallback points to the same backup if finalizing the profile fails.
      });
    }
    return result;
  });
}

export async function walletForMap(
  root: string,
  hostId: string,
  instance: Pick<AgentInstance, 'id' | 'clusterId'>,
) {
  const live = await readArkShopWallet(root, hostId, { instanceId: instance.id, payload: {} });
  let signature = live.descriptor.signature;
  if ('path' in live) {
    const saved = await readGroupWalletProfile(root, hostId, playerScope(instance));
    if (saved && 'path' in saved.wallet && saved.wallet.path === live.path)
      signature = saved.wallet.descriptor.signature;
  }
  return { wallet: live, signature };
}

export async function walletSignatureForMap(
  root: string,
  hostId: string,
  instance: Pick<AgentInstance, 'id' | 'clusterId'>,
) {
  return (await walletForMap(root, hostId, instance)).signature;
}
