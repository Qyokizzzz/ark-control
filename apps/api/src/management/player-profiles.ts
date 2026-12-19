import type { ManagedPlayer, PlayerMapProfile } from '@ark-control/common';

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
  const previous = player.mapProfiles?.[instanceId];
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
