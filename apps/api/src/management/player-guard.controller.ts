import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import {
  guardBatchSchema,
  playerLinkSettingsSchema,
  playerScope,
  playerScopes,
} from '@ark-control/common';
import type { BallisticsEntry, GuardBatch, GuardLogEntry, GuardLogPage } from '@ark-control/common';
import { z } from 'zod';
import { AgentGuard } from '@/agents/agent.guard';
import type { AgentRequest } from '@/agents/agent.guard';
import { Public } from '@/auth';
import { BusinessError, Database, parse } from '@/infrastructure';
import { allowed, gameTarget, requireGameAccess } from '@/workspaces/access';
import { inspectBallistics } from './guard-ballistics';
import { PlayerLinksService } from './player-links';

const scopeSchema = z.string().min(1).max(112);
const steamSchema = z.string().regex(/^765\d{14}$/);
const querySchema = z
  .object({
    scopeId: scopeSchema,
    stream: z.enum(['anomalies', 'ballistics']),
    steamId: steamSchema.or(z.literal('')).default(''),
    before: z.coerce.number().int().positive().optional(),
    beforeId: z.uuid().optional(),
  })
  .refine(({ before, beforeId }) => (before === undefined) === (beforeId === undefined));

@Injectable()
export class PlayerGuardService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PlayerLinksService) private readonly links: PlayerLinksService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      void this.db.pruneGuardEvents(Date.now()).catch(() => console.warn('清理反作弊日志失败'));
    }, 20 * 60000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async scopes() {
    const instances = await this.db.list('instances');
    const permitted = new Set(
      instances
        .filter((instance) => allowed('players.read', gameTarget(instance)))
        .map(playerScope),
    );
    return playerScopes(instances).filter(({ id }) => permitted.has(id));
  }

  async batch(hostId: string, input: GuardBatch) {
    const instance = await this.db.get('instances', input.instanceId);
    if (!instance || instance.hostId !== hostId)
      throw new BusinessError('GUARD_TARGET_FORBIDDEN', '主机不能提交其他地图的记录。', 403);
    const scopeId = playerScope(instance);
    const hasLogs = input.events.some(
      (event) => event.stream === 'anomalies' || event.stream === 'ballistics',
    );
    const links = hasLogs ? await this.db.listBy('player-links', 'scopeId', scopeId) : [];
    const bySteam = new Map(links.map((link) => [link.steamId, link]));
    const presence = [];
    const logs: GuardLogEntry[] = [];
    const replies: { id: string; steamId: string; text: string }[] = [];
    const now = Date.now();
    for (const event of input.events) {
      const age = now - Date.parse(event.at);
      if (event.stream === 'commands') {
        const text =
          age > 10 * 60000 || age < -3 * 60000
            ? '本次指令已过期，请重新发送。'
            : await this.links.gameCommand(instance, event);
        replies.push({ id: event.id, steamId: event.player.steamId, text });
      } else if (event.stream === 'presence') {
        if (age <= 20 * 60000 && age >= -3 * 60000) presence.push(event);
      } else if (age <= (event.stream === 'ballistics' ? 3 : 30) * 86400000 && age >= -3 * 60000) {
        const link = event.player.steamId ? bySteam.get(event.player.steamId) : undefined;
        logs.push({
          ...event,
          scopeId,
          instanceId: instance.id,
          mapName: instance.name,
          qqNumber: link?.qqNumber ?? null,
          qqNickname: link?.nickname ?? null,
        });
      }
    }
    await Promise.all([
      this.db.recordGuardEvents(logs),
      this.links.recordPresence(instance, presence),
    ]);
    return { replies };
  }

  async events(input: z.infer<typeof querySchema>): Promise<GuardLogPage> {
    await requireGameAccess(this.db, 'players.read', input.scopeId);
    const isBallistics = input.stream === 'ballistics';
    const entries = await this.db.guardEvents(
      input.scopeId,
      input.stream,
      input.steamId,
      { at: input.before ?? Date.now() + 3 * 60000, id: input.beforeId ?? '' },
      isBallistics ? 400 : 201,
    );
    const rows = entries.slice(0, 200);
    const last = rows.at(-1);
    const before =
      entries.length > rows.length && last ? { at: Date.parse(last.at), id: last.id } : null;
    if (!isBallistics) return { rows, before, analysis: null };
    type OnMap = BallisticsEntry & { instanceId: string };
    const analysis = inspectBallistics(rows as OnMap[]);
    const current = new Set(rows.map((row) => row.id));
    analysis.signals = inspectBallistics(entries as OnMap[]).signals.filter((signal) =>
      current.has(signal.id),
    );
    return { rows, before, analysis };
  }
}

@Controller('player-guard')
export class PlayerGuardController {
  constructor(
    @Inject(PlayerGuardService) private readonly guard: PlayerGuardService,
    @Inject(PlayerLinksService) private readonly links: PlayerLinksService,
  ) {}

  @Get('scopes') scopes() {
    return this.guard.scopes();
  }
  @Get('logs') logs(@Query() query: unknown) {
    return this.guard.events(parse(querySchema, query));
  }
  @Get('links') settings(@Query('scopeId') scope: unknown) {
    return this.links.settings(parse(scopeSchema, scope));
  }
  @Put('links') configure(@Body() body: unknown) {
    return this.links.configure(parse(playerLinkSettingsSchema, body));
  }
  @Delete('links/:steamId') unlink(
    @Param('steamId') steam: unknown,
    @Query('scopeId') scope: unknown,
  ) {
    return this.links.unlink(parse(scopeSchema, scope), parse(steamSchema, steam));
  }
}

@Public()
@UseGuards(AgentGuard)
@Controller('agent/player-guard')
export class AgentPlayerGuardController {
  constructor(@Inject(PlayerGuardService) private readonly guard: PlayerGuardService) {}
  @Post('batch') batch(@Req() request: AgentRequest, @Body() body: unknown) {
    return this.guard.batch(request.agentHostId, parse(guardBatchSchema, body));
  }
}
