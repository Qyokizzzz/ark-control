import { describe, expect, it } from 'vitest';
import { applyClusterPreset, clusterGameConfig, gameConfigSchema } from '@ark-control/common';
import type { ClusterPresetGroup } from '@ark-control/common';
import {
  defaultChoice,
  systemChoice,
  presetForCreation,
  presetLabel,
  workspacePresets,
} from './workspace-presets';

function group(id: string, harvest: number): ClusterPresetGroup {
  const common = {
    clusterId: id,
    branch: 'public' as const,
    name: '配置 1',
    revision: 'rev',
    createdAt: '',
    updatedAt: '',
  };
  return {
    id,
    branch: 'public',
    serverNamePrefix: '',
    mapCount: 0,
    canJoin: true,
    canSave: true,
    canManagePlugins: false,
    canManageAdmin: false,
    presets: [
      {
        ...common,
        id: id + '-game',
        kind: 'game',
        config: clusterGameConfig(gameConfigSchema.parse({ harvest })),
      },
      { ...common, id: id + '-mods', kind: 'mods', modIds: ['731604991'] },
    ],
  };
}
describe('workspace preset selection', () => {
  const groups = [group('local', 50), group('prod', 10)];
  it('labels same-named presets, prioritizes the destination and keeps source data separate', () => {
    const list = workspacePresets(groups, 'prod', 'game');
    expect(list.presets.map(presetLabel)).toEqual(['prod · 配置 1', 'local · 配置 1']);
    expect(presetForCreation(list, defaultChoice)?.id).toBe('prod-game');
    expect(presetForCreation(list, systemChoice)).toBeUndefined();
    const source = presetForCreation(list, 'local-game')!;
    const target = gameConfigSchema.parse({ sessionName: '正式服', modIds: ['123'] });
    expect(applyClusterPreset(target, source)).toMatchObject({
      sessionName: '正式服',
      modIds: ['123'],
      harvest: 50,
    });
    expect(presetForCreation(list, 'local-mods')).toBeUndefined();
  });
  it.each(['new', ''])(
    'allows explicit selection but never defaults to another group for "%s"',
    (id) => {
      const list = workspacePresets(groups, id, 'mods');
      expect(presetForCreation(list, defaultChoice)).toBeUndefined();
      expect(presetForCreation(list, 'local-mods')).toMatchObject({ modIds: ['731604991'] });
      expect(presetForCreation(list, 'missing')).toBeUndefined();
    },
  );
});
