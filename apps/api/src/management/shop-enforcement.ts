import { randomUUID } from 'node:crypto';
import { activeBan, playerKey, playerScope } from '@ark-control/common';
import type { Instance, ManagementTask, PlayerBan } from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure';

export const kickReason = '检测到连续异常商城交易，请重新登录游戏。';
const banReason = '连续三次异常商城交易，封禁 SteamID 7 天。';

// Enqueue in the same transaction as the order receipt. Never derive enforcement
// targets from IPs, device evidence, or identifiers supplied in the order body.
async function queue(
  db: Database,
  c: Connection,
  map: Instance,
  steamId: string,
  kind: 'logout' | 'ban' | 'unban',
  orderId: string,
  banId?: string,
) {
  const id = randomUUID();
  const task: ManagementTask = {
    id,
    hostId: map.hostId,
    instanceId: map.id,
    scopeId: playerScope(map),
    steamId,
    kind,
    payload: {
      shopOrderId: orderId,
      reason: kind === 'logout' ? kickReason : kind === 'ban' ? banReason : '商城封禁到期',
      ...(banId ? { banId, ips: [], devices: [] } : { serverStartedAt: map.startedAt ?? null }),
    },
    status: 'queued',
    idempotencyKey: id,
    progress: '等待主机助手',
    result: null,
    error: null,
    leaseUntil: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  await db.put('management-tasks', task, c);
  await db.put(
    'ledger',
    {
      id,
      scopeId: task.scopeId,
      instanceId: map.id,
      steamId,
      kind,
      source: 'game',
      operationId: id,
      createdAt: task.createdAt,
      detail: task.payload,
      status: 'pending',
    },
    c,
  );
}

export async function enforceShopStrike(
  db: Database,
  c: Connection,
  map: Instance,
  steamId: string,
  orderId: string,
  strikes: number,
) {
  const scopeId = playerScope(map);
  if (strikes === 2) {
    await queue(db, c, map, steamId, 'logout', orderId);
    return { action: 'logout' as const };
  }
  if (strikes !== 3) return {};
  const existing = (await db.listBy('player-bans', 'scopeId', scopeId, c)).find(
    (b) => b.steamId === steamId && activeBan(b),
  );
  if (existing) return { banId: existing.id };
  const now = Date.now();
  const ban: PlayerBan = {
    id: randomUUID(),
    scopeId,
    steamId,
    targets: { steam: true, ips: [], devices: [] },
    reason: banReason,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
    revokedAt: null,
    shopOrderId: orderId,
  };
  await db.put('player-bans', ban, c);
  for (const target of await db.list('instances', c))
    if (playerScope(target) === scopeId)
      await queue(db, c, target, steamId, 'ban', orderId, ban.id);
  return { action: 'ban' as const, banId: ban.id };
}

// Offline maps can still have an undelivered ban at expiry. Do not let those
// queued tasks block the scheduled unban or apply a stale ban on the next boot.
export async function expireShopBan(db: Database, id: string) {
  await db.transaction(async (c) => {
    const ban = await db.get('player-bans', id, c);
    if (!ban?.shopOrderId || ban.revokedAt || activeBan(ban)) return;
    const revokedAt = new Date().toISOString();
    await db.put('player-bans', { ...ban, revokedAt }, c);
    const pid = playerKey(ban.scopeId, ban.steamId);
    const restriction = await db.get('shop-restrictions', pid, c);
    if (restriction?.banId === id)
      await db.put('shop-restrictions', { id: pid, orderId: randomUUID(), strikes: 0 }, c);
    const replaced = (await db.listBy('player-bans', 'scopeId', ban.scopeId, c)).some(
      (b) => b.steamId === ban.steamId && activeBan(b),
    );
    for (const task of await db.listBy('management-tasks', 'scopeId', ban.scopeId, c)) {
      if (task.kind !== 'ban' || task.payload.banId !== id) continue;
      if (task.status === 'queued') {
        await db.put(
          'management-tasks',
          { ...task, status: 'cancelled', completedAt: revokedAt, progress: '封禁已到期' },
          c,
        );
        const ledger = await db.get('ledger', task.id, c);
        if (ledger)
          await db.put(
            'ledger',
            { ...ledger, status: 'failed', detail: { ...ledger.detail, expired: true } },
            c,
          );
        continue;
      }
      const map = await db.get('instances', task.instanceId, c);
      if (!replaced && map && playerScope(map) === ban.scopeId && task.status !== 'cancelled')
        await queue(db, c, map, ban.steamId, 'unban', ban.shopOrderId, ban.id);
    }
  });
}
