/**
 * Configuration schema + defaults for the isolated Anime Material Lab.
 *
 * Every experiment resolves to one complete `LabConfig`; only the fields an
 * experiment explicitly overrides differ from the baseline defaults. The
 * baseline defaults mirror `NEEKO_BASELINE_PROFILE` plus the production Lab
 * scene/lighting setup exactly.
 */

export const CAMERA_IDS = [
  'front_bust',
  'three_quarter',
  'side_left',
  'side_right',
  'back_bust',
  'full_front',
  'full_34',
  'full_back',
  'hair_macro',
  'accessory_head',
  'accessory_torso',
  'backlit_bust',
  'qa_hair_closeup',
] as const;
export type CameraId = (typeof CAMERA_IDS)[number];

export const HAIR_MODES = [
  'baseline',
  'off',
  'pbr_reference',
  'art_mask',
  'flow_single',
  'flow_dual',
  'flow_dual_color',
] as const;
export type HairMode = (typeof HAIR_MODES)[number];

export const ACCESSORY_MODES = ['baseline', 'stylized_v1'] as const;
export type AccessoryMode = (typeof ACCESSORY_MODES)[number];

export const ACCESSORY_VARIANT_IDS = [
  'baseline',
  'stylized_v1',
  'metal_only',
  'crystal_only',
  'ribbon_only',
  'crystal_resin',
] as const;
export type AccessoryVariantId = (typeof ACCESSORY_VARIANT_IDS)[number];

export const SHADING_MODES = [
  'stock',
  'soft_param',
  'soft_uniform',
  'soft_profile',
  'ramp3',
] as const;
export type ShadingMode = (typeof SHADING_MODES)[number];

export const LIGHT_PRESET_IDS = [
  'baseline',
  'key_fill',
  'layered_v1',
  'soft_highkey',
  'backlit',
  'custom',
] as const;
export type LightPresetId = (typeof LIGHT_PRESET_IDS)[number];

export const BACKGROUND_IDS = ['dark', 'light', 'loft'] as const;
export type BackgroundId = (typeof BACKGROUND_IDS)[number];

export const TONE_MAPPING_IDS = ['AgX', 'Neutral', 'ACES'] as const;
export type ToneMappingId = (typeof TONE_MAPPING_IDS)[number];

export interface KeyLightConfig {
  azimuthDeg: number;
  elevationDeg: number;
  intensity: number;
  colorHex: string;
}

export interface FillLightConfig {
  enabled: boolean;
  azimuthDeg: number;
  elevationDeg: number;
  intensity: number;
  colorHex: string;
}

export interface RimLightConfig {
  intensity: number;
  colorHex: string;
  azimuthOffsetDeg: number;
  elevationDeg: number;
}

export interface AmbientLightConfig {
  hemiIntensity: number;
  hemiSkyHex: string;
  hemiGroundHex: string;
}

export interface IblConfig {
  intensity: number;
}

export interface LightingConfig {
  preset: LightPresetId;
  bg: BackgroundId;
  key: KeyLightConfig;
  fill: FillLightConfig;
  rim: RimLightConfig;
  ambient: AmbientLightConfig;
  ibl: IblConfig;
}

export interface RendererConfig {
  toneMapping: ToneMappingId;
  exposure: number;
  bloomEnabled: boolean;
  bloomThreshold: number;
  bloomStrength: number;
  bloomRadius: number;
  casEnabled: boolean;
  casSharpness: number;
  smaaEnabled: boolean;
  vignetteEnabled: boolean;
  vignetteStrength: number;
  anisotropy: number;
}

export interface ShadingSoftParamConfig {
  toonyScale: number;
  shiftDelta: number;
  giScale: number;
}

export interface ShadingProfileEdgesConfig {
  skin: number;
  hair: number;
  cloth: number;
  hard: number;
}

export interface ShadingRampConfig {
  lowerStart: number;
  lowerEnd: number;
  upperStart: number;
  upperEnd: number;
  mid: number;
}

export interface ShadingConfig {
  mode: ShadingMode;
  softParam: ShadingSoftParamConfig;
  uniformEdge: number;
  profileEdges: ShadingProfileEdgesConfig;
  ramp: ShadingRampConfig;
}

export interface HairLobeConfig {
  /** Kajiya-Kay exponent: higher = narrower lobe. */
  power: number;
  /** Normal-direction tangent shift (Kajiya-Kay angular shift). */
  shift: number;
  colorHex: string;
  strength: number;
}

export interface HairPbrReferenceConfig {
  roughness: number;
  metalness: number;
  anisotropy: number;
  envMapIntensity: number;
}

export interface HairConfig {
  mode: HairMode;
  /** When true (and the flow texture exists) derive the tangent from UV flow; otherwise head-up fallback. */
  useFlowMap: boolean;
  maskStrength: number;
  maskLo: number;
  maskHi: number;
  lobe1: HairLobeConfig;
  lobe2: HairLobeConfig;
  litGateMin: number;
  litGateMax: number;
  colorShadeHex: string;
  colorShadeMix: number;
  colorShadingShiftDelta: number;
  colorRimHex: string;
  colorRimStrength: number;
  pbr: HairPbrReferenceConfig;
}

export interface AccessoryConfig {
  mode: AccessoryMode;
  metal: boolean;
  crystal: boolean;
  ribbon: boolean;
  crystalResin: boolean;

  metalStrength: number;
  metalEnvStrength: number;
  metalGradAHex: string;
  metalGradBHex: string;
  metalKeyColorHex: string;
  metalKeyStrength: number;
  metalRimColorHex: string;
  metalRimStrength: number;

  crystalRimCoolHex: string;
  crystalRimWarmHex: string;
  crystalSpecColorHex: string;
  crystalInternalAHex: string;
  crystalInternalBHex: string;
  crystalRimStrength: number;
  crystalGlintStrength: number;
  crystalInternalStrength: number;
  crystalTranslucencyStrength: number;

  ribbonSheenColorHex: string;
  ribbonFuzzColorHex: string;
  ribbonSheenStrength: number;
  ribbonFuzzStrength: number;
}

export interface LabConfig {
  /** Reference experiment id when applied from the named matrix; null for ad-hoc configs. */
  experimentId: string | null;
  camera: CameraId;
  hair: HairConfig;
  accessory: AccessoryConfig;
  lighting: LightingConfig;
  shading: ShadingConfig;
  renderer: RendererConfig;
}

export type DeepPartial<T> = T extends readonly (infer U)[]
  ? readonly U[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export type LabConfigInput = DeepPartial<LabConfig>;

export interface ExperimentDefinition {
  readonly id: string;
  readonly suite: string;
  readonly description: string;
  readonly config: LabConfig;
}

/* -------------------------------------------------------------------------- */
/*                              Lighting presets                              */
/* -------------------------------------------------------------------------- */

const BASELINE_LIGHTING: LightingConfig = {
  preset: 'baseline',
  bg: 'dark',
  key: { azimuthDeg: 36, elevationDeg: 44, intensity: 1.15, colorHex: '#fff5e8' },
  fill: { enabled: false, azimuthDeg: -55, elevationDeg: 18, intensity: 0.38, colorHex: '#b8c8ff' },
  rim: { intensity: 1.15, colorHex: '#9e78ff', azimuthOffsetDeg: 150, elevationDeg: 28 },
  ambient: { hemiIntensity: 0.72, hemiSkyHex: '#f4ecff', hemiGroundHex: '#3b3552' },
  ibl: { intensity: 0.28 },
};

export const LIGHT_PRESETS: Readonly<Record<Exclude<LightPresetId, 'custom'>, LightingConfig>> = {
  baseline: BASELINE_LIGHTING,
  key_fill: {
    ...BASELINE_LIGHTING,
    preset: 'key_fill',
    key: { azimuthDeg: 30, elevationDeg: 32, intensity: 1.3, colorHex: '#fff1df' },
    fill: { enabled: true, azimuthDeg: -55, elevationDeg: 18, intensity: 0.38, colorHex: '#b8c8ff' },
  },
  layered_v1: {
    ...BASELINE_LIGHTING,
    preset: 'layered_v1',
    key: { azimuthDeg: 32, elevationDeg: 32, intensity: 1.32, colorHex: '#fff0dc' },
    fill: { enabled: true, azimuthDeg: -55, elevationDeg: 18, intensity: 0.42, colorHex: '#bcc8ff' },
    rim: { intensity: 1.45, colorHex: '#9fc2ff', azimuthOffsetDeg: 150, elevationDeg: 26 },
    ambient: { hemiIntensity: 0.42, hemiSkyHex: '#f2eeff', hemiGroundHex: '#3a3352' },
    ibl: { intensity: 0.2 },
  },
  soft_highkey: {
    ...BASELINE_LIGHTING,
    preset: 'soft_highkey',
    key: { azimuthDeg: 26, elevationDeg: 36, intensity: 1.18, colorHex: '#fff4e6' },
    fill: { enabled: true, azimuthDeg: -50, elevationDeg: 20, intensity: 0.5, colorHex: '#b8c8ff' },
    rim: { intensity: 1.15, colorHex: '#9e78ff', azimuthOffsetDeg: 150, elevationDeg: 28 },
    ambient: { hemiIntensity: 0.52, hemiSkyHex: '#f4ecff', hemiGroundHex: '#3b3552' },
    ibl: { intensity: 0.24 },
  },
  backlit: {
    ...BASELINE_LIGHTING,
    preset: 'backlit',
    key: { azimuthDeg: 155, elevationDeg: 32, intensity: 1.45, colorHex: '#ffe8d8' },
    fill: { enabled: true, azimuthDeg: -25, elevationDeg: 12, intensity: 0.45, colorHex: '#b9c6ff' },
    rim: { intensity: 1.25, colorHex: '#9e78ff', azimuthOffsetDeg: 150, elevationDeg: 28 },
    ambient: { hemiIntensity: 0.46, hemiSkyHex: '#f4ecff', hemiGroundHex: '#3b3552' },
    ibl: { intensity: 0.18 },
  },
};

export const LIGHTING_BACKGROUNDS: Readonly<
  Record<BackgroundId, { bgHex: string; floorHex: string; gridMajorHex: string; gridMinorHex: string }>
> = {
  dark: { bgHex: '#131622', floorHex: '#262b3d', gridMajorHex: '#3b4259', gridMinorHex: '#222738' },
  light: { bgHex: '#d9d5e2', floorHex: '#bdb8cc', gridMajorHex: '#a9a2ba', gridMinorHex: '#c9c3d6' },
  loft: { bgHex: '#e8dfd6', floorHex: '#cbbfb6', gridMajorHex: '#b4a69b', gridMinorHex: '#d8ccc3' },
};

/* -------------------------------------------------------------------------- */
/*                                  Hair                                      */
/* -------------------------------------------------------------------------- */

const BASE_HAIR_LOBE2_OFF: HairLobeConfig = {
  power: 1,
  shift: 0,
  colorHex: '#ff9bd0',
  strength: 0,
};

const BASELINE_HAIR: HairConfig = {
  mode: 'baseline',
  useFlowMap: false,
  maskStrength: 0.6,
  maskLo: 0.06,
  maskHi: 0.86,
  lobe1: { power: 34, shift: 0.09, colorHex: '#84d2ff', strength: 0 },
  lobe2: { ...BASE_HAIR_LOBE2_OFF },
  litGateMin: 0.04,
  litGateMax: 0.46,
  colorShadeHex: '#3b3f96',
  colorShadeMix: 0.34,
  colorShadingShiftDelta: 0.085,
  colorRimHex: '#a9c4ff',
  colorRimStrength: 0.38,
  pbr: { roughness: 0.3, metalness: 0, anisotropy: 0.85, envMapIntensity: 0.7 },
};

export const HAIR_VARIANTS: Readonly<Record<HairMode, HairConfig>> = {
  baseline: BASELINE_HAIR,
  off: {
    ...BASELINE_HAIR,
    mode: 'off',
  },
  pbr_reference: {
    ...BASELINE_HAIR,
    mode: 'pbr_reference',
  },
  art_mask: {
    ...BASELINE_HAIR,
    mode: 'art_mask',
    useFlowMap: false,
    maskStrength: 0.64,
    maskLo: 0.08,
    maskHi: 0.88,
    lobe1: { power: 18, shift: 0.07, colorHex: '#9aaeff', strength: 0.46 },
    lobe2: { power: 10, shift: -0.12, colorHex: '#c5a8ff', strength: 0.15 },
    litGateMin: 0.06,
    litGateMax: 0.5,
  },
  flow_single: {
    ...BASELINE_HAIR,
    mode: 'flow_single',
    useFlowMap: true,
    maskStrength: 0.52,
    maskLo: 0.12,
    maskHi: 0.92,
    lobe1: { power: 78, shift: 0.08, colorHex: '#90a8ff', strength: 0.68 },
    lobe2: { ...BASE_HAIR_LOBE2_OFF },
    litGateMin: 0.05,
    litGateMax: 0.48,
  },
  flow_dual: {
    ...BASELINE_HAIR,
    mode: 'flow_dual',
    useFlowMap: true,
    maskStrength: 0.5,
    maskLo: 0.1,
    maskHi: 0.92,
    lobe1: { power: 68, shift: 0.085, colorHex: '#92abff', strength: 0.7 },
    lobe2: { power: 32, shift: -0.15, colorHex: '#f6b4d6', strength: 0.22 },
    litGateMin: 0.05,
    litGateMax: 0.48,
  },
  flow_dual_color: {
    ...BASELINE_HAIR,
    mode: 'flow_dual_color',
    useFlowMap: true,
    maskStrength: 0.46,
    maskLo: 0.1,
    maskHi: 0.92,
    lobe1: { power: 64, shift: 0.09, colorHex: '#93adff', strength: 0.8 },
    lobe2: { power: 30, shift: -0.16, colorHex: '#f7b0d0', strength: 0.24 },
    litGateMin: 0.04,
    litGateMax: 0.46,
    colorShadeHex: '#343a8c',
    colorShadeMix: 0.28,
    colorShadingShiftDelta: 0.06,
    colorRimHex: '#a9b8ff',
    colorRimStrength: 0.3,
  },
};

export function isExperimentalHairMode(mode: HairMode): boolean {
  return mode === 'art_mask' || mode === 'flow_single' || mode === 'flow_dual' || mode === 'flow_dual_color';
}

/** Numeric shader selector for uLabHairMode (baseline/off/pbr share 0). */
export function hairShaderMode(mode: HairMode): number {
  switch (mode) {
    case 'art_mask':
      return 1;
    case 'flow_single':
      return 2;
    case 'flow_dual':
      return 3;
    case 'flow_dual_color':
      return 4;
    default:
      return 0;
  }
}

/* -------------------------------------------------------------------------- */
/*                                Accessories                                 */
/* -------------------------------------------------------------------------- */

export const BASELINE_ACCESSORY: AccessoryConfig = {
  mode: 'baseline',
  metal: false,
  crystal: false,
  ribbon: false,
  crystalResin: false,
  metalStrength: 1.9,
  metalEnvStrength: 0.95,
  metalGradAHex: '#35416f',
  metalGradBHex: '#eadfff',
  metalKeyColorHex: '#fff4e6',
  metalKeyStrength: 2.1,
  metalRimColorHex: '#b8d4ff',
  metalRimStrength: 0.7,
  crystalRimCoolHex: '#62e4ff',
  crystalRimWarmHex: '#ff72ca',
  crystalSpecColorHex: '#fff6ff',
  crystalInternalAHex: '#45d8ff',
  crystalInternalBHex: '#ff74cf',
  crystalRimStrength: 2.2,
  crystalGlintStrength: 2.8,
  crystalInternalStrength: 1.3,
  crystalTranslucencyStrength: 1.5,
  ribbonSheenColorHex: '#c4b8ff',
  ribbonFuzzColorHex: '#ffe0f2',
  ribbonSheenStrength: 0.9,
  ribbonFuzzStrength: 0.6,
};

export const STYLIZED_ACCESSORY: AccessoryConfig = {
  ...BASELINE_ACCESSORY,
  mode: 'stylized_v1',
  metal: true,
  crystal: true,
  ribbon: true,
  crystalResin: false,
};

export const ACCESSORY_VARIANT_CONFIGS: Readonly<Record<AccessoryVariantId, AccessoryConfig>> = {
  baseline: BASELINE_ACCESSORY,
  stylized_v1: STYLIZED_ACCESSORY,
  metal_only: { ...STYLIZED_ACCESSORY, metal: true, crystal: false, ribbon: false },
  crystal_only: { ...STYLIZED_ACCESSORY, metal: false, crystal: true, ribbon: false },
  ribbon_only: { ...STYLIZED_ACCESSORY, metal: false, crystal: false, ribbon: true },
  crystal_resin: { ...STYLIZED_ACCESSORY, metal: false, crystal: true, ribbon: false, crystalResin: true },
};

export function isStylizedAccessoryActive(config: AccessoryConfig): boolean {
  return config.mode === 'stylized_v1';
}

/* -------------------------------------------------------------------------- */
/*                                Shading                                     */
/* -------------------------------------------------------------------------- */

const BASE_SHADING: Omit<ShadingConfig, 'mode'> = {
  softParam: { toonyScale: 0.58, shiftDelta: 0.08, giScale: 0.8 },
  uniformEdge: 0.34,
  profileEdges: { skin: 0.34, hair: 0.42, cloth: 0.28, hard: 0.08 },
  ramp: { lowerStart: -0.46, lowerEnd: -0.24, upperStart: 0.12, upperEnd: 0.34, mid: 0.42 },
};

export const SHADING_MODE_DEFAULTS: Readonly<Record<ShadingMode, ShadingConfig>> = {
  stock: { ...BASE_SHADING, mode: 'stock' },
  soft_param: { ...BASE_SHADING, mode: 'soft_param' },
  soft_uniform: { ...BASE_SHADING, mode: 'soft_uniform' },
  soft_profile: { ...BASE_SHADING, mode: 'soft_profile' },
  ramp3: { ...BASE_SHADING, mode: 'ramp3' },
};

/** Numeric shader selector for uLabShadeMode (stock=0 is an exact pass-through). */
export function shadingShaderMode(mode: ShadingMode): number {
  switch (mode) {
    case 'soft_uniform':
      return 2;
    case 'soft_profile':
      return 3;
    case 'ramp3':
      return 4;
    default:
      // stock + soft_param both leave getShading untouched in GLSL.
      return 0;
  }
}

/* -------------------------------------------------------------------------- */
/*                                Renderer                                    */
/* -------------------------------------------------------------------------- */

export const BASELINE_RENDERER: RendererConfig = {
  toneMapping: 'AgX',
  exposure: 0.98,
  bloomEnabled: true,
  bloomThreshold: 1.8,
  bloomStrength: 0.18,
  bloomRadius: 0.34,
  casEnabled: true,
  casSharpness: 0.22,
  smaaEnabled: true,
  vignetteEnabled: true,
  vignetteStrength: 0.08,
  anisotropy: 8,
};

export const BASELINE_LAB_CONFIG: LabConfig = {
  experimentId: null,
  camera: 'three_quarter',
  hair: BASELINE_HAIR,
  accessory: BASELINE_ACCESSORY,
  lighting: BASELINE_LIGHTING,
  shading: SHADING_MODE_DEFAULTS.stock,
  renderer: BASELINE_RENDERER,
};

/* -------------------------------------------------------------------------- */
/*                             Clone + normalize                              */
/* -------------------------------------------------------------------------- */

export function cloneLabConfig(config: LabConfig): LabConfig {
  return structuredClone(config);
}

export function cloneHairConfig(hair: HairConfig): HairConfig {
  return structuredClone(hair);
}

export function cloneAccessoryConfig(accessory: AccessoryConfig): AccessoryConfig {
  return structuredClone(accessory);
}

export function cloneLightingConfig(lighting: LightingConfig): LightingConfig {
  return structuredClone(lighting);
}

export function cloneShadingConfig(shading: ShadingConfig): ShadingConfig {
  return structuredClone(shading);
}

export function cloneRendererConfig(renderer: RendererConfig): RendererConfig {
  return structuredClone(renderer);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeKnown(base: unknown, override: unknown, path: string): unknown {
  if (override === undefined) return structuredClone(base);
  if (isRecord(base)) {
    if (!isRecord(override)) {
      throw new Error(`Invalid lab config at "${path}": expected an object`);
    }
    const out: Record<string, unknown> = structuredClone(base);
    for (const [key, value] of Object.entries(override)) {
      if (value === undefined) continue;
      if (!(key in out)) {
        throw new Error(`Unknown lab config key "${path}.${key}"`);
      }
      out[key] = mergeKnown(out[key], value, `${path}.${key}`);
    }
    return out;
  }
  if (typeof base !== typeof override) {
    throw new Error(
      `Invalid lab config at "${path}": expected ${typeof base}, received ${typeof override}`,
    );
  }
  return override;
}

function assertFiniteNumbers(value: unknown, path: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Invalid lab config at "${path}": non-finite number`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertFiniteNumbers(item, `${path}[${idx}]`));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      assertFiniteNumbers(item, `${path}.${key}`);
    }
  }
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function assertHexFields(config: LabConfig): void {
  const hair = config.hair;
  const accessory = config.accessory;
  const lighting = config.lighting;
  const entries: Array<[string, string]> = [
    ['hair.lobe1.colorHex', hair.lobe1.colorHex],
    ['hair.lobe2.colorHex', hair.lobe2.colorHex],
    ['hair.colorShadeHex', hair.colorShadeHex],
    ['hair.colorRimHex', hair.colorRimHex],
    ['accessory.metalGradAHex', accessory.metalGradAHex],
    ['accessory.metalGradBHex', accessory.metalGradBHex],
    ['accessory.metalKeyColorHex', accessory.metalKeyColorHex],
    ['accessory.metalRimColorHex', accessory.metalRimColorHex],
    ['accessory.crystalRimCoolHex', accessory.crystalRimCoolHex],
    ['accessory.crystalRimWarmHex', accessory.crystalRimWarmHex],
    ['accessory.crystalSpecColorHex', accessory.crystalSpecColorHex],
    ['accessory.crystalInternalAHex', accessory.crystalInternalAHex],
    ['accessory.crystalInternalBHex', accessory.crystalInternalBHex],
    ['accessory.ribbonSheenColorHex', accessory.ribbonSheenColorHex],
    ['accessory.ribbonFuzzColorHex', accessory.ribbonFuzzColorHex],
    ['lighting.key.colorHex', lighting.key.colorHex],
    ['lighting.fill.colorHex', lighting.fill.colorHex],
    ['lighting.rim.colorHex', lighting.rim.colorHex],
    ['lighting.ambient.hemiSkyHex', lighting.ambient.hemiSkyHex],
    ['lighting.ambient.hemiGroundHex', lighting.ambient.hemiGroundHex],
  ];
  for (const [path, value] of entries) {
    if (typeof value !== 'string' || !HEX_COLOR_RE.test(value)) {
      throw new Error(`Invalid lab config at "${path}": expected #rrggbb, received ${String(value)}`);
    }
  }
}

function assertEnums(config: LabConfig): void {
  if (!CAMERA_IDS.includes(config.camera)) {
    throw new Error(`Unknown camera "${String(config.camera)}"`);
  }
  if (!HAIR_MODES.includes(config.hair.mode)) {
    throw new Error(`Unknown hair mode "${String(config.hair.mode)}"`);
  }
  if (!ACCESSORY_MODES.includes(config.accessory.mode)) {
    throw new Error(`Unknown accessory mode "${String(config.accessory.mode)}"`);
  }
  if (!SHADING_MODES.includes(config.shading.mode)) {
    throw new Error(`Unknown shading mode "${String(config.shading.mode)}"`);
  }
  if (!LIGHT_PRESET_IDS.includes(config.lighting.preset)) {
    throw new Error(`Unknown lighting preset "${String(config.lighting.preset)}"`);
  }
  if (!BACKGROUND_IDS.includes(config.lighting.bg)) {
    throw new Error(`Unknown background "${String(config.lighting.bg)}"`);
  }
  if (!TONE_MAPPING_IDS.includes(config.renderer.toneMapping)) {
    throw new Error(`Unknown tone mapping "${String(config.renderer.toneMapping)}"`);
  }
}

/** Clamp values that feed shader exponents / interpolation so ad-hoc configs stay safe. */
function clampNumericFields(config: LabConfig): void {
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  config.renderer.exposure = clamp(config.renderer.exposure, 0.05, 4);
  config.renderer.bloomThreshold = clamp(config.renderer.bloomThreshold, 0, 10);
  config.renderer.bloomStrength = clamp(config.renderer.bloomStrength, 0, 5);
  config.renderer.bloomRadius = clamp(config.renderer.bloomRadius, 0, 2);
  config.renderer.casSharpness = clamp(config.renderer.casSharpness, 0, 1);
  config.renderer.vignetteStrength = clamp(config.renderer.vignetteStrength, 0, 1);
  config.renderer.anisotropy = clamp(config.renderer.anisotropy, 1, 16);

  config.lighting.key.azimuthDeg = clamp(config.lighting.key.azimuthDeg, -360, 720);
  config.lighting.key.elevationDeg = clamp(config.lighting.key.elevationDeg, 5, 82);
  config.lighting.key.intensity = clamp(config.lighting.key.intensity, 0, 10);
  config.lighting.fill.azimuthDeg = clamp(config.lighting.fill.azimuthDeg, -360, 720);
  config.lighting.fill.elevationDeg = clamp(config.lighting.fill.elevationDeg, 5, 82);
  config.lighting.fill.intensity = clamp(config.lighting.fill.intensity, 0, 10);
  config.lighting.rim.intensity = clamp(config.lighting.rim.intensity, 0, 10);
  config.lighting.rim.elevationDeg = clamp(config.lighting.rim.elevationDeg, 5, 82);
  config.lighting.ambient.hemiIntensity = clamp(config.lighting.ambient.hemiIntensity, 0, 5);
  config.lighting.ibl.intensity = clamp(config.lighting.ibl.intensity, 0, 5);

  config.shading.uniformEdge = clamp(config.shading.uniformEdge, 0.01, 1);
  config.shading.profileEdges.skin = clamp(config.shading.profileEdges.skin, 0.01, 1);
  config.shading.profileEdges.hair = clamp(config.shading.profileEdges.hair, 0.01, 1);
  config.shading.profileEdges.cloth = clamp(config.shading.profileEdges.cloth, 0.01, 1);
  config.shading.profileEdges.hard = clamp(config.shading.profileEdges.hard, 0.01, 1);

  config.hair.maskStrength = clamp(config.hair.maskStrength, 0, 1);
  config.hair.maskLo = clamp(config.hair.maskLo, 0, 1);
  config.hair.maskHi = clamp(config.hair.maskHi, 0, 1);
  if (config.hair.maskHi <= config.hair.maskLo + 0.01) {
    config.hair.maskHi = Math.min(1, config.hair.maskLo + 0.02);
    if (config.hair.maskHi <= config.hair.maskLo) config.hair.maskLo = Math.max(0, config.hair.maskHi - 0.02);
  }
  config.hair.lobe1.power = clamp(config.hair.lobe1.power, 1, 160);
  config.hair.lobe2.power = clamp(config.hair.lobe2.power, 1, 160);
  config.hair.lobe1.strength = clamp(config.hair.lobe1.strength, 0, 6);
  config.hair.lobe2.strength = clamp(config.hair.lobe2.strength, 0, 6);
  config.hair.lobe1.shift = clamp(config.hair.lobe1.shift, -1.5, 1.5);
  config.hair.lobe2.shift = clamp(config.hair.lobe2.shift, -1.5, 1.5);
  config.hair.colorShadeMix = clamp(config.hair.colorShadeMix, 0, 1);
  config.hair.colorRimStrength = clamp(config.hair.colorRimStrength, 0, 3);
  config.hair.colorShadingShiftDelta = clamp(config.hair.colorShadingShiftDelta, -0.5, 0.5);
  config.hair.pbr.roughness = clamp(config.hair.pbr.roughness, 0.02, 1);
  config.hair.pbr.metalness = clamp(config.hair.pbr.metalness, 0, 1);
  config.hair.pbr.anisotropy = clamp(config.hair.pbr.anisotropy, 0, 1);
}

/**
 * Resolves a full config from a partial input:
 * - selecting a named mode/preset first loads that mode's tuned defaults,
 * - then overlays explicit field overrides,
 * - validates enums, finite numbers and hex colors.
 */
export function resolveLabConfig(input: LabConfigInput | null | undefined = {}): LabConfig {
  if (input !== null && input !== undefined && !isRecord(input)) {
    throw new Error('Lab config must be an object');
  }
  const partial = (input ?? {}) as Record<string, unknown>;

  // Hair mode defaults + explicit overrides.
  const partialHair = isRecord(partial.hair) ? partial.hair : {};
  const hairModeCandidate = partialHair.mode;
  const baseHair =
    typeof hairModeCandidate === 'string' && (HAIR_MODES as readonly string[]).includes(hairModeCandidate)
      ? cloneHairConfig(HAIR_VARIANTS[hairModeCandidate as HairMode])
      : cloneHairConfig(BASELINE_LAB_CONFIG.hair);
  const hair = mergeKnown(baseHair, partialHair, 'hair') as HairConfig;

  // Accessory mode defaults + explicit overrides.
  const partialAccessory = isRecord(partial.accessory) ? partial.accessory : {};
  const accModeCandidate = partialAccessory.mode;
  let baseAccessory: AccessoryConfig = cloneAccessoryConfig(BASELINE_ACCESSORY);
  if (typeof accModeCandidate === 'string' && (ACCESSORY_MODES as readonly string[]).includes(accModeCandidate)) {
    baseAccessory =
      accModeCandidate === 'stylized_v1'
        ? cloneAccessoryConfig(STYLIZED_ACCESSORY)
        : cloneAccessoryConfig(BASELINE_ACCESSORY);
  }
  const accessory = mergeKnown(baseAccessory, partialAccessory, 'accessory') as AccessoryConfig;

  // Lighting preset defaults + explicit overrides.
  const partialLighting = isRecord(partial.lighting) ? partial.lighting : {};
  const presetCandidate = partialLighting.preset;
  let baseLighting: LightingConfig = cloneLightingConfig(BASELINE_LIGHTING);
  if (
    typeof presetCandidate === 'string' &&
    presetCandidate !== 'custom' &&
    (LIGHT_PRESET_IDS as readonly string[]).includes(presetCandidate)
  ) {
    baseLighting = cloneLightingConfig(LIGHT_PRESETS[presetCandidate as Exclude<LightPresetId, 'custom'>]);
  }
  const lighting = mergeKnown(baseLighting, partialLighting, 'lighting') as LightingConfig;

  // Shading mode defaults + explicit overrides.
  const partialShading = isRecord(partial.shading) ? partial.shading : {};
  const shadingModeCandidate = partialShading.mode;
  const baseShading =
    typeof shadingModeCandidate === 'string' && (SHADING_MODES as readonly string[]).includes(shadingModeCandidate)
      ? cloneShadingConfig(SHADING_MODE_DEFAULTS[shadingModeCandidate as ShadingMode])
      : cloneShadingConfig(SHADING_MODE_DEFAULTS.stock);
  const shading = mergeKnown(baseShading, partialShading, 'shading') as ShadingConfig;

  const renderer = mergeKnown(
    cloneRendererConfig(BASELINE_RENDERER),
    partial.renderer,
    'renderer',
  ) as RendererConfig;

  const camera = (partial.camera ?? BASELINE_LAB_CONFIG.camera) as CameraId;
  const experimentId =
    typeof partial.experimentId === 'string' || partial.experimentId === null
      ? (partial.experimentId as string | null)
      : null;

  const resolved: LabConfig = {
    experimentId,
    camera,
    hair,
    accessory,
    lighting,
    shading,
    renderer,
  };

  assertFiniteNumbers(resolved, 'config');
  assertEnums(resolved);
  assertHexFields(resolved);
  clampNumericFields(resolved);
  return resolved;
}
