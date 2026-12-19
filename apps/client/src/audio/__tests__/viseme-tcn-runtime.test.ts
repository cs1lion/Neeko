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
import type { LipSyncSampleMutable } from '../audio-lipsync.js';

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
    expect(out.weights!.aa).toBeCloseTo(0.48, 5);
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
