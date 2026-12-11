import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';

export type SQLitePlayerRow = Record<string, SQLOutputValue> & {
  arkControlRowId: bigint;
  balance: SQLOutputValue;
};

export function sqlitePlayerRows(db: DatabaseSync, steamId: string) {
  const read = db.prepare(
    'SELECT rowid AS arkControlRowId, Points AS balance FROM Players WHERE SteamId IN (?, ?) ORDER BY rowid',
  );
  read.setReadBigInts(true);
  return read.all(BigInt(steamId), steamId) as SQLitePlayerRow[];
}

/** Call inside the same write transaction that validates and settles the player. */
export function retainSQLitePlayer(db: DatabaseSync, steamId: string, primary: SQLitePlayerRow) {
  // SQL-to-SQL copies preserve every original column and its exact value, including Kits.
  db.exec(`CREATE TABLE IF NOT EXISTS ArkControlPlayerRowBackups AS
    SELECT '' AS _ArkControlRepairId, '' AS _ArkControlSavedAt,
      rowid AS _ArkControlOriginalRowId, Players.* FROM Players WHERE 0`);
  db.prepare(
    `INSERT INTO ArkControlPlayerRowBackups
    SELECT ?, ?, rowid, Players.* FROM Players WHERE SteamId IN (?, ?)`,
  ).run(randomUUID(), new Date().toISOString(), BigInt(steamId), steamId);
  db.prepare('DELETE FROM Players WHERE SteamId IN (?, ?) AND rowid<>?').run(
    BigInt(steamId),
    steamId,
    primary.arkControlRowId,
  );
}

export function guardSQLitePlayerInserts(db: DatabaseSync) {
  // ArkShop's SQLite schema has no unique SteamID constraint. Two map processes
  // can both pass IsPlayerExists before inserting. Ignore the second insert in SQL.
  db.exec(`CREATE TRIGGER IF NOT EXISTS ArkControlPlayersPreventDuplicateSteamId
    BEFORE INSERT ON Players
    WHEN EXISTS (SELECT 1 FROM Players
      WHERE SteamId=NEW.SteamId OR CAST(SteamId AS TEXT)=CAST(NEW.SteamId AS TEXT))
    BEGIN SELECT RAISE(IGNORE); END`);
}
