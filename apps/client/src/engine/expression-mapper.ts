import type { ExpressionWeights } from '@neeko/protocol';
import { clamp, SpringScalar } from './math.js';
import {
  CUSTOM_EXPRESSION_CHANNELS,
  EXPRESSION_CHANNELS,
  VFX_EYE_EXPRESSIONS,
  VFX_HEAD_EXPRESSIONS,
  type CustomExpressionChannel,
  type ExpressionChannel,
  type ExpressionStateMap,
  type EyeVfxChannel,
  type HeadVfxChannel,
} from './types.js';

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
    CatSmile: 0,
    WinkTongue: 0,
    TongueOut: 0,
    EyeDilate: 0,
    EyeShrink: 0,
    EyeSquint: 0,
    EyeCross: 0,
  };
}

const CUSTOM_CHANNEL_ALIASES: Readonly<Record<CustomExpressionChannel, readonly string[]>> = {
  CatSmile: ['CatSmile', 'cat_smile', 'catsmile'],
  WinkTongue: ['WinkTongue', 'wink_tongue', 'winktongue'],
  TongueOut: ['TongueOut', 'tongue_out', 'tongueout'],
  EyeDilate: ['EyeDilate', 'eye_dilate', 'eyedilate', 'pupil_dilate'],
  EyeShrink: ['EyeShrink', 'eye_shrink', 'eyeshrink', 'pupil_focus'],
  EyeSquint: ['EyeSquint', 'eye_squint', 'eyesquint', 'jito_half_lid'],
  EyeCross: ['EyeCross', 'eye_cross', 'eyecross'],
};

const CUSTOM_CHANNEL_BY_EXACT = new Map<string, CustomExpressionChannel>();
const CUSTOM_CHANNEL_BY_LOWER = new Map<string, CustomExpressionChannel>();
for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
  const ch = CUSTOM_EXPRESSION_CHANNELS[i]!;
  const aliases = CUSTOM_CHANNEL_ALIASES[ch];
  CUSTOM_CHANNEL_BY_EXACT.set(ch, ch);
  for (let j = 0; j < aliases.length; j++) {
    CUSTOM_CHANNEL_BY_LOWER.set(aliases[j]!.toLowerCase(), ch);
  }
}

// Exact/lower lookup tables built once at module load (zero per-frame allocations).
const EXPRESSION_CHANNEL_BY_LOWER = new Map<string, ExpressionChannel>();
const EXPRESSION_CHANNEL_BY_EXACT = new Map<string, ExpressionChannel>();
for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
  const ch = EXPRESSION_CHANNELS[i]!;
  EXPRESSION_CHANNEL_BY_LOWER.set(ch.toLowerCase(), ch);
  EXPRESSION_CHANNEL_BY_EXACT.set(ch, ch);
}
EXPRESSION_CHANNEL_BY_EXACT.set('winkLeft', 'blinkLeft');
EXPRESSION_CHANNEL_BY_EXACT.set('winkRight', 'blinkRight');
EXPRESSION_CHANNEL_BY_LOWER.set('winkleft', 'blinkLeft');
EXPRESSION_CHANNEL_BY_LOWER.set('winkright', 'blinkRight');
for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
  const ch = CUSTOM_EXPRESSION_CHANNELS[i]!;
  const aliases = CUSTOM_CHANNEL_ALIASES[ch];
  for (let j = 0; j < aliases.length; j++) {
    EXPRESSION_CHANNEL_BY_LOWER.set(aliases[j]!.toLowerCase(), ch);
  }
}

/** Canonicalizes a custom capability channel name (case/snake_case tolerant). */
export function resolveCustomExpressionChannel(raw: string): CustomExpressionChannel | undefined {
  const exact = CUSTOM_CHANNEL_BY_EXACT.get(raw);
  if (exact) return exact;
  return CUSTOM_CHANNEL_BY_LOWER.get(raw.trim().toLowerCase());
}

/** Canonicalizes any logical expression channel token (including the 7 new custom channels). */
export function resolveExpressionChannelToken(raw: string): ExpressionChannel | undefined {
  return EXPRESSION_CHANNEL_BY_LOWER.get(raw.trim().toLowerCase());
}

/** Exact-case fast path followed by case-insensitive fallback. */
export function resolveExpressionChannelTokenFast(raw: string): ExpressionChannel | undefined {
  return EXPRESSION_CHANNEL_BY_EXACT.get(raw) ?? resolveExpressionChannelToken(raw);
}

/**
 * Writes protocol `ExpressionWeights` into a pre-allocated logical target map,
 * including data-driven `custom` channel weights (case normalized to capabilities).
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
  out.CatSmile = 0;
  out.WinkTongue = 0;
  out.TongueOut = 0;
  out.EyeDilate = 0;
  out.EyeShrink = 0;
  out.EyeSquint = 0;
  out.EyeCross = 0;
  const custom = source.custom;
  if (custom) {
    for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
      const ch = CUSTOM_EXPRESSION_CHANNELS[i]!;
      const aliases = CUSTOM_CHANNEL_ALIASES[ch];
      let value: number | undefined;
      for (let j = 0; j < aliases.length; j++) {
        const candidate = (custom as Record<string, unknown>)[aliases[j]!];
        if (typeof candidate === 'number') {
          value = candidate;
          break;
        }
      }
      if (value !== undefined && Number.isFinite(value)) {
        out[ch] = clamp(value, 0, 1);
      }
    }
  }
}

// =============================================================================
// Data-driven 25-channel expression pipeline: fixed slots + integer mutex adjacency
// =============================================================================

export const MAX_CUSTOM_EXPRESSION_SLOTS = 16;

/** 25 live expression channels: 19 logical expression keys + 3 eye VFX + 3 head VFX. */
export const EXPRESSION_MUTEX_CHANNELS = [
  ...EXPRESSION_CHANNELS,
  ...VFX_EYE_EXPRESSIONS,
  ...VFX_HEAD_EXPRESSIONS,
] as const;

export interface ExpressionCapabilitiesManifestLike {
  readonly version?: string;
  readonly expressions?: {
    readonly presets?: readonly string[];
    readonly custom?: Readonly<
      Record<
        string,
        {
          readonly description?: string;
          readonly combinableWith?: readonly string[];
          readonly mutuallyExclusiveWith?: readonly string[];
        }
      >
    >;
  };
}

const MUTEX_CHANNEL_INDEX_BY_EXACT = new Map<string, number>();
const MUTEX_CHANNEL_INDEX_BY_LOWER = new Map<string, number>();
for (let i = 0; i < EXPRESSION_MUTEX_CHANNELS.length; i++) {
  const name = EXPRESSION_MUTEX_CHANNELS[i]!;
  MUTEX_CHANNEL_INDEX_BY_EXACT.set(name, i);
  MUTEX_CHANNEL_INDEX_BY_LOWER.set(name.toLowerCase(), i);
}

const EXPRESSION_CHANNEL_MUTEX_INDICES = new Int32Array(EXPRESSION_CHANNELS.length);
for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
  EXPRESSION_CHANNEL_MUTEX_INDICES[i] =
    MUTEX_CHANNEL_INDEX_BY_EXACT.get(EXPRESSION_CHANNELS[i]!) ?? -1;
}

const DEFAULT_MUTEX_PAIRS: readonly (readonly [string, string])[] = [
  ['star_eyes', 'dark_eyes'],
  ['star_eyes', 'spiral_eyes'],
  ['dark_eyes', 'spiral_eyes'],
  ['vfx_anger', 'vfx_question'],
  ['vfx_anger', 'vfx_bulb'],
  ['vfx_question', 'vfx_bulb'],
  ['EyeDilate', 'EyeShrink'],
  ['EyeDilate', 'dark_eyes'],
  ['EyeShrink', 'star_eyes'],
  ['EyeCross', 'star_eyes'],
  ['EyeCross', 'dark_eyes'],
];

function resolveMutexIndex(name: string): number {
  const exact = MUTEX_CHANNEL_INDEX_BY_EXACT.get(name);
  if (exact !== undefined) return exact;
  const lower = MUTEX_CHANNEL_INDEX_BY_LOWER.get(name.trim().toLowerCase());
  return lower ?? -1;
}

/**
 * Fills a fixed `Int32Array` adjacency table (one 25-bit mask per channel) from
 * defaults + capabilities `mutuallyExclusiveWith` declarations. Mutates in place
 * so callers allocate the adjacency table exactly once.
 */
export function fillExpressionMutexAdjacency(
  adjacency: Int32Array,
  capabilities?: ExpressionCapabilitiesManifestLike,
): void {
  adjacency.fill(0);
  const addEdge = (a: string, b: string) => {
    const ia = resolveMutexIndex(a);
    const ib = resolveMutexIndex(b);
    if (ia < 0 || ib < 0 || ia === ib) return;
    if (ia >= adjacency.length || ib >= adjacency.length) return;
    adjacency[ia] = (adjacency[ia] ?? 0) | (1 << ib);
    adjacency[ib] = (adjacency[ib] ?? 0) | (1 << ia);
  };
  for (let i = 0; i < DEFAULT_MUTEX_PAIRS.length; i++) {
    const pair = DEFAULT_MUTEX_PAIRS[i]!;
    addEdge(pair[0], pair[1]);
  }
  const custom = capabilities?.expressions?.custom;
  if (custom) {
    for (const name in custom) {
      if (!Object.prototype.hasOwnProperty.call(custom, name)) continue;
      const def = custom[name];
      if (!def || !Array.isArray(def.mutuallyExclusiveWith)) continue;
      for (let i = 0; i < def.mutuallyExclusiveWith.length; i++) {
        const target = def.mutuallyExclusiveWith[i];
        if (typeof target === 'string' && target.trim()) {
          addEdge(name, target);
        }
      }
    }
  }
}

export function createExpressionMutexAdjacency(
  capabilities?: ExpressionCapabilitiesManifestLike,
): Int32Array {
  const adjacency = new Int32Array(EXPRESSION_MUTEX_CHANNELS.length);
  fillExpressionMutexAdjacency(adjacency, capabilities);
  return adjacency;
}

/**
 * Enforces capability mutex groups in place across all 25 channels. Active VFX
 * channels take precedence, then channels are processed in canonical order;
 * any conflicting later channel is zeroed. Zero allocations.
 */
export function applyExpressionMutexInPlace(
  channels: ExpressionStateMap,
  eyeVfx: EyeVfxChannel | null,
  headVfx: HeadVfxChannel | null,
  adjacency: Int32Array,
): number {
  let activeMask = 0;
  if (eyeVfx) {
    const idx = MUTEX_CHANNEL_INDEX_BY_EXACT.get(eyeVfx);
    if (idx !== undefined) activeMask |= 1 << idx;
  }
  if (headVfx) {
    const idx = MUTEX_CHANNEL_INDEX_BY_EXACT.get(headVfx);
    if (idx !== undefined) activeMask |= 1 << idx;
  }
  for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
    const ch = EXPRESSION_CHANNELS[i]!;
    const weight = channels[ch];
    if (weight <= 0.0001) continue;
    const idx = EXPRESSION_CHANNEL_MUTEX_INDICES[i]!;
    if (idx < 0) continue;
    const bit = 1 << idx;
    const mask = adjacency[idx] ?? 0;
    if ((mask & activeMask) !== 0) {
      channels[ch] = 0;
      continue;
    }
    activeMask |= bit;
  }
  return activeMask;
}

const LEGACY_MANAGED_CUSTOM_EXPRESSIONS = new Set([
  'blush',
  'pout',
  'smirk',
  'star_eyes',
  'dark_eyes',
  'spiral_eyes',
  'vfx_anger',
  'vfx_question',
  'vfx_bulb',
]);

/**
 * Fixed-slot custom expression bank: preallocates Float32Array target/value slots,
 * second-order spring state, and the 25-channel integer mutex adjacency table once.
 * Hot-path `step()` and `syncTargetsFromExpressionMap()` allocate zero heap memory.
 */
export class CustomExpressionPipeline {
  public readonly capacity = MAX_CUSTOM_EXPRESSION_SLOTS;
  public readonly slotNames: string[] = new Array<string>(MAX_CUSTOM_EXPRESSION_SLOTS).fill('');
  public slotCount = 0;
  public readonly targets = new Float32Array(MAX_CUSTOM_EXPRESSION_SLOTS);
  public readonly values = new Float32Array(MAX_CUSTOM_EXPRESSION_SLOTS);
  public readonly springs: SpringScalar[] = new Array<SpringScalar>(MAX_CUSTOM_EXPRESSION_SLOTS);
  public readonly mutexAdjacency = new Int32Array(EXPRESSION_MUTEX_CHANNELS.length);

  private readonly slotIndexByExact = new Map<string, number>();
  private readonly slotIndexByLower = new Map<string, number>();
  private readonly fixedChannelSlots = new Int16Array(CUSTOM_EXPRESSION_CHANNELS.length).fill(-1);

  constructor(capabilities?: ExpressionCapabilitiesManifestLike) {
    for (let i = 0; i < MAX_CUSTOM_EXPRESSION_SLOTS; i++) {
      this.springs[i] = new SpringScalar(0);
    }
    this.configure(capabilities);
  }

  /**
   * Loads capabilities custom channel names + mutex adjacency into preallocated
   * typed arrays (mutating in place, no per-frame allocations).
   */
  public configure(capabilities?: ExpressionCapabilitiesManifestLike): void {
    const names: string[] = [];
    const custom = capabilities?.expressions?.custom;
    if (custom) {
      for (const key of Object.keys(custom)) {
        if (LEGACY_MANAGED_CUSTOM_EXPRESSIONS.has(key)) continue;
        if (names.length >= this.capacity) break;
        names.push(key);
      }
    }
    if (names.length === 0) {
      for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length && i < this.capacity; i++) {
        names.push(CUSTOM_EXPRESSION_CHANNELS[i]!);
      }
    }

    this.slotNames.fill('');
    this.slotIndexByExact.clear();
    this.slotIndexByLower.clear();
    this.slotCount = Math.min(names.length, this.capacity);
    for (let i = 0; i < this.slotCount; i++) {
      const name = names[i]!;
      this.slotNames[i] = name;
      this.slotIndexByExact.set(name, i);
      this.slotIndexByLower.set(name.toLowerCase(), i);
      const canonical = resolveCustomExpressionChannel(name);
      if (canonical) {
        const aliases = CUSTOM_CHANNEL_ALIASES[canonical];
        for (let j = 0; j < aliases.length; j++) {
          this.slotIndexByLower.set(aliases[j]!.toLowerCase(), i);
        }
      }
    }

    this.fixedChannelSlots.fill(-1);
    for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
      const ch = CUSTOM_EXPRESSION_CHANNELS[i]!;
      const slot =
        this.slotIndexByExact.get(ch) ??
        this.slotIndexByLower.get(ch.toLowerCase()) ??
        -1;
      this.fixedChannelSlots[i] = slot;
    }

    this.targets.fill(0);
    this.values.fill(0);
    for (let i = 0; i < MAX_CUSTOM_EXPRESSION_SLOTS; i++) {
      this.springs[i]!.reset(0);
    }
    fillExpressionMutexAdjacency(this.mutexAdjacency, capabilities);
  }

  public resolveSlot(name: string): number {
    const exact = this.slotIndexByExact.get(name);
    if (exact !== undefined) return exact;
    return this.slotIndexByLower.get(name.trim().toLowerCase()) ?? -1;
  }

  public setTargetByName(name: string, weight: number): boolean {
    const slot = this.resolveSlot(name);
    if (slot < 0 || slot >= this.slotCount) return false;
    this.targets[slot] = clamp(weight, 0, 1);
    return true;
  }

  public clearTargets(): void {
    this.targets.fill(0);
  }

  /** Zero-allocation copy of the 7 fixed custom channel targets into typed slots. */
  public syncTargetsFromExpressionMap(map: Readonly<ExpressionStateMap>): void {
    for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
      const slot = this.fixedChannelSlots[i]!;
      if (slot < 0) continue;
      this.targets[slot] = map[CUSTOM_EXPRESSION_CHANNELS[i]!];
    }
  }

  /** Advances all custom springs; writes smoothed values into `values` in place. */
  public step(dt: number, omega: number, zeta: number): boolean {
    let anyMoving = false;
    for (let i = 0; i < this.slotCount; i++) {
      const target = this.targets[i]!;
      const spring = this.springs[i]!;
      const nextVal = clamp(spring.step(target, dt, omega, zeta), 0, 1);
      this.values[i] = nextVal < 0.002 ? 0 : nextVal;
      if (!spring.isSettled(target, 0.01)) {
        anyMoving = true;
      }
    }
    for (let i = this.slotCount; i < MAX_CUSTOM_EXPRESSION_SLOTS; i++) {
      this.values[i] = 0;
    }
    return anyMoving;
  }

  /** Mirrors smoothed custom slot values back into the logical expression map. */
  public writeValuesToExpressionMap(map: ExpressionStateMap): void {
    for (let i = 0; i < CUSTOM_EXPRESSION_CHANNELS.length; i++) {
      const ch = CUSTOM_EXPRESSION_CHANNELS[i]!;
      const slot = this.fixedChannelSlots[i]!;
      map[ch] = slot >= 0 && slot < this.slotCount ? this.values[slot]! : 0;
    }
  }

  public getWeightByName(name: string): number {
    const slot = this.resolveSlot(name);
    return slot >= 0 && slot < this.slotCount ? this.values[slot]! : 0;
  }
}
