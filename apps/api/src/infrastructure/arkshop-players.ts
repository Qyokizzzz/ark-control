import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { ManagedPlayer } from '@ark-control/common';

// The name entered by a host is unique only within the workspace.
export const playerTable = `CREATE TABLE IF NOT EXISTS arkshop_players (
  workspace_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scope_id VARCHAR(112) NOT NULL,
  SteamId CHAR(17) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  Points INT NOT NULL DEFAULT 0,
  VIP JSON NULL,
  TotalSpent BIGINT UNSIGNED NOT NULL DEFAULT 0,
  Reserved INT UNSIGNED NOT NULL DEFAULT 0,
  Kits JSON NOT NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  profile JSON NOT NULL,
  player_id VARCHAR(132) GENERATED ALWAYS AS (CONCAT(scope_id,':',SteamId)) STORED,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (workspace_id,scope_id,SteamId),
  UNIQUE KEY player_lookup (workspace_id,player_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`;

type Client = Pool | PoolConnection;

export async function migrateSignedBalances(pool: Pool) {
  // MySQL generated the name for the original anonymous CHECK. Preserve unrelated constraints.
  const [constraints] = await pool.query<RowDataPacket[]>(`
    SELECT c.CONSTRAINT_NAME AS name, c.CHECK_CLAUSE AS expressionText
    FROM information_schema.CHECK_CONSTRAINTS c
    JOIN information_schema.TABLE_CONSTRAINTS t
      ON t.CONSTRAINT_SCHEMA=c.CONSTRAINT_SCHEMA AND t.CONSTRAINT_NAME=c.CONSTRAINT_NAME
    WHERE t.TABLE_SCHEMA=DATABASE() AND t.TABLE_NAME='arkshop_players' AND t.CONSTRAINT_TYPE='CHECK'`);
  for (const row of constraints) {
    if (
      String(row.expressionText)
        .replace(/[\s`()]/g, '')
        .toLowerCase() !== 'points>=0'
    )
      continue;
    try {
      await pool.query('ALTER TABLE arkshop_players DROP CHECK ??', [row.name]);
    } catch (error) {
      if ((error as { errno?: number }).errno !== 3940) throw error;
    }
  }
  // Keep the restriction and its order ID. Removing the legacy field in the same
  // transaction makes re-running this migration safe after a restart.
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [rows] = await c.query<RowDataPacket[]>(`
      SELECT workspace_id, id, JSON_UNQUOTE(JSON_EXTRACT(body,'$.debt')) AS debt
      FROM resources WHERE kind='shop-restrictions'
      AND JSON_CONTAINS_PATH(body,'one','$.debt') FOR UPDATE`);
    for (const row of rows) {
      const debt = Number(row.debt);
      if (!Number.isSafeInteger(debt) || debt < 0) throw new Error('Invalid legacy shop debt');
      if (debt) {
        const [result] = await c.execute<import('mysql2/promise').ResultSetHeader>(
          'UPDATE arkshop_players SET Points=Points-?, version=version+1 WHERE workspace_id=? AND player_id=?',
          [debt, row.workspace_id, row.id],
        );
        if (!result.affectedRows) continue;
      }
      await c.execute(
        `UPDATE resources SET body=JSON_REMOVE(body,'$.debt'),revision=revision+1,updated_at=CURRENT_TIMESTAMP(3)
         WHERE workspace_id=? AND kind='shop-restrictions' AND id=?`,
        [row.workspace_id, row.id],
      );
    }
    await c.commit();
  } catch (error) {
    await c.rollback();
    throw error;
  } finally {
    c.release();
  }
}

export async function saveProfile(client: Client, workspace: string, player: ManagedPlayer) {
  // Only the account transaction may change balance or VIP.
  const profile: Partial<ManagedPlayer> = { ...player };
  delete profile.balanceVersion;
  delete profile.balance;
  delete profile.balanceUpdatedAt;
  delete profile.vip;
  delete profile.vipUpdatedAt;
  await client.execute(
    `INSERT INTO arkshop_players(workspace_id,scope_id,SteamId,Kits,profile)
     VALUES(?,?,?,JSON_OBJECT(),?) ON DUPLICATE KEY UPDATE profile=VALUES(profile)`,
    [workspace, player.scopeId, player.steamId, JSON.stringify(profile)],
  );
}

export async function readProfiles(
  client: Client,
  workspace: string,
  filter: { id?: string; field?: string; value?: string; limit?: number },
) {
  const args: string[] = [workspace];
  let where = '';
  if (filter.id !== undefined) {
    where = ' AND p.player_id=?';
    args.push(filter.id);
  } else if (filter.field) {
    const col =
      filter.field === 'scopeId' ? 'p.scope_id' : filter.field === 'steamId' ? 'p.SteamId' : null;
    where = col ? ' AND ' + col + '=?' : ' AND JSON_UNQUOTE(JSON_EXTRACT(p.profile,?))=?';
    if (!col) args.push('$.' + filter.field);
    args.push(filter.value!);
  }
  const [rows] = await client.query<RowDataPacket[]>(
    `SELECT p.profile,p.Points,p.version,p.updated_at,p.VIP FROM arkshop_players p
     WHERE p.workspace_id=?` +
      where +
      ' ORDER BY p.updated_at DESC,p.player_id LIMIT ?',
    [...args, Math.min(filter.limit ?? 100000, 100000)],
  );
  return rows.map((row) => {
    const profile: ManagedPlayer =
      typeof row.profile === 'string' ? JSON.parse(row.profile) : row.profile;
    profile.vip = (typeof row.VIP === 'string' ? JSON.parse(row.VIP) : row.VIP) ?? [];
    profile.vipUpdatedAt = new Date(row.updated_at).toISOString();
    profile.balance = row.Points;
    profile.balanceVersion = Number(row.version);
    profile.balanceUpdatedAt = new Date(row.updated_at).toISOString();
    return profile;
  });
}
