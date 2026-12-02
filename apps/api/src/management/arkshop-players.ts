import type { EconomyLink, Instance, Json, PlayerPresence } from '@ark-control/common';

const jsonObject = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

export function isAssignableVipGroup(group: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(group) && !/admin|default|everyone/i.test(group);
}

function rewardGroups(config: Record<string, Json> | undefined) {
  const general = jsonObject(config?.General);
  const rewards = jsonObject(general?.TimedPointsReward);
  const groups = jsonObject(rewards?.Groups);
  return groups ? Object.keys(groups).filter(isAssignableVipGroup) : null;
}

export function arkShopVipGroups(
  config: Record<string, Json> | undefined,
  links: readonly (Pick<EconomyLink, 'config'> | null)[],
  legacy: readonly string[],
): string[] {
  const groups = rewardGroups(config);
  if (groups) return groups;
  const hostGroups = links
    .map((link) => rewardGroups(link?.config))
    .filter((keys) => keys !== null);
  return hostGroups.length ? [...new Set(hostGroups.flat())] : legacy.filter(isAssignableVipGroup);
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
