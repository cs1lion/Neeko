import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type RoomAmbientState,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyAvatarQaMaterialMode,
  applyFaceReceiveShadow,
  createAvatarQaMaterialCache,
  disposeAvatarQaMaterialCache,
} from '../../scene/lookdev-qa-materials.js';
import { AvatarRuntime } from '../avatar-runtime.js';
import { computeCameraPoseForPreset } from '../camera-framing.js';
import {
  LightingComposer,
  createInitialComputedLighting,
  resolveBeijingTimePhase,
} from '../lighting-composer.js';
import {
  DEFAULT_LOOKDEV_QA_STATE,
  LOOKDEV_LIGHTING_MATRIX,
  PORTRAIT_BASE_FOV_DEG,
  TONE_MAPPING_EXPOSURE,
  clampAnimationTimeScale,
  computeFovCompensatedDistance,
  computeTurntableLightPosition,
  createDefaultLookDevQaState,
} from '../lookdev-qa.js';
import { createSeededRng } from '../math.js';
import { DEFAULT_LOOK_TUNING, DEFAULT_PLACEHOLDER_METRICS, type AvatarRuntimeInputs } from '../types.js';

function makeAmbientInputs(ambientState?: RoomAmbientState): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-11-22T12:00:00.000Z');
  return {
    command: emotionToAvatarHint(emotion),
    arousal: emotion.current.arousal,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    ambientState,
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
  };
}

describe('LookDev QA Engines & Lossless Material Inspection', () => {
  it('provides 3 distinct room lighting presets and applies them cleanly in LightingComposer', () => {
    const composer = new LightingComposer();
    const outStudio = createInitialComputedLighting();
    const outNight = createInitialComputedLighting();
    const baseRoom = {
      preset: 'cozy_warm' as const,
      colorHex: '#ffe8d8',
      intensity: 0.72,
      ambientColorHex: '#f3d9f0',
    };

    composer.step(0, baseRoom, DEFAULT_LOOK_TUNING, outStudio, undefined, 0, undefined, 'studio');
    composer.step(0, baseRoom, DEFAULT_LOOK_TUNING, outNight, undefined, 0, undefined, 'night_lamp');

    expect(Object.keys(LOOKDEV_LIGHTING_MATRIX)).toEqual(['studio', 'sunset_room', 'night_lamp']);
    expect(outStudio.keyIntensity).toBeGreaterThan(outNight.keyIntensity);
    expect(outNight.rimIntensity).toBeGreaterThan(outStudio.rimIntensity);
  });

  it('computes spherical turntable light positions symmetrically around the avatar', () => {
    const [fx, fy, fz] = computeTurntableLightPosition(0, 45, 3.0, 1.1);
    const [rx, ry, rz] = computeTurntableLightPosition(90, 45, 3.0, 1.1);
    const [bx, by, bz] = computeTurntableLightPosition(180, 45, 3.0, 1.1);

    expect(fx).toBeCloseTo(0, 4);
    expect(fz).toBeGreaterThan(2.0);
    expect(rx).toBeGreaterThan(2.0);
    expect(rz).toBeCloseTo(0, 4);
    expect(bx).toBeCloseTo(0, 4);
    expect(bz).toBeLessThan(-2.0);
    expect(fy).toBeCloseTo(ry, 4);
    expect(by).toBeCloseTo(ry, 4);
  });

  it('keeps portrait framing in telephoto range and compensates distance monotonically across FOV lenses', () => {
    const bustPose = {
      positionX: 0,
      positionY: 1.2,
      positionZ: 1.85,
      targetX: 0,
      targetY: 1.1,
      targetZ: 0,
      fov: PORTRAIT_BASE_FOV_DEG,
    };
    computeCameraPoseForPreset('bust', DEFAULT_PLACEHOLDER_METRICS, 0.46, bustPose);
    expect(PORTRAIT_BASE_FOV_DEG).toBeGreaterThanOrEqual(25);
    expect(PORTRAIT_BASE_FOV_DEG).toBeLessThanOrEqual(40);
    expect(bustPose.fov).toBeGreaterThanOrEqual(25);
    expect(bustPose.fov).toBeLessThanOrEqual(40);

    const baseFov = bustPose.fov;
    const dNarrow = computeFovCompensatedDistance(1.85, baseFov, 28);
    const dSame = computeFovCompensatedDistance(1.85, baseFov, baseFov);
    const dWide = computeFovCompensatedDistance(1.85, baseFov, 45);
    expect(dNarrow).toBeGreaterThan(dSame);
    expect(dSame).toBeCloseTo(1.85, 5);
    expect(dWide).toBeLessThan(dSame);
  });

  it('clamps slow-motion animation timeScale safely between 0.05x and 1.5x and defines valid exposures', () => {
    expect(clampAnimationTimeScale(0.1)).toBe(0.1);
    expect(clampAnimationTimeScale(-2)).toBe(0.05);
    expect(clampAnimationTimeScale(9)).toBe(1.5);
    expect(clampAnimationTimeScale(Number.NaN)).toBe(1);
    expect(TONE_MAPPING_EXPOSURE.AgX).toBeGreaterThan(0);
    expect(TONE_MAPPING_EXPOSURE.AgX).toBeLessThan(2);
    expect(createDefaultLookDevQaState()).toEqual(DEFAULT_LOOKDEV_QA_STATE);
  });

  it('swaps silhouette/unlit materials and face receiveShadow losslessly back to normal', () => {
    const group = new THREE.Group();
    const faceMat = new THREE.MeshStandardMaterial({ color: 0xffe4d8 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a2430 });
    const faceMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), [faceMat]);
    faceMesh.name = 'Face';
    faceMesh.receiveShadow = true;
    const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), bodyMat);
    bodyMesh.name = 'Body';
    group.add(faceMesh, bodyMesh);

    const cache = createAvatarQaMaterialCache(group);

    applyFaceReceiveShadow(cache, false);
    expect(faceMesh.receiveShadow).toBe(false);
    applyFaceReceiveShadow(cache, true);
    expect(faceMesh.receiveShadow).toBe(true);

    applyAvatarQaMaterialMode(cache, 'silhouette');
    expect((faceMesh.material as THREE.Material[])[0]).toBe(cache.silhouetteMat);
    expect(bodyMesh.material).toBe(cache.silhouetteMat);

    applyAvatarQaMaterialMode(cache, 'unlit');
    expect(bodyMesh.material).not.toBe(bodyMat);
    expect(bodyMesh.material).not.toBe(cache.silhouetteMat);

    applyAvatarQaMaterialMode(cache, 'normal');
    expect((faceMesh.material as THREE.Material[])[0]).toBe(faceMat);
    expect(bodyMesh.material).toBe(bodyMat);

    disposeAvatarQaMaterialCache(cache);
    faceMesh.geometry.dispose();
    bodyMesh.geometry.dispose();
    faceMat.dispose();
    bodyMat.dispose();
  });
});

describe('LightingComposer & Retro Monitor Environmental Storytelling', () => {
  it('pulses monitorColorRgb for ci_alert without pinning wantsHighFps to true', () => {
    const runtime = new AvatarRuntime({ rng: createSeededRng(10) });

    const idleInputs = makeAmbientInputs(createIdleAmbientState('2026-11-22T12:00:00.000Z'));
    for (let i = 0; i < 240; i++) {
      runtime.step(1 / 60, idleInputs);
    }
    expect(runtime.frame.wantsHighFps).toBe(false);

    const alertInputs = makeAmbientInputs({
      monitorMode: 'ci_alert',
      accentHex: '#ff4d6d',
      pulse: 'alert_blink',
      label: 'CI Failed',
      updatedAt: '2026-11-22T12:01:00.000Z',
    });

    const samples: number[] = [];
    for (let i = 0; i < 40; i++) {
      runtime.step(1 / 30, alertInputs);
      samples.push(runtime.frame.lighting.monitorColorRgb[0]);
    }

    const maxR = Math.max(...samples);
    const minR = Math.min(...samples);
    expect(maxR).toBeGreaterThan(0.7);
    expect(maxR - minR).toBeGreaterThan(0.05);
    expect(runtime.frame.wantsHighFps).toBe(false);
  });

  it('composes cyber-cream palette, non-black lavender shadows, Beijing time, weather & LookTuning overrides', () => {
    expect(resolveBeijingTimePhase(7)).toBe('morning');
    expect(resolveBeijingTimePhase(13)).toBe('day');
    expect(resolveBeijingTimePhase(18)).toBe('sunset');
    expect(resolveBeijingTimePhase(23)).toBe('night');

    const composer = new LightingComposer();
    const out = createInitialComputedLighting();
    const baseLighting = {
      preset: 'cozy_warm' as const,
      colorHex: '#fff5e8',
      intensity: 0.7,
      ambientColorHex: '#3a2e5c',
    };

    composer.step(
      0,
      baseLighting,
      DEFAULT_LOOK_TUNING,
      out,
      undefined,
      0,
      {
        beijingHour: 22,
        weatherCondition: 'rain',
        neonTheme: 'sakura_glow',
        beatPulse: 0.9,
        screenBounceRgb: [0.3, 0.7, 0.95],
      },
    );

    expect(out.shadowTintRgb[0]).toBeGreaterThan(0.15);
    expect(out.shadowTintRgb[2]).toBeGreaterThan(0.25);
    expect(out.bgBottomRgb[0] + out.bgBottomRgb[1] + out.bgBottomRgb[2]).toBeGreaterThan(0.22);
    expect(out.neonIntensity).toBeGreaterThan(1.0);
    expect(out.screenBounceRgb[2]).toBeGreaterThan(0.6);

    const baseBlue = out.keyColorRgb[2];
    const baseRim = out.rimIntensity;
    const baseKey = out.keyIntensity;

    const warmerOut = createInitialComputedLighting();
    composer.step(
      0,
      baseLighting,
      { warmthOffset: 0.8, brightnessMultiplier: 1.2, rimLightIntensity: 1.8, shadeSoftnessOffset: 0 },
      warmerOut,
    );
    expect(warmerOut.keyColorRgb[2]).toBeLessThan(baseBlue);
    expect(warmerOut.rimIntensity).toBeGreaterThan(baseRim);
    expect(warmerOut.keyIntensity).toBeGreaterThan(baseKey);
  });
});
