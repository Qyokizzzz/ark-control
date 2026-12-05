import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  findBot: (_db: unknown, id: string) => ({ id }),
}));
vi.mock('@/workspaces/access', () => ({ requireGameAccess: vi.fn() }));

import { drawPlayerPrize, linkedDay, PlayerLinksService } from './player-links';

const instance = { id: randomUUID(), hostId: randomUUID(), clusterId: '' } as Instance;
const scopeId = 'instance:' + instance.id;
const group = { id: randomUUID(), botId: randomUUID(), openId: 'GROUP-1', name: '测试群' };
const bot = { id: group.botId, enabled: true } as Bot;
const steamId = '76561198000000001';
const workspace = { id: randomUUID(), status: 'active' };

function fixture() {
  type Record = { id: string; [field: string]: unknown };
  const rows = new Map<string, Record>();
  let written = Promise.resolve();
  const db = {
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
  const service = new PlayerLinksService(
    db as never,
    management as never,
    control as never,
    { reply } as never,
    { enqueueLotteryPrize } as never,
  );
  const game = (
    kind: NativePlayerCommand['kind'],
    qq?: string,
    command?: string,
    authorizeGroup?: boolean,
  ) =>
    service.gameCommand(instance, {
      id: randomUUID(),
      at: new Date().toISOString(),
      stream: 'commands',
      kind,
      qq,
      command,
      authorizeGroup,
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
  return { db, enqueue, reply, game, message, control, enqueueLotteryPrize };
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
  });

  async function link() {
    const response = await env.game('bind', '12345678', undefined, true);
    const code = /\/绑定 ([A-Za-z0-9_-]{12})/.exec(response)![1]!;
    await env.message('/绑定 ' + code);
    return code;
  }

  it('stores the game binding and enables game rewards without a QQ callback', async () => {
    expect(await env.game('bind', '12345678')).toMatch(/绑定成功/);
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toMatchObject({
      qqNumber: '12345678',
      memberOpenId: null,
    });
    expect(await env.db.listBy('player-link-tokens', 'steamId', steamId)).toEqual([]);
    await env.message('/下线', '12345678');
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('开通群指令');
    expect(env.enqueue).not.toHaveBeenCalled();
    expect(await env.game('welcome')).toBe('获得 50000 金币。');
    await env.game('bind', '87654321');
    expect(await env.db.get('player-links', playerKey(scopeId, steamId))).toMatchObject({
      qqNumber: '12345678',
    });
  });

  it('binds the authenticated member once in the configured group', async () => {
    const code = await link();
    await env.message('/绑定 ' + code, 'OTHER');
    const record = await env.db.get('player-links', playerKey(scopeId, steamId));
    expect(record).toMatchObject({
      memberOpenId: 'MEMBER-1',
      qqNumber: '12345678',
      nickname: 'QQ昵称',
    });
    expect(env.reply.mock.calls.at(-1)?.[3]).toContain('接入码已失效');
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
    expect(await env.game('logout', undefined, '/offline')).toContain('已提交下线请求');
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
      const reply = await env.game('check-in', undefined, '/DK');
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
    const [game] = await Promise.all([env.game('lottery', undefined, '/CJ'), env.message('/抽奖')]);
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
