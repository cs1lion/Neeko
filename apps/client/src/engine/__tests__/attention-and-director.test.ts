import { DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  CAMERA_AWARENESS_COOLDOWNS_SEC,
  CAMERA_GLOBAL_COOLDOWN_SEC,
  CameraAwarenessEngine,
  type CameraAwarenessStepInput,
} from '../camera-awareness.js';
import {
  CameraDirector,
  computeCameraPoseForPreset,
  computeDrawerViewOffsetY,
  computeDrawerViewOffsetYForMode,
  type CameraPose,
} from '../camera-framing.js';
import { GazeEngine } from '../gaze-engine.js';
import { createSeededRng } from '../math.js';
import type { GazeFrameOutput, LocomotionFrameOutput, ModelMetrics } from '../types.js';

const DEFAULT_METRICS: ModelMetrics = {
  height: 1.52,
  headY: 1.32,
  chestY: 0.96,
};

function makePose(): CameraPose {
  return {
    positionX: 0,
    positionY: 1.2,
    positionZ: 1.6,
    targetX: 0,
    targetY: 1.1,
    targetZ: 0,
    fov: 32,
  };
}

function makeLocomotion(overrides: Partial<LocomotionFrameOutput> = {}): LocomotionFrameOutput {
  return {
    x: 0,
    y: 0,
    z: 0.08,
    yaw: 0,
    zone: 'stage',
    waypointId: 'wp_stage_center',
    posture: 'stand',
    isMoving: false,
    speedMps: 0,
    seatOffsetY: 0,
    ...overrides,
  };
}

function createZeroGazeOut(): GazeFrameOutput {
  return {
    eyeYaw: 0,
    eyePitch: 0,
    headYaw: 0,
    headPitch: 0,
    torsoYaw: 0,
    parallaxX: 0,
    parallaxY: 0,
  };
}

function makeAwarenessInput(overrides: Partial<CameraAwarenessStepInput> = {}): CameraAwarenessStepInput {
  return {
    cameraPos: { x: 0, y: 1.24, z: 1.8 },
    avatarHeadPos: { x: 0, y: 1.24, z: 0.08 },
    avatarYaw: 0,
    cameraMode: 'auto',
    touchDragActive: false,
    speakingActive: false,
    stageActive: false,
    callInviteActive: false,
    ...overrides,
  };
}

describe('GazeEngine biomechanical 80ms -> 200ms -> 400ms delay chain, mouse hover & AttentionArbiter', () => {
  it('moves eyes (~80ms) before head (~200ms) before torso (~400ms) on sudden target shifts', () => {
    const engine = new GazeEngine(createSeededRng(7));
    const out = createZeroGazeOut();
    const cmdTarget = { mode: 'point' as const, x: 1, y: 0, z: 0 };

    for (let i = 0; i < 4; i++) engine.step(0.02, cmdTarget, false, 0, 0, out);
    const eyeRatio80 = Math.abs(out.eyeYaw) / 0.28;
    const headRatio80 = Math.abs(out.headYaw) / 0.36;
    const torsoRatio80 = Math.abs(out.torsoYaw) / 0.16;

    expect(eyeRatio80).toBeGreaterThan(0.35);
    expect(headRatio80).toBeLessThan(0.18);
    expect(torsoRatio80).toBeLessThan(0.08);

    for (let i = 0; i < 7; i++) engine.step(0.02, cmdTarget, false, 0, 0, out);
    const headRatio220 = Math.abs(out.headYaw) / 0.36;
    const torsoRatio220 = Math.abs(out.torsoYaw) / 0.16;

    expect(headRatio220).toBeGreaterThan(0.35);
    expect(torsoRatio220).toBeLessThan(headRatio220 * 0.65);

    for (let i = 0; i < 24; i++) engine.step(0.02, cmdTarget, false, 0, 0, out);
    expect(out.eyeYaw).toBeGreaterThan(0.18);
    expect(out.headYaw).toBeGreaterThan(0.24);
    expect(out.torsoYaw).toBeGreaterThan(0.08);
    expect(Math.abs(out.torsoYaw)).toBeLessThanOrEqual(0.18);
  });

  it('arbitrates attention between quiet_living focus and task_focus rather than staring blankly at camera', () => {
    const engine = new GazeEngine(createSeededRng(11));
    const out = createZeroGazeOut();

    for (let i = 0; i < 25; i++) {
      engine.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, out, {
        lifeMode: 'task_focus',
        focusKind: 'monitor',
        focusPointX: 0.52,
        focusPointY: 1.04,
        focusPointZ: -1.32,
        avatarX: 0.28,
        avatarY: 0,
        avatarZ: -0.84,
        avatarYaw: Math.PI,
      });
    }
    expect(Math.abs(out.headPitch) + Math.abs(out.eyePitch)).toBeGreaterThan(0.04);

    for (let i = 0; i < 20; i++) {
      engine.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, true, -0.95, 0.2, out, {
        lifeMode: 'quiet_living',
        focusKind: 'projection',
        focusPointX: 1.74,
        focusPointY: 1.45,
        focusPointZ: 0.34,
        avatarX: -1.18,
        avatarY: 0,
        avatarZ: 0.34,
        avatarYaw: Math.PI / 2,
      });
    }
    expect(out.eyeYaw).toBeLessThan(-0.15);
  });

  it('tracks cursor eyes-first with delayed softer head follow and 3s micro-saccade', () => {
    const gaze = new GazeEngine(createSeededRng(11));
    const out = createZeroGazeOut();
    const cmdGaze = { mode: 'camera' as const, x: 0, y: 0, z: 1.5 };

    for (let i = 0; i < 2; i++) {
      gaze.step(1 / 60, cmdGaze, false, 0, 0, out, undefined, {
        hoverActive: true,
        x: 0.9,
        y: 0.4,
        idleSec: 0.02,
      });
    }
    expect(out.eyeYaw).toBeGreaterThan(0.02);
    expect(Math.abs(out.headYaw)).toBeLessThan(Math.abs(out.eyeYaw));

    for (let i = 0; i < 30; i++) {
      gaze.step(1 / 60, cmdGaze, false, 0, 0, out, undefined, {
        hoverActive: true,
        x: 0.9,
        y: 0.4,
        idleSec: 0.2,
      });
    }
    expect(out.headYaw).toBeGreaterThan(0.08);
    expect(Math.abs(out.headYaw)).toBeLessThanOrEqual(0.36);
    expect(Math.abs(out.eyeYaw)).toBeLessThanOrEqual(0.28);

    const eyeSamples: number[] = [];
    for (let i = 0; i < 180; i++) {
      gaze.step(0.02, cmdGaze, false, 0, 0, out, undefined, {
        hoverActive: true,
        x: 0,
        y: 0,
        idleSec: 3.5 + i * 0.02,
      });
      eyeSamples.push(out.eyeYaw);
    }
    expect(Math.max(...eyeSamples) - Math.min(...eyeSamples)).toBeGreaterThan(0.01);
  });

  it('uses optional headHeightOffsetM (defaulting to 1.24) so 143cm Neeko locks eye contact onto camera, monitor, and window', () => {
    const targetMonitor = {
      lifeMode: 'task_focus' as const,
      focusKind: 'monitor' as const,
      focusPointX: 0.12,
      focusPointY: 1.04,
      focusPointZ: -1.32,
      avatarX: 0.12,
      avatarY: 0,
      avatarZ: -0.84,
      avatarYaw: Math.PI,
    };

    // Default (omitted headHeightOffsetM) matches explicit 1.24m
    const defaultGaze = new GazeEngine(createSeededRng(17));
    const explicit124Gaze = new GazeEngine(createSeededRng(17));
    const outDefault = createZeroGazeOut();
    const out124 = createZeroGazeOut();
    for (let i = 0; i < 30; i++) {
      defaultGaze.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outDefault, targetMonitor);
      explicit124Gaze.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, out124, {
        ...targetMonitor,
        headHeightOffsetM: 1.24,
      });
    }
    expect(outDefault.eyePitch).toBeCloseTo(out124.eyePitch, 6);
    expect(outDefault.headPitch).toBeCloseTo(out124.headPitch, 6);

    // 143cm Neeko (~1.16m headY) looks less steeply down at the 1.04m monitor and higher up at the 1.48m window
    const shortGaze = new GazeEngine(createSeededRng(17));
    const outShortMonitor = createZeroGazeOut();
    for (let i = 0; i < 30; i++) {
      shortGaze.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outShortMonitor, {
        ...targetMonitor,
        headHeightOffsetM: 1.15,
      });
    }
    expect(outShortMonitor.headPitch).toBeLessThan(out124.headPitch);

    const windowCtxBase = {
      lifeMode: 'quiet_living' as const,
      focusKind: 'window' as const,
      focusPointX: -1.26,
      focusPointY: 1.48,
      focusPointZ: -1.78,
      avatarX: -1.14,
      avatarY: 0,
      avatarZ: -1.12,
      avatarYaw: Math.PI,
    };
    const tallWin = new GazeEngine(createSeededRng(19));
    const shortWin = new GazeEngine(createSeededRng(19));
    const outTallWin = createZeroGazeOut();
    const outShortWin = createZeroGazeOut();
    for (let i = 0; i < 30; i++) {
      tallWin.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outTallWin, {
        ...windowCtxBase,
        headHeightOffsetM: 1.32,
      });
      shortWin.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outShortWin, {
        ...windowCtxBase,
        headHeightOffsetM: 1.15,
      });
    }
    expect(outShortWin.eyePitch).toBeGreaterThan(outTallWin.eyePitch);

    // Camera eye-contact lock with headHeightOffsetM
    const camShort = new GazeEngine(createSeededRng(23));
    const camTall = new GazeEngine(createSeededRng(23));
    const outCamShort = createZeroGazeOut();
    const outCamTall = createZeroGazeOut();
    const camCtxBase = {
      lifeMode: 'quiet_living' as const,
      focusKind: 'camera' as const,
      focusPointX: 0,
      focusPointY: 1.24,
      focusPointZ: 1.5,
      avatarX: 0,
      avatarY: 0,
      avatarZ: 0.08,
      avatarYaw: 0,
      cameraX: 0,
      cameraY: 1.3,
      cameraZ: 1.6,
    };
    for (let i = 0; i < 30; i++) {
      camShort.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outCamShort, {
        ...camCtxBase,
        headHeightOffsetM: 1.15,
      });
      camTall.step(0.02, { mode: 'camera', x: 0, y: 0, z: 0 }, false, 0, 0, outCamTall, {
        ...camCtxBase,
        headHeightOffsetM: 1.35,
      });
    }
    expect(outCamShort.eyePitch).toBeGreaterThan(0.01);
    expect(outCamTall.eyePitch).toBeLessThan(outCamShort.eyePitch);
  });
});

describe('CameraDirector & Portrait Framing', () => {
  it('enforces telephoto portrait FOV (28-34 deg) on desk/follow/auto and 44-48 deg on wide', () => {
    const director = new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    const pose = makePose();
    const loc = makeLocomotion();

    director.step(0.016, 'desk', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'follow', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'auto', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(28);
    expect(pose.fov).toBeLessThanOrEqual(34);

    director.step(0.016, 'wide', loc, DEFAULT_METRICS, 390 / 844, pose);
    expect(pose.fov).toBeGreaterThanOrEqual(44);
    expect(pose.fov).toBeLessThanOrEqual(48);
  });

  it('enforces 12s minimum dwell lock in auto mode before switching zones and tracks follow bounds', () => {
    const director = new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    const pose = makePose();

    const stageLoc = makeLocomotion({ zone: 'stage', x: 0, z: 0.08 });
    director.step(0.016, 'auto', stageLoc, DEFAULT_METRICS, 1280 / 800, pose);
    expect(director.getAutoLockedZone()).toBe('stage');

    const sofaLoc = makeLocomotion({
      zone: 'sofa',
      x: -1.18,
      z: 0.34,
      yaw: Math.PI / 2,
      posture: 'sit',
      seatOffsetY: -0.22,
    });
    for (let i = 0; i < 60; i++) director.step(0.05, 'auto', sofaLoc, DEFAULT_METRICS, 1280 / 800, pose);
    expect(director.getAutoLockedZone()).toBe('stage');

    for (let i = 0; i < 200; i++) director.step(0.05, 'auto', sofaLoc, DEFAULT_METRICS, 1280 / 800, pose);
    expect(director.getAutoLockedZone()).toBe('sofa');

    const poseStage = makePose();
    const poseWindow = makePose();
    director.step(0.016, 'follow', makeLocomotion({ x: 0, z: 0.08, yaw: 0 }), DEFAULT_METRICS, 0.5, poseStage);
    director.step(
      0.016,
      'follow',
      makeLocomotion({ x: -1.14, z: -1.12, yaw: Math.PI, zone: 'window', isMoving: true }),
      DEFAULT_METRICS,
      0.5,
      poseWindow,
    );

    expect(poseWindow.targetX).toBeCloseTo(-1.14, 3);
    expect(poseWindow.targetZ).toBeCloseTo(-1.12, 3);
    expect(poseWindow.positionX).toBeGreaterThanOrEqual(-2.22);
    expect(poseWindow.positionX).toBeLessThanOrEqual(2.22);
    expect(poseWindow.positionZ).toBeGreaterThanOrEqual(-1.72);
    expect(poseWindow.positionZ).toBeLessThanOrEqual(2.22);
    expect(
      Math.hypot(poseWindow.positionX - poseStage.positionX, poseWindow.positionZ - poseStage.positionZ),
    ).toBeGreaterThan(0.3);
  });

  it('scales camera framing proportionally to model height and computes positive drawer view offsets', () => {
    const shortPose = makePose();
    const tallPose = makePose();
    const roomPose = makePose();

    computeCameraPoseForPreset('bust', { height: 1.2, headY: 1.0, chestY: 0.72 }, 0.5, shortPose);
    computeCameraPoseForPreset('bust', { height: 1.8, headY: 1.56, chestY: 1.15 }, 0.5, tallPose);
    computeCameraPoseForPreset('room', { height: 1.55, headY: 1.32, chestY: 0.96 }, 0.5, roomPose);

    expect(tallPose.targetY).toBeGreaterThan(shortPose.targetY);
    expect(tallPose.positionZ).toBeGreaterThan(shortPose.positionZ);
    expect(tallPose.fov).toBeGreaterThanOrEqual(28);
    expect(tallPose.fov).toBeLessThanOrEqual(34);
    expect(roomPose.fov).toBeGreaterThanOrEqual(44);
    expect(roomPose.fov).toBeLessThanOrEqual(48);

    expect(computeDrawerViewOffsetY(844, 0, 'bust')).toBe(0);
    const openOffset = computeDrawerViewOffsetY(844, 1, 'bust');
    expect(openOffset).toBeGreaterThan(100);
    expect(openOffset).toBeLessThan(180);

    for (const mode of ['auto', 'wide', 'desk', 'follow'] as const) {
      expect(computeDrawerViewOffsetYForMode(844, 0, mode)).toBe(0);
      expect(computeDrawerViewOffsetYForMode(844, 1, mode)).toBeGreaterThan(80);
    }
    expect(computeDrawerViewOffsetYForMode(844, 1, 'free_orbit')).toBe(0);
  });
});

describe('CameraAwarenessEngine (5 instincts, cooldowns & high-priority protection)', () => {
  it('triggers closeup_intrude only after <0.78m sustained >=1.5s and enforces 25s per-kind cooldown', () => {
    const engine = new CameraAwarenessEngine();
    const closeInput = makeAwarenessInput({
      cameraPos: { x: 0, y: 1.24, z: 0.68 },
      cameraMode: 'free_orbit',
    });

    let fired = null;
    for (let i = 0; i < 28; i++) fired = engine.step(0.05, closeInput) ?? fired;
    expect(fired).toBeNull();

    for (let i = 0; i < 4; i++) fired = engine.step(0.05, closeInput) ?? fired;
    expect(fired?.kind).toBe('closeup_intrude');
    expect(fired?.downgraded).toBe(false);
    expect(fired?.quipText.length).toBeGreaterThan(0);

    let refired = null;
    for (let i = 0; i < 400; i++) {
      const ev = engine.step(0.05, closeInput);
      if (ev?.kind === 'closeup_intrude') refired = ev;
    }
    expect(refired).toBeNull();

    for (let i = 0; i < Math.ceil((CAMERA_AWARENESS_COOLDOWNS_SEC.closeup_intrude + 2) / 0.05); i++) {
      const ev = engine.step(0.05, closeInput);
      if (ev?.kind === 'closeup_intrude') refired = ev;
    }
    expect(refired?.kind).toBe('closeup_intrude');
  });

  it('triggers behind_peek and topdown_stare in free_orbit', () => {
    const engine = new CameraAwarenessEngine();
    const behindAuto = makeAwarenessInput({ cameraPos: { x: 0.2, y: 1.3, z: -1.4 }, cameraMode: 'auto' });
    let autoFired = false;
    for (let i = 0; i < 50; i++) {
      if (engine.step(0.05, behindAuto) !== null) autoFired = true;
    }
    expect(autoFired).toBe(false);

    const behindOrbit = makeAwarenessInput({ cameraPos: { x: 0.2, y: 1.3, z: -1.4 }, cameraMode: 'free_orbit' });
    let fired = null;
    for (let i = 0; i < 40; i++) fired = engine.step(0.05, behindOrbit) ?? fired;
    expect(fired?.kind).toBe('behind_peek');

    const topEngine = new CameraAwarenessEngine();
    const topdown = makeAwarenessInput({ cameraPos: { x: 0, y: 2.8, z: 0.65 }, cameraMode: 'free_orbit' });
    let topFired = null;
    for (let i = 0; i < 36; i++) topFired = topEngine.step(0.05, topdown) ?? topFired;
    expect(topFired).toBeNull();
    for (let i = 0; i < 8; i++) topFired = topEngine.step(0.05, topdown) ?? topFired;
    expect(topFired?.kind).toBe('topdown_stare');
  });

  it('triggers rapid_switch, long_stare with activity reset, and enforces 6s global cooldown + stage downgrade', () => {
    const engine = new CameraAwarenessEngine();
    const normal = makeAwarenessInput();

    let slowTriggered = false;
    for (let s = 0; s < 4; s++) {
      engine.recordCameraSwitch();
      for (let i = 0; i < 40; i++) {
        if (engine.step(0.05, normal)?.kind === 'rapid_switch') slowTriggered = true;
      }
    }
    expect(slowTriggered).toBe(false);

    let ev = null;
    for (let s = 0; s < 4; s++) {
      engine.recordCameraSwitch();
      ev = engine.step(0.05, normal) ?? ev;
    }
    ev = engine.step(0.05, normal) ?? ev;
    expect(ev?.kind).toBe('rapid_switch');
    expect(ev?.gesture).toBe('flustered');

    // Long stare with activity reset
    const stareEngine = new CameraAwarenessEngine();
    let earlyTrigger = false;
    for (let i = 0; i < 140; i++) {
      if (stareEngine.step(0.05, normal) !== null) earlyTrigger = true;
    }
    stareEngine.recordUserActivity();
    for (let i = 0; i < 140; i++) {
      if (stareEngine.step(0.05, normal) !== null) earlyTrigger = true;
    }
    expect(earlyTrigger).toBe(false);

    let stareFired = null;
    for (let i = 0; i < 30; i++) stareFired = stareEngine.step(0.05, normal) ?? stareFired;
    expect(stareFired?.kind).toBe('long_stare');

    // Global cooldown + stage downgrade
    const cdEngine = new CameraAwarenessEngine();
    const closeInput = makeAwarenessInput({ cameraPos: { x: 0, y: 1.24, z: 0.65 }, cameraMode: 'free_orbit' });
    let first = null;
    for (let i = 0; i < 32; i++) first = cdEngine.step(0.05, closeInput) ?? first;
    expect(first?.kind).toBe('closeup_intrude');

    for (let s = 0; s < 4; s++) cdEngine.recordCameraSwitch();
    expect(cdEngine.step(0.05, normal)).toBeNull();

    const topdown = makeAwarenessInput({ cameraPos: { x: 0, y: 2.9, z: 0.6 }, cameraMode: 'free_orbit' });
    let second = null;
    for (let i = 0; i < Math.ceil((CAMERA_GLOBAL_COOLDOWN_SEC + 2.5) / 0.05); i++) {
      second = cdEngine.step(0.05, topdown) ?? second;
    }
    expect(second?.kind).toBe('topdown_stare');
    expect(second?.downgraded).toBe(false);

    const stageEngine = new CameraAwarenessEngine();
    const stageClose = makeAwarenessInput({
      cameraPos: { x: 0, y: 1.24, z: 0.65 },
      cameraMode: 'free_orbit',
      stageActive: true,
    });
    let downgraded = null;
    for (let i = 0; i < 35; i++) downgraded = stageEngine.step(0.05, stageClose) ?? downgraded;
    expect(downgraded?.kind).toBe('closeup_intrude');
    expect(downgraded?.downgraded).toBe(true);
  });
});
