import { createHash } from 'node:crypto';
import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArkShopUiKey, ArkShopUiSnapshot, Json } from '@ark-control/common';
import { arkShopUiKeySchema, publicShopConfig, validateShopConfig } from '@ark-control/common';
import { ensureSafeParent, inside } from '@/files';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function parsePlugin(text: string, plugin: string): Record<string, Json> {
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('object required');
    return value as Record<string, Json>;
  } catch {
    throw new Error(`${plugin} 配置不是有效的 JSON 对象，请在游戏主机修复后重新读取。`);
  }
}
export const pluginDirectory = (root: string, id: string, plugin: string) =>
  inside(root, 'instances', id, 'ShooterGame', 'Binaries', 'Win64', 'ArkApi', 'Plugins', plugin);
export function databaseSignature(
  config: Record<string, Json>,
  plugin: 'ArkShop' | 'Permissions',
  hostIdentity?: string,
): string | null {
  const mysql = config.Mysql as Record<string, Json> | undefined;
  const enabled =
    plugin === 'ArkShop'
      ? mysql?.UseMysql === true
      : config.Database === undefined
        ? config.UseMysql === true
        : config.Database === 'mysql';
  if (!enabled) return null;
  const source = plugin === 'ArkShop' ? mysql! : config;
  const keys =
    plugin === 'ArkShop'
      ? ['MysqlHost', 'MysqlPort', 'MysqlDB', 'MysqlTable', 'MysqlPlayersTable']
      : ['MysqlHost', 'MysqlPort', 'MysqlDB', 'MysqlPlayersTable', 'MysqlGroupsTable'];
  const descriptor = Object.fromEntries(
    keys.map((key) => [key, String(source[key] ?? (key === 'MysqlPort' ? 3306 : ''))]),
  );
  if (!descriptor.MysqlHost || !descriptor.MysqlDB) return null;
  // Localhost on different hosts is not evidence of a shared database.
  if (/^(localhost|127\.|::1)/i.test(descriptor.MysqlHost)) {
    if (!hostIdentity) return null;
    descriptor.MysqlHost = 'host:' + hostIdentity;
  }
  return sha(JSON.stringify(descriptor));
}
async function readOptionalConfig(path: string) {
  return readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

export async function readShopUi(root: string, id: string) {
  const directory = pluginDirectory(root, id, 'ArkShopUI');
  const dll = await stat(join(directory, 'ArkShopUI.dll')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!dll?.isFile()) return null;
  const path = join(directory, 'config.json');
  await ensureSafeParent(root, path);
  const text = await readOptionalConfig(path);
  const config = text === null ? {} : parsePlugin(text, 'ArkShopUI');
  return {
    path,
    text,
    config,
    snapshot: {
      installed: true,
      key: arkShopUiKeySchema.safeParse(config.UiKey).data ?? null,
      hash: text === null ? null : sha(text),
    },
  };
}

export async function readArkShopConfiguration(root: string, id: string) {
  const path = join(pluginDirectory(root, id, 'ArkShop'), 'config.json');
  await ensureSafeParent(root, path);
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new Error(
      error.code === 'ENOENT'
        ? '未找到 ArkShop/config.json，请先在此地图安装 ASE ArkApi、Permissions 和 ArkShop。'
        : '无法读取 ArkShop 配置。',
    );
  });
  const config = parsePlugin(text, 'ArkShop');
  return { text, config };
}

export async function permissionsSignature(root: string, id: string, hostIdentity?: string) {
  const permissionsText = await readFile(
    join(pluginDirectory(root, id, 'Permissions'), 'config.json'),
    'utf8',
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '{}';
    throw new Error('无法读取 Permissions 配置。');
  });
  const permissions = parsePlugin(permissionsText, 'Permissions');
  return databaseSignature(permissions, 'Permissions', hostIdentity);
}
export async function readShop(root: string, id: string, hostIdentity?: string) {
  const { text, config } = await readArkShopConfiguration(root, id);
  const shopUi: ArkShopUiSnapshot = await readShopUi(root, id)
    .then((file) => file?.snapshot ?? { installed: false, key: null, hash: null })
    .catch((error: unknown) => ({
      installed: true,
      key: null,
      hash: null,
      error: error instanceof Error ? error.message : '无法读取 ArkShopUI 配置。',
    }));
  return {
    shopHash: sha(text),
    shopUi,
    config: publicShopConfig(config),
    shopDatabase: databaseSignature(config, 'ArkShop', hostIdentity),
    permissionsDatabase: await permissionsSignature(root, id, hostIdentity),
  };
}
export async function publishShop(
  root: string,
  id: string,
  operationId: string,
  input: Record<string, Json>,
  expectedHash: string,
  hostIdentity?: string,
  hotkey?: { key: ArkShopUiKey; expectedHash: string | null },
) {
  const path = join(pluginDirectory(root, id, 'ArkShop'), 'config.json');
  await ensureSafeParent(root, path);
  const text = await readFile(path, 'utf8');
  if (sha(text) !== expectedHash)
    throw new Error('主机上的商店配置已变化，请重新读取并合并后发布。');
  const safe = publicShopConfig(input);
  const errors = validateShopConfig(safe);
  if (errors.length) throw new Error(errors.join('\n'));
  const original = parsePlugin(text, 'ArkShop');
  const merged = { ...safe };
  for (const key of Object.keys(original))
    if (/mysql|database/i.test(key)) merged[key] = original[key]!;
  const general =
    merged.General && typeof merged.General === 'object' && !Array.isArray(merged.General)
      ? merged.General
      : {};
  const oldGeneral = original.General;
  if (
    general &&
    oldGeneral &&
    typeof general === 'object' &&
    !Array.isArray(general) &&
    typeof oldGeneral === 'object' &&
    !Array.isArray(oldGeneral)
  ) {
    if (oldGeneral.Discord !== undefined) general.Discord = oldGeneral.Discord;
    if (oldGeneral.DbPathOverride !== undefined) general.DbPathOverride = oldGeneral.DbPathOverride;
    else delete general.DbPathOverride;
    merged.General = general;
  }
  const backup = inside(root, 'shop-backups', id, `${operationId}.json`);
  const files: { path: string; before: string | null; after: string; backup: string }[] = [
    { path, before: text, after: JSON.stringify(merged, null, 2), backup },
  ];
  if (hotkey) {
    const ui = await readShopUi(root, id);
    if (!ui || ui.snapshot.hash !== hotkey.expectedHash)
      throw new Error('ArkShopUI 配置已变化，请重新预检后发布。');
    if (ui.snapshot.key !== hotkey.key)
      files.push({
        path: ui.path,
        before: ui.text,
        after: JSON.stringify({ ...ui.config, UiKey: hotkey.key }, null, 2),
        backup: inside(root, 'shop-backups', id, `${operationId}-ArkShopUI.json`),
      });
  }

  const staged = files.map((file) => ({ ...file, temporary: `${file.path}.${operationId}.tmp` }));
  const applied: typeof staged = [];
  try {
    for (const file of staged) {
      if (file.before !== null) {
        await ensureSafeParent(root, file.backup);
        await writeFile(file.backup, file.before, { mode: 0o600 });
      }
      await writeFile(file.temporary, file.after, { mode: 0o600 });
    }
    for (const file of staged)
      if ((await readOptionalConfig(file.path)) !== file.before)
        throw new Error('主机上的商店配置已变化，请重新预检后发布。');
    for (const file of staged) {
      await rename(file.temporary, file.path);
      applied.push(file);
    }
  } catch (error) {
    try {
      for (const file of applied.reverse()) {
        if ((await readOptionalConfig(file.path)) !== file.after)
          throw new Error('配置文件已被其他操作修改。');
        if (file.before === null) await rm(file.path);
        else {
          await writeFile(file.temporary, file.before, { mode: 0o600 });
          await rename(file.temporary, file.path);
        }
      }
    } catch {
      throw new Error('部分商店配置已写入且回滚未完成，请核实地图配置和发布备份。', {
        cause: error,
      });
    }
    throw error;
  } finally {
    await Promise.allSettled(staged.map((file) => rm(file.temporary, { force: true })));
  }
  return { ...(await readShop(root, id, hostIdentity)), backupPath: backup };
}
