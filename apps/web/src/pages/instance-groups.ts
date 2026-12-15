import type { Instance } from '@ark-control/common';

type MapIdentity = Pick<Instance, 'clusterId' | 'id' | 'createdAt'>;

export function groupInstances<T extends MapIdentity>(instances: readonly T[]) {
  const byCluster = new Map<string, T[]>();
  for (const map of instances) {
    const id = map.clusterId || '';
    const members = byCluster.get(id) ?? [];
    members.push(map);
    byCluster.set(id, members);
  }
  return [...byCluster]
    .map(([id, maps]) => ({
      id,
      maps: maps.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)),
    }))
    .sort(
      (a, b) =>
        Number(!a.id) - Number(!b.id) ||
        a.id.localeCompare(b.id, 'zh-CN', { numeric: true }) ||
        a.id.localeCompare(b.id),
    );
}

export function selectedGroup<T extends MapIdentity>(
  groups: { id: string; maps: T[] }[],
  preferred: string | null,
) {
  return groups.find((group) => group.id === preferred) ?? groups[0];
}
