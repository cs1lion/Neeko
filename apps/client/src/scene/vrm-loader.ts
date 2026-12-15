import {
  applyLookTuningToMToonSnapshots,
  applyVrmTextureAnisotropy,
  isMToonMaterial,
  NEEKO_BASELINE_PROFILE,
  snapshotMToonMaterials,
  type AnimeMaterialController,
  type DesktopCelShaderHandle,
  type EyeShaderHandle,
  type FaceSdfShaderHandle,
  type ModelMaterialInspection,
  type MToonMaterialSnapshot,
  type RenderingProfile,
} from '@neeko/rendering-core';
import {
  createVrmGltfLoader,
  disposeNormalizedVrm,
  hasGlbMagicHeader,
  initializeNormalizedVrm as initializeNormalizedVrmCore,
  loadNoColorTexture,
} from '@neeko/vrm-adapter';
import type { MToonMaterial, VRM, VRMHumanBoneName } from '@pixiv/three-vrm';
import * as THREE from 'three';
import {
  resolveVrmExpressionBindings,
  SPEECH_CONFLICT_EMOTION_CHANNELS,
  type ResolvedExpressionBindings,
  type VrmExpressionMetadata,
} from './vrm/expression-mapper.js';
import { createZeroBonePoseMap, writeRelaxedIdlePose } from '../engine/gesture-engine.js';
import {
  DEFAULT_WORK_OUTFIT,
  NORMALIZED_BONE_NAMES,
  OUTFIT_NODE_IDS,
  VFX_HEAD_EXPRESSIONS,
  type ModelMetrics,
  type OutfitNodeId,
  type VfxHeadExpression,
} from '../engine/types.js';

export {
  applyLookTuningToMToonSnapshots,
  applyVrmTextureAnisotropy,
  isMToonMaterial,
  snapshotMToonMaterials,
  type MToonMaterialSnapshot,
};
export { createVrmGltfLoader, hasGlbMagicHeader };

export interface VfxMorphTargetRef {
  readonly mesh: THREE.Mesh;
  readonly morphIndex: number;
}

export interface LoadedVrmAsset {
  readonly vrm: VRM;
  readonly name: string;
  readonly metaVersion: '0' | '1';
  readonly metrics: ModelMetrics;
  readonly expressionBindings: ResolvedExpressionBindings;
  readonly mtoonSnapshots: readonly MToonMaterialSnapshot[];
  readonly toggleNodes: ReadonlyMap<OutfitNodeId, THREE.Object3D>;
  readonly accessoryEmissiveMaterial: MToonMaterial | null;
  readonly vfxMorphTargets: ReadonlyMap<VfxHeadExpression, VfxMorphTargetRef>;
  readonly faceSdfHandles: readonly FaceSdfShaderHandle[];
  readonly faceSdfTexture?: THREE.Texture | null;
  readonly eyeShaderHandles?: readonly EyeShaderHandle[];
  readonly faceShadowMaskTexture?: THREE.Texture | null;
  readonly desktopCelHandles: readonly DesktopCelShaderHandle[];
  readonly animeMaterialController?: AnimeMaterialController | null;
  readonly hairSpecMaskTexture?: THREE.Texture | null;
  readonly hairFlowMapTexture?: THREE.Texture | null;
  readonly hairStrandMaskTexture?: THREE.Texture | null;
  readonly materials?: ModelMaterialInspection;
}

export function initializeNormalizedVrm(
  vrm: VRM,
  displayName: string,
  renderer?: THREE.WebGLRenderer,
  faceSdfTexture: THREE.Texture | null = null,
  hairSpecMaskTexture: THREE.Texture | null = null,
  profile: RenderingProfile = NEEKO_BASELINE_PROFILE,
  hairFlowMapTexture: THREE.Texture | null = null,
  hairStrandMaskTexture: THREE.Texture | null = null,
  faceShadowMaskTexture: THREE.Texture | null = null,
): LoadedVrmAsset {
  const normalized = initializeNormalizedVrmCore(vrm, displayName, {
    renderer,
    profile,
    faceSdfTexture,
    faceShadowMaskTexture,
    hairSpecMaskTexture,
    hairFlowMapTexture,
    hairStrandMaskTexture,
    faceSdfDualChannel: faceSdfTexture !== null,
    onBeforeMeasurePose(targetVrm) {
      // Apply initial relaxed standing pose (non-T-pose) before measuring height & resetting SpringBones
      const initialPose = createZeroBonePoseMap();
      writeRelaxedIdlePose(initialPose);
      if (targetVrm.humanoid) {
        for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
          const boneName = NORMALIZED_BONE_NAMES[i]!;
          const node = targetVrm.humanoid.getNormalizedBoneNode(boneName as VRMHumanBoneName);
          if (node) {
            const euler = initialPose[boneName];
            node.rotation.set(euler.x, euler.y, euler.z);
          }
        }
        targetVrm.humanoid.update();
      }
    },
  });

  const expressionManager = vrm.expressionManager;
  // `expressionMap` returns a shallow copy, so the VRMExpression instances themselves
  // are still the live objects: reading `overrideMouth` here and downgrading it below
  // both target the real per-frame expressions.
  const expressionMeta: VrmExpressionMetadata[] = expressionManager
    ? Object.entries(expressionManager.expressionMap).map(([name, expr]) => ({
        name,
        overrideMouth: expr.overrideMouth,
        overrideBlink: expr.overrideBlink,
      }))
    : [];
  const expressionBindings = resolveVrmExpressionBindings(expressionMeta);

  // VRM 1.0 `overrideMouth: 'block'` zeroes every viseme as soon as the emotion weight
  // is > 0, which turns "talking while happy" into a silent mouth. Downgrade the runtime
  // override to 'blend' so three-vrm scales the visemes proportionally; the original
  // 'block' value stays recorded in `expressionBindings.overrideMouth` so the
  // attenuation table can still pick the tighter ceiling for that asset.
  if (expressionManager) {
    const liveExpressionMap = expressionManager.expressionMap;
    for (let i = 0; i < SPEECH_CONFLICT_EMOTION_CHANNELS.length; i++) {
      const channel = SPEECH_CONFLICT_EMOTION_CHANNELS[i]!;
      if (expressionBindings.overrideMouth[channel] !== 'block') continue;
      const vrmKey = expressionBindings.channels[channel];
      if (!vrmKey) continue;
      const expr = liveExpressionMap[vrmKey];
      if (expr && expr.overrideMouth === 'block') {
        expr.overrideMouth = 'blend';
      }
    }
  }

  const toggleNodeSet = new Set<string>(OUTFIT_NODE_IDS);
  const toggleNodes = new Map<OutfitNodeId, THREE.Object3D>();
  const vfxMorphTargets = new Map<VfxHeadExpression, VfxMorphTargetRef>();
  let accessoryEmissiveMaterial: MToonMaterial | null = null;
  vrm.scene.traverse((obj) => {
    if (toggleNodeSet.has(obj.name)) {
      const id = obj.name as OutfitNodeId;
      toggleNodes.set(id, obj);
      obj.visible = DEFAULT_WORK_OUTFIT[id];
    }
    if (obj instanceof THREE.Mesh) {
      if (obj.morphTargetDictionary) {
        for (let i = 0; i < VFX_HEAD_EXPRESSIONS.length; i++) {
          const headKey = VFX_HEAD_EXPRESSIONS[i]!;
          if (!vfxMorphTargets.has(headKey)) {
            const idx = obj.morphTargetDictionary[headKey];
            if (typeof idx === 'number' && idx >= 0) {
              vfxMorphTargets.set(headKey, { mesh: obj, morphIndex: idx });
            }
          }
        }
      }
      if (!accessoryEmissiveMaterial) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (m && isMToonMaterial(m) && m.name.includes('Accessories') && m.emissiveMap) {
            accessoryEmissiveMaterial = m;
            break;
          }
        }
      }
    }
  });

  // Fallback: inspect VRMExpression morphTargetBinds if glTF exporter stripped morphTargetDictionary names
  if (vrm.expressionManager) {
    for (let i = 0; i < VFX_HEAD_EXPRESSIONS.length; i++) {
      const headKey = VFX_HEAD_EXPRESSIONS[i]!;
      if (vfxMorphTargets.has(headKey)) continue;
      const expr = vrm.expressionManager.getExpression(headKey) as
        | { _binds?: Array<{ primitives?: THREE.Mesh[]; index?: number }> }
        | null;
      const bind = expr?._binds?.[0];
      const mesh = bind?.primitives?.[0];
      const morphIndex = bind?.index;
      if (mesh && typeof morphIndex === 'number' && morphIndex >= 0) {
        vfxMorphTargets.set(headKey, { mesh, morphIndex });
      }
    }
  }

  return {
    vrm: normalized.vrm,
    name: normalized.name,
    metaVersion: normalized.metaVersion,
    metrics: normalized.metrics,
    expressionBindings,
    mtoonSnapshots: normalized.mtoonSnapshots,
    toggleNodes,
    accessoryEmissiveMaterial,
    vfxMorphTargets,
    faceSdfHandles: normalized.faceSdfHandles,
    faceSdfTexture: normalized.faceSdfTexture,
    eyeShaderHandles: normalized.eyeShaderHandles,
    faceShadowMaskTexture: normalized.faceShadowMaskTexture ?? null,
    desktopCelHandles: normalized.desktopCelHandles,
    animeMaterialController: normalized.animeMaterialController ?? null,
    hairSpecMaskTexture: normalized.hairSpecMaskTexture,
    hairFlowMapTexture: normalized.hairFlowMapTexture ?? null,
    hairStrandMaskTexture: normalized.hairStrandMaskTexture ?? null,
    materials: normalized.materials,
  };
}

/**
 * Loads and validates a user-selected local `.vrm` file atomically.
 * Always revokes the temporary `ObjectURL` in `finally` to avoid Safari memory leaks.
 */
export async function loadVrmFromFile(
  file: File,
  renderer?: THREE.WebGLRenderer,
  profile: RenderingProfile = NEEKO_BASELINE_PROFILE,
): Promise<LoadedVrmAsset> {
  const headerSlice = await file.slice(0, 12).arrayBuffer();
  if (!hasGlbMagicHeader(headerSlice)) {
    throw new Error('该文件不是有效的 VRM/GLB 二进制模型（缺少 glTF 文件头）。');
  }

  const blobUrl = URL.createObjectURL(file);
  const needsAnimeMaps = Boolean(profile.materialRules.celExtension.animeMaterial?.enabled);
  let hairFlowMapTex: THREE.Texture | null = null;
  let hairStrandMaskTex: THREE.Texture | null = null;
  let faceShadowMaskTex: THREE.Texture | null = null;
  try {
    const loader = createVrmGltfLoader(renderer);
    const results = await Promise.allSettled([
      loader.loadAsync(blobUrl),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_hair_flow_map.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_hair_strand_mask.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_g4_face_shadow_mask.png') : Promise.resolve(null),
    ]);
    hairFlowMapTex = results[1].status === 'fulfilled' ? results[1].value : null;
    hairStrandMaskTex = results[2].status === 'fulfilled' ? results[2].value : null;
    faceShadowMaskTex = results[3].status === 'fulfilled' ? results[3].value : null;
    if (results[0].status === 'rejected') throw results[0].reason;
    const gltf = results[0].value;
    const vrm = (gltf.userData as { vrm?: VRM }).vrm;
    if (!vrm) {
      throw new Error('模型已读取，但不包含合法的 VRM 0.x / 1.0 人形扩展数据。');
    }
    return initializeNormalizedVrm(vrm, file.name, renderer, null, null, profile, hairFlowMapTex, hairStrandMaskTex, faceShadowMaskTex);
  } catch (err) {
    hairFlowMapTex?.dispose();
    hairStrandMaskTex?.dispose();
    faceShadowMaskTex?.dispose();
    throw err;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Attempts to load the default `/models/neeko.vrm` asset if present.
 * Returns `null` silently if missing (even when Vite dev server returns SPA HTML 200 fallback).
 */
export async function tryLoadDefaultVrm(
  url = '/models/neeko_g4_v1.vrm',
  renderer?: THREE.WebGLRenderer,
  profile: RenderingProfile = NEEKO_BASELINE_PROFILE,
): Promise<LoadedVrmAsset | null> {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    if (!hasGlbMagicHeader(buffer)) {
      return null;
    }

    const blobUrl = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
    try {
      const loader = createVrmGltfLoader(renderer);
      const needsAnimeHairMaps = Boolean(profile.materialRules.celExtension.animeMaterial?.enabled);
      const [gltf, faceSdfTex, hairSpecMaskTex, hairFlowMapTex, hairStrandMaskTex, faceShadowMaskTex] =
        await Promise.all([
          loader.loadAsync(blobUrl),
          loadNoColorTexture('/models/neeko_face_sdf.png'),
          loadNoColorTexture('/models/neeko_hair_spec_mask.png'),
          needsAnimeHairMaps
            ? loadNoColorTexture('/models/neeko_hair_flow_map.png')
            : Promise.resolve(null),
          needsAnimeHairMaps
            ? loadNoColorTexture('/models/neeko_hair_strand_mask.png')
            : Promise.resolve(null),
          loadNoColorTexture('/models/neeko_g4_face_shadow_mask.png'),
        ]);
      const vrm = (gltf.userData as { vrm?: VRM }).vrm;
      if (!vrm) {
        faceSdfTex?.dispose();
        hairSpecMaskTex?.dispose();
        hairFlowMapTex?.dispose();
        hairStrandMaskTex?.dispose();
        faceShadowMaskTex?.dispose();
        return null;
      }
      const displayName = url.split('/').pop() || 'neeko_g4_v1.vrm';
      return initializeNormalizedVrm(
        vrm,
        displayName,
        renderer,
        faceSdfTex,
        hairSpecMaskTex,
        profile,
        hairFlowMapTex,
        hairStrandMaskTex,
        faceShadowMaskTex,
      );
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    return null;
  }
}

/**
 * Strictly disposes all GPU geometries, materials, and textures owned by a loaded VRM.
 */
export function disposeLoadedVrm(asset: LoadedVrmAsset | null): void {
  if (!asset) return;
  disposeNormalizedVrm({
    vrm: asset.vrm,
    name: asset.name,
    metaVersion: asset.metaVersion,
    metrics: asset.metrics,
    mtoonSnapshots: asset.mtoonSnapshots,
    desktopCelHandles: asset.desktopCelHandles,
    eyeShaderHandles: asset.eyeShaderHandles,
    animeMaterialController: asset.animeMaterialController ?? null,
    faceSdfHandles: asset.faceSdfHandles,
    faceSdfTexture: asset.faceSdfTexture ?? null,
    faceShadowMaskTexture: asset.faceShadowMaskTexture ?? null,
    hairSpecMaskTexture: asset.hairSpecMaskTexture ?? null,
    hairFlowMapTexture: asset.hairFlowMapTexture ?? null,
    hairStrandMaskTexture: asset.hairStrandMaskTexture ?? null,
    materials: asset.materials ?? {
      total: 0,
      mtoon: 0,
      pbr: 0,
      unlit: 0,
      other: 0,
      materials: [],
    },
  });
}
