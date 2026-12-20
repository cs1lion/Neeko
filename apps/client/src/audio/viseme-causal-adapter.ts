/**
 * Adapter bridging the Viseme Causal V3 runtime onto the existing lip-sync
 * sample contract (`LipSyncSampleMutable`).
 *
 * Mapping rules (frame loop, zero allocation):
 *  - `openness` drives the mouth opening amplitude.
 *  - `closed` probability drives the mouth shut: `mouthOpen = openness * (1 - closedProb)`.
 *  - vowel weights are `vowelProb * mouthOpen`; the dominant vowel collapses to
 *    the silent fallback when the openness gate is closed.
 *
 * Confidence gate: a frame whose mouth is closed (high closedProb) is treated as
 * a confident silence; an open frame with a weak vowel distribution is reported
 * as low-confidence so the sampler can fall back to the existing MFCC path.
 */

import {
  StreamingVisemeCausalV3,
  type VisemeCausalV3FrameOutput,
  type VisemeCausalV3Weights,
} from './viseme-causal-runtime.js';
import { CAUSAL_FEATURE_DIMS } from './viseme-causal-features.js';
import type { LipSyncSampleMutable } from './audio-lipsync.js';
import type { VowelViseme } from '../engine/types.js';

const SIL_FALLBACK: VowelViseme = 'aa';

/** Closed-probability above which an open frame is treated as confident silence. */
export const CAUSAL_CLOSED_GATE = 0.5;
/** Minimum vowel-class probability for an open frame to be considered confident. */
export const CAUSAL_MIN_VOWEL_PROB = 0.22;
/** Minimum openness for an open frame to be considered confident. */
export const CAUSAL_MIN_OPENNESS = 0.08;

/**
 * Pure mapping from a causal frame onto the shared lip-sync sample.
 * Closed probability suppresses mouth opening; vowel weights scale with the
 * resulting mouth-open amplitude.
 */
export function applyCausalFrame(
  frame: VisemeCausalV3FrameOutput,
  out: LipSyncSampleMutable,
): void {
  const openness = frame.openness;
  const closedProb = frame.closedProb;
  const mouthOpen = openness * (1 - closedProb);

  out.amplitude = mouthOpen;
  const dominant = frame.dominant;
  out.viseme = dominant === 'closed' ? SIL_FALLBACK : dominant;

  if (out.weights) {
    const w = frame.weights;
    const closedScale = mouthOpen <= 0.01 ? 0 : 1 - closedProb;
    out.weights.aa = w.aa * closedScale;
    out.weights.ih = w.ih * closedScale;
    out.weights.ou = w.ou * closedScale;
    out.weights.ee = w.ee * closedScale;
    out.weights.oh = w.oh * closedScale;
  }
}

/** True when the frame is confident enough to bypass the MFCC fallback. */
export function isCausalFrameConfident(frame: VisemeCausalV3FrameOutput): boolean {
  if (frame.closedProb >= CAUSAL_CLOSED_GATE) return true;
  return frame.openness >= CAUSAL_MIN_OPENNESS && frame.maxClassProb >= CAUSAL_MIN_VOWEL_PROB;
}

export class VisemeCausalLipSyncAdapter {
  private readonly runtime: StreamingVisemeCausalV3;
  private last: VisemeCausalV3FrameOutput | null = null;
  private readonly scratchFeatures = new Float32Array(CAUSAL_FEATURE_DIMS);

  constructor(weights: VisemeCausalV3Weights) {
    this.runtime = new StreamingVisemeCausalV3(weights);
  }

  public reset(): void {
    this.runtime.reset();
    this.last = null;
  }

  /** Feed one 21-d feature frame; stores the resulting causal output. */
  public feedFrame(features: Float32Array): VisemeCausalV3FrameOutput {
    this.last = this.runtime.step(features);
    return this.last;
  }

  /** Reusable scratch feature vector for the caller to fill before `feedFrame`. */
  public get featureScratch(): Float32Array {
    return this.scratchFeatures;
  }

  public get lastFrame(): VisemeCausalV3FrameOutput | null {
    return this.last;
  }

  public get lastClosedProb(): number {
    return this.last?.closedProb ?? 0;
  }

  public get lastOpenness(): number {
    return this.last?.openness ?? 0;
  }

  /** Whether the last frame bypasses the MFCC fallback. */
  public isLastConfident(): boolean {
    return this.last !== null && isCausalFrameConfident(this.last);
  }

  /**
   * Write the current causal frame into the shared lip-sync sample buffer.
   * Closed probability suppresses mouth opening; vowel weights scale with the
   * resulting mouth-open amplitude.
   */
  public sampleInto(out: LipSyncSampleMutable): void {
    if (!this.last) {
      out.amplitude = 0;
      out.viseme = SIL_FALLBACK;
      if (out.weights) {
        out.weights.aa = 0;
        out.weights.ih = 0;
        out.weights.ou = 0;
        out.weights.ee = 0;
        out.weights.oh = 0;
      }
      return;
    }
    applyCausalFrame(this.last, out);
  }
}
