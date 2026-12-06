import { clamp, SpringScalar } from './math.js';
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
 * 2. mic       — live microphone analyser input
 * 3. moment    — 2.5s automatic speech burst triggered by an Emotion Moment
 * 4. simulated — continuous silent simulated speech toggle
 * 5. idle      — silent (`sil`, amplitude 0)
 */
export class LipSyncEngine {
  private readonly rng: Rng;
  private readonly visemeSprings: Record<VowelViseme, SpringScalar>;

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
    this.visemeSprings = {
      aa: new SpringScalar(0),
      ih: new SpringScalar(0),
      ou: new SpringScalar(0),
      ee: new SpringScalar(0),
      oh: new SpringScalar(0),
    };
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

  public step(
    dt: number,
    input: LipSyncStepInput,
    outVisemes: VisemeWeightMap,
    outResult: LipSyncStepResult,
  ): void {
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
      targetVowel = input.micViseme;
      targetAmplitude = clamp(input.micAmplitude, 0, 1);
    } else if (this.momentBurstRemainingSec > 0) {
      activeSource = 'moment';
      const fadeOut = clamp(this.momentBurstRemainingSec / 0.25, 0, 1);
      targetAmplitude = this.stepCadence(dt) * fadeOut;
      targetVowel = targetAmplitude > 0.02 ? this.currentVowel : null;
    } else if (input.simulatedSpeechActive) {
      activeSource = 'simulated';
      targetAmplitude = this.stepCadence(dt);
      targetVowel = targetAmplitude > 0.02 ? this.currentVowel : null;
    } else {
      activeSource = 'idle';
      targetVowel = null;
      targetAmplitude = 0;
    }

    let hasMicWeights = false;
    if (activeSource === 'mic' && input.micWeights) {
      const mw = input.micWeights;
      const weightSum = mw.aa + mw.ih + mw.ou + mw.ee + mw.oh;
      if (Number.isFinite(weightSum) && weightSum > 0.001) {
        hasMicWeights = true;
      }
    }

    // Crisp spring response for lively lip-sync without mechanical snapping
    const omega = activeSource === 'manual' ? 28 : 24;
    const zeta = 0.92;

    let maxWeight = 0;
    for (let i = 0; i < VOWEL_VISEMES.length; i++) {
      const vowel = VOWEL_VISEMES[i]!;
      const target = hasMicWeights
        ? clamp(input.micWeights![vowel], 0, 1)
        : targetVowel === vowel
          ? targetAmplitude
          : 0;
      const w = clamp(this.visemeSprings[vowel].step(target, dt, omega, zeta), 0, 1);
      outVisemes[vowel] = w < 0.003 ? 0 : w;
      if (outVisemes[vowel] > maxWeight) {
        maxWeight = outVisemes[vowel];
      }
    }

    outResult.activeSource = activeSource;
    outResult.amplitude = hasMicWeights
      ? Math.max(maxWeight, targetAmplitude > 0.01 ? targetAmplitude : 0)
      : maxWeight;
  }
}
