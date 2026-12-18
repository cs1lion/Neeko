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
import {
  createZeroLive2DExpressionWeights,
  type ExpressionId,
  type GestureId,
  type Live2DEarPoseMode,
  type Live2DExpressionSetOptions,
  type Live2DExpressionWeights,
  type Live2DEyeVfxMode,
  type RigParameters,
} from './engine/types.js';
import { clampUnit } from './engine/math.js';
import type { LipSyncSample } from './live/audio-lipsync.js';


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
  setComboExpression?(id: string | null): void;
  setExpressionWeights?(
    weights: Partial<Live2DExpressionWeights> | null,
    options?: Live2DExpressionSetOptions,
  ): void;
  setEyeVfx?(vfx: Live2DEyeVfxMode): void;
  setEarMode?(earMode: Live2DEarPoseMode): void;
  triggerGesture(gesture: GestureId): void;
  playMotion?(id: string, loop?: boolean): boolean;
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

export interface ResolvedLive2DCueExpression {
  readonly weights: Live2DExpressionWeights;
  readonly fallbackPreset: ExpressionId;
  readonly eyeVfx: Live2DEyeVfxMode;
  readonly earMode: Live2DEarPoseMode;
  readonly hasExpression: boolean;
  readonly hasEyeVfx: boolean;
  readonly hasEarMode: boolean;
}

const DEFAULT_GAZE_TTL_MS = 4_200;

const LIVE2D_MOOD_EXPRESSION: Readonly<Record<string, ExpressionId>> = {
  happy: 'happy',
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  catsmile: 'happy',
  cat_smile: 'happy',
  winktongue: 'happy',
  wink_tongue: 'happy',
  tongueout: 'happy',
  tongue_out: 'happy',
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

const LIVE2D_MOTION_ACTING_MAP: Readonly<Record<string, string>> = {
  wave: 'wave_hello',
  wave_bye: 'wave_bye',
  cheer: 'jump_cheer',
  cheer_jump: 'jump_cheer',
  heart: 'heart_hands',
  heart_hands: 'heart_hands',
  nod: 'nod_yes',
  shy_fidget: 'shy_fidget',
  thinking_chin: 'thinking_pose',
  head_pat_happy: 'nod_yes',
  cheek_poke_shy: 'shy_fidget',
  cat_ear_pose: 'tilt_curious',
  eureka_point: 'proud_pose',
  sleepy_nod: 'sigh',
  stretch: 'stretch',
  bow: 'bow_thanks',
  surprised: 'surprise_flinch',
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

export function mapPerformanceCueEarToLive2D(
  ear: string | undefined,
): Live2DEarPoseMode | null {
  if (!ear) return null;
  switch (ear.trim().toLowerCase()) {
    case 'perk':
    case 'alert':
    case 'task_focus':
    case 'focus':
      return 'perk';
    case 'droop':
    case 'sad':
    case 'dark':
      return 'droop';
    case 'airplane':
    case 'flat':
    case 'quiver':
    case 'pout':
    case 'angry':
      return 'flat';
    case 'happy_flick':
    case 'flutter':
    case 'flick':
    case 'happy':
    case 'shy':
      return 'flick';
    case 'neutral':
    case 'idle':
      return 'neutral';
    default:
      return null;
  }
}

function applyEyeTokenToState(
  raw: string | undefined,
  weights: Live2DExpressionWeights,
): { eyeVfx: Live2DEyeVfxMode | null; matchedChannel: boolean } {
  if (!raw) return { eyeVfx: null, matchedChannel: false };
  let eyeVfx: Live2DEyeVfxMode | null = null;
  let matchedChannel = false;
  for (const token of raw.split(/[,\s|]+/).filter(Boolean)) {
    const lower = token.trim().toLowerCase();
    if (lower === 'star_eyes' || lower === 'star' || lower === 'stars') {
      eyeVfx = 'star_eyes';
    } else if (lower === 'dark_eyes' || lower === 'dark' || lower === 'yandere') {
      eyeVfx = 'dark_eyes';
    } else if (lower === 'spiral_eyes' || lower === 'spiral' || lower === 'dizzy') {
      eyeVfx = 'spiral_eyes';
    } else if (
      lower === 'eyedilate' ||
      lower === 'eye_dilate' ||
      lower === 'dilate' ||
      lower === 'dilated' ||
      lower === 'pupil_dilate'
    ) {
      weights.EyeDilate = Math.max(weights.EyeDilate, 0.92);
      matchedChannel = true;
    } else if (
      lower === 'eyeshrink' ||
      lower === 'eye_shrink' ||
      lower === 'shrink' ||
      lower === 'shrunk' ||
      lower === 'pupil_focus'
    ) {
      weights.EyeShrink = Math.max(weights.EyeShrink, 0.92);
      matchedChannel = true;
    } else if (
      lower === 'eyesquint' ||
      lower === 'eye_squint' ||
      lower === 'squint' ||
      lower === 'jito_half_lid'
    ) {
      weights.EyeSquint = Math.max(weights.EyeSquint, 0.92);
      matchedChannel = true;
    } else if (
      lower === 'eyecross' ||
      lower === 'eye_cross' ||
      lower === 'cross' ||
      lower === 'crossed'
    ) {
      weights.EyeCross = Math.max(weights.EyeCross, 0.92);
      matchedChannel = true;
    }
  }
  return { eyeVfx, matchedChannel };
}

function inferFallbackPresetFromWeights(
  weights: Live2DExpressionWeights,
  eyeVfx: Live2DEyeVfxMode,
  mood?: string,
): ExpressionId {
  const fromMood = mapPerformanceCueMoodToLive2DExpression(mood);
  if (fromMood) return fromMood;
  if (eyeVfx === 'star_eyes' || eyeVfx === 'spiral_eyes') return 'surprised';
  const happy = Math.max(weights.happy, weights.CatSmile, weights.WinkTongue, weights.TongueOut);
  const surprised = Math.max(weights.surprised, weights.angry * 0.75);
  const shy = Math.max(weights.blush, weights.pout, weights.smirk * 0.75);
  if (happy >= 0.35 && happy >= surprised && happy >= shy) return 'happy';
  if (surprised >= 0.35 && surprised >= shy) return 'surprised';
  if (shy >= 0.35) return 'shy';
  return 'neutral';
}

/**
 * Losslessly maps a SAIBA `PerformanceCue` (`mood`, `eye`, `vfx`, `blush`, `ear`, `combo`)
 * into the 19-dim continuous Live2D expression weights, eye VFX mode, and cat-ear pose.
 */
export function mapPerformanceCueToLive2DExpression(
  cue: Pick<PerformanceCue, 'mood' | 'eye' | 'vfx' | 'blush' | 'ear' | 'combo'>,
): ResolvedLive2DCueExpression {
  const weights = createZeroLive2DExpressionWeights();
  let hasExpression = false;
  let eyeVfx: Live2DEyeVfxMode = 'none';
  let hasEyeVfx = false;
  let earMode: Live2DEarPoseMode = 'neutral';
  let hasEarMode = false;

  if (cue.combo) {
    switch (cue.combo.trim().toLowerCase()) {
      case 'tsundere_retort':
        weights.pout = 1.0;
        weights.blush = 0.9;
        earMode = 'flat';
        hasExpression = true;
        hasEarMode = true;
        break;
      case 'eureka_flash':
        weights.happy = 0.68;
        eyeVfx = 'star_eyes';
        earMode = 'perk';
        hasExpression = true;
        hasEyeVfx = true;
        hasEarMode = true;
        break;
      case 'blank_out':
        weights.surprised = 0.3;
        eyeVfx = 'spiral_eyes';
        earMode = 'droop';
        hasExpression = true;
        hasEyeVfx = true;
        hasEarMode = true;
        break;
      case 'flustered_intern':
        weights.blush = 0.95;
        weights.surprised = 0.62;
        earMode = 'flick';
        hasExpression = true;
        hasEarMode = true;
        break;
      case 'off_duty_ritual':
        weights.relaxed = 0.78;
        weights.happy = 0.35;
        earMode = 'neutral';
        hasExpression = true;
        hasEarMode = true;
        break;
      default:
        break;
    }
  }

  if (cue.mood) {
    const lower = cue.mood.trim().toLowerCase();
    switch (lower) {
      case 'happy':
      case 'joy':
      case 'cheerful':
      case 'excited':
      case 'smile':
        weights.happy = Math.max(weights.happy, 0.85);
        hasExpression = true;
        break;
      case 'happy_bright':
        weights.happy = Math.max(weights.happy, 0.92);
        weights.blush = Math.max(weights.blush, 0.42);
        hasExpression = true;
        break;
      case 'angry':
      case 'mad':
      case 'annoyed':
      case 'furious':
        weights.angry = Math.max(weights.angry, 0.85);
        hasExpression = true;
        break;
      case 'sad':
      case 'down':
      case 'upset':
        weights.sad = Math.max(weights.sad, 0.78);
        hasExpression = true;
        break;
      case 'relaxed':
      case 'calm':
      case 'chill':
      case 'cozy':
        weights.relaxed = Math.max(weights.relaxed, 0.8);
        hasExpression = true;
        break;
      case 'surprised':
      case 'shocked':
      case 'amazed':
      case 'curious':
      case 'confused':
        weights.surprised = Math.max(weights.surprised, 0.82);
        hasExpression = true;
        break;
      case 'neutral':
        weights.neutral = Math.max(weights.neutral, 1.0);
        hasExpression = true;
        break;
      case 'neutral_warm':
        weights.neutral = Math.max(weights.neutral, 0.35);
        weights.happy = Math.max(weights.happy, 0.32);
        weights.relaxed = Math.max(weights.relaxed, 0.35);
        hasExpression = true;
        break;
      case 'gentle_curious':
        weights.relaxed = Math.max(weights.relaxed, 0.48);
        weights.surprised = Math.max(weights.surprised, 0.28);
        hasExpression = true;
        break;
      case 'blush':
      case 'shy':
      case 'embarrassed':
        weights.blush = Math.max(weights.blush, 0.95);
        weights.relaxed = Math.max(weights.relaxed, 0.2);
        hasExpression = true;
        break;
      case 'flustered':
        weights.blush = Math.max(weights.blush, 0.92);
        weights.surprised = Math.max(weights.surprised, 0.38);
        hasExpression = true;
        break;
      case 'pout':
      case 'tsundere':
      case 'sulky':
      case 'grumpy':
        weights.pout = Math.max(weights.pout, 0.95);
        weights.blush = Math.max(weights.blush, 0.48);
        hasExpression = true;
        break;
      case 'pout_blush':
        weights.pout = Math.max(weights.pout, 0.92);
        weights.blush = Math.max(weights.blush, 0.9);
        hasExpression = true;
        break;
      case 'smirk':
      case 'smug':
      case 'confident':
      case 'teasing':
        weights.smirk = Math.max(weights.smirk, 0.92);
        hasExpression = true;
        break;
      case "catsmile":
      case "cat_smile":
        weights.CatSmile = Math.max(weights.CatSmile, 0.95);
        weights.happy = Math.max(weights.happy, 0.35);
        hasExpression = true;
        break;
      case "winktongue":
      case "wink_tongue":
        weights.WinkTongue = Math.max(weights.WinkTongue, 0.95);
        weights.blinkLeft = Math.max(weights.blinkLeft, 0.95);
        weights.TongueOut = Math.max(weights.TongueOut, 0.85);
        weights.blush = Math.max(weights.blush, 0.45);
        hasExpression = true;
        break;
      case "tongueout":
      case "tongue_out":
        weights.TongueOut = Math.max(weights.TongueOut, 0.95);
        weights.happy = Math.max(weights.happy, 0.25);
        hasExpression = true;
        break;
      default: {
        const moodEye = applyEyeTokenToState(cue.mood, weights);
        if (moodEye.eyeVfx) {
          eyeVfx = moodEye.eyeVfx;
          hasEyeVfx = true;
        }
        if (moodEye.matchedChannel) {
          hasExpression = true;
        }
        break;
      }
    }
  }

  const eyeFromVfx = applyEyeTokenToState(cue.vfx, weights);
  if (eyeFromVfx.eyeVfx) {
    eyeVfx = eyeFromVfx.eyeVfx;
    hasEyeVfx = true;
  }
  if (eyeFromVfx.matchedChannel) {
    hasExpression = true;
  }

  const eyeFromField = applyEyeTokenToState(cue.eye, weights);
  if (eyeFromField.eyeVfx) {
    eyeVfx = eyeFromField.eyeVfx;
    hasEyeVfx = true;
  }
  if (eyeFromField.matchedChannel) {
    hasExpression = true;
  }

  if (cue.blush === true) {
    weights.blush = Math.max(weights.blush, 0.9);
    hasExpression = true;
  }

  const mappedEar = mapPerformanceCueEarToLive2D(cue.ear);
  if (mappedEar) {
    earMode = mappedEar;
    hasEarMode = true;
  }

  if (eyeVfx === "star_eyes") {
    weights.EyeShrink = 0;
    weights.EyeCross = 0;
  } else if (eyeVfx === "dark_eyes") {
    weights.EyeDilate = 0;
    weights.EyeCross = 0;
  }
  if (weights.EyeDilate > 0.05 && weights.EyeShrink > 0.05) {
    weights.EyeShrink = 0;
  }

  const fallbackPreset = inferFallbackPresetFromWeights(weights, eyeVfx, cue.mood);
  return {
    weights,
    fallbackPreset,
    eyeVfx,
    earMode,
    hasExpression: hasExpression || hasEyeVfx,
    hasEyeVfx,
    hasEarMode,
  };
}

export function mapPerformanceCueGazeToLive2D(
  gaze: string | undefined,
): {
  readonly angleX: number | undefined;
  readonly eyeBallX: number | undefined;
} | null {
  if (!gaze) return null;
  switch (gaze.trim().toLowerCase()) {
    case "camera":
      return { angleX: undefined, eyeBallX: undefined };
    case "avoid":
      return { angleX: -18, eyeBallX: -0.65 };
    case "wander":
      return { angleX: 8, eyeBallX: 0.35 };
    case "point":
      return { angleX: 0, eyeBallX: 0.5 };
    default:
      return null;
  }
}

export function mapPerformanceCueGestureToLive2D(
  cue: Pick<PerformanceCue, "gesture" | "motion">,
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

  public getActiveTurnId(): number { return this.activeTurnId; }
  public isWaitingForTts(): boolean { return this.waitingForTts; }
  public getPendingQueueLength(): number { return this.queue.length; }
  public setWaitingForTts(waiting: boolean): void { this.waitingForTts = waiting; }
  public syncTurn(turnId: number): void { if (turnId > this.activeTurnId) this.activeTurnId = turnId; }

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

  public enqueueSegmentCue(turnId: number, segmentId: number, cue: PerformanceCue, context: Live2DBodyCueContext): void {
    const idx = this.queue.findIndex((item) => item.turnId === turnId && item.segmentId === segmentId);
    const entry: QueuedLive2DSegmentCue = { turnId, segmentId, cue, context };
    if (idx >= 0) this.queue[idx] = entry;
    else this.queue.push(entry);
  }

  public startSegment(turnId: number, segmentId: number): QueuedLive2DSegmentCue | null {
    this.syncTurn(turnId);
    this.waitingForTts = false;
    this.activeSegmentKey = `${turnId}:${segmentId}`;
    const idx = this.queue.findIndex((item) => item.turnId === turnId && item.segmentId === segmentId);
    if (idx < 0) return null;
    const [matched] = this.queue.splice(idx, 1);
    return matched ?? null;
  }

  public endSegment(turnId: number, segmentId: number): Live2DAlignmentSnapshot | null {
    if (this.activeSegmentKey === `${turnId}:${segmentId}`) this.activeSegmentKey = null;
    return { appliedTimeScale: 1, endOverflowMs: 0 };
  }

  public scheduleGazeRelease(onRelease: () => void): void {
    this.clearGazeTimer();
    this.gazeReleaseTimer = setTimeout(() => {
      this.gazeReleaseTimer = null;
      onRelease();
    }, this.gazeTtlMs);
    if (typeof this.gazeReleaseTimer === "object" && this.gazeReleaseTimer !== null && "unref" in this.gazeReleaseTimer) {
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

export class Live2DBodyRealizer {
  public readonly kind = "live2d" as const;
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
  private trackedOutfit: VoiceBodyOutfit = "work";
  private trackedPosture: VoiceBodyPosture = "stand";
  private momentBurstTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: Live2DBodyRealizerOptions) {
    this.target = options.target;
    if (options.characterId !== undefined) this.characterId = options.characterId;
    this.getBodyStateFn = options.getBodyState;
    this.onFoley = options.onFoley;
    this.onSomaticBias = options.onSomaticBias;
    this.adapter = new Live2DChoreographyAdapter(options.gazeTtlMs);
  }

  public getAdapter(): Live2DChoreographyAdapter { return this.adapter; }

  public getBodyState(): VoiceBodyState {
    if (this.getBodyStateFn) return this.getBodyStateFn();
    return { posture: this.trackedPosture, outfit: this.trackedOutfit, lastInteractionSec: 0 };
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
      if (this.turnBus === bus) this.turnBus = null;
      if (this.detachTurnBusFn === detach) this.detachTurnBusFn = null;
    };
    this.detachTurnBusFn = detach;
    return detach;
  }

  public applyPerformanceCue(cue: PerformanceCue, context: Live2DBodyCueContext = {}): Live2DCueOutcome {
    const turnId = context.turnId ?? cue.turnId ?? this.turnBus?.getCurrentTurnId();
    const baseFlags = context.guardFlags ? [...context.guardFlags] : [];
    if ((turnId !== undefined && this.turnBus?.isStale(turnId)) || this.adapter.isStaleTurn(turnId)) {
      return { accepted: false, reason: "stale_turn", clientGuardFlags: [...baseFlags, "stale_turn_dropped"] };
    }
    const segmentId = cue.segmentId ?? context.segmentId;
    if (segmentId !== undefined && turnId !== undefined && this.adapter.shouldQueueSegment(turnId, segmentId)) {
      this.adapter.enqueueSegmentCue(turnId, segmentId, cue, context);
      return { accepted: true, clientGuardFlags: baseFlags };
    }
    this.executeCueNow(cue, context);
    return { accepted: true, clientGuardFlags: baseFlags };
  }

  private executeCueNow(cue: PerformanceCue, context: Live2DBodyCueContext): void {
    this.lastCue = cue;
    this.lastContext = context;
    if (cue.outfit) this.trackedOutfit = cue.outfit;

    const resolved = mapPerformanceCueToLive2DExpression(cue);
    if (resolved.hasExpression) {
      this.target.setExpression(resolved.fallbackPreset);
      this.target.setExpressionWeights?.(resolved.weights, {
        fallbackPreset: resolved.fallbackPreset,
        eyeVfx: resolved.eyeVfx,
        ...(resolved.hasEarMode ? { earMode: resolved.earMode } : {}),
      });
    } else {
      if (resolved.hasEyeVfx) this.target.setEyeVfx?.(resolved.eyeVfx);
      if (resolved.hasEarMode) this.target.setEarMode?.(resolved.earMode);
    }

    const gaze = mapPerformanceCueGazeToLive2D(cue.gaze);
    if (gaze) {
      this.target.setParamOverride("angleX", gaze.angleX);
      this.target.setParamOverride("eyeBallX", gaze.eyeBallX);
      if (gaze.angleX !== undefined || gaze.eyeBallX !== undefined) {
        this.adapter.scheduleGazeRelease(() => { this.clearGazeOverrides(); });
      } else {
        this.adapter.clearGazeTimer();
      }
    }

    const gesture = mapPerformanceCueGestureToLive2D(cue);
    if (gesture) this.target.triggerGesture(gesture);
    const actingKey = (cue.motion ?? cue.gesture)?.trim().toLowerCase();
    const actingClip = actingKey ? LIVE2D_MOTION_ACTING_MAP[actingKey] : undefined;
    if (actingClip && this.target.playMotion) {
      this.target.playMotion(actingClip, false);
    }
    if (cue.foleyCategory) this.onFoley?.(cue.foleyCategory);
  }

  public applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    _leadMs: number,
  ): Live2DAnticipationOutcome | null {
    if (this.turnBus?.isStale(turnId) || this.adapter.isStaleTurn(turnId)) return null;
    this.adapter.syncTurn(turnId);
    if (segmentId === 0) this.target.triggerGesture("earTwitch");
    return { accepted: true, foleyCue: segmentId === 0 ? "breath_inhale" : null };
  }

  public onSegmentStart(
    turnId: number,
    segmentId: number,
    _timing: Live2DSegmentTiming = {},
  ): Live2DCueOutcome | null {
    if (this.turnBus?.isStale(turnId) || this.adapter.isStaleTurn(turnId)) {
      return { accepted: false, reason: "stale_turn", clientGuardFlags: ["stale_turn_dropped"] };
    }
    const queued = this.adapter.startSegment(turnId, segmentId);
    if (queued) this.executeCueNow(queued.cue, queued.context);
    return { accepted: true, clientGuardFlags: [] };
  }

  public onSegmentTimingUpdate(_turnId: number, _segmentId: number, _actualDurationMs: number): void {}

  public onSegmentEnd(turnId: number, segmentId: number): Live2DAlignmentSnapshot | null {
    return this.adapter.endSegment(turnId, segmentId);
  }

  public setWaitingForTts(waiting: boolean): void {
    this.adapter.setWaitingForTts(waiting);
    if (waiting) {
      this.target.setParamOverride("angleX", 6);
      this.target.setParamOverride("eyeBallX", 0.25);
      this.target.triggerGesture("nod");
    } else {
      this.clearGazeOverrides();
    }
  }

  public applySomaticPriming(priming: PreVerbalSomaticPriming): void {
    const cue = somaticPrimingToPerformanceCue(priming);
    this.executeCueNow(cue, { source: "filler", priority: 1 });
  }

  public applySomaticBias(bias: SomaticBiasProfile | null): void {
    this.somaticBias = clampSomaticBiasProfile(bias ?? {});
    this.target.setSomaticBias?.(this.somaticBias);
    this.onSomaticBias?.(this.somaticBias);
  }

  public triggerPokeReaction(zone: "head" | "body"): void {
    if (zone === "head") {
      this.target.setExpression("shy");
      this.target.setExpressionWeights?.(
        { blush: 0.92, happy: 0.32, relaxed: 0.25 },
        { fallbackPreset: "shy", earMode: "flick" },
      );
      this.target.triggerGesture("earTwitch");
      this.target.triggerGesture("nod");
      this.target.triggerGust?.(0.95, -0.45);
    } else {
      this.target.setExpression("surprised");
      this.target.setExpressionWeights?.(
        { surprised: 0.82, blush: 0.52 },
        { fallbackPreset: "surprised", earMode: "perk" },
      );
      this.target.triggerGesture("earTwitch");
      this.target.triggerGesture("tailSwish");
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
    if (typeof this.momentBurstTimer === "object" && this.momentBurstTimer !== null && "unref" in this.momentBurstTimer) {
      (this.momentBurstTimer as { unref?: () => void }).unref?.();
    }
  }

  public isMomentLipSyncBurstActive(): boolean {
    return this.momentBurstTimer !== null;
  }

  public clearMomentLipSyncBurst(): void {
    if (this.momentBurstTimer !== null) {
      clearInterval(this.momentBurstTimer);
      this.momentBurstTimer = null;
    }
  }

  private clearGazeOverrides(): void {
    this.adapter.clearGazeTimer();
    this.target.setParamOverride("angleX", undefined);
    this.target.setParamOverride("eyeBallX", undefined);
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

  public getLastPerformanceCue(): PerformanceCue | null { return this.lastCue; }
  public getLastContext(): Live2DBodyCueContext | null { return this.lastContext; }
  public getSomaticBias(): SomaticBiasProfile { return this.somaticBias; }
}

export function createLive2DBodyRealizer(options: Live2DBodyRealizerOptions): Live2DBodyRealizer {
  return new Live2DBodyRealizer(options);
}
