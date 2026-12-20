import { z } from 'zod';
import {
  AvatarGestureSchema,
  type AvatarCommand,
  type AvatarGesture,
} from './avatar.js';
import {
  CoSpeechBeatModeSchema,
  EarDirectiveTokenSchema,
  PerformanceAudioTrackSchema,
  PerformanceSegmentTimingSchema,
  SegmentFitPolicySchema,
} from './choreography.js';
import {
  PreVerbalSomaticPrimingSchema,
  SomaticBiasProfileSchema,
  type PreVerbalSomaticPriming,
} from './memory-v2.js';
import {
  VoiceBodyOutfitSchema,
  type VoiceBodyOutfit,
  type VoiceDirectivePayload,
} from './voice.js';

// =============================================================================
// Unified SAIBA PerformanceScore IR (M4.3)
// =============================================================================
//
// One shared, provider-agnostic performance description converging:
//  1. Voice `<seg/>` / `<act/>` directives (VoiceDirectivePayload + structured channels)
//  2. IM Stage B minimal `performanceCue` (mood / gaze / gesture / foley / fit)
//  3. Proactive call entry cues (AvatarCommand snapshot)
//  4. Pre-verbal `somaticPriming` + `somaticBias`
//
// All legacy protocol types stay unchanged; these schemas are additive and
// converted through pure helper functions. Zero network/FS dependencies.

export const PERFORMANCE_CUE_SOURCES = [
  'voice_seg',
  'im_stage_b',
  'proactive_call',
  'somatic_priming',
] as const;
export const PerformanceCueSourceSchema = z.enum(PERFORMANCE_CUE_SOURCES);
export type PerformanceCueSource = z.infer<typeof PerformanceCueSourceSchema>;

export const PERFORMANCE_FOLEY_CATEGORIES = [
  'breath_inhale',
  'breath_exhale',
  'sigh_warm',
  'sigh_pout',
  'backchannel_uhhuh',
  'backchannel_curious',
  'backchannel_empathy',
  'thinking_hum',
  'work_mutter',
  'aha_found',
  'emotion_giggle',
  'emotion_gasp',
  'emotion_shy',
  'emotion_pout',
  'interrupted_oh',
  'off_duty_yawn',
  'off_duty_whisper',
] as const;
export type PerformanceFoleyCategory = (typeof PERFORMANCE_FOLEY_CATEGORIES)[number];

export const PERFORMANCE_GAZE_TOKENS = ['camera', 'point', 'wander', 'avoid'] as const;
export type PerformanceGazeToken = (typeof PERFORMANCE_GAZE_TOKENS)[number];

const PERFORMANCE_FOLEY_SET = new Set<string>(PERFORMANCE_FOLEY_CATEGORIES);
const PERFORMANCE_GAZE_SET = new Set<string>(PERFORMANCE_GAZE_TOKENS);
const PERFORMANCE_EYE_VFX_SET = new Set<string>(['star_eyes', 'dark_eyes', 'spiral_eyes']);
const PERFORMANCE_HEAD_VFX_SET = new Set<string>(['vfx_anger', 'vfx_question', 'vfx_bulb']);
const PERFORMANCE_EAR_SET = new Set<string>(EarDirectiveTokenSchema.options);
const PERFORMANCE_BEAT_SET = new Set<string>(CoSpeechBeatModeSchema.options);
const PERFORMANCE_FIT_SET = new Set<string>(SegmentFitPolicySchema.options);
const PERFORMANCE_GESTURE_SET = new Set<string>(AvatarGestureSchema.options);

const PERFORMANCE_MOOD_SYNONYMS: Readonly<Record<string, string>> = {
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  shy: 'blush',
  embarrassed: 'blush',
  mad: 'angry',
  annoyed: 'angry',
  furious: 'angry',
  tsundere: 'pout',
  sulky: 'pout',
  grumpy: 'pout',
  calm: 'relaxed',
  chill: 'relaxed',
  cozy: 'relaxed',
  confused: 'surprised',
  curious: 'surprised',
  shocked: 'surprised',
  amazed: 'surprised',
  down: 'sad',
  upset: 'sad',
  smug: 'smirk',
  confident: 'smirk',
  teasing: 'smirk',
};

const PERFORMANCE_HEAD_VFX_SYNONYMS: Readonly<Record<string, string>> = {
  anger: 'vfx_anger',
  angry: 'vfx_anger',
  cross: 'vfx_anger',
  question: 'vfx_question',
  confused: 'vfx_question',
  bulb: 'vfx_bulb',
  idea: 'vfx_bulb',
  eureka: 'vfx_bulb',
};

const PERFORMANCE_EYE_SYNONYMS: Readonly<Record<string, string>> = {
  star: 'star_eyes',
  stars: 'star_eyes',
  dark: 'dark_eyes',
  yandere: 'dark_eyes',
  spiral: 'spiral_eyes',
  dizzy: 'spiral_eyes',
  dilate: 'EyeDilate',
  dilated: 'EyeDilate',
  shrink: 'EyeShrink',
  shrunk: 'EyeShrink',
  squint: 'EyeSquint',
  eyesquint: 'EyeSquint',
  cross: 'EyeCross',
  eyecross: 'EyeCross',
  crossed: 'EyeCross',
};

const PERFORMANCE_EAR_SYNONYMS: Readonly<Record<string, string>> = {
  flick: 'happy_flick',
  happy: 'happy_flick',
  focus: 'task_focus',
  quiver: 'airplane',
  flat: 'airplane',
  pout: 'airplane',
  anger: 'airplane',
  angry: 'airplane',
  sad: 'droop',
  dark: 'droop',
  alert: 'perk',
  surprise: 'perk',
  surprised: 'perk',
  shy: 'flutter',
  tearful: 'flutter',
  idle: 'neutral',
};

const PERFORMANCE_BEAT_SYNONYMS: Readonly<Record<string, string>> = {
  off: 'off',
  false: 'off',
  none: 'off',
  '0': 'off',
  no: 'off',
  subtle: 'subtle',
  low: 'subtle',
  light: 'subtle',
  auto: 'auto',
  true: 'auto',
  on: 'auto',
  '1': 'auto',
  yes: 'auto',
  emphatic: 'emphatic',
  high: 'emphatic',
  strong: 'emphatic',
};

const SOMATIC_FOLEY_ALIASES: Readonly<Record<string, string>> = {
  soft_tsk: 'sigh_pout',
  light_chuckle: 'emotion_giggle',
  gentle_sigh: 'sigh_warm',
};

const DEFAULT_PRESET_MOODS: readonly string[] = [
  'neutral',
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
];

const DEFAULT_MOTION_SLOTS: readonly string[] = [
  'idle',
  'walk',
  'sit_idle',
  'wave',
  'stretch',
  'hands_on_hips',
  'trip_recover',
  'peek',
  'thinking_chin',
  'typing_desk',
  'adjust_glasses',
  'shy_fidget',
  'cheer_jump',
  'sleepy_nod',
  'head_pat_happy',
  'cheek_poke_shy',
  'eureka_point',
  'cat_ear_pose',
  'look_away_shy',
  'arms_cross_pout',
  'facepalm_sigh',
  'lean_forward_curious',
  'nod_fast_twice',
  'shoulder_shrug',
  'cover_mouth_laugh',
  'rub_eye_sleepy',
  'head_tilt_confused',
  'small_fist_pump',
  'wave_dismissive',
  'hand_on_chest',
  'idle_relaxed_shift',
  'sit_chin_rest',
  'hair_tuck_shy',
  'stretch_desk',
  'drink_sip',
  'sigh_relax',
  'listen_head_tilt',
  'read_note_nod',
  'tilt_head_curious',
];

const DEFAULT_CHOREOGRAPHIES: readonly string[] = [
  'tsundere_retort',
  'eureka_flash',
  'blank_out',
  'flustered_intern',
  'off_duty_ritual',
];

function isEyeChannelKey(key: string): boolean {
  return PERFORMANCE_EYE_VFX_SET.has(key) || /^Eye[A-Z]/.test(key);
}

/**
 * Minimal shared IM Stage B performance cue. Intentionally tiny so the Stage B
 * prompt stays cache-friendly; it is structurally a subset of PerformanceCue.
 */
export const StageBPerformanceCueSchema = z.object({
  mood: z.string().min(1).max(40).optional(),
  eye: z.string().min(1).max(40).optional(),
  vfx: z.string().min(1).max(40).optional(),
  motion: z.string().min(1).max(40).optional(),
  gaze: z.string().min(1).max(24).optional(),
  gesture: AvatarGestureSchema.optional(),
  foleyCategory: z.string().min(1).max(40).optional(),
  fitPolicy: SegmentFitPolicySchema.optional(),
  blush: z.boolean().optional(),
  ear: EarDirectiveTokenSchema.optional(),
  anticipationMs: z.number().int().min(0).max(300).optional(),
});
export type StageBPerformanceCue = z.infer<typeof StageBPerformanceCueSchema>;

/**
 * Unified performance cue covering voice segments, IM Stage B output, proactive
 * calls and somatic priming. Every non-timing field is optional so old callers
 * can ignore it entirely (backward compatible).
 */
export const PerformanceCueSchema = z.object({
  cueId: z.string().min(1).optional(),
  source: PerformanceCueSourceSchema,
  turnId: z.number().int().nonnegative().optional(),
  segmentId: z.number().int().nonnegative().optional(),
  priority: z.union([z.literal(1), z.literal(2)]).optional(),
  /** Performance-relative offset in milliseconds (text/audio/action sync). */
  atMs: z.number().int().nonnegative().optional(),
  mood: z.string().min(1).optional(),
  vfx: z.string().min(1).optional(),
  eye: z.string().min(1).optional(),
  motion: z.string().min(1).optional(),
  combo: z.string().min(1).optional(),
  outfit: VoiceBodyOutfitSchema.optional(),
  gaze: z.string().min(1).optional(),
  gesture: AvatarGestureSchema.optional(),
  blush: z.boolean().optional(),
  quietListen: z.boolean().optional(),
  foleyCategory: z.string().min(1).optional(),
  fitPolicy: SegmentFitPolicySchema.optional(),
  anticipationMs: z.number().int().min(0).max(300).optional(),
  pauseMs: z.number().int().min(0).max(1_200).optional(),
  voiceEmotion: z.string().min(1).optional(),
  speechSpeed: z.number().min(0.5).max(2).optional(),
  upper: z.string().min(1).optional(),
  leftArm: z.string().min(1).optional(),
  rightArm: z.string().min(1).optional(),
  lower: z.string().min(1).optional(),
  ear: EarDirectiveTokenSchema.optional(),
  beat: CoSpeechBeatModeSchema.optional(),
});
export type PerformanceCue = z.infer<typeof PerformanceCueSchema>;

/**
 * Full score for one reply/turn: ordered cues + optional acoustic timeline +
 * somatic priming/bias context. Backward compatible with `PerformanceAudioTrack`
 * and `PerformanceSegmentTiming` already shipped in choreography.ts.
 */
export const PerformanceScoreSchema = z.object({
  scoreId: z.string().min(1).optional(),
  source: PerformanceCueSourceSchema.optional(),
  cues: z.array(PerformanceCueSchema).max(64),
  segmentTimings: z.array(PerformanceSegmentTimingSchema).optional(),
  audio: PerformanceAudioTrackSchema.optional(),
  somaticPriming: PreVerbalSomaticPrimingSchema.optional(),
  somaticBias: SomaticBiasProfileSchema.optional(),
});
export type PerformanceScore = z.infer<typeof PerformanceScoreSchema>;

export interface PerformanceCueMeta {
  readonly cueId?: string;
  readonly source?: PerformanceCueSource;
  readonly turnId?: number;
  readonly segmentId?: number;
  readonly priority?: 1 | 2;
  readonly atMs?: number;
}

/** Converts a guarded voice `<seg/>`/`<act/>` directive into a PerformanceCue. */
export function voiceDirectiveToPerformanceCue(
  directive: VoiceDirectivePayload,
  meta: PerformanceCueMeta = {},
): PerformanceCue {
  const cue: Record<string, unknown> = {
    source: meta.source ?? 'voice_seg',
  };
  if (meta.cueId !== undefined) cue.cueId = meta.cueId;
  if (meta.turnId !== undefined) cue.turnId = meta.turnId;
  if (meta.segmentId !== undefined) cue.segmentId = meta.segmentId;
  if (meta.priority !== undefined) cue.priority = meta.priority;
  if (meta.atMs !== undefined) cue.atMs = meta.atMs;

  const src = directive as VoiceDirectivePayload & Record<string, unknown>;
  const keys = [
    'mood',
    'vfx',
    'eye',
    'motion',
    'combo',
    'outfit',
    'gaze',
    'blush',
    'quietListen',
    'foleyCategory',
    'fitPolicy',
    'anticipationMs',
    'upper',
    'leftArm',
    'rightArm',
    'lower',
    'ear',
    'beat',
  ] as const;
  for (const key of keys) {
    if (src[key] !== undefined) cue[key] = src[key];
  }
  return PerformanceCueSchema.parse(cue);
}

/** Extracts the legacy VoiceDirectivePayload fields from a PerformanceCue. */
export function performanceCueToVoiceDirective(cue: PerformanceCue): VoiceDirectivePayload {
  const directive: Record<string, unknown> = {};
  if (cue.mood !== undefined) directive.mood = cue.mood;
  if (cue.vfx !== undefined) directive.vfx = cue.vfx;
  if (cue.eye !== undefined) directive.eye = cue.eye;
  if (cue.motion !== undefined) directive.motion = cue.motion;
  if (cue.combo !== undefined) directive.combo = cue.combo;
  if (cue.outfit !== undefined) directive.outfit = cue.outfit;
  if (cue.gaze !== undefined) directive.gaze = cue.gaze;
  if (cue.blush !== undefined) directive.blush = cue.blush;
  if (cue.quietListen !== undefined) directive.quietListen = cue.quietListen;
  if (cue.foleyCategory !== undefined) directive.foleyCategory = cue.foleyCategory;
  if (cue.fitPolicy !== undefined) directive.fitPolicy = cue.fitPolicy;
  if (cue.anticipationMs !== undefined) directive.anticipationMs = cue.anticipationMs;
  if (cue.upper !== undefined) directive.upper = cue.upper;
  if (cue.leftArm !== undefined) directive.leftArm = cue.leftArm;
  if (cue.rightArm !== undefined) directive.rightArm = cue.rightArm;
  if (cue.lower !== undefined) directive.lower = cue.lower;
  if (cue.ear !== undefined) directive.ear = cue.ear;
  if (cue.beat !== undefined) directive.beat = cue.beat;
  return directive;
}

/** Wraps an IM Stage B minimal cue into the unified IR (source = im_stage_b). */
export function stageBPerformanceCueToPerformanceCue(
  raw: StageBPerformanceCue | Record<string, unknown>,
  meta: PerformanceCueMeta = {},
): PerformanceCue {
  const parsed = StageBPerformanceCueSchema.parse(raw);
  const cue: Record<string, unknown> = {
    source: meta.source ?? 'im_stage_b',
  };
  if (meta.cueId !== undefined) cue.cueId = meta.cueId;
  if (meta.turnId !== undefined) cue.turnId = meta.turnId;
  if (meta.segmentId !== undefined) cue.segmentId = meta.segmentId;
  if (meta.priority !== undefined) cue.priority = meta.priority;
  if (meta.atMs !== undefined) cue.atMs = meta.atMs;
  if (parsed.mood !== undefined) cue.mood = parsed.mood;
  if (parsed.eye !== undefined) cue.eye = parsed.eye;
  if (parsed.vfx !== undefined) cue.vfx = parsed.vfx;
  if (parsed.motion !== undefined) cue.motion = parsed.motion;
  if (parsed.gaze !== undefined) cue.gaze = parsed.gaze;
  if (parsed.gesture !== undefined) cue.gesture = parsed.gesture;
  if (parsed.foleyCategory !== undefined) cue.foleyCategory = parsed.foleyCategory;
  if (parsed.fitPolicy !== undefined) cue.fitPolicy = parsed.fitPolicy;
  if (parsed.blush !== undefined) cue.blush = parsed.blush;
  if (parsed.ear !== undefined) cue.ear = parsed.ear;
  if (parsed.anticipationMs !== undefined) cue.anticipationMs = parsed.anticipationMs;
  return PerformanceCueSchema.parse(cue);
}

const SOMATIC_EXPRESSION_MOODS = new Set([
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
  'pout',
  'smirk',
  'blush',
  'neutral',
  'pout_blush',
  'happy_bright',
  'gentle_curious',
  'neutral_warm',
]);

/** Converts `PreVerbalSomaticPriming` into a zero-time PerformanceCue. */
export function somaticPrimingToPerformanceCue(priming: PreVerbalSomaticPriming): PerformanceCue {
  const cue: Record<string, unknown> = { source: 'somatic_priming' };
  switch (priming.openingPostureHint) {
    case 'pout_avoid':
      cue.mood = 'pout';
      cue.gaze = 'avoid';
      cue.ear = 'airplane';
      break;
    case 'warm_lean':
      cue.mood = 'happy';
      cue.gaze = 'camera';
      cue.ear = 'happy_flick';
      break;
    case 'attentive':
      cue.mood = 'neutral';
      cue.gaze = 'camera';
      cue.ear = 'perk';
      break;
    case 'relaxed':
    default:
      cue.mood = 'relaxed';
      cue.gaze = 'camera';
      cue.ear = 'neutral';
      break;
  }
  const exprHint = priming.openingExpressionHint.trim().toLowerCase();
  if (SOMATIC_EXPRESSION_MOODS.has(exprHint)) {
    cue.mood = exprHint;
    if (exprHint === 'pout_blush' || exprHint === 'blush') {
      cue.blush = true;
    }
  }
  const foleyHint = priming.foleyCueHint?.trim();
  if (foleyHint) {
    const canonical = SOMATIC_FOLEY_ALIASES[foleyHint] ?? foleyHint;
    if (PERFORMANCE_FOLEY_SET.has(canonical)) {
      cue.foleyCategory = canonical;
    }
  }
  return PerformanceCueSchema.parse(cue);
}

const AVATAR_EXPRESSION_MOOD_ORDER: readonly {
  readonly key: 'happy' | 'angry' | 'sad' | 'relaxed' | 'surprised' | 'neutral';
  readonly mood: string;
}[] = [
  { key: 'surprised', mood: 'surprised' },
  { key: 'angry', mood: 'angry' },
  { key: 'sad', mood: 'sad' },
  { key: 'happy', mood: 'happy' },
  { key: 'relaxed', mood: 'relaxed' },
];

/** Converts a proactive-call / snapshot `AvatarCommand` into a PerformanceCue. */
export function avatarCommandToPerformanceCue(
  command: AvatarCommand,
  meta: PerformanceCueMeta = {},
): PerformanceCue {
  const cue: Record<string, unknown> = {
    source: meta.source ?? 'proactive_call',
  };
  if (meta.cueId !== undefined) cue.cueId = meta.cueId;
  if (meta.turnId !== undefined) cue.turnId = meta.turnId;
  if (meta.segmentId !== undefined) cue.segmentId = meta.segmentId;
  if (meta.priority !== undefined) cue.priority = meta.priority;
  if (meta.atMs !== undefined) cue.atMs = meta.atMs;

  let bestKey: string | null = null;
  let bestWeight = 0.1;
  for (const entry of AVATAR_EXPRESSION_MOOD_ORDER) {
    const weight = command.expressions[entry.key];
    if (Number.isFinite(weight) && weight > bestWeight) {
      bestWeight = weight;
      bestKey = entry.mood;
    }
  }
  if ((command.expressions.pout ?? 0) > bestWeight) {
    bestWeight = command.expressions.pout ?? 0;
    bestKey = 'pout';
  }
  if ((command.expressions.smirk ?? 0) > bestWeight) {
    bestWeight = command.expressions.smirk ?? 0;
    bestKey = 'smirk';
  }
  if (bestKey) cue.mood = bestKey;
  if ((command.expressions.blush ?? 0) > 0.15) cue.blush = true;
  cue.gaze = command.gazeTarget.mode;
  cue.gesture = command.gesture;
  return PerformanceCueSchema.parse(cue);
}

export interface PerformanceSegmentSource {
  readonly directive: VoiceDirectivePayload;
  readonly segmentId?: number;
  readonly spokenText?: string;
  readonly timing?: {
    readonly estStartMs?: number;
    readonly estDurationMs?: number;
    readonly actualStartMs?: number;
    readonly actualDurationMs?: number;
  };
}

/**
 * Builds a full PerformanceScore from parsed voice `<seg/>` segments (used by
 * replay/eval and future client/server callers).
 */
export function buildVoicePerformanceScore(
  segments: readonly PerformanceSegmentSource[],
  options: {
    readonly scoreId?: string;
    readonly source?: PerformanceCueSource;
    readonly somaticPriming?: PreVerbalSomaticPriming;
    readonly somaticBias?: PerformanceScore['somaticBias'];
    readonly voiceEmotion?: string;
    readonly speechSpeed?: number;
    readonly prePauseMs?: number;
    readonly foleyCue?: string;
    readonly spokenText?: string;
  } = {},
): PerformanceScore {
  const cues: PerformanceCue[] = [];
  const segmentTimings: PerformanceScore['segmentTimings'] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const segId = seg.segmentId ?? i;
    cues.push(
      voiceDirectiveToPerformanceCue(seg.directive, {
        cueId: `${options.scoreId ?? 'score'}:seg:${segId}`,
        source: 'voice_seg',
        segmentId: segId,
      }),
    );
    if (seg.timing) {
      segmentTimings.push({
        segmentId: segId,
        startByte: 0,
        estStartMs: Math.max(0, Math.round(seg.timing.estStartMs ?? 0)),
        estDurationMs: Math.max(0, Math.round(seg.timing.estDurationMs ?? 0)),
        ...(seg.timing.actualStartMs !== undefined
          ? { actualStartMs: Math.max(0, Math.round(seg.timing.actualStartMs)) }
          : {}),
        ...(seg.timing.actualDurationMs !== undefined
          ? { actualDurationMs: Math.max(0, Math.round(seg.timing.actualDurationMs)) }
          : {}),
      });
    }
  }
  const score: Record<string, unknown> = { cues };
  if (options.scoreId !== undefined) score.scoreId = options.scoreId;
  if (options.source !== undefined) score.source = options.source;
  if (segmentTimings.length > 0) score.segmentTimings = segmentTimings;
  const audio: Record<string, unknown> = {
    spokenText: options.spokenText ?? '',
  };
  if (options.voiceEmotion !== undefined) audio.voiceEmotion = options.voiceEmotion;
  if (options.speechSpeed !== undefined) audio.speechSpeed = options.speechSpeed;
  if (options.prePauseMs !== undefined) audio.prePauseMs = options.prePauseMs;
  if (options.foleyCue !== undefined) audio.foleyCue = options.foleyCue;
  if (
    options.voiceEmotion !== undefined ||
    options.speechSpeed !== undefined ||
    options.prePauseMs !== undefined ||
    options.foleyCue !== undefined
  ) {
    score.audio = audio;
  }
  if (options.somaticPriming !== undefined) score.somaticPriming = options.somaticPriming;
  if (options.somaticBias !== undefined) score.somaticBias = options.somaticBias;
  return PerformanceScoreSchema.parse(score);
}

// =============================================================================
// Shared semantic guard (VoiceActionGuard parity for IM Stage B / client path)
// =============================================================================

export interface PerformanceGuardCapabilities {
  readonly expressions?: {
    readonly presets?: readonly string[];
    readonly custom?: Readonly<Record<string, { readonly mutuallyExclusiveWith?: readonly string[] }>>;
  };
  readonly animations?: { readonly slots?: Readonly<Record<string, unknown>> };
  readonly choreographies?: Readonly<Record<string, unknown>>;
}

export interface GuardPerformanceCueOptions {
  readonly capabilities?: PerformanceGuardCapabilities;
  readonly source?: PerformanceCueSource;
}

export interface GuardPerformanceCueResult {
  readonly cue: PerformanceCue | null;
  readonly guardFlags: readonly string[];
}

function readTrimmedString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function buildLookup(options: {
  readonly capabilities?: PerformanceGuardCapabilities;
}): {
  readonly moods: ReadonlySet<string>;
  readonly moodByLower: ReadonlyMap<string, string>;
  readonly eyes: ReadonlySet<string>;
  readonly eyeByLower: ReadonlyMap<string, string>;
  readonly headVfx: ReadonlySet<string>;
  readonly headVfxByLower: ReadonlyMap<string, string>;
  readonly motions: ReadonlySet<string>;
  readonly combos: ReadonlySet<string>;
} {
  const custom = options.capabilities?.expressions?.custom;
  const customKeys = custom ? Object.keys(custom) : [];
  const eyes = new Set<string>();
  const headVfx = new Set<string>();
  const eyeByLower = new Map<string, string>();
  const headVfxByLower = new Map<string, string>();
  const moodByLower = new Map<string, string>();
  const moods = new Set<string>();

  if (custom) {
    for (const key of customKeys) {
      if (isEyeChannelKey(key)) {
        eyes.add(key);
        eyeByLower.set(key.toLowerCase(), key);
      } else if (PERFORMANCE_HEAD_VFX_SET.has(key)) {
        headVfx.add(key);
        headVfxByLower.set(key.toLowerCase(), key);
      }
    }
  } else {
    for (const key of [
      ...PERFORMANCE_EYE_VFX_SET,
      'EyeDilate',
      'EyeShrink',
      'EyeSquint',
      'EyeCross',
    ]) {
      eyes.add(key);
      eyeByLower.set(key.toLowerCase(), key);
    }
    for (const key of PERFORMANCE_HEAD_VFX_SET) {
      headVfx.add(key);
      headVfxByLower.set(key.toLowerCase(), key);
    }
  }
  for (const [syn, canonical] of Object.entries(PERFORMANCE_EYE_SYNONYMS)) {
    const actual = eyeByLower.get(canonical.toLowerCase());
    if (actual) eyeByLower.set(syn.toLowerCase(), actual);
  }
  for (const [syn, canonical] of Object.entries(PERFORMANCE_HEAD_VFX_SYNONYMS)) {
    const actual = headVfxByLower.get(canonical.toLowerCase());
    if (actual) headVfxByLower.set(syn.toLowerCase(), actual);
  }

  const presets = options.capabilities?.expressions?.presets ?? DEFAULT_PRESET_MOODS;
  for (const preset of presets) {
    if (['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight'].includes(preset)) continue;
    moods.add(preset);
    moodByLower.set(preset.toLowerCase(), preset);
  }
  for (const key of customKeys) {
    if (eyes.has(key) || headVfx.has(key)) continue;
    moods.add(key);
    moodByLower.set(key.toLowerCase(), key);
  }
  if (!options.capabilities) {
    for (const mood of ['blush', 'pout', 'smirk', 'CatSmile', 'WinkTongue', 'TongueOut']) {
      moods.add(mood);
      moodByLower.set(mood.toLowerCase(), mood);
    }
  }

  const slots = options.capabilities?.animations?.slots;
  const motions = slots
    ? new Set(Object.keys(slots))
    : new Set(DEFAULT_MOTION_SLOTS);
  const choreographies = options.capabilities?.choreographies;
  const combos = choreographies
    ? new Set(Object.keys(choreographies))
    : new Set(DEFAULT_CHOREOGRAPHIES);
  return { moods, moodByLower, eyes, eyeByLower, headVfx, headVfxByLower, motions, combos };
}

function resolveMoodToken(raw: string | undefined, lookup: ReturnType<typeof buildLookup>): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  const canonical = lookup.moodByLower.get(lower);
  if (canonical) return canonical;
  const mapped = PERFORMANCE_MOOD_SYNONYMS[lower];
  if (!mapped) return undefined;
  return lookup.moodByLower.get(mapped.toLowerCase()) ?? (lookup.moods.has(mapped) ? mapped : undefined);
}

function resolveEyeToken(raw: string | undefined, lookup: ReturnType<typeof buildLookup>): string | undefined {
  if (!raw) return undefined;
  for (const token of raw.split(/[,\s|]+/).filter(Boolean)) {
    const direct = lookup.eyeByLower.get(token.toLowerCase());
    if (direct) return direct;
  }
  return undefined;
}

function resolveHeadVfxToken(raw: string | undefined, lookup: ReturnType<typeof buildLookup>): string | undefined {
  if (!raw) return undefined;
  for (const token of raw.split(/[,\s|]+/).filter(Boolean)) {
    const direct = lookup.headVfxByLower.get(token.toLowerCase());
    if (direct) return direct;
  }
  return undefined;
}

function resolveEarToken(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (PERFORMANCE_EAR_SET.has(lower)) return lower;
  const mapped = PERFORMANCE_EAR_SYNONYMS[lower];
  return mapped && PERFORMANCE_EAR_SET.has(mapped) ? mapped : undefined;
}

function resolveBeatToken(raw: unknown): string | undefined {
  if (typeof raw === 'boolean') return raw ? 'auto' : 'off';
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (PERFORMANCE_BEAT_SET.has(lower)) return lower;
  const mapped = PERFORMANCE_BEAT_SYNONYMS[lower];
  return mapped && PERFORMANCE_BEAT_SET.has(mapped) ? mapped : undefined;
}

/**
 * Pure semantic guard mirroring `VoiceActionGuard` whitelist/normalization rules
 * for IM Stage B `performanceCue` and client-side pre-orchestration validation.
 * Accepts legacy alias keys (`foley` -> foleyCategory, `fit` -> fitPolicy).
 */
export function guardPerformanceCue(
  raw: unknown,
  options: GuardPerformanceCueOptions = {},
): GuardPerformanceCueResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { cue: null, guardFlags: ['invalid_performance_cue'] };
  }
  const record = raw as Record<string, unknown>;
  const lookup = buildLookup(options);
  const flags: string[] = [];
  const pushFlag = (flag: string) => {
    if (!flags.includes(flag)) flags.push(flag);
  };

  const out: Record<string, unknown> = {
    source: options.source ?? (typeof record.source === 'string' ? record.source : 'im_stage_b'),
  };
  if (out.source !== 'voice_seg' && out.source !== 'im_stage_b' && out.source !== 'proactive_call' && out.source !== 'somatic_priming') {
    out.source = options.source ?? 'im_stage_b';
  }
  if (typeof record.cueId === 'string' && record.cueId.trim()) out.cueId = record.cueId.trim().slice(0, 80);
  if (typeof record.turnId === 'number' && Number.isInteger(record.turnId) && record.turnId >= 0) out.turnId = record.turnId;
  if (typeof record.segmentId === 'number' && Number.isInteger(record.segmentId) && record.segmentId >= 0) {
    out.segmentId = record.segmentId;
  }
  if (record.priority === 1 || record.priority === 2) out.priority = record.priority;
  if (typeof record.atMs === 'number' && Number.isFinite(record.atMs) && record.atMs >= 0) {
    out.atMs = Math.round(record.atMs);
  }

  const rawMood = readTrimmedString(record, ['mood']);
  const rawEye = readTrimmedString(record, ['eye']);
  const rawVfx = readTrimmedString(record, ['vfx']);
  const eyeFromMood = resolveEyeToken(rawMood, lookup);
  const eye =
    resolveEyeToken(rawEye, lookup) ??
    resolveEyeToken(rawVfx, lookup) ??
    eyeFromMood;
  if (rawEye && !resolveEyeToken(rawEye, lookup)) pushFlag('unknown_eye_dropped');
  const headVfx = resolveHeadVfxToken(rawVfx, lookup);
  if (rawVfx && !headVfx && !resolveEyeToken(rawVfx, lookup)) pushFlag('unknown_vfx_dropped');

  let mood = resolveMoodToken(rawMood, lookup);
  if (mood === undefined && eye && eyeFromMood && eyeFromMood === eye) {
    mood = eye;
  }
  if (rawMood && mood === undefined && !eye) pushFlag('unknown_mood_dropped');
  if (mood !== undefined) out.mood = mood;
  if (headVfx) out.vfx = headVfx;
  if (eye) out.eye = eye;

  const rawMotion = readTrimmedString(record, ['motion']);
  if (rawMotion) {
    if (lookup.motions.has(rawMotion)) out.motion = rawMotion;
    else pushFlag('unknown_motion_dropped');
  }
  const rawCombo = readTrimmedString(record, ['combo']);
  if (rawCombo) {
    if (lookup.combos.has(rawCombo)) out.combo = rawCombo;
    else pushFlag('unknown_combo_dropped');
  }
  const rawOutfit = readTrimmedString(record, ['outfit']);
  if (rawOutfit === 'work' || rawOutfit === 'off_duty') {
    out.outfit = rawOutfit as VoiceBodyOutfit;
  } else if (rawOutfit) {
    pushFlag('unknown_outfit_dropped');
  }

  const rawGaze = readTrimmedString(record, ['gaze']);
  if (rawGaze) {
    const lower = rawGaze.toLowerCase();
    if (PERFORMANCE_GAZE_SET.has(lower)) out.gaze = lower;
    else pushFlag('unknown_gaze_dropped');
  }
  if (record.blush === true || record.blush === 'true') out.blush = true;
  if (record.quietListen === true || record.quietListen === 'true') out.quietListen = true;

  const rawGesture = readTrimmedString(record, ['gesture']);
  if (rawGesture) {
    const lower = rawGesture.toLowerCase();
    if (PERFORMANCE_GESTURE_SET.has(lower)) out.gesture = lower as AvatarGesture;
    else pushFlag('unknown_gesture_dropped');
  }

  for (const channel of ['upper', 'leftArm', 'rightArm', 'lower'] as const) {
    const rawChannel = readTrimmedString(record, [
      channel,
      channel === 'leftArm' ? 'left_arm' : channel === 'rightArm' ? 'right_arm' : channel,
    ]);
    if (!rawChannel) continue;
    if (lookup.motions.has(rawChannel)) {
      out[channel] = rawChannel;
    } else {
      pushFlag(`unknown_${channel.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}_dropped`);
    }
  }

  const rawEar = readTrimmedString(record, ['ear']);
  if (rawEar) {
    const ear = resolveEarToken(rawEar);
    if (ear) out.ear = ear;
    else pushFlag('unknown_ear_dropped');
  }
  const rawBeat = record.beat;
  if (rawBeat !== undefined && rawBeat !== null && rawBeat !== '') {
    const beat = resolveBeatToken(rawBeat);
    if (beat) out.beat = beat;
    else pushFlag('unknown_beat_dropped');
  }

  const rawFoley = readTrimmedString(record, ['foleyCategory', 'foley_category', 'foley']);
  if (rawFoley) {
    const lower = rawFoley.toLowerCase();
    if (PERFORMANCE_FOLEY_SET.has(lower)) out.foleyCategory = lower;
    else pushFlag('unknown_foley_dropped');
  }
  const rawFit = readTrimmedString(record, ['fitPolicy', 'fit_policy', 'fit']);
  if (rawFit) {
    if (PERFORMANCE_FIT_SET.has(rawFit)) out.fitPolicy = rawFit;
    else pushFlag('unknown_fit_dropped');
  }
  const rawAnticipation = record.anticipationMs ?? record.anticipation;
  if (typeof rawAnticipation === 'number' && Number.isFinite(rawAnticipation) && rawAnticipation >= 0) {
    out.anticipationMs = Math.min(300, Math.round(rawAnticipation));
  } else if (typeof rawAnticipation === 'string' && rawAnticipation.trim() !== '') {
    const parsed = Number.parseInt(rawAnticipation, 10);
    if (Number.isFinite(parsed) && parsed >= 0) out.anticipationMs = Math.min(300, parsed);
  }
  const rawPause = record.pauseMs ?? record.pause;
  if (typeof rawPause === 'number' && Number.isFinite(rawPause) && rawPause >= 0) {
    out.pauseMs = Math.min(1_200, Math.round(rawPause));
  }
  const rawVoiceEmotion = readTrimmedString(record, ['voiceEmotion', 'voice']);
  if (rawVoiceEmotion) out.voiceEmotion = rawVoiceEmotion;
  const rawSpeed = record.speechSpeed ?? record.speed;
  if (typeof rawSpeed === 'number' && Number.isFinite(rawSpeed)) {
    out.speechSpeed = Math.max(0.5, Math.min(2, rawSpeed));
  }

  if (Object.keys(out).length <= 1) {
    return { cue: null, guardFlags: flags.length > 0 ? flags : ['empty_performance_cue'] };
  }
  const parsed = PerformanceCueSchema.safeParse(out);
  if (!parsed.success) {
    return { cue: null, guardFlags: [...flags, 'schema_invalid'] };
  }
  return { cue: parsed.data, guardFlags: flags };
}
