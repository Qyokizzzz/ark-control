import type { ManagedPlayer, Instance, Json, PlayerPresence } from '@ark-control/common';

const jsonObject = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

export function isAssignableVipGroup(group: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(group) && !/admin|default|everyone/i.test(group);
}

function rewardGroups(config: Record<string, Json> | undefined) {
  const general = jsonObject(config?.General);
  const rewards = jsonObject(general?.TimedPointsReward);
  const groups = jsonObject(general?.Permissions) ?? jsonObject(rewards?.Groups);
  return groups ? Object.keys(groups).filter(isAssignableVipGroup) : null;
}

export function arkShopVipGroups(
  config: Record<string, Json> | undefined,
  defaults: readonly string[],
): string[] {
  return rewardGroups(config) ?? defaults.filter(isAssignableVipGroup);
}

export function preferredPlayerMap(
  running: Instance[],
  presence: PlayerPresence[],
  steamId: string | undefined,
  now = Date.now(),
  lastMapId?: string | null,
): Instance | undefined {
  if (running.length < 2 || !steamId) return running[0];
  const maps = new Map(running.map((instance) => [instance.id, instance]));
  const latest = presence
    .filter(
      (sample) =>
        maps.has(sample.instanceId) &&
        Math.abs(now - Date.parse(sample.sampledAt)) < 60000 &&
        sample.players.some((player) => player.steamId === steamId),
    )
    .sort((a, b) => Date.parse(b.sampledAt) - Date.parse(a.sampledAt))[0];
  return (latest && maps.get(latest.instanceId)) || maps.get(lastMapId ?? '') || running[0];
}

export function activeVipGroups(player: Pick<ManagedPlayer, 'vip'>, now = Date.now()) {
  return [
    'Default',
    ...(player.vip ?? [])
      .filter((entry) => !entry.expiresAt || Date.parse(entry.expiresAt) > now)
      .map((entry) => entry.group),
  ];
}
