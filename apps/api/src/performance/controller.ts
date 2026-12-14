import { Controller, Get, Header, Inject, Param, Query } from '@nestjs/common';
import { instanceTarget, eventTags, stallLevels } from '@ark-control/common';
import { localDate } from './rollup';
import { z } from 'zod';
import { BusinessError, Database, parse } from '@/infrastructure';
import { allowed } from '../workspaces/access';
import { PerformanceHistory } from './history';

@Controller('performance')
export class PerformanceController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(PerformanceHistory) private readonly history: PerformanceHistory,
  ) {}

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async report(@Param('id') id: string) {
    const { maps, selected } = await this.view(id);
    return this.history.read(this.db.workspaceId, maps, selected);
  }

  @Get(':id/history')
  @Header('Cache-Control', 'no-store')
  async replay(@Param('id') id: string, @Query() input: unknown) {
    const { key } = await this.view(id);
    const { hour } = parse(z.object({ hour: z.coerce.number().int().positive().max(1e7) }), input);
    return this.history.archive?.replay(key, hour) ?? { history: [], resolutionSeconds: 5 };
  }

  @Get(':id/events')
  @Header('Cache-Control', 'no-store')
  async events(@Param('id') id: string, @Query() input: unknown) {
    const { key } = await this.view(id);
    const query = parse(
      z.object({
        day: z.iso.date().default(localDate(Date.now())),
        page: z.coerce.number().int().min(1).max(5000).default(1),
        q: z.string().trim().max(80).optional(),
        tag: z.enum(Object.keys(eventTags)).optional(),
        level: z.enum(Object.keys(stallLevels)).optional(),
      }),
      input,
    );
    return this.history.archive?.events(key, query) ?? { items: [], total: 0 };
  }

  private async view(id: string) {
    const selected = parse(z.uuid(), id);
    const maps = (await this.db.list('instances')).filter((map) =>
      allowed('maps.read', instanceTarget(map)),
    );
    const target = maps.find((map) => map.id === selected);
    if (!target) throw new BusinessError('NOT_FOUND', '当前工作空间没有可查看的这张地图。', 404);
    return { maps, selected, key: [this.db.workspaceId, target.hostId, selected].join('/') };
  }
}
