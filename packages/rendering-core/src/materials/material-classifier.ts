import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { RenderingProfile } from '../rendering-profile.js';
import {
  attachAnimeMaterialToRoot,
  createAnimeMaterialController,
  syncAnimeMaterialController,
  type AnimeMaterialController,
} from '../shaders/anime-material-shader.js';
import {
  setupBrowThroughBangs,
  type BrowThroughHandle,
} from '../shaders/brow-through-shader.js';
import {
  applyDesktopCelHairSpecScale,
  patchVrmDesktopCelMaterials,
  patchVrmOutlineMaterials,
  type DesktopCelShaderHandle,
  type OutlineDistanceHandle,
} from '../shaders/desktop-cel-shader.js';
import {
  patchVrmEyeMaterials,
  type EyeShaderHandle,
} from '../shaders/eye-shader.js';
import {
  patchVrmFaceMaterialsWithSdf,
  type FaceSdfShaderHandle,
} from '../shaders/face-sdf-shader.js';

export interface LookTuning {
  /** Color temperature offset in [-1, 1] (-1 cooler, +1 warmer). */
  warmthOffset: number;
  /** Ambient + key brightness multiplier in [0.5, 1.5]. */
  brightnessMultiplier: number;
  /** Rim light intensity multiplier in [0, 2]. */
  rimLightIntensity: number;
  /** MToon shade softness shift in [-0.5, 0.5] (negative sharper, positive softer). */
  shadeSoftnessOffset: number;
}

export interface MToonMaterialSnapshot {
  readonly material: MToonMaterial;
  readonly baseRimColor: THREE.Color;
  readonly baseRimLift: number;
  readonly baseRimFresnelPower: number;
  readonly baseShadingShift: number;
  readonly baseShadingToony: number;
}

export type ClassifiedMaterialKind = 'mtoon' | 'pbr' | 'unlit' | 'other';
export type MaterialAlphaMode = 'OPAQUE' | 'MASK' | 'BLEND';

export interface MaterialSlotSummary {
  readonly name: string;
  readonly kind: ClassifiedMaterialKind;
  readonly isOutline: boolean;
  readonly alphaMode: MaterialAlphaMode;
  readonly textureSlots: readonly string[];
}

export interface ModelMaterialInspection {
  readonly total: number;
  readonly mtoon: number;
  readonly pbr: number;
  readonly unlit: number;
  readonly other: number;
  readonly materials: readonly MaterialSlotSummary[];
}

export interface SidecarTextures {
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
}

export interface AppliedRenderingProfileResult {
  readonly mtoonSnapshots: readonly MToonMaterialSnapshot[];
  readonly desktopCelHandles: readonly DesktopCelShaderHandle[];
  readonly faceSdfHandles: readonly FaceSdfShaderHandle[];
  readonly eyeShaderHandles: readonly EyeShaderHandle[];
  readonly animeMaterialController: AnimeMaterialController | null;
  readonly browThroughHandle: BrowThroughHandle | null;
  readonly outlineHandles: readonly OutlineDistanceHandle[];
  readonly inspection: ModelMaterialInspection;
}

const TEXTURE_SLOT_KEYS = [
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

const ANISOTROPY_SLOT_KEYS = [
  'map',
  'normalMap',
  'matcapTexture',
  'shadeMultiplyTexture',
  'emissiveMap',
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function isMToonMaterial(material: THREE.Material): material is MToonMaterial {
  return 'isMToonMaterial' in material && (material as { isMToonMaterial?: unknown }).isMToonMaterial === true;
}

export function isPbrMaterial(
  material: THREE.Material,
): material is THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial {
  if (isMToonMaterial(material)) return false;
  const candidate = material as {
    isMeshStandardMaterial?: unknown;
    isMeshPhysicalMaterial?: unknown;
  };
  return candidate.isMeshStandardMaterial === true || candidate.isMeshPhysicalMaterial === true;
}

export function isUnlitMaterial(material: THREE.Material): material is THREE.MeshBasicMaterial {
  if (isMToonMaterial(material)) return false;
  return (material as { isMeshBasicMaterial?: unknown }).isMeshBasicMaterial === true;
}

export function classifyMaterialKind(material: THREE.Material): ClassifiedMaterialKind {
  if (isMToonMaterial(material)) return 'mtoon';
  if (isPbrMaterial(material)) return 'pbr';
  if (isUnlitMaterial(material)) return 'unlit';
  return 'other';
}

function resolveAlphaMode(material: THREE.Material): MaterialAlphaMode {
  if (material.transparent) return 'BLEND';
  if (typeof material.alphaTest === 'number' && material.alphaTest > 0) return 'MASK';
  return 'OPAQUE';
}

export function snapshotMToonMaterials(root: THREE.Object3D): MToonMaterialSnapshot[] {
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
  tuning: Pick<LookTuning, 'rimLightIntensity' | 'shadeSoftnessOffset'>,
  rimTintRgb: readonly [number, number, number],
): void {
  const rimMult = clamp(tuning.rimLightIntensity, 0, 2);
  const shadeDelta = clamp(tuning.shadeSoftnessOffset, -0.5, 0.5);

  for (let i = 0; i < snapshots.length; i++) {
    const snap = snapshots[i]!;
    const mat = snap.material;

    const baseBrightness = Math.max(
      snap.baseRimColor.r,
      snap.baseRimColor.g,
      snap.baseRimColor.b,
    );
    if (baseBrightness < 0.04 && rimMult > 1.02) {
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

export function applyVrmTextureAnisotropy(
  root: THREE.Object3D,
  renderer?: THREE.WebGLRenderer,
  maxAnisotropyCap = 8,
): void {
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 0;
  if (maxAniso <= 1) return;
  const targetAniso = Math.min(Math.max(1, maxAnisotropyCap), maxAniso);
  const seen = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as unknown as Record<string, unknown> | undefined;
      if (!mat) continue;
      for (const key of ANISOTROPY_SLOT_KEYS) {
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

/**
 * Inspects all unique materials under `root`, classifying MToon / PBR / Unlit / Other,
 * alpha mode, and populated texture slots.
 */
export function inspectModelMaterials(root: THREE.Object3D): ModelMaterialInspection {
  const seen = new Set<THREE.Material>();
  const summaries: MaterialSlotSummary[] = [];
  let mtoon = 0;
  let pbr = 0;
  let unlit = 0;
  let other = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i];
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);

      const kind = classifyMaterialKind(mat);
      if (kind === 'mtoon') mtoon += 1;
      else if (kind === 'pbr') pbr += 1;
      else if (kind === 'unlit') unlit += 1;
      else other += 1;

      const matRecord = mat as unknown as Record<string, unknown>;
      const textureSlots: string[] = [];
      for (const key of TEXTURE_SLOT_KEYS) {
        if (matRecord[key] instanceof THREE.Texture) {
          textureSlots.push(key);
        }
      }

      summaries.push({
        name: mat.name || '(unnamed)',
        kind,
        isOutline: isMToonMaterial(mat) ? mat.isOutline === true : false,
        alphaMode: resolveAlphaMode(mat),
        textureSlots,
      });
    }
  });

  return {
    total: summaries.length,
    mtoon,
    pbr,
    unlit,
    other,
    materials: summaries,
  };
}

/**
 * Applies a `RenderingProfile` to a model root:
 * - Anisotropy on texture slots
 * - MToon snapshot + non-destructive MToon tuning
 * - Optional DesktopCel + Face SDF shader extensions on MToon materials
 * - Optional PBR overrides strictly on non-MToon PBR materials (NEVER writing `roughness`/`metalness` to `MToonMaterial`)
 */
export function applyRenderingProfileToRoot(
  root: THREE.Object3D,
  profile: RenderingProfile,
  sidecarTextures: SidecarTextures = {},
  renderer?: THREE.WebGLRenderer,
): AppliedRenderingProfileResult {
  const { materialRules } = profile;

  applyVrmTextureAnisotropy(root, renderer, materialRules.maxAnisotropy);

  const mtoonSnapshots = snapshotMToonMaterials(root);
  if (
    mtoonSnapshots.length > 0 &&
    (materialRules.mtoonTuning.rimLightIntensity !== 1 ||
      materialRules.mtoonTuning.shadeSoftnessOffset !== 0)
  ) {
    applyLookTuningToMToonSnapshots(mtoonSnapshots, materialRules.mtoonTuning, [1, 1, 1]);
  }

  let desktopCelHandles: DesktopCelShaderHandle[] = [];
  let faceSdfHandles: FaceSdfShaderHandle[] = [];
  let eyeShaderHandles: EyeShaderHandle[] = [];
  let animeMaterialController: AnimeMaterialController | null = null;
  let browThroughHandle: BrowThroughHandle | null = null;
  let outlineHandles: OutlineDistanceHandle[] = [];

  if (materialRules.celExtension.enabled) {
    desktopCelHandles = patchVrmDesktopCelMaterials(
      root,
      sidecarTextures.hairSpecMaskTexture ?? null,
      { useKeyFilter: materialRules.celExtension.useKeyFilter },
    );
    applyDesktopCelHairSpecScale(
      desktopCelHandles,
      materialRules.celExtension.hairSpecScale ?? 1,
    );

    if (materialRules.celExtension.faceSdf.enabled) {
      const faceSdfTex = sidecarTextures.faceSdfTexture ?? null;
      faceSdfHandles = patchVrmFaceMaterialsWithSdf(root, {
        sdfTexture: faceSdfTex,
        dualChannel: sidecarTextures.faceSdfDualChannel ?? faceSdfTex !== null,
        softness: materialRules.celExtension.faceSdf.softness,
        sssIntensity: materialRules.celExtension.faceSdf.sssIntensity,
        shadowStrength: materialRules.celExtension.faceSdf.shadowStrength,
        sssOuterColor: materialRules.celExtension.faceSdf.sssOuterHex,
        sssInnerColor: materialRules.celExtension.faceSdf.sssInnerHex,
        shadowMaskTexture: sidecarTextures.faceShadowMaskTexture ?? null,
        maskStrength: materialRules.celExtension.faceSdf.maskStrength,
        bangShadowStrength: materialRules.celExtension.faceSdf.bangShadowStrength,
        horizontalProj: materialRules.celExtension.faceSdf.horizontalProj,
      });
    }

    if (materialRules.celExtension.animeMaterial?.enabled) {
      animeMaterialController = createAnimeMaterialController();
      attachAnimeMaterialToRoot(root, animeMaterialController);
      syncAnimeMaterialController(animeMaterialController, materialRules.celExtension.animeMaterial, {
        hairFlowMap: sidecarTextures.hairFlowMapTexture ?? null,
        hairStrandMask: sidecarTextures.hairStrandMaskTexture ?? null,
        hairShiftMap: sidecarTextures.hairShiftMapTexture ?? null,
        upperIlmMap: sidecarTextures.upperIlmTexture ?? null,
        lowerIlmMap: sidecarTextures.lowerIlmTexture ?? null,
      });
    }

    eyeShaderHandles = patchVrmEyeMaterials(root, materialRules.celExtension.eyeShader);

    if (materialRules.celExtension.browThrough?.enabled) {
      browThroughHandle = setupBrowThroughBangs(
        root,
        sidecarTextures.faceBrowMaskTexture ?? null,
        materialRules.celExtension.browThrough,
      );
    }

    if (materialRules.celExtension.outlineDistanceAdaptive) {
      outlineHandles = patchVrmOutlineMaterials(root, true);
    }
  }

  if (materialRules.pbrOverrides) {
    const { envMapIntensity, roughnessScale, metalnessScale } = materialRules.pbrOverrides;
    const seenPbr = new Set<THREE.Material>();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        // Guardrail: strictly skip MToonMaterial — never write roughness/metalness to MToon
        if (!mat || isMToonMaterial(mat) || !isPbrMaterial(mat) || seenPbr.has(mat)) continue;
        seenPbr.add(mat);
        if (envMapIntensity !== undefined) {
          mat.envMapIntensity = envMapIntensity;
        }
        if (roughnessScale !== undefined) {
          mat.roughness = clamp(mat.roughness * roughnessScale, 0, 1);
        }
        if (metalnessScale !== undefined) {
          mat.metalness = clamp(mat.metalness * metalnessScale, 0, 1);
        }
      }
    });
  }

  const inspection = inspectModelMaterials(root);

  return {
    mtoonSnapshots,
    desktopCelHandles,
    faceSdfHandles,
    eyeShaderHandles,
    animeMaterialController,
    browThroughHandle,
    outlineHandles,
    inspection,
  };
}
