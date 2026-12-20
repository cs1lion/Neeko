/**
 * Zero-dependency Causal O(1) streaming runtime for Viseme Causal V3 (R10/B2).
 *
 * SchemaVersion 3 contract (Fish-adapted causal model):
 *  - 21-d per-frame features (20 log-mel + 1 RMS gate)
 *  - 1x1 projection -> 3 causal residual Conv1d blocks (kernel 3, dilations
 *    [1,2,4], LayerNorm over the hidden dim, per frame) -> two heads
 *  - `head_vis`: 6-class viseme logits [closed, aa, ih, ou, ee, oh]
 *  - `head_open`: 1-D sigmoid openness gate
 *
 * Weight keys match the exported JSON: proj.weight/bias, b1..b3.conv.weight/bias,
 * b1..b3.norm.weight/bias, head_vis.weight/bias, head_open.weight/bias.
 * Conv weight layout: [out][in][k] (matches the Python export).
 *
 * LayerNorm follows the trained Python model: statistics are pooled over the
 * hidden dim for the current frame only (per-frame, not cross-frame).
 */

import { CAUSAL_FEATURE_DIMS } from './viseme-causal-features.js';
import type { VisemeWeightMap, VowelViseme } from '../engine/types.js';

export const CAUSAL_V3_CLASSES = ['closed', 'aa', 'ih', 'ou', 'ee', 'oh'] as const;
export type CausalV3Class = (typeof CAUSAL_V3_CLASSES)[number];

export interface VisemeCausalV3Weights {
  readonly schemaVersion: 3;
  readonly modelId: string;
  readonly sampleRateHz: number;
  readonly fftSize: number;
  readonly hopSize: number;
  readonly numMelFilters: number;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly classes: readonly string[];
  readonly hiddenDim: number;
  readonly nBlocks: number;
  readonly dilations: readonly number[];
  readonly params: number;
  readonly stateDict: Readonly<Record<string, unknown>>;
}

export interface VisemeCausalV3FrameOutput {
  /** P(closed) from the 6-class softmax, in [0, 1]. */
  readonly closedProb: number;
  /** Sigmoid openness gate, in [0, 1]. */
  readonly openness: number;
  /** Largest single-class softmax probability, in [0, 1] (confidence cue). */
  readonly maxClassProb: number;
  /** Full 6-class softmax probabilities, index-aligned with `classes`. */
  readonly probs: readonly number[];
  /** Five-vowel viseme weights (vowel prob * openness). */
  readonly weights: VisemeWeightMap;
  /** Argmax viseme class (includes `closed`), index-aligned with `classes`. */
  readonly dominant: CausalV3Class;
}

type ConvWeight = number[][][];
type VecWeight = number[];

interface BlockTensor {
  convWeight: Float32Array;
  convBias: Float32Array;
  normWeight: Float32Array;
  normBias: Float32Array;
}

/** Max frames supported by offline `forwardSequence`. */
const MAX_SEQUENCE_WINDOW = 128;
/** Causal streaming ring for `step()` (receptive field <= 8 frames for dilation 4). */
const STREAM_STEP_WINDOW = 16;
const NORM_EPS = 1e-5;
const VOWELS: readonly VowelViseme[] = ['aa', 'ih', 'ou', 'ee', 'oh'];

function packConv1x1(w: ConvWeight, outDim: number, inDim: number): Float32Array {
  const flat = new Float32Array(outDim * inDim);
  for (let o = 0; o < outDim; o += 1) {
    const wo = w[o]!;
    const off = o * inDim;
    for (let i = 0; i < inDim; i += 1) {
      flat[off + i] = wo[i]![0]!;
    }
  }
  return flat;
}

function packConvK3(w: ConvWeight, outDim: number, inDim: number): Float32Array {
  const flat = new Float32Array(outDim * inDim * 3);
  for (let o = 0; o < outDim; o += 1) {
    const wo = w[o]!;
    const oOff = o * inDim * 3;
    for (let i = 0; i < inDim; i += 1) {
      const woi = wo[i]!;
      const idx = oOff + i * 3;
      flat[idx] = woi[0]!;
      flat[idx + 1] = woi[1]!;
      flat[idx + 2] = woi[2]!;
    }
  }
  return flat;
}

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

/** Validate a parsed schemaVersion 3 weights payload; throws on contract mismatch. */
export function parseVisemeCausalV3Weights(json: unknown): VisemeCausalV3Weights {
  if (typeof json !== 'object' || json === null) {
    throw new Error('VisemeCausalV3 weights must be an object');
  }
  const w = json as Partial<VisemeCausalV3Weights>;
  if (w.schemaVersion !== 3) {
    throw new Error(`Unsupported schemaVersion: ${String(w.schemaVersion)} (expected 3)`);
  }
  const classes = w.classes;
  if (!Array.isArray(classes) || classes.length !== CAUSAL_V3_CLASSES.length) {
    throw new Error('VisemeCausalV3 weights must declare 6 classes');
  }
  for (let i = 0; i < CAUSAL_V3_CLASSES.length; i += 1) {
    if (classes[i] !== CAUSAL_V3_CLASSES[i]) {
      throw new Error(`Class order mismatch at ${i}: ${String(classes[i])}`);
    }
  }
  const hiddenDim = w.hiddenDim;
  if (typeof hiddenDim !== 'number' || !Number.isFinite(hiddenDim) || hiddenDim <= 0) {
    throw new Error('VisemeCausalV3 weights require a positive hiddenDim');
  }
  const nBlocks = w.nBlocks;
  if (typeof nBlocks !== 'number' || nBlocks !== 3) {
    throw new Error(`VisemeCausalV3 weights require nBlocks=3, got ${String(nBlocks)}`);
  }
  const dilations = w.dilations;
  if (!Array.isArray(dilations) || dilations.length !== 3) {
    throw new Error('VisemeCausalV3 weights require 3 dilations');
  }
  const sd = w.stateDict;
  if (typeof sd !== 'object' || sd === null) {
    throw new Error('VisemeCausalV3 weights require a stateDict');
  }
  const required = [
    'proj.weight', 'proj.bias',
    'head_vis.weight', 'head_vis.bias',
    'head_open.weight', 'head_open.bias',
  ];
  for (let b = 1; b <= nBlocks; b += 1) {
    required.push(`b${b}.conv.weight`, `b${b}.conv.bias`, `b${b}.norm.weight`, `b${b}.norm.bias`);
  }
  for (const key of required) {
    if (!(key in sd)) throw new Error(`Missing stateDict key: ${key}`);
  }
  return w as VisemeCausalV3Weights;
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
}

/**
 * Causal V3 evaluator. `forwardSequence` mirrors the Python utterance-level
 * forward; the streaming `step` keeps a short causal ring and runs the same
 * batched forward over it.
 */
export class StreamingVisemeCausalV3 {
  private readonly weights: VisemeCausalV3Weights;
  private readonly hid: number;
  private readonly blocks: BlockTensor[];
  private readonly projW: Float32Array;
  private readonly projB: Float32Array;
  private readonly visW: Float32Array;
  private readonly visB: Float32Array;
  private readonly openW: Float32Array;
  private readonly openB: number;
  private readonly scratch: Scratch;

  // Streaming ring (length STREAM_STEP_WINDOW) and contiguous scratch buffers.
  private readonly featRing: Float32Array;
  private readonly stepFeatBuf: Float32Array;
  private readonly seqFeatBuf: Float32Array;
  private ringPos = 0;
  private ringCount = 0;
  private readonly weightsOut: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private readonly stepProbs: number[] = new Array<number>(CAUSAL_V3_CLASSES.length).fill(0);
  private readonly stepOutput: {
    closedProb: number;
    openness: number;
    maxClassProb: number;
    probs: readonly number[];
    weights: VisemeWeightMap;
    dominant: CausalV3Class;
  };

  constructor(weights: VisemeCausalV3Weights) {
    this.weights = weights;
    this.hid = weights.hiddenDim;
    const sd = weights.stateDict;
    const rawProjW = asConvWeight(sd['proj.weight'], 'proj.weight');
    this.projW = packConv1x1(rawProjW, this.hid, CAUSAL_FEATURE_DIMS);
    this.projB = Float32Array.from(asVecWeight(sd['proj.bias'], 'proj.bias'));
    const rawVisW = asConvWeight(sd['head_vis.weight'], 'head_vis.weight');
    this.visW = packConv1x1(rawVisW, CAUSAL_V3_CLASSES.length, this.hid);
    this.visB = Float32Array.from(asVecWeight(sd['head_vis.bias'], 'head_vis.bias'));
    const rawOpenW = asConvWeight(sd['head_open.weight'], 'head_open.weight');
    this.openW = new Float32Array(this.hid);
    for (let i = 0; i < this.hid; i += 1) {
      this.openW[i] = rawOpenW[0]![i]![0]!;
    }
    this.openB = asVecWeight(sd['head_open.bias'], 'head_open.bias')[0]!;
    this.blocks = [];
    for (let b = 1; b <= weights.nBlocks; b += 1) {
      const rawConvW = asConvWeight(sd[`b${b}.conv.weight`], `b${b}.conv.weight`);
      this.blocks.push({
        convWeight: packConvK3(rawConvW, this.hid, this.hid),
        convBias: Float32Array.from(asVecWeight(sd[`b${b}.conv.bias`], `b${b}.conv.bias`)),
        normWeight: Float32Array.from(asVecWeight(sd[`b${b}.norm.weight`], `b${b}.norm.weight`)),
        normBias: Float32Array.from(asVecWeight(sd[`b${b}.norm.bias`], `b${b}.norm.bias`)),
      });
    }
    this.scratch = {
      h: new Float32Array(MAX_SEQUENCE_WINDOW * this.hid),
      c: new Float32Array(MAX_SEQUENCE_WINDOW * this.hid),
      n: new Float32Array(MAX_SEQUENCE_WINDOW * this.hid),
      visLogits: new Float32Array(CAUSAL_V3_CLASSES.length),
    };
    this.featRing = new Float32Array(STREAM_STEP_WINDOW * CAUSAL_FEATURE_DIMS);
    this.stepFeatBuf = new Float32Array(STREAM_STEP_WINDOW * CAUSAL_FEATURE_DIMS);
    this.seqFeatBuf = new Float32Array(MAX_SEQUENCE_WINDOW * CAUSAL_FEATURE_DIMS);
    this.stepOutput = {
      closedProb: 0,
      openness: 0,
      maxClassProb: 0,
      probs: this.stepProbs,
      weights: this.weightsOut,
      dominant: 'closed',
    };
  }

  public reset(): void {
    this.featRing.fill(0);
    this.ringPos = 0;
    this.ringCount = 0;
    this.stepProbs.fill(0);
    this.weightsOut.aa = 0;
    this.weightsOut.ih = 0;
    this.weightsOut.ou = 0;
    this.weightsOut.ee = 0;
    this.weightsOut.oh = 0;
    this.stepOutput.closedProb = 0;
    this.stepOutput.openness = 0;
    this.stepOutput.maxClassProb = 0;
    this.stepOutput.dominant = 'closed';
  }

  /** Run the full utterance-level forward over an explicit frame sequence. */
  public forwardSequence(features: readonly (readonly number[] | Float32Array)[]): VisemeCausalV3FrameOutput[] {
    const T = features.length;
    if (T > MAX_SEQUENCE_WINDOW) {
      throw new Error(`Sequence length ${T} exceeds streaming window ${MAX_SEQUENCE_WINDOW}`);
    }
    for (let t = 0; t < T; t += 1) {
      const f = features[t]!;
      const off = t * CAUSAL_FEATURE_DIMS;
      for (let i = 0; i < CAUSAL_FEATURE_DIMS; i += 1) {
        this.seqFeatBuf[off + i] = f[i]!;
      }
    }
    this.runBackbone(this.seqFeatBuf, T);
    const results = new Array<VisemeCausalV3FrameOutput>(T);
    for (let t = 0; t < T; t += 1) {
      const probs = new Array<number>(CAUSAL_V3_CLASSES.length);
      const weights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      const meta = this.evalHeadAt(t, probs, weights);
      results[t] = {
        closedProb: meta.closedProb,
        openness: meta.openness,
        maxClassProb: meta.maxClassProb,
        probs,
        weights,
        dominant: meta.dominant,
      };
    }
    return results;
  }

  /**
   * Step the causal evaluator by one 21-d feature frame. Runs zero-allocation
   * packed-Float32Array inference over the causal ring buffer and returns a
   * reused frame output object (read before the next `step` call).
   */
  public step(features: Float32Array | readonly number[]): VisemeCausalV3FrameOutput {
    if (features.length !== CAUSAL_FEATURE_DIMS) {
      throw new Error(`Expected ${CAUSAL_FEATURE_DIMS} features, got ${features.length}`);
    }
    const slot = this.ringPos * CAUSAL_FEATURE_DIMS;
    for (let i = 0; i < CAUSAL_FEATURE_DIMS; i += 1) {
      this.featRing[slot + i] = features[i]!;
    }
    this.ringPos = (this.ringPos + 1) % STREAM_STEP_WINDOW;
    this.ringCount = Math.min(this.ringCount + 1, STREAM_STEP_WINDOW);

    const count = this.ringCount;
    for (let k = 0; k < count; k += 1) {
      const idx = (this.ringPos - count + k + STREAM_STEP_WINDOW * 2) % STREAM_STEP_WINDOW;
      const srcOff = idx * CAUSAL_FEATURE_DIMS;
      const dstOff = k * CAUSAL_FEATURE_DIMS;
      for (let i = 0; i < CAUSAL_FEATURE_DIMS; i += 1) {
        this.stepFeatBuf[dstOff + i] = this.featRing[srcOff + i]!;
      }
    }
    this.runBackbone(this.stepFeatBuf, count);
    const meta = this.evalHeadAt(count - 1, this.stepProbs, this.weightsOut);
    this.stepOutput.closedProb = meta.closedProb;
    this.stepOutput.openness = meta.openness;
    this.stepOutput.maxClassProb = meta.maxClassProb;
    this.stepOutput.dominant = meta.dominant;
    return this.stepOutput;
  }

  private runBackbone(feats: Float32Array, T: number): void {
    const hid = this.hid;
    const sc = this.scratch;
    const h = sc.h;
    const c = sc.c;
    const n = sc.n;

    // Projection: h[t][o] = projB[o] + Σ_i projW[o][i]·feat[t][i]
    for (let t = 0; t < T; t += 1) {
      const fOff = t * CAUSAL_FEATURE_DIMS;
      const hOff = t * hid;
      for (let o = 0; o < hid; o += 1) {
        const wOff = o * CAUSAL_FEATURE_DIMS;
        let sum = this.projB[o]!;
        for (let i = 0; i < CAUSAL_FEATURE_DIMS; i += 1) {
          sum += this.projW[wOff + i]! * feats[fOff + i]!;
        }
        h[hOff + o] = sum;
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
        const h0Off = t0 * hid;
        const h1Off = t1 * hid;
        const h2Off = t * hid;
        for (let o = 0; o < hid; o += 1) {
          const oOff = o * hid * 3;
          let sum = convB[o]!;
          for (let i = 0; i < hid; i += 1) {
            const wIdx = oOff + i * 3;
            const h0 = t0 >= 0 ? h[h0Off + i]! : 0;
            const h1 = t1 >= 0 ? h[h1Off + i]! : 0;
            const h2 = h[h2Off + i]!;
            sum += convW[wIdx]! * h0 + convW[wIdx + 1]! * h1 + convW[wIdx + 2]! * h2;
          }
          c[h2Off + o] = sum;
        }
      }

      // LayerNorm pooled over the hidden dim, per frame (matches Python LayerNorm).
      for (let t = 0; t < T; t += 1) {
        const row = t * hid;
        let mean = 0;
        for (let i = 0; i < hid; i += 1) mean += c[row + i]!;
        mean /= hid;
        let varSum = 0;
        for (let i = 0; i < hid; i += 1) {
          const d = c[row + i]! - mean;
          varSum += d * d;
        }
        const invStd = 1 / Math.sqrt(varSum / hid + NORM_EPS);
        for (let i = 0; i < hid; i += 1) {
          n[row + i] = (c[row + i]! - mean) * invStd * normW[i]! + normB[i]!;
        }
      }

      // Residual + silu.
      const total = T * hid;
      for (let idx = 0; idx < total; idx += 1) {
        h[idx] = h[idx]! + silu(n[idx]!);
      }
    }
  }

  private evalHeadAt(
    t: number,
    probsOut: number[],
    weightsOut: VisemeWeightMap,
  ): { closedProb: number; openness: number; maxClassProb: number; dominant: CausalV3Class } {
    const hid = this.hid;
    const h = this.scratch.h;
    const visLogits = this.scratch.visLogits;
    const hOff = t * hid;
    const numClasses = CAUSAL_V3_CLASSES.length;

    let maxL = -Infinity;
    for (let o = 0; o < numClasses; o += 1) {
      const wOff = o * hid;
      let sum = this.visB[o]!;
      for (let i = 0; i < hid; i += 1) sum += this.visW[wOff + i]! * h[hOff + i]!;
      visLogits[o] = sum;
      if (sum > maxL) maxL = sum;
    }

    let openSum = this.openB;
    for (let i = 0; i < hid; i += 1) openSum += this.openW[i]! * h[hOff + i]!;
    const openness = sigmoid(openSum);

    let expSum = 0;
    for (let o = 0; o < numClasses; o += 1) {
      const e = Math.exp(visLogits[o]! - maxL);
      visLogits[o] = e;
      expSum += e;
    }
    const invSum = 1 / expSum;
    for (let o = 0; o < numClasses; o += 1) {
      probsOut[o] = visLogits[o]! * invSum;
    }
    const closedProb = probsOut[0]!;

    let maxClassProb = 0;
    for (let v = 0; v < VOWELS.length; v += 1) {
      weightsOut[VOWELS[v]!] = probsOut[v + 1]! * openness;
      if (probsOut[v + 1]! > maxClassProb) maxClassProb = probsOut[v + 1]!;
    }

    let topIdx = 0;
    let topVal = probsOut[0]!;
    for (let o = 1; o < numClasses; o += 1) {
      if (probsOut[o]! > topVal) {
        topVal = probsOut[o]!;
        topIdx = o;
      }
    }
    if (topVal > maxClassProb) maxClassProb = topVal;
    return {
      closedProb,
      openness,
      maxClassProb,
      dominant: CAUSAL_V3_CLASSES[topIdx]!,
    };
  }
}
