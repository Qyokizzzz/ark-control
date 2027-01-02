import type { RowDataPacket } from 'mysql2/promise';
import {
  CoinActivityRejected,
  maxCoinBalance,
  maxCoinChange,
  settleCoinChange,
} from '@ark-control/common';
import type { CoinChange } from '@ark-control/common';
import { BusinessError } from '@/infrastructure';
import type { Connection } from '@/infrastructure';

type Due = { id: string; due: number; legacy?: boolean };
export async function outstanding(c: Connection, workspace: string, scope: string, steam: string) {
  const [rows] = await c.execute<RowDataPacket[]>(
    `SELECT id, JSON_EXTRACT(body,'$.due') AS due, JSON_UNQUOTE(JSON_EXTRACT(body,'$.legacy')) AS legacy FROM resources
 WHERE workspace_id=? AND kind='shop-anomalies' AND state='due'
 AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.scopeId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.steamId'))=?
 ORDER BY JSON_UNQUOTE(JSON_EXTRACT(body,'$.createdAt')),id FOR UPDATE`,
    [workspace, scope, steam],
  );
  return rows.map(
    (r) => ({ id: String(r.id), due: Number(r.due), legacy: r.legacy === 'true' }) as Due,
  );
}
type Account = {
  steamId: string;
  points: number;
  version: number;
  reserved: number;
  kits: Record<string, { Amount: number }>;
};
const key = 'workspace_id=? AND scope_id=? AND SteamId=?';
export const invalid = (message: string): never => {
  throw new BusinessError('PLATFORM_SHOP_REJECTED', message, 409);
};

// All callers hold the same database transaction as the operation receipt and ledger.
export async function account(
  c: Connection,
  workspace: string,
  scope: string,
  steamId: string,
): Promise<Account> {
  const [rows] = await c.execute<RowDataPacket[]>(
    'SELECT Points,Reserved,Kits,version FROM arkshop_players WHERE ' + key + ' FOR UPDATE',
    [workspace, scope, steamId],
  );
  const row = rows[0];
  if (!row) return invalid('此互通组未找到该玩家。');
  return {
    steamId,
    points: row.Points,
    reserved: row.Reserved,
    version: Number(row.version),
    kits: typeof row.Kits === 'string' ? JSON.parse(row.Kits) : row.Kits,
  };
}

export async function applyChange(
  c: Connection,
  workspace: string,
  scope: string,
  steam: string,
  change: CoinChange | null,
  options: {
    reserve?: number;
    release?: number;
    spent?: number;
    deliveredDebit?: number;
    kit?: { id: string; initial: number; delta: number };
  } = {},
) {
  const targetId = change && 'target' in change ? change.target : undefined;
  if (targetId === steam) return invalid('不能向自己转账。');
  const accounts = new Map<string, Account>();
  for (const id of targetId ? [steam, targetId].sort() : [steam])
    accounts.set(id, await account(c, workspace, scope, id));
  const owner = accounts.get(steam)!;
  const other = targetId ? accounts.get(targetId)! : undefined;
  let settlement;
  try {
    if (options.deliveredDebit !== undefined) {
      // Underfunded deliveries must be recorded for later settlement.
      const debit = options.deliveredDebit;
      if (
        change ||
        !Number.isSafeInteger(debit) ||
        debit <= 0 ||
        debit > maxCoinChange ||
        debit !== options.spent ||
        owner.points < debit
      )
        return invalid('已发货订单扣款金额或余额超出范围。');
      settlement = { before: owner.points, amount: -debit, balance: owner.points - debit };
    } else
      settlement = change
        ? settleCoinChange(change, owner.points, other?.points)
        : { amount: 0, before: owner.points, balance: owner.points };
  } catch (error) {
    if (error instanceof CoinActivityRejected) return invalid(error.message);
    throw error;
  }
  const kit = options.kit;
  if (kit) {
    const remaining = (owner.kits[kit.id]?.Amount ?? kit.initial) + kit.delta;
    if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > maxCoinBalance)
      return invalid('礼包次数不足或超出范围。');
    owner.kits[kit.id] = { Amount: remaining };
  }
  owner.reserved += (options.reserve ?? 0) - (options.release ?? 0);
  if (
    owner.reserved < 0 ||
    settlement.balance + owner.reserved > maxCoinBalance ||
    (other && settlement.targetBalance! + other.reserved > maxCoinBalance)
  )
    return invalid('余额或待发货金额超出范围。');
  const update = async (row: Account, points: number, spent: number) => {
    const queue = await outstanding(c, workspace, scope, row.steamId);
    if (queue.length && points < row.points) return invalid('有未结算订单，暂时无法消费或转账。');
    for (const order of queue) {
      if (!Number.isSafeInteger(order.due) || order.due <= 0) return invalid('待结算金额异常。');
      if (points < order.due) break;
      points -= order.due;
      if (!order.legacy) spent += order.due;
      await c.execute(
        `UPDATE resources SET body=JSON_SET(body,'$.status','settled','$.settledAt',?,'$.settledBalance',?),revision=revision+1,updated_at=CURRENT_TIMESTAMP(3)
      WHERE workspace_id=? AND kind='shop-anomalies' AND id=? AND state='due'`,
        [new Date().toISOString(), points, workspace, order.id],
      );
      await c.execute(
        `UPDATE resources SET body=JSON_SET(body,'$.status','succeeded','$.detail.finalBalance',?,'$.detail.settledAt',?,'$.detail.deferred',false),revision=revision+1,updated_at=CURRENT_TIMESTAMP(3) WHERE workspace_id=? AND kind='ledger' AND id=? AND state='pending'`,
        [points, new Date().toISOString(), workspace, order.id],
      );
    }
    await c.execute(
      'UPDATE arkshop_players SET Points=?,Reserved=?,TotalSpent=TotalSpent+?,Kits=?,version=version+1 WHERE ' +
        key,
      [points, row.reserved, spent, JSON.stringify(row.kits), workspace, scope, row.steamId],
    );
    row.version++;
    return points;
  };
  settlement.balance = await update(owner, settlement.balance, options.spent ?? 0);
  if (other) settlement.targetBalance = await update(other, settlement.targetBalance!, 0);
  return {
    ...settlement,
    version: owner.version,
    ...(other ? { targetVersion: other.version } : {}),
    kits: owner.kits,
  };
}
