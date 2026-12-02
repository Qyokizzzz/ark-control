import { z } from 'zod';
import { aseDinoCatalog } from './dino-catalog';

export const DINO_GRANT_FEATURE = 'dino-grants-v1';
export const DINO_GRANT_PLUGIN = 'ark-control-dino-grant';
export const DINO_GRANT_RCON = 'ArkControl.GrantDino';
export const DINO_GRANT_READY = 'ARK_CONTROL_DINO_GRANT_V1';
export const DINO_GRANT_STAT_MAX = 254;
export const DINO_DEFAULT_LEVEL_CAP = 500;
export const DINO_GRANT_LEVEL_CAP_MAX = 2147483647;

export const dinoStatKeys = [
  'health',
  'stamina',
  'oxygen',
  'food',
  'weight',
  'melee',
  'speed',
  'crafting',
] as const;
export type DinoStat = (typeof dinoStatKeys)[number];
export const dinoStatLabels: Record<DinoStat, string> = {
  health: '血量',
  stamina: '耐力',
  oxygen: '氧气',
  food: '食物',
  weight: '负重',
  melee: '攻击',
  speed: '移动速度',
  crafting: '制作技能',
};

export const dinoGrantSpecies = aseDinoCatalog.map(([id, name, blueprint, disabledStats]) => ({
  id,
  name,
  blueprint,
  stats: dinoStatKeys.filter((stat) => !disabledStats.includes(stat)),
}));
const bySpecies = new Map(dinoGrantSpecies.map((species) => [species.id, species]));
export const getDinoGrantSpecies = (id: string) => bySpecies.get(id);

export const dinoPointBudget = (levelCap: number) =>
  411 + Math.max(0, levelCap - DINO_DEFAULT_LEVEL_CAP);
const point = z.number().int().min(0).max(DINO_GRANT_STAT_MAX);
const levelCap = z.number().int().min(1).max(DINO_GRANT_LEVEL_CAP_MAX);
export const dinoStatsSchema = z
  .object({
    health: point,
    stamina: point,
    oxygen: point,
    food: point,
    weight: point,
    melee: point,
    speed: point,
    crafting: point,
  })
  .strict();
export type DinoStats = z.infer<typeof dinoStatsSchema>;
export const dinoLevel = (stats: DinoStats) =>
  dinoStatKeys.reduce((sum, key) => sum + stats[key], 1);
export const dinoGrantSpecSchema = z
  .object({
    speciesId: z.string().min(1).max(100),
    levelCap,
    stats: dinoStatsSchema,
  })
  .superRefine(({ speciesId, levelCap, stats }, context) => {
    const species = getDinoGrantSpecies(speciesId);
    if (!species) {
      context.addIssue({ code: 'custom', path: ['speciesId'], message: '请选择支持的 ASE 恐龙。' });
      return;
    }
    for (const stat of dinoStatKeys) {
      if (stats[stat] && !species.stats.includes(stat))
        context.addIssue({
          code: 'custom',
          path: ['stats', stat],
          message: '这类恐龙无法分配此属性。',
        });
    }
    const level = dinoLevel(stats);
    if (level - 1 > dinoPointBudget(levelCap))
      context.addIssue({ code: 'custom', path: ['stats'], message: '已分配点数超过预算。' });
    if (level > levelCap)
      context.addIssue({
        code: 'custom',
        path: ['levelCap'],
        message: '生成等级超过所填的物种等级上限。',
      });
  });

const steamId = z.string().regex(/^765\d{14}$/);
export const dinoGrantInputSchema = dinoGrantSpecSchema.safeExtend({
  scopeId: z.string().min(1).max(112),
  steamId,
  idempotencyKey: z.uuid(),
});
export type DinoGrantInput = z.infer<typeof dinoGrantInputSchema>;
export const dinoGrantOutcomes = [
  'delivered',
  'offline',
  'inventory-full',
  'not-ready',
  'plugin-unavailable',
  'level-limit',
  'species-unavailable',
  'stats-rejected',
  'pod-failed',
  'uncertain',
] as const;
export const dinoGrantOutcomeSchema = z.enum(dinoGrantOutcomes);
export type DinoGrantOutcome = z.infer<typeof dinoGrantOutcomeSchema>;
export const dinoGrantOutcomeLabels: Record<DinoGrantOutcome, string> = {
  delivered: '低温舱已发到玩家背包',
  offline: '等待玩家上线',
  'inventory-full': '等待玩家腾出背包空间',
  'not-ready': '等待玩家载入游戏角色',
  'plugin-unavailable': '等待目标地图加载恐龙发放插件',
  'level-limit': '生成等级超过目标地图的驯养等级上限',
  'species-unavailable': '此地图无法生成所选恐龙',
  'stats-rejected': '游戏校验恐龙属性失败',
  'pod-failed': '游戏未能封装低温舱',
  uncertain: '发放结果待核对，系统已停止自动重试',
};
export type DinoGrantStatus =
  'queued' | 'leased' | 'executing' | 'succeeded' | 'failed' | 'uncertain';

export interface DinoGrantView {
  id: string;
  steamId: string;
  speciesId: string;
  level: number;
  status: DinoGrantStatus;
  outcome: DinoGrantOutcome | null;
  createdAt: string;
  updatedAt: string;
}
export interface DinoGrant extends DinoGrantView {
  scopeId: string;
  stats: DinoStats;
  levelCap: number;
  actorId: string;
  hostId: string | null;
  instanceId: string | null;
  leaseId: string | null;
  leaseUntil: string | null;
  retryAt: string | null;
}

export const dinoGrantTicketSchema = dinoGrantSpecSchema.safeExtend({
  id: z.uuid(),
  leaseId: z.uuid(),
  steamId,
  instanceId: z.uuid(),
  rconPort: z.number().int().min(1).max(65535),
  rconPassword: z.string(),
});
export type DinoGrantTicket = z.infer<typeof dinoGrantTicketSchema>;
export const dinoGrantReceiptSchema = z.object({
  leaseId: z.uuid(),
  outcome: dinoGrantOutcomeSchema,
});
export type DinoGrantReceipt = z.infer<typeof dinoGrantReceiptSchema>;
