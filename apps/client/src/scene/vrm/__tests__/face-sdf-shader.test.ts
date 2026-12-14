import { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FACE_SDF_SSS_INNER_HEX,
  DEFAULT_FACE_SDF_SSS_OUTER_HEX,
  createProceduralFaceSdfTexture,
  injectFaceSdfGlsl,
  isDefaultFaceSkinMaterial,
  patchMToonFaceSdfShader,
  patchVrmFaceMaterialsWithSdf,
  setFaceSdfTexture,
  syncFaceSdfFromHeadObject,
} from '../face-sdf-shader.js';

describe('face-sdf-shader', () => {
  it('injects Face SDF mirrored sampling and 2D SSS color ramp into real MToonMaterial GLSL', () => {
    const baseTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const mat = new MToonMaterial({ name: 'N00_000_00_Face_00_SKIN', map: baseTex });
    const handle = patchMToonFaceSdfShader(mat, { sdfTexture: null });
    expect(handle).not.toBeNull();
    expect(handle!.uniforms.uHasFaceSdfMap.value).toBe(0);

    const shaderParams = {
      vertexShader: mat.vertexShader,
      fragmentShader: mat.fragmentShader,
      uniforms: THREE.UniformsUtils.clone(mat.uniforms),
      defines: {},
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    mat.onBeforeCompile(shaderParams, {} as THREE.WebGLRenderer);

    expect(shaderParams.vertexShader).toContain('varying vec2 vFaceSdfUv;');
    expect(shaderParams.vertexShader).toContain('#define MTOON_USE_UV true');
    expect(shaderParams.vertexShader).toContain('#define THREE_VRM_THREE_REVISION');
    expect(shaderParams.fragmentShader).toContain('uniform sampler2D uFaceSdfMap;');
    expect(shaderParams.fragmentShader).toContain('uHeadForward');
    expect(shaderParams.fragmentShader).toContain('uHeadRight');
    expect(shaderParams.fragmentShader).toContain('1.0 - vFaceSdfUv.x');
    expect(shaderParams.fragmentShader).toContain('uSdfSssOuterColor');
    expect(shaderParams.fragmentShader).toContain('uSdfSssInnerColor');
    expect(shaderParams.fragmentShader).toContain('#ifndef OUTLINE');
    expect(shaderParams.fragmentShader).toContain('if ( uHasFaceSdfMap > 0.5 )');

    // Default SSS colors match warm amber outer / rosy inner penumbra
    expect(handle!.uniforms.uSdfSssOuterColor.value.getHexString()).toBe(
      DEFAULT_FACE_SDF_SSS_OUTER_HEX.slice(1).toLowerCase(),
    );
    expect(handle!.uniforms.uSdfSssInnerColor.value.getHexString()).toBe(
      DEFAULT_FACE_SDF_SSS_INNER_HEX.slice(1).toLowerCase(),
    );

    // Cache key distinguishes SDF-patched programs
    expect(mat.customProgramCacheKey()).toContain('neekoFaceSdf:v1');
  });

  it('toggles uHasFaceSdfMap cleanly when binding or clearing an SDF texture', () => {
    const mat = new MToonMaterial({ name: 'Face_00_SKIN' });
    const handle = patchMToonFaceSdfShader(mat)!;
    expect(handle.uniforms.uHasFaceSdfMap.value).toBe(0);

    const tex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    setFaceSdfTexture(handle, tex);
    expect(handle.uniforms.uFaceSdfMap.value).toBe(tex);
    expect(handle.uniforms.uHasFaceSdfMap.value).toBe(1);

    setFaceSdfTexture(handle, null);
    expect(handle.uniforms.uFaceSdfMap.value).toBeNull();
    expect(handle.uniforms.uHasFaceSdfMap.value).toBe(0);
    tex.dispose();
  });

  it('skips outline materials and gracefully handles incompatible shader strings', () => {
    const outlineMat = new MToonMaterial({ name: 'Face_Outline', isOutline: true });
    expect(patchMToonFaceSdfShader(outlineMat)).toBeNull();

    const raw = injectFaceSdfGlsl('void main() {}', 'void main() {}');
    expect(raw.injected).toBe(false);
    expect(raw.vertexShader).toBe('void main() {}');
  });

  it('syncs HeadForward / HeadRight from rotated head object and patches scene face materials once', () => {
    const head = new THREE.Object3D();
    head.rotation.y = Math.PI / 2;
    head.updateMatrixWorld(true);

    const faceMat = new MToonMaterial({ name: 'N00_000_00_Face_00_SKIN' });
    const hairMat = new MToonMaterial({ name: 'N00_000_Hair_00_HAIR' });
    const outlineMat = new MToonMaterial({ name: 'N00_000_00_Face_00_SKIN_Outline', isOutline: true });

    const group = new THREE.Group();
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(), [faceMat, outlineMat]);
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(), faceMat);
    const m3 = new THREE.Mesh(new THREE.BoxGeometry(), hairMat);
    group.add(m1, m2, m3);

    const handles = patchVrmFaceMaterialsWithSdf(group);
    expect(handles).toHaveLength(1);

    const lightDir = new THREE.Vector3(0, 1, 1);
    syncFaceSdfFromHeadObject(handles[0]!, head, lightDir);
    expect(handles[0]!.uniforms.uHeadForward.value.x).toBeCloseTo(1, 4);
    expect(handles[0]!.uniforms.uHeadForward.value.z).toBeCloseTo(0, 4);
    expect(handles[0]!.uniforms.uHeadRight.value.z).toBeCloseTo(-1, 4);
    expect(handles[0]!.uniforms.uSdfLightDir.value.length()).toBeCloseTo(1, 5);
  });

  it('gates SDF/SSS to the primary key light direction and provides a linear procedural fallback texture', () => {
    const mat = new MToonMaterial({ name: 'Neeko_Face' });
    const handle = patchMToonFaceSdfShader(mat)!;
    const shaderParams = {
      vertexShader: mat.vertexShader,
      fragmentShader: mat.fragmentShader,
      uniforms: THREE.UniformsUtils.clone(mat.uniforms),
      defines: {},
    } as unknown as THREE.WebGLProgramParametersWithUniforms;
    mat.onBeforeCompile(shaderParams, {} as THREE.WebGLRenderer);

    expect(shaderParams.fragmentShader).toContain('directLight.direction');
    expect(shaderParams.fragmentShader).toContain('keyMatch');
    expect(shaderParams.fragmentShader).toContain('elevFade');

    const tex = createProceduralFaceSdfTexture(64);
    expect(tex.colorSpace).toBe(THREE.NoColorSpace);
    expect(tex.image.width).toBe(64);
    expect(tex.image.height).toBe(64);
    const data = tex.image.data as Uint8Array;
    const midRow = 32 * 64 * 4;
    const leftVal = data[midRow + 4 * 4]!;
    const rightVal = data[midRow + 60 * 4]!;
    expect(rightVal).toBeGreaterThan(leftVal);
    tex.dispose();
    handle.dispose();
  });

  it('matches generic VRM face skin names while excluding eye/brow/mouth/blush/outline materials', () => {
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'N00_000_00_Face_00_SKIN' }))).toBe(true);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Neeko_Face_Skin' }))).toBe(true);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face' }))).toBe(true);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face_Eyebrow' }))).toBe(false);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face_Eyelash' }))).toBe(false);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face_Mouth' }))).toBe(false);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face_Blush' }))).toBe(false);
    expect(isDefaultFaceSkinMaterial(new MToonMaterial({ name: 'Face_EyeHighlight' }))).toBe(false);
  });
});
