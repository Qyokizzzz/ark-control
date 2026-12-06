import type { ManagedPlayer, PlayerMapProfile } from '@ark-control/common';

export function mergePlayerMapProfile(
  player: ManagedPlayer,
  instanceId: string,
  observedAt: string,
  fields: {
    gameName?: string;
    tribe?: NonNullable<PlayerMapProfile['tribe']>['value'];
  },
) {
  const previous = player.mapProfiles?.[instanceId];
  const next = { ...previous };
  if (fields.gameName && (!previous?.gameName || previous.gameName.observedAt <= observedAt))
    next.gameName = { value: fields.gameName, observedAt };
  if (fields.tribe !== undefined && (!previous?.tribe || previous.tribe.observedAt <= observedAt))
    next.tribe = { value: fields.tribe, observedAt };
  return next.gameName || next.tribe
    ? { ...player.mapProfiles, [instanceId]: next }
    : player.mapProfiles;
}
