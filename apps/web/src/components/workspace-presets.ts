import type { ClusterPreset, ClusterPresetGroup } from '@ark-control/common';

// The API already restricts the catalog to presets this workspace member can read.
export function workspacePresets(
  groups: ClusterPresetGroup[],
  clusterId: string,
  kind: ClusterPreset['kind'],
) {
  const local: ClusterPreset[] = [];
  const others: ClusterPreset[] = [];
  for (const group of groups) {
    const target = group.id === clusterId ? local : others;
    for (const preset of group.presets) {
      if (preset.kind === kind) target.push(preset);
    }
  }
  return { presets: [...local, ...others], localDefault: local[0] };
}

export function presetLabel(preset: ClusterPreset) {
  return `${preset.clusterId} · ${preset.name}`;
}

export const defaultChoice = 'group-default';
export const systemChoice = 'system-default';

export function presetForCreation(
  { presets, localDefault }: ReturnType<typeof workspacePresets>,
  choice: string | boolean | undefined,
) {
  if (!choice || choice === defaultChoice) return localDefault;
  if (choice === systemChoice) return undefined;
  return presets.find((preset) => preset.id === choice);
}
