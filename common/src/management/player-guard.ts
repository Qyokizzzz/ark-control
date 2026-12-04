import { z } from 'zod';

export const PLAYER_GUARD_PLUGIN = 'ark-control-player-guard';
export const PLAYER_GUARD_FEATURE = 'player-guard-v1';
export const playerGuardReplyCommand = 'ArkControl.GuardReply';

const steamId = z.string().regex(/^765\d{14}$/);
const shortText = z.string().max(120);
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const guardIdentitySchema = z.object({ steamId, steamName: shortText, gameName: shortText });
const entry = z.object({ id: z.uuid(), at: z.iso.datetime(), player: guardIdentitySchema });
export const guardAnomalySchema = entry.extend({
  stream: z.literal('anomalies'),
  player: guardIdentitySchema.extend({ steamId: steamId.nullable() }),
  reason: z.enum([
    'c4-limit',
    'loot-distance',
    'loot-obstructed',
    'armor-restrained',
    'armor-rate',
  ]),
  detail: shortText.optional(),
});
const shot = entry.extend({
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
    target: guardIdentitySchema,
    targetPosition: vector,
    hitPoint: vector.optional(),
    bone: shortText.nullish(),
    damage: z.number().positive(),
  }),
]);
export const nativePlayerCommandSchema = entry.extend({
  stream: z.literal('commands'),
  kind: z.enum(['bind', 'welcome', 'check-in', 'lottery', 'profile']),
  qq: z
    .string()
    .regex(/^[1-9]\d{4,11}$/)
    .optional(),
});
export const guardPresenceSchema = entry.extend({ stream: z.literal('presence') });
export const guardBatchSchema = z.object({
  instanceId: z.uuid(),
  events: z
    .array(
      z.union([
        guardAnomalySchema,
        ballisticsSchema,
        nativePlayerCommandSchema,
        guardPresenceSchema,
      ]),
    )
    .min(1)
    .max(128),
});
export type GuardBatch = z.infer<typeof guardBatchSchema>;
export type GuardAnomaly = z.infer<typeof guardAnomalySchema>;
export type BallisticsEntry = z.infer<typeof ballisticsSchema>;
export type NativePlayerCommand = z.infer<typeof nativePlayerCommandSchema>;
export type GuardPresence = z.infer<typeof guardPresenceSchema>;
export type GuardIdentity = z.infer<typeof guardIdentitySchema>;

export const playerLinkSettingsSchema = z.object({
  scopeId: z.string().min(1).max(112),
  revision: z.number().int().nonnegative().default(0),
  groupId: z.uuid(),
  welcomeCoins: z.number().int().min(0).max(100000000),
  checkInCoins: z.number().int().min(0).max(100000000),
  lottery: z
    .array(
      z.object({
        coins: z.number().int().min(0).max(100000000),
        weight: z.number().int().min(1).max(10000),
      }),
    )
    .max(30),
  moderatorSteamIds: z.array(steamId).max(50),
});
export type PlayerLinkSettings = z.infer<typeof playerLinkSettingsSchema>;
export interface PlayerLink {
  id: string;
  scopeId: string;
  groupId: string;
  steamId: string;
  qqNumber: string;
  nickname: string | null;
  memberOpenId: string;
  boundAt: string;
}
export type PlayerLinkSummary = Omit<PlayerLink, 'memberOpenId'>;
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

export interface PlayerLinkView {
  settings: PlayerLinkSettings | null;
  links: PlayerLinkSummary[];
  groups: { id: string; name: string; groupNumber?: string }[];
  canConfigure: boolean;
}
