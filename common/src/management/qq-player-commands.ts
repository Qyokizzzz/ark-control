import { z } from 'zod';
import { maxCoinChange as playerSuicideMaxPrice } from './qq-coin-activities';
import { playerEventSchema, steamIdSchema } from './player-events';
export { default as courierTrophies } from './courier-trophies.json';
import {
  STRYDER_SPECIES_ID,
  dinoLevel,
  dinoStatsSchema,
  dinoStatKeys,
  getDinoGrantSpecies,
  stryderRigsSchema,
} from './dino-grants';
import { getMaterialGrantItem, materialGrantInputSchema, previewDinoGrant } from './player-grants';
import { coinDoubleSettingsSchema, coinRobSettingsSchema } from './qq-coin-activities';

export const QQ_COMMANDS_PLUGIN = 'ark-control-qq-commands';
export const QQ_COMMANDS_FEATURE = 'qq-player-commands-v1';
export const QQ_COMMAND_ALIASES_FEATURE = 'qq-command-aliases-v1';
export const QQ_SHOP_CHECK_IN_FEATURE = 'qq-shop-check-in-v1';
export const QQ_PLAYER_LOGOUT_FEATURE = 'qq-player-logout-v1';
export const QQ_PLAYER_LOGOUT_TTL_MS = 30_000;
export const qqCommandsReplyCommand = 'ArkControl.QqReply';
export const qqCommandsReplyTag = 'ARK_CONTROL_QQ_COMMANDS_V1';

export const gamePlayerCommandKinds = [
  'welcome',
  'check-in',
  'lottery',
  'red-packet-claim',
  'coin-double',
] as const;
export const ordinaryPlayerCommandKinds = [
  'bind',
  'direct',
  'profile',
  'logout',
  'coin-transfer',
  ...gamePlayerCommandKinds,
  'coin-rob',
] as const;
export const adminPlayerCommandKinds = ['lookup', 'coins', 'vip', 'red-packet-send'] as const;
export const playerCommandKinds = [
  ...ordinaryPlayerCommandKinds,
  ...adminPlayerCommandKinds,
] as const;
export type PlayerCommandKind = (typeof playerCommandKinds)[number];
export type GamePlayerCommandKind = (typeof gamePlayerCommandKinds)[number];
export type PlayerCommandAliases = Record<PlayerCommandKind, string[]>;
export const defaultPlayerCommandAliases: PlayerCommandAliases = {
  bind: ['绑定'],
  direct: ['直连'],
  welcome: ['新手礼包'],
  'check-in': ['打卡'],
  lottery: ['抽奖'],
  profile: ['我的信息'],
  logout: ['下线'],
  'red-packet-claim': ['抢红包'],
  'coin-rob': ['抢钱'],
  'coin-double': ['金币翻倍'],
  'coin-transfer': ['转账'],
  lookup: ['查询资料', '资料'],
  coins: ['加金币'],
  vip: ['加VIP'],
  'red-packet-send': ['发红包'],
};

export const playerCommandName = (command: string) => command.trim().replace(/^\//u, '');
export const normalizePlayerCommand = (command: string) =>
  playerCommandName(command).replace(/[A-Z]/g, (letter) => letter.toLowerCase());
export function resolvePlayerCommand(aliases: PlayerCommandAliases, label: string) {
  const command = normalizePlayerCommand(label);
  return playerCommandKinds.find((kind) =>
    aliases[kind].some((alias) => normalizePlayerCommand(alias) === command),
  );
}
const playerCommandAliasSchema = z
  .string()
  .transform(playerCommandName)
  .pipe(
    z
      .string()
      .regex(
        /^[a-zA-Z0-9_\-\p{Script=Han}]{1,30}$/u,
        '指令可填写 1–30 个汉字、字母、数字、下划线或连字符。',
      ),
  );
export { playerSuicideMaxPrice };
const suicidePrice = z.number().int().min(0).max(playerSuicideMaxPrice);
const suicideSettingsSchema = z.object({
  enabled: z.boolean(),
  aliases: z.array(playerCommandAliasSchema).min(1).max(8),
  requirePermission: z.boolean(),
  prices: z.object({ normal: suicidePrice, handcuffed: suicidePrice, noglin: suicidePrice }),
});
export type PlayerSuicideSettings = z.infer<typeof suicideSettingsSchema>;
export const defaultPlayerSuicideSettings: PlayerSuicideSettings = {
  enabled: false,
  aliases: ['kill', 'zs', '自杀'],
  requirePermission: false,
  prices: { normal: 100, handcuffed: 10000, noglin: 10000 },
};
export const playerSuicideSettingsSchema = suicideSettingsSchema.default(() =>
  structuredClone(defaultPlayerSuicideSettings),
);
export type GamePlayerCommands = Record<GamePlayerCommandKind, string[]> & {
  suicide?: PlayerSuicideSettings;
};
export function gamePlayerCommands(
  aliases: PlayerCommandAliases,
  suicide: PlayerSuicideSettings,
): GamePlayerCommands {
  const withSlash = (items: string[]) => items.map((name) => '/' + playerCommandName(name));
  const game = Object.fromEntries(
    gamePlayerCommandKinds.map((kind) => [kind, withSlash(aliases[kind])]),
  ) as Record<GamePlayerCommandKind, string[]>;
  return { ...game, suicide: { ...suicide, aliases: withSlash(suicide.aliases) } };
}
const aliasMapSchema = z
  .record(z.enum(playerCommandKinds), z.array(playerCommandAliasSchema).min(1).max(8))
  .superRefine((aliases, context) => {
    const seen = new Set<string>();
    for (const kind of playerCommandKinds)
      for (const [index, alias] of aliases[kind].entries()) {
        const normalized = normalizePlayerCommand(alias);
        if (seen.has(normalized))
          context.addIssue({
            code: 'custom',
            path: [kind, index],
            message: `${alias} 已在指令列表中使用。`,
          });
        seen.add(normalized);
      }
  });
function migrateAliases(value: unknown, reserved: string[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { nickname: obsoleteNickname, ...aliases } = value as Record<string, unknown>;
  delete aliases.authorize;
  delete aliases.revoke;
  const used = new Set([
    ...reserved.map(normalizePlayerCommand),
    ...Object.values(aliases).flatMap((aliases: unknown) =>
      Array.isArray(aliases)
        ? aliases
            .filter((alias): alias is string => typeof alias === 'string')
            .map(normalizePlayerCommand)
        : [],
    ),
  ]);
  const nextAlias = (prefix: string) => {
    let command = prefix;
    for (let suffix = 2; used.has(command); suffix++) command = `${prefix}${suffix}`;
    used.add(command);
    return command;
  };
  if (!('lookup' in aliases) && obsoleteNickname !== undefined && Array.isArray(aliases.profile)) {
    const own = aliases.profile.filter(
      (alias) => typeof alias === 'string' && playerCommandName(alias) === '我的信息',
    );
    const lookup = aliases.profile.filter((alias) => !own.includes(alias));
    aliases.profile = own.length ? own : [nextAlias('我的信息')];
    if (lookup.length < 8 && !used.has('查询资料')) lookup.unshift(nextAlias('查询资料'));
    aliases.lookup = lookup.length ? lookup : [nextAlias('查询资料')];
  }
  for (const kind of [
    'direct',
    'logout',
    'red-packet-claim',
    'red-packet-send',
    'coin-rob',
    'coin-double',
    'coin-transfer',
  ] as const)
    if (!(kind in aliases)) aliases[kind] = [nextAlias(defaultPlayerCommandAliases[kind][0]!)];
  return aliases;
}
export const playerCommandAliasesSchema = z.preprocess(
  (value) => migrateAliases(value),
  aliasMapSchema,
);

export const nativePlayerCommandSchema = playerEventSchema.extend({
  stream: z.literal('commands'),
  kind: z.enum([...gamePlayerCommandKinds, 'help']),
  command: z
    .string()
    .regex(/^\/[a-zA-Z0-9_\-\p{Script=Han}]{1,30}$/u)
    .optional(),
  argument: z.string().max(80).optional(),
});
export const playerPresenceEventSchema = playerEventSchema.extend({
  stream: z.literal('presence'),
  uploadedCharacterId: z
    .string()
    .regex(/^[1-9]\d{0,19}$/)
    .optional(),
  character: z
    .object({ id: z.string().regex(/^[1-9]\d{0,19}$/), level: z.number().int().positive() })
    .optional(),
  tribe: z
    .object({ id: z.number().int().positive(), name: z.string().max(120) })
    .nullable()
    .optional(),
});
export const qqPlayerEventSchema = z.union([nativePlayerCommandSchema, playerPresenceEventSchema]);
export const qqPlayerBatchSchema = z.object({
  instanceId: z.uuid(),
  events: z.array(qqPlayerEventSchema).min(1).max(128),
});
export type NativePlayerCommand = z.infer<typeof nativePlayerCommandSchema>;
export type PlayerPresenceEvent = z.infer<typeof playerPresenceEventSchema>;
export type QqPlayerBatch = z.infer<typeof qqPlayerBatchSchema>;

const coins = z.number().int().min(0).max(100000000);
const weight = z.number().int().min(1).max(10000);
const coinPrize = z.object({ kind: z.literal('coins'), coins, weight });
const dinoPrize = z.object({
  kind: z.literal('dino'),
  speciesId: z.string().min(1).max(180),
  stats: dinoStatsSchema.transform((stats) => ({ ...stats, speed: 0 })),
  female: z.boolean().optional(),
  stryderRigs: stryderRigsSchema.optional(),
  weight,
});
const materialPrize = materialGrantInputSchema
  .pick({ itemIds: true, quantity: true })
  .extend({ kind: z.literal('materials'), weight });
const lotteryPrizeSchema = z
  .discriminatedUnion('kind', [coinPrize, dinoPrize, materialPrize])
  .superRefine((prize, context) => {
    if (prize.kind !== 'dino') return;
    const species = getDinoGrantSpecies(prize.speciesId);
    if (!species) {
      context.addIssue({ code: 'custom', path: ['speciesId'], message: '请选择 ASE 生物。' });
      return;
    }
    if (prize.stryderRigs && species.id !== STRYDER_SPECIES_ID)
      context.addIssue({
        code: 'custom',
        path: ['stryderRigs'],
        message: '只有泰克跨步者支持配件选择。',
      });
    const profile = previewDinoGrant(species, 0);
    if (
      dinoLevel(prize.stats) - 1 > profile.pointBudget ||
      dinoStatKeys.some((key) => prize.stats[key] > 0 && !profile.stats.includes(key))
    )
      context.addIssue({
        code: 'custom',
        path: ['stats'],
        message: '请按该物种的可分配属性点填写。',
      });
  });
export type PlayerLotteryPrize = z.infer<typeof lotteryPrizeSchema>;
export type PhysicalLotteryPrize = Exclude<PlayerLotteryPrize, { kind: 'coins' }>;

export function lotteryPrizeLabel(prize: PlayerLotteryPrize) {
  if (prize.kind === 'coins')
    return prize.coins ? `${prize.coins.toLocaleString('zh-CN')} 金币` : '未中奖';
  if (prize.kind === 'dino') {
    const species = getDinoGrantSpecies(prize.speciesId);
    return `${species?.name ?? prize.speciesId} · Lv.${species?.fixedLevel || dinoLevel(prize.stats)}`;
  }
  const names = prize.itemIds
    .slice(0, 3)
    .map((id) => getMaterialGrantItem(id)?.name ?? id)
    .join('、');
  return `${names}${prize.itemIds.length > 3 ? `等 ${prize.itemIds.length} 种物资` : ''} · 每种 ${prize.quantity.toLocaleString('zh-CN')}`;
}

const courierPlayers = z
  .array(steamIdSchema)
  .max(1000)
  .transform((ids) => [...new Set(ids)]);
export const courierSettingsSchema = z
  .object({
    mode: z.enum(['percent', 'fixed']),
    percent: z.number().int().min(0).max(100),
    fixed: z.number().int().min(0).max(playerSuicideMaxPrice),
    whitelist: courierPlayers,
    blacklist: courierPlayers,
  })
  .default(() => ({
    mode: 'percent' as const,
    percent: 50,
    fixed: 0,
    whitelist: [],
    blacklist: [],
  }));
export type CourierSettings = z.infer<typeof courierSettingsSchema>;
const linkSettingsSchema = z
  .object({
    scopeId: z.string().min(1).max(112),
    revision: z.number().int().nonnegative().default(0),
    groupId: z.uuid(),
    welcomeCoins: coins,
    checkInCoins: coins.optional(),
    checkInSource: z.enum(['shop', 'fixed']).optional(),
    checkInMultiplier: z.number().min(0).max(1000000).default(1),
    checkInIntervalMinutes: z.number().int().min(0).max(525600).default(0),
    lotteryIntervalMinutes: z.number().int().min(1).max(525600).default(1440),
    lotteryCostCoins: coins.default(0),
    lottery: z
      .array(
        z.union([
          lotteryPrizeSchema,
          coinPrize
            .omit({ kind: true })
            .strict()
            .transform((prize) => ({ ...prize, kind: 'coins' as const })),
        ]),
      )
      .max(30),
    coinRob: coinRobSettingsSchema,
    coinDouble: coinDoubleSettingsSchema,
    aliases: playerCommandAliasesSchema.default(() => structuredClone(defaultPlayerCommandAliases)),
    suicide: playerSuicideSettingsSchema,
    courier: courierSettingsSchema,
  })
  .superRefine((settings, context) => {
    if (!settings.suicide.enabled) return;
    const used = new Set(
      gamePlayerCommandKinds.flatMap((kind) => settings.aliases[kind].map(normalizePlayerCommand)),
    );
    for (const [index, alias] of settings.suicide.aliases.entries()) {
      const normalized = normalizePlayerCommand(alias);
      if (used.has(normalized))
        context.addIssue({
          code: 'custom',
          path: ['suicide', 'aliases', index],
          message: `${alias} 已被游戏内指令使用。`,
        });
      used.add(normalized);
    }
  })
  .transform((settings) => ({
    ...settings,
    checkInSource:
      settings.checkInSource ?? (settings.checkInCoins === undefined ? 'shop' : 'fixed'),
    checkInCoins: settings.checkInCoins ?? 0,
  }));
export const playerLinkSettingsSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const settings = value as Record<string, unknown>;
  const suicide = suicideSettingsSchema.safeParse(settings.suicide).data;
  if (!suicide?.enabled) return value;
  const aliases =
    settings.aliases ??
    Object.fromEntries(
      Object.entries(defaultPlayerCommandAliases).filter(([kind]) => kind !== 'coin-transfer'),
    );
  return { ...settings, aliases: migrateAliases(aliases, suicide.aliases) };
}, linkSettingsSchema);

export type PlayerLinkSettings = z.infer<typeof playerLinkSettingsSchema>;
export interface PlayerLink {
  id: string;
  scopeId: string;
  groupId: string;
  steamId: string;
  qqNumber: string | null;
  nickname: string | null;
  memberOpenId: string | null;
  boundAt: string;
}
export type PlayerLinkSummary = Omit<PlayerLink, 'memberOpenId'> & { groupAuthorized: boolean };
export interface ManagedPlayerQqBinding {
  nickname: string | null;
  boundAt: string;
  groupName: string | null;
  canUnlink: boolean;
}
export interface PlayerLinkView {
  checkInTiers?: { name: string; Amount?: number; CheckIn?: number }[];
  settings: PlayerLinkSettings | null;
  revision: number;
  otherBot: boolean;
  links: PlayerLinkSummary[];
  groups: { id: string; name: string; groupNumber: string }[];
  canConfigure: boolean;
}
