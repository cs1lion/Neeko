/**
 * Adapter bridging the Viseme TCN V2 runtime onto the existing lip-sync sample
 * contract (`LipSyncSampleMutable`).
 *
 * Mapping rules (frame loop, zero allocation):
 *  - `openness` drives the mouth opening amplitude.
 *  - `closed` probability drives the mouth shut: `mouthOpen = openness * (1 - closedProb)`.
 *  - vowel weights are `vowelProb * mouthOpen`; the dominant vowel collapses to
 *    `sil` when the openness gate is closed.
 */

import {
  StreamingVisemeTcnV2,
  type VisemeTcnV2FrameOutput,
  type VisemeTcnV2Weights,
} from './viseme-tcn-runtime.js';
import { TCN_FEATURE_DIMS } from './viseme-tcn-features.js';
import type { LipSyncSampleMutable } from './audio-lipsync.js';
import type { VowelViseme } from '../engine/types.js';

const SIL_FALLBACK: VowelViseme = 'aa';

/**
 * Pure mapping from a TCN frame onto the shared lip-sync sample.
 * Closed probability suppresses mouth opening; vowel weights scale with the
 * resulting mouth-open amplitude.
 */
export function applyTcnFrame(
  frame: VisemeTcnV2FrameOutput,
  out: LipSyncSampleMutable,
): void {
  const openness = frame.openness;
  const closedProb = frame.closedProb;
  const mouthOpen = openness * (1 - closedProb);

  out.amplitude = mouthOpen;
  const dominant = frame.dominant;
  out.viseme = dominant === 'sil' || dominant === 'closed' ? SIL_FALLBACK : dominant;

  if (out.weights) {
    const w = frame.weights;
    out.weights.aa = w.aa;
    out.weights.ih = w.ih;
    out.weights.ou = w.ou;
    out.weights.ee = w.ee;
    out.weights.oh = w.oh;
    if (mouthOpen <= 0.01) {
      out.weights.aa = 0;
      out.weights.ih = 0;
      out.weights.ou = 0;
      out.weights.ee = 0;
      out.weights.oh = 0;
    }
  }
}

export class VisemeTcnLipSyncAdapter {
  private readonly runtime: StreamingVisemeTcnV2;
  private last: VisemeTcnV2FrameOutput | null = null;
  private readonly scratchFeatures = new Float32Array(TCN_FEATURE_DIMS);

  constructor(weights: VisemeTcnV2Weights) {
    this.runtime = new StreamingVisemeTcnV2(weights);
  }

  public reset(): void {
    this.runtime.reset();
    this.last = null;
  }

  /** Feed one 21-d feature frame; stores the resulting TCN output. */
  public feedFrame(features: Float32Array): VisemeTcnV2FrameOutput {
    this.last = this.runtime.step(features);
    return this.last;
  }

  /** Reusable scratch feature vector for the caller to fill before `feedFrame`. */
  public get featureScratch(): Float32Array {
    return this.scratchFeatures;
  }

  public get lastClosedProb(): number {
    return this.last?.closedProb ?? 0;
  }

  public get lastOpenness(): number {
    return this.last?.openness ?? 0;
  }

  /**
   * Write the current TCN frame into the shared lip-sync sample buffer.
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
    applyTcnFrame(this.last, out);
  }
}
