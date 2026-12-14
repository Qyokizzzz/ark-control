import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  ARKSHOP_SHARED_WALLET_FEATURE,
  ARKSHOP_GROUP_WALLET_FEATURE,
  createInstanceSchema,
} from '@ark-control/common';
import type { Command, Instance } from '@ark-control/common';

vi.mock('@/infrastructure', () => ({
  Database: class {},
  BusinessError: class extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
  decryptSecret: (value: string) => value.replace(/^encrypted:/, ''),
}));
vi.mock('@/connections', () => ({ ConnectionsService: class {} }));
vi.mock('@/server-files', () => ({ ServerFilesService: class {} }));
vi.mock('@/control', () => ({
  activeCommand: () => false,
  nowIso: () => new Date().toISOString(),
}));
vi.mock('@/control/lifecycle', () => ({ removeInstanceResources: vi.fn() }));
import { AgentsService } from './agents.service';
import { PerformanceHistory } from '../performance/history';

async function fixture() {
  type Row = { id: string; status?: string };
  const rows = new Map<string, Row>();
  const list = async <T extends Row = Row>(kind: string) =>
    structuredClone(
      [...rows].filter(([key]) => key.startsWith(kind + '/')).map(([, row]) => row),
    ) as T[];
  const db = {
    workspaceId: randomUUID(),
    list,
    get: async <T extends Row = Row>(kind: string, id: string) =>
      structuredClone(rows.get(kind + '/' + id) ?? null) as T | null,
    put: async <T extends Row>(kind: string, value: T) => {
      rows.set(kind + '/' + value.id, structuredClone(value));
    },
    inStates: async (kind: string, states: string[]) =>
      (await list(kind)).filter(({ status }) => states.includes(status ?? '')),
    transaction: <T>(run: (connection: never) => Promise<T>) => run({} as never),
  };
  const hostId = randomUUID();
  await db.put('hosts', { id: hostId, status: 'online' });
  const service = new AgentsService(
    db as never,
    { agentConfigurations: async () => [] } as never,
    {} as never,
    new PerformanceHistory(),
  );
  const add = async (name: string, clusterId = 'same', otherHost = hostId) => {
    const config = createInstanceSchema.parse({
      name,
      hostId: otherHost,
      clusterId,
      map: 'TheIsland',
    });
    const map = {
      ...config,
      id: randomUUID(),
      installed: true,
      pid: null,
      status: 'stopped',
      plugins: {
        installed: ['arkshop'],
        loaded: null,
        pid: null,
        checkedAt: new Date().toISOString(),
      },
      createdAt: new Date((await list('instances')).length * 1000).toISOString(),
    } as Instance;
    await db.put('instances', map);
    await db.put('instance-credentials', {
      id: map.id,
      rconPassword: 'encrypted:fixture-password',
    });
    return map;
  };
  return { db, hostId, add, service };
}

it('sends the group connection only to its member maps and uses the same runtime cluster ID', async () => {
  const env = await fixture();
  const original = await env.add('Original');
  const second = await env.add('Second');
  const third = await env.add('Remote member', 'same', randomUUID());
  const other = await env.add('Other cluster', 'other');
  const mysql = {
    UseMysql: true,
    MysqlHost: 'mysql.internal',
    MysqlPort: 3306,
    MysqlUser: 'group',
    MysqlPass: 'shared-secret',
    MysqlDB: 'shared',
    MysqlPlayersTable: 'ArkShopPlayers',
  };
  await env.db.put('arkshop-wallets', {
    id: 'cluster:same',
    groupWallet: true,
    hostId: env.hostId,
    engine: 'mysql',
    signature: 'a'.repeat(64),
  });
  await env.db.put('arkshop-wallet-connections', {
    id: 'cluster:same',
    signature: 'a'.repeat(64),
    encryptedMysql: 'encrypted:' + JSON.stringify(mysql),
  });
  const result = await env.service.poll(env.hostId, [ARKSHOP_SHARED_WALLET_FEATURE]);
  const first = result.instances.find(({ id }) => id === original.id)!;
  const next = result.instances.find(({ id }) => id === second.id)!;
  const unrelated = result.instances.find(({ id }) => id === other.id)!;
  expect(first.runtimeClusterId).toBe(next.runtimeClusterId);
  expect(unrelated.runtimeClusterId).not.toBe(next.runtimeClusterId);
  expect(next.arkShopGroup?.members.map(({ id }) => id)).toEqual([
    original.id,
    second.id,
    third.id,
  ]);
  expect(next.arkShopGroup?.mysql).toEqual(mysql);
  expect(unrelated.arkShopGroup?.mysql).toBeUndefined();
});

it('requires an updated agent before a clustered ArkShop map is launched', async () => {
  const env = await fixture();
  const map = await env.add('Original');
  const id = randomUUID();
  await env.db.put('commands', {
    id,
    hostId: env.hostId,
    instanceId: map.id,
    kind: 'start',
    status: 'queued',
    payload: {},
    createdAt: new Date().toISOString(),
    leaseUntil: null,
  } as Command);
  const result = await env.service.poll(env.hostId, [ARKSHOP_GROUP_WALLET_FEATURE]);
  expect(result.commands).toEqual([]);
  expect(await env.db.get('commands', id)).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('自动沿用互通组的 ArkShop 账本'),
  });
});
