import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createConnection } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { CoinActivityRejected, maxCoinBalance, settleCoinChange } from '@ark-control/common';
import type { AgentManagementTask, CoinActivity, CoinSettlement, Json } from '@ark-control/common';
import { ensureSafeParent } from '@/files';
import { databaseSignature, pluginDirectory, readArkShopConfiguration } from './shop';

const receiptTable = 'ArkControlCoinReceipts';
type TransferActivity = Extract<CoinActivity, { target: string }>;

export class ArkShopAccountError extends CoinActivityRejected {
  constructor(
    readonly steamId: string,
    message: string,
  ) {
    super(message);
  }
}

function storedPoints(value: unknown): number | undefined {
  if (typeof value === 'string' && !/^\d+(?:\.0+)?$/.test(value.trim())) return undefined;
  if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'string')
    return undefined;
  const points = Number(value);
  if (Number.isSafeInteger(points) && points >= 0 && points <= maxCoinBalance) return points;
  return undefined;
}

function playerBalance(rows: readonly Record<string, unknown>[], steamId: string): number {
  if (!rows.length)
    throw new ArkShopAccountError(steamId, 'ArkShop 账本里未找到该 SteamID 的账户记录');
  const [balance, ...otherBalances] = rows.map((row) => storedPoints(row.balance));
  if (balance === undefined || otherBalances.includes(undefined))
    throw new ArkShopAccountError(steamId, 'ArkShop 账本的余额格式无效或超出支持范围');
  // Some SQLite stores have several rows per SteamID. ArkShop changes points for all of them.
  if (otherBalances.some((other) => other !== balance))
    throw new ArkShopAccountError(steamId, 'ArkShop 账本中同一 SteamID 有多条余额不同的记录');
  return balance;
}

async function settleSqlite(
  path: string,
  taskId: string,
  steam: string,
  activity: TransferActivity,
) {
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw new CoinActivityRejected(
      '主机助手无法加载内置 SQLite，本次未扣款。请更新主机助手后重试。',
    );
  });
  if (!(await lstat(path).catch(() => null))?.isFile())
    throw new CoinActivityRejected('未找到 ArkShop 的 SQLite 数据库。');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=2500');
    db.exec('BEGIN IMMEDIATE');
    db.exec(
      'CREATE TABLE IF NOT EXISTS ArkControlCoinReceipts (Id TEXT PRIMARY KEY, Result TEXT NOT NULL)',
    );
    const previous = db.prepare('SELECT Result FROM ArkControlCoinReceipts WHERE Id=?').get(taskId);
    if (typeof previous?.Result === 'string') {
      db.exec('COMMIT');
      return JSON.parse(previous.Result) as CoinSettlement;
    }
    const read = db.prepare('SELECT Points AS balance FROM Players WHERE SteamId IN (?, ?)');
    const readBalance = (id: string) => playerBalance(read.all(BigInt(id), id), id);
    const result = settleCoinChange(activity, readBalance(steam), readBalance(activity.target));
    if (result.amount) {
      const changePoints = db.prepare('UPDATE Players SET Points=Points+? WHERE SteamId IN (?, ?)');
      changePoints.run(result.amount, BigInt(steam), steam);
      changePoints.run(-result.amount, BigInt(activity.target), activity.target);
    }
    db.prepare('INSERT INTO ArkControlCoinReceipts (Id, Result) VALUES (?,?)').run(
      taskId,
      JSON.stringify(result),
    );
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite can close the transaction itself.
    }
    if (error instanceof CoinActivityRejected) throw error;
    throw new CoinActivityRejected('ArkShop SQLite 结算未完成，请检查磁盘和数据库是否可写。');
  } finally {
    db.close();
  }
}

async function settleMysql(
  config: Record<string, Json>,
  taskId: string,
  steam: string,
  activity: TransferActivity,
) {
  const table = String(config.MysqlPlayersTable ?? 'ArkShopPlayers');
  if (!/^[A-Za-z0-9_]{1,64}$/.test(table) || table.toLowerCase() === receiptTable.toLowerCase())
    throw new CoinActivityRejected('ArkShop 玩家表名不受支持。');
  const db = await createConnection({
    host: String(config.MysqlHost ?? ''),
    port: Number(config.MysqlPort ?? 3306),
    user: String(config.MysqlUser ?? ''),
    password: String(config.MysqlPass ?? ''),
    database: String(config.MysqlDB ?? ''),
    connectTimeout: 5_000,
  }).catch(() => {
    throw new CoinActivityRejected('无法连接 ArkShop MySQL，请核对游戏主机上的数据库设置。');
  });
  let committing = false;
  try {
    const [engines] = await db.execute<RowDataPacket[]>(
      'SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?)',
      [table, receiptTable],
    );
    if (
      !engines.some(
        ({ TABLE_NAME, ENGINE }) =>
          String(TABLE_NAME).toLowerCase() === table.toLowerCase() && ENGINE === 'InnoDB',
      ) ||
      engines.some(({ ENGINE }) => ENGINE !== 'InnoDB')
    )
      throw new CoinActivityRejected('ArkShop 玩家表与回执表需要使用 InnoDB 才能原子结算。');
    if (engines.length === 1)
      await db.query(
        'CREATE TABLE IF NOT EXISTS ArkControlCoinReceipts (Id CHAR(36) PRIMARY KEY, Result TEXT NOT NULL) ENGINE=InnoDB',
      );
    await db.beginTransaction();
    // Lock the operation before locking player balances. Replaying it returns the saved outcome.
    await db.execute('INSERT IGNORE INTO ArkControlCoinReceipts (Id, Result) VALUES (?,?)', [
      taskId,
      '',
    ]);
    const [[previous]] = await db.execute<RowDataPacket[]>(
      'SELECT Result FROM ArkControlCoinReceipts WHERE Id=? FOR UPDATE',
      [taskId],
    );
    if (previous?.Result) {
      await db.rollback();
      return JSON.parse(String(previous.Result)) as CoinSettlement;
    }
    const ids = [steam, activity.target].sort();
    const balances = new Map<string, number>();
    const tableName = db.escapeId(table);
    // The byte comparison keeps adjacent SteamIDs distinct even with a text column.
    const sameSteamId = 'SteamId=CAST(? AS UNSIGNED) AND CAST(SteamId AS BINARY)=CAST(? AS BINARY)';
    for (const id of ids) {
      const [rows] = await db.execute<Array<RowDataPacket & { balance: unknown }>>(
        'SELECT Points AS balance FROM ' + tableName + ' WHERE ' + sameSteamId + ' FOR UPDATE',
        [id, id],
      );
      balances.set(id, playerBalance(rows, id));
    }
    const result = settleCoinChange(activity, balances.get(steam)!, balances.get(activity.target)!);
    if (result.amount) {
      const changePoints = 'UPDATE ' + tableName + ' SET Points=Points+? WHERE ' + sameSteamId;
      await db.execute(changePoints, [result.amount, steam, steam]);
      await db.execute(changePoints, [-result.amount, activity.target, activity.target]);
    }
    await db.execute('UPDATE ArkControlCoinReceipts SET Result=? WHERE Id=?', [
      JSON.stringify(result),
      taskId,
    ]);
    committing = true;
    await db.commit();
    return result;
  } catch (error) {
    await db.rollback().catch(() => {});
    if (error instanceof CoinActivityRejected) throw error;
    if (committing) throw new Error('ArkShop MySQL 提交结果未知，请核对游戏余额和事务回执。');
    throw new CoinActivityRejected('ArkShop MySQL 未结算，请检查玩家表及事务回执表的读写权限。');
  } finally {
    await db.end().catch(() => {});
  }
}

export async function readArkShopCoinConfiguration(
  root: string,
  hostId: string,
  task: AgentManagementTask,
) {
  const { config } = await readArkShopConfiguration(root, task.instanceId).catch(() => {
    throw new CoinActivityRejected('无法读取目标地图的 ArkShop 配置。');
  });
  const signature = databaseSignature(config, 'ArkShop', hostId);
  if (task.payload.coinDatabase && signature !== task.payload.coinDatabase)
    throw new CoinActivityRejected('ArkShop 数据库已变化，请重新读取目标地图的商店配置。');
  return config;
}

export async function settleArkShopCoinTransfer(
  root: string,
  hostId: string,
  task: AgentManagementTask,
  activity: TransferActivity,
) {
  const steam = task.steamId;
  if (!steam || steam === activity.target) throw new CoinActivityRejected('金币活动的玩家无效。');
  const config = await readArkShopCoinConfiguration(root, hostId, task);
  const mysql = config.Mysql as Record<string, Json> | undefined;
  if (mysql?.UseMysql === true) return settleMysql(mysql, task.id, steam, activity);
  const directory = pluginDirectory(root, task.instanceId, 'ArkShop');
  const override = (config.General as Record<string, Json> | undefined)?.DbPathOverride;
  const path =
    typeof override === 'string' && override.trim()
      ? resolve(directory, '..', '..', '..', override)
      : join(directory, 'ArkShop.db');
  await ensureSafeParent(root, path).catch(() => {
    throw new CoinActivityRejected('ArkShop SQLite 路径需位于主机助手的游戏数据目录内。');
  });
  return settleSqlite(path, task.id, steam, activity);
}
