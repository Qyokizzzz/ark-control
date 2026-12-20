import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  DINO_GRANT_PLUGIN,
  DINO_MAP_RULES_FEATURE,
  DINO_GENDER_FEATURE,
  PLAYER_GRANTS_FEATURE,
  STRYDER_SOUL_GRANTS_FEATURE,
  STRYDER_SPECIES_ID,
  TITAN_SOUL_GRANTS_FEATURE,
  defaultStryderRigs,
  dinoGrantResultLabel,
  dinoLevel,
  dinoStatKeys,
  getDinoGrantSpecies,
  getMaterialGrantItem,
  grantInspectionInputSchema,
  isGrantInspection,
  lotteryPrizeLabel,
  materialGrantInputSchema,
  needsUpdatedSoulGrant,
  playerDinoGrantInputSchema,
  playerGrantReceiptSchema,
  playerKey,
  playerScope,
} from '@ark-control/common';
import type {
  DinoGrant,
  DinoGrantView,
  GrantInspection,
  GrantInspectionInput,
  GrantInspectionView,
  Instance,
  MaterialGrant,
  MaterialGrantInput,
  MaterialGrantView,
  PlayerDinoGrantInput,
  PhysicalLotteryPrize,
  PlayerGrantJob,
  PlayerGrantOutcome,
  PlayerGrantReceipt,
  PlayerGrantTicket,
} from '@ark-control/common';
import { AgentGuard } from '@/agents/agent.guard';
import type { AgentRequest } from '@/agents/agent.guard';
import { Public } from '@/auth';
import { ControlService } from '@/control';
import { BusinessError, Database, decryptSecret, parse } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { requireGameAccess } from '@/workspaces/access';
import { workspaceContext } from '@/workspaces/context';

const lifecycleStates = ['queued', 'waiting-agent', 'leased', 'executing', 'cancelling'];
const retryOutcomes = new Set<PlayerGrantOutcome>([
  'offline',
  'inventory-full',
  'not-ready',
  'plugin-unavailable',
]);
const timestamp = (value = Date.now()) => new Date(value).toISOString();
const readyMap = (map: Instance) =>
  map.status === 'running' && !!map.pid && map.plugins?.installed.includes(DINO_GRANT_PLUGIN);
const expired = (job: PlayerGrantJob, now: string) =>
  job.leaseUntil !== null && job.leaseUntil <= now;

export function dinoGrantView(grant: DinoGrant, now = timestamp()): DinoGrantView {
  const { id, steamId, speciesId, level, mode, status, outcome, createdAt, updatedAt } = grant;
  const stale = status === 'executing' && expired(grant, now);
  return {
    id,
    steamId,
    speciesId,
    level,
    mode,
    createdAt,
    updatedAt,
    status: stale ? 'uncertain' : status,
    outcome: stale ? 'uncertain' : outcome,
  };
}

export function materialGrantView(grant: MaterialGrant, now = timestamp()): MaterialGrantView {
  const { id, steamId, itemIds, quantity, amounts, status, outcome, createdAt, updatedAt } = grant;
  const stale = status === 'executing' && expired(grant, now);
  return {
    id,
    steamId,
    itemIds,
    quantity,
    amounts,
    createdAt,
    updatedAt,
    status: stale ? 'uncertain' : status,
    outcome: stale ? 'uncertain' : outcome,
  };
}

const inspectionView = ({
  id,
  instanceId,
  mapName,
  status,
  outcome,
  profile,
  mapRules,
  stacks,
}: GrantInspection): GrantInspectionView => ({
  id,
  instanceId,
  mapName,
  status,
  outcome,
  profile,
  mapRules,
  stacks,
});

function newJob(id: string, scopeId: string, steamId: string, actorId: string) {
  const now = timestamp();
  return {
    id,
    scopeId,
    steamId,
    actorId,
    status: 'queued' as const,
    outcome: null,
    hostId: null,
    instanceId: null,
    leaseId: null,
    leaseUntil: null,
    retryAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function requeue(
  grant: PlayerGrantJob,
  now: string,
  outcome: PlayerGrantOutcome | null,
  delay = 0,
) {
  return {
    ...grant,
    status: 'queued' as const,
    outcome,
    hostId: null,
    instanceId: null,
    leaseId: null,
    leaseUntil: null,
    retryAt: delay ? timestamp(Date.parse(now) + delay) : null,
    updatedAt: now,
  } as PlayerGrantJob;
}

@Injectable()
export class DinoGrantsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ControlService) private readonly control: ControlService,
  ) {}

  async enqueueLotteryPrize(
    scopeId: string,
    steamId: string,
    prize: PhysicalLotteryPrize,
    connection: Connection,
  ) {
    const queued = newJob(randomUUID(), scopeId, steamId, 'qq-lottery');
    const species = prize.kind === 'dino' ? getDinoGrantSpecies(prize.speciesId) : null;
    const job: DinoGrant | MaterialGrant =
      prize.kind === 'dino'
        ? {
            ...queued,
            kind: 'dino',
            speciesId: prize.speciesId,
            female: prize.female,
            stats: prize.stats,
            level: species!.fixedLevel || dinoLevel(prize.stats),
            mode: species!.mode,
            stryderRigs:
              prize.speciesId === STRYDER_SPECIES_ID
                ? (prize.stryderRigs ?? defaultStryderRigs)
                : undefined,
          }
        : {
            ...queued,
            kind: 'materials',
            itemIds: [...prize.itemIds].sort(),
            quantity: prize.quantity,
          };
    await this.db.put('dino-grants', job, connection);
    await this.control.audit('抽奖奖品发放', steamId, lotteryPrizeLabel(prize), connection);
    return job.id;
  }

  private async grantAccess(
    scopeId: string,
    steamId: string,
    materials: boolean,
    connection?: Connection,
  ) {
    await requireGameAccess(
      this.db,
      materials ? 'players.material-grant' : 'players.dino-grant',
      scopeId,
      connection,
    );
    const actorId = workspaceContext.getStore()?.actor?.id;
    if (!actorId) throw new BusinessError('UNAUTHORIZED', '请重新登录。', 401);
    const player = await this.db.get('managed-players', playerKey(scopeId, steamId), connection);
    if (!player) throw new BusinessError('PLAYER_NOT_FOUND', '当前互通组没有此玩家。', 404);
    return { actorId, player };
  }

  async enqueue(input: PlayerDinoGrantInput): Promise<DinoGrantView> {
    return this.db.transaction(async (connection) => {
      const { scopeId, steamId, speciesId, stats, inspectionId, idempotencyKey } = input;
      const stryderRigs =
        speciesId === STRYDER_SPECIES_ID ? (input.stryderRigs ?? defaultStryderRigs) : undefined;
      const { actorId } = await this.grantAccess(scopeId, steamId, false, connection);
      const existing = await this.db.get('dino-grants', idempotencyKey, connection);
      if (existing) {
        if (
          isGrantInspection(existing) ||
          existing.kind === 'materials' ||
          existing.actorId !== actorId ||
          existing.scopeId !== scopeId ||
          existing.steamId !== steamId ||
          existing.speciesId !== speciesId ||
          existing.female !== input.female ||
          !isDeepStrictEqual(existing.stats, stats) ||
          !isDeepStrictEqual(
            existing.stryderRigs ?? (input.stryderRigs ? undefined : stryderRigs),
            stryderRigs,
          )
        )
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '此请求编号已用于另一项发放操作。', 409);
        return dinoGrantView(existing);
      }
      const inspection = await this.db.get('dino-grants', inspectionId, connection);
      if (
        inspection?.kind !== 'dino-info' ||
        inspection.actorId !== actorId ||
        inspection.scopeId !== scopeId ||
        inspection.steamId !== steamId ||
        inspection.speciesId !== speciesId ||
        inspection.expiresAt <= timestamp() ||
        inspection.status !== 'succeeded' ||
        !inspection.profile
      )
        throw new BusinessError('GRANT_PROFILE_EXPIRED', '请重新读取玩家所在地图的生物规则。', 409);
      const profile = inspection.profile;
      if (input.female !== undefined) {
        const map = await this.db.get('instances', inspection.targetMapId, connection);
        const host = map && (await this.db.get('hosts', map.hostId, connection));
        if (!host?.features?.includes(DINO_GENDER_FEATURE))
          throw new BusinessError(
            'DINO_GRANT_AGENT_OUTDATED',
            '请更新目标地图所在的主机助手以支持指定恐龙性别。',
            409,
          );
      }
      if (getDinoGrantSpecies(speciesId)?.mode === 'soul' && profile.mode !== 'soul')
        throw new BusinessError(
          'DINO_SOUL_PLUGIN_OUTDATED',
          '请在目标地图安装支持该物种灵魂球发放的新版插件。',
          409,
        );
      const level = profile.fixedLevel ?? dinoLevel(stats);
      if (
        dinoLevel(stats) - 1 > profile.pointBudget ||
        dinoStatKeys.some((key) => stats[key] > 0 && !profile.stats.includes(key))
      )
        throw new BusinessError(
          'GRANT_STATS_INVALID',
          '请按此物种在目标地图的可分配属性点填写。',
          422,
        );
      const grant: DinoGrant = {
        ...newJob(idempotencyKey, scopeId, steamId, actorId),
        kind: 'dino',
        speciesId,
        stats,
        female: input.female,
        level,
        mode: profile.mode,
        stryderRigs,
      };
      await this.db.put('dino-grants', grant, connection);
      await this.control.audit(
        '添加恐龙',
        steamId,
        getDinoGrantSpecies(speciesId)?.name +
          ' Lv.' +
          level +
          ' · ' +
          JSON.stringify({ ...stats, female: input.female, stryderRigs }),
        connection,
      );
      return dinoGrantView(grant);
    });
  }

  async enqueueMaterials(input: MaterialGrantInput): Promise<MaterialGrantView> {
    return this.db.transaction(async (connection) => {
      const { scopeId, steamId, itemIds, quantity, idempotencyKey } = input;
      const { actorId } = await this.grantAccess(scopeId, steamId, true, connection);
      const ids = [...itemIds].sort();
      const existing = await this.db.get('dino-grants', idempotencyKey, connection);
      if (existing) {
        if (
          existing.kind !== 'materials' ||
          existing.actorId !== actorId ||
          existing.scopeId !== scopeId ||
          existing.steamId !== steamId ||
          existing.quantity !== quantity ||
          !isDeepStrictEqual(existing.itemIds, ids)
        )
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '此请求编号已用于另一项发放操作。', 409);
        return materialGrantView(existing);
      }
      const grant: MaterialGrant = {
        ...newJob(idempotencyKey, scopeId, steamId, actorId),
        kind: 'materials',
        itemIds: ids,
        quantity,
      };
      await this.db.put('dino-grants', grant, connection);
      await this.control.audit(
        '添加物资',
        steamId,
        ids.map((id) => getMaterialGrantItem(id)!.name + ' × ' + quantity).join('、'),
        connection,
      );
      return materialGrantView(grant);
    });
  }

  async inspect(input: GrantInspectionInput): Promise<GrantInspectionView> {
    return this.db.transaction(async (connection) => {
      const { scopeId, steamId, kind } = input;
      const { actorId, player } = await this.grantAccess(
        scopeId,
        steamId,
        kind === 'materials-info',
        connection,
      );
      const [instances, samples, previous] = await Promise.all([
        this.db.list('instances', connection),
        this.db.list('player-presence', connection),
        this.db.listBy('dino-grants', 'scopeId', scopeId, connection),
      ]);
      const now = timestamp();
      const cutoff = timestamp(Date.now() - 60000);
      const inScope = new Map(
        instances
          .filter((map) => playerScope(map) === scopeId && map.status === 'running')
          .map((map) => [map.id, map]),
      );
      const latest = samples
        .filter((sample) => {
          const map = inScope.get(sample.instanceId);
          return (
            map &&
            sample.sampledAt >= cutoff &&
            (!map.startedAt || map.startedAt <= sample.sampledAt) &&
            sample.players.some((player) => player.steamId === steamId)
          );
        })
        .sort((a, b) => b.sampledAt.localeCompare(a.sampledAt))[0];
      const target = latest
        ? inScope.get(latest.instanceId)
        : (inScope.get(player.lastMapId ?? '') ??
          (inScope.size === 1 ? [...inScope.values()][0] : undefined));
      if (!target)
        throw new BusinessError(
          'GRANT_TARGET_UNAVAILABLE',
          '无法确定目标地图，请让玩家进入地图后重试。',
          409,
        );
      if (!readyMap(target))
        throw new BusinessError(
          'GRANT_PLUGIN_REQUIRED',
          '请在目标地图安装新版发放插件并启动地图。',
          409,
        );
      const species = input.kind === 'dino-info' ? getDinoGrantSpecies(input.speciesId) : undefined;
      if (
        kind === 'dino-map-info' ||
        species?.mode === 'soul' ||
        species?.id === STRYDER_SPECIES_ID
      ) {
        const feature =
          species?.id === STRYDER_SPECIES_ID
            ? STRYDER_SOUL_GRANTS_FEATURE
            : species?.mapCapExempt
              ? TITAN_SOUL_GRANTS_FEATURE
              : DINO_MAP_RULES_FEATURE;
        const host = await this.db.get('hosts', target.hostId, connection);
        if (!host?.features?.includes(feature))
          throw new BusinessError(
            'DINO_GRANT_AGENT_OUTDATED',
            '请更新目标地图所在的主机助手后读取生物发放规则。',
            409,
          );
      }
      for (const item of previous) {
        if (!isGrantInspection(item)) continue;
        if (item.expiresAt <= now) await this.db.remove('dino-grants', item.id, connection);
        else if (
          item.actorId === actorId &&
          item.steamId === steamId &&
          item.kind === kind &&
          item.status === 'queued'
        )
          await this.db.remove('dino-grants', item.id, connection);
      }
      const inspection: GrantInspection = {
        ...newJob(randomUUID(), scopeId, steamId, actorId),
        ...input,
        targetMapId: target.id,
        mapName: target.name,
        expiresAt: timestamp(Date.now() + 5 * 60000),
      };
      await this.db.put('dino-grants', inspection, connection);
      return inspectionView(inspection);
    });
  }

  async inspection(id: string): Promise<GrantInspectionView> {
    const job = await this.db.get('dino-grants', id);
    if (
      !job ||
      !isGrantInspection(job) ||
      job.expiresAt <= timestamp() ||
      job.actorId !== workspaceContext.getStore()?.actor?.id
    )
      throw new BusinessError('GRANT_INSPECTION_EXPIRED', '读取已过期，请重试。', 404);
    await requireGameAccess(
      this.db,
      job.kind === 'materials-info' ? 'players.material-grant' : 'players.dino-grant',
      job.scopeId,
    );
    return inspectionView(job);
  }

  private async busyMaps(connection: Connection) {
    const [commands, management] = await Promise.all([
      this.db.inStates('commands', lifecycleStates, connection),
      this.db.inStates('management-tasks', ['leased', 'executing'], connection),
    ]);
    return new Set([...commands, ...management].map(({ instanceId }) => instanceId));
  }

  private async mapSample(map: Instance, connection: Connection) {
    const sample = await this.db.get('player-presence', map.id, connection);
    if (
      !sample ||
      sample.sampledAt < timestamp(Date.now() - 60000) ||
      (map.startedAt && sample.sampledAt < map.startedAt)
    )
      return null;
    return sample;
  }

  async poll(hostId: string, instanceIds: string[]): Promise<PlayerGrantTicket | null> {
    if (!instanceIds.length) return null;
    return this.db.transaction(async (connection) => {
      const host = await this.db.get('hosts', hostId, connection);
      if (
        host?.status !== 'online' ||
        host.platform !== 'windows' ||
        !host.features?.includes(PLAYER_GRANTS_FEATURE)
      )
        return null;
      const now = timestamp();
      const jobs = await this.db.inStates(
        'dino-grants',
        ['queued', 'leased', 'executing'],
        connection,
      );
      if (!jobs.length) return null;
      // A started mutation may already be in the inventory. An inspection can be repeated safely.
      for (const job of jobs) {
        if (isGrantInspection(job) && job.expiresAt <= now) {
          job.status = 'failed';
          await this.db.remove('dino-grants', job.id, connection);
          continue;
        }
        if (!expired(job, now)) continue;
        if (job.status === 'leased' || isGrantInspection(job))
          Object.assign(job, requeue(job, now, null));
        else
          Object.assign(job, {
            status: 'uncertain',
            outcome: 'uncertain',
            leaseUntil: null,
            updatedAt: now,
          });
        await this.db.put('dino-grants', job, connection);
      }
      if (
        jobs.some(
          (job) => job.hostId === hostId && (job.status === 'leased' || job.status === 'executing'),
        )
      )
        return null;
      const [instances, busy] = await Promise.all([
        this.db.listBy('instances', 'hostId', hostId, connection),
        this.busyMaps(connection),
      ]);
      const offered = new Set(instanceIds);
      const maps = instances.filter(
        (map) => offered.has(map.id) && readyMap(map) && !busy.has(map.id),
      );
      if (!maps.length) return null;
      const presence = new Map<string, { map: Instance; sampledAt: string }>();
      for (const map of maps) {
        const sample = await this.mapSample(map, connection);
        if (!sample) continue;
        const scope = playerScope(map);
        for (const { steamId } of sample.players) {
          const key = playerKey(scope, steamId);
          const previous = presence.get(key);
          if (!previous || previous.sampledAt < sample.sampledAt)
            presence.set(key, { map, sampledAt: sample.sampledAt });
        }
      }
      for (const job of jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        if (job.status !== 'queued' || (job.retryAt && job.retryAt > now)) continue;
        const requiresUpdatedAgent =
          job.kind === 'dino-map-info' ||
          (job.kind === 'dino-info' && needsUpdatedSoulGrant(job.speciesId)) ||
          (!isGrantInspection(job) &&
            job.kind !== 'materials' &&
            job.mode === 'soul' &&
            needsUpdatedSoulGrant(job.speciesId));
        if (requiresUpdatedAgent && !host.features.includes(DINO_MAP_RULES_FEATURE)) continue;
        if (
          job.kind === 'dino' &&
          job.female !== undefined &&
          !host.features.includes(DINO_GENDER_FEATURE)
        )
          continue;
        const requiresStryderSupport =
          (job.kind === 'dino-info' && job.speciesId === STRYDER_SPECIES_ID) ||
          (job.kind === 'dino' &&
            job.speciesId === STRYDER_SPECIES_ID &&
            (job.mode === 'soul' || Boolean(job.stryderRigs)));
        if (requiresStryderSupport && !host.features.includes(STRYDER_SOUL_GRANTS_FEATURE))
          continue;
        const requiresSoulSupport = isGrantInspection(job)
          ? job.kind === 'dino-info' && getDinoGrantSpecies(job.speciesId)?.mapCapExempt
          : job.kind !== 'materials' && job.mode === 'soul';
        if (requiresSoulSupport && !host.features.includes(TITAN_SOUL_GRANTS_FEATURE)) continue;
        const map = isGrantInspection(job)
          ? maps.find((map) => map.id === job.targetMapId && playerScope(map) === job.scopeId)
          : presence.get(playerKey(job.scopeId, job.steamId))?.map;
        if (!map) continue;
        const credential = await this.db.get('instance-credentials', map.id, connection);
        if (!credential) continue;
        const rconPassword = decryptSecret(credential.rconPassword);
        const leaseId = randomUUID();
        await this.db.put(
          'dino-grants',
          {
            ...job,
            hostId,
            instanceId: map.id,
            leaseId,
            status: 'leased',
            outcome: null,
            leaseUntil: timestamp(Date.parse(now) + 45000),
            updatedAt: now,
          },
          connection,
        );
        const ticket = {
          id: job.id,
          leaseId,
          steamId: job.steamId,
          instanceId: map.id,
          rconPort: map.rconPort,
          rconPassword,
        };
        if (job.kind === 'materials')
          return { ...ticket, kind: job.kind, itemIds: job.itemIds, quantity: job.quantity };
        if (job.kind === 'materials-info')
          return { ...ticket, kind: job.kind, itemIds: job.itemIds };
        if (job.kind === 'dino-info')
          return { ...ticket, kind: job.kind, speciesId: job.speciesId };
        if (job.kind === 'dino-map-info') return { ...ticket, kind: job.kind };
        return {
          ...ticket,
          kind: 'dino',
          speciesId: job.speciesId,
          female: job.female,
          stats: job.stats,
          stryderRigs: job.stryderRigs,
          mode: job.mode,
          level: job.level,
        };
      }
      return null;
    });
  }

  async start(hostId: string, id: string, leaseId: string) {
    return this.db.transaction(async (connection) => {
      const job = await this.db.get('dino-grants', id, connection);
      const now = timestamp();
      if (
        !job ||
        job.hostId !== hostId ||
        job.leaseId !== leaseId ||
        job.status !== 'leased' ||
        !job.instanceId ||
        expired(job, now) ||
        (isGrantInspection(job) && job.expiresAt <= now)
      )
        return { started: false };
      const [map, busy] = await Promise.all([
        this.db.get('instances', job.instanceId, connection),
        this.busyMaps(connection),
      ]);
      if (
        !map ||
        map.hostId !== hostId ||
        playerScope(map) !== job.scopeId ||
        !readyMap(map) ||
        busy.has(map.id)
      ) {
        await this.db.put('dino-grants', requeue(job, now, null), connection);
        return { started: false };
      }
      await this.db.put(
        'dino-grants',
        {
          ...job,
          status: 'executing',
          leaseUntil: timestamp(Date.parse(now) + 120000),
          updatedAt: now,
        },
        connection,
      );
      return { started: true };
    });
  }

  async complete(hostId: string, id: string, receipt: PlayerGrantReceipt) {
    return this.db.transaction(async (connection) => {
      const job = await this.db.get('dino-grants', id, connection);
      if (!job || job.hostId !== hostId || job.leaseId !== receipt.leaseId)
        return { accepted: false };
      const { outcome, amounts, profile, mapRules, stacks, mode } = receipt;
      const preflightOnly =
        job.status === 'leased' &&
        (outcome === 'plugin-unavailable' ||
          (job.kind === 'dino' && outcome === 'gender-plugin-outdated'));
      if (
        !preflightOnly &&
        job.status !== 'executing' &&
        !(job.status === 'uncertain' && outcome !== 'uncertain')
      )
        return { accepted: false };
      const now = timestamp();
      if (
        outcome === 'delivered' &&
        ((job.kind === 'dino-info' && !profile) ||
          (job.kind === 'dino-map-info' && !mapRules) ||
          (job.kind === 'materials-info' && !stacks))
      )
        return { accepted: false };
      if (
        job.kind === 'materials' &&
        ['delivered', 'partial', 'no-items-delivered'].includes(outcome)
      ) {
        if (
          !amounts ||
          amounts.length !== job.itemIds.length ||
          new Set(amounts.map(({ id }) => id)).size !== job.itemIds.length ||
          amounts.some(({ id, delivered }) => !job.itemIds.includes(id) || delivered > job.quantity)
        )
          return { accepted: false };
      }
      if (retryOutcomes.has(outcome) && !isGrantInspection(job)) {
        await this.db.put('dino-grants', requeue(job, now, outcome, 30000), connection);
        return { accepted: true };
      }
      const status =
        outcome === 'delivered' ? 'succeeded' : outcome === 'uncertain' ? 'uncertain' : 'failed';
      if (isGrantInspection(job)) {
        await this.db.put(
          'dino-grants',
          {
            ...job,
            status,
            outcome,
            profile,
            mapRules,
            stacks,
            leaseUntil: null,
            updatedAt: now,
          },
          connection,
        );
      } else if (job.kind === 'materials') {
        await this.db.put(
          'dino-grants',
          {
            ...job,
            status,
            outcome,
            amounts,
            leaseUntil: null,
            updatedAt: now,
          },
          connection,
        );
        await this.control.audit(
          '物资发放回执',
          job.steamId,
          amounts
            ?.map(
              ({ id, delivered }) =>
                getMaterialGrantItem(id)?.name + ' ' + delivered + '/' + job.quantity,
            )
            .join('、') ??
            (outcome === 'material-unavailable' ? '目标地图没有所选物资' : '发放结果待核对'),
          connection,
        );
      } else {
        if (
          outcome === 'partial' ||
          outcome === 'material-unavailable' ||
          outcome === 'no-items-delivered'
        )
          return { accepted: false };
        if (job.mode === 'soul' && outcome === 'delivered' && mode !== 'soul' && mode !== 'spawn')
          return { accepted: false };
        await this.db.put(
          'dino-grants',
          {
            ...job,
            status,
            outcome,
            mode: mode ?? job.mode,
            leaseUntil: null,
            updatedAt: now,
          },
          connection,
        );
        await this.control.audit(
          '恐龙发放回执',
          job.steamId,
          dinoGrantResultLabel(outcome, mode ?? job.mode),
          connection,
        );
      }
      return { accepted: true };
    });
  }
}

@Controller('management/dino-grants')
export class DinoGrantsController {
  constructor(@Inject(DinoGrantsService) private readonly grants: DinoGrantsService) {}

  @Post() enqueue(@Body() body: unknown) {
    return this.grants.enqueue(parse(playerDinoGrantInputSchema, body));
  }

  @Post('materials') materials(@Body() body: unknown) {
    return this.grants.enqueueMaterials(parse(materialGrantInputSchema, body));
  }

  @Post('inspect') inspect(@Body() body: unknown) {
    return this.grants.inspect(parse(grantInspectionInputSchema, body));
  }

  @Get('inspect/:id') inspection(@Param('id') id: string) {
    return this.grants.inspection(parse(z.uuid(), id));
  }
}

@Public()
@UseGuards(AgentGuard)
@Controller('agent/dino-grants')
export class AgentDinoGrantsController {
  constructor(@Inject(DinoGrantsService) private readonly grants: DinoGrantsService) {}

  @Post('poll') poll(@Req() request: AgentRequest, @Body() body: unknown) {
    const { instanceIds } = parse(z.object({ instanceIds: z.array(z.uuid()).max(200) }), body);
    return this.grants.poll(request.agentHostId, instanceIds);
  }

  @Post(':id/start') start(
    @Req() request: AgentRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const { leaseId } = parse(z.object({ leaseId: z.uuid() }), body);
    return this.grants.start(request.agentHostId, parse(z.uuid(), id), leaseId);
  }

  @Post(':id/complete') complete(
    @Req() request: AgentRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.grants.complete(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(playerGrantReceiptSchema, body),
    );
  }
}
