import { z } from 'zod';
import {
  dinoGrantModeSchema,
  dinoGrantOutcomeSchema,
  dinoStatsSchema,
  dinoStatKeys,
  getDinoGrantSpecies,
  STRYDER_SPECIES_ID,
  stryderRigsSchema,
} from './dino-grants';
import type { DinoGrant } from './dino-grants';
import { aseMaterialCatalog } from './material-catalog';

export const PLAYER_GRANTS_FEATURE = 'player-grants-v2';
export const TITAN_SOUL_GRANTS_FEATURE = 'titan-soul-grants-v1';
export const DINO_MAP_RULES_FEATURE = 'dino-map-rules-v1';
export const DINO_GENDER_FEATURE = 'dino-gender-v1';
export const PLAYER_GRANTS_READY = 'ARK_CONTROL_PLAYER_GRANTS_V2';
export const PLAYER_INVENTORY_SLOTS = 299;
export const GAME_ITEM_QUANTITY_MAX = 2147483647;

export const materialGrantItems = aseMaterialCatalog.map(
  ([id, name, blueprint, category, assetName]) => ({
    assetName,
    id,
    name,
    blueprint,
    category,
  }),
);
const itemsById = new Map(materialGrantItems.map((item) => [item.id, item]));
export const getMaterialGrantItem = (id: string) => itemsById.get(id);

const slug = z.string().min(1).max(180);
const steamId = z.string().regex(/^765\d{14}$/);
const target = z.object({ scopeId: z.string().min(1).max(112), steamId });
const itemIds = z
  .array(slug)
  .min(1)
  .max(aseMaterialCatalog.length)
  .refine(
    (ids) => new Set(ids).size === ids.length && ids.every((id) => itemsById.has(id)),
    '请从列表中选择不同的物资。',
  );
const speciesId = slug.refine((id) => Boolean(getDinoGrantSpecies(id)), '请选择 ASE 生物。');
const quantity = z.number().int().min(1).max(GAME_ITEM_QUANTITY_MAX);
const grantId = z.object({ idempotencyKey: z.uuid() });

export const playerDinoGrantInputSchema = target
  .extend(grantId.shape)
  .extend({
    speciesId,
    stats: dinoStatsSchema,
    female: z.boolean().optional(),
    stryderRigs: stryderRigsSchema.optional(),
    inspectionId: z.uuid(),
  })
  .refine((input) => input.stats.speed === 0, {
    path: ['stats', 'speed'],
    message: '请将移动速度属性点设为零。',
  })
  .refine((input) => !input.stryderRigs || input.speciesId === STRYDER_SPECIES_ID, {
    path: ['stryderRigs'],
    message: '只有泰克跨步者支持配件选择。',
  });
export const materialGrantInputSchema = target.extend(grantId.shape).extend({ itemIds, quantity });
export type PlayerDinoGrantInput = z.infer<typeof playerDinoGrantInputSchema>;
export type MaterialGrantInput = z.infer<typeof materialGrantInputSchema>;

export const grantInspectionInputSchema = z.discriminatedUnion('kind', [
  target.extend({ kind: z.literal('dino-map-info') }),
  target.extend({ kind: z.literal('dino-info'), speciesId }),
  target.extend({ kind: z.literal('materials-info'), itemIds }),
]);
export type GrantInspectionInput = z.infer<typeof grantInspectionInputSchema>;

export const dinoGrantProfileSchema = z.object({
  mapCap: z.number().int().nonnegative(),
  speciesOffset: z.number().int(),
  effectiveCap: z.number().int().positive().nullable(),
  reservedLevels: z.number().int().nonnegative(),
  pointBudget: z.number().int().nonnegative(),
  fixedLevel: z.number().int().positive().nullable(),
  mode: dinoGrantModeSchema,
  stats: z.array(z.enum(dinoStatKeys)).max(dinoStatKeys.length),
});
export type DinoGrantProfile = z.infer<typeof dinoGrantProfileSchema>;
export const dinoMapRulesSchema = z.object({
  mapCap: z.number().int().nonnegative(),
  soulStorageAvailable: z.boolean(),
});

// The initial form uses the species catalog. The server checks the actual blueprint on submit.
export function previewDinoGrant(
  species: NonNullable<ReturnType<typeof getDinoGrantSpecies>>,
  mapCap: number,
): DinoGrantProfile {
  const speciesOffset = species.mapCapExempt ? 0 : species.levelOffset;
  const liveCap = mapCap > 0 && !species.mapCapExempt ? Math.max(1, mapCap + speciesOffset) : null;
  const effectiveCap = species.speciesMax
    ? Math.min(liveCap ?? species.speciesMax, species.speciesMax)
    : liveCap;
  const stats = species.stats.filter((stat) => stat !== 'speed');
  return {
    mapCap,
    speciesOffset,
    effectiveCap,
    fixedLevel: species.fixedLevel || null,
    reservedLevels: species.reservedLevels,
    pointBudget: species.fixedLevel
      ? 0
      : Math.min(
          stats.length * 254,
          effectiveCap === null ? 411 : Math.max(0, effectiveCap - species.reservedLevels - 1),
        ),
    mode: species.mode,
    stats,
  };
}

export const materialStacksSchema = z.array(z.object({ id: slug, stack: quantity.nullable() }));
export type MaterialStacks = z.infer<typeof materialStacksSchema>;
const materialAmountsSchema = z.array(
  z.object({
    id: slug,
    delivered: z.number().int().min(0).max(GAME_ITEM_QUANTITY_MAX),
  }),
);
const grantsOutcomeSchema = z.union([
  dinoGrantOutcomeSchema,
  z.enum(['partial', 'material-unavailable', 'no-items-delivered']),
]);
export const playerGrantReceiptSchema = z.object({
  leaseId: z.uuid(),
  outcome: grantsOutcomeSchema,
  profile: dinoGrantProfileSchema.optional(),
  mapRules: dinoMapRulesSchema.optional(),
  stacks: materialStacksSchema.optional(),
  amounts: materialAmountsSchema.optional(),
  mode: dinoGrantModeSchema.optional(),
});
export type PlayerGrantReceipt = z.infer<typeof playerGrantReceiptSchema>;
export type PlayerGrantOutcome = PlayerGrantReceipt['outcome'];

type Job = Omit<
  DinoGrant,
  | 'speciesId'
  | 'level'
  | 'stats'
  | 'female'
  | 'stryderRigs'
  | 'mode'
  | 'levelCap'
  | 'outcome'
  | 'kind'
>;
export interface MaterialGrant extends Job {
  kind: 'materials';
  itemIds: string[];
  quantity: number;
  outcome: PlayerGrantOutcome | null;
  amounts?: PlayerGrantReceipt['amounts'];
}
export type MaterialGrantView = Pick<
  MaterialGrant,
  | 'id'
  | 'steamId'
  | 'itemIds'
  | 'quantity'
  | 'outcome'
  | 'amounts'
  | 'status'
  | 'createdAt'
  | 'updatedAt'
>;
export type GrantInspection = Job &
  GrantInspectionInput & {
    expiresAt: string;
    targetMapId: string;
    mapName: string;
    outcome: PlayerGrantOutcome | null;
    profile?: DinoGrantProfile;
    mapRules?: PlayerGrantReceipt['mapRules'];
    stacks?: MaterialStacks;
  };
export type PlayerGrantJob = DinoGrant | MaterialGrant | GrantInspection;
export function isGrantInspection(job: PlayerGrantJob): job is GrantInspection {
  return job.kind === 'dino-map-info' || job.kind === 'dino-info' || job.kind === 'materials-info';
}
export type GrantInspectionView = Pick<
  GrantInspection,
  'id' | 'instanceId' | 'mapName' | 'status' | 'outcome' | 'profile' | 'mapRules' | 'stacks'
>;

const ticket = z.object({
  id: z.uuid(),
  leaseId: z.uuid(),
  steamId,
  instanceId: z.uuid(),
  rconPort: z.number().int().min(1).max(65535),
  rconPassword: z.string(),
});
export const playerGrantTicketSchema = z.discriminatedUnion('kind', [
  ticket.extend({
    kind: z.literal('dino'),
    speciesId,
    stats: dinoStatsSchema,
    female: z.boolean().optional(),
    stryderRigs: stryderRigsSchema.optional(),
    mode: dinoGrantModeSchema.optional(),
    level: z.number().int().positive().optional(),
  }),
  ticket.extend({ kind: z.literal('materials'), itemIds, quantity }),
  ticket.extend({ kind: z.literal('dino-info'), speciesId }),
  ticket.extend({ kind: z.literal('dino-map-info') }),
  ticket.extend({ kind: z.literal('materials-info'), itemIds }),
]);
export type PlayerGrantTicket = z.infer<typeof playerGrantTicketSchema>;

export function materialGrantEstimate(stacks: MaterialStacks, ids: string[], amount: number) {
  const byId = new Map(stacks.map(({ id, stack }) => [id, stack]));
  let slots = 0;
  let unknown = 0;
  for (const id of ids) {
    const stack = byId.get(id);
    if (stack) slots += Math.ceil(amount / stack);
    else unknown++;
  }
  return { slots, unknown };
}
