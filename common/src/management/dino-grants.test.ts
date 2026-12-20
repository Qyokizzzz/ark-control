import { describe, expect, it } from 'vitest';
import { INI_SECTIONS, MAX_TAME_LEVEL_CLAMP, gameIniIssue } from '../game-config';
import { gameConfigSchema } from '../schemas';
import {
  STRYDER_SPECIES_ID,
  defaultStryderRigs,
  dinoGrantSpecies,
  dinoLevel,
  dinoStatsSchema,
  getDinoGrantSpecies,
  needsUpdatedSoulGrant,
} from './dino-grants';
import {
  PLAYER_INVENTORY_SLOTS,
  getMaterialGrantItem,
  playerGrantReceiptSchema,
  playerGrantTicketSchema,
  grantInspectionInputSchema,
  materialGrantEstimate,
  materialGrantInputSchema,
  materialGrantItems,
  playerDinoGrantInputSchema,
  previewDinoGrant,
} from './player-grants';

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
const target = {
  scopeId: 'cluster:fixture',
  steamId: '76561198000000001',
  idempotencyKey: '93cc20d6-7fdf-4ba6-8925-55b46dcb6e4e',
};

describe('Player grants', () => {
  it.each([false, true])('keeps female=%s through grant validation', (female) => {
    const input = {
      ...target,
      speciesId: 'rex_character_bp',
      stats: points,
      inspectionId: target.idempotencyKey,
    };
    expect(playerDinoGrantInputSchema.parse({ ...input, female }).female).toBe(female);
    expect(playerDinoGrantInputSchema.safeParse({ ...input, female: String(female) }).success).toBe(
      false,
    );
    expect(playerDinoGrantInputSchema.parse(input).female).toBeUndefined();
  });

  it('requires a map inspection for dino grants and limits individual attribute points', () => {
    expect(dinoLevel(points)).toBe(412);
    expect(dinoStatsSchema.safeParse({ ...points, health: 255 }).success).toBe(false);
    const input = { ...target, speciesId: 'bionicstego_character_bp', stats: points };
    expect(playerDinoGrantInputSchema.safeParse({ ...input, levelCap: 500 }).success).toBe(false);
    expect(
      playerDinoGrantInputSchema.safeParse({ ...input, inspectionId: target.idempotencyKey })
        .success,
    ).toBe(true);
  });

  it('accepts Stryder rigs only for Stryders and excludes speed from new grants', () => {
    const input = {
      ...target,
      speciesId: STRYDER_SPECIES_ID,
      stats: points,
      inspectionId: target.idempotencyKey,
    };
    expect(defaultStryderRigs).toEqual({ head: 0, body: 3 });
    expect(
      playerDinoGrantInputSchema.parse({ ...input, stryderRigs: { head: 3, body: 2 } }).stryderRigs,
    ).toEqual({ head: 3, body: 2 });
    expect(
      playerDinoGrantInputSchema.safeParse({ ...input, stryderRigs: { head: 4, body: 2 } }).success,
    ).toBe(false);
    expect(
      playerDinoGrantInputSchema.safeParse({
        ...input,
        speciesId: 'rex_character_bp',
        stryderRigs: defaultStryderRigs,
      }).success,
    ).toBe(false);
    expect(
      playerDinoGrantInputSchema.safeParse({ ...input, stats: { ...points, speed: 1 } }).success,
    ).toBe(false);
    expect(previewDinoGrant(getDinoGrantSpecies('rex_character_bp')!, 450).stats).not.toContain(
      'speed',
    );
  });

  it('distinguishes fixed-level Titans, Mek and species forbidden in a Cryopod', () => {
    for (const id of [
      'desertkaiju_character_bp',
      'forestkaiju_character_bp',
      'icekaiju_character_bp',
    ])
      expect(getDinoGrantSpecies(id)).toMatchObject({
        fixedLevel: 2250,
        mapCapExempt: true,
        reservedLevels: 0,
        mode: 'soul',
        stats: [],
      });
    for (const id of [
      'titanosaur_character_bp',
      'icegolem_character_bp',
      'liopleurodon_character_bp',
    ]) {
      expect(getDinoGrantSpecies(id)).toMatchObject({ mode: 'soul', mapCapExempt: false });
      expect(needsUpdatedSoulGrant(id)).toBe(true);
    }
    expect(getDinoGrantSpecies('titanosaur_character_bp')?.fixedLevel).toBe(5);
    expect(dinoGrantSpecies.every(({ mode }) => ['soul', 'pod'].includes(mode))).toBe(true);
    expect(getDinoGrantSpecies('mek_character_bp')).toMatchObject({
      fixedLevel: 0,
      speciesMax: 471,
      mapCapExempt: false,
      reservedLevels: 0,
      mode: 'pod',
    });
    expect(getDinoGrantSpecies('chalkgolem_character_bp')?.mode).toBe('soul');
    expect(getDinoGrantSpecies('megamek_character_bp')).toMatchObject({
      fixedLevel: 471,
      speciesMax: 471,
      reservedLevels: 0,
      mode: 'soul',
      stats: [],
    });
    expect(needsUpdatedSoulGrant('chalkgolem_character_bp')).toBe(true);
    expect(needsUpdatedSoulGrant('megamek_character_bp')).toBe(true);
    expect(needsUpdatedSoulGrant('forestkaiju_character_bp')).toBe(false);
    expect(dinoGrantSpecies.find(({ name }) => name.startsWith('死神之王'))).toMatchObject({
      id: 'xenomorph_character_bp_male_tamed',
      standardGrant: true,
    });
    expect(getDinoGrantSpecies(STRYDER_SPECIES_ID)).toMatchObject({
      mode: 'soul',
      reservedLevels: 88,
    });
    expect(getDinoGrantSpecies('kingkaiju_character_bp_alpha')?.standardGrant).toBe(false);
    expect(getDinoGrantSpecies('ocepechelon_character_bp')?.standardGrant).toBe(true);
    expect(getDinoGrantSpecies('wyvern_character_bp_water')?.standardGrant).toBe(true);
    expect(getDinoGrantSpecies('manta_character_bp')?.stats).not.toContain('oxygen');
    expect(new Set(dinoGrantSpecies.map(({ id }) => id)).size).toBe(dinoGrantSpecies.length);
  });

  it('uses a single map cap to preview species offsets and fixed Mek levels', () => {
    const snapshot = playerGrantReceiptSchema.parse({
      leaseId: target.idempotencyKey,
      outcome: 'delivered',
      mapRules: { mapCap: 450, soulStorageAvailable: true },
    });
    const mapCap = snapshot.mapRules!.mapCap;
    expect(grantInspectionInputSchema.parse({ ...target, kind: 'dino-map-info' }).kind).toBe(
      'dino-map-info',
    );
    expect(previewDinoGrant(getDinoGrantSpecies('rex_character_bp')!, mapCap)).toMatchObject({
      effectiveCap: 450,
      pointBudget: 361,
    });
    expect(
      previewDinoGrant(getDinoGrantSpecies('xenomorph_character_bp_male_tamed_gen2')!, mapCap),
    ).toMatchObject({
      effectiveCap: 500,
      pointBudget: 411,
    });
    expect(
      previewDinoGrant(getDinoGrantSpecies('forestkaiju_character_bp')!, mapCap).effectiveCap,
    ).toBe(2250);
    const megaMek = getDinoGrantSpecies('megamek_character_bp')!;
    expect(previewDinoGrant(megaMek, mapCap)).toMatchObject({
      fixedLevel: 471,
      effectiveCap: 450,
      pointBudget: 0,
    });
    expect(previewDinoGrant(megaMek, 500).effectiveCap).toBe(471);
  });

  it('keeps the nonstandard variant warning while accepting a test grant', () => {
    const speciesId = 'reaper_character_bp_offspring_abyssal';
    expect(getDinoGrantSpecies(speciesId)?.standardGrant).toBe(false);
    expect(
      grantInspectionInputSchema.safeParse({ ...target, kind: 'dino-info', speciesId }).success,
    ).toBe(true);
    expect(
      playerDinoGrantInputSchema.safeParse({
        ...target,
        speciesId,
        stats: points,
        inspectionId: target.idempotencyKey,
      }).success,
    ).toBe(true);
  });

  it('preserves the soul delivery mode and recipient across the grant protocol', () => {
    const speciesId = 'forestkaiju_character_bp';
    const ticket = playerGrantTicketSchema.parse({
      kind: 'dino',
      speciesId,
      stats: points,
      mode: 'soul',
      id: target.idempotencyKey,
      leaseId: target.idempotencyKey,
      instanceId: target.idempotencyKey,
      steamId: target.steamId,
      rconPort: 27020,
      rconPassword: 'fixture',
    });
    expect(ticket).toMatchObject({
      kind: 'dino',
      speciesId,
      mode: 'soul',
      steamId: target.steamId,
    });
    expect(
      playerGrantReceiptSchema.parse({
        leaseId: target.idempotencyKey,
        outcome: 'delivered',
        mode: 'soul',
      }).mode,
    ).toBe('soul');
  });

  it('estimates 299 slots and still allows over-budget material quantities', () => {
    const itemIds = ['primalitemresource_thatch', 'primalitemresource_wood'];
    const stacks = [
      { id: itemIds[0]!, stack: 100 },
      { id: itemIds[1]!, stack: null },
    ];
    expect(materialGrantEstimate(stacks, itemIds, 29900)).toEqual({
      slots: PLAYER_INVENTORY_SLOTS,
      unknown: 1,
    });
    expect(materialGrantEstimate(stacks, itemIds, 29901)).toEqual({
      slots: PLAYER_INVENTORY_SLOTS + 1,
      unknown: 1,
    });
    expect(
      materialGrantInputSchema.safeParse({ ...target, itemIds, quantity: 30000 }).success,
    ).toBe(true);
    expect(
      materialGrantInputSchema.safeParse({
        ...target,
        itemIds: [itemIds[0], itemIds[0]],
        quantity: 1,
      }).success,
    ).toBe(false);
  });

  it('covers staple resources, major building tiers and Aquatica', () => {
    for (const id of [
      'primalitemresource_wood',
      'primalitemresource_thatch',
      'primalitemresource_fibers',
      'primalitemstructure_thatchfloor',
      'primalitemstructure_woodfloor',
      'primalitemstructure_stonefloor',
      'primalitemstructure_metalfloor',
      'primalitemstructure_tekfloor',
      'primalitemstructure_turret',
      'primalitemstructure_heavyturret',
      'primalitemstructure_turrettek',
      'aquatica_pearl_foundation',
      'primalitemresource_aqualyrium',
    ])
      expect(getMaterialGrantItem(id), id).toBeDefined();
    expect(new Set(materialGrantItems.map(({ id }) => id)).size).toBe(materialGrantItems.length);
  });

  it('accepts a map cap of 0 or 1613 and checks effective hand-written overrides', () => {
    const config = gameConfigSchema.parse({ sessionName: 'fixture' });
    const ini = (cap: number) => '[' + INI_SECTIONS.game + ']\nDestroyTamesOverLevelClamp=' + cap;
    const form = (cap: number) => ({ ...config, advancedIni: { settings: '', game: ini(cap) } });
    expect(MAX_TAME_LEVEL_CLAMP).toBe(1613);
    expect(gameIniIssue(form(0))).toBeUndefined();
    expect(gameIniIssue(form(1613))).toBeUndefined();
    expect(gameIniIssue(form(1614))).toContain('1613');
    expect(gameIniIssue({ ...form(1613), extraGameIni: ini(-1) })).toContain('1613');
    expect(gameIniIssue({ ...form(1614), extraGameIni: ini(500) })).toBeUndefined();
  });
});
