import { PERFORMANCE_FRESH_MS, PERFORMANCE_HISTORY_MS } from '@ark-control/common';
import type { PerformanceArchive } from './archive';
import type {
  Instance,
  InstanceReport,
  PerformanceReport,
  PerformanceSample,
} from '@ark-control/common';

interface Series {
  startedAt: string | null;
  pid: number;
  liveUntil: number;
  samples: PerformanceSample[];
}

// A single API process keeps a bounded, ephemeral history. No per-tick writes to MySQL.
const maxSeries = 512;
const maxWindows = 180;

export class PerformanceHistory {
  constructor(readonly archive?: PerformanceArchive) {}
  onModuleInit() {
    this.archive?.start();
  }
  onModuleDestroy() {
    return this.archive?.close();
  }
  private readonly series = new Map<string, Series>();

  record(
    workspaceId: string,
    hostId: string,
    report: InstanceReport,
    agentNow: number,
    now = Date.now(),
  ) {
    const key = [workspaceId, hostId, report.id].join('/');
    let series = this.series.get(key);
    if (!report.pid || report.status !== 'running') {
      if (series) series.liveUntil = 0;
      return;
    }
    if (series && (series.pid !== report.pid || series.startedAt !== report.startedAt)) {
      this.series.delete(key);
      series = undefined;
    }
    const started = report.startedAt ? Date.parse(report.startedAt) : 0;
    if (!report.performance?.length || !Number.isFinite(agentNow)) {
      if (series) series.liveUntil = 0;
      return;
    }
    series ??= { startedAt: report.startedAt, pid: report.pid, liveUntil: 0, samples: [] };
    // Check age using the game host's clock, then expire on the API's clock. A retry
    // containing the same windows cannot extend their lifetime or double-count stalls.
    const before = series.samples.at(-1);
    for (const window of report.performance) {
      const age = agentNow - window.sampledAtMs;
      if (
        window.pid !== report.pid ||
        window.sampledAtMs < started ||
        age < 0 ||
        age > 60_000 ||
        window.sampledAtMs <= (series.samples.at(-1)?.sampledAtMs ?? 0)
      )
        continue;
      const sample = { ...window, receivedAtMs: now, recordedAtMs: now - age };
      series.samples.push(sample);
      this.archive?.write(key, sample);
      series.liveUntil = now + PERFORMANCE_FRESH_MS - age;
    }
    if (series.samples.at(-1) === before) return;
    series.samples = series.samples
      .slice(-maxWindows)
      .filter(
        (sample) =>
          now - sample.receivedAtMs <= PERFORMANCE_HISTORY_MS &&
          agentNow - sample.sampledAtMs <= PERFORMANCE_HISTORY_MS,
      );
    this.series.delete(key);
    this.series.set(key, series);
    if (this.series.size > maxSeries) this.series.delete(this.series.keys().next().value!);
  }

  read(
    workspaceId: string,
    maps: Instance[],
    selected: string,
    now = Date.now(),
  ): PerformanceReport {
    const result: PerformanceReport = { latest: {}, history: [] };
    if (this.archive?.warning) result.archiveWarning = true;
    for (const map of maps) {
      const key = [workspaceId, map.hostId, map.id].join('/');
      const series = this.series.get(key);
      if (!series) continue;
      const last = series.samples.at(-1);
      if (!last || now - last.receivedAtMs > PERFORMANCE_HISTORY_MS) {
        this.series.delete(key);
        continue;
      }
      if (map.pid && (map.pid !== series.pid || map.startedAt !== series.startedAt)) continue;
      if (map.id === selected)
        result.history = series.samples.filter(
          (sample) => now - sample.receivedAtMs <= PERFORMANCE_HISTORY_MS,
        );
      if (map.status === 'running' && map.pid === series.pid && now < series.liveUntil)
        result.latest[map.id] = last;
    }
    return result;
  }
}
