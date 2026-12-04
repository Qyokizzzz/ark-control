import { lstat, readFile } from 'node:fs/promises';
import { inside } from '@/files';

export async function combinedPlayerGuard(win64: string) {
  const directory = inside(win64, 'ArkApi', 'Plugins', 'ArkControlPlayerGuard');
  const dll = await lstat(inside(directory, 'ArkControlPlayerGuard.dll')).catch(() => null);
  if (!dll?.isFile()) return false;
  const path = inside(directory, 'PluginInfo.json');
  const manifest = await lstat(path).catch(() => null);
  if (!manifest?.isFile() || manifest.size > 65536) return true;
  try {
    const version = (JSON.parse(await readFile(path, 'utf8')) as { Version?: unknown }).Version;
    return typeof version !== 'number' || version < 2;
  } catch {
    return true;
  }
}
