import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Bot, Instance, NativePlayerCommand, PlayerPresenceEvent } from '@ark-control/common';
import {
  defaultPlayerCommandAliases,
  gameConfigSchema,
  gamePlayerCommands,
  defaultPlayerSuicideSettings,
  playerCommandAliasesSchema,
  playerKey,
  playerLinkSettingsSchema,
} from '@ark-control/common';
import { runInWorkspace } from '../workspaces/context';

vi.mock('@/infrastructure', () => ({
  appOrigin: 'https://ark.example.test',
  Database: class {},
  BusinessError: class extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock('@/control', () => ({ ControlService: class {} }));
vi.mock('../management/management.service', () => ({ ManagementService: class {} }));
vi.mock('../management/dino-grants', () => ({ DinoGrantsService: class {} }));
vi.mock('@/qq/qq.client', () => ({ QqClient: class {} }));
vi.mock('@/qq/platform-bot', () => ({
  isPlatformBot: () => false,
  findBot: (_db: unknown, id: string) => ({ id, appId: 'QQ-APP-1', enabled: true }),
}));
vi.mock('@/workspaces/access', () => ({ requireGameAccess: vi.fn() }));

import { drawPlayerPrize, linkedDay, PlayerLinksService } from './player-links';
import { QqCoinCommands } from './coin-commands';
const instance = {
  id: randomUUID(),
  hostId: randomUUID(),
  clusterId: '测试组',
  name: '孤岛',
  status: 'running',
} as Instance;
const scopeId = 'cluster:' + instance.clusterId;
const group = { id: randomUUID(), botId: randomUUID(), openId: 'GROUP-1', name: '测试群' };
const bot = { id: group.botId, enabled: true } as Bot;
const steamId = '76561198000000001';
const ownerSteamId = '76561198000000002';
const workspace = { id: randomUUID(), status: 'active' };

function fixture() {
  type Record = { id: string; [field: string]: unknown };
  const rows = new Map<string, Record>();
  let written = Promise.resolve();
  const db = {
    get: async (kind: string, id: string) => rows.get(kind + '/' + id) ?? null,
    list: async (kind: string) =>
      [...rows].filter(([key]) => key.startsWith(kind + '/')).map(([, row]) => row),
    put: async (kind: string, value: Record) => {
      rows.set(kind + '/' + value.id, value);
    },
    remove: async (kind: string, id: string) => {
      rows.delete(kind + '/' + id);
    },
    listBy: async (kind: string, property: string, value: string) =>
      [...rows]
        .filter(([key, row]) => key.startsWith(kind + '/') && row[property] === value)
        .map(([, row]) => row),
    transaction: <T>(operation: (connection: object) => Promise<T>) => {
      const next = written.then(() => operation({}));
      written = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };
  const enqueue = vi.fn().mockResolvedValue([{ id: 'task', status: 'succeeded' }]);
  const reply = vi.fn().mockResolvedValue('sent');
  const groupMemberRole = vi.fn().mockResolvedValue(undefined);
  const management = {
    enqueue,
    playerEconomy: async (data: unknown) => ({ mode: 'arkshop', data }),
  };
  const enqueueLotteryPrize = vi.fn().mockResolvedValue('grant');
  const control = { audit: vi.fn().mockResolvedValue(undefined) };
  const service = new PlayerLinksService(
    db as never,
    management as never,
    control as never,
    { reply, groupMemberRole } as never,
    { enqueueLotteryPrize } as never,
    new QqCoinCommands(db as never, management as never, control as never),
  );
  const game = (kind: NativePlayerCommand['kind'], command?: string, argument?: string) =>
    service.gameCommand(instance, {
      id: randomUUID(),
      at: new Date().toISOString(),
      stream: 'commands',
      kind,
      command,
      argument,
      player: { steamId, steamName: 'Steam', gameName: '角色' },
    });
  const message = (
    content: string,
    member = 'MEMBER-1',
    role?: string,
    id = randomUUID(),
    groupId = group.openId,
    memberNickname?: string,
    mentions?: string[],
  ) =>
    runInWorkspace(workspace.id, () =>
      service.receiveGroup(bot, {
        id,
        content,
        group_openid: groupId,
        author: {
          member_openid: member,
          member_role: role,
          member_nickname: memberNickname,
          username: 'QQ昵称',
        },
        mentions,
      }),
    );
  const observe = (
    map = instance,
    gameName = '角色',
    tribe?: PlayerPresenceEvent['tribe'],
    at = new Date().toISOString(),
  ) =>
    service.recordPresence(map, [
      {
        id: randomUUID(),
        stream: 'presence',
        at,
        tribe,
        player: { steamId, steamName: 'Steam', gameName },
      },
    ]);
  return {
    db,
    enqueue,
    reply,
    groupMemberRole,
    game,
    message,
    control,
    enqueueLotteryPrize,
    service,
    observe,
  };
}

describe('QQ player link and economy', () => {
  let env: ReturnType<typeof fixture>;
  beforeEach(async () => {
    env = fixture();
    await env.db.put('instances', { ...instance });
    await env.db.put('workspaces', workspace);
    await env.db.put('groups', group);
    await env.db.put('player-link-settings', {
      id: scopeId,
      scopeId,
      groupId: group.id,
      welcomeCoins: 50000,
      checkInCoins: 100,
      lottery: [{ coins: 0, weight: 1 }],
    });
    await env.db.put('management-tasks', { id: 'task', status: 'succeeded' });
    await env.observe();
  });
  async function link(member = 'MEMBER-1', id = steamId) {
    await env.message('@机器人 绑定 ' + id, member);
  }

  it('shows all applicable commands without binding, pagination or disabled actions', async () => {
    await env.message('@机器人 帮助');
    const game = await env.game('help', '/帮助');
    const text = env.reply.mock.calls[0]?.[3] as string;
    expect(game).toContain('【每日签到】/打卡');
    expect(game).not.toMatch(/【绑定】|【服务器直连】|【角色下线】/);
    expect(text).toContain('【绑定】绑定 17位 SteamID，例：绑定 76561198012345678');
    for (const message of [text, game]) {
      expect(message).not.toMatch(/分页|抢钱|金币翻倍|角色自杀|未开启/);
      expect(message).toContain('/tpstatus');
      expect(message).toContain('例：/寄快递 元素 100');
      expect(message).toContain('/寄快递 战利品 沙漠泰坦 1');
    }
    expect(text.length).toBeLessThanOrEqual(1000);
    for (const cmd of [
      '帮助',
      '绑定',
      '直连',
      '我的信息',
      '下线',
      '转账',
      '打卡',
      '抽奖',
      '新手礼包',
      '抢红包',
      '/shophelp',
      '/shopfind',
      '/shop ',
      '/sell',
      '/shopsell',
      '/kit',
      '/buykit',
      '/points',
      '/trade',
      '/buy ',
      '/寄快递',
      '/取快递',
      '/查快递',
      '/tpstatus',
      '/chili',
    ])
      expect(text).toContain(cmd);
    expect(text).not.toMatch(/加金币|加VIP|查询资料|发红包/);
    expect(env.groupMemberRole).not.toHaveBeenCalled();
    expect(env.enqueue).not.toHaveBeenCalled();
    expect(await env.db.list('player-links')).toHaveLength(0);
  });
  it('uses published shop commands, configured names and actual suicide prices', async () => {
    const value = await env.db.get('player-link-settings', scopeId);
    await env.db.put('player-link-settings', {
      ...value!,
      lotteryCostCoins: 15,
      aliases: { ...defaultPlayerCommandAliases, bind: ['绑定', 'bd'], 'check-in': ['签到', 'dk'] },
      suicide: { ...defaultPlayerSuicideSettings, aliases: ['重生'], enabled: true },
    });
    await env.db.put('shop-publications', { id: scopeId, publicationId: 'live' });
    await env.db.put('shop-history', {
      id: 'live',
      scopeId,
      config: { Messages: { BuyCmd: '/购买' } },
    });
    expect(await env.game('help', '/帮助', '1')).toContain('/签到、/dk');
    await env.message('/帮助 3');
    const shop = env.reply.mock.calls[0]?.[3];
    expect(shop).toContain('/购买');
    expect(shop).toContain('/寄快递');
    expect(shop).toContain('绑定/bd');
    expect(shop).toContain('每次 15 金币');
    expect(shop).not.toContain('/buykit');
    expect(await env.game('help', '/帮助', '4')).toContain('【角色自杀】/重生（普通 100');
    expect(await env.game('help', '/帮助', '9')).toContain('/购买');
  });
  it('keeps long game aliases within the assistant reply limit without pagination', async () => {
    const settings = await env.db.get('player-link-settings', scopeId);
    const aliases = structuredClone(defaultPlayerCommandAliases);
    for (const [index, key] of (
      ['welcome', 'lottery', 'red-packet-claim', 'check-in', 'coin-double'] as const
    ).entries()) {
      aliases[key] = Array.from({ length: 8 }, (_, i) => '别'.repeat(28) + index + i);
    }
    await env.db.put('player-link-settings', { ...settings!, aliases });
    const message = await env.game('help', '/帮助');
    expect(message.length).toBeLessThanOrEqual(1000);
    expect(message).toContain(aliases.welcome[0]);
    expect(message).toContain('/tpstatus');
    expect(message).not.toContain('分页');
  });
  it('stores successful uploads without losing the previous survivor and tribe on the map', async () => {
    const event = {
      stream: 'presence' as const,
      player: { steamId, steamName: 'Steam', gameName: 'First' },
    };
    await env.service.recordPresence(instance, [
      {
        ...event,
        id: randomUUID(),
        at: '2026-12-11T12:04:01.000Z',
        character: { id: '101', level: 1 },
        tribe: { id: 33, name: 'Alpha' },
      },
      { ...event, id: randomUUID(), at: '2026-12-11T12:04:02.000Z', uploadedCharacterId: '101' },
      {
        ...event,
        id: randomUUID(),
        at: '2026-12-11T12:04:03.000Z',
        player: { ...event.player, gameName: 'Second' },
        character: { id: '102', level: 1 },
        tribe: null,
      },
    ]);
    const saved = await env.db.get('managed-players', playerKey(scopeId, steamId));
    expect(saved?.survivors).toMatchObject({
      '101': {
        name: 'First',
        uploaded: true,
        maps: { [instance.id]: { tribe: { id: '33', name: 'Alpha' } } },
      },
      '102': { name: 'Second', uploaded: false, maps: { [instance.id]: { tribe: null } } },
    });
  });
  it('sends a full offline profile and preserves the latest character on this map', async () => {
    await link();
    const key = playerKey(scopeId, steamId);
    const binding = await env.db.get('player-links', key);
    await env.db.put('player-links', { ...binding!, boundAt: '2026-12-11T12:04:02Z' });
    const at = new Date(Date.now() + 500).toISOString();
    await env.service.recordPresence(instance, [
      {
        id: randomUUID(),
        at,
        stream: 'presence',
        player: { steamId, steamName: 'a', gameName: '小小' },
        character: { level: 105, id: '437366667' },
        tribe: { id: 1836534521, name: '走走是我儿' },
      },
    ]);
    const player = await env.db.get('managed-players', key);
    await env.db.put('managed-players', {
      ...player!,
      vip: [],
      vipUpdatedAt: at,
      balance: 121094,
      balanceUpdatedAt: at,
    });
    await env.message('我的信息');
    expect(env.reply.mock.calls.at(-1)?.[3]).toBe(
      [
        '【会员等级】 Default',
        '【VIP时长】 永久',
        '【金币余额】 121094',
        '【角色名字】 小小',
        '【角色等级】 105',
        '【部落名称】 走走是我儿',
        '【所在地图】 孤岛（离线）',
        '【角色ID】 437366667',
        '【部落ID】 1836534521',
        '【SteamID】 ' + steamId,
        '【Steam名字】 a',
        '【累计在线】 暂无记录（上线后开始记录）',
        '【绑定时间】 2026-12-11 20:04:02',
      ].join('\n'),
    );
    await env.db.put('managed-players', {
      ...player!,
      onlineSeconds: 3661,
      vip: [{ group: 'vip1', expiresAt: new Date(Date.now() + 3500000).toISOString() }],
      vipUpdatedAt: at,
      balance: 0,
      balanceUpdatedAt: at,
    });
    await env.message('我的信息');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【VIP时长】 59分钟');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【累计在线】 1小时1分钟1秒');
    await env.service.recordPresence(instance, [
      {
        stream: 'presence',
        id: randomUUID(),
        at: new Date(Date.parse(at) + 1000).toISOString(),
        player: { steamId, steamName: 'a', gameName: '小小' },
        uploadedCharacterId: '437366667',
      },
    ]);
    await env.message('资料 ' + steamId, 'ADMIN', 'admin');
    const uploaded = env.reply.mock.calls.at(-1)?.[3];
    expect(uploaded).toContain('【所在地图】 孤岛（角色已上传）');
    expect(uploaded).toContain('【角色ID】 437366667');
    expect(uploaded).toContain('【部落ID】 1836534521');
  });
  it('returns public running map addresses in map management order without a Steam binding', async () => {
    await env.db.put('hosts', { id: instance.hostId, address: '103.45.134.51:7777' });
    const first = {
      ...instance,
      queryPort: 27025,
      createdAt: '2026-01-01',
      config: gameConfigSchema.parse({ sessionName: '微爽-失落之岛' }),
    };
    await env.db.put('instances', first);
    await env.db.put('instances', {
      ...first,
      id: randomUUID(),
      createdAt: '2026-02-01',
      queryPort: 27026,
      config: gameConfigSchema.parse({ sessionName: '微爽-维京湾' }),
    });
    await env.db.put('instances', { ...first, id: randomUUID(), clusterId: 'other' });
    await env.db.put('instances', { ...first, id: randomUUID(), status: 'stopped' });
    await env.message('<@BOT> 直连');
    expect(env.reply.mock.calls.at(-1)?.slice(3)).toEqual([
      '【本服直连】\n微爽-维京湾\n103.45.134.51:27026\n微爽-失落之岛\n103.45.134.51:27025',
      'MEMBER-1',
    ]);
    expect(env.enqueue).not.toHaveBeenCalled();
  });
  it('normalizes stored aliases and adds slashes only to game commands', () => {
    const previous: Partial<typeof defaultPlayerCommandAliases> = {
      ...defaultPlayerCommandAliases,
      lottery: ['/CJ', '抽奖'],
    };
    delete previous.direct;
    const names = playerCommandAliasesSchema.parse(previous);
    expect(names.direct).toEqual(['直连']);
    expect(names.lottery).toEqual(['CJ', '抽奖']);
    const game = gamePlayerCommands(names, defaultPlayerSuicideSettings);
    expect(game.lottery).toEqual(['/CJ', '/抽奖']);
    expect(game.suicide?.aliases).toContain('/kill');
    for (const key of ['profile', 'logout', 'coin-transfer', 'bind', 'direct'])
      expect(game).not.toHaveProperty(key);
  });

  it('allows game rewards without a link and requires binding for QQ player commands', async () => {
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    for (const command of ['/下线', '/新手礼包', '/打卡', '/我的信息', '/抢红包', '/金币翻倍 500'])
      await env.message(command, 'UNBOUND', 'owner');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('绑定 你的SteamID');
    expect(env.enqueue).not.toHaveBeenCalled();
    expect(await env.game('welcome')).toBe('获得 50000 金币。');
  });

  it('binds the QQ sender immediately and prevents replacing either side of the link', async () => {
    await env.message('/绑定 123');
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    await link();
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('已绑定 SteamID ' + steamId);
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toMatchObject({
      memberOpenId: 'MEMBER-1',
      qqNumber: null,
      nickname: 'QQ昵称',
    });
    await link('OTHER');
    await link('MEMBER-1', ownerSteamId);
    expect(await env.db.listBy('player-links', 'scopeId', scopeId)).toHaveLength(1);
    await env.message('/打卡');
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({
      kind: 'coins',
      fixedCheckIn: true,
      shopRewardMultiplier: 1,
      steamId,
    });
  });

  it('binds only once per SteamID and ignores messages from another group', async () => {
    await env.message(
      '/绑定 ' + steamId,
      'OTHER-GROUP-MEMBER',
      undefined,
      randomUUID(),
      'OTHER-GROUP',
    );
    expect(env.reply).not.toHaveBeenCalled();
    await Promise.all([link(), link('OTHER')]);
    expect(await env.db.listBy('player-links', 'scopeId', scopeId)).toHaveLength(1);
    expect(env.reply.mock.calls.map((call) => call[3])).toEqual([
      '已绑定 SteamID ' + steamId + '，可以使用群内玩家指令。',
      expect.stringContaining('这个 SteamID 已绑定'),
    ]);
  });

  it('uses the same profile and current map for self and administrator lookup', async () => {
    await link();
    await link('OWNER', ownerSteamId);
    const second = { ...instance, id: randomUUID(), name: '焦土' };
    const elsewhere = { ...instance, id: randomUUID(), clusterId: '另一组', name: '不能泄漏' };
    for (const map of [second, elsewhere]) await env.db.put('instances', map);
    const now = Date.now();
    const at = new Date(now + 100).toISOString();
    await env.observe(instance, '孤岛角色', { id: 1, name: '云边' }, at);
    await env.observe(
      second,
      '焦土角色',
      { id: 2, name: '沙海' },
      new Date(now + 500).toISOString(),
    );
    await env.observe(
      second,
      '焦土角色',
      { id: 3, name: '已退出' },
      new Date(now + 200).toISOString(),
    );
    await env.observe(elsewhere, '另组角色', { id: 4, name: '不显示' }, at);
    await env.db.put('player-presence', {
      id: instance.id,
      instanceId: instance.id,
      sampledAt: at,
      players: [{ steamId }],
    });
    const key = playerKey(scopeId, steamId);
    const player = (await env.db.get('managed-players', key))!;
    await env.db.put('managed-players', {
      ...player,
      vip: [{ group: 'vip3', expiresAt: null }],
      vipUpdatedAt: at,
      balance: 1250,
      balanceUpdatedAt: at,
    });

    await env.message('我的信息 <@OWNER>');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain(
      '【会员等级】 vip3\n【VIP时长】 永久\n【金币余额】 1250',
    );
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【所在地图】 孤岛（在线）');
    expect(env.reply.mock.calls.at(-1)?.[4]).toBe('MEMBER-1');
    const own = env.reply.mock.calls.at(-1)?.[3];
    await env.message('查询资料 ' + steamId);
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('需要 QQ 群主或管理员');
    await env.message('查询资料 <@MEMBER-1>', 'ADMIN', 'admin');
    expect(env.reply.mock.calls.at(-1)?.slice(3)).toEqual([own, 'ADMIN']);
    expect(own).toContain('【部落名称】 云边');
    expect(own).toContain('【角色名字】 孤岛角色\n');
    expect(own).toContain('【部落ID】 1\n');
    expect(own).not.toContain('【部落名称】 沙海');
    await env.db.remove('player-presence', instance.id);
    await env.observe(second, '焦土角色', null, new Date(now + 1000).toISOString());
    await env.message('/查询资料 ' + steamId, 'OWNER', 'owner');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【所在地图】 焦土（离线）');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【角色名字】 焦土角色\n');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【部落名称】 无部落');
    await env.db.remove('player-links', key);
    await env.message('资料 ' + steamId, 'ADMIN', 'admin');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('【绑定时间】 未绑定');
  });

  it('refreshes the received QQ group card and releases the SteamID on management unlink', async () => {
    await link();
    await link('OWNER', ownerSteamId);
    await env.message(
      '改好群名片了',
      'MEMBER-1',
      undefined,
      randomUUID(),
      group.openId,
      '新群名片',
    );
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toMatchObject({
      nickname: '新群名片',
    });
    await env.service.unlink(scopeId, steamId);
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    await link('OTHER');
    await env.message('/查询资料 ' + steamId, 'OTHER');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('需要 QQ 群主或管理员');
  });

  it('allows an authorized QQ member to queue a logout for their own character only', async () => {
    await link();
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    await env.db.put('player-link-settings', {
      ...stored,
      aliases: { ...defaultPlayerCommandAliases, logout: ['/下线', '/offline'] },
    });
    await env.message('/offline', 'OTHER');
    await env.message('/offline <@OTHER>');
    expect(env.enqueue).not.toHaveBeenCalled();
    const id = randomUUID();
    await env.message('@机器人 /OFFLINE', 'MEMBER-1', undefined, id);
    await env.message('@机器人 /OFFLINE', 'MEMBER-1', undefined, id);
    expect(env.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'logout', steamId, scopeId }),
      expect.anything(),
    );
  });

  it('issues the same reward once across game and QQ during the lottery interval', async () => {
    await link();
    await Promise.all([env.game('welcome'), env.message('/新手礼包')]);
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({ kind: 'coins', amount: 50000, steamId });
    await Promise.all([env.game('check-in'), env.message('/打卡')]);
    expect(env.enqueue).toHaveBeenCalledTimes(2);
    expect(env.enqueue.mock.calls[1]?.[0]).toMatchObject({
      fixedCheckIn: true,
      shopRewardMultiplier: 1,
    });
    const first = await env.game('lottery');
    const repeated = await env.game('lottery');
    expect(first).toContain('未中奖');
    expect(repeated).toContain('已经领取');
    expect(env.enqueue).toHaveBeenCalledTimes(2);
  });

  it('checks only QQ roles for admin commands and deduplicates a retried callback', async () => {
    await link();
    await env.message('/加金币 <@MEMBER-1> 500', 'MEMBER-1', 'member');
    expect(env.enqueue).not.toHaveBeenCalled();
    const id = randomUUID();
    await Promise.all([
      env.message('<@BOT> /加金币 <@MEMBER-1> 500', 'ADMIN', 'admin', id),
      env.message('<@BOT> /加金币 <@MEMBER-1> 500', 'ADMIN', 'admin', id),
    ]);
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({ kind: 'coins', amount: 500, steamId });
    await env.message('/加vip <@MEMBER-1> vip3 30', 'MEMBER-1', 'member');
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    await env.message('/加vip ' + steamId + ' vip3 30', 'OWNER', 'owner');
    expect(env.enqueue.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: 'vip-grant',
      group: 'vip3',
      hours: 720,
    });
  });

  it('uses QQ member lookup when an admin event omits the role', async () => {
    await link();
    env.groupMemberRole.mockResolvedValueOnce('admin');
    await env.message('/加金币 <@MEMBER-1> 500', 'ADMIN');
    expect(env.groupMemberRole).toHaveBeenCalledWith(bot, group.openId, 'ADMIN');
    expect(env.enqueue).toHaveBeenCalledOnce();
  });

  it('mints one system-funded share across game and QQ, without binding the sender', async () => {
    await env.message('/发红包 800 1', 'ADMIN', 'admin');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('系统发放 800 金币');
    await link();
    await Promise.all([env.game('red-packet-claim'), env.message('/抢红包')]);
    expect(env.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ steamId, coinActivity: { kind: 'red-packet', amount: 800 } }),
      expect.anything(),
    );
  });

  it('applies the lottery cost once and shares its cooldown between game and QQ', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    await env.db.put('player-link-settings', {
      ...stored,
      lotteryIntervalMinutes: 30,
      lotteryCostCoins: 15,
    });
    await link();
    await Promise.all([env.game('lottery'), env.message('/抽奖')]);
    expect(env.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        coinActivity: { kind: 'lottery', cost: 15, reward: 0, prize: '未中奖' },
      }),
      expect.anything(),
    );
  });

  it('debounces the same stake through aliases and permits a different stake', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    await env.db.put('player-link-settings', {
      ...stored,
      aliases: { ...defaultPlayerCommandAliases, 'coin-double': ['/金币翻倍', '/double'] },
      coinDouble: { enabled: true, tiers: [{ value: 2, probability: 100 }] },
    });
    await link();
    await Promise.all([
      env.message('/金币翻倍 500'),
      env.message('/DOUBLE 0500'),
      env.message('/double 600'),
    ]);
    expect(env.enqueue.mock.calls.map(([input]) => input.coinActivity)).toEqual([
      { kind: 'double', stake: 500, multiplier: 2 },
      { kind: 'double', stake: 600, multiplier: 2 },
    ]);
  });

  it('shares the double cooldown across channels and stakes until expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const stored = (await env.db.get('player-link-settings', scopeId))!;
      await env.db.put('player-link-settings', {
        ...stored,
        coinDouble: { enabled: true, cooldownMinutes: 2, tiers: [{ value: 2, probability: 0 }] },
      });
      await link();
      await env.message('金币翻倍 100');
      expect(await env.game('coin-double', '/金币翻倍', '500')).toContain('冷却中');
      expect(env.enqueue).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 120000);
      await env.game('coin-double', '/金币翻倍', '500');
      expect(env.enqueue).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('requires a real QQ mention for robbing', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    await env.db.put('player-link-settings', {
      ...stored,
      coinRob: {
        enabled: true,
        cooldownMinutes: 5,
        successRate: 100,
        failureCoins: 500,
        tiers: [{ value: 5, probability: 100 }],
      },
    });
    await link();
    await link('MEMBER-2', ownerSteamId);
    await env.db.put('managed-players', {
      id: playerKey(scopeId, ownerSteamId),
      steamId: ownerSteamId,
      name: '目标',
      scopeId,
    });
    await env.message('/抢钱 <@MEMBER-2>');
    expect(env.enqueue).not.toHaveBeenCalled();
    await env.message(
      '/抢钱 <@MEMBER-2>',
      'MEMBER-1',
      'member',
      randomUUID(),
      group.openId,
      undefined,
      ['MEMBER-2'],
    );
    await env.message(
      '/抢钱 <@MEMBER-2>',
      'MEMBER-1',
      'member',
      randomUUID(),
      group.openId,
      undefined,
      ['MEMBER-2'],
    );
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('抢钱冷却中');
    expect(env.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        coinActivity: expect.objectContaining({ kind: 'rob', target: ownerSteamId, percent: 5 }),
      }),
      expect.anything(),
    );
  });

  it('debounces QQ transfers across aliases and target formats', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    await env.db.put('player-link-settings', {
      ...stored,
      aliases: { ...defaultPlayerCommandAliases, 'coin-transfer': ['/转账', '/transfer'] },
    });
    await link();
    await link('MEMBER-2', ownerSteamId);
    await env.db.put('managed-players', {
      id: playerKey(scopeId, ownerSteamId),
      steamId: ownerSteamId,
      name: '收款人',
      scopeId,
    });
    await env.message('/转账 <@MEMBER-2> 0500');
    await env.message('transfer ' + ownerSteamId + ' 500');
    await env.message('transfer ' + ownerSteamId + ' 600');
    expect(env.enqueue).toHaveBeenCalledTimes(2);
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({
      kind: 'coins',
      steamId,
      scopeId,
      coinActivity: { kind: 'transfer', target: ownerSteamId, targetName: '收款人', amount: 500 },
    });
    expect(env.enqueue.mock.calls[1]?.[0]).toMatchObject({
      steamId,
      coinActivity: { kind: 'transfer', target: ownerSteamId, amount: 600 },
    });
  });

  it('blocks QQ transfers without binding and rejects self and out-of-scope transfers', async () => {
    await env.message(`/转账 ${ownerSteamId} 500`, 'UNBOUND');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('绑定');
    await link();
    await env.message(`/转账 ${steamId} 500`);
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('请选择其他玩家');
    await env.db.put('managed-players', {
      id: playerKey('cluster:其他组', ownerSteamId),
      scopeId: 'cluster:其他组',
      steamId: ownerSteamId,
      name: '其他组玩家',
    });
    await env.message('转账 ' + ownerSteamId + ' 500');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('未同步');
    await env.message('转账 ' + ownerSteamId + ' -500');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('用法');
    expect(env.enqueue).not.toHaveBeenCalled();
  });

  it('draws weighted rewards and rolls the reward date at midnight in China', () => {
    expect(linkedDay(new Date('2026-12-04T15:59:59Z'))).toBe('2026-12-04');
    expect(linkedDay(new Date('2026-12-04T16:00:00Z'))).toBe('2026-12-05');
    const prizes = [
      { kind: 'coins' as const, coins: 0, weight: 9 },
      { kind: 'coins' as const, coins: 500, weight: 1 },
    ];
    expect(drawPlayerPrize(prizes, () => 8)).toEqual(prizes[0]);
    expect(drawPlayerPrize(prizes, () => 9)).toEqual(prizes[1]);
  });

  it('applies the shop multiplier and shares an adjustable cooldown across both channels', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-04T15:59:00Z'));
      await link();
      const stored = await env.db.get('player-link-settings', scopeId);
      await env.db.put('player-link-settings', {
        ...stored!,
        checkInSource: 'shop',
        checkInMultiplier: 2.5,
        checkInIntervalMinutes: 20,
        aliases: { ...defaultPlayerCommandAliases, 'check-in': ['/dk', '/签到'] },
      });
      env.enqueue.mockResolvedValue([{ id: 'task', status: 'succeeded', result: { amount: 37 } }]);
      const reply = await env.game('check-in', '/DK');
      expect(reply).toContain('打卡成功，获得 37 金币');
      expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({
        kind: 'coins',
        shopRewardMultiplier: 2.5,
      });
      await env.db.put('management-tasks', {
        id: 'task',
        status: 'succeeded',
        result: { amount: 37 },
        completedAt: '2026-12-04T16:01:00Z',
      });
      vi.setSystemTime(new Date('2026-12-04T16:02:00Z'));
      await env.message('/签到');
      expect(env.reply.mock.calls.at(-1)?.[3]).toMatch(/37 金币.*下次可在/);
      vi.setSystemTime(new Date('2026-12-04T16:19:00Z'));
      await env.message('/dk');
      expect(env.enqueue).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date('2026-12-04T16:21:00Z'));
      await env.message('/dk');
      expect(env.enqueue).toHaveBeenCalledTimes(2);
      expect(env.enqueue.mock.calls.at(-1)?.[0]).toMatchObject({ shopRewardMultiplier: 2.5 });
      expect(await env.game('check-in')).toContain('指令已更新');
      const replied = env.reply.mock.calls.length;
      await env.message('/打卡');
      expect(env.reply).toHaveBeenCalledTimes(replied);
    } finally {
      vi.useRealTimers();
    }
  });

  it('queues a physical prize only once across aliases, game and QQ', async () => {
    await link();
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    const prize = {
      kind: 'materials',
      itemIds: ['primalitemresource_wood'],
      quantity: 50,
      weight: 1,
    };
    await env.db.put('player-link-settings', {
      ...stored,
      lottery: [prize],
      aliases: { ...defaultPlayerCommandAliases, lottery: ['/抽奖', '/cj'] },
    });
    await env.db.put('dino-grants', { id: 'grant', status: 'queued' });
    const [game] = await Promise.all([env.game('lottery', '/CJ'), env.message('/抽奖')]);
    expect(game).toContain('50');
    expect(env.enqueueLotteryPrize).toHaveBeenCalledExactlyOnceWith(
      scopeId,
      steamId,
      prize,
      expect.anything(),
    );
    expect(env.enqueue).not.toHaveBeenCalled();
  });

  it('keeps an existing fixed check-in amount and rejects colliding aliases', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    expect(playerLinkSettingsSchema.parse(stored)).toMatchObject({
      checkInSource: 'fixed',
      checkInCoins: 100,
    });
    expect(playerLinkSettingsSchema.parse({ ...stored, checkInCoins: undefined })).toMatchObject({
      checkInSource: 'shop',
      checkInMultiplier: 1,
      checkInIntervalMinutes: 0,
    });
    expect(
      playerCommandAliasesSchema.safeParse({
        ...defaultPlayerCommandAliases,
        lottery: ['/CJ'],
        vip: ['/cj'],
      }).success,
    ).toBe(false);
  });

  it('adds logout to old alias settings while preserving an existing use of /下线', () => {
    const before: Partial<typeof defaultPlayerCommandAliases> = {
      ...defaultPlayerCommandAliases,
      lottery: ['/抽奖', '/下线'],
    };
    delete before.logout;
    expect(playerCommandAliasesSchema.parse(before)).toMatchObject({
      lottery: ['抽奖', '下线'],
      logout: ['下线2'],
    });
  });

  it('adds a transfer alias to old settings without replacing a suicide alias', async () => {
    const stored = (await env.db.get('player-link-settings', scopeId))!;
    expect(
      playerLinkSettingsSchema.parse({
        ...stored,
        suicide: {
          enabled: true,
          aliases: ['/转账'],
          requirePermission: false,
          prices: { normal: 0, handcuffed: 0, noglin: 0 },
        },
      }).aliases['coin-transfer'],
    ).toEqual(['转账2']);
  });

  it('migrates a custom old profile alias to administrator lookup and keeps ordinary info separate', () => {
    const before: Partial<typeof defaultPlayerCommandAliases> = { ...defaultPlayerCommandAliases };
    delete before.lookup;
    expect(
      playerCommandAliasesSchema.parse({ ...before, profile: ['/info'], nickname: ['/昵称'] }),
    ).toEqual({
      ...before,
      profile: ['我的信息'],
      lookup: ['查询资料', 'info'],
    });
  });
});
