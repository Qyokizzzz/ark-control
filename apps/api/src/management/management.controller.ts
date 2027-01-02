import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  arkShopUiKeySchema,
  shopFileCommand,
  platformRequestSchema,
  platformReceiptSchema,
} from '@ark-control/common';
import { Public } from '@/auth';
import { AgentGuard } from '@/agents/agent.guard';
import type { AgentRequest } from '@/agents/agent.guard';
import { parse, Database } from '@/infrastructure';
import { loadPublicShop } from './public-shop';
import { ManagementService } from '@/management/management.service';
import { BranchUpdatesService } from './branches.service';

const scopeId = z.string().min(1).max(65);
const steamId = z.string().regex(/^765\d{14}$/, 'SteamID 需要为 17 位 SteamID64。');
const group = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const actionSchema = z.object({
  scopeId,
  steamId: steamId.optional(),
  instanceId: z.string().uuid().optional(),
  kind: z.enum(['coins', 'vip-grant', 'vip-revoke', 'ban', 'unban']),
  idempotencyKey: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
  amount: z.number().int().min(-100000000).max(100000000).optional(),
  group: group.optional(),
  hours: z.number().int().min(1).max(87600).optional(),
  ips: z.array(z.ipv4()).max(30).default([]),
  devices: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .max(30)
    .default([]),
  allowSharedIp: z.boolean().default(false),
  expiresAt: z
    .string()
    .datetime()
    .refine((value) => Date.parse(value) > Date.now(), '封禁到期时间需要晚于当前时间。')
    .nullable()
    .optional(),
  banId: z.string().uuid().optional(),
});
@Public()
@Controller('shop-public')
export class PublicShopController {
  constructor(@Inject(Database) private readonly db: Database) {}
  @Get(':groupId')
  @Header('Cache-Control', 'private, no-store')
  catalog(
    @Param('groupId') id: string,
    @Query('steamid') steam?: string,
    @Query('workspace') workspace?: string,
    @Query('vip') vip?: string,
  ) {
    return loadPublicShop(
      this.db,
      parse(z.string().regex(/^[A-Za-z0-9_-]{1,48}$/), id),
      parse(steamId.optional(), steam),
      parse(z.uuid().optional(), workspace),
      steam
        ? undefined
        : parse(
            z
              .string()
              .trim()
              .max(40)
              .regex(/^(?:[a-z][a-z0-9_-]{0,39}|\d+)$/i, '请填写 VIP 等级，例如 vip3 或 svip。')
              .optional(),
            vip,
          ),
    );
  }
}

@Controller('management')
export class ManagementController {
  constructor(
    @Inject(ManagementService) private readonly management: ManagementService,
    @Inject(BranchUpdatesService) private readonly branches: BranchUpdatesService,
  ) {}
  @Post('platform/:id/review') reviewPlatformOrder(@Param('id') id: string, @Body() body: unknown) {
    const input = parse(z.object({ scopeId, outcome: z.enum(['delivered', 'failed']) }), body);
    return this.management.reviewPlatformOrder(parse(z.uuid(), id), input.scopeId, input.outcome);
  }
  @Get('ledger') ledger(@Query() query: unknown) {
    const input = parse(
      z.object({
        scopeId,
        page: z.coerce.number().int().min(1).max(10000000).default(1),
        steamId: steamId.optional(),
        source: z.enum(['admin', 'game']).optional(),
        before: z.string().datetime().optional(),
      }),
      query,
    );
    return this.management.ledger(
      input.scopeId,
      input.page,
      input.steamId ?? '',
      input.source ?? '',
      input.before ?? new Date().toISOString(),
    );
  }
  @Post('branches/:id/retry') retryBranch(@Param('id') id: string) {
    return this.branches.retry(id);
  }
  @Get() state(@Query() query: unknown) {
    const input = parse(
      z.object({
        scopeId: scopeId.optional(),
        q: z.string().max(200).default(''),
        page: z.coerce.number().int().min(1).max(100000).default(1),
        view: z.enum(['players', 'full']).default('full'),
        throughPage: z.literal('1').optional(),
        filter: z.enum(['all', 'online', 'banned', 'vip']).default('all'),
      }),
      query,
    );
    return this.management.state(
      input.scopeId,
      input.q,
      input.page,
      input.filter,
      input.view,
      input.throughPage === '1',
    );
  }
  @Get('platform/balances') balances(@Query() query: unknown) {
    const input = parse(
      z.object({
        scopeId,
        ids: z
          .string()
          .max(450)
          .transform((value) => value.split(','))
          .pipe(z.array(steamId).min(1).max(25)),
      }),
      query,
    );
    return this.management.platformBalances(input.scopeId, input.ids);
  }
  @Post('players') player(@Body() body: unknown) {
    return this.management.player(
      parse(
        z.object({
          scopeId,
          steamId,
          name: z.string().trim().max(120).default(''),
          note: z.string().trim().max(1000).default(''),
        }),
        body,
      ),
    );
  }
  @Post('actions') action(@Body() body: unknown) {
    return this.management.enqueue(parse(actionSchema, body));
  }
  @Get('shop/anomalies') anomalies(@Query('scopeId') scope?: string) {
    return this.management.anomalies(scope ? parse(scopeId, scope) : undefined);
  }
  @Post('shop/anomalies/:id') reviewAnomaly(@Param('id') id: string, @Body() body: unknown) {
    return this.management.reviewAnomaly(
      parse(z.uuid(), id),
      parse(
        z.object({
          scopeId,
          action: z.enum(['confirm', 'waive', 'close', 'refund', 'delivered']),
          amount: z.number().int().min(0).max(100000000).optional(),
          quantity: z.number().int().min(0).max(10000).optional(),
          note: z.string().trim().min(1).max(500),
        }),
        body,
      ),
    );
  }
  @Get('shop/files') files() {
    return this.management.shopLibrary();
  }
  @Get('shop/files/:version') download(@Param('version') version: string) {
    return this.management.shopLibrary({ download: parse(z.uuid(), version) });
  }
  @Post('shop/files') editFiles(@Body() body: unknown) {
    return this.management.shopLibrary(
      parse(z.object({ revision: z.number().int(), command: shopFileCommand }), body),
    );
  }
  @Post('shop/platform') publishPlatform(@Body() body: unknown) {
    const input = parse(
      z.object({
        scopeId,
        revision: z.number().int().positive(),
        reason: z.string().trim().min(1).max(500).optional(),
      }),
      body,
    );
    return this.management.publishPlatform(input.scopeId, input.revision, input.reason);
  }
  @Post('settings') settings(@Body() body: unknown) {
    const input = parse(z.object({ scopeId, vipGroups: z.array(group).min(1).max(20) }), body);
    return this.management.settings(input.scopeId, input.vipGroups);
  }
  @Post('shop') shop(@Body() body: unknown) {
    const input = parse(
      z.object({
        scopeId,
        revision: z.number().int().nonnegative(),
        config: z.record(z.string(), z.json()),
        uiKey: arkShopUiKeySchema.optional(),
      }),
      body,
    );
    return this.management.saveShop(input.scopeId, input.revision, input.config, input.uiKey);
  }
  @Post('tasks/:id/resolve') resolve(@Param('id') id: string, @Body() body: unknown) {
    const input = parse(
      z.object({
        outcome: z.enum(['succeeded', 'failed']),
        evidence: z.string().trim().min(5).max(1000),
      }),
      body,
    );
    return this.management.resolve(id, input.outcome, input.evidence);
  }
  @Post('tasks/:id/cancel') cancel(@Param('id') id: string) {
    return this.management.cancel(id);
  }
}
@Public()
@UseGuards(AgentGuard)
@Controller('agent/management')
export class AgentManagementController {
  constructor(@Inject(ManagementService) private readonly management: ManagementService) {}
  @Get('poll') poll(@Req() request: AgentRequest) {
    const features = String(request.headers['x-ark-agent-features'] ?? '').split(',');
    return this.management.poll(request.agentHostId, features);
  }
  @Get('platform/:instanceId/catalog/:publicationId') platformCatalog(
    @Req() request: AgentRequest,
    @Param('instanceId') id: string,
    @Param('publicationId') publication: string,
  ) {
    return this.management.platformCatalog(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(z.uuid(), publication),
    );
  }
  @Post('platform/:instanceId/catalog/:publicationId/status') platformStatus(
    @Req() request: AgentRequest,
    @Param('instanceId') id: string,
    @Param('publicationId') publication: string,
    @Body() body: unknown,
  ) {
    return this.management.platformCatalog(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(z.uuid(), publication),
      parse(
        z.object({
          error: z.string().max(500).optional(),
        }),
        body,
      ),
    );
  }
  @Post('platform/:instanceId/review') deliveryReview(
    @Req() request: AgentRequest,
    @Param('instanceId') id: string,
    @Body() body: unknown,
  ) {
    const input = parse(
      z.object({ order: platformRequestSchema, error: z.string().max(500) }),
      body,
    );
    return this.management.reportDelivery(
      request.agentHostId,
      parse(z.uuid(), id),
      input.order,
      input.error,
    );
  }
  @Post('platform/:instanceId/request') platformRequest(
    @Req() request: AgentRequest,
    @Param('instanceId') id: string,
    @Body() body: unknown,
  ) {
    return this.management.platformMessage(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(platformRequestSchema, body),
    );
  }
  @Post('platform/:instanceId/receipt') platformReceipt(
    @Req() request: AgentRequest,
    @Param('instanceId') id: string,
    @Body() body: unknown,
  ) {
    return this.management.platformMessage(
      request.agentHostId,
      parse(z.uuid(), id),
      parse(platformReceiptSchema, body),
    );
  }
  @Post('tasks/:id/ack') ack(
    @Req() request: AgentRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.management.acknowledge(
      request.agentHostId,
      id,
      parse(
        z.object({
          status: z.enum(['executing', 'succeeded', 'failed', 'uncertain']),
          result: z.record(z.string(), z.json()).nullable().default(null),
          error: z.string().max(3000).nullable().default(null),
          progress: z.string().max(1000).default(''),
        }),
        body,
      ),
    );
  }
  @Post('presence') presence(@Req() request: AgentRequest, @Body() body: unknown) {
    const input = parse(
      z.object({
        samples: z
          .array(
            z.object({
              instanceId: z.string().uuid(),
              sampledAt: z.string().datetime(),
              source: z.enum(['rcon', 'bridge']),
              players: z
                .array(
                  z.object({
                    steamId,
                    name: z.string().max(120),
                    ip: z.ipv4().optional(),
                    tribeId: z.string().max(50).optional(),
                    tribeName: z.string().max(150).optional(),
                  }),
                )
                .max(500),
            }),
          )
          .max(200),
      }),
      body,
    );
    return this.management.presence(request.agentHostId, input.samples);
  }
}
