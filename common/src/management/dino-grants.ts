import { z } from 'zod';
import { aseDinoCatalog } from './dino-catalog';

export const DINO_GRANT_PLUGIN = 'ark-control-dino-grant';
export const DINO_GRANT_RCON = 'ArkControl.GrantDino';
export const DINO_GRANT_RULES_RCON = DINO_GRANT_RCON + ' map-rules';
export const DINO_GRANT_RULES_READY = 'ARK_CONTROL_DINO_MAP_RULES_V1';
export const DINO_GRANT_STAT_MAX = 254;
export const STRYDER_SPECIES_ID = 'tekstrider_character_bp';
export const STRYDER_SOUL_GRANTS_FEATURE = 'stryder-soul-grants-v1';
export const STRYDER_RIGS_READY = 'ARK_CONTROL_STRYDER_RIGS_V1';
export const STRYDER_RIGS_RCON = DINO_GRANT_RCON + ' stryder-rigs';

export const stryderHeadRigs = ['采集钻头', '静音炮', '脉冲炮', '追踪雷达'] as const;
export const stryderBodyRigs = ['护盾发生器', '定向护盾', '相位炮', '资源背包'] as const;
export const stryderRigsSchema = z.strictObject({
  head: z
    .number()
    .int()
    .min(0)
    .max(stryderHeadRigs.length - 1),
  body: z
    .number()
    .int()
    .min(0)
    .max(stryderBodyRigs.length - 1),
});
export type StryderRigs = z.infer<typeof stryderRigsSchema>;
export const defaultStryderRigs: Readonly<StryderRigs> = { head: 0, body: 3 };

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

const extinctionTitans = new Set([
  'desertkaiju_character_bp',
  'forestkaiju_character_bp',
  'icekaiju_character_bp',
]);
const fixedDinoLevels: Record<string, number> = {
  titanosaur_character_bp: 5,
  megamek_character_bp: 471,
};
const soulDelivery = new Set([
  ...extinctionTitans,
  'chalkgolem_character_bp',
  'megamek_character_bp',
  STRYDER_SPECIES_ID,
]);
const landDelivery = new Set([
  'titanosaur_character_bp',
  'icegolem_character_bp',
  'liopleurodon_character_bp',
]);

export const dinoGrantSpecies = aseDinoCatalog.map(
  ([id, name, blueprint, disabledStats, standardGrant]) => {
    const mapCapExempt = extinctionTitans.has(id);
    const fixedLevel = mapCapExempt ? 2250 : (fixedDinoLevels[id] ?? 0);
    const speciesMax = id === 'mek_character_bp' ? 471 : fixedLevel;
    return {
      id,
      name,
      blueprint,
      standardGrant,
      mapCapExempt,
      fixedLevel,
      speciesMax,
      mode: soulDelivery.has(id) ? 'soul' : landDelivery.has(id) ? 'spawn' : 'pod',
      levelOffset: /^[RX]-/.test(name) ? 50 : 0,
      reservedLevels: speciesMax ? 0 : 88,
      stats: fixedLevel
        ? []
        : dinoStatKeys.filter(
            (stat) =>
              !disabledStats.includes(stat) && !(id === 'mek_character_bp' && stat === 'speed'),
          ),
    } as const;
  },
);
const bySpecies = new Map(dinoGrantSpecies.map((species) => [species.id, species]));
export const getDinoGrantSpecies = (id: string) => bySpecies.get(id);

export function needsUpdatedSoulGrant(speciesId: string, mode: DinoGrantMode = 'soul') {
  const species = getDinoGrantSpecies(speciesId);
  return mode === 'soul' && species?.mode === 'soul' && !species.mapCapExempt;
}

const point = z.number().int().min(0).max(DINO_GRANT_STAT_MAX);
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
export const dinoGrantOutcomes = [
  'delivered',
  'offline',
  'inventory-full',
  'not-ready',
  'plugin-unavailable',
  'gender-plugin-outdated',
  'level-limit',
  'species-unavailable',
  'stats-rejected',
  'rigs-rejected',
  'pod-failed',
  'soul-mod-unavailable',
  'soul-failed',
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
  'gender-plugin-outdated': '请更新恐龙与物资发放插件至 v9 或更高版本并重启地图',
  'level-limit': '生成等级超过目标地图的驯养等级上限',
  'species-unavailable': '此地图无法生成所选恐龙',
  'stats-rejected': '游戏校验恐龙属性失败',
  'rigs-rejected': '游戏未能装上所选的跨步者配件',
  'pod-failed': '游戏未能封装低温舱',
  'soul-mod-unavailable': '请在目标地图启用 Dino Storage v2（1609138312）',
  'soul-failed': '游戏未能封装灵魂球',
  uncertain: '发放结果待核对，系统已停止自动重试',
};
export type DinoGrantStatus =
  'queued' | 'leased' | 'executing' | 'succeeded' | 'failed' | 'uncertain';

export const dinoGrantModeSchema = z.enum(['pod', 'spawn', 'soul']);
export type DinoGrantMode = z.infer<typeof dinoGrantModeSchema>;

export function dinoGrantResultLabel(outcome: DinoGrantOutcome, mode?: DinoGrantMode) {
  if (outcome === 'delivered') {
    if (mode === 'spawn') return '已在玩家附近生成';
    if (mode === 'soul') return '灵魂球已发到玩家背包';
  }
  return dinoGrantOutcomeLabels[outcome];
}

export interface DinoGrantView {
  mode?: DinoGrantMode;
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
  kind?: 'dino';
  scopeId: string;
  stats: DinoStats;
  female?: boolean;
  stryderRigs?: StryderRigs;
  actorId: string;
  hostId: string | null;
  instanceId: string | null;
  leaseId: string | null;
  leaseUntil: string | null;
  retryAt: string | null;
}
