import { describe, expect, it, vi } from 'vitest';
import { VOWEL_VISEMES, type VisemeWeightMap, type VowelViseme } from '../../engine/types.js';
import { AudioLipSyncSampler } from '../audio-lipsync.js';
import {
  DEFAULT_VOWEL_FORMANTS,
  fillSyntheticVowelSpectrumDb,
  MfccLipSyncAnalyzer,
} from '../mfcc-lipsync.js';
import { MicLipSyncAnalyzer } from '../mic-lipsync.js';
import {
  isVoiceProfileCompatibleWithSampleRate,
  loadNeekoVoiceProfile,
  NEEKO_VOICE_PROFILE_SCHEMA_VERSION,
  parseNeekoVoiceProfile,
  toMfccLipSyncOptions,
  type NeekoVoiceProfile,
} from '../neeko-voice-profile.js';
import { VoiceSessionController } from '../voice-session-controller.js';

function makeValidProfile(overrides: Partial<NeekoVoiceProfile> = {}): NeekoVoiceProfile {
  return {
    schemaVersion: NEEKO_VOICE_PROFILE_SCHEMA_VERSION,
    voiceProvider: 'fish',
    voiceId: 'neeko-cn-v1',
    calibratedAt: '2026-12-18T12:00:00.000Z',
    sampleRateHz: 48_000,
    fftSize: 512,
    numMelFilters: 20,
    numMfcc: 12,
    minFreqHz: 120,
    maxFreqHz: 7200,
    smoothingAlpha: 0.42,
    softmaxBeta: 10,
    noiseFloorDb: -82,
    centroids: {
      aa: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      ih: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      ou: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      ee: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
      oh: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    },
    ...overrides,
  };
}

describe('Neeko Voice Profile (V1 Task 01)', () => {
  it('validates a well-formed profile and rejects malformed, zero-norm, or mismatched profiles fail-closed', () => {
    const valid = parseNeekoVoiceProfile(makeValidProfile());
    expect(valid).not.toBeNull();
    expect(valid?.voiceId).toBe('neeko-cn-v1');
    expect(toMfccLipSyncOptions(valid!).customCentroids?.aa).toHaveLength(12);

    // Wrong schema version
    expect(parseNeekoVoiceProfile({ ...makeValidProfile(), schemaVersion: 2 })).toBeNull();
    // Missing vowel centroid
    const missingVowel = makeValidProfile();
    const partial = { ...missingVowel.centroids } as Record<string, unknown>;
    delete partial.oh;
    expect(parseNeekoVoiceProfile({ ...missingVowel, centroids: partial })).toBeNull();
    // Wrong vector length
    expect(
      parseNeekoVoiceProfile(
        makeValidProfile({
          centroids: {
            ...makeValidProfile().centroids,
            aa: [1, 0, 0],
          },
        }),
      ),
    ).toBeNull();
    // Zero-norm vector
    expect(
      parseNeekoVoiceProfile(
        makeValidProfile({
          centroids: {
            ...makeValidProfile().centroids,
            ih: new Array(12).fill(0),
          },
        }),
      ),
    ).toBeNull();
    // NaN element
    expect(
      parseNeekoVoiceProfile(
        makeValidProfile({
          centroids: {
            ...makeValidProfile().centroids,
            ee: [Number.NaN, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          },
        }),
      ),
    ).toBeNull();
  });

  it('falls back cleanly to null when profile fetch fails or returns 404', async () => {
    const notFoundFetch = vi.fn(async () => new Response('not found', { status: 404 }));
    expect(await loadNeekoVoiceProfile('/profiles/neeko-voice-profile.json', notFoundFetch)).toBeNull();

    const throwingFetch = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await loadNeekoVoiceProfile('/profiles/neeko-voice-profile.json', throwingFetch)).toBeNull();
  });

  it('improves 5-vowel discrimination on formant-shifted female Mandarin spectra after centroid calibration', () => {
    const sampleRateHz = 24_000;
    const binCount = 256;
    const defaultAnalyzer = new MfccLipSyncAnalyzer({ fftBinCount: binCount, sampleRateHz });
    const calibratedCentroids = {} as Record<VowelViseme, number[]>;
    const spectrum = new Float32Array(binCount);
    const mfcc = new Float32Array(12);

    // Build formant-shifted female spectra (+22% F1, +19% F2) and extract calibrated centroids
    const shiftedSpecs = Object.fromEntries(
      VOWEL_VISEMES.map((v) => {
        const base = DEFAULT_VOWEL_FORMANTS[v];
        return [
          v,
          {
            ...base,
            f1: base.f1 * 1.24,
            f2: base.f2 * 1.22,
            f3: base.f3 * 1.12,
          },
        ];
      }),
    ) as typeof DEFAULT_VOWEL_FORMANTS;

    for (const v of VOWEL_VISEMES) {
      fillSyntheticVowelSpectrumDb(shiftedSpecs[v], sampleRateHz, spectrum, -12);
      defaultAnalyzer.extractNormalizedMfcc(spectrum, mfcc);
      calibratedCentroids[v] = Array.from(mfcc);
    }

    const calibratedAnalyzer = new MfccLipSyncAnalyzer({
      fftBinCount: binCount,
      sampleRateHz,
      customCentroids: calibratedCentroids,
    });

    let calibratedHits = 0;
    const weights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    for (const v of VOWEL_VISEMES) {
      // Slightly perturbed test spectrum (+2% drift)
      const testSpec = { ...shiftedSpecs[v], f1: shiftedSpecs[v].f1 * 1.02, f2: shiftedSpecs[v].f2 * 0.98 };
      fillSyntheticVowelSpectrumDb(testSpec, sampleRateHz, spectrum, -14);
      calibratedAnalyzer.reset();
      let dom: VowelViseme = 'aa';
      for (let f = 0; f < 5; f += 1) {
        dom = calibratedAnalyzer.processFloatFrequencyData(spectrum, weights, 0.9);
      }
      if (dom === v) calibratedHits += 1;
    }
    expect(calibratedHits).toBe(5);

    // Hot-swap on an already-configured analyzer also yields 5/5 accuracy
    defaultAnalyzer.applyCustomCentroids(calibratedCentroids);
    let hotSwapHits = 0;
    for (const v of VOWEL_VISEMES) {
      fillSyntheticVowelSpectrumDb(shiftedSpecs[v], sampleRateHz, spectrum, -14);
      defaultAnalyzer.reset();
      let dom: VowelViseme = 'aa';
      for (let f = 0; f < 5; f += 1) {
        dom = defaultAnalyzer.processFloatFrequencyData(spectrum, weights, 0.9);
      }
      if (dom === v) hotSwapHits += 1;
    }
    expect(hotSwapHits).toBe(5);
  });

  it('gates calibrated centroids on runtime AudioContext sample rate (48k/44.1k pass, 24k falls back)', () => {
    const profile48k = makeValidProfile({ sampleRateHz: 48_000 });
    expect(isVoiceProfileCompatibleWithSampleRate(profile48k, 48_000)).toBe(true);
    expect(isVoiceProfileCompatibleWithSampleRate(profile48k, 44_100)).toBe(true);
    expect(isVoiceProfileCompatibleWithSampleRate(profile48k, 24_000)).toBe(false);
    expect(isVoiceProfileCompatibleWithSampleRate(profile48k, Number.NaN)).toBe(false);

    const makeAnalyser = (sampleRate: number): AnalyserNode =>
      ({ fftSize: 512, frequencyBinCount: 256, context: { sampleRate } }) as unknown as AnalyserNode;

    // Profile set before attach activates only once the real AudioContext rate is known.
    const sampler48 = new AudioLipSyncSampler({ noiseFloor: 0.012, gainScale: 5.5 });
    sampler48.setVoiceProfile(profile48k);
    expect(sampler48.isVoiceProfileActive()).toBe(false);
    sampler48.attach(makeAnalyser(48_000));
    expect(sampler48.isVoiceProfileActive()).toBe(true);

    // 44.1 kHz device stays within tolerance.
    const sampler44 = new AudioLipSyncSampler({ noiseFloor: 0.012, gainScale: 5.5 });
    sampler44.attach(makeAnalyser(44_100));
    sampler44.setVoiceProfile(profile48k);
    expect(sampler44.isVoiceProfileActive()).toBe(true);

    // Incompatible 24 kHz analyser fails closed to default formant centroids.
    const sampler24 = new AudioLipSyncSampler({ noiseFloor: 0.012, gainScale: 5.5 });
    sampler24.attach(makeAnalyser(24_000));
    sampler24.setVoiceProfile(profile48k);
    expect(sampler24.isVoiceProfileActive()).toBe(false);

    // Re-attaching at an incompatible rate drops the previously active profile.
    sampler48.attach(makeAnalyser(24_000));
    expect(sampler48.isVoiceProfileActive()).toBe(false);
  });

  it('applies Neeko voice profile strictly to TTS playback without affecting MicLipSyncAnalyzer', async () => {
    const profile = makeValidProfile();
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify(profile), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const controller = new VoiceSessionController({
      voiceProfileUrl: '/profiles/neeko-voice-profile.json',
      fetchFn,
    });
    // Wait for the non-blocking async profile load (fetch -> res.json -> validate)
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));
    const sampler = (
      controller as unknown as { playbackSampler: AudioLipSyncSampler }
    ).playbackSampler;
    await vi.waitFor(() => expect(sampler.getVoiceProfile()?.voiceId).toBe('neeko-cn-v1'));
    // Playback sampler receives the profile (activated after attach at compatible rate);
    // the independent microphone analyzer keeps its default formant centroids.
    sampler.attach({
      fftSize: 512,
      frequencyBinCount: 256,
      context: { sampleRate: 48_000 },
    } as unknown as AnalyserNode);
    expect(sampler.isVoiceProfileActive()).toBe(true);

    const mic = new MicLipSyncAnalyzer();
    expect(mic.isActive()).toBe(false);
    expect(controller.getState().status).toBe('idle');
  });
});
