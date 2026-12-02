export const PROFILE_SUBSYSTEMS = [
  'runtime',
  'mixer',
  'compositor',
  'expressions',
  'lookAt',
  'springBones',
  'total',
] as const;

export type ProfileSubsystem = (typeof PROFILE_SUBSYSTEMS)[number];

const SUBSYSTEM_COUNT = PROFILE_SUBSYSTEMS.length;

const SUBSYSTEM_INDEX: Readonly<Record<ProfileSubsystem, number>> = {
  runtime: 0,
  mixer: 1,
  compositor: 2,
  expressions: 3,
  lookAt: 4,
  springBones: 5,
  total: 6,
};

export interface SubsystemProfileStats {
  lastMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
}

export interface FrameProfilerSnapshot {
  sampleCount: number;
  capacity: number;
  budgetMs: number;
  overBudgetCount: number;
  subsystems: Record<ProfileSubsystem, SubsystemProfileStats>;
}

export interface FrameProfilerOptions {
  /** Number of frames retained in the ring buffer (default 120). */
  capacity?: number;
  /** Target frame budget in milliseconds for over-budget counting (default 16.67ms / 60fps). */
  budgetMs?: number;
  /** Optional high-res clock function returning milliseconds (defaults to `performance.now`). */
  nowMs?: () => number;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createInitialFrameProfilerSnapshot(
  capacity = 120,
  budgetMs = 16.67,
): FrameProfilerSnapshot {
  return {
    sampleCount: 0,
    capacity,
    budgetMs,
    overBudgetCount: 0,
    subsystems: {
      runtime: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      mixer: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      compositor: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      expressions: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      lookAt: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      springBones: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
      total: { lastMs: 0, avgMs: 0, p95Ms: 0, maxMs: 0 },
    },
  };
}

/**
 * Pure TypeScript, zero-allocation ring-buffer per-subsystem `useFrame` profiler
 * (`runtime`, `mixer`, `compositor`, `expressions`, `lookAt`, `springBones`, `total`)
 * inspired by AIRI's `trace:vrm:update-frame`.
 */
export class FrameProfiler {
  public readonly capacity: number;
  public readonly budgetMs: number;

  private readonly nowMs: () => number;
  private readonly buffers: readonly Float64Array[];
  private readonly scratchSortBuf: Float64Array;
  private readonly currentFrameMs = new Float64Array(SUBSYSTEM_COUNT);
  private readonly activeStartMs = new Float64Array(SUBSYSTEM_COUNT);

  private writeIdx = 0;
  private sampleCount = 0;
  private frameStartMs = 0;
  private overBudgetCount = 0;
  private totalRecordedFrames = 0;

  constructor(options: FrameProfilerOptions = {}) {
    const cap = options.capacity !== undefined && options.capacity > 0 ? Math.floor(options.capacity) : 120;
    this.capacity = cap;
    this.budgetMs =
      options.budgetMs !== undefined && Number.isFinite(options.budgetMs) && options.budgetMs > 0
        ? options.budgetMs
        : 16.67;
    this.nowMs = options.nowMs ?? defaultNowMs;

    const bufs: Float64Array[] = new Array(SUBSYSTEM_COUNT);
    for (let i = 0; i < SUBSYSTEM_COUNT; i++) {
      bufs[i] = new Float64Array(cap);
    }
    this.buffers = bufs;
    this.scratchSortBuf = new Float64Array(cap);
  }

  public beginFrame(): void {
    this.frameStartMs = this.nowMs();
    for (let i = 0; i < SUBSYSTEM_COUNT; i++) {
      this.currentFrameMs[i] = 0;
      this.activeStartMs[i] = -1;
    }
  }

  public beginSubsystem(subsystem: ProfileSubsystem): void {
    const idx = SUBSYSTEM_INDEX[subsystem];
    this.activeStartMs[idx] = this.nowMs();
  }

  public endSubsystem(subsystem: ProfileSubsystem): number {
    const idx = SUBSYSTEM_INDEX[subsystem];
    const start = this.activeStartMs[idx]!;
    if (start < 0) return 0;
    const elapsed = Math.max(0, this.nowMs() - start);
    this.currentFrameMs[idx] = (this.currentFrameMs[idx] ?? 0) + elapsed;
    this.activeStartMs[idx] = -1;
    return elapsed;
  }

  public recordSubsystemMs(subsystem: ProfileSubsystem, durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const idx = SUBSYSTEM_INDEX[subsystem];
    this.currentFrameMs[idx] = durationMs;
  }

  public endFrame(explicitTotalMs?: number): void {
    const totalIdx = SUBSYSTEM_INDEX.total;
    if (explicitTotalMs !== undefined && Number.isFinite(explicitTotalMs) && explicitTotalMs >= 0) {
      this.currentFrameMs[totalIdx] = explicitTotalMs;
    } else if ((this.currentFrameMs[totalIdx] ?? 0) <= 0) {
      if (this.frameStartMs > 0) {
        this.currentFrameMs[totalIdx] = Math.max(0, this.nowMs() - this.frameStartMs);
      } else {
        let sum = 0;
        for (let i = 0; i < totalIdx; i++) {
          sum += this.currentFrameMs[i] ?? 0;
        }
        this.currentFrameMs[totalIdx] = sum;
      }
    }

    const totalMs = this.currentFrameMs[totalIdx] ?? 0;
    if (totalMs > this.budgetMs) {
      this.overBudgetCount += 1;
    }

    for (let i = 0; i < SUBSYSTEM_COUNT; i++) {
      this.buffers[i]![this.writeIdx] = this.currentFrameMs[i] ?? 0;
      this.currentFrameMs[i] = 0;
      this.activeStartMs[i] = -1;
    }

    this.writeIdx = (this.writeIdx + 1) % this.capacity;
    if (this.sampleCount < this.capacity) {
      this.sampleCount += 1;
    }
    this.totalRecordedFrames += 1;
    this.frameStartMs = 0;
  }

  public getTotalRecordedFrames(): number {
    return this.totalRecordedFrames;
  }

  public getSampleCount(): number {
    return this.sampleCount;
  }

  public getOverBudgetCount(): number {
    return this.overBudgetCount;
  }

  /**
   * Computes `lastMs`, `avgMs`, `p95Ms`, and `maxMs` for every subsystem into `out`
   * with zero heap allocations.
   */
  public snapshotInto(out: FrameProfilerSnapshot): void {
    const count = this.sampleCount;
    out.sampleCount = count;
    out.capacity = this.capacity;
    out.budgetMs = this.budgetMs;
    out.overBudgetCount = this.overBudgetCount;

    const lastSlot = (this.writeIdx - 1 + this.capacity) % this.capacity;

    for (let s = 0; s < SUBSYSTEM_COUNT; s++) {
      const name = PROFILE_SUBSYSTEMS[s]!;
      const stats = out.subsystems[name];
      if (count === 0) {
        stats.lastMs = 0;
        stats.avgMs = 0;
        stats.p95Ms = 0;
        stats.maxMs = 0;
        continue;
      }

      const ring = this.buffers[s]!;
      let sum = 0;
      let maxVal = 0;
      for (let i = 0; i < count; i++) {
        const v = ring[i]!;
        this.scratchSortBuf[i] = v;
        sum += v;
        if (v > maxVal) maxVal = v;
      }

      // Insertion sort on pre-allocated scratch subarray [0, count) — zero allocation
      for (let i = 1; i < count; i++) {
        const key = this.scratchSortBuf[i]!;
        let j = i - 1;
        while (j >= 0 && this.scratchSortBuf[j]! > key) {
          this.scratchSortBuf[j + 1] = this.scratchSortBuf[j]!;
          j -= 1;
        }
        this.scratchSortBuf[j + 1] = key;
      }

      const p95Idx = Math.min(count - 1, Math.max(0, Math.ceil(count * 0.95) - 1));
      stats.lastMs = ring[lastSlot]!;
      stats.avgMs = sum / count;
      stats.p95Ms = this.scratchSortBuf[p95Idx]!;
      stats.maxMs = maxVal;
    }
  }

  public reset(): void {
    this.writeIdx = 0;
    this.sampleCount = 0;
    this.frameStartMs = 0;
    this.overBudgetCount = 0;
    this.totalRecordedFrames = 0;
    for (let i = 0; i < SUBSYSTEM_COUNT; i++) {
      this.buffers[i]!.fill(0);
      this.currentFrameMs[i] = 0;
      this.activeStartMs[i] = -1;
    }
  }
}
