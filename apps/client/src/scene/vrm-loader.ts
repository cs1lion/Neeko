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
  patchCleanAnimeSkinShader,
  patchCleanClothShader,
  patchClothIridescenceShader,
  patchEyeSparkleShader,
  patchHairAngelRingShader,
  patchSkinVolumeShader,
} from './vrm/anime-material-shader.js';
import {
  createProceduralFaceSdfTexture,
  patchVrmFaceMaterialsWithSdf,
  setFaceSdfTexture,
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

export type MToonMaterialCategory = 'skin' | 'hair' | 'eye' | 'cloth' | 'accessory';

export interface MToonMaterialSnapshot {
  readonly material: MToonMaterial;
  readonly category: MToonMaterialCategory;
  readonly baseRimColor: THREE.Color;
  readonly baseRimLift: number;
  readonly baseRimFresnelPower: number;
  readonly baseShadingShift: number;
  readonly baseShadingToony: number;
  readonly baseShadeColor: THREE.Color;
  readonly baseGiEqualization: number;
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
  readonly ownedFaceSdfTexture: THREE.Texture | null;
  readonly mouthCavityMeshes: readonly THREE.Object3D[];
  readonly eyelashGroup: THREE.Object3D | null;
  readonly eyelashRestY: number;
}

const MOUTH_CAVITY_MAT_RE = /(tongue|teeth|tooth|mouthinner)/i;
const LIP_RIM_MAT_RE = /(liprim|lip_rim)/i;

/**
 * Smoothly slims rounded AI/Tripo lower-cheek fullness ("baby fat") into a sleek
 * 2D anime V-line jawline while keeping chin tip, lips, eyes, and ears 100% untouched
 * so all facial morph targets remain artifact-free.
 */
function sculptAnimeLowerCheekVLine(mesh: THREE.Mesh): void {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  if (!posAttr || posAttr.count < 256) return;

  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return;

  const minY = bb.min.y;
  const yStart = minY + 0.005; // ~1.404 (above chin tip)
  const yEnd = minY + 0.065; // ~1.464 (strictly below eyes)
  const ySpan = yEnd - yStart;
  const zMin = bb.min.z + (bb.max.z - bb.min.z) * 0.3;

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const absX = Math.abs(x);

    if (y <= yStart || y >= yEnd || absX <= 0.018 || z <= zMin) continue;

    // Smooth raised-cosine vertical envelope peaking at lower cheek (~1.428)
    const uY = (y - yStart) / ySpan;
    const yWeight = Math.sin(uY * Math.PI);
    const yBell = yWeight * yWeight;

    // Zero weight near lips (|x| <= 0.018), full weight across outer cheek (|x| >= 0.042)
    const xRamp = clamp((absX - 0.018) / 0.024, 0, 1);
    const xWeight = xRamp * xRamp * (3 - 2 * xRamp);

    // Front facial hemisphere mask
    const zRamp = clamp((z - zMin) / 0.055, 0, 1);
    const w = yBell * xWeight * zRamp;
    if (w <= 1e-4) continue;

    const nextX = x * (1 - 0.085 * w);
    const zPuff = clamp((absX - 0.034) / 0.03, 0, 1);
    const nextZ = z - 0.0042 * w * zPuff;
    posAttr.setXYZ(i, nextX, y, nextZ);
  }
  posAttr.needsUpdate = true;
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
}

/**
 * Honkai / Wuthering Waves style Spherical Face Normal Transfer:
 * Blends noisy vertex normals on Tripo/AI-sculpted face meshes toward a smooth
 * head-centered ellipsoid normal so cheek, nose, and jawline cel-shading stays
 * porcelain-smooth from front, 3/4, and side angles.
 */
function smoothAnimeFaceNormals(mesh: THREE.Mesh): void {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  const normAttr = geom.getAttribute('normal');
  if (!posAttr || !normAttr || posAttr.count < 64) return;

  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return;

  const cx = (bb.min.x + bb.max.x) * 0.5;
  const height = Math.max(0.05, bb.max.y - bb.min.y);
  const depth = Math.max(0.05, bb.max.z - bb.min.z);
  const cy = bb.min.y + height * 0.42;
  const cz = bb.min.z + depth * 0.32;

  const invRx = 1 / Math.max(0.04, (bb.max.x - bb.min.x) * 0.52);
  const invRy = 1 / Math.max(0.05, height * 0.56);
  const invRz = 1 / Math.max(0.04, depth * 0.55);

  const blend = 0.72;
  for (let i = 0; i < posAttr.count; i++) {
    const px = posAttr.getX(i);
    const py = posAttr.getY(i);
    const pz = posAttr.getZ(i);

    let sx = (px - cx) * invRx;
    let sy = (py - cy) * invRy;
    let sz = (pz - cz) * invRz;
    const sLen = Math.hypot(sx, sy, sz);
    if (sLen < 1e-5) continue;
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;

    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);
    // Concentrate smoothing on front/side facial hemisphere so ears & neck stay crisp
    const frontMask = clamp((sz + 0.15) * 1.15, 0.25, 1.0);
    const w = blend * frontMask;

    let rx = nx * (1 - w) + sx * w;
    let ry = ny * (1 - w) + sy * w;
    let rz = nz * (1 - w) + sz * w;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen > 1e-5) {
      rx /= rLen;
      ry /= rLen;
      rz /= rLen;
      normAttr.setXYZ(i, rx, ry, rz);
    }
  }
  normAttr.needsUpdate = true;
}

/**
 * Attaches a single lightweight, color-harmonized BackSide MToon outline mesh
 * strictly to the OUTER face jawline/cheek silhouette (+1 DC) while masking out
 * the front mouth, lip seam, nose, and eye socket triangles so zero extra dark
 * lines ever appear around the mouth or eyes.
 */
function attachFaceAnimeOutline(faceMesh: THREE.Mesh, baseMat: MToonMaterial): void {
  if (!faceMesh.parent) return;
  const srcGeom = faceMesh.geometry;
  const posAttr = srcGeom.getAttribute('position');
  const srcIndex = srcGeom.getIndex();
  if (!posAttr || !srcIndex) return;

  srcGeom.computeBoundingBox();
  const bb = srcGeom.boundingBox;
  if (!bb) return;

  const zFrontCutoff = bb.min.z + (bb.max.z - bb.min.z) * 0.56;
  const yInnerMin = bb.min.y + 0.01;
  const yInnerMax = bb.min.y + 0.145;
  const xInnerHalf = 0.068;

  const filteredIndices: number[] = [];
  for (let i = 0; i < srcIndex.count; i += 3) {
    const a = srcIndex.getX(i);
    const b = srcIndex.getX(i + 1);
    const c = srcIndex.getX(i + 2);
    const cx = (posAttr.getX(a) + posAttr.getX(b) + posAttr.getX(c)) / 3;
    const cy = (posAttr.getY(a) + posAttr.getY(b) + posAttr.getY(c)) / 3;
    const cz = (posAttr.getZ(a) + posAttr.getZ(b) + posAttr.getZ(c)) / 3;
    // Drop front inner facial triangles (mouth/lips/nostrils/eye sockets) so outline never draws extra lines on the face
    if (cz > zFrontCutoff && Math.abs(cx) < xInnerHalf && cy > yInnerMin && cy < yInnerMax) {
      continue;
    }
    filteredIndices.push(a, b, c);
  }
  if (filteredIndices.length < 3) return;

  const outlineGeom = srcGeom.clone();
  outlineGeom.setIndex(filteredIndices);

  const outlineMat = new MToonMaterial({
    isOutline: true,
    side: THREE.BackSide,
    outlineWidthMode: 'worldCoordinates',
    outlineWidthFactor: 0.0008,
    outlineColorFactor: new THREE.Color('#886066'),
    outlineLightingMixFactor: 0.45,
    color: baseMat.color.clone(),
    shadeColorFactor: baseMat.shadeColorFactor.clone(),
    map: baseMat.map ?? undefined,
  });
  outlineMat.name = `${baseMat.name}_AnimeOutline`;

  let outlineMesh: THREE.Mesh;
  if (faceMesh instanceof THREE.SkinnedMesh) {
    const skinned = new THREE.SkinnedMesh(outlineGeom, outlineMat);
    skinned.bind(faceMesh.skeleton, faceMesh.bindMatrix);
    if (faceMesh.morphTargetInfluences) {
      skinned.morphTargetInfluences = faceMesh.morphTargetInfluences;
    }
    if (faceMesh.morphTargetDictionary) {
      skinned.morphTargetDictionary = faceMesh.morphTargetDictionary;
    }
    outlineMesh = skinned;
  } else {
    outlineMesh = new THREE.Mesh(outlineGeom, outlineMat);
  }
  outlineMesh.name = `${faceMesh.name}_AnimeOutline`;
  outlineMesh.position.copy(faceMesh.position);
  outlineMesh.quaternion.copy(faceMesh.quaternion);
  outlineMesh.scale.copy(faceMesh.scale);
  outlineMesh.frustumCulled = false;
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;
  faceMesh.parent.add(outlineMesh);
}

const FACE_FEATURE_SIBLING_RE = /(sclera|pupil|lip|mouth|teeth|tongue|iris)/;

export function classifyMToonMaterial(
  material: MToonMaterial,
  meshName = '',
  hasFaceFeatureSiblings = false,
): MToonMaterialCategory {
  const name = material.name.toLowerCase();
  if (/(eye|iris|sclera|pupil|highlight|eyelash|eyebrow|eyeline|facebrow)/i.test(name)) {
    return 'eye';
  }
  if (/(hair|ahoge|bang|ponytail|twin|ear_fur|cat_ear)/.test(name)) {
    return 'hair';
  }
  if (/(skin|face|body_00_skin|neck|hand|leg_skin)/.test(name)) {
    return 'skin';
  }
  if (/(lip|mouth|teeth|tooth|tongue)/.test(name)) {
    return 'skin';
  }
  if (/(accessor|glass|headphone|badge|metal|ribbon|pin|ring|bell|collar|horn|wing|tail)/.test(name)) {
    return 'accessory';
  }
  // Fallback heuristics for Tripo / generic Blender-exported head meshes (e.g. tripo_mat_*)
  if (meshName.toLowerCase().includes('head')) {
    const shade = material.shadeColorFactor;
    if (hasFaceFeatureSiblings || (shade.r > shade.b + 0.04 && shade.r > 0.72)) {
      return 'skin';
    }
    return 'hair';
  }
  return 'cloth';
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
    const hasFaceFeatureSiblings = rawMats.some(
      (m) => m && FACE_FEATURE_SIBLING_RE.test(m.name.toLowerCase()),
    );
    for (let i = 0; i < rawMats.length; i++) {
      const mat = rawMats[i];
      if (!mat || !isMToonMaterial(mat)) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      seen.add(mat);
      snapshots.push({
        material: mat,
        category: classifyMToonMaterial(mat, obj.name, hasFaceFeatureSiblings),
        baseRimColor: mat.parametricRimColorFactor.clone(),
        baseRimLift: mat.parametricRimLiftFactor,
        baseRimFresnelPower: mat.parametricRimFresnelPowerFactor,
        baseShadingShift: mat.shadingShiftFactor,
        baseShadingToony: mat.shadingToonyFactor,
        baseShadeColor: mat.shadeColorFactor.clone(),
        baseGiEqualization: mat.giEqualizationFactor,
      });
    }
  });

  return snapshots;
}

/**
 * Non-destructively applies LookTuning offsets on top of each MToon material's
 * original load-time snapshot with category-aware shading rules (skin / hair / eye / cloth / accessory).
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

    // Category-specific multipliers keep skin clean, eyes razor-sharp, and hair/accessories luminous
    const rimScale =
      snap.category === 'eye'
        ? 0.25
        : snap.category === 'skin'
          ? 0.48
          : snap.category === 'hair'
            ? 1.15
            : snap.category === 'accessory'
              ? 1.1
              : 0.95;
    const effectiveRimMult = rimMult * rimScale;

    // Blend original rim color with ambient mood rim tint and scale cleanly
    const baseBrightness = Math.max(
      snap.baseRimColor.r,
      snap.baseRimColor.g,
      snap.baseRimColor.b,
    );
    if (baseBrightness < 0.04 && snap.category !== 'eye') {
      // Model authored with zero rim color: synthesize controlled category-aware silhouette rim
      // so dark blue-violet hair and holographic jacket separate crisply from the cyber room
      const defaultBoost =
        snap.category === 'hair'
          ? 0.34
          : snap.category === 'cloth'
            ? 0.22
            : snap.category === 'accessory'
              ? 0.36
              : 0.0;
      const sliderBoost =
        rimMult > 1.02 ? (rimMult - 1) * (snap.category === 'skin' ? 0.18 : 0.42) : 0;
      const boost = defaultBoost * rimMult + sliderBoost;
      if (boost > 0.005) {
        const rimR = snap.category === 'hair' ? 0.44 : rimTintRgb[0];
        const rimG = snap.category === 'hair' ? 0.58 : rimTintRgb[1];
        const rimB = snap.category === 'hair' ? 1.0 : rimTintRgb[2];
        mat.parametricRimColorFactor.setRGB(
          clamp(rimR * boost, 0, 2),
          clamp(rimG * boost, 0, 2),
          clamp(rimB * boost, 0, 2),
        );
        mat.parametricRimFresnelPowerFactor = snap.category === 'hair' ? 4.0 : 4.4;
        mat.parametricRimLiftFactor = clamp(
          snap.baseRimLift + (snap.category === 'hair' ? 0.08 : 0.04) + sliderBoost * 0.18,
          0,
          snap.category === 'skin' ? 0.35 : 0.7,
        );
      } else {
        mat.parametricRimColorFactor.setRGB(0, 0, 0);
        mat.parametricRimLiftFactor = snap.baseRimLift;
      }
    } else {
      const tintWeight = snap.category === 'skin' ? 0.14 : 0.25;
      const keepWeight = 1 - tintWeight;
      mat.parametricRimColorFactor.setRGB(
        clamp(snap.baseRimColor.r * effectiveRimMult * (keepWeight + rimTintRgb[0] * tintWeight), 0, 2),
        clamp(snap.baseRimColor.g * effectiveRimMult * (keepWeight + rimTintRgb[1] * tintWeight), 0, 2),
        clamp(snap.baseRimColor.b * effectiveRimMult * (keepWeight + rimTintRgb[2] * tintWeight), 0, 2),
      );
      mat.parametricRimLiftFactor = clamp(
        snap.baseRimLift + (rimMult - 1) * (snap.category === 'skin' ? 0.03 : 0.08),
        -0.2,
        snap.category === 'skin' ? 0.45 : 0.8,
      );
    }

    if (snap.category === 'eye') {
      // Keep iris/sclera/highlight shading crisp and free of room haze
      mat.shadingToonyFactor = snap.baseShadingToony;
      mat.shadingShiftFactor = snap.baseShadingShift;
      mat.giEqualizationFactor = snap.baseGiEqualization;
      mat.shadeColorFactor.copy(snap.baseShadeColor);
    } else {
      const softWeight = snap.category === 'skin' ? 0.65 : 1.0;
      const categoryShiftBias =
        snap.category === 'skin'
          ? 0.1
          : snap.category === 'hair'
            ? 0.06
            : snap.category === 'cloth'
              ? 0.05
              : 0;
      const categoryToonyFloor =
        snap.category === 'hair'
          ? 0.9
          : snap.category === 'cloth'
            ? 0.88
            : snap.category === 'skin'
              ? 0.82
              : snap.baseShadingToony;
      const baseToony = Math.max(snap.baseShadingToony, categoryToonyFloor);
      mat.shadingToonyFactor = clamp(baseToony - shadeDelta * 0.85 * softWeight, 0.05, 1);
      mat.shadingShiftFactor = clamp(
        snap.baseShadingShift + categoryShiftBias + shadeDelta * 0.25 * softWeight,
        -1,
        1,
      );
      // Keep GI equalization disciplined so shadows stay deeply colored instead of milky gray
      const maxGi =
        snap.category === 'hair'
          ? 0.22
          : snap.category === 'skin'
            ? 0.26
            : snap.category === 'cloth'
              ? 0.26
              : 0.42;
      mat.giEqualizationFactor = Math.min(snap.baseGiEqualization, maxGi);

      if (snap.category === 'hair') {
        // Purify hair shadow into deep indigo-violet instead of muddy gray-blue
        mat.shadeColorFactor.setRGB(
          clamp(snap.baseShadeColor.r * 0.64, 0, 1),
          clamp(snap.baseShadeColor.g * 0.58, 0, 1),
          clamp(snap.baseShadeColor.b * 0.94, 0, 1),
        );
      } else if (snap.category === 'skin') {
        // Warm peach-rose skin shadow to eliminate gray-white filter and sculpt cheek/jaw volume
        mat.shadeColorFactor.setRGB(
          clamp(snap.baseShadeColor.r * 0.98, 0, 1),
          clamp(snap.baseShadeColor.g * 0.86, 0, 1),
          clamp(snap.baseShadeColor.b * 0.83, 0, 1),
        );
      } else {
        mat.shadeColorFactor.copy(snap.baseShadeColor);
      }
    }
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

export function initializeNormalizedVrm(vrm: VRM, displayName: string): LoadedVrmAsset {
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
  for (let i = 0; i < mtoonSnapshots.length; i++) {
    const snap = mtoonSnapshots[i]!;
    // Enable crisp anisotropic filtering on all VRM textures so eyes/hair/cloth never blur at oblique angles
    const texList = [
      snap.material.map,
      snap.material.shadeMultiplyTexture,
      snap.material.emissiveMap,
      snap.material.normalMap,
    ];
    for (let t = 0; t < texList.length; t++) {
      const tex = texList[t];
      if (tex && tex.anisotropy < 8) {
        tex.anisotropy = 8;
        tex.needsUpdate = true;
      }
    }
    const isTripoMat = /tripo_mat/i.test(snap.material.name);
    const isNeekoUpperJacket = /(tripo_mat_01a25928\.002|cloth_jacket|jacket)/i.test(snap.material.name);
    if (snap.category === 'hair') {
      patchHairAngelRingShader(snap.material);
    } else if (snap.category === 'cloth') {
      // Holographic prism iridescence strictly on Neeko's upper jacket only; lower body / legs & standard clothes stay clean
      if (isNeekoUpperJacket) {
        patchClothIridescenceShader(snap.material);
      } else {
        patchCleanClothShader(snap.material);
      }
    } else if (snap.category === 'eye') {
      if (!/(eyelash|eyebrow|eyeline|facebrow)/i.test(snap.material.name)) {
        patchEyeSparkleShader(snap.material);
      }
    } else if (snap.category === 'skin' && !/(lip|mouth|teeth|tooth|tongue)/i.test(snap.material.name)) {
      if (isTripoMat) {
        patchSkinVolumeShader(snap.material);
      } else {
        patchCleanAnimeSkinShader(snap.material);
      }
    } else if (LIP_RIM_MAT_RE.test(snap.material.name)) {
      // Soften rest lip rim into a whisper-delicate 2026 anime rose-peach line
      snap.material.color.setRGB(0.91, 0.64, 0.66);
      snap.material.shadeColorFactor.setRGB(0.82, 0.50, 0.54);
      snap.baseShadeColor.setRGB(0.82, 0.50, 0.54);
    }
  }
  const metaVersion: '0' | '1' = vrm.meta?.metaVersion === '0' ? '0' : '1';

  const toggleNodeSet = new Set<string>(OUTFIT_NODE_IDS);
  const toggleNodes = new Map<OutfitNodeId, THREE.Object3D>();
  const vfxMorphTargets = new Map<VfxHeadExpression, VfxMorphTargetRef>();
  const mouthCavityMeshes: THREE.Object3D[] = [];
  let hasExistingOutlines = false;
  let primaryFaceSkinTarget: { mesh: THREE.Mesh; mat: MToonMaterial } | null = null;
  let accessoryEmissiveMaterial: MToonMaterial | null = null;
  vrm.scene.traverse((obj) => {
    if (toggleNodeSet.has(obj.name)) {
      const id = obj.name as OutfitNodeId;
      toggleNodes.set(id, obj);
      obj.visible = DEFAULT_WORK_OUTFIT[id];
    }
    if (obj instanceof THREE.Mesh) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m) continue;
        if (isMToonMaterial(m) && m.isOutline) {
          hasExistingOutlines = true;
        }
        if (MOUTH_CAVITY_MAT_RE.test(m.name) && mats.length === 1) {
          mouthCavityMeshes.push(obj);
        }
        if (
          !primaryFaceSkinTarget &&
          isMToonMaterial(m) &&
          !m.isOutline &&
          /(head|face)/i.test(obj.name) &&
          !/(lip|mouth|teeth|tooth|tongue|sclera|pupil|eye|hair)/i.test(m.name) &&
          classifyMToonMaterial(m, obj.name, true) === 'skin' &&
          obj.geometry.getAttribute('position') &&
          obj.geometry.getAttribute('position').count > 500
        ) {
          primaryFaceSkinTarget = { mesh: obj, mat: m };
        }
      }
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
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (m && isMToonMaterial(m) && /accessor(y|ies)/i.test(m.name) && m.emissiveMap) {
            accessoryEmissiveMaterial = m;
            break;
          }
        }
      }
    }
  });

  if (primaryFaceSkinTarget) {
    const faceTarget = primaryFaceSkinTarget as { mesh: THREE.Mesh; mat: MToonMaterial };
    if (/tripo_mat/i.test(faceTarget.mat.name)) {
      sculptAnimeLowerCheekVLine(faceTarget.mesh);
      smoothAnimeFaceNormals(faceTarget.mesh);
    }
    if (!hasExistingOutlines) {
      attachFaceAnimeOutline(faceTarget.mesh, faceTarget.mat);
    }
  }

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

  const faceSdfHandles = patchVrmFaceMaterialsWithSdf(vrm.scene);
  const ownedFaceSdfTexture = faceSdfHandles.length > 0 ? createProceduralFaceSdfTexture(128) : null;
  if (ownedFaceSdfTexture) {
    // Measure exact face mesh bounds so Tripo/non-frontal UV atlases sample Face SDF in true 3D head-local space
    let faceBoundsMin: THREE.Vector3 | null = null;
    let faceBoundsSize: THREE.Vector3 | null = null;
    if (primaryFaceSkinTarget) {
      const targetMesh = (primaryFaceSkinTarget as { mesh: THREE.Mesh; mat: MToonMaterial }).mesh;
      targetMesh.geometry.computeBoundingBox();
      const bb = targetMesh.geometry.boundingBox;
      if (bb) {
        faceBoundsMin = bb.min.clone();
        faceBoundsSize = new THREE.Vector3().subVectors(bb.max, bb.min);
      }
    }
    for (let i = 0; i < faceSdfHandles.length; i++) {
      const handle = faceSdfHandles[i]!;
      setFaceSdfTexture(handle, ownedFaceSdfTexture);
      if (faceBoundsMin && faceBoundsSize && /tripo_mat/i.test(handle.material.name)) {
        handle.uniforms.uUseLocalFaceCoords.value = 1;
        handle.uniforms.uFaceBoundsMin.value.copy(faceBoundsMin);
        handle.uniforms.uFaceBoundsSize.value.copy(faceBoundsSize);
        handle.uniforms.uSdfSssIntensity.value = 0.18;
      }
    }
  }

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
    ownedFaceSdfTexture,
    mouthCavityMeshes,
    eyelashGroup: null,
    eyelashRestY: 0,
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
    return initializeNormalizedVrm(vrm, file.name);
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
      const gltf = await loader.loadAsync(blobUrl);
      const vrm = (gltf.userData as { vrm?: VRM }).vrm;
      if (!vrm) return null;
      const displayName = url.split('/').pop()?.split('?')[0] || 'neeko.vrm';
      return initializeNormalizedVrm(vrm, displayName);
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
  asset.ownedFaceSdfTexture?.dispose();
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
