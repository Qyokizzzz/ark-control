import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { playerKey } from '@ark-control/common';
import type { QqGroup } from '@ark-control/common';
import { z } from 'zod';
import { ControlService } from '@/control';
import { BusinessError, Database } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import type { RecordMap } from '@/infrastructure/database';
import { runInWorkspace } from '../workspaces/context';
import { findBot } from '@/qq/platform-bot';
import { steamLoginUrl, verifySteamLogin } from './steam-openid';

export const steamBindingLifetime = 10 * 60_000;
type SteamBinding = RecordMap['player-steam-bindings'];
const expired = () =>
  new BusinessError('STEAM_BINDING_EXPIRED', '验证编号已失效，请回 QQ 群重新发送绑定指令。', 404);
const linked = () =>
  new BusinessError(
    'STEAM_BINDING_CONFLICT',
    '该 QQ 或 SteamID 已绑定，请联系服主解除原绑定。',
    409,
  );

@Injectable()
export class SteamPlayerBindingService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ControlService) private readonly control: ControlService,
  ) {}

  async request(
    group: QqGroup,
    scopeId: string,
    steamId: string,
    sender: { memberOpenId: string; nickname: string | null },
    connection: Connection,
  ) {
    const bot = await findBot(this.db, group.botId, connection);
    if (!bot?.enabled) throw new BusinessError('BOT_NOT_FOUND', '该 QQ 机器人暂不可用。', 404);
    const existing = await this.db.get('player-links', playerKey(scopeId, steamId), connection);
    if (existing?.memberOpenId) throw linked();
    const pending = (
      await this.db.listBy('player-steam-bindings', 'steamId', steamId, connection)
    ).find(
      (item) =>
        item.scopeId === scopeId &&
        item.groupId === group.id &&
        item.groupOpenId === group.openId &&
        item.botId === bot.id &&
        item.appId === bot.appId &&
        item.memberOpenId === sender.memberOpenId &&
        Date.parse(item.expiresAt) > Date.now(),
    );
    if (pending) return pending.id;
    const challenge: SteamBinding = {
      id: randomUUID(),
      scopeId,
      groupId: group.id,
      groupOpenId: group.openId,
      botId: bot.id,
      appId: bot.appId,
      steamId,
      ...sender,
      expiresAt: new Date(Date.now() + steamBindingLifetime).toISOString(),
    };
    await this.db.put('player-steam-bindings', challenge, connection);
    return challenge.id;
  }

  private async pending(id: string, connection?: Connection) {
    const request = await this.db.get('player-steam-bindings', id, connection);
    if (!request || !(Date.parse(request.expiresAt) > Date.now())) throw expired();
    const group = await this.db.get('groups', request.groupId, connection);
    const settings = await this.db.get('player-link-settings', request.scopeId, connection);
    const bot = await findBot(this.db, request.botId, connection);
    if (
      !group ||
      group.botId !== request.botId ||
      group.openId !== request.groupOpenId ||
      !bot?.enabled ||
      bot.appId !== request.appId ||
      settings?.groupId !== group.id
    )
      throw expired();
    return { request, group };
  }

  private async workspace(id: string) {
    if (!z.uuid().safeParse(id).success) throw expired();
    const workspaceId = await this.db.locate('player-steam-bindings', id);
    if (!workspaceId || (await this.db.get('workspaces', workspaceId))?.status !== 'active')
      throw expired();
    return workspaceId;
  }

  async begin(id: string) {
    return runInWorkspace(await this.workspace(id), async () => {
      const { request, group } = await this.pending(id);
      return {
        steamId: request.steamId,
        nickname: request.nickname,
        group: group.name,
        login: steamLoginUrl(id),
      };
    });
  }

  async complete(id: string, query: Record<string, unknown>) {
    return runInWorkspace(await this.workspace(id), async () => {
      const { request: pending } = await this.pending(id);
      await verifySteamLogin(id, pending.steamId, query);

      return this.db.transaction(async (connection) => {
        const { request, group } = await this.pending(id, connection);
        const key = playerKey(request.scopeId, request.steamId);
        const [target, members] = await Promise.all([
          this.db.get('player-links', key, connection),
          this.db.listBy('player-links', 'memberOpenId', request.memberOpenId, connection),
        ]);
        if (
          target?.memberOpenId ||
          members.some(
            (link) => link.scopeId === request.scopeId && link.groupId === request.groupId,
          )
        )
          throw linked();
        await this.db.put(
          'player-links',
          {
            id: key,
            scopeId: request.scopeId,
            groupId: request.groupId,
            steamId: request.steamId,
            qqNumber: null,
            nickname: request.nickname,
            memberOpenId: request.memberOpenId,
            boundAt: new Date().toISOString(),
          },
          connection,
        );
        const pendingForScope = await this.db.listBy(
          'player-steam-bindings',
          'scopeId',
          request.scopeId,
          connection,
        );
        for (const item of pendingForScope)
          if (
            item.steamId === request.steamId ||
            (item.groupId === request.groupId && item.memberOpenId === request.memberOpenId)
          )
            await this.db.remove('player-steam-bindings', item.id, connection);
        await this.control.audit('绑定玩家 QQ 和 Steam', request.steamId, group.name, connection);
        return request.steamId;
      });
    });
  }
}
