import { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DesktopCelProfile,
  injectDesktopCelGlsl,
  patchMToonDesktopCelShader,
  patchVrmDesktopCelMaterials,
  resolveDesktopCelProfile,
  syncDesktopCelLighting,
} from '../desktop-cel-shader.js';
import { injectFaceSdfGlsl, patchMToonFaceSdfShader } from '../face-sdf-shader.js';

describe('desktop-cel-shader', () => {
  it('resolves distinct profiles for skin, hair, cloth, metal, and crystal materials', () => {
    expect(resolveDesktopCelProfile('Neeko_Face_00_SKIN')).toBe(DesktopCelProfile.Skin);
    expect(resolveDesktopCelProfile('Neeko_Body_Upper_SKIN')).toBe(DesktopCelProfile.Skin);
    expect(resolveDesktopCelProfile('Neeko_Hair_00_HAIR')).toBe(DesktopCelProfile.Hair);
    expect(resolveDesktopCelProfile('Neeko_Jacket_Upper')).toBe(DesktopCelProfile.Cloth);
    expect(resolveDesktopCelProfile('Neeko_Cloth_Dark_Lower')).toBe(DesktopCelProfile.Cloth);
    expect(resolveDesktopCelProfile('Neeko_Metal_Upper')).toBe(DesktopCelProfile.Metal);
    expect(resolveDesktopCelProfile('Neeko_Crystal_Clip')).toBe(DesktopCelProfile.Crystal);
  });

  it('injects GI equalization fix, key-vs-rim light separation, and composes cleanly with Face SDF', () => {
    const baseTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const mat = new MToonMaterial({ name: 'Neeko_Face_00_SKIN', map: baseTex });

    const celHandle = patchMToonDesktopCelShader(mat);
    const sdfHandle = patchMToonFaceSdfShader(mat, { sdfTexture: null });
    expect(celHandle).not.toBeNull();
    expect(sdfHandle).not.toBeNull();

    const shaderParams = {
      vertexShader: mat.vertexShader,
      fragmentShader: mat.fragmentShader,
      uniforms: THREE.UniformsUtils.clone(mat.uniforms),
      defines: {},
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    mat.onBeforeCompile(shaderParams, {} as THREE.WebGLRenderer);

    expect(shaderParams.vertexShader).toContain('varying vec3 vCelKeyDirView;');
    expect(shaderParams.fragmentShader).toContain('computeDesktopCelSpecular');
    expect(shaderParams.fragmentShader).toContain('giEqualizationFactor');
    expect(shaderParams.fragmentShader).toContain('celIsKey');
    expect(shaderParams.fragmentShader).toContain('computeFaceSdfShading');
    expect(mat.customProgramCacheKey()).toContain('neekoDesktopCel:v1');
    expect(mat.customProgramCacheKey()).toContain('neekoFaceSdf:v2');
  });

  it('skips outline materials and leaves incompatible shaders untouched', () => {
    const outlineMat = new MToonMaterial({ name: 'Hair_Outline', isOutline: true });
    expect(patchMToonDesktopCelShader(outlineMat)).toBeNull();

    const raw = injectDesktopCelGlsl('void main() {}', 'void main() {}');
    expect(raw.injected).toBe(false);
    expect(injectFaceSdfGlsl('void main() {}', 'void main() {}').injected).toBe(false);
  });

  it('binds Hair Specular Mask strictly to Hair materials and syncs key light & head up', () => {
    const root = new THREE.Group();
    const hairMat = new MToonMaterial({ name: 'Neeko_Hair_00_HAIR' });
    const clothMat = new MToonMaterial({ name: 'Neeko_Jacket_Upper' });
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), hairMat));
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), clothMat));

    const specTex = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
    const handles = patchVrmDesktopCelMaterials(root, specTex);
    expect(handles).toHaveLength(2);
    expect(handles[0]!.uniforms.uHasHairSpecMask.value).toBe(1);
    expect(handles[1]!.uniforms.uHasHairSpecMask.value).toBe(0);

    const head = new THREE.Object3D();
    head.rotation.z = Math.PI / 6;
    head.updateMatrixWorld(true);
    syncDesktopCelLighting(handles, new THREE.Vector3(1, 2, 1), head);
    expect(handles[0]!.uniforms.uCelKeyDirWorld.value.length()).toBeCloseTo(1, 5);
    expect(handles[0]!.uniforms.uCelHeadUpWorld.value.x).toBeLessThan(-0.4);
    specTex.dispose();
  });
});
