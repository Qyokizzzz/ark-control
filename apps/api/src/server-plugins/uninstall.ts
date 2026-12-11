import { randomUUID } from 'node:crypto';
import { gameBranch } from '@ark-control/common';
import type { Command, Instance, PluginKey } from '@ark-control/common';
import { newInstanceCommand } from '@/control/lifecycle';

export interface UninstallBatchRecord {
  scopeId?: string;
  maps: (Pick<Instance, 'id' | 'name' | 'hostId' | 'clusterId'> & {
    stopId?: string;
    plugins: ({ pluginId: PluginKey } & (
      { commandId: string } | { blocked: string } | { skipped: true }
    ))[];
  })[];
}

export function pluginUninstallCommands(
  map: Instance,
  pluginIds: PluginKey[],
  operationId: string,
  batch = pluginIds.length > 1,
  stopId?: string,
) {
  return pluginIds.map((pluginId) =>
    newInstanceCommand(
      map,
      { kind: 'uninstall-plugin', idempotencyKey: batch ? randomUUID() : operationId },
      {
        branch: gameBranch(map.branch),
        pluginId,
        ...(batch ? { uninstallBatchId: operationId } : {}),
        ...(stopId ? { uninstallAfterStop: stopId } : {}),
      },
    ),
  );
}

export function uninstallStopState(command: Command, stop?: Command | null) {
  if (
    !stop ||
    stop.kind !== 'stop' ||
    stop.id !== command.payload.uninstallAfterStop ||
    stop.instanceId !== command.instanceId ||
    stop.hostId !== command.hostId
  )
    return { status: 'failed', error: '停服任务不存在，已停止卸载。' } as const;
  if (['queued', 'leased', 'executing', 'cancelling'].includes(stop.status))
    return { status: 'waiting' } as const;
  if (stop.status === 'succeeded' && stop.result?.stopped === true)
    return { status: 'ready' } as const;
  return {
    status: 'failed',
    error:
      stop.status === 'cancelled'
        ? '停服已取消，插件未卸载。'
        : (stop.error ?? '未确认正常停服，插件未卸载。'),
  } as const;
}
