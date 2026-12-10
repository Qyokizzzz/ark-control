import { randomUUID } from 'node:crypto';
import {
  activeMapStart,
  commandPermission,
  instanceTarget,
  isHostOnline,
  validatePortAllocation,
} from '@ark-control/common';
import type { Command, Host, Instance, MapStartJob, StartMapBatchInput } from '@ark-control/common';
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
    const createdAt = nowIso();
    for (const [order, id] of input.instanceIds.entries()) {
      const instance = instances.get(id);
      if (!instance) throw new BusinessError('NOT_FOUND', '所选地图已删除，请刷新地图列表。', 404);
      const target = instanceTarget(instance);
      requireAccess(commandPermission.start, target);
      const current = await db.get('map-start-jobs', id, connection);
      if (current && activeMapStart(current)) {
        queued.push(current);
        continue;
      }
      if (
        ['running', 'starting'].includes(instance.status) ||
        commands.some((command) => command.instanceId === id && startKinds.includes(command.kind))
      )
        continue;
      let error: string | null = null;
      const prepareMissing = input.prepareMissing && allowed(commandPermission.install, target);
      if (!instance.installed && !prepareMissing)
        error = input.prepareMissing
          ? '你没有准备此地图服务端的权限。'
          : '请先准备此地图的服务端文件。';
      const job: MapStartJob = {
        id,
        hostId: instance.hostId,
        clusterId: instance.clusterId,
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
        if (activeCommand(item)) return true;
        const host = byHost.get(item.hostId);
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
    if (instance.status === 'running') {
      await finish(job, 'succeeded');
      continue;
    }
    if (!isHostOnline(host)) {
      await finish(job, 'failed', '主机助手未在线，请先恢复连接，再重试。');
      continue;
    }
    if (blockedHosts.has(job.hostId) || activeMaps.has(job.id)) continue;
    if (instance.pid) {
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
    const kind = instance.installed ? 'start' : 'install';
    try {
      const task = await control.enqueue(
        job.id,
        {
          kind,
          countdownSeconds: 0,
          idempotencyKey: randomUUID(),
          maintenance: false,
        },
        connection,
      );
      await db.put(
        'map-start-jobs',
        {
          ...job,
          commandId: task.id,
          status: kind === 'install' ? 'preparing' : 'starting',
          error: null,
        },
        connection,
      );
      blockedHosts.add(job.hostId);
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
      if (['INSTANCE_BUSY', 'FILES_BUSY', 'MANAGEMENT_BUSY'].includes(error.code)) continue;
      await finish(job, 'failed', error.message);
    }
  }
  return queueHosts;
}
