import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { promisify } from 'node:util';
import {
  PLUGIN_ARCHIVE_ENTRIES,
  PLUGIN_EXPANDED_LIMIT,
  PLUGIN_REPORT_LIMIT,
  QQ_COMMANDS_PLUGIN,
  defaultPluginDependencies,
  defaultShopMode,
  gameBranch,
  pluginDependents,
  pluginEntryPoint,
  pluginIdSchema,
  pluginKeyFromFolder,
  pluginManifestDependencies,
  pluginName,
  pluginPlanSchema,
  pluginUninstallPlanSchema,
  requiredPlugins,
  serverPlugins,
} from '@ark-control/common';
import type {
  AgentCommand,
  InstanceReport,
  PluginKey,
  PluginReport,
  ServerPluginId,
} from '@ark-control/common';
import type { AgentClient } from '@/client';
import { checksum, ensureSafeParent, extractZip, filesBelow, inside } from '@/files';
import { hasServerPdb, info, managedId, managedPath, ownedDirectory } from '@/runtime/layout';
import { serverExecutableAt } from '@/runtime/install';
import type { FileLibrary } from '@/server-files';
import { combinedPlayerGuard } from './player-guard-compat';

const diaDll = 'msdia140.dll';
const execute = promisify(execFile);
const powershell = (command: string) =>
  execute(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${command}`,
    ],
    {
      windowsHide: true,
      timeout: 8000,
    },
  ).then(({ stdout }) =>
    stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  );

function directory(win64: string, id: ServerPluginId) {
  return id === 'arkapi' ? win64 : inside(win64, 'ArkApi', 'Plugins', serverPlugins[id].folder);
}

const dllPath = (win64: string, id: ServerPluginId) =>
  inside(directory(win64, id), serverPlugins[id].dll);

async function regularFile(path: string, shareable = false) {
  const file = await info(path);
  return (
    !!file?.isFile() &&
    !file.isSymbolicLink() &&
    (shareable || file.nlink === 1) &&
    !relative(path, await realpath(path))
  );
}

async function installedDia(win64: string) {
  const path = inside(win64, diaDll);
  return (await regularFile(path, true)) && (await isWindowsDll(path));
}

async function installedPlugins(win64: string, includePending = false) {
  const installed = new Map<PluginKey, string>();
  const apiFolder = inside(win64, 'ArkApi');
  const apiInfo = await info(apiFolder);
  if (
    !apiInfo?.isDirectory() ||
    apiInfo.isSymbolicLink() ||
    relative(apiFolder, await realpath(apiFolder))
  )
    return installed;
  const api = dllPath(win64, 'arkapi');
  if ((await regularFile(api)) && (await isWindowsDll(api)) && (await installedDia(win64)))
    installed.set('arkapi', api);
  const plugins = inside(apiFolder, 'Plugins');
  const pluginsInfo = await info(plugins);
  if (
    !pluginsInfo?.isDirectory() ||
    pluginsInfo.isSymbolicLink() ||
    relative(plugins, await realpath(plugins))
  )
    return installed;
  const folders = await readdir(plugins, { withFileTypes: true });
  for (const folder of folders) {
    if (installed.size >= PLUGIN_REPORT_LIMIT) break;
    if (!folder.isDirectory() || folder.isSymbolicLink()) continue;
    const id = pluginKeyFromFolder(folder.name);
    if (!id) continue;
    const path = inside(plugins, folder.name);
    const dll = inside(path, `${folder.name}.dll`);
    const pending = dll + '.ArkApi';
    if (!(await regularFile(inside(path, 'PluginInfo.json')))) continue;
    if (
      ((await regularFile(dll)) && (await isWindowsDll(dll))) ||
      (includePending && (await regularFile(pending)) && (await isWindowsDll(pending)))
    )
      installed.set(id, dll);
  }
  return installed;
}

async function isWindowsDll(path: string) {
  const file = await open(path, 'r');
  try {
    const dos = Buffer.alloc(64);
    const header = Buffer.alloc(24);
    const { bytesRead } = await file.read(dos, 0, dos.length, 0);
    if (bytesRead === dos.length && dos.readUInt16LE(0) === 0x5a4d) {
      const offset = dos.readUInt32LE(60);
      const result = await file.read(header, 0, header.length, offset);
      if (
        result.bytesRead === header.length &&
        header.readUInt32LE(0) === 0x4550 &&
        header.readUInt16LE(4) === 0x8664 &&
        (header.readUInt16LE(22) & 0x2000) !== 0
      )
        return true;
    }
    return false;
  } finally {
    await file.close();
  }
}

type PluginFile = { source: string; target: string; marker: boolean };
async function packageFiles(win64: string, extracted: string, id: PluginKey) {
  const files = await filesBelow(extracted);
  const entry = pluginEntryPoint(
    files.map((path) => relative(extracted, path).replaceAll('\\', '/')),
    id,
  );
  const marker = inside(extracted, entry.marker);
  if (!(await isWindowsDll(marker)))
    throw new Error(`${pluginName(id)} 安装包没有有效的 Windows x64 DLL。`);
  const base = dirname(marker);
  const targetDirectory =
    id === 'arkapi' ? win64 : inside(win64, 'ArkApi', 'Plugins', entry.folder);
  const targetDll = inside(
    targetDirectory,
    id === 'arkapi' ? serverPlugins.arkapi.dll : `${entry.folder}.dll`,
  );
  const selected = files.flatMap((source): PluginFile[] => {
    const name = relative(base, source).replaceAll('\\', '/');
    if (name.startsWith('../') || !name || name.includes(':')) return [];
    if (
      id === 'arkapi' &&
      source !== marker &&
      !/^config\.json$|^ArkApi\/(?!Plugins\/)/i.test(name)
    )
      return [];
    return [
      {
        source,
        target: source === marker ? targetDll : inside(targetDirectory, name),
        marker: source === marker,
      },
    ];
  });
  if (id === 'arkapi' && !(await installedDia(win64))) {
    const source = files.find(
      (path) => dirname(path) === base && basename(path).toLowerCase() === diaDll,
    );
    if (!source || !(await isWindowsDll(source)))
      throw new Error(
        `ASE ArkApi 安装包缺少有效的 ${diaDll}，请导入包含该文件的 Windows x64 ZIP。`,
      );
    const target = inside(win64, diaDll);
    if (await info(target))
      throw new Error(`当前地图的 ${diaDll} 无效，请备份并移出 Win64 目录后重试。`);
    selected.push({ source, target, marker: false });
  }
  return selected;
}

async function copyNewFiles(
  win64: string,
  backup: string,
  files: PluginFile[],
  signal: AbortSignal,
  confirmStopped: () => Promise<void>,
) {
  const pending: PluginFile[] = [];
  const keys = new Set<string>();
  for (const file of files) {
    signal.throwIfAborted();
    const relativeName = relative(win64, file.target);
    const key = relativeName.toLowerCase();
    if (keys.has(key)) throw new Error(`安装包内存在重复的插件文件：${relativeName}`);
    keys.add(key);
    await ensureSafeParent(win64, file.target);
    if (!(await info(file.target))) {
      pending.push(file);
      continue;
    }
    if (!(await regularFile(file.target, key === diaDll)))
      throw new Error(`无法确认插件文件属于当前地图：${relativeName}`);
    if (file.marker && (await checksum(file.target)) !== (await checksum(file.source)))
      throw new Error(`地图已有不同版本的 ${basename(file.target)}，请先备份并处理现有插件。`);
    if (/\.json$|\.ini$|\.cfg$/i.test(relativeName)) {
      const copy = inside(backup, relativeName);
      await ensureSafeParent(win64, copy);
      await copyFile(file.target, copy, constants.COPYFILE_EXCL);
    }
  }
  await confirmStopped();
  const written: string[] = [];
  try {
    // Copy configuration and dependencies before exposing any DLL to the loader.
    pending.sort((left, right) => Number(left.marker) - Number(right.marker));
    for (const { source, target } of pending) {
      signal.throwIfAborted();
      await copyFile(source, target, constants.COPYFILE_EXCL);
      written.push(target);
    }
    return written;
  } catch (error) {
    await rollback(written);
    throw error;
  }
}

async function rollback(paths: string[]) {
  const removed = await Promise.allSettled(paths.reverse().map((path) => unlink(path)));
  if (removed.some((item) => item.status === 'rejected'))
    throw new Error('安装中断且部分新文件无法回收，请检查这张地图的插件目录。');
}

async function installedDependencies(id: PluginKey, dll: string) {
  const manifest = inside(dirname(dll), 'PluginInfo.json');
  if (!(await regularFile(manifest))) throw new Error('插件依赖清单不可读取。');
  const file = await open(manifest, 'r');
  try {
    const buffer = Buffer.alloc(65537);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead >= buffer.length) throw new Error('插件依赖清单过大。');
    const data = JSON.parse(buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '')) as {
      Dependencies?: unknown;
    };
    return pluginManifestDependencies(id, data.Dependencies);
  } finally {
    await file.close();
  }
}

async function inspectDependencies(paths: ReadonlyMap<PluginKey, string>) {
  const dependencies: NonNullable<PluginReport['dependencies']> = {};
  for (const [id, dll] of paths) {
    if (id === 'arkapi') continue;
    const declared = await installedDependencies(id, dll).catch(() => null);
    if (declared) dependencies[id] = declared;
  }
  return dependencies;
}

export class PluginRuntime {
  private readonly reports = new Map<string, PluginReport>();
  private refreshing = false;

  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'downloadPlugin'>,
    private readonly files?: Pick<FileLibrary, 'prepare' | 'installation' | 'withMapFiles'>,
  ) {}

  private win64(id: string) {
    return inside(managedPath(this.root, 'instances', id), 'ShooterGame', 'Binaries', 'Win64');
  }

  private withMapFiles<T>(
    id: string,
    signal: AbortSignal,
    output: (message: string) => void,
    operation: () => Promise<T>,
  ) {
    return this.files ? this.files.withMapFiles(id, signal, output, operation) : operation();
  }

  private async confirmStopped(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const executable = serverExecutableAt(managedPath(this.root, 'instances', id));
    const processes = await powershell(
      '$ErrorActionPreference = "Stop"; Get-Process | Where-Object { $_.ProcessName -eq "ShooterGameServer" } | ForEach-Object { if ($_.Path) { $_.Path } elseif (-not $_.HasExited) { "unknown" } }',
    ).catch(() => {
      throw new Error('无法检查本机游戏进程，请修复 Windows PowerShell 后重试。');
    });
    signal.throwIfAborted();
    if (processes.some((path) => path === 'unknown' || !relative(executable, path)))
      throw new Error('无法确认游戏进程已停，请先停止此地图。');
  }

  private async inspect(id: string, pid: number | null): Promise<PluginReport> {
    const checkedAt = new Date().toISOString();
    const bin = this.win64(id);
    const paths = await installedPlugins(bin);
    const installed = [...paths.keys()];
    const modules =
      pid && Number.isSafeInteger(pid) && pid > 0 && installed.length
        ? await powershell(
            `(Get-Process -Id ${pid} -ErrorAction Stop).Modules | ForEach-Object { $_.FileName }`,
          ).catch(() => null)
        : null;
    const loaded = modules?.length
      ? installed.filter((id) => modules.some((path) => !relative(paths.get(id)!, path)))
      : null;
    return { checkedAt, pid, installed, loaded, dependencies: await inspectDependencies(paths) };
  }

  current(id: string, readyPid: number | null) {
    const report = this.reports.get(id);
    return (
      report && {
        ...report,
        loaded: readyPid && report.pid === readyPid ? report.loaded : null,
      }
    );
  }

  refresh(instances: Pick<InstanceReport, 'id' | 'pid' | 'installed'>[]) {
    if (process.platform !== 'win32' || this.refreshing) return;
    const ids = new Set(instances.filter(({ installed }) => installed).map(({ id }) => id));
    for (const id of this.reports.keys()) if (!ids.has(id)) this.reports.delete(id);
    const pending = instances.filter(({ id, pid, installed }) => {
      const previous = this.reports.get(id);
      return (
        installed &&
        (!previous || previous.pid !== pid || Date.now() - Date.parse(previous.checkedAt) > 30000)
      );
    });
    if (!pending.length) return;
    this.refreshing = true;
    void (async () => {
      try {
        for (let index = 0; index < pending.length; index += 4)
          await Promise.allSettled(
            pending.slice(index, index + 4).map(async ({ id, pid }) => {
              const next = await this.inspect(id, pid);
              const previous = this.reports.get(id);
              if (!previous || previous.checkedAt <= next.checkedAt) this.reports.set(id, next);
            }),
          );
      } finally {
        this.refreshing = false;
      }
    })();
  }

  async install(command: AgentCommand, signal: AbortSignal, output: (message: string) => void) {
    if (process.platform !== 'win32') throw new Error('服务端插件需要 Windows ASE。');
    const { instance } = command;
    const plan = pluginPlanSchema.parse(command.payload);
    const selection = plan.items.map(({ pluginId }) => pluginId);
    const dependencies = plan.dependencies;
    if (plan.branch !== gameBranch(instance.branch))
      throw new Error('地图分支已变化，请重新提交安装。');
    if (dependencies) {
      const available = new Set(dependencies);
      for (const id of selection) {
        if (!defaultPluginDependencies(id).every((dependency) => available.has(dependency)))
          throw new Error('安装包或前置插件信息已变化，请重新提交安装。');
        available.add(id);
      }
    } else {
      const presets = selection.map((id) => pluginIdSchema.parse(id));
      if (requiredPlugins(presets).join() !== presets.join())
        throw new Error('插件依赖已变化，请重新提交安装。');
    }
    if (!managedId.test(command.id)) throw new Error('安装任务标识无效。');
    const win64 = this.win64(instance.id);
    const instanceDirectory = managedPath(this.root, 'instances', instance.id);
    const confirmStopped = () => this.confirmStopped(instance.id, signal);
    const existing = await this.withMapFiles(instance.id, signal, output, async () => {
      await ownedDirectory(this.root, win64, true);
      await confirmStopped();
      if (this.files && !(await this.files.installation(instance)).installed)
        throw new Error('此地图的游戏服务端文件不存在，请先安装地图。');
      if (selection.includes(QQ_COMMANDS_PLUGIN) && (await combinedPlayerGuard(win64)))
        throw new Error('请先卸载该地图上的旧版玩家防护插件，再安装 QQ 群指令插件。');
      const shop =
        (instance.shopMode ?? defaultShopMode) !== 'independent' ? 'arkshop' : 'ark-control-shop';
      const opposite = dllPath(win64, shop === 'arkshop' ? 'ark-control-shop' : 'arkshop');
      if (
        selection.includes(shop) &&
        ((await info(opposite)) || (await info(`${opposite}.ArkApi`)))
      )
        throw new Error('地图仍装有另一种商店插件。请先备份原配置并将旧插件移出 Plugins 目录。');
      if (selection.some((id) => ['arkshop', 'ark-control-shop'].includes(id) && id !== shop))
        throw new Error('地图的商店模式已更换，请刷新后重新安装。');
      const installed = await installedPlugins(win64);
      const missing = dependencies?.filter((id) => !installed.has(id)) ?? [];
      if (missing.length)
        throw new Error(`请先安装前置插件：${missing.map(pluginName).join('、')}。`);
      return installed;
    });
    const prefix = inside(this.root, 'plugin-staging', `${command.id}-`);
    await ensureSafeParent(this.root, prefix);
    const staging = await mkdtemp(prefix);
    try {
      const files: PluginFile[] = [];
      for (const [index, { pluginId, archive }] of plan.items.entries()) {
        if (!dependencies && existing.has(pluginId)) continue;
        const name = pluginName(pluginId);
        if (!archive) throw new Error(`${name} 已从地图移除，请导入对应分支的安装包后重试。`);
        output(`正在准备 ${name}`);
        const zip = inside(staging, `${index}.zip`);
        await this.client.downloadPlugin(command.id, pluginId, zip, archive.size, signal);
        if ((await checksum(zip)) !== archive.sha256) throw new Error(`${name} 安装包校验失败。`);
        const extracted = inside(staging, String(index));
        await extractZip(zip, extracted, PLUGIN_EXPANDED_LIMIT, {
          signal,
          maxEntries: PLUGIN_ARCHIVE_ENTRIES,
        });
        files.push(...(await packageFiles(win64, extracted, pluginId)));
      }
      await confirmStopped();
      if (this.files) {
        await this.files.prepare(
          instance,
          {
            requireArkApiPdb: true,
            logFile: inside(this.root, 'logs', 'steamcmd', `${command.id}.log`),
          },
          output,
          signal,
        );
      }
      return await this.withMapFiles(instance.id, signal, output, async () => {
        if (!(await hasServerPdb(instanceDirectory)))
          throw new Error('地图运行目录缺少 ShooterGameServer.pdb，请校验同分支服务端文件后重试。');
        output('正在安装并核对插件文件');
        if (!(await ownedDirectory(this.root, win64, true))) await mkdir(win64);
        await ensureSafeParent(win64, inside(win64, 'ArkApi', 'Plugins', 'placeholder'));
        const backup = inside(win64, 'ArkControlPluginBackups', command.id);
        const written = await copyNewFiles(win64, backup, files, signal, confirmStopped);
        try {
          const plugins = await this.inspect(instance.id, null);
          if (
            ![...selection, ...(dependencies ?? [])].every((id) => plugins.installed.includes(id))
          )
            throw new Error('回读未确认所有选定的插件文件。');
          this.reports.set(instance.id, plugins);
          output('安装完成，启动地图后可验证 DLL 是否加载');
          return { plugins };
        } catch (error) {
          await rollback(written);
          throw error;
        }
      });
    } finally {
      await ownedDirectory(this.root, staging)
        .then(() =>
          rm(inside(this.root, relative(this.root, staging)), { recursive: true, force: true }),
        )
        .catch(() => undefined);
    }
  }

  async uninstall(command: AgentCommand, signal: AbortSignal, output: (message: string) => void) {
    if (process.platform !== 'win32') throw new Error('服务端插件需要 Windows ASE。');
    const { instance } = command;
    const { branch, pluginId } = pluginUninstallPlanSchema.parse(command.payload);
    if (branch !== gameBranch(instance.branch)) throw new Error('地图分支已变化，请重新提交卸载。');
    if (!managedId.test(command.id)) throw new Error('卸载任务标识无效。');
    return this.withMapFiles(instance.id, signal, output, () =>
      this.uninstallFiles(instance.id, command.id, pluginId, signal, output),
    );
  }

  private async uninstallFiles(
    instanceId: string,
    commandId: string,
    pluginId: PluginKey,
    signal: AbortSignal,
    output: (message: string) => void,
  ) {
    const win64 = this.win64(instanceId);
    await ownedDirectory(this.root, win64);
    await this.confirmStopped(instanceId, signal);
    const installed = await installedPlugins(win64, true);
    const dependencies = await inspectDependencies(installed);
    const installedIds = [...installed.keys()];
    const affected = pluginDependents(pluginId, installedIds, dependencies);
    if (affected.length)
      output(
        `依赖提示：卸载 ${pluginName(pluginId)} 后，${affected.map(pluginName).join('、')} 可能无法加载或使用。`,
      );
    const unknown = installedIds.filter(
      (id) => id !== 'arkapi' && id !== pluginId && !dependencies[id],
    );
    if (unknown.length)
      output(
        `未能读取 ${unknown.map(pluginName).join('、')} 的依赖清单，请在卸载后核对这些插件的加载状态。`,
      );
    const dll = installed.get(pluginId);
    const preset = pluginIdSchema.safeParse(pluginId);
    const target =
      pluginId === 'arkapi'
        ? dllPath(win64, 'arkapi')
        : dll
          ? dirname(dll)
          : inside(
              win64,
              'ArkApi',
              'Plugins',
              preset.success ? serverPlugins[preset.data].folder : pluginId.slice(7),
            );
    const destination = inside(win64, 'ArkControlPluginBackups', commandId, basename(target));
    if (await info(target)) {
      if (!dll) throw new Error('无法确认待卸载插件属于当前地图，请检查插件文件。');
      if (pluginId !== 'arkapi') await ownedDirectory(this.root, target);
      else if (!(await regularFile(target))) throw new Error('无法确认 ArkApi 文件属于当前地图。');
      await ensureSafeParent(win64, destination);
      if (await info(destination)) throw new Error('插件备份目录已存在，请重新提交卸载。');
      await this.confirmStopped(instanceId, signal);
      output(`正在移出 ${pluginName(pluginId)} 并保留配置备份`);
      await rename(target, destination);
    }
    const plugins = await this.inspect(instanceId, null);
    if (plugins.installed.includes(pluginId))
      throw new Error('回读仍能检测到此插件，请核对地图目录。');
    this.reports.set(instanceId, plugins);
    const backupPath = (await info(destination)) ? destination : null;
    output(backupPath ? `卸载完成，原文件已备份至 ${backupPath}` : '已确认地图中没有此插件。');
    return { plugins, backupPath };
  }
}
