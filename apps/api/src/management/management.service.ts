import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  DINO_GRANT_PLUGIN,
  ARKSHOP_WALLET_FEATURE,
  ARKSHOP_GROUP_WALLET_FEATURE,
  isGroupWalletTask,
  gameBranch,
  ARKSHOP_WALLET_NOTICE_TTL_MS,
  arkShopWalletSchema,
  arkShopMysqlConnectionSchema,
  isArkShopDatabaseTask,
  QQ_COIN_ACTIVITY_FEATURE,
  QQ_COIN_TRANSFER_FEATURE,
  coinActivitySchema,
  coinAdjustmentAmountSchema,
  QQ_SHOP_CHECK_IN_FEATURE,
  QQ_PLAYER_LOGOUT_FEATURE,
  QQ_PLAYER_LOGOUT_TTL_MS,
  isGrantInspection,
  activeBan,
  activeManagement,
  arkShopUiSnapshotSchema,
  emptyPlayer,
  isHostOnline,
  playerKey,
  playerScope,
  playerScopes,
  managementPermission,
  workspacePermissions,
  publicShopConfig,
  validateShopConfig,
  CONNECT_CONTROLLER_IP,
  CONNECT_GAME_IP,
} from '@ark-control/common';
import type {
  AgentManagementJob,
  ArkShopWalletBinding,
  ArkShopUiKey,
  CoinActivity,
  EconomyLink,
  GameCommerceEvent,
  Instance,
  IndependentWallet,
  Json,
  ManagedPlayer,
  ManagementKind,
  ManagementState,
  ManagementTask,
  PlayerPresence,
  ShopPublishPreview,
  ShopSectionChange,
} from '@ark-control/common';
import { BusinessError, Database, decryptSecret, encryptSecret } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { ControlService, activeCommand, nowIso } from '@/control';
import { allowed, gameTarget, groupWalletTarget, requireGameAccess } from '@/workspaces/access';
import { workspaceContext } from '@/workspaces/context';
import { IndependentShopService } from './independent-shop.service';
import { DinoGrantsService, dinoGrantView, materialGrantView } from './dino-grants';
import { arkShopVipGroups, isAssignableVipGroup, preferredPlayerMap } from './arkshop-players';
import { mergePlayerMapProfile } from './player-profiles';
import { platformMessage, finishPlatformOrder, type PushBalance } from './platform-shop';
import { applyChange } from './platform-wallet';
import { arkShopTimedPoints, maxCoinChange } from '@ark-control/common';
import { queueGroupWallet } from './group-wallet-discovery';

export interface ManagementAction {
  scopeId: string;
  instanceId?: string;
  steamId?: string;
  kind: ManagementKind;
  idempotencyKey: string;
  reason: string;
  amount?: number;
  shopRewardMultiplier?: number;
  coinActivity?: CoinActivity;
  coinClaimId?: string;
  replyInGame?: boolean;
  group?: string;
  hours?: number;
  ips?: string[];
  devices?: string[];
  allowSharedIp?: boolean;
  expiresAt?: string | null;
  banId?: string;
  revision?: number;
  preflightRevision?: number;
  preflightId?: string;
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const initialShop = { General: {}, ShopItems: {}, Kits: {}, SellItems: {} };
const gameActions = workspacePermissions
  .filter(([, , area]) => area === 'game')
  .map(([action]) => action);
const ledgerKinds = ['sync', 'coins', 'vip-grant', 'vip-revoke'] as const;
const coinActivityFeature = (activity?: CoinActivity) =>
  activity?.kind === 'transfer' ? QQ_COIN_TRANSFER_FEATURE : QQ_COIN_ACTIVITY_FEATURE;
function taskPlayers(task: ManagementTask) {
  const activity = coinActivitySchema.safeParse(task.payload.coinActivity).data;
  return [task.steamId, activity && 'target' in activity ? activity.target : null];
}
const legacySqliteLoadError = '主机助手无法加载内置 SQLite，本次未扣款。请更新主机助手后重试。';
function isLegacySqliteCoinLoadFailure(task: ManagementTask, error?: string | null): boolean {
  return (
    task.kind === 'coins' &&
    !!error?.startsWith("Cannot find package 'sqlite' imported from ") &&
    coinActivitySchema.safeParse(task.payload.coinActivity).success
  );
}
const walletNoticeExpired = (task: ManagementTask) =>
  Date.parse(task.createdAt) + ARKSHOP_WALLET_NOTICE_TTL_MS <= Date.now();
const logoutExpired = (task: ManagementTask) =>
  Date.parse(task.createdAt) + QQ_PLAYER_LOGOUT_TTL_MS <= Date.now();
const scopedArkShopBalance = (player: ManagedPlayer, wallet: ArkShopWalletBinding | null) =>
  wallet && wallet.signature !== player.balanceWalletSignature
    ? { balance: null, balanceUpdatedAt: null }
    : {};

const independentEconomy = (wallet?: IndependentWallet | null) => ({
  balance: wallet?.balance ?? 0,
  balanceUpdatedAt: wallet?.updatedAt ?? null,
  vip: wallet?.vip ?? [],
  vipUpdatedAt: wallet?.updatedAt ?? null,
  permissionGroups: undefined,
});

function shopChanges(current: Record<string, Json>, draft: Record<string, Json>) {
  const fields = (value: Json | undefined) =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  const changes: ShopSectionChange[] = [];
  for (const section of new Set([...Object.keys(current), ...Object.keys(draft)])) {
    const previous = Object.hasOwn(current, section) ? current[section] : undefined;
    const next = Object.hasOwn(draft, section) ? draft[section] : undefined;
    if (isDeepStrictEqual(previous, next)) continue;
    const change = { section, added: 0, modified: 0, removed: 0 };
    const before = fields(previous);
    const after = fields(next);
    if (previous === undefined) change.added = Math.max(1, Object.keys(after ?? {}).length);
    else if (next === undefined) change.removed = Math.max(1, Object.keys(before ?? {}).length);
    else if (!before || !after) change.modified = 1;
    else
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (!Object.hasOwn(before, key)) change.added++;
        else if (!Object.hasOwn(after, key)) change.removed++;
        else if (!isDeepStrictEqual(before[key], after[key])) change.modified++;
      }
    changes.push(change);
  }
  return changes;
}
export function banAddressAllowed(address: string) {
  return (
    isIP(address) === 4 &&
    !/^(0\.|127\.|169\.254\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/.test(address)
  );
}
@Injectable()
export class ManagementService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ControlService) private readonly control: ControlService,
    @Inject(IndependentShopService) private readonly independent: IndependentShopService,
    @Inject(DinoGrantsService) private readonly grants: DinoGrantsService,
  ) {}
  private async scope(scopeId: string, connection?: Connection) {
    const instances = (await this.db.list('instances', connection)).filter(
      (item) => playerScope(item) === scopeId,
    );
    if (
      !instances.length &&
      !(await this.db.get('arkshop-wallets', scopeId, connection))?.groupWallet &&
      (await this.db.get('shop-modes', scopeId, connection))?.mode !== 'platform'
    )
      throw new BusinessError('SCOPE_NOT_FOUND', '请选择有效的互通组或独立服。', 404);
    return instances;
  }
  async playerEconomy(player: ManagedPlayer, connection: Connection) {
    const mode = await this.independent.mode(player.scopeId, connection);
    if (mode === 'platform') return { mode, data: player };
    if (mode === 'arkshop') {
      const wallet = await this.db.get('arkshop-wallets', player.scopeId, connection);
      return { mode, data: { ...player, ...scopedArkShopBalance(player, wallet) } };
    }
    const wallet = await this.db.get('independent-wallets', player.id, connection);
    return { mode, data: { ...player, ...independentEconomy(wallet) } };
  }
  async platformBalances(scopeId: string, steamIds: string[]) {
    const map = scopeId.startsWith('instance:')
      ? await this.db.get('instances', scopeId.slice(9))
      : null;
    const target = scopeId.startsWith('cluster:')
      ? { kind: 'cluster' as const, clusterId: scopeId.slice(8) }
      : map && !map.clusterId
        ? gameTarget(map)
        : null;
    if (!target || (!allowed('commerce.read', target) && !allowed('commerce.write', target)))
      throw new BusinessError('WORKSPACE_FORBIDDEN', '没有查看此互通组金币的权限。', 403);
    return this.db.platformBalances(scopeId, steamIds);
  }

  async state(
    scopeId = '',
    query = '',
    page = 1,
    filter = 'all',
    view: 'players' | 'full' = 'full',
  ): Promise<ManagementState> {
    const playerView = view === 'players';
    const instances = await this.db.list('instances');
    const targets = new Map<string, ReturnType<typeof groupWalletTarget>>(
      instances.map((instance) => [playerScope(instance), gameTarget(instance)]),
    );
    const allScopes = playerScopes(instances);
    const modes = await this.db.list('shop-modes');
    for (const shop of modes) {
      if (shop.mode !== 'platform' || !shop.id.startsWith('cluster:') || targets.has(shop.id))
        continue;
      const clusterId = shop.id.slice(8);
      targets.set(shop.id, { kind: 'cluster', clusterId });
      allScopes.push({ id: shop.id, name: clusterId, instanceIds: [], branch: 'public' });
    }
    const savedWallets = await this.db.list('arkshop-wallets');
    for (const wallet of savedWallets) {
      if (!wallet.groupWallet || targets.has(wallet.id)) continue;
      targets.set(wallet.id, groupWalletTarget(wallet));
      allScopes.push({
        id: wallet.id,
        name: wallet.scopeName ?? wallet.id.slice(wallet.id.indexOf(':') + 1),
        branch: wallet.branch ?? 'public',
        instanceIds: [],
      });
    }
    const scopes = allScopes.filter(({ id }) =>
      gameActions.some((action) => allowed(action, targets.get(id))),
    );
    const scope = scopes.find(({ id }) => id === scopeId) ?? scopes[0];
    const selected = scope?.id ?? '';
    const target = targets.get(selected);
    const canWritePlayers = !!target && allowed('players.write', target);
    const canGrantDino = !!target && allowed('players.dino-grant', target);
    const canGrantMaterials = !!target && allowed('players.material-grant', target);
    const playerDetails =
      !!target &&
      (allowed('players.read', target) || canWritePlayers || allowed('players.ban', target));
    const commerce =
      !!target && (allowed('commerce.read', target) || allowed('commerce.write', target));
    const shopRead = !!target && (allowed('shop.read', target) || allowed('shop.write', target));
    const mode = modes.find((item) => item.id === selected);
    const shopMode = commerce || shopRead ? (mode?.mode ?? 'arkshop') : null;
    const arkShopWallet =
      shopMode === 'arkshop'
        ? (savedWallets.find((wallet) => wallet.id === selected) ?? null)
        : null;
    const shop =
      shopMode === 'arkshop' || shopMode === 'platform'
        ? await this.db.get('shop-drafts', selected)
        : null;
    const includeLinks = (commerce || shopRead) && (!playerView || shopMode === 'arkshop');
    const links = includeLinks
      ? (await this.db.list('economy-links')).filter((link) => scope?.instanceIds.includes(link.id))
      : [];
    const storedSettings = commerce ? await this.db.get('management-settings', selected) : null;
    const settings =
      commerce && (shopMode === 'arkshop' || shopMode === 'platform')
        ? {
            id: selected,
            vipGroups: arkShopVipGroups(shop?.config, links, storedSettings?.vipGroups ?? ['VIP']),
          }
        : storedSettings;
    const wallets = new Map(
      (commerce && shopMode === 'independent'
        ? await this.db.listBy('independent-wallets', 'scopeId', selected)
        : []
      ).map((wallet) => [wallet.id, wallet]),
    );
    const canReadRollout = instances
      .filter((instance) => scope?.instanceIds.includes(instance.id))
      .some(
        (instance) =>
          allowed('branches.read', gameTarget(instance)) ||
          allowed('branches.retry', gameTarget(instance)),
      );
    const running = new Map(
      instances
        .filter((map) => playerScope(map) === selected && map.status === 'running')
        .map((map) => [map.id, map]),
    );
    const presence = (await this.db.list('player-presence'))
      .filter((sample) => {
        const map = running.get(sample.instanceId);
        return (
          map &&
          Math.abs(Date.now() - Date.parse(sample.sampledAt)) < 60000 &&
          (!map.startedAt || map.startedAt <= sample.sampledAt)
        );
      })
      .sort((a, b) => b.sampledAt.localeCompare(a.sampledAt));
    const bans = playerDetails ? await this.db.listBy('player-bans', 'scopeId', selected) : [];
    const needle = query.trim().toLowerCase();
    const [storedPlayers, storedBindings] = await Promise.all([
      playerDetails || commerce || canGrantDino || canGrantMaterials
        ? this.db.listBy('managed-players', 'scopeId', selected)
        : [],
      playerDetails ? this.db.listBy('player-links', 'scopeId', selected) : [],
    ]);
    const bindings = storedBindings.filter((link) => link.memberOpenId);
    const groups = new Map(
      (bindings.length ? await this.db.list('groups') : []).map((group) => [group.id, group.name]),
    );
    const bindingByPlayer = new Map(bindings.map((link) => [link.id, link]));
    const scopedPlayers = new Map(storedPlayers.map((player) => [player.id, player]));
    for (const link of bindings)
      if (!scopedPlayers.has(link.id))
        scopedPlayers.set(link.id, {
          ...emptyPlayer(selected, link.steamId),
          firstSeenAt: '',
          lastSeenAt: '',
        });

    const all = [...scopedPlayers.values()]
      .map((item) => {
        const link = bindingByPlayer.get(item.id);
        return {
          ...item,
          qqBinding: link
            ? {
                nickname: link.nickname,
                boundAt: link.boundAt,
                groupName: groups.get(link.groupId) ?? null,
                canUnlink: canWritePlayers,
              }
            : undefined,
        };
      })
      .map((item) => ({
        ...item,
        ...(!playerDetails
          ? {
              names: [],
              tribeId: null,
              tribeName: null,
              mapProfiles: undefined,
              addresses: [],
              devices: [],
              note: '',
            }
          : {}),
        ...(!commerce
          ? {
              balance: null,
              balanceVersion: undefined,
              balanceUpdatedAt: null,
              vip: [],
              vipUpdatedAt: null,
              permissionGroups: undefined,
            }
          : {}),
        ...(commerce && shopMode === 'independent' ? independentEconomy(wallets.get(item.id)) : {}),
        ...(commerce && shopMode === 'arkshop' ? scopedArkShopBalance(item, arkShopWallet) : {}),
        onlineMaps: presence
          .filter((sample) => sample.players.some((p) => p.steamId === item.steamId))
          .map((sample) => sample.instanceId),
      }))
      .filter(
        (item) =>
          (!needle ||
            [
              item.name,
              item.steamId,
              item.note,
              item.tribeName ?? '',
              item.qqBinding?.nickname ?? '',
              ...item.names,
              ...item.addresses.map((address) => address.address),
              ...item.devices.map((device) => device.id),
            ].some((value) => value.toLowerCase().includes(needle))) &&
          (filter !== 'online' || item.onlineMaps.length) &&
          (filter !== 'banned' ||
            bans.some((ban) => ban.steamId === item.steamId && activeBan(ban))) &&
          (filter !== 'vip' ||
            item.vip.some((vip) => !vip.expiresAt || Date.parse(vip.expiresAt) > Date.now())),
      )
      .sort(
        (a, b) =>
          b.onlineMaps.length - a.onlineMaps.length || b.lastSeenAt.localeCompare(a.lastSeenAt),
      );
    const size = 25;
    const current = Math.max(1, Math.min(page, Math.ceil(all.length / size) || 1));
    const players = all.slice((current - 1) * size, current * size);
    const playerIds = new Set(players.map(({ steamId }) => steamId));
    const grants =
      canGrantDino || canGrantMaterials
        ? await this.db.listBy('dino-grants', 'scopeId', selected)
        : [];
    const latestDinos = new Map<string, ReturnType<typeof dinoGrantView>>();
    const latestMaterials = new Map<string, ReturnType<typeof materialGrantView>>();
    for (const grant of grants) {
      if (!playerIds.has(grant.steamId) || isGrantInspection(grant)) continue;
      if (grant.kind === 'materials') {
        const current = latestMaterials.get(grant.steamId);
        if (canGrantMaterials && (!current || current.createdAt < grant.createdAt))
          latestMaterials.set(grant.steamId, materialGrantView(grant));
      } else {
        const current = latestDinos.get(grant.steamId);
        if (canGrantDino && (!current || current.createdAt < grant.createdAt))
          latestDinos.set(grant.steamId, dinoGrantView(grant));
      }
    }
    return {
      scopes,
      players,
      ...(canGrantDino ? { dinoGrants: [...latestDinos.values()] } : {}),
      ...(canGrantMaterials ? { materialGrants: [...latestMaterials.values()] } : {}),
      ...(canGrantDino || canGrantMaterials
        ? {
            dinoGrantPluginInstalled: instances.some(
              (instance) =>
                scope?.instanceIds.includes(instance.id) &&
                instance.plugins?.installed.includes(DINO_GRANT_PLUGIN),
            ),
          }
        : {}),
      page: current,
      total: all.length,
      bans,
      tasks: (playerView
        ? commerce
          ? await this.db.playerTasks(selected, [...playerIds])
          : []
        : target
          ? await this.db.listBy('management-tasks', 'scopeId', selected)
          : []
      )
        .filter(
          (item) =>
            target &&
            item.kind !== 'wallet-notify' &&
            (shopMode === 'arkshop' ||
              !['wallet-bind', 'shop-publish', 'shop-read'].includes(item.kind)) &&
            (allowed(managementPermission[item.kind], target) ||
              (playerDetails && ['ban', 'unban'].includes(item.kind)) ||
              (commerce && ledgerKinds.some((kind) => kind === item.kind)) ||
              (shopRead && ['shop-read', 'shop-publish', 'wallet-bind'].includes(item.kind))),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 100)
        .map((task) => ({
          ...task,
          payload: Object.fromEntries(
            Object.entries(task.payload).filter(([key]) => key !== 'config'),
          ),
        })),
      ledger:
        !playerView && commerce ? (await this.ledger(selected, 1, '', '', nowIso())).entries : [],
      ...(!playerView && shopMode === 'platform' && target && allowed('commerce.write', target)
        ? {
            platformReview: (await this.db.inStates('ledger', ['pending', 'uncertain']))
              .filter(
                (row) =>
                  row.scopeId === selected &&
                  ['platform-buy', 'platform-sell', 'platform-kit'].includes(row.kind) &&
                  (row.status === 'uncertain' || Date.now() - Date.parse(row.createdAt) >= 120000),
              )
              .slice(0, 100),
          }
        : {}),
      shop: !playerView && shopRead ? shop : null,
      shopMode,
      platformPublication: shopMode === 'platform' ? mode?.publicationId : undefined,
      arkShopWallet,
      independentCatalog:
        !playerView && shopRead && shopMode === 'independent'
          ? await this.db.get('independent-catalogs', selected)
          : null,
      links: playerView
        ? []
        : shopMode === 'platform'
          ? links
              .filter(
                (link) => link.platformPublication === mode?.publicationId && !!mode?.publicationId,
              )
              .map((link) => ({ ...link, config: {} }))
          : links.filter((link) => !link.platformPublication),
      settings,
      rollouts: (!playerView && canReadRollout ? await this.db.list('branch-rollouts') : [])
        .filter(
          (item) =>
            scope?.instanceIds.some((id) => item.instanceIds.includes(id)) &&
            item.instanceIds.every((id) => {
              const instance = instances.find((map) => map.id === id);
              return (
                !!instance &&
                (allowed('branches.read', gameTarget(instance)) ||
                  allowed('branches.retry', gameTarget(instance)))
              );
            }),
        )
        .slice(0, 20),
    };
  }
  async ledger(scopeId: string, page: number, steamId: string, source: string, before: string) {
    const instance = (await this.scope(scopeId))[0];
    const wallet = !instance ? await this.db.get('arkshop-wallets', scopeId) : null;
    const target = instance
      ? gameTarget(instance)
      : wallet
        ? groupWalletTarget(wallet)
        : scopeId.startsWith('cluster:')
          ? { kind: 'cluster' as const, clusterId: scopeId.slice(8) }
          : undefined;
    if (!target) throw new BusinessError('SCOPE_NOT_FOUND', '此互通组的账本不可用。', 404);
    if (!allowed('commerce.write', target))
      await requireGameAccess(this.db, 'commerce.read', scopeId);
    return this.db.ledgerPage(
      scopeId,
      page,
      steamId,
      source,
      before,
      workspaceContext.getStore()?.workspace?.role === 'owner' ? undefined : ledgerKinds,
    );
  }
  async player(input: { scopeId: string; steamId: string; name: string; note: string }) {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'players.write', input.scopeId, connection);
      await this.scope(input.scopeId, connection);
      const player =
        (await this.db.get(
          'managed-players',
          playerKey(input.scopeId, input.steamId),
          connection,
        )) ?? emptyPlayer(input.scopeId, input.steamId, input.name || input.steamId);
      await this.db.put(
        'managed-players',
        { ...player, note: input.note, name: input.name || player.name },
        connection,
      );
      await this.control.audit('编辑用户', input.steamId, input.scopeId, connection);
      return { saved: true };
    });
  }
  async settings(scopeId: string, vipGroups: string[]) {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'commerce.write', scopeId, connection);
      await this.scope(scopeId, connection);
      if (vipGroups.some((group) => /admin|default|everyone|\*/i.test(group)))
        throw new BusinessError('VIP_GROUP_FORBIDDEN', 'VIP 不得使用管理员或默认权限组。');
      await this.db.put(
        'management-settings',
        { id: scopeId, vipGroups: [...new Set(vipGroups)] },
        connection,
      );
      await this.control.audit('修改 VIP 组', scopeId, vipGroups.join(', '), connection);
      return { saved: true };
    });
  }
  async saveShop(
    scopeId: string,
    revision: number,
    config: Record<string, Json>,
    uiKey?: ArkShopUiKey,
  ) {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'shop.write', scopeId, connection);
      await this.scope(scopeId, connection);
      if ((await this.independent.mode(scopeId, connection)) === 'independent')
        throw new BusinessError('SHOP_MODE', '此互通组使用独立商店。', 409);
      const safe = publicShopConfig(config);
      const errors = validateShopConfig(safe);
      if (errors.length) throw new BusinessError('SHOP_INVALID', errors.join('\n'));
      const previous = await this.db.get('shop-drafts', scopeId, connection);
      if ((previous?.revision ?? 0) !== revision)
        throw new BusinessError('REVISION_CONFLICT', '商店已被其他页面修改，请刷新后重试。');
      const draft = {
        id: scopeId,
        scopeId,
        revision: revision + 1,
        config: safe,
        uiKey: uiKey ?? previous?.uiKey,
        updatedAt: nowIso(),
        publishedRevision: previous?.publishedRevision ?? null,
      };
      await this.db.put('shop-drafts', draft, connection);
      await this.control.audit('保存商店草稿', scopeId, `版本 ${draft.revision}`, connection);
      return draft;
    });
  }
  async enqueue(input: ManagementAction, transaction?: Connection) {
    const queue = async (connection: Connection) => {
      if (workspaceContext.getStore()?.actor)
        await requireGameAccess(
          this.db,
          managementPermission[input.kind],
          input.scopeId,
          connection,
        );
      const fingerprint = digest(JSON.stringify(input));
      const request = await this.db.get('management-requests', input.idempotencyKey, connection);
      if (request) {
        if (request.fingerprint !== fingerprint)
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '此请求编号已经用于其他操作。');
        return Promise.all(
          request.taskIds.map((id) => this.db.get('management-tasks', id, connection)),
        );
      }
      const instances = await this.scope(input.scopeId, connection);
      if (input.preflightRevision !== undefined) {
        const draft = await this.db.get('shop-drafts', input.scopeId, connection);
        if ((draft?.revision ?? 0) !== input.preflightRevision)
          throw new BusinessError('REVISION_CONFLICT', '商店草稿已变化，请刷新后重新预检。', 409);
      }
      const shopMode = await this.independent.mode(input.scopeId, connection);
      const settings =
        shopMode === 'independent' || input.kind.startsWith('vip-')
          ? await this.db.get('management-settings', input.scopeId, connection)
          : null;
      const independentMode = shopMode === 'independent';
      const multiplier = input.shopRewardMultiplier;
      if (multiplier !== undefined && independentMode)
        throw new BusinessError(
          'QQ_CHECK_IN_SHOP_REQUIRED',
          '当前使用独立商店，请让服主为打卡设置固定金币。',
          409,
        );
      if (independentMode && ['shop-read', 'shop-publish', 'wallet-bind'].includes(input.kind))
        throw new BusinessError('SHOP_MODE', '此互通组使用独立商店。', 409);
      let player = input.steamId
        ? await this.db.get('managed-players', playerKey(input.scopeId, input.steamId), connection)
        : null;
      if (!['shop-read', 'shop-publish', 'wallet-bind'].includes(input.kind) && !player)
        throw new BusinessError('PLAYER_REQUIRED', '请先添加或同步这名玩家。');
      const activity =
        input.kind === 'coins' && input.coinActivity
          ? coinActivitySchema.parse(input.coinActivity)
          : undefined;
      if (activity && 'target' in activity) {
        if (activity.target === input.steamId)
          throw new BusinessError('COIN_TARGET_INVALID', '请选择其他玩家。', 409);
        if (
          !(await this.db.get(
            'managed-players',
            playerKey(input.scopeId, activity.target),
            connection,
          ))
        )
          throw new BusinessError('COIN_TARGET_INVALID', '目标玩家尚未同步到此互通组。', 409);
      }
      if (independentMode && ledgerKinds.some((kind) => kind === input.kind)) {
        if (!instances.length)
          throw new BusinessError('SCOPE_NOT_FOUND', '请为独立商店添加一张地图。', 409);
        const task = await this.independent.playerAction(
          { ...input, coinActivity: activity },
          instances[0]!,
          settings,
          connection,
        );
        await this.db.put(
          'management-requests',
          { id: input.idempotencyKey, fingerprint, taskIds: [task.id] },
          connection,
        );
        await this.control.audit(
          '独立商店用户操作',
          input.steamId!,
          `${input.kind} · ${input.reason}`,
          connection,
        );
        return [task];
      }
      if (shopMode === 'platform' && ['shop-read', 'shop-publish'].includes(input.kind))
        throw new BusinessError('SHOP_MODE', '平台商店按互通组发布，请刷新管理页面。', 409);
      if (shopMode === 'platform' && input.kind === 'wallet-bind')
        throw new BusinessError('SHOP_MODE', '平台商店使用后台玩家表。', 409);
      const tasks =
        shopMode === 'platform' && input.kind === 'coins'
          ? []
          : await this.db.listBy('management-tasks', 'scopeId', input.scopeId, connection);
      const logout = input.kind === 'logout';
      if (
        logout &&
        tasks.some(
          (task) =>
            task.kind === 'logout' &&
            task.steamId === input.steamId &&
            activeManagement(task) &&
            !logoutExpired(task),
        )
      )
        throw new BusinessError('PLAYER_LOGOUT_PENDING', '下线请求已提交，请稍候再进服。', 409);
      if (
        !logout &&
        !activity &&
        input.kind !== 'sync' &&
        tasks.some(
          (task) =>
            task.kind !== 'logout' &&
            task.kind !== 'wallet-notify' &&
            (activeManagement(task) || task.status === 'uncertain') &&
            ((input.steamId && taskPlayers(task).includes(input.steamId)) ||
              (input.kind === 'shop-publish' && task.kind !== 'shop-read')),
        )
      )
        throw new BusinessError(
          'MANAGEMENT_BUSY',
          '此玩家或商店有待处理任务，请等待完成或核实未知结果。',
        );
      const payload: Record<string, Json> = { reason: input.reason };
      if (shopMode === 'platform') payload.platform = true;
      if (input.preflightRevision !== undefined)
        payload.preflightRevision = input.preflightRevision;
      const savedBinding =
        shopMode === 'arkshop' && (input.kind === 'coins' || input.kind === 'sync')
          ? await this.db.get('arkshop-wallets', input.scopeId, connection)
          : null;
      const existingBinding =
        shopMode === 'arkshop' && savedBinding?.groupWallet ? savedBinding : null;
      const databaseTask = !!existingBinding;
      if (input.kind === 'coins' && shopMode !== 'platform' && !existingBinding) {
        const queued = tasks.some((task) => task.kind === 'wallet-bind' && activeManagement(task));
        throw new BusinessError(
          'ARKSHOP_WALLET_SETUP',
          queued
            ? '正在保存互通组的 ArkShop 账本连接，请稍后重试。'
            : '暂未取得互通组的 ArkShop 账本连接。请更新并连接主机助手，在商店管理查看连接状态。',
          409,
        );
      }
      if (existingBinding) {
        payload.groupWallet = true;
        payload.walletSignature = existingBinding.signature;
      }
      if (input.kind === 'coins') {
        if (input.instanceId && !instances.some(({ id }) => id === input.instanceId))
          throw new BusinessError('INSTANCE_FORBIDDEN', '指令来源地图不属于此互通组。', 403);
        if (activity) {
          payload.coinActivity = activity;
          if (input.coinClaimId) payload.coinClaimId = input.coinClaimId;
        } else if (multiplier !== undefined) {
          if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier > 1000000)
            throw new BusinessError('AMOUNT_INVALID', '打卡金币倍率无效。');
          payload.shopRewardMultiplier = multiplier;
          const draft = await this.db.get('shop-drafts', input.scopeId, connection);
          if (draft?.publishedRevision) {
            const publicationId =
              shopMode === 'platform'
                ? (await this.db.get('shop-modes', input.scopeId, connection))?.publicationId
                : undefined;
            const published = publicationId
              ? await this.db.get('shop-history', publicationId, connection)
              : draft.revision === draft.publishedRevision
                ? draft
                : (await this.db.listBy('shop-history', 'scopeId', input.scopeId, connection)).find(
                    (revision) => revision.revision === draft.publishedRevision,
                  );
            const general = published?.config.General as Record<string, Json> | undefined;
            if (general?.TimedPointsReward !== undefined)
              payload.timedPointsReward = general.TimedPointsReward;
          }
        } else {
          const amount = coinAdjustmentAmountSchema.safeParse(input.amount);
          if (!amount.success)
            throw new BusinessError('AMOUNT_INVALID', '金币变动必须是非零整数，单次最多一亿。');
          payload.amount = amount.data;
        }
        if (input.replyInGame && input.instanceId) payload.replyInstanceId = input.instanceId;
      }

      if (shopMode === 'platform' && input.kind === 'coins' && player) {
        let amount = input.amount;
        if (multiplier !== undefined) {
          if (!payload.timedPointsReward)
            throw new BusinessError('SHOP_REWARD_REQUIRED', '请先发布含在线奖励的商店配置。', 409);
          const groups =
            player.permissionGroups ??
            player.vip.filter((v) => !v.expiresAt || v.expiresAt > nowIso()).map((v) => v.group);
          const reward = arkShopTimedPoints(
            { General: { TimedPointsReward: payload.timedPointsReward } },
            groups,
          );
          amount = Math.min(maxCoinChange, Math.floor(reward * multiplier));
          if (!amount)
            throw new BusinessError('SHOP_REWARD_REQUIRED', '当前权限组的打卡奖励为零。', 409);
        }
        const { kits: _kits, ...result } = await applyChange(
          connection,
          this.db.workspaceId,
          input.scopeId,
          player.steamId,
          activity ?? { kind: 'adjust', amount: amount! },
        );
        void _kits;
        const map =
          instances.find((m) => m.id === (input.instanceId ?? player?.lastMapId)) ?? instances[0];
        const at = nowIso();
        const task: ManagementTask = {
          id: randomUUID(),
          idempotencyKey: input.idempotencyKey,
          scopeId: input.scopeId,
          steamId: player.steamId,
          instanceId: map?.id ?? '',
          hostId: map?.hostId ?? '',
          kind: 'coins',
          status: 'succeeded',
          result: { ...result },
          payload: { ...payload, platform: true },
          createdAt: at,
          completedAt: at,
          leaseUntil: null,
          error: null,
          progress: '平台金币已结算',
        };
        await this.db.put('management-tasks', task, connection);
        await this.db.put(
          'management-requests',
          { id: input.idempotencyKey, fingerprint, taskIds: [task.id] },
          connection,
        );
        await this.db.put(
          'ledger',
          {
            id: task.id,
            operationId: task.id,
            scopeId: task.scopeId,
            steamId: task.steamId,
            instanceId: task.instanceId,
            source: workspaceContext.getStore()?.actor ? 'admin' : 'game',
            kind: 'coins',
            createdAt: at,
            status: 'succeeded',
            detail: {
              ...task.payload,
              result: task.result,
              actorId: workspaceContext.getStore()?.actor?.id ?? null,
            },
          },
          connection,
        );
        await this.queueWalletNotices(task, connection);
        await this.control.audit(
          '平台金币结算',
          task.steamId!,
          input.reason + ' · ' + result.amount,
          connection,
        );
        return [task];
      }
      if (input.kind.startsWith('vip-')) {
        const links = await Promise.all(
          instances.map((instance) => this.db.get('economy-links', instance.id, connection)),
        );
        const field = 'permissionsDatabase';
        const signatures = new Set(links.map((link) => link?.[field]).filter(Boolean));
        const otherMaps = (await this.db.list('instances', connection)).filter(
          (instance) => playerScope(instance) !== input.scopeId,
        );
        if (
          (await this.db.list('economy-links', connection)).some(
            (link) => otherMaps.some((map) => map.id === link.id) && signatures.has(link[field]),
          )
        )
          throw new BusinessError(
            'DATABASE_SCOPE_CONFLICT',
            '另一个互通组也使用了同一插件数据库；请为不同服分配独立数据库后重新读取配置。',
          );
        if (
          instances.length > 1 &&
          (links.some(
            (link) => !link?.[field] || Date.now() - Date.parse(link.checkedAt) > 86400000,
          ) ||
            new Set(links.map((link) => link?.[field])).size !== 1)
        )
          throw new BusinessError(
            'SHARED_DATABASE_REQUIRED',
            '请先读取组内每张地图的插件配置，确认它们使用同一 MySQL 数据库；多地图不能各用独立 SQLite。',
          );
        const shop = await this.db.get('shop-drafts', input.scopeId, connection);
        const groups = arkShopVipGroups(shop?.config, links, settings?.vipGroups ?? ['VIP']);
        const previouslyGranted =
          input.kind === 'vip-revoke' && player?.vip.some((vip) => vip.group === input.group);
        if (
          !input.group ||
          !isAssignableVipGroup(input.group) ||
          (!groups.includes(input.group) && !previouslyGranted)
        )
          throw new BusinessError('VIP_GROUP_INVALID', '请选择此商店可用的 VIP 权限组。');
        payload.group = input.group;
        if (input.kind === 'vip-grant') {
          const existing = player?.vip.find((vip) => vip.group === input.group);
          if (existing && !existing.expiresAt)
            throw new BusinessError('PERMANENT_VIP', '此玩家已有永久 VIP，请先核实或撤销。');
          const hours = Math.max(1, input.hours ?? 24);
          const base = Math.max(Date.now(), Date.parse(existing?.expiresAt ?? '') || 0);
          // Permissions extends an existing timed group by the supplied duration.
          payload.hours = hours;
          payload.expiresAt = new Date(base + hours * 3600000).toISOString();
        }
      }
      let targets = instances.filter(
        (instance) => !input.instanceId || instance.id === input.instanceId,
      );
      if (!databaseTask && (logout || ledgerKinds.some((kind) => kind === input.kind))) {
        const running = targets.filter((instance) => instance.status === 'running');
        const presence =
          running.length > 1 && input.steamId
            ? await this.db.list('player-presence', connection)
            : [];
        const preferred = preferredPlayerMap(
          running,
          presence,
          input.steamId,
          Date.now(),
          player?.lastMapId,
        );
        targets = preferred ? [preferred] : [];
      }
      if (!databaseTask && !targets.length)
        throw new BusinessError(
          'RUNNING_REQUIRED',
          '请选择组内运行中的地图；插件操作需要 RCON 就绪。',
        );
      if (input.kind === 'ban') {
        if (
          (await this.db.list('player-bans', connection)).some(
            (ban) =>
              ban.scopeId === input.scopeId && ban.steamId === input.steamId && activeBan(ban),
          )
        )
          throw new BusinessError('ALREADY_BANNED', '此玩家已有生效中的封禁，请先处理原记录。');
        const ips = input.ips ?? [];
        const devices = input.devices ?? [];
        const networks = await this.db.list('connection-networks', connection);
        const protectedIps = new Set(
          networks.length ? [CONNECT_CONTROLLER_IP, CONNECT_GAME_IP] : [],
        );
        if (
          ips.some(
            (ip) =>
              !banAddressAllowed(ip) ||
              protectedIps.has(ip) ||
              !player?.addresses.some(
                (address) => address.address === ip && address.source === 'game',
              ),
          )
        )
          throw new BusinessError(
            'IP_UNVERIFIED',
            'IP 必须是游戏实测地址，不能封禁回环、转发网关或未验证地址。',
          );
        const shared = (await this.db.list('managed-players', connection)).some(
          (other) =>
            other.scopeId === input.scopeId &&
            other.steamId !== input.steamId &&
            other.addresses.some((address) => ips.includes(address.address)),
        );
        if (shared && !input.allowSharedIp)
          throw new BusinessError(
            'SHARED_IP',
            '此 IP 也被其他玩家使用；请确认共享 IP 封禁后重试。',
          );
        if (devices.some((id) => !player?.devices.some((device) => device.id === id)))
          throw new BusinessError('DEVICE_UNVERIFIED', '只能封禁该玩家已经报告的客户端设备。');
        const ban = {
          id: randomUUID(),
          scopeId: input.scopeId,
          steamId: input.steamId!,
          targets: { steam: true, ips, devices },
          reason: input.reason,
          expiresAt: input.expiresAt ?? null,
          revokedAt: null,
          createdAt: nowIso(),
        };
        await this.db.put('player-bans', ban, connection);
        payload.banId = ban.id;
        payload.ips = ips;
        payload.devices = devices;
      }
      if (input.kind === 'unban') {
        const ban = await this.db.get('player-bans', input.banId ?? '', connection);
        if (!ban || ban.scopeId !== input.scopeId || ban.steamId !== input.steamId)
          throw new BusinessError('BAN_NOT_FOUND', '封禁记录不存在。');
        await this.db.put('player-bans', { ...ban, revokedAt: nowIso() }, connection);
        payload.banId = ban.id;
        payload.ips = ban.targets.ips;
        payload.devices = ban.targets.devices;
      }
      let reviewed: Map<string, EconomyLink> | undefined;
      let uiKey: ArkShopUiKey | undefined;
      if (input.kind === 'shop-publish') {
        const draft = await this.db.get('shop-drafts', input.scopeId, connection);
        if (!draft || draft.revision !== input.revision)
          throw new BusinessError('REVISION_CONFLICT', '请先保存并核对当前商店草稿。');
        if (validateShopConfig(draft.config).length)
          throw new BusinessError('SHOP_INVALID', '商店配置无效。');
        if (input.preflightId) {
          const check = await this.readShopPreview(
            input.scopeId,
            instances,
            input.preflightId,
            connection,
          );
          if (!check.view.ready || targets.length !== instances.length)
            throw new BusinessError(
              'SHOP_PREFLIGHT_CHANGED',
              '发布预检已失效，请重新预检后确认发布。',
              409,
            );
          reviewed = check.links;
          payload.preflightId = input.preflightId;
        }
        payload.config = draft.config;
        payload.revision = draft.revision;
        uiKey = draft.uiKey;
        await this.db.put(
          'shop-history',
          { ...draft, id: input.idempotencyKey, operationId: input.idempotencyKey },
          connection,
        );
      }
      const created: ManagementTask[] = [];
      for (const instance of existingBinding ? [null] : targets) {
        const hostId = existingBinding?.hostId ?? instance!.hostId;
        const host = await this.db.get('hosts', hostId, connection);
        if (databaseTask) {
          if (!isHostOnline(host))
            throw new BusinessError(
              'ARKSHOP_WALLET_HOST_OFFLINE',
              '金币账本所在主机的主机助手离线。',
              409,
            );
          if (!host?.features?.includes(ARKSHOP_GROUP_WALLET_FEATURE))
            throw new BusinessError('AGENT_UPDATE_REQUIRED', '请更新账本所在主机的主机助手。', 409);
        }
        if (logout && !isHostOnline(host))
          throw new BusinessError(
            'PLAYER_LOGOUT_HOST_OFFLINE',
            '目标游戏主机离线，暂时无法下线。',
            409,
          );
        if (logout && !host?.features?.includes(QQ_PLAYER_LOGOUT_FEATURE))
          throw new BusinessError(
            'AGENT_UPDATE_REQUIRED',
            '请让服主更新主机助手，再使用下线指令。',
            409,
          );
        if (
          !databaseTask &&
          multiplier !== undefined &&
          !host?.features?.includes(QQ_SHOP_CHECK_IN_FEATURE)
        )
          throw new BusinessError(
            'AGENT_UPDATE_REQUIRED',
            '请更新并重启游戏主机的主机助手后再打卡。',
            409,
          );
        if (
          !databaseTask &&
          activity &&
          (!isHostOnline(host) || !host?.features?.includes(coinActivityFeature(activity)))
        )
          throw new BusinessError(
            'AGENT_UPDATE_REQUIRED',
            '请更新并启动游戏主机助手，再使用金币活动。',
            409,
          );
        const capable = host?.features?.includes('management-v1');
        if (!capable && input.preflightRevision === undefined)
          throw new BusinessError(
            'AGENT_UPDATE_REQUIRED',
            '请更新并重启游戏电脑的主机助手，再使用用户与商店管理。',
          );
        const link = reviewed
          ? reviewed.get(instance!.id)
          : input.kind === 'shop-publish'
            ? await this.db.get('economy-links', instance!.id, connection)
            : undefined;
        const expectedHash = link?.shopHash;
        if (input.kind === 'shop-publish' && !expectedHash)
          throw new BusinessError(
            'SHOP_READ_REQUIRED',
            `请先读取「${instance!.name}」现有商店配置，再发布。`,
          );
        if (uiKey && (!link?.shopUi || link.shopUi.error))
          throw new BusinessError(
            'SHOP_UI_READ_REQUIRED',
            `「${instance!.name}」${link?.shopUi?.error ?? '请更新主机助手并重新预检热键。'}`,
          );
        const hotkey: Record<string, Json> =
          uiKey && link?.shopUi?.installed ? { uiKey, expectedUiHash: link.shopUi.hash } : {};
        const preflightError =
          input.preflightRevision === undefined
            ? null
            : !isHostOnline(host)
              ? '主机离线，请连接后重新预检。'
              : !capable
                ? '请更新并重启主机助手后重新预检。'
                : null;
        const task: ManagementTask = {
          id: randomUUID(),
          scopeId: input.scopeId,
          hostId,
          instanceId: instance?.id ?? '',
          steamId: input.steamId ?? null,
          kind: input.kind,
          payload: {
            ...payload,
            ...(expectedHash ? { expectedHash } : {}),
            ...hotkey,
            ...(logout ? { serverStartedAt: instance!.startedAt } : {}),
          },
          status: preflightError ? 'failed' : 'queued',
          idempotencyKey: input.idempotencyKey,
          progress: preflightError
            ? '预检失败'
            : input.preflightRevision !== undefined
              ? '等待主机助手读取配置'
              : databaseTask
                ? '等待主机助手访问 ArkShop 账本'
                : '等待主机助手；RCON 操作等待地图就绪',
          result: null,
          error: preflightError,
          leaseUntil: null,
          createdAt: nowIso(),
          completedAt: preflightError ? nowIso() : null,
        };
        await this.db.put('management-tasks', task, connection);
        await this.db.put(
          'ledger',
          {
            id: task.id,
            scopeId: input.scopeId,
            steamId: task.steamId,
            instanceId: task.instanceId,
            kind: task.kind,
            source: activity ? 'game' : 'admin',
            operationId: task.id,
            createdAt: task.createdAt,
            detail: Object.fromEntries(
              Object.entries(task.payload).filter(([key]) => key !== 'config'),
            ),
            status: preflightError ? 'failed' : 'pending',
          },
          connection,
        );
        created.push(task);
      }
      await this.db.put(
        'management-requests',
        { id: input.idempotencyKey, fingerprint, taskIds: created.map((item) => item.id) },
        connection,
      );
      await this.control.audit(
        '用户与商店操作',
        input.steamId || input.scopeId,
        `${input.kind} · ${input.reason}`,
        connection,
      );
      player = null;
      return created;
    };
    return transaction ? queue(transaction) : this.db.transaction(queue);
  }
  async bindWallet(scopeId: string) {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'shop.write', scopeId, connection);
      const maps = await this.scope(scopeId, connection);
      if ((await this.independent.mode(scopeId, connection)) !== 'arkshop')
        throw new BusinessError('SHOP_MODE', '此互通组使用独立商店。', 409);
      const binding = await this.db.get('arkshop-wallets', scopeId, connection);
      if (binding?.groupWallet) return { saved: true };
      const hosts = new Map(
        (await this.db.list('hosts', connection)).map((host) => [host.id, host]),
      );
      const task = await queueGroupWallet(this.db, scopeId, maps, hosts, binding, connection, true);
      if (!task)
        throw new BusinessError(
          'ARKSHOP_WALLET_SETUP',
          '请确认已有 ArkShop 配置、主机助手在线且已更新，并处理未结束的金币任务。',
          409,
        );
      return { saved: false };
    });
  }

  async initializeGroupWallets() {
    await this.db.transaction(async (connection) => {
      const instances = await this.db.list('instances', connection);
      const modes = new Map(
        (await this.db.list('shop-modes', connection)).map((item) => [item.id, item.mode]),
      );
      const bindings = new Map(
        (await this.db.list('arkshop-wallets', connection)).map((item) => [item.id, item]),
      );
      const hosts = new Map(
        (await this.db.list('hosts', connection)).map((host) => [host.id, host]),
      );
      const scopes = new Set([...instances.map(playerScope), ...bindings.keys()]);
      for (const scopeId of scopes) {
        const binding = bindings.get(scopeId);
        if ((modes.get(scopeId) ?? 'arkshop') !== 'arkshop') continue;
        await queueGroupWallet(this.db, scopeId, instances, hosts, binding ?? null, connection);
      }
    });
  }

  async publishPlatform(
    scopeId: string,
    revision: number,
    reason?: string,
  ): Promise<ShopPublishPreview> {
    return this.db.transaction(async (c) => {
      await requireGameAccess(this.db, 'shop.write', scopeId, c);
      const mode = await this.db.get('shop-modes', scopeId, c);
      if (mode?.mode !== 'platform')
        throw new BusinessError('SHOP_MODE', '请先切换到平台账本。', 409);
      const draft = await this.db.get('shop-drafts', scopeId, c);
      if (!draft || draft.revision !== revision)
        throw new BusinessError('REVISION_CONFLICT', '草稿已变化，请刷新后重新预检。', 409);
      const current = mode.publicationId
        ? await this.db.get('shop-history', mode.publicationId, c)
        : null;
      if (mode.publicationId && current?.scopeId !== scopeId)
        throw new BusinessError('SHOP_HISTORY', '找不到此互通组的已发布配置。', 409);
      if (reason && current?.revision !== revision) {
        const id = randomUUID();
        const published = { ...draft, publishedRevision: revision };
        await this.db.put('shop-history', { ...published, id, operationId: id }, c);
        await this.db.put('shop-modes', { ...mode, publicationId: id }, c);
        await this.db.put('shop-drafts', published, c);
        await this.control.audit('发布平台商店', scopeId, '版本 ' + revision + ' · ' + reason, c);
      }
      return {
        current: true,
        pending: false,
        ready: true,
        maps: [
          {
            id: scopeId,
            name: scopeId.startsWith('cluster:') ? scopeId.slice(8) : '独立地图',
            progress: '',
            error: null,
            changes: shopChanges(
              current?.config ?? { General: {}, ShopItems: {}, Kits: {}, SellItems: {} },
              draft.config,
            ),
            hotkey: draft.uiKey
              ? { current: current?.uiKey ?? null, target: draft.uiKey, skipped: false }
              : undefined,
          },
        ],
      };
    });
  }

  async platformCatalog(
    hostId: string,
    mapId: string,
    id: string,
    status?: { permissionsDatabase: string | null; error?: string },
  ) {
    return this.db.transaction(async (c) => {
      const map = await this.db.get('instances', mapId, c);
      if (!map || map.hostId !== hostId)
        throw new BusinessError('MAP_NOT_FOUND', '未找到此主机的地图。', 404);
      const scope = playerScope(map);
      const mode = await this.db.get('shop-modes', scope, c);
      if (mode?.mode !== 'platform' || mode.publicationId !== id)
        throw new BusinessError('SHOP_VERSION', '互通组或商店版本已变更。', 409);
      if (status) {
        await this.db.put(
          'economy-links',
          {
            id: mapId,
            platformPublication: id,
            shopHash: id,
            checkedAt: nowIso(),
            shopDatabase: null,
            permissionsDatabase: status.permissionsDatabase,
            config: {},
            syncError: status.error,
          },
          c,
        );
        return { saved: true };
      }
      const published = await this.db.get('shop-history', id, c);
      if (published?.scopeId !== scope)
        throw new BusinessError('SHOP_HISTORY', '找不到此互通组的已发布配置。', 409);
      return {
        id,
        scopeId: scope,
        config: publicShopConfig(published.config),
        uiKey: published.uiKey,
      };
    });
  }

  async shopPreview(scopeId: string, id: string): Promise<ShopPublishPreview> {
    await requireGameAccess(this.db, 'shop.write', scopeId);
    const instances = await this.scope(scopeId);
    return (await this.readShopPreview(scopeId, instances, id)).view;
  }
  private async readShopPreview(
    scopeId: string,
    instances: Instance[],
    id: string,
    connection?: Connection,
  ) {
    const [draft, tasks, mode] = await Promise.all([
      this.db.get('shop-drafts', scopeId, connection),
      this.db.listBy('management-tasks', 'idempotencyKey', id, connection),
      this.independent.mode(scopeId, connection),
    ]);
    const revision = tasks[0]?.payload.preflightRevision;
    if (
      typeof revision !== 'number' ||
      tasks.some(
        (task) =>
          task.scopeId !== scopeId ||
          task.kind !== 'shop-read' ||
          task.payload.preflightRevision !== revision,
      )
    )
      throw new BusinessError('SHOP_PREFLIGHT_NOT_FOUND', '未找到这次发布预检。', 404);
    const byInstance = new Map(tasks.map((task) => [task.instanceId, task]));
    const current =
      mode !== 'independent' &&
      revision === (draft?.revision ?? 0) &&
      tasks.length === instances.length &&
      instances.every((instance) => byInstance.has(instance.id));
    const links = new Map<string, EconomyLink>();
    let pending = false;
    const maps = await Promise.all(
      instances.map(async (instance) => {
        const task = byInstance.get(instance.id);
        const result = {
          id: instance.id,
          name: instance.name,
          progress: task?.progress ?? '等待预检',
          error: task?.error ?? null,
          changes: null as ShopSectionChange[] | null,
        };
        if (!current || !task || result.error) return result;
        const host = await this.db.get('hosts', instance.hostId, connection);
        if (!isHostOnline(host)) return { ...result, error: '主机离线，请连接后重新预检。' };
        if (!host?.features?.includes('management-v1'))
          return { ...result, error: '请更新并重启主机助手后重新预检。' };
        if (activeManagement(task)) {
          pending = true;
          return result;
        }
        if (task.status !== 'succeeded')
          return { ...result, error: '此次读取未完成，请重新预检。' };
        const hash = task.result?.shopHash;
        const link = await this.db.get('economy-links', instance.id, connection);
        if (typeof hash !== 'string' || !link || link.shopHash !== hash)
          return { ...result, error: '主机配置已有更新，请重新预检。' };
        let hotkey: ShopPublishPreview['maps'][number]['hotkey'];
        if (draft?.uiKey) {
          const shopUi = arkShopUiSnapshotSchema.safeParse(task.result?.shopUi).data;
          if (!shopUi) return { ...result, error: '请更新并重启主机助手后重新预检热键。' };
          if (!isDeepStrictEqual(shopUi, link.shopUi))
            return { ...result, error: 'ArkShopUI 配置已有更新，请重新预检。' };
          if (shopUi.error) return { ...result, error: shopUi.error };
          hotkey = { current: shopUi.key, target: draft.uiKey, skipped: !shopUi.installed };
        }
        links.set(instance.id, link);
        return { ...result, changes: draft ? shopChanges(link.config, draft.config) : [], hotkey };
      }),
    );
    const view: ShopPublishPreview = {
      current,
      pending,
      maps,
      ready: current && !!draft && links.size === instances.length,
    };
    return { view, links };
  }
  async poll(hostId: string, features: string[] = []): Promise<AgentManagementJob[]> {
    return this.db.transaction(async (connection) => {
      const host = await this.db.get('hosts', hostId, connection);
      if (!host || ['disconnected', 'disconnecting'].includes(host.status)) return [];
      const all = (await this.db.list('management-tasks', connection)).filter(
        (task) => task.hostId === hostId,
      );
      for (const task of all) {
        // The earlier bundle failed at module import, before opening the wallet.
        if (task.status === 'uncertain' && isLegacySqliteCoinLoadFailure(task, task.error)) {
          await this.finish(task, { status: 'failed', error: legacySqliteLoadError }, connection);
          task.status = 'failed';
          continue;
        }
        if (
          task.kind !== 'logout' ||
          !['queued', 'leased'].includes(task.status) ||
          !logoutExpired(task)
        )
          continue;
        await this.finish(task, { status: 'failed', error: '下线请求已过期。' }, connection);
        task.status = 'failed';
      }
      for (const task of all.filter(
        (task) =>
          ['leased', 'executing'].includes(task.status) &&
          task.leaseUntil &&
          task.leaseUntil < nowIso(),
      )) {
        if (task.status === 'leased') {
          task.status = 'queued';
          task.leaseUntil = null;
          await this.db.put('management-tasks', task, connection);
        } else
          await this.finish(
            task,
            ['shop-read', 'wallet-bind', 'wallet-notify'].includes(task.kind)
              ? { status: 'failed', error: '主机回执丢失，请重新提交操作。' }
              : { status: 'uncertain', error: '执行回执丢失，禁止自动重发；请核实游戏结果。' },
            connection,
          );
      }
      if (all.some((task) => ['leased', 'executing'].includes(task.status))) return [];
      const now = nowIso();
      const dinoMaps = new Set(
        (await this.db.inStates('dino-grants', ['executing'], connection))
          .filter((grant) => grant.hostId === hostId && grant.leaseUntil && grant.leaseUntil > now)
          .map(({ instanceId }) => instanceId),
      );
      let activeCoinTasks: ManagementTask[] | undefined;
      for (let task of all
        .filter((item) => item.status === 'queued')
        .sort(
          (a, b) =>
            Number(a.kind === 'wallet-notify') - Number(b.kind === 'wallet-notify') ||
            a.createdAt.localeCompare(b.createdAt),
        )) {
        const databaseTask = isArkShopDatabaseTask(task);
        if (isGroupWalletTask(task)) {
          if (!features.includes(ARKSHOP_GROUP_WALLET_FEATURE)) continue;
          if (task.kind !== 'wallet-bind') {
            const wallet = await this.db.get('arkshop-wallets', task.scopeId, connection);
            if (
              !wallet?.groupWallet ||
              wallet.hostId !== hostId ||
              wallet.signature !== task.payload.walletSignature
            ) {
              await this.finish(
                task,
                { status: 'failed', error: '互通组账本连接已变更，请重新提交。' },
                connection,
              );
              continue;
            }
          }
          const leased = {
            ...task,
            status: 'leased' as const,
            leaseUntil: new Date(Date.now() + 60000).toISOString(),
          };
          await this.db.put('management-tasks', leased, connection);
          return [{ ...leased, walletOnly: true }];
        }
        const notice = task.kind === 'wallet-notify';
        if (notice) {
          if (walletNoticeExpired(task)) {
            await this.finish(
              task,
              { status: 'failed', error: '金币到账通知已过期。' },
              connection,
            );
            continue;
          }
          if (typeof task.payload.retryAt === 'string' && task.payload.retryAt > now) continue;
          const binding = await this.db.get('arkshop-wallets', task.scopeId, connection);
          if (
            task.payload.platform
              ? (await this.independent.mode(task.scopeId, connection)) !== 'platform'
              : binding?.signature !== task.payload.walletSignature
          ) {
            await this.finish(task, { status: 'failed', error: '已更换金币账本。' }, connection);
            continue;
          }
          const target = await this.walletNoticeTarget(
            task.scopeId,
            task.steamId!,
            typeof task.payload.origin === 'string' ? task.payload.origin : undefined,
            connection,
          );
          if (!target) continue;
          if (target.id !== task.instanceId || target.hostId !== task.hostId) {
            task = { ...task, instanceId: target.id, hostId: target.hostId };
            await this.db.put('management-tasks', task, connection);
            if (target.hostId !== hostId) continue;
          }
        }
        if ((databaseTask || notice) && !features.includes(ARKSHOP_WALLET_FEATURE)) continue;
        const instance = await this.db.get('instances', task.instanceId, connection);
        if (!instance || instance.hostId !== hostId) {
          await this.finish(
            task,
            { status: 'failed', error: '地图已删除，任务未执行。' },
            connection,
          );
          continue;
        }
        if (playerScope(instance) !== task.scopeId) {
          await this.finish(
            task,
            { status: 'failed', error: '地图互通组已变更，任务未执行。' },
            connection,
          );
          continue;
        }
        if (task.kind === 'logout') {
          if (
            instance.startedAt !== task.payload.serverStartedAt ||
            instance.status !== 'running'
          ) {
            await this.finish(
              task,
              { status: 'failed', error: '地图已重启或停止，下线请求已结束。' },
              connection,
            );
            continue;
          }
          if (!features.includes(QQ_PLAYER_LOGOUT_FEATURE)) continue;
        }
        if (
          !databaseTask &&
          !['shop-read', 'shop-publish'].includes(task.kind) &&
          instance.status !== 'running'
        )
          continue;
        if (task.kind === 'coins') {
          const activity = coinActivitySchema.safeParse(task.payload.coinActivity).data;
          if (
            !databaseTask &&
            task.payload.coinActivity &&
            !host.features?.includes(coinActivityFeature(activity))
          )
            continue;
          activeCoinTasks ??= (
            await this.db.inStates('management-tasks', ['leased', 'executing'], connection)
          ).filter((entry) => entry.kind === 'coins' && entry.leaseUntil && entry.leaseUntil > now);
          const players = taskPlayers(task);
          if (
            activeCoinTasks.some(
              (entry) =>
                entry.scopeId === task.scopeId &&
                taskPlayers(entry).some((steamId) => steamId && players.includes(steamId)),
            )
          )
            continue;
        }
        if (
          !databaseTask &&
          task.payload.shopRewardMultiplier !== undefined &&
          !host.features?.includes(QQ_SHOP_CHECK_IN_FEATURE)
        )
          continue;
        let rconPassword = '';
        if (!databaseTask) {
          if (dinoMaps.has(instance.id)) continue;
          if (
            (await this.db.list('commands', connection)).some(
              (command) => command.instanceId === instance.id && activeCommand(command),
            )
          )
            continue;
          const credential = await this.db.get('instance-credentials', instance.id, connection);
          if (!credential) continue;
          rconPassword = decryptSecret(credential.rconPassword);
        }
        const leased = {
          ...task,
          status: 'leased' as const,
          leaseUntil: new Date(Date.now() + 60000).toISOString(),
        };
        await this.db.put('management-tasks', leased, connection);
        return [
          {
            ...leased,
            instance: { ...instance, rconPassword },
          },
        ];
      }
      return [];
    });
  }
  async acknowledge(
    hostId: string,
    id: string,
    input: {
      status: 'executing' | 'succeeded' | 'failed' | 'uncertain';
      result?: Record<string, Json> | null;
      error?: string | null;
      progress?: string;
    },
  ) {
    return this.db.transaction(async (connection) => {
      const task = await this.db.get('management-tasks', id, connection);
      if (!task || task.hostId !== hostId)
        throw new BusinessError('TASK_FORBIDDEN', '任务不属于此主机。', 403);
      if (task.kind === 'shop-publish' && task.payload.uiKey && input.status === 'succeeded') {
        const shopUi = arkShopUiSnapshotSchema.safeParse(input.result?.shopUi).data;
        if (!shopUi?.installed || shopUi.error || shopUi.key !== task.payload.uiKey)
          input = { ...input, status: 'uncertain', error: '主机回执未确认 ArkShopUI 热键已同步。' };
      }
      if (!['leased', 'executing'].includes(task.status)) {
        if (task.status === 'uncertain' && input.status !== 'executing')
          return this.finish(
            task,
            { ...input, status: input.status, result: { ...input.result, lateReceipt: true } },
            connection,
          );
        return task;
      }
      if (input.status === 'executing') {
        const next = {
          ...task,
          status: 'executing' as const,
          leaseUntil: new Date(Date.now() + 120000).toISOString(),
          progress: input.progress || '主机正在执行',
        };
        await this.db.put('management-tasks', next, connection);
        return next;
      }
      if (
        task.kind === 'wallet-notify' &&
        input.status === 'failed' &&
        input.result?.retry === true &&
        !walletNoticeExpired(task)
      ) {
        const payload: Record<string, Json> = {
          ...task.payload,
          retryAt: new Date(Date.now() + 5000).toISOString(),
        };
        if (input.result.textQueued === true) delete payload.text;
        const queued: ManagementTask = {
          ...task,
          payload,
          status: 'queued',
          leaseUntil: null,
          error: null,
        };
        await this.db.put('management-tasks', queued, connection);
        return queued;
      }
      return this.finish(task, { ...input, status: input.status }, connection);
    });
  }
  private async walletBindingError(
    task: ManagementTask,
    result: Record<string, Json> | null,
    connection: Connection,
  ) {
    const descriptor = arkShopWalletSchema.safeParse(result?.wallet).data;
    if (!descriptor) return '主机助手没有返回可验证的 ArkShop 玩家表。';
    const maps = (await this.db.list('instances', connection)).filter(
      (map) => playerScope(map) === task.scopeId,
    );
    const grouped = isGroupWalletTask(task);
    const current = await this.db.get('arkshop-wallets', task.scopeId, connection);
    if (current && current.signature !== descriptor.signature)
      return '新读取的连接与互通组正在使用的账本不同。';
    if (!grouped && !maps.some((map) => map.id === task.instanceId && map.hostId === task.hostId))
      return '旧版账本验证任务已失效，互通组将重新保存连接。';
    if (descriptor.engine === 'sqlite' && maps.some((map) => map.hostId !== task.hostId))
      return 'SQLite 账本支持同机共用，跨主机互通组请使用共享的 MySQL 玩家表。';
    if ((await this.independent.mode(task.scopeId, connection)) !== 'arkshop')
      return '此互通组已切换到独立商店。';
    const others = await this.db.list('arkshop-wallets', connection);
    if (
      others.some(
        (binding) => binding.id !== task.scopeId && binding.signature === descriptor.signature,
      )
    )
      return '另一互通组已绑定同一张 ArkShop 玩家表，请使用独立账本。';
    const binding: ArkShopWalletBinding = {
      ...descriptor,
      id: task.scopeId,
      ...(grouped
        ? {
            groupWallet: true,
            scopeName:
              typeof task.payload.scopeName === 'string' ? task.payload.scopeName : task.scopeId,
            branch: gameBranch(task.payload.branch === 'preaquatica' ? 'preaquatica' : 'public'),
          }
        : { instanceId: task.instanceId }),
      hostId: task.hostId,
      checkedAt: nowIso(),
    };
    const mysql =
      descriptor.engine === 'mysql' && result?.sharedMysql !== undefined
        ? arkShopMysqlConnectionSchema.safeParse(result.sharedMysql)
        : undefined;
    if (mysql) {
      if (!mysql.success) return '主机助手返回的 MySQL 连接无效。';
      const {
        MysqlHost: host,
        MysqlPort: port,
        MysqlDB: database,
        MysqlPlayersTable: table,
      } = mysql.data;
      const identity = /^(?:localhost\.?$|127\.|::1$)/.test(host) ? 'local:' + task.hostId : host;
      if (
        digest(JSON.stringify(['mysql', identity, port, database, table])) !== descriptor.signature
      )
        return '主机助手返回的 MySQL 连接与账本标识不一致。';
      await this.db.put(
        'arkshop-wallet-connections',
        {
          id: task.scopeId,
          signature: descriptor.signature,
          encryptedMysql: encryptSecret(JSON.stringify(mysql.data)),
        },
        connection,
      );
    }
    await this.db.put('arkshop-wallets', binding, connection);
    return null;
  }

  private async walletNoticeTarget(
    scopeId: string,
    steamId: string,
    origin: string | undefined,
    connection: Connection,
    samples?: PlayerPresence[],
  ) {
    const online = (samples ?? (await this.db.list('player-presence', connection)))
      .filter(
        (sample) =>
          Math.abs(Date.now() - Date.parse(sample.sampledAt)) < 60_000 &&
          sample.players.some((player) => player.steamId === steamId),
      )
      .sort((a, b) => b.sampledAt.localeCompare(a.sampledAt));
    const ids = new Set([
      ...online.map((sample) => sample.instanceId),
      ...(origin ? [origin] : []),
    ]);
    for (const id of ids) {
      const map = await this.db.get('instances', id, connection);
      if (map?.status === 'running' && playerScope(map) === scopeId) return map;
    }
    return undefined;
  }

  private balancePush(id: string, owner: string, mapId?: string): PushBalance {
    return async (scopeId, steamId, balance, version, c) => {
      const map = await this.walletNoticeTarget(
        scopeId,
        steamId,
        steamId === owner ? mapId : undefined,
        c,
      );
      if (!map) return;
      await this.db.put(
        'management-tasks',
        {
          id: randomUUID(),
          idempotencyKey: id,
          instanceId: map.id,
          scopeId,
          hostId: map.hostId,
          steamId,
          kind: 'wallet-notify',
          payload: { platform: true, balance, version, refresh: true, origin: map.id },
          status: 'queued',
          progress: '等待同步余额',
          createdAt: nowIso(),
          completedAt: null,
          result: null,
          error: null,
          leaseUntil: null,
        },
        c,
      );
    };
  }
  async platformMessage(hostId: string, mapId: string, req: Parameters<typeof platformMessage>[3]) {
    return platformMessage(
      this.db,
      hostId,
      mapId,
      req,
      this.balancePush(req.id, req.steamId, mapId),
    );
  }
  async reviewPlatformOrder(id: string, scopeId: string, outcome: 'delivered' | 'failed') {
    return this.db.transaction(async (c) => {
      await requireGameAccess(this.db, 'commerce.write', scopeId, c);
      const actor = workspaceContext.getStore()?.actor?.id;
      const order = await this.db.get('platform-requests', id, c);
      if (
        !actor ||
        !order ||
        order.scopeId !== scopeId ||
        (await this.independent.mode(scopeId, c)) !== 'platform'
      )
        throw new BusinessError('SHOP_ORDER_NOT_FOUND', '未找到可处理的订单。', 404);
      const reason = outcome === 'delivered' ? '人工确认已交付' : '人工确认未交付';
      const result = await finishPlatformOrder(
        this.db,
        c,
        { id, steamId: order.steamId, outcome, reason },
        this.balancePush(id, order.steamId),
        actor,
      );
      await this.control.audit('平台商店核实订单', id, reason, c);
      return result;
    });
  }
  private async queueWalletNotices(task: ManagementTask, connection: Connection) {
    if (!task.steamId || !['succeeded', 'failed'].includes(task.status)) return;
    const refresh =
      task.status === 'succeeded' &&
      typeof task.result?.amount === 'number' &&
      task.result.amount !== 0;
    const origin =
      typeof task.payload.replyInstanceId === 'string' ? task.payload.replyInstanceId : undefined;
    if (!refresh && !origin) return;
    const text =
      task.status === 'succeeded'
        ? String(task.result?.message ?? '金币操作已到账。')
        : (task.error ?? '金币操作未结算。');
    const samples = await this.db.list('player-presence', connection);
    for (const steamId of new Set(refresh ? taskPlayers(task) : [task.steamId])) {
      if (!steamId) continue;
      const replyOrigin = steamId === task.steamId ? origin : undefined;
      const map = await this.walletNoticeTarget(
        task.scopeId,
        steamId,
        replyOrigin,
        connection,
        samples,
      );
      if (!map) continue;
      const notice: ManagementTask = {
        ...task,
        id: randomUUID(),
        hostId: map.hostId,
        instanceId: map.id,
        steamId,
        kind: 'wallet-notify',
        payload: {
          ...(task.payload.platform
            ? {
                platform: true,
                balance:
                  steamId === task.steamId ? task.result!.balance! : task.result!.targetBalance!,
                version:
                  steamId === task.steamId ? task.result!.version! : task.result!.targetVersion!,
              }
            : { walletSignature: task.payload.walletSignature! }),
          refresh,
          ...(replyOrigin ? { text, origin: replyOrigin } : {}),
        },
        status: 'queued',
        progress: '等待地图刷新 ArkShopUI',
        result: null,
        error: null,
        leaseUntil: null,
        createdAt: nowIso(),
        completedAt: null,
      };
      await this.db.put('management-tasks', notice, connection);
    }
  }

  private async finish(
    task: ManagementTask,
    input: {
      status: 'succeeded' | 'failed' | 'uncertain';
      result?: Record<string, Json> | null;
      error?: string | null;
    },
    connection: Connection,
  ) {
    if (input.status === 'uncertain' && isLegacySqliteCoinLoadFailure(task, input.error))
      input = { ...input, status: 'failed', error: legacySqliteLoadError };
    if (task.kind === 'wallet-bind' && input.status === 'succeeded') {
      const error = await this.walletBindingError(task, input.result ?? null, connection);
      if (error) input = { status: 'failed', error };
    }
    const result = input.result ?? null;
    const summary = result
      ? Object.fromEntries(
          Object.entries(result).filter(([key]) => key !== 'config' && key !== 'sharedMysql'),
        )
      : null;
    const next = {
      ...task,
      status: input.status,
      result: summary,
      error: input.error ?? null,
      progress:
        input.status === 'succeeded'
          ? '已完成'
          : input.status === 'uncertain'
            ? '结果未知，待核实'
            : '执行失败',
      leaseUntil: null,
      completedAt: nowIso(),
    };
    await this.db.put('management-tasks', next, connection);
    const entry = await this.db.get('ledger', task.id, connection);
    if (entry)
      await this.db.put(
        'ledger',
        {
          ...entry,
          status: input.status,
          detail: { ...entry.detail, result: summary, error: next.error },
        },
        connection,
      );
    const player = task.steamId
      ? await this.db.get('managed-players', playerKey(task.scopeId, task.steamId), connection)
      : null;
    const reportedAt = typeof result?.balanceSampledAt === 'string' ? result.balanceSampledAt : '';
    const balanceUpdatedAt = Number.isFinite(Date.parse(reportedAt))
      ? reportedAt
      : next.completedAt;
    if (player && result)
      await this.db.put(
        'managed-players',
        {
          ...player,
          ...(typeof result.balance === 'number' &&
          Number.isSafeInteger(result.balance) &&
          (!player.balanceUpdatedAt ||
            Date.parse(balanceUpdatedAt) >= Date.parse(player.balanceUpdatedAt))
            ? {
                balance: result.balance,
                balanceUpdatedAt,
                balanceWalletSignature:
                  typeof task.payload.walletSignature === 'string'
                    ? task.payload.walletSignature
                    : undefined,
              }
            : {}),
          ...(Array.isArray(result.groups)
            ? {
                vipUpdatedAt: nowIso(),
                permissionGroups: result.groups.filter(
                  (value): value is string => typeof value === 'string',
                ),
              }
            : {}),
          ...(input.status === 'succeeded' && task.kind === 'vip-grant'
            ? {
                vip: [
                  ...player.vip.filter((vip) => vip.group !== task.payload.group),
                  {
                    group: String(task.payload.group),
                    expiresAt: String(result.expiresAt ?? task.payload.expiresAt),
                  },
                ],
              }
            : {}),
          ...(input.status === 'succeeded' && task.kind === 'vip-revoke'
            ? { vip: player.vip.filter((vip) => vip.group !== task.payload.group) }
            : {}),
        },
        connection,
      );
    await this.finishCoinActivity(next, connection);
    if (task.kind === 'coins' && isArkShopDatabaseTask(task))
      await this.queueWalletNotices(next, connection);
    if (
      result &&
      input.status === 'succeeded' &&
      ['shop-read', 'shop-publish'].includes(task.kind) &&
      (await this.independent.mode(task.scopeId, connection)) === 'arkshop' &&
      typeof result.shopHash === 'string' &&
      result.config &&
      typeof result.config === 'object' &&
      !Array.isArray(result.config)
    ) {
      const safe = publicShopConfig(result.config as Record<string, Json>);
      const shopUi = arkShopUiSnapshotSchema.safeParse(result.shopUi).data;
      await this.db.put(
        'economy-links',
        {
          id: task.instanceId,
          shopDatabase: typeof result.shopDatabase === 'string' ? result.shopDatabase : null,
          permissionsDatabase:
            typeof result.permissionsDatabase === 'string' ? result.permissionsDatabase : null,
          shopHash: result.shopHash,
          shopUi,
          checkedAt: nowIso(),
          config: safe,
        },
        connection,
      );
      const draft = await this.db.get('shop-drafts', task.scopeId, connection);
      if (!draft && task.kind === 'shop-read' && task.payload.preflightRevision === undefined)
        await this.db.put(
          'shop-drafts',
          {
            id: task.scopeId,
            scopeId: task.scopeId,
            revision: 1,
            config: safe || initialShop,
            updatedAt: nowIso(),
            publishedRevision: null,
          },
          connection,
        );
      if (draft && task.kind === 'shop-publish' && draft.revision === task.payload.revision) {
        const peers = (await this.db.list('management-tasks', connection)).filter(
          (item) => item.idempotencyKey === task.idempotencyKey,
        );
        if (peers.every((item) => item.status === 'succeeded'))
          await this.db.put(
            'shop-drafts',
            { ...draft, publishedRevision: draft.revision },
            connection,
          );
      }
    }
    return next;
  }

  private async finishCoinActivity(task: ManagementTask, connection: Connection) {
    const activity = coinActivitySchema.safeParse(task.payload.coinActivity).data;
    if (!activity || !task.steamId || !['succeeded', 'failed', 'cancelled'].includes(task.status))
      return;
    const succeeded = task.status === 'succeeded';
    if (succeeded && 'target' in activity && typeof task.result?.targetBalance === 'number') {
      const target = await this.db.get(
        'managed-players',
        playerKey(task.scopeId, activity.target),
        connection,
      );
      const sampledAt =
        typeof task.result.balanceSampledAt === 'string'
          ? task.result.balanceSampledAt
          : task.completedAt!;
      if (target && (!target.balanceUpdatedAt || target.balanceUpdatedAt <= sampledAt))
        await this.db.put(
          'managed-players',
          {
            ...target,
            balance: task.result.targetBalance,
            balanceUpdatedAt: sampledAt,
            balanceWalletSignature:
              typeof task.payload.walletSignature === 'string'
                ? task.payload.walletSignature
                : undefined,
          },
          connection,
        );
    }
    const claimId = task.payload.coinClaimId;
    if (typeof claimId !== 'string') return;
    if (activity.kind === 'lottery') {
      const claim = await this.db.get('player-reward-claims', claimId, connection);
      if (!claim || claim.taskId !== task.id) return;
      if (!succeeded) await this.db.remove('player-reward-claims', claim.id, connection);
      else if (claim.physicalPrize && !claim.grantId) {
        const grantId = await this.grants.enqueueLotteryPrize(
          task.scopeId,
          task.steamId,
          claim.physicalPrize,
          connection,
        );
        await this.db.put('player-reward-claims', { ...claim, grantId }, connection);
      }
    } else if (activity.kind === 'red-packet' && !succeeded) {
      const claim = await this.db.get('qq-red-packet-claims', claimId, connection);
      if (!claim) return;
      const packet = await this.db.get('qq-red-packets', claim.scopeId, connection);
      if (packet?.packetId === claim.packetId)
        await this.db.put(
          'qq-red-packets',
          {
            ...packet,
            coinsLeft: packet.coinsLeft + claim.amount,
            sharesLeft: packet.sharesLeft + 1,
          },
          connection,
        );
      await this.db.remove('qq-red-packet-claims', claim.id, connection);
    }
  }
  async resolve(id: string, outcome: 'succeeded' | 'failed', evidence: string) {
    return this.db.transaction(async (connection) => {
      const task = await this.db.get('management-tasks', id, connection);
      if (!task || task.status !== 'uncertain')
        throw new BusinessError('TASK_STATE', '只能核实结果未知的任务。');
      await requireGameAccess(this.db, managementPermission[task.kind], task.scopeId, connection);
      const result = await this.finish(
        task,
        {
          status: outcome,
          result: { ...task.result, manualResolution: evidence },
          error: `管理员核实：${evidence}`,
        },
        connection,
      );
      await this.control.audit('核实未知结果', id, `${outcome} · ${evidence}`, connection);
      return result;
    });
  }
  async cancel(id: string) {
    return this.db.transaction(async (connection) => {
      const task = await this.db.get('management-tasks', id, connection);
      if (!task || task.status !== 'queued' || ['ban', 'unban'].includes(task.kind))
        throw new BusinessError('TASK_STATE', '只能取消尚未领取的普通管理任务；封禁请使用解封。');
      await requireGameAccess(this.db, managementPermission[task.kind], task.scopeId, connection);
      await this.db.put(
        'management-tasks',
        { ...task, status: 'cancelled', completedAt: nowIso() },
        connection,
      );
      await this.finishCoinActivity({ ...task, status: 'cancelled' }, connection);
      const entry = await this.db.get('ledger', task.id, connection);
      if (entry)
        await this.db.put(
          'ledger',
          { ...entry, status: 'failed', detail: { ...entry.detail, cancelled: true } },
          connection,
        );
      return { cancelled: true };
    });
  }
  async presence(hostId: string, samples: PlayerPresence[]) {
    return this.db.transaction(async (connection) => {
      for (const sample of samples) {
        const instance = await this.db.get('instances', sample.instanceId, connection);
        if (!instance || instance.hostId !== hostId)
          throw new BusinessError('INSTANCE_FORBIDDEN', '主机不能上报其他地图的玩家。', 403);
        if (Math.abs(Date.now() - Date.parse(sample.sampledAt)) > 120000) continue;
        const prior = await this.db.get('player-presence', sample.instanceId, connection);
        if (prior && prior.sampledAt >= sample.sampledAt) continue;
        const scopeId = playerScope(instance);
        const arkShop =
          sample.players.some((player) => player.balance !== undefined) &&
          (await this.independent.mode(scopeId, connection)) === 'arkshop';
        const wallet = arkShop ? await this.db.get('arkshop-wallets', scopeId, connection) : null;
        const storeBalances = arkShop && (!wallet || wallet.signature === sample.walletSignature);
        for (const observed of sample.players) {
          const previous = await this.db.get(
            'managed-players',
            playerKey(scopeId, observed.steamId),
            connection,
          );
          const player = previous ?? emptyPlayer(scopeId, observed.steamId, observed.name);
          const latest = !previous?.lastMapId || player.lastSeenAt <= sample.sampledAt;
          const tribe =
            observed.tribeId || observed.tribeName
              ? { id: observed.tribeId ?? '', name: observed.tribeName ?? '' }
              : undefined;
          const gap = Math.max(
            0,
            (Date.parse(sample.sampledAt) - Date.parse(player.lastSeenAt)) / 1000,
          );
          const seconds =
            prior?.players.some((p) => p.steamId === observed.steamId) && gap < 90
              ? Math.floor(gap)
              : 0;
          await this.db.put(
            'managed-players',
            {
              ...player,
              name: player.gameName || observed.name,
              steamName: player.steamName || (sample.source === 'rcon' ? observed.name : undefined),
              names: [...new Set([...player.names, observed.name])].slice(-30),
              ...(latest ? { lastSeenAt: sample.sampledAt, lastMapId: instance.id } : {}),
              onlineSeconds: player.onlineSeconds + seconds,
              tribeId: latest ? (observed.tribeId ?? player.tribeId) : player.tribeId,
              tribeName: latest ? (observed.tribeName ?? player.tribeName) : player.tribeName,
              mapProfiles: mergePlayerMapProfile(player, instance.id, sample.sampledAt, {
                gameName: sample.source === 'bridge' ? observed.name : undefined,
                tribe,
              }),
              ...(storeBalances &&
              observed.balance !== undefined &&
              (!player.balanceUpdatedAt ||
                Date.parse(sample.sampledAt) > Date.parse(player.balanceUpdatedAt))
                ? {
                    balance: observed.balance,
                    balanceUpdatedAt: sample.sampledAt,
                    balanceWalletSignature: wallet?.signature,
                  }
                : {}),
              addresses:
                observed.ip && sample.source === 'bridge' && isIP(observed.ip)
                  ? [
                      ...player.addresses.filter((address) => address.address !== observed.ip),
                      { address: observed.ip, source: 'game' as const, seenAt: sample.sampledAt },
                    ].slice(-30)
                  : player.addresses,
            },
            connection,
          );
        }
        await this.db.put('player-presence', { ...sample, id: sample.instanceId }, connection);
      }
      return { accepted: true };
    });
  }
  async commerce(hostId: string, events: GameCommerceEvent[]) {
    return this.db.transaction(async (connection) => {
      for (const event of events) {
        const instance = await this.db.get('instances', event.instanceId, connection);
        if (!instance || instance.hostId !== hostId)
          throw new BusinessError('INSTANCE_FORBIDDEN', '主机不能上报其他地图的消费。', 403);
        const id = digest(`${event.instanceId}:${event.eventId}`);
        if (await this.db.get('ledger', id, connection)) continue;
        const scopeId = playerScope(instance);
        if (!(await this.db.get('managed-players', playerKey(scopeId, event.steamId), connection)))
          await this.db.put('managed-players', emptyPlayer(scopeId, event.steamId), connection);
        await this.db.put(
          'ledger',
          {
            id,
            scopeId,
            steamId: event.steamId,
            instanceId: instance.id,
            kind: event.kind,
            source: 'game',
            operationId: event.eventId,
            createdAt: event.occurredAt,
            detail: event.detail,
            status: 'succeeded',
          },
          connection,
        );
      }
      return { accepted: true };
    });
  }
  async recoverLeases() {
    await this.db.transaction(async (connection) => {
      for (const task of await this.db.inStates(
        'management-tasks',
        ['leased', 'executing'],
        connection,
      )) {
        if (!task.leaseUntil || task.leaseUntil >= nowIso()) continue;
        if (task.status === 'leased')
          await this.db.put(
            'management-tasks',
            { ...task, status: 'queued', leaseUntil: null },
            connection,
          );
        else
          await this.finish(
            task,
            ['wallet-bind', 'wallet-notify'].includes(task.kind)
              ? { status: 'failed', error: '主机回执已超时。' }
              : {
                  status: 'uncertain',
                  error: '主机执行回执已超时；实际结果需要核实，未自动重发。',
                },
            connection,
          );
      }
    });
  }
  async expireBans() {
    for (const ban of await this.db.list('player-bans'))
      if (!ban.revokedAt && ban.expiresAt && ban.expiresAt < nowIso()) {
        const key = digest(`expire:${ban.id}`);
        await this.enqueue({
          scopeId: ban.scopeId,
          steamId: ban.steamId,
          kind: 'unban',
          idempotencyKey: key,
          reason: '定时封禁到期',
          banId: ban.id,
        });
      }
  }
}
