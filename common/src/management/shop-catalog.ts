import { maxCoinChange } from './qq-coin-activities';
import type { Json } from '@common/types';

export type ShopResourceType = { resourceType: string; description: string };
export type PublicProduct = {
  key: string;
  number: number | null;
  description: string;
  resourceType: string;
  price: number;
  maxQuantity: number;
  minLevel: number;
  maxLevel: number;
  restricted: boolean;
  singleOnly?: boolean;
  basePrice?: number;
  multipliers?: Record<string, number>;
  requirement?: string;
  points?: number;
  amount?: number;
};
export type PublicShop = {
  resourceTypes: ShopResourceType[];
  items: PublicProduct[];
  command: string;
  kits: PublicProduct[];
  sellItems: PublicProduct[];
  kitCommand: string;
  sellCommand: string;
  priceMultipliers?: Record<string, number>;
  vipLevels: string[];
  previewVip?: string;
};

const names = new Map([
  ['生物', 'creature'],
  ['龙种', 'breeding'],
  ['资源', 'resource'],
  ['建筑', 'structure'],
  ['消耗品', 'consumable'],
  ['武器', 'weapon'],
  ['装备', 'armor'],
  ['鞍具', 'saddle'],
  ['弹药', 'ammo'],
  ['蓝图', 'blueprint'],
  ['解锁', 'unlock'],
  ['肉类', 'meat'],
  ['蛋', 'egg'],
  ['饲料', 'kibble'],
  ['种子', 'seed'],
  ['其他', 'other'],
]);

export const shopRecord = (v?: Json): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};
export function productResourceType(item: Record<string, Json>) {
  const type = item.ResourceType ?? item.resourceType;
  if (typeof type === 'string' && type.trim()) return type.trim();
  if (item.ImprintPotion) return 'consumable';
  const prefix = String(item.Description ?? '').split('-')[0] ?? '';
  return names.get(prefix) ?? (item.Type === 'dino' ? 'creature' : 'other');
}

export function resourceTypes(config: Record<string, Json>) {
  const general = shopRecord(config.General);
  const configured = general.ResourceTypes ?? general.resourceTypes;
  const types = new Map<string, string>();
  if (Array.isArray(configured))
    for (const entry of configured) {
      const e = shopRecord(entry);
      const resourceType = e.ResourceType ?? e.resourceType,
        description = e.Description ?? e.description;
      if (
        typeof resourceType === 'string' &&
        typeof description === 'string' &&
        resourceType.trim() &&
        description.trim()
      )
        types.set(resourceType.trim(), description.trim());
    }
  const used = new Set(
    Object.values(shopRecord(config.ShopItems)).map((v) => productResourceType(shopRecord(v))),
  );
  for (const [label, type] of names) if (used.has(type) && !types.has(type)) types.set(type, label);
  for (const type of used) if (!types.has(type)) types.set(type, type);
  return Array.from(types, ([resourceType, description]) => ({ resourceType, description }));
}

// Fill legacy catalogs on save without changing the currently published revision.
export function classifyShop(config: Record<string, Json>) {
  const entries = shopRecord(config.ShopItems);
  if (!Object.keys(entries).length) return config;
  const general = shopRecord(config.General);
  if (general.ResourceTypes !== undefined || general.Permissions !== undefined) return config;
  return {
    ...config,
    General: { ...general, resourceTypes: resourceTypes(config) },
    ShopItems: Object.fromEntries(
      Object.entries(entries).map(([key, value]) => {
        const item = shopRecord(value);
        return [key, { ...item, resourceType: productResourceType(item) }];
      }),
    ),
  };
}

export function kitPointsError(item: Record<string, Json>) {
  if (
    Array.isArray(item.Commands) &&
    item.Commands.some((entry) =>
      /^\s*AddPoints\s+\{steamid\}\s+/i.test(String(shopRecord(entry).Command)),
    )
  )
    return '请将 AddPoints {steamid} 指令改为礼包的 Points 字段。';
  if (item.Points === undefined) return;
  if (
    typeof item.Points !== 'number' ||
    !Number.isSafeInteger(item.Points) ||
    item.Points < 1 ||
    item.Points > maxCoinChange
  )
    return 'Points 必须是 1 至 100000000 的整数。';
  if (
    [item.Items, item.Dinos, item.Commands].some(
      (value) => value !== undefined && (!Array.isArray(value) || value.length > 0),
    )
  )
    return 'Points 仅用于纯金币礼包，请将物品、生物和指令拆分到其他礼包。';
}

// JSON object order and price multipliers do not define privilege levels.
const kitRanks = ['vip1', 'vip2', 'vip3', 'vip4', 'vip5', 'svip', 'ssvip', 'sssvip', 'god'];

export function kitAccess(config: Record<string, Json>, permissions: string) {
  const general = shopRecord(config.General);
  const tiers = shopRecord(general.Permissions);
  const allowed = new Set(permissions.split(',').map((key) => key.trim()));
  const labels = [...allowed].map((key) => {
    if (general.StackKits !== true || !Object.hasOwn(tiers, key)) return key;
    const rank = kitRanks.indexOf(key.toLowerCase());
    if (rank < 0) return key;
    const higher = Object.keys(tiers).filter((name) => kitRanks.indexOf(name.toLowerCase()) > rank);
    for (const name of higher) allowed.add(name);
    return higher.length ? key.toUpperCase() + ' 及以上' : key;
  });
  return { allowed, label: labels.join(' / ') };
}

export function shopTier(config: Record<string, Json>, groups: readonly string[]) {
  const tiers = shopRecord(shopRecord(config.General).Permissions);
  let name = 'Default',
    multiplier = Number(shopRecord(tiers.Default).PriceMultiplier ?? 1);
  for (const key of groups) {
    if (key === 'Default' || !Object.hasOwn(tiers, key)) continue;
    const rate = Number(shopRecord(tiers[key]).PriceMultiplier ?? 1);
    if (name === 'Default' || rate < multiplier || (rate === multiplier && key < name)) {
      name = key;
      multiplier = rate;
    }
  }
  return { name, multiplier };
}

export function unitPrice(price: number, multiplier: number) {
  return price > 0
    ? Math.max(1, Math.floor((price * Math.round(multiplier * 1_000_000) + 500_000) / 1_000_000))
    : price;
}
export function shopPrice(item: Record<string, Json>, tier: ReturnType<typeof shopTier>) {
  const multiplier = Number(shopRecord(item.Permissions)[tier.name] ?? tier.multiplier);
  return unitPrice(Number(item.Price), multiplier);
}
export function offerName(name: string, tier: string, multiplier: number) {
  if (multiplier >= 1) return name;
  return `${name} · ${tier.toUpperCase()} ${Number(((1 - multiplier) * 100).toFixed(4))}%折扣`;
}

export function checkInReward(
  tier: { Amount?: number; CheckIn?: number },
  source: 'shop' | 'fixed',
  multiplier: number,
) {
  const value = source === 'fixed' ? tier.CheckIn : tier.Amount;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.min(maxCoinChange, Math.floor(value * (source === 'fixed' ? 1 : multiplier)));
}
