import { createZeroExpressionStateMap } from '../../engine/expression-mapper.js';
import { clamp, smoothstep } from '../../engine/math.js';
import {
  CUSTOM_EYE_CHANNELS,
  CUSTOM_MOUTH_CHANNELS,
  EXPRESSION_CHANNELS,
  VOWEL_VISEMES,
  type ExpressionChannel,
  type ExpressionStateMap,
  type EyeVfxChannel,
  type HeadVfxChannel,
  type VisemeWeightMap,
  type VowelViseme,
} from '../../engine/types.js';

/** VRM 1.0 expression override mode for the mouth group (`aa`/`ee`/`ih`/`oh`/`ou`). */
export type VrmOverrideType = 'none' | 'block' | 'blend';

/** Expression name plus optional `overrideMouth` / `overrideBlink` metadata read off the loaded asset. */
export interface VrmExpressionMetadata {
  readonly name: string;
  readonly overrideMouth?: VrmOverrideType;
  readonly overrideBlink?: VrmOverrideType;
}

/**
 * Common non-standard VRM custom expression aliases for blush/shy cheeks
 * seen across VRoid, Booth, and Japanese VTuber models.
 */
export const BLUSH_ALIAS_CANDIDATES: readonly string[] = [
  'blush',
  'shy',
  'cheek',
  'cheeks',
  'tere',
  '赤面',
  '照れ',
  'blushing',
];

export const POUT_ALIAS_CANDIDATES: readonly string[] = ['pout', 'pouting', 'fukure', 'ぷく', 'むっ'];

export const SMIRK_ALIAS_CANDIDATES: readonly string[] = [
  'smirk',
  'DevilSmirk',
  'smug',
  'grin',
  'ニヤリ',
  'ドヤ',
];

export const DARK_EYES_ALIAS_CANDIDATES: readonly string[] = ['dark_eyes', 'EyeDarken'];

const STANDARD_CHANNEL_ALIASES: Readonly<Record<ExpressionChannel, readonly string[]>> = {
  happy: ['happy', 'joy'],
  angry: ['angry'],
  sad: ['sad', 'sorrow'],
  relaxed: ['relaxed', 'fun'],
  surprised: ['surprised'],
  neutral: ['neutral'],
  blink: ['blink'],
  blinkLeft: ['blinkLeft', 'blink_l', 'winkLeft'],
  blinkRight: ['blinkRight', 'blink_r', 'winkRight'],
  blush: BLUSH_ALIAS_CANDIDATES,
  pout: POUT_ALIAS_CANDIDATES,
  smirk: SMIRK_ALIAS_CANDIDATES,
  CatSmile: ['CatSmile', 'cat_smile', 'catsmile'],
  WinkTongue: ['WinkTongue', 'wink_tongue', 'winktongue'],
  TongueOut: ['TongueOut', 'tongue_out', 'tongueout'],
  EyeDilate: ['EyeDilate', 'eye_dilate', 'eyedilate', 'pupil_dilate'],
  EyeShrink: ['EyeShrink', 'eye_shrink', 'eyeshrink', 'pupil_focus'],
  EyeSquint: ['EyeSquint', 'eye_squint', 'eyesquint', 'jito_half_lid'],
  EyeCross: ['EyeCross', 'eye_cross', 'eyecross'],
};

const CUSTOM_STYLIZED_CHANNELS = new Set<ExpressionChannel>([
  'blush',
  'pout',
  'smirk',
  'CatSmile',
  'WinkTongue',
  'TongueOut',
  'EyeDilate',
  'EyeShrink',
  'EyeSquint',
  'EyeCross',
]);

const VISEME_ALIASES: Readonly<Record<VowelViseme, readonly string[]>> = {
  aa: ['aa', 'a'],
  ih: ['ih', 'i'],
  ou: ['ou', 'u'],
  ee: ['ee', 'e'],
  oh: ['oh', 'o'],
};

/**
 * `lipSyncAmplitude` ramp: below SILENT the emotion weights pass through 100%
 * untouched; at FULL SPEECH the peak ceiling below applies. Everything in between
 * interpolates through `smoothstep` so there is never a hard clamp jump.
 */
const SPEECH_AMP_SILENT = 0.06;
const SPEECH_AMP_FULL = 0.35;

/**
 * Envelope follower time constants (seconds) applied to the amplitude ramp.
 *
 * `lipsync-engine` drives `lipSyncAmplitude` from a per-syllable arch
 * (`sin(phase^0.78 * PI)`, 110-195ms per segment) that falls to 0 at every syllable
 * boundary. Reading the raw amplitude frame-by-frame would pulse the emotion ceiling
 * at ~6Hz, visibly flickering the smile while talking, so the ramp is smoothed with a
 * fast attack (lock in as soon as speech starts) and a slow release (stay clamped
 * across inter-syllable dips, recover the full expression only after a real pause).
 */
const SPEECH_ENVELOPE_ATTACK_SEC = 0.04;
const SPEECH_ENVELOPE_RELEASE_SEC = 0.45;

/**
 * Mouth-affecting emotion channels that need a soft ceiling while speaking.
 * `blink`/`blinkLeft`/`blinkRight`/`blush`/`neutral` are intentionally excluded:
 * they never bind mouth geometry, so attenuating them would only flatten the face.
 */
export const SPEECH_CONFLICT_EMOTION_CHANNELS = [
  'happy',
  'relaxed',
  'surprised',
  'angry',
  'sad',
] as const;

type SpeechConflictEmotionChannel = (typeof SPEECH_CONFLICT_EMOTION_CHANNELS)[number];

/**
 * Peak ceiling for `overrideMouth: 'none'`. three-vrm adds the emotion mouth bind
 * straight onto the visemes, so a near-1.0 smile plus a wide `aa` tears the mesh.
 * Capping at ~0.55 keeps the cheek lift / eye crinkle while freeing the lips.
 */
const PEAK_CAP_OVERRIDE_NONE: Readonly<Record<SpeechConflictEmotionChannel, number>> = {
  happy: 0.55,
  relaxed: 0.62,
  surprised: 0.5,
  angry: 0.65,
  sad: 0.65,
};

/**
 * Tighter ceiling for `overrideMouth: 'blend'` (or a downgraded `'block'`), where
 * three-vrm multiplies every viseme by `(1 - emotionWeight)`: at `happy = 0.9`
 * the mouth would only open 10%. Holding at 0.45 guarantees ~55% viseme authority.
 */
const PEAK_CAP_OVERRIDE_BLEND: Readonly<Record<SpeechConflictEmotionChannel, number>> = {
  happy: 0.45,
  relaxed: 0.5,
  surprised: 0.45,
  angry: 0.55,
  sad: 0.55,
};

const PEAK_CAP_EXTRA_BLEND = 0.45;

/** Mouth-group supplementary channels authored with blend/block must also yield during speech. */
export const SPEECH_EXTRA_BLEND_CHANNELS: readonly ExpressionChannel[] = [
  'pout',
  'smirk',
  ...CUSTOM_MOUTH_CHANNELS,
];

/** Emotion + custom mouth channels whose runtime `overrideMouth: 'block'` is downgraded to `blend`. */
export const SPEECH_BLOCK_DOWNGRADE_CHANNELS: readonly ExpressionChannel[] = [
  ...SPEECH_CONFLICT_EMOTION_CHANNELS,
  ...CUSTOM_MOUTH_CHANNELS,
];

/**
 * Total weight ceiling across all `overrideMouth: 'blend' | 'block'` channels during
 * peak speech. `@pixiv/three-vrm` sums all `blend` emotion weights (`1 - Σw`) to
 * compute viseme multipliers, so clamping `Σ <= 0.65` guarantees `>= 35%` viseme authority.
 */
export const SPEECH_BLEND_SUM_CAP = 0.65;

const BLEND_SUM_CONFLICT_CHANNELS: readonly ExpressionChannel[] = [
  'happy',
  'relaxed',
  'surprised',
  'angry',
  'sad',
  'pout',
  'smirk',
  ...CUSTOM_MOUTH_CHANNELS,
];

export interface ResolvedExpressionBindings {
  /** Resolved actual VRM expression key for each logical channel, or null if absent. */
  readonly channels: Readonly<Record<ExpressionChannel, string | null>>;
  /** Resolved actual VRM expression key for each vowel viseme, or null if absent. */
  readonly visemes: Readonly<Record<VowelViseme, string | null>>;
  /** Resolved actual VRM expression key for head VFX (`vfx_anger`, `vfx_question`, `vfx_bulb`). */
  readonly headVfx: Readonly<Record<HeadVfxChannel, string | null>>;
  /** Resolved actual VRM expression key for eye VFX (`star_eyes`, `dark_eyes`, `spiral_eyes`). */
  readonly eyeVfx: Readonly<Record<EyeVfxChannel, string | null>>;
  /** Detected `overrideMouth` per logical channel (`'none'` when unbound, custom, or VRM 0.x). */
  readonly overrideMouth: Readonly<Record<ExpressionChannel, VrmOverrideType>>;
  /** Detected `overrideBlink` per logical channel (`'none'` when unbound or VRM 0.x). */
  readonly overrideBlink: Readonly<Record<ExpressionChannel, VrmOverrideType>>;
  /** Detected `overrideBlink` per eye-VFX channel (`star_eyes`, `dark_eyes`, `spiral_eyes`). */
  readonly overrideBlinkEyeVfx: Readonly<Record<EyeVfxChannel, VrmOverrideType>>;
  readonly hasNativeBlush: boolean;
  readonly hasNativePout: boolean;
  readonly hasNativeSmirk: boolean;
}

function normalizeOverrideType(value: unknown): VrmOverrideType {
  return value === 'block' || value === 'blend' ? value : 'none';
}

function findMatchingExpressionKey(
  availableNames: readonly string[],
  candidates: readonly string[],
  allowSubstring: boolean,
): string | null {
  // Pass 1: exact case-insensitive match in candidate priority order
  for (let c = 0; c < candidates.length; c++) {
    const candidateLower = candidates[c]!.toLowerCase();
    for (let a = 0; a < availableNames.length; a++) {
      const actual = availableNames[a]!;
      if (actual.toLowerCase() === candidateLower) {
        return actual;
      }
    }
  }

  // Pass 2: optional substring match (for non-standard custom names like "Face_Blush" or "照れ顔")
  if (allowSubstring) {
    for (let c = 0; c < candidates.length; c++) {
      const candidateLower = candidates[c]!.toLowerCase();
      for (let a = 0; a < availableNames.length; a++) {
        const actual = availableNames[a]!;
        if (actual.toLowerCase().includes(candidateLower)) {
          return actual;
        }
      }
    }
  }

  return null;
}

/**
 * Inspects the expressions present on a loaded VRM (1.0 or 0.x) and builds a
 * pre-resolved lookup table (including `overrideMouth` metadata) once at load time.
 *
 * Accepts bare names for backward compatibility with VRM 0.x / metadata-less callers;
 * every channel then reports `overrideMouth: 'none'`.
 */
export function resolveVrmExpressionBindings(
  availableExpressions: readonly (string | VrmExpressionMetadata)[],
): ResolvedExpressionBindings {
  const availableNames: string[] = new Array(availableExpressions.length);
  const overrideMouthByName = new Map<string, VrmOverrideType>();
  const overrideBlinkByName = new Map<string, VrmOverrideType>();

  for (let i = 0; i < availableExpressions.length; i++) {
    const entry = availableExpressions[i]!;
    if (typeof entry === 'string') {
      availableNames[i] = entry;
      overrideMouthByName.set(entry, 'none');
      overrideBlinkByName.set(entry, 'none');
    } else {
      availableNames[i] = entry.name;
      overrideMouthByName.set(entry.name, normalizeOverrideType(entry.overrideMouth));
      overrideBlinkByName.set(entry.name, normalizeOverrideType(entry.overrideBlink));
    }
  }

  const channels = {} as Record<ExpressionChannel, string | null>;
  const overrideMouth = {} as Record<ExpressionChannel, VrmOverrideType>;
  const overrideBlink = {} as Record<ExpressionChannel, VrmOverrideType>;
  for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
    const ch = EXPRESSION_CHANNELS[i]!;
    const isCustomStylized = CUSTOM_STYLIZED_CHANNELS.has(ch);
    const matchedKey = findMatchingExpressionKey(
      availableNames,
      STANDARD_CHANNEL_ALIASES[ch],
      isCustomStylized,
    );
    channels[ch] = matchedKey;
    overrideMouth[ch] = matchedKey !== null ? overrideMouthByName.get(matchedKey) ?? 'none' : 'none';
    overrideBlink[ch] = matchedKey !== null ? overrideBlinkByName.get(matchedKey) ?? 'none' : 'none';
  }

  const visemes = {} as Record<VowelViseme, string | null>;
  for (let i = 0; i < VOWEL_VISEMES.length; i++) {
    const v = VOWEL_VISEMES[i]!;
    visemes[v] = findMatchingExpressionKey(availableNames, VISEME_ALIASES[v], false);
  }

  const headVfx: Record<HeadVfxChannel, string | null> = {
    vfx_anger: findMatchingExpressionKey(availableNames, ['vfx_anger'], false),
    vfx_question: findMatchingExpressionKey(availableNames, ['vfx_question'], false),
    vfx_bulb: findMatchingExpressionKey(availableNames, ['vfx_bulb'], false),
  };

  const eyeVfx: Record<EyeVfxChannel, string | null> = {
    star_eyes: findMatchingExpressionKey(availableNames, ['star_eyes'], false),
    dark_eyes: findMatchingExpressionKey(availableNames, DARK_EYES_ALIAS_CANDIDATES, false),
    spiral_eyes: findMatchingExpressionKey(availableNames, ['spiral_eyes'], false),
  };

  const overrideBlinkEyeVfx: Record<EyeVfxChannel, VrmOverrideType> = {
    star_eyes: eyeVfx.star_eyes ? overrideBlinkByName.get(eyeVfx.star_eyes) ?? 'none' : 'none',
    dark_eyes: eyeVfx.dark_eyes ? overrideBlinkByName.get(eyeVfx.dark_eyes) ?? 'none' : 'none',
    spiral_eyes: eyeVfx.spiral_eyes ? overrideBlinkByName.get(eyeVfx.spiral_eyes) ?? 'none' : 'none',
  };

  return {
    channels,
    visemes,
    headVfx,
    eyeVfx,
    overrideMouth,
    overrideBlink,
    overrideBlinkEyeVfx,
    hasNativeBlush: channels.blush !== null,
    hasNativePout: channels.pout !== null,
    hasNativeSmirk: channels.smirk !== null,
  };
}

/**
 * Pre-allocated reusable output buffer for applying logical expressions + visemes
 * to a VRM expression manager, including graceful fallback synthesis when custom
 * expressions (`pout` / `blush` / `smirk`) are missing from the loaded `.vrm`.
 */
export interface SynthesizedVrmWeights {
  readonly channels: ExpressionStateMap;
  readonly visemes: VisemeWeightMap;
  /** Extra shy-posture boost emitted when blush is active on a model lacking native blush. */
  shyPostureFallbackBoost: number;
  /**
   * Persisted speech-envelope follower (0..1). Lives in the reusable buffer so the
   * render loop keeps its own monotonic smoothing across frames without allocating.
   */
  speechEnvelope: number;
}

export function createSynthesizedVrmWeights(): SynthesizedVrmWeights {
  return {
    channels: createZeroExpressionStateMap(),
    visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    shyPostureFallbackBoost: 0,
    speechEnvelope: 0,
  };
}

/**
 * Synthesizes final VRM weights in place without heap allocations.
 *
 * @param lipSyncAmplitude current viseme amplitude (0..1) from the lip-sync engine
 * @param dtSeconds frame delta for the speech-envelope follower. Omit for the
 *                  instantaneous (unsmoothed) ramp, e.g. in single-shot unit tests.
 */
const EYE_VFX_CHANNELS: readonly EyeVfxChannel[] = ['star_eyes', 'dark_eyes', 'spiral_eyes'];
const BLINK_OVERRIDE_EMOTION_CHANNELS: readonly ExpressionChannel[] = [
  'happy',
  'relaxed',
  'surprised',
  'angry',
  'sad',
  'pout',
  'smirk',
  ...CUSTOM_EYE_CHANNELS,
];

/**
 * Runtime `overrideBlink` guard: suppresses `blink` (and bilateral micro-blink droop)
 * whenever VRM `overrideBlink` metadata or eye-shaping expressions (`happy`, `star_eyes`,
 * `spiral_eyes`, `dark_eyes`, `surprised`, `wink`) are active above threshold so eyelids
 * never double-clip. Preserves intentional asymmetric single-eye winks.
 */
export function applyOverrideBlinkGuardInPlace(
  out: SynthesizedVrmWeights,
  bindings: ResolvedExpressionBindings,
  eyeVfxWeights?: Readonly<Partial<Record<EyeVfxChannel, number>>>,
  includeThresholdHeuristics = true,
): void {
  const ch = out.channels;
  let bilateralSuppression = 0;

  for (let i = 0; i < BLINK_OVERRIDE_EMOTION_CHANNELS.length; i++) {
    const name = BLINK_OVERRIDE_EMOTION_CHANNELS[i]!;
    const w = ch[name];
    if (w <= 0.01) continue;
    const mode = bindings.overrideBlink[name];
    if (mode === 'block') {
      bilateralSuppression = 1;
      break;
    }
    if (mode === 'blend') {
      bilateralSuppression = Math.max(bilateralSuppression, w);
    }
  }

  if (eyeVfxWeights) {
    for (let i = 0; i < EYE_VFX_CHANNELS.length; i++) {
      const eyeKey = EYE_VFX_CHANNELS[i]!;
      const w = eyeVfxWeights[eyeKey] ?? 0;
      if (w <= 0.01) continue;
      const mode = bindings.overrideBlinkEyeVfx[eyeKey];
      if (mode === 'block' || w >= 0.25) {
        bilateralSuppression = 1;
        break;
      }
      if (mode === 'blend') {
        bilateralSuppression = Math.max(bilateralSuppression, w);
      }
    }
  }

  // Custom eye channels (EyeDilate/EyeShrink/EyeSquint/EyeCross) participate in
  // eyelid double-clip protection just like authored overrideBlink channels.
  if (bilateralSuppression < 1) {
    for (let i = 0; i < CUSTOM_EYE_CHANNELS.length; i++) {
      const eyeCh = CUSTOM_EYE_CHANNELS[i]!;
      const w = ch[eyeCh];
      if (w >= 0.25) {
        bilateralSuppression = 1;
        break;
      }
    }
  }

  if (includeThresholdHeuristics && bilateralSuppression < 1) {
    if (ch.happy >= 0.35) {
      bilateralSuppression = Math.max(bilateralSuppression, smoothstep(0.35, 0.55, ch.happy));
    }
    if (ch.surprised >= 0.45) {
      bilateralSuppression = Math.max(bilateralSuppression, smoothstep(0.45, 0.65, ch.surprised));
    }
    if (ch.relaxed >= 0.65) {
      bilateralSuppression = Math.max(bilateralSuppression, smoothstep(0.65, 0.85, ch.relaxed));
    }
  }

  const isSingleEyeWink = Math.abs(ch.blinkLeft - ch.blinkRight) >= 0.3;
  if (includeThresholdHeuristics && isSingleEyeWink) {
    ch.blink = 0;
  }

  if (bilateralSuppression > 0) {
    const keepScale = clamp(1 - bilateralSuppression, 0, 1);
    ch.blink *= keepScale;
    if (!isSingleEyeWink) {
      ch.blinkLeft *= keepScale;
      ch.blinkRight *= keepScale;
    }
  }
}

export function synthesizeVrmWeightsInPlace(
  logical: Readonly<ExpressionStateMap>,
  visemes: Readonly<VisemeWeightMap>,
  lipSyncAmplitude: number,
  bindings: ResolvedExpressionBindings,
  out: SynthesizedVrmWeights,
  dtSeconds?: number,
  eyeVfxWeights?: Readonly<Partial<Record<EyeVfxChannel, number>>>,
): void {
  const ch = out.channels;
  ch.happy = logical.happy;
  ch.angry = logical.angry;
  ch.sad = logical.sad;
  ch.relaxed = logical.relaxed;
  ch.surprised = logical.surprised;
  ch.neutral = logical.neutral;
  ch.blink = logical.blink;
  ch.blinkLeft = logical.blinkLeft;
  ch.blinkRight = logical.blinkRight;
  ch.blush = logical.blush;
  ch.pout = logical.pout;
  ch.smirk = logical.smirk;
  ch.CatSmile = logical.CatSmile;
  ch.WinkTongue = logical.WinkTongue;
  ch.TongueOut = logical.TongueOut;
  ch.EyeDilate = logical.EyeDilate;
  ch.EyeShrink = logical.EyeShrink;
  ch.EyeSquint = logical.EyeSquint;
  ch.EyeCross = logical.EyeCross;

  out.visemes.aa = visemes.aa;
  out.visemes.ih = visemes.ih;
  out.visemes.ou = visemes.ou;
  out.visemes.ee = visemes.ee;
  out.visemes.oh = visemes.oh;
  out.shyPostureFallbackBoost = 0;

  // Fallback for missing `pout`: subtle sulky brow + small mouth pucker (`ou`) when not talking
  if (!bindings.hasNativePout && logical.pout > 0.01) {
    const p = logical.pout;
    ch.sad = clamp(ch.sad + p * 0.28, 0, 1);
    ch.angry = clamp(ch.angry + p * 0.22, 0, 1);
    if (lipSyncAmplitude < 0.08) {
      out.visemes.ou = clamp(Math.max(out.visemes.ou, p * 0.24), 0, 1);
    }
    ch.pout = 0;
  }

  // Fallback for missing `smirk`: playful subtle smile + slight one-eye squint
  if (!bindings.hasNativeSmirk && logical.smirk > 0.01) {
    const s = logical.smirk;
    ch.happy = clamp(ch.happy + s * 0.36, 0, 1);
    ch.blinkLeft = clamp(Math.max(ch.blinkLeft, s * 0.2), 0, 1);
    ch.smirk = 0;
  }

  // Fallback for missing `blush`: shy micro-expression + signal for shy posture/gaze lift
  if (!bindings.hasNativeBlush && logical.blush > 0.01) {
    const b = logical.blush;
    ch.relaxed = clamp(ch.relaxed + b * 0.14, 0, 1);
    ch.happy = clamp(ch.happy + b * 0.1, 0, 1);
    out.shyPostureFallbackBoost = b;
    ch.blush = 0;
  }

  // Speech vs emotion-mouth soft ceiling: keeps the cheek/eye smile alive while freeing
  // the lips, instead of letting the smile tear the mouth mesh ('none') or lock the
  // visemes out ('blend'/'block'). Runs after the fallback synthesis above so the
  // injected pout/smirk/blush contributions obey the same ceiling.
  const instantFactor = smoothstep(SPEECH_AMP_SILENT, SPEECH_AMP_FULL, lipSyncAmplitude);
  let speechFactor = instantFactor;
  if (dtSeconds !== undefined) {
    // Fast attack / slow release: the per-syllable amplitude dips must not pulse the ceiling.
    const tau =
      instantFactor > out.speechEnvelope ? SPEECH_ENVELOPE_ATTACK_SEC : SPEECH_ENVELOPE_RELEASE_SEC;
    const k = 1 - Math.exp(-dtSeconds / tau);
    speechFactor = out.speechEnvelope + (instantFactor - out.speechEnvelope) * k;
    out.speechEnvelope = speechFactor;
  }

  if (speechFactor > 0) {
    for (let i = 0; i < SPEECH_CONFLICT_EMOTION_CHANNELS.length; i++) {
      const channel = SPEECH_CONFLICT_EMOTION_CHANNELS[i]!;
      const currentWeight = ch[channel];
      if (currentWeight <= 0) continue;

      const mode = bindings.overrideMouth[channel];
      const peakCap =
        mode === 'blend' || mode === 'block'
          ? PEAK_CAP_OVERRIDE_BLEND[channel]
          : PEAK_CAP_OVERRIDE_NONE[channel];
      const effectiveCap = 1 - speechFactor * (1 - peakCap);
      if (currentWeight > effectiveCap) {
        ch[channel] = effectiveCap;
      }
    }

    // Extra mouth-group channels only yield when authored with blend/block.
    for (let i = 0; i < SPEECH_EXTRA_BLEND_CHANNELS.length; i++) {
      const channel = SPEECH_EXTRA_BLEND_CHANNELS[i]!;
      if (ch[channel] <= 0) continue;
      const mode = bindings.overrideMouth[channel];
      if (mode !== 'blend' && mode !== 'block') continue;
      const effectiveCap = 1 - speechFactor * (1 - PEAK_CAP_EXTRA_BLEND);
      if (ch[channel] > effectiveCap) {
        ch[channel] = effectiveCap;
      }
    }

    // Compound sum-clamp across all blend/block channels so multi-emotion frames
    // cannot sum past 0.65 and lock visemes out of the mouth.
    let blendSum = 0;
    for (let i = 0; i < BLEND_SUM_CONFLICT_CHANNELS.length; i++) {
      const channel = BLEND_SUM_CONFLICT_CHANNELS[i]!;
      const mode = bindings.overrideMouth[channel];
      if (mode === 'blend' || mode === 'block') {
        blendSum += ch[channel];
      }
    }

    if (blendSum > SPEECH_BLEND_SUM_CAP) {
      const effectiveSumCap = blendSum + (SPEECH_BLEND_SUM_CAP - blendSum) * speechFactor;
      if (blendSum > effectiveSumCap) {
        const scale = effectiveSumCap / blendSum;
        for (let i = 0; i < BLEND_SUM_CONFLICT_CHANNELS.length; i++) {
          const channel = BLEND_SUM_CONFLICT_CHANNELS[i]!;
          const mode = bindings.overrideMouth[channel];
          if (mode === 'blend' || mode === 'block') {
            ch[channel] *= scale;
          }
        }
      }
    }
  }

  // Respect authored VRM `overrideBlink` metadata & active eyeVfx without altering
  // legacy `overrideBlink: 'none'` single-shot mouth-blend callers.
  applyOverrideBlinkGuardInPlace(out, bindings, eyeVfxWeights, false);
}
