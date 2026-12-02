import { describe, expect, it } from 'vitest';
import {
  dinoGrantSpecSchema,
  dinoLevel,
  dinoPointBudget,
  getDinoGrantSpecies,
} from './dino-grants';

const type = 'bionicstego_character_bp';
const points = {
  health: 254,
  stamina: 0,
  oxygen: 0,
  food: 0,
  weight: 157,
  melee: 0,
  speed: 0,
  crafting: 0,
};

describe('Dino grant allocation', () => {
  it('makes 411 assigned points a level 412 creature at the default cap', () => {
    expect(dinoPointBudget(500)).toBe(411);
    expect(dinoLevel(points)).toBe(412);
    expect(
      dinoGrantSpecSchema.safeParse({ speciesId: type, levelCap: 500, stats: points }).success,
    ).toBe(true);
    expect(
      dinoGrantSpecSchema.safeParse({
        speciesId: type,
        levelCap: 500,
        stats: { ...points, weight: 158 },
      }).success,
    ).toBe(false);
  });

  it('allows one point for every level of extra cap and checks per-stat limits', () => {
    const expanded = { ...points, weight: 207 };
    expect(dinoPointBudget(550)).toBe(461);
    expect(dinoLevel(expanded)).toBe(462);
    expect(
      dinoGrantSpecSchema.safeParse({ speciesId: type, levelCap: 550, stats: expanded }).success,
    ).toBe(true);
    expect(
      dinoGrantSpecSchema.safeParse({
        speciesId: type,
        levelCap: 550,
        stats: { ...expanded, health: 255, weight: 206 },
      }).success,
    ).toBe(false);
    expect(
      dinoGrantSpecSchema.safeParse({ speciesId: type, levelCap: 411, stats: points }).success,
    ).toBe(false);
  });

  it('rejects unknown species and points in an unavailable stat', () => {
    const manta = getDinoGrantSpecies('manta_character_bp')!;
    expect(manta.stats).not.toContain('oxygen');
    const aquatic = { ...points, health: 253, oxygen: 1 };
    expect(
      dinoGrantSpecSchema.safeParse({ speciesId: manta.id, levelCap: 500, stats: aquatic }).success,
    ).toBe(false);
    expect(
      dinoGrantSpecSchema.safeParse({ speciesId: 'not-a-creature', levelCap: 500, stats: points })
        .success,
    ).toBe(false);
  });
});
