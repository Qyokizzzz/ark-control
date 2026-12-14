import { Controller, Get, Header, Inject, Param } from '@nestjs/common';
import { instanceTarget } from '@ark-control/common';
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
    const selected = parse(z.uuid(), id);
    const maps = (await this.db.list('instances')).filter((map) =>
      allowed('maps.read', instanceTarget(map)),
    );
    if (!maps.some((map) => map.id === selected))
      throw new BusinessError('NOT_FOUND', '当前工作空间没有可查看的这张地图。', 404);
    return this.history.read(this.db.workspaceId, maps, selected);
  }
}
