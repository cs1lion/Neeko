import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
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
import { computeCameraPoseForPreset } from '../camera-framing.js';
import { LightingComposer, createInitialComputedLighting } from '../lighting-composer.js';
import { DEFAULT_LOOK_TUNING, DEFAULT_PLACEHOLDER_METRICS } from '../types.js';
import {
  applyAvatarQaMaterialMode,
  applyFaceReceiveShadow,
  createAvatarQaMaterialCache,
  disposeAvatarQaMaterialCache,
} from '../../scene/lookdev-qa-materials.js';

describe('LookDev QA engines and lossless material inspection', () => {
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

  it('keeps portrait base FOV at 34deg while compensating distance across 28/34/45deg lenses', () => {
    const bustPose = {
      positionX: 0,
      positionY: 1.2,
      positionZ: 1.85,
      targetX: 0,
      targetY: 1.1,
      targetZ: 0,
      fov: 34,
    };
    computeCameraPoseForPreset('bust', DEFAULT_PLACEHOLDER_METRICS, 0.46, bustPose);
    expect(PORTRAIT_BASE_FOV_DEG).toBe(34);
    expect(bustPose.fov).toBe(34);

    const d28 = computeFovCompensatedDistance(1.85, 34, 28);
    const d34 = computeFovCompensatedDistance(1.85, 34, 34);
    const d45 = computeFovCompensatedDistance(1.85, 34, 45);
    expect(d28).toBeGreaterThan(d34);
    expect(d34).toBeCloseTo(1.85, 5);
    expect(d45).toBeLessThan(d34);
  });

  it('clamps slow-motion animation timeScale safely between 0.05x and 1.5x', () => {
    expect(clampAnimationTimeScale(0.1)).toBe(0.1);
    expect(clampAnimationTimeScale(-2)).toBe(0.05);
    expect(clampAnimationTimeScale(9)).toBe(1.5);
    expect(clampAnimationTimeScale(Number.NaN)).toBe(1);
    expect(TONE_MAPPING_EXPOSURE.AgX).toBe(1.02);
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
