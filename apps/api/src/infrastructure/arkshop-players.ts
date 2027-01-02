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
  // Keep the restriction and its order ID. Removing the legacy field in the same
  // transaction makes re-running this migration safe after a restart.
  const c = await pool.getConnection();
  try {
    await c.beginTransaction();
    const [rows] = await c.query<RowDataPacket[]>(`
      SELECT p.workspace_id,p.scope_id,p.SteamId,p.Points,p.player_id,
        JSON_UNQUOTE(JSON_EXTRACT(r.body,'$.debt')) AS debt
      FROM arkshop_players p LEFT JOIN resources r
      ON r.workspace_id=p.workspace_id AND r.kind='shop-restrictions' AND r.id=p.player_id
      WHERE p.Points<0 OR JSON_CONTAINS_PATH(r.body,'one','$.debt') FOR UPDATE`);
    for (const r of rows) {
      const debt = Number(r.debt ?? 0);
      if (!Number.isSafeInteger(debt) || debt < 0) throw new Error('Invalid legacy shop debt');
      const points = Math.max(0, Number(r.Points));
      const due = debt + Math.max(0, -Number(r.Points));
      if (r.debt != null)
        await c.execute(
          `UPDATE resources SET body=JSON_REMOVE(body,'$.debt'),revision=revision+1,updated_at=CURRENT_TIMESTAMP(3)
       WHERE workspace_id=? AND kind='shop-restrictions' AND id=?`,
          [r.workspace_id, r.player_id],
        );
      if (!due) continue;
      // Prior purchases already contributed to TotalSpent. Keep positive credits intact until a full settlement.
      const id = crypto.randomUUID();
      const settled = points >= due;
      const body = {
        id,
        scopeId: r.scope_id,
        instanceId: '',
        steamId: r.SteamId,
        reason: 'legacy',
        legacy: true,
        status: settled ? 'settled' : 'due',
        ...(settled ? { settledAt: new Date().toISOString(), settledBalance: points - due } : {}),
        due,
        createdAt: new Date().toISOString(),
        restrictedAtAttempt: false,
        balance: points,
        request: { id, kind: 'adjust', steamId: r.SteamId, quantity: 1, amount: due, expiresAt: 1 },
      };
      await c.execute(
        "INSERT INTO resources(workspace_id,kind,id,body) VALUES(?,'shop-anomalies',?,?)",
        [r.workspace_id, id, JSON.stringify(body)],
      );
      await c.execute(
        'UPDATE arkshop_players SET Points=?, version=version+1 WHERE workspace_id=? AND scope_id=? AND SteamId=?',
        [settled ? points - due : points, r.workspace_id, r.scope_id, r.SteamId],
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
