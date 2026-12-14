import { describe, expect, it } from 'vitest';
import type { PerformanceSample } from '@ark-control/common';
import { analyzeWindows, cpuFrameMs, scopeTotals, trendPoints } from './performance-metrics';

const sample: PerformanceSample = {
  version: 1,
  pid: 42,
  sampledAtMs: 10000,
  receivedAtMs: 30000,
  windowMs: 5000,
  frames: 100,
  fps: 20,
  avgMs: 50,
  p95Ms: 60,
  p99Ms: 80,
  maxMs: 90,
  slowFrames: 0,
  threadCpuPercent: 40,
  processCpuPercent: 140,
};
describe('map performance', () => {
  it('shows measured turret phases without double counting nested calls or treating a missing hook as idle', () => {
    const row = {
      ...sample,
      turretWork: {
        totalMs: 500,
        peakMs: 30,
        peakCalls: 23,
        fire: { calls: 600, ms: 240 },
        busyFrames: 6,
        pausedScans: 3,
      },
    };
    expect(trendPoints([row], 'turretTime').points[0]?.value).toBe(10);
    expect(trendPoints([row], 'firePeak').points[0]?.value).toBe(23);
    expect(trendPoints([row], 'fireRate').points[0]?.value).toBe(120);
    expect(trendPoints([row], 'turretPeak').points[0]?.value).toBe(30);
    expect(trendPoints([sample], 'fireRate').points).toHaveLength(0);
  });
  it('weights high CPU by observed duration and identifies the worst slow frame window', () => {
    const peak = { ...sample, windowMs: 10000, slowFrames: 2, maxMs: 519, threadCpuPercent: 90 };
    const missing = { ...sample, threadCpuPercent: null, slowFrames: 1, maxMs: 122 };
    const summary = analyzeWindows([sample, peak, missing]);
    expect(summary.busyPercent).toBeCloseTo(66.67);
    expect(summary.worst).toBe(peak);
    expect(summary.slowFrames).toBe(3);
    expect(analyzeWindows([missing]).busyPercent).toBeNull();
    expect(analyzeWindows([sample]).worst).toBeUndefined();
  });
  it('separates per-frame CPU time from elapsed time and preserves an unavailable reading', () => {
    expect(cpuFrameMs(sample)).toBe(20);
    expect(cpuFrameMs({ ...sample, threadCpuPercent: null })).toBeNull();
  });
  it('uses host timestamps inside a batch and starts a new trace after missing data', () => {
    const history = [
      sample,
      { ...sample, sampledAtMs: 15000 },
      { ...sample, sampledAtMs: 20000, threadCpuPercent: null },
      { ...sample, sampledAtMs: 25000 },
      { ...sample, sampledAtMs: 50000 },
    ];
    expect(trendPoints(history, 'threadCpuPercent').points.map((p) => [p.x, p.gap])).toEqual([
      [0, true],
      [12.5, false],
      [37.5, true],
      [100, true],
    ]);
    expect(trendPoints([sample], 'fps').points[0]?.x).toBe(50);
    expect(
      trendPoints([sample, { ...sample, pid: 43, sampledAtMs: 15000 }], 'slowFrames').points[1]
        ?.gap,
    ).toBe(true);
  });
  it('keeps summary windows connected, distinguishes missing diagnoses and uses exclusive time', () => {
    const a = {
      ...sample,
      windowMs: 60000,
      census: {
        dinos: 47,
        structures: 18,
        turrets: 1,
        scanned: 81,
        unlocated: 0,
        truncated: false,
        durationMs: 123,
        finishedAtMs: 9000,
        cells: [[-2, 5, 35, 10, 1] as [number, number, number, number, number]],
      },
      scopes: { dino: { calls: 200, totalMs: 9200, selfMs: 6000, maxMs: 100 } },
    };
    const b = { ...a, sampledAtMs: 70000 };
    expect(trendPoints([a, b], 'density').points.map((p) => [p.value, p.gap])).toEqual([
      [35, true],
      [35, false],
    ]);
    expect(trendPoints([a, b], 'dinoTime').points[1]?.value).toBe(10);
    expect(trendPoints([a, b], 'aiTime').points).toEqual([]);
  });
  it('only aggregates reported diagnostic scopes and keeps the maximum call', () => {
    const gameMode = { calls: 10, totalMs: 128, maxMs: 23 };
    expect(scopeTotals([sample])).toEqual([]);
    expect(
      scopeTotals([
        sample,
        { ...sample, scopes: { gameMode } },
        { ...sample, scopes: { gameMode: { ...gameMode, maxMs: 32 } } },
      ]),
    ).toEqual([{ key: 'gameMode', calls: 20, totalMs: 256, maxMs: 32 }]);
  });
});
