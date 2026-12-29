import {
  maxCoinChange,
  kitAccess,
  shopTier,
  shopPrice,
  playerKey,
  productResourceType,
  resourceTypes,
  shopRecord,
  type Json,
  type ManagedPlayer,
  type PublicProduct,
  type PublicShop,
} from '@ark-control/common';
import { BusinessError, type Database } from '@/infrastructure';
import { runInWorkspace } from '@/workspaces/context';
import { activeVipGroups, isAssignableVipGroup } from './arkshop-players';
import { allowed } from './platform-shop';

export function publicCatalog(
  config: Record<string, Json>,
  player?: ManagedPlayer | null,
  vip?: string,
): PublicShop {
  // Undefined means a guest browsing offers. Unknown Steam IDs have only Default access.
  const offers = shopRecord(config.ShopItems);
  const rewards = shopRecord(shopRecord(config.General).TimedPointsReward);
  const tiers = shopRecord(shopRecord(config.General).Permissions);
  const modern = !!tiers.Default;
  const levels = new Set(Object.keys(shopRecord(rewards.Groups)));
  for (const raw of Object.values(offers)) {
    const permissions = shopRecord(raw).Permissions;
    if (typeof permissions === 'string')
      for (const name of permissions.split(',')) levels.add(name.trim());
  }
  const vipLevels = modern
    ? Object.keys(tiers)
        .filter(isAssignableVipGroup)
        .sort(
          (a, b) =>
            Number(shopRecord(tiers[b]).PriceMultiplier) -
            Number(shopRecord(tiers[a]).PriceMultiplier),
        )
    : [...levels]
        .filter((name) => /^s?vip\d*$/i.test(name))
        .sort(
          (a, b) =>
            Number(/^s/i.test(a)) - Number(/^s/i.test(b)) ||
            a.localeCompare(b, 'en', { numeric: true }),
        );
  const selected = player === undefined ? vip : undefined;
  const requested = selected?.replace(/^(\d+)$/, 'vip$1').toLowerCase();
  const previewVip = vipLevels.find((v) => v.toLowerCase() === requested);
  if (selected && !previewVip)
    throw new BusinessError('INVALID_VIP', '此商店没有该 VIP 等级。', 400);
  const groups = previewVip ? ['Default', previewVip] : activeVipGroups(player ?? { vip: [] });
  const tier = shopTier(config, groups);
  const priceMultipliers = modern
    ? Object.fromEntries(
        ['Default', ...vipLevels].map((k) => [k, Number(shopRecord(tiers[k]).PriceMultiplier)]),
      )
    : undefined;
  const personalized = player !== undefined || !!previewVip;
  const level = player?.lastMapId
    ? player.mapProfiles?.[player.lastMapId]?.character?.value.level
    : undefined;
  const rows = new Map<string, PublicProduct>();
  for (const [key, value] of Object.entries(offers)) {
    const item = shopRecord(value);
    if (
      !/^[a-zA-Z0-9_-]{1,80}$/.test(key) ||
      ['__proto__', 'prototype', 'constructor'].includes(key)
    )
      continue;
    const price = shopPrice(item, tier);
    if (!Number.isSafeInteger(price) || price < 1 || price > maxCoinChange) continue;
    const minLevel = Number(item.MinLevel ?? 1);
    const maxLevel = Number(item.MaxLevel ?? 999);
    if (
      personalized &&
      (!allowed(item, groups, tier.name) ||
        (level !== undefined && (level < minLevel || level > maxLevel)))
    )
      continue;
    const group = !personalized ? key : String(item.GroupId ?? key);
    const current = rows.get(group);
    if (current && (current.price < price || (current.price === price && current.key < key)))
      continue;
    rows.set(group, {
      key,
      number: typeof item.ItemNumber === 'number' ? item.ItemNumber : null,
      description: typeof item.Description === 'string' ? item.Description : key,
      price,
      ...(modern
        ? {
            singleOnly: item.Type !== 'item' || !!item.ImprintPotion,
            basePrice: Number(item.Price),
            multipliers: Object.fromEntries(
              Object.entries(shopRecord(item.Permissions)).filter(
                ([k, v]) => Object.hasOwn(priceMultipliers!, k) && typeof v === 'number',
              ),
            ) as Record<string, number>,
          }
        : {}),
      minLevel,
      maxLevel,
      restricted: !allowed(item, ['Default']),
      resourceType: productResourceType(item),
      maxQuantity:
        item.Type === 'item' && !item.ImprintPotion
          ? Math.min(10000, Math.floor(maxCoinChange / price))
          : 1,
    });
  }
  const items = [...rows.values()].sort(
    (a, b) =>
      (a.number ?? Infinity) - (b.number ?? Infinity) ||
      Number(a.restricted) - Number(b.restricted) ||
      b.price - a.price,
  );
  const used = new Set(items.map((item) => item.resourceType));
  const messages = shopRecord(config.Messages);
  const command = (value: Json | undefined, fallback: string) =>
    typeof value === 'string' && /^\/[^\s/]{1,48}$/u.test(value) ? value : fallback;
  function extras(section: 'Kits' | 'SellItems'): PublicProduct[] {
    const kit = section === 'Kits';
    const result: PublicProduct[] = [];
    for (const [key, value] of Object.entries(shopRecord(config[section]))) {
      if (
        !/^[a-zA-Z0-9_-]{1,80}$/.test(key) ||
        ['__proto__', 'prototype', 'constructor'].includes(key)
      )
        continue;
      const item = shopRecord(value);
      const price = kit ? 0 : Number(item.Price),
        amount = Number(kit ? (item.DefaultAmount ?? 0) : (item.Amount ?? 1));
      if (
        !Number.isSafeInteger(price) ||
        price > maxCoinChange ||
        (!kit && price <= 0) ||
        !Number.isSafeInteger(amount) ||
        amount < (kit ? 0 : 1) ||
        amount > 2147483647
      )
        continue;
      const requirement = typeof item.Permissions === 'string' ? item.Permissions : '';
      result.push({
        key,
        number: null,
        description: typeof item.Description === 'string' ? item.Description : key,
        resourceType: kit ? 'kit' : 'sell',
        price,
        ...(kit && typeof item.Points === 'number' ? { points: item.Points } : {}),
        amount,
        requirement: kit ? kitAccess(config, requirement).label : requirement,
        restricted: !allowed(item, ['Default']),
        minLevel: Number(item.MinLevel ?? 1),
        maxLevel: Number(item.MaxLevel ?? 999),
        maxQuantity: kit
          ? 1
          : Math.min(10000, Math.floor(maxCoinChange / price), Math.floor(2147483647 / amount)),
      });
    }
    return result;
  }
  return {
    items,
    vipLevels,
    previewVip: modern && tier.name !== 'Default' ? tier.name : previewVip,
    priceMultipliers,
    kits: extras('Kits'),
    sellItems: extras('SellItems'),
    kitCommand: command(messages.KitCmd, '/kit'),
    sellCommand: command(messages.SellCmd, '/sell'),
    resourceTypes: resourceTypes(config).filter((t) => used.has(t.resourceType)),
    command: command(messages.BuyCmd, '/buy'),
  };
}

export async function loadPublicShop(
  db: Database,
  groupId: string,
  steamId?: string,
  workspace?: string,
  vip?: string,
) {
  const scope = 'cluster:' + groupId;
  const tenant = await db.publishedShopWorkspace(scope, workspace);
  const missing = () =>
    new BusinessError(
      'PUBLIC_SHOP_UNAVAILABLE',
      '未找到已发布的商店，请核对互通组或使用管理页分享的链接。',
      404,
    );
  if (!tenant) throw missing();
  return runInWorkspace(tenant, async () => {
    const publication = (await db.get('shop-publications', scope))?.publicationId;
    const shop = publication ? await db.get('shop-history', publication) : null;
    if (!shop || shop.scopeId !== scope) throw missing();
    const player = steamId ? await db.get('managed-players', playerKey(scope, steamId)) : undefined;
    return publicCatalog(shop.config, player, vip);
  });
}
