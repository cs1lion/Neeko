import {
  NEEKO_BASELINE_PROFILE,
  applyVrmTextureAnisotropy,
  computeTurntableLightPosition,
  createLookDevComposerPipeline,
  syncDesktopCelLighting,
  syncFaceSdfFromHeadObject,
  type DesktopCelShaderHandle,
  type LookDevComposerPipeline,
  type RenderingProfile,
} from '@neeko/rendering-core';
import {
  applyVrmPosePreset,
  disposeNormalizedVrm,
  inspectVrmStructure,
  loadVrmFromUrl,
  type NormalizedVrmAsset,
} from '@neeko/vrm-adapter';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadLabHairAssets, type OptionalMapStatus } from './assets.js';
import {
  applyCameraPose,
  computeLabCameraPose,
  FALLBACK_METRICS,
  type LabModelMetrics,
  type ResolvedCameraPose,
} from './cameras.js';
import {
  cloneLabConfig,
  isExperimentalHairMode,
  LIGHTING_BACKGROUNDS,
  resolveLabConfig,
  type BackgroundId,
  type CameraId,
  type LabConfig,
  type LabConfigInput,
  type ExperimentDefinition,
  type ToneMappingId,
} from './config.js';
import { EXPERIMENT_BY_ID, resolveExperimentId } from './experiments.js';
import { HairPbrReference, type HairPbrStatus } from './hair-pbr.js';
import {
  attachAnimeLabToRoot,
  createAnimeLabController,
  syncAnimeLabMaterialParams,
  syncAnimeLabUniforms,
  type AnimeLabController,
  type AttachSummary,
} from './lab-shader.js';
import {
  cloneRibbonMaterials,
  collectSceneRoleDiagnostics,
  ROLE_ID_COLORS,
  ROLE_IDS,
  resolveMaterialRole,
  type RibbonCloneSummary,
  type Role,
  type SceneRoleDiagnostics,
} from './roles.js';

export const LAB_WIDTH = 1080;
export const LAB_HEIGHT = 852;
export const DEFAULT_VRM_URL = '/models/neeko.vrm';
export const FACE_SDF_URL = '/models/neeko_face_sdf.png';
export const HAIR_SPEC_MASK_URL = '/models/neeko_hair_spec_mask.png';
export const RELAXED_SETTLE_STEPS = 180;
export const RELAXED_SETTLE_DT = 1 / 60;
const ISOLATION_BG_HEX = '#0f1118';

export interface LabTelemetry {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly frameMs: number;
  readonly renderMode: 'composer' | 'direct' | 'mask' | 'isolation';
  readonly renderer: {
    readonly toneMapping: number;
    readonly exposure: number;
    readonly outputColorSpace: string;
    readonly maxAnisotropy: number;
    readonly webglVersion: number;
  };
}

export interface ProductionSpecularSummary {
  readonly hair: number | null;
  readonly metal: number | null;
  readonly crystal: number | null;
  readonly ribbon: number | null;
  readonly cloth: number | null;
}

export interface LabState {
  readonly experimentId: string | null;
  readonly description: string | null;
  readonly config: LabConfig;
  readonly camera: ResolvedCameraPose;
  readonly isolation: Role | null;
  readonly pose: {
    readonly mode: 'relaxed';
    readonly settleSteps: number;
    readonly settleDt: number;
  };
  readonly hairAssets: {
    readonly flowMap: OptionalMapStatus;
    readonly strandMask: OptionalMapStatus;
  };
  readonly hairPbr: HairPbrStatus;
  readonly productionSpecular: ProductionSpecularSummary;
  readonly sidecars: {
    readonly faceSdfTexture: boolean;
    readonly hairSpecMaskTexture: boolean;
    readonly faceSdfHandles: number;
    readonly desktopCelHandles: number;
  };
  readonly shaderErrors: readonly string[];
}

export interface LabCapture {
  readonly dataUrl: string;
  readonly telemetry: LabTelemetry;
  readonly state: LabState;
  readonly canvas: { readonly width: number; readonly height: number };
}

interface HandleSpec {
  readonly handle: DesktopCelShaderHandle;
  readonly role: Role;
  readonly baseIntensity: number;
}

interface StructureSummary {
  readonly metaVersion: string;
  readonly meshCount: number;
  readonly skinnedMeshCount: number;
  readonly primitiveCount: number;
  readonly materialCount: number;
  readonly textureCount: number;
  readonly boneCount: number;
  readonly expressionCount: number;
  readonly expressionNames: readonly string[];
  readonly springJointCount: number;
  readonly springColliderCount: number;
}

export interface SceneDiagnostics {
  readonly model: {
    readonly url: string;
    readonly name: string;
    readonly metrics: LabModelMetrics;
    readonly structure: StructureSummary | null;
    readonly totalSurfaceTriangles: number;
  };
  readonly meshRoles: SceneRoleDiagnostics;
  readonly materialSlots: readonly {
    readonly mesh: string;
    readonly material: string;
    readonly role: Role;
    readonly isOutline: boolean;
    readonly triangles: number;
  }[];
  readonly ribbons: RibbonCloneSummary;
  readonly shader: {
    readonly attachedCount: number;
    readonly skippedOutlineCount: number;
    readonly skippedNonMToonCount: number;
    readonly injectionFailures: readonly string[];
    readonly attachedMaterials: readonly { readonly name: string; readonly role: Role }[];
  };
  readonly desktopCelHandles: readonly {
    readonly materialName: string;
    readonly role: Role;
    readonly profile: number;
    readonly baseSpecIntensity: number;
    readonly currentSpecIntensity: number;
  }[];
  readonly mtoonSnapshots: readonly {
    readonly materialName: string;
    readonly role: Role;
    readonly isOutline: boolean;
    readonly baseToony: number;
    readonly baseShift: number;
    readonly baseGi: number;
    readonly baseShadeHex: string;
    readonly baseRimHex: string;
    readonly currentToony: number;
    readonly currentShift: number;
    readonly currentGi: number;
  }[];
  readonly hairAssets: {
    readonly flowMap: OptionalMapStatus;
    readonly strandMask: OptionalMapStatus;
  };
  readonly hairPbr: HairPbrStatus;
  readonly renderer: {
    readonly webglVersion: number;
    readonly maxAnisotropy: number;
    readonly toneMapping: number;
    readonly exposure: number;
    readonly outputColorSpace: string;
    readonly drawingBuffer: { readonly width: number; readonly height: number };
    readonly shadowMapEnabled: boolean;
    readonly shadowMapType: number;
  };
  readonly shaderErrors: readonly string[];
  readonly currentConfig: LabConfig;
  readonly isolation: Role | null;
}

function resolveThreeToneMapping(mode: ToneMappingId): THREE.ToneMapping {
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

function buildRenderingProfile(config: LabConfig): RenderingProfile {
  const base = NEEKO_BASELINE_PROFILE;
  const r = config.renderer;
  return {
    version: '1.0',
    name: config.experimentId ? `anime-material-lab:${config.experimentId}` : 'anime-material-lab:custom',
    renderer: {
      ...base.renderer,
      toneMapping: r.toneMapping,
      exposure: r.exposure,
    },
    lighting: base.lighting,
    postProcessing: {
      bloom: {
        ...base.postProcessing.bloom,
        enabled: r.bloomEnabled,
        threshold: r.bloomThreshold,
        strength: r.bloomStrength,
        radius: r.bloomRadius,
      },
      bloomGuard: { ...base.postProcessing.bloomGuard },
      vignette: {
        ...base.postProcessing.vignette,
        enabled: r.vignetteEnabled,
        strength: r.vignetteStrength,
      },
      smaa: { enabled: r.smaaEnabled },
      cas: {
        ...base.postProcessing.cas,
        enabled: r.casEnabled,
        sharpness: r.casSharpness,
      },
    },
    materialRules: {
      ...base.materialRules,
      maxAnisotropy: r.anisotropy,
    },
  };
}

function neutralColorToHex(color: THREE.Color): string {
  return `#${color.getHexString()}`;
}

function materialList(material: THREE.Material | THREE.Material[]): THREE.Material[] {
  return (Array.isArray(material) ? material : [material]).filter(
    (m): m is THREE.Material => Boolean(m),
  );
}

function cloneMaterialSlotBackup(
  material: THREE.Material | THREE.Material[],
): THREE.Material | THREE.Material[] {
  return Array.isArray(material) ? [...material] : material;
}

function makeHiddenSlotMaterial(name: string): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    name,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
}

export class AnimeMaterialLab {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;

  private readonly stage: THREE.Group;
  private readonly floorMesh: THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>;
  private readonly gridHelpers: Record<BackgroundId, THREE.GridHelper>;
  private readonly envTarget: THREE.WebGLRenderTarget;
  private readonly pipeline: LookDevComposerPipeline;
  private activeProfile: RenderingProfile;

  private asset: NormalizedVrmAsset | null = null;
  private metrics: LabModelMetrics = FALLBACK_METRICS;
  private headNode: THREE.Object3D | null = null;
  private controller!: AnimeLabController;
  private hairPbr!: HairPbrReference;
  private hairFlowStatus: OptionalMapStatus;
  private hairStrandStatus: OptionalMapStatus;
  private ribbonSummary: RibbonCloneSummary = {
    meshNames: [],
    clonedMaterialNames: [],
    originalMaterialNames: [],
    slotCount: 0,
  };
  private attachSummary: AttachSummary = {
    attachedCount: 0,
    skippedOutlineCount: 0,
    skippedNonMToonCount: 0,
    injectionFailures: [],
  };
  private roleDiagnostics: SceneRoleDiagnostics | null = null;
  private structureSummary: StructureSummary | null = null;
  private handleSpecs: HandleSpec[] = [];

  private currentConfig: LabConfig;
  private currentDescription: string | null = null;
  private currentPose: ResolvedCameraPose;
  private telemetry: LabTelemetry;
  private shaderErrors: string[] = [];

  private readonly roleMaskMaterials = new Map<Role, THREE.MeshBasicMaterial>();
  private readonly isolationHiddenMaterial: THREE.MeshBasicMaterial;
  private isolationRole: Role | null = null;
  private isolationBackup: Map<THREE.Mesh, THREE.Material | THREE.Material[]> = new Map();
  private readonly keyDirWorld = new THREE.Vector3();
  private disposed = false;

  private constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.currentConfig = resolveLabConfig({});
    this.hairFlowStatus = {
      url: '/anime-assets/hair_flow_map.png',
      loaded: false,
      width: 0,
      height: 0,
      reason: 'not loaded',
    };
    this.hairStrandStatus = {
      url: '/anime-assets/hair_strand_mask.png',
      loaded: false,
      width: 0,
      height: 0,
      reason: 'not loaded',
    };

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(LAB_WIDTH, LAB_HEIGHT, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 0.98;

    this.renderer.debug.onShaderError = (
      gl: WebGLRenderingContext,
      program: WebGLProgram,
      glVertexShader: WebGLShader,
      glFragmentShader: WebGLShader,
    ): void => {
      const message = [
        'WebGLProgram shader error',
        `program: ${gl.getProgramInfoLog(program) || '(empty)'}`,
        `vertex: ${gl.getShaderInfoLog(glVertexShader) || '(empty)'}`,
        `fragment: ${gl.getShaderInfoLog(glFragmentShader) || '(empty)'}`,
      ].join('\n');
      this.shaderErrors.push(message);
      console.error(`[anime-material-lab] ${message}`);
    };

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(LIGHTING_BACKGROUNDS.dark.bgHex);

    this.camera = new THREE.PerspectiveCamera(34, LAB_WIDTH / LAB_HEIGHT, 0.05, 40);
    this.camera.position.set(0, 1.05, 3);
    this.camera.lookAt(0, 1.0, 0);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envTarget = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    pmrem.dispose();
    this.scene.environment = this.envTarget.texture;
    this.scene.environmentIntensity = 0.28;

    this.hemiLight = new THREE.HemisphereLight(0xf4ecff, 0x3b3552, 0.72);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff5e8, 1.15);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(4096, 4096);
    this.keyLight.shadow.bias = -0.00018;
    this.keyLight.shadow.normalBias = 0.012;
    const shadowCam = this.keyLight.shadow.camera;
    shadowCam.near = 0.5;
    shadowCam.far = 12;
    shadowCam.left = -1.8;
    shadowCam.right = 1.8;
    shadowCam.top = 2.2;
    shadowCam.bottom = -0.6;
    shadowCam.updateProjectionMatrix();
    this.scene.add(this.keyLight);

    // Fill light is always present with intensity 0 while disabled so shader
    // program light counts stay constant; no shadows.
    this.fillLight = new THREE.DirectionalLight(0xb8c8ff, 0);
    this.fillLight.castShadow = false;
    this.scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight(0x9e78ff, 1.15);
    this.rimLight.castShadow = false;
    this.scene.add(this.rimLight);

    this.stage = new THREE.Group();
    this.stage.name = 'LabStage';
    const floorGeometry = new THREE.CircleGeometry(3.2, 64);
    const floorMaterial = new THREE.MeshStandardMaterial({
      color: LIGHTING_BACKGROUNDS.dark.floorHex,
      roughness: 0.86,
      metalness: 0.04,
    });
    this.floorMesh = new THREE.Mesh(floorGeometry, floorMaterial);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.floorMesh.position.set(0, 0, 0);
    this.floorMesh.receiveShadow = true;
    this.stage.add(this.floorMesh);

    this.gridHelpers = {
      dark: this.makeGridHelper(LIGHTING_BACKGROUNDS.dark.gridMajorHex, LIGHTING_BACKGROUNDS.dark.gridMinorHex),
      light: this.makeGridHelper(
        LIGHTING_BACKGROUNDS.light.gridMajorHex,
        LIGHTING_BACKGROUNDS.light.gridMinorHex,
      ),
      loft: this.makeGridHelper(LIGHTING_BACKGROUNDS.loft.gridMajorHex, LIGHTING_BACKGROUNDS.loft.gridMinorHex),
    };
    for (const grid of Object.values(this.gridHelpers)) this.stage.add(grid);
    this.stage.add(this.gridHelpers.dark);
    this.scene.add(this.stage);

    this.activeProfile = buildRenderingProfile(this.currentConfig);
    this.pipeline = createLookDevComposerPipeline({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      width: LAB_WIDTH,
      height: LAB_HEIGHT,
      profile: this.activeProfile,
    });

    this.isolationHiddenMaterial = makeHiddenSlotMaterial('AnimeLab Isolation Hidden Material');
    for (const role of ROLE_IDS) {
      const mat = new THREE.MeshBasicMaterial({
        name: `AnimeLab RoleMask_${role}`,
        color: new THREE.Color(ROLE_ID_COLORS[role].hex),
        toneMapped: false,
        side: THREE.DoubleSide,
        fog: false,
        depthTest: true,
        depthWrite: true,
      });
      this.roleMaskMaterials.set(role, mat);
    }

    this.currentPose = computeLabCameraPose(this.currentConfig.camera, FALLBACK_METRICS);
    this.telemetry = {
      drawCalls: 0,
      triangles: 0,
      frameMs: 0,
      renderMode: 'composer',
      renderer: {
        toneMapping: THREE.AgXToneMapping,
        exposure: 0.98,
        outputColorSpace: this.renderer.outputColorSpace,
        maxAnisotropy: this.renderer.capabilities.getMaxAnisotropy(),
        webglVersion: this.renderer.capabilities.isWebGL2 ? 2 : 1,
      },
    };
  }

  private makeGridHelper(majorHex: string, minorHex: string): THREE.GridHelper {
    const grid = new THREE.GridHelper(6, 24, majorHex, minorHex);
    grid.position.set(0, 0.001, 0);
    return grid;
  }

  static async create(canvas: HTMLCanvasElement): Promise<AnimeMaterialLab> {
    const lab = new AnimeMaterialLab(canvas);
    await lab.init();
    return lab;
  }

  private async init(): Promise<void> {
    this.controller = createAnimeLabController();
    const hairAssetsPromise = loadLabHairAssets();
    let ribbonSummary: RibbonCloneSummary = {
      meshNames: [],
      clonedMaterialNames: [],
      originalMaterialNames: [],
      slotCount: 0,
    };

    const queryModel = new URLSearchParams(window.location.search).get('model');
    const vrmUrl =
      queryModel && /^\/models\/[a-zA-Z0-9._-]+\.vrm$/.test(queryModel) ? queryModel : DEFAULT_VRM_URL;
    const displayName = vrmUrl.split('/').pop() ?? 'neeko.vrm';

    const vrmPromise = loadVrmFromUrl(vrmUrl, {
      renderer: this.renderer,
      profile: NEEKO_BASELINE_PROFILE,
      sidecarMaps: {
        faceSdfUrl: FACE_SDF_URL,
        hairSpecMaskUrl: HAIR_SPEC_MASK_URL,
      },
      displayName,
      onBeforeMeasurePose: (vrm) => {
        ribbonSummary = cloneRibbonMaterials(vrm.scene);
        // Measure/normalize in the native rest stance (matching the production
        // Lab normalization pass), then apply the fixed relaxed pose below.
        // Camera framing therefore uses the same height/headY metrics as Lab.
      },
    });

    const [hairAssets, loaded] = await Promise.all([hairAssetsPromise, vrmPromise]);
    this.hairFlowStatus = hairAssets.flowMapStatus;
    this.hairStrandStatus = hairAssets.strandMaskStatus;
    this.controller.hairFlowMap = hairAssets.flowMap;
    this.controller.hairStrandMask = hairAssets.strandMask;

    if (!loaded) {
      throw new Error(`Failed to load normalized VRM from ${DEFAULT_VRM_URL}`);
    }
    this.ribbonSummary = ribbonSummary;
    this.asset = loaded;
    this.metrics = {
      height: loaded.metrics.height,
      headY: loaded.metrics.headY,
      chestY: loaded.metrics.chestY,
    };

    this.scene.add(loaded.vrm.scene);
    applyVrmPosePreset(loaded.vrm, 'relaxed');
    this.resetExpressionsToNeutral(loaded);
    this.settleSpringBones(loaded, RELAXED_SETTLE_STEPS, RELAXED_SETTLE_DT);
    this.headNode = loaded.vrm.humanoid?.getNormalizedBoneNode('head') ?? loaded.vrm.scene;
    this.scene.updateMatrixWorld(true);

    this.attachSummary = attachAnimeLabToRoot(loaded.vrm.scene, this.controller);
    if (this.controller.injectionFailures.length > 0) {
      throw new Error(
        `Experimental shader injection failed: ${this.controller.injectionFailures.join('; ')}`,
      );
    }

    this.handleSpecs = loaded.desktopCelHandles.map((handle) => ({
      handle,
      role: resolveMaterialRole(handle.material),
      baseIntensity: handle.uniforms.uCelSpecIntensity.value,
    }));

    this.hairPbr = new HairPbrReference(loaded.vrm.scene);
    this.roleDiagnostics = collectSceneRoleDiagnostics(loaded.vrm.scene);

    const structure = inspectVrmStructure(loaded.vrm);
    this.structureSummary = {
      metaVersion: structure.metaVersion,
      meshCount: structure.meshCount,
      skinnedMeshCount: structure.skinnedMeshCount,
      primitiveCount: structure.primitiveCount,
      materialCount: structure.materialCount,
      textureCount: structure.textureCount,
      boneCount: structure.humanoid.boneCount,
      expressionCount: structure.expressions.count,
      expressionNames: [...structure.expressions.names],
      springJointCount: structure.springBone.jointCount,
      springColliderCount: structure.springBone.colliderCount,
    };

    this.applyResolvedConfig(resolveLabConfig({}), null, { render: false });
    this.renderNormal();
  }

  private resetExpressionsToNeutral(asset: NormalizedVrmAsset): void {
    const mgr = asset.vrm.expressionManager;
    if (!mgr) return;
    for (const expr of mgr.expressions) {
      mgr.setValue(expr.expressionName, 0);
    }
  }

  private settleSpringBones(asset: NormalizedVrmAsset, steps: number, dt: number): void {
    for (let i = 0; i < steps; i += 1) {
      asset.vrm.update(dt);
    }
    asset.vrm.scene.updateMatrixWorld(true);
  }

  /* --------------------------- configuration sync -------------------------- */

  private applyLighting(config: LabConfig): void {
    const lighting = config.lighting;
    const keyPos = computeTurntableLightPosition(
      lighting.key.azimuthDeg,
      lighting.key.elevationDeg,
      3.4,
      1.1,
    );
    this.keyLight.position.set(keyPos[0], keyPos[1], keyPos[2]);
    this.keyLight.color.set(lighting.key.colorHex);
    this.keyLight.intensity = lighting.key.intensity;

    if (lighting.fill.enabled) {
      const fillPos = computeTurntableLightPosition(
        lighting.fill.azimuthDeg,
        lighting.fill.elevationDeg,
        3.4,
        1.1,
      );
      this.fillLight.position.set(fillPos[0], fillPos[1], fillPos[2]);
      this.fillLight.color.set(lighting.fill.colorHex);
      this.fillLight.intensity = lighting.fill.intensity;
    } else {
      this.fillLight.intensity = 0;
    }

    const rimPos = computeTurntableLightPosition(
      lighting.key.azimuthDeg + lighting.rim.azimuthOffsetDeg,
      lighting.rim.elevationDeg,
      3.2,
      1.2,
    );
    this.rimLight.position.set(rimPos[0], rimPos[1], rimPos[2]);
    this.rimLight.color.set(lighting.rim.colorHex);
    this.rimLight.intensity = lighting.rim.intensity;

    this.hemiLight.color.set(lighting.ambient.hemiSkyHex);
    this.hemiLight.groundColor.set(lighting.ambient.hemiGroundHex);
    this.hemiLight.intensity = lighting.ambient.hemiIntensity;

    this.scene.environmentIntensity = lighting.ibl.intensity;

    const palette = LIGHTING_BACKGROUNDS[lighting.bg];
    (this.scene.background as THREE.Color).set(palette.bgHex);
    this.floorMesh.material.color.set(palette.floorHex);
    for (const bgId of Object.keys(this.gridHelpers) as BackgroundId[]) {
      this.gridHelpers[bgId].visible = bgId === lighting.bg;
    }
  }

  private syncLightingUniforms(): void {
    const keyPos = this.keyLight.position;
    this.keyDirWorld.set(keyPos.x, keyPos.y - 1.1, keyPos.z).normalize();
    const asset = this.asset;
    if (!asset) return;
    const head = this.headNode ?? asset.vrm.scene;
    syncDesktopCelLighting(asset.desktopCelHandles, this.keyDirWorld, head);
    for (let i = 0; i < asset.faceSdfHandles.length; i += 1) {
      const handle = asset.faceSdfHandles[i];
      if (handle) syncFaceSdfFromHeadObject(handle, head, this.keyDirWorld);
    }
  }

  private syncProductionSpecularIntensity(config: LabConfig): void {
    const hairMode = config.hair.mode;
    const hairSuppressed =
      hairMode === 'off' || hairMode === 'pbr_reference' || isExperimentalHairMode(hairMode);
    const acc = config.accessory;
    const stylized = acc.mode === 'stylized_v1';
    for (const spec of this.handleSpecs) {
      let suppressed = false;
      switch (spec.role) {
        case 'hair':
          suppressed = hairSuppressed;
          break;
        case 'metal':
          suppressed = stylized && acc.metal;
          break;
        case 'crystal':
          suppressed = stylized && acc.crystal;
          break;
        case 'ribbon':
          suppressed = stylized && acc.ribbon;
          break;
        default:
          suppressed = false;
      }
      spec.handle.uniforms.uCelSpecIntensity.value = suppressed ? 0 : spec.baseIntensity;
    }
  }

  private syncTextureAnisotropy(config: LabConfig): void {
    const asset = this.asset;
    if (asset) {
      applyVrmTextureAnisotropy(asset.vrm.scene, this.renderer, config.renderer.anisotropy);
    }
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const target = Math.max(1, Math.min(config.renderer.anisotropy, maxAniso));
    const labTextures: Array<THREE.Texture | null> = [
      this.controller.hairFlowMap,
      this.controller.hairStrandMask,
    ];
    for (const tex of labTextures) {
      if (tex && tex.anisotropy !== target) {
        tex.anisotropy = target;
        tex.needsUpdate = true;
      }
    }
  }

  private applyResolvedConfig(
    nextConfig: LabConfig,
    previousConfig: LabConfig | null,
    options: { render: boolean },
  ): void {
    if (this.isolationRole !== null) {
      this.restoreIsolation(false);
    }

    const config = nextConfig;
    const previous = previousConfig;

    // 1. Hair PBR reference swap / restore.
    if (config.hair.mode === 'pbr_reference') {
      this.hairPbr.activate(config.hair.pbr);
    } else {
      this.hairPbr.deactivate();
    }

    // 2. Shared uniforms + material parameter treatments.
    syncAnimeLabUniforms(this.controller, config);
    syncAnimeLabMaterialParams(this.controller, config, previous);

    // 3. Production DesktopCel spec suppression only for overridden roles.
    this.syncProductionSpecularIntensity(config);

    // 4. Anisotropy, lighting, camera.
    this.syncTextureAnisotropy(config);
    this.applyLighting(config);
    this.currentPose = computeLabCameraPose(config.camera, this.metrics);
    applyCameraPose(this.camera, this.currentPose);

    // 5. Composer profile + tone mapping.
    this.activeProfile = buildRenderingProfile(config);
    this.pipeline.applyProfile(this.activeProfile);
    this.renderer.toneMapping = resolveThreeToneMapping(config.renderer.toneMapping);
    this.renderer.toneMappingExposure = config.renderer.exposure;

    this.currentConfig = cloneLabConfig(config);
    this.syncLightingUniforms();

    if (options.render) {
      this.renderNormal();
    }
  }

  /* ------------------------------- rendering ------------------------------- */

  private updateTelemetry(
    renderMode: LabTelemetry['renderMode'],
    frameMs: number,
  ): void {
    const info = this.renderer.info.render;
    this.telemetry = {
      drawCalls: info.calls,
      triangles: info.triangles,
      frameMs: Number(frameMs.toFixed(3)),
      renderMode,
      renderer: {
        toneMapping: this.renderer.toneMapping,
        exposure: this.renderer.toneMappingExposure,
        outputColorSpace: this.renderer.outputColorSpace,
        maxAnisotropy: this.renderer.capabilities.getMaxAnisotropy(),
        webglVersion: this.renderer.capabilities.isWebGL2 ? 2 : 1,
      },
    };
  }

  private renderNormal(): void {
    if (!this.asset) return;
    this.scene.updateMatrixWorld(true);
    this.syncLightingUniforms();
    const t0 = performance.now();
    this.pipeline.render({
      viewMode: 'normal',
      bloomGuard: this.activeProfile.postProcessing.bloomGuard.enabled,
      camera: this.camera,
    });
    this.updateTelemetry('composer', performance.now() - t0);
  }

  private renderDirect(): void {
    this.scene.updateMatrixWorld(true);
    this.syncLightingUniforms();
    this.renderer.setRenderTarget(null);
    const t0 = performance.now();
    this.renderer.render(this.scene, this.camera);
    this.updateTelemetry(this.isolationRole !== null ? 'isolation' : 'direct', performance.now() - t0);
  }

  private async settleFrames(frameCount = 3): Promise<void> {
    // First render already happened synchronously; wait rAFs + re-render to
    // absorb shader compilation / texture upload.
    for (let i = 0; i < Math.max(0, frameCount - 1); i += 1) {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
      if (this.isolationRole !== null) this.renderIsolationFrame();
      else this.renderNormal();
    }
  }

  /* --------------------------------- API ----------------------------------- */

  getExperimentDefinitions(): readonly ExperimentDefinition[] {
    return [...EXPERIMENT_BY_ID.values()];
  }

  listExperiments(): Array<{
    id: string;
    suite: string;
    description: string;
    config: LabConfig;
  }> {
    return this.getExperimentDefinitions().map((exp) => ({
      id: exp.id,
      suite: exp.suite,
      description: exp.description,
      config: cloneLabConfig(exp.config),
    }));
  }

  async applyExperiment(idOrConfig: string | LabConfigInput): Promise<LabState> {
    if (this.disposed) throw new Error('Lab is disposed');
    const previous = this.currentConfig;
    let config: LabConfig;
    let description: string | null = null;

    if (typeof idOrConfig === 'string') {
      const resolvedId = resolveExperimentId(idOrConfig);
      const exp = resolvedId ? EXPERIMENT_BY_ID.get(resolvedId) : undefined;
      if (!exp) throw new Error(`Unknown experiment id: ${idOrConfig}`);
      config = cloneLabConfig(exp.config);
      description = exp.description;
    } else if (typeof idOrConfig === 'object' && idOrConfig !== null && !Array.isArray(idOrConfig)) {
      config = resolveLabConfig(idOrConfig);
      description = null;
    } else {
      throw new Error('applyExperiment expects an experiment id string or a config object');
    }

    this.currentDescription = description;
    this.applyResolvedConfig(config, previous, { render: true });
    await this.settleFrames(3);
    return this.getState();
  }

  async capture(): Promise<LabCapture> {
    if (this.disposed) throw new Error('Lab is disposed');
    if (!this.asset) throw new Error('Lab asset not loaded');
    if (this.isolationRole !== null) {
      this.renderIsolationFrame();
    } else {
      this.renderNormal();
    }
    const dataUrl = this.canvas.toDataURL('image/png');
    return {
      dataUrl,
      telemetry: this.telemetry,
      state: this.getState(),
      canvas: { width: this.canvas.width, height: this.canvas.height },
    };
  }

  renderMaterialId(cameraId?: CameraId): string {
    if (!this.asset) throw new Error('Lab asset not loaded');
    if (this.isolationRole !== null) {
      this.restoreIsolation(false);
    }

    const asset = this.asset;
    const meshes: THREE.Mesh[] = [];
    asset.vrm.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshes.push(obj);
    });

    const materialBackup = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    const savedPose = this.currentPose;
    const savedBackground = this.scene.background;
    const savedToneMapping = this.renderer.toneMapping;
    const savedExposure = this.renderer.toneMappingExposure;
    const savedStageVisible = this.stage.visible;

    try {
      if (cameraId) {
        const pose = computeLabCameraPose(cameraId, this.metrics);
        applyCameraPose(this.camera, pose);
      }
      this.scene.updateMatrixWorld(true);
      for (const mesh of meshes) {
        const original = mesh.material;
        materialBackup.set(mesh, cloneMaterialSlotBackup(original));
        const slots = materialList(original);
        const replaced = slots.map((mat) => {
          const role = resolveMaterialRole(mat, mesh);
          return this.roleMaskMaterials.get(role) ?? this.roleMaskMaterials.get('other')!;
        });
        if (Array.isArray(original)) {
          mesh.material = replaced;
        } else {
          mesh.material = replaced[0] ?? this.roleMaskMaterials.get('other')!;
        }
      }

      this.stage.visible = false;
      this.scene.background = new THREE.Color(0x000000);
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1;

      this.scene.updateMatrixWorld(true);
      this.renderer.setRenderTarget(null);
      const t0 = performance.now();
      this.renderer.render(this.scene, this.camera);
      this.updateTelemetry('mask', performance.now() - t0);
      const dataUrl = this.canvas.toDataURL('image/png');
      return dataUrl;
    } finally {
      for (const [mesh, original] of materialBackup) {
        mesh.material = Array.isArray(original) ? [...original] : original;
      }
      this.stage.visible = savedStageVisible;
      this.scene.background = savedBackground;
      this.renderer.toneMapping = savedToneMapping;
      this.renderer.toneMappingExposure = savedExposure;
      if (cameraId) {
        applyCameraPose(this.camera, savedPose);
      }
      this.scene.updateMatrixWorld(true);
      this.renderNormal();
    }
  }

  private renderIsolationFrame(): void {
    if (!this.asset) return;
    const savedStageVisible = this.stage.visible;
    const savedBackground = this.scene.background;
    this.stage.visible = false;
    this.scene.background = new THREE.Color(ISOLATION_BG_HEX);
    // Keep the configured renderer tone mapping/exposure; bypass the composer.
    this.renderDirect();
    this.stage.visible = savedStageVisible;
    this.scene.background = savedBackground;
  }

  private restoreIsolation(renderAfter: boolean): void {
    if (this.isolationRole === null) return;
    for (const [mesh, original] of this.isolationBackup) {
      mesh.material = Array.isArray(original) ? [...original] : original;
    }
    this.isolationBackup.clear();
    this.isolationRole = null;
    this.stage.visible = true;
    if (this.asset) {
      const palette = LIGHTING_BACKGROUNDS[this.currentConfig.lighting.bg];
      (this.scene.background as THREE.Color).set(palette.bgHex);
    }
    if (renderAfter) {
      this.renderNormal();
    }
  }

  async setIsolation(role: Role | null): Promise<void> {
    if (!this.asset) throw new Error('Lab asset not loaded');
    if (role !== null && !(ROLE_IDS as readonly string[]).includes(role)) {
      throw new Error(`Unknown isolation role: ${String(role)}`);
    }
    if (this.isolationRole !== null) {
      this.restoreIsolation(false);
    }
    if (role === null) {
      this.stage.visible = true;
      this.renderNormal();
      await this.settleFrames(2);
      return;
    }

    const meshes: THREE.Mesh[] = [];
    this.asset.vrm.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) meshes.push(obj);
    });
    const targetRole = role;
    for (const mesh of meshes) {
      const original = mesh.material;
      this.isolationBackup.set(mesh, cloneMaterialSlotBackup(original));
      const slots = materialList(original);
      const replaced = slots.map((mat) => {
        const slotRole = resolveMaterialRole(mat, mesh);
        return slotRole === targetRole ? mat : this.isolationHiddenMaterial;
      });
      if (Array.isArray(original)) {
        mesh.material = replaced;
      } else {
        mesh.material = replaced[0] ?? this.isolationHiddenMaterial;
      }
    }
    this.isolationRole = targetRole;
    this.renderIsolationFrame();
    await this.settleFrames(2);
  }

  private productionSpecularSummary(): ProductionSpecularSummary {
    const pick = (role: Role): number | null => {
      const found = this.handleSpecs.find((spec) => spec.role === role);
      return found ? found.handle.uniforms.uCelSpecIntensity.value : null;
    };
    return {
      hair: pick('hair'),
      metal: pick('metal'),
      crystal: pick('crystal'),
      ribbon: pick('ribbon'),
      cloth: pick('cloth'),
    };
  }

  getState(): LabState {
    const asset = this.asset;
    return {
      experimentId: this.currentConfig.experimentId,
      description: this.currentDescription,
      config: cloneLabConfig(this.currentConfig),
      camera: { ...this.currentPose },
      isolation: this.isolationRole,
      pose: { mode: 'relaxed', settleSteps: RELAXED_SETTLE_STEPS, settleDt: RELAXED_SETTLE_DT },
      hairAssets: {
        flowMap: this.hairFlowStatus,
        strandMask: this.hairStrandStatus,
      },
      hairPbr: this.hairPbr.status,
      productionSpecular: this.productionSpecularSummary(),
      sidecars: {
        faceSdfTexture: Boolean(asset?.faceSdfTexture),
        hairSpecMaskTexture: Boolean(asset?.hairSpecMaskTexture),
        faceSdfHandles: asset?.faceSdfHandles.length ?? 0,
        desktopCelHandles: asset?.desktopCelHandles.length ?? 0,
      },
      shaderErrors: [...this.shaderErrors],
    };
  }

  getTelemetry(): LabTelemetry {
    return this.telemetry;
  }

  getSceneDiagnostics(): SceneDiagnostics {
    if (!this.asset || !this.roleDiagnostics) {
      throw new Error('Lab asset not loaded');
    }
    const roleDiag = this.roleDiagnostics;
    const materialSlots: Array<{
      mesh: string;
      material: string;
      role: Role;
      isOutline: boolean;
      triangles: number;
    }> = [];
    for (const mesh of roleDiag.meshes) {
      for (const prim of mesh.primitives) {
        materialSlots.push({
          mesh: mesh.name,
          material: prim.materialName,
          role: prim.role,
          isOutline: prim.isOutline,
          triangles: prim.triangles,
        });
      }
    }

    return {
      model: {
        url: DEFAULT_VRM_URL,
        name: this.asset.name,
        metrics: { ...this.metrics },
        structure: this.structureSummary,
        totalSurfaceTriangles: roleDiag.triangleCount,
      },
      meshRoles: roleDiag,
      materialSlots,
      ribbons: this.ribbonSummary,
      shader: {
        attachedCount: this.attachSummary.attachedCount,
        skippedOutlineCount: this.attachSummary.skippedOutlineCount,
        skippedNonMToonCount: this.attachSummary.skippedNonMToonCount,
        injectionFailures: [...this.controller.injectionFailures],
        attachedMaterials: this.controller.snapshots.map((snap) => ({
          name: snap.material.name || '(unnamed)',
          role: snap.role,
        })),
      },
      desktopCelHandles: this.handleSpecs.map((spec) => ({
        materialName: spec.handle.material.name || '(unnamed)',
        role: spec.role,
        profile: spec.handle.uniforms.uCelProfile.value,
        baseSpecIntensity: spec.baseIntensity,
        currentSpecIntensity: spec.handle.uniforms.uCelSpecIntensity.value,
      })),
      mtoonSnapshots: this.controller.snapshots.map((snap) => ({
        materialName: snap.material.name || '(unnamed)',
        role: snap.role,
        isOutline: snap.material.isOutline === true,
        baseToony: snap.baseToony,
        baseShift: snap.baseShift,
        baseGi: snap.baseGi,
        baseShadeHex: neutralColorToHex(snap.baseShadeColor),
        baseRimHex: neutralColorToHex(snap.baseRimColor),
        currentToony: snap.material.shadingToonyFactor,
        currentShift: snap.material.shadingShiftFactor,
        currentGi: snap.material.giEqualizationFactor,
      })),
      hairAssets: {
        flowMap: this.hairFlowStatus,
        strandMask: this.hairStrandStatus,
      },
      hairPbr: this.hairPbr.status,
      renderer: {
        webglVersion: this.renderer.capabilities.isWebGL2 ? 2 : 1,
        maxAnisotropy: this.renderer.capabilities.getMaxAnisotropy(),
        toneMapping: this.renderer.toneMapping,
        exposure: this.renderer.toneMappingExposure,
        outputColorSpace: this.renderer.outputColorSpace,
        drawingBuffer: {
          width: this.renderer.domElement.width,
          height: this.renderer.domElement.height,
        },
        shadowMapEnabled: this.renderer.shadowMap.enabled,
        shadowMapType: this.renderer.shadowMap.type,
      },
      shaderErrors: [...this.shaderErrors],
      currentConfig: cloneLabConfig(this.currentConfig),
      isolation: this.isolationRole,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.isolationRole !== null) this.restoreIsolation(false);
    this.hairPbr?.dispose();
    for (const mat of this.roleMaskMaterials.values()) mat.dispose();
    this.isolationHiddenMaterial.dispose();
    this.pipeline.dispose();
    this.envTarget.dispose();
    if (this.asset) {
      this.scene.remove(this.asset.vrm.scene);
      disposeNormalizedVrm(this.asset);
      this.asset = null;
    }
    this.floorMesh.geometry.dispose();
    this.floorMesh.material.dispose();
    for (const grid of Object.values(this.gridHelpers)) {
      this.stage.remove(grid);
      grid.geometry.dispose();
      const gridMat = grid.material;
      if (Array.isArray(gridMat)) gridMat.forEach((m) => m.dispose());
      else gridMat.dispose();
    }
    this.renderer.dispose();
  }
}
