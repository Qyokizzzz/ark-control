import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  SERVER_PLUGINS_FEATURE,
  SERVER_PLUGIN_MANAGEMENT_FEATURE,
  createInstanceSchema,
  pluginBatchUninstallSchema,
} from '@ark-control/common';
import type { Command, Instance, PluginKey } from '@ark-control/common';

const { noStop, noPlugins } = vi.hoisted(() => ({
  noStop: new Set<string>(),
  noPlugins: new Set<string>(),
}));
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
  dataDir: 'unused',
  parse: (schema: { parse: (input: unknown) => unknown }, input: unknown) => schema.parse(input),
  decryptSecret: (value: string) => value,
}));
vi.mock('@/control/lifecycle', async () => import('../control/lifecycle'));
vi.mock('@/auth', () => ({ Public: () => () => undefined }));
vi.mock('@/agents/agent.guard', () => ({ AgentGuard: class {} }));
vi.mock('@/connections', () => ({ ConnectionsService: class {} }));
vi.mock('@/server-files', () => ({ ServerFilesService: class {} }));
vi.mock('@/control', () => ({
  ControlService: class {},
  activeCommand: (item: Command) =>
    ['queued', 'leased', 'executing', 'cancelling'].includes(item.status),
  nowIso: () => new Date().toISOString(),
}));
vi.mock('@/workspaces/access', () => ({
  allowed: (permission: string, target?: { instanceId: string }) =>
    permission === 'maps.stop'
      ? !noStop.has(target?.instanceId ?? '')
      : permission === 'plugins.install'
        ? !noPlugins.has(target?.instanceId ?? '')
        : true,
  requireAccess: (permission: string, target: { instanceId: string }) => {
    if (permission === 'plugins.install' && noPlugins.has(target.instanceId))
      throw new Error('Forbidden');
  },
  requireMapAccess: (
    db: { get: (kind: string, id: string) => Promise<Instance> },
    _permission: string,
    id: string,
  ) => db.get('instances', id),
  gameTarget: (map: Instance) => ({ clusterId: map.clusterId }),
}));

import { AgentsService } from '../agents/agents.service';
import { PerformanceHistory } from '../performance/history';
import { newInstanceCommand } from '@/control/lifecycle';
import { ServerPluginsService } from './index';

const features = [SERVER_PLUGINS_FEATURE, SERVER_PLUGIN_MANAGEMENT_FEATURE];
const scopeId = 'cluster:test';
const plugin: PluginKey = 'improved-commands';
const other: PluginKey = 'permissions';
beforeEach(() => {
  noStop.clear();
  noPlugins.clear();
});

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
    put: async <T extends Row>(kind: string, row: T) => {
      rows.set(kind + '/' + row.id, structuredClone(row));
    },
    inStates: async (kind: string, states: string[]) =>
      (await list(kind)).filter((row) => states.includes(row.status ?? '')),
    commandsByIds: async (ids: string[]) =>
      (await list<Command>('commands')).filter(({ id }) => ids.includes(id)),
    transaction: <T>(run: (connection: never) => Promise<T>) => run({} as never),
  };
  const addHost = async () => {
    const id = randomUUID();
    await db.put('hosts', {
      id,
      status: 'online',
      platform: 'windows',
      features,
      lastSeenAt: new Date().toISOString(),
    });
    return id;
  };
  const mainHost = await addHost();
  const addMap = async (
    name: string,
    installed: PluginKey[],
    running = false,
    hostId = mainHost,
  ) => {
    const input = createInstanceSchema.parse({ hostId, name, map: 'TheIsland', clusterId: 'test' });
    const map = {
      ...input,
      id: randomUUID(),
      status: running ? 'running' : 'stopped',
      installed: true,
      pid: running ? 42 : null,
      createdAt: new Date().toISOString(),
      plugins: { installed, checkedAt: new Date().toISOString(), loaded: null, pid: null },
    } as Instance;
    await db.put('instances', map);
    await db.put('instance-credentials', { id: map.id, rconPassword: 'test' });
    return map;
  };
  const enqueueStop = vi.fn(
    async (
      id: string,
      input: Pick<Command, 'idempotencyKey' | 'kind'> & {
        countdownSeconds: number;
      },
    ) => {
      const map = (await db.get<Instance>('instances', id))!;
      const command = newInstanceCommand(map, input, { countdownSeconds: input.countdownSeconds });
      await db.put('commands', command);
      return command;
    },
  );
  const plugins = new ServerPluginsService(
    db as never,
    { enqueue: enqueueStop, audit: vi.fn() } as never,
  );
  const agents = new AgentsService(
    db as never,
    { agentConfigurations: async () => [] } as never,
    {} as never,
    new PerformanceHistory(),
  );
  const submit = (
    maps: Instance[],
    stopFirst?: boolean,
    idempotencyKey = randomUUID(),
    pluginIds: PluginKey[] = [plugin],
  ) =>
    plugins.uninstallBatch(
      pluginBatchUninstallSchema.parse({
        scopeId,
        stopFirst,
        idempotencyKey,
        targets: maps.map(({ id }) => ({ mapId: id, pluginIds })),
      }),
    );
  return {
    db,
    addMap,
    addHost,
    enqueueStop,
    plugins,
    submit,
    poll: (id: string) => agents.poll(id, features),
    agents,
  };
}

it('skips an already-uninstalled map and keeps running maps pending with stop disabled by default', async () => {
  const env = await fixture();
  const ready = await env.addMap('Ready', [plugin]);
  const absent = await env.addMap('Already removed', [], true);
  const running = await env.addMap('Running', [plugin], true, await env.addHost());
  const result = await env.submit([ready, absent, running]);
  expect(result.maps).toMatchObject([
    { id: ready.id, plugins: [{ status: 'queued' }] },
    { id: absent.id, plugins: [{ status: 'skipped' }] },
    { id: running.id, plugins: [{ status: 'blocked', message: '请先停止地图' }] },
  ]);
  expect(await env.db.list<Command>('commands')).toMatchObject([
    { instanceId: ready.id, kind: 'uninstall-plugin' },
  ]);
  expect(env.enqueueStop).not.toHaveBeenCalled();
});

it('deduplicates a batch and leases uninstall only after the same map has confirmed a normal stop', async () => {
  const env = await fixture();
  const running = await env.addMap('Running', [plugin, other], true);
  const absent = await env.addMap('Already removed', [], true, await env.addHost());
  const key = randomUUID();
  const result = await env.submit([running, absent], true, key, [plugin, other]);
  expect((await env.submit([absent, running], true, key, [other, plugin])).id).toBe(result.id);
  expect(env.enqueueStop).toHaveBeenCalledExactlyOnceWith(
    running.id,
    { kind: 'stop', countdownSeconds: 30, idempotencyKey: expect.any(String), maintenance: false },
    expect.any(Object),
  );
  const [stop] = (await env.poll(running.hostId)).commands;
  expect(stop).toMatchObject({ instanceId: running.id, kind: 'stop' });
  expect((await env.poll(running.hostId)).commands).toEqual([]);
  await env.agents.acknowledge(
    running.hostId,
    stop!.id,
    'succeeded',
    'Stopped',
    { stopped: true },
    null,
  );
  const [uninstall] = (await env.poll(running.hostId)).commands;
  expect(uninstall).toMatchObject({
    instanceId: running.id,
    kind: 'uninstall-plugin',
    payload: { uninstallAfterStop: stop!.id },
  });

  // The plugin can disappear after preview. A confirmed absent plugin is a successful skip.
  const installed = [plugin, other].filter((id) => id !== uninstall!.payload.pluginId);
  await env.agents.acknowledge(
    running.hostId,
    uninstall!.id,
    'succeeded',
    'Already absent',
    {
      plugins: { checkedAt: new Date().toISOString(), installed, pid: null, loaded: null },
      backupPath: null,
    },
    null,
  );
  expect((await env.plugins.uninstallBatchResult(result.id)).maps[0]?.plugins).toContainEqual({
    pluginId: uninstall!.payload.pluginId,
    status: 'skipped',
  });
  const [remaining] = (await env.poll(running.hostId)).commands;
  expect(remaining).toMatchObject({ payload: { pluginId: installed[0] } });
  await env.agents.acknowledge(
    running.hostId,
    remaining!.id,
    'succeeded',
    'Removed',
    {
      plugins: { checkedAt: new Date().toISOString(), installed: [], pid: null, loaded: null },
      backupPath: 'fixture-backup',
    },
    null,
  );
  expect((await env.plugins.uninstallBatchResult(result.id)).maps[0]?.plugins).toContainEqual({
    pluginId: installed[0],
    status: 'removed',
  });
  expect(await env.poll(absent.hostId)).toMatchObject({ commands: [] });
});

it.each(['failed', 'cancelled', 'unconfirmed'] as const)(
  'leaves plugins in place when shutdown is %s',
  async (outcome) => {
    const env = await fixture();
    const map = await env.addMap('Running', [plugin], true);
    const result = await env.submit([map], true);
    const [stop] = (await env.poll(map.hostId)).commands;
    await env.agents.acknowledge(
      map.hostId,
      stop!.id,
      outcome === 'unconfirmed' ? 'succeeded' : outcome,
      'Stop result',
      null,
      outcome === 'failed' ? 'RCON save failed' : null,
    );
    expect((await env.poll(map.hostId)).commands).toEqual([]);
    expect((await env.plugins.uninstallBatchResult(result.id)).maps[0]?.plugins).toMatchObject([
      { status: 'failed' },
    ]);
  },
);

it('checks stop permission independently and retains the single-map uninstall entry point', async () => {
  const env = await fixture();
  const running = await env.addMap('Running', [plugin], true);
  const stopped = await env.addMap('Stopped', [plugin]);
  noStop.add(running.id);
  const result = await env.submit([running], true);
  expect(result.maps[0]?.plugins).toMatchObject([
    { status: 'blocked', message: '没有此地图的停服权限' },
  ]);
  expect(env.enqueueStop).not.toHaveBeenCalled();

  await expect(
    env.plugins.uninstall({
      scopeId,
      mapId: stopped.id,
      pluginIds: [plugin],
      idempotencyKey: randomUUID(),
    }),
  ).resolves.toMatchObject({ commandId: expect.any(String), commandIds: [expect.any(String)] });

  noPlugins.add(running.id);
  await expect(env.plugins.uninstallBatchResult(result.id)).rejects.toMatchObject({
    code: 'WORKSPACE_FORBIDDEN',
  });
});
