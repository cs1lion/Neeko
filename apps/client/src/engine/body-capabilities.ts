import { clamp } from './math.js';

export type BodyLimitSource =
  | 'none'
  | 'soft_range'
  | 'hard_limit'
  | 'thumb_range'
  | 'palm_clearance'
  | 'bone_missing';

export type BodyChannelId =
  | 'handGrip'
  | 'handSpread'
  | 'thumbPress'
  | 'hipsRoll'
  | 'spineRoll'
  | 'chestRoll'
  | 'leftShoulderRoll'
  | 'rightShoulderRoll'
  | 'leftArmSwing'
  | 'rightArmSwing'
  | 'tailMotion';

export interface BodyRangeLimit {
  readonly min: number;
  readonly max: number;
  readonly hardSource: BodyLimitSource;
}

export interface BodyCapabilityProfile {
  readonly maxSafeGrip: number;
  readonly gripLimitSource: BodyLimitSource;
  readonly maxSafeThumbPress: number;
  readonly thumbLimitSource: BodyLimitSource;
  readonly maxSafeSpread: number;
  readonly hipsRoll: BodyRangeLimit;
  readonly spineRoll: BodyRangeLimit;
  readonly chestRoll: BodyRangeLimit;
  readonly shoulderRoll: BodyRangeLimit;
  readonly armSwing: BodyRangeLimit;
  readonly tailRoll: BodyRangeLimit;
  readonly tailYaw: BodyRangeLimit;
}

export interface ChannelCapabilitySnapshot {
  requested: number;
  achieved: number;
  residual: number;
  limitSource: BodyLimitSource;
}

export interface BodyCapabilityReport {
  handGrip: ChannelCapabilitySnapshot;
  handSpread: ChannelCapabilitySnapshot;
  thumbPress: ChannelCapabilitySnapshot;
  hipsRoll: ChannelCapabilitySnapshot;
  spineRoll: ChannelCapabilitySnapshot;
  chestRoll: ChannelCapabilitySnapshot;
  leftShoulderRoll: ChannelCapabilitySnapshot;
  rightShoulderRoll: ChannelCapabilitySnapshot;
  leftArmSwing: ChannelCapabilitySnapshot;
  rightArmSwing: ChannelCapabilitySnapshot;
  tailMotion: ChannelCapabilitySnapshot;
  anyClamped: boolean;
}

/**
 * Default runtime capability profile for `neeko_v3.vrm`.
 * Keeps hard anatomical bounds for safety while surfacing any gap between
 * requested intent and achieved pose as explicit residuals.
 */
export const DEFAULT_NEEKO_V3_CAPABILITIES: BodyCapabilityProfile = {
  maxSafeGrip: 0.92,
  gripLimitSource: 'palm_clearance',
  maxSafeThumbPress: 0.88,
  thumbLimitSource: 'thumb_range',
  maxSafeSpread: 0.24,
  hipsRoll: { min: -0.2, max: 0.2, hardSource: 'hard_limit' },
  spineRoll: { min: -0.25, max: 0.25, hardSource: 'hard_limit' },
  chestRoll: { min: -0.22, max: 0.22, hardSource: 'hard_limit' },
  shoulderRoll: { min: -0.35, max: 0.35, hardSource: 'hard_limit' },
  armSwing: { min: -0.65, max: 0.85, hardSource: 'hard_limit' },
  tailRoll: { min: -0.45, max: 0.45, hardSource: 'hard_limit' },
  tailYaw: { min: -0.35, max: 0.35, hardSource: 'hard_limit' },
};

function createChannelSnapshot(): ChannelCapabilitySnapshot {
  return {
    requested: 0,
    achieved: 0,
    residual: 0,
    limitSource: 'none',
  };
}

export function createBodyCapabilityReport(): BodyCapabilityReport {
  return {
    handGrip: createChannelSnapshot(),
    handSpread: createChannelSnapshot(),
    thumbPress: createChannelSnapshot(),
    hipsRoll: createChannelSnapshot(),
    spineRoll: createChannelSnapshot(),
    chestRoll: createChannelSnapshot(),
    leftShoulderRoll: createChannelSnapshot(),
    rightShoulderRoll: createChannelSnapshot(),
    leftArmSwing: createChannelSnapshot(),
    rightArmSwing: createChannelSnapshot(),
    tailMotion: createChannelSnapshot(),
    anyClamped: false,
  };
}

export function beginBodyCapabilityFrame(report: BodyCapabilityReport): void {
  report.anyClamped = false;
}

/**
 * Records a soft-capped control intent (e.g., 0.80 grip capped at 0.65 by
 * `palm_clearance`) without allocating in the hot loop.
 */
export function applyUpperCapabilityLimit(
  requested: number,
  maxAllowed: number,
  limitSource: BodyLimitSource,
  out: ChannelCapabilitySnapshot,
  report?: BodyCapabilityReport,
): number {
  const achieved = Math.min(requested, maxAllowed);
  const residual = requested - achieved;
  out.requested = requested;
  out.achieved = achieved;
  out.residual = Math.abs(residual) > 1e-6 ? residual : 0;
  out.limitSource = out.residual !== 0 ? limitSource : 'none';
  if (report && out.residual !== 0) report.anyClamped = true;
  return achieved;
}

/**
 * Clamps an additive bone rotation while preserving the requested value,
 * achieved value, residual, and source of restriction.
 */
export function applyRangeCapabilityLimit(
  requested: number,
  limit: BodyRangeLimit,
  out: ChannelCapabilitySnapshot,
  report?: BodyCapabilityReport,
): number {
  const achieved = clamp(requested, limit.min, limit.max);
  const residual = requested - achieved;
  out.requested = requested;
  out.achieved = achieved;
  out.residual = Math.abs(residual) > 1e-6 ? residual : 0;
  out.limitSource = out.residual !== 0 ? limit.hardSource : 'none';
  if (report && out.residual !== 0) report.anyClamped = true;
  return achieved;
}

export function recordMissingBoneCapability(
  requested: number,
  out: ChannelCapabilitySnapshot,
  report?: BodyCapabilityReport,
): void {
  out.requested = requested;
  out.achieved = 0;
  out.residual = Math.abs(requested) > 1e-6 ? requested : 0;
  out.limitSource = out.residual !== 0 ? 'bone_missing' : 'none';
  if (report && out.residual !== 0) report.anyClamped = true;
}
