import { describe, expect, it } from 'vitest';
import {
  AvatarRuntime,
  BONE_LIMITS,
  MotionTrackEngine,
  NORMALIZED_BONE_NAMES,
  createZeroBonePoseMap,
} from '../index.js';
import { hasGlbMagicHeader, parseVrmaManifest } from '../../scene/vrma-loader.js';
import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';

describe('Step 5B / T2 — Dual-track MotionTrackEngine, 6 procedural slots, StageActivity & VRMA validation', () => {
  it('computes finite joint-limited rotations across all 6 procedural base slots including seated leg swing and walk stride', () => {
    const engine = new MotionTrackEngine();
    const bones = createZeroBonePoseMap();
    const slots = ['idle', 'walk', 'sit_idle', 'wave', 'stretch', 'hands_on_hips'] as const;

    const snapshots: Record<string, { leftUpperLegX: number; leftLowerLegX: number; rightUpperArmZ: number }> = {};

    for (const slot of slots) {
      for (let i = 0; i < 45; i++) {
        engine.step(1 / 30, slot, { active: false, beatPulse: 0 }, bones);
      }

      for (const boneName of NORMALIZED_BONE_NAMES) {
        const lim = BONE_LIMITS[boneName];
        const e = bones[boneName];
        expect(Number.isFinite(e.x)).toBe(true);
        expect(Number.isFinite(e.y)).toBe(true);
        expect(Number.isFinite(e.z)).toBe(true);
        expect(e.x).toBeGreaterThanOrEqual(lim.minX - 1e-6);
        expect(e.x).toBeLessThanOrEqual(lim.maxX + 1e-6);
        expect(e.y).toBeGreaterThanOrEqual(lim.minY - 1e-6);
        expect(e.y).toBeLessThanOrEqual(lim.maxY + 1e-6);
        expect(e.z).toBeGreaterThanOrEqual(lim.minZ - 1e-6);
        expect(e.z).toBeLessThanOrEqual(lim.maxZ + 1e-6);
      }

      snapshots[slot] = {
        leftUpperLegX: bones.leftUpperLeg.x,
        leftLowerLegX: bones.leftLowerLeg.x,
        rightUpperArmZ: bones.rightUpperArm.z,
      };
    }

    // Seated idle bends hips/knees forward/down noticeably vs standing idle
    expect(Math.abs(snapshots.sit_idle!.leftUpperLegX - snapshots.idle!.leftUpperLegX)).toBeGreaterThan(0.5);
    expect(Math.abs(snapshots.sit_idle!.leftLowerLegX)).toBeGreaterThan(0.4);
    // Walk produces alternating leg swing over time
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

    // Switch immediately to sit_idle and step one 16ms frame
    engine.step(0.016, 'sit_idle', { active: false, beatPulse: 0 }, bones);
    const firstFrameDelta = Math.abs(bones.leftUpperLeg.x - beforeUpperLegX);
    expect(firstFrameDelta).toBeLessThan(0.25);

    // After ~0.4s cross-fade completes, seated posture is settled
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

    // Huge raw dt (1.5s) MUST be clamped to <= 0.05s so fade never pops instantly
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
});
