import { MToonMaterial, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  disposeNormalizedVrm,
  hasGlbMagicHeader,
  inspectVrmStructure,
  type NormalizedVrmAsset,
} from '../index.js';

function createMockVrm(): {
  vrm: VRM;
  meshGeom: THREE.BufferGeometry;
  mtoonMat: MToonMaterial;
  pbrMat: THREE.MeshStandardMaterial;
  sharedTex: THREE.Texture;
} {
  const scene = new THREE.Group();
  const sharedTex = new THREE.Texture();
  const meshGeom = new THREE.BoxGeometry(1, 1, 1);

  const mtoonMat = new MToonMaterial({ name: 'Face_00_SKIN' });
  mtoonMat.map = sharedTex;
  const pbrMat = new THREE.MeshStandardMaterial({ name: 'Metal_Clip' });
  pbrMat.map = sharedTex;

  const bodyMesh = new THREE.Mesh(meshGeom, mtoonMat);
  const clipMesh = new THREE.Mesh(meshGeom, pbrMat);
  scene.add(bodyMesh, clipMesh);

  const vrm = {
    scene,
    meta: { metaVersion: '1' },
    humanoid: {
      humanBones: {
        hips: { node: new THREE.Object3D() },
        head: { node: new THREE.Object3D() },
        chest: { node: new THREE.Object3D() },
      },
    },
    expressionManager: {
      expressionMap: {
        happy: {},
        blink: {},
        aa: {},
      },
    },
    springBoneManager: {
      joints: new Set([{}, {}]),
      colliders: [{}],
    },
  } as unknown as VRM;

  return { vrm, meshGeom, mtoonMat, pbrMat, sharedTex };
}

describe('@neeko/vrm-adapter', () => {
  describe('hasGlbMagicHeader', () => {
    it('accepts a valid 12+ byte GLB header ("glTF")', () => {
      const buf = new ArrayBuffer(16);
      const bytes = new Uint8Array(buf);
      bytes[0] = 0x67; // 'g'
      bytes[1] = 0x6c; // 'l'
      bytes[2] = 0x54; // 'T'
      bytes[3] = 0x46; // 'F'
      expect(hasGlbMagicHeader(buf)).toBe(true);
    });

    it('rejects buffers shorter than 12 bytes or with invalid magic bytes', () => {
      expect(hasGlbMagicHeader(new ArrayBuffer(8))).toBe(false);

      const htmlBuf = new TextEncoder().encode('<!DOCTYPE html><html></html>').buffer;
      expect(hasGlbMagicHeader(htmlBuf)).toBe(false);
    });
  });

  describe('inspectVrmStructure', () => {
    it('summarizes meshes, primitives, materials, unique textures, humanoid, expressions, and springBones', () => {
      const { vrm, meshGeom, mtoonMat, pbrMat, sharedTex } = createMockVrm();
      const summary = inspectVrmStructure(vrm);

      expect(summary.metaVersion).toBe('1');
      expect(summary.meshCount).toBe(2);
      expect(summary.skinnedMeshCount).toBe(0);
      expect(summary.primitiveCount).toBe(2);
      expect(summary.materialCount).toBe(2);
      expect(summary.textureCount).toBe(1);
      expect(summary.materials.mtoon).toBe(1);
      expect(summary.materials.pbr).toBe(1);
      expect(summary.humanoid.hasHumanoid).toBe(true);
      expect(summary.humanoid.boneCount).toBe(3);
      expect(summary.humanoid.boneNames).toEqual(['chest', 'head', 'hips']);
      expect(summary.expressions.count).toBe(3);
      expect(summary.expressions.names).toEqual(['aa', 'blink', 'happy']);
      expect(summary.springBone.jointCount).toBe(2);
      expect(summary.springBone.colliderCount).toBe(1);

      meshGeom.dispose();
      mtoonMat.dispose();
      pbrMat.dispose();
      sharedTex.dispose();
    });
  });

  describe('disposeNormalizedVrm', () => {
    it('safely disposes handles, sidecar textures, geometries, and materials without throwing', () => {
      const { vrm, meshGeom, mtoonMat, pbrMat } = createMockVrm();
      const faceHandleDispose = vi.fn();
      const celHandleDispose = vi.fn();
      const faceTex = new THREE.Texture();
      const hairTex = new THREE.Texture();
      const faceTexDispose = vi.spyOn(faceTex, 'dispose');
      const hairTexDispose = vi.spyOn(hairTex, 'dispose');
      const geomDispose = vi.spyOn(meshGeom, 'dispose');
      const mtoonDispose = vi.spyOn(mtoonMat, 'dispose');
      const pbrDispose = vi.spyOn(pbrMat, 'dispose');

      const asset = {
        vrm,
        name: 'mock.vrm',
        metaVersion: '1',
        metrics: { height: 1.55, headY: 1.35, chestY: 1.0 },
        mtoonSnapshots: [],
        desktopCelHandles: [{ dispose: celHandleDispose }],
        faceSdfHandles: [{ dispose: faceHandleDispose }],
        faceSdfTexture: faceTex,
        hairSpecMaskTexture: hairTex,
        materials: inspectVrmStructure(vrm).materials,
      } as unknown as NormalizedVrmAsset;

      expect(() => disposeNormalizedVrm(null)).not.toThrow();
      expect(() => disposeNormalizedVrm(asset)).not.toThrow();

      expect(faceHandleDispose).toHaveBeenCalledTimes(1);
      expect(celHandleDispose).toHaveBeenCalledTimes(1);
      expect(faceTexDispose).toHaveBeenCalledTimes(1);
      expect(hairTexDispose).toHaveBeenCalledTimes(1);
      expect(geomDispose).toHaveBeenCalled();
      expect(mtoonDispose).toHaveBeenCalled();
      expect(pbrDispose).toHaveBeenCalled();
    });
  });
});
