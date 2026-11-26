import type { VRM } from '@pixiv/three-vrm';
import type { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { BlinkEngine } from '../blink-engine.js';
import { ChoreographyEngine } from '../choreography-engine.js';
import { GazeEngine } from '../gaze-engine.js';
import { createSeededRng } from '../math.js';
import type { GazeFrameOutput } from '../types.js';

vi.mock('@pixiv/three-vrm-animation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pixiv/three-vrm-animation')>();
  return {
    ...actual,
    createVRMAnimationClip: (anim: VRMAnimation) => {
      const meta = anim as unknown as { name: string; duration: number };
      const track = new THREE.QuaternionKeyframeTrack(
        'head.quaternion',
        [0, meta.duration],
        [0, 0, 0, 1, 0, 0.1, 0, 0.99],
      );
      return new THREE.AnimationClip(meta.name, meta.duration, [track]);
    },
  };
});

import { bindVrmaClipsToVrm, restoreBoneQuats, snapshotBoneQuats } from '../../scene/vrma-loader.js';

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

describe('ChoreographyEngine staggered timelines', () => {
  it('fires tsundere_retort cues at 0ms, 80ms, and 150ms and completes cleanly', () => {
    const engine = new ChoreographyEngine();
    engine.trigger('tsundere_retort');

    // t = 0ms
    expect(engine.frame.active).toBe(true);
    expect(engine.frame.gazeAversionX).toBeGreaterThan(0.5);
    expect(engine.frame.expressions.pout).toBe(0);
    expect(engine.frame.motionSlot).toBeNull();

    // Advance 90ms -> pout & blush active, hands_on_hips/vfx_anger still pending
    engine.step(0.045);
    engine.step(0.045);
    expect(engine.frame.expressions.pout).toBe(1);
    expect(engine.frame.expressions.blush).toBeCloseTo(0.9, 3);
    expect(engine.frame.motionSlot).toBeNull();

    // Advance past 150ms -> hands_on_hips + vfx_anger active
    engine.step(0.04);
    engine.step(0.04);
    expect(engine.frame.motionSlot).toBe('hands_on_hips');
    expect(engine.frame.vfxHead).toBe('vfx_anger');

    // Run until completion (>3.8s)
    for (let i = 0; i < 80; i++) {
      engine.step(0.05);
    }
    expect(engine.isActive()).toBe(false);
    expect(engine.frame.activeId).toBeNull();
  });

  it('triggers eureka_flash, blank_out, flustered_intern, and off_duty_ritual cues accurately', () => {
    const engine = new ChoreographyEngine();

    engine.trigger('eureka_flash');
    expect(engine.frame.vfxEye).toBe('star_eyes');
    engine.step(0.05);
    engine.step(0.04); // 90ms
    expect(engine.frame.vfxHead).toBe('vfx_bulb');
    expect(engine.frame.badgePulseMode).toBe('eureka');
    engine.step(0.04);
    engine.step(0.04); // 170ms
    expect(engine.frame.motionSlot).toBe('wave');
    engine.notifyOneShotMotionFinished();
    expect(engine.frame.motionSlot).toBeNull();

    engine.trigger('blank_out');
    expect(engine.frame.vfxEye).toBe('spiral_eyes');
    engine.step(0.05);
    engine.step(0.05); // 100ms
    expect(engine.frame.vfxHead).toBe('vfx_question');
    expect(engine.frame.headRollRad).toBeGreaterThan(0.1);

    engine.trigger('flustered_intern');
    expect(engine.frame.expressions.blush).toBeGreaterThan(0.9);
    engine.step(0.05);
    expect(engine.frame.motionSlot).toBe('trip_recover');

    engine.trigger('off_duty_ritual');
    expect(engine.consumePendingOutfitPreset()).toBe('off_duty');
    expect(engine.consumePendingOutfitPreset()).toBeNull();
    for (let i = 0; i < 4; i++) engine.step(0.05);
    expect(engine.frame.motionSlot).toBe('stretch');
  });
});

describe('GazeEngine passive mouse hover & 3s micro-saccade', () => {
  it('tracks cursor eyes-first with delayed softer head follow and stays clamped', () => {
    const gaze = new GazeEngine(createSeededRng(11));
    const out = createZeroGazeOut();
    const cmdGaze = { mode: 'camera' as const, x: 0, y: 0, z: 1.5 };

    // Step 2 frames (33ms): eyes move markedly before head finishes its 90ms delay buffer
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

    // Advance 0.5s: head catches up smoothly within safe limits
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

    // Hold cursor still for >3.5s: micro-saccades produce subtle eye variation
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
    const spread = Math.max(...eyeSamples) - Math.min(...eyeSamples);
    expect(spread).toBeGreaterThan(0.01);
  });
});

describe('BlinkEngine cadence & smile/closed-eye suppression', () => {
  it('suppresses procedural blinks cleanly when happy/blink weight is high', () => {
    const blink = new BlinkEngine(createSeededRng(99));
    blink.triggerBlink();
    const peakNormal = blink.step(0.075, 0);
    expect(peakNormal).toBeGreaterThan(0.7);

    const suppressed = blink.step(0.016, 0.85);
    expect(suppressed).toBe(0);
  });

  it('samples next blink intervals inside [2.5s, 6.0s] (plus double-blink gaps)', () => {
    const blink = new BlinkEngine(createSeededRng(2026));
    const initialDelay = blink.getTimeUntilNextBlink();
    expect(initialDelay).toBeGreaterThanOrEqual(2.5);
    expect(initialDelay).toBeLessThanOrEqual(6.0);
  });
});

describe('vrma-loader safe crossFadeTo & one-shot duration tracking', () => {
  it('rapidly cross-fades across looping and one-shot clips without _cacheIndex errors and disposes cleanly', () => {
    const scene = new THREE.Group();
    const head = new THREE.Object3D();
    head.name = 'head';
    scene.add(head);

    const mockVrm = { scene } as unknown as VRM;
    const library = {
      animations: new Map<string, VRMAnimation>([
        ['idle', { name: 'idle', duration: 4.0 } as unknown as VRMAnimation],
        ['hands_on_hips', { name: 'hands_on_hips', duration: 3.2 } as unknown as VRMAnimation],
        ['wave', { name: 'wave', duration: 2.0 } as unknown as VRMAnimation],
        ['stretch', { name: 'stretch', duration: 2.8 } as unknown as VRMAnimation],
        ['trip_recover', { name: 'trip_recover', duration: 3.0 } as unknown as VRMAnimation],
      ]),
      loopByKey: new Map<string, boolean>([
        ['idle', true],
        ['hands_on_hips', true],
        ['wave', false],
        ['stretch', false],
        ['trip_recover', false],
      ]),
    };

    const bound = bindVrmaClipsToVrm(mockVrm, library);
    expect(bound).not.toBeNull();
    if (!bound) return;

    expect(bound.playClip('idle', 0.4)).toBe(true);
    expect(bound.getActiveKey()).toBe('idle');
    expect(bound.getActiveOneShotRemainingSec()).toBeNull();
    bound.update(0.2);

    // Rapid cross-fades (simulating quick clicks across presets)
    expect(() => {
      bound.playClip('wave', 0.4);
      expect(bound.isTransitioning()).toBe(true);
      bound.update(0.15);
      bound.playClip('hands_on_hips', 0.4);
      bound.update(0.1);
      bound.playClip('trip_recover', 0.4);
      bound.update(2.65);
      const rem = bound.getActiveOneShotRemainingSec();
      expect(rem).not.toBeNull();
      expect(rem!).toBeLessThanOrEqual(0.4);
      bound.playClip('idle', 0.4);
      bound.update(0.5);
      bound.playClip('stretch', 0.4);
      bound.update(0.2);
      bound.dispose();
    }).not.toThrow();
  });

  it('prevents constant-track PropertyMixer accumulation across 100 frames via restore/snapshot', () => {
    const root = new THREE.Group();
    const chest = new THREE.Object3D();
    chest.name = 'chest';
    const neck = new THREE.Object3D();
    neck.name = 'neck';
    root.add(chest);
    chest.add(neck);

    const chestTrack = new THREE.QuaternionKeyframeTrack(
      'chest.quaternion',
      [0, 4.8],
      [0, 0, 0, 1, 0, 0, 0, 1],
    );
    const neckTrack = new THREE.QuaternionKeyframeTrack(
      'neck.quaternion',
      [0, 4.8],
      [0, 0, 0, 1, 0, 0, 0, 1],
    );
    const clip = new THREE.AnimationClip('sit_idle', 4.8, [chestTrack, neckTrack]);
    const mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(clip).play();

    const nodes = [chest, neck];
    const indices = [0, 1];
    const saved = [new THREE.Quaternion(), new THREE.Quaternion()];
    let applied = false;

    for (let i = 0; i < 100; i++) {
      if (applied) {
        restoreBoneQuats(nodes, indices, saved);
        applied = false;
      }
      mixer.update(0.05);
      snapshotBoneQuats(nodes, indices, saved);
      applied = true;
      chest.rotation.x -= 0.028;
      neck.rotation.y += 0.12;
    }

    expect(chest.rotation.x).toBeCloseTo(-0.028, 4);
    expect(neck.rotation.y).toBeCloseTo(0.12, 4);
    mixer.stopAllAction();
  });
});
