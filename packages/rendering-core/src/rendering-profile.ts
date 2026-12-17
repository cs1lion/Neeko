import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  type ToneMapping,
} from 'three';
import type { LookDevToneMappingMode } from './lookdev-qa.js';

export function resolveThreeToneMapping(mode: LookDevToneMappingMode): ToneMapping {
  switch (mode) {
    case 'ACES':
      return ACESFilmicToneMapping;
    case 'Neutral':
      return NeutralToneMapping;
    case 'AgX':
    default:
      return AgXToneMapping;
  }
}
import {
  DEFAULT_ANIME_MATERIAL_CONFIG,
  DEFAULT_G7_ANIME_MATERIAL_CONFIG,
  type AnimeHairMode,
  type AnimeMaterialExtensionConfig,
  type AnimeShadingProfileMode,
} from './shaders/anime-material-shader.js';
import {
  DEFAULT_BROW_THROUGH_CONFIG,
  type BrowThroughConfig,
} from './shaders/brow-through-shader.js';
import {
  DEFAULT_EYE_SHADER_CONFIG,
  DEFAULT_G7_EYE_SHADER_CONFIG,
  type EyeShaderConfig,
} from './shaders/eye-shader.js';
import {
  DEFAULT_FACE_SDF_SSS_INNER_HEX,
  DEFAULT_FACE_SDF_SSS_OUTER_HEX,
} from './shaders/face-sdf-shader.js';

export type MaterialShaderModel = 'mtoon' | 'pbr';

export interface RendererProfileConfig {
  readonly toneMapping: LookDevToneMappingMode;
  readonly exposure: number;
  readonly maxDpr: number;
  readonly msaaSamples: number;
  readonly shadowMapSize: number;
}

export interface KeyLightProfileConfig {
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly intensity: number;
  readonly colorHex: string;
}

export interface RimLightProfileConfig {
  readonly intensity: number;
  readonly colorHex: string;
}

export interface AmbientLightProfileConfig {
  readonly intensity: number;
  readonly colorHex: string;
}

export interface IblProfileConfig {
  readonly enabled: boolean;
  readonly intensity: number;
}

export interface FillLightProfileConfig {
  readonly enabled: boolean;
  readonly azimuthDeg: number;
  readonly elevationDeg: number;
  readonly intensity: number;
  readonly colorHex: string;
}

export interface LightingProfileConfig {
  readonly keyLight: KeyLightProfileConfig;
  readonly fillLight?: FillLightProfileConfig;
  readonly rimLight: RimLightProfileConfig;
  readonly ambient: AmbientLightProfileConfig;
  readonly ibl: IblProfileConfig;
}

export interface BloomProfileConfig {
  readonly enabled: boolean;
  readonly threshold: number;
  readonly strength: number;
  readonly radius: number;
  readonly halfResolution: boolean;
}

export interface BloomGuardProfileConfig {
  readonly enabled: boolean;
  readonly maxLuminance: number;
}

export interface VignetteProfileConfig {
  readonly enabled: boolean;
  readonly strength: number;
}

export interface SmaaProfileConfig {
  readonly enabled: boolean;
}

export interface CasSharpenProfileConfig {
  readonly enabled: boolean;
  readonly sharpness: number;
}

export interface PostProcessingProfileConfig {
  readonly bloom: BloomProfileConfig;
  readonly bloomGuard: BloomGuardProfileConfig;
  readonly vignette: VignetteProfileConfig;
  readonly smaa: SmaaProfileConfig;
  readonly cas: CasSharpenProfileConfig;
}

export interface FaceSdfProfileConfig {
  readonly enabled: boolean;
  readonly softness: number;
  readonly sssIntensity: number;
  readonly shadowStrength: number;
  readonly sssOuterHex: string;
  readonly sssInnerHex: string;
  readonly maskStrength?: number;
  readonly bangShadowStrength?: number;
  readonly horizontalProj?: boolean;
}

export interface CelExtensionProfileConfig {
  readonly enabled: boolean;
  readonly useKeyFilter: boolean;
  /**
   * Multiplier (0..2, default 1) for the DesktopCel Hair-profile anisotropic
   * specular intensity (`DEFAULT_HAIR_SPEC_INTENSITY = 0.44`). Optional so
   * existing v1.0 JSON profiles without the field stay valid (defaults to 1).
   */
  readonly hairSpecScale?: number;
  readonly faceSdf: FaceSdfProfileConfig;
  /**
   * Optional calibrated Anime Material extension (flow-map dual-lobe hair,
   * stylized metal/crystal/ribbon accessories, and role-aware soft-profile shading).
   * Omitted in `NEEKO_BASELINE_PROFILE` for zero-regression backward compatibility.
   */
  readonly animeMaterial?: AnimeMaterialExtensionConfig;
  /**
   * Optional G4/G7 dedicated eye shader configuration (`Neeko_Eye_Iris`, `Neeko_Eye_Cornea`, `Mat_Sclera`).
   * Omitted in `NEEKO_BASELINE_PROFILE` for zero-regression backward compatibility.
   */
  readonly eyeShader?: EyeShaderConfig;
  /**
   * Optional G7 stencil-gated brow & upper-eyelash transparency through `Neeko_Hair_Bangs`.
   */
  readonly browThrough?: BrowThroughConfig;
  /**
   * Optional G7 camera-distance-adaptive outline thickness scaling.
   */
  readonly outlineDistanceAdaptive?: boolean;
}

export interface MToonTuningProfileConfig {
  readonly rimLightIntensity: number;
  readonly shadeSoftnessOffset: number;
}

export interface PbrMaterialOverridesConfig {
  readonly envMapIntensity?: number;
  readonly roughnessScale?: number;
  readonly metalnessScale?: number;
}

export interface MaterialRulesProfileConfig {
  readonly shaderModel: MaterialShaderModel;
  readonly maxAnisotropy: number;
  readonly celExtension: CelExtensionProfileConfig;
  readonly mtoonTuning: MToonTuningProfileConfig;
  readonly pbrOverrides?: PbrMaterialOverridesConfig;
}

export interface RenderingProfile {
  readonly version: '1.0';
  readonly name: string;
  readonly renderer: RendererProfileConfig;
  readonly lighting: LightingProfileConfig;
  readonly postProcessing: PostProcessingProfileConfig;
  readonly materialRules: MaterialRulesProfileConfig;
}

/**
 * Canonical baseline rendering profile matching `apps/client` production defaults:
 * - AgX tone mapping @ exposure 0.98
 * - Key light az=36°, el=44°, intensity=1.15; IBL=0.28
 * - Strict HDR Selective Bloom (threshold 1.80, strength 0.18, radius 0.34),
 *   BloomGuard maxLuminance 0.92, Vignette 0.08, CAS sharpness 0.22
 * - MToon + DesktopCel + Face SDF defaults (softness 0.075, sssIntensity 0.16, shadowStrength 0.85)
 */
export const NEEKO_BASELINE_PROFILE: RenderingProfile = {
  version: '1.0',
  name: 'neeko-baseline',
  renderer: {
    toneMapping: 'AgX',
    exposure: 0.98,
    maxDpr: 1.75,
    msaaSamples: 4,
    shadowMapSize: 4096,
  },
  lighting: {
    keyLight: {
      azimuthDeg: 36,
      elevationDeg: 44,
      intensity: 1.15,
      colorHex: '#fff5e8',
    },
    rimLight: {
      intensity: 1.15,
      colorHex: '#9e78ff',
    },
    ambient: {
      intensity: 0.72,
      colorHex: '#f2d9f0',
    },
    ibl: {
      enabled: true,
      intensity: 0.28,
    },
  },
  postProcessing: {
    bloom: {
      enabled: true,
      threshold: 1.8,
      strength: 0.18,
      radius: 0.34,
      halfResolution: true,
    },
    bloomGuard: {
      enabled: false,
      maxLuminance: 0.92,
    },
    vignette: {
      enabled: true,
      strength: 0.08,
    },
    smaa: {
      enabled: true,
    },
    cas: {
      enabled: true,
      sharpness: 0.22,
    },
  },
  materialRules: {
    shaderModel: 'mtoon',
    maxAnisotropy: 8,
    celExtension: {
      enabled: true,
      useKeyFilter: true,
      hairSpecScale: 1.0,
      faceSdf: {
        enabled: true,
        softness: 0.075,
        sssIntensity: 0.16,
        shadowStrength: 0.85,
        sssOuterHex: DEFAULT_FACE_SDF_SSS_OUTER_HEX,
        sssInnerHex: DEFAULT_FACE_SDF_SSS_INNER_HEX,
      },
    },
    mtoonTuning: {
      rimLightIntensity: 1.0,
      shadeSoftnessOffset: 0.0,
    },
  },
};

/**
 * Calibrated Anime Material & Lighting v1 Champion Profile (ACES Filmic @ 0.98):
 * - Layered key (1.25 @ 32°/32°) + cool fill (0.42 @ -55°/18°) + rim (1.45) + lowered ambient (0.42) & IBL (0.20)
 * - Flow-map dual-lobe anisotropic hair (`flow_dual_color`) + legacy DesktopCel hairSpecScale disabled (0)
 * - Stylized multi-material accessories (metal, translucent crystal, satin/fuzz ribbons) + soft_profile shading
 */
export const NEEKO_ANIME_V1_CAL_ACES_PROFILE: RenderingProfile = {
  ...NEEKO_BASELINE_PROFILE,
  name: 'neeko-anime-v1-cal-aces',
  renderer: {
    ...NEEKO_BASELINE_PROFILE.renderer,
    toneMapping: 'ACES',
    exposure: 0.98,
  },
  lighting: {
    keyLight: {
      azimuthDeg: 32,
      elevationDeg: 32,
      intensity: 1.25,
      colorHex: '#fff0dc',
    },
    fillLight: {
      enabled: true,
      azimuthDeg: -55,
      elevationDeg: 18,
      intensity: 0.42,
      colorHex: '#bcc8ff',
    },
    rimLight: {
      intensity: 1.45,
      colorHex: '#9fc2ff',
    },
    ambient: {
      intensity: 0.42,
      colorHex: '#f2eeff',
    },
    ibl: {
      enabled: true,
      intensity: 0.2,
    },
  },
  materialRules: {
    ...NEEKO_BASELINE_PROFILE.materialRules,
    celExtension: {
      ...NEEKO_BASELINE_PROFILE.materialRules.celExtension,
      hairSpecScale: 0,
      animeMaterial: { ...DEFAULT_ANIME_MATERIAL_CONFIG },
    },
  },
};

/**
 * AgX-compatible variant of `NEEKO_ANIME_V1_CAL_ACES_PROFILE` for scenes or
 * render targets locked to AgX tone mapping.
 */
export const NEEKO_ANIME_V1_CAL_AGX_PROFILE: RenderingProfile = {
  ...NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  name: 'neeko-anime-v1-cal-agx',
  renderer: {
    ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.renderer,
    toneMapping: 'AgX',
  },
};

/**
 * G4 Anime Final Profile (ACES Filmic @ 0.98):
 * Extends `NEEKO_ANIME_V1_CAL_ACES_PROFILE` with G4 FaceShadowMask/BangShadow
 * parameters and dedicated eye shader (`Neeko_Eye_Iris` + `Neeko_Eye_Cornea`).
 */
export const NEEKO_G4_ANIME_PROFILE: RenderingProfile = {
  ...NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  name: 'neeko-g4-anime',
  materialRules: {
    ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules,
    celExtension: {
      ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension,
      faceSdf: {
        ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension.faceSdf,
        maskStrength: 0.7,
        bangShadowStrength: 0.42,
      },
      eyeShader: { ...DEFAULT_EYE_SHADER_CONFIG },
    },
  },
};

/**
 * G7 Luminous Anime Game Profile (ACES Filmic @ 1.08, DPR 2.0, 4xMSAA + SMAA, restrained CAS 0.14):
 * - A1: Stencil-gated brow & upper eyelash transparency through `Neeko_Hair_Bangs`
 * - A2/A3: Luminous peach skin lift, clean sclera upper-lid gradient, iris crescent glow, dual shimmer catchlights, lip gloss
 * - B1/B2-a/B3: Backlit-only hair rim, jagged anime angel-ring shift map, tip lift & bangs skin-scatter warmth
 * - C1-b/C2/C3: Blender-baked ILM crease AO & specular mask, distance-adaptive colored outlines, left-leg sock translucency
 * - D1-a/D2/D3: Crisp bright ACES exposure, warm front fill separation, crystal HDR sparkle bloom
 * - Face SDF: Horizontal-plane projection + sculpted nose/cheek SDF + crisp cel edge (softness 0.028) + warm 2D SSS
 */
export const NEEKO_G7_ANIME_PROFILE: RenderingProfile = {
  version: '1.0',
  name: 'neeko-g7-anime',
  renderer: {
    toneMapping: 'ACES',
    exposure: 1.08,
    maxDpr: 2.0,
    msaaSamples: 4,
    shadowMapSize: 4096,
  },
  lighting: {
    keyLight: {
      azimuthDeg: 24,
      elevationDeg: 30,
      intensity: 1.46,
      colorHex: '#fff4e8',
    },
    fillLight: {
      enabled: true,
      azimuthDeg: -48,
      elevationDeg: 14,
      intensity: 0.56,
      colorHex: '#ffeef6',
    },
    rimLight: {
      intensity: 1.35,
      colorHex: '#b8d4ff',
    },
    ambient: {
      intensity: 0.54,
      colorHex: '#fff0f7',
    },
    ibl: {
      enabled: true,
      intensity: 0.24,
    },
  },
  postProcessing: {
    bloom: {
      enabled: true,
      threshold: 1.65,
      strength: 0.2,
      radius: 0.36,
      halfResolution: true,
    },
    bloomGuard: {
      enabled: false,
      maxLuminance: 0.92,
    },
    vignette: {
      enabled: true,
      strength: 0.05,
    },
    smaa: {
      enabled: true,
    },
    cas: {
      enabled: true,
      sharpness: 0.14,
    },
  },
  materialRules: {
    shaderModel: 'mtoon',
    maxAnisotropy: 8,
    celExtension: {
      enabled: true,
      useKeyFilter: true,
      hairSpecScale: 0,
      faceSdf: {
        enabled: true,
        softness: 0.028,
        sssIntensity: 0.26,
        shadowStrength: 0.92,
        sssOuterHex: '#FFAE73',
        sssInnerHex: '#FF7090',
        maskStrength: 0.42,
        bangShadowStrength: 0.1,
        horizontalProj: true,
      },
      animeMaterial: { ...DEFAULT_G7_ANIME_MATERIAL_CONFIG },
      eyeShader: { ...DEFAULT_G7_EYE_SHADER_CONFIG },
      browThrough: { ...DEFAULT_BROW_THROUGH_CONFIG },
      outlineDistanceAdaptive: true,
    },
    mtoonTuning: {
      rimLightIntensity: 1.0,
      shadeSoftnessOffset: 0.0,
    },
  },
};

const VALID_TONE_MAPPINGS = new Set<LookDevToneMappingMode>(['AgX', 'Neutral', 'ACES']);
const VALID_SHADER_MODELS = new Set<MaterialShaderModel>(['mtoon', 'pbr']);
const VALID_ANIME_HAIR_MODES = new Set<AnimeHairMode>([
  'off',
  'art_mask',
  'flow_single',
  'flow_dual',
  'flow_dual_color',
]);
const VALID_ANIME_SHADING_MODES = new Set<AnimeShadingProfileMode>([
  'stock',
  'soft_profile',
  'ramp3',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectObject(obj: Record<string, unknown>, key: string, path: string): Record<string, unknown> {
  const value = obj[key];
  if (!isRecord(value)) {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be an object`);
  }
  return value;
}

function expectFiniteNumber(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  min?: number,
  max?: number,
): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be a finite number`);
  }
  if (min !== undefined && value < min) {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be >= ${min}`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be <= ${max}`);
  }
  return value;
}

function expectOptionalFiniteNumber(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  min?: number,
  max?: number,
): number | undefined {
  if (obj[key] === undefined) return undefined;
  return expectFiniteNumber(obj, key, path, min, max);
}

function expectBoolean(obj: Record<string, unknown>, key: string, path: string): boolean {
  const value = obj[key];
  if (typeof value !== 'boolean') {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be a boolean`);
  }
  return value;
}

function expectNonEmptyString(obj: Record<string, unknown>, key: string, path: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid RenderingProfile: "${path}.${key}" must be a non-empty string`);
  }
  return value;
}

/**
 * Parses and validates a `RenderingProfile` from a JSON string or raw object.
 */
export function parseRenderingProfile(input: string | unknown): RenderingProfile {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input) as unknown;
    } catch (err) {
      throw new Error(
        `Invalid RenderingProfile JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (!isRecord(raw)) {
    throw new Error('Invalid RenderingProfile: root must be an object');
  }

  if (raw.version !== '1.0') {
    throw new Error(`Invalid RenderingProfile: unsupported version "${String(raw.version)}"`);
  }

  const name = expectNonEmptyString(raw, 'name', 'root');

  const rendererObj = expectObject(raw, 'renderer', 'root');
  const toneMapping = rendererObj.toneMapping;
  if (typeof toneMapping !== 'string' || !VALID_TONE_MAPPINGS.has(toneMapping as LookDevToneMappingMode)) {
    throw new Error(`Invalid RenderingProfile: "renderer.toneMapping" must be AgX | Neutral | ACES`);
  }

  const renderer: RendererProfileConfig = {
    toneMapping: toneMapping as LookDevToneMappingMode,
    exposure: expectFiniteNumber(rendererObj, 'exposure', 'renderer', 0.1, 4),
    maxDpr: expectFiniteNumber(rendererObj, 'maxDpr', 'renderer', 0.5, 4),
    msaaSamples: expectFiniteNumber(rendererObj, 'msaaSamples', 'renderer', 0, 16),
    shadowMapSize: expectFiniteNumber(rendererObj, 'shadowMapSize', 'renderer', 256, 8192),
  };

  const lightingObj = expectObject(raw, 'lighting', 'root');
  const keyLightObj = expectObject(lightingObj, 'keyLight', 'lighting');
  const rimLightObj = expectObject(lightingObj, 'rimLight', 'lighting');
  const ambientObj = expectObject(lightingObj, 'ambient', 'lighting');
  const iblObj = expectObject(lightingObj, 'ibl', 'lighting');

  let fillLight: FillLightProfileConfig | undefined;
  if (lightingObj.fillLight !== undefined) {
    const fillObj = expectObject(lightingObj, 'fillLight', 'lighting');
    fillLight = {
      enabled: expectBoolean(fillObj, 'enabled', 'lighting.fillLight'),
      azimuthDeg: expectFiniteNumber(fillObj, 'azimuthDeg', 'lighting.fillLight', -360, 360),
      elevationDeg: expectFiniteNumber(fillObj, 'elevationDeg', 'lighting.fillLight', 0, 90),
      intensity: expectFiniteNumber(fillObj, 'intensity', 'lighting.fillLight', 0, 10),
      colorHex: expectNonEmptyString(fillObj, 'colorHex', 'lighting.fillLight'),
    };
  }

  const lighting: LightingProfileConfig = {
    keyLight: {
      azimuthDeg: expectFiniteNumber(keyLightObj, 'azimuthDeg', 'lighting.keyLight', -360, 360),
      elevationDeg: expectFiniteNumber(keyLightObj, 'elevationDeg', 'lighting.keyLight', 0, 90),
      intensity: expectFiniteNumber(keyLightObj, 'intensity', 'lighting.keyLight', 0, 10),
      colorHex: expectNonEmptyString(keyLightObj, 'colorHex', 'lighting.keyLight'),
    },
    ...(fillLight ? { fillLight } : {}),
    rimLight: {
      intensity: expectFiniteNumber(rimLightObj, 'intensity', 'lighting.rimLight', 0, 10),
      colorHex: expectNonEmptyString(rimLightObj, 'colorHex', 'lighting.rimLight'),
    },
    ambient: {
      intensity: expectFiniteNumber(ambientObj, 'intensity', 'lighting.ambient', 0, 5),
      colorHex: expectNonEmptyString(ambientObj, 'colorHex', 'lighting.ambient'),
    },
    ibl: {
      enabled: expectBoolean(iblObj, 'enabled', 'lighting.ibl'),
      intensity: expectFiniteNumber(iblObj, 'intensity', 'lighting.ibl', 0, 5),
    },
  };

  const postObj = expectObject(raw, 'postProcessing', 'root');
  const bloomObj = expectObject(postObj, 'bloom', 'postProcessing');
  const bloomGuardObj = expectObject(postObj, 'bloomGuard', 'postProcessing');
  const vignetteObj = expectObject(postObj, 'vignette', 'postProcessing');
  const smaaObj = expectObject(postObj, 'smaa', 'postProcessing');
  const casObj = expectObject(postObj, 'cas', 'postProcessing');

  const postProcessing: PostProcessingProfileConfig = {
    bloom: {
      enabled: expectBoolean(bloomObj, 'enabled', 'postProcessing.bloom'),
      threshold: expectFiniteNumber(bloomObj, 'threshold', 'postProcessing.bloom', 0, 10),
      strength: expectFiniteNumber(bloomObj, 'strength', 'postProcessing.bloom', 0, 5),
      radius: expectFiniteNumber(bloomObj, 'radius', 'postProcessing.bloom', 0, 2),
      halfResolution: expectBoolean(bloomObj, 'halfResolution', 'postProcessing.bloom'),
    },
    bloomGuard: {
      enabled: expectBoolean(bloomGuardObj, 'enabled', 'postProcessing.bloomGuard'),
      maxLuminance: expectFiniteNumber(bloomGuardObj, 'maxLuminance', 'postProcessing.bloomGuard', 0.1, 4),
    },
    vignette: {
      enabled: expectBoolean(vignetteObj, 'enabled', 'postProcessing.vignette'),
      strength: expectFiniteNumber(vignetteObj, 'strength', 'postProcessing.vignette', 0, 1),
    },
    smaa: {
      enabled: expectBoolean(smaaObj, 'enabled', 'postProcessing.smaa'),
    },
    cas: {
      enabled: expectBoolean(casObj, 'enabled', 'postProcessing.cas'),
      sharpness: expectFiniteNumber(casObj, 'sharpness', 'postProcessing.cas', 0, 1),
    },
  };

  const matObj = expectObject(raw, 'materialRules', 'root');
  const shaderModel = matObj.shaderModel;
  if (typeof shaderModel !== 'string' || !VALID_SHADER_MODELS.has(shaderModel as MaterialShaderModel)) {
    throw new Error('Invalid RenderingProfile: "materialRules.shaderModel" must be mtoon | pbr');
  }

  const celObj = expectObject(matObj, 'celExtension', 'materialRules');
  const faceSdfObj = expectObject(celObj, 'faceSdf', 'materialRules.celExtension');
  const mtoonTuningObj = expectObject(matObj, 'mtoonTuning', 'materialRules');

  let pbrOverrides: PbrMaterialOverridesConfig | undefined;
  if (matObj.pbrOverrides !== undefined) {
    const pbrObj = expectObject(matObj, 'pbrOverrides', 'materialRules');
    pbrOverrides = {
      envMapIntensity: expectOptionalFiniteNumber(pbrObj, 'envMapIntensity', 'materialRules.pbrOverrides', 0, 5),
      roughnessScale: expectOptionalFiniteNumber(pbrObj, 'roughnessScale', 'materialRules.pbrOverrides', 0, 4),
      metalnessScale: expectOptionalFiniteNumber(pbrObj, 'metalnessScale', 'materialRules.pbrOverrides', 0, 4),
    };
  }

  let animeMaterial: AnimeMaterialExtensionConfig | undefined;
  if (celObj.animeMaterial !== undefined) {
    const animeObj = expectObject(celObj, 'animeMaterial', 'materialRules.celExtension');
    const hairMode = animeObj.hairMode;
    if (typeof hairMode !== 'string' || !VALID_ANIME_HAIR_MODES.has(hairMode as AnimeHairMode)) {
      throw new Error(
        'Invalid RenderingProfile: "materialRules.celExtension.animeMaterial.hairMode" must be off | art_mask | flow_single | flow_dual | flow_dual_color',
      );
    }
    const shadingProfileMode = animeObj.shadingProfileMode;
    if (
      typeof shadingProfileMode !== 'string' ||
      !VALID_ANIME_SHADING_MODES.has(shadingProfileMode as AnimeShadingProfileMode)
    ) {
      throw new Error(
        'Invalid RenderingProfile: "materialRules.celExtension.animeMaterial.shadingProfileMode" must be stock | soft_profile | ramp3',
      );
    }
    animeMaterial = {
      enabled: expectBoolean(animeObj, 'enabled', 'materialRules.celExtension.animeMaterial'),
      hairMode: hairMode as AnimeHairMode,
      hairLobe1Strength: expectFiniteNumber(
        animeObj,
        'hairLobe1Strength',
        'materialRules.celExtension.animeMaterial',
        0,
        3,
      ),
      hairLobe2Strength: expectFiniteNumber(
        animeObj,
        'hairLobe2Strength',
        'materialRules.celExtension.animeMaterial',
        0,
        3,
      ),
      hairColorRimStrength: expectFiniteNumber(
        animeObj,
        'hairColorRimStrength',
        'materialRules.celExtension.animeMaterial',
        0,
        3,
      ),
      accessoryStylized: expectBoolean(
        animeObj,
        'accessoryStylized',
        'materialRules.celExtension.animeMaterial',
      ),
      crystalTranslucencyStrength: expectFiniteNumber(
        animeObj,
        'crystalTranslucencyStrength',
        'materialRules.celExtension.animeMaterial',
        0,
        4,
      ),
      ribbonSheenStrength: expectFiniteNumber(
        animeObj,
        'ribbonSheenStrength',
        'materialRules.celExtension.animeMaterial',
        0,
        3,
      ),
      ribbonFuzzStrength: expectFiniteNumber(
        animeObj,
        'ribbonFuzzStrength',
        'materialRules.celExtension.animeMaterial',
        0,
        3,
      ),
      shadingProfileMode: shadingProfileMode as AnimeShadingProfileMode,
      ...(animeObj.hairJaggedStrength !== undefined
        ? {
            hairJaggedStrength: expectFiniteNumber(
              animeObj,
              'hairJaggedStrength',
              'materialRules.celExtension.animeMaterial',
              0,
              2,
            ),
          }
        : {}),
      ...(animeObj.hairBackRimOnly !== undefined
        ? {
            hairBackRimOnly: expectBoolean(
              animeObj,
              'hairBackRimOnly',
              'materialRules.celExtension.animeMaterial',
            ),
          }
        : {}),
      ...(animeObj.hairTipLift !== undefined
        ? {
            hairTipLift: expectFiniteNumber(
              animeObj,
              'hairTipLift',
              'materialRules.celExtension.animeMaterial',
              0,
              2,
            ),
          }
        : {}),
      ...(animeObj.hairBangsSkinTint !== undefined
        ? {
            hairBangsSkinTint: expectFiniteNumber(
              animeObj,
              'hairBangsSkinTint',
              'materialRules.celExtension.animeMaterial',
              0,
              1,
            ),
          }
        : {}),
      ...(animeObj.ilmAoStrength !== undefined
        ? {
            ilmAoStrength: expectFiniteNumber(
              animeObj,
              'ilmAoStrength',
              'materialRules.celExtension.animeMaterial',
              0,
              2,
            ),
          }
        : {}),
      ...(animeObj.skinLift !== undefined
        ? {
            skinLift: expectFiniteNumber(
              animeObj,
              'skinLift',
              'materialRules.celExtension.animeMaterial',
              0.5,
              2,
            ),
          }
        : {}),
      ...(animeObj.lipGlossStrength !== undefined
        ? {
            lipGlossStrength: expectFiniteNumber(
              animeObj,
              'lipGlossStrength',
              'materialRules.celExtension.animeMaterial',
              0,
              2,
            ),
          }
        : {}),
      ...(animeObj.sockTranslucency !== undefined
        ? {
            sockTranslucency: expectFiniteNumber(
              animeObj,
              'sockTranslucency',
              'materialRules.celExtension.animeMaterial',
              0,
              1,
            ),
          }
        : {}),
      ...(animeObj.crystalBloomBoost !== undefined
        ? {
            crystalBloomBoost: expectFiniteNumber(
              animeObj,
              'crystalBloomBoost',
              'materialRules.celExtension.animeMaterial',
              0.5,
              5,
            ),
          }
        : {}),
    };
  }

  let eyeShader: EyeShaderConfig | undefined;
  if (celObj.eyeShader !== undefined) {
    const eyeObj = expectObject(celObj, 'eyeShader', 'materialRules.celExtension');
    eyeShader = {
      enabled: expectBoolean(eyeObj, 'enabled', 'materialRules.celExtension.eyeShader'),
      irisParallaxDepth: expectFiniteNumber(
        eyeObj,
        'irisParallaxDepth',
        'materialRules.celExtension.eyeShader',
        0,
        1,
      ),
      limbalDarkening: expectFiniteNumber(
        eyeObj,
        'limbalDarkening',
        'materialRules.celExtension.eyeShader',
        0,
        1,
      ),
      specularStrength: expectFiniteNumber(
        eyeObj,
        'specularStrength',
        'materialRules.celExtension.eyeShader',
        0,
        3,
      ),
      corneaFresnel: expectFiniteNumber(
        eyeObj,
        'corneaFresnel',
        'materialRules.celExtension.eyeShader',
        0,
        2,
      ),
      ...(eyeObj.crescentGlow !== undefined
        ? {
            crescentGlow: expectFiniteNumber(
              eyeObj,
              'crescentGlow',
              'materialRules.celExtension.eyeShader',
              0,
              2,
            ),
          }
        : {}),
      ...(eyeObj.scleraLift !== undefined
        ? {
            scleraLift: expectFiniteNumber(
              eyeObj,
              'scleraLift',
              'materialRules.celExtension.eyeShader',
              0,
              1,
            ),
          }
        : {}),
      ...(eyeObj.shimmerStrength !== undefined
        ? {
            shimmerStrength: expectFiniteNumber(
              eyeObj,
              'shimmerStrength',
              'materialRules.celExtension.eyeShader',
              0,
              2,
            ),
          }
        : {}),
    };
  }

  let browThrough: BrowThroughConfig | undefined;
  if (celObj.browThrough !== undefined) {
    const browObj = expectObject(celObj, 'browThrough', 'materialRules.celExtension');
    const realtimeBangsShadow =
      browObj.realtimeBangsShadow === undefined
        ? undefined
        : expectBoolean(
            browObj,
            'realtimeBangsShadow',
            'materialRules.celExtension.browThrough',
          );
    const bangsShadowStrength = expectOptionalFiniteNumber(
      browObj,
      'bangsShadowStrength',
      'materialRules.celExtension.browThrough',
      0,
      1,
    );
    browThrough = {
      enabled: expectBoolean(browObj, 'enabled', 'materialRules.celExtension.browThrough'),
      browOpacity: expectFiniteNumber(browObj, 'browOpacity', 'materialRules.celExtension.browThrough', 0, 1),
      lashOpacity: expectFiniteNumber(browObj, 'lashOpacity', 'materialRules.celExtension.browThrough', 0, 1),
      ...(realtimeBangsShadow !== undefined ? { realtimeBangsShadow } : {}),
      ...(bangsShadowStrength !== undefined ? { bangsShadowStrength } : {}),
    };
  }

  const outlineDistanceAdaptive =
    celObj.outlineDistanceAdaptive === undefined
      ? undefined
      : expectBoolean(celObj, 'outlineDistanceAdaptive', 'materialRules.celExtension');

  const faceHorizontalProj =
    faceSdfObj.horizontalProj === undefined
      ? undefined
      : expectBoolean(faceSdfObj, 'horizontalProj', 'materialRules.celExtension.faceSdf');

  const faceMaskStrength = expectOptionalFiniteNumber(
    faceSdfObj,
    'maskStrength',
    'materialRules.celExtension.faceSdf',
    0,
    1,
  );
  const faceBangShadowStrength = expectOptionalFiniteNumber(
    faceSdfObj,
    'bangShadowStrength',
    'materialRules.celExtension.faceSdf',
    0,
    1,
  );

  const materialRules: MaterialRulesProfileConfig = {
    shaderModel: shaderModel as MaterialShaderModel,
    maxAnisotropy: expectFiniteNumber(matObj, 'maxAnisotropy', 'materialRules', 1, 16),
    celExtension: {
      enabled: expectBoolean(celObj, 'enabled', 'materialRules.celExtension'),
      useKeyFilter: expectBoolean(celObj, 'useKeyFilter', 'materialRules.celExtension'),
      hairSpecScale:
        celObj.hairSpecScale === undefined
          ? 1
          : expectFiniteNumber(celObj, 'hairSpecScale', 'materialRules.celExtension', 0, 2),
      faceSdf: {
        enabled: expectBoolean(faceSdfObj, 'enabled', 'materialRules.celExtension.faceSdf'),
        softness: expectFiniteNumber(faceSdfObj, 'softness', 'materialRules.celExtension.faceSdf', 0.005, 0.5),
        sssIntensity: expectFiniteNumber(faceSdfObj, 'sssIntensity', 'materialRules.celExtension.faceSdf', 0, 2),
        shadowStrength: expectFiniteNumber(faceSdfObj, 'shadowStrength', 'materialRules.celExtension.faceSdf', 0, 1),
        sssOuterHex: expectNonEmptyString(faceSdfObj, 'sssOuterHex', 'materialRules.celExtension.faceSdf'),
        sssInnerHex: expectNonEmptyString(faceSdfObj, 'sssInnerHex', 'materialRules.celExtension.faceSdf'),
        ...(faceMaskStrength !== undefined ? { maskStrength: faceMaskStrength } : {}),
        ...(faceBangShadowStrength !== undefined ? { bangShadowStrength: faceBangShadowStrength } : {}),
        ...(faceHorizontalProj !== undefined ? { horizontalProj: faceHorizontalProj } : {}),
      },
      ...(animeMaterial ? { animeMaterial } : {}),
      ...(eyeShader ? { eyeShader } : {}),
      ...(browThrough ? { browThrough } : {}),
      ...(outlineDistanceAdaptive !== undefined ? { outlineDistanceAdaptive } : {}),
    },
    mtoonTuning: {
      rimLightIntensity: expectFiniteNumber(mtoonTuningObj, 'rimLightIntensity', 'materialRules.mtoonTuning', 0, 2),
      shadeSoftnessOffset: expectFiniteNumber(
        mtoonTuningObj,
        'shadeSoftnessOffset',
        'materialRules.mtoonTuning',
        -0.5,
        0.5,
      ),
    },
    ...(pbrOverrides ? { pbrOverrides } : {}),
  };

  return {
    version: '1.0',
    name,
    renderer,
    lighting,
    postProcessing,
    materialRules,
  };
}

/**
 * Validates and serializes a `RenderingProfile` to formatted JSON.
 */
export function serializeRenderingProfile(profile: RenderingProfile): string {
  const validated = parseRenderingProfile(profile);
  return JSON.stringify(validated, null, 2);
}
