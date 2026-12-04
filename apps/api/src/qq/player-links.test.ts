import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Bot, Instance, NativePlayerCommand } from '@ark-control/common';
import { playerKey } from '@ark-control/common';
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
vi.mock('@/qq/qq.client', () => ({ QqClient: class {} }));
vi.mock('@/qq/platform-bot', () => ({
  isPlatformBot: () => false,
  findBot: (_db: unknown, id: string) => ({ id }),
}));
vi.mock('@/workspaces/access', () => ({ requireGameAccess: vi.fn() }));

import { drawPlayerCoins, linkedDay, PlayerLinksService } from './player-links';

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
  const control = { audit: vi.fn().mockResolvedValue(undefined) };
  const service = new PlayerLinksService(
    db as never,
    management as never,
    control as never,
    { reply } as never,
  );
  const game = (kind: NativePlayerCommand['kind'], qq?: string) =>
    service.gameCommand(instance, {
      id: randomUUID(),
      at: new Date().toISOString(),
      stream: 'commands',
      kind,
      qq,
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
  return { db, enqueue, reply, game, message, control };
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
    const response = await env.game('bind', '12345678');
    const code = /\/绑定 ([A-Za-z0-9_-]{12})/.exec(response)![1]!;
    await env.message('/绑定 ' + code);
    return code;
  }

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
      { coins: 0, weight: 9 },
      { coins: 500, weight: 1 },
    ];
    expect(drawPlayerCoins(prizes, () => 8)).toBe(0);
    expect(drawPlayerCoins(prizes, () => 9)).toBe(500);
  });
});
