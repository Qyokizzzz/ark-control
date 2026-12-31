import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import {
  MAPS,
  RCON_COMMAND_FEATURE,
  commandSchema,
  commandPermission,
  effectiveGameConfig,
  PARALLEL_MAPS_FEATURE,
  SHARED_MAP_FILES_FEATURE,
  createInstanceBatchSchema,
  createInstanceSchema,
  startMapBatchSchema,
  stopMapBatchSchema,
} from '@ark-control/common';
import type { Command, Host, Instance, MapStartJob } from '@ark-control/common';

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
  encryptSecret: (value: string) => value,
  newToken: () => randomUUID(),
  parse: (schema: { parse: (input: unknown) => unknown }, input: unknown) => schema.parse(input),
}));
vi.mock('@/control/config-changes', async () => import('./config-changes'));
vi.mock('@/control/lifecycle', async () => import('./lifecycle'));
vi.mock('@/workspaces/access', () => ({
  allowed: () => true,
  requireAccess: vi.fn(),
  requireAccountAccess: vi.fn(),
  hostTarget: (hostId: string) => ({ hostId }),
}));
vi.mock('@/workspaces/context', () => ({ workspaceContext: { getStore: () => undefined } }));
vi.mock('@/workspaces/dashboard', () => ({ workspaceDashboard: vi.fn() }));
vi.mock('@/qq/platform-bot', () => ({ withPlatformBot: vi.fn() }));
vi.mock('@/qq/businesses', () => ({ attachBotBusinesses: vi.fn() }));

import { ControlService } from './control.service';
import { startCapacity } from './start-capacity';
import { advanceMapStarts, queueMapStarts, queueMapStops } from './map-starts';
import { requireAccess } from '@/workspaces/access';

function fixture() {
  type Row = { id: string; status?: string };
  const scope = randomUUID();
  let resources = new Map<string, Row>();
  const list = async <T extends Row = Row>(kind: string) =>
    structuredClone(
      [...resources].filter(([key]) => key.startsWith(kind + '/')).map(([, row]) => row),
    ) as T[];
  const db = {
    workspaceId: scope,
    list,
    get: async <T extends Row = Row>(kind: string, id: string) =>
      structuredClone(resources.get(kind + '/' + id) ?? null) as T | null,
    put: async <T extends Row>(kind: string, row: T) => {
      resources.set(kind + '/' + row.id, structuredClone(row));
    },
    listBy: async (kind: string, field: string, value: string) =>
      (await list<Row & Record<string, unknown>>(kind)).filter((row) => row[field] === value),
    inStates: async (kind: string, states: string[]) =>
      (await list(kind)).filter((row) => states.includes(row.status ?? '')),
    async transaction<T>(run: (connection: never) => Promise<T>) {
      const snapshot = structuredClone(resources);
      try {
        return await run({} as never);
      } catch (error) {
        resources = snapshot;
        throw error;
      }
    },
    findIdempotentCommand: async (key: string) =>
      (await list<Command>('commands')).find(({ idempotencyKey }) => idempotencyKey === key),
  };
  const control = new ControlService(db as never);
  const addHost = async () => {
    const host = {
      id: randomUUID(),
      status: 'online',
      features: [SHARED_MAP_FILES_FEATURE, 'steam-branches-v1'],
      lastSeenAt: new Date(Date.now() + 1000).toISOString(),
    } as Host;
    await db.put('hosts', host);
    return host;
  };
  const tick = () =>
    db.transaction(async (connection) =>
      advanceMapStarts(
        db as never,
        control,
        {
          instances: await list<Instance>('instances'),
          hosts: await list<Host>('hosts'),
          commands: await list<Command>('commands'),
        },
        connection,
      ),
    );
  return { control, db, addHost, tick };
}

it('previews and creates all twelve maps with shared settings and rolls back a late port conflict', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const existing = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  await db.put('cluster-settings', {
    id: 'cluster-12',
    branch: 'public',
    serverNamePrefix: '十二通',
  });
  const rows = await control.previewInstanceBatch({
    hostId: host.id,
    clusterId: 'cluster-12',
    maps: MAPS.map(({ value }) => value),
  });
  expect(rows).toHaveLength(12);
  expect(rows[0]).toMatchObject({
    name: '孤岛',
    sessionName: '十二通-孤岛',
    gamePort: 7779,
    queryPort: 27016,
  });
  expect(rows.some((row) => row.rconPort === existing.rconPort)).toBe(false);

  const config = { maxPlayers: 60, pve: false, harvest: 50, modIds: ['731604991'] };
  const payload = createInstanceBatchSchema.parse({
    hostId: host.id,
    clusterId: 'cluster-12',
    maps: rows,
    config,
    idempotencyKey: randomUUID(),
  });
  const conflict = { ...rows[11]!, rconPort: rows[0]!.rconPort };
  await expect(
    control.createInstanceBatch({ ...payload, maps: [...rows.slice(0, 11), conflict] }),
  ).rejects.toThrow('TCP');
  expect(await db.list('instances')).toHaveLength(1);
  const ids = await control.createInstanceBatch(payload);
  expect(await control.createInstanceBatch(payload)).toEqual(ids);
  const created = (await db.list<Instance>('instances')).filter((map) => ids.includes(map.id));
  expect(created).toHaveLength(12);
  expect(created.every((map) => map.config.harvest === 50 && map.status === 'stopped')).toBe(true);
  expect(new Set(created.map((map) => map.config.sessionName)).size).toBe(12);
});

it('prepares and starts maps sequentially per host, with independent progress and retries elsewhere', async () => {
  const { control, db, addHost, tick } = fixture();
  const firstHost = await addHost();
  const secondHost = await addHost();
  const addMap = async (
    host: Host,
    map: 'TheIsland' | 'Gen2',
    gamePort: number,
    installed: boolean,
  ) => {
    const row = await control.createInstance(
      createInstanceSchema.parse({
        hostId: host.id,
        map,
        gamePort,
        queryPort: gamePort + 10,
        rconPort: gamePort + 20,
      }),
    );
    const instance = { ...row, installed };
    await db.put('instances', instance);
    return instance;
  };
  const first = await addMap(firstHost, 'TheIsland', 7777, false);
  const next = await addMap(firstHost, 'Gen2', 7781, true);
  const other = await addMap(secondHost, 'TheIsland', 7777, true);
  const running = { ...(await addMap(secondHost, 'Gen2', 7781, true)), status: 'running' as const };
  await db.put('instances', running);
  const input = startMapBatchSchema.parse({
    instanceIds: [first.id, next.id, other.id, running.id],
  });
  await queueMapStarts(db as never, input);
  expect(await queueMapStarts(db as never, input)).toHaveLength(3);

  await tick();
  const started = await db.list<Command>('commands');
  expect(started.map(({ instanceId, kind }) => [instanceId, kind])).toEqual([
    [first.id, 'install'],
    [other.id, 'start'],
  ]);
  const installation = started[0]!;
  await db.put('commands', {
    ...installation,
    status: 'succeeded',
    completedAt: new Date().toISOString(),
  });
  await tick();
  expect(await db.list('commands')).toHaveLength(2);
  await db.put('instances', { ...first, installed: true });
  await tick();
  const launch = (await db.list<Command>('commands')).find(
    (task) => task.instanceId === first.id && task.kind === 'start',
  );
  expect(launch).toBeDefined();
  expect(await db.list('commands')).toHaveLength(3);

  await db.put('commands', { ...launch!, status: 'failed', error: 'RCON 端口 7797/TCP 被占用。' });
  await tick();
  expect(await db.get<MapStartJob>('map-start-jobs', first.id)).toMatchObject({
    status: 'failed',
    error: 'RCON 端口 7797/TCP 被占用。',
  });
  expect(await db.get<MapStartJob>('map-start-jobs', next.id)).toMatchObject({
    status: 'starting',
  });
  expect(await db.get<MapStartJob>('map-start-jobs', running.id)).toBeNull();
});

it.each([false, true])(
  'schedules restarts alongside starts only on parallel agents (%s)',
  async (parallel) => {
    const { control, db, addHost, tick } = fixture();
    const host = await addHost();
    const island = await control.createInstance(
      createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
    );
    const center = await control.createInstance(
      createInstanceSchema.parse({
        hostId: host.id,
        map: 'TheCenter',
        gamePort: 7779,
        queryPort: 27016,
        rconPort: 27021,
      }),
    );
    await db.put('instances', { ...island, installed: true, status: 'running', pid: 1234 });
    await db.put('instances', { ...center, installed: true });
    if (parallel)
      await db.put('hosts', { ...host, features: [...host.features!, PARALLEL_MAPS_FEATURE] });
    const input = startMapBatchSchema.parse({
      instanceIds: [island.id, center.id],
      restartIds: [island.id],
      countdownSeconds: 45,
      batchId: randomUUID(),
    });
    await queueMapStarts(db as never, input);
    expect(requireAccess).toHaveBeenCalledWith(
      'maps.restart',
      expect.objectContaining({ instanceId: island.id }),
    );
    expect(requireAccess).toHaveBeenCalledWith(
      'maps.start',
      expect.objectContaining({ instanceId: center.id }),
    );

    await tick();
    const [restart] = await db.list<Command>('commands');
    expect(await db.list('commands')).toHaveLength(parallel ? 2 : 1);
    expect(restart).toMatchObject({
      instanceId: island.id,
      kind: 'restart',
      payload: { countdownSeconds: 45, workshopBatchId: input.batchId },
    });
    await db.put('commands', {
      ...restart!,
      status: 'succeeded',
      completedAt: new Date().toISOString(),
    });
    await tick();
    expect(await db.list<Command>('commands')).toContainEqual(
      expect.objectContaining({
        instanceId: center.id,
        kind: 'start',
        payload: expect.objectContaining({ countdownSeconds: 0, workshopBatchId: input.batchId }),
      }),
    );
    await queueMapStarts(db as never, input);
    expect(await db.get<MapStartJob>('map-start-jobs', island.id)).toMatchObject({
      kind: 'restart',
      status: 'succeeded',
      commandId: restart!.id,
    });
  },
);

it('terminates active starts and gracefully stops running maps in one idempotent batch', async () => {
  const { control, db, addHost, tick } = fixture();
  const host = await addHost();
  const add = (port: number) =>
    control.createInstance(
      createInstanceSchema.parse({
        hostId: host.id,
        map: 'TheIsland',
        gamePort: port,
        queryPort: port + 10,
        rconPort: port + 20,
      }),
    );
  const starting = await add(7777);
  const running = await add(7781);
  const recovered = await add(7785);
  await db.put('instances', { ...starting, installed: true });
  await queueMapStarts(db as never, startMapBatchSchema.parse({ instanceIds: [starting.id] }));
  await tick();
  const [start] = await db.list<Command>('commands');
  expect(start?.kind).toBe('start');
  await db.put('commands', { ...start!, status: 'executing' });
  await db.put('instances', {
    ...starting,
    installed: true,
    status: 'starting',
    pid: 145,
    desiredState: 'running',
  });
  await db.put('instances', { ...running, installed: true, status: 'running', pid: 146 });
  await db.put('instances', { ...recovered, status: 'starting', pid: null });
  const input = stopMapBatchSchema.parse({
    countdownSeconds: 25,
    targets: [starting, running, recovered].map(({ id }) => ({
      instanceId: id,
      idempotencyKey: randomUUID(),
    })),
  });
  const result = await queueMapStops(db as never, control, input);
  expect(result).toMatchObject([
    { status: 'submitted', command: { kind: 'force-stop', payload: { terminateStartup: true } } },
    { status: 'submitted', command: { kind: 'stop', payload: { countdownSeconds: 25 } } },
    { status: 'submitted', command: { kind: 'force-stop', payload: { terminateStartup: true } } },
  ]);
  expect(await db.get('commands', start!.id)).toMatchObject({ status: 'cancelling' });
  expect(await db.get('map-start-jobs', starting.id)).toMatchObject({ status: 'cancelled' });
  expect(await db.get('instances', starting.id)).toMatchObject({
    status: 'stopping',
    desiredState: 'stopped',
  });
  expect(await queueMapStops(db as never, control, input)).toEqual(result);
  expect(await db.list('commands')).toHaveLength(4);
});

it('interrupts a queued start before the first heartbeat but never interrupts an unrelated task', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const map = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  const id = randomUUID();
  const command = { id, instanceId: map.id, hostId: host.id, status: 'queued', payload: {} };
  const input = stopMapBatchSchema.parse({
    targets: [{ instanceId: map.id, idempotencyKey: randomUUID() }],
  });
  await db.put('instances', { ...map, status: 'starting' });
  await db.put('commands', { ...command, kind: 'install' });
  expect(await queueMapStops(db as never, control, input)).toMatchObject([{ status: 'failed' }]);
  expect(await db.get('commands', id)).toMatchObject({ status: 'queued' });
  await db.put('commands', { ...command, kind: 'start' });
  await db.put('instances', { ...map, status: 'stopped', pid: null });
  expect(await queueMapStops(db as never, control, input)).toMatchObject([
    { status: 'submitted', command: { kind: 'force-stop', payload: { terminateStartup: true } } },
  ]);
  expect(await db.get('commands', id)).toMatchObject({ status: 'cancelled' });
});

it('withdraws automatic launch during preparation and lets the matching install finish', async () => {
  const { control, db, addHost, tick } = fixture();
  const host = await addHost();
  const map = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  await queueMapStarts(db as never, startMapBatchSchema.parse({ instanceIds: [map.id] }));
  await tick();
  const [install] = await db.list<Command>('commands');
  expect(install?.kind).toBe('install');
  await db.put('commands', { ...install!, status: 'executing' });
  await db.put('instances', { ...map, status: 'installing' });
  const input = stopMapBatchSchema.parse({
    targets: [{ instanceId: map.id, idempotencyKey: randomUUID() }],
  });
  const result = await queueMapStops(db as never, control, input);
  expect(result).toMatchObject([
    { status: 'submitted', command: { status: 'succeeded', result: { startupCancelled: true } } },
  ]);
  expect(await db.get('commands', install!.id)).toMatchObject({ status: 'executing' });
  await db.put('commands', { ...install!, status: 'succeeded' });
  await db.put('instances', { ...map, installed: true });
  await tick();
  expect(await db.list<Command>('commands')).toHaveLength(2);
  expect(await queueMapStops(db as never, control, input)).toEqual(result);
});

it('queues graceful shutdowns independently, skips stopped maps and cancels a waiting startup', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const other = await addHost();
  const add = (hostId: string, map: 'TheIsland' | 'TheCenter' | 'Gen2', port: number) =>
    control.createInstance(
      createInstanceSchema.parse({
        hostId,
        map,
        gamePort: port,
        queryPort: port + 10,
        rconPort: port + 20,
      }),
    );
  const running = await add(host.id, 'TheIsland', 7777);
  const idle = await add(host.id, 'TheCenter', 7781);
  const waiting = await add(host.id, 'Gen2', 7785);
  const unavailable = await add(other.id, 'TheIsland', 7777);
  await db.put('instances', { ...running, installed: true, status: 'running', pid: 100 });
  await db.put('instances', { ...unavailable, installed: true, status: 'running', pid: 200 });
  await db.put('hosts', { ...other, status: 'offline', lastSeenAt: '2020-01-01T00:00:00Z' });
  await queueMapStarts(db as never, startMapBatchSchema.parse({ instanceIds: [waiting.id] }));
  const payload = stopMapBatchSchema.parse({
    countdownSeconds: 15,
    targets: [unavailable, running, idle, waiting].map(({ id }) => ({
      instanceId: id,
      idempotencyKey: randomUUID(),
    })),
  });
  const results = await queueMapStops(db as never, control, payload);
  expect(results.map(({ id, status }) => [id, status])).toEqual([
    [unavailable.id, 'failed'],
    [running.id, 'submitted'],
    [idle.id, 'skipped'],
    [waiting.id, 'submitted'],
  ]);
  expect(requireAccess).toHaveBeenCalledWith(
    'maps.stop',
    expect.objectContaining({ instanceId: running.id }),
  );
  expect(results[1]).toMatchObject({
    command: { kind: 'stop', payload: { countdownSeconds: 15 } },
  });
  expect(await db.get<MapStartJob>('map-start-jobs', waiting.id)).toMatchObject({
    status: 'cancelled',
  });
  expect(await queueMapStops(db as never, control, payload)).toEqual(results);
  expect(await db.list('commands')).toHaveLength(2);
});

it('saves standalone mod updates without touching clustered maps or partially applying stale selections', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const base = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  const standalone = { ...base, clusterId: '' };
  const second = { ...standalone, id: randomUUID() };
  const grouped = { ...standalone, id: randomUUID(), clusterId: 'group' };
  for (const map of [standalone, second, grouped]) await db.put('instances', map);
  await control.configureStandaloneMods([standalone.id, second.id], true);
  await expect(control.configureStandaloneMods([second.id, grouped.id], false)).rejects.toThrow();
  expect(await db.get('instances', grouped.id)).toEqual(grouped);
  expect(await db.get('instances', second.id)).toEqual({ ...second, autoUpdateMods: true });
  await control.configureStandaloneMods([standalone.id], false);
  expect(await db.get('instances', standalone.id)).toEqual({
    ...standalone,
    autoUpdateMods: false,
  });
});

it('applies a saved prefix to this group only and rolls back overlong names', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const base = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  const actor = { id: randomUUID(), name: 'Admin', email: 'admin@example.com' } as Parameters<
    typeof control.configureCluster
  >[3];
  const island = {
    ...base,
    clusterId: 'group',
    name: '孤岛',
    config: {
      ...base.config,
      sessionName: '自定义',
      extraSettingsIni: '[SessionSettings]\nSessionName=Old\n[ServerSettings]\nServerPVE=True',
    },
  };
  const center = { ...island, id: randomUUID(), name: '中心岛' };
  const other = { ...island, id: randomUUID(), clusterId: 'other' };
  for (const map of [island, center, other]) await db.put('instances', map);
  const read = async (id: string) => (await db.get<Instance>('instances', id))!;
  await control.configureCluster('group', '新区', false, actor);
  await control.configureCluster('group', undefined, false, actor, true);
  expect(await db.get('cluster-settings', 'group')).toMatchObject({
    serverNamePrefix: '新区',
    autoUpdateMods: true,
  });
  expect(await read(island.id)).toEqual(island);
  expect(await control.configureCluster('group', '新区', true, actor)).toMatchObject({
    updatedMaps: 2,
  });
  expect(effectiveGameConfig((await read(island.id)).config)).toMatchObject({
    sessionName: '新区-孤岛',
    pve: true,
  });
  expect((await read(center.id)).config.sessionName).toBe('新区-中心岛');
  expect(await read(other.id)).toEqual(other);
  expect(await control.configureCluster('group', '新区', true, actor)).toMatchObject({
    updatedMaps: 0,
  });
  expect(await db.list('config-audit-details')).toHaveLength(2);
  expect(await db.list('commands')).toHaveLength(0);
  await expect(control.configureCluster('group', 'a'.repeat(77), true, actor)).rejects.toThrow(
    '80',
  );
  expect((await read(island.id)).config.sessionName).toBe('新区-孤岛');
  expect(await db.get('cluster-settings', 'group')).toMatchObject({
    serverNamePrefix: '新区',
    autoUpdateMods: true,
  });
  await control.configureCluster('group', undefined, false, actor, false);
  expect(await db.get('cluster-settings', 'group')).toMatchObject({ autoUpdateMods: false });
  await control.configureCluster('group', '', true, actor);
  expect((await read(center.id)).config.sessionName).toBe('中心岛');
});

it('queues RCON only for running maps on compatible hosts and rejects duplicate or multiline actions', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const map = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  const input = commandSchema.parse({
    kind: 'rcon',
    message: 'DestroyWildDinos',
    idempotencyKey: randomUUID(),
  });
  expect(commandPermission.rcon).toBe('maps.rcon');
  await db.put('instances', { ...map, installed: true });
  await expect(control.enqueue(map.id, input)).rejects.toThrow('运行状态');
  await db.put('instances', { ...map, installed: true, status: 'running', pid: 123 });
  await expect(control.enqueue(map.id, input)).rejects.toThrow('更新主机助手');
  await db.put('hosts', { ...host, features: [RCON_COMMAND_FEATURE] });
  for (const message of [' ', 'ListPlayers\nSaveWorld', 'abc\0def'])
    await expect(control.enqueue(map.id, { ...input, message })).rejects.toThrow();
  const action = await control.enqueue(map.id, input);
  expect(action.payload.message).toBe('DestroyWildDinos');
  expect((await control.enqueue(map.id, input)).id).toBe(action.id);
  await expect(control.enqueue(map.id, { ...input, idempotencyKey: randomUUID() })).rejects.toThrow(
    '已有执行中的任务',
  );
});

it('waits for real host capacity after seven 15 GB reservations and resumes automatically', async () => {
  const { control, db, addHost, tick } = fixture();
  const host = await addHost();
  const metrics = { freeMemoryMb: Math.round(119.4 * 1024), cpuPercent: 15 };
  await db.put('hosts', { ...host, features: [...host.features!, PARALLEL_MAPS_FEATURE], metrics });
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) {
    const map = await control.createInstance(
      createInstanceSchema.parse({
        hostId: host.id,
        map: 'TheIsland',
        gamePort: 7777 + i * 2,
        queryPort: 27015 + i,
        rconPort: 28015 + i,
        config: { maxPlayers: 72 },
      }),
    );
    await db.put('instances', { ...map, installed: true });
    ids.push(map.id);
  }
  await queueMapStarts(
    db as never,
    startMapBatchSchema.parse({ instanceIds: ids, batchId: randomUUID() }),
  );
  await tick();
  await tick();
  const commands = await db.list<Command>('commands');
  expect(commands).toHaveLength(7);
  expect(await db.get<MapStartJob>('map-start-jobs', ids[7]!)).toMatchObject({
    status: 'queued',
    commandId: null,
    error: null,
    waitReason: expect.stringMatching(/105.0 GB.*11.4 GB.*15.0 GB.*3.6 GB/),
  });
  const first = await db.get<Instance>('instances', ids[0]!);
  await db.put('instances', { ...first!, status: 'running', pid: 123, memoryMb: 8192 });
  await db.put('commands', { ...commands[0]!, status: 'succeeded' });
  await db.put('hosts', {
    ...host,
    features: [...host.features!, PARALLEL_MAPS_FEATURE],
    metrics: { ...metrics, freeMemoryMb: metrics.freeMemoryMb - 8192 },
  });
  await tick();
  expect(await db.list('commands')).toHaveLength(8);
  expect(await db.get<MapStartJob>('map-start-jobs', ids[7]!)).toMatchObject({
    status: 'starting',
    error: null,
  });
});

it('queues individual starts on temporary pressure and rejects a full disk', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const map = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  await db.put('instances', { ...map, installed: true });
  const input = commandSchema.parse({ kind: 'start', idempotencyKey: randomUUID() });
  const metrics = {
    freeMemoryMb: 1024,
    cpuPercent: 91,
    diskFreeGb: 0,
    diskTotalGb: 100,
    gameDiskMeasured: true,
  };
  await db.put('hosts', { ...host, metrics });
  await expect(control.enqueue(map.id, input)).rejects.toThrow('工作盘已满');
  await db.put('hosts', { ...host, metrics: { ...metrics, diskFreeGb: 40 } });
  expect(await control.enqueue(map.id, input)).toMatchObject({
    status: 'queued',
    payload: { waitForCapacity: true },
    progress: expect.stringContaining('自动重试'),
  });
});

it('excludes waiting peers but reserves a launch leased in the same poll', async () => {
  const { control, db, addHost } = fixture();
  const host = await addHost();
  const map = await control.createInstance(
    createInstanceSchema.parse({ hostId: host.id, map: 'TheIsland' }),
  );
  await db.put('instances', { ...map, installed: true });
  await db.put('hosts', { ...host, metrics: { freeMemoryMb: 2048, cpuPercent: 1 } });
  const first = await control.enqueue(
    map.id,
    commandSchema.parse({ kind: 'start', idempotencyKey: randomUUID() }),
  );
  const waiting = (await db.get<Instance>('instances', map.id))!;
  const target = { ...map, id: randomUUID() };
  const recovered = {
    ...host,
    metrics: { freeMemoryMb: 16 * 1024, cpuPercent: 1 } as NonNullable<Host['metrics']>,
  };
  expect(startCapacity(recovered, target, [waiting], [first]).waiting).toBe('');
  expect(
    startCapacity(recovered, target, [waiting], [{ ...first, status: 'leased' }]).waiting,
  ).toContain('自动重试');
});
