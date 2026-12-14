import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  MAP_PERFORMANCE_FEATURE,
  PERFORMANCE_PLUGIN,
  pluginEntryPoint,
  requiredPlugins,
  unsupportedPlugin,
} from '@ark-control/common';
import { readPerformance } from './performance';

it('recognizes both builds and gates installation on a capable agent', () => {
  const files = ['PluginInfo.json', 'ArkControlPerformance.dll'].map(
    (name) => 'ArkControlPerformance/' + name,
  );
  expect(pluginEntryPoint(files, 'custom').id).toBe(PERFORMANCE_PLUGIN);
  expect(pluginEntryPoint(files, PERFORMANCE_PLUGIN).id).toBe(PERFORMANCE_PLUGIN);
  expect(requiredPlugins([PERFORMANCE_PLUGIN])).toEqual(['arkapi', PERFORMANCE_PLUGIN]);
  expect(unsupportedPlugin([PERFORMANCE_PLUGIN])).toBe(PERFORMANCE_PLUGIN);
  expect(unsupportedPlugin([PERFORMANCE_PLUGIN], [MAP_PERFORMANCE_FEATURE])).toBeUndefined();
});

it('reads only fresh windows for this launch and ignores malformed snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ark-performance-'));
  const directory = join(
    root,
    'instances/map/ShooterGame/Binaries/Win64/ArkApi/Plugins/ArkControlPerformance',
  );
  const file = join(directory, 'metrics.json');
  const now = Date.now() - 5;
  const map = {
    id: 'map',
    status: 'running' as const,
    pid: 42,
    startedAt: new Date(now - 8000).toISOString(),
  };
  const sample = {
    version: 1,
    pid: 42,
    sampledAtMs: now,
    windowMs: 5000,
    frames: 100,
    fps: 20,
    avgMs: 50,
    p95Ms: 61,
    p99Ms: 100,
    maxMs: 235,
    slowFrames: 2,
    threadCpuPercent: null,
    processCpuPercent: 155,
  };
  try {
    expect(await readPerformance(root, map)).toBeUndefined();
    await mkdir(directory, { recursive: true });
    const older = { ...sample, sampledAtMs: now - 5000 };
    await writeFile(
      file,
      JSON.stringify({
        ...sample,
        extra: 'ignored',
        previous: [{ ...sample, sampledAtMs: now - 10000 }, older],
      }),
    );
    expect(await readPerformance(root, map)).toEqual([older, sample]);
    const detailed = {
      ...sample,
      turretWork: {
        totalMs: 530,
        peakMs: 24,
        peakCalls: 32,
        busyFrames: 8,
        pausedScans: 22,
        fire: { calls: 220, ms: 118 },
        trace: { calls: 110, ms: 106 },
      },
    };
    await writeFile(file, JSON.stringify({ ...detailed, previous: [older] }));
    expect(await readPerformance(root, map)).toEqual([older, detailed]);
    expect(await readPerformance(root, { ...map, pid: 41 })).toBeUndefined();
    expect(await readPerformance(root, { ...map, status: 'stopped' })).toBeUndefined();
    for (const raw of [
      '{',
      ' '.repeat(17000),
      ...[
        { sampledAtMs: now - 22_000 },
        { pid: 41, previous: [older] },
        { sampledAtMs: now + 60000 },
        { previous: Array(6).fill(older) },
        { p95Ms: 105 },
        { slowFrames: 101 },
        { threadCpuPercent: 150 },
        { frames: 0 },
      ].map((p) => JSON.stringify({ ...sample, ...p })),
    ]) {
      await writeFile(file, raw);
      expect(await readPerformance(root, { ...map, startedAt: null })).toBeUndefined();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
