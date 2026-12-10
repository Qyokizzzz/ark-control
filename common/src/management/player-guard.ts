import { z } from 'zod';
import { playerEventSchema, playerIdentitySchema, steamIdSchema } from './player-events';

export const PLAYER_GUARD_PLUGIN = 'ark-control-player-guard';
export const PLAYER_GUARD_FEATURE = 'player-guard-v1';

const shortText = z.string().max(120);
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const guardBuildingZoneSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    min: vector,
    max: vector,
  })
  .refine(({ min, max }) => min.every((start, index) => start <= max[index]!), {
    path: ['max'],
    message: '每个轴的最小坐标都须小于或等于最大坐标。',
  });
export const guardBuildingZonesSchema = z.object({
  revision: z.number().int().min(0),
  zones: z.array(guardBuildingZoneSchema).max(100),
});
export type GuardBuildingZone = z.infer<typeof guardBuildingZoneSchema>;
export const guardAnomalySchema = playerEventSchema.extend({
  stream: z.literal('anomalies'),
  player: playerIdentitySchema.extend({ steamId: steamIdSchema.nullable() }),
  reason: z.enum([
    'c4-limit',
    'loot-distance',
    'loot-obstructed',
    'armor-restrained',
    'armor-rate',
    'building-zone',
  ]),
  detail: shortText.optional(),
  building: z
    .object({
      zone: z.string().max(80),
      position: vector,
      structure: shortText,
      tribe: z.object({ id: z.number().int().positive(), name: shortText }).optional(),
    })
    .optional(),
});
const shot = playerEventSchema.extend({
  stream: z.literal('ballistics'),
  weapon: shortText.min(1),
  position: vector,
  aim: vector,
  shotId: z.uuid().optional(),
  switchMs: z.number().int().nonnegative().nullish(),
});
export const ballisticsSchema = z.discriminatedUnion('kind', [
  shot.extend({ kind: z.literal('shot') }),
  shot.extend({
    kind: z.literal('blocked'),
    reason: z.literal('fire-rate'),
    minIntervalMs: z.number().int().positive(),
  }),
  shot.extend({
    kind: z.literal('hit'),
    target: playerIdentitySchema,
    targetPosition: vector,
    hitPoint: vector.optional(),
    bone: shortText.nullish(),
    damage: z.number().positive(),
  }),
]);
export const guardLogEventSchema = z.union([guardAnomalySchema, ballisticsSchema]);
export const guardBatchSchema = z.object({
  instanceId: z.uuid(),
  events: z.array(guardLogEventSchema).min(1).max(128),
});
export type GuardBatch = z.infer<typeof guardBatchSchema>;
export type GuardAnomaly = z.infer<typeof guardAnomalySchema>;
export type BallisticsEntry = z.infer<typeof ballisticsSchema>;
export type GuardLogEntry = (GuardAnomaly | BallisticsEntry) & {
  scopeId: string;
  instanceId: string;
  mapName: string;
  qqNumber: string | null;
  qqNickname: string | null;
};

export interface BallisticsAnalysis {
  recordedShots: number;
  confirmedHitShots: number;
  unpairedHits: number;
  blockedShots: number;
  signals: { id: string; reason: string; sampleCount: number }[];
}

export interface GuardLogPage {
  rows: GuardLogEntry[];
  before: { at: number; id: string } | null;
  analysis: BallisticsAnalysis | null;
}
