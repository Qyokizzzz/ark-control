import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ARKSHOP_UI_PLUGIN_FEATURE,
  IMPROVED_COMMANDS_PLUGIN_FEATURE,
  defaultShopMode,
  gameBranch,
  instanceTarget,
  isHostOnline,
  PLUGIN_ARCHIVE_LIMIT,
  orderPluginPackages,
  playerScope,
  playerScopes,
  planPluginUninstall,
  pluginBatchUninstallSchema,
  pluginBranchSchema,
  pluginIdSchema,
  pluginInstallSchema,
  pluginKeySchema,
  pluginName,
  pluginPlanSchema,
  pluginUninstallSchema,
  pluginUninstallIdsSchema,
  requiredPlugins,
  SERVER_PLUGINS_FEATURE,
  SERVER_PLUGIN_LIBRARY_FEATURE,
  SERVER_PLUGIN_MANAGEMENT_FEATURE,
  unsupportedPlugin,
} from '@ark-control/common';
import type {
  Command,
  FileTask,
  GameBranch,
  Host,
  Instance,
  PluginArchive,
  PluginBatchUninstallRequest,
  PluginBatchUninstallResult,
  PluginInstallRequest,
  PluginKey,
  PluginMap,
  PluginPackage,
  PluginPlan,
  PluginUninstallAvailability,
  ServerPluginId,
  ServerPluginsView,
} from '@ark-control/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { Request, Response } from 'express';
import { AgentGuard } from '@/agents/agent.guard';
import type { AgentRequest } from '@/agents/agent.guard';
import { Public } from '@/auth';
import { ControlService } from '@/control';
import { newInstanceCommand } from '@/control/lifecycle';
import { BusinessError, Database, dataDir, parse } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { allowed, gameTarget, requireAccess, requireMapAccess } from '@/workspaces/access';
import { inspectPluginPackage } from './archive';
import { pluginUninstallCommands, uninstallStopState } from './uninstall';
import type { UninstallBatchRecord } from './uninstall';

const activeStates = ['queued', 'leased', 'executing', 'cancelling'];
const builtinName = 'ArkControlShop-Windows-x64.zip';
const packageKey = (branch: GameBranch, pluginId: PluginKey) => `${branch}:${pluginId}`;
const archiveAction = 'plugins.install';

const pluginUninstallRequestSchema = z.union([
  pluginUninstallSchema.omit({ pluginId: true }).extend({
    pluginIds: pluginUninstallIdsSchema,
  }),
  pluginUninstallSchema,
]);
type PluginUninstallRequest = z.infer<typeof pluginUninstallRequestSchema>;

function uninstallTaskPriority(task: Command) {
  if (task.status === 'queued') return 2;
  if (activeStates.includes(task.status)) return 3;
  return task.status === 'succeeded' ? 0 : 1;
}

function affectsFiles(task: FileTask, map: Instance) {
  const asset = map.serverFileId ?? map.serverFileSource;
  return (
    task.hostId === map.hostId &&
    [task.assetId, task.payload.sourceId].some((id) => id && (id === map.id || id === asset))
  );
}

const mapStopped = (map: Instance) => !map.pid && ['stopped', 'error'].includes(map.status);

function hostBlock(map: Instance, host: Host | undefined) {
  if (!isHostOnline(host)) return '主机未连接';
  if (host?.platform !== 'windows') return '此插件需要 Windows ASE';
  if (!host.features?.includes(SERVER_PLUGINS_FEATURE)) return '请更新并重启主机助手';
  if (!map.installed) return '请先安装地图服务端';
  return null;
}

function uninstallAvailability(
  map: Instance,
  host: Host | undefined,
  busy: boolean,
): PluginUninstallAvailability {
  const needsStop = map.status === 'running' || (map.status === 'error' && !!map.pid);
  return {
    installed: map.plugins?.installed ?? null,
    canStop: allowed('maps.stop', instanceTarget(map)),
    needsStop,
    blocked:
      hostBlock(map, host) ??
      (!host?.features?.includes(SERVER_PLUGIN_MANAGEMENT_FEATURE)
        ? '请更新并重启主机助手'
        : busy
          ? '地图已有进行中的任务'
          : !mapStopped(map) && !needsStop
            ? '请等待地图状态稳定'
            : null),
  };
}

@Injectable()
export class ServerPluginsService {
  private builtin: { path: string; mtime: number; archive: PluginArchive } | null = null;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ControlService) private readonly control: ControlService,
  ) {}

  private archivePath(archiveId: string) {
    return join(
      dataDir,
      'plugin-packages',
      this.db.workspaceId,
      `${parse(z.uuid(), archiveId)}.zip`,
    );
  }

  private async builtinPackage() {
    for (const path of [
      resolve('../../artifacts', builtinName),
      resolve('artifacts', builtinName),
    ]) {
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.size < 4 || info.size > PLUGIN_ARCHIVE_LIMIT) continue;
      if (
        this.builtin?.path === path &&
        this.builtin.mtime === info.mtimeMs &&
        this.builtin.archive.size === info.size
      )
        return this.builtin;
      const hash = createHash('sha256');
      for await (const bytes of createReadStream(path)) hash.update(bytes as Buffer);
      this.builtin = {
        path,
        mtime: info.mtimeMs,
        archive: { id: 'builtin', size: info.size, sha256: hash.digest('hex') },
      };
      return this.builtin;
    }
    return null;
  }

  private async snapshot(connection?: Connection) {
    const [instances, hosts, commands, fileTasks, management] = await Promise.all([
      this.db.list('instances', connection),
      this.db.list('hosts', connection),
      this.db.inStates('commands', activeStates, connection),
      this.db.inStates('file-tasks', activeStates, connection),
      this.db.inStates('management-tasks', ['leased', 'executing'], connection),
    ]);
    const byHost = new Map(hosts.map((host) => [host.id, host]));
    const busyMaps = new Set([...commands, ...management].map((task) => task.instanceId));
    const busy = (map: Instance) =>
      busyMaps.has(map.id) || fileTasks.some((task) => affectsFiles(task, map));
    return {
      instances,
      byHost,
      blocked: (map: Instance) =>
        hostBlock(map, byHost.get(map.hostId)) ??
        (!mapStopped(map) ? '请先停止地图' : busy(map) ? '地图已有进行中的任务' : null),
      uninstall: (map: Instance) => uninstallAvailability(map, byHost.get(map.hostId), busy(map)),
    };
  }

  async view(): Promise<ServerPluginsView> {
    const [snapshot, modes, installs, uninstalls, packages, builtin] = await Promise.all([
      this.snapshot(),
      this.db.list('shop-modes'),
      this.db.listBy('commands', 'kind', 'install-plugins'),
      this.db.listBy('commands', 'kind', 'uninstall-plugin'),
      this.db.list('plugin-packages'),
      this.builtinPackage(),
    ]);
    const visible = snapshot.instances
      .filter(
        (map) =>
          allowed('maps.read', instanceTarget(map)) ||
          allowed(archiveAction, instanceTarget(map)) ||
          allowed('shop.read', gameTarget(map)) ||
          allowed('shop.write', gameTarget(map)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const latest = new Map<string, Command & { kind: 'install-plugins' | 'uninstall-plugin' }>();
    for (const task of [...installs, ...uninstalls]) {
      if (task.kind !== 'install-plugins' && task.kind !== 'uninstall-plugin') continue;
      const previous = latest.get(task.instanceId);
      const sameBatch =
        previous &&
        task.payload.uninstallBatchId &&
        previous.payload.uninstallBatchId === task.payload.uninstallBatchId;
      const priority = sameBatch
        ? uninstallTaskPriority(task) - uninstallTaskPriority(previous)
        : 0;
      if (priority > 0 || (priority === 0 && (!previous || previous.createdAt < task.createdAt)))
        latest.set(task.instanceId, { ...task, kind: task.kind });
    }
    const maps: PluginMap[] = visible.map((map) => {
      const host = snapshot.byHost.get(map.hostId);
      const task = latest.get(map.id);
      const plugins = map.plugins;
      const canUninstall = allowed(archiveAction, instanceTarget(map));
      const running =
        isHostOnline(host) &&
        map.status === 'running' &&
        !!map.pid &&
        map.startup?.rconReady !== false;
      return {
        id: map.id,
        name: map.name,
        scopeId: playerScope(map),
        hostName: host?.name ?? '—',
        branch: gameBranch(map.branch),
        running,
        startupError: map.startup?.stage === 'failed' ? map.startup.message : null,
        improvedCommandsError: map.startup?.improvedCommandsError,
        arkShopUiSupported: !!host?.features?.includes(ARKSHOP_UI_PLUGIN_FEATURE),
        improvedCommandsSupported: !!host?.features?.includes(IMPROVED_COMMANDS_PLUGIN_FEATURE),
        pluginLibrarySupported: !!host?.features?.includes(SERVER_PLUGIN_LIBRARY_FEATURE),
        pluginManagementSupported: !!host?.features?.includes(SERVER_PLUGIN_MANAGEMENT_FEATURE),
        blocked: canUninstall ? snapshot.blocked(map) : '没有此地图的插件安装权限',
        ...(canUninstall ? { uninstall: snapshot.uninstall(map) } : {}),
        report:
          plugins && isHostOnline(host) && host?.features?.includes(SERVER_PLUGINS_FEATURE)
            ? {
                ...plugins,
                loaded:
                  running &&
                  plugins.pid === map.pid &&
                  (!map.startedAt || plugins.checkedAt >= map.startedAt)
                    ? (plugins.loaded?.filter(
                        (id) => id !== 'improved-commands' || !map.startup?.improvedCommandsError,
                      ) ?? null)
                    : null,
              }
            : null,
        task:
          (task && {
            id: task.id,
            kind: task.kind,
            status: task.status,
            progress: task.progress,
            error: task.error,
            createdAt: task.createdAt,
          }) ||
          null,
      };
    });
    const byScope = new Map(modes.map(({ id, mode }) => [id, mode]));
    return {
      maps,
      scopes: playerScopes(visible).map((scope) => ({
        ...scope,
        mode: byScope.get(scope.id) ?? defaultShopMode,
      })),
      packages: packages.map(
        ({ pluginId, pluginName, dependencies, branch, name, uploadedAt }) => ({
          pluginId,
          pluginName,
          dependencies,
          branch,
          name,
          uploadedAt,
        }),
      ),
      builtinShop: !!builtin,
      canUpload: allowed(archiveAction),
    };
  }

  private async assertArchiveUnused(archiveId: string, connection: Connection) {
    const commands = await this.db.inStates('commands', activeStates, connection);
    const inUse = commands.some((task) => {
      if (task.kind !== 'install-plugins') return false;
      const plan = pluginPlanSchema.safeParse(task.payload);
      return plan.success && plan.data.items.some(({ archive }) => archive?.id === archiveId);
    });
    if (inUse)
      throw new BusinessError(
        'PLUGIN_PACKAGE_IN_USE',
        '有地图正在使用此安装包，请等待任务完成。',
        409,
      );
  }

  async removePackage(branch: GameBranch, pluginId: PluginKey) {
    requireAccess(archiveAction);
    const id = packageKey(branch, pluginId);
    const record = await this.db.transaction(async (connection) => {
      const existing = await this.db.get('plugin-packages', id, connection);
      if (!existing) return null;
      await this.assertArchiveUnused(existing.archive.id, connection);
      await this.db.remove('plugin-packages', id, connection);
      await this.control.audit('删除服务端插件安装包', id, existing.name, connection);
      return existing;
    });
    if (record) await unlink(this.archivePath(record.archive.id)).catch(() => undefined);
    return { removed: !!record };
  }

  async upload(
    branch: GameBranch,
    selection: ServerPluginId | 'custom',
    name: string,
    request: Request,
  ) {
    requireAccess(archiveAction);
    const length = Number(request.headers['content-length']);
    if (!request.is('application/octet-stream') || !/\.zip$/i.test(name))
      throw new BusinessError('PLUGIN_ZIP_REQUIRED', '请选择 ZIP 格式的插件安装包。');
    if (length > PLUGIN_ARCHIVE_LIMIT)
      throw new BusinessError('PLUGIN_TOO_LARGE', '插件安装包最多 64 MiB。', 413);

    const id = randomUUID();
    const path = this.archivePath(id);
    await mkdir(dirname(path), { recursive: true });
    const hash = createHash('sha256');
    let size = 0;
    let head = Buffer.alloc(0);
    const meter = new Transform({
      transform(bytes: Buffer, _encoding, done) {
        size += bytes.length;
        if (size > PLUGIN_ARCHIVE_LIMIT) {
          done(new BusinessError('PLUGIN_TOO_LARGE', '插件安装包最多 64 MiB。', 413));
          return;
        }
        if (head.length < 4) head = Buffer.concat([head, bytes.subarray(0, 4 - head.length)]);
        hash.update(bytes);
        done(null, bytes);
      },
    });
    let saved = false;
    try {
      await pipeline(request, meter, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
      if (head.length < 4 || head.readUInt32LE(0) !== 0x04034b50)
        throw new BusinessError('PLUGIN_ZIP_REQUIRED', '文件内容不是有效的 ZIP 安装包。');
      const metadata = await inspectPluginPackage(path, selection).catch((error: unknown) => {
        throw new BusinessError(
          'PLUGIN_ZIP_INVALID',
          error instanceof Error ? error.message : '无法读取插件 ZIP 安装包。',
        );
      });
      const record: PluginPackage = {
        id: packageKey(branch, metadata.pluginId),
        ...metadata,
        branch,
        name,
        uploadedAt: new Date().toISOString(),
        archive: { id, size, sha256: hash.digest('hex') },
      };
      const previous = await this.db.transaction(async (connection) => {
        const existing = await this.db.get('plugin-packages', record.id, connection);
        if (existing) await this.assertArchiveUnused(existing.archive.id, connection);
        await this.db.put('plugin-packages', record, connection);
        await this.control.audit('导入服务端插件', record.id, name, connection);
        return existing;
      });
      saved = true;
      if (previous) await unlink(this.archivePath(previous.archive.id)).catch(() => undefined);
      return { ...metadata, branch, name, uploadedAt: record.uploadedAt };
    } finally {
      if (!saved) await unlink(path).catch(() => undefined);
    }
  }

  async enqueue(input: PluginInstallRequest) {
    const ids = [...new Set(input.mapIds)].sort();
    const targets =
      'package' in input ? [input.package] : 'packages' in input ? input.packages : [];
    const targetKeys = [
      ...new Set(targets.map(({ branch, pluginId }) => packageKey(branch, pluginId))),
    ].sort();
    const legacyPlugins = 'pluginIds' in input ? requiredPlugins(input.pluginIds) : [];
    // Keep the fingerprint used by the single-package and legacy endpoints.
    const selection =
      'package' in input ? input.package : targets.length ? targetKeys : legacyPlugins;
    const fingerprint = JSON.stringify([input.scopeId, ids, selection]);
    return this.db.transaction(async (connection) => {
      const selected = [];
      for (const id of ids) {
        const map = await requireMapAccess(this.db, archiveAction, id, connection);
        if (playerScope(map) !== input.scopeId)
          throw new BusinessError(
            'PLUGIN_SCOPE_CHANGED',
            '地图所属互通组已变化，请刷新选择。',
            409,
          );
        selected.push(map);
      }
      const previous = await this.db.get('plugin-requests', input.idempotencyKey, connection);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '重复请求标识与原操作不一致。', 409);
        return { commandIds: previous.commandIds };
      }

      const [shop, snapshot, packages] = await Promise.all([
        this.db.get('shop-modes', input.scopeId, connection),
        this.snapshot(connection),
        this.db.list('plugin-packages', connection),
      ]);
      const mode = shop?.mode ?? defaultShopMode;
      const oppositeShop = mode === 'independent' ? 'arkshop' : 'ark-control-shop';
      const wantsBuiltin =
        legacyPlugins.includes('ark-control-shop') ||
        targets.some(({ pluginId }) => pluginId === 'ark-control-shop');
      const builtin = wantsBuiltin ? await this.builtinPackage() : null;
      const byPackage = new Map(packages.map((item) => [item.id, item]));
      const commands: Command[] = [];
      const names = new Set<string>();

      for (const map of selected) {
        const blocked = snapshot.blocked(map);
        if (blocked) throw new BusinessError('PLUGIN_MAP_BUSY', `「${map.name}」${blocked}。`, 409);
        const features = snapshot.byHost.get(map.hostId)?.features ?? [];
        const branch = gameBranch(map.branch);
        const installed = map.plugins?.installed ?? [];
        const matching = [
          ...new Set(
            targets.filter((item) => item.branch === branch).map(({ pluginId }) => pluginId),
          ),
        ];
        const chosen =
          'packages' in input ? matching.filter((id) => !installed.includes(id)) : matching;
        const plugins = targets.length ? chosen : legacyPlugins;
        if (targets.length && !matching.length)
          throw new BusinessError(
            'PLUGIN_BRANCH_MISMATCH',
            `「${map.name}」与安装包的游戏分支不同。`,
            409,
          );
        if (!plugins.length)
          throw new BusinessError(
            'PLUGIN_ALREADY_INSTALLED',
            `「${map.name}」已安装选中的插件，请刷新选择。`,
            409,
          );
        if (plugins.includes(oppositeShop))
          throw new BusinessError('PLUGIN_SHOP_MODE', '请选择当前商店模式对应的插件。', 409);
        if (
          unsupportedPlugin(plugins, features) ||
          (targets.length && !features.includes(SERVER_PLUGIN_LIBRARY_FEATURE)) ||
          (targets.length &&
            plugins.length > 1 &&
            !features.includes(SERVER_PLUGIN_MANAGEMENT_FEATURE))
        )
          throw new BusinessError(
            'PLUGIN_AGENT_OUTDATED',
            `请更新「${map.name}」的主机助手后安装插件。`,
            409,
          );

        const items = plugins.map((pluginId) => {
          const item = byPackage.get(packageKey(branch, pluginId));
          const archive =
            item?.archive ??
            (pluginId === 'ark-control-shop' ? builtin?.archive : undefined) ??
            null;
          if (!archive && (targets.length || !installed.includes(pluginId)))
            throw new BusinessError(
              'PLUGIN_PACKAGE_MISSING',
              `「${map.name}」缺少 ${pluginName(pluginId)} 的对应分支安装包。`,
              409,
            );
          names.add(item?.pluginName ?? pluginName(pluginId));
          return { pluginId, archive, dependencies: item?.dependencies };
        });

        let plan: PluginPlan = {
          branch,
          items: items.map(({ pluginId, archive }) => ({ pluginId, archive })),
        };
        if (targets.length) {
          const { ordered, dependencies, missing, circular } = orderPluginPackages(
            items,
            installed,
          );
          if (missing.length)
            throw new BusinessError(
              'PLUGIN_DEPENDENCIES_MISSING',
              `「${map.name}」缺少前置插件：${missing.map(pluginName).join('、')}。`,
              409,
            );
          if (circular)
            throw new BusinessError('PLUGIN_DEPENDENCY_CYCLE', '选中的安装包存在循环依赖。', 409);
          plan = {
            branch,
            dependencies,
            items: ordered.map(({ pluginId, archive }) => ({ pluginId, archive })),
          };
        }
        commands.push(
          newInstanceCommand(
            map,
            { kind: 'install-plugins', idempotencyKey: randomUUID() },
            { ...parse(pluginPlanSchema, plan) },
          ),
        );
      }
      for (const command of commands) await this.db.put('commands', command, connection);
      const commandIds = commands.map(({ id }) => id);
      await this.db.put(
        'plugin-requests',
        { id: input.idempotencyKey, fingerprint, commandIds },
        connection,
      );
      await this.control.audit(
        '安装服务端插件',
        input.scopeId,
        `${[...names].join('、')} → ${selected.map(({ name }) => name).join('、')}`,
        connection,
      );
      return { commandIds };
    });
  }

  async uninstall(input: PluginUninstallRequest) {
    return this.db.transaction(async (connection) => {
      const map = await requireMapAccess(this.db, archiveAction, input.mapId, connection);
      if (playerScope(map) !== input.scopeId)
        throw new BusinessError('PLUGIN_SCOPE_CHANGED', '地图所属互通组已变化，请刷新选择。', 409);
      const pluginIds =
        'pluginIds' in input ? [...new Set(input.pluginIds)].sort() : [input.pluginId];
      const fingerprint = JSON.stringify([
        'uninstall',
        input.scopeId,
        map.id,
        pluginIds.length === 1 ? pluginIds[0] : pluginIds,
      ]);
      const previous = await this.db.get('plugin-requests', input.idempotencyKey, connection);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '重复请求标识与原操作不一致。', 409);
        return { commandId: previous.commandIds[0], commandIds: previous.commandIds };
      }
      const snapshot = await this.snapshot(connection);
      const blocked = snapshot.blocked(map);
      if (blocked) throw new BusinessError('PLUGIN_MAP_BUSY', `「${map.name}」${blocked}。`, 409);
      if (!snapshot.byHost.get(map.hostId)?.features?.includes(SERVER_PLUGIN_MANAGEMENT_FEATURE))
        throw new BusinessError('PLUGIN_AGENT_OUTDATED', '请更新并重启主机助手后卸载插件。', 409);
      const missing = pluginIds.find((id) => !map.plugins?.installed.includes(id));
      if (missing)
        throw new BusinessError(
          'PLUGIN_NOT_INSTALLED',
          `这张地图未安装 ${pluginName(missing)}，请刷新状态。`,
          409,
        );
      const commands = pluginUninstallCommands(map, pluginIds, input.idempotencyKey);
      for (const command of commands) await this.db.put('commands', command, connection);
      const commandIds = commands.map(({ id }) => id);
      await this.db.put(
        'plugin-requests',
        { id: input.idempotencyKey, fingerprint, commandIds },
        connection,
      );
      await this.control.audit(
        '卸载地图插件',
        map.id,
        pluginIds.map(pluginName).join('、'),
        connection,
      );
      return { commandId: commandIds[0], commandIds };
    });
  }

  async uninstallBatch(input: PluginBatchUninstallRequest): Promise<PluginBatchUninstallResult> {
    const targets = input.targets.map(({ mapId, pluginIds }) => ({
      mapId,
      pluginIds: [...new Set(pluginIds)].sort(),
    }));
    const fingerprint = JSON.stringify([
      'uninstall-batch',
      input.scopeId ?? null,
      input.stopFirst,
      [...targets].sort((a, b) => a.mapId.localeCompare(b.mapId)),
    ]);
    await this.db.transaction(async (connection) => {
      const previous = await this.db.get('plugin-requests', input.idempotencyKey, connection);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '重复请求标识与原操作不一致。', 409);
        return;
      }

      const snapshot = await this.snapshot(connection);
      const byId = new Map(snapshot.instances.map((map) => [map.id, map]));
      const maps = targets.map(({ mapId, pluginIds }) => {
        const map = byId.get(mapId);
        if (!map) throw new BusinessError('NOT_FOUND', '所选地图已删除，请刷新后重试。', 404);
        requireAccess(archiveAction, instanceTarget(map));
        const availability = snapshot.uninstall(map);
        if (input.scopeId && playerScope(map) !== input.scopeId)
          availability.blocked = '地图所属分组已变化，请重新选择';
        return {
          map,
          pluginIds,
          plan: planPluginUninstall(availability, pluginIds, input.stopFirst),
        };
      });

      const commandIds: string[] = [];
      const uninstall: UninstallBatchRecord = { scopeId: input.scopeId, maps: [] };
      for (const { map, pluginIds, plan } of maps) {
        const stop = plan.stop
          ? await this.control.enqueue(
              map.id,
              {
                kind: 'stop',
                countdownSeconds: 30,
                idempotencyKey: randomUUID(),
                maintenance: false,
              },
              connection,
            )
          : undefined;
        if (stop) commandIds.push(stop.id);
        const commands = plan.blocked
          ? []
          : pluginUninstallCommands(map, plan.remaining, input.idempotencyKey, true, stop?.id);
        const queued = new Map(
          commands.map((command) => [command.payload.pluginId as PluginKey, command.id]),
        );
        for (const command of commands) {
          await this.db.put('commands', command, connection);
          commandIds.push(command.id);
        }
        uninstall.maps.push({
          id: map.id,
          name: map.name,
          hostId: map.hostId,
          clusterId: map.clusterId,
          stopId: stop?.id,
          plugins: pluginIds.map((pluginId) => {
            const commandId = queued.get(pluginId);
            if (commandId) return { pluginId, commandId };
            if (plan.blocked && plan.remaining.includes(pluginId))
              return { pluginId, blocked: plan.blocked };
            return { pluginId, skipped: true };
          }),
        });
      }
      await this.db.put(
        'plugin-requests',
        {
          id: input.idempotencyKey,
          fingerprint,
          commandIds,
          uninstall,
        },
        connection,
      );
      await this.control.audit(
        '批量卸载服务端插件',
        input.scopeId ?? '全部授权地图',
        '选择 ' + maps.length + ' 张地图，已提交 ' + commandIds.length + ' 项主机任务。',
        connection,
      );
    });
    return this.uninstallBatchResult(input.idempotencyKey);
  }

  async uninstallBatchResult(id: string): Promise<PluginBatchUninstallResult> {
    const batch = await this.db.get('plugin-requests', id);
    if (!batch?.uninstall) throw new BusinessError('NOT_FOUND', '批量卸载任务不存在。', 404);
    const instances = new Map((await this.db.list('instances')).map((map) => [map.id, map]));
    const visible = batch.uninstall.maps.filter((map) =>
      allowed(archiveAction, instanceTarget(instances.get(map.id) ?? map)),
    );
    if (!visible.length)
      throw new BusinessError('WORKSPACE_FORBIDDEN', '你没有查看此任务的权限。', 403);
    const ids = visible.flatMap((map) => [
      ...(map.stopId ? [map.stopId] : []),
      ...map.plugins.flatMap((item) => ('commandId' in item ? [item.commandId] : [])),
    ]);
    const commands = new Map(
      (await this.db.commandsByIds(ids)).map((command) => [command.id, command]),
    );
    return {
      id,
      scopeId: batch.uninstall.scopeId,
      maps: visible.map(({ id, name, stopId, plugins }) => {
        const stop = stopId ? commands.get(stopId) : undefined;
        return {
          id,
          name,
          stop: stop ? { status: stop.status, progress: stop.progress, error: stop.error } : null,
          plugins: plugins.map((item) => {
            const { pluginId } = item;
            if ('skipped' in item) return { pluginId, status: 'skipped' };
            if ('blocked' in item) return { pluginId, status: 'blocked', message: item.blocked };
            const command = commands.get(item.commandId);
            if (!command) return { pluginId, status: 'failed', message: '卸载任务记录不存在。' };
            if (command.status === 'succeeded')
              return {
                pluginId,
                status: command.result?.backupPath === null ? 'skipped' : 'removed',
              };
            if (command.status === 'failed' || command.status === 'cancelled')
              return { pluginId, status: 'failed', message: command.error ?? command.progress };
            const dependency = stopId ? uninstallStopState(command, stop) : null;
            if (dependency?.status === 'failed')
              return { pluginId, status: 'failed', message: dependency.error };
            return command.status === 'queued'
              ? { pluginId, status: 'queued' }
              : { pluginId, status: 'running', message: command.progress };
          }),
        };
      }),
    };
  }

  async download(hostId: string, commandId: string, pluginId: PluginKey, response: Response) {
    const task = await this.db.get('commands', commandId);
    if (task?.hostId !== hostId || task.kind !== 'install-plugins' || task.status !== 'executing')
      throw new BusinessError('PLUGIN_TASK_NOT_FOUND', '没有可下载的插件任务。', 404);
    const plan = parse(pluginPlanSchema, task.payload);
    const archive = plan.items.find((item) => item.pluginId === pluginId)?.archive;
    if (!archive) throw new BusinessError('PLUGIN_PACKAGE_MISSING', '任务没有此安装包。', 404);
    const builtin = archive.id === 'builtin' ? await this.builtinPackage() : null;
    const path =
      archive.id === 'builtin'
        ? builtin?.archive.sha256 === archive.sha256
          ? builtin.path
          : null
        : this.archivePath(archive.id);
    const file = path ? await open(path, 'r').catch(() => null) : null;
    if (!file)
      throw new BusinessError(
        'PLUGIN_PACKAGE_CHANGED',
        '安装包已更换或缺失，请重新提交安装。',
        409,
      );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size !== archive.size)
        throw new BusinessError('PLUGIN_PACKAGE_CHANGED', '安装包大小已变化，请重新导入。', 409);
      response.set({
        'Content-Type': 'application/zip',
        'Content-Length': String(archive.size),
        'Cache-Control': 'no-store',
      });
      await pipeline(file.createReadStream(), response);
    } finally {
      await file.close();
    }
  }
}

@Controller('server-plugins')
export class ServerPluginsController {
  constructor(@Inject(ServerPluginsService) private readonly plugins: ServerPluginsService) {}

  @Get() view() {
    return this.plugins.view();
  }

  @Post('install') install(@Body() body: unknown) {
    return this.plugins.enqueue(parse(pluginInstallSchema, body));
  }

  @Post('uninstall/batch') uninstallBatch(@Body() body: unknown) {
    return this.plugins.uninstallBatch(parse(pluginBatchUninstallSchema, body));
  }

  @Get('uninstall/batch/:id') uninstallBatchResult(@Param('id') id: string) {
    return this.plugins.uninstallBatchResult(parse(z.uuid(), id));
  }

  @Post('uninstall') uninstall(@Body() body: unknown) {
    return this.plugins.uninstall(parse(pluginUninstallRequestSchema, body));
  }

  @Post('packages/:branch/:pluginId') upload(
    @Param('branch') branch: string,
    @Param('pluginId') pluginId: string,
    @Req() request: Request,
  ) {
    const name = parse(
      z
        .string()
        .min(1)
        .max(180)
        .refine(
          (name) => !/[\\/]/u.test(name) && [...name].every((char) => char.charCodeAt(0) >= 32),
        ),
      request.query.name,
    );
    return this.plugins.upload(
      parse(pluginBranchSchema, branch),
      parse(z.union([pluginIdSchema, z.literal('custom')]), pluginId),
      name,
      request,
    );
  }

  @Delete('packages/:branch/:pluginId') remove(
    @Param('branch') branch: string,
    @Param('pluginId') pluginId: string,
  ) {
    return this.plugins.removePackage(
      parse(pluginBranchSchema, branch),
      parse(pluginKeySchema, pluginId),
    );
  }
}

@Public()
@UseGuards(AgentGuard)
@Controller('agent/server-plugins')
export class AgentServerPluginsController {
  constructor(@Inject(ServerPluginsService) private readonly plugins: ServerPluginsService) {}

  @Get('tasks/:id/:pluginId') download(
    @Param('id') id: string,
    @Param('pluginId') pluginId: string,
    @Req() request: AgentRequest,
    @Res() response: Response,
  ) {
    return this.plugins.download(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(pluginKeySchema, pluginId),
      response,
    );
  }
}
