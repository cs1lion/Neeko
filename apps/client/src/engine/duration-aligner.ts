import {
  SAFE_TIME_WARP_MAX,
  SAFE_TIME_WARP_MIN,
  type SegmentFitPolicy,
} from '@neeko/protocol';

export interface SegmentTimeWarpPlan {
  readonly fitPolicy: SegmentFitPolicy;
  /** Playback speed multiplier safely clamped to `[0.85, 1.35]`. */
  readonly timeScale: number;
  /** Effective clip duration after applying `timeScale` (ms). */
  readonly scaledClipDurationMs: number;
  /** Additional hold time (ms) where CoSpeechBeat sustains liveness after clip reaches peak. */
  readonly holdDurationMs: number;
  /** Speaker-relative time (ms from segment start) to begin fading out / releasing. */
  readonly releaseAtMs: number;
  /** True when the clip is held with micro-beats to bridge a longer spoken segment. */
  readonly holdActive: boolean;
}

export interface SegmentAlignmentSnapshot {
  readonly turnId: number;
  readonly segmentId: number;
  readonly fitPolicy: SegmentFitPolicy;
  readonly clipDurationMs: number;
  readonly estDurationMs: number;
  readonly actualDurationMs: number | null;
  readonly effectiveDurationMs: number;
  readonly appliedTimeScale: number;
  readonly holdActive: boolean;
  readonly endOverflowMs: number;
}

const DEFAULT_FADE_OUT_MS = 160;
const MAX_ONESHOT_TAIL_OVERFLOW_MS = 120;

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export interface SegmentTimeWarpOptions {
  readonly isLoop?: boolean;
  readonly fadeOutMs?: number;
}

/**
 * Pure deterministic duration-alignment solver mapping a 3D motion clip duration
 * onto its segment's spoken audio duration without cartoonish acceleration or stiff freezes.
 *
 * When `fitPolicy === 'auto'`, selects the physical policy automatically:
 * - Looping clips -> `hold` at `1.0x`
 * - Non-looping clips with `0.85 <= T_clip / T_audio <= 1.35` -> `fit_audio` clamped to `[0.85, 1.35]`
 * - Non-looping short clips (`r < 0.85`) -> `hold` at `0.85x` bridged by co-speech micro-beats
 * - Non-looping long clips (`r > 1.35`) -> `oneshot` at `1.0x` with clean tail release
 */
export function computeSegmentTimeWarp(
  clipDurationMs: number,
  audioDurationMs: number,
  fitPolicy: SegmentFitPolicy = 'auto',
  fadeOutOrOptions: number | SegmentTimeWarpOptions = DEFAULT_FADE_OUT_MS,
): SegmentTimeWarpPlan {
  const safeAudioMs =
    Number.isFinite(audioDurationMs) && audioDurationMs > 0
      ? audioDurationMs
      : 1;
  const safeClipMs =
    Number.isFinite(clipDurationMs) && clipDurationMs > 0
      ? clipDurationMs
      : safeAudioMs;
  const rawFadeMs =
    typeof fadeOutOrOptions === 'number'
      ? fadeOutOrOptions
      : fadeOutOrOptions.fadeOutMs ?? DEFAULT_FADE_OUT_MS;
  const isLoop =
    typeof fadeOutOrOptions === 'object' && fadeOutOrOptions !== null
      ? fadeOutOrOptions.isLoop === true
      : false;
  const safeFadeMs = clampFinite(rawFadeMs, 0, 500, DEFAULT_FADE_OUT_MS);

  if (fitPolicy === 'auto') {
    if (isLoop) {
      const holdDurationMs = Math.max(0, Math.round(safeAudioMs - safeClipMs));
      const releaseAtMs = Math.max(
        0,
        Math.round(safeAudioMs - Math.min(safeFadeMs, safeAudioMs * 0.25)),
      );
      return {
        fitPolicy: 'hold',
        timeScale: 1,
        scaledClipDurationMs: safeClipMs,
        holdDurationMs,
        releaseAtMs,
        holdActive: holdDurationMs > 0,
      };
    }
    const ratio = safeClipMs / Math.max(120, safeAudioMs);
    if (ratio > SAFE_TIME_WARP_MAX) {
      const releaseAtMs = Math.min(safeClipMs, safeAudioMs + MAX_ONESHOT_TAIL_OVERFLOW_MS);
      return {
        fitPolicy: 'oneshot',
        timeScale: 1,
        scaledClipDurationMs: safeClipMs,
        holdDurationMs: 0,
        releaseAtMs: Math.max(0, Math.round(releaseAtMs)),
        holdActive: false,
      };
    }
    if (ratio < SAFE_TIME_WARP_MIN) {
      const timeScale = SAFE_TIME_WARP_MIN;
      const scaledClipDurationMs = Math.round(safeClipMs / timeScale);
      const holdDurationMs = Math.max(0, Math.round(safeAudioMs - scaledClipDurationMs));
      const releaseAtMs = Math.max(
        0,
        Math.round(safeAudioMs - Math.min(safeFadeMs, safeAudioMs * 0.25)),
      );
      return {
        fitPolicy: 'hold',
        timeScale,
        scaledClipDurationMs,
        holdDurationMs,
        releaseAtMs,
        holdActive: holdDurationMs > 0,
      };
    }
    const timeScale = clampFinite(ratio, SAFE_TIME_WARP_MIN, SAFE_TIME_WARP_MAX, 1);
    const scaledClipDurationMs = Math.round(safeClipMs / timeScale);
    const holdDurationMs = Math.max(0, Math.round(safeAudioMs - scaledClipDurationMs));
    const releaseAtMs = Math.max(
      0,
      Math.round(
        Math.min(safeAudioMs, scaledClipDurationMs + holdDurationMs) -
          Math.min(safeFadeMs, safeAudioMs * 0.2),
      ),
    );
    return {
      fitPolicy: 'fit_audio',
      timeScale: Math.round(timeScale * 1000) / 1000,
      scaledClipDurationMs,
      holdDurationMs,
      releaseAtMs,
      holdActive: holdDurationMs > 0,
    };
  }

  if (fitPolicy === 'oneshot') {
    const releaseAtMs = Math.min(safeClipMs, safeAudioMs + MAX_ONESHOT_TAIL_OVERFLOW_MS);
    return {
      fitPolicy,
      timeScale: 1,
      scaledClipDurationMs: safeClipMs,
      holdDurationMs: 0,
      releaseAtMs: Math.max(0, Math.round(releaseAtMs)),
      holdActive: false,
    };
  }

  if (fitPolicy === 'hold') {
    const holdDurationMs = Math.max(0, Math.round(safeAudioMs - safeClipMs));
    const releaseAtMs = Math.max(0, Math.round(safeAudioMs - Math.min(safeFadeMs, safeAudioMs * 0.25)));
    return {
      fitPolicy,
      timeScale: 1,
      scaledClipDurationMs: safeClipMs,
      holdDurationMs,
      releaseAtMs,
      holdActive: holdDurationMs > 0,
    };
  }

  // `fit_audio`: stretch or compress clip playback within safe `[0.85, 1.35]` bounds
  const rawScale = safeClipMs / Math.max(120, safeAudioMs);
  const timeScale = clampFinite(rawScale, SAFE_TIME_WARP_MIN, SAFE_TIME_WARP_MAX, 1);
  const scaledClipDurationMs = Math.round(safeClipMs / timeScale);
  const holdDurationMs = Math.max(0, Math.round(safeAudioMs - scaledClipDurationMs));
  const releaseAtMs = Math.max(
    0,
    Math.round(Math.min(safeAudioMs, scaledClipDurationMs + holdDurationMs) - Math.min(safeFadeMs, safeAudioMs * 0.2)),
  );

  return {
    fitPolicy,
    timeScale: Math.round(timeScale * 1000) / 1000,
    scaledClipDurationMs,
    holdDurationMs,
    releaseAtMs,
    holdActive: holdDurationMs > 0,
  };
}

interface TrackedSegment {
  readonly turnId: number;
  readonly segmentId: number;
  readonly clipDurationMs: number;
  readonly isLoop: boolean;
  readonly fitPolicy: SegmentFitPolicy;
  estDurationMs: number;
  actualDurationMs: number | null;
  plan: SegmentTimeWarpPlan;
  elapsedMs: number;
  released: boolean;
  endOverflowMs: number;
}

export interface SegmentStepOutput {
  timeScale: number;
  holdActive: boolean;
  shouldRelease: boolean;
}

/**
 * Headless runtime tracker that keeps the active 3D segment synchronized with
 * the speaker clock, dynamically recomputing time-warp & release boundaries when
 * authoritative `voice.assistant.segment_timing` arrives from Gateway.
 */
export class SegmentDurationTracker {
  private active: TrackedSegment | null = null;
  private lastCompletedSnapshot: SegmentAlignmentSnapshot | null = null;

  public startSegment(params: {
    readonly turnId: number;
    readonly segmentId: number;
    readonly clipDurationMs?: number;
    readonly isLoop?: boolean;
    readonly estDurationMs: number;
    readonly actualDurationMs?: number | null;
    readonly fitPolicy?: SegmentFitPolicy;
  }): SegmentTimeWarpPlan {
    const fitPolicy = params.fitPolicy ?? 'auto';
    const isLoop = params.isLoop === true;
    const actualDurationMs =
      typeof params.actualDurationMs === 'number' && params.actualDurationMs > 0
        ? params.actualDurationMs
        : null;
    const effectiveMs = actualDurationMs ?? Math.max(200, params.estDurationMs);
    const clipDurationMs =
      typeof params.clipDurationMs === 'number' &&
      Number.isFinite(params.clipDurationMs) &&
      params.clipDurationMs > 0
        ? params.clipDurationMs
        : effectiveMs;
    const plan = computeSegmentTimeWarp(clipDurationMs, effectiveMs, fitPolicy, { isLoop });

    this.active = {
      turnId: params.turnId,
      segmentId: params.segmentId,
      clipDurationMs,
      isLoop,
      fitPolicy,
      estDurationMs: Math.max(200, params.estDurationMs),
      actualDurationMs,
      plan,
      elapsedMs: 0,
      released: false,
      endOverflowMs: 0,
    };
    return plan;
  }

  public updateActualDuration(
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ): SegmentTimeWarpPlan | null {
    if (
      !this.active ||
      this.active.turnId !== turnId ||
      this.active.segmentId !== segmentId ||
      !Number.isFinite(actualDurationMs) ||
      actualDurationMs <= 0
    ) {
      return null;
    }
    this.active.actualDurationMs = Math.round(actualDurationMs);
    this.active.plan = computeSegmentTimeWarp(
      this.active.clipDurationMs,
      this.active.actualDurationMs,
      this.active.fitPolicy,
      { isLoop: this.active.isLoop },
    );
    return this.active.plan;
  }

  /**
   * Zero-allocation hot-path step: writes alignment outputs into caller-owned `out`.
   */
  public stepInto(dtSec: number, out: SegmentStepOutput): SegmentStepOutput {
    if (!this.active) {
      out.timeScale = 1;
      out.holdActive = false;
      out.shouldRelease = false;
      return out;
    }
    if (dtSec > 0 && Number.isFinite(dtSec)) {
      this.active.elapsedMs += dtSec * 1000;
    }
    const effectiveDurationMs = this.active.actualDurationMs ?? this.active.estDurationMs;
    const shouldRelease = !this.active.released && this.active.elapsedMs >= this.active.plan.releaseAtMs;
    if (shouldRelease) {
      this.active.released = true;
      this.active.endOverflowMs = Math.max(0, Math.round(this.active.elapsedMs - effectiveDurationMs));
      this.lastCompletedSnapshot = this.toSnapshot(this.active);
    }
    const inHoldPhase =
      this.active.plan.holdActive &&
      !this.active.released &&
      this.active.elapsedMs >= this.active.plan.scaledClipDurationMs * 0.85;

    out.timeScale = this.active.plan.timeScale;
    out.holdActive = inHoldPhase;
    out.shouldRelease = shouldRelease;
    return out;
  }

  /**
   * Advances elapsed time on the active segment. Returns `{ shouldRelease: true }`
   * once when the segment reaches its aligned release boundary.
   */
  public step(dtSec: number): {
    readonly timeScale: number;
    readonly holdActive: boolean;
    readonly shouldRelease: boolean;
  } {
    return this.stepInto(dtSec, { timeScale: 1, holdActive: false, shouldRelease: false });
  }

  /** Called when the audio stitcher signals the segment's audio has ended. */
  public finishSegment(turnId: number, segmentId: number): SegmentAlignmentSnapshot | null {
    if (!this.active || this.active.turnId !== turnId || this.active.segmentId !== segmentId) {
      return null;
    }
    const effectiveDurationMs = this.active.actualDurationMs ?? this.active.estDurationMs;
    this.active.endOverflowMs = Math.max(0, Math.round(this.active.elapsedMs - effectiveDurationMs));
    this.active.released = true;
    const snap = this.toSnapshot(this.active);
    this.lastCompletedSnapshot = snap;
    this.active = null;
    return snap;
  }

  public reset(): void {
    this.active = null;
  }

  public getActiveSnapshot(): SegmentAlignmentSnapshot | null {
    return this.active ? this.toSnapshot(this.active) : null;
  }

  public getLastCompletedSnapshot(): SegmentAlignmentSnapshot | null {
    return this.lastCompletedSnapshot;
  }

  private toSnapshot(seg: TrackedSegment): SegmentAlignmentSnapshot {
    return {
      turnId: seg.turnId,
      segmentId: seg.segmentId,
      fitPolicy: seg.plan.fitPolicy,
      clipDurationMs: seg.clipDurationMs,
      estDurationMs: seg.estDurationMs,
      actualDurationMs: seg.actualDurationMs,
      effectiveDurationMs: seg.actualDurationMs ?? seg.estDurationMs,
      appliedTimeScale: seg.plan.timeScale,
      holdActive: seg.plan.holdActive,
      endOverflowMs: seg.endOverflowMs,
    };
  }
}
