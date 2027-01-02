import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import mysql from 'mysql2/promise';
import {
  type Json,
  arkShopTimedPoints,
  courierSettingsSchema,
  courierTrophies,
  offerName,
  platformRequestSchema,
  playerKey,
  validateShopConfig,
} from '@ark-control/common';
import { ManagementService } from './management.service';
import { runInWorkspace, workspaceContext } from '../workspaces/context';
import { Database } from '../infrastructure/database';
import { migrateSignedBalances } from '../infrastructure/arkshop-players';
import { quote, finishPlatformOrder, platformMessage } from './platform-shop';
import { publicCatalog, loadPublicShop } from './public-shop';
import { courierPrice, newCode } from './courier';
import { applyChange } from './platform-wallet';
import { expireShopBan } from './shop-enforcement';

it('settles offline kits and recycling once, rejects fabricated credits and corrects stale counts', async () => {
  const hostId = randomUUID(),
    map = randomUUID(),
    publicationId = randomUUID(),
    steamId = '76561198000000001';
  const records = new Map<string, unknown>([
    ['instances', { id: map, hostId, clusterId: 'demo', status: 'stopped' }],
    ['managed-players', { vip: [] }],
    [
      'shop-history',
      {
        scopeId: 'cluster:demo',
        config: {
          Kits: { daily: { DefaultAmount: 1, Points: 50 }, box: { DefaultAmount: 2 } },
          SellItems: { ore: { Type: 'item', Price: 20 } },
        },
      },
    ],
  ]);
  const wallet = { Points: 0, Reserved: 0, Kits: '{}', version: 0 };
  const connection = {
    execute: async (sql: string, args: unknown[]) => {
      if (sql.includes('FROM resources'))
        return [
          [...records.entries()]
            .filter(
              ([k, v]) =>
                k.startsWith('shop-anomalies') && (v as { status: string }).status === 'due',
            )
            .map(([, v]) => v),
        ];
      if (sql.startsWith('UPDATE resources')) {
        if (sql.includes("kind='shop-anomalies'"))
          Object.assign(records.get('shop-anomalies' + args[3]) as object, { status: 'settled' });
        return [];
      }
      if (sql.startsWith('SELECT')) return [[wallet]];
      wallet.Points = Number(args[0]);
      wallet.Kits = String(args[3]);
      wallet.version++;
      return [];
    },
  };
  const db = {
    transaction: (run: (c: unknown) => unknown) => run(connection),
    get: (table: string, id: string) => records.get(table + id) ?? records.get(table),
    put: (table: string, row: { id: string }) => records.set(table + row.id, row),
  } as unknown as Database;
  const base = { steamId, publicationId, occurredAt: 1, expiresAt: 2, quantity: 1, amount: 0 };
  async function send(data: object) {
    const order = platformRequestSchema.parse({ ...base, id: randomUUID(), ...data });
    const result = await platformMessage(db, hostId, map, order, vi.fn());
    expect(await platformMessage(db, hostId, map, order, vi.fn())).toEqual(result);
    return result;
  }
  const daily = {
    kind: 'delivered-kit',
    product: 'daily',
    kitRemaining: 1,
    kitPoints: 50,
    before: 0,
    after: 50,
  };
  expect(await send(daily)).toMatchObject({ balance: 50, restricted: false });
  expect(
    await send({ ...daily, product: 'box', kitRemaining: 2, kitPoints: 0, before: 50 }),
  ).toMatchObject({ balance: 50, restricted: false });
  const sale = {
    kind: 'delivered-sell',
    product: 'ore',
    quantity: 2,
    amount: 40,
    before: 50,
    after: 90,
  };
  expect(await send(sale)).toMatchObject({ balance: 90, restricted: false });
  expect(await send({ ...daily, before: 90, after: 140 })).toMatchObject({
    balance: 90,
    restricted: true,
    kits: { daily: { Amount: 0 } },
  });
  expect(await send({ ...sale, before: 90, amount: 100, after: 190 })).toMatchObject({
    balance: 90,
    restricted: true,
  });
  expect(JSON.parse(wallet.Kits)).toEqual({ daily: { Amount: 0 }, box: { Amount: 1 } });
  expect(wallet.version).toBe(5);
});

it('settles a delivered VIP purchase once, even after expiry, and records a shortfall', async () => {
  const hostId = randomUUID(),
    map = randomUUID(),
    steamId = '76561198000000001';
  const publicationId = randomUUID();
  const records = new Map<string, unknown>([
    ['instances', { id: map, hostId, clusterId: 'demo', status: 'stopped' }],
    ['managed-players', { vip: [] }],
    [
      'shop-history',
      {
        scopeId: 'cluster:demo',
        config: {
          General: { Permissions: { Default: { PriceMultiplier: 0.9 } } },
          ShopItems: { food: { Type: 'item', Price: 125, Permissions: { Default: 0.8 } } },
        },
      },
    ],
  ]);
  const wallet = { Points: 200, Reserved: 0, Kits: {}, version: 0 };
  const connection = {
    execute: async (sql: string, values: number[]) => {
      if (sql.includes('FROM resources'))
        return [
          [...records.entries()]
            .filter(
              ([k, v]) =>
                k.startsWith('shop-anomalies') && (v as { status: string }).status === 'due',
            )
            .map(([, v]) => v),
        ];
      if (sql.startsWith('UPDATE resources')) {
        if (sql.includes("kind='shop-anomalies'"))
          Object.assign(records.get('shop-anomalies' + values[3]) as object, { status: 'settled' });
        return [];
      }
      if (sql.startsWith('SELECT')) return [[wallet]];
      wallet.Points = values[0]!;
      wallet.version++;
      return [];
    },
  };
  const db = {
    transaction: (run: (c: unknown) => unknown) => run(connection),
    get: (table: string, id: string) => records.get(table + id) ?? records.get(table),
    put: (table: string, row: { id: string }) => records.set(table + row.id, row),
    remove: (table: string, id: string) => records.delete(table + id),
  } as unknown as Database;
  const sale = platformRequestSchema.parse({
    kind: 'delivered-buy',
    id: randomUUID(),
    steamId,
    publicationId,
    product: 'food',
    amount: 200,
    quantity: 2,
    before: 200,
    after: 0,
    occurredAt: 1,
    expiresAt: 2,
  });
  const send = (id: string) => platformMessage(db, hostId, map, { ...sale, id }, vi.fn());
  expect(await send(sale.id)).toMatchObject({ balance: 0, restricted: false });
  expect(await send(sale.id)).toMatchObject({ balance: 0, version: 1 });
  expect(wallet.version).toBe(1);
  const overdrawn = randomUUID();
  expect(await send(overdrawn)).toMatchObject({ balance: 0, restricted: true });
  expect(await send(overdrawn)).toMatchObject({ balance: 0, version: 2 });
  expect(wallet.Points).toBe(0);
  const key = 'shop-restrictions' + playerKey('cluster:demo', steamId);
  expect(records.get(key)).not.toHaveProperty('debt');
  records.set('instances', { id: map, hostId, clusterId: 'demo', status: 'running' });
  records.set('shop-publications', { publicationId });
  const attempt = {
    ...sale,
    id: randomUUID(),
    kind: 'buy' as const,
    expiresAt: Date.now() + 25000,
    player: { ip: '192.0.2.8', machineId: 'trusted-device' },
  };
  const verify = (req: typeof attempt) => platformMessage(db, hostId, map, req, vi.fn());
  const denied = await verify(attempt);
  expect(denied).toMatchObject({ ok: false, balance: 0, debt: true });
  expect(await verify(attempt)).toEqual(denied);
  expect(records.has('shop-anomalies' + attempt.id)).toBe(false);
  expect(records.get('shop-anomalies' + overdrawn)).toMatchObject({ status: 'due', due: 200 });
  expect(wallet.version).toBe(2);
  const invalid = platformRequestSchema.parse({
    kind: 'restricted-attempt',
    id: randomUUID(),
    steamId,
    occurredAt: 1,
    expiresAt: 2,
    rejectedInput: { product: 'missing', quantity: -7 },
    player: attempt.player,
  });
  await platformMessage(db, hostId, map, invalid, vi.fn());
  expect(records.get('shop-anomalies' + invalid.id)).toMatchObject({
    reason: 'invalid-input',
    restrictedAtAttempt: true,
    request: { rejectedInput: invalid.rejectedInput },
  });
  expect(wallet.version).toBe(2);
  const credit = (amount: number) =>
    applyChange(connection as never, 'workspace', 'cluster:demo', steamId, {
      kind: 'adjust',
      amount,
    });
  await expect(credit(-1)).rejects.toThrow();
  expect((await credit(100)).balance).toBe(100);
  await expect(credit(-1)).rejects.toThrow();
  expect((await credit(100)).balance).toBe(0);
  expect(records.get('shop-anomalies' + overdrawn)).toMatchObject({ status: 'settled' });
  expect((await credit(200)).balance).toBe(200);
  const approved = { ...attempt, id: randomUUID(), supportsLocalSales: true };
  expect(await verify(approved)).toMatchObject({
    ok: true,
    balance: 0,
    restricted: false,
    localSales: true,
  });
  expect(records.get('platform-requests' + approved.id)).toMatchObject({
    status: 'pending',
    debit: 200,
  });
  const reply = await verify(approved);
  expect(reply).toMatchObject({
    ok: true,
    balance: 0,
    restricted: false,
    localSales: true,
    groups: expect.any(Array),
  });
  expect(records.has(key)).toBe(false);
  expect(await verify(approved)).toEqual(reply);
  expect(wallet.Points).toBe(0);
});

const settings = vi.hoisted(() => ({
  DATABASE_HOST: '127.0.0.1',
  DATABASE_USER: 'root',
  DATABASE_PORT: Number(process.env.ARKSHOP_TEST_PORT),
  DATABASE_PASSWORD: process.env.ARKSHOP_TEST_PASSWORD ?? '',
  DATABASE_NAME: 'test_shop_' + crypto.randomUUID().replaceAll('-', ''),
}));
vi.mock('@/control', () => ({
  ControlService: class {},
  activeCommand: () => false,
  nowIso: () => new Date().toISOString(),
}));
vi.mock('./dino-grants', () => ({ DinoGrantsService: class {} }));
vi.mock('@/workspaces/access', async () => import('../workspaces/access'));
vi.mock('@/infrastructure/config', () => ({ config: settings }));
vi.mock('@/infrastructure', () => ({
  Database: class {},
  BusinessError: class extends Error {
    constructor(code: string, msg: string) {
      super(msg);
    }
  },
}));
vi.mock('@/infrastructure/errors', async () => import('@/infrastructure'));
vi.mock('@/infrastructure/schema', async () => import('../infrastructure/schema'));
vi.mock('@/workspaces/context', async () => import('../workspaces/context'));

it('preserves server-captured purchase identity without treating a bad address as a rejected order', () => {
  const order = {
    id: randomUUID(),
    steamId: '76561198258861532',
    kind: 'buy',
    product: 'food',
    expiresAt: Date.now() + 20000,
    occurredAt: Date.now(),
  };
  const player = {
    gameName: '测试玩家',
    characterId: '4294967296',
    tribeName: '测试部落',
    tribeId: '1234',
    ip: '192.0.2.42:27015',
  };
  expect(platformRequestSchema.parse({ ...order, player }).player).toEqual({
    ...player,
    ip: '192.0.2.42',
  });
  expect(
    platformRequestSchema.parse({ ...order, player: { ...player, ip: 'unknown' } }).player?.ip,
  ).toBeUndefined();
});

it('uses tier pricing for products only and keeps kit permissions and sale lots', () => {
  const config = {
    General: {
      Permissions: {
        Default: { PriceMultiplier: 1 },
        god: { PriceMultiplier: 0.5, Amount: 50000 },
      },
    },
    ShopItems: {
      a: { Type: 'item', Price: 11, ResourceType: 'weapon' },
      b: { Type: 'item', Price: 20, Permissions: { god: 1 } },
    },
    Kits: { k: { Permissions: 'god', DefaultAmount: 1 } },
    SellItems: { s: { Price: 60, Amount: 3 } },
  };
  expect(validateShopConfig(config)).toEqual([]);
  const buy = { kind: 'buy' as const, product: 'a', quantity: 2, amount: 12 };
  expect(quote(config, buy, ['god']).total).toBe(12);
  expect(() => quote(config, buy, ['Default'])).toThrow();
  expect(quote(config, { ...buy, product: 'b', amount: 40 }, ['god']).total).toBe(40);
  expect(() => quote(config, { ...buy, product: 'b', amount: 40 }, ['Default'])).toThrow('权限');
  expect(quote(config, { ...buy, kind: 'sell', product: 's', amount: 120 }, ['god']).total).toBe(
    120,
  );
  expect(arkShopTimedPoints(config, ['god'])).toBe(50000);
  expect(offerName('Rex', 'god', 0.5)).toBe('Rex · GOD 50%折扣');
  const preview = publicCatalog(config, undefined, 'god');
  expect(preview.items.map((x) => x.price).sort((a, b) => a - b)).toEqual([6, 20]);
  expect(preview.kits[0]).toMatchObject({ requirement: 'god', price: 0 });
  expect(preview.sellItems[0]).toMatchObject({ amount: 3, price: 60 });
  expect(publicCatalog(config, null, 'god').items.find((x) => x.key === 'a')?.price).toBe(11);
  expect(
    validateShopConfig({ ...config, ShopItems: { a: { Price: 1, Permissions: { god: -1 } } } }),
  ).not.toEqual([]);
});

const element = {
  Type: 'item',
  Price: 1000,
  Items: [
    {
      Amount: 100,
      Blueprint:
        "Blueprint'/Game/PrimalEarth/CoreBlueprints/Resources/PrimalItemResource_Element.PrimalItemResource_Element'",
    },
  ],
};
it('validates the courier item before discounts and denies blacklisted senders even when free', () => {
  const steam = '76561198012345678';
  const settings = courierSettingsSchema.parse(undefined);
  const order = (overrides: Partial<typeof settings>) =>
    courierPrice({ ShopItems: { element } }, [], 'element', 3, steam, {
      ...settings,
      ...overrides,
    });
  expect(order({})).toBe(15);
  expect(order({ percent: 25 })).toBe(8);
  expect(order({ mode: 'fixed', fixed: 12 })).toBe(12);
  expect(order({ whitelist: [steam] })).toBe(0);
  expect(() => order({ whitelist: [steam], blacklist: [steam] })).toThrow('禁止');
  expect(() =>
    courierPrice({}, [], 'other', 1, steam, { ...settings, whitelist: [steam] }),
  ).toThrow('只支持');
  expect(courierSettingsSchema.safeParse({ ...settings, blacklist: ['bad'] }).success).toBe(false);
  expect(courierSettingsSchema.safeParse({ ...settings, percent: -1 }).success).toBe(false);
});
it('quotes every listed single trophy, excluding bundles and inaccessible offers', () => {
  expect(new Set(courierTrophies.map((t) => t.alias)).size).toBe(18);
  for (const t of courierTrophies) {
    const item = { Type: 'item', Price: 51, Items: [{ Blueprint: t.blueprint, Amount: 1 }] };
    const config = {
      ShopItems: {
        item,
        bundle: { ...item, Price: 1, Items: [...item.Items, ...item.Items] },
        locked: { ...item, Price: 2, Permissions: { VIP: 0.5 } },
      },
    };
    expect(courierPrice(config, [], t.id, 3)).toBe(77);
  }
});
it('prices actual units using permitted offers, rounds once, and uses mixed codes', () => {
  const config = {
    ShopItems: {
      element,
      vip: { ...element, Price: 850, Permissions: 'vip2' },
      shard: {
        ...element,
        Items: [
          {
            Amount: 10000,
            Blueprint: element.Items[0]!.Blueprint.replaceAll('Element', 'ElementShard'),
          },
        ],
      },
    },
  };
  expect(courierPrice(config, [], 'element', 100)).toBe(500);
  expect(courierPrice(config, ['vip2'], 'element', 3)).toBe(13);
  expect(courierPrice(config, [], 'shard', 1)).toBe(1);
  expect(courierPrice(config, [], 'shard', 10000)).toBe(500);
  expect(() => courierPrice({}, [], 'shard', 1)).toThrow();
  for (let i = 0; i < 100; i++) expect(newCode()).toMatch(/^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{4}$/);
});
it('projects only public fields and filters offers by type, permission and bundle limits', () => {
  const config = {
    General: {
      resourceTypes: [{ resourceType: 'custom', description: '自定' }],
      Discord: 'secret',
    },
    ShopItems: {
      pet: {
        Type: 'dino',
        Description: '生物-霸王龙',
        Price: 20,
        GroupId: 'pet',
        ItemNumber: 7,
        Blueprint: 'secret',
      },
      member: {
        Type: 'dino',
        Description: '生物-霸王龙',
        Price: 10,
        GroupId: 'pet',
        ItemNumber: 7,
        Permissions: 'vip2',
      },
      item: { Type: 'item', resourceType: 'custom', Price: 12, Commands: ['secret'] },
      potion: { Type: 'item', ImprintPotion: true, Price: 2 },
    },
  };
  const guest = publicCatalog(config);
  expect(JSON.stringify(guest)).not.toContain('secret');
  expect(guest.resourceTypes).toContainEqual({ resourceType: 'custom', description: '自定' });
  expect(guest.items.find((i) => i.key === 'pet')).toMatchObject({
    resourceType: 'creature',
    maxQuantity: 1,
  });
  expect(guest.items.find((i) => i.key === 'item')?.maxQuantity).toBe(10000);
  expect(guest.items.find((i) => i.key === 'potion')?.maxQuantity).toBe(1);
  for (const vip of ['2', 'vip2', 'VIP2']) {
    const preview = publicCatalog(config, undefined, vip);
    expect(preview.previewVip).toBe('vip2');
    expect(preview.items.filter((i) => i.number === 7).map((i) => i.key)).toEqual(['member']);
  }
  expect(() => publicCatalog(config, undefined, 'admin')).toThrow();
  expect(publicCatalog(config, null, 'vip2').items.map((i) => i.key)).not.toContain('member');
  expect(publicCatalog(config, null).items.map((i) => i.key)).not.toContain('member');
});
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
      const initialPublication = randomUUID();
      const request = (kind: string, extra = {}) =>
        platformRequestSchema.parse({
          kind,
          publicationId: initialPublication,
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
          await db.put('shop-publications', {
            id: scope,
            publicationId: initialPublication,
          });
          await db.put('shop-history', {
            id: initialPublication,
            operationId: initialPublication,
            scopeId: scope,
            revision: 1,
            publishedRevision: 1,
            updatedAt: new Date().toISOString(),
            config: {
              ShopItems: {
                element,
                food: { Type: 'item', Price: 100, GroupId: 'food' },
                premium: { Type: 'item', Price: 50, GroupId: 'food', Permissions: 'VIP' },
              },
              Kits: {
                starter: { DefaultAmount: 1 },
                coins: { DefaultAmount: 1, Points: 50000 },
                overflow: { DefaultAmount: 1, Points: 50000 },
              },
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
        await expect(
          send(request('buy', { amount: 100, product: 'premium', groups: ['VIP'] })),
        ).rejects.toThrow('权限');
        expect((await read()).balance).toBe(500);
        const setVip = (vip: typeof stale.vip) =>
          db.pool.execute(
            'UPDATE arkshop_players SET VIP=? WHERE workspace_id=? AND scope_id=? AND SteamId=?',
            [JSON.stringify(vip), a, scope, steamId],
          );
        await expect(loadPublicShop(db, 'dazzle')).rejects.toThrow('未找到');
        await setVip([{ group: 'VIP', expiresAt: null }]);
        const preview = await loadPublicShop(db, 'dazzle', undefined, a, 'vip');
        expect(preview.items.map((i) => i.key)).toEqual(['element', 'premium']);
        const before = await loadPublicShop(db, 'dazzle', steamId, a);
        expect(before.items.map((i) => i.key)).toEqual(['element', 'premium']);
        expect((await loadPublicShop(db, 'dazzle', steamId, b)).items.map((i) => i.key)).toEqual([
          'element',
          'food',
        ]);
        await setVip([{ group: 'VIP', expiresAt: '2020-01-01T00:00:00Z' }]);
        expect((await loadPublicShop(db, 'dazzle', steamId, a)).items.map((i) => i.key)).toEqual([
          'element',
          'food',
        ]);
        await setVip([{ group: 'VIP', expiresAt: null }]);
        expect(await send(request('login'))).toMatchObject({ groups: ['Default', 'VIP'] });
        await expect(send(request('buy', { amount: 100, product: 'food' }))).rejects.toThrow(
          '更优惠',
        );
        await setVip([]);
        const player = {
          gameName: '测试玩家',
          characterId: '4294967296',
          tribeName: '测试部落',
          tribeId: '1234',
          ip: '192.0.2.42',
        };
        const occurredAt = Date.now();
        const buy = request('buy', { amount: 100, product: 'food', player, occurredAt });
        const responses = await Promise.all([send(buy), send(buy)]);
        expect(responses[0]).toEqual(responses[1]);
        expect((await read()).balance).toBe(400);
        expect(await db.get('platform-requests', buy.id)).toMatchObject({ player, occurredAt });
        const ledger = await db.get('ledger', buy.id);
        expect(ledger?.detail).toMatchObject({
          before: 500,
          balance: 400,
          unitPrice: 100,
          totalPrice: 100,
          occurredAt,
        });
        expect(ledger?.detail).not.toHaveProperty('player');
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
      await runInWorkspace(a, async () => {
        const user = '76561198258861534';
        const login = () => send(request('login', { steamId: user }));
        await login();
        const claim = request('kit', { steamId: user, product: 'coins' });
        const expected = { balance: 50000, kitPoints: 50000, kits: { coins: { Amount: 0 } } };
        await expect(send(claim)).resolves.toMatchObject(expected);
        await expect(send(claim)).resolves.toMatchObject(expected);
        await expect(send(request('kit', { steamId: user, product: 'coins' }))).rejects.toThrow(
          '次数不足',
        );
        await send({ id: claim.id, steamId: user, outcome: 'failed', reason: 'late' });
        expect(await login()).toMatchObject({ balance: 50000, kits: { coins: { Amount: 0 } } });
        expect(await db.get('ledger', claim.id)).toMatchObject({
          status: 'succeeded',
          detail: { amount: 50000, balance: 50000 },
        });
        await db.pool.execute(
          'UPDATE arkshop_players SET Points=2147483647 WHERE workspace_id=? AND scope_id=? AND SteamId=?',
          [a, scope, user],
        );
        const full = request('kit', { steamId: user, product: 'overflow' });
        await expect(send(full)).rejects.toThrow();
        const state = await login();
        expect(state).toMatchObject({ balance: 2147483647 });
        expect(state).not.toHaveProperty('kits.overflow');
        expect(await db.get('ledger', full.id)).toBeFalsy();
      });
      const management = new ManagementService(db, { audit: vi.fn() } as never, {} as never);
      await runInWorkspace(a, async () => {
        await expect(management.platformBalances(scope, [steamId])).rejects.toThrow('权限');

        await db.remove('shop-publications', scope);
        expect((await loadPublicShop(db, 'dazzle')).items).toHaveLength(3);
        await db.put('player-link-settings', {
          id: scope,
          suicide: { enabled: true, prices: { normal: 50, handcuffed: 500, noglin: 100 } },
        } as never);
        const suicide = request('suicide', { amount: 50, publicationId: undefined });
        await expect(send(request('suicide', { amount: 500 }))).rejects.toThrow();
        await expect(send(request('suicide', { amount: 10 }))).rejects.toThrow();
        const charged = await send(suicide);
        expect(charged).toMatchObject({ balance: 230 });
        expect(await send(suicide)).toEqual(charged);
        expect((await read()).balance).toBe(230);
        const refund = { id: suicide.id, steamId, outcome: 'failed', reason: 'cancelled' } as const;
        await send(refund);
        await send(refund);
        expect((await read()).balance).toBe(280);
        const success = request('suicide', {
          steamId: target,
          amount: 50,
          publicationId: undefined,
        });
        expect(await send(success)).toMatchObject({ balance: 70 });
        await send({ ...refund, steamId: target, id: success.id, outcome: 'delivered' });
        await send({ ...refund, steamId: target, id: success.id });
        expect((await read(target)).balance).toBe(70);
        await db.put('shop-publications', { id: scope, publicationId: initialPublication });
        const fail = refund;
        const otherMap = randomUUID();
        await db.put('instances', {
          id: otherMap,
          hostId: host,
          status: 'running',
          clusterId: 'dazzle',
        } as never);
        const receive = (r: Parameters<typeof platformMessage>[3]) =>
          platformMessage(db, host, otherMap, r, push);
        const post = request('courier-send', {
          product: 'element',
          quantity: 2,
          steamId: target,
          amount: 1,
        });
        const posted = await send(post);
        expect(posted).toMatchObject({ balance: 60, fee: 10 });
        const code = (posted as { parcel: { code: string } }).parcel.code;
        const claim = () => request('courier-claim', { product: code.toLowerCase() });
        expect((await receive(claim())).ok).toBe(false);
        const confirm = { ...fail, id: post.id, steamId: target, outcome: 'delivered' as const };
        await send(confirm);
        await send(confirm);
        expect(await send(request('courier-list', { steamId: target }))).toMatchObject({
          parcels: [{ code }],
        });
        expect(await receive(request('courier-list'))).toMatchObject({ parcels: [] });
        const first = claim();
        expect(await receive(first)).toMatchObject({
          parcel: { quantity: 2, product: 'element' },
          fee: 0,
        });
        expect((await send(claim())).ok).toBe(false);
        await receive({ ...fail, id: first.id });
        const second = claim();
        expect((await receive(second)).ok).toBe(true);
        await receive({ ...fail, id: second.id, outcome: 'delivered' });
        expect((await receive(claim())).ok).toBe(false);
        expect((await read(target)).balance).toBe(60);
        const cancel = request('courier-send', { product: 'element', steamId: target });
        await send(cancel);
        await send({ ...fail, id: cancel.id, steamId: target });
        expect((await read(target)).balance).toBe(60);
        await send(request('adjust', { steamId: target, amount: 10 }));
        await db.remove('instances', otherMap);
        await db.remove('instances', map);
        await db.put('shop-publications', { id: scope });
        await db.remove('shop-history', initialPublication);
        await db.put('workspaces', { id: a, status: 'active', ownerId: 'admin' } as never);
        await db.put('accounts', { id: 'admin', name: 'test' } as never);
      });
      await workspaceContext.run(
        {
          workspaceId: a,
          workspace: { id: a, role: 'owner' } as never,
          actor: { id: 'admin' } as never,
        },
        async () => {
          const vipGrant = {
            kind: 'vip-grant' as const,
            scopeId: scope,
            steamId,
            group: 'VIP',
            hours: 2,
            reason: 'offline',
            idempotencyKey: randomUUID(),
          };
          const [vipTask] = await management.enqueue(vipGrant);
          expect(vipTask?.status).toBe('succeeded');
          const first = (await read()).vip[0]!;
          expect(first.group).toBe('VIP');
          await management.enqueue(vipGrant);
          await management.enqueue({ ...vipGrant, idempotencyKey: randomUUID() });
          expect(Date.parse((await read()).vip[0]!.expiresAt!) - Date.parse(first.expiresAt!)).toBe(
            7200000,
          );
          await runInWorkspace(b, async () => expect((await read()).vip).toEqual([]));
          await management.enqueue({
            ...vipGrant,
            kind: 'vip-revoke',
            idempotencyKey: randomUUID(),
          });
          expect((await read()).vip).toEqual([]);
          const adjustment = {
            kind: 'coins' as const,
            scopeId: scope,
            steamId,
            amount: 10000,
            reason: 'offline',
            idempotencyKey: randomUUID(),
          };
          const [task] = await management.enqueue(adjustment);
          expect(task).toMatchObject({ status: 'succeeded', result: { balance: 10280 } });
          expect(await management.enqueue(adjustment)).toEqual([task]);
          const view = await management.state(scope, '', 1, 'all', 'players');
          expect(view.players.find((p) => p.steamId === steamId)).toMatchObject({
            balance: 10280,
            balanceVersion: task!.result!.version,
          });
          expect(view.tasks[0]?.id).toBe(task!.id);
          expect(view.shop).toBeNull();
          expect(view.links).toEqual([]);
          expect(view.ledger).toEqual([]);
          await runInWorkspace(a, async () => {
            await management.enqueue({
              ...adjustment,
              idempotencyKey: randomUUID(),
              amount: -10280,
              reason: 'QQ',
            });
          });
          expect(await management.platformBalances(scope, [steamId])).toEqual([
            expect.objectContaining({
              steamId,
              balance: 0,
              balanceVersion: Number(task!.result!.version) + 1,
            }),
          ]);
          expect(await management.platformBalances('cluster:other', [steamId])).toEqual([]);
          expect(await db.list('management-tasks')).not.toContainEqual(
            expect.objectContaining({ kind: 'wallet-notify' }),
          );
          const config = { ShopItems: { food: { Type: 'item', Price: 50 } } };
          await management.saveShop(scope, 0, config, 'F3');
          const preview = await management.publishPlatform(scope, 1);
          expect(preview.maps).toHaveLength(1);
          expect(preview.maps[0]?.changes).toContainEqual({
            section: 'ShopItems',
            added: 1,
            modified: 0,
            removed: 0,
          });
          expect(await db.list('shop-history')).toHaveLength(0);
          await management.publishPlatform(scope, 1, '发布');
          await management.publishPlatform(scope, 1, '重试');
          expect(await db.list('shop-history')).toHaveLength(1);
          const publicationId = (await db.get('shop-publications', scope))!.publicationId!;
          await management.saveShop(scope, 1, { ShopItems: {} }, 'F5');
          await expect(management.publishPlatform(scope, 1, '过期')).rejects.toThrow('草稿');
          for (const id of [map, randomUUID()]) {
            await db.put('instances', {
              id,
              hostId: host,
              status: 'running',
              clusterId: 'dazzle',
            } as never);
            await expect(
              management.platformCatalog(host, id, publicationId),
            ).resolves.toMatchObject({ config, uiKey: 'F3' });
            await management.platformCatalog(host, id, publicationId, {});
            expect((await db.get('shop-sync-status', id))?.platformPublication).toBe(publicationId);
          }
          await expect(
            management.platformCatalog(randomUUID(), map, publicationId),
          ).rejects.toThrow('主机');
          const shopView = await management.state(scope);
          expect(shopView.links).toHaveLength(2);
          expect(shopView.platformPublication).toBe(publicationId);
          await management.publishPlatform(scope, 2, '变更');
          await expect(management.platformCatalog(host, map, publicationId)).rejects.toThrow(
            '版本',
          );
          await expect(send(request('buy', { product: 'food', publicationId }))).rejects.toThrow(
            '最新商店',
          );
          expect((await read()).balance).toBe(0);
          const report = request('delivered-buy', {
            publicationId,
            product: 'food',
            quantity: 4,
            amount: 200,
            before: 200,
            after: 0,
            occurredAt: Date.now(),
          });
          const receive = () => management.reportDelivery(host, map, report, 'item');
          await expect(
            management.reportDelivery(randomUUID(), map, report, 'item'),
          ).rejects.toThrow();
          await receive();
          await receive();
          expect(
            (await management.anomalies(scope)).rows.filter((o) => o.id === report.id),
          ).toHaveLength(1);
          expect(await db.get('shop-anomalies', report.id)).toMatchObject({
            status: 'review',
            counted: false,
          });
          expect((await read()).balance).toBe(0);
          const confirm = () =>
            management.reviewAnomaly(report.id, {
              scopeId: scope,
              action: 'confirm',
              quantity: 2,
              amount: 100,
              note: '确认收到两件',
            });
          await confirm();
          await expect(confirm()).rejects.toThrow();
          expect(await send(request('login', { supportsLocalSales: true }))).toMatchObject({
            debt: true,
            localSales: false,
          });
          const next = { ...report, id: randomUUID() };
          await management.reportDelivery(host, map, next, 'interrupted');
          await management.reviewAnomaly(next.id, {
            scopeId: scope,
            action: 'confirm',
            quantity: 1,
            amount: 50,
            note: '第二单',
          });
          const credit = (amount: number) =>
            db.transaction((c) => applyChange(c, a, scope, steamId, { kind: 'adjust', amount }));
          await credit(60);
          expect((await read()).balance).toBe(60);
          await expect(credit(-10)).rejects.toThrow('未结算');
          await credit(50);
          expect((await read()).balance).toBe(10);
          expect(await db.get('shop-anomalies', report.id)).toMatchObject({
            status: 'settled',
            settledBalance: 10,
          });
          expect(await db.get('ledger', report.id)).toMatchObject({ status: 'succeeded' });
          expect(await db.get('shop-anomalies', next.id)).toMatchObject({ status: 'due' });
          await management.reviewAnomaly(next.id, {
            scopeId: scope,
            action: 'waive',
            note: '免除余单',
          });
          expect(await send(request('login', { supportsLocalSales: true }))).toMatchObject({
            debt: false,
            localSales: true,
            balance: 10,
          });
          await receive();
          expect(await db.get('shop-anomalies', report.id)).toMatchObject({ status: 'settled' });
        },
      );
      await runInWorkspace(b, async () => {
        expect((await read()).balance).toBe(0);
        expect((await db.platformBalances(scope, [steamId]))[0]?.balanceVersion).toBe(0);
        await db.pool.query('ALTER TABLE arkshop_players ADD CHECK (Points >= 0)');
        const id = playerKey(scope, steamId);
        const legacy = { id, orderId: randomUUID(), debt: 1000 };
        await db.put('shop-restrictions', legacy);
        await migrateSignedBalances(db.pool);
        await migrateSignedBalances(db.pool);
        expect((await read()).balance).toBe(0);
        expect(await db.get('shop-restrictions', id)).toEqual({ id, orderId: legacy.orderId });
        expect(await send(request('login', { supportsLocalSales: true }))).toMatchObject({
          balance: 0,
          restricted: true,
          localSales: false,
        });
        for (const amount of [600, 400])
          await db.transaction((c) =>
            applyChange(c, b, scope, steamId, { kind: 'adjust', amount }),
          );
        expect((await read()).balance).toBe(0);
        await db.remove('shop-restrictions', id);
        const sale = request('delivered-buy', {
          product: 'food',
          quantity: 10,
          amount: 1000,
          before: 1000,
          after: 0,
          occurredAt: Date.now(),
        });
        const receipt = await send(sale);
        expect(receipt).toMatchObject({ balance: 0, restricted: true });
        expect(await send(sale)).toEqual(receipt);
        expect((await db.platformBalances(scope, [steamId]))[0]?.balance).toBe(0);
        expect(await db.get('shop-restrictions', id)).toMatchObject({
          strikes: 1,
          orderId: sale.id,
        });
        await db.transaction((c) =>
          applyChange(c, b, scope, steamId, { kind: 'adjust', amount: 1000 }),
        );
        expect(await db.get('shop-anomalies', sale.id)).toMatchObject({
          status: 'settled',
          due: 1000,
        });
        expect(await send(request('login', { supportsLocalSales: true }))).toMatchObject({
          debt: false,
          restricted: true,
          localSales: false,
        });
        const peer = randomUUID();
        const origin = (await db.get('instances', map))!;
        await db.put('instances', {
          ...origin,
          name: '测试图',
          map: 'Extinction',
          mapLabel: '灭绝',
          gamePort: 7803,
        });
        await db.put('instances', {
          ...origin,
          id: peer,
          name: '跨图测试',
          map: 'TheIsland',
          mapLabel: '孤岛',
          gamePort: 7804,
        });
        await db.put('instances', { ...origin, id: randomUUID(), clusterId: 'other' });
        const version = (await read()).balanceVersion;
        const player = { ip: '192.0.2.90', mac: '02:00:00:00:00:01', machineId: 'device' };
        const attempt = {
          product: 'food',
          amount: 100,
          before: 0,
          after: -100,
          player,
          restrictionId: sale.id,
          accountVersion: version,
          supportsLocalSales: true,
        };
        for (const overrides of [{ restrictionId: undefined }, { accountVersion: 0 }]) {
          const stale = request('buy', { ...attempt, ...overrides });
          expect(await send(stale)).toMatchObject({ ok: false });
          expect(await db.get('shop-anomalies', stale.id)).toMatchObject({
            counted: false,
            strikes: 1,
          });
        }
        const second = request('buy', attempt);
        const denied = await send(second);
        expect(await send(second)).toEqual(denied);
        expect(await db.get('shop-anomalies', second.id)).toMatchObject({
          action: 'logout',
          location: { id: map, mapLabel: '灭绝', gamePort: 7803 },
          strikes: 2,
          request: { player },
        });
        expect((await db.list('management-tasks')).filter((t) => t.kind === 'logout')).toHaveLength(
          1,
        );
        const onPeer = (r: typeof second) => platformMessage(db, host, peer, r, push);
        expect(await onPeer(request('login'))).toMatchObject({
          restrictionId: sale.id,
          restricted: true,
        });
        const third = request('restricted-attempt', {
          ...attempt,
          rejectedInput: { product: 'food', quantity: -1 },
          occurredAt: Date.now(),
        });
        const response = await onPeer(third);
        expect(await onPeer(third)).toEqual(response);
        expect(await db.get('shop-anomalies', third.id)).toMatchObject({
          action: 'ban',
          location: { id: peer, mapLabel: '孤岛', gamePort: 7804 },
          strikes: 3,
        });
        await db.put('instances', { ...origin, id: peer, name: '已改名', gamePort: 7900 });
        expect((await read()).lastShopAnomaly?.location).toMatchObject({
          id: peer,
          name: '跨图测试',
          gamePort: 7804,
        });
        const bans = await db.list('player-bans');
        expect(bans).toHaveLength(1);
        const ban = bans[0]!;
        expect(ban.targets).toEqual({ steam: true, ips: [], devices: [] });
        expect(Date.parse(ban.expiresAt!) - Date.parse(ban.createdAt)).toBe(7 * 86400000);
        const tasks = (await db.list('management-tasks')).filter((t) => t.kind === 'ban');
        expect(tasks.map((t) => t.instanceId).sort()).toEqual([map, peer].sort());
        await db.put('management-tasks', { ...tasks[0]!, status: 'succeeded' });
        await db.put('player-bans', {
          ...ban,
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        });
        await expireShopBan(db, ban.id);
        await expireShopBan(db, ban.id);
        expect((await db.get('player-bans', ban.id))?.revokedAt).toBeTruthy();
        expect((await db.get('management-tasks', tasks[1]!.id))?.status).toBe('cancelled');
        expect((await db.list('management-tasks')).filter((t) => t.kind === 'unban')).toHaveLength(
          1,
        );
        expect((await read()).balance).toBe(0);
      });
    } finally {
      await db.pool.end();
      await admin.query('DROP DATABASE ??', [settings.DATABASE_NAME]);
      await admin.end();
    }
  },
  30000,
);

it('inherits only configured lower VIP kits when StackKits is enabled', () => {
  const names = [
    'Default',
    'vip1',
    'vip2',
    'vip3',
    'vip4',
    'vip5',
    'svip',
    'ssvip',
    'sssvip',
    'god',
  ];
  const config = {
    General: {
      StackKits: true,
      Permissions: Object.fromEntries(
        [...names].reverse().map((name) => [name, { PriceMultiplier: 1 }]),
      ),
    },
    Kits: {
      ...Object.fromEntries(names.map((name) => [name, { Permissions: name, DefaultAmount: 1 }])),
      special: { Permissions: 'staff, vip2', Price: 10 },
      private: { Permissions: 'staff' },
    },
    ShopItems: { gun: { Permissions: 'vip1', Price: 1 } },
  };
  const request = { kind: 'kit' as const, quantity: 1, amount: 0, product: 'vip1' };
  const claim = (product: string, group: string) =>
    quote(config, { ...request, product }, ['Default', group]);
  for (const [rank, group] of names.entries())
    for (const [required, key] of names.entries()) {
      if (rank >= required)
        expect(claim(key, group).kit).toMatchObject({ id: key, initial: 1, delta: -1 });
      else expect(() => claim(key, group)).toThrow();
    }
  expect(publicCatalog(config).kits.find((k) => k.key === 'vip1')?.requirement).toBe('VIP1 及以上');
  expect(() => claim('private', 'god')).toThrow();
  expect(claim('special', 'staff').total).toBe(0);
  expect(
    quote(config, { ...request, product: 'special', kind: 'buy-kit', amount: 10 }, ['vip3']).total,
  ).toBe(10);
  expect(() =>
    quote(config, { ...request, product: 'gun', kind: 'buy', amount: 1 }, ['vip2']),
  ).toThrow();
  expect(() => claim('vip1', 'vip9')).toThrow();
  expect(validateShopConfig({ ...config, General: { StackKits: 'true' } })).toContain(
    'General.StackKits 必须为布尔值。',
  );
  config.General.StackKits = false;
  expect(() => claim('vip1', 'vip2')).toThrow();
  expect(claim('vip1', 'vip1').total).toBe(0);
  expect(publicCatalog(config).kits.find((k) => k.key === 'vip1')?.requirement).toBe('vip1');
});

it('only credits the published points on redemption, not on purchasing kit uses', () => {
  const config = { Kits: { coin: { Price: 50, Points: 50000, DefaultAmount: 1 } } };
  const req = { kind: 'kit' as const, product: 'coin', quantity: 1, amount: 0 };
  expect(quote(config, req, ['Default']).points).toBe(50000);
  expect(quote(config, { ...req, kind: 'buy-kit', amount: 50 }, ['Default']).points).toBe(0);
  expect(publicCatalog(config).kits[0]?.points).toBe(50000);
  const invalidKits: Record<string, Json>[] = [
    { Points: 0 },
    { Points: -1 },
    { Points: 1.5 },
    { Points: 100000001 },
    { Points: '100' },
    { Points: 50, Items: [{}] },
    { Commands: [{ Command: 'AddPoints {steamid} 500' }] },
  ];
  for (const coin of invalidKits) {
    const bad = { Kits: { coin } };
    expect(validateShopConfig(bad)).not.toEqual([]);
    expect(() => quote(bad, req, ['Default'])).toThrow();
  }
});
