import { mkdtemp, rm, writeFile, appendFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach, vi } from 'vitest';
import { performanceWindowSchema } from '@ark-control/common';
import type { PerformanceSample } from '@ark-control/common';
import { PerformanceArchive } from './archive';
import { aggregate, eventFor, localDate } from './rollup';

const hour = 3600000;
const now = Date.parse('2026-12-13T16:01:02Z');
const index = Math.floor(now / hour);
const key = 'workspace/host/island';
const query = { day: '2026-12-14', page: 1 };
const sample: PerformanceSample = {
  ...performanceWindowSchema.parse({
    version: 1,
    pid: 11,
    sampledAtMs: now,
    windowMs: 5000,
    frames: 100,
    avgMs: 50,
    fps: 20,
    maxMs: 510,
    p95Ms: 60,
    p99Ms: 80,
    slowFrames: 2,
    threadCpuPercent: 96,
    processCpuPercent: 127,
    census: {
      scanned: 560,
      dinos: 35,
      structures: 451,
      turrets: 5,
      unlocated: 0,
      truncated: false,
      durationMs: 2000,
      finishedAtMs: now - 30,
      cells: [[-1, 2, 35, 451, 5]],
    },
    scopes: {
      saveWorld: { calls: 1, totalMs: 210, maxMs: 210 },
      dino: { calls: 9000, totalMs: 1800, maxMs: 50, selfMs: 800 },
      ai: { calls: 10, totalMs: 600, maxMs: 100, selfMs: 100 },
      dinoWake: { calls: 62, totalMs: 60, maxMs: 2 },
    },
  }),
  receivedAtMs: now + 1000,
  recordedAtMs: now,
};
const dirs: string[] = [];
async function create() {
  const dir = await mkdtemp(join(tmpdir(), 'arkperf-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
it('distinguishes turret bursts from cost and retains phase totals and per-frame peaks on replay', () => {
  const turretWork = {
    totalMs: 540,
    peakMs: 26,
    busyFrames: 7,
    pausedScans: 13,
    peakCalls: 30,
    fire: { calls: 500, ms: 120 },
    search: { calls: 100, ms: 160 },
    trace: { calls: 900, ms: 180 },
  };
  const row = { ...sample, turretWork };
  expect(performanceWindowSchema.parse(row).turretWork).toEqual(turretWork);
  expect(
    performanceWindowSchema.safeParse({ ...row, turretWork: { ...turretWork, totalMs: 340 } })
      .success,
  ).toBe(false);
  expect(eventFor(key, row)?.tags).toEqual(expect.arrayContaining(['turret', 'turretBurst']));
  expect(eventFor(key, row)?.timing?.turret).toBe(10.8);
  expect(eventFor(key, { ...row, slowFrames: 0 })).toBeUndefined();
  const quiet = {
    ...sample,
    turretWork: {
      totalMs: 10,
      peakMs: 2,
      busyFrames: 0,
      pausedScans: 0,
      peakCalls: 1,
      fire: { calls: 2, ms: 4 },
    },
  };
  expect(eventFor(key, quiet)?.tags).not.toContain('turretBurst');
  const combined = aggregate([row, quiet], 60)[0]!.turretWork;
  expect(combined).toMatchObject({
    totalMs: 550,
    peakMs: 26,
    peakCalls: 30,
    fire: { calls: 502, ms: 124 },
    pausedScans: 13,
  });
  expect(combined?.trace).toBeUndefined();
  expect(aggregate([row, sample], 60)[0]?.turretWork).toBeUndefined();
});

it('marks observations once per slow window and counts only exclusive scope time', () => {
  expect(localDate(now)).toBe(query.day);
  expect(eventFor(key, sample)).toMatchObject({
    level: 'severe',
    tags: ['thread', 'dinoDensity', 'buildingDensity', 'dino', 'save', 'wake'],
    timing: { dino: 16 },
    wakes: 62,
  });
  expect(eventFor(key, { ...sample, maxMs: 100 })).toMatchObject({ level: 'slow' });
  expect(eventFor(key, { ...sample, sampledAtMs: now + 15000 })?.tags).not.toContain('dinoDensity');
  expect(eventFor(key, { ...sample, maxMs: 250 })).toMatchObject({ level: 'moderate' });
  expect(eventFor(key, { ...sample, slowFrames: 0 })).toBeUndefined();
});
it('isolates tenants, searches a stable ID across restart, tolerates a torn record and rotates history separately', async () => {
  const dir = await create();
  const archive = new PerformanceArchive(dir);
  archive.write(key, sample);
  await archive.close();
  const folder = join(dir, '5s', String(index));
  await appendFile(join(folder, (await readdir(folder))[0]!), '{"torn"');
  const next = new PerformanceArchive(dir);
  next.write(key, sample);
  next.write(key, {
    ...sample,
    sampledAtMs: now + 5000,
    recordedAtMs: now + 5000,
    slowFrames: 0,
    maxMs: 90,
  });
  await next.close();
  expect((await next.replay(key, index)).history).toHaveLength(2);
  expect((await next.replay('other/host/island', index)).history).toHaveLength(0);
  expect(
    (await next.events(key, { ...query, q: '恐龙', tag: 'save', level: 'severe' })).total,
  ).toBe(1);
  expect((await next.events(key, { ...query, tag: 'ai' })).total).toBe(0);
  expect((await next.events('workspace/other/island', query)).total).toBe(0);
  const id = eventFor(key, sample)!.id;
  expect((await next.events(key, { day: '2026-01-01', q: id, page: 1 })).total).toBe(1);
  await next.rotate(now + 25 * hour);
  expect(await next.replay(key, index)).toMatchObject({
    resolutionSeconds: 60,
    history: [{ maxMs: 510, frames: 200, slowFrames: 2, scopes: { dino: { selfMs: 1600 } } }],
  });
  await next.rotate(now + 8 * 24 * hour);
  expect((await next.replay(key, index)).resolutionSeconds).toBe(300);
  await next.rotate(now + 31 * 24 * hour);
  expect((await next.replay(key, index)).history).toHaveLength(0);
  expect((await next.events(key, query)).total).toBe(1);
  await next.rotate(now + 91 * 24 * hour);
  expect((await next.events(key, query)).total).toBe(0);
});
it('paginates newest first and reports unavailable storage without breaking ingestion', async () => {
  const dir = await create();
  const archive = new PerformanceArchive(dir);
  for (let i = 0; i < 22; i++)
    archive.write(key, { ...sample, sampledAtMs: now + i * 5000, recordedAtMs: now + i * 5000 });
  await archive.close();
  expect((await archive.events(key, query)).items[0]?.timestamp).toBe(now + 21 * 5000);
  expect((await archive.events(key, { ...query, page: 2 })).items).toHaveLength(2);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const bad = join(dir, 'file');
  await writeFile(bad, '');
  const broken = new PerformanceArchive(bad);
  broken.write(key, sample);
  await broken.close();
  expect(broken.warning).toBe(true);
});
