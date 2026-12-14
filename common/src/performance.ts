import { z } from 'zod';

export const MAP_PERFORMANCE_FEATURE = 'map-performance-v1';
export const PERFORMANCE_PLUGIN = 'ark-control-performance';
export const PERFORMANCE_FRESH_MS = 20_000;
export const PERFORMANCE_HISTORY_MS = 15 * 60_000;

const duration = z.number().nonnegative().max(3_600_000);
const scope = z
  .object({
    calls: z.int().nonnegative().max(10_000_000),
    totalMs: duration,
    maxMs: duration,
  })
  .refine((value) => value.maxMs <= value.totalMs);

export const performanceWindowSchema = z
  .object({
    version: z.literal(1),
    pid: z.int().positive(),
    sampledAtMs: z.int().positive(),
    windowMs: duration.positive(),
    frames: z.int().positive().max(10_000_000),
    fps: z.number().nonnegative().max(100_000),
    avgMs: duration,
    p95Ms: duration,
    p99Ms: duration,
    maxMs: duration,
    slowFrames: z.int().nonnegative(),
    threadCpuPercent: z.number().min(0).max(100).nullable(),
    processCpuPercent: z.number().min(0).max(204800).nullable(),
    scopes: z
      .object({
        gameMode: scope.optional(),
        gameState: scope.optional(),
        saveWorld: scope.optional(),
      })
      .optional(),
  })
  .refine(
    (value) =>
      value.slowFrames <= value.frames &&
      value.p95Ms <= value.p99Ms &&
      value.p99Ms <= value.maxMs &&
      value.avgMs <= value.maxMs + 0.000001,
  );

export const performanceBatchSchema = z.array(performanceWindowSchema).min(1).max(6);
export type PerformanceWindow = z.infer<typeof performanceWindowSchema>;
export type PerformanceSample = PerformanceWindow & { receivedAtMs: number };
export interface PerformanceReport {
  latest: Record<string, PerformanceSample>;
  history: PerformanceSample[];
}
