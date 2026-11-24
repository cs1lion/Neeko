import { describe, expect, it } from 'vitest';
import { computeCameraPoseForPreset, computeDrawerViewOffsetY } from '../camera-framing.js';
import { createInitialComputedLighting, LightingComposer } from '../lighting-composer.js';
import { TAP_MAX_DISTANCE_PX, TAP_MAX_DURATION_MS, TouchGestureTracker } from '../touch-gesture.js';
import { DEFAULT_LOOK_TUNING } from '../types.js';

const RECT = { left: 0, top: 0, width: 400, height: 800 };

describe('TouchGestureTracker', () => {
  it('classifies short low-displacement touches as tap without ever entering drag mode', () => {
    const tracker = new TouchGestureTracker();
    tracker.onPointerDown({ pointerId: 1, clientX: 200, clientY: 300, timeMs: 100 });

    // Micro jitter <= 8px within 260ms must NOT start drag (prevents eye twitch on poke)
    const moved = tracker.onPointerMove(
      { pointerId: 1, clientX: 200 + TAP_MAX_DISTANCE_PX - 1, clientY: 300, timeMs: 150 },
      RECT,
    );
    expect(moved).toBe(false);
    expect(tracker.isDragging()).toBe(false);

    const outcome = tracker.onPointerUp({
      pointerId: 1,
      clientX: 205,
      clientY: 302,
      timeMs: 100 + TAP_MAX_DURATION_MS - 10,
    });
    expect(outcome).toEqual({ kind: 'tap', clientX: 205, clientY: 302 });
  });

  it('switches cleanly to drag mode beyond displacement threshold and maps gaze to [-1, 1]', () => {
    const tracker = new TouchGestureTracker();
    tracker.onPointerDown({ pointerId: 2, clientX: 200, clientY: 400, timeMs: 0 });

    const moved = tracker.onPointerMove(
      { pointerId: 2, clientX: 400, clientY: 0, timeMs: 50 },
      RECT,
    );
    expect(moved).toBe(true);
    expect(tracker.isDragging()).toBe(true);
    expect(tracker.gazeX).toBeCloseTo(1, 5);
    expect(tracker.gazeY).toBeCloseTo(1, 5);

    const outcome = tracker.onPointerUp({ pointerId: 2, clientX: 400, clientY: 0, timeMs: 100 });
    expect(outcome).toEqual({ kind: 'drag_end' });
  });
});

describe('Camera framing & Bottom Sheet view offset', () => {
  it('scales camera framing proportionally to model height and assigns telephoto portrait FOV (28-34 deg) vs wide FOV (44-48 deg)', () => {
    const shortPose = { positionX: 0, positionY: 0, positionZ: 0, targetX: 0, targetY: 0, targetZ: 0, fov: 32 };
    const tallPose = { positionX: 0, positionY: 0, positionZ: 0, targetX: 0, targetY: 0, targetZ: 0, fov: 32 };
    const roomPose = { positionX: 0, positionY: 0, positionZ: 0, targetX: 0, targetY: 0, targetZ: 0, fov: 32 };

    computeCameraPoseForPreset('bust', { height: 1.2, headY: 1.0, chestY: 0.72 }, 0.5, shortPose);
    computeCameraPoseForPreset('bust', { height: 1.8, headY: 1.56, chestY: 1.15 }, 0.5, tallPose);
    computeCameraPoseForPreset('room', { height: 1.55, headY: 1.32, chestY: 0.96 }, 0.5, roomPose);

    expect(tallPose.targetY).toBeGreaterThan(shortPose.targetY);
    expect(tallPose.positionZ).toBeGreaterThan(shortPose.positionZ);
    expect(tallPose.fov).toBeGreaterThanOrEqual(28);
    expect(tallPose.fov).toBeLessThanOrEqual(34);
    expect(roomPose.fov).toBeGreaterThanOrEqual(44);
    expect(roomPose.fov).toBeLessThanOrEqual(48);
  });

  it('produces positive offsetY when Bottom Sheet opens to lift Neeko into the upper half', () => {
    expect(computeDrawerViewOffsetY(844, 0, 'bust')).toBe(0);
    const openOffset = computeDrawerViewOffsetY(844, 1, 'bust');
    expect(openOffset).toBeGreaterThan(100);
    expect(openOffset).toBeLessThan(180);
  });
});

describe('LightingComposer', () => {
  it('composes warmth offset and rim light multiplier non-destructively on top of protocol roomLighting', () => {
    const composer = new LightingComposer();
    const out = createInitialComputedLighting();
    const roomLighting = {
      preset: 'late_night_desk' as const,
      colorHex: '#ffbe76',
      intensity: 0.5,
      ambientColorHex: '#1e2746',
    };

    composer.step(0, roomLighting, DEFAULT_LOOK_TUNING, out);
    const baseBlue = out.keyColorRgb[2];
    const baseRim = out.rimIntensity;

    const warmerComposer = new LightingComposer();
    const warmerOut = createInitialComputedLighting();
    warmerComposer.step(
      0,
      roomLighting,
      { warmthOffset: 0.8, brightnessMultiplier: 1.2, rimLightIntensity: 1.8, shadeSoftnessOffset: 0 },
      warmerOut,
    );

    expect(warmerOut.keyColorRgb[2]).toBeLessThan(baseBlue);
    expect(warmerOut.rimIntensity).toBeGreaterThan(baseRim);
    expect(warmerOut.keyIntensity).toBeGreaterThan(out.keyIntensity);
  });
});
