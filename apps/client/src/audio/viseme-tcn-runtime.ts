/**
 * Zero-dependency Causal Dilated TCN runtime for Viseme TCN V2.
 *
 * SchemaVersion 2 contract (released THCHS-30 V2 / Fish-adapted weights):
 *  - 21-d per-frame features (20 log-mel + 1 RMS gate)
 *  - 1x1 projection -> 5 causal residual Conv1d blocks (kernel 3, dilations
 *    [1,2,4,8,16], GroupNorm 4 groups) -> two heads
 *  - `head_vis`: 6-class viseme logits [closed, aa, ih, ou, ee, oh]
 *  - `head_open`: 1-D sigmoid openness gate
 *
 * Weight keys match the exported JSON: proj.weight/bias, b1..b5.conv.weight/bias,
 * b1..b5.norm.weight/bias, head_vis.weight/bias, head_open.weight/bias.
 * Conv weight layout: [out][in][k] (matches the Python export).
 *
 * GroupNorm follows the trained Python model: statistics are pooled over each
 * channel group AND the whole evaluated window (channel group x frames), not
 * per frame. `forwardSequence` reproduces the utterance-level Python forward;
 * the streaming wrapper buffers a short causal window and evaluates the same
 * batched forward over it.
 */

import { TCN_FEATURE_DIMS } from './viseme-tcn-features.js';
import type { VisemeWeightMap, VowelViseme } from '../engine/types.js';

export const TCN_V2_CLASSES = ['closed', 'aa', 'ih', 'ou', 'ee', 'oh'] as const;
export type TcnV2Class = (typeof TCN_V2_CLASSES)[number];

export interface VisemeTcnV2Weights {
  readonly schemaVersion: 2;
  readonly modelId: string;
  readonly sampleRateHz: number;
  readonly fftSize: number;
  readonly hopSize: number;
  readonly numMelFilters: number;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly classes: readonly string[];
  readonly hiddenDim: number;
  readonly dilations: readonly number[];
  readonly stateDict: Readonly<Record<string, unknown>>;
}

export interface VisemeTcnV2FrameOutput {
  /** P(closed) from the 6-class softmax, in [0, 1]. */
  readonly closedProb: number;
  /** Sigmoid openness gate, in [0, 1]. */
  readonly openness: number;
  /** Full 6-class softmax probabilities, index-aligned with `classes`. */
  readonly probs: readonly number[];
  /** Five-vowel viseme weights (vowel prob * openness). */
  readonly weights: VisemeWeightMap;
  /** Argmax viseme class (includes `closed`), index-aligned with `classes`. */
  readonly dominant: TcnV2Class | 'sil';
}

type ConvWeight = number[][][];
type VecWeight = number[];

interface BlockTensor {
  convWeight: ConvWeight;
  convBias: VecWeight;
  normWeight: VecWeight;
  normBias: VecWeight;
}

/** Max frames buffered for the streaming wrapper / offline forward. */
const STREAM_WINDOW = 128;
const NORM_EPS = 1e-5;

function asConvWeight(v: unknown, key: string): ConvWeight {
  if (!Array.isArray(v) || v.length === 0 || !Array.isArray(v[0])) {
    throw new Error(`Invalid conv weight for ${key}`);
  }
  return v as ConvWeight;
}

function asVecWeight(v: unknown, key: string): VecWeight {
  if (!Array.isArray(v) || v.length === 0) {
    throw new Error(`Invalid vector weight for ${key}`);
  }
  return v as VecWeight;
}

/** Validate a parsed schemaVersion 2 weights payload; throws on contract mismatch. */
export function parseVisemeTcnV2Weights(json: unknown): VisemeTcnV2Weights {
  if (typeof json !== 'object' || json === null) {
    throw new Error('VisemeTcnV2 weights must be an object');
  }
  const w = json as Partial<VisemeTcnV2Weights>;
  if (w.schemaVersion !== 2) {
    throw new Error(`Unsupported schemaVersion: ${String(w.schemaVersion)} (expected 2)`);
  }
  const classes = w.classes;
  if (!Array.isArray(classes) || classes.length !== TCN_V2_CLASSES.length) {
    throw new Error('VisemeTcnV2 weights must declare 6 classes');
  }
  for (let i = 0; i < TCN_V2_CLASSES.length; i += 1) {
    if (classes[i] !== TCN_V2_CLASSES[i]) {
      throw new Error(`Class order mismatch at ${i}: ${String(classes[i])}`);
    }
  }
  const hiddenDim = w.hiddenDim;
  if (typeof hiddenDim !== 'number' || !Number.isFinite(hiddenDim) || hiddenDim <= 0) {
    throw new Error('VisemeTcnV2 weights require a positive hiddenDim');
  }
  const dilations = w.dilations;
  if (!Array.isArray(dilations) || dilations.length !== 5) {
    throw new Error('VisemeTcnV2 weights require 5 dilations');
  }
  const sd = w.stateDict;
  if (typeof sd !== 'object' || sd === null) {
    throw new Error('VisemeTcnV2 weights require a stateDict');
  }
  const required = [
    'proj.weight', 'proj.bias',
    'head_vis.weight', 'head_vis.bias',
    'head_open.weight', 'head_open.bias',
  ];
  for (let b = 1; b <= 5; b += 1) {
    required.push(`b${b}.conv.weight`, `b${b}.conv.bias`, `b${b}.norm.weight`, `b${b}.norm.bias`);
  }
  for (const key of required) {
    if (!(key in sd)) throw new Error(`Missing stateDict key: ${key}`);
  }
  return w as VisemeTcnV2Weights;
}

function silu(x: number): number {
  return x / (1 + Math.exp(-x));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

interface Scratch {
  /** Hidden activations, [T][hid]. */
  h: Float32Array;
  /** Conv pre-norm activations, [T][hid]. */
  c: Float32Array;
  /** Normalized activations, [T][hid]. */
  n: Float32Array;
  visLogits: Float32Array;
  openOut: Float32Array;
}

/**
 * Causal TCN V2 evaluator. `forwardSequence` mirrors the Python utterance-level
 * forward; the streaming `step` keeps a short causal window and runs the same
 * batched forward over it.
 */
export class StreamingVisemeTcnV2 {
  private readonly weights: VisemeTcnV2Weights;
  private readonly hid: number;
  private readonly blocks: BlockTensor[];
  private readonly projW: ConvWeight;
  private readonly projB: VecWeight;
  private readonly visW: ConvWeight;
  private readonly visB: VecWeight;
  private readonly openW: ConvWeight;
  private readonly openB: VecWeight;
  private readonly scratch: Scratch;

  // Streaming window ring.
  private readonly featRing: Float32Array;
  private ringPos = 0;
  private ringCount = 0;
  private last: VisemeTcnV2FrameOutput | null = null;
  private readonly weightsOut: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

  constructor(weights: VisemeTcnV2Weights) {
    this.weights = weights;
    this.hid = weights.hiddenDim;
    const sd = weights.stateDict;
    this.projW = asConvWeight(sd['proj.weight'], 'proj.weight');
    this.projB = asVecWeight(sd['proj.bias'], 'proj.bias');
    this.visW = asConvWeight(sd['head_vis.weight'], 'head_vis.weight');
    this.visB = asVecWeight(sd['head_vis.bias'], 'head_vis.bias');
    this.openW = asConvWeight(sd['head_open.weight'], 'head_open.weight');
    this.openB = asVecWeight(sd['head_open.bias'], 'head_open.bias');
    this.blocks = [];
    for (let b = 1; b <= 5; b += 1) {
      this.blocks.push({
        convWeight: asConvWeight(sd[`b${b}.conv.weight`], `b${b}.conv.weight`),
        convBias: asVecWeight(sd[`b${b}.conv.bias`], `b${b}.conv.bias`),
        normWeight: asVecWeight(sd[`b${b}.norm.weight`], `b${b}.norm.weight`),
        normBias: asVecWeight(sd[`b${b}.norm.bias`], `b${b}.norm.bias`),
      });
    }
    this.scratch = {
      h: new Float32Array(STREAM_WINDOW * this.hid),
      c: new Float32Array(STREAM_WINDOW * this.hid),
      n: new Float32Array(STREAM_WINDOW * this.hid),
      visLogits: new Float32Array(TCN_V2_CLASSES.length),
      openOut: new Float32Array(1),
    };
    this.featRing = new Float32Array(STREAM_WINDOW * TCN_FEATURE_DIMS);
  }

  public reset(): void {
    this.featRing.fill(0);
    this.ringPos = 0;
    this.ringCount = 0;
    this.last = null;
  }

  /** Run the full utterance-level forward over an explicit frame sequence. */
  public forwardSequence(features: readonly (readonly number[])[]): VisemeTcnV2FrameOutput[] {
    const T = features.length;
    if (T > STREAM_WINDOW) {
      throw new Error(`Sequence length ${T} exceeds streaming window ${STREAM_WINDOW}`);
    }
    const feats: number[][] = features.map((f) => f.slice());
    const results: VisemeTcnV2FrameOutput[] = [];
    this.run(feats, T, results);
    return results;
  }

  /**
   * Step the causal evaluator by one 21-d feature frame. The frame is buffered
   * into a short window; the batched forward runs over that window and the most
   * recent frame output is returned.
   */
  public step(features: Float32Array | readonly number[]): VisemeTcnV2FrameOutput {
    if (features.length !== TCN_FEATURE_DIMS) {
      throw new Error(`Expected ${TCN_FEATURE_DIMS} features, got ${features.length}`);
    }
    const slot = this.ringPos * TCN_FEATURE_DIMS;
    for (let i = 0; i < TCN_FEATURE_DIMS; i += 1) {
      this.featRing[slot + i] = features[i]!;
    }
    this.ringPos = (this.ringPos + 1) % STREAM_WINDOW;
    this.ringCount = Math.min(this.ringCount + 1, STREAM_WINDOW);

    const feats: number[][] = [];
    for (let k = 0; k < this.ringCount; k += 1) {
      const idx = (this.ringPos - this.ringCount + k + STREAM_WINDOW * 2) % STREAM_WINDOW;
      feats.push(Array.from(this.featRing.subarray(idx * TCN_FEATURE_DIMS, (idx + 1) * TCN_FEATURE_DIMS)));
    }
    const results: VisemeTcnV2FrameOutput[] = [];
    this.run(feats, this.ringCount, results);
    this.last = results[results.length - 1]!;
    return this.last;
  }

  private run(feats: number[][], T: number, out: VisemeTcnV2FrameOutput[]): void {
    const hid = this.hid;
    const sc = this.scratch;

    // Projection: h[t][o] = projB[o] + Σ_i projW[o][i][0]·feat[t][i]
    for (let t = 0; t < T; t += 1) {
      const f = feats[t]!;
      const hOff = t * hid;
      for (let o = 0; o < hid; o += 1) {
        const wo = this.projW[o]!;
        let sum = this.projB[o]!;
        for (let i = 0; i < TCN_FEATURE_DIMS; i += 1) {
          sum += wo[i]![0]! * f[i]!;
        }
        sc.h[hOff + o] = sum;
      }
    }

    for (let bi = 0; bi < this.blocks.length; bi += 1) {
      const block = this.blocks[bi]!;
      const dilation = this.weights.dilations[bi]!;
      const convW = block.convWeight;
      const convB = block.convBias;
      const normW = block.normWeight;
      const normB = block.normBias;

      // Causal conv over the window; past frames outside the window are zero-padded.
      for (let t = 0; t < T; t += 1) {
        const t0 = t - 2 * dilation;
        const t1 = t - dilation;
        for (let o = 0; o < hid; o += 1) {
          const wo = convW[o]!;
          let sum = convB[o]!;
          for (let i = 0; i < hid; i += 1) {
            const woi = wo[i]!;
            const h0 = t0 >= 0 ? sc.h[t0 * hid + i]! : 0;
            const h1 = t1 >= 0 ? sc.h[t1 * hid + i]! : 0;
            const h2 = sc.h[t * hid + i]!;
            sum += woi[0]! * h0 + woi[1]! * h1 + woi[2]! * h2;
          }
          sc.c[t * hid + o] = sum;
        }
      }

      // GroupNorm pooled over channel group x frames (matches Python GroupNorm).
      const groups = 4;
      const groupSize = hid / groups;
      for (let g = 0; g < groups; g += 1) {
        const start = g * groupSize;
        const end = start + groupSize;
        let mean = 0;
        const nCells = T * groupSize;
        for (let t = 0; t < T; t += 1) {
          for (let i = start; i < end; i += 1) mean += sc.c[t * hid + i]!;
        }
        mean /= nCells;
        let varSum = 0;
        for (let t = 0; t < T; t += 1) {
          for (let i = start; i < end; i += 1) {
            const d = sc.c[t * hid + i]! - mean;
            varSum += d * d;
          }
        }
        const invStd = 1 / Math.sqrt(varSum / nCells + NORM_EPS);
        for (let t = 0; t < T; t += 1) {
          for (let i = start; i < end; i += 1) {
            sc.n[t * hid + i] = (sc.c[t * hid + i]! - mean) * invStd * normW[i]! + normB[i]!;
          }
        }
      }

      // Residual + silu.
      for (let t = 0; t < T; t += 1) {
        for (let i = 0; i < hid; i += 1) {
          sc.h[t * hid + i] = sc.h[t * hid + i]! + silu(sc.n[t * hid + i]!);
        }
      }
    }

    // Heads per frame.
    for (let t = 0; t < T; t += 1) {
      const hOff = t * hid;
      let maxL = -Infinity;
      for (let o = 0; o < TCN_V2_CLASSES.length; o += 1) {
        const wo = this.visW[o]!;
        let sum = this.visB[o]!;
        for (let i = 0; i < hid; i += 1) sum += wo[i]![0]! * sc.h[hOff + i]!;
        sc.visLogits[o] = sum;
        if (sum > maxL) maxL = sum;
      }
      let openSum = this.openB[0]!;
      for (let i = 0; i < hid; i += 1) openSum += this.openW[0]![i]![0]! * sc.h[hOff + i]!;
      const openness = sigmoid(openSum);

      let expSum = 0;
      for (let o = 0; o < TCN_V2_CLASSES.length; o += 1) {
        const e = Math.exp(sc.visLogits[o]! - maxL);
        sc.visLogits[o] = e;
        expSum += e;
      }
      const invSum = 1 / expSum;
      const probs = new Array<number>(TCN_V2_CLASSES.length);
      for (let o = 0; o < TCN_V2_CLASSES.length; o += 1) {
        probs[o] = sc.visLogits[o]! * invSum;
      }
      const closedProb = probs[0]!;

      const vowels: readonly VowelViseme[] = ['aa', 'ih', 'ou', 'ee', 'oh'];
      let bestIdx = 0;
      let bestVal = -1;
      for (let v = 0; v < vowels.length; v += 1) {
        const p = probs[v + 1]!;
        this.weightsOut[vowels[v]!] = p * openness;
        if (p > bestVal) {
          bestVal = p;
          bestIdx = v;
        }
      }
      let topIdx = 0;
      let topVal = probs[0]!;
      for (let o = 1; o < TCN_V2_CLASSES.length; o += 1) {
        if (probs[o]! > topVal) {
          topVal = probs[o]!;
          topIdx = o;
        }
      }
      const dominant: TcnV2Class = TCN_V2_CLASSES[topIdx]!;
      out.push({
        closedProb,
        openness,
        probs,
        weights: { ...this.weightsOut },
        dominant,
      });
    }
  }
}
