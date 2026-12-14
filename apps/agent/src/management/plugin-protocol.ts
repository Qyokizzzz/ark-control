import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serverPlugins, DINO_GRANT_PLUGIN, QQ_COMMANDS_PLUGIN } from '@ark-control/common';
import { ensureSafeParent } from '@/files';
import { pluginDirectory } from './shop';

// Uploads are not activation. Use only the manifest installed in this map's plugin folder.
export async function supportsBackgroundIO(
  root: string,
  id: string,
  plugin: typeof DINO_GRANT_PLUGIN | typeof QQ_COMMANDS_PLUGIN,
) {
  const path = join(pluginDirectory(root, id, serverPlugins[plugin].folder), 'PluginInfo.json');
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > 16384) return false;
    await ensureSafeParent(root, path);
    const data = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as {
      Version?: unknown;
    };
    return (
      typeof data.Version === 'number' && data.Version >= (plugin === QQ_COMMANDS_PLUGIN ? 2 : 8)
    );
  } catch {
    return false;
  }
}
