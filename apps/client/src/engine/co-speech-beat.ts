import type { CoSpeechBeatMode } from '@neeko/protocol';
import { clamp, clampDt, damp } from './math.js';

export interface CoSpeechBeatInput {
  elapsedSec: number;
  isSpeaking: boolean;
  lipSyncAmplitude: number;
  arousal: number;
  beatMode: CoSpeechBeatMode;
  torsoOwnedByExplicitClip: boolean;
  leftArmOwnedByExplicitClip: boolean;
  rightArmOwnedByExplicitClip: boolean;
  headOwnedByExplicitClip: boolean;
}

export interface CoSpeechBeatOutput {
  headNodRad: number;
  headTiltRad: number;
  chestPitchRad: number;
  chestYawRad: number;
  leftShoulderRollRad: number;
  rightShoulderRollRad: number;
  leftUpperArmPitchRad: number;
  leftLowerArmBendRad: number;
  rightUpperArmPitchRad: number;
  rightLowerArmBendRad: number;
  beatEnvelope: number;
  leftArmYielded: boolean;
  rightArmYielded: boolean;
}

export function createInitialCoSpeechBeatInput(): CoSpeechBeatInput {
  return {
    elapsedSec: 0,
    isSpeaking: false,
    lipSyncAmplitude: 0,
    arousal: 0.3,
    beatMode: 'auto',
    torsoOwnedByExplicitClip: false,
    leftArmOwnedByExplicitClip: false,
    rightArmOwnedByExplicitClip: false,
    headOwnedByExplicitClip: false,
  };
}

export function createInitialCoSpeechBeatOutput(): CoSpeechBeatOutput {
  return {
    headNodRad: 0,
    headTiltRad: 0,
    chestPitchRad: 0,
    chestYawRad: 0,
    leftShoulderRollRad: 0,
    rightShoulderRollRad: 0,
    leftUpperArmPitchRad: 0,
    leftLowerArmBendRad: 0,
    rightUpperArmPitchRad: 0,
    rightLowerArmBendRad: 0,
    beatEnvelope: 0,
    leftArmYielded: false,
    rightArmYielded: false,
  };
}

const MODE_SCALE: Readonly<Record<CoSpeechBeatMode, number>> = {
  off: 0,
  subtle: 0.55,
  auto: 1.0,
  emphatic: 1.4,
};

/**
 * Pure TypeScript BEAT 83% non-semantic co-speech prosody beat generator.
 * Outputs subtle additive head nods, shoulder emphasis, and forearm/upper-arm
 * prosodic beats when upper channels are unowned, yielding immediately whenever
 * an explicit arm/torso/head clip locks that skeletal channel.
 * Zero `three` imports and zero per-frame allocations.
 */
export class CoSpeechBeatEngine {
  private envelope = 0;
  private prevAmp = 0;
  private onsetImpulse = 0;
  private beatPhase = 0;

  public reset(): void {
    this.envelope = 0;
    this.prevAmp = 0;
    this.onsetImpulse = 0;
    this.beatPhase = 0;
  }

  public step(rawDtSec: number, input: Readonly<CoSpeechBeatInput>, out: CoSpeechBeatOutput): void {
    const dt = clampDt(rawDtSec);
    const t = Number.isFinite(input.elapsedSec) ? input.elapsedSec : 0;
    const rawAmp = Number.isFinite(input.lipSyncAmplitude) ? clamp(input.lipSyncAmplitude, 0, 1) : 0;
    const arousal = Number.isFinite(input.arousal) ? clamp(input.arousal, 0, 1) : 0.3;
    const modeScale = MODE_SCALE[input.beatMode] ?? 1.0;

    // Prosodic syllable onset detector + smooth phrase envelope
    const deltaAmp = Math.max(0, rawAmp - this.prevAmp);
    this.prevAmp = rawAmp;

    if (input.isSpeaking && rawAmp > 0.02 && modeScale > 0) {
      if (deltaAmp > 0.03) {
        this.onsetImpulse = clamp(this.onsetImpulse + deltaAmp * 1.9, 0, 1);
      }
      const targetEnv = clamp((0.35 + 0.65 * rawAmp + 0.3 * this.onsetImpulse) * modeScale, 0, 1.35);
      this.envelope = dt > 0 ? damp(this.envelope, targetEnv, 14, dt) : targetEnv;
      this.onsetImpulse = dt > 0 ? damp(this.onsetImpulse, 0, 7.5, dt) : 0;
      if (dt > 0) {
        this.beatPhase += dt * (2.6 + arousal * 1.6);
      }
    } else {
      this.onsetImpulse = dt > 0 ? damp(this.onsetImpulse, 0, 10, dt) : 0;
      this.envelope = dt > 0 ? damp(this.envelope, 0, 10, dt) : 0;
      if (this.envelope < 0.002) {
        this.envelope = 0;
      }
    }

    const env = this.envelope;
    out.beatEnvelope = clamp(env, 0, 1);
    out.leftArmYielded = input.leftArmOwnedByExplicitClip;
    out.rightArmYielded = input.rightArmOwnedByExplicitClip;

    if (env <= 0 || modeScale === 0) {
      out.headNodRad = 0;
      out.headTiltRad = 0;
      out.chestPitchRad = 0;
      out.chestYawRad = 0;
      out.leftShoulderRollRad = 0;
      out.rightShoulderRollRad = 0;
      out.leftUpperArmPitchRad = 0;
      out.leftLowerArmBendRad = 0;
      out.rightUpperArmPitchRad = 0;
      out.rightLowerArmBendRad = 0;
      return;
    }

    const phraseWave = Math.sin(this.beatPhase);
    const harmonicWave = Math.sin(this.beatPhase * 1.618 + 0.7);
    const slowDrift = Math.sin(t * 1.35);

    // Head & Gaze beats (attenuate slightly if headGaze is explicitly owned, yield fully on rigid lock)
    const headScale = input.headOwnedByExplicitClip ? 0.0 : 1.0;
    out.headNodRad = clamp(env * (0.018 + 0.024 * phraseWave) * headScale, -0.05, 0.05);
    out.headTiltRad = clamp(env * 0.022 * harmonicWave * headScale, -0.035, 0.035);

    // Torso engagement beats (yield immediately when torsoSpine is explicitly locked)
    const torsoScale = input.torsoOwnedByExplicitClip ? 0.0 : 1.0;
    out.chestPitchRad = clamp(env * (0.012 + 0.014 * phraseWave) * torsoScale, -0.03, 0.03);
    out.chestYawRad = clamp(env * 0.018 * slowDrift * torsoScale, -0.025, 0.025);

    // Shoulder emphasis follows unowned arm/torso channels
    out.leftShoulderRollRad = input.leftArmOwnedByExplicitClip
      ? 0
      : clamp(env * (0.014 + 0.016 * phraseWave), -0.035, 0.035);
    out.rightShoulderRollRad = input.rightArmOwnedByExplicitClip
      ? 0
      : clamp(-env * (0.014 + 0.016 * harmonicWave), -0.035, 0.035);

    // Left / Right Arm prosody beat offsets — yield IMMEDIATELY to 0 when explicit clip locks the arm
    if (input.leftArmOwnedByExplicitClip) {
      out.leftUpperArmPitchRad = 0;
      out.leftLowerArmBendRad = 0;
    } else {
      out.leftUpperArmPitchRad = clamp(env * (0.035 + 0.038 * phraseWave), -0.09, 0.09);
      out.leftLowerArmBendRad = clamp(-env * (0.045 + 0.05 * Math.max(0, phraseWave)), -0.12, 0.02);
    }

    if (input.rightArmOwnedByExplicitClip) {
      out.rightUpperArmPitchRad = 0;
      out.rightLowerArmBendRad = 0;
    } else {
      out.rightUpperArmPitchRad = clamp(env * (0.035 + 0.038 * harmonicWave), -0.09, 0.09);
      out.rightLowerArmBendRad = clamp(env * (0.045 + 0.05 * Math.max(0, harmonicWave)), -0.02, 0.12);
    }
  }
}
