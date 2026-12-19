import { clamp } from '../engine/math.js';
import { VOWEL_VISEMES, type VisemeWeightMap, type VowelViseme } from '../engine/types.js';

export interface MfccLipSyncOptions {
  readonly sampleRateHz?: number;
  readonly fftBinCount?: number;
  readonly minFreqHz?: number;
  readonly maxFreqHz?: number;
  readonly numMelFilters?: number;
  readonly numMfcc?: number;
  readonly smoothingAlpha?: number;
  readonly softmaxBeta?: number;
  readonly noiseFloorDb?: number;
  readonly customCentroids?: Partial<Record<VowelViseme, readonly number[]>>;
}

interface VowelFormantSpec {
  readonly f1: number;
  readonly bw1: number;
  readonly f2: number;
  readonly bw2: number;
  readonly f3: number;
  readonly bw3: number;
  readonly f3Gain: number;
}

/**
 * Calibrated F1/F2/F3 formant templates for the 5 VRM vowel visemes (`aa`/`ih`/`ou`/`ee`/`oh`),
 * used to synthesize filterbank-aligned MFCC centroids for any FFT size & sample rate.
 */
export const DEFAULT_VOWEL_FORMANTS: Readonly<Record<VowelViseme, VowelFormantSpec>> = {
  aa: { f1: 800, bw1: 95, f2: 1350, bw2: 125, f3: 2650, bw3: 170, f3Gain: 0.7 },
  ih: { f1: 340, bw1: 65, f2: 2400, bw2: 135, f3: 3100, bw3: 175, f3Gain: 0.85 },
  ou: { f1: 360, bw1: 70, f2: 820, bw2: 95, f3: 2350, bw3: 185, f3Gain: 0.25 },
  ee: { f1: 520, bw1: 80, f2: 2050, bw2: 130, f3: 2750, bw3: 165, f3Gain: 0.75 },
  oh: { f1: 540, bw1: 85, f2: 1020, bw2: 105, f3: 2450, bw3: 175, f3Gain: 0.45 },
};

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function lorentzian(freqHz: number, centerHz: number, bandwidthHz: number): number {
  const halfBw = Math.max(10, bandwidthHz * 0.5);
  const d = (freqHz - centerHz) / halfBw;
  return 1 / (1 + d * d);
}

/**
 * Synthesizes a smooth dB spectrum for a given formant specification across `binCount`
 * FFT bins at `sampleRateHz`, useful for calibration and deterministic unit tests.
 */
export function fillSyntheticVowelSpectrumDb(
  spec: VowelFormantSpec,
  sampleRateHz: number,
  outDb: Float32Array,
  peakDb = -12,
): void {
  const binCount = outDb.length;
  const binHz = sampleRateHz / (binCount * 2);
  for (let k = 0; k < binCount; k += 1) {
    const f = k * binHz;
    if (f < 80) {
      outDb[k] = -70;
      continue;
    }
    const glottalTilt = 220 / Math.max(220, f);
    const env =
      glottalTilt *
      (1.0 * lorentzian(f, spec.f1, spec.bw1) +
        0.72 * lorentzian(f, spec.f2, spec.bw2) +
        spec.f3Gain * 0.42 * lorentzian(f, spec.f3, spec.bw3));
    const db = peakDb + 10 * Math.log10(Math.max(1e-8, env));
    outDb[k] = db < -100 ? -100 : db > 0 ? 0 : db;
  }
}

/**
 * Zero-allocation Mel-filterbank + DCT MFCC vowel profile matcher modeled after
 * `wLipSync` / `uLipSync`. Once `configure()` runs, `processFloatFrequencyData()`
 * executes in `<1ms` with zero heap allocations.
 */
export class MfccLipSyncAnalyzer {
  private readonly minFreqHz: number;
  private readonly maxFreqLimitHz: number;
  private readonly numMelFilters: number;
  private readonly numMfcc: number;
  private readonly smoothingAlpha: number;
  private readonly softmaxBeta: number;
  private readonly noiseFloorDb: number;
  private customCentroids?: Partial<Record<VowelViseme, readonly number[]>>;

  private sampleRateHz = 48_000;
  private binCount = 0;

  // Pre-allocated matrices & scratch buffers (flattened for cache locality, zero GC)
  private filterWeights = new Float32Array(0); // [numMelFilters * binCount]
  private dctMatrix = new Float32Array(0); // [numMfcc * numMelFilters]
  private binPower = new Float32Array(0);
  private melEnergy = new Float32Array(0);
  private logMel = new Float32Array(0);
  private mfcc = new Float32Array(0);
  private centroids = new Float32Array(0); // [5 * numMfcc], unit L2-normalized
  private rawSims = new Float32Array(VOWEL_VISEMES.length);
  private targetWeights = new Float32Array(VOWEL_VISEMES.length);
  private smoothedWeights = new Float32Array(VOWEL_VISEMES.length);
  private synthScratchDb = new Float32Array(0);

  private dominantViseme: VowelViseme = 'aa';
  private lastEnergyRms = 0;

  constructor(options: MfccLipSyncOptions = {}) {
    this.minFreqHz = options.minFreqHz ?? 120;
    this.maxFreqLimitHz = options.maxFreqHz ?? 7200;
    this.numMelFilters = Math.max(8, options.numMelFilters ?? 20);
    this.numMfcc = Math.max(4, options.numMfcc ?? 12);
    this.smoothingAlpha = clamp(options.smoothingAlpha ?? 0.42, 0.05, 1);
    this.softmaxBeta = Math.max(1, options.softmaxBeta ?? 10);
    this.noiseFloorDb = options.noiseFloorDb ?? -82;
    this.customCentroids = options.customCentroids;

    if (options.fftBinCount && options.fftBinCount > 0) {
      this.configure(options.fftBinCount, options.sampleRateHz ?? 48_000);
    }
  }

  public isConfigured(): boolean {
    return this.binCount > 0;
  }

  public getBinCount(): number {
    return this.binCount;
  }

  public getSampleRateHz(): number {
    return this.sampleRateHz;
  }

  public getDominantViseme(): VowelViseme {
    return this.dominantViseme;
  }

  public getLastEnergyRms(): number {
    return this.lastEnergyRms;
  }

  public reset(): void {
    this.smoothedWeights.fill(0);
    this.targetWeights.fill(0);
    this.dominantViseme = 'aa';
    this.lastEnergyRms = 0;
  }

  public configure(binCount: number, sampleRateHz: number): void {
    const safeBins = Math.max(16, Math.floor(binCount));
    const safeRate = Math.max(8_000, sampleRateHz);
    if (this.binCount === safeBins && this.sampleRateHz === safeRate) {
      return;
    }

    this.binCount = safeBins;
    this.sampleRateHz = safeRate;

    this.filterWeights = new Float32Array(this.numMelFilters * safeBins);
    this.dctMatrix = new Float32Array(this.numMfcc * this.numMelFilters);
    this.binPower = new Float32Array(safeBins);
    this.melEnergy = new Float32Array(this.numMelFilters);
    this.logMel = new Float32Array(this.numMelFilters);
    this.mfcc = new Float32Array(this.numMfcc);
    this.centroids = new Float32Array(VOWEL_VISEMES.length * this.numMfcc);
    this.synthScratchDb = new Float32Array(safeBins);

    // Build Mel filterbank with linear-interpolation fallback for coarse FFT bins (e.g. fftSize=256)
    const nyquist = safeRate * 0.5;
    const maxFreq = Math.min(this.maxFreqLimitHz, nyquist * 0.94);
    const minMel = hzToMel(this.minFreqHz);
    const maxMel = hzToMel(Math.max(this.minFreqHz + 200, maxFreq));
    const melPoints = new Float32Array(this.numMelFilters + 2);
    for (let i = 0; i < melPoints.length; i += 1) {
      const m = minMel + ((maxMel - minMel) * i) / (this.numMelFilters + 1);
      melPoints[i] = melToHz(m);
    }

    const binHz = nyquist / safeBins;
    for (let m = 0; m < this.numMelFilters; m += 1) {
      const fLeft = melPoints[m]!;
      const fCenter = melPoints[m + 1]!;
      const fRight = melPoints[m + 2]!;
      const rowOffset = m * safeBins;
      let weightSum = 0;

      for (let k = 0; k < safeBins; k += 1) {
        const freq = k * binHz;
        let w = 0;
        if (freq >= fLeft && freq <= fCenter && fCenter > fLeft) {
          w = (freq - fLeft) / (fCenter - fLeft);
        } else if (freq > fCenter && freq <= fRight && fRight > fCenter) {
          w = (fRight - freq) / (fRight - fCenter);
        }
        if (w > 0) {
          this.filterWeights[rowOffset + k] = w;
          weightSum += w;
        }
      }

      // Coarse FFT bin fallback: linearly bracket the filter center across its 2 nearest bins
      if (weightSum <= 0) {
        const exactBin = clamp(fCenter / binHz, 0, safeBins - 1);
        const lo = Math.floor(exactBin);
        const hi = Math.min(safeBins - 1, lo + 1);
        const frac = exactBin - lo;
        if (lo === hi) {
          this.filterWeights[rowOffset + lo] = 1;
        } else {
          this.filterWeights[rowOffset + lo] = 1 - frac;
          this.filterWeights[rowOffset + hi] = frac;
        }
      } else {
        const inv = 1 / weightSum;
        for (let k = 0; k < safeBins; k += 1) {
          this.filterWeights[rowOffset + k]! *= inv;
        }
      }
    }

    // Build Type-II DCT matrix for C1..C{numMfcc} (skipping C0 overall energy for gain invariance)
    const scale = Math.sqrt(2 / this.numMelFilters);
    for (let c = 0; c < this.numMfcc; c += 1) {
      const order = c + 1;
      const rowOffset = c * this.numMelFilters;
      for (let m = 0; m < this.numMelFilters; m += 1) {
        this.dctMatrix[rowOffset + m] =
          scale * Math.cos((Math.PI * order * (m + 0.5)) / this.numMelFilters);
      }
    }

    this.rebuildCentroids();
    this.reset();
  }

  /**
   * Hot-swaps custom vowel centroids (or restores default formant centroids when
   * `undefined`) without reallocating scratch buffers or interrupting playback.
   */
  public applyCustomCentroids(
    customCentroids?: Partial<Record<VowelViseme, readonly number[]>>,
  ): void {
    this.customCentroids = customCentroids;
    if (this.binCount > 0) {
      this.rebuildCentroids();
      // Drop weights smoothed against the previous centroid space so a hot-swap
      // never leaks a stale tail into freshly calibrated playback.
      this.reset();
    }
  }

  /**
   * Extracts a unit L2-normalized MFCC vector from a WebAudio dB spectrum into
   * `outMfcc` (zero heap allocation). Returns the frame's `maxDb`.
   */
  public extractNormalizedMfcc(freqDb: Float32Array, outMfcc: Float32Array): number {
    if (this.binCount === 0) {
      this.configure(freqDb.length, this.sampleRateHz);
    }
    return this.computeNormalizedMfccInPlace(freqDb, outMfcc);
  }

  private rebuildCentroids(): void {
    // Calibrate vowel centroids in the exact configured Mel+DCT space
    for (let v = 0; v < VOWEL_VISEMES.length; v += 1) {
      const vowel = VOWEL_VISEMES[v]!;
      const custom = this.customCentroids?.[vowel];
      const centroidOffset = v * this.numMfcc;
      if (custom && custom.length >= this.numMfcc) {
        for (let c = 0; c < this.numMfcc; c += 1) {
          this.centroids[centroidOffset + c] = custom[c]!;
        }
      } else {
        fillSyntheticVowelSpectrumDb(
          DEFAULT_VOWEL_FORMANTS[vowel],
          this.sampleRateHz,
          this.synthScratchDb,
        );
        this.computeNormalizedMfccInPlace(this.synthScratchDb, this.mfcc);
        for (let c = 0; c < this.numMfcc; c += 1) {
          this.centroids[centroidOffset + c] = this.mfcc[c]!;
        }
      }
      this.normalizeVectorRangeInPlace(this.centroids, centroidOffset, this.numMfcc);
    }
  }

  private normalizeVectorRangeInPlace(buf: Float32Array, offset: number, length: number): void {
    let normSq = 0;
    for (let i = 0; i < length; i += 1) {
      const val = buf[offset + i]!;
      normSq += val * val;
    }
    if (normSq <= 1e-12) return;
    const invNorm = 1 / Math.sqrt(normSq);
    for (let i = 0; i < length; i += 1) {
      buf[offset + i]! *= invNorm;
    }
  }

  private computeNormalizedMfccInPlace(freqDb: Float32Array, outMfcc: Float32Array): number {
    const bins = Math.min(this.binCount, freqDb.length);
    let maxDb = -100;
    let powerSum = 0;

    for (let k = 0; k < bins; k += 1) {
      const rawDb = freqDb[k]!;
      const db = !Number.isFinite(rawDb) || rawDb < -100 ? -100 : rawDb > 0 ? 0 : rawDb;
      if (db > maxDb) maxDb = db;
      const p = Math.pow(10, db * 0.1);
      this.binPower[k] = p;
      powerSum += p;
    }

    for (let m = 0; m < this.numMelFilters; m += 1) {
      const rowOffset = m * this.binCount;
      let acc = 0;
      for (let k = 0; k < bins; k += 1) {
        acc += this.filterWeights[rowOffset + k]! * this.binPower[k]!;
      }
      this.melEnergy[m] = acc;
      this.logMel[m] = Math.log(acc + 1e-12);
    }

    for (let c = 0; c < this.numMfcc; c += 1) {
      const rowOffset = c * this.numMelFilters;
      let sum = 0;
      for (let m = 0; m < this.numMelFilters; m += 1) {
        sum += this.dctMatrix[rowOffset + m]! * this.logMel[m]!;
      }
      outMfcc[c] = sum;
    }

    this.normalizeVectorRangeInPlace(outMfcc, 0, this.numMfcc);
    this.lastEnergyRms = Math.sqrt(powerSum / Math.max(1, bins));
    return maxDb;
  }

  /**
   * Computes smoothed continuous 5-vowel viseme weights in place with zero heap allocations.
   * Returns the dominant vowel viseme.
   */
  public processFloatFrequencyData(
    freqDb: Float32Array,
    outWeights?: VisemeWeightMap,
    amplitudeGate = 1,
  ): VowelViseme {
    if (this.binCount === 0) {
      this.configure(freqDb.length, this.sampleRateHz);
    }

    const maxDb = this.computeNormalizedMfccInPlace(freqDb, this.mfcc);
    const gate = clamp(amplitudeGate, 0, 1);

    if (maxDb < this.noiseFloorDb || gate <= 0.01) {
      for (let v = 0; v < VOWEL_VISEMES.length; v += 1) {
        this.smoothedWeights[v] = this.smoothedWeights[v]! * (1 - this.smoothingAlpha);
      }
      if (outWeights) {
        this.copySmoothedInto(outWeights);
      }
      return this.dominantViseme;
    }

    let maxSim = -Infinity;
    for (let v = 0; v < VOWEL_VISEMES.length; v += 1) {
      const centroidOffset = v * this.numMfcc;
      let dot = 0;
      for (let c = 0; c < this.numMfcc; c += 1) {
        dot += this.mfcc[c]! * this.centroids[centroidOffset + c]!;
      }
      this.rawSims[v] = dot;
      if (dot > maxSim) maxSim = dot;
    }

    let expSum = 0;
    for (let v = 0; v < VOWEL_VISEMES.length; v += 1) {
      const e = Math.exp(this.softmaxBeta * (this.rawSims[v]! - maxSim));
      this.targetWeights[v] = e;
      expSum += e;
    }

    const invSum = expSum > 0 ? gate / expSum : 0;
    let bestIdx = 0;
    let bestWeight = -1;
    for (let v = 0; v < VOWEL_VISEMES.length; v += 1) {
      const target = this.targetWeights[v]! * invSum;
      const smoothed =
        this.smoothedWeights[v]! + this.smoothingAlpha * (target - this.smoothedWeights[v]!);
      this.smoothedWeights[v] = smoothed;
      if (smoothed > bestWeight) {
        bestWeight = smoothed;
        bestIdx = v;
      }
    }

    this.dominantViseme = VOWEL_VISEMES[bestIdx]!;
    if (outWeights) {
      this.copySmoothedInto(outWeights);
    }
    return this.dominantViseme;
  }

  public copySmoothedInto(outWeights: VisemeWeightMap): void {
    outWeights.aa = this.smoothedWeights[0]!;
    outWeights.ih = this.smoothedWeights[1]!;
    outWeights.ou = this.smoothedWeights[2]!;
    outWeights.ee = this.smoothedWeights[3]!;
    outWeights.oh = this.smoothedWeights[4]!;
  }
}
