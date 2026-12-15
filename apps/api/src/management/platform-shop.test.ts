import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import mysql from 'mysql2/promise';
import { platformRequestSchema, playerKey, validateShopConfig } from '@ark-control/common';
import { runInWorkspace } from '../workspaces/context';
import { Database } from '../infrastructure/database';
import { finishPlatformOrder, platformMessage } from './platform-shop';
import { applyChange } from './platform-wallet';

const settings = vi.hoisted(() => ({
  DATABASE_HOST: '127.0.0.1',
  DATABASE_USER: 'root',
  DATABASE_PORT: Number(process.env.ARKSHOP_TEST_PORT),
  DATABASE_PASSWORD: process.env.ARKSHOP_TEST_PASSWORD ?? '',
  DATABASE_NAME: 'test_shop_' + crypto.randomUUID().replaceAll('-', ''),
}));
vi.mock('@/infrastructure/config', () => ({ config: settings }));
vi.mock('@/infrastructure', () => ({
  BusinessError: class extends Error {
    constructor(code: string, msg: string) {
      super(msg);
    }
  },
}));
vi.mock('@/infrastructure/errors', async () => import('@/infrastructure'));
vi.mock('@/infrastructure/schema', async () => import('../infrastructure/schema'));
vi.mock('@/workspaces/context', async () => import('../workspaces/context'));

it('checks platform-only item attributes', () => {
  expect(
    validateShopConfig({
      ShopItems: { pet: { Type: 'dino', Level: 225, Price: 1, RandomBaseStatPoints: 69 } },
    }),
  ).toEqual([]);
  expect(
    validateShopConfig({
      ShopItems: { pet: { Type: 'dino', Level: 69, Price: 1, RandomBaseStatPoints: 69 } },
    }),
  ).not.toEqual([]);
  expect(
    validateShopConfig({ ShopItems: { pet: { Type: 'dino', Price: 1, ImprintPotion: true } } }),
  ).not.toEqual([]);
});
it.runIf(process.env.ARKSHOP_TEST_PORT)(
  'settles platform requests on MySQL in the correct workspace exactly once',
  async () => {
    const admin = await mysql.createConnection({
      host: settings.DATABASE_HOST,
      port: settings.DATABASE_PORT,
      user: settings.DATABASE_USER,
      password: settings.DATABASE_PASSWORD,
    });
    await admin.query('CREATE DATABASE ??', [settings.DATABASE_NAME]);
    const db = new Database();
    try {
      await db.onModuleInit();
      const a = randomUUID(),
        b = randomUUID(),
        host = randomUUID(),
        map = randomUUID(),
        scope = 'cluster:dazzle';
      const steamId = '76561198258861532',
        target = '76561198258861533';
      const push = vi.fn(async () => {});
      const request = (kind: string, extra = {}) =>
        platformRequestSchema.parse({
          kind,
          id: randomUUID(),
          expiresAt: Date.now() + 20000,
          steamId,
          ...extra,
        });
      const send = (req: Parameters<typeof platformMessage>[3]) =>
        platformMessage(db, host, map, req, push);
      const read = async (id = steamId) => (await db.get('managed-players', playerKey(scope, id)))!;
      for (const workspace of [a, b])
        await runInWorkspace(workspace, async () => {
          await db.put('workspaces', { id: workspace, status: 'active' } as never);
          await db.put('instances', {
            id: map,
            hostId: host,
            status: 'running',
            clusterId: 'dazzle',
          } as never);
          await db.put('shop-modes', { id: scope, mode: 'platform' } as never);
          await db.put('economy-links', {
            id: map,
            config: {
              ShopItems: { food: { Type: 'item', Price: 100 } },
              Kits: { starter: { DefaultAmount: 1 } },
            },
          } as never);
          expect(await send(request('login'))).toMatchObject({ balance: 0 });
        });
      await runInWorkspace(a, async () => {
        await send(request('login', { steamId: target }));
        const stale = await read();
        await db.transaction((c) =>
          applyChange(c, a, scope, steamId, { kind: 'adjust', amount: 500 }),
        );
        await db.put('managed-players', stale);
        expect((await read()).balance).toBe(500);
        const buy = request('buy', { amount: 100, product: 'food' });
        const responses = await Promise.all([send(buy), send(buy)]);
        expect(responses[0]).toEqual(responses[1]);
        expect((await read()).balance).toBe(400);
        const fail = { id: buy.id, steamId, outcome: 'failed', reason: 'no delivery' } as const;
        await send(fail);
        await send(fail);
        expect((await read()).balance).toBe(500);
        expect((await send(buy)).ok).toBe(false);
        const next = request('buy', { amount: 100, product: 'food' });
        await send(next);
        await send({ ...fail, id: next.id, outcome: 'delivered' });
        await send({ ...fail, id: next.id });
        expect((await read()).balance).toBe(400);
        await expect(send(request('buy', { amount: 1, product: 'food' }))).rejects.toThrow();
        await expect(send(request('transfer', { amount: 401, target }))).rejects.toThrow();
        await send(request('transfer', { amount: 120, target }));
        expect((await read()).balance).toBe(280);
        expect((await read(target)).balance).toBe(120);
        const lost = request('buy', { product: 'food', amount: 100 });
        await send(lost);
        const review = () =>
          db.transaction((c) => finishPlatformOrder(db, c, { ...fail, id: lost.id }, push, a));
        await expect(review()).rejects.toThrow();
        await send({ ...fail, id: lost.id, outcome: 'uncertain' });
        expect((await read()).balance).toBe(180);
        await review();
        await expect(review()).rejects.toThrow();
        await send({ ...fail, id: lost.id, outcome: 'delivered' });
        expect((await read()).balance).toBe(280);
        const kit = request('kit', { product: 'starter' });
        await send(kit);
        await expect(send(request('kit', { product: 'starter' }))).rejects.toThrow();
        await send({ ...fail, id: kit.id });
        expect(await send(request('login'))).toMatchObject({
          balance: 280,
          kits: { starter: { Amount: 1 } },
        });
      });
      await runInWorkspace(b, async () => expect((await read()).balance).toBe(0));
    } finally {
      await db.pool.end();
      await admin.query('DROP DATABASE ??', [settings.DATABASE_NAME]);
      await admin.end();
    }
  },
  30000,
);
