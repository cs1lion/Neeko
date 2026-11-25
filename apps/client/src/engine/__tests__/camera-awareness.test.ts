import { describe, expect, it } from 'vitest';
import {
  CAMERA_AWARENESS_COOLDOWNS_SEC,
  CAMERA_GLOBAL_COOLDOWN_SEC,
  CameraAwarenessEngine,
  type CameraAwarenessStepInput,
} from '../camera-awareness.js';

function makeInput(overrides: Partial<CameraAwarenessStepInput> = {}): CameraAwarenessStepInput {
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

describe('CameraAwarenessEngine (5 instincts, cooldowns & high-priority protection)', () => {
  it('triggers closeup_intrude only after <0.78m sustained >=1.5s and enforces 25s per-kind cooldown', () => {
    const engine = new CameraAwarenessEngine();
    const closeInput = makeInput({
      cameraPos: { x: 0, y: 1.24, z: 0.68 }, // dist = 0.60m < 0.78m
      cameraMode: 'free_orbit',
    });

    // 1.4s is not enough
    let fired = null;
    for (let i = 0; i < 28; i++) {
      fired = engine.step(0.05, closeInput) ?? fired;
    }
    expect(fired).toBeNull();

    // Crossing 1.5s triggers closeup_intrude
    for (let i = 0; i < 4; i++) {
      fired = engine.step(0.05, closeInput) ?? fired;
    }
    expect(fired?.kind).toBe('closeup_intrude');
    expect(fired?.downgraded).toBe(false);
    expect(fired?.quipText.length).toBeGreaterThan(0);

    // Stay close for 20s (< 25s cooldown) -> must not re-trigger closeup_intrude
    let refired = null;
    for (let i = 0; i < 400; i++) {
      const ev = engine.step(0.05, closeInput);
      if (ev?.kind === 'closeup_intrude') refired = ev;
    }
    expect(refired).toBeNull();

    // Past 25s cooldown + 1.5s dwell -> allowed again
    for (let i = 0; i < Math.ceil((CAMERA_AWARENESS_COOLDOWNS_SEC.closeup_intrude + 2) / 0.05); i++) {
      const ev = engine.step(0.05, closeInput);
      if (ev?.kind === 'closeup_intrude') refired = ev;
    }
    expect(refired?.kind).toBe('closeup_intrude');
  });

  it('triggers behind_peek only in free_orbit within +-50 deg behind avatar for >=1.8s', () => {
    const engine = new CameraAwarenessEngine();
    const behindAuto = makeInput({
      cameraPos: { x: 0.2, y: 1.3, z: -1.4 }, // behind avatar facing +Z
      cameraMode: 'auto',
    });

    for (let i = 0; i < 50; i++) {
      expect(engine.step(0.05, behindAuto)).toBeNull();
    }

    const behindOrbit = makeInput({
      cameraPos: { x: 0.2, y: 1.3, z: -1.4 },
      cameraMode: 'free_orbit',
    });
    let fired = null;
    for (let i = 0; i < 40; i++) {
      fired = engine.step(0.05, behindOrbit) ?? fired;
    }
    expect(fired?.kind).toBe('behind_peek');
  });

  it('triggers topdown_stare when camera pitch > 52 deg for >=2.0s', () => {
    const engine = new CameraAwarenessEngine();
    const topdown = makeInput({
      cameraPos: { x: 0, y: 2.8, z: 0.65 }, // horiz ~0.57m, dy=1.56m -> ~70 deg > 52 deg
      cameraMode: 'free_orbit',
    });

    let fired = null;
    for (let i = 0; i < 36; i++) {
      fired = engine.step(0.05, topdown) ?? fired;
    }
    expect(fired).toBeNull();

    for (let i = 0; i < 8; i++) {
      fired = engine.step(0.05, topdown) ?? fired;
    }
    expect(fired?.kind).toBe('topdown_stare');
  });

  it('triggers rapid_switch on >=4 camera switches within 5s and suppresses slow switches', () => {
    const engine = new CameraAwarenessEngine();
    const normal = makeInput();

    // 4 slow switches 2s apart (> 5s window) -> must not trigger
    for (let s = 0; s < 4; s++) {
      engine.recordCameraSwitch();
      for (let i = 0; i < 40; i++) {
        expect(engine.step(0.05, normal)?.kind).not.toBe('rapid_switch');
      }
    }

    // 4 rapid switches within 2s -> triggers rapid_switch cleanly
    let ev = null;
    for (let s = 0; s < 4; s++) {
      engine.recordCameraSwitch();
      ev = engine.step(0.05, normal) ?? ev;
    }
    ev = engine.step(0.05, normal) ?? ev;
    expect(ev?.kind).toBe('rapid_switch');
    expect(ev?.gesture).toBe('flustered');
  });

  it('triggers long_stare after >=8.0s idle front gaze and resets on user activity', () => {
    const engine = new CameraAwarenessEngine();
    const idleFront = makeInput();

    // 7s -> signal activity -> timer resets -> another 7s still shouldn't trigger
    for (let i = 0; i < 140; i++) {
      expect(engine.step(0.05, idleFront)).toBeNull();
    }
    engine.recordUserActivity();
    for (let i = 0; i < 140; i++) {
      expect(engine.step(0.05, idleFront)).toBeNull();
    }

    // Continue 1.2s more -> >=8.0s reached cleanly
    let fired = null;
    for (let i = 0; i < 30; i++) {
      fired = engine.step(0.05, idleFront) ?? fired;
    }
    expect(fired?.kind).toBe('long_stare');
  });

  it('enforces 6s global cooldown across distinct reflexes and downgrades during stage or call invite', () => {
    const engine = new CameraAwarenessEngine();
    const closeInput = makeInput({
      cameraPos: { x: 0, y: 1.24, z: 0.65 },
      cameraMode: 'free_orbit',
    });

    let first = null;
    for (let i = 0; i < 32; i++) {
      first = engine.step(0.05, closeInput) ?? first;
    }
    expect(first?.kind).toBe('closeup_intrude');

    // Immediately switch to rapid_switch within 2s -> suppressed by 6s global cooldown
    for (let s = 0; s < 4; s++) {
      engine.recordCameraSwitch();
    }
    expect(engine.step(0.05, makeInput())).toBeNull();

    // Advance past 6s global cooldown and verify another distinct reflex (topdown_stare) can fire
    const topdown = makeInput({
      cameraPos: { x: 0, y: 2.9, z: 0.6 },
      cameraMode: 'free_orbit',
    });
    let second = null;
    for (let i = 0; i < Math.ceil((CAMERA_GLOBAL_COOLDOWN_SEC + 2.5) / 0.05); i++) {
      second = engine.step(0.05, topdown) ?? second;
    }
    expect(second?.kind).toBe('topdown_stare');
    expect(second?.downgraded).toBe(false);

    // High-priority protection during stageActive or callInviteActive
    const stageEngine = new CameraAwarenessEngine();
    const stageClose = makeInput({
      cameraPos: { x: 0, y: 1.24, z: 0.65 },
      cameraMode: 'free_orbit',
      stageActive: true,
    });
    let downgraded = null;
    for (let i = 0; i < 35; i++) {
      downgraded = stageEngine.step(0.05, stageClose) ?? downgraded;
    }
    expect(downgraded?.kind).toBe('closeup_intrude');
    expect(downgraded?.downgraded).toBe(true);
  });
});
