import { z } from 'zod';
import { playerEventSchema, playerIdentitySchema, steamIdSchema } from './player-events';

export const PLAYER_GUARD_PLUGIN = 'ark-control-player-guard';
export const PLAYER_GUARD_FEATURE = 'player-guard-v1';

const shortText = z.string().max(120);
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const guardAnomalySchema = playerEventSchema.extend({
  stream: z.literal('anomalies'),
  player: playerIdentitySchema.extend({ steamId: steamIdSchema.nullable() }),
  reason: z.enum([
    'c4-limit',
    'loot-distance',
    'loot-obstructed',
    'armor-restrained',
    'armor-rate',
  ]),
  detail: shortText.optional(),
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
