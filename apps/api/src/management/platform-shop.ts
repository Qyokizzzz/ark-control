import { courierPrice, reserveCode, claimParcel, settleParcel } from './courier';
import { activeVipGroups } from './arkshop-players';
import { createHash } from 'node:crypto';
import type { PlatformRequest as Request, PlatformReceipt as Receipt } from '@ark-control/common';
import {
  arkShopTimedPoints,
  activeBan,
  kitAccess,
  kitPointsError,
  shopPrice,
  shopTier,
  emptyPlayer,
  playerKey,
  playerScope,
  maxCoinChange,
} from '@ark-control/common';
import type { Json, LedgerEntry } from '@ark-control/common';
import { BusinessError } from '@/infrastructure';
import type { Connection, Database } from '@/infrastructure';
import { account, applyChange, invalid, outstanding } from './platform-wallet';
import { enforceShopStrike, kickReason } from './shop-enforcement';

const object = (v?: Json): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};
export function allowed(item: Record<string, Json>, groups: string[], tier = 'Default') {
  return (
    !item.Permissions ||
    (typeof item.Permissions === 'object' &&
      !Array.isArray(item.Permissions) &&
      Object.hasOwn(item.Permissions, tier)) ||
    (typeof item.Permissions === 'string' &&
      item.Permissions.split(',').some((group) => groups.includes(group.trim())))
  );
}
export function quote(
  config: Record<string, Json>,
  req: Pick<Request, 'kind' | 'product' | 'amount' | 'quantity'>,
  groups: string[],
) {
  const { product, kind, quantity } = req;
  if (!product || ['__proto__', 'prototype', 'constructor'].includes(product))
    return invalid('商品编号无效。');
  const section = kind === 'buy' ? 'ShopItems' : kind === 'sell' ? 'SellItems' : 'Kits';
  const catalog = object(config[section]);
  if (!Object.hasOwn(catalog, product)) return invalid('请发布当前地图的商店配置。');
  const item = object(catalog[product]);
  const tier = shopTier(config, groups);
  let eligible = allowed(item, groups, tier.name);
  if (section === 'Kits' && typeof item.Permissions === 'string' && item.Permissions) {
    const { allowed: kitGroups } = kitAccess(config, item.Permissions);
    eligible = groups.some((group) => kitGroups.has(group));
  }
  if ((kind !== 'buy' && typeof item.Permissions === 'object') || !eligible)
    return invalid('缺少商品所需权限。');
  if (section === 'Kits') {
    const error = kitPointsError(item);
    if (error) return invalid(error);
  }
  // A VIP change after login must never cause a higher charge.
  if (
    kind === 'buy' &&
    item.GroupId &&
    Object.values(catalog).some((value) => {
      const other = object(value);
      return (
        other.GroupId === item.GroupId &&
        shopPrice(other, tier) < shopPrice(item, tier) &&
        allowed(other, groups, tier.name)
      );
    })
  )
    return invalid('当前有更优惠的价格，请刷新商店后重试。');
  if (
    (kind === 'kit' || (kind === 'buy' && (item.Type !== 'item' || item.ImprintPotion === true))) &&
    quantity !== 1
  )
    return invalid('此商品只能逐个购买。');
  const total =
    kind === 'kit' ? 0 : (kind === 'buy' ? shopPrice(item, tier) : Number(item.Price)) * quantity;
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    total > maxCoinChange ||
    req.amount !== total ||
    (!total && kind !== 'kit')
  )
    return invalid('价格不一致或超限，请重新发布商店。');
  return {
    total,
    points: kind === 'kit' && typeof item.Points === 'number' ? item.Points : 0,
    kit:
      section === 'Kits'
        ? {
            id: product,
            initial: Number(item.DefaultAmount ?? 0),
            delta: kind === 'kit' ? -1 : quantity,
          }
        : undefined,
  };
}

export type PushBalance = (
  scope: string,
  steamId: string,
  balance: number,
  version: number,
  connection: Connection,
) => Promise<void>;

export async function platformMessage(
  db: Database,
  hostId: string,
  mapId: string,
  req: Request | Receipt,
  push: PushBalance,
) {
  return db.transaction(async (c) => {
    const map = await db.get('instances', mapId, c);
    if (!map || map.hostId !== hostId)
      throw new BusinessError('MAP_NOT_FOUND', '未找到地图。', 404);
    const scope = playerScope(map);

    const { id, steamId } = req;
    const saved = await db.get('platform-requests', id, c);
    const fingerprint = createHash('sha256').update(JSON.stringify(req)).digest('hex');
    const key = [c, db.workspaceId, scope, steamId] as const;
    const at = new Date().toISOString();
    if (
      saved &&
      (saved.instanceId !== mapId || saved.scopeId !== scope || saved.steamId !== steamId)
    )
      return invalid('交易归属不匹配。');
    if ('outcome' in req) {
      if (!saved) return { ok: false, message: '未找到已受理订单。' };
      return finishPlatformOrder(db, c, req, push);
    }
    if (saved) {
      if (saved.fingerprint !== fingerprint) return invalid('交易编号已使用。');
      return saved.status === 'completed' || saved.status === 'pending'
        ? saved.reply
        : { ok: false, message: '该订单已经处理。' };
    }
    const delivered =
      req.kind === 'delivered-buy' || req.kind === 'delivered-kit' || req.kind === 'delivered-sell';
    if (
      !delivered &&
      req.kind !== 'restricted-attempt' &&
      (map.status !== 'running' || req.expiresAt < Date.now() || req.expiresAt > Date.now() + 90000)
    )
      return invalid('请求已过期或地图尚未就绪。');
    const pid = playerKey(scope, steamId);
    const player = await db.get('managed-players', pid, c);
    if (req.kind === 'login') {
      const restriction = await db.get('shop-restrictions', pid, c);
      await db.put(
        'managed-players',
        {
          ...(player ?? emptyPlayer(scope, steamId, steamId)),
          lastMapId: mapId,
          lastSeenAt: at,
        },
        c,
      );
      const row = await account(...key);
      const debt = (await outstanding(...key)).length > 0;
      return {
        ok: true,
        debt,
        balance: row.points,
        restricted: Boolean(restriction),
        ...(restriction ? { restrictionId: restriction.orderId } : {}),
        localSales: !debt && !restriction && row.points >= 0 && req.supportsLocalSales === true,
        localServices: req.supportsLocalServices === true,
        version: row.version,
        kits: row.kits,
        groups: activeVipGroups(player ?? { vip: [] }),
      };
    }
    if (req.kind === 'courier-list') {
      const row = await account(...key);
      const sent = (await db.listBy('courier-mail', 'sender', steamId, c)).filter(
        (p) => p.scopeId === scope && !p.closed && !p.pending,
      );
      return {
        ok: true,
        balance: row.points,
        version: row.version,
        parcels: sent
          .slice(0, 10)
          .map((p) => ({ code: p.id, product: p.product, quantity: p.quantity })),
      };
    }
    if (!player) return invalid('正在同步玩家，请稍后重试。');
    const groups = activeVipGroups(player);
    const recordAnomaly = async (
      reason: string,
      balance: number,
      restrictedAtAttempt: boolean,
      version: number,
      eligible: boolean,
      fields: Partial<import('../infrastructure/database').RecordMap['shop-anomalies']> = {},
    ) => {
      const previous = await db.get('shop-restrictions', pid, c);
      const current = previous ?? { id: pid, orderId: id, strikes: 0 };
      // A restriction ID is issued by the platform after correcting a balance.
      // Orders already in flight, old wallet snapshots and chat commands lack this proof.
      const counted =
        eligible &&
        !current.banId &&
        (!previous ||
          (restrictedAtAttempt &&
            req.restrictionId === previous.orderId &&
            req.accountVersion === version &&
            req.expiresAt >= Date.now() &&
            map.status === 'running'));
      const strikes = (current.strikes ?? 0) + (counted ? 1 : 0);
      const { action, banId } = counted
        ? await enforceShopStrike(db, c, map, steamId, id, strikes)
        : {};
      if ((!previous || counted) && reason !== 'pending-order')
        await db.put('shop-restrictions', { ...current, strikes, ...(banId ? { banId } : {}) }, c);
      // Snapshot the order's authenticated source, not the player's latest presence
      // or a different map receiving the cluster-wide ban.
      const location = {
        id: map.id,
        hostId: map.hostId,
        name: map.name,
        map: map.map,
        mapLabel: map.mapLabel,
        gamePort: map.gamePort,
      };
      const occurredAt =
        req.occurredAt && req.occurredAt <= Date.parse(at)
          ? new Date(req.occurredAt).toISOString()
          : at;
      if (!player.lastShopAnomaly || player.lastShopAnomaly.occurredAt <= occurredAt)
        await db.put(
          'managed-players',
          { ...player, lastShopAnomaly: { location, occurredAt } },
          c,
        );
      await db.put(
        'shop-anomalies',
        {
          id,
          location,
          scopeId: scope,
          instanceId: mapId,
          steamId,
          createdAt: at,
          restrictedAtAttempt,
          strikes,
          counted,
          ...(action ? { action } : {}),
          evidence: { addresses: player.addresses ?? [], devices: player.devices ?? [] },
          reason,
          balance,
          request: req,
          ...fields,
        },
        c,
      );
      return action;
    };
    if (req.kind === 'restricted-attempt') {
      const restriction = await db.get('shop-restrictions', pid, c);
      if (!restriction) return { ok: false };
      const owner = await account(...key);
      const published = await db.get('shop-publications', scope, c);
      const input = req.rejectedInput!;
      const catalog =
        published?.publicationId && published.publicationId === req.publicationId
          ? await db.get('shop-history', published.publicationId, c)
          : null;
      const items = object(catalog?.config.ShopItems);
      const malformed =
        input.quantity <= 0 ||
        input.quantity > 10000 ||
        !input.product ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(input.product);
      const denied =
        Object.hasOwn(items, input.product) &&
        !allowed(object(items[input.product]), groups, shopTier(catalog!.config, groups).name);
      await recordAnomaly(
        'invalid-input',
        owner.points,
        true,
        owner.version,
        catalog?.scopeId === scope && (malformed || denied),
      );
      const reply = { ok: true, recorded: true };
      await db.put(
        'platform-requests',
        {
          id,
          scopeId: scope,
          instanceId: mapId,
          steamId,
          reply,
          fingerprint,
          status: 'completed',
          debit: 0,
          createdAt: at,
          player: req.player,
          occurredAt: req.occurredAt,
        },
        c,
      );
      return reply;
    }
    if (delivered) {
      const existingReview = await db.get('shop-anomalies', id, c);
      if (existingReview?.reason === 'delivery')
        return invalid('订单已进入人工核实，不能重复入账。');
      const operation =
        req.kind === 'delivered-kit' ? 'kit' : req.kind === 'delivered-sell' ? 'sell' : 'buy';
      const owner = await account(...key);
      const restriction = await db.get('shop-restrictions', pid, c);
      const history = await db.get('shop-history', req.publicationId!, c);
      let valid = history?.scopeId === scope;
      let credit = 0;
      let kit: ReturnType<typeof quote>['kit'];
      let remainingMismatch = false;
      if (valid) {
        try {
          const price = quote(history!.config, { ...req, kind: operation }, groups);
          if (operation === 'kit' && price.kit) {
            const remaining = owner.kits[price.kit.id]?.Amount ?? price.kit.initial;
            remainingMismatch = remaining !== req.kitRemaining;
            if (
              remaining < 1 ||
              price.points !== req.kitPoints ||
              object(object(history!.config.Kits)[price.kit.id]).OnlyFromSpawn === true
            )
              valid = false;
            else {
              kit = price.kit;
              credit = price.points;
            }
          } else if (operation === 'sell') credit = price.total;
        } catch (error) {
          if (!(error instanceof BusinessError)) throw error;
          valid = false;
        }
      }
      const before = owner.points;
      if (credit && before + credit + owner.reserved > 2147483647) {
        valid = false;
        credit = 0;
        kit = undefined;
      }
      const queue = await outstanding(...key);
      const review = operation === 'buy' && !valid;
      const due = operation === 'buy' && valid && (before < req.amount || queue.length > 0);
      const mismatch = !valid || before !== req.before || remainingMismatch;
      const restricted = Boolean(restriction) || mismatch;
      const item = object(
        object(
          history?.scopeId === scope
            ? history.config[
                operation === 'buy' ? 'ShopItems' : operation === 'kit' ? 'Kits' : 'SellItems'
              ]
            : undefined,
        )[req.product!],
      );
      const result =
        operation === 'buy' && !due && !review
          ? await applyChange(...key, null, {
              deliveredDebit: req.amount,
              spent: req.amount,
            })
          : await applyChange(...key, credit ? { kind: 'adjust', amount: credit } : null, { kit });
      const balance = result.balance;
      if (restricted || due) {
        await recordAnomaly(
          due && !restricted
            ? 'pending-order'
            : !valid || remainingMismatch
              ? 'catalog'
              : before !== req.before
                ? 'balance'
                : 'late-delivery',
          balance,
          false,
          owner.version,
          (valid || operation !== 'buy') &&
            !restriction &&
            (before !== req.before || remainingMismatch || !valid) &&
            (await db.get('shop-publications', scope, c))?.publicationId === req.publicationId,
          {
            platformBefore: before,
            productName: String(item.Description ?? req.product),
            ...(review
              ? { status: 'review' }
              : due
                ? { status: 'due', due: req.amount, actualQuantity: req.quantity }
                : {}),
          },
        );
      }
      const debt = due || (queue.length > 0 && (await outstanding(...key)).length > 0);
      const reply = {
        ok: true,
        balance,
        debt,
        corrected: queue.length > 0 || due || review,
        version: result.version,
        restricted,
        ...(operation === 'kit' && restricted ? { kits: result.kits } : {}),
        ...(restricted ? { restrictionId: restriction?.orderId ?? id } : {}),
      };
      await db.put(
        'ledger',
        {
          id,
          scopeId: scope,
          instanceId: mapId,
          steamId,
          kind: 'platform-' + operation,
          operationId: id,
          source: 'game',
          createdAt: at,
          status: due ? 'pending' : review ? 'uncertain' : !valid ? 'failed' : 'succeeded',
          detail: {
            before,
            balance,
            deferred: due || review,
            price: req.amount,
            totalPrice: req.amount,
            unitPrice: req.amount / req.quantity,
            quantity: req.quantity,
            product: req.product!,
            occurredAt: req.occurredAt!,
            reportedBefore: req.before!,
            reportedAfter: req.after!,
            restricted,
            valid,
            publicationId: req.publicationId!,
          },
        },
        c,
      );
      await db.put(
        'platform-requests',
        {
          id,
          scopeId: scope,
          instanceId: mapId,
          steamId,
          reply,
          fingerprint,
          status: 'completed',
          debit: due || review ? 0 : operation === 'buy' ? req.amount : -credit,
          createdAt: at,
          player: req.player,
          occurredAt: req.occurredAt,
        },
        c,
      );
      return reply;
    }
    const usesCatalog = ['buy', 'sell', 'kit', 'buy-kit', 'reward', 'courier-send'].includes(
      req.kind,
    );
    const publicationId = usesCatalog
      ? (await db.get('shop-publications', scope, c))?.publicationId
      : undefined;
    if (usesCatalog && !publicationId) return invalid('请在商店管理中发布共享配置。');
    if (usesCatalog && publicationId !== req.publicationId)
      return invalid('此地图尚未载入最新商店，请等待助手同步后再试。');
    const link =
      usesCatalog && publicationId ? await db.get('shop-history', publicationId, c) : null;
    if (usesCatalog && link?.scopeId !== scope) return invalid('未找到此互通组已发布的商店。');
    // Restricted orders use the reservation and delivery receipt workflow below.
    // Persist a rejection in this transaction so retries return the original decision.
    let verifyingRestricted = false;
    if (req.kind === 'buy' || req.kind === 'sell' || req.kind === 'kit') {
      const owner = await account(...key);
      const restriction = await db.get('shop-restrictions', pid, c);
      const dueOrders = await outstanding(...key);
      if (dueOrders.length && req.kind === 'buy') {
        const reply = {
          ok: false,
          balance: owner.points,
          version: owner.version,
          debt: true,
          message: '有未结算订单，暂时无法购买。',
        };
        await db.put(
          'platform-requests',
          {
            id,
            scopeId: scope,
            instanceId: mapId,
            steamId,
            reply,
            fingerprint,
            status: 'completed',
            debit: 0,
            createdAt: at,
          },
          c,
        );
        return reply;
      }
      if (restriction) {
        verifyingRestricted = true;
        if (restriction.banId) {
          const ban = await db.get('player-bans', restriction.banId, c);
          if (ban && activeBan(ban)) return invalid('该账号处于封禁期，无法购买。');
        }
        const balance = owner.points;
        let reason = '';
        try {
          quote(link!.config, req, groups);
        } catch (error) {
          if (!(error instanceof BusinessError)) throw error;
          reason = 'catalog';
        }
        if (!reason && req.kind === 'buy' && balance < req.amount) reason = 'insufficient';
        if (
          !reason &&
          req.before !== undefined &&
          (req.before !== balance ||
            req.after !==
              balance +
                (req.kind === 'buy'
                  ? -req.amount
                  : req.kind === 'sell'
                    ? req.amount
                    : (req.kitPoints ?? 0)))
        )
          reason = 'balance';
        if (reason && !(dueOrders.length && reason === 'balance' && req.kind !== 'buy')) {
          const action = await recordAnomaly(
            reason,
            balance,
            true,
            owner.version,
            reason !== 'catalog' ||
              Object.hasOwn(
                object(
                  link!.config[
                    req.kind === 'buy' ? 'ShopItems' : req.kind === 'kit' ? 'Kits' : 'SellItems'
                  ],
                ),
                req.product ?? '',
              ),
          );
          const message =
            action === 'logout'
              ? kickReason
              : action === 'ban'
                ? '连续异常商城交易，已封禁 7 天。'
                : reason === 'insufficient'
                  ? '余额不足'
                  : '账户或商品信息已变化，请刷新后重试。';
          const reply = {
            ok: false,
            restricted: true,
            restrictionId: restriction.orderId,
            balance,
            version: owner.version,
            message,
          };
          await db.put(
            'platform-requests',
            {
              id,
              scopeId: scope,
              instanceId: mapId,
              steamId,
              reply,
              fingerprint,
              status: 'completed',
              debit: 0,
              createdAt: at,
              player: req.player,
              occurredAt: req.occurredAt,
            },
            c,
          );
          return reply;
        }
      }
    }
    let debit = 0;
    const kind = req.kind;
    let kitPoints = 0;
    let pending = ['buy', 'sell', 'kit', 'suicide', 'courier-send', 'courier-claim'].includes(kind);
    let result;
    let parcel: { code: string; product: string; quantity: number } | undefined;
    if (kind === 'courier-send') {
      const settings = await db.get('player-link-settings', scope, c);
      debit = courierPrice(
        link?.config ?? {},
        groups,
        req.product,
        req.quantity,
        steamId,
        settings?.courier,
      );
      result = await applyChange(...key, debit ? { kind: 'adjust', amount: -debit } : null, {
        reserve: debit,
      });
      const code = await reserveCode(db, c);
      parcel = { code, product: req.product!, quantity: req.quantity };
      await db.put(
        'courier-mail',
        {
          id: code,
          scopeId: scope,
          sender: steamId,
          product: parcel.product,
          quantity: parcel.quantity,
          pending: id,
        },
        c,
      );
    } else if (kind === 'courier-claim') {
      const found = await claimParcel(db, c, scope, steamId, id, (req.product ?? '').toUpperCase());
      if (typeof found === 'string') return { ok: false, message: found };
      parcel = { code: found.id, product: found.product, quantity: found.quantity };
      const row = await account(...key);
      result = { balance: row.points, version: row.version, kits: row.kits };
    } else if (kind === 'reward') {
      const config = link?.config ?? {};
      const reward = object(object(config.General).TimedPointsReward);
      if (
        !reward.Enabled ||
        (!reward.Groups && !object(config.General).Permissions) ||
        !Number.isFinite(Number(reward.Interval)) ||
        Number(reward.Interval) <= 0
      )
        return invalid('未开启在线奖励。');
      const amount = arkShopTimedPoints(config, groups);
      if (amount <= 0) return invalid('此权限组未设置在线奖励。');
      const stamp = createHash('sha256')
        .update('platform-reward:' + pid)
        .digest('hex');
      const last = await db.get('player-reward-claims', stamp, c);
      if (last && Date.parse(last.at) + Number(reward.Interval) * 60000 > Date.now() + 1000)
        return invalid('在线奖励尚未到期。');
      result = await applyChange(...key, { kind: 'adjust', amount });
      await db.put(
        'player-reward-claims',
        { id: stamp, scopeId: scope, steamId, amount, at, taskId: null },
        c,
      );
    } else if (kind === 'suicide') {
      const settings = await db.get('player-link-settings', scope, c);
      const policy = settings?.suicide;
      if (!policy?.enabled || req.amount <= 0 || !Object.values(policy.prices).includes(req.amount))
        return invalid('自杀收费设置已变更，请重试。');
      debit = req.amount;
      result = await applyChange(...key, { kind: 'adjust', amount: -debit }, { reserve: debit });
    } else if (kind === 'adjust') {
      result = await applyChange(...key, { kind: 'adjust', amount: req.amount });
    } else if (kind === 'transfer') {
      if (!req.target || req.amount <= 0) return invalid('转账参数错误。');
      result = await applyChange(...key, {
        kind: 'transfer',
        amount: req.amount,
        target: req.target,
        targetName: req.target,
      });
      await push(scope, req.target, result.targetBalance!, result.targetVersion!, c);
    } else {
      const { total, kit, points } = quote(link?.config ?? {}, req, groups);
      kitPoints = points;
      const balanceChange = points || (total && kind !== 'sell' ? -total : 0);
      // A pure currency kit is final in this transaction. No delivery receipt may restore its count.
      if (kitPoints) pending = false;
      debit = kind === 'sell' ? -total : total;
      result = await applyChange(
        ...key,
        balanceChange ? { kind: 'adjust', amount: balanceChange } : null,
        {
          kit,
          reserve: kind === 'buy' ? total : 0,
          spent: kind === 'buy-kit' ? total : 0,
        },
      );
    }
    if (kind === 'suicide') await push(scope, steamId, result.balance, result.version, c);
    const { kits, ...detail } = result;
    // Only a verified purchase can restore local delivery. Keep the anomaly history.
    const debt = (await outstanding(...key)).length > 0;
    const resumeLocal =
      !debt &&
      kind === 'buy' &&
      req.supportsLocalSales === true &&
      detail.balance >= 0 &&
      req.before !== undefined &&
      'before' in detail &&
      req.before === detail.before &&
      req.after === detail.balance;
    if (resumeLocal && verifyingRestricted) await db.remove('shop-restrictions', pid, c);
    const reply = {
      ok: true,
      ...detail,
      debt,
      ...(kind === 'buy' ? { localSales: resumeLocal } : {}),
      ...(verifyingRestricted ? { restricted: !resumeLocal } : {}),
      kits,
      groups,
      ...(kitPoints ? { kitPoints } : {}),
      ...(parcel ? { parcel, fee: debit } : {}),
    };
    const entry: LedgerEntry = {
      id,
      scopeId: scope,
      instanceId: mapId,
      steamId,
      kind: 'platform-' + kind,
      operationId: id,
      source: 'game',
      createdAt: at,
      status: pending ? 'pending' : 'succeeded',
      detail: {
        ...detail,
        product: parcel?.product ?? req.product ?? null,
        target: req.target ?? null,
        quantity: parcel?.quantity ?? req.quantity,

        price: debit,
        ...(kind === 'buy'
          ? {
              unitPrice: debit / req.quantity,
              totalPrice: debit,
              ...(req.occurredAt ? { occurredAt: req.occurredAt } : {}),
            }
          : {}),
      },
    };
    await db.put('ledger', entry, c);
    await db.put(
      'platform-requests',
      {
        id,
        scopeId: scope,
        instanceId: mapId,
        steamId,
        reply,
        status: pending ? 'pending' : 'completed',
        createdAt: at,
        fingerprint,
        ...(kind === 'buy' && req.player ? { player: req.player } : {}),
        ...(kind === 'buy' && req.occurredAt ? { occurredAt: req.occurredAt } : {}),
        ...(parcel ? { courierCode: parcel.code, sending: kind === 'courier-send' } : {}),
        debit,
        kit: pending && kind === 'kit' ? req.product : undefined,
      },
      c,
    );
    return reply;
  });
}

export async function finishPlatformOrder(
  db: Database,
  c: Connection,
  req: Receipt,
  push: PushBalance,
  actorId?: string,
) {
  const { id, steamId } = req;
  const saved = await db.get('platform-requests', id, c);
  if (!saved || saved.steamId !== steamId) return invalid('未找到对应订单。');
  const scope = saved.scopeId;
  const key = [c, db.workspaceId, scope, steamId] as const;
  const at = new Date().toISOString();

  if (actorId) {
    if (
      saved.status !== 'uncertain' &&
      (saved.status !== 'pending' || Date.now() - Date.parse(saved.createdAt) < 120000)
    )
      return invalid('订单已结算或仍在等待插件回执。');
    if (req.outcome === 'uncertain') return invalid('请选择处理结果。');
  } else if (saved.status !== 'pending') return { ok: true, status: saved.status };
  const ledger = await db.get('ledger', id, c);
  if (!ledger) return invalid('流水不存在。');
  const { outcome } = req;
  if (outcome !== 'uncertain') {
    const refund = outcome === 'failed';
    if (saved.courierCode)
      await settleParcel(db, c, saved.courierCode, id, !!saved.sending, !refund);
    const amount = refund ? Math.max(0, saved.debit) : Math.max(0, -saved.debit);
    if (saved.debit > 0 || amount || (refund && saved.kit)) {
      const updated = await applyChange(...key, amount ? { kind: 'adjust', amount } : null, {
        release: Math.max(0, saved.debit),
        spent: refund ? 0 : Math.max(0, saved.debit),
        kit: refund && saved.kit ? { id: saved.kit, initial: 0, delta: 1 } : undefined,
      });
      ledger.detail.finalBalance = updated.balance;
      ledger.detail.finalVersion = updated.version;
      if (amount || refund) await push(scope, steamId, updated.balance, updated.version, c);
    }
  }
  if (outcome === 'uncertain') {
    const map = await db.get('instances', saved.instanceId, c);
    if (map)
      await db.put(
        'shop-anomalies',
        {
          id,
          instanceId: map.id,
          scopeId: scope,
          steamId,
          createdAt: at,
          location: {
            id: map.id,
            hostId: map.hostId,
            map: map.map,
            mapLabel: map.mapLabel,
            name: map.name,
            gamePort: map.gamePort,
          },
          reason: 'delivery',
          status: 'review',
          platformOrder: true,
          error: req.reason,
          restrictedAtAttempt: false,
          counted: false,
          balance: Number(saved.reply.balance ?? 0),
          request: {
            id,
            steamId,
            kind: ledger.kind.slice(9) as Request['kind'],
            amount: saved.debit,
            product: String(ledger.detail.product ?? ''),
            quantity: Number(ledger.detail.quantity ?? 1),
            player: saved.player,
            occurredAt: saved.occurredAt,
            expiresAt: 1,
          },
        },
        c,
      );
  } else if (actorId) {
    const row = await db.get('shop-anomalies', id, c);
    if (row?.platformOrder)
      await db.put(
        'shop-anomalies',
        {
          ...row,
          status: outcome === 'failed' ? 'refunded' : 'settled',
          reviewedBy: actorId,
          reviewedAt: at,
          note: req.reason,
        },
        c,
      );
  }
  await db.put('platform-requests', { ...saved, status: outcome }, c);
  await db.put(
    'ledger',
    {
      ...ledger,
      status: outcome === 'delivered' ? 'succeeded' : outcome,
      detail: {
        ...ledger.detail,
        ...(actorId ? { reviewedBy: actorId, reviewNote: req.reason } : { reason: req.reason }),
        finishedAt: at,
      },
    },
    c,
  );
  return { ok: true, status: outcome };
}
