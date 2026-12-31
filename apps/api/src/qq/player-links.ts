import { publishedCheckInTiers } from '../management/check-in';
import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  defaultPlayerCommandAliases,
  mapDisplayOrder,
  mapPublicAddress,
  adminPlayerCommandKinds,
  activeManagement,
  emptyPlayer,
  lotteryPrizeLabel,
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
  ManagementTask,
  QqPlayerBatch,
  QqGroup,
  PlayerCommandKind,
} from '@ark-control/common';
import { z } from 'zod';
import { ControlService } from '@/control';
import { BusinessError, Database } from '@/infrastructure';
import type { Connection } from '@/infrastructure';
import { ManagementService } from '../management/management.service';
import { DinoGrantsService } from '../management/dino-grants';
import { QqClient } from '@/qq/qq.client';
import { findBot, isPlatformBot } from '@/qq/platform-bot';
import { isHelp, playerHelp } from './player-help';
import { registerBotBusiness } from './businesses';
import { requireGameAccess } from '@/workspaces/access';
import { runInWorkspace, workspaceContext } from '../workspaces/context';
import { mergePlayerMapProfile, survivorProfiles } from '../management/player-profiles';
import { activityReply, parseCoins, QqCoinCommands } from './coin-commands';
import type { PlayerCommandResponse } from './coin-commands';

const openId = z.string().min(1).max(200);
const adminCommands = new Set<PlayerCommandKind>(adminPlayerCommandKinds);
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
const bindingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function remainingVipTime(ms: number) {
  const minutes = Math.ceil(ms / 60000);
  return [
    Math.floor(minutes / 1440) + '天',
    (Math.floor(minutes / 60) % 24) + '小时',
    (minutes % 60) + '分钟',
  ]
    .filter((item) => !item.startsWith('0'))
    .join('');
}
function onlineTime(seconds: number) {
  if (!seconds) return '暂无记录（上线后开始记录）';
  return [
    Math.floor(seconds / 3600) + '小时',
    (Math.floor(seconds / 60) % 60) + '分钟',
    Math.floor(seconds % 60) + '秒',
  ]
    .filter((item) => !item.startsWith('0'))
    .join('');
}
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
  return /^\s*(?:(?:<@!?[^\s<>]+>\s*|@[^\s<>]+\s+))*(\/?[a-zA-Z0-9_\-\p{Script=Han}]{1,30})(?:\s+([^\r\n]*))?$/u.exec(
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
    @Inject(QqCoinCommands) private readonly coins: QqCoinCommands,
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
      checkInTiers: await publishedCheckInTiers(this.db, scopeId),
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
      if (Object.values(input.aliases).flat().some(isHelp) || input.suicide.aliases.some(isHelp))
        throw fail('QQ_RESERVED_COMMAND', '帮助是系统保留指令，请更换别名。');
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
      const previous = await this.db.get('player-link-settings', input.scopeId, connection);
      if ((previous?.revision ?? 0) !== input.revision)
        throw fail('QQ_CONFIG_CHANGED', '群指令配置已更新，请刷新页面后编辑。');
      if (previous && previous.groupId !== input.groupId && links.some((link) => link.memberOpenId))
        throw fail('QQ_GROUP_HAS_LINKS', '请先解除这组旧群的玩家绑定，再更换群。');
      const record = {
        ...input,
        id: input.scopeId,
        revision: input.revision + 1,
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
      await this.control.audit('解除玩家 QQ 绑定', steamId, scopeId, connection);
      return { removed: true, previousRevision, revision: previousRevision };
    });
  }

  private async observedPlayer(
    instance: Instance,
    identity: PlayerIdentity,
    at: string,
    connection: Connection,
    tribe?: PlayerPresenceEvent['tribe'],
    character?: PlayerPresenceEvent['character'],
    uploadedCharacterId?: string,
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
    const survivorId = uploadedCharacterId ?? character?.id;
    const recordedTribe = tribe ? { id: String(tribe.id), name: shortName(tribe.name) } : tribe;
    const survivors = survivorId
      ? survivorProfiles(base, {
          id: survivorId,
          name: observedName,
          at,
          mapId: instance.id,
          tribe: recordedTribe,
          uploaded: !!uploadedCharacterId,
        })
      : base.survivors;
    if (uploadedCharacterId) {
      const updated = { ...base, survivors };
      await this.db.put('managed-players', updated, connection);
      return updated;
    }
    const player: ManagedPlayer = {
      ...base,
      survivors,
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
        character,
        tribe: recordedTribe,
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
        await this.observedPlayer(
          current,
          event.player,
          event.at,
          connection,
          event.tribe,
          event.character,
          event.uploadedCharacterId,
        );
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
    execute: (connection: Connection) => Promise<PlayerCommandResponse>,
  ): Promise<{ text: string; taskId?: string }> {
    try {
      return await this.db.transaction(async (connection) => {
        const previous = await this.db.get('player-command-replies', id, connection);
        if (previous)
          return previous.privateUntil ? { text: '请在 QQ 群重新发送绑定指令。' } : previous;
        const response = await execute(connection);
        const reply = typeof response === 'string' ? { text: response } : response;
        await this.db.put(
          'player-command-replies',
          { id, ...reply, createdAt: new Date().toISOString() },
          connection,
        );
        return reply;
      });
    } catch (error) {
      if (error instanceof BusinessError) return { text: error.message };
      throw error;
    }
  }

  async gameCommand(instance: Instance, event: NativePlayerCommand) {
    const scopeId = playerScope(instance);
    const { kind } = event;
    const reply = await this.savedReply(hash('game', instance.id, event.id), async (connection) => {
      const current = await this.db.get('instances', instance.id, connection);
      if (!current || current.hostId !== instance.hostId || playerScope(current) !== scopeId)
        throw fail('QQ_COMMAND_TARGET_CHANGED', '地图归属已变化，请重新发送指令。');
      const stored = await this.db.get('player-link-settings', scopeId, connection);
      if (kind === 'help')
        return playerHelp(
          this.db,
          connection,
          scopeId,
          stored ? playerLinkSettingsSchema.parse(stored) : null,
          'game',
        );
      const player = await this.observedPlayer(current, event.player, event.at, connection);
      if (!stored) return '服主尚未为这张地图配置群指令。';
      const settings = playerLinkSettingsSchema.parse(stored);
      const alias = event.command ?? defaultPlayerCommandAliases[kind][0]!;
      if (resolvePlayerCommand(settings.aliases, alias) !== kind)
        return `指令已更新，可使用 ${settings.aliases[kind].map((name) => '/' + name).join(' 或 ')}。`;
      if (kind === 'red-packet-claim')
        return this.coins.claimPacket(player, connection, current.id);
      if (kind === 'coin-double')
        return this.coins.double(settings, player, event.argument ?? '', connection, current.id);
      return this.reward(settings, player, kind, connection, current.id);
    });
    return reply.text;
  }

  private async logout(player: ManagedPlayer, connection: Connection) {
    await this.management.enqueue(
      {
        kind: 'logout',
        scopeId: player.scopeId,
        steamId: player.steamId,
        idempotencyKey: randomUUID(),
        reason: '玩家自助下线',
      },
      connection,
    );
    return '已提交下线请求，请稍候再进服。';
  }

  private async transfer(
    settings: PlayerLinkSettings,
    player: ManagedPlayer,
    args: string,
    connection: Connection,
    source: { groupId: string; event: QqEvent },
  ) {
    const alias = settings.aliases['coin-transfer'][0];
    const usage = `用法 ${alias} @玩家 金额，也可以填写对方的 SteamID。`;
    const tokens = args.trim().split(/\s+/u);
    const amount = parseCoins(tokens.pop() ?? '');
    if (amount === undefined) return usage;
    const reference = tokens.join(' ');
    let targetSteamId = steamIdSchema.safeParse(reference).data;
    if (!targetSteamId) {
      const mentions = new Set(
        [...reference.matchAll(/<@!?([^<>\s]{1,200})>/gu)].map(([, id]) => id),
      );
      if (mentions.size > 1) return '每次只能转账给一名玩家。';
      const targets = await this.mentionedPlayers(
        source.groupId,
        player.scopeId,
        mentions.size ? mentions : this.mentionIds(source.event),
        connection,
      );
      if (targets.length > 1) return '每次只能转账给一名玩家。';
      targetSteamId = targets[0]?.steamId;
    }
    if (!targetSteamId) return usage;
    const target = await this.db.get(
      'managed-players',
      playerKey(player.scopeId, targetSteamId),
      connection,
    );
    if (!target || target.scopeId !== player.scopeId) return '收款玩家尚未同步到此互通组。';
    return this.coins.transfer(
      player,
      { steamId: target.steamId, name: shortName(target.name) },
      amount,
      connection,
    );
  }

  private playerEconomy(player: ManagedPlayer) {
    const now = Date.now();
    const active = player.vip.filter(
      (entry) => !entry.expiresAt || Date.parse(entry.expiresAt) > now,
    );
    const vip = active.length
      ? active.map((entry) => shortName(entry.group)).join('、')
      : 'Default';
    const duration = active.length
      ? active
          .map((entry) =>
            entry.expiresAt ? remainingVipTime(Date.parse(entry.expiresAt) - now) : '永久',
          )
          .join('、')
      : '永久';
    const balance = player.balance === null ? '待同步' : player.balance.toString();
    const result = { vip, duration, balance };
    return result;
  }

  private async playerDetails(player: ManagedPlayer, connection: Connection, boundAt?: string) {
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
    const steamName = player.steamName;
    const gameName = player.names.filter((name) => name !== steamName).join('，');
    const { vip, duration, balance } = this.playerEconomy(player);
    const profile = location ? player.mapProfiles?.[location.id] : undefined;
    const tribe = profile?.tribe
      ? profile.tribe.value
      : location && location.id === player.lastMapId && player.tribeId
        ? { id: player.tribeId, name: player.tribeName }
        : undefined;
    const unknown = tribe === null ? '无部落' : '待采集';
    const character = profile?.character?.value;
    return [
      '【会员等级】 ' + vip,
      '【VIP时长】 ' + duration,
      '【金币余额】 ' + balance,
      '【角色名字】 ' + (shortName(gameName ?? '') || '待采集'),
      '【角色等级】 ' + (character?.level ?? '待采集'),
      '【部落名称】 ' + (shortName(tribe?.name ?? '') || unknown),
      '【所在地图】 ' +
        (location ? shortName(location.name) : '待采集') +
        '（' +
        (online ? '在线' : '离线') +
        '）',
      '【角色ID】 ' + (character?.id ?? '待采集'),
      '【部落ID】 ' + (tribe?.id ?? unknown),
      '【SteamID】 ' + player.steamId,
      '【Steam名字】 ' + steamName,
      '【累计在线】 ' + onlineTime(player.onlineSeconds),
      '【绑定时间】 ' + (boundAt ? bindingTime.format(new Date(boundAt)) : '未绑定'),
    ].join('\n');
  }

  private async reward(
    settings: PlayerLinkSettings,
    player: ManagedPlayer,
    kind: RequestedReward,
    connection: Connection,
    instanceId?: string,
  ) {
    const now = new Date();
    const interval =
      kind === 'check-in'
        ? settings.checkInIntervalMinutes * 60000
        : kind === 'lottery'
          ? settings.lotteryIntervalMinutes * 60000
          : 0;
    const claim = hash(player.id, kind, kind === 'welcome' ? 'once' : 'latest');
    let previous = await this.db.get('player-reward-claims', claim, connection);
    if (kind !== 'welcome') {
      previous ??= await this.db.get(
        'player-reward-claims',
        hash(player.id, kind, linkedDay(now)),
        connection,
      );
      if (!previous && interval) {
        // Older versions used calendar-day keys for check-in and lottery.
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
    const nextClaimAt = lastClaimAt + interval;
    if (
      kind !== 'welcome' &&
      previous &&
      (!priorTask || ['succeeded', 'failed', 'cancelled'].includes(priorTask.status)) &&
      (interval
        ? now.getTime() >= nextClaimAt
        : linkedDay(new Date(previous.at)) !== linkedDay(now))
    )
      previous = null;
    if (previous) {
      const next = interval
        ? '下次可在北京时间 ' + economyTime.format(nextClaimAt) + ' ' + labels[kind] + '。'
        : '';
      if (previous.grantId) {
        const grant = await this.db.get('dino-grants', previous.grantId, connection);
        if (grant?.status === 'succeeded') return '已领取 ' + previous.prize + '。' + next;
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
      if (priorTask && priorTask.status !== 'succeeded') return `${labels[kind]}已提交，等待结算。`;
      const awarded =
        !priorTask?.payload?.coinActivity && typeof priorTask?.result?.amount === 'number'
          ? priorTask.result.amount
          : previous.amount;
      return `${labels[kind]}已经领取。${awarded || kind === 'lottery' ? `本次奖励 ${awarded} 金币。` : ''}${next}`;
    }
    const prize = kind === 'lottery' ? drawPlayerPrize(settings.lottery) : null;
    if (kind === 'lottery' && !prize) return '抽奖暂未配置奖励。';
    if (prize && settings.lotteryCostCoins > 0) {
      const name = lotteryPrizeLabel(prize);
      const reward = prize.kind === 'coins' ? prize.coins : 0;
      const task = await this.coins.submit(
        player,
        {
          coinActivity: { kind: 'lottery', cost: settings.lotteryCostCoins, reward, prize: name },
        },
        '付费抽奖',
        connection,
        { claimId: claim, instanceId },
      );
      const physicalPrize = prize.kind === 'coins' ? undefined : prize;
      const grantId =
        physicalPrize && task.status === 'succeeded'
          ? await this.grants.enqueueLotteryPrize(
              player.scopeId,
              player.steamId,
              physicalPrize,
              connection,
            )
          : undefined;
      await this.db.put(
        'player-reward-claims',
        {
          id: claim,
          scopeId: player.scopeId,
          steamId: player.steamId,
          amount: reward,
          at: now.toISOString(),
          taskId: task.id,
          prize: name,
          physicalPrize,
          grantId,
        },
        connection,
      );
      const reply = activityReply(task);
      return typeof reply === 'string' && grantId ? reply + '已加入游戏内发放队列。' : reply;
    }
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
    const fixedCheckIn = kind === 'check-in' && settings.checkInSource === 'fixed';
    const multiplier = kind === 'check-in' ? (fixedCheckIn ? 1 : settings.checkInMultiplier) : 0;
    const reward = kind === 'check-in' ? 0 : (prize?.coins ?? settings.welcomeCoins);
    if (kind !== 'lottery' && !reward && !multiplier) return `${labels[kind]}暂未配置奖励。`;
    const task =
      reward > 0 || multiplier > 0
        ? await this.coins.submit(
            player,
            multiplier ? { shopRewardMultiplier: multiplier, fixedCheckIn } : { amount: reward },
            `玩家联动 · ${labels[kind]}`,
            connection,
          )
        : null;
    await this.db.put(
      'player-reward-claims',
      {
        id: claim,
        scopeId: player.scopeId,
        steamId: player.steamId,
        amount: multiplier ? Number(task?.result?.amount ?? 0) : reward,
        at: now.toISOString(),
        taskId: task?.id ?? null,
      },
      connection,
    );
    if (multiplier)
      return task?.status === 'succeeded'
        ? `打卡成功，获得 ${task.result?.amount} 金币。`
        : '打卡未结算，请核对流水。';
    if (!reward)
      return (
        '本次未中奖。下次可在北京时间 ' + economyTime.format(now.getTime() + interval) + ' 抽奖。'
      );
    return task?.status === 'succeeded'
      ? `获得 ${reward} 金币。`
      : `已提交 ${reward} 金币奖励，到账以经济流水为准。`;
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
      const { aliases: groupAliases } = playerLinkSettingsSchema.parse(configured);
      const action = command ? resolvePlayerCommand(groupAliases, command) : undefined;
      if (!command || (!action && !isHelp(command))) {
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
      if (
        action &&
        !isHelp(command) &&
        adminCommands.has(action) &&
        event.author.member_role === undefined
      )
        event.author.member_role = await this.client
          .groupMemberRole(bot, group.openId, event.author.member_openid)
          .catch(() => undefined);
      const response = await this.savedReply(hash('qq', bot.id, group.id, event.id), (connection) =>
        this.handleQq(group, event, command, match?.[2]?.trim() ?? '', connection),
      );
      if (response.text)
        void this.replyToGroup(bot, event, response).catch(() => {
          console.warn('QQ 玩家指令回复失败', group.id);
        });
    });
  }

  private async replyToGroup(
    bot: Bot,
    event: QqEvent,
    response: { text: string; taskId?: string },
  ) {
    let text = response.text;
    if (response.taskId) {
      const deadline = Date.now() + 18_000;
      let task: ManagementTask | null;
      do {
        task = await this.db.get('management-tasks', response.taskId);
        if (!task || !activeManagement(task)) break;
        await delay(750, undefined, { ref: false });
      } while (Date.now() < deadline);
      if (task?.status === 'succeeded' && typeof task.result?.message === 'string')
        text = task.result.message;
      else if (task?.error) text = task.error;
    }
    await this.client.reply(bot, event.group_openid, event.id, text, event.author.member_openid);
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
    if (isHelp(alias)) return playerHelp(this.db, connection, settings.scopeId, settings, 'qq');
    const command = resolvePlayerCommand(settings.aliases, alias);
    if (!command) return '';
    if (command === 'direct') {
      if (args) return '发送 ' + settings.aliases.direct[0] + ' 即可查看本服直连地址。';
      const maps = (await this.db.list('instances', connection))
        .filter((map) => map.status === 'running' && playerScope(map) === settings.scopeId)
        .sort(mapDisplayOrder);
      const hosts = new Map(
        (await this.db.list('hosts', connection)).map((host) => [host.id, host.address]),
      );
      const entries = maps.map((map) => {
        const { sessionName, endpoint } = mapPublicAddress(map, hosts.get(map.hostId));
        return sessionName.replace(/[\r\n]+/gu, ' ') + '\n' + (endpoint ?? '主机未填写服务器 IP');
      });
      return '【本服直连】\n' + (entries.join('\n') || '暂无正在运行的地图。');
    }
    const nickname = qqNickname(event);
    const admin = adminCommands.has(command);
    if (admin && event.author.member_role !== 'owner' && event.author.member_role !== 'admin')
      return '此指令需要 QQ 群主或管理员身份。';
    const operator = (nickname ? nickname + ' · ' : '') + event.author.member_openid;
    if (command === 'red-packet-send')
      return this.coins.sendPacket(settings, args, operator, connection);
    const actor = admin
      ? undefined
      : await this.receiveNickname(group.id, settings.scopeId, event, nickname, connection);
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
      await this.control.audit('绑定玩家 QQ 和 Steam', steamId.data, current.name, connection);
      return `已绑定 SteamID ${steamId.data}，可以使用群内玩家指令。`;
    }
    if (!admin) {
      if (!actor) return authorizeHint;
      const player = await this.db.get('managed-players', actor.id, connection);
      if (command === 'profile')
        return this.playerDetails(
          player ?? emptyPlayer(settings.scopeId, actor.steamId, actor.steamId),
          connection,
          actor.boundAt,
        );
      if (!player) return '还没有同步到你的游戏角色。';
      if (command === 'logout') {
        if (args) return '发送 ' + settings.aliases.logout[0] + ' 即可下线自己的角色。';
        return this.logout(player, connection);
      }
      if (command === 'red-packet-claim')
        return args
          ? '发送 ' + settings.aliases[command][0] + ' 领取红包。'
          : this.coins.claimPacket(player, connection);
      if (command === 'coin-double') return this.coins.double(settings, player, args, connection);
      if (command === 'coin-transfer')
        return this.transfer(settings, player, args, connection, { groupId: group.id, event });
      if (command === 'coin-rob') {
        const targets = await this.mentionedPlayers(
          group.id,
          settings.scopeId,
          this.mentionIds(event),
          connection,
        );
        const target = targets.length === 1 ? targets[0] : undefined;
        if (!target) return '请在指令后 @ 一名在本群绑定的玩家。';
        const victim = await this.db.get('managed-players', target.id, connection);
        if (!victim) return '目标玩家资料暂未同步。';
        return this.coins.rob(settings, player, victim, shortName(victim.name), connection);
      }
      if (command === 'welcome' || command === 'check-in' || command === 'lottery')
        return this.reward(settings, player, command, connection);
      return '';
    }

    const links = await this.mentionedPlayers(group.id, settings.scopeId, undefined, connection);
    const mentionIds = this.mentionIds(event);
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
      if (!player && !selected) return '该玩家资料暂未同步。';
      return this.playerDetails(
        player ?? emptyPlayer(settings.scopeId, steamId, steamId),
        connection,
        selected?.boundAt,
      );
    }
    if (!selected) return '请 @ 一名在本群绑定的玩家。若 QQ 未传递 @ 信息，可用该玩家的 SteamID。';

    const target = await this.db.get('managed-players', selected.id, connection);
    if (!target) return '该玩家资料暂未同步。';
    const id = hash('qq-award', group.botId, group.id, event.id);
    const reason = 'QQ 群发放 · ' + shortName(group.name) + ' · ' + operator;
    if (command === 'coins') {
      const amount = parseCoins(tokens.at(-1) ?? '');
      if (amount === undefined) return `用法 ${settings.aliases.coins[0]} @玩家 金额。`;
      const task = await this.coins.submit(target, { amount }, reason, connection, {
        idempotencyKey: id,
      });
      return task.status === 'succeeded'
        ? `已为 ${shortName(target.name)} 发放 ${amount} 金币。`
        : '金币未结算，请核对流水。';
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
    const [task] = await this.management.enqueue(
      {
        kind: 'vip-grant',
        scopeId: target.scopeId,
        steamId: target.steamId,
        group: vip,
        hours: days * 24,
        idempotencyKey: id,
        reason,
      },
      connection,
    );
    if (task?.status !== 'succeeded')
      throw fail('VIP_GRANT_FAILED', '未能发放 VIP，请核对操作流水。');
    return `已为 ${shortName(target.name)} 发放 ${vip}，增加 ${days} 天。`;
  }

  private mentionIds(event: QqEvent) {
    return new Set(
      event.mentions?.map((mention) =>
        typeof mention === 'string'
          ? mention
          : (mention.member_openid ?? mention.user_openid ?? mention.openid ?? mention.id),
      ) ?? [],
    );
  }

  private async mentionedPlayers(
    groupId: string,
    scopeId: string,
    ids: Set<string | undefined> | undefined,
    connection: Connection,
  ) {
    return (await this.db.listBy('player-links', 'scopeId', scopeId, connection)).filter(
      (link) =>
        link.groupId === groupId && link.memberOpenId && (!ids || ids.has(link.memberOpenId)),
    );
  }
}
