import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CAUSAL_FEATURE_DIMS,
  CAUSAL_FFT_SIZE,
  CAUSAL_HOP_SIZE,
  CAUSAL_SAMPLE_RATE,
  extractCausalSequenceFeatures,
} from '../viseme-causal-features.js';
import {
  StreamingVisemeCausalV3,
  parseVisemeCausalV3Weights,
  type VisemeCausalV3Weights,
} from '../viseme-causal-runtime.js';
import { VisemeCausalLipSyncAdapter } from '../viseme-causal-adapter.js';
import {
  DEFAULT_CAUSAL_V3_ENABLED,
  DEFAULT_CAUSAL_V3_TIMEOUT_MS,
  loadVisemeCausalV3Weights,
} from '../viseme-causal-loader.js';

const WEIGHTS_PATH = path.resolve(__dirname, '../../../public/viseme-causal-v3.json');

async function loadWeights(): Promise<VisemeCausalV3Weights> {
  const raw = await fs.readFile(WEIGHTS_PATH, 'utf8');
  return parseVisemeCausalV3Weights(JSON.parse(raw) as unknown);
}

function syntheticFeatures(frames: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let t = 0; t < frames; t += 1) {
    const feat = new Float32Array(CAUSAL_FEATURE_DIMS);
    for (let i = 0; i < CAUSAL_FEATURE_DIMS - 1; i += 1) {
      feat[i] = Math.sin(t * 0.7 + i * 0.3) * 0.2;
    }
    feat[CAUSAL_FEATURE_DIMS - 1] = 0.5;
    out.push(feat);
  }
  return out;
}

describe('Causal V3 feature pipeline', () => {
  it('declares the 21-d / 10.67 ms frame contract matching training', () => {
    expect(CAUSAL_FEATURE_DIMS).toBe(21);
    expect(CAUSAL_FFT_SIZE).toBe(512);
    expect(CAUSAL_HOP_SIZE).toBe(512);
    expect(CAUSAL_SAMPLE_RATE).toBe(48_000);
    const frameMs = (CAUSAL_HOP_SIZE / CAUSAL_SAMPLE_RATE) * 1_000;
    expect(frameMs).toBeCloseTo(10.67, 1);
  });

  it('extracts 21-d finite features from a PCM buffer', () => {
    const pcm = new Float32Array(CAUSAL_FFT_SIZE * 3);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.sin(i * 0.05) * 0.2;
    const { features, rms } = extractCausalSequenceFeatures(pcm);
    expect(features.length).toBe(3);
    for (const feat of features) {
      expect(feat.length).toBe(CAUSAL_FEATURE_DIMS);
      for (const v of feat) expect(Number.isFinite(v)).toBe(true);
    }
    expect(rms.length).toBe(3);
  });
});

describe('Causal V3 weight payload', () => {
  it('parses the shipped public payload with the expected contract', async () => {
    const weights = await loadWeights();
    expect(weights.schemaVersion).toBe(3);
    expect(weights.hiddenDim).toBe(32);
    expect(weights.nBlocks).toBe(3);
    expect(Array.from(weights.dilations)).toEqual([1, 2, 4]);
    expect(weights.params).toBe(10_439);
    expect(weights.classes).toEqual(['closed', 'aa', 'ih', 'ou', 'ee', 'oh']);
  });

  it('rejects a mismatched schema version or missing state key', () => {
    expect(() => parseVisemeCausalV3Weights({ schemaVersion: 2 })).toThrow(/schemaVersion/);
    expect(() =>
      parseVisemeCausalV3Weights({
        schemaVersion: 3,
        classes: ['closed', 'aa', 'ih', 'ou', 'ee', 'oh'],
        hiddenDim: 32,
        nBlocks: 3,
        dilations: [1, 2, 4],
        stateDict: {},
      }),
    ).toThrow(/Missing stateDict key/);
  });
});

describe('StreamingVisemeCausalV3', () => {
  it('produces finite, normalized 6-class outputs over a sequence', async () => {
    const weights = await loadWeights();
    const runtime = new StreamingVisemeCausalV3(weights);
    const features = syntheticFeatures(8);
    const results = runtime.forwardSequence(features);

    expect(results.length).toBe(8);
    for (const frame of results) {
      expect(frame.probs.length).toBe(6);
      const probSum = frame.probs.reduce((a, b) => a + b, 0);
      expect(probSum).toBeCloseTo(1, 6);
      for (const p of frame.probs) {
        expect(Number.isFinite(p)).toBe(true);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(1);
      }
      expect(frame.openness).toBeGreaterThanOrEqual(0);
      expect(frame.openness).toBeLessThanOrEqual(1);
      expect(Number.isFinite(frame.closedProb)).toBe(true);
      for (const v of ['aa', 'ih', 'ou', 'ee', 'oh'] as const) {
        expect(Number.isFinite(frame.weights[v])).toBe(true);
      }
    }
  });

  it('matches the utterance forward when stepped frame-by-frame', async () => {
    const weights = await loadWeights();
    const batch = new StreamingVisemeCausalV3(weights);
    const stream = new StreamingVisemeCausalV3(weights);
    const features = syntheticFeatures(8);

    const batchOut = batch.forwardSequence(features);
    let streamed: ReturnType<typeof stream.step> | null = null;
    for (const feat of features) streamed = stream.step(feat);

    expect(streamed).not.toBeNull();
    const last = batchOut[batchOut.length - 1]!;
    for (let c = 0; c < 6; c += 1) {
      expect(streamed!.probs[c]).toBeCloseTo(last.probs[c]!, 4);
    }
    expect(streamed!.openness).toBeCloseTo(last.openness, 4);
  });

  it('reset clears the streaming state', async () => {
    const weights = await loadWeights();
    const runtime = new StreamingVisemeCausalV3(weights);
    for (const feat of syntheticFeatures(4)) runtime.step(feat);
    runtime.reset();
    expect(runtime['stepOutput'].closedProb).toBe(0);
    expect(runtime['stepOutput'].openness).toBe(0);
  });
});

describe('VisemeCausalLipSyncAdapter', () => {
  it('reports null/uncertain before the first frame and stays finite after feeding', async () => {
    const weights = await loadWeights();
    const adapter = new VisemeCausalLipSyncAdapter(weights);
    expect(adapter.lastClosedProb).toBe(0);
    expect(adapter.isLastConfident()).toBe(false);

    const feat = adapter.featureScratch;
    const source = syntheticFeatures(1)[0]!;
    feat.set(source);
    const frame = adapter.feedFrame(feat);
    expect(Number.isFinite(frame.openness)).toBe(true);
    expect(Number.isFinite(frame.closedProb)).toBe(true);
    expect(typeof adapter.isLastConfident()).toBe('boolean');
  });
});

describe('Causal V3 loader', () => {
  it('defaults to disabled with a bounded fetch timeout', () => {
    expect(DEFAULT_CAUSAL_V3_ENABLED).toBe(false);
    expect(DEFAULT_CAUSAL_V3_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('accepts an injected payload without fetching', async () => {
    const weights = await loadWeights();
    const loaded = await loadVisemeCausalV3Weights({ payload: weights });
    expect(loaded.modelId).toBe(weights.modelId);
  });

  it('rejects when the fetch fails or returns an error status', async () => {
    const failingFetch = vi.fn().mockRejectedValue(new Error('network down'));
    await expect(
      loadVisemeCausalV3Weights({ fetchFn: failingFetch, url: '/viseme-causal-v3.json' }),
    ).rejects.toThrow(/network down/);

    const badStatus = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    await expect(
      loadVisemeCausalV3Weights({ fetchFn: badStatus as never, url: '/viseme-causal-v3.json' }),
    ).rejects.toThrow(/HTTP 500/);
  });
});
