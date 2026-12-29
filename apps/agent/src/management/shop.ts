import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Json } from '@ark-control/common';
import { arkShopUiKeySchema } from '@ark-control/common';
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
async function readOptionalConfig(path: string) {
  return readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

export async function readShopUi(root: string, id: string) {
  const directory = pluginDirectory(root, id, 'ArkShopUI');
  const isFile = async (path: string) =>
    (
      await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      })
    )?.isFile() ?? false;
  const marker = join(pluginDirectory(root, id, 'ArkShop'), 'ShopModBridge.enabled');
  if (!(await isFile(join(directory, 'ArkShopUI.dll'))) && !(await isFile(marker))) return null;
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
