import { lstat, open, realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import {
  PERFORMANCE_FRESH_MS,
  PERFORMANCE_PLUGIN,
  performanceBatchSchema,
  serverPlugins,
} from '@ark-control/common';
import type { InstanceReport, PerformanceWindow } from '@ark-control/common';
import { inside } from '@/files';

const maxBytes = 16 * 1024;

// Only the plugin's small, atomically replaced snapshot is read. Never create plugin directories
// as a side effect of probing a map, or hold a handle open between heartbeats.
export async function readPerformance(
  root: string,
  instance: Pick<InstanceReport, 'id' | 'pid' | 'startedAt' | 'status'>,
): Promise<PerformanceWindow[] | undefined> {
  if (!instance.pid || instance.status !== 'running') return;
  try {
    const path = inside(
      root,
      'instances',
      instance.id,
      'ShooterGame',
      'Binaries',
      'Win64',
      'ArkApi',
      'Plugins',
      serverPlugins[PERFORMANCE_PLUGIN].folder,
      'metrics.json',
    );
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.size > maxBytes ||
      info.nlink !== 1 ||
      relative(path, await realpath(path))
    )
      return;
    const file = await open(path, 'r');
    const buffer = Buffer.alloc(maxBytes + 1);
    let bytesRead;
    try {
      ({ bytesRead } = await file.read(buffer, 0, buffer.length, 0));
    } finally {
      await file.close();
    }
    if (bytesRead > maxBytes) return;
    const snapshot: unknown = JSON.parse(buffer.toString('utf8', 0, bytesRead));
    if (!snapshot || typeof snapshot !== 'object') return;
    const previous = 'previous' in snapshot ? snapshot.previous : [];
    if (!Array.isArray(previous) || previous.length > 5) return;
    const parsed = performanceBatchSchema.safeParse([...previous, snapshot]);
    if (!parsed.success || parsed.data.at(-1)?.pid !== instance.pid) return;
    const now = Date.now();
    const start = instance.startedAt ? Date.parse(instance.startedAt) : 0;
    const windows = parsed.data.filter(
      (sample) =>
        sample.pid === instance.pid &&
        sample.sampledAtMs >= start &&
        sample.sampledAtMs <= now &&
        now - sample.sampledAtMs <= 60_000,
    );
    const last = windows.at(-1);
    if (last && now - last.sampledAtMs <= PERFORMANCE_FRESH_MS) return windows;
  } catch {
    // Missing, locked or malformed telemetry must not break map management.
    return;
  }
}
