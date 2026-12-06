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
import { playerLinkSettingsSchema, qqPlayerBatchSchema, steamIdSchema } from '@ark-control/common';
import { z } from 'zod';
import { AgentGuard } from '@/agents/agent.guard';
import type { AgentRequest } from '@/agents/agent.guard';
import { Public } from '@/auth';
import { BusinessError, Database, parse } from '@/infrastructure';
import { readablePlayerScopes } from '@/workspaces/player-scopes';
import { findBot } from './platform-bot';
import { PlayerLinksService } from './player-links';

const scopeId = z.string().min(1).max(112);

@Controller('bots/:botId/group-commands')
export class QqPlayerCommandsController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PlayerLinksService) private readonly links: PlayerLinksService,
  ) {}

  @Get('scopes') async scopes(@Param('botId') id: string) {
    if (!(await findBot(this.db, id)))
      throw new BusinessError('BOT_NOT_FOUND', '机器人不存在。', 404);
    return readablePlayerScopes(this.db);
  }

  @Get('settings') settings(@Param('botId') id: string, @Query('scopeId') scope: unknown) {
    return this.links.settings(parse(scopeId, scope), id);
  }

  @Put('settings') configure(@Param('botId') id: string, @Body() body: unknown) {
    return this.links.configure(parse(playerLinkSettingsSchema, body), id);
  }

  @Delete('links/:steamId') unlink(
    @Param('botId') id: string,
    @Param('steamId') steam: unknown,
    @Query('scopeId') scope: unknown,
  ) {
    return this.links.unlink(parse(scopeId, scope), parse(steamIdSchema, steam), id);
  }
}

@Controller('management/players/:steamId/qq-binding')
export class ManagedPlayerQqBindingController {
  constructor(@Inject(PlayerLinksService) private readonly links: PlayerLinksService) {}

  @Delete() unlink(@Param('steamId') steam: unknown, @Query('scopeId') scope: unknown) {
    return this.links.unlink(parse(scopeId, scope), parse(steamIdSchema, steam));
  }
}

@Public()
@UseGuards(AgentGuard)
@Controller('agent/qq-commands')
export class AgentQqPlayerCommandsController {
  constructor(@Inject(PlayerLinksService) private readonly links: PlayerLinksService) {}
  @Post('batch') ingest(@Req() request: AgentRequest, @Body() body: unknown) {
    return this.links.agentBatch(request.agentHostId, parse(qqPlayerBatchSchema, body));
  }
}
