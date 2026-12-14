import {
  MToonMaterial,
  VRM,
  VRMLoaderPlugin,
  VRMUtils,
  type VRMHumanBoneName,
} from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  resolveVrmExpressionBindings,
  SPEECH_CONFLICT_EMOTION_CHANNELS,
  type ResolvedExpressionBindings,
  type VrmExpressionMetadata,
} from './vrm/expression-mapper.js';
import {
  patchVrmDesktopCelMaterials,
  type DesktopCelShaderHandle,
} from './vrm/desktop-cel-shader.js';
import {
  patchVrmFaceMaterialsWithSdf,
  type FaceSdfShaderHandle,
} from './vrm/face-sdf-shader.js';
import { attachKtx2Loader } from './vrm/ktx2-loader.js';
import { createZeroBonePoseMap, writeRelaxedIdlePose } from '../engine/gesture-engine.js';
import { clamp } from '../engine/math.js';
import {
  DEFAULT_WORK_OUTFIT,
  NORMALIZED_BONE_NAMES,
  OUTFIT_NODE_IDS,
  VFX_HEAD_EXPRESSIONS,
  type LookTuning,
  type ModelMetrics,
  type OutfitNodeId,
  type VfxHeadExpression,
} from '../engine/types.js';

/** Little-endian 'glTF' magic header (0x46546c67). */
const GLB_MAGIC_UINT32 = 0x46546c67;

export interface MToonMaterialSnapshot {
  readonly material: MToonMaterial;
  readonly baseRimColor: THREE.Color;
  readonly baseRimLift: number;
  readonly baseRimFresnelPower: number;
  readonly baseShadingShift: number;
  readonly baseShadingToony: number;
}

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
  readonly desktopCelHandles: readonly DesktopCelShaderHandle[];
  readonly hairSpecMaskTexture?: THREE.Texture | null;
}

export function isMToonMaterial(material: THREE.Material): material is MToonMaterial {
  return 'isMToonMaterial' in material && (material as { isMToonMaterial?: unknown }).isMToonMaterial === true;
}

export function hasGlbMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 12) return false;
  const view = new DataView(buffer, 0, 4);
  return view.getUint32(0, true) === GLB_MAGIC_UINT32;
}

function snapshotMToonMaterials(root: THREE.Object3D): MToonMaterialSnapshot[] {
  const seen = new Set<MToonMaterial>();
  const snapshots: MToonMaterialSnapshot[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const rawMats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < rawMats.length; i++) {
      const mat = rawMats[i];
      if (!mat || !isMToonMaterial(mat)) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      seen.add(mat);
      snapshots.push({
        material: mat,
        baseRimColor: mat.parametricRimColorFactor.clone(),
        baseRimLift: mat.parametricRimLiftFactor,
        baseRimFresnelPower: mat.parametricRimFresnelPowerFactor,
        baseShadingShift: mat.shadingShiftFactor,
        baseShadingToony: mat.shadingToonyFactor,
      });
    }
  });

  return snapshots;
}

/**
 * Non-destructively applies LookTuning offsets on top of each MToon material's
 * original load-time snapshot (skipping any non-MToon PBR materials safely).
 */
export function applyLookTuningToMToonSnapshots(
  snapshots: readonly MToonMaterialSnapshot[],
  tuning: LookTuning,
  rimTintRgb: readonly [number, number, number],
): void {
  const rimMult = clamp(tuning.rimLightIntensity, 0, 2);
  const shadeDelta = clamp(tuning.shadeSoftnessOffset, -0.5, 0.5);

  for (let i = 0; i < snapshots.length; i++) {
    const snap = snapshots[i]!;
    const mat = snap.material;

    // Blend original rim color with ambient mood rim tint and scale cleanly
    const baseBrightness = Math.max(
      snap.baseRimColor.r,
      snap.baseRimColor.g,
      snap.baseRimColor.b,
    );
    if (baseBrightness < 0.04 && rimMult > 1.02) {
      // Model authored with zero rim color: gently synthesize subtle mood rim when user boosts slider
      const boost = (rimMult - 1) * 0.45;
      mat.parametricRimColorFactor.setRGB(
        rimTintRgb[0] * boost,
        rimTintRgb[1] * boost,
        rimTintRgb[2] * boost,
      );
      mat.parametricRimLiftFactor = clamp(snap.baseRimLift + (rimMult - 1) * 0.14, 0, 0.8);
    } else {
      mat.parametricRimColorFactor.setRGB(
        clamp(snap.baseRimColor.r * rimMult * (0.75 + rimTintRgb[0] * 0.25), 0, 2),
        clamp(snap.baseRimColor.g * rimMult * (0.75 + rimTintRgb[1] * 0.25), 0, 2),
        clamp(snap.baseRimColor.b * rimMult * (0.75 + rimTintRgb[2] * 0.25), 0, 2),
      );
      mat.parametricRimLiftFactor = clamp(snap.baseRimLift + (rimMult - 1) * 0.08, -0.2, 0.8);
    }

    mat.shadingToonyFactor = clamp(snap.baseShadingToony - shadeDelta * 0.85, 0.05, 1);
    mat.shadingShiftFactor = clamp(snap.baseShadingShift + shadeDelta * 0.25, -1, 1);
  }
}

function canCombineSkeletonsSafely(root: THREE.Object3D): boolean {
  let skinnedCount = 0;
  let valid = true;
  root.traverse((obj) => {
    if (!(obj instanceof THREE.SkinnedMesh)) return;
    skinnedCount += 1;
    const geom = obj.geometry;
    if (
      !obj.skeleton ||
      !geom ||
      !geom.getAttribute('skinIndex') ||
      !geom.getAttribute('skinWeight')
    ) {
      valid = false;
    }
  });
  return valid && skinnedCount > 1;
}

function applyVrmTextureAnisotropy(
  root: THREE.Object3D,
  renderer?: THREE.WebGLRenderer,
): void {
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 0;
  if (maxAniso <= 1) return;
  const targetAniso = Math.min(8, maxAniso);
  const seen = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as unknown as Record<string, unknown> | undefined;
      if (!mat) continue;
      for (const key of ['map', 'normalMap', 'matcapTexture', 'shadeMultiplyTexture', 'emissiveMap']) {
        const tex = mat[key];
        if (tex instanceof THREE.Texture && !seen.has(tex)) {
          seen.add(tex);
          tex.anisotropy = targetAniso;
          tex.needsUpdate = true;
        }
      }
    }
  });
}

async function tryLoadNoColorTexture(
  url: string,
): Promise<THREE.Texture | null> {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') return null;
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) return null;
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
    const tex = new THREE.Texture(bitmap);
    tex.colorSpace = THREE.NoColorSpace;
    tex.flipY = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

export function initializeNormalizedVrm(
  vrm: VRM,
  displayName: string,
  renderer?: THREE.WebGLRenderer,
  faceSdfTexture: THREE.Texture | null = null,
  hairSpecMaskTexture: THREE.Texture | null = null,
): LoadedVrmAsset {
  // Normalize VRM 0.x facing direction to +Z (safe no-op for VRM 1.0)
  VRMUtils.rotateVRM0(vrm);

  // Merge duplicate skeletons & morph target binds cleanly before posing, grounding,
  // SpringBone reset, or binding expression / VFX morph target lookups.
  if (canCombineSkeletonsSafely(vrm.scene)) {
    try {
      VRMUtils.combineSkeletons(vrm.scene);
    } catch {
      // Non-fatal fallback for custom/non-standard skinned meshes
    }
  }
  try {
    VRMUtils.combineMorphs(vrm);
  } catch {
    // Non-fatal fallback if a custom mesh has malformed morph attributes
  }

  // Prevent frustum-cull pop-out on closeups for animated skinned meshes
  vrm.scene.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.Mesh) {
      obj.frustumCulled = false;
    }
  });

  // Apply initial relaxed standing pose (non-T-pose) before measuring height & resetting SpringBones
  const initialPose = createZeroBonePoseMap();
  writeRelaxedIdlePose(initialPose);
  if (vrm.humanoid) {
    for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
      const boneName = NORMALIZED_BONE_NAMES[i]!;
      const node = vrm.humanoid.getNormalizedBoneNode(boneName as VRMHumanBoneName);
      if (node) {
        const euler = initialPose[boneName];
        node.rotation.set(euler.x, euler.y, euler.z);
      }
    }
    vrm.humanoid.update();
  }

  vrm.scene.position.set(0, 0, 0);
  vrm.scene.updateMatrixWorld(true);

  // Auto-ground feet strictly to y = 0 via Box3.min.y
  const bbox = new THREE.Box3().setFromObject(vrm.scene);
  if (Number.isFinite(bbox.min.y)) {
    vrm.scene.position.y -= bbox.min.y;
    vrm.scene.updateMatrixWorld(true);
  }

  const groundedBox = new THREE.Box3().setFromObject(vrm.scene);
  const rawHeight =
    Number.isFinite(groundedBox.max.y) && Number.isFinite(groundedBox.min.y)
      ? groundedBox.max.y - groundedBox.min.y
      : 1.55;
  const height = clamp(rawHeight, 0.8, 2.4);

  // Measure real head & chest bone world Y for height-scaled camera framing & proxy colliders
  const tempPos = new THREE.Vector3();
  const headNode =
    vrm.humanoid?.getRawBoneNode('head') ?? vrm.humanoid?.getNormalizedBoneNode('head') ?? null;
  let headY = height * 0.87;
  if (headNode) {
    headNode.getWorldPosition(tempPos);
    if (Number.isFinite(tempPos.y) && tempPos.y > 0.3) {
      headY = tempPos.y + 0.04;
    }
  }

  const chestNode =
    vrm.humanoid?.getRawBoneNode('chest') ??
    vrm.humanoid?.getRawBoneNode('upperChest') ??
    vrm.humanoid?.getRawBoneNode('spine') ??
    null;
  let chestY = height * 0.65;
  if (chestNode) {
    chestNode.getWorldPosition(tempPos);
    if (Number.isFinite(tempPos.y) && tempPos.y > 0.2) {
      chestY = tempPos.y;
    }
  }

  // Reset SpringBones AFTER grounding and relaxing from T-pose so hair/clothes never explode on frame 0
  vrm.springBoneManager?.reset();

  // Disable automatic target tracking so we drive LookAt yaw/pitch smoothly in degrees
  if (vrm.lookAt) {
    vrm.lookAt.autoUpdate = false;
  }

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
  const mtoonSnapshots = snapshotMToonMaterials(vrm.scene);
  const metaVersion: '0' | '1' = vrm.meta?.metaVersion === '0' ? '0' : '1';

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

  applyVrmTextureAnisotropy(vrm.scene, renderer);

  const desktopCelHandles = patchVrmDesktopCelMaterials(vrm.scene, hairSpecMaskTexture);

  const faceSdfHandles = patchVrmFaceMaterialsWithSdf(vrm.scene, {
    sdfTexture: faceSdfTexture,
    dualChannel: faceSdfTexture !== null,
    softness: 0.075,
    sssIntensity: 0.16,
    shadowStrength: 0.85,
  });

  return {
    vrm,
    name: displayName,
    metaVersion,
    metrics: { height, headY, chestY },
    expressionBindings,
    mtoonSnapshots,
    toggleNodes,
    accessoryEmissiveMaterial,
    vfxMorphTargets,
    faceSdfHandles,
    faceSdfTexture,
    desktopCelHandles,
    hairSpecMaskTexture,
  };
}

export function createVrmGltfLoader(renderer?: THREE.WebGLRenderer): GLTFLoader {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  attachKtx2Loader(loader, renderer);
  return loader;
}

/**
 * Loads and validates a user-selected local `.vrm` file atomically.
 * Always revokes the temporary `ObjectURL` in `finally` to avoid Safari memory leaks.
 */
export async function loadVrmFromFile(
  file: File,
  renderer?: THREE.WebGLRenderer,
): Promise<LoadedVrmAsset> {
  const headerSlice = await file.slice(0, 12).arrayBuffer();
  if (!hasGlbMagicHeader(headerSlice)) {
    throw new Error('该文件不是有效的 VRM/GLB 二进制模型（缺少 glTF 文件头）。');
  }

  const blobUrl = URL.createObjectURL(file);
  try {
    const loader = createVrmGltfLoader(renderer);
    const gltf = await loader.loadAsync(blobUrl);
    const vrm = (gltf.userData as { vrm?: VRM }).vrm;
    if (!vrm) {
      throw new Error('模型已读取，但不包含合法的 VRM 0.x / 1.0 人形扩展数据。');
    }
    return initializeNormalizedVrm(vrm, file.name, renderer);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Attempts to load the default `/models/neeko.vrm` asset if present.
 * Returns `null` silently if missing (even when Vite dev server returns SPA HTML 200 fallback).
 */
export async function tryLoadDefaultVrm(
  url = '/models/neeko.vrm',
  renderer?: THREE.WebGLRenderer,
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
      const [gltf, faceSdfTex, hairSpecMaskTex] = await Promise.all([
        loader.loadAsync(blobUrl),
        tryLoadNoColorTexture('/models/neeko_face_sdf.png'),
        tryLoadNoColorTexture('/models/neeko_hair_spec_mask.png'),
      ]);
      const vrm = (gltf.userData as { vrm?: VRM }).vrm;
      if (!vrm) {
        faceSdfTex?.dispose();
        hairSpecMaskTex?.dispose();
        return null;
      }
      return initializeNormalizedVrm(vrm, 'neeko.vrm', renderer, faceSdfTex, hairSpecMaskTex);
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
  for (let i = 0; i < asset.faceSdfHandles.length; i++) {
    asset.faceSdfHandles[i]?.dispose();
  }
  for (let i = 0; i < asset.desktopCelHandles.length; i++) {
    asset.desktopCelHandles[i]?.dispose();
  }
  asset.faceSdfTexture?.dispose();
  asset.hairSpecMaskTexture?.dispose();
  try {
    VRMUtils.deepDispose(asset.vrm.scene);
  } catch {
    // Fallback manual disposal if any sub-node throws
    asset.vrm.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          mat?.dispose();
        }
      }
    });
  }
}
