import {
  applyLookTuningToMToonSnapshots,
  applyVrmTextureAnisotropy,
  isMToonMaterial,
  NEEKO_BASELINE_PROFILE,
  snapshotMToonMaterials,
  type AnimeMaterialController,
  type BrowThroughHandle,
  type DesktopCelShaderHandle,
  type EyeShaderHandle,
  type FaceSdfShaderHandle,
  type ModelMaterialInspection,
  type MToonMaterialSnapshot,
  type OutlineDistanceHandle,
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
  configureVrmExpressionOverrides,
  resolveVrmExpressionBindings,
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
  /** True only for the published G7 UV/material layout (gates G7-only masks and cloth styling). */
  readonly isG7Layout: boolean;
  readonly expressionBindings: ResolvedExpressionBindings;
  readonly mtoonSnapshots: readonly MToonMaterialSnapshot[];
  readonly toggleNodes: ReadonlyMap<OutfitNodeId, THREE.Object3D>;
  readonly accessoryEmissiveMaterial: MToonMaterial | null;
  readonly vfxMorphTargets: ReadonlyMap<VfxHeadExpression, VfxMorphTargetRef>;
  readonly faceSdfHandles: readonly FaceSdfShaderHandle[];
  readonly faceSdfTexture?: THREE.Texture | null;
  readonly eyeShaderHandles?: readonly EyeShaderHandle[];
  readonly faceShadowMaskTexture?: THREE.Texture | null;
  readonly faceBrowMaskTexture?: THREE.Texture | null;
  readonly desktopCelHandles: readonly DesktopCelShaderHandle[];
  readonly animeMaterialController?: AnimeMaterialController | null;
  readonly browThroughHandle?: BrowThroughHandle | null;
  readonly outlineHandles?: readonly OutlineDistanceHandle[];
  readonly hairSpecMaskTexture?: THREE.Texture | null;
  readonly hairFlowMapTexture?: THREE.Texture | null;
  readonly hairStrandMaskTexture?: THREE.Texture | null;
  readonly hairShiftMapTexture?: THREE.Texture | null;
  readonly upperIlmTexture?: THREE.Texture | null;
  readonly lowerIlmTexture?: THREE.Texture | null;
  readonly materials?: ModelMaterialInspection;
}

/** G7 sidecars are authored against the published G7 UV/material layout. */
function isG7MaterialLayout(vrm: VRM): boolean {
  let matched = false;
  vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || matched) return;
    const mesh = obj;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (let i = 0; i < materials.length; i++) {
      const name = materials[i]?.name ?? '';
      if (name === 'Neeko_Eye_Iris' || name === 'Neeko_Face_00_SKIN' || name === 'Neeko_Hair_00_HAIR') {
        matched = true;
        return;
      }
    }
  });
  return matched;
}

export interface ExtraVrmSidecarTextures {
  readonly faceBrowMaskTexture?: THREE.Texture | null;
  readonly hairShiftMapTexture?: THREE.Texture | null;
  readonly upperIlmTexture?: THREE.Texture | null;
  readonly lowerIlmTexture?: THREE.Texture | null;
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
  extraSidecars: ExtraVrmSidecarTextures = {},
): LoadedVrmAsset {
  const normalized = initializeNormalizedVrmCore(vrm, displayName, {
    renderer,
    profile,
    faceSdfTexture,
    faceShadowMaskTexture,
    faceBrowMaskTexture: extraSidecars.faceBrowMaskTexture ?? null,
    hairSpecMaskTexture,
    hairFlowMapTexture,
    hairStrandMaskTexture,
    hairShiftMapTexture: extraSidecars.hairShiftMapTexture ?? null,
    upperIlmTexture: extraSidecars.upperIlmTexture ?? null,
    lowerIlmTexture: extraSidecars.lowerIlmTexture ?? null,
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

  // three-vrm applies override groups globally. Keep authored metadata in the
  // resolved bindings, but normalize the live expressions and reserve lid travel
  // before the manager starts applying per-frame weights.
  if (expressionManager) {
    configureVrmExpressionOverrides(expressionManager.expressionMap, expressionBindings);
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
    isG7Layout: isG7MaterialLayout(vrm),
    expressionBindings,
    mtoonSnapshots: normalized.mtoonSnapshots,
    toggleNodes,
    accessoryEmissiveMaterial,
    vfxMorphTargets,
    faceSdfHandles: normalized.faceSdfHandles,
    faceSdfTexture: normalized.faceSdfTexture,
    eyeShaderHandles: normalized.eyeShaderHandles,
    faceShadowMaskTexture: normalized.faceShadowMaskTexture ?? null,
    faceBrowMaskTexture: normalized.faceBrowMaskTexture ?? null,
    desktopCelHandles: normalized.desktopCelHandles,
    animeMaterialController: normalized.animeMaterialController ?? null,
    browThroughHandle: normalized.browThroughHandle ?? null,
    outlineHandles: normalized.outlineHandles,
    hairSpecMaskTexture: normalized.hairSpecMaskTexture,
    hairFlowMapTexture: normalized.hairFlowMapTexture ?? null,
    hairStrandMaskTexture: normalized.hairStrandMaskTexture ?? null,
    hairShiftMapTexture: normalized.hairShiftMapTexture ?? null,
    upperIlmTexture: normalized.upperIlmTexture ?? null,
    lowerIlmTexture: normalized.lowerIlmTexture ?? null,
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
  let hairFlowMapTex: THREE.Texture | null = null;
  let hairStrandMaskTex: THREE.Texture | null = null;
  let faceShadowMaskTex: THREE.Texture | null = null;
  let faceBrowMaskTex: THREE.Texture | null = null;
  let hairShiftMapTex: THREE.Texture | null = null;
  let upperIlmTex: THREE.Texture | null = null;
  let lowerIlmTex: THREE.Texture | null = null;
  try {
    const loader = createVrmGltfLoader(renderer);
    const gltf = await loader.loadAsync(blobUrl);
    const vrm = (gltf.userData as { vrm?: VRM }).vrm;
    if (!vrm) {
      throw new Error('模型已读取，但不包含合法的 VRM 0.x / 1.0 人形扩展数据。');
    }

    // These maps target the published G7 UV layout. Load them only after the
    // model is inspected so v3 and user-dropped VRMs keep their own materials.
    const isG7 = isG7MaterialLayout(vrm);
    const needsAnimeMaps = isG7 && Boolean(profile.materialRules.celExtension.animeMaterial?.enabled);
    const needsBrowMask = isG7 && Boolean(profile.materialRules.celExtension.browThrough?.enabled);
    [
      hairFlowMapTex,
      hairStrandMaskTex,
      faceShadowMaskTex,
      faceBrowMaskTex,
      hairShiftMapTex,
      upperIlmTex,
      lowerIlmTex,
    ] = await Promise.all([
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_hair_flow_map.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_hair_strand_mask.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_g4_face_shadow_mask.png') : Promise.resolve(null),
      needsBrowMask ? loadNoColorTexture('/models/neeko_face_brow_mask.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_hair_shift_map.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_upper_ilm.png') : Promise.resolve(null),
      needsAnimeMaps ? loadNoColorTexture('/models/neeko_lower_ilm.png') : Promise.resolve(null),
    ]);
    return initializeNormalizedVrm(
      vrm,
      file.name,
      renderer,
      null,
      null,
      profile,
      hairFlowMapTex,
      hairStrandMaskTex,
      faceShadowMaskTex,
      {
        faceBrowMaskTexture: faceBrowMaskTex,
        hairShiftMapTexture: hairShiftMapTex,
        upperIlmTexture: upperIlmTex,
        lowerIlmTexture: lowerIlmTex,
      },
    );
  } catch (err) {
    hairFlowMapTex?.dispose();
    hairStrandMaskTex?.dispose();
    faceShadowMaskTex?.dispose();
    faceBrowMaskTex?.dispose();
    hairShiftMapTex?.dispose();
    upperIlmTex?.dispose();
    lowerIlmTex?.dispose();
    throw err;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Attempts to load the default `/models/neeko_v3.vrm` asset if present.
 * Returns `null` silently if missing (even when Vite dev server returns SPA HTML 200 fallback).
 */
export async function tryLoadDefaultVrm(
  url = '/models/neeko_v3.vrm',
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
      const gltf = await loader.loadAsync(blobUrl);
      const vrm = (gltf.userData as { vrm?: VRM }).vrm;
      if (!vrm) return null;

      // G7's face SDF, hair flow and ILM masks are tied to its published UVs.
      // Inspect the loaded material layout before requesting those sidecars.
      const isG7 = isG7MaterialLayout(vrm);
      const needsAnimeHairMaps =
        isG7 && Boolean(profile.materialRules.celExtension.animeMaterial?.enabled);
      const needsBrowMask = isG7 && Boolean(profile.materialRules.celExtension.browThrough?.enabled);
      const faceSdfTex = isG7
        ? await loadNoColorTexture(
            profile.materialRules.celExtension.faceSdf.horizontalProj
              ? '/models/neeko_face_sdf_g7.png'
              : '/models/neeko_face_sdf.png',
          )
        : null;
      const [hairSpecMaskTex, hairFlowMapTex, hairStrandMaskTex, faceShadowMaskTex, faceBrowMaskTex,
        hairShiftMapTex, upperIlmTex, lowerIlmTex] = await Promise.all([
        isG7 ? loadNoColorTexture('/models/neeko_hair_spec_mask.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_hair_flow_map.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_hair_strand_mask.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_g4_face_shadow_mask.png') : Promise.resolve(null),
        needsBrowMask ? loadNoColorTexture('/models/neeko_face_brow_mask.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_hair_shift_map.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_upper_ilm.png') : Promise.resolve(null),
        needsAnimeHairMaps ? loadNoColorTexture('/models/neeko_lower_ilm.png') : Promise.resolve(null),
      ]);
      const displayName = url.split('/').pop() || 'neeko_v3.vrm';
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
        {
          faceBrowMaskTexture: faceBrowMaskTex,
          hairShiftMapTexture: hairShiftMapTex,
          upperIlmTexture: upperIlmTex,
          lowerIlmTexture: lowerIlmTex,
        },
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
    browThroughHandle: asset.browThroughHandle ?? null,
    outlineHandles: asset.outlineHandles,
    faceSdfHandles: asset.faceSdfHandles,
    faceSdfTexture: asset.faceSdfTexture ?? null,
    faceShadowMaskTexture: asset.faceShadowMaskTexture ?? null,
    faceBrowMaskTexture: asset.faceBrowMaskTexture ?? null,
    hairSpecMaskTexture: asset.hairSpecMaskTexture ?? null,
    hairFlowMapTexture: asset.hairFlowMapTexture ?? null,
    hairStrandMaskTexture: asset.hairStrandMaskTexture ?? null,
    hairShiftMapTexture: asset.hairShiftMapTexture ?? null,
    upperIlmTexture: asset.upperIlmTexture ?? null,
    lowerIlmTexture: asset.lowerIlmTexture ?? null,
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
