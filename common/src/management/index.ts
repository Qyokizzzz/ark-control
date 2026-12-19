import { z } from 'zod';
import type { GameBranch, Instance, Json, PlayerScope } from '@common/types';

export * from './independent-shop';
export * from './dino-grants';
export * from './player-grants';
export * from './player-guard';
export * from './player-events';
export * from './qq-player-commands';
export * from './qq-coin-activities';
export * from './arkshop-wallet';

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
export const arkShopUiSnapshotSchema = z.object({
  installed: z.boolean(),
  key: arkShopUiKeySchema.nullable(),
  hash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  error: z.string().optional(),
});
export type ArkShopUiSnapshot = z.infer<typeof arkShopUiSnapshotSchema>;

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
  for (const category of ['ShopItems', 'SellItems', 'Kits']) {
    const entries = config[category];
    if (entries === undefined) continue;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      errors.push(`${category} 必须是对象。`);
      continue;
    }
    for (const [id, value] of Object.entries(entries)) {
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) errors.push(`商品 ID 格式无效：${id}`);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${id} 必须是商品对象。`);
        continue;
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
  const groups = object(rewards?.Groups);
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
