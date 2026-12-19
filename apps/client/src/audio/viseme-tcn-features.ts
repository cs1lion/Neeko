/**
 * Mel-filterbank + RMS feature pipeline for the Viseme TCN V2 runtime.
 *
 * Mirrors the Python training feature space bit-for-bit:
 *  - 48 kHz, FFT 512, hop 512 (~10.67 ms/frame)
 *  - 20 log-mel bands, 120–7200 Hz, Blackman window, noise floor -82 dB
 *  - 1 normalized RMS gate channel (21 dims / frame)
 *
 * Zero dependency; per-frame allocation is avoided on the hot path by reusing
 * pre-allocated scratch buffers.
 */

export const TCN_FEATURE_SAMPLE_RATE = 48_000;
export const TCN_FFT_SIZE = 512;
export const TCN_HOP_SIZE = 512;
export const TCN_NUM_MEL = 20;
export const TCN_MIN_HZ = 120;
export const TCN_MAX_HZ = 7_200;
export const TCN_NOISE_FLOOR_DB = -82;
export const TCN_FEATURE_DIMS = TCN_NUM_MEL + 1;

function hzToMel(hz: number): number {
  return 2595.0 * Math.log10(1.0 + hz / 700.0);
}

function melToHz(mel: number): number {
  return 700.0 * (10.0 ** (mel / 2595.0) - 1.0);
}

function buildMelBank(): Float32Array {
  const nBins = TCN_FFT_SIZE / 2 + 1;
  const melPts = new Float32Array(TCN_NUM_MEL + 2);
  for (let i = 0; i < melPts.length; i += 1) {
    melPts[i] = melToHz(
      hzToMel(TCN_MIN_HZ) + ((hzToMel(TCN_MAX_HZ) - hzToMel(TCN_MIN_HZ)) * i) / (TCN_NUM_MEL + 1),
    );
  }
  const bank = new Float32Array(TCN_NUM_MEL * nBins);
  for (let m = 0; m < TCN_NUM_MEL; m += 1) {
    const l = Math.floor((TCN_FFT_SIZE + 1) * melPts[m]! / TCN_FEATURE_SAMPLE_RATE);
    const c = Math.max(l + 1, Math.floor((TCN_FFT_SIZE + 1) * melPts[m + 1]! / TCN_FEATURE_SAMPLE_RATE));
    const r = Math.max(c + 2, Math.floor((TCN_FFT_SIZE + 1) * melPts[m + 2]! / TCN_FEATURE_SAMPLE_RATE));
    for (let k = l; k < Math.min(c, nBins); k += 1) {
      bank[m * nBins + k] = (k - l) / Math.max(1, c - l);
    }
    for (let k = c; k < Math.min(r, nBins); k += 1) {
      bank[m * nBins + k] = (r - k) / Math.max(1, r - c);
    }
  }
  return bank;
}

const MEL_BANK = buildMelBank();

// Pre-computed Blackman window (mirrors numpy.blackman(512)).
const BLACKMAN = new Float32Array(TCN_FFT_SIZE);
for (let i = 0; i < TCN_FFT_SIZE; i += 1) {
  const n = TCN_FFT_SIZE - 1;
  BLACKMAN[i] =
    0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
}

const FFT_HALF = TCN_FFT_SIZE / 2;
const FFT_BINS = FFT_HALF + 1;
const FFT_BITS = Math.round(Math.log2(TCN_FFT_SIZE));

// Precomputed bit-reversal and twiddle tables for fixed 512-point radix-2 FFT.
const FFT_BIT_REV = new Uint16Array(TCN_FFT_SIZE);
for (let i = 0; i < TCN_FFT_SIZE; i += 1) {
  let x = i;
  let rev = 0;
  for (let b = 0; b < FFT_BITS; b += 1) {
    rev = (rev << 1) | (x & 1);
    x >>>= 1;
  }
  FFT_BIT_REV[i] = rev;
}

const FFT_COS = new Float32Array(FFT_HALF);
const FFT_SIN = new Float32Array(FFT_HALF);
for (let k = 0; k < FFT_HALF; k += 1) {
  const angle = (-2 * Math.PI * k) / TCN_FFT_SIZE;
  FFT_COS[k] = Math.cos(angle);
  FFT_SIN[k] = Math.sin(angle);
}

const FFT_RE = new Float32Array(TCN_FFT_SIZE);
const FFT_IM = new Float32Array(TCN_FFT_SIZE);
const SPEC_MAG = new Float32Array(FFT_BINS);

/** Zero-allocation iterative radix-2 Cooley-Tukey FFT for fixed 512-point real frames. */
function magnitudeSpectrum(windowed: Float32Array, out: Float32Array): void {
  const n = TCN_FFT_SIZE;
  for (let i = 0; i < n; i += 1) {
    FFT_RE[FFT_BIT_REV[i]!] = windowed[i]!;
    FFT_IM[FFT_BIT_REV[i]!] = 0;
  }
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >>> 1;
    const step = n / len;
    for (let base = 0; base < n; base += len) {
      for (let j = 0; j < halfLen; j += 1) {
        const twIdx = j * step;
        const wr = FFT_COS[twIdx]!;
        const wi = FFT_SIN[twIdx]!;
        const evenIdx = base + j;
        const oddIdx = evenIdx + halfLen;
        const oddRe = FFT_RE[oddIdx]!;
        const oddIm = FFT_IM[oddIdx]!;
        const tr = wr * oddRe - wi * oddIm;
        const ti = wr * oddIm + wi * oddRe;
        const evenRe = FFT_RE[evenIdx]!;
        const evenIm = FFT_IM[evenIdx]!;
        FFT_RE[evenIdx] = evenRe + tr;
        FFT_IM[evenIdx] = evenIm + ti;
        FFT_RE[oddIdx] = evenRe - tr;
        FFT_IM[oddIdx] = evenIm - ti;
      }
    }
  }
  for (let k = 0; k < FFT_BINS; k += 1) {
    const re = FFT_RE[k]!;
    const im = FFT_IM[k]!;
    const mag = Math.sqrt(re * re + im * im);
    out[k] = Number.isFinite(mag) ? mag : 0;
  }
}

const SPEC_SCRATCH = new Float32Array(TCN_FFT_SIZE);
const MEL_ENERGY = new Float32Array(TCN_NUM_MEL);

/**
 * Extract the 21-d feature vector for one 512-sample frame (48 kHz).
 * `out` must be a Float32Array of length TCN_FEATURE_DIMS. Returns the frame RMS.
 */
export function extractFrameFeatures(frame: Float32Array, out: Float32Array): number {
  let rms = 0;
  for (let i = 0; i < TCN_FFT_SIZE; i += 1) {
    SPEC_SCRATCH[i] = frame[i]! * BLACKMAN[i]!;
    rms += frame[i]! * frame[i]!;
  }
  rms = Math.sqrt(rms / TCN_FFT_SIZE + 1e-12);

  magnitudeSpectrum(SPEC_SCRATCH, SPEC_MAG);
  for (let k = 0; k < FFT_BINS; k += 1) {
    let v = SPEC_MAG[k]!;
    v = v / (TCN_FFT_SIZE * 0.5);
    const db = 20 * Math.log10(Math.max(v, 1e-6));
    const floored = Math.max(db, TCN_NOISE_FLOOR_DB);
    SPEC_MAG[k] = 10 ** (floored / 20);
  }

  for (let m = 0; m < TCN_NUM_MEL; m += 1) {
    let acc = 0;
    const row = m * FFT_BINS;
    for (let k = 0; k < FFT_BINS; k += 1) {
      acc += MEL_BANK[row + k]! * SPEC_MAG[k]!;
    }
    MEL_ENERGY[m] = acc;
  }

  let mu = 0;
  for (let m = 0; m < TCN_NUM_MEL; m += 1) {
    mu += Math.log(MEL_ENERGY[m]! + 1e-6);
  }
  mu /= TCN_NUM_MEL;
  let variance = 0;
  for (let m = 0; m < TCN_NUM_MEL; m += 1) {
    const d = Math.log(MEL_ENERGY[m]! + 1e-6) - mu;
    variance += d * d;
  }
  const sd = Math.sqrt(variance / TCN_NUM_MEL) + 1e-4;
  for (let m = 0; m < TCN_NUM_MEL; m += 1) {
    out[m] = (Math.log(MEL_ENERGY[m]! + 1e-6) - mu) / sd;
  }
  out[TCN_NUM_MEL] = Math.min(1, Math.max(0, (rms - 0.012) * 5.5));
  return rms;
}

/**
 * Extract all frames from a 48 kHz PCM buffer. Returns one 21-d vector per frame
 * plus the raw RMS per frame. Used by the offline harness and tests.
 */
export function extractSequenceFeatures(pcm48k: Float32Array): {
  features: Float32Array[];
  rms: Float32Array;
} {
  const frames: Float32Array[] = [];
  const frame = new Float32Array(TCN_FFT_SIZE);
  let nFrames = 0;
  if (pcm48k.length >= TCN_FFT_SIZE) {
    nFrames = 1 + Math.floor((pcm48k.length - TCN_FFT_SIZE) / TCN_HOP_SIZE);
  }
  const rms = new Float32Array(nFrames);
  for (let i = 0; i < nFrames; i += 1) {
    const start = i * TCN_HOP_SIZE;
    for (let j = 0; j < TCN_FFT_SIZE; j += 1) {
      frame[j] = pcm48k[start + j] ?? 0;
    }
    const feat = new Float32Array(TCN_FEATURE_DIMS);
    rms[i] = extractFrameFeatures(frame, feat);
    frames.push(feat);
  }
  return { features: frames, rms };
}
