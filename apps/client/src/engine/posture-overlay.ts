import { clamp } from './math.js';

export interface EmbodiedPostureOverlayInput {
  elapsedSec: number;
  breathingPhase: number;
  chestLift: number;
  shoulderLift: number;
  headYaw: number;
  headPitch: number;
  eyeYaw: number;
  torsoYaw: number;
  lipSyncAmplitude: number;
  choreoHeadRollRad: number;
  choreoHeadPitchOffsetRad: number;
  isIdleClip: boolean;
  isSeated: boolean;
  headExplicitlyLocked?: boolean;
}

export interface EmbodiedPostureOverlayOutput {
  spinePitch: number;
  spineYaw: number;
  spineRoll: number;
  chestPitch: number;
  chestYaw: number;
  chestRoll: number;
  upperChestPitch: number;
  leftShoulderRoll: number;
  rightShoulderRoll: number;
  gazeCuriousHeadRollRad: number;
  speechMicroNodRad: number;
  targetHeadRollRad: number;
  targetHeadPitchOffsetRad: number;
}

export const MAX_CURIOUS_HEAD_ROLL_RAD = 0.045;
export const MAX_SPEECH_MICRO_NOD_RAD = 0.055;

export function createInitialEmbodiedPostureOverlayOutput(): EmbodiedPostureOverlayOutput {
  return {
    spinePitch: 0,
    spineYaw: 0,
    spineRoll: 0,
    chestPitch: 0,
    chestYaw: 0,
    chestRoll: 0,
    upperChestPitch: 0,
    leftShoulderRoll: 0,
    rightShoulderRoll: 0,
    gazeCuriousHeadRollRad: 0,
    speechMicroNodRad: 0,
    targetHeadRollRad: 0,
    targetHeadPitchOffsetRad: 0,
  };
}

/**
 * Pure, deterministic, zero-allocation embodied posture overlay layered over `.vrma` clips:
 * - Biomechanical torso follow (`torsoYaw` split 40% spine / 60% chest) across all clips
 * - Continuous chest/shoulder breathing + low-frequency idle weight-shift sway on `idle`/`sit_idle`
 * - Gaze-coupled curious head-roll tilt (`±0.045 rad`)
 * - Organic speech-cadence head micro-nods coupled to `lipSyncAmplitude`
 */
export function computeEmbodiedPostureOverlayInPlace(
  input: EmbodiedPostureOverlayInput,
  out: EmbodiedPostureOverlayOutput,
): void {
  const t = Number.isFinite(input.elapsedSec) ? input.elapsedSec : 0;
  const breathPhase = Number.isFinite(input.breathingPhase) ? input.breathingPhase : 0;
  const chestLift = Number.isFinite(input.chestLift) ? input.chestLift : 0;
  const shoulderLift = Number.isFinite(input.shoulderLift) ? input.shoulderLift : 0;
  const torsoYaw = Number.isFinite(input.torsoYaw) ? input.torsoYaw : 0;
  const headYaw = Number.isFinite(input.headYaw) ? input.headYaw : 0;
  const headLockScale = input.headExplicitlyLocked ? 0.25 : 1;
  const lipAmp = clamp(Number.isFinite(input.lipSyncAmplitude) ? input.lipSyncAmplitude : 0, 0, 1);

  // 1. Torso cascade (40% spine + 60% chest) runs on all .vrma clips
  let spineYaw = torsoYaw * 0.4;
  let chestYaw = torsoYaw * 0.6;
  let spinePitch = 0;
  let chestPitch = 0;
  let upperChestPitch = 0;
  let spineRoll = 0;
  let chestRoll = 0;
  let leftShoulderRoll = 0;
  let rightShoulderRoll = 0;

  // 2. Organic poised breathing + grounded micro weight-shift (alive without swaying side-to-side)
  if (input.isIdleClip) {
    const swayScale = input.isSeated ? 0.65 : 1.0;
    const breathHarmonic = Math.sin(breathPhase * 0.5);
    const swayRoll =
      (Math.sin(t * 0.36) * 0.004 +
        Math.sin(t * 0.22 + 1.15) * 0.002 +
        breathHarmonic * 0.0014) *
      swayScale;
    const swayPitch = (Math.sin(t * 0.34 + 0.4) * 0.003) * swayScale;
    const swayYaw = (Math.sin(t * 0.26 + 2.0) * 0.004) * swayScale;

    spinePitch = chestLift * 0.014 + swayPitch;
    chestPitch = -chestLift * 0.028 - swayPitch * 0.55;
    upperChestPitch = -chestLift * 0.016;

    spineRoll = swayRoll * 0.6;
    chestRoll = -swayRoll * 0.4;

    spineYaw += swayYaw * 0.45;
    chestYaw += swayYaw * 0.55;

    leftShoulderRoll = shoulderLift * 0.026;
    rightShoulderRoll = -shoulderLift * 0.026;
  }

  // 3. Gaze-coupled curious head-roll tilt (strictly bounded ±0.045 rad; decoupled from eyeYaw micro-saccades)
  const gazeCuriousHeadRollRad = clamp(
    -headYaw * 0.09,
    -MAX_CURIOUS_HEAD_ROLL_RAD,
    MAX_CURIOUS_HEAD_ROLL_RAD,
  );

  // 4. Organic speech-cadence head micro-nods coupled to lipSyncAmplitude
  let speechMicroNodRad = 0;
  if (lipAmp > 0.01) {
    const cadence = 0.6 * Math.sin(t * 5.4) + 0.4 * Math.sin(t * 8.9 + 1.1);
    speechMicroNodRad = clamp(
      lipAmp * (0.016 + 0.032 * cadence),
      -MAX_SPEECH_MICRO_NOD_RAD,
      MAX_SPEECH_MICRO_NOD_RAD,
    );
  }

  out.spinePitch = spinePitch;
  out.spineYaw = spineYaw;
  out.spineRoll = spineRoll;
  out.chestPitch = chestPitch;
  out.chestYaw = chestYaw;
  out.chestRoll = chestRoll;
  out.upperChestPitch = upperChestPitch;
  out.leftShoulderRoll = leftShoulderRoll;
  out.rightShoulderRoll = rightShoulderRoll;
  out.gazeCuriousHeadRollRad = gazeCuriousHeadRollRad * headLockScale;
  out.speechMicroNodRad = speechMicroNodRad * headLockScale;
  out.targetHeadRollRad = input.choreoHeadRollRad + out.gazeCuriousHeadRollRad;
  out.targetHeadPitchOffsetRad = input.choreoHeadPitchOffsetRad + out.speechMicroNodRad;
}
