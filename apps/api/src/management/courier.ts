import { randomInt } from 'node:crypto';
import {
  courierTrophies,
  courierSettingsSchema,
  shopPrice,
  shopTier,
  maxCoinChange,
  type Json,
  type CourierSettings,
} from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure';
import { invalid } from './platform-wallet';

const object = (v?: Json): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};

export function courierPrice(
  config: Record<string, Json>,
  groups: string[],
  product: string | undefined,
  quantity: number,
  steamId = '',
  settings: CourierSettings = courierSettingsSchema.parse(undefined),
) {
  if (settings.blacklist.includes(steamId)) return invalid('你已被禁止寄快递。');
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000)
    return invalid('寄送数量无效。');
  const trophy = courierTrophies.find((t) => t.id === product);
  if (product !== 'element' && product !== 'shard' && !trophy)
    return invalid('只支持元素、碎片和指定战利品。');
  if (settings.whitelist.includes(steamId)) return 0;
  if (settings.mode === 'fixed') return settings.fixed;
  if (!settings.percent) return 0;
  const name =
    product === 'element' ? 'PrimalItemResource_Element' : 'PrimalItemResource_ElementShard';
  const blueprint =
    trophy?.blueprint ??
    "Blueprint'/Game/PrimalEarth/CoreBlueprints/Resources/" + name + '.' + name + "'";
  const tier = shopTier(config, groups);
  let fee = Infinity;
  for (const raw of Object.values(object(config.ShopItems))) {
    const item = object(raw);
    if (
      item.Type !== 'item' ||
      !Array.isArray(item.Items) ||
      item.Items.length !== 1 ||
      item.ImprintPotion
    )
      continue;
    if (
      item.Permissions &&
      typeof item.Permissions === 'object' &&
      !Object.hasOwn(item.Permissions, tier.name)
    )
      continue;
    if (
      item.Permissions &&
      typeof item.Permissions !== 'object' &&
      (typeof item.Permissions !== 'string' ||
        !item.Permissions.split(',').some((g) => groups.includes(g.trim())))
    )
      continue;
    const spec = object(item.Items[0]);
    const count = Number(spec.Amount ?? 1);
    const price = shopPrice(item, tier);
    if (
      spec.Blueprint !== blueprint ||
      spec.ForceBlueprint ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      !Number.isSafeInteger(price) ||
      price <= 0
    )
      continue;
    const denominator = BigInt(count) * 100n;
    const numerator = BigInt(price) * BigInt(quantity) * BigInt(settings.percent);
    fee = Math.min(fee, Number((numerator + denominator - 1n) / denominator));
  }
  if (!Number.isFinite(fee)) return invalid('已发布商店没有可用的同类商品。');
  if (fee > maxCoinChange) return invalid('运费超限，请分批寄送。');
  return fee;
}

export function newCode() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (;;) {
    const code = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
    if (/[A-Z]/.test(code) && /[0-9]/.test(code)) return code;
  }
}

// Database.transaction serializes reservations across all maps. Retain used codes to prevent replay.
export async function reserveCode(db: Database, c: Connection) {
  for (let i = 0; i < 32; i++) {
    const code = newCode();
    if (!(await db.get('courier-mail', code, c))) return code;
  }
  return invalid('暂时无法分配邮寄码，请稍后重试。');
}

export async function claimParcel(
  db: Database,
  c: Connection,
  scope: string,
  steamId: string,
  order: string,
  code: string,
) {
  const now = Date.now();
  const attempts = await db.get('courier-attempts', steamId, c);
  const window =
    attempts && attempts.since > now - 60000 ? attempts : { id: steamId, since: now, count: 0 };
  if (window.count >= 5) return '邮寄码错误次数过多，请稍后重试。';
  const mail = /^[A-Z0-9]{4}$/.test(code) ? await db.get('courier-mail', code, c) : null;
  if (!mail || mail.scopeId !== scope || mail.pending || mail.closed) {
    await db.put('courier-attempts', { ...window, count: window.count + 1 }, c);
    return '邮寄码无效、尚未寄出或已被领取。';
  }
  await db.put('courier-mail', { ...mail, pending: order }, c);
  return mail;
}

export async function settleParcel(
  db: Database,
  c: Connection,
  code: string,
  orderId: string,
  sending: boolean,
  success: boolean,
) {
  const mail = await db.get('courier-mail', code, c);
  if (!mail || mail.pending !== orderId) return invalid('快递状态已变化，请核实订单。');
  // Failed sends and completed claims permanently retire the code.
  await db.put('courier-mail', { ...mail, pending: undefined, closed: sending !== success }, c);
}
