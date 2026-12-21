import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import { tribeProtectionSchema } from '@ark-control/common';
import type { TribeProtectionView } from '@ark-control/common';
import { z } from 'zod';
import { BusinessError, Database, parse } from '@/infrastructure';
import { requireMapAccess } from '@/workspaces/access';

@Controller('tribe-protection')
export class TribeProtectionController {
  constructor(@Inject(Database) private readonly db: Database) {}
  @Get(':instanceId')
  async read(@Param('instanceId') raw: string): Promise<TribeProtectionView> {
    const id = parse(z.uuid(), raw);
    await requireMapAccess(this.db, 'maps.configure', id);
    const config = await this.db.get('tribe-protection', id);
    const tribes = (await this.db.listBy('tribes', 'instanceId', id)).map(({ tribeId, name }) => ({
      tribeId,
      name,
    }));
    return { revision: config?.revision ?? 0, rules: config?.rules ?? [], tribes };
  }
  @Put(':instanceId')
  save(@Param('instanceId') raw: string, @Body() body: unknown) {
    const id = parse(z.uuid(), raw);
    const input = parse(tribeProtectionSchema, body);
    return this.db.transaction(async (connection) => {
      await requireMapAccess(this.db, 'maps.configure', id, connection);
      const current = await this.db.get('tribe-protection', id, connection);
      if ((current?.revision ?? 0) !== input.revision)
        throw new BusinessError(
          'TRIBE_PROTECTION_CHANGED',
          '保护规则已更新，请刷新后重新编辑。',
          409,
        );
      const value = { id, revision: input.revision + 1, rules: input.rules };
      await this.db.put('tribe-protection', value, connection);
      return value;
    });
  }
}
