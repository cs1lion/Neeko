import {
  applyAvatarQaMaterialMode,
  applyDesktopCelHairSpecScale,
  applyFaceReceiveShadow,
  applyLookTuningToMToonSnapshots,
  computeTurntableLightPosition,
  createAvatarQaMaterialCache,
  createLookDevComposerPipeline,
  DEFAULT_ANIME_MATERIAL_CONFIG,
  DEFAULT_BROW_THROUGH_CONFIG,
  DEFAULT_EYE_SHADER_CONFIG,
  disposeAvatarQaMaterialCache,
  LOOKDEV_LIGHTING_MATRIX,
  syncAnimeMaterialController,
  syncDesktopCelLighting,
  syncEyeShaderConfig,
  syncEyeShaderLighting,
  syncEyeShaderTime,
  syncFaceSdfFromHeadObject,
  TONE_MAPPING_EXPOSURE,
  type AvatarQaMaterialCache,
  type ClassifiedMaterialKind,
  type LookDevComposerPipeline,
  type LookDevFovPreset,
  type LookDevLightingPreset,
  type LookDevToneMappingMode,
  type LookDevViewMode,
  type MaterialAlphaMode,
  type RenderingProfile,
} from '@neeko/rendering-core';
import {
  applyVrmPosePreset,
  disposeNormalizedVrm,
  inspectVrmStructure,
  loadVrmFromFile,
  loadVrmFromUrl,
  type LabPoseMode,
  type NormalizedVrmAsset,
  type VrmStructureInspection,
} from '@neeko/vrm-adapter';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MutableRefObject,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  computeCameraPresetPose,
  DEFAULT_VRM_MEASUREMENT,
  toVrmMeasurement,
  type CameraPresetId,
  type VrmMeasurement,
} from './camera-presets.js';
import { collectLabTextureRows, type LabTextureRow } from './texture-inspector.js';

export const DEFAULT_NEEKO_VRM_URL = '/models/neeko.vrm';
export const DEFAULT_FACE_SDF_URL = '/models/neeko_face_sdf.png';
export const DEFAULT_FACE_SDF_G7_URL = '/models/neeko_face_sdf_g7.png';
export const DEFAULT_FACE_SHADOW_MASK_URL = '/models/neeko_g4_face_shadow_mask.png';
export const DEFAULT_FACE_BROW_MASK_URL = '/models/neeko_face_brow_mask.png';
export const DEFAULT_HAIR_SPEC_MASK_URL = '/models/neeko_hair_spec_mask.png';
export const DEFAULT_HAIR_FLOW_MAP_URL = '/models/neeko_hair_flow_map.png';
export const DEFAULT_HAIR_STRAND_MASK_URL = '/models/neeko_hair_strand_mask.png';
export const DEFAULT_HAIR_SHIFT_MAP_URL = '/models/neeko_hair_shift_map.png';
export const DEFAULT_UPPER_ILM_URL = '/models/neeko_upper_ilm.png';
export const DEFAULT_LOWER_ILM_URL = '/models/neeko_lower_ilm.png';

/**
 * Resolves the default model URL from the optional `?model=/models/<file>.vrm`
 * query parameter (used to A/B derived VRM variants without touching the
 * baseline file). Only same-origin `/models/*.vrm` paths are accepted.
 */
export function resolveDefaultVrmUrl(search: string): string {
  try {
    const candidate = new URLSearchParams(search).get('model');
    if (
      candidate &&
      /^\/models\/[A-Za-z0-9._-]+\.vrm$/.test(candidate) &&
      !candidate.includes('..')
    ) {
      return candidate;
    }
  } catch {
    /* ignore malformed query */
  }
  return DEFAULT_NEEKO_VRM_URL;
}

export interface LabMaterialRow {
  readonly name: string;
  readonly kind: ClassifiedMaterialKind;
  readonly isOutline: boolean;
  readonly alphaMode: MaterialAlphaMode;
  readonly doubleSided: boolean;
  readonly hasNormalMap: boolean;
  readonly hasMatcap: boolean;
  readonly textureSlots: readonly string[];
  readonly outlineWidthMode?: string;
  readonly outlineWidthFactor?: number;
  readonly shadingShiftFactor?: number;
  readonly shadingToonyFactor?: number;
  readonly giEqualizationFactor?: number;
}

export interface LabModelInspection {
  readonly name: string;
  readonly structure: VrmStructureInspection;
  readonly measurement: VrmMeasurement;
  readonly totalTriangles: number;
  readonly materialRows: readonly LabMaterialRow[];
  readonly textureRows: readonly LabTextureRow[];
}

export interface LabTelemetrySnapshot {
  readonly fps: number;
  readonly drawCalls: number;
  readonly triangles: number;
}

export type LabModelSource =
  | { readonly kind: 'default'; readonly nonce: number }
  | { readonly kind: 'file'; readonly file: File; readonly nonce: number };

export interface LabViewportHandle {
  applyPreset(presetId: CameraPresetId): void;
  captureScreenshot(): string | null;
}

export interface LabViewportProps {
  readonly modelSource: LabModelSource;
  readonly profile: RenderingProfile;
  readonly lightingPreset: LookDevLightingPreset;
  readonly viewMode: LookDevViewMode;
  readonly faceReceiveShadow: boolean;
  readonly turntableAutoSpin: boolean;
  readonly activePreset: CameraPresetId;
  readonly presetRequestSeq: number;
  readonly fovOverride: LookDevFovPreset | null;
  readonly expressionWeights: Readonly<Record<string, number>>;
  readonly poseMode: LabPoseMode;
  readonly headYawDeg: number;
  readonly headPitchDeg: number;
  readonly onTelemetry: (snapshot: LabTelemetrySnapshot) => void;
  readonly onModelLoaded: (inspection: LabModelInspection) => void;
  readonly onModelStatus: (status: { loading: boolean; error: string | null }) => void;
}

interface InternalSceneActions {
  applyPreset: (presetId: CameraPresetId) => void;
  captureScreenshot: () => string | null;
}

interface TelemetryAccumulator {
  frameCount: number;
  elapsedSec: number;
  fps: number;
  drawCalls: number;
  triangles: number;
}

function resolveThreeToneMapping(mode: LookDevToneMappingMode): THREE.ToneMapping {
  switch (mode) {
    case 'Neutral':
      return THREE.NeutralToneMapping;
    case 'ACES':
      return THREE.ACESFilmicToneMapping;
    case 'AgX':
    default:
      return THREE.AgXToneMapping;
  }
}

interface RuntimeMaterialFacts {
  doubleSided: boolean;
  outlineWidthMode?: string;
  outlineWidthFactor?: number;
  shadingShiftFactor?: number;
  shadingToonyFactor?: number;
  giEqualizationFactor?: number;
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function buildLabModelInspection(asset: NormalizedVrmAsset): LabModelInspection {
  const structure = inspectVrmStructure(asset.vrm);
  let totalTriangles = 0;
  const materialFactsMap = new Map<string, RuntimeMaterialFacts>();

  asset.vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry;
    if (geom.index) {
      totalTriangles += Math.floor(geom.index.count / 3);
    } else {
      const posAttr = geom.getAttribute('position');
      if (posAttr) {
        totalTriangles += Math.floor(posAttr.count / 3);
      }
    }

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i];
      if (!mat) continue;
      const key = mat.name || '(unnamed)';
      if (materialFactsMap.has(key)) continue;
      const record = mat as unknown as Record<string, unknown>;
      materialFactsMap.set(key, {
        doubleSided: mat.side === THREE.DoubleSide,
        outlineWidthMode:
          typeof record.outlineWidthMode === 'string' ? record.outlineWidthMode : undefined,
        outlineWidthFactor: readFiniteNumber(record, 'outlineWidthFactor'),
        shadingShiftFactor: readFiniteNumber(record, 'shadingShiftFactor'),
        shadingToonyFactor: readFiniteNumber(record, 'shadingToonyFactor'),
        giEqualizationFactor: readFiniteNumber(record, 'giEqualizationFactor'),
      });
    }
  });

  const materialRows: LabMaterialRow[] = structure.materials.materials.map((slot) => {
    const facts = materialFactsMap.get(slot.name);
    return {
      name: slot.name,
      kind: slot.kind,
      isOutline: slot.isOutline,
      alphaMode: slot.alphaMode,
      doubleSided: facts?.doubleSided ?? false,
      hasNormalMap: slot.textureSlots.includes('normalMap'),
      hasMatcap: slot.textureSlots.includes('matcapTexture'),
      textureSlots: slot.textureSlots,
      outlineWidthMode: facts?.outlineWidthMode,
      outlineWidthFactor: facts?.outlineWidthFactor,
      shadingShiftFactor: facts?.shadingShiftFactor,
      shadingToonyFactor: facts?.shadingToonyFactor,
      giEqualizationFactor: facts?.giEqualizationFactor,
    };
  });

  const textureRows = collectLabTextureRows(asset.vrm.scene, {
    faceSdfTexture: asset.faceSdfTexture,
    faceShadowMaskTexture: asset.faceShadowMaskTexture,
    faceBrowMaskTexture: asset.faceBrowMaskTexture,
    hairSpecMaskTexture: asset.hairSpecMaskTexture,
    hairShiftMapTexture: asset.hairShiftMapTexture,
    upperIlmTexture: asset.upperIlmTexture,
    lowerIlmTexture: asset.lowerIlmTexture,
  });

  return {
    name: asset.name,
    structure,
    measurement: toVrmMeasurement(asset.metrics),
    totalTriangles,
    materialRows,
    textureRows,
  };
}

interface LabSceneProps extends LabViewportProps {
  readonly actionsRef: MutableRefObject<InternalSceneActions | null>;
}

function LabScene({
  modelSource,
  profile,
  lightingPreset,
  viewMode,
  faceReceiveShadow,
  turntableAutoSpin,
  activePreset,
  presetRequestSeq,
  fovOverride,
  expressionWeights,
  poseMode,
  headYawDeg,
  headPitchDeg,
  onTelemetry,
  onModelLoaded,
  onModelStatus,
  actionsRef,
}: LabSceneProps) {
  const { gl, scene, camera, size } = useThree();

  const vrmRootGroupRef = useRef<THREE.Group | null>(null);
  const assetRef = useRef<NormalizedVrmAsset | null>(null);
  const qaCacheRef = useRef<AvatarQaMaterialCache | null>(null);
  const measurementRef = useRef<VrmMeasurement>(DEFAULT_VRM_MEASUREMENT);

  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const fillLightRef = useRef<THREE.DirectionalLight | null>(null);
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const composerRef = useRef<LookDevComposerPipeline | null>(null);

  const keyDirScratchRef = useRef(new THREE.Vector3());
  const spinOffsetDegRef = useRef(0);

  const telemetryRef = useRef<TelemetryAccumulator>({
    frameCount: 0,
    elapsedSec: 0,
    fps: 0,
    drawCalls: 0,
    triangles: 0,
  });

  // Latest props mirrored into refs for lock-free useFrame reads
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  const autoSpinRef = useRef(turntableAutoSpin);
  autoSpinRef.current = turntableAutoSpin;

  const expressionWeightsRef = useRef(expressionWeights);
  expressionWeightsRef.current = expressionWeights;

  const poseRef = useRef({ poseMode, headYawDeg, headPitchDeg });
  poseRef.current = { poseMode, headYawDeg, headPitchDeg };

  const fovOverrideRef = useRef(fovOverride);
  fovOverrideRef.current = fovOverride;

  // Resolve effective lighting colors & intensities from preset + profile overrides
  const resolvedLighting = useMemo(() => {
    if (lightingPreset === 'default') {
      const fill = profile.lighting.fillLight;
      return {
        bgColorHex: 0x131622,
        floorTintHex: 0x262b3d,
        keyColor: new THREE.Color(profile.lighting.keyLight.colorHex),
        keyIntensity: profile.lighting.keyLight.intensity,
        fillColor: new THREE.Color(fill?.colorHex ?? '#bcc8ff'),
        fillIntensity: fill?.enabled ? fill.intensity : 0,
        rimColor: new THREE.Color(profile.lighting.rimLight.colorHex),
        rimIntensity: profile.lighting.rimLight.intensity,
        hemiSkyHex: 0xf4ecff,
        hemiGroundHex: 0x3b3552,
        hemiIntensity: profile.lighting.ambient.intensity,
      };
    }
    const matrix = LOOKDEV_LIGHTING_MATRIX[lightingPreset];
    const baselineKey = 1.15;
    const keyScale = profile.lighting.keyLight.intensity / baselineKey;
    return {
      bgColorHex: matrix.bgColorHex,
      floorTintHex: matrix.floorTintHex,
      keyColor: new THREE.Color(matrix.keyColorHex),
      keyIntensity: matrix.keyIntensity * keyScale,
      fillColor: new THREE.Color('#bcc8ff'),
      fillIntensity: 0,
      rimColor: new THREE.Color(matrix.rimColorHex),
      rimIntensity: matrix.rimIntensity,
      hemiSkyHex: matrix.hemiSkyHex,
      hemiGroundHex: matrix.hemiGroundHex,
      hemiIntensity: matrix.hemiIntensity,
    };
  }, [lightingPreset, profile.lighting]);

  // 1. Setup RoomEnvironment PMREM IBL once per WebGLRenderer
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    pmrem.dispose();

    const prevEnv = scene.environment;
    const prevIntensity = scene.environmentIntensity;
    scene.environment = envTarget.texture;
    scene.environmentIntensity = profileRef.current.lighting.ibl.enabled
      ? profileRef.current.lighting.ibl.intensity
      : 0;

    return () => {
      scene.environment = prevEnv;
      scene.environmentIntensity = prevIntensity;
      envTarget.dispose();
    };
  }, [gl, scene]);

  // Sync IBL enabled & intensity + scene background
  useEffect(() => {
    scene.environmentIntensity = profile.lighting.ibl.enabled ? profile.lighting.ibl.intensity : 0;
  }, [scene, profile.lighting.ibl.enabled, profile.lighting.ibl.intensity]);

  useEffect(() => {
    scene.background = new THREE.Color(resolvedLighting.bgColorHex);
  }, [scene, resolvedLighting.bgColorHex]);

  // 2. Sync renderer toneMapping & exposure
  useEffect(() => {
    gl.toneMapping = resolveThreeToneMapping(profile.renderer.toneMapping);
    gl.toneMappingExposure =
      profile.renderer.exposure ?? TONE_MAPPING_EXPOSURE[profile.renderer.toneMapping];
  }, [gl, profile.renderer.toneMapping, profile.renderer.exposure]);

  // 3. Setup OrbitControls
  useEffect(() => {
    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 0.25;
    controls.maxDistance = 8.0;
    controls.maxPolarAngle = Math.PI * 0.92;
    controls.target.set(0, DEFAULT_VRM_MEASUREMENT.heightMeters * 0.54, 0);
    controls.update();
    controlsRef.current = controls;

    return () => {
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl.domElement]);

  // 4. Mount LookDev EffectComposer pipeline
  useEffect(() => {
    const pipeline = createLookDevComposerPipeline({
      renderer: gl,
      scene,
      camera,
      width: Math.max(1, size.width),
      height: Math.max(1, size.height),
      profile: profileRef.current,
    });
    composerRef.current = pipeline;

    return () => {
      pipeline.dispose();
      composerRef.current = null;
    };
  }, [gl, scene, camera]);

  // Keep composer profile and viewport dimensions synchronized
  useEffect(() => {
    composerRef.current?.applyProfile(profile);
  }, [profile]);

  useEffect(() => {
    composerRef.current?.resize(Math.max(1, size.width), Math.max(1, size.height));
  }, [size.width, size.height]);

  // Helper to apply a camera preset pose immediately to camera + OrbitControls
  const applyPresetToCamera = (presetId: CameraPresetId): void => {
    const pose = computeCameraPresetPose(presetId, measurementRef.current, fovOverrideRef.current);
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.fov = pose.fov;
      camera.updateProjectionMatrix();
    }
    const controls = controlsRef.current;
    if (controls) {
      controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
      controls.update();
    } else {
      camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    }
  };

  // Expose imperative actions for parent (preset jump + synchronous lossless PNG capture)
  useEffect(() => {
    actionsRef.current = {
      applyPreset: (presetId: CameraPresetId) => {
        applyPresetToCamera(presetId);
      },
      captureScreenshot: () => {
        const pipeline = composerRef.current;
        if (!pipeline) return null;
        controlsRef.current?.update();
        pipeline.render({
          viewMode: viewModeRef.current,
          bloomGuard: profileRef.current.postProcessing.bloomGuard.enabled,
          camera,
        });
        return gl.domElement.toDataURL('image/png');
      },
    };
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef, camera, gl]);

  // Apply preset whenever preset ID, explicit request sequence, or FOV override changes
  useEffect(() => {
    applyPresetToCamera(activePreset);
  }, [activePreset, presetRequestSeq, fovOverride]);

  const animeMaterialEnabled = Boolean(profile.materialRules.celExtension.animeMaterial?.enabled);
  const faceSdfHorizontalProj = Boolean(profile.materialRules.celExtension.faceSdf.horizontalProj);
  const browThroughEnabled = Boolean(profile.materialRules.celExtension.browThrough?.enabled);
  const outlineDistanceAdaptive = Boolean(profile.materialRules.celExtension.outlineDistanceAdaptive);

  // 5. Load / swap VRM model via @neeko/vrm-adapter and strictly dispose previous GPU resources
  useEffect(() => {
    let cancelled = false;
    onModelStatus({ loading: true, error: null });

    const loadTask = async (): Promise<void> => {
      try {
        const useG7Sdf = Boolean(profileRef.current.materialRules.celExtension.faceSdf.horizontalProj);
        const loaded =
          modelSource.kind === 'default'
            ? await (() => {
                const defaultUrl = resolveDefaultVrmUrl(window.location.search);
                return loadVrmFromUrl(defaultUrl, {
                  renderer: gl,
                  profile: profileRef.current,
                  sidecarMaps: {
                    faceSdfUrl: useG7Sdf ? DEFAULT_FACE_SDF_G7_URL : DEFAULT_FACE_SDF_URL,
                    faceShadowMaskUrl: DEFAULT_FACE_SHADOW_MASK_URL,
                    faceBrowMaskUrl: DEFAULT_FACE_BROW_MASK_URL,
                    hairSpecMaskUrl: DEFAULT_HAIR_SPEC_MASK_URL,
                    hairFlowMapUrl: DEFAULT_HAIR_FLOW_MAP_URL,
                    hairStrandMaskUrl: DEFAULT_HAIR_STRAND_MASK_URL,
                    hairShiftMapUrl: DEFAULT_HAIR_SHIFT_MAP_URL,
                    upperIlmUrl: DEFAULT_UPPER_ILM_URL,
                    lowerIlmUrl: DEFAULT_LOWER_ILM_URL,
                  },
                  displayName: defaultUrl.split('/').pop() ?? 'neeko.vrm',
                });
              })()
            : await loadVrmFromFile(modelSource.file, {
                renderer: gl,
                profile: profileRef.current,
                sidecarMaps: {
                  faceShadowMaskUrl: DEFAULT_FACE_SHADOW_MASK_URL,
                  faceBrowMaskUrl: DEFAULT_FACE_BROW_MASK_URL,
                  hairFlowMapUrl: DEFAULT_HAIR_FLOW_MAP_URL,
                  hairStrandMaskUrl: DEFAULT_HAIR_STRAND_MASK_URL,
                  hairShiftMapUrl: DEFAULT_HAIR_SHIFT_MAP_URL,
                  upperIlmUrl: DEFAULT_UPPER_ILM_URL,
                  lowerIlmUrl: DEFAULT_LOWER_ILM_URL,
                },
              });

        if (cancelled) {
          disposeNormalizedVrm(loaded);
          return;
        }

        if (!loaded) {
          onModelStatus({
            loading: false,
            error: `未能加载默认模型 ${resolveDefaultVrmUrl(window.location.search)}，请通过右侧面板上传本地 .vrm 文件。`,
          });
          return;
        }

        // Dispose previous model and QA cache cleanly
        if (qaCacheRef.current) {
          disposeAvatarQaMaterialCache(qaCacheRef.current);
          qaCacheRef.current = null;
        }
        if (assetRef.current) {
          vrmRootGroupRef.current?.remove(assetRef.current.vrm.scene);
          disposeNormalizedVrm(assetRef.current);
          assetRef.current = null;
        }

        assetRef.current = loaded;
        vrmRootGroupRef.current?.add(loaded.vrm.scene);

        const qaCache = createAvatarQaMaterialCache(loaded.vrm.scene);
        qaCacheRef.current = qaCache;
        applyFaceReceiveShadow(qaCache, faceReceiveShadow);
        applyAvatarQaMaterialMode(qaCache, viewModeRef.current);

        // Apply the Lab pose (default T-Pose) after normalization/measurement so
        // camera presets keep using the T-Pose height/headY metrics.
        const pose = poseRef.current;
        applyVrmPosePreset(loaded.vrm, pose.poseMode, pose.headYawDeg, pose.headPitchDeg);

        const inspection = buildLabModelInspection(loaded);
        measurementRef.current = inspection.measurement;
        applyPresetToCamera(activePreset);
        onModelLoaded(inspection);
        onModelStatus({ loading: false, error: null });
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'VRM 模型加载失败';
        onModelStatus({ loading: false, error: message });
      }
    };

    void loadTask();

    return () => {
      cancelled = true;
    };
  }, [gl, modelSource, animeMaterialEnabled, faceSdfHorizontalProj, browThroughEnabled, outlineDistanceAdaptive]);

  // Cleanup active VRM + QA cache on unmount
  useEffect(() => {
    return () => {
      if (qaCacheRef.current) {
        disposeAvatarQaMaterialCache(qaCacheRef.current);
        qaCacheRef.current = null;
      }
      if (assetRef.current) {
        vrmRootGroupRef.current?.remove(assetRef.current.vrm.scene);
        disposeNormalizedVrm(assetRef.current);
        assetRef.current = null;
      }
    };
  }, []);

  // 6. Sync QA material mode & faceReceiveShadow
  useEffect(() => {
    applyAvatarQaMaterialMode(qaCacheRef.current, viewMode);
  }, [viewMode]);

  useEffect(() => {
    applyFaceReceiveShadow(qaCacheRef.current, faceReceiveShadow);
  }, [faceReceiveShadow]);

  // 6b. Sync pose preset (T-Pose <-> relaxed stance) + head yaw/pitch onto normalized bones
  useEffect(() => {
    const asset = assetRef.current;
    if (!asset) return;
    applyVrmPosePreset(asset.vrm, poseMode, headYawDeg, headPitchDeg);
  }, [poseMode, headYawDeg, headPitchDeg, modelSource]);

  // 6c. Profile-driven hair highlight scale (DesktopCel Hair profile spec intensity; default 1 = baseline)
  useEffect(() => {
    const asset = assetRef.current;
    if (!asset) return;
    applyDesktopCelHairSpecScale(
      asset.desktopCelHandles,
      profile.materialRules.celExtension.hairSpecScale ?? 1,
    );
  }, [profile.materialRules.celExtension.hairSpecScale, modelSource]);

  // 6d. Live MToon look tuning (rim intensity / shade softness), always re-applied from base snapshots
  useEffect(() => {
    const asset = assetRef.current;
    if (!asset) return;
    applyLookTuningToMToonSnapshots(asset.mtoonSnapshots, {
      rimLightIntensity: profile.materialRules.mtoonTuning.rimLightIntensity,
      shadeSoftnessOffset: profile.materialRules.mtoonTuning.shadeSoftnessOffset,
    }, [1, 1, 1]);
  }, [
    profile.materialRules.mtoonTuning.rimLightIntensity,
    profile.materialRules.mtoonTuning.shadeSoftnessOffset,
    modelSource,
  ]);

  // 7. Sync Face SDF live uniforms whenever profile changes
  useEffect(() => {
    const asset = assetRef.current;
    if (!asset) return;
    const sdf = profile.materialRules.celExtension.faceSdf;
    for (let i = 0; i < asset.faceSdfHandles.length; i++) {
      const handle = asset.faceSdfHandles[i];
      if (!handle) continue;
      handle.uniforms.uHasFaceSdfMap.value =
        sdf.enabled && handle.uniforms.uFaceSdfMap.value ? 1 : 0;
      handle.uniforms.uSdfSoftness.value = sdf.softness;
      handle.uniforms.uSdfSssIntensity.value = sdf.sssIntensity;
      handle.uniforms.uSdfShadowStrength.value = sdf.enabled ? sdf.shadowStrength : 0;
      handle.uniforms.uHasFaceShadowMaskMap.value =
        handle.uniforms.uFaceShadowMaskMap.value ? 1 : 0;
      handle.uniforms.uFaceShadowMaskStrength.value = sdf.maskStrength ?? 0.7;
      handle.uniforms.uBangShadowStrength.value = sdf.bangShadowStrength ?? 0.42;
      handle.uniforms.uSdfHorizontalProj.value = sdf.horizontalProj ? 1 : 0;
    }
  }, [profile.materialRules.celExtension.faceSdf]);

  // 7d. Sync G7 BrowThrough & OutlineDistance handles when attached
  useEffect(() => {
    const asset = assetRef.current;
    if (!asset) return;
    if (asset.browThroughHandle) {
      asset.browThroughHandle.sync(
        profile.materialRules.celExtension.browThrough ?? {
          ...DEFAULT_BROW_THROUGH_CONFIG,
          enabled: false,
        },
      );
    }
    if (asset.outlineHandles) {
      const adaptive = profile.materialRules.celExtension.outlineDistanceAdaptive ? 1 : 0;
      for (let i = 0; i < asset.outlineHandles.length; i++) {
        asset.outlineHandles[i]!.uniforms.uCelOutlineDistanceAdaptive.value = adaptive;
      }
    }
  }, [
    profile.materialRules.celExtension.browThrough,
    profile.materialRules.celExtension.outlineDistanceAdaptive,
  ]);

  // 7b. Sync Anime Material live uniforms when attached
  useEffect(() => {
    const ctrl = assetRef.current?.animeMaterialController;
    if (!ctrl) return;
    const animeCfg = profile.materialRules.celExtension.animeMaterial;
    syncAnimeMaterialController(
      ctrl,
      animeCfg ?? { ...DEFAULT_ANIME_MATERIAL_CONFIG, enabled: false },
    );
  }, [profile.materialRules.celExtension.animeMaterial]);

  // 7c. Sync G4 Eye Shader live uniforms when attached
  useEffect(() => {
    const handles = assetRef.current?.eyeShaderHandles;
    if (!handles || handles.length === 0) return;
    syncEyeShaderConfig(
      handles,
      profile.materialRules.celExtension.eyeShader ?? DEFAULT_EYE_SHADER_CONFIG,
    );
  }, [profile.materialRules.celExtension.eyeShader, modelSource]);

  // 8. Low-frequency telemetry publisher (outside useFrame to obey Rule 5c)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const acc = telemetryRef.current;
      onTelemetry({
        fps: Math.round(acc.fps),
        drawCalls: acc.drawCalls,
        triangles: acc.triangles,
      });
    }, 250);
    return () => {
      window.clearInterval(timer);
    };
  }, [onTelemetry]);

  // 9. Frame loop: update turntable light, VRM expressions/springbones, shaders, and composer
  useFrame((_state, delta) => {
    const dt = Math.min(0.05, Math.max(0.001, delta));
    const currentProfile = profileRef.current;

    if (autoSpinRef.current) {
      spinOffsetDegRef.current = (spinOffsetDegRef.current + dt * 36) % 360;
    } else if (spinOffsetDegRef.current !== 0) {
      spinOffsetDegRef.current = 0;
    }

    const effectiveAzimuth =
      currentProfile.lighting.keyLight.azimuthDeg + spinOffsetDegRef.current;
    const keyPos = computeTurntableLightPosition(
      effectiveAzimuth,
      currentProfile.lighting.keyLight.elevationDeg,
      3.4,
      1.1,
    );

    if (keyLightRef.current) {
      keyLightRef.current.position.set(keyPos[0], keyPos[1], keyPos[2]);
    }
    if (fillLightRef.current && currentProfile.lighting.fillLight?.enabled) {
      const fill = currentProfile.lighting.fillLight;
      const fillPos = computeTurntableLightPosition(
        fill.azimuthDeg + spinOffsetDegRef.current,
        fill.elevationDeg,
        3.2,
        1.1,
      );
      fillLightRef.current.position.set(fillPos[0], fillPos[1], fillPos[2]);
    }
    if (rimLightRef.current) {
      const rimPos = computeTurntableLightPosition(effectiveAzimuth + 150, 28, 3.2, 1.2);
      rimLightRef.current.position.set(rimPos[0], rimPos[1], rimPos[2]);
    }

    keyDirScratchRef.current.set(keyPos[0], keyPos[1] - 1.1, keyPos[2]).normalize();

    const asset = assetRef.current;
    if (asset) {
      const exprMgr = asset.vrm.expressionManager;
      if (exprMgr) {
        const weights = expressionWeightsRef.current;
        for (const key in weights) {
          const val = weights[key];
          if (typeof val === 'number') {
            exprMgr.setValue(key, val);
          }
        }
      }

      asset.vrm.update(dt);

      const headNode = asset.vrm.humanoid?.getNormalizedBoneNode('head') ?? asset.vrm.scene;
      if (asset.faceSdfHandles.length > 0) {
        for (let i = 0; i < asset.faceSdfHandles.length; i++) {
          const handle = asset.faceSdfHandles[i];
          if (handle) {
            syncFaceSdfFromHeadObject(handle, headNode, keyDirScratchRef.current);
          }
        }
      }

      if (asset.desktopCelHandles.length > 0) {
        syncDesktopCelLighting(asset.desktopCelHandles, keyDirScratchRef.current, headNode);
      }

      if (asset.eyeShaderHandles && asset.eyeShaderHandles.length > 0) {
        syncEyeShaderLighting(asset.eyeShaderHandles, keyDirScratchRef.current);
        syncEyeShaderTime(asset.eyeShaderHandles, _state.clock.elapsedTime);
      }

      if (asset.browThroughHandle) {
        asset.browThroughHandle.syncLightDirection(keyDirScratchRef.current, headNode);
      }
    }

    controlsRef.current?.update();

    const pipeline = composerRef.current;
    if (pipeline) {
      pipeline.render({
        viewMode: viewModeRef.current,
        bloomGuard: currentProfile.postProcessing.bloomGuard.enabled,
        camera,
      });
    } else {
      gl.render(scene, camera);
    }

    const acc = telemetryRef.current;
    acc.frameCount += 1;
    acc.elapsedSec += dt;
    if (acc.elapsedSec >= 0.25) {
      acc.fps = acc.frameCount / acc.elapsedSec;
      acc.frameCount = 0;
      acc.elapsedSec = 0;
    }
    acc.drawCalls = gl.info.render.calls;
    acc.triangles = gl.info.render.triangles;
  }, 1);

  return (
    <>
      <hemisphereLight
        ref={hemiLightRef}
        args={[
          resolvedLighting.hemiSkyHex,
          resolvedLighting.hemiGroundHex,
          resolvedLighting.hemiIntensity,
        ]}
      />

      <directionalLight
        ref={keyLightRef}
        position={[2.0, 3.2, 2.4]}
        color={resolvedLighting.keyColor}
        intensity={resolvedLighting.keyIntensity}
        castShadow
        shadow-mapSize={[4096, 4096]}
        shadow-bias={-0.00018}
        shadow-normalBias={0.012}
        shadow-camera-near={0.5}
        shadow-camera-far={12}
        shadow-camera-left={-1.8}
        shadow-camera-right={1.8}
        shadow-camera-top={2.2}
        shadow-camera-bottom={-0.6}
      />

      <directionalLight
        ref={fillLightRef}
        position={[-2.4, 2.0, 1.8]}
        color={resolvedLighting.fillColor}
        intensity={resolvedLighting.fillIntensity}
      />

      <directionalLight
        ref={rimLightRef}
        position={[-2.2, 2.5, -2.4]}
        color={resolvedLighting.rimColor}
        intensity={resolvedLighting.rimIntensity}
      />

      {/* Grounded turntable studio stage receiving contact shadows */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <circleGeometry args={[3.2, 64]} />
        <meshStandardMaterial
          color={resolvedLighting.floorTintHex}
          roughness={0.86}
          metalness={0.04}
        />
      </mesh>
      <gridHelper args={[6, 24, 0x3b4259, 0x222738]} position={[0, 0.001, 0]} />

      <group ref={vrmRootGroupRef} />
    </>
  );
}

export const LabViewport = forwardRef<LabViewportHandle, LabViewportProps>(
  function LabViewport(props, ref) {
    const actionsRef = useRef<InternalSceneActions | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        applyPreset: (presetId: CameraPresetId) => {
          actionsRef.current?.applyPreset(presetId);
        },
        captureScreenshot: () => {
          return actionsRef.current?.captureScreenshot() ?? null;
        },
      }),
      [],
    );

    return (
      <Canvas
        shadows
        dpr={[1, props.profile.renderer.maxDpr]}
        camera={{ fov: 34, near: 0.05, far: 40, position: [0, 1.05, 3.0] }}
        gl={{
          antialias: false,
          alpha: false,
          stencil: true,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: true,
          toneMapping: THREE.AgXToneMapping,
          toneMappingExposure: 0.98,
        }}
        onCreated={({ gl }) => {
          gl.shadowMap.enabled = true;
          gl.shadowMap.type = THREE.PCFSoftShadowMap;
        }}
      >
        <LabScene {...props} actionsRef={actionsRef} />
      </Canvas>
    );
  },
);
