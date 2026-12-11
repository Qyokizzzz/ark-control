import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  ARKSHOP_GROUP_WALLET_FEATURE,
  ARKSHOP_SHARED_WALLET_FEATURE,
  ARKSHOP_WALLET_FEATURE,
  emptyPlayer,
  playerKey,
} from '@ark-control/common';
import type { ArkShopWallet, Instance, Json, ManagementTask } from '@ark-control/common';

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
  decryptSecret: (value: string) => value,
  encryptSecret: (value: string) => 'encrypted:' + value,
}));
vi.mock('@/control', () => ({
  ControlService: class {},
  activeCommand: () => false,
  nowIso: () => new Date().toISOString(),
}));
vi.mock('./independent-shop.service', () => ({ IndependentShopService: class {} }));
vi.mock('./dino-grants', () => ({ DinoGrantsService: class {} }));
vi.mock('@/workspaces/access', () => ({
  allowed: () => true,
  gameTarget: () => ({}),
  groupWalletTarget: () => ({}),
  requireGameAccess: vi.fn(),
}));
vi.mock('@/workspaces/context', () => ({ workspaceContext: { getStore: () => undefined } }));

import { ManagementService } from './management.service';

const scopeId = 'cluster:Test';
const steam = '76561198000000001';
const other = '76561198000000002';
const sessionFeatures = [
  ARKSHOP_GROUP_WALLET_FEATURE,
  ARKSHOP_SHARED_WALLET_FEATURE,
  ARKSHOP_WALLET_FEATURE,
  'management-v1',
];
const descriptor: ArkShopWallet = {
  table: 'ArkShopPlayers',
  database: 'arkshop_test',
  engine: 'mysql',
  signature: 'a'.repeat(64),
};

async function setup() {
  type RecordRow = { id: string };
  const kinds = new Map<string, Map<string, RecordRow>>();
  const get = vi.fn(async (kind: string, id: string) =>
    structuredClone(kinds.get(kind)?.get(id) ?? null),
  );
  const list = vi.fn(async (kind: string) =>
    structuredClone([...(kinds.get(kind)?.values() ?? [])]),
  );
  const db = {
    get,
    list,
    put: async <T extends RecordRow>(kind: string, value: T) => {
      if (!kinds.has(kind)) kinds.set(kind, new Map());
      kinds.get(kind)!.set(value.id, structuredClone(value));
    },
    listBy: async (kind: string, field: keyof ManagementTask, value: string) =>
      ((await list(kind)) as ManagementTask[]).filter((row) => row[field] === value),
    remove: async (kind: string, id: string) => {
      kinds.get(kind)?.delete(id);
    },
    inStates: async (kind: string, states: string[]) =>
      ((await list(kind)) as ManagementTask[]).filter((task) => states.includes(task.status)),
    transaction: <T>(run: (connection: unknown) => Promise<T>) => run({}),
  };
  const maps = ['Wallet source', 'Current map', 'Next map'].map(
    (name, index) =>
      ({
        id: randomUUID(),
        hostId: randomUUID(),
        name,
        createdAt: new Date(index * 1000).toISOString(),
        status: 'stopped',
        clusterId: 'Test',
        plugins: {
          checkedAt: new Date().toISOString(),
          installed: ['arkshop'],
          loaded: null,
          pid: null,
        },
      }) as Instance,
  );
  for (const map of maps) {
    await db.put('instances', map);
    await db.put('hosts', {
      id: map.hostId,
      status: 'online',
      features: sessionFeatures,
      lastSeenAt: new Date().toISOString(),
    });
  }
  for (const id of [steam, other]) await db.put('managed-players', emptyPlayer(scopeId, id));
  const service = new ManagementService(
    db as never,
    { audit: vi.fn() } as never,
    { mode: async () => 'arkshop' } as never,
    {} as never,
  );
  const source = maps[0]!;
  const bind = async (wallet: ArkShopWallet, sharedMysql?: Record<string, Json>) => {
    await service.bindWallet(scopeId);
    expect(await service.poll(source.hostId)).toEqual([]);
    const [task] = await service.poll(source.hostId, sessionFeatures);
    expect(task).toMatchObject({
      kind: 'wallet-bind',
      walletOnly: true,
      instanceId: '',
      payload: { mapIds: expect.arrayContaining([source.id]) },
    });
    return service.acknowledge(source.hostId, task!.id, {
      status: 'succeeded',
      result: { wallet, ...(sharedMysql ? { sharedMysql } : {}) },
    });
  };
  return { db, service, source, maps, bind };
}

it('leases coin work on the shared table when all maps are stopped and there are no preflight links', async () => {
  const { db, service, source, bind } = await setup();
  expect(await bind({ ...descriptor, engine: 'sqlite', table: 'Players' })).toMatchObject({
    status: 'failed',
  });
  expect(await bind(descriptor)).toMatchObject({ status: 'succeeded' });
  expect(await db.get('arkshop-wallets', scopeId)).toMatchObject({
    ...descriptor,
    hostId: source.hostId,
    groupWallet: true,
  });
  const [task] = await service.enqueue({
    scopeId,
    steamId: steam,
    kind: 'coins',
    amount: 10000,
    idempotencyKey: randomUUID(),
    reason: '测试',
  });
  expect(await service.poll(source.hostId, sessionFeatures)).toMatchObject([
    { id: task!.id, payload: { walletSignature: descriptor.signature, amount: 10000 } },
  ]);
  expect(db.get.mock.calls.some(([kind]) => kind === 'economy-links')).toBe(false);
  expect(db.list.mock.calls.some(([kind]) => kind === 'economy-links')).toBe(false);
});

it('continues to lease and settle by SteamID after every map in the group is removed', async () => {
  const { db, service, source, maps } = await setup();
  await service.initializeGroupWallets();
  const [migration] = await service.poll(source.hostId, sessionFeatures);
  expect(migration).toMatchObject({ walletOnly: true, kind: 'wallet-bind', instanceId: '' });
  await service.acknowledge(source.hostId, migration!.id, {
    status: 'succeeded',
    result: { wallet: descriptor },
  });
  for (const { id } of maps) await db.remove('instances', id);
  const [queued] = await service.enqueue({
    scopeId,
    steamId: steam,
    kind: 'coins',
    amount: 100,
    idempotencyKey: randomUUID(),
    reason: '试结算',
  });
  const [task] = await service.poll(source.hostId, sessionFeatures);
  expect(task).toMatchObject({ id: queued!.id, walletOnly: true, instanceId: '' });
  expect(task?.instance).toBeUndefined();
  await service.acknowledge(source.hostId, task!.id, {
    status: 'succeeded',
    result: { amount: 100, balance: 1000 },
  });
  expect(await db.get('managed-players', playerKey(scopeId, steam))).toMatchObject({
    balance: 1000,
  });
  expect(
    ((await db.list('management-tasks')) as ManagementTask[]).some(
      ({ kind }) => kind === 'wallet-notify',
    ),
  ).toBe(false);
});

it('acknowledges a transfer once and refreshes a recipient who changed maps after settlement', async () => {
  const { db, service, source, maps, bind } = await setup();
  const current = { ...maps[1]!, status: 'running' as const };
  const next = { ...maps[2]!, status: 'running' as const };
  await bind(descriptor);
  for (const map of [current, next]) {
    await db.put('instances', map);
    await db.put('instance-credentials', { id: map.id, rconPassword: 'test' });
  }
  const presence = (map: Instance, players: string[], time: number) =>
    db.put('player-presence', {
      id: map.id,
      instanceId: map.id,
      sampledAt: new Date(time).toISOString(),
      players: players.map((steamId) => ({ steamId })),
    });
  await presence(current, [steam, other], Date.now() - 1000);
  const [task] = await service.enqueue({
    scopeId,
    steamId: steam,
    kind: 'coins',
    instanceId: current.id,
    replyInGame: true,
    coinActivity: { kind: 'transfer', target: other, amount: 10000, targetName: 'Recipient' },
    idempotencyKey: randomUUID(),
    reason: '转账',
  });
  expect(task).toMatchObject({ instanceId: '', payload: { replyInstanceId: current.id } });
  await service.poll(source.hostId, sessionFeatures);
  const receipt = {
    status: 'succeeded' as const,
    result: { amount: -10000, balance: 80000, targetBalance: 20000 },
  };
  await service.acknowledge(source.hostId, task!.id, receipt);
  await service.acknowledge(source.hostId, task!.id, receipt);
  expect(await db.get('managed-players', playerKey(scopeId, other))).toMatchObject({
    balance: 20000,
  });
  const notices = ((await db.list('management-tasks')) as ManagementTask[]).filter(
    (row) => row.kind === 'wallet-notify',
  );
  expect(notices).toHaveLength(2);
  await presence(next, [other], Date.now());
  const [sender] = await service.poll(current.hostId, sessionFeatures);
  expect(sender).toMatchObject({
    steamId: steam,
    kind: 'wallet-notify',
    payload: { refresh: true, text: expect.any(String) },
  });
  await service.acknowledge(current.hostId, sender!.id, { status: 'succeeded' });
  expect(await service.poll(current.hostId, sessionFeatures)).toEqual([]);
  expect(await service.poll(next.hostId, sessionFeatures)).toMatchObject([
    { steamId: other, kind: 'wallet-notify', instanceId: next.id },
  ]);
  expect(await db.get('management-tasks', task!.id)).toMatchObject({ status: 'succeeded' });
});

it('accepts one SQLite player table for all maps on the same host', async () => {
  const { db, service, source, maps, bind } = await setup();
  for (const map of maps) await db.put('instances', { ...map, hostId: source.hostId });
  expect(await bind({ ...descriptor, engine: 'sqlite', table: 'Players' })).toMatchObject({
    status: 'succeeded',
    result: { wallet: { engine: 'sqlite' } },
  });
  const [task] = await service.enqueue({
    scopeId,
    steamId: steam,
    kind: 'coins',
    amount: 10000,
    reason: 'same-host balance',
    idempotencyKey: randomUUID(),
  });
  expect(await service.poll(source.hostId, sessionFeatures)).toMatchObject([
    { id: task!.id, instanceId: '', walletOnly: true },
  ]);
});

it('stores inherited MySQL credentials encrypted and removes them from public task results', async () => {
  const { db, bind } = await setup();
  const mysql = {
    UseMysql: true,
    MysqlHost: 'mysql.internal',
    MysqlPort: 3306,
    MysqlDB: 'arkshop_test',
    MysqlPlayersTable: 'ArkShopPlayers',
    MysqlUser: 'group',
    MysqlPass: 'private-secret',
  };
  const wallet = {
    ...descriptor,
    signature: createHash('sha256')
      .update(
        JSON.stringify([
          'mysql',
          mysql.MysqlHost,
          mysql.MysqlPort,
          mysql.MysqlDB,
          mysql.MysqlPlayersTable,
        ]),
      )
      .digest('hex'),
  };
  const completed = await bind(wallet, mysql);
  expect(completed).toMatchObject({ status: 'succeeded', result: { wallet } });
  expect(JSON.stringify(completed)).not.toContain('private-secret');
  const saved = await db.get('arkshop-wallet-connections', scopeId);
  expect(saved).toMatchObject({
    signature: wallet.signature,
    encryptedMysql: expect.stringMatching(/^encrypted:/),
  });
  expect(
    (await db.list('management-tasks')).every(
      (task) => !JSON.stringify(task).includes('private-secret'),
    ),
  ).toBe(true);
});
