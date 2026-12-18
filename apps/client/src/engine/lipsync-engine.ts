import { clamp, clampDt, damp, lerp } from './math.js';
import {
  VOWEL_VISEMES,
  type LipSyncSource,
  type Rng,
  type VisemeWeightMap,
  type VowelViseme,
} from './types.js';

export interface LipSyncStepInput {
  manualViseme: VowelViseme | null;
  micActive: boolean;
  micAmplitude: number;
  micViseme: VowelViseme;
  micWeights?: Readonly<VisemeWeightMap> | null;
  simulatedSpeechActive: boolean;
}

export interface LipSyncStepResult {
  activeSource: LipSyncSource;
  amplitude: number;
}

/**
 * Deterministic, zero-allocation Lip-Sync priority arbiter & syllable generator.
 *
 * Strict priority order (highest to lowest):
 * 1. manual    — single-viseme press-and-hold inspection button
 * 2. mic       — TTS playback or live microphone analyser input
 * 3. moment    — 2.5s automatic speech burst triggered by an Emotion Moment
 * 4. simulated — continuous silent simulated speech toggle
 * 5. idle      — silent (`sil`, amplitude 0)
 */
export class LipSyncEngine {
  private readonly rng: Rng;
  private readonly vowelMix: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private opening = 0;

  private momentBurstRemainingSec = 0;

  // Deterministic syllable phrase generator state
  private inPause = false;
  private segmentDurationSec = 0.14;
  private segmentElapsedSec = 0;
  private syllablesLeftInPhrase = 5;
  private currentVowel: VowelViseme = 'aa';
  private peakAmplitude = 0.72;

  constructor(rng: Rng) {
    this.rng = rng;
  }

  public triggerMomentBurst(durationSec = 2.5): void {
    this.momentBurstRemainingSec = Math.max(0, durationSec);
    // Start immediately on a fresh spoken syllable instead of mid-pause
    this.inPause = false;
    this.segmentElapsedSec = 0;
    this.syllablesLeftInPhrase = 4 + Math.floor(this.rng() * 4);
    this.pickNextSyllable();
  }

  public clearMomentBurst(): void {
    this.momentBurstRemainingSec = 0;
  }

  public getMomentBurstRemainingSec(): number {
    return this.momentBurstRemainingSec;
  }

  private pickNextSyllable(): void {
    // Weighted toward open conversational vowels (aa / oh / ee / ih / ou)
    const r = this.rng();
    let next: VowelViseme = 'aa';
    if (r < 0.30) next = 'aa';
    else if (r < 0.50) next = 'oh';
    else if (r < 0.68) next = 'ee';
    else if (r < 0.85) next = 'ih';
    else next = 'ou';

    // Avoid repeating identical vowel twice in a row for crisp visual movement
    if (next === this.currentVowel) {
      const idx = VOWEL_VISEMES.indexOf(next);
      next = VOWEL_VISEMES[(idx + 1) % VOWEL_VISEMES.length]!;
    }

    this.currentVowel = next;
    this.segmentDurationSec = 0.11 + this.rng() * 0.085;
    this.peakAmplitude = 0.58 + this.rng() * 0.34;
    this.segmentElapsedSec = 0;
  }

  private stepCadence(dt: number): number {
    if (dt > 0) {
      this.segmentElapsedSec += dt;
      if (this.segmentElapsedSec >= this.segmentDurationSec) {
        if (this.inPause) {
          this.inPause = false;
          this.syllablesLeftInPhrase = 3 + Math.floor(this.rng() * 5);
          this.pickNextSyllable();
        } else {
          this.syllablesLeftInPhrase -= 1;
          if (this.syllablesLeftInPhrase <= 0) {
            this.inPause = true;
            this.segmentDurationSec = 0.18 + this.rng() * 0.24;
            this.segmentElapsedSec = 0;
          } else {
            this.pickNextSyllable();
          }
        }
      }
    }

    if (this.inPause) {
      return 0;
    }

    const phase = clamp(this.segmentElapsedSec / this.segmentDurationSec, 0, 1);
    // Smooth speech syllable envelope (sine arch with quick attack)
    const arch = Math.sin(Math.pow(phase, 0.78) * Math.PI);
    return clamp(arch * this.peakAmplitude, 0, 1);
  }

  private blendVowels(
    vowel: VowelViseme,
    weights: Readonly<VisemeWeightMap> | null | undefined,
    blend: number,
  ): void {
    // MFCC weights already contain a smoothed amplitude. Take only their proportions
    // so loudness is applied once, even when the spectrum lags behind the audio.
    let sum = 0;
    if (weights) {
      for (let i = 0; i < VOWEL_VISEMES.length; i++) {
        sum += Math.max(0, weights[VOWEL_VISEMES[i]!]);
      }
    }
    const useWeights = Number.isFinite(sum) && sum > 0.001;
    for (let i = 0; i < VOWEL_VISEMES.length; i++) {
      const v = VOWEL_VISEMES[i]!;
      const target = useWeights && weights ? Math.max(0, weights[v]) / sum : Number(v === vowel);
      this.vowelMix[v] = lerp(this.vowelMix[v], target, blend);
    }
  }

  public step(
    rawDt: number,
    input: LipSyncStepInput,
    outVisemes: VisemeWeightMap,
    outResult: LipSyncStepResult,
  ): void {
    const dt = clampDt(rawDt);
    // Always tick Moment burst timer regardless of higher-priority override so it never hangs
    if (dt > 0 && this.momentBurstRemainingSec > 0) {
      this.momentBurstRemainingSec = Math.max(0, this.momentBurstRemainingSec - dt);
    }

    let activeSource: LipSyncSource = 'idle';
    let targetVowel: VowelViseme | null = null;
    let targetAmplitude = 0;

    if (input.manualViseme !== null) {
      activeSource = 'manual';
      targetVowel = input.manualViseme;
      targetAmplitude = 0.92;
    } else if (input.micActive) {
      activeSource = 'mic';
      // Match AudioLipSyncSampler's gate even if an earlier spectrum is still present.
      if (Number.isFinite(input.micAmplitude) && input.micAmplitude > 0.01) {
        targetVowel = input.micViseme;
        targetAmplitude = Math.min(input.micAmplitude, 1);
      }
    } else if (this.momentBurstRemainingSec > 0 || input.simulatedSpeechActive) {
      activeSource = this.momentBurstRemainingSec > 0 ? 'moment' : 'simulated';
      const fadeOut = activeSource === 'moment' ? Math.min(this.momentBurstRemainingSec / 0.25, 1) : 1;
      targetAmplitude = this.stepCadence(dt) * fadeOut;
      // Begin shaping the next syllable at the arch boundary, even at zero amplitude.
      targetVowel = this.inPause ? null : this.currentVowel;
    }

    const micWeights = activeSource === 'mic' ? input.micWeights : null;
    if (targetVowel !== null && dt > 0) {
      // Crossfade the whole mix together (~90% in 90 ms). A fresh onset or a
      // manual inspection starts on the requested shape without the last vowel.
      const blend = this.opening === 0 || activeSource === 'manual' ? 1 : 1 - Math.exp(-26 * dt);
      this.blendVowels(targetVowel, micWeights, blend);
    }

    // One monotone opening envelope for all five shapes. Bridge short syllable
    // dips but close fully within 150 ms of silence or 100 ms of a stopped source.
    let rate = targetAmplitude > this.opening ? 32 : 22;
    if (targetVowel === null) rate = activeSource === 'idle' ? 60 : 40;
    this.opening = damp(this.opening, targetAmplitude, rate, dt);
    // Snap only the release tail to zero. Small contributions still matter in a quiet blend.
    if (targetAmplitude === 0 && this.opening < 0.003) this.opening = 0;
    for (let i = 0; i < VOWEL_VISEMES.length; i++) {
      const v = VOWEL_VISEMES[i]!;
      outVisemes[v] = this.vowelMix[v] * this.opening;
    }

    outResult.activeSource = activeSource;
    // Preserve audio onsets for co-speech beats without a dip as vowels cross.
    outResult.amplitude = micWeights ? Math.max(this.opening, targetAmplitude) : this.opening;
  }
}
