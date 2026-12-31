import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { STEAM_WORKSHOP_APP_ID, workshopMods } from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { filesBelow, inside } from '@/files';
import { runSteamCmd } from '@/program';
import { steamCmd } from '@/runtime/install';
import { info, ownedDirectory } from '@/runtime/layout';
import {
  hasWorkshopDescriptor,
  unpackWorkshopFile,
  workshopDescriptor,
} from '@/runtime/workshop-format';

const gameAsset = /\.(?:uasset|umap|pak)$/i;
const cookDirectory = /^(?:Windows|Linux)NoEditor[\\/]/i;
const maxMetadataBytes = 2 * 1024 * 1024;
const modInfoName = 'mod.info';
const modMetaName = 'modmeta.info';

async function metadataFile(directory: string, name: string) {
  const path = inside(directory, name);
  const entry = await info(path);
  if (!entry) return null;
  if (!entry.isFile() || entry.size > maxMetadataBytes)
    throw new Error(`模组元数据文件无效：${name}`);
  return readFile(path);
}

async function isInstalled(root: string, mods: string, id: string) {
  const content = inside(mods, id);
  if (!(await ownedDirectory(root, content, true))) return false;
  const descriptor = inside(mods, `${id}.mod`);
  const entry = await info(descriptor);
  if (!entry?.isFile() || entry.size > maxMetadataBytes) return false;
  if (!hasWorkshopDescriptor(id, await readFile(descriptor))) return false;
  for (const path of await filesBelow(content)) {
    if (
      gameAsset.test(path) &&
      !cookDirectory.test(relative(content, path)) &&
      (await info(path))?.size
    )
      return true;
  }
  return false;
}

async function downloadWorkshopMod(
  executable: string,
  id: string,
  report: (text: string) => void,
  signal?: AbortSignal,
  logFile?: string,
) {
  const success = new RegExp(`\\bSuccess\\.\\s+Downloaded item\\s+${id}\\b`, 'i');
  let downloaded = false;
  let tail = '';
  await runSteamCmd(
    executable,
    [
      '+login',
      'anonymous',
      '+workshop_download_item',
      STEAM_WORKSHOP_APP_ID,
      id,
      'validate',
      '+quit',
    ],
    report,
    signal,
    {
      label: `SteamCMD 下载模组 ${id}`,
      logFile,
      diagnosticFiles: ['bootstrap_log.txt', 'stderr.txt', 'content_log.txt'].map((name) =>
        inside(dirname(executable), 'logs', name),
      ),
      onOutput: (text) => {
        tail = (tail + text).slice(-2000);
        downloaded ||= success.test(tail);
      },
    },
  );
  if (!downloaded) {
    const reason = tail.match(/ERROR![^\r\n]*/i)?.[0];
    throw new Error(
      `SteamCMD 未确认下载完成。${reason ? ` ${reason}` : ''}${logFile ? `\n下载日志：${logFile}` : ''}`,
    );
  }
}

async function stageMod(
  root: string,
  cache: string,
  staging: string,
  id: string,
  signal?: AbortSignal,
) {
  const windowsCook = inside(cache, 'WindowsNoEditor');
  const linuxCook = inside(cache, 'LinuxNoEditor');
  let source = cache;
  if (await ownedDirectory(root, windowsCook, true)) source = windowsCook;
  else if (process.platform !== 'win32' && (await ownedDirectory(root, linuxCook, true)))
    source = linuxCook;

  const modInfo =
    (await metadataFile(cache, modInfoName)) ?? (await metadataFile(source, modInfoName));
  if (!modInfo?.length) throw new Error('Steam Workshop 下载中缺少 mod.info。');
  const modMeta =
    (await metadataFile(cache, modMetaName)) ?? (await metadataFile(source, modMetaName));
  const content = inside(staging, id);
  await mkdir(content);
  let hasAssets = false;
  let hasPrimal = false;
  for (const path of await filesBelow(source)) {
    signal?.throwIfAborted();
    const name = relative(source, path);
    if (
      (source === cache && cookDirectory.test(name)) ||
      [modInfoName, modMetaName].includes(name.toLowerCase()) ||
      /\.z\.uncompressed_size$/i.test(name)
    )
      continue;
    const compressed = /\.z$/i.test(name);
    const target = inside(content, compressed ? name.slice(0, -2) : name);
    await mkdir(dirname(target), { recursive: true });
    if (compressed) await unpackWorkshopFile(path, target, signal);
    else await copyFile(path, target, constants.COPYFILE_EXCL);
    hasAssets ||= gameAsset.test(target) && Boolean((await info(target))?.size);
    hasPrimal ||= /^PrimalGameData.*\.uasset$/i.test(basename(target));
  }
  if (!hasAssets) throw new Error('Steam Workshop 下载中没有此平台可用的游戏资源文件。');
  await writeFile(inside(content, modInfoName), modInfo, { flag: 'wx' });
  if (modMeta) await writeFile(inside(content, modMetaName), modMeta, { flag: 'wx' });
  await writeFile(
    inside(staging, `${id}.mod`),
    workshopDescriptor(id, modInfo, modMeta ?? Buffer.alloc(0), hasPrimal),
    { flag: 'wx' },
  );
}

async function installMod(
  root: string,
  cache: string,
  mods: string,
  id: string,
  report: (text: string) => void,
  signal?: AbortSignal,
) {
  const content = inside(mods, id);
  const descriptor = inside(mods, `${id}.mod`);
  const hasContent = await ownedDirectory(root, content, true);
  const existingDescriptor = await info(descriptor);
  if (existingDescriptor && !existingDescriptor.isFile())
    throw new Error('地图中的模组描述文件路径已被链接或目录占用。');
  const staging = await mkdtemp(inside(root, '.workshop-'));
  const undo: [from: string, to: string][] = [];
  let preserveStaging = false;
  const move = async (from: string, to: string) => {
    await rename(from, to);
    undo.unshift([to, from]);
  };
  try {
    await stageMod(root, cache, staging, id, signal);
    signal?.throwIfAborted();
    // Move the previous descriptor out first and publish the new one after its content.
    if (existingDescriptor) await move(descriptor, inside(staging, 'previous.mod'));
    if (hasContent) await move(content, inside(staging, 'previous'));
    await move(inside(staging, id), content);
    await move(inside(staging, `${id}.mod`), descriptor);
  } catch (error) {
    for (const [from, to] of undo) {
      try {
        await rename(from, to);
      } catch {
        preserveStaging = true;
      }
    }
    if (preserveStaging) report(`模组 ${id} 恢复旧文件时出错，备份目录：${staging}`);
    throw error;
  } finally {
    if (!preserveStaging) {
      try {
        await ownedDirectory(root, staging);
        await rm(staging, { recursive: true, force: true });
      } catch {
        report(`模组 ${id} 的临时目录未能清理：${staging}`);
      }
    }
  }
}

export async function prepareWorkshopMods(
  root: string,
  instance: Pick<AgentInstance, 'id' | 'config'>,
  report: (text: string) => void,
  options: {
    update: boolean;
    batchId?: string;
    completedBatches?: Map<string, string>;
    signal?: AbortSignal;
    logFile?: string;
    withSteamLock?: (work: () => Promise<void>) => Promise<void>;
  },
): Promise<void> {
  const { update, signal, logFile } = options;
  const ids = workshopMods(instance.config);
  if (!ids.length) return;
  const mods = inside(root, 'instances', instance.id, 'ShooterGame', 'Content', 'Mods');
  if (!(await ownedDirectory(root, mods, true))) await mkdir(mods);
  let executable: string | undefined;
  for (const id of ids) {
    signal?.throwIfAborted();
    try {
      if (!update && (await isInstalled(root, mods, id))) continue;
      // Map-local reads run concurrently. Recheck under the SteamCMD lock on a miss.
      if (options.withSteamLock) {
        return options.withSteamLock(() =>
          prepareWorkshopMods(root, instance, report, { ...options, withSteamLock: undefined }),
        );
      }
      executable ??= await steamCmd(root, report, signal);
      const cache = inside(
        dirname(executable),
        'steamapps',
        'workshop',
        'content',
        STEAM_WORKSHOP_APP_ID,
        id,
      );
      const { batchId, completedBatches } = options;
      const reuse =
        batchId &&
        completedBatches?.get(id) === batchId &&
        (await ownedDirectory(root, cache, true));
      // Never reuse a partial download or a cache that failed to unpack.
      completedBatches?.delete(id);
      if (reuse) {
        report(`复用本批次已下载的 Workshop 模组 ${id}。`);
      } else {
        report(`正在获取 Workshop 模组 ${id}。`);
        await downloadWorkshopMod(executable, id, report, signal, logFile);
        if (!(await ownedDirectory(root, cache, true)))
          throw new Error(`SteamCMD 未生成模组缓存目录：${cache}`);
      }
      report(`正在解包 Workshop 模组 ${id}，并写入地图运行目录。`);
      await installMod(root, cache, mods, id, report, signal);
      if (batchId) completedBatches?.set(id, batchId);
      report(`Workshop 模组 ${id} 已安装。`);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(
        `Workshop 模组 ${id} 安装失败。${error instanceof Error ? ` ${error.message}` : ''}`,
        {
          cause: error,
        },
      );
    }
  }
  report(`已核对 ${ids.length} 个 Workshop 模组。加载结果请查看地图运行日志。`);
}
