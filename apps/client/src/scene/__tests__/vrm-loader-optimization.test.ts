import { VRMExpression, VRMExpressionMorphTargetBind, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createVrmGltfLoader, initializeNormalizedVrm } from '../vrm-loader.js';
import { disposeKtx2Loader } from '../vrm/ktx2-loader.js';

function createSkinnedMeshWithBones(
  name: string,
  bones: THREE.Bone[],
  boneInverses: THREE.Matrix4[],
  morphCount = 0,
): THREE.SkinnedMesh {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array([0, 0, 0, 0, 1, 0, 0.2, 0.5, 0]);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));

  if (morphCount > 0) {
    geo.morphAttributes.position = [];
    for (let m = 0; m < morphCount; m += 1) {
      geo.morphAttributes.position.push(
        new THREE.BufferAttribute(new Float32Array([0, 0.05 * (m + 1), 0, 0, 0, 0, 0, 0, 0]), 3),
      );
    }
  }

  const mat = new THREE.MeshStandardMaterial({ name: `${name}_Mat` });
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.name = name;
  const skeleton = new THREE.Skeleton(bones, boneInverses);
  mesh.bind(skeleton, new THREE.Matrix4());
  return mesh;
}

describe('VRM Loader Optimization — combineSkeletons, combineMorphs & renderer hook (#70)', () => {
  it('merges skeletons and morphs while preserving vfxMorphTargets, expressionBindings (overrideBlink), toggleNodes, and springBones', () => {
    const scene = new THREE.Group();
    const rootBone = new THREE.Bone();
    rootBone.name = 'hips';
    const headBone = new THREE.Bone();
    headBone.name = 'head';
    headBone.position.set(0, 1.3, 0);
    rootBone.add(headBone);
    scene.add(rootBone);
    scene.updateMatrixWorld(true);

    const invRoot = new THREE.Matrix4().copy(rootBone.matrixWorld).invert();
    const invHead = new THREE.Matrix4().copy(headBone.matrixWorld).invert();

    // Two separate SkinnedMeshes with separate Skeleton instances sharing compatible bones
    const faceMesh = createSkinnedMeshWithBones('Face', [rootBone, headBone], [invRoot, invHead], 4);
    faceMesh.morphTargetDictionary = { happy_morph: 0, aa_morph: 1, vfx_anger: 2, vfx_bulb: 3 };
    faceMesh.morphTargetInfluences = [0, 0, 0, 0];

    const bodyMesh = createSkinnedMeshWithBones('Body', [rootBone], [invRoot], 0);
    const glassesNode = new THREE.Object3D();
    glassesNode.name = 'Accessory_Glasses';
    const headphonesNode = new THREE.Object3D();
    headphonesNode.name = 'Accessory_Headphones';

    scene.add(faceMesh);
    scene.add(bodyMesh);
    scene.add(glassesNode);
    scene.add(headphonesNode);

    const happyExpr = new VRMExpression('happy');
    happyExpr.overrideBlink = 'block';
    happyExpr.overrideMouth = 'blend';
    happyExpr.addBind(new VRMExpressionMorphTargetBind({ primitives: [faceMesh], index: 0, weight: 1 }));

    const aaExpr = new VRMExpression('aa');
    aaExpr.addBind(new VRMExpressionMorphTargetBind({ primitives: [faceMesh], index: 1, weight: 1 }));

    const angerExpr = new VRMExpression('vfx_anger');
    angerExpr.addBind(new VRMExpressionMorphTargetBind({ primitives: [faceMesh], index: 2, weight: 1 }));

    const bulbExpr = new VRMExpression('vfx_bulb');
    bulbExpr.addBind(new VRMExpressionMorphTargetBind({ primitives: [faceMesh], index: 3, weight: 1 }));

    const expressionMap: Record<string, VRMExpression> = {
      happy: happyExpr,
      aa: aaExpr,
      vfx_anger: angerExpr,
      vfx_bulb: bulbExpr,
    };

    const springResetSpy = vi.fn();
    const mockVrm = {
      scene,
      meta: { metaVersion: '1' },
      humanoid: {
        getNormalizedBoneNode: (n: string) => (n === 'head' ? headBone : n === 'hips' ? rootBone : null),
        getRawBoneNode: (n: string) => (n === 'head' ? headBone : n === 'hips' ? rootBone : null),
        update: vi.fn(),
      },
      springBoneManager: { reset: springResetSpy },
      lookAt: { autoUpdate: true },
      expressionManager: {
        expressionMap,
        getExpression: (name: string) => expressionMap[name] ?? null,
      },
    } as unknown as VRM;

    const loaded = initializeNormalizedVrm(mockVrm, 'test-neeko.vrm');

    // 1. Skeletons merged onto shared Skeleton instance
    expect(faceMesh.skeleton).toBe(bodyMesh.skeleton);

    // 2. Expression bindings + overrideBlink / overrideMouth preserved
    expect(loaded.expressionBindings.channels.happy).toBe('happy');
    expect(loaded.expressionBindings.overrideBlink.happy).toBe('block');
    expect(loaded.expressionBindings.overrideMouth.happy).toBe('blend');
    expect(loaded.expressionBindings.visemes.aa).toBe('aa');

    // 3. vfxMorphTargets resolved cleanly after combineMorphs
    expect(loaded.vfxMorphTargets.get('vfx_anger')?.mesh).toBe(faceMesh);
    expect(loaded.vfxMorphTargets.get('vfx_bulb')?.mesh).toBe(faceMesh);
    expect(loaded.vfxMorphTargets.get('vfx_anger')?.morphIndex).toBeGreaterThanOrEqual(0);

    // 4. toggleNodes and SpringBones intact
    expect(loaded.toggleNodes.get('Accessory_Glasses')).toBe(glassesNode);
    expect(loaded.toggleNodes.get('Accessory_Headphones')).toBe(headphonesNode);
    expect(glassesNode.visible).toBe(true);
    expect(headphonesNode.visible).toBe(false);
    expect(springResetSpy).toHaveBeenCalledTimes(1);
  });

  it('accepts optional WebGLRenderer parameter on createVrmGltfLoader for #78 KTX2 integration', () => {
    const fakeRenderer = {
      isWebGLRenderer: true,
      extensions: {
        has: () => false,
        get: () => ({ getSupportedProfiles: () => [] }),
      },
    } as unknown as THREE.WebGLRenderer;
    try {
      const loaderWithoutRenderer = createVrmGltfLoader();
      expect(loaderWithoutRenderer.ktx2Loader).toBeNull();
      const loaderWithRenderer = createVrmGltfLoader(fakeRenderer);
      expect(loaderWithRenderer).toBeDefined();
      expect(loaderWithRenderer.ktx2Loader).not.toBeNull();
    } finally {
      disposeKtx2Loader();
    }
  });
});
