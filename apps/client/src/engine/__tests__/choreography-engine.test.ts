import { createInitialEmotionState, emotionToAvatarHint, type VoiceBodyState } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  AvatarRuntime,
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
  createSeededRng,
  DEFAULT_LOOK_TUNING,
} from '../index.js';

describe('Phase 2 — ChoreographyEngine Priority Arbitration, Silent Thinking & Barge-In Blend', () => {
  it('allows priority 2 (llm) to take over priority 1 (filler) smoothly and drops stale turns / lower priorities', () => {
    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 1 };

    // Filler directive (priority 1)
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

    // LLM directive (priority 2) for the SAME turn takes over cleanly
    const r2 = engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { combo: 'tsundere_retort' },
      bodyState: standWork,
    });
    expect(r2.accepted).toBe(true);
    expect(engine.getActivePriority()).toBe(2);

    // Step through 160ms so combo timeline reaches pout+blush+hands_on_hips+vfx_anger
    for (let i = 0; i < 10; i += 1) {
      engine.step(0.016, 1.0 + i * 0.016, 'stand', 'work', out);
    }
    expect(out.motionSlot).toBe('hands_on_hips');
    expect(out.headVfx).toBe('vfx_anger');
    expect(out.expressionOverrides.pout).toBeCloseTo(1.0, 2);
    expect(out.expressionOverrides.blush).toBeCloseTo(0.9, 2);

    // Lower-priority filler directive arriving late for turnId=2 MUST be dropped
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

    // Stale turnId=1 directive MUST be dropped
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

    // off_duty_ritual flips outfitPreset to off_duty
    engine.applyDirective({
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { combo: 'off_duty_ritual' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 3 },
    });
    engine.step(0.2, 0.3, 'stand', 'work', out);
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

    // First frame after barge-in: VFX/motion targets clear immediately, while pout damps smoothly (no discontinuous pop to 0)
    runtime.step(1 / 60, baseInputs);
    expect(runtime.frame.choreography.headVfx).toBeNull();
    expect(runtime.frame.choreography.motionSlot).toBeNull();
    expect(runtime.frame.expressions.pout).toBeGreaterThan(0.5);
    expect(runtime.frame.expressions.pout).toBeLessThan(poutBeforeBargeIn);

    // After ~1s, pout settles smoothly back to 0
    for (let i = 0; i < 60; i += 1) {
      runtime.step(1 / 60, baseInputs);
    }
    expect(runtime.frame.expressions.pout).toBeLessThan(0.05);
  });
});
