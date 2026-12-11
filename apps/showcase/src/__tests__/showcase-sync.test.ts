import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SceneBridge } from '@neeko/client';
import { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { sampleShowcaseAt, SHOWCASE_CLIP_V1 } from '../live2d/engine/showcase-sequence';
import {
  applyShowcaseSampleTo3DBridge,
  attachShowcaseVoiceControllerAdapter,
  buildSyncedLipSyncFrom3D,
  calmIdleVrmAnimation,
  calmVrmaLibraryIdle,
  cancelPendingSyncedActionReset,
  clearSyncedLipSync,
  createDefaultShowcaseCommand,
  createShowcaseLipSyncFeeder,
  dispatchSyncedAction,
  map3DWeightsTo2DLipSync,
  mapExpressionTo3D,
  mapGazeTo3D,
  mapHandPoseTo3DMotion,
  mapVowelsTo3D,
  pushSyncedLipSyncFrame,
  reset3DBridgeToCalmIdle,
  resolveShowcaseMotionSlot,
  sampleSimulatedSpeechSynced,
} from '../adapters/showcase-sync';

function createMockSceneBridge(): SceneBridge {
  const command = createDefaultShowcaseCommand();
  return {
    inputs: {
      command,
      arousal: 0.35,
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
      micWeights: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
      simulatedSpeechActive: false,
      baseMotion: 'idle',
      outfit: 'work',
    },
    runtime: {
      frame: {
        locomotion: { posture: 'stand' },
      },
      triggerPoke: vi.fn(),
      choreography: {
        triggerPokeReaction: vi.fn(),
      },
    },
    scheduler: {
      markActivity: vi.fn(),
    },
    micSampleScratch: {
      amplitude: 0,
      viseme: 'aa',
      weights: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
    },
  } as unknown as SceneBridge;
}

describe('showcase-sync mappings', () => {
  it('maps shy expression to blush=0.9 and relaxed=0.35, and converts eyeOpenL/R to blinkLeft/Right for Wink', () => {
    const shyWink = mapExpressionTo3D('shy', 1.0, 0.0);
    expect(shyWink.expressions.blush).toBeCloseTo(0.9, 5);
    expect(shyWink.expressions.relaxed).toBeCloseTo(0.35, 5);
    expect(shyWink.blinkLeft).toBe(0);
    expect(shyWink.blinkRight).toBe(1);
    expect(shyWink.expressions.winkLeft).toBe(0);
    expect(shyWink.expressions.winkRight).toBe(1);
    expect(shyWink.expressions.blink).toBe(0);

    const happy = mapExpressionTo3D('happy', 1, 1);
    expect(happy.expressions.happy).toBeGreaterThan(0.8);

    const surprised = mapExpressionTo3D('surprised', 1, 1);
    expect(surprised.expressions.surprised).toBeGreaterThan(0.8);

    const clamped = mapExpressionTo3D('neutral', 2.5, -0.8);
    expect(clamped.blinkLeft).toBe(0);
    expect(clamped.blinkRight).toBe(1);
  });

  it('maps head yaw/pitch degrees and eye gaze to clamped 3D point gazeTarget', () => {
    const centered = mapGazeTo3D(0, 0, 0, 0);
    expect(centered).toEqual({ mode: 'point', x: 0, y: 0, z: 1 });

    const lookRightUp = mapGazeTo3D(30, 15, 0.5, 0.4);
    expect(lookRightUp.mode).toBe('point');
    expect(lookRightUp.x).toBeGreaterThan(0.8);
    expect(lookRightUp.x).toBeLessThanOrEqual(1);
    expect(lookRightUp.y).toBeGreaterThan(0.4);
    expect(lookRightUp.y).toBeLessThanOrEqual(1);

    const extreme = mapGazeTo3D(-120, 999, -5, 5);
    expect(extreme.x).toBe(-1);
    expect(extreme.y).toBe(1);

    const nanInput = mapGazeTo3D(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, -Number.POSITIVE_INFINITY);
    expect(nanInput).toEqual({ mode: 'point', x: 0, y: 0, z: 1 });
  });

  it('maps 5-vowel AEIOU weights + mouthOpen to 3D micWeights, micAmplitude, and dominant micViseme', () => {
    const kissMouth = mapVowelsTo3D({ a: 0, e: 0, i: 0, u: 0.92, o: 0.35 }, 0.5);
    expect(kissMouth.micAmplitude).toBeCloseTo(0.5, 5);
    expect(kissMouth.micViseme).toBe('ou');
    expect(kissMouth.micWeights.ou).toBeCloseTo(0.46, 5);
    expect(kissMouth.micWeights.oh).toBeCloseTo(0.175, 5);
    expect(kissMouth.micWeights.aa).toBe(0);

    const clipped = mapVowelsTo3D({ a: 2.0, e: -1, i: 0.5, u: 0, o: 0 }, 1.8);
    expect(clipped.micAmplitude).toBe(1);
    expect(clipped.micWeights.aa).toBe(1);
    expect(clipped.micWeights.ee).toBe(0);
    expect(clipped.micWeights.ih).toBe(0.5);
    expect(clipped.micViseme).toBe('aa');

    const fallbackOpen = mapVowelsTo3D({ a: 0, e: 0, i: 0, u: 0, o: 0 }, 0.6);
    expect(fallbackOpen.micWeights.aa).toBeCloseTo(0.6, 5);
    expect(fallbackOpen.micViseme).toBe('aa');
  });

  it('reverse maps 3D MFCC weights to 2D LipSyncSample and pushes to both targets', () => {
    const sample2d = map3DWeightsTo2DLipSync({ aa: 0.1, ee: 0.8, ih: 0.1, ou: 0, oh: 0 }, 0.72);
    expect(sample2d.speaking).toBe(true);
    expect(sample2d.mouthOpenY).toBeCloseTo(0.72, 5);
    expect(sample2d.vowels.e).toBeCloseTo(0.8, 5);

    const frame = buildSyncedLipSyncFrom3D({ aa: 0, ee: 0, ih: 0, ou: 0.2, oh: 0.8 }, 0.65);
    expect(frame.dominantViseme).toBe('oh');
    expect(frame.sample2d.vowels.o).toBeCloseTo(0.8, 5);

    const bridge = createMockSceneBridge();
    const feeder = createShowcaseLipSyncFeeder();
    const pushLipSync = vi.fn();
    const stop = vi.fn();
    const mockLive2d = { pushLipSync, lipSync: { stop } } as unknown as Parameters<
      typeof pushSyncedLipSyncFrame
    >[1]['live2d'];

    pushSyncedLipSyncFrame(frame, { live2d: mockLive2d, bridge, feeder });
    expect(pushLipSync).toHaveBeenCalledTimes(1);
    expect(bridge.inputs.micActive).toBe(true);
    expect(bridge.inputs.micViseme).toBe('oh');
    expect(feeder.active).toBe(true);
    expect(feeder.weights.oh).toBeCloseTo(0.8, 5);

    clearSyncedLipSync({ live2d: mockLive2d, bridge, feeder });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(bridge.inputs.micActive).toBe(false);
    expect(feeder.active).toBe(false);
  });

  it('maps handPose tags to 3D BaseMotionSlot accurately', () => {
    expect(mapHandPoseTo3DMotion('wave')).toBe('wave');
    expect(mapHandPoseTo3DMotion('peace')).toBe('eureka_point');
    expect(mapHandPoseTo3DMotion('kiss')).toBe('cheek_poke_shy');
    expect(mapHandPoseTo3DMotion('relaxed')).toBe('idle');

    expect(resolveShowcaseMotionSlot('peace', 'relaxed')).toBe('eureka_point');
    expect(resolveShowcaseMotionSlot('relaxed', 'kiss')).toBe('cheek_poke_shy');
    expect(resolveShowcaseMotionSlot('relaxed', 'relaxed')).toBe('idle');
  });

  it('applies SHOWCASE_CLIP_V1 samples to 3D bridge and preserves lip-sync through voiceController adapter', () => {
    const bridge = createMockSceneBridge();
    const feeder = createShowcaseLipSyncFeeder();
    attachShowcaseVoiceControllerAdapter(bridge, feeder);

    // Phase 03 Wink beat (t = 8.15s: shy, eyeOpenR = 0, eyeOpenL = 1, handPoseL = peace)
    const winkSample = sampleShowcaseAt(8.15, false, SHOWCASE_CLIP_V1);
    applyShowcaseSampleTo3DBridge(winkSample, bridge, feeder);

    expect(bridge.inputs.command.expressions.blush).toBeCloseTo(0.9, 5);
    expect(bridge.inputs.command.expressions.relaxed).toBeCloseTo(0.35, 5);
    expect(bridge.inputs.command.expressions.winkRight).toBeCloseTo(1, 5);
    expect(bridge.inputs.command.expressions.winkLeft).toBeCloseTo(0, 5);
    expect(bridge.inputs.baseMotion).toBe('eureka_point');
    expect(bridge.inputs.command.gazeTarget.mode).toBe('point');

    // Phase 04 Kiss beat (t = 12.2s: handPoseR = kiss, vowels u/o active)
    const kissSample = sampleShowcaseAt(12.2, false, SHOWCASE_CLIP_V1);
    applyShowcaseSampleTo3DBridge(kissSample, bridge, feeder);

    expect(bridge.inputs.baseMotion).toBe('cheek_poke_shy');
    expect(bridge.voiceController?.isPlaybackLipSyncActive()).toBe(true);

    const scratch = {
      amplitude: 0,
      viseme: 'aa' as const,
      weights: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
    };
    bridge.voiceController?.samplePlaybackLipSyncInto(scratch);
    expect(scratch.amplitude).toBeGreaterThan(0.4);
    expect(scratch.viseme).toBe('ou');
    expect(scratch.weights.ou).toBeGreaterThan(0.3);
  });

  it('generates deterministic bounded simulated speech frames for 2D & 3D sync', () => {
    const frameA = sampleSimulatedSpeechSynced(0.25);
    const frameB = sampleSimulatedSpeechSynced(0.25);
    expect(frameA).toEqual(frameB);
    expect(frameA.speaking).toBe(true);
    expect(frameA.amplitude).toBeGreaterThan(0);
    expect(frameA.amplitude).toBeLessThanOrEqual(1);
    expect(frameA.sample2d.mouthOpenY).toBeCloseTo(frameA.amplitude, 5);
  });

  it('uses warm baseline smile in createDefaultShowcaseCommand aligned with DEFAULT_MOOD_BASELINE', () => {
    const cmd = createDefaultShowcaseCommand();
    expect(cmd.expressions.happy).toBeCloseTo(0.22, 5);
    expect(cmd.expressions.relaxed).toBeCloseTo(0.15, 5);
    expect(cmd.expressions.neutral).toBeCloseTo(0.65, 5);
    expect(cmd.gesture).toBe('idle');
    expect(cmd.gazeTarget.mode).toBe('camera');
  });

  it('auto-resets gesture and baseMotion back to idle after dispatchSyncedAction and cancels superseded timers', () => {
    vi.useFakeTimers();
    try {
      const bridge = createMockSceneBridge();
      dispatchSyncedAction('wave', { bridge });
      expect(bridge.inputs.command.gesture).toBe('wave');
      expect(bridge.inputs.baseMotion).toBe('wave');

      // Advance partway and dispatch another action; old timer must be cleared
      vi.advanceTimersByTime(1500);
      expect(bridge.inputs.command.gesture).toBe('wave');

      dispatchSyncedAction('earTwitch', { bridge });
      expect(bridge.inputs.baseMotion).toBe('cat_ear_pose');

      // Past old wave timeout (2400ms from start -> +900ms), earTwitch should still be active
      vi.advanceTimersByTime(1000);
      expect(bridge.inputs.baseMotion).toBe('cat_ear_pose');

      // After earTwitch reset duration (2200ms total), both gesture and baseMotion reset to idle
      vi.advanceTimersByTime(1300);
      expect(bridge.inputs.baseMotion).toBe('idle');
      expect(bridge.inputs.command.gesture).toBe('idle');

      // Explicit reset helper restores calm idle & warm neutral expression
      dispatchSyncedAction('nod', { bridge });
      expect(bridge.inputs.command.gesture).toBe('nod');
      cancelPendingSyncedActionReset();
      reset3DBridgeToCalmIdle(bridge, 'neutral');
      expect(bridge.inputs.command.gesture).toBe('idle');
      expect(bridge.inputs.baseMotion).toBe('idle');
      expect(bridge.inputs.command.gazeTarget).toEqual({ mode: 'camera', x: 0, y: 0, z: 1 });
      expect(bridge.inputs.command.expressions.happy).toBeCloseTo(0.22, 5);
    } finally {
      cancelPendingSyncedActionReset();
      vi.useRealTimers();
    }
  });

  it('calms the idle VRMAnimation upper body and head while retaining lowerBody tracks and non-idle clips', () => {
    const rawIdle = new VRMAnimation();
    rawIdle.duration = 2.0;
    const times = [0, 1.0, 2.0];
    const qHeadSwingA = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.18, 0.25, -0.15));
    const qHeadSwingB = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.15, -0.22, 0.14));
    const qArmSwingA = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0.2, -0.4));
    const qArmSwingB = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.3, -0.2, -0.9));
    const qLeg = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.05, 0, 0));

    rawIdle.humanoidTracks.rotation.set(
      'head',
      new THREE.QuaternionKeyframeTrack('head.quaternion', times, [
        qHeadSwingA.x, qHeadSwingA.y, qHeadSwingA.z, qHeadSwingA.w,
        qHeadSwingB.x, qHeadSwingB.y, qHeadSwingB.z, qHeadSwingB.w,
        qHeadSwingA.x, qHeadSwingA.y, qHeadSwingA.z, qHeadSwingA.w,
      ]),
    );
    rawIdle.humanoidTracks.rotation.set(
      'leftUpperArm',
      new THREE.QuaternionKeyframeTrack('leftUpperArm.quaternion', times, [
        qArmSwingA.x, qArmSwingA.y, qArmSwingA.z, qArmSwingA.w,
        qArmSwingB.x, qArmSwingB.y, qArmSwingB.z, qArmSwingB.w,
        qArmSwingA.x, qArmSwingA.y, qArmSwingA.z, qArmSwingA.w,
      ]),
    );
    rawIdle.humanoidTracks.rotation.set(
      'leftUpperLeg',
      new THREE.QuaternionKeyframeTrack('leftUpperLeg.quaternion', times, [
        qLeg.x, qLeg.y, qLeg.z, qLeg.w,
        qLeg.x, qLeg.y, qLeg.z, qLeg.w,
        qLeg.x, qLeg.y, qLeg.z, qLeg.w,
      ]),
    );

    const waveAnim = new VRMAnimation();
    waveAnim.duration = 1.5;

    const calmed = calmIdleVrmAnimation(rawIdle);
    // Head is calmed to upright identity across all keyframes
    const headTrack = calmed.humanoidTracks.rotation.get('head');
    expect(headTrack).toBeDefined();
    expect(headTrack!.values[0]).toBeCloseTo(0, 5);
    expect(headTrack!.values[1]).toBeCloseTo(0, 5);
    expect(headTrack!.values[2]).toBeCloseTo(0, 5);
    expect(headTrack!.values[3]).toBeCloseTo(1, 5);

    // Upper arm is constant across keyframes (no 2s arm-swinging)
    const armTrack = calmed.humanoidTracks.rotation.get('leftUpperArm');
    expect(armTrack).toBeDefined();
    expect(armTrack!.values[0]).toBeCloseTo(armTrack!.values[4]!, 5);
    expect(armTrack!.values[2]).toBeCloseTo(armTrack!.values[6]!, 5);

    // Lower body leg track is preserved
    expect(calmed.humanoidTracks.rotation.has('leftUpperLeg')).toBe(true);

    // Library helper replaces only idle and preserves wave verbatim
    const lib = calmVrmaLibraryIdle({
      animations: new Map([
        ['idle', rawIdle],
        ['wave', waveAnim],
      ]),
      loopByKey: new Map([
        ['idle', true],
        ['wave', false],
      ]),
    });
    expect(lib.animations.has('idle')).toBe(true);
    expect(lib.animations.get('idle')).not.toBe(rawIdle);
    expect(lib.animations.get('wave')).toBe(waveAnim);
  });
});

afterEach(() => {
  cancelPendingSyncedActionReset();
});
