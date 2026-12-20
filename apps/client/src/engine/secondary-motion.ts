import { clamp, damp } from './math.js';

export interface SecondaryMotionInput {
  readonly dt: number;
  readonly isMoving: boolean;
  readonly speedMps: number;
}

export interface SecondaryMotionFrame {
  hipsRoll: number;
  spineRoll: number;
  chestRoll: number;
  spinePitch: number;
  chestPitch: number;
  leftShoulderRoll: number;
  rightShoulderRoll: number;
  leftArmSwing: number;
  rightArmSwing: number;
  tailRoll: number;
  tailYaw: number;
}

export interface SecondaryMotionState {
  phase: number;
  stopImpulse: number;
  stopDirection: number;
  wasMoving: boolean;
  lastSpeed: number;
}

export function createSecondaryMotionState(): SecondaryMotionState {
  return {
    phase: 0,
    stopImpulse: 0,
    stopDirection: 1,
    wasMoving: false,
    lastSpeed: 0,
  };
}

export function createSecondaryMotionFrame(): SecondaryMotionFrame {
  return {
    hipsRoll: 0,
    spineRoll: 0,
    chestRoll: 0,
    spinePitch: 0,
    chestPitch: 0,
    leftShoulderRoll: 0,
    rightShoulderRoll: 0,
    leftArmSwing: 0,
    rightArmSwing: 0,
    tailRoll: 0,
    tailYaw: 0,
  };
}

/**
 * Computes symmetric gait-linked overlays while moving and a decaying follow-through
 * impulse triggered strictly on the moving -> stopped edge. Allocation-free.
 *
 * Stop pitch/tail proportions follow the validated walk37c stopEase tuning:
 * spine +0.024, chest +0.018, tail Z +0.16 / Y +0.08.
 */
export function stepSecondaryMotion(
  state: SecondaryMotionState,
  input: SecondaryMotionInput,
  out: SecondaryMotionFrame,
): void {
  const dt = clamp(input.dt, 0, 0.05);
  const speed = clamp(input.speedMps / 0.85, 0, 1.35);

  if (input.isMoving) {
    state.phase += dt * (5.2 + speed * 4.4);
    state.lastSpeed = speed;
    state.stopImpulse = damp(state.stopImpulse, 0, 12, dt);
  } else {
    if (state.wasMoving) {
      const sideAtStop = Math.sin(state.phase);
      state.stopDirection = sideAtStop >= 0 ? 1 : -1;
      state.stopImpulse = Math.max(state.stopImpulse, clamp(0.45 + state.lastSpeed * 0.55, 0.35, 1));
    }
    state.stopImpulse = damp(state.stopImpulse, 0, 4.8, dt);
  }
  state.wasMoving = input.isMoving;

  const gait = input.isMoving ? speed : 0;
  const side = Math.sin(state.phase);
  const opposite = Math.sin(state.phase + Math.PI);
  const impulse = state.stopImpulse;
  const signedImpulse = impulse * state.stopDirection;

  // Symmetric oscillation during gait (zero DC bias); follow-through only after stopping.
  out.hipsRoll = side * 0.022 * gait + signedImpulse * 0.018;
  out.spineRoll = -out.hipsRoll * 0.48;
  out.chestRoll = -out.hipsRoll * 0.32;
  out.spinePitch = impulse * 0.024;
  out.chestPitch = impulse * 0.018;
  out.leftShoulderRoll = opposite * 0.016 * gait + signedImpulse * 0.012;
  out.rightShoulderRoll = side * 0.016 * gait - signedImpulse * 0.012;
  out.leftArmSwing = opposite * 0.018 * gait;
  out.rightArmSwing = side * 0.018 * gait;
  out.tailRoll = impulse * 0.16;
  out.tailYaw = signedImpulse * 0.08;
}
