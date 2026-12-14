import {
  clampSomaticBiasProfile,
  type PerformanceCue,
  type SomaticBiasProfile,
} from '@neeko/protocol';
import type {
  BodyCueContext,
  BodyLipSyncSample,
  BodyRealizer,
} from '@neeko/client';
import type { VisemeWeightMap } from '@neeko/client';
import type { ExpressionId, GestureId, RigParameters } from '../live2d/engine/types';
import type { LipSyncSample } from '../live2d/live/audio-lipsync';

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampSigned(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < -1 ? -1 : value > 1 ? 1 : value;
}

/**
 * Narrow structural target matching `NeekoLive2DPlayer` (also mockable in tests).
 */
export interface Live2DBodyTarget {
  setExpression(expr: ExpressionId): void;
  triggerGesture(gesture: GestureId): void;
  setParamOverride<K extends keyof RigParameters>(
    key: K,
    value: RigParameters[K] | undefined,
  ): void;
  pushLipSync(sample: LipSyncSample): void;
  lipSync?: { stop(): void };
}

export interface Live2DBodyRealizerOptions {
  readonly target: Live2DBodyTarget;
  readonly onFoley?: (category: string) => void;
  readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
}

const LIVE2D_MOOD_EXPRESSION: Readonly<Record<string, ExpressionId>> = {
  happy: 'happy',
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  surprised: 'surprised',
  shocked: 'surprised',
  confused: 'surprised',
  curious: 'surprised',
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
};

export function mapPerformanceCueMoodToLive2DExpression(mood: string | undefined): ExpressionId | null {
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
    const mapped = LIVE2D_GESTURE_MAP[cue.gesture];
    if (mapped) return mapped;
  }
  if (cue.motion) {
    const mapped = LIVE2D_MOTION_GESTURE_MAP[cue.motion];
    if (mapped) return mapped;
  }
  return null;
}

/**
 * Reverse 3D MFCC 5-vowel viseme weights + amplitude translation into the 2D
 * Live2D `LipSyncSample`. Lives in the adapter so the shared `showcase-sync`
 * layer no longer owns renderer-specific reverse glue.
 */
export function mapVisemeWeightsToLive2DLipSync(
  weights: Readonly<VisemeWeightMap>,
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

  const mouthForm = clampSigned((vowels.i + vowels.e) * 0.65 - (vowels.u + vowels.o) * 0.55 + 0.15);

  return {
    speaking,
    mouthOpenY: open,
    mouthForm,
    vowels,
  };
}

export function mapBodyLipSyncToLive2D(sample: BodyLipSyncSample): LipSyncSample {
  const weights: VisemeWeightMap = {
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
  sample: BodyLipSyncSample | null,
): void {
  if (sample === null) {
    if (target.lipSync) {
      target.lipSync.stop();
    } else {
      target.pushLipSync(mapVisemeWeightsToLive2DLipSync(
        { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
        0,
      ));
    }
    return;
  }
  target.pushLipSync(mapBodyLipSyncToLive2D(sample));
}

/**
 * 2D Live2D body realizer consuming the shared SAIBA `PerformanceCue` IR and
 * `SomaticBiasProfile` (the same objects the 3D VRM realizer consumes).
 */
export class Live2DBodyRealizer implements BodyRealizer {
  private readonly target: Live2DBodyTarget;
  private readonly onFoley?: (category: string) => void;
  private readonly onSomaticBias?: (bias: SomaticBiasProfile) => void;
  private lastCue: PerformanceCue | null = null;
  private lastContext: BodyCueContext | null = null;
  private somaticBias: SomaticBiasProfile = clampSomaticBiasProfile({});

  constructor(options: Live2DBodyRealizerOptions) {
    this.target = options.target;
    this.onFoley = options.onFoley;
    this.onSomaticBias = options.onSomaticBias;
  }

  public applyPerformanceCue(cue: PerformanceCue, context: BodyCueContext = {}): void {
    this.lastCue = cue;
    this.lastContext = context;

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
    }

    const gesture = mapPerformanceCueGestureToLive2D(cue);
    if (gesture) {
      this.target.triggerGesture(gesture);
    }

    if (cue.foleyCategory) {
      this.onFoley?.(cue.foleyCategory);
    }
  }

  public applySomaticBias(bias: SomaticBiasProfile): void {
    this.somaticBias = clampSomaticBiasProfile(bias);
    this.onSomaticBias?.(this.somaticBias);
  }

  public applyLipSync(sample: BodyLipSyncSample | null): void {
    applyBodyLipSyncToLive2DTarget(this.target, sample);
  }

  public getLastPerformanceCue(): PerformanceCue | null {
    return this.lastCue;
  }

  public getLastContext(): BodyCueContext | null {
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
