export type FrameRateMode = 'paused' | 'idle_30' | 'active_60';

export interface FrameSchedulerConfig {
  /** Seconds of calm idle before stepping down from 60fps to 30fps. Default 6s. */
  idleTimeoutMs?: number;
  /** Target active frame rate. Default 60. */
  activeFps?: number;
  /** Target idle frame rate. Default 30. */
  idleFps?: number;
}

export interface FrameTickDecision {
  shouldRender: boolean;
  /** Clamped frame delta in seconds to pass into simulation when `shouldRender` is true. */
  deltaSec: number;
  mode: FrameRateMode;
  targetFps: number;
}

/**
 * Pure adaptive frame-pacing state machine designed to drive R3F `frameloop="demand"`
 * from a SINGLE `requestAnimationFrame` callback without `setInterval` beat jitter.
 *
 * - Background (`isHidden = true`): mode `'paused'` (0fps; host cancels rAF completely)
 * - Active (interaction / speaking / transition within `idleTimeoutMs` and not forced 30fps): 60fps
 * - Calm idle (or `forceIdleFps = true`): 30fps via accumulator frame skipping
 */
export class FrameScheduler {
  private readonly idleTimeoutMs: number;
  private readonly activeIntervalMs: number;
  private readonly idleIntervalMs: number;
  private readonly activeFps: number;
  private readonly idleFps: number;

  private isHidden = false;
  private forceIdleFps = false;
  private lastActivityMs = 0;
  private lastTickMs: number | null = null;
  private lastRenderMs: number | null = null;
  private accumulatorMs = 0;

  /** Pre-allocated result struct to prevent per-rAF GC allocations. */
  private readonly decision: FrameTickDecision = {
    shouldRender: false,
    deltaSec: 0,
    mode: 'active_60',
    targetFps: 60,
  };

  constructor(initialNowMs = 0, config: FrameSchedulerConfig = {}) {
    this.idleTimeoutMs = config.idleTimeoutMs ?? 6000;
    this.activeFps = config.activeFps ?? 60;
    this.idleFps = config.idleFps ?? 30;
    this.activeIntervalMs = 1000 / this.activeFps;
    this.idleIntervalMs = 1000 / this.idleFps;
    this.lastActivityMs = initialNowMs;
  }

  public markActivity(nowMs: number): void {
    this.lastActivityMs = nowMs;
  }

  public setForceIdleFps(forced: boolean): void {
    this.forceIdleFps = forced;
  }

  public isForceIdleFps(): boolean {
    return this.forceIdleFps;
  }

  public setHidden(hidden: boolean, nowMs: number): void {
    if (this.isHidden === hidden) return;
    this.isHidden = hidden;
    if (hidden) {
      this.accumulatorMs = 0;
      this.lastTickMs = null;
      this.lastRenderMs = null;
    } else {
      // Fresh resume: reset clock anchors so first visible frame has clean small dt
      this.lastTickMs = nowMs;
      this.lastRenderMs = nowMs;
      this.lastActivityMs = nowMs;
      this.accumulatorMs = this.activeIntervalMs;
    }
  }

  public getMode(nowMs: number): FrameRateMode {
    if (this.isHidden) return 'paused';
    if (this.forceIdleFps) return 'idle_30';
    return nowMs - this.lastActivityMs < this.idleTimeoutMs ? 'active_60' : 'idle_30';
  }

  /**
   * Evaluates whether the current `requestAnimationFrame(nowMs)` should invoke `invalidate()`.
   * Returns a reused decision object (zero allocations).
   */
  public tick(nowMs: number, continuousActivity = false): Readonly<FrameTickDecision> {
    if (continuousActivity) {
      this.lastActivityMs = nowMs;
    }

    const mode = this.getMode(nowMs);
    this.decision.mode = mode;

    if (mode === 'paused') {
      this.decision.shouldRender = false;
      this.decision.deltaSec = 0;
      this.decision.targetFps = 0;
      return this.decision;
    }

    const targetFps = mode === 'active_60' ? this.activeFps : this.idleFps;
    const targetIntervalMs = mode === 'active_60' ? this.activeIntervalMs : this.idleIntervalMs;
    this.decision.targetFps = targetFps;

    if (this.lastTickMs === null) {
      this.lastTickMs = nowMs;
      this.lastRenderMs = nowMs;
      this.accumulatorMs = 0;
      this.decision.shouldRender = true;
      this.decision.deltaSec = Math.min(targetIntervalMs / 1000, 0.05);
      return this.decision;
    }

    const rawStepMs = Math.max(0, Math.min(nowMs - this.lastTickMs, 100));
    this.lastTickMs = nowMs;
    this.accumulatorMs += rawStepMs;

    // Slight 0.8ms tolerance avoids missing a 60Hz VSync tick at 16.5ms vs 16.67ms
    const thresholdMs = Math.max(1, targetIntervalMs - 0.8);
    if (this.accumulatorMs >= thresholdMs) {
      const renderDeltaMs =
        this.lastRenderMs === null ? targetIntervalMs : Math.max(0, nowMs - this.lastRenderMs);
      this.lastRenderMs = nowMs;
      // Subtract one full interval (clamped at 0 so VSync tolerance never wraps via modulo)
      this.accumulatorMs = Math.max(0, this.accumulatorMs - targetIntervalMs);
      if (this.accumulatorMs >= targetIntervalMs) {
        this.accumulatorMs = this.accumulatorMs % targetIntervalMs;
      }

      this.decision.shouldRender = true;
      this.decision.deltaSec = Math.min(renderDeltaMs / 1000, 0.05);
      return this.decision;
    }

    this.decision.shouldRender = false;
    this.decision.deltaSec = 0;
    return this.decision;
  }
}
