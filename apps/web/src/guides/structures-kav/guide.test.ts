import { expect, it } from 'vitest';
import { entries, findEntries, sources } from './index';
it('keeps stable share links and source references', () => {
  expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  for (const e of entries) {
    if (e.id.startsWith('manual-')) {
      expect(e.title).toBeTruthy();
      expect(e.name).toBeTruthy();
    } else expect(e.steps.length).toBeGreaterThan(1);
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

it('indexes the complete Kav manual', () => {
  expect(entries.filter((e) => e.id.startsWith('manual-'))).toHaveLength(331);
  for (const term of [
    '温室双开门框',
    'Kav Greenhouse Double Doorframe',
    '浮空地基',
    'Kav Propagator',
    '染料坊',
    '行星护盾',
  ])
    expect(findEntries(term).some((e) => e.id.startsWith('manual-'))).toBe(true);
});
