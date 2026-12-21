import { describe, it, expect } from 'vitest';
import { activeTribeRule, tribeRuleSchema, tribeProtectionSchema } from './tribe-protection';

describe('tribe protection', () => {
  const monday = Date.parse('2026-12-21T00:00:00+08:00') / 1000;
  const rule = { tribe: 0, days: 31, start: 0, end: 86400, enabled: true };
  it('stops at Saturday midnight in Beijing', () => {
    expect(activeTribeRule(rule, monday - 1)).toBe(false);
    expect(activeTribeRule(rule, monday)).toBe(true);
    expect(activeTribeRule(rule, monday + 5 * 86400 - 1)).toBe(true);
    expect(activeTribeRule(rule, monday + 5 * 86400)).toBe(false);
  });
  it('extends the selected start day across a weekend or week boundary', () => {
    for (const [days, midnight] of [
      [16, monday + 5 * 86400],
      [64, monday],
    ] as const) {
      const night = { ...rule, days, start: 86399, end: 2 };
      expect(activeTribeRule(night, midnight - 2)).toBe(false);
      expect(activeTribeRule(night, midnight - 1)).toBe(true);
      expect(activeTribeRule(night, midnight + 1)).toBe(true);
      expect(activeTribeRule(night, midnight + 2)).toBe(false);
    }
  });
  it('does not restart an expired or paused interval', () => {
    const once = { ...rule, days: 0, start: monday, end: monday + 1 };
    expect(activeTribeRule(once, monday)).toBe(true);
    expect(activeTribeRule(once, monday + 1)).toBe(false);
    expect(activeTribeRule(once, monday + 604800)).toBe(false);
    expect(activeTribeRule({ ...once, enabled: false }, monday)).toBe(false);
  });
  it('rejects invalid intervals and IDs and permits clearing a map', () => {
    for (const patch of [
      { tribe: -1 },
      { tribe: 2147483648 },
      { days: 128 },
      { start: 86400 },
      { end: 0 },
      { days: 0, start: 10, end: 9 },
      { start: 0.5 },
    ])
      expect(tribeRuleSchema.safeParse({ ...rule, ...patch }).success).toBe(false);
    expect(tribeProtectionSchema.parse({ revision: 1, rules: [] })).toEqual({
      revision: 1,
      rules: [],
    });
  });
});
