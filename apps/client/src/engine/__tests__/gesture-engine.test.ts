import { createInitialEmotionState, emotionToAvatarHint, type AvatarGesture } from '@neeko/protocol';
import type { VRM } from '@pixiv/three-vrm';
import type { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import {
  BONE_LIMITS,
  BOW_DURATION_SEC,
  BOUNCE_DURATION_SEC,
  bowEnvelope,
  bounceEnvelope,
  createZeroBonePoseMap,
  GestureEngine,
  writeRelaxedIdlePose,
} from '../gesture-engine.js';
import { MotionTrackEngine } from '../motion-track-engine.js';
import {
  computeEmbodiedPostureOverlayInPlace,
  createInitialEmbodiedPostureOverlayOutput,
  MAX_CURIOUS_HEAD_ROLL_RAD,
  MAX_SPEECH_MICRO_NOD_RAD,
} from '../posture-overlay.js';
import {
  NORMALIZED_BONE_NAMES,
  type BonePoseMap,
  type BreathingFrameOutput,
  type GazeFrameOutput,
} from '../types.js';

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

import {
  bindVrmaClipsToVrm,
  hasGlbMagicHeader,
  parseVrmaManifest,
  restoreBoneQuats,
  snapshotBoneQuats,
} from '../../scene/vrma-loader.js';

const ALL_GESTURES: readonly AvatarGesture[] = [
  'idle',
  'wave',
  'nod',
  'shake_head',
  'shrug',
  'cheer',
  'peek',
  'think',
  'flustered',
  'bow_grateful',
  'bounce_happy',
];

const NEUTRAL_BREATH: BreathingFrameOutput = { phase: 0.5, chestLift: 0.5, shoulderLift: 0.3 };
const NEUTRAL_GAZE: GazeFrameOutput = {
  eyeYaw: 0,
  eyePitch: 0,
  headYaw: 0,
  headPitch: 0,
  torsoYaw: 0,
  parallaxX: 0,
  parallaxY: 0,
};

function findBoneLimitViolation(bones: BonePoseMap): string | null {
  for (const boneName of NORMALIZED_BONE_NAMES) {
    const lim = BONE_LIMITS[boneName];
    const e = bones[boneName];
    if (!Number.isFinite(e.x) || !Number.isFinite(e.y) || !Number.isFinite(e.z)) {
      return `${boneName}: non-finite`;
    }
    if (
      e.x < lim.minX - 1e-6 ||
      e.x > lim.maxX + 1e-6 ||
      e.y < lim.minY - 1e-6 ||
      e.y > lim.maxY + 1e-6 ||
      e.z < lim.minZ - 1e-6 ||
      e.z > lim.maxZ + 1e-6
    ) {
      return `${boneName}: out of limits`;
    }
  }
  return null;
}

describe('GestureEngine', () => {
  it('initializes in a relaxed standing pose rather than rigid T-pose', () => {
    const bones = createZeroBonePoseMap();
    writeRelaxedIdlePose(bones);

    expect(bones.leftUpperArm.z).toBeLessThan(-1.0);
    expect(bones.rightUpperArm.z).toBeGreaterThan(1.0);
    expect(bones.leftLowerArm.y).toBeLessThan(-0.1);
    expect(bones.rightLowerArm.y).toBeGreaterThan(0.1);
  });

  it('keeps every bone strictly within safety joint limits across all 9 gestures and extreme gaze/poke', () => {
    const engine = new GestureEngine();
    const outBones = createZeroBonePoseMap();
    const extremeGaze: GazeFrameOutput = {
      eyeYaw: 0.28,
      eyePitch: 0.2,
      headYaw: 0.36,
      headPitch: 0.22,
      torsoYaw: 0.16,
      parallaxX: 1,
      parallaxY: 1,
    };

    let violation: string | null = null;
    for (const gesture of ALL_GESTURES) {
      engine.triggerPoke('head');
      for (let step = 0; step < 90; step++) {
        engine.step(1 / 60, gesture, NEUTRAL_BREATH, extremeGaze, 1.0, outBones);
        violation = findBoneLimitViolation(outBones);
        if (violation) break;
      }
      if (violation) break;
    }
    expect(violation).toBeNull();
  });

  it('raises arms for cheer and lifts hips slightly compared to idle', () => {
    const engine = new GestureEngine();
    const outBones = createZeroBonePoseMap();

    let maxHipsOffset = 0;
    for (let i = 0; i < 45; i++) {
      const hipsY = engine.step(1 / 60, 'cheer', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, outBones);
      if (hipsY > maxHipsOffset) maxHipsOffset = hipsY;
    }

    expect(outBones.leftUpperArm.z).toBeGreaterThan(0.2);
    expect(outBones.rightUpperArm.z).toBeLessThan(-0.2);
    expect(maxHipsOffset).toBeGreaterThan(0.01);
  });

  it('bow envelope ramps up, holds, and returns to zero at the clip end', () => {
    expect(bowEnvelope(0)).toBeCloseTo(0, 6);
    expect(bowEnvelope(BOW_DURATION_SEC * 0.45)).toBeGreaterThan(0.9);
    expect(bowEnvelope(BOW_DURATION_SEC)).toBeCloseTo(0, 6);
    expect(bowEnvelope(BOW_DURATION_SEC + 0.5)).toBeCloseTo(0, 6);
  });

  it('bounce envelope produces hops that fade to zero by the clip end', () => {
    expect(bounceEnvelope(0)).toBeCloseTo(0, 6);
    expect(bounceEnvelope(0.25)).toBeGreaterThan(0.3);
    expect(bounceEnvelope(BOUNCE_DURATION_SEC)).toBeCloseTo(0, 6);
  });

  it('bow_grateful folds trunk/head forward mid-clip and returns to the idle baseline afterward', () => {
    const engine = new GestureEngine();
    const bones = createZeroBonePoseMap();

    for (let i = 0; i < 30; i++) {
      engine.step(1 / 60, 'idle', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, bones);
    }
    const idleHeadX = bones.head.x;
    const idleSpineX = bones.spine.x;

    for (let i = 0; i < Math.round(BOW_DURATION_SEC * 0.45 * 60); i++) {
      engine.step(1 / 60, 'bow_grateful', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, bones);
    }
    expect(bones.head.x).toBeGreaterThan(idleHeadX + 0.08);
    expect(bones.spine.x).toBeGreaterThan(idleSpineX + 0.06);

    // After the single-shot bow completes the springs settle back to idle baseline.
    for (let i = 0; i < 120; i++) {
      engine.step(1 / 60, 'bow_grateful', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, bones);
    }
    expect(Math.abs(bones.head.x - idleHeadX)).toBeLessThan(0.02);
    expect(Math.abs(bones.spine.x - idleSpineX)).toBeLessThan(0.02);
    expect(findBoneLimitViolation(bones)).toBeNull();
  });

  it('bounce_happy lifts hips and flexes knees without raising the arms', () => {
    const engine = new GestureEngine();
    const bones = createZeroBonePoseMap();
    let maxHips = 0;
    let maxLowerLegX = 0;

    for (let i = 0; i < Math.round(BOUNCE_DURATION_SEC * 60); i++) {
      const hips = engine.step(1 / 60, 'bounce_happy', NEUTRAL_BREATH, NEUTRAL_GAZE, 0, bones);
      maxHips = Math.max(maxHips, hips);
      maxLowerLegX = Math.max(maxLowerLegX, bones.leftLowerLeg.x, bones.rightLowerLeg.x);
    }
    expect(maxHips).toBeGreaterThan(0.01);
    expect(maxLowerLegX).toBeGreaterThan(0.03);
    // Arms stay relaxed at the sides; no shoulder/arm raise on this posture-only clip.
    expect(bones.leftUpperArm.z).toBeLessThan(-0.4);
    expect(bones.rightUpperArm.z).toBeGreaterThan(0.4);
    expect(findBoneLimitViolation(bones)).toBeNull();
  });

  it('keeps both new gestures within safety joint limits across extreme gaze and poke', () => {
    const engine = new GestureEngine();
    const bones = createZeroBonePoseMap();
    const extremeGaze: GazeFrameOutput = {
      eyeYaw: 0.28,
      eyePitch: 0.2,
      headYaw: 0.36,
      headPitch: 0.22,
      torsoYaw: 0.16,
      parallaxX: 1,
      parallaxY: 1,
    };
    for (const gesture of ['bow_grateful', 'bounce_happy'] as const) {
      engine.triggerPoke('head');
      for (let i = 0; i < 90; i++) {
        engine.step(1 / 60, gesture, NEUTRAL_BREATH, extremeGaze, 1.0, bones);
        expect(findBoneLimitViolation(bones)).toBeNull();
      }
    }
  });
});

describe('MotionTrackEngine & VRMA Loader', () => {
  it('computes finite joint-limited rotations across all procedural base slots including seated leg swing and walk stride', () => {
    const engine = new MotionTrackEngine();
    const bones = createZeroBonePoseMap();
    const slots = [
      'idle',
      'walk',
      'sit_idle',
      'wave',
      'stretch',
      'hands_on_hips',
      'thinking_chin',
      'typing_desk',
      'adjust_glasses',
      'shy_fidget',
      'cheer_jump',
      'sleepy_nod',
    ] as const;

    const snapshots: Record<string, { leftUpperLegX: number; leftLowerLegX: number; rightUpperArmZ: number }> = {};
    let violation: string | null = null;

    for (const slot of slots) {
      for (let i = 0; i < 45; i++) {
        engine.step(1 / 30, slot, { active: false, beatPulse: 0 }, bones);
      }
      violation = findBoneLimitViolation(bones);
      if (violation) break;

      snapshots[slot] = {
        leftUpperLegX: bones.leftUpperLeg.x,
        leftLowerLegX: bones.leftLowerLeg.x,
        rightUpperArmZ: bones.rightUpperArm.z,
      };
    }

    expect(violation).toBeNull();
    expect(Math.abs(snapshots.sit_idle!.leftUpperLegX - snapshots.idle!.leftUpperLegX)).toBeGreaterThan(0.5);
    expect(Math.abs(snapshots.sit_idle!.leftLowerLegX)).toBeGreaterThan(0.4);

    const legSampleA = bones.leftUpperLeg.x;
    for (let i = 0; i < 15; i++) {
      engine.step(1 / 30, 'walk', { active: false, beatPulse: 0 }, bones);
    }
    expect(Math.abs(bones.leftUpperLeg.x - legSampleA)).toBeGreaterThan(0.05);
  });

  it('cross-fades smoothly between slots over 0.25-0.45s without discontinuous single-frame jumps', () => {
    const engine = new MotionTrackEngine();
    const bones = createZeroBonePoseMap();

    for (let i = 0; i < 30; i++) {
      engine.step(1 / 30, 'idle', { active: false, beatPulse: 0 }, bones);
    }
    const beforeUpperLegX = bones.leftUpperLeg.x;

    engine.step(0.016, 'sit_idle', { active: false, beatPulse: 0 }, bones);
    expect(Math.abs(bones.leftUpperLeg.x - beforeUpperLegX)).toBeLessThan(0.25);

    for (let i = 0; i < 30; i++) {
      engine.step(1 / 30, 'sit_idle', { active: false, beatPulse: 0 }, bones);
    }
    expect(Math.abs(bones.leftUpperLeg.x)).toBeGreaterThan(0.7);
  });

  it('advances avatar fade-in from 0 to 1 over 0.45s with dt clamping and keeps wantsHighFps true during StageActivity', () => {
    const runtime = new AvatarRuntime();
    const emotion = createInitialEmotionState('2026-11-24T12:00:00.000Z');
    const command = emotionToAvatarHint(emotion);

    runtime.resetAvatarFade();
    expect(runtime.frame.avatarFadeOpacity).toBe(0);

    runtime.step(1.5, {
      command,
      arousal: 0.3,
      lookTuning: {
        warmthOffset: 0,
        brightnessMultiplier: 1,
        rimLightIntensity: 1,
        shadeSoftnessOffset: 0,
      },
      touchDragActive: false,
      touchX: 0,
      touchY: 0,
      manualViseme: null,
      micActive: false,
      micAmplitude: 0,
      micViseme: 'aa',
      simulatedSpeechActive: false,
      baseMotion: 'idle',
      stageMotion: { active: true, clipName: 'dance_stage', audioTimeSec: 1.25, beatPulse: 0.75 },
    });

    expect(runtime.frame.avatarFadeOpacity).toBeGreaterThan(0.05);
    expect(runtime.frame.avatarFadeOpacity).toBeLessThan(0.35);
    expect(runtime.frame.wantsHighFps).toBe(true);

    for (let i = 0; i < 20; i++) {
      runtime.step(0.03, {
        command,
        arousal: 0.3,
        lookTuning: {
          warmthOffset: 0,
          brightnessMultiplier: 1,
          rimLightIntensity: 1,
          shadeSoftnessOffset: 0,
        },
        touchDragActive: false,
        touchX: 0,
        touchY: 0,
        manualViseme: null,
        micActive: false,
        micAmplitude: 0,
        micViseme: 'aa',
        simulatedSpeechActive: false,
        baseMotion: 'idle',
        stageMotion: { active: true, clipName: 'dance_stage', audioTimeSec: 1.5, beatPulse: 0.5 },
      });
    }
    expect(runtime.frame.avatarFadeOpacity).toBe(1);
  });

  it('rejects HTML SPA fallbacks on .vrma magic header check and parses manifest cleanly', () => {
    const htmlBytes = new TextEncoder().encode('<!doctype html><html></html>').buffer;
    expect(hasGlbMagicHeader(htmlBytes)).toBe(false);

    const glbHeader = new ArrayBuffer(12);
    new DataView(glbHeader).setUint32(0, 0x46546c67, true);
    expect(hasGlbMagicHeader(glbHeader)).toBe(true);

    const parsed = parseVrmaManifest({
      version: 1,
      slots: {
        idle: { url: '/animations/idle.vrma', loop: true, optional: true },
        walk: { url: '/animations/walk.vrma', loop: true, optional: true },
      },
      stagePerformances: ['dance_demo'],
    });
    expect(parsed.slots.idle?.url).toBe('/animations/idle.vrma');
    expect(parsed.stagePerformances).toEqual(['dance_demo']);
  });

  it('rapidly cross-fades across looping and one-shot VRMA clips and prevents constant-track PropertyMixer accumulation', () => {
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

    // Constant-track PropertyMixer accumulation guard via restore/snapshot
    const root = new THREE.Group();
    const chest = new THREE.Object3D();
    chest.name = 'chest';
    const neck = new THREE.Object3D();
    neck.name = 'neck';
    root.add(chest);
    chest.add(neck);

    const chestTrack = new THREE.QuaternionKeyframeTrack('chest.quaternion', [0, 4.8], [0, 0, 0, 1, 0, 0, 0, 1]);
    const neckTrack = new THREE.QuaternionKeyframeTrack('neck.quaternion', [0, 4.8], [0, 0, 0, 1, 0, 0, 0, 1]);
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

  it('computes bounded embodied posture overlays (40/60 torsoYaw, ±0.045 curious roll, speech micro-nods, idle breathing sway)', () => {
    const out = createInitialEmbodiedPostureOverlayOutput();

    // 1. TorsoYaw 40% spine / 60% chest runs during non-idle clips while idle sway stays 0
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 1.8,
        breathingPhase: 1.2,
        chestLift: 0.7,
        shoulderLift: 0.4,
        headYaw: 0.36,
        headPitch: 0.1,
        eyeYaw: 0.28,
        torsoYaw: 0.15,
        lipSyncAmplitude: 0,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: false,
        isSeated: false,
      },
      out,
    );
    expect(out.spineYaw).toBeCloseTo(0.15 * 0.4, 5);
    expect(out.chestYaw).toBeCloseTo(0.15 * 0.6, 5);
    expect(out.spineRoll).toBe(0);
    expect(out.chestRoll).toBe(0);
    expect(out.speechMicroNodRad).toBe(0);
    expect(Math.abs(out.gazeCuriousHeadRollRad)).toBeGreaterThan(0.01);
    expect(Math.abs(out.gazeCuriousHeadRollRad)).toBeLessThanOrEqual(MAX_CURIOUS_HEAD_ROLL_RAD);

    // 2. Curious head roll strictly bounded within ±0.045 rad even on extreme gaze
    expect(MAX_CURIOUS_HEAD_ROLL_RAD).toBeCloseTo(0.045, 6);
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 0,
        breathingPhase: 0,
        chestLift: 0,
        shoulderLift: 0,
        headYaw: -10,
        headPitch: 0,
        eyeYaw: -10,
        torsoYaw: 0,
        lipSyncAmplitude: 0,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: false,
      },
      out,
    );
    expect(out.gazeCuriousHeadRollRad).toBeCloseTo(MAX_CURIOUS_HEAD_ROLL_RAD, 6);

    // 2b. Pure eyeYaw saccade (headYaw = 0) does not induce curious head roll
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 0,
        breathingPhase: 0,
        chestLift: 0,
        shoulderLift: 0,
        headYaw: 0,
        headPitch: 0,
        eyeYaw: 0.28,
        torsoYaw: 0,
        lipSyncAmplitude: 0,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: false,
      },
      out,
    );
    expect(out.gazeCuriousHeadRollRad).toBeCloseTo(0, 6);

    // 2c. Explicit head lock attenuates curious head roll & speech micro-nod to 25%
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 0.3,
        breathingPhase: 0,
        chestLift: 0,
        shoulderLift: 0,
        headYaw: -10,
        headPitch: 0,
        eyeYaw: 0,
        torsoYaw: 0,
        lipSyncAmplitude: 0.8,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: false,
        headExplicitlyLocked: false,
      },
      out,
    );
    const unlockedRoll = out.gazeCuriousHeadRollRad;
    const unlockedNod = out.speechMicroNodRad;
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 0.3,
        breathingPhase: 0,
        chestLift: 0,
        shoulderLift: 0,
        headYaw: -10,
        headPitch: 0,
        eyeYaw: 0,
        torsoYaw: 0,
        lipSyncAmplitude: 0.8,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: false,
        headExplicitlyLocked: true,
      },
      out,
    );
    expect(out.gazeCuriousHeadRollRad).toBeCloseTo(unlockedRoll * 0.25, 6);
    expect(out.speechMicroNodRad).toBeCloseTo(unlockedNod * 0.25, 6);

    // 3. Organic speech-cadence micro-nods couple to lipSyncAmplitude & stay bounded
    const nodSamples: number[] = [];
    for (let i = 0; i < 40; i++) {
      computeEmbodiedPostureOverlayInPlace(
        {
          elapsedSec: i * 0.05,
          breathingPhase: i * 0.08,
          chestLift: 0.4,
          shoulderLift: 0.2,
          headYaw: 0.1,
          headPitch: 0,
          eyeYaw: 0.08,
          torsoYaw: 0.05,
          lipSyncAmplitude: 0.75,
          choreoHeadRollRad: 0,
          choreoHeadPitchOffsetRad: 0,
          isIdleClip: true,
          isSeated: false,
        },
        out,
      );
      expect(Math.abs(out.speechMicroNodRad)).toBeLessThanOrEqual(MAX_SPEECH_MICRO_NOD_RAD);
      nodSamples.push(out.speechMicroNodRad);
    }
    expect(Math.max(...nodSamples) - Math.min(...nodSamples)).toBeGreaterThan(0.02);

    // 4. Idle weight-shift sway produces smooth spine/chest motion & attenuates when seated
    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 2.3,
        breathingPhase: 1.5,
        chestLift: 0.8,
        shoulderLift: 0.5,
        headYaw: 0,
        headPitch: 0,
        eyeYaw: 0,
        torsoYaw: 0,
        lipSyncAmplitude: 0,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: false,
      },
      out,
    );
    const standSpineRoll = Math.abs(out.spineRoll);
    expect(standSpineRoll).toBeGreaterThan(0.0005);

    computeEmbodiedPostureOverlayInPlace(
      {
        elapsedSec: 2.3,
        breathingPhase: 1.5,
        chestLift: 0.8,
        shoulderLift: 0.5,
        headYaw: 0,
        headPitch: 0,
        eyeYaw: 0,
        torsoYaw: 0,
        lipSyncAmplitude: 0,
        choreoHeadRollRad: 0,
        choreoHeadPitchOffsetRad: 0,
        isIdleClip: true,
        isSeated: true,
      },
      out,
    );
    expect(Math.abs(out.spineRoll)).toBeCloseTo(standSpineRoll * 0.65, 5);
  });
});
