import { kitPointsError, shopRecord } from './shop-catalog';
import { z } from 'zod';
import type { GameBranch, Instance, Json, PlayerScope } from '@common/types';

export * from './shop-catalog';
export * from './dino-grants';
export * from './player-grants';
export * from './player-guard';
export * from './player-events';
export * from './qq-player-commands';
export * from './qq-coin-activities';
export const ARKSHOP_WALLET_NOTICE_TTL_MS = 120000;

export const arkShopUiKeys = [
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
] as const;
export const arkShopUiKeySchema = z.enum(arkShopUiKeys);
export type ArkShopUiKey = z.infer<typeof arkShopUiKeySchema>;

export const GAME_BRANCHES = [
  { value: 'public', label: '公开分支（361 系列，跟随 Steam 更新）' },
  { value: 'preaquatica', label: 'preaquatica（358 系列，跟随 Steam 更新）' },
] as const;
export const gameBranch = (value: string | undefined): GameBranch =>
  value === 'preaquatica' ? 'preaquatica' : 'public';
export const playerScope = (instance: Pick<Instance, 'id' | 'clusterId'>) =>
  instance.clusterId ? `cluster:${instance.clusterId}` : `instance:${instance.id}`;
export function playerScopes(instances: Instance[]): PlayerScope[] {
  const values = new Map<string, PlayerScope>();
  for (const instance of instances) {
    const id = playerScope(instance);
    const scope = values.get(id) ?? {
      id,
      name: instance.clusterId || `独立服 · ${instance.name}`,
      instanceIds: [],
      branch: gameBranch(instance.branch),
    };
    scope.instanceIds.push(instance.id);
    values.set(id, scope);
  }
  return [...values.values()];
}
export const playerKey = (scopeId: string, steamId: string) => `${scopeId}:${steamId}`;
export const activeManagement = (task: { status: string }) =>
  ['queued', 'leased', 'executing'].includes(task.status);
export const activeBan = (ban: { revokedAt: string | null; expiresAt: string | null }) =>
  !ban.revokedAt && (!ban.expiresAt || Date.parse(ban.expiresAt) > Date.now());
export function emptyPlayer(
  scopeId: string,
  steamId: string,
  name = steamId,
): import('@common/types').ManagedPlayer {
  const now = new Date().toISOString();
  return {
    id: playerKey(scopeId, steamId),
    scopeId,
    steamId,
    name,
    names: [name],
    firstSeenAt: now,
    lastSeenAt: now,
    onlineMaps: [],
    lastMapId: null,
    onlineSeconds: 0,
    tribeId: null,
    tribeName: null,
    addresses: [],
    devices: [],
    note: '',
    balance: null,
    balanceUpdatedAt: null,
    vip: [],
    vipUpdatedAt: null,
  };
}
/** Keep database connections and webhook credentials out of the shop editor. */
export function publicShopConfig(input: Record<string, Json>): Record<string, Json> {
  const result = JSON.parse(JSON.stringify(input)) as Record<string, Json>;
  for (const key of Object.keys(result)) if (/mysql|database/i.test(key)) delete result[key];
  delete result.ArkControlPublication;
  delete result.ArkControlCatalog;
  const general = result.General;
  if (general && typeof general === 'object' && !Array.isArray(general)) {
    delete general.Discord;
    delete general.DbPathOverride;
  }
  return result;
}
export function validateShopConfig(config: Record<string, Json>): string[] {
  const errors: string[] = [];
  if (
    config.General !== undefined &&
    (!config.General || typeof config.General !== 'object' || Array.isArray(config.General))
  )
    errors.push('General 必须是对象。');
  const general = config.General;
  const settings = shopRecord(general);
  if (settings.StackKits !== undefined && typeof settings.StackKits !== 'boolean')
    errors.push('General.StackKits 必须为布尔值。');
  const rate = z
    .number()
    .gt(0)
    .max(1)
    .refine((n) => Math.round(n * 1e6) / 1e6 === n);
  const tiers = shopRecord(settings.Permissions);
  if (settings.Permissions !== undefined) {
    if (!Object.hasOwn(tiers, 'Default')) errors.push('General.Permissions 必须包含 Default。');
    for (const [name, v] of Object.entries(tiers)) {
      if (
        !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name) ||
        !z
          .object({
            PriceMultiplier: rate,
            Amount: z.number().int().nonnegative().optional(),
            CheckIn: z.number().int().nonnegative().optional(),
          })
          .safeParse(v).success
      )
        errors.push(
          'General.Permissions.' +
            name +
            ' 请设置有效的倍率 (0, 1]（最多六位小数）及非负整数奖励。',
        );
    }
  }
  if (
    general &&
    typeof general === 'object' &&
    !Array.isArray(general) &&
    (general.ResourceTypes ?? general.resourceTypes) !== undefined
  ) {
    const types = z
      .array(
        z.object({
          resourceType: z.string().trim().min(1).max(64),
          description: z.string().trim().min(1).max(80),
        }),
      )
      .safeParse(
        Array.isArray(general.ResourceTypes)
          ? general.ResourceTypes.map((raw) => {
              const row = shopRecord(raw);
              return { resourceType: row.ResourceType, description: row.Description };
            })
          : (general.ResourceTypes ?? general.resourceTypes),
      );
    if (!types.success || new Set(types.data.map((t) => t.resourceType)).size !== types.data.length)
      errors.push('General.ResourceTypes 必须包含唯一的 resourceType 和非空 description。');
  }
  for (const category of ['ShopItems', 'SellItems', 'Kits']) {
    const entries = config[category];
    if (entries === undefined) continue;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      errors.push(`${category} 必须是对象。`);
      continue;
    }
    const numbers = new Map<number, string>();
    const groupNumbers = new Map<string, number>();
    for (const [id, value] of Object.entries(entries)) {
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) errors.push(`商品 ID 格式无效：${id}`);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${id} 必须是商品对象。`);
        continue;
      }
      if (
        category !== 'ShopItems' &&
        value.Permissions !== undefined &&
        typeof value.Permissions !== 'string'
      )
        errors.push(id + ' 的 Permissions 必须是权限字符串。');
      if (category === 'Kits') {
        const error = kitPointsError(value);
        if (error) errors.push(id + ' ' + error);
      }
      if (category === 'ShopItems') {
        const type = value.ResourceType ?? value.resourceType;
        if (type !== undefined && (typeof type !== 'string' || !type.trim() || type.length > 64))
          errors.push(id + ' 的 ResourceType 无效。');
        const { GroupId: group = id, ItemNumber: number, Permissions: permissions } = value;
        if (permissions !== undefined && typeof permissions !== 'string') {
          if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions))
            errors.push(id + ' 的 Permissions 必须为倍率对象或旧版权限字符串。');
          else
            for (const [name, v] of Object.entries(permissions))
              if (!Object.hasOwn(tiers, name) || !rate.safeParse(v).success)
                errors.push(id + '.Permissions.' + name + ' 必须使用已配置的等级和 (0, 1] 倍率。');
        }
        if (
          typeof group !== 'string' ||
          (value.GroupId !== undefined && !/^[a-zA-Z0-9_-]{1,80}$/.test(group))
        )
          errors.push(id + ' 的 GroupId 格式无效。');
        else if (number !== undefined) {
          if (
            typeof number !== 'number' ||
            !Number.isInteger(number) ||
            number < 1 ||
            number > 2147483647
          )
            errors.push(id + ' 的 ItemNumber 必须为正整数且不超过 2147483647。');
          else {
            if (
              Object.hasOwn(entries, String(number)) ||
              (numbers.has(number) && numbers.get(number) !== group)
            )
              errors.push(id + ' 的商品编号与其他组或数字 Key 冲突。');
            if (groupNumbers.has(group) && groupNumbers.get(group) !== number)
              errors.push(id + ' 同组商品编号必须一致。');
            numbers.set(number, group);
            groupNumbers.set(group, number);
          }
        }
      }
      if (
        value.ImprintPotion !== undefined &&
        (value.Type !== 'item' || typeof value.ImprintPotion !== 'boolean')
      )
        errors.push(id + ' 的留痕药标记仅适用于物品，且必须为布尔值。');
      if (
        value.RandomBaseStatPoints !== undefined &&
        (value.Type !== 'dino' ||
          typeof value.RandomBaseStatPoints !== 'number' ||
          !Number.isInteger(value.RandomBaseStatPoints) ||
          value.RandomBaseStatPoints < 1 ||
          value.RandomBaseStatPoints > 254 ||
          typeof value.Level !== 'number' ||
          value.Level <= value.RandomBaseStatPoints)
      )
        errors.push(id + ' 的随机属性必须为 1～254 的整数，且低于恐龙等级。');
      for (const key of ['Price', 'DefaultAmount', 'MinLevel', 'MaxLevel']) {
        const number = value[key];
        if (
          number !== undefined &&
          (!Number.isSafeInteger(number) ||
            (number as number) < 0 ||
            (number as number) > 2147483647)
        )
          errors.push(`${id}.${key} 必须是 0～2147483647 的整数。`);
      }
      if (
        typeof value.MinLevel === 'number' &&
        typeof value.MaxLevel === 'number' &&
        value.MinLevel > value.MaxLevel
      )
        errors.push(`${id} 的最低等级高于最高等级。`);
    }
  }
  if (JSON.stringify(config).length > 1_000_000) errors.push('商店配置超过 1 MB。');
  return errors;
}

export function arkShopTimedPoints(config: Record<string, Json>, permissions: readonly string[]) {
  const object = (value: Json | undefined) =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  const rewards = object(object(config.General)?.TimedPointsReward);
  const groups = object(object(config.General)?.Permissions) ?? object(rewards?.Groups);
  if (!groups) throw new Error('目标地图未配置 ArkShop VIP 回馈，请让服主检查商店设置。');
  let points = 0;
  for (const name of new Set(['Default', ...permissions])) {
    const amount = object(groups[name])?.Amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount)) continue;
    points = rewards?.StackRewards === true ? points + amount : Math.max(points, amount);
  }
  return Math.max(0, points);
}

export * from './platform';

export * from './tribe-protection';

export const shopFileCommand = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(1).max(80),
    filename: z.string().max(255),
    config: z.record(z.string(), z.json()),
    scopes: z.array(z.string()),
  }),
  z.object({
    action: z.literal('replace'),
    id: z.uuid(),
    filename: z.string().max(255),
    config: z.record(z.string(), z.json()),
  }),
  z.object({ action: z.literal('rename'), id: z.uuid(), name: z.string().trim().min(1).max(80) }),
  z.object({ action: z.literal('bind'), id: z.uuid(), scopes: z.array(z.string()) }),
  z.object({ action: z.literal('key'), scope: z.string(), key: arkShopUiKeySchema }),
  z.object({ action: z.literal('restore'), id: z.uuid(), version: z.uuid() }),
  z.object({ action: z.literal('delete'), id: z.uuid() }),
]);
export type ShopFileCommand = z.infer<typeof shopFileCommand>;
export interface ShopFileVersion {
  id: string;
  filename: string;
  updatedAt: string;
  items: number;
  kits: number;
  sell: number;
}
export interface ShopFileInfo {
  id: string;
  name: string;
  versions: ShopFileVersion[];
}
export interface ShopLibraryView {
  revision: number;
  files: (ShopFileInfo & { editable: boolean; shared: boolean })[];
  scopes: {
    id: string;
    name: string;
    maps: number;
    key: ArkShopUiKey;
    fileId?: string;
    editable: boolean;
  }[];
}
export function shopCounts(config: Record<string, Json>) {
  return {
    items: Object.keys(shopRecord(config.ShopItems)).length,
    kits: Object.keys(shopRecord(config.Kits)).length,
    sell: Object.keys(shopRecord(config.SellItems)).length,
  };
}
