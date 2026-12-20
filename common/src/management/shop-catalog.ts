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
};
export type PublicShop = {
  resourceTypes: ShopResourceType[];
  items: PublicProduct[];
  command: string;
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
  if (typeof item.resourceType === 'string' && item.resourceType.trim())
    return item.resourceType.trim();
  if (item.ImprintPotion) return 'consumable';
  const prefix = String(item.Description ?? '').split('-')[0] ?? '';
  return names.get(prefix) ?? (item.Type === 'dino' ? 'creature' : 'other');
}

export function resourceTypes(config: Record<string, Json>) {
  const configured = shopRecord(config.General).resourceTypes;
  const types = new Map<string, string>();
  if (Array.isArray(configured))
    for (const entry of configured) {
      const { resourceType, description } = shopRecord(entry);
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
