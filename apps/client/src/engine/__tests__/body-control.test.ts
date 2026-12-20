import { describe, expect, it } from 'vitest';
import {
  applyRangeCapabilityLimit,
  beginBodyCapabilityFrame,
  createBodyCapabilityReport,
  DEFAULT_NEEKO_V3_CAPABILITIES,
  recordMissingBoneCapability,
} from '../body-capabilities.js';
import {
  createHandPoseFrame,
  createHandPoseState,
  getHandBoneOffsets,
  getThumbBoneOffsets,
  resolveHandPoseIntent,
  stepHandPose,
  stepHandPoseWithCapabilities,
} from '../hand-pose-controller.js';
import {
  createSecondaryMotionFrame,
  createSecondaryMotionState,
  stepSecondaryMotion,
} from '../secondary-motion.js';

describe('hand pose controller', () => {
  it('maps semantic motions to hand intents', () => {
    expect(resolveHandPoseIntent('small_fist_pump', false)).toBe('fist');
    expect(resolveHandPoseIntent('hand_on_chest', false)).toBe('grip');
    expect(resolveHandPoseIntent('cover_mouth_laugh', false)).toBe('grip');
    expect(resolveHandPoseIntent('wave', false)).toBe('open');
    expect(resolveHandPoseIntent('idle', true)).toBe('relaxed');
  });

  it('maps fist intent to a strong grip with thumb opposition mirrored across sides', () => {
    const state = createHandPoseState();
    const out = createHandPoseFrame();
    for (let i = 0; i < 30; i++) {
      stepHandPose(state, { dt: 1 / 60, intent: 'fist', arousal: 0.7 }, out);
    }
    expect(out.grip).toBeGreaterThan(0.75);
    expect(out.thumbPress).toBeGreaterThan(0.75);

    const leftMeta = { x: 0, y: 0, z: 0 };
    const rightMeta = { x: 0, y: 0, z: 0 };
    getThumbBoneOffsets(out, 1, 'metacarpal', leftMeta);
    getThumbBoneOffsets(out, -1, 'metacarpal', rightMeta);
    expect(leftMeta.y).toBeGreaterThan(0);
    expect(rightMeta.y).toBeLessThan(0);
    expect(leftMeta.z).toBeCloseTo(-rightMeta.z, 6);
  });

  it('curls progressively from index to little finger with deepest bend at intermediate joint', () => {
    const out = createHandPoseFrame();
    out.grip = 1;
    out.spread = 0.01;
    const index = { x: 0, y: 0, z: 0 };
    const little = { x: 0, y: 0, z: 0 };
    const proximal = { x: 0, y: 0, z: 0 };
    const intermediate = { x: 0, y: 0, z: 0 };
    const distal = { x: 0, y: 0, z: 0 };

    getHandBoneOffsets(out, 1, 0, 1, index);
    getHandBoneOffsets(out, 1, 3, 1, little);
    expect(Math.abs(little.z)).toBeGreaterThan(Math.abs(index.z));

    getHandBoneOffsets(out, 1, 1, 0, proximal);
    getHandBoneOffsets(out, 1, 1, 1, intermediate);
    getHandBoneOffsets(out, 1, 1, 2, distal);
    expect(Math.abs(intermediate.z)).toBeGreaterThan(Math.abs(proximal.z));
    expect(Math.abs(intermediate.z)).toBeGreaterThan(Math.abs(distal.z));
  });
});

describe('body capabilities residual tracking', () => {
  it('preserves requested vs achieved grip and limit source instead of silently clamping', () => {
    const state = createHandPoseState();
    const out = createHandPoseFrame();
    const report = createBodyCapabilityReport();
    beginBodyCapabilityFrame(report);

    const limitedProfile = {
      ...DEFAULT_NEEKO_V3_CAPABILITIES,
      maxSafeGrip: 0.65,
      gripLimitSource: 'palm_clearance' as const,
      maxSafeThumbPress: 0.6,
      thumbLimitSource: 'thumb_range' as const,
    };

    stepHandPoseWithCapabilities(
      state,
      {
        dt: 1 / 60,
        intent: 'fist',
        arousal: 0.5,
        requestedGrip: 0.8,
        requestedThumbPress: 0.85,
      },
      limitedProfile,
      out,
      report,
    );

    expect(report.anyClamped).toBe(true);
    expect(report.handGrip.requested).toBeCloseTo(0.8, 6);
    expect(report.handGrip.achieved).toBeCloseTo(0.65, 6);
    expect(report.handGrip.residual).toBeCloseTo(0.15, 6);
    expect(report.handGrip.limitSource).toBe('palm_clearance');
    expect(report.thumbPress.requested).toBeCloseTo(0.85, 6);
    expect(report.thumbPress.achieved).toBeCloseTo(0.6, 6);
    expect(report.thumbPress.residual).toBeCloseTo(0.25, 6);
    expect(report.thumbPress.limitSource).toBe('thumb_range');
  });

  it('records hard range limits and missing bones cleanly', () => {
    const report = createBodyCapabilityReport();
    beginBodyCapabilityFrame(report);
    const achieved = applyRangeCapabilityLimit(
      0.32,
      DEFAULT_NEEKO_V3_CAPABILITIES.hipsRoll,
      report.hipsRoll,
      report,
    );
    expect(achieved).toBeCloseTo(0.2, 6);
    expect(report.hipsRoll.residual).toBeCloseTo(0.12, 6);
    expect(report.hipsRoll.limitSource).toBe('hard_limit');

    recordMissingBoneCapability(0.16, report.tailMotion, report);
    expect(report.tailMotion.achieved).toBe(0);
    expect(report.tailMotion.residual).toBeCloseTo(0.16, 6);
    expect(report.tailMotion.limitSource).toBe('bone_missing');
  });
});

describe('secondary motion', () => {
  it('stays symmetric without DC lean during sustained walking', () => {
    const state = createSecondaryMotionState();
    const out = createSecondaryMotionFrame();
    let hipsSum = 0;
    let leftShoulderSum = 0;
    let rightShoulderSum = 0;
    let samples = 0;

    // Warm up then integrate over multiple full gait cycles at steady walking speed.
    for (let i = 0; i < 60; i++) {
      stepSecondaryMotion(state, { dt: 1 / 60, isMoving: true, speedMps: 0.85 }, out);
    }
    const omega = 5.2 + 1.0 * 4.4;
    const twoCyclesSteps = Math.round((4 * Math.PI) / (omega * (1 / 60)));
    for (let i = 0; i < twoCyclesSteps; i++) {
      stepSecondaryMotion(state, { dt: 1 / 60, isMoving: true, speedMps: 0.85 }, out);
      hipsSum += out.hipsRoll;
      leftShoulderSum += out.leftShoulderRoll;
      rightShoulderSum += out.rightShoulderRoll;
      samples++;
    }

    expect(Math.abs(hipsSum / samples)).toBeLessThan(0.002);
    expect(Math.abs(leftShoulderSum / samples)).toBeLessThan(0.002);
    expect(Math.abs(rightShoulderSum / samples)).toBeLessThan(0.002);
    expect(out.spinePitch).toBeCloseTo(0, 5);
    expect(out.tailRoll).toBeCloseTo(0, 5);
  });

  it('triggers a decaying follow-through impulse only on the moving -> stopped edge', () => {
    const state = createSecondaryMotionState();
    const out = createSecondaryMotionFrame();
    for (let i = 0; i < 30; i++) {
      stepSecondaryMotion(state, { dt: 1 / 60, isMoving: true, speedMps: 0.85 }, out);
    }
    expect(Math.abs(out.leftArmSwing) + Math.abs(out.rightArmSwing)).toBeGreaterThan(0);

    stepSecondaryMotion(state, { dt: 1 / 60, isMoving: false, speedMps: 0 }, out);
    const stopEnergy = Math.abs(out.hipsRoll) + Math.abs(out.spinePitch) + Math.abs(out.tailRoll);
    expect(stopEnergy).toBeGreaterThan(0.05);

    for (let i = 0; i < 120; i++) {
      stepSecondaryMotion(state, { dt: 1 / 60, isMoving: false, speedMps: 0 }, out);
    }
    expect(Math.abs(out.hipsRoll) + Math.abs(out.chestRoll)).toBeLessThan(0.005);
    expect(Math.abs(out.spinePitch) + Math.abs(out.tailRoll)).toBeLessThan(0.005);
  });
});
