import { publishedCheckInTiers } from './check-in';
import { shopLibrary } from './shop-library';
import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  DINO_GRANT_PLUGIN,
  ARKSHOP_WALLET_NOTICE_TTL_MS,
  coinActivitySchema,
  coinAdjustmentAmountSchema,
  QQ_PLAYER_LOGOUT_FEATURE,
  QQ_PLAYER_LOGOUT_TTL_MS,
  isGrantInspection,
  activeBan,
  activeManagement,
  emptyPlayer,
  isHostOnline,
  playerKey,
  playerScope,
  playerScopes,
  managementPermission,
  workspacePermissions,
  publicShopConfig,
  classifyShop,
  validateShopConfig,
  CONNECT_CONTROLLER_IP,
  CONNECT_GAME_IP,
} from '@ark-control/common';
import type {
  AgentManagementJob,
  ArkShopUiKey,
  CoinActivity,
  Json,
  ManagementKind,
  ManagementState,
  ManagementTask,
  PlayerPresence,
  ShopPublishPreview,
  ShopSectionChange,
} from '@ark-control/common';
import { BusinessError, Database, decryptSecret } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { ControlService, activeCommand, nowIso } from '@/control';
import { allowed, gameTarget, requireGameAccess } from '@/workspaces/access';
import { workspaceContext } from '@/workspaces/context';
import { DinoGrantsService, dinoGrantView, materialGrantView } from './dino-grants';
import { arkShopVipGroups, isAssignableVipGroup, preferredPlayerMap } from './arkshop-players';
import { mergePlayerMapProfile, onlineMapsByPlayer, survivorProfiles } from './player-profiles';
import { platformMessage, finishPlatformOrder, type PushBalance } from './platform-shop';
import { expireShopBan } from './shop-enforcement';
import { account, invalid, applyChange } from './platform-wallet';
import { shopTier, checkInReward } from '@ark-control/common';
import { activeVipGroups } from './arkshop-players';

export interface ManagementAction {
  scopeId: string;
  instanceId?: string;
  steamId?: string;
  kind: ManagementKind;
  idempotencyKey: string;
  reason: string;
  amount?: number;
  shopRewardMultiplier?: number;
  fixedCheckIn?: boolean;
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
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const gameActions = workspacePermissions
  .filter(([, , area]) => area === 'game')
  .map(([action]) => action);
const ledgerKinds = ['coins', 'vip-grant', 'vip-revoke'] as const;
function taskPlayers(task: ManagementTask) {
  const activity = coinActivitySchema.safeParse(task.payload.coinActivity).data;
  return [task.steamId, activity && 'target' in activity ? activity.target : null];
}
const walletNoticeExpired = (task: ManagementTask) =>
  Date.parse(task.createdAt) + ARKSHOP_WALLET_NOTICE_TTL_MS <= Date.now();
const logoutExpired = (task: ManagementTask) =>
  Date.parse(task.createdAt) + QQ_PLAYER_LOGOUT_TTL_MS <= Date.now();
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
    @Inject(DinoGrantsService) private readonly grants: DinoGrantsService,
  ) {}
  private async scope(scopeId: string, connection?: Connection) {
    const instances = (await this.db.list('instances', connection)).filter(
      (item) => playerScope(item) === scopeId,
    );
    if (
      !instances.length &&
      !(await this.db.get('shop-publications', scopeId, connection)) &&
      !(await this.db.listBy('managed-players', 'scopeId', scopeId, connection)).length
    )
      throw new BusinessError('SCOPE_NOT_FOUND', '请选择有效的互通组或独立服。', 404);
    return instances;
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
    throughPage = false,
  ): Promise<ManagementState> {
    const playerView = view === 'players';
    const instances = await this.db.list('instances');
    const targets = new Map<string, ReturnType<typeof gameTarget>>(
      instances.map((instance) => [playerScope(instance), gameTarget(instance)]),
    );
    const allScopes = playerScopes(instances);
    const publications = await this.db.list('shop-publications');
    const scopesWithPlayers = await this.db.playerScopes();
    for (const shop of [...publications, ...scopesWithPlayers]) {
      if (!shop.id.startsWith('cluster:') || targets.has(shop.id)) continue;
      const clusterId = shop.id.slice(8);
      targets.set(shop.id, { kind: 'cluster', clusterId });
      allScopes.push({ id: shop.id, name: clusterId, instanceIds: [], branch: 'public' });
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
    const publication = publications.find((item) => item.id === selected);
    const shop = commerce || shopRead ? await this.db.get('shop-drafts', selected) : null;
    const includeLinks = shopRead && !playerView;
    const links = includeLinks
      ? (await this.db.list('shop-sync-status')).filter((link) =>
          scope?.instanceIds.includes(link.id),
        )
      : [];
    const storedSettings = commerce ? await this.db.get('management-settings', selected) : null;
    const settings = commerce
      ? {
          id: selected,
          vipGroups: arkShopVipGroups(shop?.config, storedSettings?.vipGroups ?? ['VIP']),
        }
      : storedSettings;
    const canReadRollout = instances
      .filter((instance) => scope?.instanceIds.includes(instance.id))
      .some(
        (instance) =>
          allowed('branches.read', gameTarget(instance)) ||
          allowed('branches.retry', gameTarget(instance)),
      );
    const online = onlineMapsByPlayer(
      instances.filter((map) => playerScope(map) === selected),
      await this.db.list('player-presence'),
    );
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
          survivors: playerDetails ? survivorProfiles(item) : undefined,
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
              lastShopAnomaly: undefined,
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
            }
          : {}),
        onlineMaps: online.get(item.steamId) ?? [],
      }))
      .filter(
        (item) =>
          (!needle ||
            [
              item.name,
              item.steamId,
              item.note,
              item.tribeName ?? '',
              ...Object.values(item.survivors ?? {}).flatMap((role) => [
                role.id,
                role.name,
                ...Object.values(role.maps).flatMap((m) => [
                  m.tribe?.name ?? '',
                  m.tribe?.id ?? '',
                ]),
              ]),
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
          b.onlineMaps.length - a.onlineMaps.length ||
          b.lastSeenAt.localeCompare(a.lastSeenAt) ||
          a.steamId.localeCompare(b.steamId),
      );
    const size = 25;
    const current = Math.max(1, Math.min(page, Math.ceil(all.length / size) || 1));
    // Poll the loaded range in one snapshot so online/offline changes can reorder page boundaries.
    const players = all.slice(playerView && throughPage ? 0 : (current - 1) * size, current * size);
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
            (allowed(managementPermission[item.kind], target) ||
              (playerDetails && ['ban', 'unban'].includes(item.kind)) ||
              (commerce && ledgerKinds.some((kind) => kind === item.kind))),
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
      ...(!playerView && target && allowed('commerce.write', target)
        ? {
            platformReview: (await this.db.inStates('ledger', ['pending', 'uncertain']))
              .filter(
                (row) =>
                  row.scopeId === selected &&
                  [
                    'platform-buy',
                    'platform-sell',
                    'platform-kit',
                    'platform-suicide',
                    'platform-courier-send',
                    'platform-courier-claim',
                  ].includes(row.kind) &&
                  (row.status === 'uncertain' || Date.now() - Date.parse(row.createdAt) >= 120000),
              )
              .slice(0, 100),
          }
        : {}),
      shop: !playerView && shopRead ? shop : null,
      platformPublication: publication?.publicationId,
      links: !playerView
        ? links
            .filter(
              (link) =>
                !!publication?.publicationId &&
                link.platformPublication === publication.publicationId,
            )
            .map(({ id, platformPublication, syncError, checkedAt }) => ({
              id,
              platformPublication,
              syncError,
              checkedAt,
            }))
        : [],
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
    const target = instance
      ? gameTarget(instance)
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
  async anomalies(scopeId?: string) {
    const maps = await this.db.list('instances');
    const targets = new Map(maps.map((map) => [playerScope(map), gameTarget(map)]));
    const scopes = playerScopes(maps)
      .filter(
        (s) =>
          allowed('commerce.read', targets.get(s.id)) ||
          allowed('commerce.write', targets.get(s.id)),
      )
      .map((s) => ({
        id: s.id,
        name: s.name,
        editable: allowed('commerce.write', targets.get(s.id)),
      }));
    const selected = scopeId ?? scopes[0]?.id;
    if (!selected) return { scopes, rows: [] };
    if (!scopes.some((s) => s.id === selected)) return invalid('无法查看该互通组。');
    const rows = await this.db.listBy('shop-anomalies', 'scopeId', selected);
    return { scopes, rows: rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  }
  async reportDelivery(
    hostId: string,
    mapId: string,
    req: import('@ark-control/common').PlatformRequest,
    error: string,
  ) {
    return this.db.transaction(async (c) => {
      const map = await this.db.get('instances', mapId, c);
      if (!map || map.hostId !== hostId || !req.kind.startsWith('delivered-'))
        return invalid('无效的发货报告。');
      const scopeId = playerScope(map);
      const old = await this.db.get('shop-anomalies', req.id, c);
      if (old) {
        if (
          old.instanceId !== mapId ||
          old.scopeId !== scopeId ||
          old.steamId !== req.steamId ||
          old.reason !== 'delivery' ||
          old.platformOrder ||
          !isDeepStrictEqual(old.request, req)
        )
          return invalid('订单归属冲突。');
        return { ok: true };
      }
      if (await this.db.get('platform-requests', req.id, c)) return invalid('订单已入账，请核对。');
      const wallet = await account(c, this.db.workspaceId, scopeId, req.steamId);
      const config = req.publicationId
        ? await this.db.get('shop-history', req.publicationId, c)
        : null;
      const section =
        req.kind === 'delivered-buy'
          ? 'ShopItems'
          : req.kind === 'delivered-kit'
            ? 'Kits'
            : 'SellItems';
      const items = config?.scopeId === scopeId ? config.config[section] : null;
      const item =
        items && typeof items === 'object' && !Array.isArray(items)
          ? items[req.product ?? '']
          : null;
      await this.db.put(
        'shop-anomalies',
        {
          id: req.id,
          instanceId: map.id,
          scopeId,
          steamId: req.steamId,
          location: {
            id: map.id,
            hostId,
            name: map.name,
            map: map.map,
            mapLabel: map.mapLabel,
            gamePort: map.gamePort,
          },
          request: req,
          createdAt: nowIso(),
          balance: wallet.points,
          restrictedAtAttempt: false,
          counted: false,
          productName: String(
            item && typeof item === 'object' && !Array.isArray(item)
              ? (item.Description ?? req.product)
              : req.product,
          ),
          reason: 'delivery',
          status: 'review',
          error,
        },
        c,
      );
      return { ok: true };
    });
  }
  async reviewAnomaly(
    id: string,
    input: {
      scopeId: string;
      action: 'confirm' | 'waive' | 'close' | 'refund' | 'delivered';
      amount?: number;
      quantity?: number;
      note: string;
    },
  ) {
    return this.db.transaction(async (c) => {
      const { scopeId, action, note, amount, quantity } = input;
      await requireGameAccess(this.db, 'commerce.write', scopeId, c);
      const actor = workspaceContext.getStore()?.actor?.id;
      const row = await this.db.get('shop-anomalies', id, c);
      if (!actor || !row || row.scopeId !== scopeId) return invalid('未找到异常订单。');
      const push = this.balancePush(randomUUID(), row.steamId);
      const review = { reviewedAt: nowIso(), reviewedBy: actor, note };
      if (
        row.platformOrder &&
        row.status === 'review' &&
        (action === 'refund' || action === 'delivered')
      ) {
        await finishPlatformOrder(
          this.db,
          c,
          {
            id,
            steamId: row.steamId,
            outcome: action === 'refund' ? 'failed' : 'delivered',
            reason: note,
          },
          push,
          actor,
        );
      } else if (action === 'close' && !row.status) {
        await this.db.put('shop-anomalies', { ...row, ...review, status: 'closed' }, c);
      } else {
        if (
          row.platformOrder ||
          !(row.status === 'review' || (row.status === 'due' && action === 'waive'))
        )
          return invalid('订单状态已改变。');
        const key = [c, this.db.workspaceId, scopeId, row.steamId] as const;
        await account(...key);
        const ledger = await this.db.get('ledger', id, c);
        if (action === 'confirm') {
          if (
            row.request.kind !== 'delivered-buy' ||
            !amount ||
            !quantity ||
            quantity > row.request.quantity ||
            amount > row.request.amount
          )
            return invalid('请核实实际发放数量和金额。');
          await this.db.put(
            'shop-anomalies',
            { ...row, ...review, status: 'due', due: amount, actualQuantity: quantity },
            c,
          );
          await this.db.put(
            'ledger',
            {
              id,
              scopeId,
              steamId: row.steamId,
              instanceId: row.instanceId,
              operationId: id,
              kind: 'platform-buy',
              source: 'game',
              createdAt: row.createdAt,
              status: 'pending',
              detail: {
                ...ledger?.detail,
                product: row.request.product ?? '',
                quantity,
                price: amount,
                totalPrice: amount,
                unitPrice: amount / quantity,
                deferred: true,
                reviewNote: note,
                reviewedBy: actor,
              },
            },
            c,
          );
        } else if (action === 'waive' || action === 'close') {
          await this.db.put(
            'shop-anomalies',
            { ...row, ...review, status: action === 'waive' ? 'waived' : 'closed' },
            c,
          );
          if (ledger)
            await this.db.put(
              'ledger',
              {
                ...ledger,
                status: 'failed',
                detail: { ...ledger.detail, reviewedBy: actor, reviewNote: note },
              },
              c,
            );
        } else return invalid('不支持的操作。');
        const updated = await applyChange(...key, null);
        await push(scopeId, row.steamId, updated.balance, updated.version, c);
      }
      await this.control.audit('处理商城异常订单', id, action + ' ' + note, c);
      return { ok: true };
    });
  }
  shopLibrary(operation?: Parameters<typeof shopLibrary>[2]) {
    return shopLibrary(this.db, this.control, operation);
  }
  async saveShop(
    scopeId: string,
    revision: number,
    config: Record<string, Json>,
    uiKey?: ArkShopUiKey,
  ) {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'shop.write', scopeId, connection);
      if (await this.db.get('shop-library', 'index', connection))
        throw new BusinessError('SHOP_LIBRARY', '请在新版商城配置列表中上传 JSON。', 409);
      await this.scope(scopeId, connection);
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
        config: classifyShop(safe),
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
      const multiplier = input.shopRewardMultiplier;
      const player = input.steamId
        ? await this.db.get('managed-players', playerKey(input.scopeId, input.steamId), connection)
        : null;
      if (!player) throw new BusinessError('PLAYER_REQUIRED', '请先添加或同步这名玩家。');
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
      const tasks = ledgerKinds.some((kind) => kind === input.kind)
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
        tasks.some(
          (task) =>
            task.kind !== 'logout' &&
            task.kind !== 'wallet-notify' &&
            (activeManagement(task) || task.status === 'uncertain') &&
            input.steamId &&
            taskPlayers(task).includes(input.steamId),
        )
      )
        throw new BusinessError(
          'MANAGEMENT_BUSY',
          '此玩家或商店有待处理任务，请等待完成或核实未知结果。',
        );
      const payload: Record<string, Json> = { reason: input.reason };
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
          payload.fixedCheckIn = Boolean(input.fixedCheckIn);
        } else {
          const amount = coinAdjustmentAmountSchema.safeParse(input.amount);
          if (!amount.success)
            throw new BusinessError('AMOUNT_INVALID', '金币变动必须是非零整数，单次最多一亿。');
          payload.amount = amount.data;
        }
        if (input.replyInGame && input.instanceId) payload.replyInstanceId = input.instanceId;
      }

      if (input.kind === 'coins' || input.kind === 'vip-grant' || input.kind === 'vip-revoke') {
        let result: Record<string, Json>;
        if (input.kind === 'coins') {
          let amount = input.amount;
          if (multiplier !== undefined) {
            const tiers = await publishedCheckInTiers(this.db, input.scopeId, connection);
            if (!tiers.length)
              throw new BusinessError(
                'SHOP_REWARD_REQUIRED',
                '请先发布含 VIP 等级的商店配置。',
                409,
              );
            const permissions = Object.fromEntries(
              tiers.map(({ name, PriceMultiplier }) => [name, { PriceMultiplier }]),
            );
            const tier = shopTier(
              { General: { Permissions: permissions } },
              activeVipGroups(player),
            );
            const current = tiers.find((t) => t.name === tier.name);
            const reward = current
              ? checkInReward(current, input.fixedCheckIn ? 'fixed' : 'shop', multiplier)
              : null;
            if (reward === null)
              throw new BusinessError(
                'SHOP_REWARD_REQUIRED',
                '当前等级未配置 ' + (input.fixedCheckIn ? 'CheckIn' : 'Amount') + '，请联系服主。',
                409,
              );
            amount = reward;
            if (!amount)
              throw new BusinessError('SHOP_REWARD_REQUIRED', '当前权限组的打卡奖励为零。', 409);
          }
          const { kits: _kits, ...change } = await applyChange(
            connection,
            this.db.workspaceId,
            input.scopeId,
            player.steamId,
            activity ?? { kind: 'adjust', amount: amount! },
          );
          void _kits;
          result = change;
        } else {
          const settings = await this.db.get('management-settings', input.scopeId, connection);
          const shop = await this.db.get('shop-drafts', input.scopeId, connection);
          const groups = arkShopVipGroups(shop?.config, settings?.vipGroups ?? ['VIP']);
          const group = input.group;
          const existing = player.vip.find((v) => v.group === group);
          if (
            !group ||
            !isAssignableVipGroup(group) ||
            (input.kind === 'vip-grant' ? !groups.includes(group) : !existing)
          )
            throw new BusinessError('VIP_GROUP_INVALID', '请选择有效的 VIP 等级。');
          const vip = player.vip.filter((v) => v.group !== group);
          payload.group = group;
          if (input.kind === 'vip-grant') {
            if (existing && !existing.expiresAt)
              throw new BusinessError('PERMANENT_VIP', '该玩家已有永久 VIP。');
            const hours = input.hours ?? 24;
            if (!Number.isInteger(hours) || hours < 1 || hours > 87600)
              throw new BusinessError('VIP_DURATION', 'VIP 时长无效。');
            const base = Math.max(Date.now(), Date.parse(existing?.expiresAt ?? '') || 0);
            payload.hours = hours;
            payload.expiresAt = new Date(base + hours * 3600000).toISOString();
            vip.push({ group, expiresAt: payload.expiresAt });
          }
          await connection.execute(
            'UPDATE arkshop_players SET VIP=? WHERE workspace_id=? AND scope_id=? AND SteamId=?',
            [JSON.stringify(vip), this.db.workspaceId, input.scopeId, player.steamId],
          );
          result = { vip, expiresAt: payload.expiresAt ?? null };
        }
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
          kind: input.kind,
          status: 'succeeded',
          result: { ...result },
          payload: { ...payload, platform: true },
          createdAt: at,
          completedAt: at,
          leaseUntil: null,
          error: null,
          progress: input.kind === 'coins' ? '平台金币已结算' : 'VIP 已更新',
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
            kind: input.kind,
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
        if (input.kind === 'coins') await this.queueWalletNotices(task, connection);
        await this.control.audit(
          input.kind === 'coins' ? '平台金币结算' : '更新 VIP',
          task.steamId!,
          input.reason + ' · ' + (result.amount ?? input.group),
          connection,
        );
        return [task];
      }
      let targets = instances.filter(
        (instance) => !input.instanceId || instance.id === input.instanceId,
      );
      if (logout) {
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
      if (!targets.length)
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
        const pid = playerKey(ban.scopeId, ban.steamId);
        const restriction = await this.db.get('shop-restrictions', pid, connection);
        if (restriction?.banId === ban.id)
          await this.db.put(
            'shop-restrictions',
            { id: pid, orderId: randomUUID(), strikes: 0 },
            connection,
          );
        payload.banId = ban.id;
        payload.ips = ban.targets.ips;
        payload.devices = ban.targets.devices;
      }
      const created: ManagementTask[] = [];
      for (const instance of targets) {
        const hostId = instance.hostId;
        const host = await this.db.get('hosts', hostId, connection);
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
        const capable = host?.features?.includes('management-v1');
        if (!capable)
          throw new BusinessError(
            'AGENT_UPDATE_REQUIRED',
            '请更新并重启游戏电脑的主机助手，再使用用户与商店管理。',
          );
        const task: ManagementTask = {
          id: randomUUID(),
          scopeId: input.scopeId,
          hostId,
          instanceId: instance?.id ?? '',
          steamId: input.steamId ?? null,
          kind: input.kind,
          payload: {
            ...payload,
            ...(logout ? { serverStartedAt: instance!.startedAt } : {}),
          },
          status: 'queued',
          idempotencyKey: input.idempotencyKey,
          progress: '等待主机助手',
          result: null,
          error: null,
          leaseUntil: null,
          createdAt: nowIso(),
          completedAt: null,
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
            status: 'pending',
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
      return created;
    };
    return transaction ? queue(transaction) : this.db.transaction(queue);
  }
  async publishPlatform(
    scopeId: string,
    revision: number,
    reason?: string,
  ): Promise<ShopPublishPreview> {
    return this.db.transaction(async (c) => {
      await requireGameAccess(this.db, 'shop.write', scopeId, c);
      if (reason && (await this.db.get('shop-library', 'index', c)))
        throw new BusinessError('SHOP_LIBRARY', '请在新版商城配置列表中发布。', 409);
      const mode = (await this.db.get('shop-publications', scopeId, c)) ?? {
        id: scopeId,
        publicationId: undefined,
      };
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
        await this.db.put('shop-publications', { id: scopeId, publicationId: id }, c);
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

  async platformCatalog(hostId: string, mapId: string, id: string, status?: { error?: string }) {
    return this.db.transaction(async (c) => {
      const map = await this.db.get('instances', mapId, c);
      if (!map || map.hostId !== hostId)
        throw new BusinessError('MAP_NOT_FOUND', '未找到此主机的地图。', 404);
      const scope = playerScope(map);
      if ((await this.db.get('shop-publications', scope, c))?.publicationId !== id)
        throw new BusinessError('SHOP_VERSION', '互通组或商店版本已变更。', 409);
      if (status) {
        await this.db.put(
          'shop-sync-status',
          {
            id: mapId,
            platformPublication: id,
            checkedAt: nowIso(),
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
        uiKey: published.uiKey ?? 'F3',
      };
    });
  }

  async poll(hostId: string, features: string[] = []): Promise<AgentManagementJob[]> {
    return this.db.transaction(async (connection) => {
      const host = await this.db.get('hosts', hostId, connection);
      if (!host || ['disconnected', 'disconnecting'].includes(host.status)) return [];
      const all = (await this.db.list('management-tasks', connection)).filter(
        (task) =>
          task.hostId === hostId && ['ban', 'unban', 'logout', 'wallet-notify'].includes(task.kind),
      );
      for (const task of all) {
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
            task.kind === 'wallet-notify'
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
      for (let task of all
        .filter((item) => item.status === 'queued')
        .sort(
          (a, b) =>
            Number(a.kind === 'wallet-notify') - Number(b.kind === 'wallet-notify') ||
            a.createdAt.localeCompare(b.createdAt),
        )) {
        const notice = task.kind === 'wallet-notify';
        if (task.payload.shopOrderId && (task.kind === 'ban' || task.kind === 'unban')) {
          const ban = await this.db.get('player-bans', String(task.payload.banId), connection);
          const superseded =
            task.kind === 'unban' &&
            (await this.db.listBy('player-bans', 'scopeId', task.scopeId, connection)).some(
              (other) => other.steamId === task.steamId && activeBan(other),
            );
          if (!ban || (task.kind === 'ban' && !activeBan(ban)) || superseded) {
            await this.finish(
              task,
              { status: 'failed', error: '封禁状态已变化，跳过过期操作。' },
              connection,
            );
            continue;
          }
        }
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
        if (instance.status !== 'running') continue;
        if (dinoMaps.has(instance.id)) continue;
        if (
          (await this.db.list('commands', connection)).some(
            (command) => command.instanceId === instance.id && activeCommand(command),
          )
        )
          continue;
        const credential = await this.db.get('instance-credentials', instance.id, connection);
        if (!credential) continue;
        const rconPassword = decryptSecret(credential.rconPassword);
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
      if (!map?.plugins?.installed.includes('arkshop')) return;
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
      if (!actor || !order || order.scopeId !== scopeId)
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
      const syncBalance = refresh && !!map.plugins?.installed.includes('arkshop');
      if (!syncBalance && !replyOrigin) continue;
      const notice: ManagementTask = {
        ...task,
        id: randomUUID(),
        hostId: map.hostId,
        instanceId: map.id,
        steamId,
        kind: 'wallet-notify',
        payload: {
          platform: true,
          balance: steamId === task.steamId ? task.result!.balance! : task.result!.targetBalance!,
          version: steamId === task.steamId ? task.result!.version! : task.result!.targetVersion!,
          refresh: syncBalance,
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
    return next;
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
            task.kind === 'wallet-notify'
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
        if (ban.shopOrderId) {
          await expireShopBan(this.db, ban.id);
          continue;
        }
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
