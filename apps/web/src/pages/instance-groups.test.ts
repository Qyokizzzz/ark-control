import { describe, it, expect } from 'vitest';
import { groupInstances, selectedGroup } from './instance-groups';

const maps = [
  { id: 'c', clusterId: 'prod10', createdAt: '2026-12-03' },
  { id: 'b', clusterId: 'prod2', createdAt: '2026-12-02' },
  { id: 'solo', clusterId: '', createdAt: '2026-12-04' },
  { id: 'a', clusterId: 'prod2', createdAt: '2026-12-02' },
  { id: 'd', clusterId: 'prod2', createdAt: '2026-12-03' },
];

describe('map management groups', () => {
  it('keeps the same group and map order across polling changes', () => {
    const groups = groupInstances(maps);
    expect(groupInstances([...maps].reverse())).toEqual(groups);
    expect(groups.map((group) => group.id)).toEqual(['prod2', 'prod10', '']);
    expect(selectedGroup(groups, null)?.maps.map((m) => m.id)).toEqual(['d', 'a', 'b']);
  });
  it('selects one group or standalone maps without including peers', () => {
    const groups = groupInstances(maps);
    expect(selectedGroup(groups, 'prod10')?.maps.map((m) => m.id)).toEqual(['c']);
    expect(selectedGroup(groups, '')?.maps.map((m) => m.id)).toEqual(['solo']);
  });
  it('falls back after the last member is removed and handles an empty workspace', () => {
    expect(selectedGroup(groupInstances(maps.slice(1)), 'prod10')?.id).toBe('prod2');
    expect(selectedGroup(groupInstances([]), 'prod10')).toBeUndefined();
  });
});
