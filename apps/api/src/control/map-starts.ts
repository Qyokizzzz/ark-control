import { randomUUID } from 'node:crypto';
import {
  PARALLEL_MAPS_FEATURE,
  activeMapStart,
  canTerminateStartup,
  commandPermission,
  instanceTarget,
  isHostOnline,
  validatePortAllocation,
} from '@ark-control/common';
import type {
  Command,
  Host,
  Instance,
  MapStartJob,
  MapStopBatchResult,
  StartMapBatchInput,
  StopMapBatchInput,
} from '@ark-control/common';
import { BusinessError, Database } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { allowed, requireAccess } from '@/workspaces/access';
import { activeCommand, nowIso } from './control.service';
import type { ControlService } from './control.service';

const startKinds = ['start', 'restart'];
const hostWork = [...startKinds, 'install', 'update'];

export async function queueMapStarts(
  db: Database,
  input: StartMapBatchInput,
): Promise<MapStartJob[]> {
  return db.transaction(async (connection) => {
    const commands = await db.inStates(
      'commands',
      ['queued', 'leased', 'executing', 'cancelling'],
      connection,
    );
    const instances = new Map(
      (await db.list('instances', connection)).map((item) => [item.id, item]),
    );
    const queued: MapStartJob[] = [];
    const batchId = input.batchId ?? randomUUID();
    const createdAt = nowIso();
    const restartIds = new Set(input.restartIds);
    for (const [order, id] of input.instanceIds.entries()) {
      const instance = instances.get(id);
      if (!instance) throw new BusinessError('NOT_FOUND', '所选地图已删除，请刷新地图列表。', 404);
      const target = instanceTarget(instance);
      const restart = restartIds.has(id);
      requireAccess(commandPermission[restart ? 'restart' : 'start'], target);
      const current = await db.get('map-start-jobs', id, connection);
      if (
        current &&
        (activeMapStart(current) || (input.batchId && current.batchId === input.batchId))
      ) {
        if ((current.kind === 'restart') === restart) queued.push(current);
        continue;
      }
      if (
        instance.status === 'starting' ||
        (!restart && instance.status === 'running') ||
        commands.some((command) => command.instanceId === id && startKinds.includes(command.kind))
      )
        continue;
      let error: string | null = null;
      const prepareMissing =
        !restart && input.prepareMissing && allowed(commandPermission.install, target);
      if (restart && !instance.pid && instance.status !== 'running')
        error = '地图运行状态已变化，请重新选择操作。';
      else if (!instance.installed && !prepareMissing)
        error =
          input.prepareMissing && !restart
            ? '你没有准备此地图服务端的权限。'
            : '请先准备此地图的服务端文件。';
      const job: MapStartJob = {
        id,
        hostId: instance.hostId,
        clusterId: instance.clusterId,
        ...(restart ? { kind: 'restart', countdownSeconds: input.countdownSeconds } : {}),
        batchId,
        prepareMissing,
        createdAt,
        order,
        status: error ? 'failed' : 'queued',
        commandId: null,
        error,
      };
      await db.put('map-start-jobs', job, connection);
      queued.push(job);
    }
    return queued;
  });
}

export async function queueMapStops(
  db: Database,
  control: Pick<ControlService, 'enqueue'>,
  { targets, countdownSeconds }: StopMapBatchInput,
): Promise<MapStopBatchResult[]> {
  const results: MapStopBatchResult[] = [];
  for (const { instanceId: id, idempotencyKey } of targets) {
    try {
      const result = await db.transaction(async (connection): Promise<MapStopBatchResult> => {
        const instance = await db.get('instances', id, connection);
        if (!instance)
          throw new BusinessError('NOT_FOUND', '所选地图已删除，请刷新地图列表。', 404);
        requireAccess(commandPermission.stop, instanceTarget(instance));
        const previous = await db.findIdempotentCommand(idempotencyKey, connection);
        // A retry may arrive after the original command has already stopped the map.
        let terminate =
          previous?.kind === 'force-stop' && previous.payload.terminateStartup === true;
        if (!previous && instance.status !== 'running') {
          const active = (
            await db.inStates(
              'commands',
              ['queued', 'leased', 'executing', 'cancelling'],
              connection,
            )
          ).filter((command) => command.instanceId === id);
          terminate = active.length <= 1 && canTerminateStartup(instance, active[0]);
        }
        if (
          !previous &&
          !terminate &&
          !instance.pid &&
          ['stopped', 'error'].includes(instance.status)
        ) {
          const job = await db.get('map-start-jobs', id, connection);
          if (
            !(job && activeMapStart(job)) &&
            !(instance.autoRestart && instance.desiredState === 'running')
          )
            return { id, status: 'skipped' };
        }
        const command = await control.enqueue(
          id,
          {
            kind: terminate ? 'force-stop' : 'stop',
            terminateStartup: terminate,
            countdownSeconds,
            idempotencyKey,
            maintenance: false,
          },
          connection,
        );
        return { id, status: 'submitted', command };
      });
      results.push(result);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      results.push({ id, status: 'failed', error: error.message });
    }
  }
  return results;
}

export async function advanceMapStarts(
  db: Database,
  control: Pick<ControlService, 'enqueue'>,
  inventory: { instances: Instance[]; hosts: Host[]; commands: Command[] },
  connection: Connection,
): Promise<Set<string>> {
  const jobs = await db.inStates('map-start-jobs', ['queued', 'preparing', 'starting'], connection);
  if (!jobs.length) return new Set();
  const { instances, hosts, commands } = inventory;
  const maps = new Map(instances.map((item) => [item.id, item]));
  const byHost = new Map(hosts.map((item) => [item.id, item]));
  const byCommand = new Map(commands.map((item) => [item.id, item]));
  // Wait for a resource sample after a confirmed launch before budgeting the next map.
  const blockedHosts = new Set(
    commands
      .filter((item) => {
        if (!hostWork.includes(item.kind)) return false;
        const host = byHost.get(item.hostId);
        if (host?.features?.includes(PARALLEL_MAPS_FEATURE) && startKinds.includes(item.kind))
          return false;
        if (activeCommand(item)) return true;
        return (
          item.status === 'succeeded' &&
          !!item.completedAt &&
          isHostOnline(host) &&
          item.completedAt > (host?.lastSeenAt ?? '')
        );
      })
      .map((item) => item.hostId),
  );
  const queueHosts = new Set(jobs.map((item) => item.hostId));
  const activeMaps = new Set(commands.filter(activeCommand).map((item) => item.instanceId));
  const finish = (
    job: MapStartJob,
    status: 'succeeded' | 'failed' | 'cancelled',
    error: string | null = null,
  ) => db.put('map-start-jobs', { ...job, status, error }, connection);

  for (const job of jobs.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) || a.order - b.order || a.id.localeCompare(b.id),
  )) {
    const instance = maps.get(job.id);
    if (!instance || instance.hostId !== job.hostId || instance.clusterId !== job.clusterId) {
      await finish(job, 'failed', '地图已删除或更换主机、互通组，请重新提交。');
      continue;
    }
    const host = byHost.get(job.hostId);
    if (job.commandId) {
      const task = byCommand.get(job.commandId);
      if (task && activeCommand(task)) continue;
      if (task?.status !== 'succeeded') {
        await finish(
          job,
          task?.status === 'cancelled' ? 'cancelled' : 'failed',
          task?.error ??
            (task?.status === 'cancelled' ? '地图操作已取消。' : '地图操作没有返回成功回执。'),
        );
        continue;
      }
      if (job.status === 'starting') {
        await finish(job, 'succeeded');
        continue;
      }
      if (!instance.installed || instance.status === 'installing') {
        const elapsed = Date.now() - Date.parse(task.completedAt ?? nowIso());
        if (isHostOnline(host) && elapsed < 60_000) {
          blockedHosts.add(job.hostId);
          continue;
        }
        await finish(job, 'failed', '准备服务端后未收到文件就绪状态，请检查主机助手。');
        continue;
      }
    }
    if (instance.status === 'running' && job.kind !== 'restart') {
      await finish(job, 'succeeded');
      continue;
    }
    if (!isHostOnline(host)) {
      await finish(job, 'failed', '主机助手未在线，请先恢复连接，再重试。');
      continue;
    }
    if (blockedHosts.has(job.hostId) || activeMaps.has(job.id)) continue;
    if (instance.pid && job.kind !== 'restart') {
      await finish(job, 'failed', '地图进程仍在运行，请先查看启动日志或终止旧进程。');
      continue;
    }
    if (!instance.installed && !job.prepareMissing) {
      await finish(job, 'failed', '请先准备此地图的服务端文件。');
      continue;
    }
    const conflict = validatePortAllocation(instance, instances);
    if (conflict) {
      await finish(job, 'failed', conflict);
      continue;
    }
    const kind = job.kind ?? (instance.installed ? 'start' : 'install');
    try {
      const task = await control.enqueue(
        job.id,
        {
          kind,
          countdownSeconds: kind === 'restart' ? (job.countdownSeconds ?? 30) : 0,
          idempotencyKey: randomUUID(),
          maintenance: false,
        },
        connection,
        'batch',
        job.batchId,
      );
      await db.put(
        'map-start-jobs',
        {
          ...job,
          commandId: task.id,
          waitReason: undefined,
          status: kind === 'install' ? 'preparing' : 'starting',
          error: null,
        },
        connection,
      );
      activeMaps.add(job.id);
      if (kind === 'install' || !host?.features?.includes(PARALLEL_MAPS_FEATURE))
        blockedHosts.add(job.hostId);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      if (error.code === 'START_CAPACITY_WAIT') {
        if (job.status !== 'queued' || job.waitReason !== error.message)
          await db.put(
            'map-start-jobs',
            { ...job, status: 'queued', commandId: null, error: null, waitReason: error.message },
            connection,
          );
        continue;
      }
      if (['INSTANCE_BUSY', 'FILES_BUSY', 'MANAGEMENT_BUSY'].includes(error.code)) continue;
      await finish(job, 'failed', error.message);
    }
  }
  return queueHosts;
}
