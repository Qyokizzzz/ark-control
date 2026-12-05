import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Bot, Instance, NativePlayerCommand } from '@ark-control/common';
import {
  defaultPlayerCommandAliases,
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
vi.mock('@/qq/qq.client', () => ({
  QqClient: class {},
  QqFailure: class extends Error {
    constructor(
      message: string,
      readonly outcome: string,
    ) {
      super(message);
    }
  },
}));
vi.mock('@/qq/platform-bot', () => ({
  isPlatformBot: () => false,
  findBot: (_db: unknown, id: string) => ({ id, appId: 'QQ-APP-1', enabled: true }),
}));
vi.mock('@/workspaces/access', () => ({ requireGameAccess: vi.fn() }));

import { drawPlayerPrize, linkedDay, PlayerLinksService } from './player-links';
import { SteamPlayerBindingService } from './steam-player-binding';
import { QqFailure } from '@/qq/qq.client';

const instance = { id: randomUUID(), hostId: randomUUID(), clusterId: '' } as Instance;
const scopeId = 'instance:' + instance.id;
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
    locate: async (kind: string, id: string) => (rows.has(kind + '/' + id) ? workspace.id : null),
    get: async (kind: string, id: string) => rows.get(kind + '/' + id) ?? null,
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
  const management = { enqueue };
  const enqueueLotteryPrize = vi.fn().mockResolvedValue('grant');
  const control = { audit: vi.fn().mockResolvedValue(undefined) };
  const bindings = new SteamPlayerBindingService(db as never, control as never);
  const service = new PlayerLinksService(
    db as never,
    management as never,
    control as never,
    { reply } as never,
    { enqueueLotteryPrize } as never,
    bindings,
  );
  const game = (kind: NativePlayerCommand['kind'], command?: string) =>
    service.gameCommand(instance, {
      id: randomUUID(),
      at: new Date().toISOString(),
      stream: 'commands',
      kind,
      command,
      player: { steamId, steamName: 'Steam', gameName: '角色' },
    });
  const message = (
    content: string,
    member = 'MEMBER-1',
    role?: string,
    id = randomUUID(),
    groupId = group.openId,
  ) =>
    runInWorkspace(workspace.id, () =>
      service.receiveGroup(bot, {
        id,
        content,
        group_openid: groupId,
        author: { member_openid: member, member_role: role, username: 'QQ昵称' },
      }),
    );
  const observe = () =>
    service.recordPresence(instance, [
      {
        id: randomUUID(),
        stream: 'presence',
        at: new Date().toISOString(),
        player: { steamId, steamName: 'Steam', gameName: '角色' },
      },
    ]);
  const steamFetch = vi.fn(
    async () => new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n'),
  );
  vi.stubGlobal('fetch', steamFetch);
  return {
    db,
    enqueue,
    reply,
    game,
    message,
    control,
    enqueueLotteryPrize,
    bindings,
    observe,
    steamFetch,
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
      moderatorSteamIds: [],
    });
    await env.db.put('management-tasks', { id: 'task', status: 'succeeded' });
    await env.observe();
  });
  afterEach(() => vi.unstubAllGlobals());

  async function requestBinding(member = 'MEMBER-1', id = steamId) {
    await env.message('@机器人 /绑定 ' + id, member);
    const response = env.reply.mock.calls.at(-1)?.[3] as string;
    return /验证编号 ([0-9a-f-]{36})/.exec(response)![1]!;
  }

  async function assertion(state: string, id = steamId) {
    const { login } = await env.bindings.begin(state);
    const returnTo = new URL(login).searchParams.get('openid.return_to')!;
    return {
      state,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
      'openid.mode': 'id_res',
      'openid.return_to': returnTo,
      'openid.claimed_id': 'http://steamcommunity.com/openid/id/' + id,
      'openid.identity': 'http://steamcommunity.com/openid/id/' + id,
      'openid.response_nonce': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') + 'server-nonce',
      'openid.assoc_handle': 'steam-assoc',
      'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
      'openid.sig': 'test-signature',
    };
  }

  async function link(member = 'MEMBER-1', id = steamId) {
    const state = await requestBinding(member, id);
    await env.bindings.complete(state, await assertion(state, id));
    return state;
  }

  it('allows game rewards without a link and requires Steam binding for every other group command', async () => {
    expect(await env.game('bind')).toContain('请在 QQ 群');
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    for (const command of ['/下线', '/新手礼包', '/打卡', '/资料', '/加金币 ' + steamId + ' 500'])
      await env.message(command, 'UNBOUND', 'owner');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('/绑定 你的SteamID');
    expect(env.enqueue).not.toHaveBeenCalled();
    expect(await env.game('welcome')).toBe('获得 50000 金币。');
  });

  it('links the QQ sender only after Steam verifies the requested account, and consumes the request', async () => {
    const state = await requestBinding();
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('/api/qq/steam-binding?state=' + state);
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    await env.message('/打卡');
    expect(env.enqueue).not.toHaveBeenCalled();
    await expect(
      env.bindings.complete(state, await assertion(state, ownerSteamId)),
    ).rejects.toMatchObject({
      code: 'STEAM_ACCOUNT_MISMATCH',
    });
    expect(env.steamFetch).not.toHaveBeenCalled();
    const valid = await assertion(state);
    await expect(
      env.bindings.complete(state, { ...valid, 'openid.return_to': 'https://other.example.test/' }),
    ).rejects.toMatchObject({
      code: 'STEAM_LOGIN_INVALID',
    });
    env.steamFetch.mockImplementationOnce(async () => new Response('is_valid:false\n'));
    await expect(env.bindings.complete(state, valid)).rejects.toMatchObject({
      code: 'STEAM_LOGIN_INVALID',
    });
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toBeNull();
    await env.bindings.complete(state, valid);
    const record = await env.db.get('player-links', playerKey(scopeId, steamId));
    expect(record).toMatchObject({
      memberOpenId: 'MEMBER-1',
      qqNumber: null,
      nickname: 'QQ昵称',
    });
    await expect(env.bindings.complete(state, valid)).rejects.toMatchObject({
      code: 'STEAM_BINDING_EXPIRED',
    });
    await env.message('/绑定 ' + steamId, 'OTHER');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('已绑定');
  });

  it('cannot bind an expired request or a request from a group that has changed', async () => {
    const state = await requestBinding();
    const valid = await assertion(state);
    const pending = (await env.db.get('player-steam-bindings', state))!;
    await env.db.put('player-steam-bindings', {
      ...pending,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await expect(env.bindings.complete(state, valid)).rejects.toMatchObject({
      code: 'STEAM_BINDING_EXPIRED',
    });
    const next = await requestBinding();
    const nextValid = await assertion(next);
    await env.db.put('groups', { ...group, openId: 'CHANGED' });
    await expect(env.bindings.complete(next, nextValid)).rejects.toMatchObject({
      code: 'STEAM_BINDING_EXPIRED',
    });
    expect(env.steamFetch).not.toHaveBeenCalled();
  });

  it('replies with a verification number if QQ refuses the binding link', async () => {
    env.reply.mockRejectedValueOnce(new QqFailure('URL not allowed', 'blocked'));
    const state = await requestBinding();
    expect(env.reply).toHaveBeenCalledTimes(2);
    expect(env.reply.mock.calls[1]?.[3]).toContain(state);
    expect(env.reply.mock.calls[1]?.[3]).not.toContain('https://');
    expect(env.reply.mock.calls[1]?.[4]).toBe(2);
  });

  it('commits only one link when two members request the same SteamID', async () => {
    const first = await requestBinding();
    const second = await requestBinding('OTHER');
    const firstReply = await assertion(first);
    const secondReply = await assertion(second);
    const completed = await Promise.allSettled([
      env.bindings.complete(first, firstReply),
      env.bindings.complete(second, secondReply),
    ]);
    expect(completed.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await env.db.listBy('player-steam-bindings', 'scopeId', scopeId)).toEqual([]);
    expect(await env.db.listBy('player-links', 'scopeId', scopeId)).toHaveLength(1);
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
    expect(await env.game('logout', '/offline')).toContain('已提交下线请求');
    expect(env.enqueue.mock.calls.at(-1)?.[0]).toMatchObject({ instanceId: instance.id, steamId });
  });

  it('issues the same reward once across game and QQ and limits free lottery to the same day', async () => {
    await link();
    await Promise.all([env.game('welcome'), env.message('/新手礼包')]);
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({ kind: 'coins', amount: 50000, steamId });
    await Promise.all([env.game('check-in'), env.message('/打卡')]);
    expect(env.enqueue).toHaveBeenCalledTimes(2);
    const first = await env.game('lottery');
    const repeated = await env.game('lottery');
    expect(first).toContain('未中奖');
    expect(repeated).toContain('已经领取');
    expect(env.enqueue).toHaveBeenCalledTimes(2);
  });

  it('rejects ordinary members, permits owner delegation, and deduplicates an award callback', async () => {
    await link();
    await link('OWNER', ownerSteamId);
    await env.message('/加金币 <@MEMBER-1> 500', 'MEMBER-1', 'admin');
    expect(env.enqueue).not.toHaveBeenCalled();
    await env.message('/授权 <@MEMBER-1>', 'OWNER', 'owner');
    const id = randomUUID();
    await Promise.all([
      env.message('<@BOT> /加金币 <@MEMBER-1> 500', 'MEMBER-1', 'member', id),
      env.message('<@BOT> /加金币 <@MEMBER-1> 500', 'MEMBER-1', 'member', id),
    ]);
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    expect(env.enqueue.mock.calls[0]?.[0]).toMatchObject({ kind: 'coins', amount: 500, steamId });
    await env.message('/撤销授权 <@MEMBER-1>', 'OWNER', 'owner');
    await env.message('/加vip <@MEMBER-1> vip3 30', 'MEMBER-1', 'member');
    expect(env.enqueue).toHaveBeenCalledTimes(1);
    await env.message('/加vip ' + steamId + ' vip3 30', 'OWNER', 'owner');
    expect(env.enqueue.mock.calls.at(-1)?.[0]).toMatchObject({
      kind: 'vip-grant',
      group: 'vip3',
      hours: 720,
    });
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
      env.enqueue.mockResolvedValue([{ id: 'task', status: 'queued' }]);
      const reply = await env.game('check-in', '/DK');
      expect(reply).toContain('打卡已提交');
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
      lottery: ['/抽奖', '/下线'],
      logout: ['/下线2'],
    });
  });
});
