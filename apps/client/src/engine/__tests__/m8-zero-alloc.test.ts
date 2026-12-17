import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
} from '@neeko/protocol';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ActivityDirector, ActivityPriorityStack } from '../activity-director.js';
import { AvatarRuntime } from '../avatar-runtime.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../choreography-engine.js';
import { SegmentDurationTracker, type SegmentStepOutput } from '../duration-aligner.js';
import {
  computeTurntableLightPosition,
  computeTurntableLightPositionInto,
} from '../lookdev-qa.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING } from '../types.js';

describe('M8.1 useFrame zero-allocation contracts (P1-4, P1-5, P1-6)', () => {
  it('P1-4: SegmentDurationTracker.stepInto reuses caller scratch object across idle and active frames', () => {
    const tracker = new SegmentDurationTracker();
    const scratch: SegmentStepOutput = { timeScale: 1, holdActive: false, shouldRelease: false };

    const idleA = tracker.stepInto(0.016, scratch);
    const idleB = tracker.stepInto(0.016, scratch);
    expect(idleA).toBe(scratch);
    expect(idleB).toBe(scratch);
    expect(scratch.timeScale).toBe(1);
    expect(scratch.holdActive).toBe(false);
    expect(scratch.shouldRelease).toBe(false);

    tracker.startSegment({
      turnId: 1,
      segmentId: 0,
      clipDurationMs: 1200,
      estDurationMs: 1000,
      fitPolicy: 'fit_audio',
    });

    const activeA = tracker.stepInto(0.2, scratch);
    expect(activeA).toBe(scratch);
    expect(scratch.timeScale).toBeGreaterThan(1);

    const activeB = tracker.stepInto(1.0, scratch);
    expect(activeB).toBe(scratch);
    expect(scratch.shouldRelease).toBe(true);
  });

  it('P1-4: ChoreographyEngine advances precompiled combo expression steps cleanly', () => {
    const engine = new ChoreographyEngine();
    engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { combo: 'tsundere_retort' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    });

    const out = createInitialChoreographyFrameOutput();
    engine.step(0.05, 0.05, 'stand', 'work', out);
    engine.step(0.05, 0.1, 'stand', 'work', out);
    expect(out.hasExpressionOverride).toBe(true);
    expect(out.expressionOverrides.pout).toBe(1);
    expect(out.expressionOverrides.blush).toBe(0.9);
  });

  it('P1-5: ActivityPriorityStack & ActivityDirector reuse pre-allocated slots and scratch across frames', () => {
    const stack = new ActivityPriorityStack();
    const autoA = stack.getActive();
    stack.setLayer('autonomous_routine', 'wp_sofa_seat', 'sit_idle', 'projection', 24);
    const autoB = stack.getActive();
    expect(autoB).toBe(autoA);
    expect(autoB.waypointId).toBe('wp_sofa_seat');

    stack.setLayer('task_focus', 'wp_desk_seat', 'typing_desk', 'monitor');
    const taskA = stack.getActive();
    stack.setLayer('task_focus', 'wp_desk_seat', 'typing_desk', 'monitor');
    const taskB = stack.getActive();
    expect(taskB).toBe(taskA);

    const director = new ActivityDirector(createSeededRng(1));
    const out = {
      lifeMode: 'quiet_living' as const,
      layer: 'autonomous_routine' as const,
      activeZone: 'stage' as const,
      recommendedMotion: 'idle' as const,
      focusPointX: 0,
      focusPointY: 1.24,
      focusPointZ: 1.5,
      focusKind: 'camera' as const,
    };
    const inputs = {
      ambientState: createIdleAmbientState('2026-12-15T12:00:00.000Z'),
      weatherCondition: 'clear' as const,
      beijingHour: 14,
      stageActive: false,
      autonomousRoam: true,
      currentZone: 'stage' as const,
      isMoving: false,
      isSeated: false,
    };
    const t1 = director.step(1 / 60, inputs, out);
    const t2 = director.step(1 / 60, inputs, out);
    expect(t2).toBe(t1);
  });

  it('P1-5: AvatarRuntime.step runs 120 frames with camera awareness & activity director reusing frame references', () => {
    const runtime = new AvatarRuntime();
    const emotion = createInitialEmotionState('2026-12-15T12:00:00.000Z');
    const command = emotionToAvatarHint(emotion);
    const ambientState = createIdleAmbientState('2026-12-15T12:00:00.000Z');
    const frameRef = runtime.frame;
    const activityRef = runtime.frame.activity;

    for (let i = 0; i < 120; i += 1) {
      runtime.step(1 / 60, {
        command,
        arousal: 0.4,
        ambientState,
        lookTuning: { ...DEFAULT_LOOK_TUNING },
        mouseX: 0,
        mouseY: 0,
        mouseHoverActive: false,
        touchDragActive: false,
        touchX: 0,
        touchY: 0,
        manualViseme: null,
        micActive: false,
        micAmplitude: 0,
        micViseme: 'aa',
        simulatedSpeechActive: false,
        cameraMode: 'auto',
        cameraWorldPos: { x: 0, y: 1.3, z: 2.1 },
      });
    }

    expect(runtime.frame).toBe(frameRef);
    expect(runtime.frame.activity).toBe(activityRef);
  });

  it('P1-6: computeTurntableLightPositionInto writes exact coordinates into caller scratch', () => {
    const out = { x: 0, y: 0, z: 0 };
    const returned = computeTurntableLightPositionInto(out, 37, 28, 3.4, 1.1);
    const [ex, ey, ez] = computeTurntableLightPosition(37, 28, 3.4, 1.1);

    expect(returned).toBe(out);
    expect(out.x).toBeCloseTo(ex, 10);
    expect(out.y).toBeCloseTo(ey, 10);
    expect(out.z).toBeCloseTo(ez, 10);
  });

  it('P1-6: CyberCreamLoft.tsx never calls allocating computeTurntableLightPosition in useFrame', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const loftPath = path.resolve(here, '../../scene/CyberCreamLoft.tsx');
    const source = fs.readFileSync(loftPath, 'utf8');
    expect(source).not.toMatch(/\bcomputeTurntableLightPosition\s*\(/);
    expect(source).toMatch(/\bcomputeTurntableLightPositionInto\s*\(/);
  });
});
