import { VOWEL_VISEMES, type VowelViseme } from '../engine/types.js';
import type { MfccLipSyncOptions } from './mfcc-lipsync.js';

export const NEEKO_VOICE_PROFILE_SCHEMA_VERSION = 1 as const;
export const DEFAULT_NEEKO_VOICE_PROFILE_URL = '/profiles/neeko-voice-profile.json';
/**
 * Maximum relative difference between the profile's calibration sample rate and the
 * runtime WebAudio `AudioContext` sample rate before calibrated centroids are rejected
 * (fail-closed back to default formant centroids). 48 kHz ↔ 44.1 kHz (~8.8%) passes;
 * 24 kHz ↔ 48 kHz (100%) falls back.
 */
export const VOICE_PROFILE_SAMPLE_RATE_TOLERANCE = 0.15;

/** True when calibrated centroids live in the same MFCC feature space as the runtime rate. */
export function isVoiceProfileCompatibleWithSampleRate(
  profile: Pick<NeekoVoiceProfile, 'sampleRateHz'>,
  runtimeSampleRateHz: number,
  tolerance: number = VOICE_PROFILE_SAMPLE_RATE_TOLERANCE,
): boolean {
  if (!Number.isFinite(runtimeSampleRateHz) || runtimeSampleRateHz <= 0) return false;
  if (!Number.isFinite(profile.sampleRateHz) || profile.sampleRateHz <= 0) return false;
  return Math.abs(runtimeSampleRateHz - profile.sampleRateHz) / profile.sampleRateHz <= tolerance;
}

export interface NeekoVoiceProfileEvaluation {
  readonly heldOutUtterances: number;
  readonly defaultAccuracy: number;
  readonly calibratedAccuracy: number;
  readonly bilabialMeanDipRatio?: number;
  readonly bilabialCompensationRecommended?: boolean;
}

export interface NeekoVoiceProfile {
  readonly schemaVersion: 1;
  readonly voiceProvider: string;
  readonly voiceId: string;
  readonly calibratedAt: string;
  readonly sampleRateHz: number;
  readonly fftSize: number;
  readonly numMelFilters: number;
  readonly numMfcc: number;
  readonly minFreqHz: number;
  readonly maxFreqHz: number;
  readonly smoothingAlpha: number;
  readonly softmaxBeta: number;
  readonly noiseFloorDb: number;
  readonly centroids: Readonly<Record<VowelViseme, readonly number[]>>;
  readonly evaluation?: NeekoVoiceProfileEvaluation;
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Validates and normalizes an untrusted `neeko-voice-profile.json` payload.
 * Returns `null` on any structural, dimension, NaN/Infinity, or zero-norm error
 * so callers fall back cleanly to default MFCC formant centroids.
 */
export function parseNeekoVoiceProfile(raw: unknown): NeekoVoiceProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  if (obj.schemaVersion !== NEEKO_VOICE_PROFILE_SCHEMA_VERSION) return null;
  if (typeof obj.voiceProvider !== 'string' || obj.voiceProvider.trim().length === 0) return null;
  if (typeof obj.voiceId !== 'string' || obj.voiceId.trim().length === 0) return null;
  if (typeof obj.calibratedAt !== 'string' || obj.calibratedAt.trim().length === 0) return null;

  if (!isFinitePositive(obj.sampleRateHz)) return null;
  if (!isFinitePositive(obj.fftSize) || !Number.isInteger(obj.fftSize)) return null;
  if (!isFinitePositive(obj.numMelFilters) || !Number.isInteger(obj.numMelFilters) || obj.numMelFilters < 8) {
    return null;
  }
  if (!isFinitePositive(obj.numMfcc) || !Number.isInteger(obj.numMfcc) || obj.numMfcc < 4) {
    return null;
  }
  if (!isFinitePositive(obj.minFreqHz) || !isFinitePositive(obj.maxFreqHz) || obj.maxFreqHz <= obj.minFreqHz) {
    return null;
  }
  if (!isFiniteNumber(obj.smoothingAlpha) || obj.smoothingAlpha < 0.05 || obj.smoothingAlpha > 1) {
    return null;
  }
  if (!isFiniteNumber(obj.softmaxBeta) || obj.softmaxBeta < 1) {
    return null;
  }
  if (!isFiniteNumber(obj.noiseFloorDb) || obj.noiseFloorDb > 0 || obj.noiseFloorDb < -120) {
    return null;
  }

  const rawCentroids = obj.centroids;
  if (!rawCentroids || typeof rawCentroids !== 'object') return null;
  const centroidsRecord = rawCentroids as Record<string, unknown>;

  const validatedCentroids = {} as Record<VowelViseme, readonly number[]>;
  for (const vowel of VOWEL_VISEMES) {
    const vec = centroidsRecord[vowel];
    if (!Array.isArray(vec) || vec.length !== obj.numMfcc) return null;
    let normSq = 0;
    const copied: number[] = new Array(obj.numMfcc);
    for (let i = 0; i < obj.numMfcc; i += 1) {
      const v = vec[i];
      if (!isFiniteNumber(v)) return null;
      copied[i] = v;
      normSq += v * v;
    }
    if (normSq <= 1e-12) return null;
    validatedCentroids[vowel] = copied;
  }

  let evaluation: NeekoVoiceProfileEvaluation | undefined;
  if (obj.evaluation && typeof obj.evaluation === 'object') {
    const ev = obj.evaluation as Record<string, unknown>;
    if (
      isFinitePositive(ev.heldOutUtterances) &&
      isFiniteNumber(ev.defaultAccuracy) &&
      isFiniteNumber(ev.calibratedAccuracy)
    ) {
      evaluation = {
        heldOutUtterances: Math.floor(ev.heldOutUtterances),
        defaultAccuracy: ev.defaultAccuracy,
        calibratedAccuracy: ev.calibratedAccuracy,
        ...(isFiniteNumber(ev.bilabialMeanDipRatio)
          ? { bilabialMeanDipRatio: ev.bilabialMeanDipRatio }
          : {}),
        ...(typeof ev.bilabialCompensationRecommended === 'boolean'
          ? { bilabialCompensationRecommended: ev.bilabialCompensationRecommended }
          : {}),
      };
    }
  }

  return {
    schemaVersion: NEEKO_VOICE_PROFILE_SCHEMA_VERSION,
    voiceProvider: obj.voiceProvider.trim(),
    voiceId: obj.voiceId.trim(),
    calibratedAt: obj.calibratedAt.trim(),
    sampleRateHz: obj.sampleRateHz,
    fftSize: obj.fftSize,
    numMelFilters: obj.numMelFilters,
    numMfcc: obj.numMfcc,
    minFreqHz: obj.minFreqHz,
    maxFreqHz: obj.maxFreqHz,
    smoothingAlpha: obj.smoothingAlpha,
    softmaxBeta: obj.softmaxBeta,
    noiseFloorDb: obj.noiseFloorDb,
    centroids: validatedCentroids,
    ...(evaluation ? { evaluation } : {}),
  };
}

/**
 * Maps a validated `NeekoVoiceProfile` onto `MfccLipSyncOptions` for TTS playback.
 */
export function toMfccLipSyncOptions(profile: NeekoVoiceProfile): MfccLipSyncOptions {
  return {
    minFreqHz: profile.minFreqHz,
    maxFreqHz: profile.maxFreqHz,
    numMelFilters: profile.numMelFilters,
    numMfcc: profile.numMfcc,
    smoothingAlpha: profile.smoothingAlpha,
    softmaxBeta: profile.softmaxBeta,
    noiseFloorDb: profile.noiseFloorDb,
    customCentroids: profile.centroids,
  };
}

/**
 * Fetches and validates `neeko-voice-profile.json` without ever throwing or
 * delaying playback. Returns `null` when unavailable so the client falls back
 * seamlessly to default MFCC formant centroids.
 */
export async function loadNeekoVoiceProfile(
  url = DEFAULT_NEEKO_VOICE_PROFILE_URL,
  fetchFn: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined,
): Promise<NeekoVoiceProfile | null> {
  if (!fetchFn || !url) return null;
  try {
    const res = await fetchFn(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    return parseNeekoVoiceProfile(json);
  } catch {
    return null;
  }
}
