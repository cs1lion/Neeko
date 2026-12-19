/**
 * DirectorNet-V1 — zero-dependency TypeScript neural inference runtime.
 *
 * Ships the distilled student model: a CRC char-hash feature vector (96) ->
 * residual hidden (64) -> multi-head plan distribution, plus per-plan hidden
 * prototypes for nearest-plan retrieval. The browser never runs bge-small-zh;
 * the student was distilled from the bge+prosody teacher on the frozen
 * unseen-template-group split (see archived metrics.json).
 *
 * Output contract mirrors the V0 director: a 3-beat sequence
 * (anticipation -> main -> follow-through tail) with hard posture/outfit
 * constraint masking (0% invalid slot emissions).
 */

import type {
  EarDirectiveToken,
  PerformanceFoleyCategory,
  PerformanceGazeToken,
} from '@neeko/protocol';
import type { ChoreographyMotionSlot, ExpressionChannel } from './types.js';
import { weightsJson } from './director-v1-weights.js';

export interface DirectorV1Input {
  readonly line: string;
  /** [valence (-1..1), arousal (0..1), shyness (0..1), fatigue (0..1)] */
  readonly mood: readonly [number, number, number, number];
  readonly seated: boolean;
  readonly workOutfit: boolean;
  /** [listening, speaking, interrupted, proactive] */
  readonly speakerState: readonly [number, number, number, number];
  /** Optional temperature (> 0) + RNG for organic variation. */
  readonly temperature?: number;
  readonly rng?: () => number;
}

export interface DirectorV1Beat {
  readonly phase: 'anticipation' | 'main' | 'tail';
  readonly atMs: number;
  readonly motionSlot: ChoreographyMotionSlot | null;
  readonly expression: ExpressionChannel;
  readonly intensity: number;
  readonly gaze: PerformanceGazeToken;
  readonly ear: EarDirectiveToken;
  readonly foley: PerformanceFoleyCategory | null;
}

export interface DirectorV1Result {
  readonly modelId: string;
  /** Nearest retrieved plan id from the per-plan prototypes. */
  readonly planId: string;
  /** Retrieval confidence in [0, 1] (max cosine over prototypes). */
  readonly planConfidence: number;
  readonly beats: readonly [DirectorV1Beat, DirectorV1Beat, DirectorV1Beat];
  readonly latencyMs: number;
  readonly constraintSafe: boolean;
}

interface WeightsPayload {
  readonly schemaVersion: number;
  readonly modelId: string;
  readonly featDim: number;
  readonly hashDim: number;
  readonly hiddenDim: number;
  readonly vocab: {
    readonly motions: readonly string[];
    readonly exprs: readonly string[];
    readonly gazes: readonly string[];
    readonly ears: readonly string[];
    readonly foleys: readonly string[];
    readonly standOnly: readonly string[];
    readonly workOnly: readonly string[];
  };
  readonly prototypes: Readonly<Record<string, readonly number[]>>;
  readonly layers: Readonly<Record<string, readonly number[] | readonly (readonly number[])[]>>;
  readonly metrics: unknown;
}

const WEIGHTS = weightsJson as unknown as WeightsPayload;
const STAND_ONLY_SET = new Set(WEIGHTS.vocab.standOnly);
const WORK_ONLY_SET = new Set(WEIGHTS.vocab.workOnly);

// Standard IEEE CRC32 (matches Python zlib.crc32 byte-for-byte).
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[i] = c >>> 0;
  }
  return t;
})();

const UTF8_ENC = new TextEncoder();

export function crc32Utf8(str: string): number {
  const bytes = UTF8_ENC.encode(str);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function silu(x: number): number {
  return x / (1 + Math.exp(-x));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function matVec(
  w: readonly (readonly number[])[],
  b: readonly number[],
  x: Float32Array,
  out: Float32Array,
): void {
  const rows = w.length;
  for (let r = 0; r < rows; r += 1) {
    const wr = w[r]!;
    let sum = b[r] ?? 0;
    for (let c = 0; c < wr.length; c += 1) {
      sum += wr[c]! * x[c]!;
    }
    out[r] = sum;
  }
}

function pickIndex(logits: Float32Array, temperature: number, rng: () => number): number {
  const n = logits.length;
  if (temperature <= 1e-4) {
    let best = 0;
    let bestVal = logits[0]!;
    for (let i = 1; i < n; i += 1) {
      if (logits[i]! > bestVal) {
        bestVal = logits[i]!;
        best = i;
      }
    }
    return best;
  }
  let maxL = -Infinity;
  for (let i = 0; i < n; i += 1) if (logits[i]! > maxL) maxL = logits[i]!;
  let sum = 0;
  const probs = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = Math.exp((logits[i]! - maxL) / temperature);
    probs[i] = p;
    sum += p;
  }
  const target = rng() * sum;
  let acc = 0;
  for (let i = 0; i < n; i += 1) {
    acc += probs[i]!;
    if (acc >= target) return i;
  }
  return n - 1;
}

export function featurizeDirectorV1Input(input: DirectorV1Input): Float32Array {
  const feat = new Float32Array(WEIGHTS.featDim);
  const hashDim = WEIGHTS.hashDim;
  const t = input.line.trim();
  const grams: string[] = [];
  for (let i = 0; i < t.length; i += 1) grams.push(t[i]!);
  for (let i = 0; i < t.length - 1; i += 1) grams.push(t.slice(i, i + 2));
  for (let i = 0; i < t.length - 2; i += 1) grams.push(t.slice(i, i + 3));
  if (grams.length > 0) {
    for (const g of grams) {
      const h = crc32Utf8(g) % hashDim;
      const sign = Math.floor(h / 7) % 2 === 0 ? 1 : -1;
      feat[h] = feat[h]! + sign;
    }
    let normSq = 0;
    for (let i = 0; i < hashDim; i += 1) normSq += feat[i]! * feat[i]!;
    const norm = Math.sqrt(normSq);
    if (norm > 1e-6) {
      for (let i = 0; i < hashDim; i += 1) feat[i] = feat[i]! / norm;
    }
  }
  feat[84] = input.mood[0];
  feat[85] = input.mood[1];
  feat[86] = input.mood[2];
  feat[87] = input.mood[3];
  feat[88] = input.seated ? 1 : 0;
  feat[89] = input.workOutfit ? 1 : 0;
  feat[90] = input.speakerState[0];
  feat[91] = input.speakerState[1];
  feat[92] = input.speakerState[2];
  feat[93] = input.speakerState[3];
  feat[94] = Math.min(1, t.length / 24);
  feat[95] = /[？?]/.test(t) ? 1 : (t.includes('…') || t.includes('...') ? 0.5 : 0);
  return feat;
}

function maskMotionLogits(logits: Float32Array, seated: boolean, workOutfit: boolean): void {
  const motions = WEIGHTS.vocab.motions;
  for (let i = 0; i < motions.length; i += 1) {
    const slot = motions[i]!;
    if ((seated && STAND_ONLY_SET.has(slot)) || (!workOutfit && WORK_ONLY_SET.has(slot))) {
      logits[i] = -1e9;
    }
  }
}

function toMotionOrNull(name: string): ChoreographyMotionSlot | null {
  return name === 'none' ? null : (name as ChoreographyMotionSlot);
}

function toFoleyOrNull(name: string): PerformanceFoleyCategory | null {
  return name === 'none' ? null : (name as PerformanceFoleyCategory);
}

// Pre-allocated buffers to keep steady-state inference allocation-minimal.
const HID_1 = new Float32Array(WEIGHTS.hiddenDim);
const HID_2 = new Float32Array(WEIGHTS.hiddenDim);

function headLogits(layers: WeightsPayload['layers'], key: string, hidden: Float32Array, out: Float32Array): void {
  const w = layers[`heads.${key}.weight`] as number[][];
  const b = layers[`heads.${key}.bias`] as number[];
  matVec(w, b, hidden, out);
}

/**
 * Predict a 3-beat performance plan for one utterance. Pure and synchronous;
 * safe to call off the render hot path (e.g. on a new line / cue arrival).
 */
export function predictDirectorV1(input: DirectorV1Input): DirectorV1Result {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const L = WEIGHTS.layers;
  const x = featurizeDirectorV1Input(input);
  const temp = input.temperature ?? 0;
  const rng = input.rng ?? Math.random;

  matVec(L['fc1.weight'] as number[][], L['fc1.bias'] as number[], x, HID_1);
  for (let i = 0; i < HID_1.length; i += 1) HID_1[i] = silu(HID_1[i]!);
  matVec(L['fc2.weight'] as number[][], L['fc2.bias'] as number[], HID_1, HID_2);
  for (let i = 0; i < HID_2.length; i += 1) HID_2[i] = HID_1[i]! + silu(HID_2[i]!);

  const V = WEIGHTS.vocab;
  const runHead = (key: string, size: number): Float32Array => {
    const out = new Float32Array(size);
    headLogits(L, key, HID_2, out);
    return out;
  };

  const mainMotionLogits = runHead('motion', V.motions.length);
  maskMotionLogits(mainMotionLogits, input.seated, input.workOutfit);
  const tailMotionLogits = runHead('tail_motion', V.motions.length);
  maskMotionLogits(tailMotionLogits, input.seated, input.workOutfit);

  const intensityLogit = (L['h_intensity.weight'] as number[][])[0]!.reduce(
    (acc, w, c) => acc + w * HID_2[c]!,
    (L['h_intensity.bias'] as number[])[0] ?? 0,
  );
  const antiLeadLogit = (L['h_antilead.weight'] as number[][])[0]!.reduce(
    (acc, w, c) => acc + w * HID_2[c]!,
    (L['h_antilead.bias'] as number[])[0] ?? 0,
  );
  const leadMs = -Math.round(40 + sigmoid(antiLeadLogit) * 100);
  const mainIntensity = Math.round(sigmoid(intensityLogit) * 100) / 100;

  const mainMotionName = V.motions[pickIndex(mainMotionLogits, temp, rng)]!;
  const tailMotionName = V.motions[pickIndex(tailMotionLogits, temp, rng)]!;

  const mainExpr = V.exprs[pickIndex(runHead('expr', V.exprs.length), temp, rng)]! as ExpressionChannel;
  const tailExpr = V.exprs[pickIndex(runHead('tail_expr', V.exprs.length), temp, rng)]! as ExpressionChannel;

  const antiBeat: DirectorV1Beat = {
    phase: 'anticipation',
    atMs: leadMs,
    motionSlot: null,
    expression: mainExpr,
    intensity: Math.max(0.35, Math.round(mainIntensity * 0.72 * 100) / 100),
    gaze: V.gazes[pickIndex(runHead('anti_gaze', V.gazes.length), temp, rng)]! as PerformanceGazeToken,
    ear: V.ears[pickIndex(runHead('anti_ear', V.ears.length), temp, rng)]! as EarDirectiveToken,
    foley: null,
  };

  const mainBeat: DirectorV1Beat = {
    phase: 'main',
    atMs: 0,
    motionSlot: toMotionOrNull(mainMotionName),
    expression: mainExpr,
    intensity: mainIntensity,
    gaze: V.gazes[pickIndex(runHead('gaze', V.gazes.length), temp, rng)]! as PerformanceGazeToken,
    ear: V.ears[pickIndex(runHead('ear', V.ears.length), temp, rng)]! as EarDirectiveToken,
    foley: toFoleyOrNull(V.foleys[pickIndex(runHead('foley', V.foleys.length), temp, rng)]!),
  };

  const tailBeat: DirectorV1Beat = {
    phase: 'tail',
    atMs: 1650,
    motionSlot: toMotionOrNull(tailMotionName),
    expression: tailExpr,
    intensity: Math.max(0.3, Math.round(mainIntensity * 0.76 * 100) / 100),
    gaze: V.gazes[pickIndex(runHead('tail_gaze', V.gazes.length), temp, rng)]! as PerformanceGazeToken,
    ear: V.ears[pickIndex(runHead('tail_ear', V.ears.length), temp, rng)]! as EarDirectiveToken,
    foley: null,
  };

  // Nearest-plan retrieval by cosine in student hidden space.
  let bestPlan = Object.keys(WEIGHTS.prototypes)[0]!;
  let bestSim = -Infinity;
  const hNorm = Math.sqrt(HID_2.reduce((a, v) => a + v * v, 0)) || 1;
  for (const [plan, proto] of Object.entries(WEIGHTS.prototypes)) {
    let dot = 0;
    for (let c = 0; c < proto.length; c += 1) dot += HID_2[c]! * proto[c]!;
    const pNorm = Math.sqrt(proto.reduce((a, v) => a + v * v, 0)) || 1;
    const sim = dot / (hNorm * pNorm);
    if (sim > bestSim) {
      bestSim = sim;
      bestPlan = plan;
    }
  }
  const planConfidence = Math.round(((bestSim + 1) / 2) * 100) / 100;

  const viol =
    (input.seated && (STAND_ONLY_SET.has(mainMotionName) || STAND_ONLY_SET.has(tailMotionName))) ||
    (!input.workOutfit && (WORK_ONLY_SET.has(mainMotionName) || WORK_ONLY_SET.has(tailMotionName)));

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    modelId: WEIGHTS.modelId,
    planId: bestPlan,
    planConfidence,
    beats: [antiBeat, mainBeat, tailBeat],
    latencyMs: Math.max(0, t1 - t0),
    constraintSafe: !viol,
  };
}
