import {
  createInitialEmotionState,
  decayMood,
  emotionToAvatarHint,
  evaluateEmotionMoment,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import { BlinkEngine } from '../blink-engine.js';
import { FrameScheduler } from '../frame-scheduler.js';
import { LipSyncEngine, type LipSyncStepInput, type LipSyncStepResult } from '../lipsync-engine.js';
import { clampDt, createSeededRng, MAX_DT_SECONDS, SpringScalar } from '../math.js';
import { getMomentPresetMeta, MOMENT_PRESETS } from '../moment-presets.js';
import { DEFAULT_LOOK_TUNING, type AvatarRuntimeInputs, type VisemeWeightMap } from '../types.js';

function makeInputs(overrides: Partial<AvatarRuntimeInputs> = {}): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-11-22T12:00:00.000Z');
  return {
    command: emotionToAvatarHint(emotion),
    arousal: emotion.current.arousal,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
    ...overrides,
  };
}

function emptyVisemes(): VisemeWeightMap {
  return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
}

function emptyLipSyncResult(): LipSyncStepResult {
  return { activeSource: 'idle', amplitude: 0 };
}

describe('SpringScalar & dt clamping', () => {
  it('clamps invalid and oversized dt values to MAX_DT_SECONDS (50ms)', () => {
    expect(clampDt(-1)).toBe(0);
    expect(clampDt(Number.NaN)).toBe(0);
    expect(clampDt(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampDt(0.016)).toBeCloseTo(0.016, 6);
    expect(clampDt(12.5)).toBe(MAX_DT_SECONDS);
  });

  it('converges smoothly across underdamped, critically damped, and overdamped springs without exploding', () => {
    for (const zeta of [0.75, 1.0, 1.4]) {
      const spring = new SpringScalar(0);
      let bounded = true;
      for (let i = 0; i < 120; i++) {
        const v = spring.step(1, 1 / 60, 14, zeta);
        if (!Number.isFinite(v) || v <= -0.2 || v >= 1.25) {
          bounded = false;
          break;
        }
      }
      expect(bounded).toBe(true);
      expect(spring.value).toBeCloseTo(1, 2);
      expect(spring.isSettled(1, 0.01)).toBe(true);
    }
  });
});

describe('BlinkEngine determinism & suppression', () => {
  it('produces identical Poisson blink timelines for identical PRNG seeds and stays bounded in [0, 1]', () => {
    const a = new BlinkEngine(createSeededRng(1337));
    const b = new BlinkEngine(createSeededRng(1337));

    let observedBlinkPeak = 0;
    let blinkTransitions = 0;
    let prevClosed = false;
    let allExactAndBounded = true;

    for (let i = 0; i < 60 * 20; i++) {
      const wa = a.step(1 / 60, 0);
      const wb = b.step(1 / 60, 0);
      if (wa !== wb || wa < 0 || wa > 1) {
        allExactAndBounded = false;
        break;
      }
      if (wa > observedBlinkPeak) observedBlinkPeak = wa;
      const closed = wa > 0.7;
      if (closed && !prevClosed) blinkTransitions += 1;
      prevClosed = closed;
    }

    expect(allExactAndBounded).toBe(true);
    expect(observedBlinkPeak).toBeGreaterThan(0.9);
    expect(blinkTransitions).toBeGreaterThanOrEqual(2);
    expect(blinkTransitions).toBeLessThanOrEqual(14);
  });

  it('suppresses procedural blinks when happy/blink weight is high and samples intervals in [2.5s, 6.0s]', () => {
    const blink = new BlinkEngine(createSeededRng(99));
    blink.triggerBlink();
    expect(blink.step(0.075, 0)).toBeGreaterThan(0.7);
    expect(blink.step(0.016, 0.85)).toBe(0);

    const intervalBlink = new BlinkEngine(createSeededRng(2026));
    const initialDelay = intervalBlink.getTimeUntilNextBlink();
    expect(initialDelay).toBeGreaterThanOrEqual(2.5);
    expect(initialDelay).toBeLessThanOrEqual(6.0);
  });
});

describe('FrameScheduler', () => {
  it('runs at 60fps while active, steps down to 30fps after idle timeout, and wakes instantly on activity', () => {
    const scheduler = new FrameScheduler(0, { idleTimeoutMs: 6000, activeFps: 60, idleFps: 30 });

    let activeRenders = 0;
    let allActiveMode = true;
    for (let i = 0; i < 120; i++) {
      const decision = scheduler.tick(i * (1000 / 120), false);
      if (decision.mode !== 'active_60') allActiveMode = false;
      if (decision.shouldRender) activeRenders += 1;
    }
    expect(allActiveMode).toBe(true);
    expect(activeRenders).toBeGreaterThanOrEqual(58);
    expect(activeRenders).toBeLessThanOrEqual(62);

    let idleRenders = 0;
    let allIdleMode = true;
    for (let i = 0; i < 60; i++) {
      const nowMs = 7000 + i * (1000 / 60);
      const decision = scheduler.tick(nowMs, false);
      if (decision.mode !== 'idle_30' || decision.targetFps !== 30) allIdleMode = false;
      if (decision.shouldRender) idleRenders += 1;
    }
    expect(allIdleMode).toBe(true);
    expect(idleRenders).toBeGreaterThanOrEqual(29);
    expect(idleRenders).toBeLessThanOrEqual(31);

    scheduler.markActivity(8500);
    const wakeDecision = scheduler.tick(8517, false);
    expect(wakeDecision.mode).toBe('active_60');
    expect(wakeDecision.targetFps).toBe(60);
  });

  it('pauses completely to 0fps when hidden, resumes with clamped dt, and respects forceIdleFps', () => {
    const scheduler = new FrameScheduler(100);
    scheduler.tick(100, false);

    scheduler.setHidden(true, 200);
    const paused = scheduler.tick(50_000, true);
    expect(paused.mode).toBe('paused');
    expect(paused.shouldRender).toBe(false);
    expect(paused.targetFps).toBe(0);

    scheduler.setHidden(false, 50_200);
    const resumed = scheduler.tick(50_216, false);
    expect(resumed.mode).toBe('active_60');
    expect(resumed.shouldRender).toBe(true);
    expect(resumed.deltaSec).toBeLessThanOrEqual(0.05);

    scheduler.setForceIdleFps(true);
    const forced = scheduler.tick(50_250, true);
    expect(forced.mode).toBe('idle_30');
    expect(forced.targetFps).toBe(30);
  });
});

describe('LipSyncEngine', () => {
  it('enforces strict priority order: manual > mic > moment > simulated > idle', () => {
    const engine = new LipSyncEngine(createSeededRng(77));
    const visemes = emptyVisemes();
    const result = emptyLipSyncResult();

    engine.triggerMomentBurst(2.5);

    const allOn: LipSyncStepInput = {
      manualViseme: 'oh',
      micActive: true,
      micAmplitude: 0.75,
      micViseme: 'ee',
      simulatedSpeechActive: true,
    };

    for (let i = 0; i < 20; i++) engine.step(1 / 60, allOn, visemes, result);
    expect(result.activeSource).toBe('manual');
    expect(visemes.oh).toBeGreaterThan(0.7);

    const micOn: LipSyncStepInput = { ...allOn, manualViseme: null };
    for (let i = 0; i < 20; i++) engine.step(1 / 60, micOn, visemes, result);
    expect(result.activeSource).toBe('mic');
    expect(visemes.ee).toBeGreaterThan(0.5);

    const momentOn: LipSyncStepInput = { ...micOn, micActive: false };
    engine.step(1 / 60, momentOn, visemes, result);
    expect(result.activeSource).toBe('moment');

    for (let i = 0; i < 160; i++) engine.step(1 / 60, momentOn, visemes, result);
    expect(engine.getMomentBurstRemainingSec()).toBe(0);
    expect(result.activeSource).toBe('simulated');

    const allOff: LipSyncStepInput = { ...momentOn, simulatedSpeechActive: false };
    for (let i = 0; i < 40; i++) engine.step(1 / 60, allOff, visemes, result);
    expect(result.activeSource).toBe('idle');
    expect(result.amplitude).toBe(0);
    expect(visemes).toEqual({ aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
  });

  it('generates deterministic multi-vowel speech cadences for the same PRNG seed', () => {
    const a = new LipSyncEngine(createSeededRng(2026));
    const b = new LipSyncEngine(createSeededRng(2026));
    const va = emptyVisemes();
    const vb = emptyVisemes();
    const ra = emptyLipSyncResult();
    const rb = emptyLipSyncResult();
    const input: LipSyncStepInput = {
      manualViseme: null,
      micActive: false,
      micAmplitude: 0,
      micViseme: 'aa',
      simulatedSpeechActive: true,
    };

    const seenActiveVowels = new Set<string>();
    let deterministic = true;
    for (let i = 0; i < 240; i++) {
      a.step(1 / 60, input, va, ra);
      b.step(1 / 60, input, vb, rb);
      if (
        va.aa !== vb.aa ||
        va.ih !== vb.ih ||
        va.ou !== vb.ou ||
        va.ee !== vb.ee ||
        va.oh !== vb.oh
      ) {
        deterministic = false;
        break;
      }
      for (const [k, v] of Object.entries(va)) {
        if (v > 0.35) seenActiveVowels.add(k);
      }
    }

    expect(deterministic).toBe(true);
    expect(seenActiveVowels.size).toBeGreaterThanOrEqual(3);
  });
});

describe('AvatarRuntime end-to-end integration with @neeko/protocol', () => {
  it('reuses a single pre-allocated frame object across steps and stays stable after huge background dt', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(42) });
    const inputs = makeInputs();

    const firstRef = runtime.step(1 / 60, inputs);
    const secondRef = runtime.step(10.0, inputs);

    expect(secondRef).toBe(firstRef);
    expect(secondRef.elapsedSec).toBeCloseTo(1 / 60 + MAX_DT_SECONDS, 6);

    for (const val of Object.values(secondRef.expressions)) {
      expect(Number.isFinite(val)).toBe(true);
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(1);
    }
  });

  it('reacts to all 4 protocol Emotion Moments and decays cleanly back toward baseline', () => {
    const baseIso = '2026-11-22T17:00:00.000Z';
    const initial = createInitialEmotionState(baseIso);

    for (const preset of MOMENT_PRESETS) {
      const runtime = new AvatarRuntime({ rng: createSeededRng(99) });
      const nextEmotion = evaluateEmotionMoment(initial, preset.buildSignal(baseIso));
      expect(nextEmotion.activeMoment?.type).toBe(preset.type);

      const cmd = emotionToAvatarHint(nextEmotion);
      runtime.triggerMomentLipSyncBurst(preset.lipSyncBurstSec);

      const inputs = makeInputs({ command: cmd, arousal: nextEmotion.current.arousal });
      for (let i = 0; i < 60; i++) {
        runtime.step(1 / 60, inputs);
      }

      expect(runtime.frame.activeLipSyncSource).toBe('moment');
      expect(runtime.frame.wantsHighFps).toBe(true);

      if (preset.type === 'milestone_celebration') {
        expect(runtime.frame.expressions.happy).toBeGreaterThan(0.7);
      } else if (preset.type === 'caught_bluffing') {
        expect(runtime.frame.expressions.blush).toBeGreaterThan(0.45);
        expect(runtime.frame.gaze.headYaw).toBeGreaterThan(0.1);
      } else if (preset.type === 'long_time_no_see') {
        expect(runtime.frame.expressions.pout).toBeGreaterThan(0.5);
        expect(runtime.frame.gaze.headYaw).toBeLessThan(-0.08);
      } else if (preset.type === 'late_night_coding') {
        expect(runtime.frame.expressions.relaxed).toBeGreaterThan(0.35);
      }

      const decayed = decayMood(nextEmotion, 120);
      expect(decayed.activeMoment).toBeNull();
    }
  });

  it('shows tsundere gaze resistance when dragging finger during avoid gaze mode', () => {
    const baseIso = '2026-11-22T17:00:00.000Z';
    const initial = createInitialEmotionState(baseIso);
    const bluffPreset = getMomentPresetMeta('caught_bluffing');
    const bluffState = evaluateEmotionMoment(initial, bluffPreset.buildSignal(baseIso));
    const bluffCmd = emotionToAvatarHint(bluffState);
    expect(bluffCmd.gazeTarget.mode).toBe('avoid');
    expect(bluffCmd.gazeTarget.x).toBeGreaterThan(0);

    const avoidRuntime = new AvatarRuntime({ rng: createSeededRng(7) });
    const cameraRuntime = new AvatarRuntime({ rng: createSeededRng(7) });
    const cameraCmd = emotionToAvatarHint(initial);

    for (let i = 0; i < 60; i++) {
      avoidRuntime.step(
        1 / 60,
        makeInputs({ command: bluffCmd, touchDragActive: true, touchX: -1, touchY: 0 }),
      );
      cameraRuntime.step(
        1 / 60,
        makeInputs({ command: cameraCmd, touchDragActive: true, touchX: -1, touchY: 0 }),
      );
    }

    expect(cameraRuntime.frame.gaze.headYaw).toBeLessThan(-0.22);
    expect(avoidRuntime.frame.gaze.headYaw).toBeGreaterThan(0);
  });

  it('triggers blush pulse and blink on head poke', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(123) });
    const inputs = makeInputs();
    runtime.triggerPoke('head');
    runtime.step(1 / 60, inputs);

    expect(runtime.frame.pokeBlushPulse).toBeGreaterThan(0.8);
    expect(runtime.frame.expressions.blink).toBeGreaterThan(0);
    expect(runtime.frame.wantsHighFps).toBe(true);
  });

  it('wires model headHeightOffsetM into GazeEngine & CameraAwarenessEngine without breaking default 1.24m behavior', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(314) });
    expect(runtime.getHeadHeightOffsetM()).toBeCloseTo(1.24, 6);

    runtime.setHeadHeightOffsetM(1.16);
    expect(runtime.getHeadHeightOffsetM()).toBeCloseTo(1.16, 6);

    const cameraRuntimeDefault = new AvatarRuntime({ rng: createSeededRng(314) });
    const inputs = makeInputs({
      cameraWorldPos: { x: 0, y: 1.28, z: 1.6 },
    });
    for (let i = 0; i < 30; i++) {
      runtime.step(1 / 60, inputs);
      cameraRuntimeDefault.step(1 / 60, inputs);
    }
    // 1.16m head looks slightly higher up at a 1.28m camera than a 1.24m head
    expect(runtime.frame.gaze.eyePitch).toBeGreaterThan(cameraRuntimeDefault.frame.gaze.eyePitch);
  });

  it('keeps ordinary blinks during a sustained smile and an unsupported custom eye cue', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(555) });
    const inputs = makeInputs();
    const weights = inputs.command.expressions;
    weights.happy = 0.75;
    weights.relaxed = 0.6;
    weights.custom = { EyeSquint: 0.85 };
    for (let i = 0; i < 60; i++) runtime.step(1 / 60, inputs);
    runtime.triggerBlink();
    for (let i = 0; i < 4; i++) runtime.step(1 / 60, inputs);
    expect(runtime.frame.expressions.happy).toBeGreaterThan(0.6);
    expect(runtime.frame.expressions.blink).toBeGreaterThan(0.95);
  });

  it.each(['blink', 'blinkLeft', 'blinkRight'] as const)(
    'carries the %s choreography cue through micro-life and releases it at expiry',
    (channel) => {
      const runtime = new AvatarRuntime({ rng: () => 0.9 });
      const inputs = makeInputs();
      runtime.choreography.applyDirective({
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { mood: channel },
        bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
      });
      for (let i = 0; i < 60; i++) runtime.step(1 / 60, inputs);
      expect(runtime.frame.choreography.expressionOverrides[channel]).toBeGreaterThan(0.8);
      expect(runtime.frame.expressions[channel]).toBeGreaterThan(0.8);
      if (channel !== 'blink') {
        runtime.triggerBlink();
        runtime.step(0.05, inputs);
        expect(runtime.frame.expressions.blink).toBe(0);
        expect(runtime.frame.expressions[channel === 'blinkLeft' ? 'blinkRight' : 'blinkLeft']).toBe(0);
      }
      for (let i = 0; i < 240; i++) runtime.step(1 / 60, inputs);
      expect(runtime.frame.choreography.hasExpressionOverride).toBe(false);
      expect(runtime.frame.expressions[channel]).toBeLessThan(0.25);
    },
  );

  it('leaves the blink envelope available for models without the requested star_eyes VFX', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(555) });
    const inputs = makeInputs();

    // Activate star_eyes via choreography directive and trigger a blink
    runtime.choreography.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { eye: 'star_eyes' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    });
    runtime.triggerBlink();
    for (let i = 0; i < 4; i++) runtime.step(1 / 60, inputs);

    expect(runtime.frame.choreography.eyeVfx).toBe('star_eyes');
    expect(runtime.frame.expressions.blink).toBeGreaterThan(0.95);
  });
});
