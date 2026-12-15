import {
  applyRenderingProfileToRoot,
  cloneRibbonMaterials,
  cloneTailFurMaterials,
  inspectModelMaterials,
  NEEKO_BASELINE_PROFILE,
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
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { attachKtx2Loader, BASIS_TRANSCODER_PATH } from './ktx2-loader.js';

/** Little-endian 'glTF' magic header (0x46546c67). */
const GLB_MAGIC_UINT32 = 0x46546c67;

export interface VrmModelMetrics {
  /** Total model height in meters (from grounded y=0 to top of head). */
  readonly height: number;
  /** World Y coordinate of the head bone center (meters). */
  readonly headY: number;
  /** World Y coordinate of the chest bone center (meters). */
  readonly chestY: number;
}

export interface VrmSidecarMaps {
  readonly faceSdfUrl?: string;
  readonly faceShadowMaskUrl?: string;
  readonly faceBrowMaskUrl?: string;
  readonly hairSpecMaskUrl?: string;
  readonly hairFlowMapUrl?: string;
  readonly hairStrandMaskUrl?: string;
  readonly hairShiftMapUrl?: string;
  readonly upperIlmUrl?: string;
  readonly lowerIlmUrl?: string;
}

export interface NormalizeVrmOptions {
  readonly renderer?: THREE.WebGLRenderer;
  readonly profile?: RenderingProfile;
  readonly faceSdfTexture?: THREE.Texture | null;
  readonly faceShadowMaskTexture?: THREE.Texture | null;
  readonly faceBrowMaskTexture?: THREE.Texture | null;
  readonly hairSpecMaskTexture?: THREE.Texture | null;
  readonly hairFlowMapTexture?: THREE.Texture | null;
  readonly hairStrandMaskTexture?: THREE.Texture | null;
  readonly hairShiftMapTexture?: THREE.Texture | null;
  readonly upperIlmTexture?: THREE.Texture | null;
  readonly lowerIlmTexture?: THREE.Texture | null;
  readonly faceSdfDualChannel?: boolean;
  /** Optional hook invoked before Box3 height measurement & SpringBone reset (e.g. to apply a relaxed idle pose). */
  readonly onBeforeMeasurePose?: (vrm: VRM) => void;
  /** Optional hook invoked after normalization & profile application (e.g. expression override rules, outfit nodes). */
  readonly onPostNormalize?: (vrm: VRM, metrics: VrmModelMetrics) => void;
}

export interface LoadVrmOptions
  extends Omit<
    NormalizeVrmOptions,
    | 'faceSdfTexture'
    | 'faceShadowMaskTexture'
    | 'faceBrowMaskTexture'
    | 'hairSpecMaskTexture'
    | 'hairFlowMapTexture'
    | 'hairStrandMaskTexture'
    | 'hairShiftMapTexture'
    | 'upperIlmTexture'
    | 'lowerIlmTexture'
  > {
  readonly basisPath?: string;
  readonly sidecarMaps?: VrmSidecarMaps;
  readonly displayName?: string;
}

export interface NormalizedVrmAsset {
  readonly vrm: VRM;
  readonly name: string;
  readonly metaVersion: '0' | '1';
  readonly metrics: VrmModelMetrics;
  readonly mtoonSnapshots: readonly MToonMaterialSnapshot[];
  readonly desktopCelHandles: readonly DesktopCelShaderHandle[];
  readonly faceSdfHandles: readonly FaceSdfShaderHandle[];
  readonly eyeShaderHandles?: readonly EyeShaderHandle[];
  readonly animeMaterialController?: AnimeMaterialController | null;
  readonly browThroughHandle?: BrowThroughHandle | null;
  readonly outlineHandles?: readonly OutlineDistanceHandle[];
  readonly faceSdfTexture: THREE.Texture | null;
  readonly faceShadowMaskTexture?: THREE.Texture | null;
  readonly faceBrowMaskTexture?: THREE.Texture | null;
  readonly hairSpecMaskTexture: THREE.Texture | null;
  readonly hairFlowMapTexture?: THREE.Texture | null;
  readonly hairStrandMaskTexture?: THREE.Texture | null;
  readonly hairShiftMapTexture?: THREE.Texture | null;
  readonly upperIlmTexture?: THREE.Texture | null;
  readonly lowerIlmTexture?: THREE.Texture | null;
  readonly materials: ModelMaterialInspection;
}

export interface VrmStructureInspection {
  readonly metaVersion: '0' | '1';
  readonly meshCount: number;
  readonly skinnedMeshCount: number;
  readonly primitiveCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly materials: ModelMaterialInspection;
  readonly humanoid: {
    readonly hasHumanoid: boolean;
    readonly boneCount: number;
    readonly boneNames: readonly string[];
  };
  readonly expressions: {
    readonly count: number;
    readonly names: readonly string[];
  };
  readonly springBone: {
    readonly jointCount: number;
    readonly colliderCount: number;
  };
}

const INSPECTION_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'emissiveMap',
  'shadeMultiplyTexture',
  'matcapTexture',
  'rimMultiplyTexture',
  'shadingShiftTexture',
  'outlineWidthMultiplyTexture',
  'uvAnimationMaskTexture',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'alphaMap',
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function hasGlbMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 12) return false;
  const view = new DataView(buffer, 0, 4);
  return view.getUint32(0, true) === GLB_MAGIC_UINT32;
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

export function createVrmGltfLoader(
  renderer?: THREE.WebGLRenderer,
  basisPath: string = BASIS_TRANSCODER_PATH,
): GLTFLoader {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  attachKtx2Loader(loader, renderer, basisPath);
  return loader;
}

/**
 * Loads a linear/data sidecar texture (e.g. Face SDF map or hair specular mask)
 * with `NoColorSpace` and `flipY = false`. Returns `null` safely if unavailable.
 */
export async function loadNoColorTexture(url: string): Promise<THREE.Texture | null> {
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

/**
 * Normalizes a parsed `@pixiv/three-vrm` `VRM` instance:
 * - Rotates VRM 0.x to +Z (`VRMUtils.rotateVRM0`)
 * - Combines duplicate skeletons & morphs safely
 * - Disables frustum culling on meshes
 * - Invokes optional `onBeforeMeasurePose` hook
 * - Grounds feet to `y = 0` and measures `height`, `headY`, `chestY`
 * - Resets SpringBones & sets `lookAt.autoUpdate = false`
 * - Applies `RenderingProfile` (anisotropy, MToon snapshots, DesktopCel, FaceSDF)
 * - Invokes optional `onPostNormalize` hook
 */
export function initializeNormalizedVrm(
  vrm: VRM,
  displayName: string,
  options: NormalizeVrmOptions = {},
): NormalizedVrmAsset {
  VRMUtils.rotateVRM0(vrm);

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

  vrm.scene.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.Mesh) {
      obj.frustumCulled = false;
    }
  });

  if (options.onBeforeMeasurePose) {
    options.onBeforeMeasurePose(vrm);
  }

  vrm.scene.position.set(0, 0, 0);
  vrm.scene.updateMatrixWorld(true);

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

  vrm.springBoneManager?.reset();

  if (vrm.lookAt) {
    vrm.lookAt.autoUpdate = false;
  }

  const metaVersion: '0' | '1' = vrm.meta?.metaVersion === '0' ? '0' : '1';
  const metrics: VrmModelMetrics = { height, headY, chestY };
  const profile = options.profile ?? NEEKO_BASELINE_PROFILE;
  const faceSdfTexture = options.faceSdfTexture ?? null;
  const faceShadowMaskTexture = options.faceShadowMaskTexture ?? null;
  const faceBrowMaskTexture = options.faceBrowMaskTexture ?? null;
  const hairSpecMaskTexture = options.hairSpecMaskTexture ?? null;
  const hairFlowMapTexture = options.hairFlowMapTexture ?? null;
  const hairStrandMaskTexture = options.hairStrandMaskTexture ?? null;
  const hairShiftMapTexture = options.hairShiftMapTexture ?? null;
  const upperIlmTexture = options.upperIlmTexture ?? null;
  const lowerIlmTexture = options.lowerIlmTexture ?? null;

  if (
    profile.materialRules.celExtension.enabled &&
    profile.materialRules.celExtension.animeMaterial?.enabled &&
    profile.materialRules.celExtension.animeMaterial.accessoryStylized
  ) {
    cloneRibbonMaterials(vrm.scene);
    cloneTailFurMaterials(vrm.scene);
  }

  const applied = applyRenderingProfileToRoot(
    vrm.scene,
    profile,
    {
      faceSdfTexture,
      faceShadowMaskTexture,
      faceBrowMaskTexture,
      hairSpecMaskTexture,
      hairFlowMapTexture,
      hairStrandMaskTexture,
      hairShiftMapTexture,
      upperIlmTexture,
      lowerIlmTexture,
      faceSdfDualChannel: options.faceSdfDualChannel,
    },
    options.renderer,
  );

  if (options.onPostNormalize) {
    options.onPostNormalize(vrm, metrics);
  }

  return {
    vrm,
    name: displayName,
    metaVersion,
    metrics,
    mtoonSnapshots: applied.mtoonSnapshots,
    desktopCelHandles: applied.desktopCelHandles,
    faceSdfHandles: applied.faceSdfHandles,
    eyeShaderHandles: applied.eyeShaderHandles,
    animeMaterialController: applied.animeMaterialController,
    browThroughHandle: applied.browThroughHandle,
    outlineHandles: applied.outlineHandles,
    faceSdfTexture,
    faceShadowMaskTexture,
    faceBrowMaskTexture,
    hairSpecMaskTexture,
    hairFlowMapTexture,
    hairStrandMaskTexture,
    hairShiftMapTexture,
    upperIlmTexture,
    lowerIlmTexture,
    materials: applied.inspection,
  };
}

function inferDisplayNameFromUrl(url: string): string {
  const clean = url.split('?')[0] ?? url;
  const segments = clean.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? 'model.vrm';
}

/**
 * Fetches and loads a `.vrm` asset from a URL with GLB header verification
 * and optional sidecar textures (`sidecarMaps`). Returns `null` if unavailable or invalid.
 */
export async function loadVrmFromUrl(
  url: string,
  options: LoadVrmOptions = {},
): Promise<NormalizedVrmAsset | null> {
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    if (!hasGlbMagicHeader(buffer)) {
      return null;
    }

    const blobUrl = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
    try {
      const loader = createVrmGltfLoader(options.renderer, options.basisPath);
      const [
        gltf,
        faceSdfTex,
        faceShadowMaskTex,
        faceBrowMaskTex,
        hairSpecMaskTex,
        hairFlowMapTex,
        hairStrandMaskTex,
        hairShiftMapTex,
        upperIlmTex,
        lowerIlmTex,
      ] = await Promise.all([
        loader.loadAsync(blobUrl),
        options.sidecarMaps?.faceSdfUrl
          ? loadNoColorTexture(options.sidecarMaps.faceSdfUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.faceShadowMaskUrl
          ? loadNoColorTexture(options.sidecarMaps.faceShadowMaskUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.faceBrowMaskUrl
          ? loadNoColorTexture(options.sidecarMaps.faceBrowMaskUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.hairSpecMaskUrl
          ? loadNoColorTexture(options.sidecarMaps.hairSpecMaskUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.hairFlowMapUrl
          ? loadNoColorTexture(options.sidecarMaps.hairFlowMapUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.hairStrandMaskUrl
          ? loadNoColorTexture(options.sidecarMaps.hairStrandMaskUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.hairShiftMapUrl
          ? loadNoColorTexture(options.sidecarMaps.hairShiftMapUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.upperIlmUrl
          ? loadNoColorTexture(options.sidecarMaps.upperIlmUrl)
          : Promise.resolve(null),
        options.sidecarMaps?.lowerIlmUrl
          ? loadNoColorTexture(options.sidecarMaps.lowerIlmUrl)
          : Promise.resolve(null),
      ]);
      const vrm = (gltf.userData as { vrm?: VRM }).vrm;
      if (!vrm) {
        faceSdfTex?.dispose();
        faceShadowMaskTex?.dispose();
        faceBrowMaskTex?.dispose();
        hairSpecMaskTex?.dispose();
        hairFlowMapTex?.dispose();
        hairStrandMaskTex?.dispose();
        hairShiftMapTex?.dispose();
        upperIlmTex?.dispose();
        lowerIlmTex?.dispose();
        return null;
      }
      return initializeNormalizedVrm(vrm, options.displayName ?? inferDisplayNameFromUrl(url), {
        ...options,
        faceSdfTexture: faceSdfTex,
        faceShadowMaskTexture: faceShadowMaskTex,
        faceBrowMaskTexture: faceBrowMaskTex,
        hairSpecMaskTexture: hairSpecMaskTex,
        hairFlowMapTexture: hairFlowMapTex,
        hairStrandMaskTexture: hairStrandMaskTex,
        hairShiftMapTexture: hairShiftMapTex,
        upperIlmTexture: upperIlmTex,
        lowerIlmTexture: lowerIlmTex,
      });
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    return null;
  }
}

/**
 * Loads and validates a user-selected local `.vrm` file atomically.
 * Always revokes the temporary `ObjectURL` in `finally`.
 */
export async function loadVrmFromFile(
  file: File,
  options: LoadVrmOptions = {},
): Promise<NormalizedVrmAsset> {
  const headerSlice = await file.slice(0, 12).arrayBuffer();
  if (!hasGlbMagicHeader(headerSlice)) {
    throw new Error('该文件不是有效的 VRM/GLB 二进制模型（缺少 glTF 文件头）。');
  }

  const blobUrl = URL.createObjectURL(file);
  try {
    const loader = createVrmGltfLoader(options.renderer, options.basisPath);
    const [
      gltf,
      faceSdfTex,
      faceShadowMaskTex,
      faceBrowMaskTex,
      hairSpecMaskTex,
      hairFlowMapTex,
      hairStrandMaskTex,
      hairShiftMapTex,
      upperIlmTex,
      lowerIlmTex,
    ] = await Promise.all([
      loader.loadAsync(blobUrl),
      options.sidecarMaps?.faceSdfUrl
        ? loadNoColorTexture(options.sidecarMaps.faceSdfUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.faceShadowMaskUrl
        ? loadNoColorTexture(options.sidecarMaps.faceShadowMaskUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.faceBrowMaskUrl
        ? loadNoColorTexture(options.sidecarMaps.faceBrowMaskUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.hairSpecMaskUrl
        ? loadNoColorTexture(options.sidecarMaps.hairSpecMaskUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.hairFlowMapUrl
        ? loadNoColorTexture(options.sidecarMaps.hairFlowMapUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.hairStrandMaskUrl
        ? loadNoColorTexture(options.sidecarMaps.hairStrandMaskUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.hairShiftMapUrl
        ? loadNoColorTexture(options.sidecarMaps.hairShiftMapUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.upperIlmUrl
        ? loadNoColorTexture(options.sidecarMaps.upperIlmUrl)
        : Promise.resolve(null),
      options.sidecarMaps?.lowerIlmUrl
        ? loadNoColorTexture(options.sidecarMaps.lowerIlmUrl)
        : Promise.resolve(null),
    ]);
    const vrm = (gltf.userData as { vrm?: VRM }).vrm;
    if (!vrm) {
      faceSdfTex?.dispose();
      faceShadowMaskTex?.dispose();
      faceBrowMaskTex?.dispose();
      hairSpecMaskTex?.dispose();
      hairFlowMapTex?.dispose();
      hairStrandMaskTex?.dispose();
      hairShiftMapTex?.dispose();
      upperIlmTex?.dispose();
      lowerIlmTex?.dispose();
      throw new Error('模型已读取，但不包含合法的 VRM 0.x / 1.0 人形扩展数据。');
    }
    return initializeNormalizedVrm(vrm, options.displayName ?? file.name, {
      ...options,
      faceSdfTexture: faceSdfTex,
      faceShadowMaskTexture: faceShadowMaskTex,
      faceBrowMaskTexture: faceBrowMaskTex,
      hairSpecMaskTexture: hairSpecMaskTex,
      hairFlowMapTexture: hairFlowMapTex,
      hairStrandMaskTexture: hairStrandMaskTex,
      hairShiftMapTexture: hairShiftMapTex,
      upperIlmTexture: upperIlmTex,
      lowerIlmTexture: lowerIlmTex,
    });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Produces a structured inspection summary of a VRM model:
 * meshes, skinned meshes, primitives, materials, unique textures,
 * humanoid bones, expressions, and spring bone joints/colliders.
 */
export function inspectVrmStructure(vrm: VRM): VrmStructureInspection {
  let meshCount = 0;
  let skinnedMeshCount = 0;
  let primitiveCount = 0;
  const seenTextures = new Set<THREE.Texture>();

  vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshCount += 1;
    if (obj instanceof THREE.SkinnedMesh) {
      skinnedMeshCount += 1;
    }

    const geom = obj.geometry;
    const groups = geom?.groups;
    primitiveCount += Array.isArray(obj.material) && groups && groups.length > 0 ? groups.length : 1;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as unknown as Record<string, unknown> | undefined;
      if (!mat) continue;
      for (const slot of INSPECTION_TEXTURE_SLOTS) {
        const tex = mat[slot];
        if (tex instanceof THREE.Texture) {
          seenTextures.add(tex);
        }
      }
    }
  });

  const materials = inspectModelMaterials(vrm.scene);

  const rawBonesRecord = vrm.humanoid?.humanBones as Record<string, unknown> | undefined;
  const boneNames = rawBonesRecord
    ? Object.entries(rawBonesRecord)
        .filter(([, bone]) => bone !== undefined && bone !== null)
        .map(([name]) => name)
        .sort()
    : [];

  const expressionMap = vrm.expressionManager?.expressionMap;
  const expressionNames = expressionMap ? Object.keys(expressionMap).sort() : [];

  const springJointCount = vrm.springBoneManager?.joints?.size ?? 0;
  const springColliderCount = vrm.springBoneManager?.colliders?.length ?? 0;

  return {
    metaVersion: vrm.meta?.metaVersion === '0' ? '0' : '1',
    meshCount,
    skinnedMeshCount,
    primitiveCount,
    materialCount: materials.total,
    textureCount: seenTextures.size,
    materials,
    humanoid: {
      hasHumanoid: Boolean(vrm.humanoid),
      boneCount: boneNames.length,
      boneNames,
    },
    expressions: {
      count: expressionNames.length,
      names: expressionNames,
    },
    springBone: {
      jointCount: springJointCount,
      colliderCount: springColliderCount,
    },
  };
}

/**
 * Strictly disposes all shader handles, sidecar textures, GPU geometries,
 * materials, and textures owned by a normalized VRM asset.
 */
export function disposeNormalizedVrm(asset: NormalizedVrmAsset | null | undefined): void {
  if (!asset) return;
  asset.browThroughHandle?.dispose();
  if (asset.outlineHandles) {
    for (let i = 0; i < asset.outlineHandles.length; i++) {
      asset.outlineHandles[i]?.dispose();
    }
  }
  asset.animeMaterialController?.dispose();
  if (asset.eyeShaderHandles) {
    for (let i = 0; i < asset.eyeShaderHandles.length; i++) {
      asset.eyeShaderHandles[i]?.dispose();
    }
  }
  for (let i = 0; i < asset.faceSdfHandles.length; i++) {
    asset.faceSdfHandles[i]?.dispose();
  }
  for (let i = 0; i < asset.desktopCelHandles.length; i++) {
    asset.desktopCelHandles[i]?.dispose();
  }
  asset.faceSdfTexture?.dispose();
  asset.faceShadowMaskTexture?.dispose();
  asset.faceBrowMaskTexture?.dispose();
  asset.hairSpecMaskTexture?.dispose();
  asset.hairFlowMapTexture?.dispose();
  asset.hairStrandMaskTexture?.dispose();
  asset.hairShiftMapTexture?.dispose();
  asset.upperIlmTexture?.dispose();
  asset.lowerIlmTexture?.dispose();
  try {
    VRMUtils.deepDispose(asset.vrm.scene);
  } catch {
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
