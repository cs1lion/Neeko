import { createInitialEmotionState, emotionToAvatarHint, type VoiceBodyState } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  AvatarRuntime,
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
  createSeededRng,
  DEFAULT_LOOK_TUNING,
} from '../index.js';

describe('ChoreographyEngine — Unified Priority Arbitration, Combos, Silent Thinking & Barge-In', () => {
  it('allows priority 2 (llm) to take over priority 1 (filler) smoothly and drops stale turns / lower priorities', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 1 };

    const r1 = engine.applyDirective({
      turnId: 2,
      source: 'filler',
      priority: 1,
      directive: { mood: 'neutral', vfx: 'vfx_question' },
      bodyState: standWork,
    });
    expect(r1.accepted).toBe(true);
    engine.step(0.016, 1.0, 'stand', 'work', out);
    expect(out.headVfx).toBe('vfx_question');
    expect(out.activePriority).toBe(1);

    const r2 = engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { combo: 'tsundere_retort' },
      bodyState: standWork,
    });
    expect(r2.accepted).toBe(true);
    expect(engine.getActivePriority()).toBe(2);

    for (let i = 0; i < 10; i += 1) {
      engine.step(0.016, 1.0 + i * 0.016, 'stand', 'work', out);
    }
    expect(out.motionSlot).toBe('hands_on_hips');
    expect(out.headVfx).toBe('vfx_anger');
    expect(out.expressionOverrides.pout).toBeCloseTo(1.0, 2);
    expect(out.expressionOverrides.blush).toBeCloseTo(0.9, 2);

    const rLower = engine.applyDirective({
      turnId: 2,
      source: 'filler',
      priority: 1,
      directive: { mood: 'happy' },
      bodyState: standWork,
    });
    expect(rLower.accepted).toBe(false);
    expect(rLower.reason).toBe('lower_priority');
    expect(out.headVfx).toBe('vfx_anger');

    const rStale = engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { combo: 'eureka_flash' },
      bodyState: standWork,
    });
    expect(rStale.accepted).toBe(false);
    expect(rStale.reason).toBe('stale_turn');
  });

  it('fires all 5 staggered combo presets cleanly through the unified applyDirective pipeline', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

    // 1. tsundere_retort: 0ms gaze aversion, 80ms pout+blush, 150ms hands_on_hips+vfx_anger, expires after 3.8s
    engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { combo: 'tsundere_retort' },
      bodyState: standWork,
    });
    engine.step(0, 0, 'stand', 'work', out);
    expect(out.isActive).toBe(true);
    expect(out.activeComboId).toBe('tsundere_retort');
    expect(out.hasGazeOverride).toBe(true);
    expect(out.gazeOverride.mode).toBe('avoid');
    expect(out.gazeOverride.x).toBeGreaterThan(0.5);
    expect(out.expressionOverrides.pout).toBe(0);
    expect(out.motionSlot).toBeNull();

    engine.step(0.045, 0.045, 'stand', 'work', out);
    engine.step(0.045, 0.09, 'stand', 'work', out);
    expect(out.expressionOverrides.pout).toBe(1);
    expect(out.expressionOverrides.blush).toBeCloseTo(0.9, 3);
    expect(out.motionSlot).toBeNull();

    engine.step(0.04, 0.13, 'stand', 'work', out);
    engine.step(0.04, 0.17, 'stand', 'work', out);
    expect(out.motionSlot).toBe('hands_on_hips');
    expect(out.headVfx).toBe('vfx_anger');

    for (let i = 0; i < 80; i += 1) {
      engine.step(0.05, 0.2 + i * 0.05, 'stand', 'work', out);
    }
    expect(out.isActive).toBe(false);
    expect(out.activeComboId).toBeNull();

    // 2. eureka_flash: star_eyes -> vfx_bulb + eureka badge -> wave + notifyOneShotMotionFinished
    engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { combo: 'eureka_flash' },
      bodyState: standWork,
    });
    engine.step(0, 0, 'stand', 'work', out);
    expect(out.eyeVfx).toBe('star_eyes');
    engine.step(0.05, 0.05, 'stand', 'work', out);
    engine.step(0.04, 0.09, 'stand', 'work', out);
    expect(out.headVfx).toBe('vfx_bulb');
    expect(out.badgeState).toBe('eureka');
    engine.step(0.04, 0.13, 'stand', 'work', out);
    engine.step(0.04, 0.17, 'stand', 'work', out);
    expect(out.motionSlot).toBe('wave');
    engine.notifyOneShotMotionFinished();
    engine.step(0.016, 0.186, 'stand', 'work', out);
    expect(out.motionSlot).toBeNull();

    // 3. blank_out: spiral_eyes -> vfx_question + head tilt
    engine.applyDirective({
      turnId: 3,
      source: 'llm',
      priority: 2,
      directive: { combo: 'blank_out' },
      bodyState: standWork,
    });
    engine.step(0, 0, 'stand', 'work', out);
    expect(out.eyeVfx).toBe('spiral_eyes');
    engine.step(0.05, 0.05, 'stand', 'work', out);
    engine.step(0.05, 0.1, 'stand', 'work', out);
    expect(out.headVfx).toBe('vfx_question');
    expect(out.headRollRad).toBeGreaterThan(0.1);
    expect(out.headPitchOffsetRad).toBeLessThan(0);

    // 4. flustered_intern: blush+surprised -> trip_recover
    engine.applyDirective({
      turnId: 4,
      source: 'llm',
      priority: 2,
      directive: { combo: 'flustered_intern' },
      bodyState: standWork,
    });
    engine.step(0, 0, 'stand', 'work', out);
    expect(out.expressionOverrides.blush).toBeGreaterThan(0.9);
    engine.step(0.05, 0.05, 'stand', 'work', out);
    expect(out.motionSlot).toBe('trip_recover');

    // 5. off_duty_ritual: switches outfitPreset to off_duty + stretch, and stop() clears immediately
    engine.applyDirective({
      turnId: 5,
      source: 'llm',
      priority: 2,
      directive: { combo: 'off_duty_ritual' },
      bodyState: standWork,
    });
    engine.step(0.05, 0.05, 'stand', 'work', out);
    expect(out.outfitPreset).toBe('off_duty');
    for (let i = 0; i < 4; i += 1) engine.step(0.05, 0.1 + i * 0.05, 'stand', 'work', out);
    expect(out.motionSlot).toBe('stretch');

    engine.stop();
    engine.step(0.016, 0.35, 'stand', 'off_duty', out);
    expect(out.isActive).toBe(false);
    expect(out.activeComboId).toBeNull();
    expect(out.motionSlot).toBeNull();
  });

  it('activates InternBadge breathing pulse and gentle micro-gaze scan during silent waiting-for-TTS', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();

    engine.setWaitingForTts(true);
    engine.step(0.016, 0.5, 'stand', 'work', out);

    expect(out.waitingForTts).toBe(true);
    expect(out.badgeState).toBe('thinking');
    expect(out.badgeEmissiveIntensity).toBeCloseTo(0.92 + 0.48 * Math.sin(0.5 * 4.2), 5);
    expect(out.hasGazeOverride).toBe(true);
    expect(out.gazeOverride.mode).toBe('wander');

    engine.setWaitingForTts(false);
    engine.step(0.016, 0.6, 'stand', 'work', out);
    expect(out.waitingForTts).toBe(false);
    expect(out.badgeState).toBe('idle');
    expect(out.badgeEmissiveIntensity).toBeCloseTo(0.72, 5);
  });

  it('enforces client-side sit posture and off_duty outfit mutexes and switches outfit on off_duty_ritual', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();

    const res = engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'trip_recover', combo: 'flustered_intern' },
      bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 3 },
    });
    expect(res.accepted).toBe(true);
    expect(res.clientGuardFlags).toContain('client_sit_posture_mutex');
    expect(res.clientGuardFlags).toContain('client_off_duty_mutex');
    engine.step(0.016, 0.1, 'sit', 'off_duty', out);
    expect(out.motionSlot).toBeNull();

    engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { combo: 'off_duty_ritual' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 3 },
    });
    for (let i = 0; i < 4; i += 1) {
      engine.step(0.05, 0.1 + i * 0.05, 'stand', 'work', out);
    }
    expect(out.outfitPreset).toBe('off_duty');
    expect(out.motionSlot).toBe('stretch');
  });

  it('onBargeIn clears active directives and smoothly blends AvatarRuntime expressions & motion back to idle', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(101) });
    const emotion = createInitialEmotionState('2026-11-26T12:00:00.000Z');
    const baseInputs = {
      command: emotionToAvatarHint(emotion),
      arousal: emotion.current.arousal,
      lookTuning: { ...DEFAULT_LOOK_TUNING },
      touchDragActive: false,
      touchX: 0,
      touchY: 0,
      manualViseme: null,
      micActive: false,
      micAmplitude: 0,
      micViseme: 'aa' as const,
      simulatedSpeechActive: false,
      outfit: 'work' as const,
    };

    runtime.choreography.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { combo: 'tsundere_retort' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    });

    for (let i = 0; i < 30; i += 1) {
      runtime.step(1 / 60, baseInputs);
    }
    expect(runtime.frame.choreography.headVfx).toBe('vfx_anger');
    expect(runtime.frame.choreography.motionSlot).toBe('hands_on_hips');
    expect(runtime.frame.expressions.pout).toBeGreaterThan(0.75);

    const poutBeforeBargeIn = runtime.frame.expressions.pout;
    const nextTurn = runtime.choreography.onBargeIn();
    expect(nextTurn).toBe(2);

    runtime.step(1 / 60, baseInputs);
    expect(runtime.frame.choreography.headVfx).toBeNull();
    expect(runtime.frame.choreography.motionSlot).toBeNull();
    expect(runtime.frame.expressions.pout).toBeGreaterThan(0.5);
    expect(runtime.frame.expressions.pout).toBeLessThan(poutBeforeBargeIn);

    for (let i = 0; i < 60; i += 1) {
      runtime.step(1 / 60, baseInputs);
    }
    expect(runtime.frame.expressions.pout).toBeLessThan(0.05);
  });

  it('preserves active full-body motions during selective expression/cat-ear directives and removes the 4.2s global TTL', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

    // Start a long motion (stretch: defaultTtlSec = 9.0s)
    const rStart = engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'stretch', lower: 'idle' },
      bodyState: standWork,
    });
    expect(rStart.accepted).toBe(true);
    engine.step(0.05, 0.05, 'stand', 'work', out);
    expect(out.motionSlot).toBe('stretch');
    expect(engine.getEmbodimentFrame().channels.torsoSpine.clip).toBe('stretch');

    // Follow up with expression + cat-ear-only directive on same turn AND on next turn:
    // must NOT abort active stretch motion!
    const rExprSameTurn = engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { mood: 'happy', ear: 'happy_flick' },
      bodyState: standWork,
    });
    expect(rExprSameTurn.accepted).toBe(true);
    engine.step(0.05, 0.1, 'stand', 'work', out);
    expect(out.motionSlot).toBe('stretch');
    expect(engine.getEmbodimentFrame().channels.torsoSpine.clip).toBe('stretch');
    expect(out.expressionOverrides.happy).toBeCloseTo(0.78, 2);
    expect(engine.getEarDirective()).toBe('happy_flick');

    const rEarNextTurn = engine.applyDirective({
      turnId: 2,
      source: 'filler',
      priority: 1,
      directive: { ear: 'perk', blush: true },
      bodyState: standWork,
    });
    expect(rEarNextTurn.accepted).toBe(true);
    engine.step(0.05, 0.15, 'stand', 'work', out);
    expect(out.motionSlot).toBe('stretch');
    expect(engine.getEmbodimentFrame().channels.rightArm.clip).toBe('stretch');
    expect(engine.getEarDirective()).toBe('perk');
    expect(out.expressionOverrides.blush).toBeCloseTo(0.85, 2);

    // Advance past the old 4.2s global TTL (to ~5.0s): stretch MUST still be playing,
    // while the 4.2s expression/ear overrides expire independently!
    for (let i = 0; i < 98; i += 1) {
      engine.step(0.05, 0.2 + i * 0.05, 'stand', 'work', out);
    }
    expect(out.motionSlot).toBe('stretch');
    expect(engine.getEmbodimentFrame().channels.torsoSpine.clip).toBe('stretch');
    expect(out.isActive).toBe(true);
    expect(out.hasExpressionOverride).toBe(false);
    expect(engine.getEarDirective()).toBeNull();

    // Advance past stretch's 9.0s TTL: now stretch expires cleanly
    for (let i = 0; i < 90; i += 1) {
      engine.step(0.05, 5.1 + i * 0.05, 'stand', 'work', out);
    }
    expect(out.motionSlot).toBeNull();
    expect(engine.getEmbodimentFrame().channels.torsoSpine.isExplicitLock).toBe(false);
    expect(out.isActive).toBe(false);
  });

  it('keeps the explicit seated lower body through taps, repeats and release', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 0 };
    engine.setBaseActivity('sit_idle', 'sit');
    engine.applyDirective({
      turnId: 1,
      source: 'filler',
      priority: 1,
      directive: { motion: 'typing_desk' },
      bodyState,
    });
    engine.step(0.05, 0.05, 'sit', 'work', out);
    const { channels } = engine.getEmbodimentFrame();
    const legs = { ...channels.lowerBody };
    let lastSeq = 0;
    for (const zone of ['head', 'head', 'body', 'body'] as const) {
      engine.triggerPokeReaction(zone, bodyState);
      const clip = zone === 'head' ? 'head_pat_happy' : 'cheek_poke_shy';
      expect(channels.headGaze.pokeSeq).toBeGreaterThan(lastSeq);
      lastSeq = channels.headGaze.pokeSeq;
      for (const ch of ['torsoSpine', 'leftArm', 'rightArm', 'headGaze'] as const) {
        expect(channels[ch]).toMatchObject({ clip, owner: 'user_override', pokeSeq: lastSeq, elapsedSec: 0 });
      }
      expect(channels.lowerBody).toEqual(legs);
    }
    engine.notifyChannelClipFinished('cheek_poke_shy');
    engine.step(0, 0.05, 'sit', 'work', out);
    expect(channels.lowerBody).toEqual(legs);
    expect(channels.leftArm).toMatchObject({ clip: 'sit_idle', pokeSeq: 0 });
    expect(out.motionSlot).toBeNull();
  });

  it('yields to high-priority locks without releasing the action or replaying its channels', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };
    engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'trip_recover', ear: 'perk' },
      bodyState,
    });
    engine.triggerPokeReaction('body', bodyState);
    engine.step(0.05, 0.05, 'stand', 'work', out);
    expect(out.motionSlot).toBe('trip_recover');
    expect(engine.getEarDirective()).toBe('perk');
    const { channels } = engine.getEmbodimentFrame();
    expect(channels.lowerBody.clip).toBe('trip_recover');
    expect(channels.headGaze.clip).toBe('trip_recover');

    engine.notifyChannelClipFinished('trip_recover');
    engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { motion: 'adjust_glasses', mood: 'pout', ear: 'smug' },
      bodyState,
    });
    engine.triggerPokeReaction('head', bodyState);
    engine.triggerPokeReaction('head', bodyState);
    engine.step(0.05, 0.1, 'stand', 'work', out);
    expect(channels.rightArm).toMatchObject({ clip: 'adjust_glasses', owner: 'llm', pokeSeq: 0 });
    expect(channels.leftArm.clip).toBe('head_pat_happy');
    expect(channels.lowerBody.clip).toBe('idle');
    expect(out.motionSlot).toBe('adjust_glasses');
    expect(out.expressionOverrides.pout).toBeGreaterThan(0);
    expect(engine.getEarDirective()).toBe('smug');

    // Speech can outlast its one-shot gesture. A repeat must still respect its face and ears.
    engine.notifyChannelClipFinished('adjust_glasses');
    engine.triggerPokeReaction('body', bodyState);
    engine.triggerPokeReaction('body', bodyState);
    engine.step(0.05, 0.15, 'stand', 'work', out);
    expect(out.motionSlot).toBe('cheek_poke_shy');
    expect(out.expressionOverrides.pout).toBeGreaterThan(0);
    expect(engine.getEarDirective()).toBe('smug');
  });

  it('consumes voice.ready somaticPriming as lightweight non-blocking entry hint without preempting motions', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

    engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'wave' },
      bodyState: standWork,
    });
    engine.applySomaticPriming(
      {
        emotionalResidue: 'warm',
        topOpenLoop: null,
        openingPostureHint: 'pout_avoid',
        openingExpressionHint: 'pout',
        foleyCueHint: 'sigh_pout',
        generatedAt: '2026-12-06T00:00:00.000Z',
      },
      standWork,
      2,
    );
    engine.step(0.016, 0.016, 'stand', 'work', out);
    expect(out.motionSlot).toBe('wave');
    expect(out.expressionOverrides.pout).toBeGreaterThan(0.5);
    expect(out.gazeOverride.mode).toBe('avoid');
    expect(engine.getEarDirective()).toBe('airplane');
  });
});
