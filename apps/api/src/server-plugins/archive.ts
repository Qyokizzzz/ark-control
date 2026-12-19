import {
  PLUGIN_ARCHIVE_ENTRIES,
  PLUGIN_EXPANDED_LIMIT,
  pluginManifestDependencies,
  pluginEntryPoint,
  pluginName,
  safePluginPathPart,
} from '@ark-control/common';
import type { ServerPluginId } from '@ark-control/common';
import yauzl from 'yauzl';

const manifestSizeLimit = 64 * 1024;

function readIndex(zip: yauzl.ZipFile) {
  return new Promise<Map<string, yauzl.Entry>>((resolve, reject) => {
    const entries = new Map<string, yauzl.Entry>();
    const paths = new Set<string>();
    let expandedSize = 0;
    zip.once('error', reject);
    zip.once('end', () => resolve(entries));
    zip.on('entry', (entry: yauzl.Entry) => {
      const name = entry.fileName;
      const directory = name.endsWith('/');
      const path = directory ? name.slice(0, -1) : name;
      const key = path.toLowerCase();
      if (!path.split('/').every(safePluginPathPart) || paths.has(key)) {
        reject(new Error('ZIP 含有不安全或重复的文件路径。'));
        return;
      }
      if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
        reject(new Error('插件 ZIP 不能包含符号链接。'));
        return;
      }
      expandedSize += entry.uncompressedSize;
      if (expandedSize > PLUGIN_EXPANDED_LIMIT) {
        reject(new Error('插件 ZIP 解压后最多 256 MiB。'));
        return;
      }
      paths.add(key);
      if (!directory) entries.set(path, entry);
      zip.readEntry();
    });
    zip.readEntry();
  });
}

async function readManifest(
  zip: yauzl.ZipFile,
  entry: yauzl.Entry,
): Promise<{
  FullName?: unknown;
  ArkControlPlatform?: unknown;
  Version?: unknown;
  Dependencies?: unknown;
}> {
  if (entry.uncompressedSize > manifestSizeLimit) throw new Error('PluginInfo.json 最多 64 KiB。');
  const stream = await new Promise<import('node:stream').Readable>((resolve, reject) => {
    zip.openReadStream(entry, (error, value) => (error ? reject(error) : resolve(value)));
  });
  const parts: Buffer[] = [];
  for await (const bytes of stream) parts.push(bytes as Buffer);
  try {
    const data: unknown = JSON.parse(
      Buffer.concat(parts)
        .toString('utf8')
        .replace(/^\uFEFF/, ''),
    );
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new Error('PluginInfo.json 需为有效的 JSON 对象。');
  }
}

export async function inspectPluginPackage(path: string, selection: ServerPluginId | 'custom') {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      path,
      { lazyEntries: true, autoClose: false, validateEntrySizes: true },
      (error, file) =>
        error ? reject(new Error('文件内容不是有效的 ZIP 安装包。')) : resolve(file),
    );
  });
  try {
    if (zip.entryCount > PLUGIN_ARCHIVE_ENTRIES) throw new Error('ZIP 包含过多文件。');
    const entries = await readIndex(zip);
    const { id, folder, manifest } = pluginEntryPoint([...entries.keys()], selection);
    const data = manifest ? await readManifest(zip, entries.get(manifest)!) : {};
    if (id === 'arkshop' && (data.ArkControlPlatform !== 1 || !(Number(data.Version) >= 4.03)))
      throw new Error('请上传平台版 ArkShop 4.03 或更高版本。');
    const dependencies = pluginManifestDependencies(id, data.Dependencies);
    const title =
      typeof data.FullName === 'string'
        ? data.FullName.replace(/\p{C}/gu, '').trim().slice(0, 120)
        : '';
    return {
      pluginId: id,
      pluginName:
        title || (selection === 'custom' && id.startsWith('custom:') ? folder : pluginName(id)),
      dependencies,
    };
  } finally {
    zip.close();
  }
}
