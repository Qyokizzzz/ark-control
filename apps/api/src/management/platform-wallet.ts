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
      // Only irrevocably delivered orders may overdraw the signed game wallet.
      const debit = options.deliveredDebit;
      if (
        change ||
        !Number.isSafeInteger(debit) ||
        debit <= 0 ||
        debit > maxCoinChange ||
        debit !== options.spent ||
        owner.points - debit < -2147483648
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
    await c.execute(
      'UPDATE arkshop_players SET Points=?,Reserved=?,TotalSpent=TotalSpent+?,Kits=?,version=version+1 WHERE ' +
        key,
      [points, row.reserved, spent, JSON.stringify(row.kits), workspace, scope, row.steamId],
    );
    row.version++;
  };
  await update(owner, settlement.balance, options.spent ?? 0);
  if (other) await update(other, settlement.targetBalance!, 0);
  return {
    ...settlement,
    version: owner.version,
    ...(other ? { targetVersion: other.version } : {}),
    kits: owner.kits,
  };
}
