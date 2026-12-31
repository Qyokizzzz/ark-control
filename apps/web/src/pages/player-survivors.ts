import type { ManagedPlayer } from '@ark-control/common';

export function playerSurvivors(player: ManagedPlayer) {
  const roles = Object.values(player.survivors ?? {}).sort(
    (a, b) => b.observedAt.localeCompare(a.observedAt) || a.id.localeCompare(b.id),
  );
  const online = player.onlineMaps[0];
  const mapId = online ?? player.lastMapId;
  const profile = mapId ? player.mapProfiles?.[mapId] : undefined;
  const mapped = roles.find(
    (role) => role.id === profile?.character?.value.id && role.lastMapId === mapId,
  );
  const current = online
    ? (mapped ?? roles.find((role) => role.lastMapId === online && !role.uploaded))
    : roles[0];
  const currentMapId = current?.lastMapId ?? mapId;
  const snapshot = currentMapId ? player.mapProfiles?.[currentMapId] : undefined;
  const same = !current || current.id === snapshot?.character?.value.id;
  const roleMap = current?.maps[current.lastMapId];
  const tribe =
    same && snapshot?.tribe && (!roleMap || snapshot.tribe.observedAt >= roleMap.observedAt)
      ? snapshot.tribe.value
      : roleMap?.tribe;
  return {
    roles,
    current,
    currentMapId,
    characterName:
      current?.name ||
      snapshot?.gameName?.value ||
      (currentMapId === player.lastMapId ? player.gameName : undefined),
    characterId: current?.id ?? (roles.length ? undefined : snapshot?.character?.value.id),
    tribe,
  };
}
