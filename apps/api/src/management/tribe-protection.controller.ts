import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import {
  TRIBE_PROTECTION_FEATURE,
  tribeProtectionIssue,
  tribeProtectionSchema,
} from '@ark-control/common';
import type { TribeProtectionView } from '@ark-control/common';
import { z } from 'zod';
import { BusinessError, Database, parse } from '@/infrastructure';
import { requireMapAccess } from '@/workspaces/access';

@Controller('tribe-protection')
export class TribeProtectionController {
  constructor(@Inject(Database) private readonly db: Database) {}
  private async requireReady(id: string, connection?: import('@/infrastructure').Connection) {
    const map = await requireMapAccess(this.db, 'maps.configure', id, connection);
    const host = await this.db.get('hosts', map.hostId, connection);
    if (!host?.lastSeenAt || Date.now() - Date.parse(host.lastSeenAt) > 30000)
      throw new BusinessError('TRIBE_AGENT_OFFLINE', '主机助手已离线，请恢复连接后重试。', 409);
    if (!host.features?.includes(TRIBE_PROTECTION_FEATURE))
      throw new BusinessError(
        'TRIBE_AGENT_UNSUPPORTED',
        '主机尚未上报部落保护能力，请更新或重启 Agent 后刷新页面。',
        409,
      );
    const issue = tribeProtectionIssue(map);
    if (issue) throw new BusinessError('TRIBE_PLUGIN_UNAVAILABLE', issue, 409);
  }
  @Get(':instanceId')
  async read(@Param('instanceId') raw: string): Promise<TribeProtectionView> {
    const id = parse(z.uuid(), raw);
    await this.requireReady(id);
    const config = await this.db.get('tribe-protection', id);
    const tribes = (await this.db.listBy('tribes', 'instanceId', id)).map(({ tribeId, name }) => ({
      tribeId,
      name,
    }));
    return {
      revision: config?.revision ?? 0,
      rules: config?.rules ?? [],
      tribes,
    };
  }
  @Put(':instanceId')
  save(@Param('instanceId') raw: string, @Body() body: unknown) {
    const id = parse(z.uuid(), raw);
    const input = parse(tribeProtectionSchema, body);
    return this.db.transaction(async (connection) => {
      await this.requireReady(id, connection);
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
