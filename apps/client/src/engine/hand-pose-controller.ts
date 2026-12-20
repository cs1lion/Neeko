import {
  applyUpperCapabilityLimit,
  DEFAULT_NEEKO_V3_CAPABILITIES,
  type BodyCapabilityProfile,
  type BodyCapabilityReport,
} from './body-capabilities.js';
import { clamp, damp } from './math.js';

export type HandPoseIntent = 'relaxed' | 'open' | 'grip' | 'fist';

export interface HandPoseInput {
  readonly dt: number;
  readonly intent: HandPoseIntent;
  readonly arousal: number;
  /** Optional explicit grip override (0..1) when upper layers drive fist strength directly. */
  readonly requestedGrip?: number;
  /** Optional explicit thumb press override (0..1). */
  readonly requestedThumbPress?: number;
}

export interface HandPoseFrame {
  grip: number;
  spread: number;
  thumbPress: number;
}

export interface HandPoseState {
  grip: number;
  spread: number;
  thumbPress: number;
}

export interface HandBoneOffset {
  x: number;
  y: number;
  z: number;
}

export const HAND_FINGER_NAMES = ['Index', 'Middle', 'Ring', 'Little'] as const;
export const HAND_JOINT_NAMES = ['Proximal', 'Intermediate', 'Distal'] as const;

// Progressive curl & phalanx ratios aligned with v3-loft `thumb40.cjs` `makeHands`:
// index stays lightest, little curls most; intermediate joint bends deepest.
const FINGER_CURL_WEIGHTS = [0.98, 1.06, 1.14, 1.22] as const;
const JOINT_CURL_WEIGHTS = [0.84, 1.22, 0.8] as const;

export function createHandPoseState(): HandPoseState {
  return { grip: 0.08, spread: 0.12, thumbPress: 0.04 };
}

export function createHandPoseFrame(): HandPoseFrame {
  return { grip: 0.08, spread: 0.12, thumbPress: 0.04 };
}

export function resolveHandPoseIntent(
  motion: string | null | undefined,
  isMoving: boolean,
): HandPoseIntent {
  if (motion === 'small_fist_pump') return 'fist';
  if (motion === 'cover_mouth_laugh' || motion === 'hand_on_chest') return 'grip';
  if (motion === 'wave' || motion === 'wave_dismissive' || motion === 'cheer_jump') return 'open';
  if (isMoving) return 'relaxed';
  return 'relaxed';
}

function targetForIntent(
  intent: HandPoseIntent,
  arousal: number,
  requestedGrip: number | undefined,
  requestedThumbPress: number | undefined,
  out: HandPoseFrame,
): void {
  const energy = clamp(arousal, 0, 1);
  if (intent === 'fist') {
    out.grip = requestedGrip !== undefined ? clamp(requestedGrip, 0, 1) : 0.88 + energy * 0.12;
    out.spread = 0.01;
    out.thumbPress =
      requestedThumbPress !== undefined ? clamp(requestedThumbPress, 0, 1) : 0.86 + energy * 0.14;
    return;
  }
  if (intent === 'grip') {
    out.grip = requestedGrip !== undefined ? clamp(requestedGrip, 0, 1) : 0.52 + energy * 0.2;
    out.spread = 0.035;
    out.thumbPress =
      requestedThumbPress !== undefined ? clamp(requestedThumbPress, 0, 1) : 0.58 + energy * 0.18;
    return;
  }
  if (intent === 'open') {
    out.grip = requestedGrip !== undefined ? clamp(requestedGrip, 0, 1) : 0.03;
    out.spread = 0.22;
    out.thumbPress = requestedThumbPress !== undefined ? clamp(requestedThumbPress, 0, 1) : 0.02;
    return;
  }
  out.grip = requestedGrip !== undefined ? clamp(requestedGrip, 0, 1) : 0.08 + energy * 0.05;
  out.spread = 0.1;
  out.thumbPress =
    requestedThumbPress !== undefined ? clamp(requestedThumbPress, 0, 1) : 0.05 + energy * 0.04;
}

/**
 * Smooths a semantic hand intent into a reusable, allocation-free pose frame.
 * When `report` is provided, preserves any gap between requested intent and
 * the capability profile's safe limits instead of silently clamping it away.
 */
export function stepHandPoseWithCapabilities(
  state: HandPoseState,
  input: HandPoseInput,
  profile: BodyCapabilityProfile,
  out: HandPoseFrame,
  report?: BodyCapabilityReport,
): void {
  const target = out;
  targetForIntent(input.intent, input.arousal, input.requestedGrip, input.requestedThumbPress, target);
  const requestedGrip = target.grip;
  const requestedSpread = target.spread;
  const requestedThumbPress = target.thumbPress;

  const targetGrip = report
    ? applyUpperCapabilityLimit(
        requestedGrip,
        profile.maxSafeGrip,
        profile.gripLimitSource,
        report.handGrip,
        report,
      )
    : Math.min(requestedGrip, profile.maxSafeGrip);
  const targetSpread = report
    ? applyUpperCapabilityLimit(
        requestedSpread,
        profile.maxSafeSpread,
        'soft_range',
        report.handSpread,
        report,
      )
    : Math.min(requestedSpread, profile.maxSafeSpread);
  const targetThumbPress = report
    ? applyUpperCapabilityLimit(
        requestedThumbPress,
        profile.maxSafeThumbPress,
        profile.thumbLimitSource,
        report.thumbPress,
        report,
      )
    : Math.min(requestedThumbPress, profile.maxSafeThumbPress);

  const dt = clamp(input.dt, 0, 0.05);
  state.grip = damp(state.grip, targetGrip, 13, dt);
  state.spread = damp(state.spread, targetSpread, 13, dt);
  state.thumbPress = damp(state.thumbPress, targetThumbPress, 15, dt);
  out.grip = state.grip;
  out.spread = state.spread;
  out.thumbPress = state.thumbPress;
}

/** Backward-compatible wrapper using the default `neeko_v3.vrm` capability profile. */
export function stepHandPose(
  state: HandPoseState,
  input: HandPoseInput,
  out: HandPoseFrame,
): void {
  stepHandPoseWithCapabilities(state, input, DEFAULT_NEEKO_V3_CAPABILITIES, out);
}

/** Returns additive local Euler offsets for one hand on VRM normalized bones. */
export function getHandBoneOffsets(
  frame: HandPoseFrame,
  sideSign: 1 | -1,
  fingerIndex: number,
  jointIndex: number,
  out: HandBoneOffset,
): void {
  const fingerWeight = FINGER_CURL_WEIGHTS[fingerIndex] ?? 1;
  const jointWeight = JOINT_CURL_WEIGHTS[jointIndex] ?? 1;
  const curl = frame.grip * fingerWeight * jointWeight;
  // Fingers tighten together as grip increases; spread applies mainly on the proximal joint.
  const openSpread = frame.spread * (1.4 - fingerIndex) * (0.35 + 0.65 * (1 - frame.grip));
  const spread = -sideSign * openSpread * (jointIndex === 0 ? 0.22 : 0.05);
  out.x = spread;
  out.y = jointIndex === 0 ? spread : 0;
  out.z = -sideSign * curl * 0.62;
}

/**
 * Returns additive thumb offsets on VRM normalized bones so the thumb opposes
 * across the palm toward the index root instead of splaying outward.
 */
export function getThumbBoneOffsets(
  frame: HandPoseFrame,
  sideSign: 1 | -1,
  joint: 'metacarpal' | 'proximal' | 'distal',
  out: HandBoneOffset,
): void {
  const press = frame.thumbPress;
  const open = Math.max(0, 1 - press);
  if (joint === 'metacarpal') {
    out.x = 0;
    out.y = -sideSign * (0.44 * open * frame.spread - 0.92 * press * 0.48);
    out.z = -sideSign * (0.1 + 0.24 * press);
    return;
  }
  if (joint === 'proximal') {
    out.x = 0;
    out.y = sideSign * (0.12 + 0.32 * press);
    out.z = -sideSign * (0.02 + 0.24 * press);
    return;
  }
  out.x = 0;
  out.y = sideSign * (0.12 + 0.28 * press);
  out.z = -sideSign * (0.02 + 0.2 * press);
}
