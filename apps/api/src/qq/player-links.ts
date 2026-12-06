import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  defaultPlayerCommandAliases,
  emptyPlayer,
  lotteryPrizeLabel,
  playerCommandAliasesSchema,
  playerKey,
  playerLinkSettingsSchema,
  playerScope,
  resolvePlayerCommand,
  steamIdSchema,
} from '@ark-control/common';
import type {
  Bot,
  PlayerIdentity,
  PlayerPresenceEvent,
  Instance,
  ManagedPlayer,
  NativePlayerCommand,
  PlayerLinkSettings,
  PlayerLinkView,
  QqPlayerBatch,
  QqGroup,
} from '@ark-control/common';
import { z } from 'zod';
import { ControlService } from '@/control';
import { BusinessError, Database } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { ManagementService } from '../management/management.service';
import type { ManagementAction } from '../management/management.service';
import { DinoGrantsService } from '../management/dino-grants';
import { QqClient } from '@/qq/qq.client';
import { findBot, isPlatformBot } from '@/qq/platform-bot';
import { registerBotBusiness } from './businesses';
import { requireGameAccess } from '@/workspaces/access';
import { runInWorkspace, workspaceContext } from '../workspaces/context';
import { mergePlayerMapProfile } from '../management/player-profiles';

const openId = z.string().min(1).max(200);
const qqEvent = z.object({
  id: openId,
  group_openid: openId,
  content: z.string().max(64000),
  timestamp: z.union([z.string().max(80), z.number().finite()]).optional(),
  author: z.object({
    member_openid: openId,
    bot: z.boolean().optional(),
    member_role: z.string().max(30).optional(),
    member_nickname: z.string().max(120).optional(),
    nickname: z.string().max(120).optional(),
    username: z.string().max(120).optional(),
    nick: z.string().max(120).optional(),
  }),
  mentions: z
    .array(
      z.union([
        openId,
        z.object({
          member_openid: openId.optional(),
          user_openid: openId.optional(),
          openid: openId.optional(),
          id: openId.optional(),
        }),
      ]),
    )
    .max(30)
    .nullish(),
});
type QqEvent = z.infer<typeof qqEvent>;

const weekdays = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const economyTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const shortName = (value: string) =>
  value
    .replace(/[\p{Cc}<>@]/gu, '')
    .trim()
    .slice(0, 80);
const hash = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fail = (code: string, message: string) => new BusinessError(code, message, 409);
type RequestedReward = 'welcome' | 'check-in' | 'lottery';
const labels: Record<RequestedReward, string> = {
  welcome: '新手礼包',
  'check-in': '打卡',
  lottery: '抽奖',
};

export function linkedDay(at = new Date()) {
  return weekdays.format(at);
}

export function drawPlayerPrize(prizes: PlayerLinkSettings['lottery'], random = randomInt) {
  const total = prizes.reduce((sum, prize) => sum + prize.weight, 0);
  if (!total) return null;
  let ticket = random(total);
  for (const prize of prizes) {
    ticket -= prize.weight;
    if (ticket < 0) return prize;
  }
  throw new Error('Lottery ticket was outside the configured range');
}

function eventCommand(text: string) {
  return /^\s*(?:(?:<@!?[^\s<>]+>\s*|@[^\s<>]+\s+))*(\/[^\s]+)(?:\s+([^\r\n]*))?$/u.exec(
    text.trim(),
  );
}

function qqNickname(event: QqEvent) {
  return shortName(
    event.author.member_nickname ||
      event.author.nickname ||
      event.author.nick ||
      event.author.username ||
      '',
  );
}

@Injectable()
export class PlayerLinksService implements OnModuleInit, OnModuleDestroy {
  private cleanup?: ReturnType<typeof setInterval>;
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ManagementService) private readonly management: ManagementService,
    @Inject(ControlService) private readonly control: ControlService,
    @Inject(QqClient) private readonly client: QqClient,
    @Inject(DinoGrantsService) private readonly grants: DinoGrantsService,
  ) {}

  onModuleInit() {
    this.cleanup = setInterval(() => {
      void this.db.pruneQqPlayerCommands().catch(() => console.warn('清理群指令回执失败'));
    }, 20 * 60000);
    this.cleanup.unref();
  }

  onModuleDestroy() {
    if (this.cleanup) clearInterval(this.cleanup);
  }

  async settings(scopeId: string, botId?: string): Promise<PlayerLinkView> {
    await requireGameAccess(this.db, 'players.read', scopeId);
    if (botId && !(await findBot(this.db, botId)))
      throw new BusinessError('BOT_NOT_FOUND', '机器人不存在。', 404);
    const owner = workspaceContext.getStore()?.workspace?.role === 'owner';
    const [settings, links, groups] = await Promise.all([
      this.db.get('player-link-settings', scopeId),
      this.db.listBy('player-links', 'scopeId', scopeId),
      owner || botId ? this.db.list('groups') : Promise.resolve([]),
    ]);
    const botForGroup = new Map(groups.map(({ id, botId }) => [id, botId]));
    const configuredBot = settings && botForGroup.get(settings.groupId);
    const otherBot = Boolean(botId && configuredBot && configuredBot !== botId);
    const visibleGroups = owner ? groups.filter((group) => !botId || group.botId === botId) : [];
    const confirmedLinks = links.filter((link) => link.memberOpenId);
    const visibleLinks = confirmedLinks.filter((link) => {
      if (!botId) return true;
      if (otherBot) return false;
      const linkedBot = botForGroup.get(link.groupId);
      return linkedBot === botId || (owner && !linkedBot);
    });
    return {
      settings:
        !otherBot && settings && (!botId || configuredBot || owner)
          ? playerLinkSettingsSchema.parse(settings)
          : null,
      revision: settings?.revision ?? 0,
      otherBot,
      links: visibleLinks.map(({ memberOpenId, ...link }) => ({
        ...link,
        groupAuthorized: Boolean(memberOpenId),
      })),
      groups: visibleGroups.map(({ id, name, groupNumber }) => ({ id, name, groupNumber })),
      canConfigure: owner && (!otherBot || confirmedLinks.length === 0),
    };
  }

  async configure(input: PlayerLinkSettings, botId?: string) {
    const ownWorkspace = workspaceContext.getStore()?.workspace;
    if (ownWorkspace?.role !== 'owner')
      throw new BusinessError('WORKSPACE_FORBIDDEN', '只有服主可以配置群指令和经济权限。', 403);
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'players.write', input.scopeId, connection);
      const group = await this.db.get('groups', input.groupId, connection);
      if (!group || (botId && group.botId !== botId))
        throw fail('QQ_GROUP_REQUIRED', '请选择此机器人已绑定的 QQ 群。');
      if (botId && !(await findBot(this.db, botId, connection)))
        throw new BusinessError('BOT_NOT_FOUND', '机器人不存在。', 404);
      if (
        isPlatformBot(group.botId) &&
        (await this.db.locateQqGroupWorkspace(group.botId, group.openId)) !== ownWorkspace.id
      )
        throw fail('QQ_GROUP_AMBIGUOUS', '该群在平台机器人下需要唯一对应一个工作空间。');
      const scopes = await this.db.listBy('player-link-settings', 'groupId', group.id, connection);
      if (scopes.some((item) => item.scopeId !== input.scopeId))
        throw fail('QQ_GROUP_IN_USE', '这个 QQ 群已经用于其他互通组。');
      const links = await this.db.listBy('player-links', 'scopeId', input.scopeId, connection);
      const enabled = new Set(
        links
          .filter((link) => link.groupId === group.id && link.memberOpenId)
          .map((link) => link.steamId),
      );
      if (input.moderatorSteamIds.some((id) => !enabled.has(id)))
        throw fail('QQ_ADMIN_NOT_LINKED', '只可授权此群里已经绑定的玩家。');
      const previous = await this.db.get('player-link-settings', input.scopeId, connection);
      if ((previous?.revision ?? 0) !== input.revision)
        throw fail('QQ_CONFIG_CHANGED', '群指令配置已更新，请刷新页面后编辑。');
      if (previous && previous.groupId !== input.groupId && links.some((link) => link.memberOpenId))
        throw fail('QQ_GROUP_HAS_LINKS', '请先解除这组旧群的玩家绑定，再更换群。');
      const record = {
        ...input,
        id: input.scopeId,
        revision: input.revision + 1,
        moderatorSteamIds: [...new Set(input.moderatorSteamIds)],
      };
      await this.db.put('player-link-settings', record, connection);
      await registerBotBusiness(this.db, connection, group.botId, 'group-commands');
      if (previous && previous.groupId !== group.id) {
        const oldGroup = await this.db.get('groups', previous.groupId, connection);
        if (oldGroup && oldGroup.botId !== group.botId)
          await registerBotBusiness(this.db, connection, oldGroup.botId, 'group-commands');
      }
      await this.control.audit('更新群指令配置', input.scopeId, group.name, connection);
      return record;
    });
  }

  async unlink(scopeId: string, steamId: string, botId?: string) {
    if (botId && workspaceContext.getStore()?.workspace?.role !== 'owner')
      throw new BusinessError('WORKSPACE_FORBIDDEN', '只有服主可以解除绑定。', 403);
    return this.db.transaction(async (connection) => {
      await requireGameAccess(this.db, 'players.write', scopeId, connection);
      const id = playerKey(scopeId, steamId);
      const settings = await this.db.get('player-link-settings', scopeId, connection);
      if (botId) {
        if (!(await findBot(this.db, botId, connection)))
          throw new BusinessError('BOT_NOT_FOUND', '机器人不存在。', 404);
        const link = await this.db.get('player-links', id, connection);
        const groupId = link?.groupId ?? settings?.groupId;
        const group = groupId && (await this.db.get('groups', groupId, connection));
        if (group && group.botId !== botId)
          throw new BusinessError('GROUP_NOT_FOUND', '这名玩家未绑定此机器人的群。', 404);
      }
      await this.db.remove('player-links', id, connection);
      const previousRevision = settings?.revision ?? 0;
      const revoke = settings?.moderatorSteamIds.includes(steamId) ?? false;
      if (settings && revoke)
        await this.db.put(
          'player-link-settings',
          {
            ...settings,
            revision: previousRevision + 1,
            moderatorSteamIds: settings.moderatorSteamIds.filter(
              (candidate) => candidate !== steamId,
            ),
          },
          connection,
        );
      await this.control.audit('解除玩家 QQ 绑定', steamId, scopeId, connection);
      return { removed: true, previousRevision, revision: previousRevision + Number(revoke) };
    });
  }

  private async observedPlayer(
    instance: Instance,
    identity: PlayerIdentity,
    at: string,
    connection: Connection,
    tribe?: PlayerPresenceEvent['tribe'],
  ) {
    const scopeId = playerScope(instance);
    const key = playerKey(scopeId, identity.steamId);
    const previous = await this.db.get('managed-players', key, connection);
    const observedName = shortName(identity.gameName);
    const latest = !previous?.lastMapId || previous.lastSeenAt <= at;
    const gameName =
      (latest ? observedName || previous?.gameName : previous?.gameName || observedName) ||
      undefined;
    const steamName = shortName(identity.steamName) || previous?.steamName;
    const name = latest
      ? gameName || steamName || previous?.name || identity.steamId
      : previous.name;
    const base = previous ?? emptyPlayer(scopeId, identity.steamId, name);
    const player: ManagedPlayer = {
      ...base,
      name,
      gameName,
      steamName,
      names: [
        ...new Set([
          ...base.names,
          name,
          ...(observedName ? [observedName] : []),
          ...(steamName ? [steamName] : []),
        ]),
      ].slice(-30),
      mapProfiles: mergePlayerMapProfile(base, instance.id, at, {
        gameName: observedName,
        tribe: tribe ? { id: String(tribe.id), name: shortName(tribe.name) } : tribe,
      }),
      ...(latest && tribe !== undefined
        ? {
            tribeId: tribe ? String(tribe.id) : null,
            tribeName: tribe ? shortName(tribe.name) : null,
          }
        : {}),
      ...(latest ? { lastMapId: instance.id, lastSeenAt: at } : {}),
    };
    await this.db.put('managed-players', player, connection);
    return player;
  }

  async recordPresence(instance: Instance, events: PlayerPresenceEvent[]) {
    if (!events.length) return;
    await this.db.transaction(async (connection) => {
      const current = await this.db.get('instances', instance.id, connection);
      if (
        !current ||
        current.hostId !== instance.hostId ||
        playerScope(current) !== playerScope(instance)
      )
        return;
      for (const event of events)
        await this.observedPlayer(current, event.player, event.at, connection, event.tribe);
    });
  }

  async agentBatch(hostId: string, input: QqPlayerBatch) {
    const instance = await this.db.get('instances', input.instanceId);
    if (!instance || instance.hostId !== hostId)
      throw new BusinessError('QQ_COMMAND_TARGET_FORBIDDEN', '主机不能提交其他地图的群指令。', 403);
    const presence: PlayerPresenceEvent[] = [];
    const replies: { id: string; steamId: string; text: string }[] = [];
    const now = Date.now();
    for (const event of input.events) {
      const age = now - Date.parse(event.at);
      if (event.stream === 'presence') {
        if (age <= 20 * 60000 && age >= -3 * 60000) presence.push(event);
        continue;
      }
      const text =
        age > 10 * 60000 || age < -3 * 60000
          ? '本次指令已过期，请重新发送。'
          : await this.gameCommand(instance, event);
      replies.push({ id: event.id, steamId: event.player.steamId, text });
    }
    await this.recordPresence(instance, presence);
    return { replies };
  }

  private async savedReply(
    id: string,
    execute: (connection: Connection) => Promise<string>,
  ): Promise<string> {
    try {
      return await this.db.transaction(async (connection) => {
        const previous = await this.db.get('player-command-replies', id, connection);
        if (previous) return previous.privateUntil ? '请在 QQ 群重新发送绑定指令。' : previous.text;
        const text = await execute(connection);
        await this.db.put(
          'player-command-replies',
          { id, text, createdAt: new Date().toISOString() },
          connection,
        );
        return text;
      });
    } catch (error) {
      if (error instanceof BusinessError) return error.message;
      throw error;
    }
  }

  async gameCommand(instance: Instance, event: NativePlayerCommand) {
    const scopeId = playerScope(instance);
    const { kind } = event;
    if (kind === 'bind') {
      const stored = await this.db.get('player-link-settings', scopeId);
      const alias = stored?.aliases?.bind?.[0] ?? defaultPlayerCommandAliases.bind[0];
      return `在 QQ 群 @机器人 发送 ${alias} ${event.player.steamId}，即可绑定这个 SteamID。`;
    }
    return this.savedReply(hash('game', instance.id, event.id), async (connection) => {
      const current = await this.db.get('instances', instance.id, connection);
      if (!current || current.hostId !== instance.hostId || playerScope(current) !== scopeId)
        throw fail('QQ_COMMAND_TARGET_CHANGED', '地图归属已变化，请重新发送指令。');
      const player = await this.observedPlayer(current, event.player, event.at, connection);
      const stored = await this.db.get('player-link-settings', scopeId, connection);
      if (!stored) return '服主尚未为这张地图配置群指令。';
      const settings = playerLinkSettingsSchema.parse(stored);
      const alias = event.command ?? defaultPlayerCommandAliases[kind][0]!;
      if (resolvePlayerCommand(settings.aliases, alias) !== kind)
        return `指令已更新，可使用 ${settings.aliases[kind].join(' 或 ')}。`;
      if (kind === 'logout') return this.logout(player, connection, current.id);
      if (kind === 'profile') return this.economySummary(player, connection);
      return this.reward(settings, player, kind, connection);
    });
  }

  private async logout(player: ManagedPlayer, connection: Connection, instanceId?: string) {
    await this.management.enqueue(
      {
        kind: 'logout',
        scopeId: player.scopeId,
        steamId: player.steamId,
        instanceId,
        idempotencyKey: randomUUID(),
        reason: '玩家自助下线',
      },
      connection,
    );
    return '已提交下线请求，请稍候再进服。';
  }

  private async economySummary(observed: ManagedPlayer, connection: Connection) {
    const { mode, data: player } = await this.management.playerEconomy(observed, connection);
    const now = Date.now();
    const knownVip = mode === 'independent' || player.vipUpdatedAt !== null;
    const vip = knownVip
      ? player.vip
          .filter((entry) => !entry.expiresAt || Date.parse(entry.expiresAt) > now)
          .map((entry) => shortName(entry.group))
          .join('、') || '普通玩家'
      : '待同步';
    const balance = player.balance === null ? '待同步' : player.balance.toString();
    const result = `VIP ${vip}\n金币余额 ${balance}`;
    const stale = (value: string | null) => !value || now - Date.parse(value) > 120000;
    if (mode === 'independent' || (!stale(player.vipUpdatedAt) && !stale(player.balanceUpdatedAt)))
      return result;
    try {
      await this.change(
        player,
        { kind: 'sync' },
        '玩家联动 · 查询资料',
        hash('profile-sync', player.id, String(Math.floor(now / 120000))),
        connection,
      );
    } catch (error) {
      if (!(error instanceof BusinessError)) throw error;
    }
    return result;
  }

  private async playerDetails(player: ManagedPlayer, connection: Connection) {
    const now = Date.now();
    const maps = (await this.db.list('instances', connection)).filter(
      (instance) => playerScope(instance) === player.scopeId,
    );
    const running = maps.filter((map) => map.status === 'running');
    const samples = await Promise.all(
      running.map((map) => this.db.get('player-presence', map.id, connection)),
    );
    const online = running
      .flatMap((map, index) => {
        const sample = samples[index];
        if (
          !sample ||
          Math.abs(now - Date.parse(sample.sampledAt)) >= 60000 ||
          (map.startedAt && sample.sampledAt < map.startedAt) ||
          !sample.players.some((entry) => entry.steamId === player.steamId)
        )
          return [];
        return [{ map, sampledAt: sample.sampledAt }];
      })
      .sort((a, b) => b.sampledAt.localeCompare(a.sampledAt))[0]?.map;
    const last = maps.find((map) => map.id === player.lastMapId);
    const location = online ?? last;
    const gameName =
      (location && player.mapProfiles?.[location.id]?.gameName?.value) ?? player.gameName;
    const tribes = maps.flatMap((map) => {
      const tribe = player.mapProfiles?.[map.id]?.tribe;
      if (tribe)
        return [
          `${shortName(map.name)} · ${tribe.value ? shortName(tribe.value.name) || tribe.value.id : '无部落'}`,
        ];
      return [];
    });
    return [
      `SteamID ${player.steamId}`,
      `游戏名称 ${shortName(gameName ?? '') || '待采集'}`,
      `${online ? '当前地图' : '下线前地图'} ${location ? shortName(location.name) : '待采集'}`,
      `各地图部落${tribes.length ? `\n${tribes.join('\n')}` : ' 待采集'}`,
      await this.economySummary(player, connection),
    ].join('\n');
  }

  private async reward(
    settings: PlayerLinkSettings,
    player: ManagedPlayer,
    kind: RequestedReward,
    connection: Connection,
  ) {
    const now = new Date();
    const interval = kind === 'check-in' ? settings.checkInIntervalMinutes * 60000 : 0;
    const claim = hash(
      player.id,
      kind,
      kind === 'welcome' ? 'once' : kind === 'check-in' ? 'latest' : linkedDay(now),
    );
    let previous = await this.db.get('player-reward-claims', claim, connection);
    if (kind === 'check-in') {
      previous ??= await this.db.get(
        'player-reward-claims',
        hash(player.id, kind, linkedDay(now)),
        connection,
      );
      if (!previous && interval) {
        // Older versions only stored a calendar-day key for check-in.
        const claims = await this.db.listBy(
          'player-reward-claims',
          'steamId',
          player.steamId,
          connection,
        );
        previous =
          claims
            .filter(
              (row) =>
                row.scopeId === player.scopeId &&
                row.id === hash(player.id, kind, linkedDay(new Date(row.at))),
            )
            .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
      }
    }
    const priorTask = previous?.taskId
      ? await this.db.get('management-tasks', previous.taskId, connection)
      : null;
    const lastClaimAt =
      priorTask?.status === 'succeeded' && priorTask.completedAt && interval
        ? Date.parse(priorTask.completedAt)
        : previous
          ? Date.parse(previous.at)
          : now.getTime();
    const nextCheckIn = lastClaimAt + interval;
    if (
      kind === 'check-in' &&
      previous &&
      (!priorTask || ['succeeded', 'failed', 'cancelled'].includes(priorTask.status)) &&
      (interval
        ? now.getTime() >= nextCheckIn
        : linkedDay(new Date(previous.at)) !== linkedDay(now))
    )
      previous = null;
    if (previous) {
      if (previous.grantId) {
        const grant = await this.db.get('dino-grants', previous.grantId, connection);
        if (grant?.status === 'succeeded') return `今天已经领取 ${previous.prize}。`;
        if (!grant || ['failed', 'uncertain'].includes(grant.status))
          return `抽到的 ${previous.prize} 需要服主在发放记录中核对。`;
        return `已抽到 ${previous.prize}，等待游戏内发放。`;
      }
      if (priorTask?.payload?.shopRewardMultiplier !== undefined && priorTask.status === 'failed') {
        await this.db.remove('player-reward-claims', previous.id, connection);
        return '这次打卡未发放金币。请让服主查看经济流水，处理后可以重新打卡。';
      }
      if (priorTask && (priorTask.status === 'failed' || priorTask.status === 'uncertain'))
        return `${labels[kind]}的发放需要服主在经济流水核对。`;
      if (priorTask && priorTask.status !== 'succeeded')
        return `${labels[kind]}已提交，等待商店到账。`;
      const next = interval ? `下次可在北京时间 ${economyTime.format(nextCheckIn)} 打卡。` : '';
      const awarded =
        typeof priorTask?.result?.amount === 'number' ? priorTask.result.amount : previous.amount;
      return `${labels[kind]}已经领取。${awarded || kind === 'lottery' ? `本次奖励 ${awarded} 金币。` : ''}${next}`;
    }
    const prize = kind === 'lottery' ? drawPlayerPrize(settings.lottery) : null;
    if (kind === 'lottery' && !prize) return '抽奖暂未配置奖励。';
    if (prize && prize.kind !== 'coins') {
      const grantId = await this.grants.enqueueLotteryPrize(
        player.scopeId,
        player.steamId,
        prize,
        connection,
      );
      const name = lotteryPrizeLabel(prize);
      await this.db.put(
        'player-reward-claims',
        {
          id: claim,
          scopeId: player.scopeId,
          steamId: player.steamId,
          amount: 0,
          at: now.toISOString(),
          taskId: null,
          grantId,
          prize: name,
        },
        connection,
      );
      return `抽中 ${name}，已加入发放队列。请在组内地图上线领取。`;
    }
    const shopCheckIn = kind === 'check-in' && settings.checkInSource === 'shop';
    const multiplier = shopCheckIn ? settings.checkInMultiplier : 0;
    const reward =
      kind === 'check-in'
        ? shopCheckIn
          ? 0
          : settings.checkInCoins
        : (prize?.coins ?? settings.welcomeCoins);
    if (kind !== 'lottery' && !reward && !multiplier) return `${labels[kind]}暂未配置奖励。`;
    const task =
      reward > 0 || multiplier > 0
        ? await this.change(
            player,
            {
              kind: 'coins',
              ...(multiplier ? { shopRewardMultiplier: multiplier } : { amount: reward }),
            },
            `玩家联动 · ${labels[kind]}`,
            randomUUID(),
            connection,
          )
        : null;
    await this.db.put(
      'player-reward-claims',
      {
        id: claim,
        scopeId: player.scopeId,
        steamId: player.steamId,
        amount: reward,
        at: now.toISOString(),
        taskId: task?.id ?? null,
      },
      connection,
    );
    if (multiplier) return '打卡已提交，将按当前游戏权限组发放金币，到账以经济流水为准。';
    if (!reward) return '本次未中奖，今天的抽奖机会已使用。';
    return task?.status === 'succeeded'
      ? `获得 ${reward} 金币。`
      : `已提交 ${reward} 金币奖励，到账以经济流水为准。`;
  }

  private async change(
    player: ManagedPlayer,
    action: Pick<ManagementAction, 'kind' | 'amount' | 'group' | 'hours' | 'shopRewardMultiplier'>,
    reason: string,
    idempotencyKey: string,
    connection: Connection,
  ) {
    const [task] = await this.management.enqueue(
      {
        ...action,
        scopeId: player.scopeId,
        steamId: player.steamId,
        idempotencyKey,
        reason,
      },
      connection,
    );
    if (!task) throw fail('REWARD_TARGET_UNAVAILABLE', '当前互通组没有可用的商店执行目标。');
    return task;
  }

  async receiveGroup(bot: Bot, raw: unknown) {
    const parsed = qqEvent.safeParse(raw);
    if (!parsed.success) return;
    const event = parsed.data;
    if (event.author.bot) return;
    const time = event.timestamp;
    if (time !== undefined) {
      const numeric = Number(time);
      const at = Number.isFinite(numeric)
        ? numeric * (numeric < 1e12 ? 1000 : 1)
        : Date.parse(String(time));
      if (Number.isFinite(at) && Math.abs(Date.now() - at) > 10 * 60000) return;
    }
    const match = eventCommand(event.content);
    const command = match?.[1];
    const nickname = qqNickname(event);
    if (!command && !nickname) return;
    const workspaceId = isPlatformBot(bot.id)
      ? await this.db.locateQqGroupWorkspace(bot.id, event.group_openid)
      : workspaceContext.getStore()?.workspaceId;
    if (!workspaceId || (await this.db.get('workspaces', workspaceId))?.status !== 'active') return;
    return runInWorkspace(workspaceId, async () => {
      const group = (await this.db.listBy('groups', 'openId', event.group_openid)).find(
        (group) => group.botId === bot.id,
      );
      if (!group) return;
      const [configured] = await this.db.listBy('player-link-settings', 'groupId', group.id);
      if (!configured) return;
      const groupAliases = playerCommandAliasesSchema.parse(
        configured.aliases ?? defaultPlayerCommandAliases,
      );
      if (!command || !resolvePlayerCommand(groupAliases, command)) {
        if (!nickname) return;
        const links = await this.db.listBy(
          'player-links',
          'memberOpenId',
          event.author.member_openid,
        );
        if (
          links.some(
            (link) =>
              link.groupId === group.id &&
              link.scopeId === configured.scopeId &&
              link.nickname !== nickname,
          )
        )
          await this.db.transaction((connection) =>
            this.receiveNickname(group.id, configured.scopeId, event, nickname, connection),
          );
        return;
      }
      const response = await this.savedReply(hash('qq', bot.id, group.id, event.id), (connection) =>
        this.handleQq(group, event, command, match?.[2]?.trim() ?? '', connection),
      );
      if (response)
        void this.client.reply(bot, event.group_openid, event.id, response).catch(() => {
          console.warn('QQ 玩家指令回复失败', group.id);
        });
    });
  }

  private async receiveNickname(
    groupId: string,
    scopeId: string,
    event: QqEvent,
    nickname: string,
    connection: Connection,
  ) {
    const [actor] = (
      await this.db.listBy('player-links', 'memberOpenId', event.author.member_openid, connection)
    ).filter((link) => link.groupId === groupId && link.scopeId === scopeId);
    if (actor && nickname && actor.nickname !== nickname)
      await this.db.put('player-links', { ...actor, nickname }, connection);
    return actor;
  }

  private async handleQq(
    group: QqGroup,
    event: QqEvent,
    alias: string,
    args: string,
    connection: Connection,
  ) {
    const current = await this.db.get('groups', group.id, connection);
    if (!current || current.botId !== group.botId || current.openId !== group.openId) return '';
    const [stored] = await this.db.listBy('player-link-settings', 'groupId', group.id, connection);
    if (!stored) return '';
    const settings = playerLinkSettingsSchema.parse(stored);
    const command = resolvePlayerCommand(settings.aliases, alias);
    if (!command) return '';
    const nickname = qqNickname(event);
    const actor = await this.receiveNickname(
      group.id,
      settings.scopeId,
      event,
      nickname,
      connection,
    );
    const authorizeHint = `在本群 @机器人 发送 ${settings.aliases.bind[0]} 你的SteamID 即可绑定。`;
    if (command === 'bind') {
      const steamId = steamIdSchema.safeParse(args);
      if (!steamId.success) return authorizeHint;
      if (actor)
        return actor.steamId === steamId.data
          ? `此 QQ 已绑定 SteamID ${actor.steamId}。`
          : '此 QQ 已绑定。更换 SteamID 请联系服主在用户管理中解除原绑定。';
      const id = playerKey(settings.scopeId, steamId.data);
      if ((await this.db.get('player-links', id, connection))?.memberOpenId)
        return '这个 SteamID 已绑定。请联系服主在用户管理中解除原绑定。';
      await this.db.put(
        'player-links',
        {
          id,
          scopeId: settings.scopeId,
          groupId: group.id,
          steamId: steamId.data,
          qqNumber: null,
          nickname: nickname || null,
          memberOpenId: event.author.member_openid,
          boundAt: new Date().toISOString(),
        },
        connection,
      );
      if (settings.moderatorSteamIds.includes(steamId.data))
        await this.db.put(
          'player-link-settings',
          {
            ...settings,
            id: settings.scopeId,
            revision: settings.revision + 1,
            moderatorSteamIds: settings.moderatorSteamIds.filter((id) => id !== steamId.data),
          },
          connection,
        );
      await this.control.audit('绑定玩家 QQ 和 Steam', steamId.data, current.name, connection);
      return `已绑定 SteamID ${steamId.data}，可以使用群内玩家指令。`;
    }
    if (!actor) return authorizeHint;
    if (command === 'logout') {
      if (args) return `发送 ${settings.aliases.logout[0]} 即可下线自己的角色。`;
      const player = await this.db.get('managed-players', actor.id, connection);
      return player ? this.logout(player, connection) : '还没有同步到你的游戏角色。';
    }
    if (
      command === 'profile' ||
      command === 'welcome' ||
      command === 'check-in' ||
      command === 'lottery'
    ) {
      const player = await this.db.get('managed-players', actor.id, connection);
      if (command === 'profile')
        return player ? this.economySummary(player, connection) : 'VIP 待同步\n金币余额 待同步';
      if (!player) return '还没有同步到你的游戏角色。';
      return this.reward(settings, player, command, connection);
    }
    if (event.author.member_role !== 'owner' && !settings.moderatorSteamIds.includes(actor.steamId))
      return '此指令需要管理员权限。';

    const links = (
      await this.db.listBy('player-links', 'scopeId', settings.scopeId, connection)
    ).filter((link) => link.groupId === group.id && link.memberOpenId);
    const mentionIds = new Set(
      event.mentions?.map((mention) =>
        typeof mention === 'string'
          ? mention
          : (mention.member_openid ?? mention.user_openid ?? mention.openid ?? mention.id),
      ) ?? [],
    );
    for (const [, memberId] of args.matchAll(/<@!?([^<>\s]{1,200})>/gu)) mentionIds.add(memberId);
    const mentioned = links.filter(
      (link) => link.memberOpenId && mentionIds.has(link.memberOpenId),
    );
    const tokens = args.split(/\s+/u).filter(Boolean);
    const [first] = tokens;
    const explicitSteamId = steamIdSchema.safeParse(first).data;
    const explicit = links.find((link) => link.steamId === explicitSteamId);
    const selected =
      mentioned.length === 1 && (!explicitSteamId || explicitSteamId === mentioned[0]!.steamId)
        ? mentioned[0]
        : mentioned.length === 0
          ? explicit
          : undefined;

    if (command === 'lookup') {
      const steamId = selected?.steamId ?? (!mentioned.length ? explicitSteamId : undefined);
      if (!steamId)
        return `用法 ${settings.aliases.lookup[0]} @玩家 或 ${settings.aliases.lookup[0]} SteamID。`;
      const player = await this.db.get(
        'managed-players',
        playerKey(settings.scopeId, steamId),
        connection,
      );
      if (!player) return '该玩家资料暂未同步。';
      return this.playerDetails(player, connection);
    }
    if (!selected) return '请 @ 一名在本群绑定的玩家。若 QQ 未传递 @ 信息，可用该玩家的 SteamID。';
    if (command === 'authorize' || command === 'revoke') {
      const moderators = new Set(settings.moderatorSteamIds);
      if (command === 'authorize') moderators.add(selected.steamId);
      else moderators.delete(selected.steamId);
      if (moderators.size > 50) return '管理员人数已达上限。';
      await this.db.put(
        'player-link-settings',
        {
          ...settings,
          id: settings.scopeId,
          revision: settings.revision + 1,
          moderatorSteamIds: [...moderators],
        },
        connection,
      );
      await this.control.audit(
        'QQ 群权限变更',
        selected.steamId,
        `${alias} · ${shortName(group.name)}`,
        connection,
      );
      return command === 'authorize'
        ? '已授予此玩家群指令管理员权限。'
        : '已撤销此玩家的群指令管理员权限。';
    }

    const target = await this.db.get('managed-players', selected.id, connection);
    if (!target) return '该玩家资料暂未同步。';
    const id = hash('qq-award', group.botId, group.id, event.id);
    const reason = `QQ 群发放 · ${shortName(group.name)} · ${actor.steamId}`;
    if (command === 'coins') {
      const amount = Number(tokens.at(-1));
      if (
        !/^\d{1,9}$/.test(tokens.at(-1) ?? '') ||
        !Number.isInteger(amount) ||
        amount < 1 ||
        amount > 100000000
      )
        return `用法 ${settings.aliases.coins[0]} @玩家 金额。`;
      await this.change(target, { kind: 'coins', amount }, reason, id, connection);
      return `已提交给 ${shortName(target.name)} 的 ${amount} 金币发放，到账以经济流水为准。`;
    }
    const vip = tokens.at(-2) ?? '';
    const daysText = tokens.at(-1) ?? '';
    const days = Number(daysText.replace(/天$/u, ''));
    if (
      !/^[A-Za-z0-9_-]{1,40}$/.test(vip) ||
      !/^\d{1,3}天?$/u.test(daysText) ||
      days < 1 ||
      days > 365
    )
      return `用法 ${settings.aliases.vip[0]} @玩家 权限组 天数。例如 ${settings.aliases.vip[0]} @玩家 vip3 30。`;
    await this.change(
      target,
      { kind: 'vip-grant', group: vip, hours: days * 24 },
      reason,
      id,
      connection,
    );
    return `已提交给 ${shortName(target.name)} 的 ${vip} 发放，有效期 ${days} 天。`;
  }
}
