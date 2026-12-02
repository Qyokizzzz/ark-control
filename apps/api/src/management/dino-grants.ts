import { Body, Controller, Inject, Injectable, Param, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  DINO_GRANT_FEATURE,
  DINO_GRANT_PLUGIN,
  dinoGrantInputSchema,
  dinoGrantOutcomeLabels,
  dinoGrantReceiptSchema,
  dinoLevel,
  getDinoGrantSpecies,
  playerKey,
  playerScope,
} from '@ark-control/common';
import type {
  DinoGrant,
  DinoGrantInput,
  DinoGrantOutcome,
  DinoGrantReceipt,
  DinoGrantTicket,
  DinoGrantView,
  Instance,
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
const retryOutcomes = new Set<DinoGrantOutcome>([
  'offline',
  'inventory-full',
  'not-ready',
  'plugin-unavailable',
]);
const timestamp = (value = Date.now()) => new Date(value).toISOString();
const readyMap = (map: Instance) =>
  map.status === 'running' && !!map.pid && map.plugins?.installed.includes(DINO_GRANT_PLUGIN);
const expired = (grant: DinoGrant, now: string) =>
  grant.leaseUntil !== null && grant.leaseUntil <= now;

export function dinoGrantView(grant: DinoGrant, now = timestamp()): DinoGrantView {
  const { id, steamId, speciesId, level, status, outcome, createdAt, updatedAt } = grant;
  const stale = status === 'executing' && expired(grant, now);
  return {
    id,
    steamId,
    speciesId,
    level,
    createdAt,
    updatedAt,
    status: stale ? 'uncertain' : status,
    outcome: stale ? 'uncertain' : outcome,
  };
}

function requeue(
  grant: DinoGrant,
  now: string,
  outcome: DinoGrantOutcome | null,
  delay = 0,
): DinoGrant {
  return {
    ...grant,
    status: 'queued',
    outcome,
    hostId: null,
    instanceId: null,
    leaseId: null,
    leaseUntil: null,
    retryAt: delay ? timestamp(Date.parse(now) + delay) : null,
    updatedAt: now,
  };
}

@Injectable()
export class DinoGrantsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ControlService) private readonly control: ControlService,
  ) {}

  async enqueue(input: DinoGrantInput): Promise<DinoGrantView> {
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'players.dino-grant', input.scopeId, connection);
      const actorId = workspaceContext.getStore()?.actor?.id;
      if (!actorId) throw new BusinessError('UNAUTHORIZED', '请重新登录。', 401);
      const player = await this.db.get(
        'managed-players',
        playerKey(input.scopeId, input.steamId),
        connection,
      );
      if (!player) throw new BusinessError('PLAYER_NOT_FOUND', '当前互通组没有此玩家。', 404);
      const { scopeId, steamId, speciesId, stats, levelCap, idempotencyKey } = input;
      const existing = await this.db.get('dino-grants', idempotencyKey, connection);
      if (existing) {
        if (
          existing.actorId !== actorId ||
          existing.scopeId !== scopeId ||
          existing.steamId !== steamId ||
          existing.speciesId !== speciesId ||
          existing.levelCap !== levelCap ||
          !isDeepStrictEqual(existing.stats, stats)
        )
          throw new BusinessError('IDEMPOTENCY_CONFLICT', '此请求编号已用于另一项发放操作。', 409);
        return dinoGrantView(existing);
      }
      const now = timestamp();
      const grant: DinoGrant = {
        id: idempotencyKey,
        scopeId,
        steamId,
        speciesId,
        stats,
        levelCap,
        actorId,
        level: dinoLevel(stats),
        status: 'queued',
        outcome: null,
        hostId: null,
        instanceId: null,
        leaseId: null,
        leaseUntil: null,
        retryAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.db.put('dino-grants', grant, connection);
      await this.control.audit(
        '添加恐龙',
        steamId,
        getDinoGrantSpecies(speciesId)?.name + ' Lv.' + grant.level + ' · ' + JSON.stringify(stats),
        connection,
      );
      return dinoGrantView(grant);
    });
  }

  private async busyMaps(connection: Connection) {
    const [commands, management] = await Promise.all([
      this.db.inStates('commands', lifecycleStates, connection),
      this.db.inStates('management-tasks', ['leased', 'executing'], connection),
    ]);
    return new Set([...commands, ...management].map(({ instanceId }) => instanceId));
  }

  async poll(hostId: string, instanceIds: string[]): Promise<DinoGrantTicket | null> {
    if (!instanceIds.length) return null;
    return this.db.transaction(async (connection) => {
      const host = await this.db.get('hosts', hostId, connection);
      if (
        host?.status !== 'online' ||
        host.platform !== 'windows' ||
        !host.features?.includes(DINO_GRANT_FEATURE)
      )
        return null;
      const now = timestamp();
      const jobs = await this.db.inStates(
        'dino-grants',
        ['queued', 'leased', 'executing'],
        connection,
      );
      if (!jobs.length) return null;
      // A lease may be reassigned. A started grant may already be in the inventory.
      for (const job of jobs) {
        if (!expired(job, now)) continue;
        if (job.status === 'leased') Object.assign(job, requeue(job, now, null));
        else if (job.status === 'executing')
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
      const cutoff = timestamp(Date.parse(now) - 60000);
      const playersByScope = new Map<string, Map<string, { map: Instance; sampledAt: string }>>();
      for (const map of maps) {
        const sample = await this.db.get('player-presence', map.id, connection);
        if (
          !sample ||
          sample.sampledAt < cutoff ||
          (map.startedAt && sample.sampledAt < map.startedAt)
        )
          continue;
        const scope = playerScope(map);
        const players = playersByScope.get(scope) ?? new Map();
        for (const { steamId } of sample.players) {
          const previous = players.get(steamId);
          if (!previous || previous.sampledAt < sample.sampledAt)
            players.set(steamId, { map, sampledAt: sample.sampledAt });
        }
        playersByScope.set(scope, players);
      }
      for (const job of jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
        if (job.status !== 'queued' || (job.retryAt && job.retryAt > now)) continue;
        const entry = playersByScope.get(job.scopeId)?.get(job.steamId);
        if (!entry) continue;
        const { map } = entry;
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
        return {
          id: job.id,
          leaseId,
          steamId: job.steamId,
          speciesId: job.speciesId,
          stats: job.stats,
          levelCap: job.levelCap,
          instanceId: map.id,
          rconPort: map.rconPort,
          rconPassword,
        };
      }
      return null;
    });
  }

  async start(hostId: string, id: string, leaseId: string) {
    return this.db.transaction(async (connection) => {
      const grant = await this.db.get('dino-grants', id, connection);
      const now = timestamp();
      if (
        !grant ||
        grant.hostId !== hostId ||
        grant.leaseId !== leaseId ||
        grant.status !== 'leased' ||
        !grant.instanceId ||
        expired(grant, now)
      )
        return { started: false };
      const [map, busy] = await Promise.all([
        this.db.get('instances', grant.instanceId, connection),
        this.busyMaps(connection),
      ]);
      if (
        !map ||
        map.hostId !== hostId ||
        playerScope(map) !== grant.scopeId ||
        !readyMap(map) ||
        busy.has(map.id)
      ) {
        await this.db.put('dino-grants', requeue(grant, now, null), connection);
        return { started: false };
      }
      await this.db.put(
        'dino-grants',
        {
          ...grant,
          status: 'executing',
          leaseUntil: timestamp(Date.parse(now) + 120000),
          updatedAt: now,
        },
        connection,
      );
      return { started: true };
    });
  }

  async complete(hostId: string, id: string, { leaseId, outcome }: DinoGrantReceipt) {
    return this.db.transaction(async (connection) => {
      const grant = await this.db.get('dino-grants', id, connection);
      if (!grant || grant.hostId !== hostId || grant.leaseId !== leaseId)
        return { accepted: false };
      const preflightOnly = grant.status === 'leased' && outcome === 'plugin-unavailable';
      if (
        !preflightOnly &&
        grant.status !== 'executing' &&
        !(grant.status === 'uncertain' && outcome !== 'uncertain')
      )
        return { accepted: false };
      const now = timestamp();
      if (retryOutcomes.has(outcome)) {
        await this.db.put('dino-grants', requeue(grant, now, outcome, 30000), connection);
      } else {
        const status =
          outcome === 'delivered' ? 'succeeded' : outcome === 'uncertain' ? 'uncertain' : 'failed';
        await this.db.put(
          'dino-grants',
          { ...grant, status, outcome, leaseUntil: null, updatedAt: now },
          connection,
        );
        await this.control.audit(
          '恐龙发放回执',
          grant.steamId,
          dinoGrantOutcomeLabels[outcome],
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
    return this.grants.enqueue(parse(dinoGrantInputSchema, body));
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
      parse(dinoGrantReceiptSchema, body),
    );
  }
}
