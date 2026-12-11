import { randomUUID } from 'node:crypto';
import {
  activeManagement,
  ARKSHOP_SHARED_WALLET_FEATURE,
  gameBranch,
  isHostOnline,
  playerScope,
} from '@ark-control/common';
import type { ArkShopWalletBinding, Host, Instance, ManagementTask } from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure';

export async function queueGroupWallet(
  db: Database,
  scopeId: string,
  maps: Instance[],
  hosts: Map<string, Host>,
  previous: ArkShopWalletBinding | null,
  connection: Connection,
  retry = false,
) {
  if (previous?.groupWallet) {
    if (
      previous.engine === 'sqlite' ||
      (await db.get('arkshop-wallet-connections', scopeId, connection))?.signature ===
        previous.signature
    )
      return null;
  }
  const members = maps.filter((map) => playerScope(map) === scopeId);
  const candidates = (
    retry ? members : members.filter((map) => map.plugins?.installed.includes('arkshop'))
  ).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  if (!candidates.length && !previous?.instanceId && !previous?.groupWallet) return null;

  const tasks = await db.listBy('management-tasks', 'scopeId', scopeId, connection);
  const unfinished = tasks.find((task) => task.kind === 'wallet-bind' && activeManagement(task));
  if (unfinished) return unfinished;
  if (
    tasks.some(
      (task) =>
        ['coins', 'sync'].includes(task.kind) &&
        (activeManagement(task) || (task.kind === 'coins' && task.status === 'uncertain')),
    )
  )
    return null;

  const hostIds = [...new Set(previous ? [previous.hostId] : candidates.map((map) => map.hostId))];
  const hostId = hostIds.find((id) => {
    const host = hosts.get(id);
    return (
      isHostOnline(host) &&
      host?.features?.includes(ARKSHOP_SHARED_WALLET_FEATURE) &&
      (retry ||
        !tasks.some(
          (task) =>
            task.kind === 'wallet-bind' &&
            task.hostId === id &&
            task.payload.groupWallet === true &&
            Date.now() - Date.parse(task.createdAt) < 120_000,
        ))
    );
  });
  if (!hostId) return null;
  const source = candidates.find((map) => map.id === previous?.instanceId) ?? candidates[0];
  const mapIds = candidates.filter((map) => map.hostId === hostId).map((map) => map.id);
  if (previous?.instanceId && previous.hostId === hostId) mapIds.unshift(previous.instanceId);
  if (!mapIds.length && !previous?.groupWallet) return null;
  const id = randomUUID();
  const task: ManagementTask = {
    id,
    kind: 'wallet-bind',
    scopeId,
    hostId,
    instanceId: '',
    steamId: null,
    payload: {
      groupWallet: true,
      mapIds: [...new Set(mapIds)],
      shared: members.length > 1,
      crossHost: members.some((map) => map.hostId !== hostId),
      ...(previous ? { expectedSignature: previous.signature } : {}),
      scopeName: source
        ? source.clusterId || `独立服 · ${source.name}`
        : (previous?.scopeName ?? scopeId.slice(scopeId.indexOf(':') + 1)),
      branch: source ? gameBranch(source.branch) : (previous?.branch ?? 'public'),
    },
    idempotencyKey: id,
    status: 'queued',
    progress: '等待主机助手保存互通组账本连接',
    result: null,
    error: null,
    leaseUntil: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  await db.put('management-tasks', task, connection);
  return task;
}
