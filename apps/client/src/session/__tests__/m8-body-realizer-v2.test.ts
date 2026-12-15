import {
  clampSomaticBiasProfile,
  createInitialEmotionState,
  emotionToAvatarHint,
  guardPerformanceCue,
  type PerformanceCue,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import { createSceneBridge } from '../../scene/scene-bridge.js';
import type { BodyRealizer } from '../body-realizer.js';
import {
  createBodyRealizerSessionPort,
  createSceneBridgeSessionPort,
} from '../scene-bridge-port.js';
import { CompositeBodyRealizer, VrmBodyRealizer } from '../vrm-body-realizer.js';
import {
  Live2DBodyRealizer,
  type ExpressionId,
  type GestureId,
  type LipSyncSample,
  type Live2DBodyTarget,
  type RigParameters,
} from '@neeko/live2d';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultTurnInterruptBus } from '../../audio/turn-interrupt-bus.js';

class FakeLive2DTarget implements Live2DBodyTarget {
  public readonly expressions: ExpressionId[] = [];
  public readonly gestures: GestureId[] = [];
  public readonly params = new Map<string, unknown>();
  public readonly lipSamples: LipSyncSample[] = [];
  public readonly gusts: Array<{ ix?: number; iy?: number }> = [];
  public readonly biases: SomaticBiasProfile[] = [];
  public lipStopped = false;
  public interruptCount = 0;

  public setExpression(expr: ExpressionId): void {
    this.expressions.push(expr);
  }

  public triggerGesture(gesture: GestureId): void {
    this.gestures.push(gesture);
  }

  public setParamOverride<K extends keyof RigParameters>(
    key: K,
    value: RigParameters[K] | undefined,
  ): void {
    this.params.set(key, value);
  }

  public pushLipSync(sample: LipSyncSample): void {
    this.lipSamples.push(sample);
  }

  public interruptTurn(): number {
    this.interruptCount += 1;
    return this.interruptCount;
  }

  public triggerGust(ix?: number, iy?: number): void {
    this.gusts.push({ ix, iy });
  }

  public setSomaticBias(bias: SomaticBiasProfile): void {
    this.biases.push(bias);
  }

  public readonly lipSync = {
    stop: () => {
      this.lipStopped = true;
    },
  };
}

const BODY: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

afterEach(() => {
  vi.useRealTimers();
});

describe('M8.4 @neeko/live2d isolation, BodyRealizer v2 & CompositeBodyRealizer', () => {
  it('fans out full BodyRealizer v2 lifecycle across VrmBodyRealizer + Live2DBodyRealizer', () => {
    const guarded = guardPerformanceCue(
      {
        mood: 'happy',
        gaze: 'avoid',
        gesture: 'wave',
        foleyCategory: 'emotion_giggle',
        fitPolicy: 'auto',
        anticipationMs: 100,
      },
      { source: 'im_stage_b' },
    );
    expect(guarded.cue).not.toBeNull();

    const emotion = createInitialEmotionState('2026-12-15T14:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);
    const live2dTarget = new FakeLive2DTarget();
    const foleyEvents: Array<{ body: 'vrm' | 'live2d'; category: string }> = [];

    const vrmRealizer = new VrmBodyRealizer({
      bridge,
      getBodyState: () => BODY,
      onFoley: (category) => foleyEvents.push({ body: 'vrm', category }),
    });
    const live2dRealizer = new Live2DBodyRealizer({
      target: live2dTarget,
      onFoley: (category) => foleyEvents.push({ body: 'live2d', category }),
    });

    const composite: BodyRealizer = new CompositeBodyRealizer([vrmRealizer, live2dRealizer]);
    expect(composite.kind).toBe('composite');
    expect(vrmRealizer.kind).toBe('vrm3d');
    expect(live2dRealizer.kind).toBe('live2d');

    const outcome = composite.applyPerformanceCue(guarded.cue as PerformanceCue, {
      turnId: 7,
      source: 'llm',
      bodyState: BODY,
    });
    expect(outcome.accepted).toBe(true);
    expect(live2dTarget.expressions).toEqual(['happy']);
    expect(live2dTarget.gestures).toEqual(['tailSwish']);
    expect(live2dTarget.params.get('angleX')).toBe(-18);
    expect(live2dTarget.params.get('eyeBallX')).toBe(-0.65);
    expect(foleyEvents).toEqual([
      { body: 'vrm', category: 'emotion_giggle' },
      { body: 'live2d', category: 'emotion_giggle' },
    ]);

    const rawBias: SomaticBiasProfile = {
      gazeDwellBias: 99,
      closenessBias: -5,
      blushSensitivity: 2,
      smileBaseline: -2,
      gestureTempoBias: 5,
      voiceSoftnessBias: -5,
    };
    composite.applySomaticBias(rawBias);
    expect(bridge.inputs.somaticBias).toEqual(clampSomaticBiasProfile(rawBias));
    expect(live2dRealizer.getSomaticBias()).toEqual(clampSomaticBiasProfile(rawBias));
    expect(live2dTarget.biases.at(-1)).toEqual(clampSomaticBiasProfile(rawBias));

    composite.triggerPokeReaction('head');
    expect(live2dTarget.expressions.at(-1)).toBe('shy');
    expect(live2dTarget.gusts).toHaveLength(1);

    composite.applyLipSync({
      active: true,
      amplitude: 0.72,
      viseme: 'aa',
      weights: { aa: 0.8, ee: 0.1, ih: 0.1, ou: 0, oh: 0 },
    });
    expect(bridge.inputs.micActive).toBe(true);
    expect(live2dTarget.lipSamples.at(-1)?.speaking).toBe(true);

    composite.resetTurn?.();
    expect(bridge.inputs.micActive).toBe(false);
    expect(live2dTarget.params.get('angleX')).toBeUndefined();
    expect(live2dTarget.lipStopped).toBe(true);
    composite.dispose?.();
  });

  it('queues segment cues on Live2DChoreographyAdapter, releases gaze after TTL, and clears on TurnInterruptBus barge-in', () => {
    vi.useFakeTimers();
    const target = new FakeLive2DTarget();
    const bus = new DefaultTurnInterruptBus(3);
    const live2d = new Live2DBodyRealizer({ target, gazeTtlMs: 400 });
    const detach = live2d.attachTurnBus(bus);

    // Stale turn rejected immediately
    const stale = live2d.applyPerformanceCue(
      { source: 'voice_seg', turnId: 1, segmentId: 0, mood: 'happy' },
      { turnId: 1, segmentId: 0, source: 'llm' },
    );
    expect(stale.accepted).toBe(false);
    expect(stale.reason).toBe('stale_turn');
    expect(target.expressions).toEqual([]);

    // Current turn segment cue queued until onSegmentStart
    const queued = live2d.applyPerformanceCue(
      { source: 'voice_seg', turnId: 3, segmentId: 0, mood: 'pout', gaze: 'avoid', motion: 'wave' },
      { turnId: 3, segmentId: 0, source: 'llm' },
    );
    expect(queued.accepted).toBe(true);
    expect(live2d.getAdapter().getPendingQueueLength()).toBe(1);
    expect(target.expressions).toEqual([]);

    const ant = live2d.applySegmentAnticipation(3, 0, 100);
    expect(ant).toEqual({ accepted: true, foleyCue: 'breath_inhale' });

    const started = live2d.onSegmentStart(3, 0, { estDurationMs: 900 });
    expect(started?.accepted).toBe(true);
    expect(live2d.getAdapter().getPendingQueueLength()).toBe(0);
    expect(target.expressions).toEqual(['shy']);
    expect(target.params.get('angleX')).toBe(-18);

    // Gaze TTL releases automatically after 400ms (never gets stuck)
    vi.advanceTimersByTime(450);
    expect(target.params.get('angleX')).toBeUndefined();
    expect(target.params.get('eyeBallX')).toBeUndefined();

    // Queue another segment and barge-in via TurnInterruptBus
    live2d.applyPerformanceCue(
      { source: 'voice_seg', turnId: 3, segmentId: 1, mood: 'happy', gaze: 'wander' },
      { turnId: 3, segmentId: 1, source: 'llm' },
    );
    expect(live2d.getAdapter().getPendingQueueLength()).toBe(1);
    bus.abortCurrentTurn('barge_in');
    expect(live2d.getAdapter().getPendingQueueLength()).toBe(0);
    expect(target.interruptCount).toBeGreaterThanOrEqual(1);
    expect(target.lipStopped).toBe(true);

    detach();
    live2d.dispose();
    bus.dispose();
  });

  it('isolates exceptions inside CompositeBodyRealizer so sibling bodies keep working', () => {
    const target = new FakeLive2DTarget();
    const live2d = new Live2DBodyRealizer({ target });
    const errors: Array<{ method: string; kind: string }> = [];
    const brokenBody: BodyRealizer = {
      kind: 'vrm3d',
      getBodyState: () => {
        throw new Error('broken state');
      },
      attachTurnBus: () => {
        throw new Error('broken bus');
      },
      applyPerformanceCue: () => {
        throw new Error('broken cue');
      },
      applySegmentAnticipation: () => {
        throw new Error('broken anticipation');
      },
      onSegmentStart: () => {
        throw new Error('broken start');
      },
      onSegmentTimingUpdate: () => {
        throw new Error('broken timing');
      },
      onSegmentEnd: () => {
        throw new Error('broken end');
      },
      setWaitingForTts: () => {
        throw new Error('broken wait');
      },
      applySomaticPriming: () => {
        throw new Error('broken priming');
      },
      applySomaticBias: () => {
        throw new Error('broken bias');
      },
      triggerPokeReaction: () => {
        throw new Error('broken poke');
      },
      applyLipSync: () => {
        throw new Error('broken lip');
      },
      triggerMomentLipSyncBurst: () => {
        throw new Error('broken burst');
      },
      clearMomentLipSyncBurst: () => {
        throw new Error('broken clear');
      },
      resetTurn: () => {
        throw new Error('broken reset');
      },
    };

    const composite = new CompositeBodyRealizer([brokenBody, live2d], {
      onError: (_err, realizer, method) => errors.push({ method, kind: realizer.kind }),
    });

    expect(composite.getBodyState()).toEqual(live2d.getBodyState());
    const outcome = composite.applyPerformanceCue({
      source: 'im_stage_b',
      mood: 'happy',
      gesture: 'nod',
    });
    expect(outcome.accepted).toBe(true);
    expect(target.expressions).toEqual(['happy']);
    expect(target.gestures).toEqual(['nod']);
    expect(errors.map((e) => e.method)).toEqual(['getBodyState', 'applyPerformanceCue']);
    composite.dispose();
  });

  it('delegates SessionScenePort voice & IM flows through BodyRealizer v2 and supports hot-swap', () => {
    const emotion = createInitialEmotionState('2026-12-15T14:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);
    const port = createSceneBridgeSessionPort(bridge);
    const bus = new DefaultTurnInterruptBus(1);
    const detach = port.attachTurnBus(bus);

    expect(port.getBodyRealizer?.().kind).toBe('vrm3d');

    const voiceOutcome = port.applyVoiceDirective({
      turnId: 1,
      segmentId: 0,
      source: 'llm',
      priority: 2,
      directive: { mood: 'happy', motion: 'wave', fitPolicy: 'auto' },
      bodyState: BODY,
    });
    expect(voiceOutcome.accepted).toBe(true);

    const ant = port.applySegmentAnticipation(1, 0, 100);
    expect(ant).not.toBeNull();
    const startOutcome = port.onSegmentStart(1, 0, { estDurationMs: 1200, actualDurationMs: null });
    expect(startOutcome?.accepted).toBe(true);

    const bias: SomaticBiasProfile = {
      gazeDwellBias: 0.25,
      closenessBias: -0.1,
      blushSensitivity: 0.4,
      smileBaseline: 0.2,
      gestureTempoBias: 0.1,
      voiceSoftnessBias: 0.15,
    };
    port.applySomaticBias?.(bias);
    expect(bridge.inputs.somaticBias).toEqual(clampSomaticBiasProfile(bias));

    // Hot-swap to Live2DBodyRealizer without detaching session bus
    const target = new FakeLive2DTarget();
    const live2d = new Live2DBodyRealizer({ target });
    port.setBodyRealizer?.(live2d);
    expect(port.getBodyRealizer?.().kind).toBe('live2d');
    expect(live2d.getSomaticBias()).toEqual(clampSomaticBiasProfile(bias));

    const priming: PreVerbalSomaticPriming = {
      openingPostureHint: 'warm_lean',
      openingExpressionHint: 'happy',
      emotionalResidue: 'warm',
      topOpenLoop: null,
      generatedAt: '2026-12-15T14:05:00.000Z',
    };
    port.applySomaticPriming(priming);
    expect(target.expressions).toContain('happy');

    // Hot-swapped body receives TurnInterruptBus barge-in
    bus.abortCurrentTurn('barge_in');
    expect(target.interruptCount).toBeGreaterThanOrEqual(1);

    // Direct createBodyRealizerSessionPort works with Live2D standalone
    const standalonePort = createBodyRealizerSessionPort(live2d);
    expect(standalonePort.getBodyState().outfit).toBe('work');

    detach();
    live2d.dispose();
    bus.dispose();
  });
});
