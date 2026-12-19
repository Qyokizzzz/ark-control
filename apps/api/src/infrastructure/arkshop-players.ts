import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { ManagedPlayer } from '@ark-control/common';

// The name entered by a host is unique only within the workspace.
export const playerTable = `CREATE TABLE IF NOT EXISTS arkshop_players (
  workspace_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  scope_id VARCHAR(112) NOT NULL,
  SteamId CHAR(17) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  Points INT NOT NULL DEFAULT 0,
  TotalSpent BIGINT UNSIGNED NOT NULL DEFAULT 0,
  Reserved INT UNSIGNED NOT NULL DEFAULT 0,
  Kits JSON NOT NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  profile JSON NOT NULL,
  player_id VARCHAR(132) GENERATED ALWAYS AS (CONCAT(scope_id,':',SteamId)) STORED,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (workspace_id,scope_id,SteamId),
  UNIQUE KEY player_lookup (workspace_id,player_id),
  CHECK (Points >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`;

type Client = Pool | PoolConnection;

export async function saveProfile(client: Client, workspace: string, player: ManagedPlayer) {
  // Profile updates (presence, notes, permissions) must never replace account data.
  const profile = { ...player };
  delete profile.balanceVersion;
  if (profile.balanceWalletSignature === 'platform') {
    profile.balance = null;
    profile.balanceUpdatedAt = null;
    delete profile.balanceWalletSignature;
  }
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
    `SELECT p.profile,p.Points,p.version,p.updated_at,JSON_UNQUOTE(JSON_EXTRACT(m.body,'$.mode')) AS mode
     FROM arkshop_players p LEFT JOIN resources m ON m.workspace_id=p.workspace_id
       AND m.kind='shop-modes' AND m.id=p.scope_id
     WHERE p.workspace_id=?` +
      where +
      ' ORDER BY p.updated_at DESC,p.player_id LIMIT ?',
    [...args, Math.min(filter.limit ?? 100000, 100000)],
  );
  return rows.map((row) => {
    const profile: ManagedPlayer =
      typeof row.profile === 'string' ? JSON.parse(row.profile) : row.profile;
    if (row.mode === 'platform') {
      profile.balance = row.Points;
      profile.balanceVersion = Number(row.version);
      profile.balanceUpdatedAt = new Date(row.updated_at).toISOString();
      profile.balanceWalletSignature = 'platform';
    }
    return profile;
  });
}
