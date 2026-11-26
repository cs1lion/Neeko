import type { ExpressionWeights } from '@neeko/protocol';
import { clamp } from './math.js';
import {
  EXPRESSION_CHANNELS,
  VOWEL_VISEMES,
  type ExpressionChannel,
  type ExpressionStateMap,
  type EyeVfxChannel,
  type HeadVfxChannel,
  type VisemeWeightMap,
  type VowelViseme,
} from './types.js';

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

export const SMIRK_ALIAS_CANDIDATES: readonly string[] = ['smirk', 'smug', 'grin', 'ニヤリ', 'ドヤ'];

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
};

const VISEME_ALIASES: Readonly<Record<VowelViseme, readonly string[]>> = {
  aa: ['aa', 'a'],
  ih: ['ih', 'i'],
  ou: ['ou', 'u'],
  ee: ['ee', 'e'],
  oh: ['oh', 'o'],
};

export interface ResolvedExpressionBindings {
  /** Resolved actual VRM expression key for each logical channel, or null if absent. */
  readonly channels: Readonly<Record<ExpressionChannel, string | null>>;
  /** Resolved actual VRM expression key for each vowel viseme, or null if absent. */
  readonly visemes: Readonly<Record<VowelViseme, string | null>>;
  /** Resolved actual VRM expression key for head VFX (`vfx_anger`, `vfx_question`, `vfx_bulb`). */
  readonly headVfx: Readonly<Record<HeadVfxChannel, string | null>>;
  /** Resolved actual VRM expression key for eye VFX (`star_eyes`, `dark_eyes`, `spiral_eyes`). */
  readonly eyeVfx: Readonly<Record<EyeVfxChannel, string | null>>;
  readonly hasNativeBlush: boolean;
  readonly hasNativePout: boolean;
  readonly hasNativeSmirk: boolean;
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
 * Inspects the expression names present on a loaded VRM (1.0 or 0.x) and builds
 * a pre-resolved lookup table once at model load time.
 */
export function resolveVrmExpressionBindings(
  availableExpressionNames: readonly string[],
): ResolvedExpressionBindings {
  const channels = {} as Record<ExpressionChannel, string | null>;
  for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
    const ch = EXPRESSION_CHANNELS[i]!;
    const isCustomStylized = ch === 'blush' || ch === 'pout' || ch === 'smirk';
    channels[ch] = findMatchingExpressionKey(
      availableExpressionNames,
      STANDARD_CHANNEL_ALIASES[ch],
      isCustomStylized,
    );
  }

  const visemes = {} as Record<VowelViseme, string | null>;
  for (let i = 0; i < VOWEL_VISEMES.length; i++) {
    const v = VOWEL_VISEMES[i]!;
    visemes[v] = findMatchingExpressionKey(availableExpressionNames, VISEME_ALIASES[v], false);
  }

  const headVfx: Record<HeadVfxChannel, string | null> = {
    vfx_anger: findMatchingExpressionKey(availableExpressionNames, ['vfx_anger'], false),
    vfx_question: findMatchingExpressionKey(availableExpressionNames, ['vfx_question'], false),
    vfx_bulb: findMatchingExpressionKey(availableExpressionNames, ['vfx_bulb'], false),
  };

  const eyeVfx: Record<EyeVfxChannel, string | null> = {
    star_eyes: findMatchingExpressionKey(availableExpressionNames, ['star_eyes'], false),
    dark_eyes: findMatchingExpressionKey(availableExpressionNames, ['dark_eyes'], false),
    spiral_eyes: findMatchingExpressionKey(availableExpressionNames, ['spiral_eyes'], false),
  };

  return {
    channels,
    visemes,
    headVfx,
    eyeVfx,
    hasNativeBlush: channels.blush !== null,
    hasNativePout: channels.pout !== null,
    hasNativeSmirk: channels.smirk !== null,
  };
}

export function createZeroExpressionStateMap(): ExpressionStateMap {
  return {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    neutral: 0,
    blink: 0,
    blinkLeft: 0,
    blinkRight: 0,
    blush: 0,
    pout: 0,
    smirk: 0,
  };
}

/**
 * Writes protocol `ExpressionWeights` into a pre-allocated logical target map.
 */
export function writeProtocolExpressionTargets(
  source: ExpressionWeights,
  pokeBlushPulse: number,
  out: ExpressionStateMap,
): void {
  out.happy = clamp(source.happy, 0, 1);
  out.angry = clamp(source.angry, 0, 1);
  out.sad = clamp(source.sad, 0, 1);
  out.relaxed = clamp(source.relaxed, 0, 1);
  out.surprised = clamp(source.surprised, 0, 1);
  out.neutral = clamp(source.neutral, 0, 1);
  out.blink = clamp(source.blink ?? 0, 0, 1);
  out.blinkLeft = clamp(source.winkLeft ?? 0, 0, 1);
  out.blinkRight = clamp(source.winkRight ?? 0, 0, 1);
  out.blush = clamp((source.blush ?? 0) + pokeBlushPulse * 0.55, 0, 1);
  out.pout = clamp(source.pout ?? 0, 0, 1);
  out.smirk = clamp(source.smirk ?? 0, 0, 1);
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
}

export function createSynthesizedVrmWeights(): SynthesizedVrmWeights {
  return {
    channels: createZeroExpressionStateMap(),
    visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    shyPostureFallbackBoost: 0,
  };
}

/**
 * Synthesizes final VRM weights in place without heap allocations.
 */
export function synthesizeVrmWeightsInPlace(
  logical: Readonly<ExpressionStateMap>,
  visemes: Readonly<VisemeWeightMap>,
  lipSyncAmplitude: number,
  bindings: ResolvedExpressionBindings,
  out: SynthesizedVrmWeights,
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
}
