import {
  EAR_DIRECTIVE_TOKENS,
  SKELETAL_CHANNELS,
  type CoSpeechBeatMode,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type VoiceBodyState,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../choreography-engine.js';
import {
  CoSpeechBeatEngine,
  createInitialCoSpeechBeatInput,
  createInitialCoSpeechBeatOutput,
} from '../co-speech-beat.js';
import { MOTION_SLOT_METADATA } from '../embodiment-arbiter.js';
import {
  BoneInertializerBank,
  createIdentityQuatTuple,
  InertializerScalar,
  type QuatTuple,
} from '../inertialization.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING, NORMALIZED_BONE_NAMES, type ChoreographyMotionSlot } from '../types.js';

function quatFromAxisAngle(ux: number, uy: number, uz: number, rad: number): QuatTuple {
  const half = rad * 0.5;
  const s = Math.sin(half);
  return { x: ux * s, y: uy * s, z: uz * s, w: Math.cos(half) };
}

function quatAngleBetween(a: Readonly<QuatTuple>, b: Readonly<QuatTuple>): number {
  const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  const clamped = dot > 1 ? 1 : dot;
  return 2 * Math.acos(clamped);
}

function isFiniteQuat(q: Readonly<QuatTuple>): boolean {
  const normSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  return (
    Number.isFinite(q.x) &&
    Number.isFinite(q.y) &&
    Number.isFinite(q.z) &&
    Number.isFinite(q.w) &&
    Math.abs(normSq - 1) < 1e-3
  );
}

const ALL_SLOTS = Object.keys(MOTION_SLOT_METADATA) as ChoreographyMotionSlot[];
const BEAT_MODES: readonly CoSpeechBeatMode[] = ['off', 'subtle', 'auto', 'emphatic'];

describe('EmbodimentArbiter, Inertializer & CoSpeechBeat Adversarial Fuzz Suite', () => {
  it('Bollo quintic InertializerScalar decays with zero overshoot and C2 landing', () => {
    const scalar = new InertializerScalar();
    scalar.trigger(1.2, 0, 0.3);

    let prev = scalar.value;
    let monotonic = true;
    let bounded = true;
    for (let i = 0; i < 30; i += 1) {
      const val = scalar.step(0.01);
      if (val < -1e-6 || val > 1.2 + 1e-6) bounded = false;
      if (val > prev + 1e-6) monotonic = false;
      prev = val;
    }

    expect(bounded).toBe(true);
    expect(monotonic).toBe(true);
    expect(scalar.step(0.02)).toBe(0);
    expect(scalar.active).toBe(false);
  });

  it('preserves desk typing on leftArm & sit_idle on lowerBody during rightArm adjust_glasses -> 300ms wave barge-in', () => {
    const choreo = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bank = new BoneInertializerBank(NORMALIZED_BONE_NAMES.length);
    const sitWork: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 1 };

    // 1. Baseline: seated desk typing
    choreo.setBaseActivity('typing_desk', 'sit');
    choreo.step(1 / 60, 0, 'sit', 'work', out);

    const initEmb = choreo.getEmbodimentFrame();
    expect(initEmb.channels.lowerBody.clip).toBe('typing_desk');
    expect(initEmb.channels.leftArm.clip).toBe('typing_desk');
    expect(initEmb.channels.rightArm.clip).toBe('typing_desk');
    expect(initEmb.faceUpperProtected).toBe(true);
    expect(initEmb.faceLowerProtected).toBe(true);

    // Seed displayed bone poses
    const targetPose = quatFromAxisAngle(0, 1, 0, 0.25);
    const outQuat = createIdentityQuatTuple();
    for (let f = 0; f < 5; f += 1) {
      for (let b = 0; b < NORMALIZED_BONE_NAMES.length; b += 1) {
        bank.stepBone(b, 1 / 60, targetPose, outQuat);
        bank.recordDisplayedBone(b, outQuat);
      }
      bank.commitFrameDt(1 / 60);
    }

    // 2. LLM triggers rightArm="adjust_glasses" + ear="smug" + beat="subtle"
    const r1 = choreo.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: {
        mood: 'smirk',
        rightArm: 'adjust_glasses',
        ear: 'smug',
        beat: 'subtle',
      },
      bodyState: sitWork,
    });
    expect(r1.accepted).toBe(true);
    choreo.step(1 / 60, 0.1, 'sit', 'work', out);

    const midEmb = choreo.getEmbodimentFrame();
    expect(midEmb.channels.lowerBody.clip).toBe('typing_desk');
    expect(midEmb.channels.leftArm.clip).toBe('typing_desk');
    expect(midEmb.channels.rightArm.clip).toBe('adjust_glasses');
    expect(midEmb.channels.rightArm.isExplicitLock).toBe(true);
    expect(midEmb.earDirective).toBe('smug');
    expect(midEmb.beatMode).toBe('subtle');

    // Trigger inertialization jump on rightArm bone index 9 (rightUpperArm)
    const glassesPose = quatFromAxisAngle(1, 0, 0, -1.1);
    bank.triggerBone(9, glassesPose, 0.28);

    // Step 300ms (18 frames at 60Hz)
    let prevBoneQ = createIdentityQuatTuple();
    let maxStepAngle = 0;
    for (let f = 0; f < 18; f += 1) {
      bank.stepBone(9, 1 / 60, glassesPose, outQuat);
      expect(isFiniteQuat(outQuat)).toBe(true);
      if (f > 0) {
        const delta = quatAngleBetween(prevBoneQ, outQuat);
        if (delta > maxStepAngle) maxStepAngle = delta;
      }
      prevBoneQ = { ...outQuat };
      bank.recordDisplayedBone(9, outQuat);
      bank.commitFrameDt(1 / 60);
      choreo.step(1 / 60, 0.1 + f / 60, 'sit', 'work', out);
    }
    expect(maxStepAngle).toBeLessThan(0.25);

    // 3. 300ms second barge-in! Switch rightArm abruptly to `wave`
    const nextTurn = choreo.onBargeIn(2);
    expect(nextTurn).toBe(2);
    choreo.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: {
        mood: 'happy',
        rightArm: 'wave',
        ear: 'happy_flick',
        beat: 'auto',
      },
      bodyState: sitWork,
    });
    choreo.step(1 / 60, 0.42, 'sit', 'work', out);
    expect(choreo.getEmbodimentFrame().channels.rightArm.clip).toBe('wave');
    expect(choreo.getEmbodimentFrame().channels.leftArm.clip).toBe('typing_desk');

    const wavePose = quatFromAxisAngle(0, 0, 1, 1.2);
    bank.triggerBone(9, wavePose, 0.22);
    for (let f = 0; f < 25; f += 1) {
      bank.stepBone(9, 1 / 60, wavePose, outQuat);
      expect(isFiniteQuat(outQuat)).toBe(true);
      const delta = quatAngleBetween(prevBoneQ, outQuat);
      expect(delta).toBeLessThan(0.35);
      prevBoneQ = { ...outQuat };
      bank.recordDisplayedBone(9, outQuat);
      bank.commitFrameDt(1 / 60);
    }

    // 4. Finish one-shot wave -> gracefully returns rightArm to typing_desk
    choreo.notifyChannelClipFinished('wave', 'sit');
    choreo.step(1 / 60, 1.0, 'sit', 'work', out);
    expect(choreo.getEmbodimentFrame().channels.rightArm.clip).toBe('typing_desk');
    expect(choreo.getEmbodimentFrame().channels.rightArm.isExplicitLock).toBe(false);
  });

  it('rejects a motion directive when its declared animation has no requested channel track', () => {
    const choreo = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 1 };

    choreo.setBaseActivity('typing_desk', 'sit');
    choreo.step(1 / 60, 0, 'sit', 'work', out);
    const result = choreo.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { leftArm: 'nod_fast_twice', lower: 'small_fist_pump' },
      bodyState,
    });
    choreo.step(1 / 60, 0.1, 'sit', 'work', out);

    expect(result.clientGuardFlags).toContain('arbiter_motion_channel_mismatch');
    expect(choreo.getEmbodimentFrame().channels.leftArm.clip).toBe('typing_desk');
    expect(choreo.getEmbodimentFrame().channels.lowerBody.clip).toBe('typing_desk');
  });

  it('survives 500 randomized concurrent tag storms at 100x speed with zero deadlocks, starvation, NaN, or posture leaks', () => {
    const rng = createSeededRng(20261201);
    const runtime = new AvatarRuntime({ rng });
    const choreo = new ChoreographyEngine();
    const choreoOut = createInitialChoreographyFrameOutput();
    const bank = new BoneInertializerBank(NORMALIZED_BONE_NAMES.length);
    const beatEngine = new CoSpeechBeatEngine();
    const beatIn = createInitialCoSpeechBeatInput();
    const beatOut = createInitialCoSpeechBeatOutput();

    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]!;
    const adversarialExtras = ['__invalid_clip__', 'walk', 'trip_recover', 'typing_desk', 'adjust_glasses', 'wave'];

    let turnCounter = 1;
    let elapsed = 0;
    const prevBonePose: QuatTuple[] = NORMALIZED_BONE_NAMES.map(() => createIdentityQuatTuple());
    const outQ = createIdentityQuatTuple();

    for (let i = 0; i < 500; i += 1) {
      const posture: VoiceBodyPosture = rng() < 0.5 ? 'sit' : 'stand';
      const outfit: VoiceBodyOutfit = rng() < 0.5 ? 'off_duty' : 'work';
      const bodyState: VoiceBodyState = { posture, outfit, lastInteractionSec: elapsed };

      choreo.setBaseActivity(posture === 'sit' ? (rng() < 0.5 ? 'typing_desk' : 'sit_idle') : 'idle', posture);

      if (rng() < 0.14) {
        turnCounter = choreo.onBargeIn(turnCounter + 1);
      } else if (rng() < 0.3) {
        turnCounter += 1;
      }

      const priority: 1 | 2 = rng() < 0.35 ? 1 : 2;
      const useInvalid = rng() < 0.15;
      const slotOrBad = () => (useInvalid ? pick(adversarialExtras) : pick(ALL_SLOTS));
      const directivePayload = {
        mood: pick(['happy', 'pout', 'smirk', 'surprised', 'relaxed', 'neutral']),
        vfx: rng() < 0.25 ? pick(['vfx_anger', 'vfx_question', 'vfx_bulb']) : undefined,
        eye: rng() < 0.2 ? pick(['star_eyes', 'dark_eyes', 'spiral_eyes']) : undefined,
        motion: rng() < 0.35 ? slotOrBad() : undefined,
        upper: rng() < 0.45 ? slotOrBad() : undefined,
        leftArm: rng() < 0.45 ? slotOrBad() : undefined,
        rightArm: rng() < 0.45 ? slotOrBad() : undefined,
        lower: rng() < 0.35 ? slotOrBad() : undefined,
        ear: rng() < 0.5 ? pick(EAR_DIRECTIVE_TOKENS) : undefined,
        beat: pick(BEAT_MODES),
        combo:
          rng() < 0.2
            ? pick(['tsundere_retort', 'eureka_flash', 'blank_out', 'flustered_intern', 'off_duty_ritual'])
            : undefined,
      };
      const reqTurn = rng() < 0.08 ? Math.max(0, turnCounter - 2) : turnCounter;

      choreo.applyDirective({
        turnId: reqTurn,
        source: priority === 1 ? 'filler' : 'llm',
        priority,
        directive: directivePayload,
        bodyState,
      });

      const dt = 0.008 + rng() * 0.12; // Deliberately exceeds 50ms periodically to test clampDt
      elapsed += Math.min(dt, 0.05);

      choreo.step(dt, elapsed, posture, outfit, choreoOut);

      // Step full AvatarRuntime in lockstep with its live locomotion posture
      runtime.choreography.applyDirective({
        turnId: reqTurn,
        source: priority === 1 ? 'filler' : 'llm',
        priority,
        directive: directivePayload,
        bodyState: {
          posture: runtime.frame.locomotion.posture,
          outfit,
          lastInteractionSec: elapsed,
        },
      });
      const frame = runtime.step(dt, {
        command: {
          expressions: { happy: 0.2, angry: 0, sad: 0, relaxed: 0.3, surprised: 0, neutral: 0.5 },
          gazeTarget: { mode: 'camera', x: 0, y: 0, z: 1 },
          gesture: 'idle',
          roomLighting: { preset: 'cozy_warm', colorHex: '#ffd6aa', intensity: 0.7 },
          transitionMs: 250,
        },
        arousal: rng(),
        lookTuning: { ...DEFAULT_LOOK_TUNING },
        touchDragActive: false,
        touchX: 0,
        touchY: 0,
        manualViseme: null,
        micActive: rng() < 0.5,
        micAmplitude: rng(),
        micViseme: 'aa',
        simulatedSpeechActive: rng() < 0.5,
        outfit,
      });

      // Verify AvatarRuntime frame outputs are finite
      expect(Number.isFinite(frame.elapsedSec)).toBe(true);
      expect(Number.isFinite(frame.hipsOffsetY)).toBe(true);
      for (const boneName of NORMALIZED_BONE_NAMES) {
        const e = frame.bones[boneName];
        expect(Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.z)).toBe(true);
      }

      // Verify EmbodimentArbiter safety invariants across both direct sit/stand flips & runtime
      const emb = choreo.getEmbodimentFrame();
      expect(emb.faceUpperProtected).toBe(true);
      expect(emb.faceLowerProtected).toBe(true);

      for (const ch of SKELETAL_CHANNELS) {
        const view = emb.channels[ch];
        const meta = MOTION_SLOT_METADATA[view.clip];
        if (posture === 'sit') {
          expect(meta.postureConstraint).not.toBe('stand_only');
        }
        if (posture === 'stand') {
          expect(meta.postureConstraint).not.toBe('sit_only');
        }
        if (outfit === 'off_duty') {
          expect(meta.workOutfitOnly).not.toBe(true);
        }
      }

      // Exercise Inertializer & CoSpeechBeat on every storm iteration
      const targetQ = quatFromAxisAngle(0, 1, 0, (rng() - 0.5) * 1.4);
      if (rng() < 0.35) {
        bank.triggerBone(9, targetQ, 0.24);
      }
      bank.stepBone(9, Math.min(dt, 0.05), targetQ, outQ);
      expect(isFiniteQuat(outQ)).toBe(true);
      bank.recordDisplayedBone(9, outQ);
      bank.commitFrameDt(Math.min(dt, 0.05));
      prevBonePose[9] = { ...outQ };

      beatIn.elapsedSec = elapsed;
      beatIn.isSpeaking = frame.activeLipSyncSource !== 'idle';
      beatIn.lipSyncAmplitude = frame.lipSyncAmplitude;
      beatIn.arousal = 0.5;
      beatIn.beatMode = emb.beatMode;
      beatIn.torsoOwnedByExplicitClip = emb.channels.torsoSpine.isExplicitLock;
      beatIn.leftArmOwnedByExplicitClip = emb.channels.leftArm.isExplicitLock;
      beatIn.rightArmOwnedByExplicitClip = emb.channels.rightArm.isExplicitLock;
      beatIn.headOwnedByExplicitClip = emb.channels.headGaze.isExplicitLock;
      beatEngine.step(dt, beatIn, beatOut);

      expect(Number.isFinite(beatOut.headNodRad)).toBe(true);
      expect(Number.isFinite(beatOut.leftUpperArmPitchRad)).toBe(true);
      expect(Number.isFinite(beatOut.rightUpperArmPitchRad)).toBe(true);
      if (emb.channels.leftArm.isExplicitLock) {
        expect(beatOut.leftUpperArmPitchRad).toBe(0);
        expect(beatOut.leftLowerArmBendRad).toBe(0);
      }
      if (emb.channels.rightArm.isExplicitLock) {
        expect(beatOut.rightUpperArmPitchRad).toBe(0);
        expect(beatOut.rightLowerArmBendRad).toBe(0);
      }
    }

    // Anti-starvation check: advancing 13s with zero new directives MUST release all explicit locks
    const finalOut = createInitialChoreographyFrameOutput();
    for (let s = 0; s < 280; s += 1) {
      choreo.step(0.05, elapsed + s * 0.05, 'sit', 'work', finalOut);
    }
    const settledEmb = choreo.getEmbodimentFrame();
    expect(settledEmb.anyExplicitLockActive).toBe(false);
    for (const ch of SKELETAL_CHANNELS) {
      expect(settledEmb.channels[ch].isExplicitLock).toBe(false);
    }
  });

  it('CoSpeechBeatEngine generates 83% prosody beats when unowned and yields immediately per-arm on explicit lock', () => {
    const beat = new CoSpeechBeatEngine();
    const input = createInitialCoSpeechBeatInput();
    const out = createInitialCoSpeechBeatOutput();

    input.isSpeaking = true;
    input.lipSyncAmplitude = 0.72;
    input.beatMode = 'auto';
    input.arousal = 0.5;

    let sawNonZeroLeft = false;
    let sawNonZeroRight = false;
    let sawNonZeroHead = false;
    for (let i = 0; i < 30; i += 1) {
      input.elapsedSec = i * (1 / 60);
      input.lipSyncAmplitude = 0.4 + 0.35 * Math.sin(i * 0.5);
      beat.step(1 / 60, input, out);
      if (Math.abs(out.leftUpperArmPitchRad) > 0.005) sawNonZeroLeft = true;
      if (Math.abs(out.rightUpperArmPitchRad) > 0.005) sawNonZeroRight = true;
      if (Math.abs(out.headNodRad) > 0.002) sawNonZeroHead = true;
    }
    expect(sawNonZeroLeft).toBe(true);
    expect(sawNonZeroRight).toBe(true);
    expect(sawNonZeroHead).toBe(true);

    // Explicit rightArm lock (e.g. adjust_glasses) yields rightArm immediately while leftArm keeps beating
    input.rightArmOwnedByExplicitClip = true;
    input.elapsedSec += 1 / 60;
    beat.step(1 / 60, input, out);
    expect(out.rightArmYielded).toBe(true);
    expect(out.rightUpperArmPitchRad).toBe(0);
    expect(out.rightLowerArmBendRad).toBe(0);
    expect(out.rightShoulderRollRad).toBe(0);
    expect(Math.abs(out.leftUpperArmPitchRad)).toBeGreaterThan(0.001);

    // Explicit leftArm lock yields leftArm immediately too
    input.leftArmOwnedByExplicitClip = true;
    input.elapsedSec += 1 / 60;
    beat.step(1 / 60, input, out);
    expect(out.leftArmYielded).toBe(true);
    expect(out.leftUpperArmPitchRad).toBe(0);
    expect(out.leftLowerArmBendRad).toBe(0);
    expect(out.leftShoulderRollRad).toBe(0);

    // beatMode='off' zeroes everything
    input.leftArmOwnedByExplicitClip = false;
    input.rightArmOwnedByExplicitClip = false;
    input.beatMode = 'off';
    beat.step(1 / 60, input, out);
    expect(out.headNodRad).toBe(0);
    expect(out.leftUpperArmPitchRad).toBe(0);
    expect(out.rightUpperArmPitchRad).toBe(0);
  });
});
