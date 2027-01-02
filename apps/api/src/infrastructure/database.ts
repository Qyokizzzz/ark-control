import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import mysql from 'mysql2/promise';
import { playerTable, saveProfile, readProfiles, migrateSignedBalances } from './arkshop-players';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type {
  AuditEntry,
  Backup,
  Bot,
  Command,
  ConfigChange,
  ConsoleEntry,
  GameBranch,
  Delivery,
  Dashboard,
  Host,
  Instance,
  QqGroup,
  Schedule,
  Subscription,
  Tribe,
  TribeEvent,
  ConnectionNetwork,
  ConnectionInvite,
  ServerFiles,
  FileTask,
  ManagedPlayer,
  PlayerPresence,
  PlayerBan,
  ManagementTask,
  LedgerEntry,
  ShopDraft,
  ShopSyncStatus,
  ManagementSettings,
  BranchRollout,
  Workspace,
  WorkspaceGrant,
  PluginPackage,
  PlayerGrantJob,
  ClusterPreset,
  PlayerLink,
  PlayerLinkSettings,
  GuardLogEntry,
} from '@ark-control/common';
import { config } from '@/infrastructure/config';
import type { UninstallBatchRecord } from '@/server-plugins/uninstall';
import { BusinessError } from '@/infrastructure/errors';
import { ensureResourceSchema } from '@/infrastructure/schema';
import { runInWorkspace, workspaceContext } from '@/workspaces/context';

export interface PrivateHost {
  id: string;
  tokenHash: string | null;
  codeHash: string;
  codeExpiresAt: string;
}
export interface PrivateInstance {
  id: string;
  rconPassword: string;
  clusterAdminRevision?: string;
  clusterAdminAppliedAt?: string | null;
}
export interface PrivateBot {
  id: string;
  secret: string;
}
export interface BindingCode {
  id: string;
  botId: string;
  codeHash: string;
  expiresAt: string;
  usedAt: string | null;
  groupId: string | null;
}
export interface Account {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  platformAdmin?: boolean;
  disabled?: boolean;
}
export interface Membership {
  id: string;
  accountId: string;
  workspaceId: string;
  grants: WorkspaceGrant[];
  createdAt: string;
  version: string;
}
export interface Invitation {
  id: string;
  workspaceId: string;
  email: string;
  codeHash: string;
  expiresAt: string;
  grants: WorkspaceGrant[];
}
export interface Session {
  id: string;
  userId: string;
  familyId: string;
  hash: string;
  expiresAt: string;
  revoked: boolean;
}
export interface RecordMap {
  'tribe-protection': { id: string } & import('@ark-control/common').TribeProtection;
  'guard-building-zones': {
    id: string;
    revision: number;
    zones: import('@ark-control/common').GuardBuildingZone[];
  };
  'managed-players': ManagedPlayer;
  'courier-mail': {
    id: string;
    sender: string;
    scopeId: string;
    product: string;
    quantity: number;
    pending?: string;
    closed?: boolean;
  };
  'courier-attempts': { id: string; since: number; count: number };
  'shop-restrictions': { id: string; orderId: string; strikes?: number; banId?: string };
  'shop-anomalies': {
    status?: 'review' | 'due' | 'settled' | 'waived' | 'closed' | 'refunded';
    due?: number;
    settledAt?: string;
    reviewedBy?: string;
    reviewedAt?: string;
    note?: string;
    productName?: string;
    actualQuantity?: number;
    error?: string;
    platformOrder?: boolean;
    platformBefore?: number;
    settledBalance?: number;
    legacy?: boolean;
    id: string;
    location?: Pick<Instance, 'id' | 'hostId' | 'name' | 'map' | 'mapLabel' | 'gamePort'>;
    scopeId: string;
    instanceId: string;
    steamId: string;
    createdAt: string;
    restrictedAtAttempt: boolean;
    strikes?: number;
    counted?: boolean;
    action?: 'logout' | 'ban';
    evidence?: {
      addresses: import('@ark-control/common').ManagedPlayer['addresses'];
      devices: import('@ark-control/common').ManagedPlayer['devices'];
    };
    reason: string;
    balance: number;
    request: import('@ark-control/common').PlatformRequest;
  };
  'platform-requests': {
    courierCode?: string;
    sending?: boolean;
    id: string;
    instanceId: string;
    steamId: string;
    scopeId: string;
    fingerprint: string;
    reply: Record<string, import('@ark-control/common').Json>;
    status: 'completed' | 'pending' | 'delivered' | 'failed' | 'uncertain';
    debit: number;
    kit?: string;
    player?: NonNullable<import('@ark-control/common').PlatformRequest['player']>;
    occurredAt?: number;
    createdAt: string;
  };
  'player-links': PlayerLink;
  'player-link-settings': PlayerLinkSettings & { id: string };
  'player-command-replies': {
    id: string;
    text: string;
    createdAt: string;
    privateUntil?: string;
    taskId?: string;
  };
  'bot-businesses': { id: string; kinds: import('@ark-control/common').QqBusiness[] };
  'player-reward-claims': {
    id: string;
    scopeId: string;
    steamId: string;
    amount: number;
    at: string;
    taskId: string | null;
    grantId?: string;
    prize?: string;
    physicalPrize?: import('@ark-control/common').PhysicalLotteryPrize;
  };
  'qq-red-packets': {
    id: string;
    packetId: string;
    coinsLeft: number;
    sharesLeft: number;
    expiresAt: string;
  };
  'qq-red-packet-claims': {
    id: string;
    scopeId: string;
    packetId: string;
    amount: number;
  };
  'player-presence': PlayerPresence & { id: string };
  'dino-grants': PlayerGrantJob;
  'player-bans': PlayerBan;
  'management-tasks': ManagementTask;
  ledger: LedgerEntry;
  'shop-drafts': ShopDraft;
  'shop-library': {
    id: string;
    revision: number;
    files: (import('@ark-control/common').ShopFileInfo & { anchor?: string })[];
    bindings: Record<string, string>;
    keys: Record<string, import('@ark-control/common').ArkShopUiKey>;
  };
  'shop-files': { id: string; config: ShopDraft['config'] };
  'shop-history': ShopDraft & { operationId: string };
  'shop-publications': { id: string; publicationId?: string };
  'shop-sync-status': ShopSyncStatus;
  'management-settings': ManagementSettings;
  'branch-rollouts': BranchRollout;
  'management-requests': { id: string; fingerprint: string; taskIds: string[] };
  'plugin-packages': PluginPackage;
  'plugin-requests': {
    id: string;
    fingerprint: string;
    commandIds: string[];
    uninstall?: UninstallBatchRecord;
  };
  'server-files': ServerFiles;
  'file-tasks': FileTask;
  'map-start-jobs': import('@ark-control/common').MapStartJob;
  'instance-batch-requests': { id: string; fingerprint: string; instanceIds: string[] };
  'instance-cleanups': {
    id: string;
    hostId: string;
    instance: Instance;
    rconPassword: string;
    commandId: string;
    lastError: string | null;
  };
  'connection-networks': ConnectionNetwork;
  'connection-invites': ConnectionInvite & { tokenHash: string; token: string };
  'connection-credentials': { id: string; secret: string };
  hosts: Host;
  instances: Instance;
  bots: Bot;
  groups: QqGroup;
  subscriptions: Subscription;
  tribes: Tribe;
  events: TribeEvent;
  deliveries: Delivery;
  commands: Command;
  backups: Backup;
  schedules: Schedule;
  audit: AuditEntry;
  'config-audit-details': { id: string; changes: ConfigChange[] };
  'cluster-presets': ClusterPreset;
  'cluster-settings': {
    id: string;
    branch: GameBranch;
    serverNamePrefix: string;
    autoUpdateMods?: boolean;
  };
  console: ConsoleEntry;
  'host-credentials': PrivateHost;
  'instance-credentials': PrivateInstance;
  'cluster-admin-passwords': {
    id: string;
    password: string;
    revision: string;
    updatedAt: string;
  };
  'bot-credentials': PrivateBot;
  'binding-codes': BindingCode;
  accounts: Account;
  sessions: Session;
  workspaces: Workspace;
  memberships: Membership;
  invitations: Invitation;
}
type Kind = keyof RecordMap;
export type Connection = PoolConnection;
const globalKinds = new Set<Kind>([
  'accounts',
  'sessions',
  'workspaces',
  'memberships',
  'invitations',
]);
const parseBody = <T>(row: RowDataPacket): T =>
  (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as T;
export const membershipId = (workspaceId: string, accountId: string) =>
  `${workspaceId}:${accountId}`;

/** Resource documents keep configuration versionable; event IDs, delivery membership and quotas have SQL constraints. */
@Injectable()
export class Database implements OnModuleInit, OnModuleDestroy {
  readonly pool = mysql.createPool({
    host: config.DATABASE_HOST,
    port: config.DATABASE_PORT,
    user: config.DATABASE_USER,
    password: config.DATABASE_PASSWORD,
    database: config.DATABASE_NAME,
    connectionLimit: 12,
    timezone: 'Z',
    charset: 'utf8mb4',
    multipleStatements: false,
  });
  private readonly ready: Promise<void>;
  constructor() {
    this.ready = this.initialize();
  }
  onModuleInit() {
    return this.ready;
  }
  get workspaceId() {
    const id = workspaceContext.getStore()?.workspaceId;
    if (!id) throw new Error('Workspace context is required for game resources');
    return id;
  }
  private scope(kind: Kind) {
    return globalKinds.has(kind) ? '' : this.workspaceId;
  }
  private async initialize() {
    await this.pool.execute(`CREATE TABLE IF NOT EXISTS resources (
      workspace_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
      kind VARCHAR(32) NOT NULL, id VARCHAR(100) COLLATE utf8mb4_bin NOT NULL, body JSON NOT NULL,
      revision BIGINT NOT NULL DEFAULT 1, updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      state VARCHAR(24) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(body, '$.status'))) STORED,
      due_at VARCHAR(32) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(body, '$.nextAttemptAt'))) STORED,
      PRIMARY KEY(workspace_id,kind,id), INDEX idx_workspace_state(workspace_id,kind,state,due_at),
      INDEX idx_workspace_updated(workspace_id,kind,updated_at), INDEX idx_public_resource(kind,id)
    ) ENGINE=InnoDB`);
    await ensureResourceSchema(this.pool);
    await this.pool.execute(playerTable);
    await migrateSignedBalances(this.pool);
    const [columns] = await this.pool.query<RowDataPacket[]>(
      "SHOW COLUMNS FROM arkshop_players LIKE 'VIP'",
    );
    if (!columns.length) {
      try {
        await this.pool.execute('ALTER TABLE arkshop_players ADD COLUMN VIP JSON NULL');
      } catch (error) {
        if ((error as { code?: string }).code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
    await this.pool.execute(`INSERT IGNORE INTO resources(workspace_id,kind,id,body)
 SELECT workspace_id,'shop-publications',id,JSON_REMOVE(body,'$.mode') FROM resources
 WHERE kind='shop-modes' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.mode'))='platform'`);
    await this.pool.execute(`CREATE TABLE IF NOT EXISTS player_guard_events (
      workspace_id CHAR(36) NOT NULL, id CHAR(36) NOT NULL, scope_id VARCHAR(112) NOT NULL,
      stream VARCHAR(12) NOT NULL, steam_id CHAR(17) NOT NULL, observed_at BIGINT NOT NULL,
      instance_id CHAR(36) NOT NULL, body JSON NOT NULL,
      PRIMARY KEY(workspace_id,id), INDEX idx_guard_scope(workspace_id,scope_id,stream,observed_at),
      INDEX idx_guard_player(workspace_id,scope_id,stream,steam_id,observed_at),
      INDEX idx_guard_retention(stream,observed_at)
    ) ENGINE=InnoDB`);
    await this.pool.execute(
      'CREATE TABLE IF NOT EXISTS workspace_event_keys (workspace_id CHAR(36) NOT NULL, instance_id VARCHAR(100) NOT NULL, source_id VARCHAR(200) NOT NULL, event_id VARCHAR(100) NOT NULL, PRIMARY KEY(workspace_id,instance_id,source_id)) ENGINE=InnoDB',
    );
    await this.pool.execute(
      'CREATE TABLE IF NOT EXISTS workspace_delivery_events (workspace_id CHAR(36) NOT NULL, event_id VARCHAR(100) NOT NULL, subscription_id VARCHAR(100) NOT NULL, delivery_id VARCHAR(100) NOT NULL, PRIMARY KEY(workspace_id,event_id,subscription_id), INDEX idx_delivery(workspace_id,delivery_id)) ENGINE=InnoDB',
    );
    await this.pool.execute(
      'CREATE TABLE IF NOT EXISTS quotas (scope_key VARCHAR(200) NOT NULL, period_key VARCHAR(40) NOT NULL, amount INT NOT NULL DEFAULT 0, PRIMARY KEY(scope_key,period_key)) ENGINE=InnoDB',
    );
  }
  async transaction<T>(operation: (connection: Connection) => Promise<T>): Promise<T> {
    await this.ready;
    const connection = await this.pool.getConnection();
    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        "SELECT GET_LOCK('ark-control-domain', 15) AS acquired",
      );
      if (rows[0]?.acquired !== 1) throw new Error('Database write lock timeout');
      await connection.beginTransaction();
      const context = workspaceContext.getStore();
      if (context?.workspaceId) {
        const workspace = await this.get('workspaces', context.workspaceId, connection);
        if (workspace?.status !== 'active')
          throw new BusinessError('WORKSPACE_UNAVAILABLE', '工作空间暂不可用。', 403);
        if (context.actor) {
          const account = await this.get('accounts', context.actor.id, connection);
          if (!account || account.disabled)
            throw new BusinessError('UNAUTHORIZED', '账号已停用或会话已过期。', 401);
          if (workspace.ownerId !== account.id) {
            const member = await this.get(
              'memberships',
              membershipId(workspace.id, account.id),
              connection,
            );
            if (!member || member.version !== context.membershipVersion)
              throw new BusinessError('WORKSPACE_SCOPE_CHANGED', '权限已更新，请刷新后重试。', 403);
          }
        }
        if (context.agentHostId) {
          const credential = await this.get('host-credentials', context.agentHostId, connection);
          if (credential?.tokenHash !== context.agentTokenHash)
            throw new BusinessError('AGENT_UNAUTHORIZED', '主机助手凭据已更换。', 401);
        }
      }
      const value = await operation(connection);
      await connection.commit();
      return value;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      await connection.query("SELECT RELEASE_LOCK('ark-control-domain')");
      connection.release();
    }
  }
  async list<K extends Kind>(
    kind: K,
    connection?: Connection,
    limit = 10000,
  ): Promise<RecordMap[K][]> {
    await this.ready;
    if (kind === 'managed-players')
      return (await readProfiles(connection ?? this.pool, this.workspaceId, {
        limit,
      })) as RecordMap[K][];
    const [rows] = await (connection ?? this.pool).query<RowDataPacket[]>(
      'SELECT body FROM resources WHERE workspace_id=? AND kind=? ORDER BY updated_at DESC LIMIT ?',
      [this.scope(kind), kind, Math.min(limit, 100000)],
    );
    return rows.map(
      (row) => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as RecordMap[K],
    );
  }
  async get<K extends Kind>(
    kind: K,
    id: string,
    connection?: Connection,
  ): Promise<RecordMap[K] | null> {
    await this.ready;
    if (kind === 'managed-players')
      return (
        ((
          await readProfiles(connection ?? this.pool, this.workspaceId, { id })
        )[0] as RecordMap[K]) ?? null
      );
    const [rows] = await (connection ?? this.pool).execute<RowDataPacket[]>(
      'SELECT body FROM resources WHERE workspace_id=? AND kind=? AND id=?',
      [this.scope(kind), kind, id],
    );
    const row = rows[0];
    return row
      ? ((typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as RecordMap[K])
      : null;
  }
  async listBy<K extends Kind>(
    kind: K,
    field: keyof RecordMap[K] & string,
    value: string,
    connection?: Connection,
  ) {
    await this.ready;
    if (kind === 'managed-players')
      return (await readProfiles(connection ?? this.pool, this.workspaceId, {
        field,
        value,
      })) as RecordMap[K][];
    const [rows] = await (connection ?? this.pool).execute<RowDataPacket[]>(
      'SELECT body FROM resources WHERE workspace_id=? AND kind=? AND JSON_UNQUOTE(JSON_EXTRACT(body,?))=?',
      [this.scope(kind), kind, `$.${field}`, value],
    );
    return rows.map(parseBody<RecordMap[K]>);
  }
  // Public callbacks and Agent tokens use server-generated IDs to locate their tenant.
  async locate(kind: 'hosts' | 'bots' | 'connection-invites', id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT workspace_id FROM resources WHERE kind=? AND id=? AND workspace_id<>'' LIMIT 2",
      [kind, id],
    );
    return rows.length === 1 ? String(rows[0]!.workspace_id) : null;
  }
  async publishedShopWorkspace(scopeId: string, workspace?: string) {
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT p.workspace_id FROM resources p
       JOIN resources w ON w.kind='workspaces' AND w.workspace_id='' AND w.id=p.workspace_id AND w.state='active'
       WHERE p.kind='shop-publications' AND p.id=? AND JSON_TYPE(JSON_EXTRACT(p.body,'$.publicationId'))='STRING'
       AND (? IS NULL OR p.workspace_id=?) LIMIT 2`,
      [scopeId, workspace ?? null, workspace ?? null],
    );
    return rows.length === 1 ? String(rows[0]!.workspace_id) : null;
  }
  async locateEnrollment(codeHash: string) {
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT workspace_id,id FROM resources WHERE kind='host-credentials' AND workspace_id<>'' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.codeHash'))=? LIMIT 2",
      [codeHash],
    );
    if (rows.length !== 1) return null;
    return { workspaceId: String(rows[0]!.workspace_id), hostId: String(rows[0]!.id) };
  }
  async locateBindingWorkspace(botId: string, codeHash: string) {
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT workspace_id FROM resources WHERE kind='binding-codes' AND workspace_id<>'' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.botId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.codeHash'))=? LIMIT 2",
      [botId, codeHash],
    );
    return rows.length === 1 ? String(rows[0]!.workspace_id) : null;
  }
  async locateQqGroupWorkspace(botId: string, openId: string) {
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT workspace_id FROM resources WHERE kind='groups' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.botId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.openId'))=? LIMIT 2",
      [botId, openId],
    );
    return rows.length === 1 ? String(rows[0]!.workspace_id) : null;
  }

  async recordGuardEvents(events: GuardLogEntry[]) {
    if (!events.length) return;
    await this.ready;
    const workspaceId = this.workspaceId;
    const values = events.map((event) => [
      workspaceId,
      event.id,
      event.scopeId,
      event.stream,
      event.player.steamId ?? '',
      Date.parse(event.at),
      event.instanceId,
      JSON.stringify(event),
    ]);
    await this.pool.query(
      'INSERT IGNORE INTO player_guard_events(workspace_id,id,scope_id,stream,steam_id,observed_at,instance_id,body) VALUES ?',
      [values],
    );
  }

  async guardEvents(
    scopeId: string,
    stream: GuardLogEntry['stream'],
    steamId: string,
    before: { at: number; id: string },
    limit: number,
  ) {
    await this.ready;
    const params: (string | number)[] = [
      this.workspaceId,
      scopeId,
      stream,
      before.at,
      before.at,
      before.id,
    ];
    if (steamId) params.push(steamId);
    params.push(limit);
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT body FROM player_guard_events WHERE workspace_id=? AND scope_id=? AND stream=? AND (observed_at<? OR (observed_at=? AND id<?))' +
        (steamId ? ' AND steam_id=?' : '') +
        ' ORDER BY observed_at DESC,id DESC LIMIT ?',
      params,
    );
    return rows.map(parseBody<GuardLogEntry>);
  }

  async pruneGuardEvents(now: number) {
    await this.ready;
    for (const [stream, days] of [
      ['ballistics', 3],
      ['anomalies', 30],
    ] as const) {
      await this.pool.execute(
        'DELETE FROM player_guard_events WHERE stream=? AND observed_at<? LIMIT 25000',
        [stream, now - days * 86400000],
      );
    }
  }

  async pruneQqPlayerCommands() {
    await this.ready;
    await this.pool.execute(
      "DELETE FROM resources WHERE kind IN ('player-steam-bindings','player-link-tokens') AND updated_at < CURRENT_TIMESTAMP(3) - INTERVAL 10 MINUTE LIMIT 5000",
    );
    await this.pool.execute(
      "DELETE FROM resources WHERE kind='player-command-replies' " +
        'AND (updated_at < CURRENT_TIMESTAMP(3) - INTERVAL 7 DAY OR ' +
        "(JSON_CONTAINS_PATH(body,'one','$.privateUntil') AND updated_at < CURRENT_TIMESTAMP(3) - INTERVAL 12 MINUTE)) LIMIT 5000",
    );
  }
  async forEachActiveWorkspace(callback: (workspaceId: string) => Promise<void>) {
    const active = await this.inStates('workspaces', ['active']);
    for (let offset = 0; offset < active.length; offset += 4) {
      await Promise.all(
        active.slice(offset, offset + 4).map((workspace) =>
          runInWorkspace(workspace.id, () => callback(workspace.id)).catch((error: unknown) => {
            console.error(
              '工作空间维护失败',
              workspace.id,
              error instanceof Error ? error.name : 'UnknownError',
            );
          }),
        ),
      );
    }
  }
  async inStates<K extends Kind>(
    kind: K,
    states: readonly string[],
    connection?: Connection,
  ): Promise<RecordMap[K][]> {
    await this.ready;
    if (!states.length) return [];
    const [rows] = await (connection ?? this.pool).execute<RowDataPacket[]>(
      `SELECT body FROM resources WHERE workspace_id=? AND kind=? AND state IN (${states.map(() => '?').join(',')}) ORDER BY updated_at`,
      [this.scope(kind), kind, ...states],
    );
    return rows.map(
      (row) => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as RecordMap[K],
    );
  }
  async playerScopes() {
    await this.ready;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT DISTINCT scope_id AS id FROM arkshop_players WHERE workspace_id=?',
      [this.workspaceId],
    );
    return rows.map((row) => ({ id: String(row.id) }));
  }
  async platformBalances(scopeId: string, steamIds: string[]) {
    await this.ready;
    if (!steamIds.length) return [];
    const [rows] = await this.pool.query<RowDataPacket[]>(
      'SELECT p.SteamId,p.Points,p.version,p.updated_at FROM arkshop_players p ' +
        'WHERE p.workspace_id=? AND p.scope_id=? AND p.SteamId IN (?)',
      [this.workspaceId, scopeId, steamIds],
    );
    return rows.map((row) => ({
      steamId: String(row.SteamId),
      balance: Number(row.Points),
      balanceVersion: Number(row.version),
      balanceUpdatedAt: new Date(row.updated_at).toISOString(),
    }));
  }

  async playerTasks(scopeId: string, steamIds: string[]) {
    await this.ready;
    if (!steamIds.length) return [];
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT body FROM resources WHERE workspace_id=? AND kind='management-tasks' " +
        "AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.scopeId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.kind')) IN ('coins','vip-grant','vip-revoke') " +
        "AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.steamId')) IN (?) ORDER BY updated_at DESC LIMIT 100",
      [this.workspaceId, scopeId, steamIds],
    );
    return rows.map(parseBody<RecordMap['management-tasks']>);
  }
  async findIdempotentCommand(key: string, connection: Connection): Promise<Command | null> {
    await this.ready;
    const [rows] = await connection.execute<RowDataPacket[]>(
      "SELECT body FROM resources WHERE workspace_id=? AND kind='commands' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.idempotencyKey'))=? LIMIT 1",
      [this.workspaceId, key],
    );
    const row = rows[0];
    return row
      ? ((typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as Command)
      : null;
  }
  async commandsByIds(ids: string[]): Promise<Command[]> {
    if (!ids.length) return [];
    await this.ready;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT body FROM resources WHERE workspace_id=? AND kind='commands' AND id IN (?) ORDER BY updated_at DESC",
      [this.workspaceId, ids],
    );
    return rows.map((row) => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body));
  }
  async ledgerPage(
    scopeId: string,
    page: number,
    steamId: string,
    source: string,
    before: string,
    adminKinds?: readonly string[],
  ) {
    await this.ready;
    const where =
      "workspace_id=? AND kind='ledger' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.scopeId'))=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.createdAt'))<=?" +
      (steamId ? " AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.steamId'))=?" : '') +
      (source ? " AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.source'))=?" : '') +
      (adminKinds?.length
        ? ` AND (JSON_UNQUOTE(JSON_EXTRACT(body,'$.source'))='game' OR JSON_UNQUOTE(JSON_EXTRACT(body,'$.kind')) IN (${adminKinds.map(() => '?').join(',')}))`
        : '');
    const values = [
      this.workspaceId,
      scopeId,
      before,
      ...(steamId ? [steamId] : []),
      ...(source ? [source] : []),
      ...(adminKinds ?? []),
    ];
    const [counts] = await this.pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM resources WHERE ${where}`,
      values,
    );
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT body FROM resources WHERE ${where} ORDER BY JSON_UNQUOTE(JSON_EXTRACT(body,'$.createdAt')) DESC,id DESC LIMIT 100 OFFSET ?`,
      [...values, (page - 1) * 100],
    );
    return {
      entries: rows.map(
        (row) => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as LedgerEntry,
      ),
      total: Number(counts[0]?.total ?? 0),
      page,
      before,
    };
  }
  async put<K extends Kind>(
    kind: K,
    item: RecordMap[K],
    connection?: Connection,
  ): Promise<RecordMap[K]> {
    await this.ready;
    if (kind === 'managed-players') {
      await saveProfile(connection ?? this.pool, this.workspaceId, item as ManagedPlayer);
      return item;
    }
    await (connection ?? this.pool).execute(
      'INSERT INTO resources(workspace_id,kind,id,body) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE body=VALUES(body), revision=revision+1, updated_at=CURRENT_TIMESTAMP(3)',
      [this.scope(kind), kind, item.id, JSON.stringify(item)],
    );
    return item;
  }
  async remove(kind: Kind, id: string, connection?: Connection) {
    await this.ready;
    if (kind === 'managed-players') {
      await (connection ?? this.pool).execute(
        'DELETE FROM arkshop_players WHERE workspace_id=? AND player_id=?',
        [this.workspaceId, id],
      );
      return;
    }
    await (connection ?? this.pool).execute(
      'DELETE FROM resources WHERE workspace_id=? AND kind=? AND id=?',
      [this.scope(kind), kind, id],
    );
  }
  async dueDeliveries() {
    await this.ready;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      "SELECT body FROM resources WHERE workspace_id=? AND kind='deliveries' AND state IN ('pending','ready','retry') AND due_at<=? ORDER BY due_at LIMIT 20",
      [this.workspaceId, new Date().toISOString()],
    );
    return rows.map(
      (row) => (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) as Delivery,
    );
  }
  async deliverySummary(): Promise<Pick<Dashboard['summary'], 'sentToday' | 'pending' | 'errors'>> {
    await this.ready;
    const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const start = new Date(`${date}T00:00:00+08:00`);
    const end = new Date(start.getTime() + 86400000);
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(SUM(state='sent' AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.sentAt'))>=? AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.sentAt'))<?),0) AS sentToday,
      COALESCE(SUM(state IN ('pending','ready','retry','sending')),0) AS pending,
      COALESCE(SUM(state IN ('blocked','uncertain')),0) AS errors FROM resources WHERE workspace_id=? AND kind='deliveries'`,
      [start.toISOString(), end.toISOString(), this.workspaceId],
    );
    return {
      sentToday: Number(rows[0]?.sentToday ?? 0),
      pending: Number(rows[0]?.pending ?? 0),
      errors: Number(rows[0]?.errors ?? 0),
    };
  }
  async onModuleDestroy() {
    await this.pool.end();
  }
}
