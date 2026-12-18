import * as THREE from 'three';
import { MToonMaterial } from '@pixiv/three-vrm';
import { snapshotMToonMaterials } from '@neeko/rendering-core';
import { describe, expect, it } from 'vitest';
import { createDefaultLookDevQaState, type LookDevQaState } from '../../engine/lookdev-qa.js';
import { applyRoomLight, bindRoomSheen, createRoomLightState, stepRoomLight } from '../room-light.js';

describe('room lighting', () => {
  it('applies the G7 bodice only to upper cloth and restores its program on swap', () => {
    const top = new MToonMaterial({ name: 'Neeko_Cloth_Dark_Upper' });
    const skirt = new MToonMaterial({ name: 'Neeko_Cloth_Dark_Lower' });
    const v3 = new MToonMaterial({ name: 'Neeko_V3_Cloth_Bodice' });
    const waist = new MToonMaterial({ name: 'Neeko_Jacket_Upper' });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [top, skirt, v3, waist]);
    const initial = mesh.material.map(m => m.customProgramCacheKey());
    const undo = bindRoomSheen(snapshotMToonMaterials(mesh), createRoomLightState(), true);
    expect(top.customProgramCacheKey()).toContain(':g7-bodice');
    expect(skirt.customProgramCacheKey()).toBe(initial[1]);
    expect(v3.customProgramCacheKey()).toBe(initial[2]);
    const shader = {
      vertexShader: top.vertexShader, fragmentShader: top.fragmentShader, uniforms: {},
    } as THREE.WebGLProgramParametersWithUniforms;
    top.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.fragmentShader).toContain('col = mix(col,satin,garment)');
    expect(shader.uniforms.uRoomFlow).toBeUndefined();
    expect(shader.fragmentShader).not.toContain('float piping');
    expect(waist.customProgramCacheKey()).toContain(':g7-midriff');
    shader.fragmentShader = waist.fragmentShader;
    shader.vertexShader = waist.vertexShader;
    waist.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.fragmentShader).toContain('col = mix(col,skin,waist)');
    undo();
    expect(top.customProgramCacheKey()).toBe(initial[0]);
    expect(waist.customProgramCacheKey()).toBe(initial[3]);
    mesh.geometry.dispose();
    for (const mat of mesh.material) mat.dispose();
  });

  it('leaves G7-named cloth untouched on a non-G7 model layout', () => {
    const top = new MToonMaterial({ name: 'Neeko_Cloth_Dark_Upper' });
    const waist = new MToonMaterial({ name: 'Neeko_Jacket_Upper' });
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [top, waist]);
    const initial = mesh.material.map(m => m.customProgramCacheKey());
    const initialCompile = top.onBeforeCompile;
    const undo = bindRoomSheen(snapshotMToonMaterials(mesh), createRoomLightState(), false);
    expect(top.customProgramCacheKey()).toBe(initial[0]);
    expect(waist.customProgramCacheKey()).toBe(initial[1]);
    expect(top.onBeforeCompile).toBe(initialCompile);
    undo();
    mesh.geometry.dispose();
    for (const mat of mesh.material) mat.dispose();
  });

  it.each(['Neeko_V3_Hair', 'Neeko_Hair_00_HAIR', 'Neeko_Hair_Bangs'])(
    'injects %s after emission, outside the debug branch, and restores on unmount',
    (name) => {
      const s = createRoomLightState();
      const mat = new MToonMaterial({ name });
      const original = mat.onBeforeCompile;
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
      const undo = bindRoomSheen(snapshotMToonMaterials(mesh), s, false);
      const shader = {
        vertexShader: mat.vertexShader, fragmentShader: mat.fragmentShader, uniforms: {},
      } as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      expect(shader.uniforms.uRoomFlow).toBe(s.flow);
      const frag = shader.fragmentShader;
      expect(frag.indexOf('float hairShade')).toBeGreaterThan(frag.indexOf('col += totalEmissiveRadiance'));
      expect(frag.indexOf('float hairShade')).toBeLessThan(frag.lastIndexOf('gl_FragColor ='));
      undo();
      expect(mat.onBeforeCompile).toBe(original);
      mesh.geometry.dispose();
      mat.dispose();
    },
  );

  it('crossfades without energy spikes and leaves the QA turntable untouched', () => {
    const s = createRoomLightState();
    const qa: LookDevQaState = createDefaultLookDevQaState();
    for (const look of ['cream', 'neon', 'sunset'] as const) {
      qa.roomLook = look;
      for (let i = 0; i < 80; i++) {
        stepRoomLight(s, qa, 1 / 60, 0);
        expect(s.strength).toBeLessThanOrEqual(1.000001);
      }
      expect(s[look]).toBeGreaterThan(.999);
    }
    expect(qa.turntableAzimuthDeg).toBe(36);
    expect(THREE.MathUtils.radToDeg(Math.atan2(s.key.x, s.key.z))).toBeCloseTo(-32, 1);
    qa.lightingPreset = 'studio';
    stepRoomLight(s, qa, .05, 1);
    expect(s.strength).toBe(0);
    expect(s.pulse).toBe(0);
  });

  it('clamps long frames and lets each ear flare decay fully', () => {
    const s = createRoomLightState();
    const qa = createDefaultLookDevQaState();
    for (const side of [-1, 1]) {
      s.touchAge = 0;
      s.touchSide = side;
      stepRoomLight(s, qa, 2, 0);
      expect(s.touchAge).toBe(.05);
      for (let i = 1; i < 8; i++) stepRoomLight(s, qa, .05, 0);
      expect(s.flow.value.w).toBe(side);
      expect(s.pulse).toBeGreaterThan(.9);
      for (let i = 0; i < 18; i++) stepRoomLight(s, qa, .05, 0);
      expect(s.pulse).toBe(0);
    }
  });

  it('keeps fill on the face and rim behind throughout a turn', () => {
    const s = createRoomLightState();
    const qa: LookDevQaState = createDefaultLookDevQaState();
    for (const look of ['cream', 'neon', 'sunset'] as const) {
      qa.roomLook = look;
      for (let i = 0; i < 60; i++) stepRoomLight(s, qa, .05, 0);
      for (let i = 0; i < 36; i++) {
        const yaw = i * Math.PI / 18;
        const facing = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
        const fill = new THREE.DirectionalLight();
        const rim = new THREE.DirectionalLight();
        applyRoomLight(s, yaw, new THREE.DirectionalLight(), fill, rim, new THREE.HemisphereLight());
        expect(fill.position.dot(facing)).toBeGreaterThan(0);
        expect(rim.position.dot(facing)).toBeLessThan(0);
      }
    }
  });
});
