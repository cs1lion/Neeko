/**
 * Neeko V1 Task 01 — Mandarin Lip-Sync Voice Profile Calibration & Evaluation CLI
 *
 * Uses the exact same Mel-filterbank + Type-II DCT `MfccLipSyncAnalyzer` math and
 * WebAudio `AnalyserNode` (`fftSize=512`, Blackman window, `smoothingTimeConstant=0.65`)
 * configuration as `VoiceSessionController` so offline centroids align 1:1 with live
 * VRM and Live2D playback.
 *
 * Modes:
 *   1. `--dry-run-synthetic` (zero network, deterministic self-test):
 *      Simulates a formant-shifted female Mandarin TTS voice (70 calibration + 35 held-out
 *      utterances), calibrates centroids, and compares Default vs Calibrated accuracy.
 *   2. `--synthesize` (requires local `.env` TTS credentials + network):
 *      Synthesizes the curated calibration & held-out Mandarin corpus via Neeko's
 *      configured TTS provider (`fish` or `minimax`) into `data/lipsync-calibration/`.
 *   3. `--calibrate --input-dir <dir> --out <json>` (offline):
 *      Reads local 16-bit PCM WAV files + `manifest.json`, extracts voiced MFCC centroids,
 *      evaluates Default vs Calibrated on the held-out test split, measures bilabial
 *      closure dip ratios (`妈妈`/`拜拜`/`宝宝`/`不要`/`晚安`), and emits
 *      `neeko-voice-profile.json`.
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { VOWEL_VISEMES, type VowelViseme } from '../apps/client/src/engine/types.js';
import {
  DEFAULT_VOWEL_FORMANTS,
  MfccLipSyncAnalyzer,
} from '../apps/client/src/audio/mfcc-lipsync.js';
import {
  NEEKO_VOICE_PROFILE_SCHEMA_VERSION,
  parseNeekoVoiceProfile,
  type NeekoVoiceProfile,
} from '../apps/client/src/audio/neeko-voice-profile.js';
import { wrapPcm16LeAsWav } from '../apps/gateway/src/voice/fast-decision-provider.js';

export type CalibrationEmotion = 'happy' | 'calm' | 'whisper' | 'sleepy';
export type CorpusSplit = 'calibration' | 'test';

export interface LipSyncCorpusItem {
  readonly id: string;
  readonly split: CorpusSplit;
  readonly vowel: VowelViseme;
  readonly text: string;
  readonly emotion: CalibrationEmotion;
  readonly speed: number;
  readonly isBilabialProbe?: boolean;
}

/**
 * Default analysis sample rate. Live playback runs through WebAudio `AnalyserNode`
 * at the native `AudioContext` rate (48 kHz on desktop / most mobile, 44.1 kHz on
 * some devices), *not* the 24 kHz TTS PCM rate, so centroids are calibrated in the
 * 48 kHz MFCC feature space by resampling the 24 kHz TTS WAVs first.
 */
export const DEFAULT_ANALYSIS_SAMPLE_RATE_HZ = 48_000;

const BASE_CALIBRATION_TEXTS: Readonly<Record<VowelViseme, readonly string[]>> = {
  aa: ['啊啊啊', '大大的呀', '好啦好啦'],
  ih: ['一一一', '嘻嘻你好', '一起去吧'],
  ou: ['呜呜呜', '呼呼睡吧', '咕噜咕噜'],
  ee: ['呃呃呃', '诶真的吗', '特别开心'],
  oh: ['哦哦哦', '喔原来呀', '多多保重'],
};

const EMOTIONS: readonly CalibrationEmotion[] = ['happy', 'calm', 'whisper', 'sleepy'];
const SPEEDS: readonly number[] = [0.9, 1.15, 1.35];

const BILABIAL_PROBES: readonly { id: string; vowel: VowelViseme; text: string }[] = [
  { id: 'bilabial_mama', vowel: 'aa', text: '妈妈' },
  { id: 'bilabial_baibai', vowel: 'aa', text: '拜拜' },
  { id: 'bilabial_baobao', vowel: 'oh', text: '宝宝' },
  { id: 'bilabial_buyao', vowel: 'ou', text: '不要' },
  { id: 'bilabial_wanan', vowel: 'aa', text: '晚安' },
];

const HELD_OUT_TEST_ITEMS: readonly Omit<LipSyncCorpusItem, 'split'>[] = [
  // aa (7)
  { id: 'test_aa_01', vowel: 'aa', text: '哈哈太棒啦', emotion: 'happy', speed: 1.15 },
  { id: 'test_aa_02', vowel: 'aa', text: '大家早上好呀', emotion: 'calm', speed: 1.0 },
  { id: 'test_aa_03', vowel: 'aa', text: '那把茶拿来吧', emotion: 'calm', speed: 1.15 },
  { id: 'test_aa_04', vowel: 'aa', text: '慢慢来别着急呀', emotion: 'whisper', speed: 0.9 },
  { id: 'test_aa_05', vowel: 'aa', text: '晚安啦好梦呀', emotion: 'sleepy', speed: 0.9, isBilabialProbe: true },
  { id: 'test_aa_06', vowel: 'aa', text: '妈妈马上回来啦', emotion: 'happy', speed: 1.25, isBilabialProbe: true },
  { id: 'test_aa_07', vowel: 'aa', text: '拜拜明天见呀', emotion: 'happy', speed: 1.15, isBilabialProbe: true },
  // ih (7)
  { id: 'test_ih_01', vowel: 'ih', text: '你今天真厉害', emotion: 'happy', speed: 1.15 },
  { id: 'test_ih_02', vowel: 'ih', text: '一起听雨滴声', emotion: 'calm', speed: 1.0 },
  { id: 'test_ih_03', vowel: 'ih', text: '秘密只告诉你', emotion: 'whisper', speed: 0.95 },
  { id: 'test_ih_04', vowel: 'ih', text: '别急我一直在这里', emotion: 'calm', speed: 1.15 },
  { id: 'test_ih_05', vowel: 'ih', text: '眯一会儿休息吧', emotion: 'sleepy', speed: 0.9 },
  { id: 'test_ih_06', vowel: 'ih', text: '几点起来喝茶', emotion: 'calm', speed: 1.25 },
  { id: 'test_ih_07', vowel: 'ih', text: '嘻嘻被你发现啦', emotion: 'happy', speed: 1.2 },
  // ou (7)
  { id: 'test_ou_01', vowel: 'ou', text: '不要熬夜太久哦', emotion: 'calm', speed: 1.1, isBilabialProbe: true },
  { id: 'test_ou_02', vowel: 'ou', text: '呼呼的风好舒服', emotion: 'calm', speed: 1.0 },
  { id: 'test_ou_03', vowel: 'ou', text: '呜呜我才没有哭', emotion: 'happy', speed: 1.15 },
  { id: 'test_ou_04', vowel: 'ou', text: '注意保暖别着凉', emotion: 'whisper', speed: 0.95 },
  { id: 'test_ou_05', vowel: 'ou', text: '屋子里好暖和呀', emotion: 'sleepy', speed: 0.9 },
  { id: 'test_ou_06', vowel: 'ou', text: '出去散散步吧', emotion: 'happy', speed: 1.2 },
  { id: 'test_ou_07', vowel: 'ou', text: '书桌上放着奶茶', emotion: 'calm', speed: 1.15 },
  // ee (7)
  { id: 'test_ee_01', vowel: 'ee', text: '诶真的可以吗', emotion: 'happy', speed: 1.15 },
  { id: 'test_ee_02', vowel: 'ee', text: '这个主意很不错', emotion: 'calm', speed: 1.1 },
  { id: 'test_ee_03', vowel: 'ee', text: '谢谢你陪着我', emotion: 'whisper', speed: 0.95 },
  { id: 'test_ee_04', vowel: 'ee', text: '别客气尽管说', emotion: 'calm', speed: 1.15 },
  { id: 'test_ee_05', vowel: 'ee', text: '有点累先歇歇', emotion: 'sleepy', speed: 0.9 },
  { id: 'test_ee_06', vowel: 'ee', text: '明天天气特别好', emotion: 'happy', speed: 1.25 },
  { id: 'test_ee_07', vowel: 'ee', text: '可是我觉得挺好', emotion: 'calm', speed: 1.15 },
  // oh (7)
  { id: 'test_oh_01', vowel: 'oh', text: '哦原来是这样', emotion: 'calm', speed: 1.15 },
  { id: 'test_oh_02', vowel: 'oh', text: '宝宝乖快睡觉', emotion: 'whisper', speed: 0.9, isBilabialProbe: true },
  { id: 'test_oh_03', vowel: 'oh', text: '哇好漂亮的星空', emotion: 'happy', speed: 1.15 },
  { id: 'test_oh_04', vowel: 'oh', text: '多多喝点温水哦', emotion: 'calm', speed: 1.0 },
  { id: 'test_oh_05', vowel: 'oh', text: '困得睁不开眼咯', emotion: 'sleepy', speed: 0.9 },
  { id: 'test_oh_06', vowel: 'oh', text: '我都记在心里啦', emotion: 'happy', speed: 1.2 },
  { id: 'test_oh_07', vowel: 'oh', text: '周末一起看电影', emotion: 'happy', speed: 1.15 },
];

/**
 * Builds the 70-item calibration set (5 vowels × 12 emotion/speed combos + 10 bilabial
 * variants) plus the 35-item independent held-out Mandarin test set.
 */
export function buildMandarinLipSyncCorpus(): readonly LipSyncCorpusItem[] {
  const items: LipSyncCorpusItem[] = [];

  // 5 vowels × 4 emotions × 3 speeds = 60 core calibration utterances
  for (const vowel of VOWEL_VISEMES) {
    const texts = BASE_CALIBRATION_TEXTS[vowel];
    for (let eIdx = 0; eIdx < EMOTIONS.length; eIdx += 1) {
      const emotion = EMOTIONS[eIdx]!;
      for (let sIdx = 0; sIdx < SPEEDS.length; sIdx += 1) {
        const speed = SPEEDS[sIdx]!;
        const text = texts[(eIdx + sIdx) % texts.length]!;
        items.push({
          id: `cal_${vowel}_${emotion}_s${Math.round(speed * 100)}`,
          split: 'calibration',
          vowel,
          text,
          emotion,
          speed,
        });
      }
    }
  }

  // 5 special bilabial phrases × 2 styles (happy 1.15x, calm 0.95x) = 10 utterances
  for (const probe of BILABIAL_PROBES) {
    items.push({
      id: `cal_${probe.id}_happy`,
      split: 'calibration',
      vowel: probe.vowel,
      text: probe.text,
      emotion: 'happy',
      speed: 1.15,
      isBilabialProbe: true,
    });
    items.push({
      id: `cal_${probe.id}_calm`,
      split: 'calibration',
      vowel: probe.vowel,
      text: probe.text,
      emotion: 'calm',
      speed: 0.95,
      isBilabialProbe: true,
    });
  }

  // 35 strictly held-out test utterances
  for (const item of HELD_OUT_TEST_ITEMS) {
    items.push({ ...item, split: 'test' });
  }

  return items;
}

/**
 * Minimal RIFF/WAV 16-bit PCM reader (mono or stereo -> downmixed mono float32 in [-1, 1]).
 */
export function decodeWavPcm16(buffer: Buffer): { samples: Float32Array; sampleRateHz: number } {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Invalid WAV header: missing RIFF');
  }
  let offset = 12;
  let sampleRateHz = 24_000;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkBody = offset + 8;
    if (chunkId === 'fmt ') {
      numChannels = buffer.readUInt16LE(chunkBody + 2);
      sampleRateHz = buffer.readUInt32LE(chunkBody + 4);
      bitsPerSample = buffer.readUInt16LE(chunkBody + 14);
    } else if (chunkId === 'data') {
      dataStart = chunkBody;
      dataSize = Math.min(chunkSize, buffer.length - chunkBody);
      break;
    }
    offset = chunkBody + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV format (bitsPerSample=${bitsPerSample})`);
  }

  const frameCount = Math.floor(dataSize / (2 * numChannels));
  const samples = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch += 1) {
      const sample = buffer.readInt16LE(dataStart + (i * numChannels + ch) * 2);
      sum += sample / 32768;
    }
    samples[i] = sum / numChannels;
  }
  return { samples, sampleRateHz };
}

/**
 * Hann-windowed sinc resampler used to move 24 kHz TTS PCM into the runtime
 * WebAudio `AnalyserNode` feature space (48 kHz) before offline calibration / A/B eval.
 * Offline only — never reuse this in the real-time playback path (the browser
 * AudioWorklet resamples to the AudioContext rate itself).
 */
export function resamplePcm(samples: Float32Array, srcRateHz: number, dstRateHz: number): Float32Array {
  if (samples.length === 0 || srcRateHz === dstRateHz) return samples;
  const ratio = srcRateHz / dstRateHz;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  const radius = 8;
  const cutoff = Math.min(1, dstRateHz / srcRateHz) * 0.95;
  for (let i = 0; i < outLen; i += 1) {
    const srcPos = i * ratio;
    const center = Math.floor(srcPos);
    let acc = 0;
    let weightSum = 0;
    for (let k = center - radius + 1; k <= center + radius; k += 1) {
      const d = srcPos - k;
      if (Math.abs(d) >= radius) continue;
      const idx = k < 0 ? 0 : k >= samples.length ? samples.length - 1 : k;
      const hann = 0.5 * (1 + Math.cos((Math.PI * d) / radius));
      const sinc =
        d === 0 ? 1 : Math.sin(Math.PI * cutoff * d) / (Math.PI * cutoff * d);
      const w = hann * sinc * cutoff;
      acc += samples[idx]! * w;
      weightSum += w;
    }
    out[i] = weightSum > 1e-6 ? acc / weightSum : (samples[center] ?? 0);
  }
  return out;
}

/**
 * In-place radix-2 Cooley-Tukey FFT for power-of-two `n` (e.g. 512).
 */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j += 1) {
        const uRe = re[i + j]!;
        const uIm = im[i + j]!;
        const vRe = re[i + j + half]! * curRe - im[i + j + half]! * curIm;
        const vIm = re[i + j + half]! * curIm + im[i + j + half]! * curRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

export interface AnalyserFrame {
  readonly rms: number;
  readonly freqDb: Float32Array;
}

/**
 * Simulates WebAudio `AnalyserNode` (`fftSize=512`, Blackman window per W3C Web Audio
 * spec, `smoothingTimeConstant=0.65`) over mono PCM samples.
 */
export function extractWebAudioAnalyserFrames(
  samples: Float32Array,
  fftSize = 512,
  hopSize = 256,
  smoothingTimeConstant = 0.65,
): AnalyserFrame[] {
  const binCount = fftSize / 2;
  const blackman = new Float32Array(fftSize);
  const alpha = 0.16;
  const a0 = (1 - alpha) / 2;
  const a1 = 0.5;
  const a2 = alpha / 2;
  for (let i = 0; i < fftSize; i += 1) {
    const x = (2 * Math.PI * i) / (fftSize - 1);
    blackman[i] = a0 - a1 * Math.cos(x) + a2 * Math.cos(2 * x);
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const smoothedMag = new Float32Array(binCount);
  const frames: AnalyserFrame[] = [];

  for (let start = 0; start + fftSize <= samples.length; start += hopSize) {
    let sumSq = 0;
    for (let i = 0; i < fftSize; i += 1) {
      const s = samples[start + i]!;
      sumSq += s * s;
      re[i] = s * blackman[i]!;
      im[i] = 0;
    }
    const rms = Math.sqrt(sumSq / fftSize);
    fftRadix2(re, im);

    const freqDb = new Float32Array(binCount);
    for (let k = 0; k < binCount; k += 1) {
      const mag = Math.hypot(re[k]!, im[k]!) / fftSize;
      const sm = smoothingTimeConstant * smoothedMag[k]! + (1 - smoothingTimeConstant) * mag;
      smoothedMag[k] = sm;
      const db = sm > 1e-10 ? 20 * Math.log10(sm) : -100;
      freqDb[k] = db < -100 ? -100 : db > 0 ? 0 : db;
    }
    frames.push({ rms, freqDb });
  }

  return frames;
}

/**
 * Generates synthetic formant-shifted female Mandarin vowel PCM (additive harmonic
 * glottal pulse train filtered by Lorentzian formants) for deterministic offline
 * verification of the calibration pipeline.
 */
function synthesizeFemaleMandarinVowelPcm(
  vowel: VowelViseme,
  sampleRateHz: number,
  durationSec: number,
  emotion: CalibrationEmotion,
  seed: number,
  withBilabialDip = false,
): Float32Array {
  const base = DEFAULT_VOWEL_FORMANTS[vowel];
  // Typical anime/young female Mandarin voice shifts F1/F2 upward by ~18-26%
  const emotionShift =
    emotion === 'happy' ? 1.05 : emotion === 'sleepy' ? 0.94 : emotion === 'whisper' ? 1.02 : 1.0;
  const f1 = base.f1 * 1.22 * emotionShift;
  const f2 = base.f2 * 1.19 * emotionShift;
  const f3 = base.f3 * 1.12;
  const f0 = (emotion === 'happy' ? 275 : emotion === 'sleepy' ? 215 : 245) + (seed % 19) - 9;

  const n = Math.floor(sampleRateHz * durationSec);
  const out = new Float32Array(n);
  const maxHarmonic = Math.min(35, Math.floor((sampleRateHz * 0.44) / f0));

  const lorentz = (f: number, c: number, bw: number) => {
    const d = (f - c) / Math.max(20, bw * 0.5);
    return 1 / (1 + d * d);
  };

  const gains = new Float32Array(maxHarmonic + 1);
  for (let h = 1; h <= maxHarmonic; h += 1) {
    const f = h * f0;
    const tilt = 240 / Math.max(240, f);
    gains[h] =
      tilt *
      (1.0 * lorentz(f, f1, base.bw1 * 1.1) +
        0.75 * lorentz(f, f2, base.bw2 * 1.1) +
        base.f3Gain * 0.45 * lorentz(f, f3, base.bw3));
  }

  let peak = 1e-6;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRateHz;
    // Fade in/out + optional bilabial closure dip near 25% of utterance
    let env = Math.min(1, i / (sampleRateHz * 0.03)) * Math.min(1, (n - i) / (sampleRateHz * 0.03));
    if (withBilabialDip) {
      const frac = i / n;
      if (frac > 0.22 && frac < 0.34) env *= 0.08;
    }
    let val = 0;
    for (let h = 1; h <= maxHarmonic; h += 1) {
      val += gains[h]! * Math.sin(2 * Math.PI * h * f0 * t);
    }
    out[i] = val * env;
    if (Math.abs(out[i]!) > peak) peak = Math.abs(out[i]!);
  }
  const scale = 0.28 / peak;
  for (let i = 0; i < n; i += 1) out[i]! *= scale;
  return out;
}

export interface CalibrationReport {
  readonly profile: NeekoVoiceProfile;
  readonly defaultAccuracy: number;
  readonly calibratedAccuracy: number;
  readonly perVowelDefault: Record<VowelViseme, number>;
  readonly perVowelCalibrated: Record<VowelViseme, number>;
  readonly bilabialMeanDipRatio: number;
  readonly bilabialCompensationRecommended: boolean;
}

export function runCalibrationFromAudio(
  audioByItemId: ReadonlyMap<string, { samples: Float32Array; sampleRateHz: number }>,
  corpus: readonly LipSyncCorpusItem[],
  metadata: { voiceProvider: string; voiceId: string; fftSize?: number; numMelFilters?: number; numMfcc?: number },
): CalibrationReport {
  const fftSize = metadata.fftSize ?? 512;
  const binCount = fftSize / 2;
  const numMelFilters = metadata.numMelFilters ?? 20;
  const numMfcc = metadata.numMfcc ?? 12;

  // Determine analytical sample rate from available audio (48 kHz resampled runtime space)
  let sampleRateHz = DEFAULT_ANALYSIS_SAMPLE_RATE_HZ;
  for (const entry of audioByItemId.values()) {
    sampleRateHz = entry.sampleRateHz;
    break;
  }

  const extractor = new MfccLipSyncAnalyzer({
    fftBinCount: binCount,
    sampleRateHz,
    numMelFilters,
    numMfcc,
  });

  // 1. Collect voiced MFCC vectors per vowel from calibration split
  const vowelVectors: Record<VowelViseme, Float32Array[]> = {
    aa: [],
    ih: [],
    ou: [],
    ee: [],
    oh: [],
  };

  const mfccScratch = new Float32Array(numMfcc);
  for (const item of corpus) {
    if (item.split !== 'calibration') continue;
    const audio = audioByItemId.get(item.id);
    if (!audio) continue;
    extractor.configure(binCount, audio.sampleRateHz);
    const frames = extractWebAudioAnalyserFrames(audio.samples, fftSize);
    for (const frame of frames) {
      if (frame.rms < 0.025) continue;
      const maxDb = extractor.extractNormalizedMfcc(frame.freqDb, mfccScratch);
      if (maxDb < -72) continue;
      vowelVectors[item.vowel].push(new Float32Array(mfccScratch));
    }
  }

  // 2. Compute L2-normalized centroid per vowel (robust mean after 10% outlier trim)
  const centroids = {} as Record<VowelViseme, number[]>;
  for (const vowel of VOWEL_VISEMES) {
    const vecs = vowelVectors[vowel];
    if (vecs.length === 0) {
      throw new Error(`No voiced calibration frames found for vowel "${vowel}"`);
    }
    const rough = new Float32Array(numMfcc);
    for (const v of vecs) {
      for (let c = 0; c < numMfcc; c += 1) rough[c]! += v[c]!;
    }
    let roughNorm = 0;
    for (let c = 0; c < numMfcc; c += 1) roughNorm += rough[c]! * rough[c]!;
    roughNorm = Math.sqrt(Math.max(1e-12, roughNorm));
    for (let c = 0; c < numMfcc; c += 1) rough[c]! /= roughNorm;

    // Keep top 90% frames closest to rough centroid to reject consonant transients
    const scored = vecs
      .map((v) => {
        let dot = 0;
        for (let c = 0; c < numMfcc; c += 1) dot += v[c]! * rough[c]!;
        return { v, dot };
      })
      .sort((a, b) => b.dot - a.dot);

    const keepCount = Math.max(1, Math.floor(scored.length * 0.9));
    const mean = new Float32Array(numMfcc);
    for (let i = 0; i < keepCount; i += 1) {
      const v = scored[i]!.v;
      for (let c = 0; c < numMfcc; c += 1) mean[c]! += v[c]!;
    }
    let norm = 0;
    for (let c = 0; c < numMfcc; c += 1) norm += mean[c]! * mean[c]!;
    norm = Math.sqrt(Math.max(1e-12, norm));
    centroids[vowel] = Array.from(mean, (x) => Number((x / norm).toFixed(6)));
  }

  // 3. Evaluate Default vs Calibrated on independent held-out test split
  const defaultAnalyzer = new MfccLipSyncAnalyzer({
    fftBinCount: binCount,
    sampleRateHz,
    numMelFilters,
    numMfcc,
  });
  const calibratedAnalyzer = new MfccLipSyncAnalyzer({
    fftBinCount: binCount,
    sampleRateHz,
    numMelFilters,
    numMfcc,
    customCentroids: centroids,
  });

  const evalSplit = (analyzer: MfccLipSyncAnalyzer) => {
    let total = 0;
    let correct = 0;
    const perVowelTotal: Record<VowelViseme, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    const perVowelHit: Record<VowelViseme, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

    for (const item of corpus) {
      if (item.split !== 'test') continue;
      const audio = audioByItemId.get(item.id);
      if (!audio) continue;
      analyzer.configure(binCount, audio.sampleRateHz);
      analyzer.reset();
      const frames = extractWebAudioAnalyserFrames(audio.samples, fftSize);
      const votes: Record<VowelViseme, number> = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      const weights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      for (const frame of frames) {
        if (frame.rms < 0.025) continue;
        const gate = Math.min(1, Math.max(0, (frame.rms - 0.012) * 5.5));
        const dom = analyzer.processFloatFrequencyData(frame.freqDb, weights, gate);
        votes[dom] += 1;
      }
      let predicted: VowelViseme = 'aa';
      let bestVotes = -1;
      for (const v of VOWEL_VISEMES) {
        if (votes[v] > bestVotes) {
          bestVotes = votes[v];
          predicted = v;
        }
      }
      total += 1;
      perVowelTotal[item.vowel] += 1;
      if (predicted === item.vowel) {
        correct += 1;
        perVowelHit[item.vowel] += 1;
      }
    }

    const perVowelAcc = {} as Record<VowelViseme, number>;
    for (const v of VOWEL_VISEMES) {
      perVowelAcc[v] = perVowelTotal[v] > 0 ? perVowelHit[v] / perVowelTotal[v] : 0;
    }
    return {
      total,
      accuracy: total > 0 ? correct / total : 0,
      perVowelAcc,
    };
  };

  const defaultEval = evalSplit(defaultAnalyzer);
  const calibratedEval = evalSplit(calibratedAnalyzer);

  // 4. Bilabial closure diagnostic: check RMS dip ratio on bilabial probe items
  const dipRatios: number[] = [];
  for (const item of corpus) {
    if (!item.isBilabialProbe) continue;
    const audio = audioByItemId.get(item.id);
    if (!audio) continue;
    const frames = extractWebAudioAnalyserFrames(audio.samples, fftSize);
    if (frames.length < 4) continue;
    const rmsValues = frames.map((f) => f.rms).filter((r) => r > 0.005);
    if (rmsValues.length < 4) continue;
    const maxRms = Math.max(...rmsValues);
    const minInterior = Math.min(...rmsValues.slice(1, -1));
    if (maxRms > 0) dipRatios.push(minInterior / maxRms);
  }
  const bilabialMeanDipRatio =
    dipRatios.length > 0 ? dipRatios.reduce((a, b) => a + b, 0) / dipRatios.length : 1;
  // Only recommend bilabial compensation if closure fails to drop below 35% of peak RMS
  const bilabialCompensationRecommended = bilabialMeanDipRatio > 0.35;

  const rawProfile: NeekoVoiceProfile = {
    schemaVersion: NEEKO_VOICE_PROFILE_SCHEMA_VERSION,
    voiceProvider: metadata.voiceProvider,
    voiceId: metadata.voiceId,
    calibratedAt: new Date().toISOString(),
    sampleRateHz,
    fftSize,
    numMelFilters,
    numMfcc,
    minFreqHz: 120,
    maxFreqHz: 7200,
    smoothingAlpha: 0.42,
    softmaxBeta: 10,
    noiseFloorDb: -82,
    centroids,
    evaluation: {
      heldOutUtterances: calibratedEval.total,
      defaultAccuracy: Number(defaultEval.accuracy.toFixed(4)),
      calibratedAccuracy: Number(calibratedEval.accuracy.toFixed(4)),
      bilabialMeanDipRatio: Number(bilabialMeanDipRatio.toFixed(4)),
      bilabialCompensationRecommended,
    },
  };

  const validated = parseNeekoVoiceProfile(rawProfile);
  if (!validated) {
    throw new Error('Generated NeekoVoiceProfile failed schema self-validation');
  }

  return {
    profile: validated,
    defaultAccuracy: defaultEval.accuracy,
    calibratedAccuracy: calibratedEval.accuracy,
    perVowelDefault: defaultEval.perVowelAcc,
    perVowelCalibrated: calibratedEval.perVowelAcc,
    bilabialMeanDipRatio,
    bilabialCompensationRecommended,
  };
}

const FISH_EMOTION_PREFIX: Readonly<Record<CalibrationEmotion, string>> = {
  happy: '[happy] ',
  calm: '',
  whisper: '[whispering] ',
  sleepy: '[sleepy] ',
};

const MINIMAX_EMOTION_MAP: Readonly<Record<CalibrationEmotion, string>> = {
  happy: 'happy',
  calm: 'neutral',
  whisper: 'neutral',
  sleepy: 'sad',
};

function loadRepoEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fsSync.existsSync(envPath)) return;
  for (const line of fsSync.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function synthesizeFishPcm24(item: LipSyncCorpusItem): Promise<Uint8Array> {
  const apiKey = process.env.NEEKO_TTS_API_KEY?.trim() || '';
  const voiceId = process.env.NEEKO_TTS_VOICE_ID?.trim() || '';
  const model = process.env.NEEKO_FISH_MODEL?.trim() || 's2-pro';
  const httpUrl = process.env.NEEKO_FISH_HTTP_URL?.trim() || 'https://api.fish.audio/v1/tts';
  if (!apiKey || !voiceId) {
    throw new Error('Missing NEEKO_TTS_API_KEY or NEEKO_TTS_VOICE_ID in .env / environment');
  }

  const text = `${FISH_EMOTION_PREFIX[item.emotion]}${item.text}`;
  const retryDelays = [1500, 3500, 7000];
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    const res = await fetch(httpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        model,
      },
      body: JSON.stringify({
        text,
        reference_id: voiceId,
        format: 'pcm',
        sample_rate: 24_000,
        chunk_length: 200,
        latency: 'balanced',
        prosody: { speed: item.speed, volume: 0 },
      }),
    });
    if (res.status === 429 && attempt < retryDelays.length) {
      await sleep(retryDelays[attempt]!);
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Fish HTTP ${res.status}: ${body.slice(0, 160)}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error('Exhausted Fish HTTP 429 retries');
}

async function synthesizeMiniMaxPcm24(item: LipSyncCorpusItem): Promise<Uint8Array> {
  const apiKey = process.env.NEEKO_TTS_API_KEY?.trim() || '';
  const voiceId = process.env.NEEKO_TTS_VOICE_ID?.trim() || '';
  const model = process.env.NEEKO_TTS_MODEL?.trim() || 'speech-2.6-turbo';
  const httpUrl = process.env.NEEKO_TTS_HTTP_URL?.trim() || 'https://api.minimaxi.com/v1/t2a_v2';
  if (!apiKey || !voiceId) {
    throw new Error('Missing NEEKO_TTS_API_KEY or NEEKO_TTS_VOICE_ID in .env / environment');
  }

  const res = await fetch(httpUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      text: item.text,
      stream: false,
      voice_setting: {
        voice_id: voiceId,
        speed: item.speed,
        emotion: MINIMAX_EMOTION_MAP[item.emotion],
      },
      audio_setting: {
        sample_rate: 24_000,
        format: 'pcm',
        channel: 1,
      },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`MiniMax HTTP ${res.status}: ${body.slice(0, 160)}`);
  }
  const payload = (await res.json()) as {
    data?: { audio?: string };
    base_resp?: { status_code?: number; status_msg?: string };
  };
  if (payload.base_resp?.status_code && payload.base_resp.status_code !== 0) {
    throw new Error(`MiniMax error ${payload.base_resp.status_code}: ${payload.base_resp.status_msg ?? ''}`);
  }
  const hex = payload.data?.audio ?? '';
  if (!hex) throw new Error('MiniMax returned empty audio hex payload');
  return new Uint8Array(Buffer.from(hex, 'hex'));
}

async function synthesizeCorpus(
  corpus: readonly LipSyncCorpusItem[],
  outputDir: string,
  force: boolean,
): Promise<void> {
  loadRepoEnv();
  const provider = process.env.NEEKO_TTS_PROVIDER?.trim().toLowerCase() === 'fish' ? 'fish' : 'minimax';
  await fs.mkdir(outputDir, { recursive: true });

  let synthesized = 0;
  let skipped = 0;
  for (let i = 0; i < corpus.length; i += 1) {
    const item = corpus[i]!;
    const wavPath = path.join(outputDir, `${item.id}.wav`);
    if (!force && fsSync.existsSync(wavPath) && fsSync.statSync(wavPath).size > 44) {
      skipped += 1;
      continue;
    }
    const pcm =
      provider === 'fish'
        ? await synthesizeFishPcm24(item)
        : await synthesizeMiniMaxPcm24(item);
    const wav = wrapPcm16LeAsWav(pcm, 24_000, 1);
    await fs.writeFile(wavPath, wav);
    synthesized += 1;
    console.log(
      `[lipsync-synth] (${i + 1}/${corpus.length}) ${item.id}.wav (${pcm.byteLength} PCM bytes, ${item.split}/${item.vowel}/${item.emotion}/${item.speed}x)`,
    );
    await sleep(350);
  }
  console.log(`[lipsync-synth] done: provider=${provider} synthesized=${synthesized} skipped=${skipped} dir=${outputDir}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRunSynthetic = args.includes('--dry-run-synthetic');
  const allMode = args.includes('--all');
  const synthesizeMode = allMode || args.includes('--synthesize');
  const calibrateMode = allMode || args.includes('--calibrate');
  const force = args.includes('--force');
  const inputDirIdx = args.indexOf('--input-dir');
  const outIdx = args.indexOf('--out');
  const rateIdx = args.indexOf('--analysis-rate');
  const inputDir =
    (inputDirIdx >= 0 ? args[inputDirIdx + 1] : undefined) ?? 'data/lipsync-calibration';
  const outPath =
    (outIdx >= 0 ? args[outIdx + 1] : undefined) ??
    (allMode ? 'apps/client/public/profiles/neeko-voice-profile.json' : undefined);
  const rawRate = rateIdx >= 0 ? Number(args[rateIdx + 1]) : DEFAULT_ANALYSIS_SAMPLE_RATE_HZ;
  const analysisRate =
    Number.isFinite(rawRate) && rawRate >= 8_000 && rawRate <= 192_000
      ? Math.round(rawRate)
      : DEFAULT_ANALYSIS_SAMPLE_RATE_HZ;

  const corpus = buildMandarinLipSyncCorpus();

  if (dryRunSynthetic) {
    const audioMap = new Map<string, { samples: Float32Array; sampleRateHz: number }>();
    corpus.forEach((item, idx) => {
      // TTS PCM is 24 kHz; resample into the runtime AudioContext feature space.
      const pcm24 = synthesizeFemaleMandarinVowelPcm(
        item.vowel,
        24_000,
        0.42,
        item.emotion,
        idx + 1,
        item.isBilabialProbe === true,
      );
      audioMap.set(item.id, {
        samples: resamplePcm(pcm24, 24_000, analysisRate),
        sampleRateHz: analysisRate,
      });
    });

    const report = runCalibrationFromAudio(audioMap, corpus, {
      voiceProvider: 'synthetic-female-mandarin',
      voiceId: 'dry-run-self-test',
    });

    console.log(
      JSON.stringify(
        {
          mode: 'dry-run-synthetic',
          analysisSampleRateHz: analysisRate,
          calibrationUtterances: corpus.filter((c) => c.split === 'calibration').length,
          heldOutUtterances: corpus.filter((c) => c.split === 'test').length,
          defaultAccuracy: `${(report.defaultAccuracy * 100).toFixed(1)}%`,
          calibratedAccuracy: `${(report.calibratedAccuracy * 100).toFixed(1)}%`,
          perVowelDefault: report.perVowelDefault,
          perVowelCalibrated: report.perVowelCalibrated,
          bilabialMeanDipRatio: Number(report.bilabialMeanDipRatio.toFixed(3)),
          bilabialCompensationRecommended: report.bilabialCompensationRecommended,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (synthesizeMode) {
    await synthesizeCorpus(corpus, inputDir, force);
  }

  if (calibrateMode) {
    loadRepoEnv();
    const audioMap = new Map<string, { samples: Float32Array; sampleRateHz: number }>();
    for (const item of corpus) {
      const wavPath = path.join(inputDir, `${item.id}.wav`);
      try {
        const buf = await fs.readFile(wavPath);
        const decoded = decodeWavPcm16(buf);
        audioMap.set(item.id, {
          samples: resamplePcm(decoded.samples, decoded.sampleRateHz, analysisRate),
          sampleRateHz: analysisRate,
        });
      } catch {
        // Skip missing optional utterances; required vowels are checked during calibration
      }
    }

    const report = runCalibrationFromAudio(audioMap, corpus, {
      voiceProvider: process.env.NEEKO_TTS_PROVIDER?.trim() || 'minimax',
      voiceId: process.env.NEEKO_TTS_VOICE_ID?.trim() || 'neeko-default',
    });

    const improved = report.calibratedAccuracy > report.defaultAccuracy;
    if (outPath) {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, `${JSON.stringify(report.profile, null, 2)}\n`, 'utf8');
      console.log(`[lipsync-calibrate] wrote profile to ${outPath}`);
    }
    console.log(
      JSON.stringify(
        {
          loadedWavFiles: audioMap.size,
          analysisSampleRateHz: analysisRate,
          defaultAccuracy: `${(report.defaultAccuracy * 100).toFixed(1)}%`,
          calibratedAccuracy: `${(report.calibratedAccuracy * 100).toFixed(1)}%`,
          acceptancePassed: improved,
          perVowelDefault: report.perVowelDefault,
          perVowelCalibrated: report.perVowelCalibrated,
          bilabialMeanDipRatio: Number(report.bilabialMeanDipRatio.toFixed(3)),
          bilabialCompensationRecommended: report.bilabialCompensationRecommended,
        },
        null,
        2,
      ),
    );
    if (!improved) {
      console.error(
        '[lipsync-calibrate] ACCEPTANCE FAILED: calibrated accuracy did not beat default centroids.',
      );
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    'Usage:\n' +
      '  tsx scripts/calibrate-lipsync-profile.ts --dry-run-synthetic\n' +
      '  tsx scripts/calibrate-lipsync-profile.ts --all\n' +
      '  tsx scripts/calibrate-lipsync-profile.ts --calibrate --input-dir data/lipsync-calibration --out apps/client/public/profiles/neeko-voice-profile.json\n' +
      '    (optional: --analysis-rate <hz>, default 48000 to match WebAudio AudioContext)',
  );
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).toLowerCase();

if (isEntrypoint) {
  void main();
}
