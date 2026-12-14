import type { PerformanceSample, PerformanceCensus } from '@ark-control/common';
import { PERFORMANCE_FRESH_MS, scopeKeys } from '@ark-control/common';

const gridCenter = (n: number) => n * 5000 + 2500;
export const coordinates = (cell: PerformanceCensus['cells'][number]) =>
  'X ' + gridCenter(cell[0]) + ' · Y ' + gridCenter(cell[1]);
export const metrics = {
  fps: ['服务器帧率', 'FPS'],
  p95Ms: ['P95 帧间隔', 'ms'],
  threadCpuPercent: ['游戏主线程', '%'],
  slowFrames: ['慢帧数', ''],
  avgMs: ['平均帧间隔', 'ms'],
  p99Ms: ['P99 帧间隔', 'ms'],
  maxMs: ['最长帧间隔', 'ms'],
  processCpuPercent: ['地图进程 CPU', '%'],
} as const;

export const trendMetrics = {
  ...metrics,
  dinos: ['活跃恐龙', ''],
  structures: ['活跃建筑', ''],
  turrets: ['活跃炮塔', ''],
  density: ['单格恐龙峰值', ''],
  dinoTime: ['恐龙更新占比', '%'],
  aiTime: ['AI 控制器占比', '%'],
  turretTime: ['炮塔更新占比', '%'],
  turretPeak: ['炮塔单帧峰值', 'ms'],
  fireRate: ['每秒开火调用', ''],
  firePeak: ['单帧开火调用峰值', ''],
} as const;
function metricValue(sample: PerformanceSample, key: Metric) {
  const work = sample.turretWork;
  if (key === 'turretPeak') return work?.peakMs ?? null;
  if (key === 'firePeak') return work?.peakCalls ?? null;
  if (key === 'fireRate') return work?.fire ? (work.fire.calls * 1000) / sample.windowMs : null;
  if (key === 'turretTime' && work) return (100 * work.totalMs) / sample.windowMs;
  if (key === 'dinos' || key === 'structures' || key === 'turrets')
    return sample.census?.[key] ?? null;
  if (key === 'density')
    return sample.census ? Math.max(0, ...sample.census.cells.map((cell) => cell[2])) : null;
  if (key === 'dinoTime' || key === 'aiTime' || key === 'turretTime') {
    const ms =
      sample.scopes?.[key === 'dinoTime' ? 'dino' : key === 'aiTime' ? 'ai' : 'turret']?.selfMs;
    return ms === undefined ? null : (ms * 100) / sample.windowMs;
  }
  return sample[key];
}
export type Metric = keyof typeof trendMetrics;

export const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function cpuFrameMs(sample: PerformanceSample) {
  return sample.threadCpuPercent !== null && sample.frames > 0
    ? (sample.windowMs * sample.threadCpuPercent) / 100 / sample.frames
    : null;
}

// Compare only windows with a valid thread reading. Missing readings are not idle time.
export function analyzeWindows(history: PerformanceSample[]) {
  let busyMs = 0;
  let measuredMs = 0;
  let slowFrames = 0;
  let worst: PerformanceSample | undefined;
  for (const sample of history) {
    if (sample.threadCpuPercent !== null) {
      measuredMs += sample.windowMs;
      if (sample.threadCpuPercent >= 90) busyMs += sample.windowMs;
    }
    slowFrames += sample.slowFrames;
    if (sample.slowFrames && (!worst || sample.maxMs > worst.maxMs)) worst = sample;
  }
  return { busyPercent: measuredMs ? (busyMs * 100) / measuredMs : null, slowFrames, worst };
}

export function trendPoints(history: PerformanceSample[], metric: Metric) {
  const start = history.at(0)?.sampledAtMs ?? 0;
  const duration = (history.at(-1)?.sampledAtMs ?? 0) - start;
  const top = Math.max(
    1,
    Math.ceil(Math.max(...history.map((item) => metricValue(item, metric) ?? 0)) * 1.1),
  );
  const points = history.flatMap((sample, index) => {
    const value = metricValue(sample, metric);
    if (value === null) return [];
    const previous = history[index - 1];
    const gap =
      !previous ||
      metricValue(previous, metric) === null ||
      previous.pid !== sample.pid ||
      sample.sampledAtMs - previous.sampledAtMs >
        Math.max(PERFORMANCE_FRESH_MS, sample.windowMs * 1.5, previous.windowMs * 1.5);
    return [
      {
        value,
        time: sample.sampledAtMs,
        x: duration > 0 ? ((sample.sampledAtMs - start) * 100) / duration : 50,
        y: 100 - (value * 100) / top,
        gap,
      },
    ];
  });
  return { top, points };
}

export function scopeTotals(history: PerformanceSample[]) {
  return scopeKeys.flatMap((key) => {
    const rows = history.flatMap((sample) => sample.scopes?.[key] ?? []);
    if (!rows.length) return [];
    return [
      {
        key,
        calls: rows.reduce((sum, row) => sum + row.calls, 0),
        totalMs: rows.reduce((sum, row) => sum + row.totalMs, 0),
        maxMs: Math.max(...rows.map((row) => row.maxMs)),
      },
    ];
  });
}
