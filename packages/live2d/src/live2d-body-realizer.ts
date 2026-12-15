import {
  clampSomaticBiasProfile,
  somaticPrimingToPerformanceCue,
  type AvatarGesture,
  type PerformanceCue,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type VoiceBodyState,
} from '@neeko/protocol';
import type {
  ExpressionId,
  GestureId,
  RigParameters,
} from './engine/types.js';
import type { LipSyncSample } from './live/audio-lipsync.js';

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampSigned(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < -1 ? -1 : value > 1 ? 1 : value;
}

/** Package-local 5-vowel viseme map so `@neeko/live2d` has zero dependency on `@neeko/client`. */
export interface Live2DVisemeWeightMap {
  readonly aa: number;
  readonly ih: number;
  readonly ou: number;
  readonly ee: number;
  readonly oh: number;
}

export type Live2DVowelViseme = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';

/** Package-local lip-sync sample contract for `Live2DBodyRealizer`. */
export interface Live2DBodyLipSyncSample {
  readonly active: boolean;
  readonly amplitude: number;
  readonly viseme: Live2DVowelViseme;
  readonly weights: Readonly<Live2DVisemeWeightMap>;
}

/** Package-local cue execution context for `Live2DBodyRealizer`. */
export interface Live2DBodyCueContext {
  readonly turnId?: number;
  readonly segmentId?: number;
  readonly priority?: 1 | 2;
  readonly source?: 'filler' | 'llm';
  readonly bodyState?: VoiceBodyState;
  readonly guardFlags?: readonly string[];
}

export interface Live2DCueOutcome {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly clientGuardFlags: readonly string[];
}

export interface Live2DAnticipationOutcome {
  readonly accepted?: boolean;
  readonly foleyCue?: string | null;
}

export interface Live2DAlignmentSnapshot {
  readonly appliedTimeScale: number;
  readonly endOverflowMs: number;
}

export interface Live2DSegmentTiming {
  readonly estDurationMs?: number;
  readonly actualDurationMs?: number | null;
}

export interface Live2DTurnInterruptEvent {
  readonly abortedTurnId: number;
  readonly nextTurnId?: number;
  readonly minValidTurnId: number;
  readonly reason: string;
}

export interface Live2DTurnResetEvent {
  readonly activeTurnId: number;
}

export interface Live2DTurnBusLike {
  getCurrentTurnId(): number;
  isStale(turnId: number): boolean;
  subscribe(listener: (event: Live2DTurnInterruptEvent) => void): () => void;
  subscribeReset?(listener: (event: Live2DTurnResetEvent) => void): () => void;
}

/** Narrow structural target matching `NeekoLive2DPlayer` (also mockable in tests). */
export interface Live2DBodyTarget {
  setExpression(expr: ExpressionId): void;
  triggerGesture(gesture: GestureId): void;
  setParamOverride<K extends keyof RigParameters>(
    key: K,
    value: RigParameters[K] | undefined,
  ): void;
  pushLipSync(sample: LipSyncSample): void;
  lipSync?: { stop(): void };
  interruptTurn?(): number;
  triggerGust?(ix?: number, iy?: number): void;
  setSomaticBias?(bias: SomaticBiasProfile): void;
}

export interface Live2DBodyRealizerOptions {
  readonly target: Live2DBodyTarget;
  readonly characterId?: string;
  readonly getBodyState?: () => VoiceBodyState;
  readonly gazeTtlMs?: number;
  readonly onFoley?: (category: string) => void;
  readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
}

const DEFAULT_GAZE_TTL_MS = 4_200;

const LIVE2D_MOOD_EXPRESSION: Readonly<Record<string, ExpressionId>> = {
  happy: 'happy',
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  catsmile: 'happy',
  winktongue: 'happy',
  tongueout: 'happy',
  shy: 'shy',
  blush: 'shy',
  pout: 'shy',
  smirk: 'shy',
  flustered: 'shy',
  neutral: 'neutral',
  relaxed: 'neutral',
  calm: 'neutral',
  sad: 'neutral',
  angry: 'surprised',
  surprised: 'surprised',
};

const LIVE2D_GESTURE_MAP: Readonly<Record<string, GestureId>> = {
  wave: 'tailSwish',
  cheer: 'tailSwish',
  nod: 'nod',
  shake_head: 'shake',
  peek: 'earTwitch',
  think: 'nod',
  shrug: 'earTwitch',
  flustered: 'earTwitch',
};

const LIVE2D_MOTION_GESTURE_MAP: Readonly<Record<string, GestureId>> = {
  wave: 'tailSwish',
  cheer_jump: 'tailSwish',
  peek: 'earTwitch',
  thinking_chin: 'nod',
  head_pat_happy: 'earTwitch',
  cheek_poke_shy: 'earTwitch',
  cat_ear_pose: 'earTwitch',
  eureka_point: 'earTwitch',
  shy_fidget: 'earTwitch',
  sleepy_nod: 'nod',
};

export function mapPerformanceCueMoodToLive2DExpression(
  mood: string | undefined,
): ExpressionId | null {
  if (!mood) return null;
  const trimmed = mood.trim();
  if (trimmed === 'pout_blush') return 'shy';
  if (trimmed === 'happy_bright') return 'happy';
  if (trimmed === 'gentle_curious') return 'neutral';
  if (trimmed === 'neutral_warm') return 'neutral';
  return LIVE2D_MOOD_EXPRESSION[trimmed.toLowerCase()] ?? null;
}

export function mapPerformanceCueGazeToLive2D(
  gaze: string | undefined,
): {
  readonly angleX: number | undefined;
  readonly eyeBallX: number | undefined;
} | null {
  if (!gaze) return null;
  switch (gaze.trim().toLowerCase()) {
    case 'camera':
      return { angleX: undefined, eyeBallX: undefined };
    case 'avoid':
      return { angleX: -18, eyeBallX: -0.65 };
    case 'wander':
      return { angleX: 8, eyeBallX: 0.35 };
    case 'point':
      return { angleX: 0, eyeBallX: 0.5 };
    default:
      return null;
  }
}

export function mapPerformanceCueGestureToLive2D(
  cue: Pick<PerformanceCue, 'gesture' | 'motion'>,
): GestureId | null {
  if (cue.gesture) {
    const mapped = LIVE2D_GESTURE_MAP[cue.gesture as AvatarGesture];
    if (mapped) return mapped;
  }
  if (cue.motion) {
    const mapped = LIVE2D_MOTION_GESTURE_MAP[cue.motion];
    if (mapped) return mapped;
  }
  return null;
}

export function mapVisemeWeightsToLive2DLipSync(
  weights: Readonly<Live2DVisemeWeightMap>,
  amplitude: number,
): LipSyncSample {
  const open = clampUnit(amplitude);
  const a = clampUnit(weights.aa);
  const e = clampUnit(weights.ee);
  const i = clampUnit(weights.ih);
  const u = clampUnit(weights.ou);
  const o = clampUnit(weights.oh);
  const speaking = open > 0.03;

  const sum = a + e + i + u + o;
  const vowels =
    speaking && sum > 1e-4
      ? { a: a / sum, e: e / sum, i: i / sum, u: u / sum, o: o / sum }
      : speaking
        ? { a: 1, e: 0, i: 0, u: 0, o: 0 }
        : { a: 0, e: 0, i: 0, u: 0, o: 0 };

  const mouthForm = clampSigned(
    (vowels.i + vowels.e) * 0.65 - (vowels.u + vowels.o) * 0.55 + 0.15,
  );

  return {
    speaking,
    mouthOpenY: open,
    mouthForm,
    vowels,
  };
}

export function mapBodyLipSyncToLive2D(sample: Live2DBodyLipSyncSample): LipSyncSample {
  const weights: Live2DVisemeWeightMap = {
    aa: clampUnit(sample.weights.aa),
    ee: clampUnit(sample.weights.ee),
    ih: clampUnit(sample.weights.ih),
    ou: clampUnit(sample.weights.ou),
    oh: clampUnit(sample.weights.oh),
  };
  if (!sample.active) {
    return mapVisemeWeightsToLive2DLipSync(weights, 0);
  }
  return mapVisemeWeightsToLive2DLipSync(weights, sample.amplitude);
}

export function applyBodyLipSyncToLive2DTarget(
  target: Live2DBodyTarget,
  sample: Live2DBodyLipSyncSample | null,
): void {
  if (sample === null) {
    if (target.lipSync) {
      target.lipSync.stop();
    } else {
      target.pushLipSync(
        mapVisemeWeightsToLive2DLipSync({ aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 }, 0),
      );
    }
    return;
  }
  target.pushLipSync(mapBodyLipSyncToLive2D(sample));
}

interface QueuedLive2DSegmentCue {
  readonly turnId: number;
  readonly segmentId: number;
  readonly cue: PerformanceCue;
  readonly context: Live2DBodyCueContext;
}

/**
 * Headless 2D choreography adapter owning segment cue queueing, turn fencing,
 * anticipation, TTS-wait state, and TTL gaze release (M8.4).
 */
export class Live2DChoreographyAdapter {
  private readonly queue: QueuedLive2DSegmentCue[] = [];
  private activeTurnId = 0;
  private activeSegmentKey: string | null = null;
  private waitingForTts = false;
  private readonly gazeTtlMs: number;
  private gazeReleaseTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(gazeTtlMs: number = DEFAULT_GAZE_TTL_MS) {
    this.gazeTtlMs = Math.max(50, Math.round(gazeTtlMs));
  }

  public getActiveTurnId(): number {
    return this.activeTurnId;
  }

  public isWaitingForTts(): boolean {
    return this.waitingForTts;
  }

  public getPendingQueueLength(): number {
    return this.queue.length;
  }

  public setWaitingForTts(waiting: boolean): void {
    this.waitingForTts = waiting;
  }

  public syncTurn(turnId: number): void {
    if (turnId > this.activeTurnId) {
      this.activeTurnId = turnId;
    }
  }

  public resetSessionTurn(turnId: number): void {
    this.activeTurnId = Math.max(0, turnId);
    this.queue.length = 0;
    this.activeSegmentKey = null;
    this.waitingForTts = false;
    this.clearGazeTimer();
  }

  public isStaleTurn(turnId: number | undefined): boolean {
    return turnId !== undefined && turnId < this.activeTurnId;
  }

  public shouldQueueSegment(turnId: number, segmentId: number): boolean {
    return this.activeSegmentKey !== `${turnId}:${segmentId}`;
  }

  public enqueueSegmentCue(
    turnId: number,
    segmentId: number,
    cue: PerformanceCue,
    context: Live2DBodyCueContext,
  ): void {
    const idx = this.queue.findIndex(
      (item) => item.turnId === turnId && item.segmentId === segmentId,
    );
    const entry: QueuedLive2DSegmentCue = { turnId, segmentId, cue, context };
    if (idx >= 0) {
      this.queue[idx] = entry;
    } else {
      this.queue.push(entry);
    }
  }

  public startSegment(turnId: number, segmentId: number): QueuedLive2DSegmentCue | null {
    this.syncTurn(turnId);
    this.waitingForTts = false;
    this.activeSegmentKey = `${turnId}:${segmentId}`;
    const idx = this.queue.findIndex(
      (item) => item.turnId === turnId && item.segmentId === segmentId,
    );
    if (idx < 0) return null;
    const [matched] = this.queue.splice(idx, 1);
    return matched ?? null;
  }

  public endSegment(turnId: number, segmentId: number): Live2DAlignmentSnapshot | null {
    if (this.activeSegmentKey === `${turnId}:${segmentId}`) {
      this.activeSegmentKey = null;
    }
    return { appliedTimeScale: 1, endOverflowMs: 0 };
  }

  public scheduleGazeRelease(onRelease: () => void): void {
    this.clearGazeTimer();
    this.gazeReleaseTimer = setTimeout(() => {
      this.gazeReleaseTimer = null;
      onRelease();
    }, this.gazeTtlMs);
    if (
      typeof this.gazeReleaseTimer === 'object' &&
      this.gazeReleaseTimer !== null &&
      'unref' in this.gazeReleaseTimer
    ) {
      (this.gazeReleaseTimer as { unref?: () => void }).unref?.();
    }
  }

  public clearGazeTimer(): void {
    if (this.gazeReleaseTimer !== null) {
      clearTimeout(this.gazeReleaseTimer);
      this.gazeReleaseTimer = null;
    }
  }

  public onBargeIn(nextTurnId?: number): number {
    this.activeTurnId = Math.max(this.activeTurnId + 1, nextTurnId ?? this.activeTurnId + 1);
    this.queue.length = 0;
    this.activeSegmentKey = null;
    this.waitingForTts = false;
    this.clearGazeTimer();
    return this.activeTurnId;
  }
}

/**
 * 2D Live2D body realizer (BodyRealizer v2) consuming the shared SAIBA `PerformanceCue`
 * IR, segment timeline events, turn interruption fence, and `SomaticBiasProfile`.
 */
export class Live2DBodyRealizer {
  public readonly kind = 'live2d' as const;
  public readonly characterId?: string;

  private readonly target: Live2DBodyTarget;
  private readonly getBodyStateFn?: () => VoiceBodyState;
  private readonly onFoley?: (category: string) => void;
  private readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
  private readonly adapter: Live2DChoreographyAdapter;
  private turnBus: Live2DTurnBusLike | null = null;
  private detachTurnBusFn: (() => void) | null = null;
  private lastCue: PerformanceCue | null = null;
  private lastContext: Live2DBodyCueContext | null = null;
  private somaticBias: SomaticBiasProfile = clampSomaticBiasProfile({});
  private trackedOutfit: VoiceBodyOutfit = 'work';
  private trackedPosture: VoiceBodyPosture = 'stand';
  private momentBurstTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: Live2DBodyRealizerOptions) {
    this.target = options.target;
    if (options.characterId !== undefined) {
      this.characterId = options.characterId;
    }
    this.getBodyStateFn = options.getBodyState;
    this.onFoley = options.onFoley;
    this.onSomaticBias = options.onSomaticBias;
    this.adapter = new Live2DChoreographyAdapter(options.gazeTtlMs);
  }

  public getAdapter(): Live2DChoreographyAdapter {
    return this.adapter;
  }

  public getBodyState(): VoiceBodyState {
    if (this.getBodyStateFn) {
      return this.getBodyStateFn();
    }
    return {
      posture: this.trackedPosture,
      outfit: this.trackedOutfit,
      lastInteractionSec: 0,
    };
  }

  public attachTurnBus(bus: Live2DTurnBusLike): () => void {
    this.detachTurnBusFn?.();
    this.turnBus = bus;
    this.adapter.syncTurn(bus.getCurrentTurnId());
    const unsub = bus.subscribe((ev) => {
      this.adapter.onBargeIn(ev.minValidTurnId);
      this.clearGazeOverrides();
      this.clearMomentLipSyncBurst();
      this.applyLipSync(null);
      this.target.interruptTurn?.();
    });
    const unsubReset = bus.subscribeReset?.((ev) => {
      this.adapter.resetSessionTurn(ev.activeTurnId);
      this.clearGazeOverrides();
      this.clearMomentLipSyncBurst();
      this.applyLipSync(null);
    });
    const detach = () => {
      unsub();
      unsubReset?.();
      if (this.turnBus === bus) {
        this.turnBus = null;
      }
      if (this.detachTurnBusFn === detach) {
        this.detachTurnBusFn = null;
      }
    };
    this.detachTurnBusFn = detach;
    return detach;
  }

  public applyPerformanceCue(
    cue: PerformanceCue,
    context: Live2DBodyCueContext = {},
  ): Live2DCueOutcome {
    const turnId = context.turnId ?? cue.turnId ?? this.turnBus?.getCurrentTurnId();
    const baseFlags = context.guardFlags ? [...context.guardFlags] : [];
    if (
      (turnId !== undefined && this.turnBus?.isStale(turnId)) ||
      this.adapter.isStaleTurn(turnId)
    ) {
      return {
        accepted: false,
        reason: 'stale_turn',
        clientGuardFlags: [...baseFlags, 'stale_turn_dropped'],
      };
    }

    const segmentId = cue.segmentId ?? context.segmentId;
    if (
      segmentId !== undefined &&
      turnId !== undefined &&
      this.adapter.shouldQueueSegment(turnId, segmentId)
    ) {
      this.adapter.enqueueSegmentCue(turnId, segmentId, cue, context);
      return { accepted: true, clientGuardFlags: baseFlags };
    }

    this.executeCueNow(cue, context);
    return { accepted: true, clientGuardFlags: baseFlags };
  }

  private executeCueNow(cue: PerformanceCue, context: Live2DBodyCueContext): void {
    this.lastCue = cue;
    this.lastContext = context;
    if (cue.outfit) {
      this.trackedOutfit = cue.outfit;
    }

    const expression = mapPerformanceCueMoodToLive2DExpression(cue.mood);
    if (expression) {
      this.target.setExpression(expression);
    } else if (cue.blush) {
      this.target.setExpression('shy');
    }

    const gaze = mapPerformanceCueGazeToLive2D(cue.gaze);
    if (gaze) {
      this.target.setParamOverride('angleX', gaze.angleX);
      this.target.setParamOverride('eyeBallX', gaze.eyeBallX);
      if (gaze.angleX !== undefined || gaze.eyeBallX !== undefined) {
        this.adapter.scheduleGazeRelease(() => {
          this.clearGazeOverrides();
        });
      } else {
        this.adapter.clearGazeTimer();
      }
    }

    const gesture = mapPerformanceCueGestureToLive2D(cue);
    if (gesture) {
      this.target.triggerGesture(gesture);
    }

    if (cue.foleyCategory) {
      this.onFoley?.(cue.foleyCategory);
    }
  }

  public applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    _leadMs: number,
  ): Live2DAnticipationOutcome | null {
    if (this.turnBus?.isStale(turnId) || this.adapter.isStaleTurn(turnId)) {
      return null;
    }
    this.adapter.syncTurn(turnId);
    if (segmentId === 0) {
      this.target.triggerGesture('earTwitch');
    }
    return { accepted: true, foleyCue: segmentId === 0 ? 'breath_inhale' : null };
  }

  public onSegmentStart(
    turnId: number,
    segmentId: number,
    _timing: Live2DSegmentTiming = {},
  ): Live2DCueOutcome | null {
    if (this.turnBus?.isStale(turnId) || this.adapter.isStaleTurn(turnId)) {
      return {
        accepted: false,
        reason: 'stale_turn',
        clientGuardFlags: ['stale_turn_dropped'],
      };
    }
    const queued = this.adapter.startSegment(turnId, segmentId);
    if (queued) {
      this.executeCueNow(queued.cue, queued.context);
    }
    return { accepted: true, clientGuardFlags: [] };
  }

  public onSegmentTimingUpdate(
    _turnId: number,
    _segmentId: number,
    _actualDurationMs: number,
  ): void {
    // 2D procedural gestures and lip-sync adapt continuously to live audio stream.
  }

  public onSegmentEnd(turnId: number, segmentId: number): Live2DAlignmentSnapshot | null {
    return this.adapter.endSegment(turnId, segmentId);
  }

  public setWaitingForTts(waiting: boolean): void {
    this.adapter.setWaitingForTts(waiting);
    if (waiting) {
      this.target.setParamOverride('angleX', 6);
      this.target.setParamOverride('eyeBallX', 0.25);
      this.target.triggerGesture('nod');
    } else {
      this.clearGazeOverrides();
    }
  }

  public applySomaticPriming(priming: PreVerbalSomaticPriming): void {
    const cue = somaticPrimingToPerformanceCue(priming);
    this.executeCueNow(cue, { source: 'filler', priority: 1 });
  }

  public applySomaticBias(bias: SomaticBiasProfile | null): void {
    this.somaticBias = clampSomaticBiasProfile(bias ?? {});
    this.target.setSomaticBias?.(this.somaticBias);
    this.onSomaticBias?.(this.somaticBias);
  }

  public triggerPokeReaction(zone: 'head' | 'body'): void {
    if (zone === 'head') {
      this.target.setExpression('shy');
      this.target.triggerGesture('earTwitch');
      this.target.triggerGust?.(0.95, -0.45);
    } else {
      this.target.setExpression('surprised');
      this.target.triggerGesture('earTwitch');
      this.target.triggerGesture('tailSwish');
      this.target.triggerGust?.(1.1, -0.2);
    }
  }

  public applyLipSync(sample: Live2DBodyLipSyncSample | null): void {
    applyBodyLipSyncToLive2DTarget(this.target, sample);
  }

  public triggerMomentLipSyncBurst(durationSec: number): void {
    this.clearMomentLipSyncBurst();
    const clampedSec = Math.max(0, Math.min(10, Number.isFinite(durationSec) ? durationSec : 0));
    if (clampedSec <= 0) return;

    const startMs = Date.now();
    const durationMs = clampedSec * 1000;
    const emitPulse = () => {
      const elapsed = Date.now() - startMs;
      if (elapsed >= durationMs) {
        this.clearMomentLipSyncBurst();
        this.applyLipSync(null);
        return;
      }
      const phase = elapsed / 110;
      const amp = Math.max(0.18, Math.min(0.75, 0.45 + 0.28 * Math.sin(phase)));
      this.target.pushLipSync({
        speaking: true,
        mouthOpenY: amp,
        mouthForm: 0.2,
        vowels: { a: 0.55, e: 0.2, i: 0.1, u: 0.05, o: 0.1 },
      });
    };

    emitPulse();
    this.momentBurstTimer = setInterval(emitPulse, 60);
    if (
      typeof this.momentBurstTimer === 'object' &&
      this.momentBurstTimer !== null &&
      'unref' in this.momentBurstTimer
    ) {
      (this.momentBurstTimer as { unref?: () => void }).unref?.();
    }
  }

  public clearMomentLipSyncBurst(): void {
    if (this.momentBurstTimer !== null) {
      clearInterval(this.momentBurstTimer);
      this.momentBurstTimer = null;
    }
  }

  private clearGazeOverrides(): void {
    this.adapter.clearGazeTimer();
    this.target.setParamOverride('angleX', undefined);
    this.target.setParamOverride('eyeBallX', undefined);
  }

  public resetTurn(): void {
    this.adapter.onBargeIn();
    this.clearGazeOverrides();
    this.clearMomentLipSyncBurst();
    this.applyLipSync(null);
    this.target.interruptTurn?.();
  }

  public dispose(): void {
    this.detachTurnBusFn?.();
    this.clearGazeOverrides();
    this.clearMomentLipSyncBurst();
    this.applyLipSync(null);
  }

  public getLastPerformanceCue(): PerformanceCue | null {
    return this.lastCue;
  }

  public getLastContext(): Live2DBodyCueContext | null {
    return this.lastContext;
  }

  public getSomaticBias(): SomaticBiasProfile {
    return this.somaticBias;
  }
}

export function createLive2DBodyRealizer(
  options: Live2DBodyRealizerOptions,
): Live2DBodyRealizer {
  return new Live2DBodyRealizer(options);
}
