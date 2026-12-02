import { Controller, Get, Inject, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { BusinessError, Database, config } from '@/infrastructure';
import { allowed, hostTarget } from '@/workspaces/access';
import { agentPackageOrigin, prepareAgentArchive } from '@/agents/agent-package';

@Controller('agent-package')
export class AgentPackageController {
  constructor(@Inject(Database) private readonly db: Database) {}

  @Get('windows') async windows(@Req() request: Request, @Res() response: Response) {
    if (
      !allowed('hosts.create') &&
      !(await this.db.list('hosts')).some((host) => allowed('hosts.enroll', hostTarget(host.id)))
    )
      throw new BusinessError('WORKSPACE_FORBIDDEN', '你没有接入主机的权限。', 403);
    const update = request.query.variant === 'update';
    const name = update ? 'ArkHostAgent-Windows-x64-update.zip' : 'ArkHostAgent-Windows-x64.zip';
    const fullPath = resolve(config.AGENT_WINDOWS_PACKAGE_PATH);
    const path = update ? join(dirname(fullPath), name) : fullPath;
    const file = await open(path, 'r').catch(() => null);
    if (!file)
      throw new BusinessError(
        'AGENT_PACKAGE_MISSING',
        update
          ? '平台尚未发布主机助手更新包，请选择完整包。'
          : '平台尚未上传 Windows 主机助手安装包。',
        503,
      );
    try {
      let length: number;
      let stream;
      if (update) {
        const info = await file.stat();
        if (!info.isFile() || !info.size)
          throw new BusinessError('AGENT_PACKAGE_INVALID', 'Windows 主机助手更新包格式无效。', 503);
        length = info.size;
        stream = file.createReadStream();
      } else {
        const origin = agentPackageOrigin(config, request.socket.localAddress);
        ({ length, stream } = await prepareAgentArchive(file, origin));
      }
      response.set({
        'Content-Type': 'application/zip',
        'Content-Length': String(length),
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
      });
      await pipeline(stream, response);
    } finally {
      await file.close();
    }
  }
}
