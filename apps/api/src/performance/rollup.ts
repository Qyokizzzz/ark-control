import { createHash } from 'node:crypto';
import { scopeKeys } from '@ark-control/common';
import type {
  EventTag,
  PerformanceSample,
  ScopeKey,
  StallEvent,
  TurretWork,
} from '@ark-control/common';

export const at = (sample: PerformanceSample) => sample.recordedAtMs ?? sample.receivedAtMs;
export const localDate = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
export function eventFor(key: string, sample: PerformanceSample): StallEvent | undefined {
  if (!sample.slowFrames || sample.maxMs < 100) return;
  const timestamp = at(sample);
  const hash = createHash('sha256')
    .update([key, sample.pid, sample.sampledAtMs].join('/'))
    .digest('hex')
    .slice(0, 12);
  const tags: EventTag[] = [];
  const timing: StallEvent['timing'] = {};
  const census = sample.census;
  const age = census ? sample.sampledAtMs - census.finishedAtMs : Infinity;
  const cells = age >= 0 && age <= 10000 ? (census?.cells ?? []) : [];
  const peak = cells.reduce<(typeof cells)[number] | undefined>(
    (best, cell) => (!best || cell[2] > best[2] ? cell : best),
    undefined,
  );
  const buildingPeak = cells.length ? Math.max(...cells.map((cell) => cell[3])) : undefined;
  if ((sample.threadCpuPercent ?? 0) >= 90) tags.push('thread');
  if (peak && peak[2] >= 30) tags.push('dinoDensity');
  if (buildingPeak && buildingPeak >= 300) tags.push('buildingDensity');
  const groups: Partial<Record<ScopeKey, EventTag>> = {
    dino: 'dino',
    ai: 'ai',
    dinoTarget: 'ai',
    door: 'structure',
    crop: 'structure',
    structureWake: 'structure',
    movementNet: 'network',
    structureNet: 'network',
  };
  const work = sample.turretWork;
  const turretMs = work?.totalMs ?? sample.scopes?.turret?.selfMs ?? sample.scopes?.turret?.totalMs;
  if (turretMs !== undefined && turretMs >= sample.windowMs / 10) {
    tags.push('turret');
    timing.turret = Math.round((1000 * turretMs) / sample.windowMs) / 10;
  }
  if ((work?.peakCalls ?? 0) >= 16) tags.push('turretBurst');
  for (const key of scopeKeys) {
    const stat = sample.scopes?.[key];
    const tag = groups[key];
    if (!stat || !tag) continue;
    const percent = (100 * (stat.selfMs ?? stat.totalMs)) / sample.windowMs;
    if (percent >= 10) {
      if (!tags.includes(tag)) tags.push(tag);
      timing[key] = Math.round(percent * 10) / 10;
    }
  }
  const savedMs = sample.scopes?.saveWorld?.totalMs;
  if (sample.scopes?.saveWorld?.calls) tags.push('save');
  const wakes = (sample.scopes?.dinoWake?.calls ?? 0) + (sample.scopes?.structureWake?.calls ?? 0);
  if (wakes >= 50) tags.push('wake');
  if (!tags.length) tags.push('unknown');
  return {
    id: 'S-' + localDate(timestamp).replaceAll('-', '') + '-' + hash,
    timestamp,
    pid: sample.pid,
    maxMs: sample.maxMs,
    slowFrames: sample.slowFrames,
    fps: sample.fps,
    threadCpuPercent: sample.threadCpuPercent,
    level: sample.maxMs >= 500 ? 'severe' : sample.maxMs >= 250 ? 'moderate' : 'slow',
    tags,
    peak,
    buildingPeak,
    timing,
    savedMs,
    wakes,
    turretWork: work,
  };
}

// A missing hook does not mean zero calls. Never attribute partial coverage to an entire bucket.
function aggregateTurrets(rows: PerformanceSample[]): TurretWork | undefined {
  const work = rows.flatMap((row) => row.turretWork ?? []);
  if (work.length !== rows.length) return;
  const phase = (key: 'search' | 'fire' | 'trace') => {
    const parts = work.flatMap((value) => value[key] ?? []);
    if (parts.length !== rows.length) return;
    return {
      calls: parts.reduce((n, p) => n + p.calls, 0),
      ms: parts.reduce((n, p) => n + p.ms, 0),
    };
  };
  const fire = phase('fire');
  return {
    search: phase('search'),
    fire,
    trace: phase('trace'),
    peakCalls: fire ? Math.max(...work.map((w) => w.peakCalls!)) : undefined,
    peakMs: Math.max(...work.map((w) => w.peakMs)),
    totalMs: work.reduce((n, w) => n + w.totalMs, 0),
    busyFrames: work.reduce((n, w) => n + w.busyFrames, 0),
    pausedScans: work.reduce((n, w) => n + w.pausedScans, 0),
  };
}

// Preserve the worst observed percentiles, not an average of percentiles. Group by
// process as well as time so that a restart inside a bucket remains visible.
export function aggregate(rows: PerformanceSample[], seconds: number): PerformanceSample[] {
  const groups = new Map<string, PerformanceSample[]>();
  for (const row of rows) {
    const key = row.pid + '/' + Math.floor(at(row) / (seconds * 1000));
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const last = group.at(-1)!;
    const sum = (fn: (row: PerformanceSample) => number) =>
      group.reduce((acc, row) => acc + fn(row), 0);
    const cpu = (key: 'threadCpuPercent' | 'processCpuPercent') => {
      const measured = sum((row) => (row[key] === null ? 0 : row.windowMs));
      return measured ? sum((row) => (row[key] ?? 0) * row.windowMs) / measured : null;
    };
    const frames = sum((row) => row.frames);
    const windowMs = sum((row) => row.windowMs);
    const scopes: NonNullable<PerformanceSample['scopes']> = {};
    for (const key of scopeKeys) {
      const stats = group.flatMap((row) => row.scopes?.[key] ?? []);
      if (!stats.length) continue;
      scopes[key] = {
        calls: stats.reduce((n, s) => n + s.calls, 0),
        totalMs: stats.reduce((n, s) => n + s.totalMs, 0),
        maxMs: Math.max(...stats.map((s) => s.maxMs)),
        selfMs: stats.every((s) => s.selfMs !== undefined)
          ? stats.reduce((n, s) => n + s.selfMs!, 0)
          : undefined,
      };
    }
    const worst = group.reduce((a, b) => (b.maxMs > a.maxMs ? b : a));
    return {
      ...last,
      frames,
      windowMs,
      scopes,
      turretWork: aggregateTurrets(group),
      census: worst.census,
      fps: (1000 * frames) / windowMs,
      avgMs: windowMs / frames,
      maxMs: worst.maxMs,
      p95Ms: Math.max(...group.map((r) => r.p95Ms)),
      p99Ms: Math.max(...group.map((r) => r.p99Ms)),
      slowFrames: sum((row) => row.slowFrames),
      threadCpuPercent: cpu('threadCpuPercent'),
      processCpuPercent: cpu('processCpuPercent'),
    };
  });
}
