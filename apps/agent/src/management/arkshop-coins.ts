import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createConnection } from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import {
  arkShopWalletSchema,
  CoinActivityRejected,
  maxCoinBalance,
  settleCoinChange,
} from '@ark-control/common';
import type {
  AgentManagementTask,
  ArkShopWallet,
  CoinActivity,
  CoinChange,
  CoinSettlement,
  Json,
} from '@ark-control/common';
import { ensureSafeParent } from '@/files';
import { guardSQLitePlayerInserts, retainSQLitePlayer, sqlitePlayerRows } from './arkshop-sqlite';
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

function describePoints(value: unknown) {
  if (value === null) return 'NULL';
  if (value === undefined) return 'undefined';
  if (value instanceof Uint8Array)
    return 'BLOB 0x' + Buffer.from(value.subarray(0, 32)).toString('hex');
  if (typeof value === 'string')
    return 'text ' + JSON.stringify(value.slice(0, 80)) + (value.length > 80 ? '…' : '');
  if (typeof value === 'number' || typeof value === 'bigint') return typeof value + ' ' + value;
  return typeof value;
}

function numericPoints(value: unknown) {
  // ArkShop exposes whole points. Older SQLite wallets can have decimal values in Points.
  return typeof value === 'string'
    ? Number(value.trim().match(/^(-?\d+)(?:\.\d+)?$/)?.[1])
    : typeof value === 'number' || typeof value === 'bigint'
      ? Number(value)
      : NaN;
}

function storedPoints(value: unknown, steamId: string): number {
  const numeric = numericPoints(value);
  const points = Math.trunc(numeric);
  if (Number.isFinite(numeric) && numeric >= 0 && points <= maxCoinBalance) return points;
  const reason =
    value === null || value === undefined
      ? 'Points 为空'
      : Number.isFinite(numeric) && numeric < 0
        ? 'Points 为负数'
        : points > maxCoinBalance
          ? 'Points 超过金币上限'
          : 'Points 无法解析为金币数';
  throw new ArkShopAccountError(
    steamId,
    'ArkShop 账本的余额格式无效或超出支持范围（' +
      reason +
      '，SteamID ' +
      steamId +
      '，原值 ' +
      describePoints(value) +
      '，允许范围 0～' +
      maxCoinBalance +
      '）',
  );
}

function playerBalance(rows: readonly Record<string, unknown>[], steamId: string): number {
  if (!rows.length)
    throw new ArkShopAccountError(steamId, 'ArkShop 账本里未找到该 SteamID 的账户记录');
  const [balance, ...otherBalances] = rows.map((row) => storedPoints(row.balance, steamId));
  // Some SQLite stores have several rows per SteamID. ArkShop changes points for all of them.
  if (otherBalances.some((other) => other !== balance))
    throw new ArkShopAccountError(steamId, 'ArkShop 账本中同一 SteamID 有多条余额不同的记录');
  return balance!;
}

function sqlitePlayerBalance(db: DatabaseSync, steamId: string) {
  const rows = sqlitePlayerRows(db, steamId);
  // ArkShop assigns the first row to GetPoints/GetPlayerKits before its SQLite
  // wrapper reports "not all rows extracted". Keep that same account intact.
  const balance = playerBalance(rows.slice(0, 1), steamId);
  if (rows.length > 1) retainSQLitePlayer(db, steamId, rows[0]!);
  return balance;
}

async function settleSqlite(path: string, taskId: string, steam: string, activity: CoinChange) {
  const db = await openSQLite(path);
  const target = 'target' in activity ? activity.target : undefined;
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
    guardSQLitePlayerInserts(db);
    const result = settleCoinChange(
      activity,
      sqlitePlayerBalance(db, steam),
      target ? sqlitePlayerBalance(db, target) : undefined,
    );
    if (result.amount) {
      const writePoints = db.prepare('UPDATE Players SET Points=? WHERE SteamId IN (?, ?)');
      writePoints.run(BigInt(result.balance), BigInt(steam), steam);
      if (target) writePoints.run(BigInt(result.targetBalance!), BigInt(target), target);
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
  options: MysqlOptions,
  table: string,
  taskId: string,
  steam: string,
  activity: CoinChange,
) {
  const db = await connectMysql(options);
  const target = 'target' in activity ? activity.target : undefined;
  let committing = false;
  try {
    if (!(await receiptTableExists(db, table)))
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
    const ids = target ? [steam, target].sort() : [steam];
    const balances = new Map<string, number>();
    const tableName = db.escapeId(table);
    for (const id of ids) {
      const [rows] = await db.execute<Array<RowDataPacket & { balance: unknown }>>(
        'SELECT Points AS balance FROM ' + tableName + ' WHERE ' + sameSteamId + ' FOR UPDATE',
        [id, id],
      );
      balances.set(id, playerBalance(rows, id));
    }
    const result = settleCoinChange(
      activity,
      balances.get(steam)!,
      target ? balances.get(target) : undefined,
    );
    if (result.amount) {
      const writePoints = 'UPDATE ' + tableName + ' SET Points=? WHERE ' + sameSteamId;
      await db.execute(writePoints, [result.balance, steam, steam]);
      if (target) await db.execute(writePoints, [result.targetBalance!, target, target]);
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
  task: Pick<AgentManagementTask, 'instanceId' | 'payload'>,
) {
  const { config } = await readArkShopConfiguration(root, task.instanceId).catch(() => {
    throw new CoinActivityRejected('无法读取目标地图的 ArkShop 配置。');
  });
  const signature = databaseSignature(config, 'ArkShop', hostId);
  if (task.payload.coinDatabase && signature !== task.payload.coinDatabase)
    throw new CoinActivityRejected('ArkShop 数据库已变化，请重新读取目标地图的商店配置。');
  return config;
}

type MysqlOptions = Extract<Parameters<typeof createConnection>[0], object> & { database: string };
export type Wallet = {
  descriptor: ArkShopWallet;
  config: Record<string, Json>;
} & ({ mysql: MysqlOptions } | { path: string });

const sameSteamId = 'SteamId=CAST(? AS UNSIGNED) AND CAST(SteamId AS BINARY)=CAST(? AS BINARY)';

async function openSQLite(path: string, readOnly = false) {
  const { DatabaseSync } = await import('node:sqlite').catch(() => {
    throw new CoinActivityRejected(
      '主机助手无法加载内置 SQLite，本次未扣款。请更新主机助手后重试。',
    );
  });
  if (!(await lstat(path).catch(() => null))?.isFile())
    throw new CoinActivityRejected('未找到 ArkShop 的 SQLite 数据库。');
  return new DatabaseSync(path, { readOnly });
}

async function connectMysql(options: MysqlOptions) {
  return createConnection(options).catch(() => {
    throw new CoinActivityRejected('无法连接 ArkShop MySQL，请核对游戏主机上的数据库设置。');
  });
}

async function receiptTableExists(db: Awaited<ReturnType<typeof connectMysql>>, table: string) {
  const [engines] = await db.execute<RowDataPacket[]>(
    'SELECT TABLE_NAME AS name, ENGINE AS engine, @@lower_case_table_names AS caseMode FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?)',
    [table, receiptTable],
  );
  const findTable = (name: string) =>
    engines.find((row) =>
      Number(row.caseMode) === 0
        ? row.name === name
        : String(row.name).toLowerCase() === name.toLowerCase(),
    );
  const players = findTable(table);
  const receipts = findTable(receiptTable);
  const innodb = (row: RowDataPacket | undefined) => String(row?.engine).toLowerCase() === 'innodb';
  if (!innodb(players) || (receipts && !innodb(receipts)))
    throw new CoinActivityRejected('ArkShop 玩家表与回执表需要使用 InnoDB 才能原子结算。');
  return !!receipts;
}

async function sqliteWalletPath(root: string, id: string, config: Record<string, Json>) {
  const directory = pluginDirectory(root, id, 'ArkShop');
  const override = (config.General as Record<string, Json> | undefined)?.DbPathOverride;
  const path =
    typeof override === 'string' && override.trim()
      ? resolve(directory, '..', '..', '..', override)
      : join(directory, 'ArkShop.db');
  await ensureSafeParent(root, path).catch(() => {
    throw new CoinActivityRejected('ArkShop SQLite 路径需位于主机助手的游戏数据目录内。');
  });
  return path;
}

export async function readArkShopWallet(
  root: string,
  hostId: string,
  task: Pick<AgentManagementTask, 'instanceId' | 'payload'>,
): Promise<Wallet> {
  const config = await readArkShopCoinConfiguration(root, hostId, task);
  const wallet = await arkShopWalletFromConfiguration(root, hostId, task.instanceId, config);
  if (task.payload.walletSignature && task.payload.walletSignature !== wallet.descriptor.signature)
    throw new CoinActivityRejected(
      '此地图配置指向了其他 ArkShop 玩家表，请在商店管理检查账本连接。',
    );
  return wallet;
}

export async function arkShopWalletFromConfiguration(
  root: string,
  hostId: string,
  instanceId: string,
  config: Record<string, Json>,
): Promise<Wallet> {
  const settings = config.Mysql as Record<string, Json> | undefined;
  let wallet: Wallet;
  if (settings?.UseMysql === true) {
    const mysql = {
      host: String(settings.MysqlHost ?? '')
        .trim()
        .toLowerCase(),
      port: Number(settings.MysqlPort ?? 3306),
      user: String(settings.MysqlUser ?? ''),
      password: String(settings.MysqlPass ?? ''),
      database: String(settings.MysqlDB ?? ''),
      connectTimeout: 5000,
    };
    const table = String(settings.MysqlPlayersTable ?? 'ArkShopPlayers');
    if (
      !mysql.host ||
      !mysql.database ||
      !Number.isInteger(mysql.port) ||
      mysql.port < 1 ||
      mysql.port > 65535 ||
      table.toLowerCase() === receiptTable.toLowerCase()
    )
      throw new CoinActivityRejected('ArkShop 的 MySQL 连接或玩家表配置无效。');
    const host = /^(?:localhost\.?$|127\.|::1$)/.test(mysql.host) ? 'local:' + hostId : mysql.host;
    const signature = createHash('sha256')
      .update(JSON.stringify(['mysql', host, mysql.port, mysql.database, table]))
      .digest('hex');
    wallet = {
      mysql,
      config,
      descriptor: { engine: 'mysql', database: mysql.database, table, signature },
    };
  } else {
    const path = await sqliteWalletPath(root, instanceId, config);
    const canonicalPath = process.platform === 'win32' ? path.toLowerCase() : path;
    const signature = createHash('sha256')
      .update(JSON.stringify(['sqlite', hostId, canonicalPath]))
      .digest('hex');
    wallet = {
      path,
      config,
      descriptor: { engine: 'sqlite', database: basename(path), table: 'Players', signature },
    };
  }
  if (!arkShopWalletSchema.safeParse(wallet.descriptor).success)
    throw new CoinActivityRejected('ArkShop 数据库名称或玩家表名不受支持。');
  return wallet;
}

/** Verify the configured player table without opening a writable SQLite file or creating rows. */
export async function inspectArkShopWallet(wallet: Wallet) {
  if ('mysql' in wallet) {
    const db = await connectMysql(wallet.mysql);
    try {
      await receiptTableExists(db, wallet.descriptor.table);
      await db.query(
        'SELECT SteamId, Points FROM ' + db.escapeId(wallet.descriptor.table) + ' LIMIT 0',
      );
    } catch (error) {
      if (error instanceof CoinActivityRejected) throw error;
      throw new CoinActivityRejected('无法读取 ArkShop MySQL 玩家表的 SteamId 与 Points 字段。');
    } finally {
      await db.end().catch(() => {});
    }
  } else {
    const db = await openSQLite(wallet.path, true);
    try {
      db.prepare('SELECT SteamId, Points FROM Players LIMIT 0').all();
    } catch {
      throw new CoinActivityRejected(
        '无法读取 ArkShop SQLite Players 表的 SteamId 与 Points 字段。',
      );
    } finally {
      db.close();
    }
  }
  return wallet.descriptor;
}

/** Read the configured player table once, without creating or repairing accounts. */
export async function readArkShopBalances(wallet: Wallet, steamIds: readonly string[]) {
  const ids = new Set(steamIds);
  const balances = new Map<string, number>();
  if (!ids.size) return balances;
  let rows: Record<string, unknown>[];
  if ('mysql' in wallet) {
    const db = await connectMysql(wallet.mysql);
    try {
      // Return exact text IDs even when the database column is BIGINT.
      [rows] = await db.execute<RowDataPacket[]>(
        'SELECT CAST(SteamId AS CHAR) AS steam, Points AS balance FROM ' +
          db.escapeId(wallet.descriptor.table) +
          ' WHERE SteamId IN (' +
          [...ids].map(() => 'CAST(? AS UNSIGNED)').join(',') +
          ')',
        [...ids],
      );
    } finally {
      await db.end().catch(() => {});
    }
  } else {
    const db = await openSQLite(wallet.path, true);
    try {
      // Older wallets can contain both TEXT and INTEGER keys for the same player.
      const query = db.prepare(
        'SELECT CAST(SteamId AS TEXT) AS steam, Points AS balance FROM Players WHERE SteamId IN (' +
          [...ids].map(() => '?,?').join(',') +
          ') ORDER BY rowid',
      );
      query.setReadBigInts(true);
      rows = query.all(...[...ids].flatMap((id) => [BigInt(id), id]));
    } finally {
      db.close();
    }
  }
  const accounts = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const id = String(row.steam);
    if (!ids.has(id)) continue;
    const existing = accounts.get(id);
    if (!existing) accounts.set(id, [row]);
    // Match ArkShop's first-row semantics on SQLite. MySQL duplicates must agree.
    else if ('mysql' in wallet) existing.push(row);
  }
  for (const [id, account] of accounts) {
    try {
      balances.set(id, playerBalance(account, id));
    } catch (error) {
      if (!(error instanceof ArkShopAccountError)) throw error;
    }
  }
  return balances;
}

export async function readArkShopBalance(wallet: Wallet, steam: string) {
  if ('mysql' in wallet) {
    const db = await connectMysql(wallet.mysql);
    try {
      const [rows] = await db.execute<RowDataPacket[]>(
        'SELECT Points AS balance FROM ' +
          db.escapeId(wallet.descriptor.table) +
          ' WHERE ' +
          sameSteamId,
        [steam, steam],
      );
      return playerBalance(rows, steam);
    } catch (error) {
      if (error instanceof CoinActivityRejected) throw error;
      throw new CoinActivityRejected('无法读取 ArkShop MySQL 余额。');
    } finally {
      await db.end().catch(() => {});
    }
  }
  const db = await openSQLite(wallet.path);
  try {
    db.exec('PRAGMA busy_timeout=2500');
    db.exec('BEGIN IMMEDIATE');
    guardSQLitePlayerInserts(db);
    const balance = sqlitePlayerBalance(db, steam);
    db.exec('COMMIT');
    return balance;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite can close the transaction itself.
    }
    if (error instanceof CoinActivityRejected) throw error;
    throw new CoinActivityRejected('无法读取 ArkShop SQLite 余额。');
  } finally {
    db.close();
  }
}

export async function settleArkShopCoins(
  wallet: Wallet,
  taskId: string,
  steam: string,
  activity: CoinChange,
) {
  const target = 'target' in activity ? activity.target : undefined;
  if (steam === target) throw new CoinActivityRejected('金币活动的玩家无效。');
  if ('mysql' in wallet)
    return settleMysql(wallet.mysql, wallet.descriptor.table, taskId, steam, activity);
  return settleSqlite(wallet.path, taskId, steam, activity);
}

export async function settleArkShopCoinTransfer(
  root: string,
  hostId: string,
  task: AgentManagementTask,
  activity: TransferActivity,
) {
  if (!task.steamId) throw new CoinActivityRejected('金币活动的玩家无效。');
  return settleArkShopCoins(
    await readArkShopWallet(root, hostId, task),
    task.id,
    task.steamId,
    activity,
  );
}
