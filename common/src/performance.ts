import { z } from 'zod';

export const MAP_PERFORMANCE_FEATURE = 'map-performance-v1';
export const PERFORMANCE_DETAIL_FEATURE = 'map-performance-v2';
export const PERFORMANCE_PLUGIN = 'ark-control-performance';
export const PERFORMANCE_FRESH_MS = 20_000;
export const PERFORMANCE_HISTORY_MS = 15 * 60_000;

const duration = z.number().nonnegative().max(3_600_000);
const scope = z
  .object({
    calls: z.int().nonnegative().max(10_000_000),
    totalMs: duration,
    maxMs: duration,
    selfMs: duration.optional(),
  })
  .refine(
    (value) => value.maxMs <= value.totalMs && (value.selfMs ?? 0) <= value.totalMs + 0.00001,
  );

export const performanceScopes = {
  gameMode: ['游戏模式', 'AShooterGameMode.Tick'],
  gameState: ['游戏状态', 'AShooterGameState.Tick'],
  saveWorld: ['存档调用', 'AShooterGameMode.SaveWorld'],
  dino: ['恐龙更新', 'APrimalDinoCharacter.Tick'],
  ai: ['AI 控制器', 'AAIController.Tick'],
  dinoTarget: ['恐龙 AI 搜索', 'APrimalDinoAIController.FindTarget'],
  turret: ['炮塔更新', 'APrimalStructureTurret.Tick'],
  door: ['建筑 · 门', 'APrimalStructureDoor.Tick'],
  crop: ['建筑 · 耕地', 'APrimalStructureItemContainer_CropPlot.Tick'],
  structureWake: ['建筑唤醒', 'APrimalStructure.Unstasis'],
  structureNet: ['网络 · 建筑相关性', 'APrimalStructure.IsNetRelevantFor'],
  movementNet: ['网络 · 移动数据', 'AActor.GatherCurrentMovement'],
  dinoWake: ['恐龙唤醒', 'APrimalDinoCharacter.Unstasis'],
} as const;
export type ScopeKey = keyof typeof performanceScopes;
export const scopeKeys = Object.keys(performanceScopes) as ScopeKey[];
const count = z.int().nonnegative().max(4_000_000);
const coordinate = z.int().min(-20_000).max(20_000);
const census = z.object({
  dinos: count,
  structures: count,
  turrets: count,
  scanned: count,
  unlocated: count,
  truncated: z.boolean(),
  durationMs: duration,
  finishedAtMs: z.int().positive(),
  cells: z.array(z.tuple([coordinate, coordinate, count, count, count])).max(12),
});
export type PerformanceCensus = z.infer<typeof census>;

const turretPhase = z.object({ calls: z.int().nonnegative().max(100_000_000), ms: duration });
const turretWorkSchema = z
  .object({
    totalMs: duration,
    peakMs: duration,
    busyFrames: count,
    pausedScans: count,
    peakCalls: count.optional(),
    search: turretPhase.optional(),
    fire: turretPhase.optional(),
    trace: turretPhase.optional(),
  })
  .refine(
    (work) =>
      work.peakMs <= work.totalMs + 0.00001 &&
      (work.fire
        ? work.peakCalls !== undefined && work.peakCalls <= work.fire.calls
        : work.peakCalls === undefined) &&
      (work.search?.ms ?? 0) + (work.fire?.ms ?? 0) + (work.trace?.ms ?? 0) <=
        work.totalMs + 0.00001,
  );
export type TurretWork = z.infer<typeof turretWorkSchema>;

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
    scopes: z.partialRecord(z.enum(scopeKeys), scope).optional(),
    turretWork: turretWorkSchema.optional(),
    census: census.optional(),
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
export type PerformanceSample = PerformanceWindow & { receivedAtMs: number; recordedAtMs?: number };
export const eventTags = {
  thread: '主线程高负载',
  dinoDensity: '恐龙密集',
  buildingDensity: '建筑密集',
  dino: '恐龙更新耗时高',
  ai: 'AI 耗时高',
  turret: '炮塔耗时高',
  turretBurst: '炮塔集中开火',
  structure: '建筑耗时高',
  network: '网络同步相关耗时高',
  save: '同期存档',
  wake: '集中唤醒',
  unknown: '待定位',
} as const;
export type EventTag = keyof typeof eventTags;
export const stallLevels = { slow: '慢帧', moderate: '明显卡顿', severe: '严重卡顿' } as const;
export interface StallEvent {
  id: string;
  timestamp: number;
  pid: number;
  maxMs: number;
  slowFrames: number;
  fps: number;
  level: keyof typeof stallLevels;
  tags: EventTag[];
  threadCpuPercent: number | null;
  peak?: PerformanceCensus['cells'][number];
  buildingPeak?: number;
  timing?: Partial<Record<ScopeKey, number>>;
  savedMs?: number;
  wakes?: number;
  turretWork?: TurretWork;
}
export interface StallPage {
  items: StallEvent[];
  total: number;
}
export interface PerformanceReplay {
  history: PerformanceSample[];
  resolutionSeconds: number;
}
export interface PerformanceReport {
  archiveWarning?: boolean;
  latest: Record<string, PerformanceSample>;
  history: PerformanceSample[];
}
