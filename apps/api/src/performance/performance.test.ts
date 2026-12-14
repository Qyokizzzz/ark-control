import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { permissionMask, PERFORMANCE_FRESH_MS, PERFORMANCE_HISTORY_MS } from '@ark-control/common';
import type {
  Instance,
  InstanceReport,
  PerformanceWindow,
  WorkspaceInfo,
} from '@ark-control/common';
import { workspaceContext } from '../workspaces/context';
import { PerformanceHistory } from './history';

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
  parse: (schema: { parse: (value: unknown) => unknown }, input: unknown) => schema.parse(input),
}));
vi.mock('@/infrastructure/errors', () => ({ BusinessError: class extends Error {} }));
vi.mock('@/auth', () => ({ Public: () => () => undefined }));
vi.mock('@/control', () => ({ ControlService: class {}, nowIso: () => new Date().toISOString() }));
vi.mock('@/control/lifecycle', () => ({ removeInstanceResources: vi.fn() }));
vi.mock('@/server-files', () => ({ ServerFilesService: class {} }));
vi.mock('@/agents/agent.guard', () => ({ AgentGuard: class {} }));
vi.mock('@/agents/agents.service', async () => import('../agents/agents.service'));
vi.mock('@/connections', () => ({ ConnectionsService: class {} }));
vi.mock('@/logs', () => ({ LogsService: class {} }));
import { AgentsController } from '../agents/agents.controller';
import { AgentsService } from '../agents/agents.service';
import { PerformanceController } from './controller';

const workspaceId = randomUUID();
const hostId = randomUUID();
const id = randomUUID();
const now = Date.now();
const sample: PerformanceWindow = {
  version: 1,
  pid: 543,
  sampledAtMs: now,
  frames: 100,
  windowMs: 5000,
  fps: 20,
  avgMs: 50,
  p95Ms: 65,
  p99Ms: 110,
  maxMs: 320,
  slowFrames: 2,
  threadCpuPercent: 85,
  processCpuPercent: 148,
  scopes: { saveWorld: { calls: 1, totalMs: 54, maxMs: 54 } },
};
const processState: InstanceReport = {
  id,
  installed: true,
  pid: sample.pid,
  status: 'running',
  startedAt: new Date(now - 3600000).toISOString(),
  cpuPercent: 1,
  memoryMb: 6550,
  lastError: null,
  buildId: null,
};
const map = { ...processState, hostId, clusterId: '' } as Instance;
const report: InstanceReport = { ...processState, performance: [sample] };

it('merges overlapping windows and ages them out without depending on synced host clocks', () => {
  const store = new PerformanceHistory();
  const received = now + 1_000_000;
  store.record(
    workspaceId,
    hostId,
    { ...report, performance: [{ ...sample, sampledAtMs: now - 5000 }, sample] },
    now,
    received,
  );
  store.record(workspaceId, hostId, report, now + 14000, received + 14000);
  const read = (time: number) => store.read(workspaceId, [map], id, time);
  expect(read(received).history).toHaveLength(2);
  expect(read(received).latest[id]?.receivedAtMs).toBe(received);
  expect(read(received + PERFORMANCE_FRESH_MS).latest).toEqual({});
  expect(read(received + PERFORMANCE_HISTORY_MS + 1).history).toEqual([]);
});

it('expires live data on stop and never carries a previous process across restart or tenant', () => {
  const store = new PerformanceHistory();
  store.record(workspaceId, hostId, report, now, now);
  expect(store.read(randomUUID(), [map], id, now).history).toEqual([]);
  expect(store.read(workspaceId, [{ ...map, hostId: randomUUID() }], id, now).history).toEqual([]);
  store.record(workspaceId, hostId, { ...report, status: 'stopped', pid: null }, now, now);
  expect(store.read(workspaceId, [map], id, now).latest).toEqual({});
  store.record(
    workspaceId,
    hostId,
    { ...report, startedAt: new Date(now + 1).toISOString() },
    now + 2,
    now + 2,
  );
  expect(store.read(workspaceId, [map], id, now + 2).history).toEqual([]);
});

it('passes the real heartbeat into scoped queries, excludes unowned reports and never persists telemetry', async () => {
  const store = new PerformanceHistory();
  const other = { ...map, id: randomUUID() };
  const foreign = { ...map, id: randomUUID(), hostId: randomUUID() };
  const maps = [map, other, foreign];
  const put = vi.fn();
  const db = {
    workspaceId,
    transaction: (run: (c: unknown) => unknown) => run({}),
    get: async () => ({ id: hostId, status: 'online' }),
    put,
    list: async () => maps,
  } as never;
  const agents = new AgentsService(db, {} as never, { heartbeat: async () => {} } as never, store);
  const controller = new AgentsController(agents, db, {} as never);
  const send = (instances: unknown[]) =>
    controller.heartbeat({ agentHostId: hostId } as never, {
      metrics: {
        cpuPercent: 30,
        cpuCores: 16,
        cpuModel: 'Test',
        totalMemoryMb: 32000,
        freeMemoryMb: 24000,
        diskFreeGb: 10,
        diskTotalGb: 100,
        sampledAt: new Date(now).toISOString(),
      },
      instances,
      runningCommands: [],
      console: [],
    });
  await send(maps.map((m) => ({ ...report, id: m.id })));
  for (const [kind, value] of put.mock.calls)
    if (kind === 'instances') expect(value).not.toHaveProperty('performance');
  const page = new PerformanceController(db, store);
  const workspace = {
    id: workspaceId,
    role: 'member',
    grants: [{ scope: { kind: 'map', id }, mask: permissionMask(['maps.read']) }],
  } as WorkspaceInfo;
  await workspaceContext.run({ workspaceId, workspace }, async () => {
    const data = await page.report(id);
    expect(Object.keys(data.latest)).toEqual([id]);
    expect(data.history[0]?.scopes?.saveWorld?.totalMs).toBe(54);
    await expect(page.report(other.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(page.replay(other.id, { hour: 10 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(page.events(other.id, {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(page.events(id, { day: '../test' })).rejects.toThrow();
    await expect(page.events(id, {})).resolves.toEqual({ items: [], total: 0 });
  });
  await workspaceContext.run(
    { workspaceId, workspace: { ...workspace, role: 'owner' } },
    async () => {
      expect(Object.keys((await page.report(id)).latest)).toEqual([id, other.id]);
      await send([{ ...report, performance: [{ frames: -1 }] }]);
      expect((await page.report(id)).latest[id]).toBeUndefined();
    },
  );
});
