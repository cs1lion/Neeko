import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync, statSync } from 'node:fs';
import fishWeightsJson from '../neeko-viseme-tcn-v2-fish-weights.json' with { type: 'json' };
import golden from './golden-v2-fish.json' with { type: 'json' };
import {
  parseVisemeTcnV2Weights,
  StreamingVisemeTcnV2,
  type VisemeTcnV2FrameOutput,
  type VisemeTcnV2Weights,
} from '../viseme-tcn-runtime.js';
import { applyTcnFrame, VisemeTcnLipSyncAdapter } from '../viseme-tcn-lipsync.js';
import { AudioLipSyncSampler, type LipSyncSampleMutable } from '../audio-lipsync.js';
import {
  extractFrameFeatures,
  TCN_FEATURE_DIMS,
  TCN_FEATURE_SAMPLE_RATE,
  TCN_FFT_SIZE,
  TCN_NUM_MEL,
} from '../viseme-tcn-features.js';
import { VoiceSessionController } from '../voice-session-controller.js';

const WEIGHTS_PATH = fileURLToPath(new URL('../neeko-viseme-tcn-v2-fish-weights.json', import.meta.url));

function makeSample(): LipSyncSampleMutable {
  return { amplitude: 0, viseme: 'aa', weights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 } };
}

describe('schemaVersion 2 weights parsing', () => {
  it('accepts the released Fish-adapted weights contract', () => {
    const weights = parseVisemeTcnV2Weights(fishWeightsJson);
    expect(weights.schemaVersion).toBe(2);
    expect(weights.classes).toEqual(['closed', 'aa', 'ih', 'ou', 'ee', 'oh']);
    expect(weights.hiddenDim).toBe(32);
    expect(weights.dilations).toEqual([1, 2, 4, 8, 16]);
    for (const key of [
      'proj.weight', 'proj.bias',
      'head_vis.weight', 'head_vis.bias',
      'head_open.weight', 'head_open.bias',
      'b1.conv.weight', 'b5.conv.bias', 'b3.norm.weight', 'b4.norm.bias',
    ]) {
      expect(weights.stateDict[key]).toBeDefined();
    }
  });

  it('rejects wrong schema, class order, dilations, and missing keys', () => {
    const base = parseVisemeTcnV2Weights(fishWeightsJson);
    expect(() => parseVisemeTcnV2Weights({ ...base, schemaVersion: 1 })).toThrow(/schemaVersion/);
    expect(() =>
      parseVisemeTcnV2Weights({ ...base, classes: ['aa', 'ih', 'ou', 'ee', 'oh', 'closed'] }),
    ).toThrow(/Class order/);
    expect(() => parseVisemeTcnV2Weights({ ...base, dilations: [1, 2, 4, 8] })).toThrow(/5 dilations/);
    const missing = { ...base, stateDict: { proj: base.stateDict.proj } };
    expect(() => parseVisemeTcnV2Weights(missing)).toThrow(/Missing stateDict/);
  });
});

describe('StreamingVisemeTcnV2 forward parity', () => {
  it('matches the Python golden utterance-level forward within tolerance', () => {
    const weights = parseVisemeTcnV2Weights(fishWeightsJson);
    const net = new StreamingVisemeTcnV2(weights);
    const all = net.forwardSequence(golden.frames.map((f) => f.features));
    expect(all.length).toBe(golden.frames.length);
    for (let t = 0; t < golden.frames.length; t += 1) {
      const g = golden.frames[t]!;
      const out = all[t]!;
      expect(out.openness).toBeCloseTo(g.openness, 3);
      expect(out.closedProb).toBeCloseTo(g.closedProb, 3);
      expect(out.dominant).toBe(g.dominant);
      expect(out.probs.length).toBe(6);
      const sum = out.probs.reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 5);
      for (let i = 0; i < 6; i += 1) {
        expect(out.probs[i]!).toBeCloseTo(g.probs[i]!, 3);
      }
    }
  });

  it('produces finite in-range outputs and rejects mismatched feature dim', () => {
    const net = new StreamingVisemeTcnV2(parseVisemeTcnV2Weights(fishWeightsJson));
    const frame = new Float32Array(21).fill(0.3);
    const out = net.step(frame);
    expect(Number.isFinite(out.openness)).toBe(true);
    expect(out.openness).toBeGreaterThanOrEqual(0);
    expect(out.openness).toBeLessThanOrEqual(1);
    expect(out.closedProb).toBeGreaterThanOrEqual(0);
    expect(out.closedProb).toBeLessThanOrEqual(1);
    expect(() => net.step(new Float32Array(12))).toThrow(/Expected 21/);
  });

  it('is reset-deterministic', () => {
    const a = new StreamingVisemeTcnV2(parseVisemeTcnV2Weights(fishWeightsJson));
    const b = new StreamingVisemeTcnV2(parseVisemeTcnV2Weights(fishWeightsJson));
    const f0 = new Float32Array(21).fill(0.3);
    const f1 = new Float32Array(21).fill(0.8);
    const first = a.step(f0).weights.aa;
    a.step(f1);
    a.reset();
    const re = a.step(f0);
    expect(re.weights.aa).toBeCloseTo(first, 7);
    expect(b.step(f0).weights.aa).toBeCloseTo(first, 7);
  });
});

describe('TCN vowel/closed mapping onto the lip-sync sample', () => {
  it('suppresses mouth opening and zeroes vowel weights on closed frames', () => {
    const out = makeSample();
    const closedFrame: VisemeTcnV2FrameOutput = {
      closedProb: 0.95,
      openness: 0.05,
      probs: [0.95, 0.01, 0.01, 0.01, 0.01, 0.01],
      weights: { aa: 0.0005, ih: 0.0005, ou: 0.0005, ee: 0.0005, oh: 0.0005 },
      dominant: 'sil',
    };
    applyTcnFrame(closedFrame, out);
    // mouthOpen = openness * (1 - closedProb) = 0.05 * 0.05 = 0.0025
    expect(out.amplitude).toBeCloseTo(0.0025, 4);
    expect(out.weights!.aa).toBe(0);
    expect(out.weights!.ih).toBe(0);
    expect(out.weights!.ou).toBe(0);
    expect(out.weights!.ee).toBe(0);
    expect(out.weights!.oh).toBe(0);
    expect(out.viseme).toBe('aa');
  });

  it('scales vowel weights with the open amplitude on voiced frames', () => {
    const out = makeSample();
    const voicedFrame: VisemeTcnV2FrameOutput = {
      closedProb: 0.12,
      openness: 0.8,
      probs: [0.12, 0.6, 0.1, 0.08, 0.06, 0.04],
      weights: { aa: 0.48, ih: 0.08, ou: 0.064, ee: 0.048, oh: 0.032 },
      dominant: 'aa',
    };
    applyTcnFrame(voicedFrame, out);
    const mouthOpen = 0.8 * (1 - 0.12);
    expect(out.amplitude).toBeCloseTo(mouthOpen, 4);
    expect(out.weights!.aa).toBeCloseTo(0.48 * (1 - 0.12), 5);
    expect(out.viseme).toBe('aa');
  });

  it('suppresses vowel weights by (1 - closedProb) on high-closed bilabial frames', () => {
    const out = makeSample();
    const bilabialFrame: VisemeTcnV2FrameOutput = {
      closedProb: 0.9,
      openness: 0.8,
      probs: [0.9, 0.06, 0.01, 0.01, 0.01, 0.01],
      weights: { aa: 0.048, ih: 0.008, ou: 0.008, ee: 0.008, oh: 0.008 },
      dominant: 'closed',
    };
    applyTcnFrame(bilabialFrame, out);
    // mouthOpen = 0.8 * 0.1 = 0.08 (> 0.01), so weights must scale by (1 - 0.9) = 0.1
    expect(out.amplitude).toBeCloseTo(0.08, 5);
    expect(out.weights!.aa).toBeCloseTo(0.048 * 0.1, 5);
    expect(out.weights!.ih).toBeCloseTo(0.008 * 0.1, 5);
    expect(out.viseme).toBe('aa');
  });

  it('adapter holds no frame before the first step', () => {
    const adapter = new VisemeTcnLipSyncAdapter(parseVisemeTcnV2Weights(fishWeightsJson));
    const out = makeSample();
    adapter.sampleInto(out);
    expect(out.amplitude).toBe(0);
    expect(adapter.lastClosedProb).toBe(0);
    expect(adapter.lastOpenness).toBe(0);
  });
});

describe('weight size budget', () => {
  it('ships the Fish weights JSON under the 400 KiB client budget', () => {
    const bytes = statSync(WEIGHTS_PATH).size;
    expect(bytes).toBeLessThanOrEqual(409_600);
    const parsed = JSON.parse(readFileSync(WEIGHTS_PATH, 'utf8')) as VisemeTcnV2Weights;
    expect(parsed.hiddenDim).toBe(32);
  });
});

function makeSineFrame(freqHz: number, sampleRate = TCN_FEATURE_SAMPLE_RATE): Float32Array {
  const frame = new Float32Array(TCN_FFT_SIZE);
  for (let i = 0; i < TCN_FFT_SIZE; i += 1) {
    frame[i] = 0.5 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return frame;
}

function makeFakeAnalyser(samples: Float32Array, sampleRate: number): AnalyserNode {
  return {
    fftSize: samples.length,
    frequencyBinCount: samples.length / 2,
    minDecibels: -100,
    maxDecibels: -30,
    context: { sampleRate },
    getFloatTimeDomainData(buf: Float32Array) {
      buf.set(samples.subarray(0, buf.length));
    },
    getFloatFrequencyData(buf: Float32Array) {
      buf.fill(-45);
    },
  } as unknown as AnalyserNode;
}

describe('extractFrameFeatures radix-2 FFT + Mel filterbank', () => {
  it('peaks in low mel bands at 500 Hz and high mel bands at 4000 Hz', () => {
    const lowFeat = new Float32Array(TCN_FEATURE_DIMS);
    const highFeat = new Float32Array(TCN_FEATURE_DIMS);
    extractFrameFeatures(makeSineFrame(500), lowFeat);
    extractFrameFeatures(makeSineFrame(4000), highFeat);

    let lowPeak = 0;
    let highPeak = 0;
    for (let m = 0; m < TCN_NUM_MEL; m += 1) {
      expect(Number.isFinite(lowFeat[m])).toBe(true);
      expect(Number.isFinite(highFeat[m])).toBe(true);
      if (lowFeat[m]! > lowFeat[lowPeak]!) lowPeak = m;
      if (highFeat[m]! > highFeat[highPeak]!) highPeak = m;
    }
    expect(lowPeak).toBeLessThan(8);
    expect(highPeak).toBeGreaterThan(12);
    expect(highPeak).toBeGreaterThan(lowPeak);
  });

  it('produces finite non-alternating responses across all 20 mel bands for broadband signal', () => {
    const noise = new Float32Array(TCN_FFT_SIZE);
    let seed = 1234567;
    for (let i = 0; i < TCN_FFT_SIZE; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = (seed / 0xffffffff - 0.5) * 0.8;
    }
    const feat = new Float32Array(TCN_FEATURE_DIMS);
    extractFrameFeatures(noise, feat);
    let aboveMean = 0;
    for (let m = 0; m < TCN_NUM_MEL; m += 1) {
      expect(Number.isFinite(feat[m])).toBe(true);
      if (feat[m]! > 0) aboveMean += 1;
    }
    // Regression guard for the old `TCN_FFT_SIZE // 2 + 1` stride bug that zeroed odd bands.
    let oddPositive = 0;
    for (let m = 1; m < TCN_NUM_MEL; m += 2) {
      if (feat[m]! > -0.5) oddPositive += 1;
    }
    expect(aboveMean).toBeGreaterThan(4);
    expect(oddPositive).toBeGreaterThan(5);
  });
});

describe('AudioLipSyncSampler & VoiceSessionController TCN gating', () => {
  it('uses TCN at 48 kHz and falls back to MFCC at 44.1 kHz', () => {
    const sampler = new AudioLipSyncSampler({ noiseFloor: 0.012, gainScale: 5.5 });
    const adapter = new VisemeTcnLipSyncAdapter(parseVisemeTcnV2Weights(fishWeightsJson));
    sampler.attachTcnAdapter(adapter);
    const tone = makeSineFrame(500);
    const out = makeSample();

    sampler.attach(makeFakeAnalyser(tone, 48_000));
    sampler.sampleInto(out);
    expect(adapter.lastOpenness).toBeGreaterThan(0);

    adapter.reset();
    sampler.attach(makeFakeAnalyser(tone, 44_100));
    sampler.sampleInto(out);
    expect(adapter.lastOpenness).toBe(0);
    expect(adapter.lastClosedProb).toBe(0);
  });

  it('keeps MFCC default in VoiceSessionController and opts in via enableTcnLipSync', () => {
    const defaultCtrl = new VoiceSessionController({ voiceProfileUrl: false });
    const defaultSampler = (defaultCtrl as unknown as { playbackSampler: AudioLipSyncSampler }).playbackSampler;
    expect(defaultSampler.getTcnAdapter()).toBeNull();

    const optInCtrl = new VoiceSessionController({ voiceProfileUrl: false, enableTcnLipSync: true });
    const optInSampler = (optInCtrl as unknown as { playbackSampler: AudioLipSyncSampler }).playbackSampler;
    expect(optInSampler.getTcnAdapter()).not.toBeNull();
  });
});
