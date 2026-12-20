import { expect, it } from 'vitest';
import { entries, findEntries, sources } from './index';
it('keeps stable share links and source references', () => {
  expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  for (const e of entries) {
    expect(e.steps.length).toBeGreaterThan(1);
    expect(e.refs.length).toBeGreaterThan(0);
    for (const ref of e.refs) expect(sources[ref][1]).toMatch(/^https:/);
  }
});
it.each([
  ['一键拉取', 'pull'],
  ['回收建筑', 'pickup'],
  ['高级转移', 'advanced'],
  ['专用存储', 'dedicated'],
  ['孵蛋', 'hatchery'],
  ['留痕', 'nanny'],
  ['寻龙', 'scan'],
  ['拉不到材料', 'pull-help'],
  ['ＴＣＵ', 'tcu'],
  ['NANNY 供电', 'nanny'],
  ['保姆为什么不留痕', 'nanny'],
  ['S+ Hatchery', 'hatchery'],
  ['Kav 专用存储', 'dedicated'],
  ['multi-tool', 'tools'],
  ['低温仓 配种', 'propagator'],
  ['1%', 'hatchery'],
])('finds %s', (term, id) => {
  expect(findEntries(term).map((e) => e.id)).toContain(id);
});
it('combines category with full text', () => {
  expect(findEntries('Nanny', 'tek')).toEqual([]);
  expect(findEntries('Nanny', 'breed')[0]?.id).toBe('nanny');
  expect(findEntries('')).toHaveLength(entries.length);
});
