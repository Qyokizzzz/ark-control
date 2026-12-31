import type { ManagedPlayer, PlayerMapProfile, SurvivorProfile } from '@ark-control/common';

type Observation = {
  id: string;
  name: string;
  mapId: string;
  at: string;
  uploaded?: boolean;
  tribe?: NonNullable<PlayerMapProfile['tribe']>['value'];
};

function observe(profiles: Record<string, SurvivorProfile>, event: Observation) {
  const { id, mapId, at, name, tribe, uploaded = false } = event;
  const old = profiles[id];
  const prior = old?.maps[mapId];
  const maps = { ...old?.maps };
  if (!prior || prior.observedAt <= at) {
    maps[mapId] = { observedAt: at, tribe: tribe === undefined ? prior?.tribe : tribe };
  } else if (prior.tribe === undefined && tribe !== undefined) {
    maps[mapId] = { ...prior, tribe };
  }
  // The upload and the last gameplay sample can share the same timestamp.
  if (!old || old.observedAt < at || (old.observedAt === at && (uploaded || !old.uploaded))) {
    profiles[id] = {
      id,
      name: name || old?.name || '',
      lastMapId: mapId,
      observedAt: at,
      uploaded,
      maps,
    };
  } else {
    profiles[id] = { ...old, maps, name: old.name || name };
  }
}

export function survivorProfiles(player: ManagedPlayer, event?: Observation) {
  const profiles = { ...player.survivors };
  // Seed from the old per-map snapshots before a new character replaces one.
  if (!player.survivors) {
    for (const [mapId, profile] of Object.entries(player.mapProfiles ?? {})) {
      if (!profile.character) continue;
      observe(profiles, {
        id: profile.character.value.id,
        mapId,
        at: profile.character.observedAt,
        name: profile.gameName?.value ?? '',
        tribe: profile.tribe?.value,
      });
    }
  }
  if (event) observe(profiles, event);
  return profiles;
}

export function mergePlayerMapProfile(
  player: ManagedPlayer,
  instanceId: string,
  observedAt: string,
  fields: {
    gameName?: string;
    character?: NonNullable<PlayerMapProfile['character']>['value'];
    tribe?: NonNullable<PlayerMapProfile['tribe']>['value'];
  },
) {
  const stored = player.mapProfiles?.[instanceId];
  const previous =
    fields.character &&
    stored?.character &&
    stored.character.value.id !== fields.character.id &&
    stored.character.observedAt <= observedAt
      ? undefined
      : stored;
  if (fields.character && stored?.character && stored.character.observedAt > observedAt)
    return player.mapProfiles;
  const next = { ...previous };
  if (fields.gameName && (!previous?.gameName || previous.gameName.observedAt <= observedAt))
    next.gameName = { value: fields.gameName, observedAt };
  if (fields.tribe !== undefined && (!previous?.tribe || previous.tribe.observedAt <= observedAt))
    next.tribe = { value: fields.tribe, observedAt };
  if (fields.character && (!previous?.character || previous.character.observedAt <= observedAt))
    next.character = { value: fields.character, observedAt };
  return next.gameName || next.tribe || next.character
    ? { ...player.mapProfiles, [instanceId]: next }
    : player.mapProfiles;
}
