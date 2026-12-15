import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

/**
 * Production Anime Material & Stylized Shading Shader Layer (G3–G7).
 *
 * Chains cleanly onto `patchVrmDesktopCelMaterials` via `onBeforeCompile` for
 * non-outline `MToonMaterial` instances, adding:
 * - Role-aware soft-profile / 3-band ramp shading (without touching face SDF or outlines)
 * - Flow-map Kajiya-Kay dual-lobe anisotropic hair highlights + jagged Shift Map + backlit-only Rim + bangs skin-tint
 * - Stylized multi-material accessories: two-lobe metal, translucent faceted crystal (with HDR bloom glint), satin/fuzz ribbons
 * - G7 ILM AO & specular masking, luminous skin lift, lip gloss, and left-leg stocking grazing translucency
 *
 * Zero extra draw calls: `cloneRibbonMaterials` clones only the ribbon mesh's material array
 * slots before normalization, preserving primitive groups and draw call counts verbatim.
 */

export const ANIME_MATERIAL_ROLES = [
  'hair',
  'metal',
  'crystal',
  'ribbon',
  'cloth',
  'jacket',
  'skin',
  'face',
  'other',
  'lip',
] as const;

export type AnimeMaterialRole = (typeof ANIME_MATERIAL_ROLES)[number];

export const ANIME_ROLE_SHADER_ID: Readonly<Record<AnimeMaterialRole, number>> = {
  hair: 0,
  metal: 1,
  crystal: 2,
  ribbon: 3,
  cloth: 4,
  jacket: 5,
  skin: 6,
  face: 7,
  other: 8,
  lip: 9,
};

export type AnimeHairMode = 'off' | 'art_mask' | 'flow_single' | 'flow_dual' | 'flow_dual_color';
export type AnimeShadingProfileMode = 'stock' | 'soft_profile' | 'ramp3';

export interface AnimeMaterialExtensionConfig {
  readonly enabled: boolean;
  readonly hairMode: AnimeHairMode;
  readonly hairLobe1Strength: number;
  readonly hairLobe2Strength: number;
  readonly hairColorRimStrength: number;
  readonly accessoryStylized: boolean;
  readonly crystalTranslucencyStrength: number;
  readonly ribbonSheenStrength: number;
  readonly ribbonFuzzStrength: number;
  readonly shadingProfileMode: AnimeShadingProfileMode;
  readonly hairJaggedStrength?: number;
  readonly hairBackRimOnly?: boolean;
  readonly hairTipLift?: number;
  readonly hairBangsSkinTint?: number;
  readonly ilmAoStrength?: number;
  readonly skinLift?: number;
  readonly lipGlossStrength?: number;
  readonly sockTranslucency?: number;
  readonly crystalBloomBoost?: number;
}

/**
 * Calibrated v1 champion parameters validated across 281 real-model renders
 * (`neeko.vrm` + `neeko_g3_composite_v1.vrm`): 0.000% highlight clipping,
 * 61 DC / 167,293 tris conserved.
 */
export const DEFAULT_ANIME_MATERIAL_CONFIG: AnimeMaterialExtensionConfig = {
  enabled: true,
  hairMode: 'flow_dual_color',
  hairLobe1Strength: 0.6,
  hairLobe2Strength: 0.18,
  hairColorRimStrength: 0.26,
  accessoryStylized: true,
  crystalTranslucencyStrength: 1.0,
  ribbonSheenStrength: 0.9,
  ribbonFuzzStrength: 0.6,
  shadingProfileMode: 'soft_profile',
};

/**
 * G7 Luminous Anime Game Config:
 * - B1: Backlit-only hair rim (eliminates front-lock wireframe halos)
 * - B2-a: Jagged stylized angel-ring hair highlights via `neeko_hair_shift_map.png`
 * - B3: Hair root-to-tip luminous lift + bangs forehead skin-scatter warmth
 * - C1-b: Blender-baked ILM AO & specular masking (`neeko_upper_ilm.png` / `neeko_lower_ilm.png`)
 * - A2: Clean luminous skin lift + subtle lip gloss
 * - C3: Left-leg black stocking grazing-angle skin translucency
 * - D3-Bloom: Controlled HDR sparkle boost on crystal facets
 */
export const DEFAULT_G7_ANIME_MATERIAL_CONFIG: AnimeMaterialExtensionConfig = {
  ...DEFAULT_ANIME_MATERIAL_CONFIG,
  hairLobe1Strength: 0.36,
  hairLobe2Strength: 0.14,
  hairColorRimStrength: 0.22,
  crystalTranslucencyStrength: 1.15,
  ribbonSheenStrength: 0.95,
  ribbonFuzzStrength: 0.62,
  hairJaggedStrength: 0.90,
  hairBackRimOnly: true,
  hairTipLift: 0.14,
  hairBangsSkinTint: 0.16,
  ilmAoStrength: 0.64,
  skinLift: 1.16,
  lipGlossStrength: 0.48,
  sockTranslucency: 0.64,
  crystalBloomBoost: 2.65,
};

export interface AnimeUniform<T> {
  value: T;
}

export interface AnimeMaterialUniforms {
  uAnimeShadeMode: AnimeUniform<number>;
  uAnimeEdgeSkin: AnimeUniform<number>;
  uAnimeEdgeHair: AnimeUniform<number>;
  uAnimeEdgeCloth: AnimeUniform<number>;
  uAnimeEdgeHard: AnimeUniform<number>;
  uAnimeRamp: AnimeUniform<THREE.Vector4>;
  uAnimeRampMid: AnimeUniform<number>;

  uAnimeHairMode: AnimeUniform<number>;
  uAnimeHairUseFlow: AnimeUniform<number>;
  uAnimeHairMaskStrength: AnimeUniform<number>;
  uAnimeHairMaskLo: AnimeUniform<number>;
  uAnimeHairMaskHi: AnimeUniform<number>;
  uAnimeHairPower1: AnimeUniform<number>;
  uAnimeHairPower2: AnimeUniform<number>;
  uAnimeHairShift1: AnimeUniform<number>;
  uAnimeHairShift2: AnimeUniform<number>;
  uAnimeHairStrength1: AnimeUniform<number>;
  uAnimeHairStrength2: AnimeUniform<number>;
  uAnimeHairColorA: AnimeUniform<THREE.Color>;
  uAnimeHairColorB: AnimeUniform<THREE.Color>;
  uAnimeHairGateMin: AnimeUniform<number>;
  uAnimeHairGateMax: AnimeUniform<number>;
  uAnimeHairRimColor: AnimeUniform<THREE.Color>;
  uAnimeHairRimStrength: AnimeUniform<number>;
  uAnimeHairFlowMap: AnimeUniform<THREE.Texture | null>;
  uAnimeHasHairFlowMap: AnimeUniform<number>;
  uAnimeHairStrandMask: AnimeUniform<THREE.Texture | null>;
  uAnimeHasHairStrandMask: AnimeUniform<number>;
  uAnimeHairShiftMap: AnimeUniform<THREE.Texture | null>;
  uAnimeHasHairShiftMap: AnimeUniform<number>;
  uAnimeHairJaggedStrength: AnimeUniform<number>;
  uAnimeHairBackRimOnly: AnimeUniform<number>;
  uAnimeHairTipLift: AnimeUniform<number>;
  uAnimeHairBangsSkinTint: AnimeUniform<number>;

  uAnimeUpperIlmMap: AnimeUniform<THREE.Texture | null>;
  uAnimeHasUpperIlmMap: AnimeUniform<number>;
  uAnimeLowerIlmMap: AnimeUniform<THREE.Texture | null>;
  uAnimeHasLowerIlmMap: AnimeUniform<number>;
  uAnimeIlmAoStrength: AnimeUniform<number>;
  uAnimeSkinLift: AnimeUniform<number>;
  uAnimeLipGlossStrength: AnimeUniform<number>;
  uAnimeSockTranslucency: AnimeUniform<number>;
  uAnimeCrystalBloomBoost: AnimeUniform<number>;

  uAnimeAccMetal: AnimeUniform<number>;
  uAnimeAccCrystal: AnimeUniform<number>;
  uAnimeAccRibbon: AnimeUniform<number>;
  uAnimeMetalStrength: AnimeUniform<number>;
  uAnimeMetalEnvStrength: AnimeUniform<number>;
  uAnimeMetalGradA: AnimeUniform<THREE.Color>;
  uAnimeMetalGradB: AnimeUniform<THREE.Color>;
  uAnimeMetalKeyColor: AnimeUniform<THREE.Color>;
  uAnimeMetalKeyStrength: AnimeUniform<number>;
  uAnimeMetalRimColor: AnimeUniform<THREE.Color>;
  uAnimeMetalRimStrength: AnimeUniform<number>;
  uAnimeCrystalRimCool: AnimeUniform<THREE.Color>;
  uAnimeCrystalRimWarm: AnimeUniform<THREE.Color>;
  uAnimeCrystalSpecColor: AnimeUniform<THREE.Color>;
  uAnimeCrystalInternalA: AnimeUniform<THREE.Color>;
  uAnimeCrystalInternalB: AnimeUniform<THREE.Color>;
  uAnimeCrystalRimStrength: AnimeUniform<number>;
  uAnimeCrystalGlintStrength: AnimeUniform<number>;
  uAnimeCrystalInternalStrength: AnimeUniform<number>;
  uAnimeCrystalTranslucencyStrength: AnimeUniform<number>;
  uAnimeRibbonSheenColor: AnimeUniform<THREE.Color>;
  uAnimeRibbonFuzzColor: AnimeUniform<THREE.Color>;
  uAnimeRibbonSheenStrength: AnimeUniform<number>;
  uAnimeRibbonFuzzStrength: AnimeUniform<number>;
}

export interface AnimeMaterialSnapshot {
  readonly material: MToonMaterial;
  readonly role: AnimeMaterialRole;
  readonly baseShift: number;
  readonly baseShadeColor: THREE.Color;
  readonly prevOnBeforeCompile: MToonMaterial['onBeforeCompile'];
  readonly prevCacheKey: MToonMaterial['customProgramCacheKey'];
}

export interface AnimeMaterialTextures {
  readonly hairFlowMap?: THREE.Texture | null;
  readonly hairStrandMask?: THREE.Texture | null;
  readonly hairShiftMap?: THREE.Texture | null;
  readonly upperIlmMap?: THREE.Texture | null;
  readonly lowerIlmMap?: THREE.Texture | null;
}

export interface AnimeMaterialController {
  readonly uniforms: AnimeMaterialUniforms;
  readonly roleUniforms: Readonly<Record<AnimeMaterialRole, AnimeUniform<number>>>;
  readonly snapshots: AnimeMaterialSnapshot[];
  readonly attachedMaterials: Set<MToonMaterial>;
  skippedOutlineCount: number;
  injectionFailures: string[];
  dispose: () => void;
}

export interface AnimeMaterialAttachSummary {
  readonly attachedCount: number;
  readonly skippedOutlineCount: number;
  readonly skippedNonMToonCount: number;
  readonly injectionFailures: readonly string[];
}

export interface RibbonCloneSummary {
  readonly meshNames: readonly string[];
  readonly clonedMaterialNames: readonly string[];
  readonly originalMaterialNames: readonly string[];
  readonly slotCount: number;
}

export interface AnimeGlslInjectionResult {
  readonly vertexShader: string;
  readonly fragmentShader: string;
  readonly injected: boolean;
  readonly alreadyInjected: boolean;
  readonly reason?: string;
}

export function isAnimeMaterialRole(value: unknown): value is AnimeMaterialRole {
  return typeof value === 'string' && (ANIME_MATERIAL_ROLES as readonly string[]).includes(value);
}

function stripOutlineSuffix(name: string): string {
  return name
    .replace(/\s*\[ribbon\]\s*$/i, '')
    .replace(/\s*\(outline\)\s*$/i, '')
    .replace(/_outline$/i, '')
    .trim();
}

function objectChainHas(obj: THREE.Object3D | null | undefined, pattern: RegExp): boolean {
  let cur: THREE.Object3D | null | undefined = obj;
  let depth = 0;
  while (cur && depth < 4) {
    if (pattern.test(cur.name)) return true;
    cur = cur.parent;
    depth += 1;
  }
  return false;
}

export function isRibbonMesh(mesh: THREE.Object3D): boolean {
  if (objectChainHas(mesh, /hair/i)) return false;
  return objectChainHas(mesh, /Spring_04_ribbons/i) || objectChainHas(mesh, /ribbon/i);
}

/**
 * Resolves the semantic anime rendering role for a material slot.
 * `material.userData.animeRole` (set by `cloneRibbonMaterials`) always takes precedence.
 */
export function resolveAnimeMaterialRole(
  material: THREE.Material | null | undefined,
  mesh?: THREE.Object3D | null,
): AnimeMaterialRole {
  if (material) {
    const tagged = material.userData?.animeRole;
    if (isAnimeMaterialRole(tagged)) return tagged;
  }
  if (mesh?.userData?.animeRole === 'ribbon' || (mesh && isRibbonMesh(mesh) && !material?.name)) {
    return 'ribbon';
  }
  const rawName = material?.name ?? '';
  const name = stripOutlineSuffix(rawName).toLowerCase();
  if (name.includes('liprim') || name.includes('lip_rim')) return 'lip';
  if (name.includes('crystal')) return 'crystal';
  if (name.includes('metal')) return 'metal';
  if (name.includes('hair')) return 'hair';
  if (name.includes('jacket')) return 'jacket';
  if (name.includes('cloth') || name.includes('catears') || name.includes('cat_ears')) return 'cloth';
  if (name.includes('face')) return 'face';
  if (name.includes('skin') || name.includes('body')) return 'skin';
  if (mesh?.userData?.animeRole === 'ribbon' || (mesh && isRibbonMesh(mesh))) return 'ribbon';
  return 'other';
}

function resolveBodyPartCode(materialName: string): number {
  const n = materialName.toLowerCase();
  if (n.includes('_upper')) return 1;
  if (n.includes('_lower')) return 2;
  return 0;
}

/**
 * Clones material slot arrays of ribbon meshes (e.g. `Spring_04_ribbons`) so
 * ribbons can receive dedicated satin-sheen + velvet-fuzz shading without
 * affecting other dark cloth meshes (skirt/tail/cat ears).
 *
 * Preserves primitive groups and material array lengths => 0 extra draw calls.
 * Safe to call multiple times (idempotent via `userData.animeRibbonCloned`).
 */
export function cloneRibbonMaterials(root: THREE.Object3D): RibbonCloneSummary {
  const meshNames: string[] = [];
  const clonedMaterialNames: string[] = [];
  const originalMaterialNames: string[] = [];
  let slotCount = 0;

  const tagClone = (source: THREE.Material): THREE.Material => {
    const clone = source.clone();
    clone.userData = { ...(clone.userData ?? {}), animeRole: 'ribbon' };
    clone.name = source.name ? `${source.name} [Ribbon]` : 'Ribbon [Ribbon]';
    return clone;
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!isRibbonMesh(obj)) return;
    if (obj.userData?.animeRibbonCloned === true || obj.userData?.animeLabRibbonCloned === true) return;

    const orig = obj.material;
    meshNames.push(obj.name || '(unnamed ribbon mesh)');

    if (Array.isArray(orig)) {
      obj.material = orig.map((mat) => {
        originalMaterialNames.push(mat.name || '(unnamed)');
        const clone = tagClone(mat);
        clonedMaterialNames.push(clone.name);
        slotCount += 1;
        return clone;
      });
    } else if (orig) {
      originalMaterialNames.push(orig.name || '(unnamed)');
      const clone = tagClone(orig);
      clonedMaterialNames.push(clone.name);
      slotCount += 1;
      obj.material = clone;
    }

    obj.userData = { ...(obj.userData ?? {}), animeRibbonCloned: true, animeRole: 'ribbon' };
  });

  return { meshNames, clonedMaterialNames, originalMaterialNames, slotCount };
}

/**
 * Clones material slot arrays of fur/tail spring meshes (e.g. `Spring_03_tail`)
 * so tail fur receives backlit velvet translucency without affecting the skirt.
 */
export function cloneTailFurMaterials(root: THREE.Object3D): RibbonCloneSummary {
  const meshNames: string[] = [];
  const clonedMaterialNames: string[] = [];
  const originalMaterialNames: string[] = [];
  let slotCount = 0;

  const tagClone = (source: THREE.Material): THREE.Material => {
    const clone = source.clone();
    clone.userData = { ...(clone.userData ?? {}), animeRole: 'cloth', animeIsFur: true };
    clone.name = source.name ? `${source.name} [TailFur]` : 'TailFur [TailFur]';
    return clone;
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!objectChainHas(obj, /Spring_03_tail/i)) return;
    if (obj.userData?.animeTailFurCloned === true) return;

    const orig = obj.material;
    meshNames.push(obj.name || '(unnamed tail mesh)');

    if (Array.isArray(orig)) {
      obj.material = orig.map((mat) => {
        originalMaterialNames.push(mat.name || '(unnamed)');
        const clone = tagClone(mat);
        clonedMaterialNames.push(clone.name);
        slotCount += 1;
        return clone;
      });
    } else if (orig) {
      originalMaterialNames.push(orig.name || '(unnamed)');
      const clone = tagClone(orig);
      clonedMaterialNames.push(clone.name);
      slotCount += 1;
      obj.material = clone;
    }

    obj.userData = { ...(obj.userData ?? {}), animeTailFurCloned: true, animeIsFur: true };
  });

  return { meshNames, clonedMaterialNames, originalMaterialNames, slotCount };
}

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';
const SHADING_ANCHOR = 'float shading = getShading( dotNL, shadow, material.shadingShift );';
const SPEC_ANCHOR =
  'reflectedLight.directDiffuse += computeDesktopCelSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor );';
const MTOON_OUTPUT_ANCHOR = 'gl_FragColor = vec4( col, diffuseColor.a );';

const ANIME_MAT_FRAG_DECL = /* glsl */ `
#ifndef OUTLINE
uniform float uAnimeShadeMode;
uniform float uAnimeRole;
uniform float uAnimeBodyPart;
uniform float uAnimeIsBangs;
uniform float uAnimeIsFur;
uniform float uAnimeEdgeSkin;
uniform float uAnimeEdgeHair;
uniform float uAnimeEdgeCloth;
uniform float uAnimeEdgeHard;
uniform vec4 uAnimeRamp;
uniform float uAnimeRampMid;

uniform float uAnimeHairMode;
uniform float uAnimeHairUseFlow;
uniform float uAnimeHairMaskStrength;
uniform float uAnimeHairMaskLo;
uniform float uAnimeHairMaskHi;
uniform float uAnimeHairPower1;
uniform float uAnimeHairPower2;
uniform float uAnimeHairShift1;
uniform float uAnimeHairShift2;
uniform float uAnimeHairStrength1;
uniform float uAnimeHairStrength2;
uniform vec3 uAnimeHairColorA;
uniform vec3 uAnimeHairColorB;
uniform float uAnimeHairGateMin;
uniform float uAnimeHairGateMax;
uniform vec3 uAnimeHairRimColor;
uniform float uAnimeHairRimStrength;
uniform sampler2D uAnimeHairFlowMap;
uniform float uAnimeHasHairFlowMap;
uniform sampler2D uAnimeHairStrandMask;
uniform float uAnimeHasHairStrandMask;
uniform sampler2D uAnimeHairShiftMap;
uniform float uAnimeHasHairShiftMap;
uniform float uAnimeHairJaggedStrength;
uniform float uAnimeHairBackRimOnly;
uniform float uAnimeHairTipLift;
uniform float uAnimeHairBangsSkinTint;

uniform sampler2D uAnimeUpperIlmMap;
uniform float uAnimeHasUpperIlmMap;
uniform sampler2D uAnimeLowerIlmMap;
uniform float uAnimeHasLowerIlmMap;
uniform float uAnimeIlmAoStrength;
uniform float uAnimeSkinLift;
uniform float uAnimeLipGlossStrength;
uniform float uAnimeSockTranslucency;
uniform float uAnimeCrystalBloomBoost;

uniform float uAnimeAccMetal;
uniform float uAnimeAccCrystal;
uniform float uAnimeAccRibbon;
uniform float uAnimeMetalStrength;
uniform float uAnimeMetalEnvStrength;
uniform vec3 uAnimeMetalGradA;
uniform vec3 uAnimeMetalGradB;
uniform vec3 uAnimeMetalKeyColor;
uniform float uAnimeMetalKeyStrength;
uniform vec3 uAnimeMetalRimColor;
uniform float uAnimeMetalRimStrength;
uniform vec3 uAnimeCrystalRimCool;
uniform vec3 uAnimeCrystalRimWarm;
uniform vec3 uAnimeCrystalSpecColor;
uniform vec3 uAnimeCrystalInternalA;
uniform vec3 uAnimeCrystalInternalB;
uniform float uAnimeCrystalRimStrength;
uniform float uAnimeCrystalGlintStrength;
uniform float uAnimeCrystalInternalStrength;
uniform float uAnimeCrystalTranslucencyStrength;
uniform vec3 uAnimeRibbonSheenColor;
uniform vec3 uAnimeRibbonFuzzColor;
uniform float uAnimeRibbonSheenStrength;
uniform float uAnimeRibbonFuzzStrength;

vec4 animeMatSampleIlm( const in vec2 uv ) {
  if ( uAnimeBodyPart > 0.5 && uAnimeBodyPart < 1.5 && uAnimeHasUpperIlmMap > 0.5 ) {
    return texture2D( uAnimeUpperIlmMap, uv );
  }
  if ( uAnimeBodyPart > 1.5 && uAnimeHasLowerIlmMap > 0.5 ) {
    return texture2D( uAnimeLowerIlmMap, uv );
  }
  return vec4( 0.0, 0.5, 0.5, 0.8 );
}

float animeMatHasIlm() {
  if ( uAnimeBodyPart > 0.5 && uAnimeBodyPart < 1.5 && uAnimeHasUpperIlmMap > 0.5 ) return 1.0;
  if ( uAnimeBodyPart > 1.5 && uAnimeHasLowerIlmMap > 0.5 ) return 1.0;
  return 0.0;
}

float animeMatRoleEdge( const in float role ) {
  if ( role < 0.5 ) return uAnimeEdgeHair;
  if ( role > 0.5 && role < 2.5 ) return uAnimeEdgeHard;
  if ( role > 2.5 && role < 5.5 ) return uAnimeEdgeCloth;
  return uAnimeEdgeSkin;
}

float animeMatApplyShading(
  const in float baseShading,
  const in float dotNL,
  const in float shadow,
  const in float shadingShift,
  const in float role
) {
  if ( uAnimeShadeMode < 0.5 ) {
    return baseShading;
  }
  float x = dotNL + shadingShift;
  if ( uAnimeShadeMode < 1.5 ) {
    float e = animeMatRoleEdge( role );
    return smoothstep( -e, e, x ) * shadow;
  }
  float lower = smoothstep( uAnimeRamp.x, uAnimeRamp.y, x ) * uAnimeRampMid;
  float upper = smoothstep( uAnimeRamp.z, uAnimeRamp.w, x ) * ( 1.0 - uAnimeRampMid );
  return clamp( lower + upper, 0.0, 1.0 ) * shadow;
}

vec3 animeMatFlowTangent( const in vec3 N, const in vec2 uv, const in float useFlow ) {
  vec3 upV = normalize( vCelHeadUpView );
  vec3 fallback = -upV - N * dot( -upV, N );
  if ( dot( fallback, fallback ) < 1e-8 ) {
    fallback = cross( N, vec3( 0.0, 1.0, 0.0 ) );
  }
  vec3 T = normalize( fallback + vec3( 1e-5, 1e-5, 0.0 ) );
  if ( useFlow < 0.5 || uAnimeHasHairFlowMap < 0.5 ) {
    return T;
  }
  vec3 flowSample = texture2D( uAnimeHairFlowMap, uv ).rgb;
  vec2 flow = flowSample.rg * 2.0 - 1.0;
  float flowLen = length( flow );
  float coherence = flowSample.b;
  if ( flowLen < 0.05 || coherence < 0.02 ) {
    return T;
  }
  flow /= flowLen;
  vec3 P = -vViewPosition;
  vec3 dPdx = dFdx( P );
  vec3 dPdy = dFdy( P );
  vec2 ux = dFdx( uv );
  vec2 uy = dFdy( uv );
  float det = ux.x * uy.y - ux.y * uy.x;
  if ( abs( det ) < 1e-9 ) {
    return T;
  }
  vec3 flowVec =
    ( flow.x * uy.y - flow.y * uy.x ) * dPdx +
    ( -flow.x * ux.y + flow.y * ux.x ) * dPdy;
  flowVec /= det;
  if ( dot( flowVec, flowVec ) < 1e-12 ) {
    return T;
  }
  vec3 projected = flowVec - N * dot( N, flowVec );
  float len2 = dot( projected, projected );
  if ( len2 < 1e-10 ) {
    return T;
  }
  float keepFlow = smoothstep( 0.02, 0.22, coherence );
  // In G7 crown angel-ring mode, anchor primarily to head-up sphere tangent to prevent UV card seam cuts
  float flowBlend = ( uAnimeHairJaggedStrength > 0.001 ) ? ( keepFlow * 0.12 ) : keepFlow;
  return normalize( mix( T, normalize( projected ), flowBlend ) );
}

float animeMatHairMaskSample( const in vec2 uv ) {
  if ( uAnimeHasHairStrandMask > 0.5 ) {
    return texture2D( uAnimeHairStrandMask, uv ).r;
  }
  float w1 = sin( uv.x * 41.0 + sin( uv.y * 17.0 ) * 1.7 );
  float w2 = sin( uv.y * 29.0 + uv.x * 13.0 );
  return clamp( 0.5 + 0.26 * w1 + 0.16 * w2, 0.0, 1.0 );
}

vec3 animeMatHairHighlight(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec2 uv
) {
  if ( uAnimeHairMode < 0.5 || uAnimeHairMode > 4.5 ) {
    return vec3( 0.0 );
  }
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float litGate = smoothstep( uAnimeHairGateMin, uAnimeHairGateMax, shading );

  vec3 backRim = vec3( 0.0 );
  if ( uAnimeHairMode > 3.5 && uAnimeHairRimStrength > 0.001 ) {
    // B1: Strictly rear-hemisphere backlit hair rim (prevents grazing curl wireframe lines on front shots)
    float backDot = dot( N, L );
    float backUp = dot( N, normalize( -L + vec3( 0.0, 0.28, 0.0 ) ) );
    float backGate = ( uAnimeHairBackRimOnly > 0.5 )
      ? smoothstep( -0.14, -0.56, backDot ) * smoothstep( -0.05, 0.55, backUp ) * ( 1.0 - smoothstep( 0.10, 0.50, shading ) )
      : mix( 0.2, 1.0, shading );
    float rim = pow( 1.0 - NdotV, 3.8 ) * backGate;
    backRim = uAnimeHairRimColor * ( rim * uAnimeHairRimStrength );
  }

  vec3 col = vec3( 0.0 );
  float jagActive = ( uAnimeHasHairShiftMap > 0.5 && uAnimeHairJaggedStrength > 0.001 ) ? uAnimeHairJaggedStrength : 0.0;
  if ( litGate > 0.001 ) {
    vec3 T = animeMatFlowTangent( N, uv, uAnimeHairUseFlow );
    float maskSample = animeMatHairMaskSample( uv );
    float maskSmooth = smoothstep( uAnimeHairMaskLo, uAnimeHairMaskHi, maskSample );
    float maskMod = mix( 1.0 - 0.55 * uAnimeHairMaskStrength, 1.0, maskSmooth );

    // E1-a: Tighter upper-crown elevation band so angel ring forms a sleek crest & lower hair stays matte indigo
    float crownElev = dot( N, normalize( vCelHeadUpView ) );
    float crownMask = ( jagActive > 0.001 )
      ? ( smoothstep( 0.14, 0.42, crownElev ) * smoothstep( 0.86, 0.58, crownElev ) )
      : 1.0;

    // B2-a: Smooth jagged anime angel-ring shift via strand-aligned Shift Map
    float jagShift1 = 0.0;
    float jagShift2 = 0.0;
    float jagBreak = 1.0;
    if ( jagActive > 0.001 ) {
      vec3 sh = texture2D( uAnimeHairShiftMap, uv ).rgb;
      jagShift1 = ( sh.r - 0.5 ) * ( 0.075 * jagActive );
      jagShift2 = ( sh.g - 0.5 ) * ( 0.065 * jagActive );
      jagBreak = mix( 1.0, smoothstep( 0.18, 0.84, sh.b ), 0.34 * jagActive );
    }

    if ( uAnimeHairStrength1 > 0.001 ) {
      vec3 T1 = normalize( T + N * ( uAnimeHairShift1 + jagShift1 ) );
      float d1 = clamp( dot( T1, H ), -1.0, 1.0 );
      float s1 = sqrt( max( 0.0, 1.0 - d1 * d1 ) );
      float lobeRaw1 = pow( s1, uAnimeHairPower1 );
      float core1 = smoothstep( 0.35, 0.72, lobeRaw1 );
      float lobe1 = ( jagActive > 0.001 )
        ? mix( lobeRaw1, core1 * 0.92, 0.55 * jagActive )
        : lobeRaw1;
      col += uAnimeHairColorA * ( lobe1 * uAnimeHairStrength1 * maskMod * jagBreak );
    }
    if ( uAnimeHairStrength2 > 0.001 ) {
      vec3 T2 = normalize( T + N * ( uAnimeHairShift2 + jagShift2 ) );
      float d2 = clamp( dot( T2, H ), -1.0, 1.0 );
      float s2 = sqrt( max( 0.0, 1.0 - d2 * d2 ) );
      float lobeRaw2 = pow( s2, uAnimeHairPower2 );
      float core2 = smoothstep( 0.32, 0.68, lobeRaw2 );
      float lobe2 = ( jagActive > 0.001 )
        ? mix( lobeRaw2, core2 * 0.85, 0.50 * jagActive )
        : lobeRaw2;
      col += uAnimeHairColorB * ( lobe2 * uAnimeHairStrength2 * maskMod );
    }
    col *= litGate * crownMask;
  }
  return ( col + backRim ) * lightColor * RECIPROCAL_PI;
}

vec3 animeMatMetalSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor,
  const in float ilmSpec
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotL = clamp( dot( N, L ), -1.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  vec3 R = reflect( -V, N );
  float band = clamp( 0.5 + 0.5 * R.y + 0.1 * sin( R.x * 2.4 + R.z * 1.8 ), 0.0, 1.0 );
  vec3 envGrad = mix( uAnimeMetalGradA, uAnimeMetalGradB, smoothstep( 0.18, 0.84, band ) );
  envGrad *= mix( vec3( 1.0 ), diffuseColor * 1.6 + vec3( 0.12 ), 0.6 );
  float envTerm = ( 0.25 + 0.75 * shading ) * uAnimeMetalEnvStrength;
  float keyCore = smoothstep( 0.84, 0.95, pow( max( NdotH, 0.0 ), 58.0 ) );
  float keyHalo = smoothstep( 0.42, 0.86, pow( max( NdotH, 0.0 ), 12.0 ) ) * 0.34;
  float keyGate = mix( 0.06, 1.0, shading ) * smoothstep( 0.0, 0.28, NdotL );
  vec3 key = uAnimeMetalKeyColor * ( ( keyCore + keyHalo ) * keyGate * uAnimeMetalKeyStrength );
  float fres = pow( 1.0 - NdotV, 2.6 );
  vec3 rim = uAnimeMetalRimColor * ( fres * uAnimeMetalRimStrength * mix( 0.15, 1.0, shading ) );
  return ( envGrad * envTerm + key + rim ) * ( uAnimeMetalStrength * ilmSpec ) * lightColor * RECIPROCAL_PI;
}

vec3 animeMatCrystalSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float backDot = clamp( dot( -N, L ), 0.0, 1.0 );
  float litGate = mix( 0.25, 1.0, shading );

  float fres = pow( 1.0 - NdotV, 2.3 );
  vec3 fresTint = mix( uAnimeCrystalRimCool, uAnimeCrystalRimWarm, smoothstep( 0.12, 0.88, 1.0 - NdotV ) );
  vec3 rim = fresTint * ( fres * uAnimeCrystalRimStrength * mix( 0.35, 1.0, litGate ) );

  float glintCrisp = smoothstep( 0.62, 0.88, pow( max( NdotH, 0.0 ), 34.0 ) ) * ( 1.35 * uAnimeCrystalBloomBoost );
  float glintHalo = smoothstep( 0.48, 0.86, pow( max( NdotH, 0.0 ), 14.0 ) );
  float glint = glintCrisp + glintHalo * 0.52;
  float glintGate = smoothstep( -0.05, 0.35, shading );
  vec3 spec = uAnimeCrystalSpecColor * ( glint * glintGate * uAnimeCrystalGlintStrength );

  vec3 R = refract( -V, N, 0.62 );
  float gradT = clamp( 0.5 + 0.5 * ( R.y * 0.85 + sin( ( R.x + R.z ) * 3.0 + N.y * 2.2 ) * 0.24 ), 0.0, 1.0 );
  vec3 internalGrad = mix( uAnimeCrystalInternalA, uAnimeCrystalInternalB, smoothstep( 0.12, 0.88, gradT ) );
  internalGrad *= mix( vec3( 1.0 ), diffuseColor * 2.0 + vec3( 0.25 ), 0.32 );
  float backLit = pow( backDot, 1.7 );
  float internalWeight = 0.34 + backLit * uAnimeCrystalTranslucencyStrength;
  vec3 transmissionTint = mix( vec3( 1.0 ), lightColor, 0.35 ) * ( 0.85 + 0.35 * backDot );
  vec3 internal = internalGrad * ( internalWeight * uAnimeCrystalInternalStrength ) * transmissionTint;

  return ( rim + spec + internal ) * lightColor * RECIPROCAL_PI;
}

vec3 animeMatRibbonSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float litGate = smoothstep( -0.2, 0.55, shading );
  float sheenBand = pow( max( NdotH, 0.0 ), 2.8 ) * ( 0.72 + 0.28 * smoothstep( 0.1, 0.85, NdotV ) );
  float sheenWrap = smoothstep( 0.1, 0.9, NdotH ) * 0.35;
  float sheen = ( sheenBand + sheenWrap ) * uAnimeRibbonSheenStrength;
  float fuzz = pow( 1.0 - NdotV, 2.4 ) * mix( 0.55, 1.0, litGate );
  vec3 col = uAnimeRibbonSheenColor * sheen + uAnimeRibbonFuzzColor * ( fuzz * uAnimeRibbonFuzzStrength );
  return col * lightColor * RECIPROCAL_PI;
}

vec3 animeMatLipSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading
) {
  if ( uAnimeLipGlossStrength <= 0.001 ) return vec3( 0.0 );
  vec3 H = normalize( L + V );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float gloss = smoothstep( 0.58, 0.86, pow( NdotH, 20.0 ) ) * mix( 0.45, 1.0, shading );
  return vec3( 1.0, 0.88, 0.92 ) * ( gloss * uAnimeLipGlossStrength ) * lightColor * RECIPROCAL_PI;
}

vec3 animeMatSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor
) {
  vec3 col = vec3( 0.0 );
  if ( uAnimeRole < 0.5 ) {
    col += animeMatHairHighlight( N, V, L, lightColor, shading, vCelUv );
  } else if ( uAnimeRole > 0.5 && uAnimeRole < 1.5 ) {
    if ( uAnimeAccMetal > 0.5 ) {
      float ilmSpec = ( animeMatHasIlm() > 0.5 ) ? mix( 0.45, 1.25, animeMatSampleIlm( vCelUv ).b ) : 1.0;
      col += animeMatMetalSpecular( N, V, L, lightColor, shading, diffuseColor, ilmSpec );
    }
  } else if ( uAnimeRole > 1.5 && uAnimeRole < 2.5 ) {
    if ( uAnimeAccCrystal > 0.5 ) {
      col += animeMatCrystalSpecular( N, V, L, lightColor, shading, diffuseColor );
    }
  } else if ( uAnimeRole > 2.5 && uAnimeRole < 3.5 ) {
    if ( uAnimeAccRibbon > 0.5 ) {
      col += animeMatRibbonSpecular( N, V, L, lightColor, shading );
    }
  } else if ( uAnimeRole > 8.5 ) {
    col += animeMatLipSpecular( N, V, L, lightColor, shading );
  }
  return col;
}

vec3 animeMatPostLightPolish(
  const in vec3 baseCol,
  const in vec3 N,
  const in vec3 V,
  const in vec3 diffuseColor
) {
  vec3 col = baseCol;
  // C1-b: Blender-baked ILM crease AO darkening (keeps skin clean, deepens skirt pleats/straps/collar)
  if ( animeMatHasIlm() > 0.5 && uAnimeIlmAoStrength > 0.001 ) {
    float ilmAo = animeMatSampleIlm( vCelUv ).r;
    col *= ( 1.0 - clamp( ilmAo * uAnimeIlmAoStrength, 0.0, 0.65 ) );
  }
  // A2: Clean luminous skin lift + warm peach shadow resilience + E3 delicate nose tip highlight dot
  if ( uAnimeRole > 5.5 && uAnimeRole < 7.5 && uAnimeSkinLift > 1.001 ) {
    float skinLuma = dot( col, vec3( 0.299, 0.587, 0.114 ) );
    float liftScale = mix( 1.0 + ( uAnimeSkinLift - 1.0 ) * 1.15, uAnimeSkinLift, smoothstep( 0.05, 0.55, skinLuma ) );
    col = col * liftScale + vec3( 0.018, 0.008, 0.007 ) * ( uAnimeSkinLift - 1.0 );
  }
  if ( uAnimeRole > 6.5 && uAnimeRole < 7.5 ) {
    float noseDot = smoothstep( 0.011, 0.002, length( ( vCelUv - vec2( 0.136, 0.691 ) ) * vec2( 1.4, 1.0 ) ) );
    col += vec3( 0.14, 0.10, 0.09 ) * noseDot;
  }
  // E3: Cat-ear inner fluff & tail-tip backlit velvet translucency
  if ( uAnimeIsFur > 0.5 ) {
    float furRim = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 2.5 );
    col += vec3( 0.24, 0.14, 0.22 ) * furRim + col * ( 0.14 * furRim );
  }
  // B3: Subtle cool indigo hair tip lift + delicate bangs tip skin-scatter warmth
  if ( uAnimeRole < 0.5 ) {
    if ( uAnimeHairTipLift > 0.001 ) {
      float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
      float tipFactor = smoothstep( -0.05, -0.62, N.y ) * ( 0.40 + 0.60 * NdotV );
      col += col * ( tipFactor * uAnimeHairTipLift ) + vec3( 0.005, 0.008, 0.024 ) * ( tipFactor * uAnimeHairTipLift );
    }
    if ( uAnimeIsBangs > 0.5 && uAnimeHairBangsSkinTint > 0.001 ) {
      float bangLower = smoothstep( -0.08, -0.58, N.y );
      vec3 skinScatter = col * vec3( 1.08, 0.98, 0.94 ) + vec3( 0.018, 0.010, 0.009 );
      col = mix( col, skinScatter, bangLower * uAnimeHairBangsSkinTint );
    }
  }
  // C3 & E3: Left-leg black thigh-high sock grazing translucency + pleated skirt iridescence lift
  if ( uAnimeRole > 3.5 && uAnimeRole < 4.5 && uAnimeBodyPart > 1.5 ) {
    bool inSockUv = (
      vCelUv.x >= 0.648 && vCelUv.x <= 0.775 &&
      ( ( vCelUv.y >= 0.745 && vCelUv.y <= 0.945 ) || ( vCelUv.y >= 0.380 && vCelUv.y <= 0.482 ) )
    );
    if ( inSockUv && uAnimeSockTranslucency > 0.001 ) {
      float isDarkSock = 1.0 - smoothstep( 0.08, 0.26, max( diffuseColor.r, diffuseColor.b ) );
      float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
      float sheer = pow( NdotV, 1.15 ) * isDarkSock * uAnimeSockTranslucency;
      col = mix( col, vec3( 0.84, 0.62, 0.56 ), clamp( sheer * 1.15, 0.0, 0.72 ) );
    } else if ( !inSockUv && uAnimeIsFur < 0.5 ) {
      float rimPleat = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 2.4 );
      col += vec3( 0.035, 0.042, 0.115 ) * rimPleat * ( 0.4 + 0.6 * dot( col, vec3( 0.3, 0.4, 0.5 ) ) );
    }
  }
  return col;
}
#endif
`;

const ANIME_MAT_VERT_DECL = /* glsl */ `
#ifndef OUTLINE
// Vertex stage reuses DesktopCel varyings (vCelUv, vCelHeadUpView, vViewPosition).
#endif
`;

export function injectAnimeMaterialGlsl(
  vertexShader: string,
  fragmentShader: string,
): AnimeGlslInjectionResult {
  if (
    fragmentShader.includes('animeMatApplyShading(') &&
    fragmentShader.includes('animeMatSpecular(')
  ) {
    return { vertexShader, fragmentShader, injected: true, alreadyInjected: true };
  }
  const hasVertAnchor = vertexShader.includes(VERTEX_ANCHOR_MAIN);
  const hasStructAnchor = fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT);
  const hasShadingAnchor = fragmentShader.includes(SHADING_ANCHOR);
  const hasSpecAnchor = fragmentShader.includes(SPEC_ANCHOR);
  const shadingCount = fragmentShader.split(SHADING_ANCHOR).length - 1;
  const specCount = fragmentShader.split(SPEC_ANCHOR).length - 1;

  if (!hasVertAnchor || !hasStructAnchor || !hasShadingAnchor || !hasSpecAnchor) {
    return {
      vertexShader,
      fragmentShader,
      injected: false,
      alreadyInjected: false,
      reason: `anchors missing (vert=${hasVertAnchor}, struct=${hasStructAnchor}, shading=${hasShadingAnchor}, spec=${hasSpecAnchor})`,
    };
  }
  if (shadingCount < 1 || specCount !== 1) {
    return {
      vertexShader,
      fragmentShader,
      injected: false,
      alreadyInjected: false,
      reason: `anchors missing/ambiguous (shading=${shadingCount}, spec=${specCount})`,
    };
  }

  const patchedVert = vertexShader.replace(
    VERTEX_ANCHOR_MAIN,
    `${ANIME_MAT_VERT_DECL}\n${VERTEX_ANCHOR_MAIN}`,
  );
  let patchedFrag = fragmentShader.replace(
    FRAGMENT_ANCHOR_STRUCT,
    `${ANIME_MAT_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`,
  );
  patchedFrag = patchedFrag.replaceAll(
    SHADING_ANCHOR,
    `${SHADING_ANCHOR}\n    #ifndef OUTLINE\n      shading = animeMatApplyShading( shading, dotNL, shadow, material.shadingShift, uAnimeRole );\n    #endif`,
  );
  patchedFrag = patchedFrag.replace(
    SPEC_ANCHOR,
    `${SPEC_ANCHOR}\n      #ifndef OUTLINE\n        reflectedLight.directDiffuse += animeMatSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor );\n      #endif`,
  );
  if (patchedFrag.includes(MTOON_OUTPUT_ANCHOR)) {
    patchedFrag = patchedFrag.replace(
      MTOON_OUTPUT_ANCHOR,
      `#ifndef OUTLINE\n    col = animeMatPostLightPolish( col, normalize( normal ), normalize( vViewPosition ), diffuseColor.rgb );\n  #endif\n  ${MTOON_OUTPUT_ANCHOR}`,
    );
  }

  return {
    vertexShader: patchedVert,
    fragmentShader: patchedFrag,
    injected: true,
    alreadyInjected: false,
  };
}

function uniform<T>(value: T): AnimeUniform<T> {
  return { value };
}

function hairModeToShaderId(mode: AnimeHairMode): number {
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

function shadingModeToShaderId(mode: AnimeShadingProfileMode): number {
  switch (mode) {
    case 'soft_profile':
      return 1;
    case 'ramp3':
      return 2;
    default:
      return 0;
  }
}

const HAIR_COLOR_SHADE_HEX = '#343a8c';
const HAIR_COLOR_SHADE_MIX = 0.28;
const HAIR_COLOR_SHIFT_DELTA = 0.06;

export function createAnimeMaterialController(): AnimeMaterialController {
  const roleUniforms = {} as Record<AnimeMaterialRole, AnimeUniform<number>>;
  for (const role of ANIME_MATERIAL_ROLES) {
    roleUniforms[role] = { value: ANIME_ROLE_SHADER_ID[role] };
  }

  const uniforms: AnimeMaterialUniforms = {
    uAnimeShadeMode: uniform(0),
    uAnimeEdgeSkin: uniform(0.34),
    uAnimeEdgeHair: uniform(0.42),
    uAnimeEdgeCloth: uniform(0.28),
    uAnimeEdgeHard: uniform(0.08),
    uAnimeRamp: uniform(new THREE.Vector4(-0.46, -0.24, 0.12, 0.34)),
    uAnimeRampMid: uniform(0.42),

    uAnimeHairMode: uniform(0),
    uAnimeHairUseFlow: uniform(1),
    uAnimeHairMaskStrength: uniform(0.46),
    uAnimeHairMaskLo: uniform(0.1),
    uAnimeHairMaskHi: uniform(0.92),
    uAnimeHairPower1: uniform(64),
    uAnimeHairPower2: uniform(30),
    uAnimeHairShift1: uniform(0.09),
    uAnimeHairShift2: uniform(-0.16),
    uAnimeHairStrength1: uniform(0),
    uAnimeHairStrength2: uniform(0),
    uAnimeHairColorA: uniform(new THREE.Color('#7b9eff')),
    uAnimeHairColorB: uniform(new THREE.Color('#ee9ec8')),
    uAnimeHairGateMin: uniform(0.04),
    uAnimeHairGateMax: uniform(0.46),
    uAnimeHairRimColor: uniform(new THREE.Color('#a9b8ff')),
    uAnimeHairRimStrength: uniform(0),
    uAnimeHairFlowMap: uniform<THREE.Texture | null>(null),
    uAnimeHasHairFlowMap: uniform(0),
    uAnimeHairStrandMask: uniform<THREE.Texture | null>(null),
    uAnimeHasHairStrandMask: uniform(0),
    uAnimeHairShiftMap: uniform<THREE.Texture | null>(null),
    uAnimeHasHairShiftMap: uniform(0),
    uAnimeHairJaggedStrength: uniform(0),
    uAnimeHairBackRimOnly: uniform(0),
    uAnimeHairTipLift: uniform(0),
    uAnimeHairBangsSkinTint: uniform(0),

    uAnimeUpperIlmMap: uniform<THREE.Texture | null>(null),
    uAnimeHasUpperIlmMap: uniform(0),
    uAnimeLowerIlmMap: uniform<THREE.Texture | null>(null),
    uAnimeHasLowerIlmMap: uniform(0),
    uAnimeIlmAoStrength: uniform(0),
    uAnimeSkinLift: uniform(1),
    uAnimeLipGlossStrength: uniform(0),
    uAnimeSockTranslucency: uniform(0),
    uAnimeCrystalBloomBoost: uniform(1),

    uAnimeAccMetal: uniform(0),
    uAnimeAccCrystal: uniform(0),
    uAnimeAccRibbon: uniform(0),
    uAnimeMetalStrength: uniform(1.9),
    uAnimeMetalEnvStrength: uniform(0.95),
    uAnimeMetalGradA: uniform(new THREE.Color('#35416f')),
    uAnimeMetalGradB: uniform(new THREE.Color('#eadfff')),
    uAnimeMetalKeyColor: uniform(new THREE.Color('#fff4e6')),
    uAnimeMetalKeyStrength: uniform(2.1),
    uAnimeMetalRimColor: uniform(new THREE.Color('#b8d4ff')),
    uAnimeMetalRimStrength: uniform(0.7),
    uAnimeCrystalRimCool: uniform(new THREE.Color('#62e4ff')),
    uAnimeCrystalRimWarm: uniform(new THREE.Color('#ff72ca')),
    uAnimeCrystalSpecColor: uniform(new THREE.Color('#fff6ff')),
    uAnimeCrystalInternalA: uniform(new THREE.Color('#45d8ff')),
    uAnimeCrystalInternalB: uniform(new THREE.Color('#ff74cf')),
    uAnimeCrystalRimStrength: uniform(2.2),
    uAnimeCrystalGlintStrength: uniform(2.8),
    uAnimeCrystalInternalStrength: uniform(1.3),
    uAnimeCrystalTranslucencyStrength: uniform(1.0),
    uAnimeRibbonSheenColor: uniform(new THREE.Color('#c4b8ff')),
    uAnimeRibbonFuzzColor: uniform(new THREE.Color('#ffe0f2')),
    uAnimeRibbonSheenStrength: uniform(0.9),
    uAnimeRibbonFuzzStrength: uniform(0.6),
  };

  const snapshots: AnimeMaterialSnapshot[] = [];
  const attachedMaterials = new Set<MToonMaterial>();

  const controller: AnimeMaterialController = {
    uniforms,
    roleUniforms,
    snapshots,
    attachedMaterials,
    skippedOutlineCount: 0,
    injectionFailures: [],
    dispose: () => {
      for (const snap of snapshots) {
        const mat = snap.material;
        mat.onBeforeCompile = snap.prevOnBeforeCompile;
        mat.customProgramCacheKey = snap.prevCacheKey;
        mat.shadingShiftFactor = snap.baseShift;
        mat.shadeColorFactor.copy(snap.baseShadeColor);
        mat.uniformsNeedUpdate = true;
        mat.needsUpdate = true;
      }
      snapshots.length = 0;
      attachedMaterials.clear();
    },
  };

  return controller;
}

const ANIME_UNIFORM_KEYS: readonly (keyof AnimeMaterialUniforms)[] = [
  'uAnimeShadeMode',
  'uAnimeEdgeSkin',
  'uAnimeEdgeHair',
  'uAnimeEdgeCloth',
  'uAnimeEdgeHard',
  'uAnimeRamp',
  'uAnimeRampMid',
  'uAnimeHairMode',
  'uAnimeHairUseFlow',
  'uAnimeHairMaskStrength',
  'uAnimeHairMaskLo',
  'uAnimeHairMaskHi',
  'uAnimeHairPower1',
  'uAnimeHairPower2',
  'uAnimeHairShift1',
  'uAnimeHairShift2',
  'uAnimeHairStrength1',
  'uAnimeHairStrength2',
  'uAnimeHairColorA',
  'uAnimeHairColorB',
  'uAnimeHairGateMin',
  'uAnimeHairGateMax',
  'uAnimeHairRimColor',
  'uAnimeHairRimStrength',
  'uAnimeHairFlowMap',
  'uAnimeHasHairFlowMap',
  'uAnimeHairStrandMask',
  'uAnimeHasHairStrandMask',
  'uAnimeHairShiftMap',
  'uAnimeHasHairShiftMap',
  'uAnimeHairJaggedStrength',
  'uAnimeHairBackRimOnly',
  'uAnimeHairTipLift',
  'uAnimeHairBangsSkinTint',
  'uAnimeUpperIlmMap',
  'uAnimeHasUpperIlmMap',
  'uAnimeLowerIlmMap',
  'uAnimeHasLowerIlmMap',
  'uAnimeIlmAoStrength',
  'uAnimeSkinLift',
  'uAnimeLipGlossStrength',
  'uAnimeSockTranslucency',
  'uAnimeCrystalBloomBoost',
  'uAnimeAccMetal',
  'uAnimeAccCrystal',
  'uAnimeAccRibbon',
  'uAnimeMetalStrength',
  'uAnimeMetalEnvStrength',
  'uAnimeMetalGradA',
  'uAnimeMetalGradB',
  'uAnimeMetalKeyColor',
  'uAnimeMetalKeyStrength',
  'uAnimeMetalRimColor',
  'uAnimeMetalRimStrength',
  'uAnimeCrystalRimCool',
  'uAnimeCrystalRimWarm',
  'uAnimeCrystalSpecColor',
  'uAnimeCrystalInternalA',
  'uAnimeCrystalInternalB',
  'uAnimeCrystalRimStrength',
  'uAnimeCrystalGlintStrength',
  'uAnimeCrystalInternalStrength',
  'uAnimeCrystalTranslucencyStrength',
  'uAnimeRibbonSheenColor',
  'uAnimeRibbonFuzzColor',
  'uAnimeRibbonSheenStrength',
  'uAnimeRibbonFuzzStrength',
];

function attachSingleMaterial(
  controller: AnimeMaterialController,
  material: MToonMaterial,
  mesh: THREE.Object3D,
): boolean {
  if (material.isOutline === true) return false;
  if (material.name.toLowerCase().includes('eye_cornea')) return false;
  if (controller.attachedMaterials.has(material)) return false;

  const role = resolveAnimeMaterialRole(material, mesh);
  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;
  const roleUniform = controller.roleUniforms[role];
  const bodyPartUniform = uniform(resolveBodyPartCode(material.name));
  const isBangsUniform = uniform(material.name.toLowerCase().includes('hair_bangs') ? 1 : 0);
  const isFurUniform = uniform(
    material.userData?.animeIsFur === true ||
      material.name.toLowerCase().includes('catears') ||
      objectChainHas(mesh, /Spring_03_tail/i)
      ? 1
      : 0,
  );

  material.customProgramCacheKey = function animeMatCacheKey(this: MToonMaterial): string {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(this) : '';
    return `${baseKey}|animeMat:v3`;
  };

  material.onBeforeCompile = function animeMatOnBeforeCompile(
    this: MToonMaterial,
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer,
  ): void {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(this, shader, renderer);
    }
    const res = injectAnimeMaterialGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;
    if (!res.injected) {
      const reason = res.reason ?? 'unknown injection failure';
      controller.injectionFailures.push(`${material.name || '(unnamed)'}: ${reason}`);
      return;
    }
    shader.uniforms.uAnimeRole = roleUniform;
    shader.uniforms.uAnimeBodyPart = bodyPartUniform;
    shader.uniforms.uAnimeIsBangs = isBangsUniform;
    shader.uniforms.uAnimeIsFur = isFurUniform;
    const u = controller.uniforms;
    for (const key of ANIME_UNIFORM_KEYS) {
      shader.uniforms[key] = u[key];
    }
  };

  material.needsUpdate = true;

  controller.snapshots.push({
    material,
    role,
    baseShift: material.shadingShiftFactor,
    baseShadeColor: material.shadeColorFactor.clone(),
    prevOnBeforeCompile,
    prevCacheKey,
  });
  controller.attachedMaterials.add(material);
  return true;
}

/**
 * Attaches the Anime Material shader layer to all non-outline `MToonMaterial`
 * slots under `root`. Must be called AFTER `patchVrmDesktopCelMaterials`.
 */
export function attachAnimeMaterialToRoot(
  root: THREE.Object3D,
  controller: AnimeMaterialController,
): AnimeMaterialAttachSummary {
  let attachedCount = 0;
  let skippedOutlineCount = 0;
  let skippedNonMToonCount = 0;
  const seen = new Set<MToonMaterial>();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const raw of mats) {
      const mat = raw as (MToonMaterial & THREE.Material) | null | undefined;
      if (!mat) continue;
      if ((mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) {
        skippedNonMToonCount += 1;
        continue;
      }
      if (seen.has(mat)) continue;
      seen.add(mat);
      if (mat.isOutline === true) {
        skippedOutlineCount += 1;
        continue;
      }
      if (mat.name.toLowerCase().includes('eye_cornea')) {
        continue;
      }
      if (attachSingleMaterial(controller, mat, obj)) {
        attachedCount += 1;
      }
    }
  });

  controller.skippedOutlineCount = skippedOutlineCount;
  return {
    attachedCount,
    skippedOutlineCount,
    skippedNonMToonCount,
    injectionFailures: controller.injectionFailures,
  };
}

/**
 * Synchronizes uniforms, sidecar hair/ILM textures, and hair shade-color shift
 * from an `AnimeMaterialExtensionConfig`. Safe to call at runtime for live tuning.
 */
export function syncAnimeMaterialController(
  controller: AnimeMaterialController,
  config: AnimeMaterialExtensionConfig,
  textures?: AnimeMaterialTextures,
): void {
  const u = controller.uniforms;
  const active = config.enabled;

  u.uAnimeShadeMode.value = active ? shadingModeToShaderId(config.shadingProfileMode) : 0;
  u.uAnimeEdgeHair.value = active && (config.hairJaggedStrength ?? 0) > 0.01 ? 0.12 : 0.42;

  const hairMode: AnimeHairMode = active ? config.hairMode : 'off';
  u.uAnimeHairMode.value = hairModeToShaderId(hairMode);
  u.uAnimeHairUseFlow.value =
    hairMode === 'flow_single' || hairMode === 'flow_dual' || hairMode === 'flow_dual_color'
      ? 1
      : 0;

  if (hairMode === 'art_mask') {
    u.uAnimeHairMaskStrength.value = 0.64;
    u.uAnimeHairMaskLo.value = 0.08;
    u.uAnimeHairMaskHi.value = 0.88;
    u.uAnimeHairPower1.value = 18;
    u.uAnimeHairShift1.value = 0.07;
    u.uAnimeHairColorA.value.set('#9aaeff');
    u.uAnimeHairPower2.value = 10;
    u.uAnimeHairShift2.value = -0.12;
    u.uAnimeHairColorB.value.set('#c5a8ff');
    u.uAnimeHairGateMin.value = 0.06;
    u.uAnimeHairGateMax.value = 0.5;
  } else if (hairMode === 'flow_single') {
    u.uAnimeHairMaskStrength.value = 0.52;
    u.uAnimeHairMaskLo.value = 0.12;
    u.uAnimeHairMaskHi.value = 0.92;
    u.uAnimeHairPower1.value = 78;
    u.uAnimeHairShift1.value = 0.08;
    u.uAnimeHairColorA.value.set('#90a8ff');
    u.uAnimeHairPower2.value = 1;
    u.uAnimeHairShift2.value = 0;
    u.uAnimeHairGateMin.value = 0.05;
    u.uAnimeHairGateMax.value = 0.48;
  } else if (hairMode === 'flow_dual') {
    u.uAnimeHairMaskStrength.value = 0.5;
    u.uAnimeHairMaskLo.value = 0.1;
    u.uAnimeHairMaskHi.value = 0.92;
    u.uAnimeHairPower1.value = 68;
    u.uAnimeHairShift1.value = 0.085;
    u.uAnimeHairColorA.value.set('#92abff');
    u.uAnimeHairPower2.value = 32;
    u.uAnimeHairShift2.value = -0.15;
    u.uAnimeHairColorB.value.set('#f6b4d6');
    u.uAnimeHairGateMin.value = 0.05;
    u.uAnimeHairGateMax.value = 0.48;
  } else {
    u.uAnimeHairMaskStrength.value = 0.46;
    u.uAnimeHairMaskLo.value = 0.1;
    u.uAnimeHairMaskHi.value = 0.92;
    u.uAnimeHairPower1.value = 42;
    u.uAnimeHairShift1.value = 0.09;
    u.uAnimeHairColorA.value.set('#8cb4ff');
    u.uAnimeHairPower2.value = 24;
    u.uAnimeHairShift2.value = -0.16;
    u.uAnimeHairColorB.value.set('#e69cd4');
    u.uAnimeHairGateMin.value = 0.04;
    u.uAnimeHairGateMax.value = 0.46;
  }

  u.uAnimeHairStrength1.value = hairMode === 'off' ? 0 : config.hairLobe1Strength;
  u.uAnimeHairStrength2.value =
    hairMode === 'off' || hairMode === 'flow_single' ? 0 : config.hairLobe2Strength;
  u.uAnimeHairRimStrength.value =
    hairMode === 'flow_dual_color' ? config.hairColorRimStrength : 0;

  u.uAnimeHairJaggedStrength.value = active ? (config.hairJaggedStrength ?? 0) : 0;
  u.uAnimeHairBackRimOnly.value = active && config.hairBackRimOnly ? 1 : 0;
  u.uAnimeHairTipLift.value = active ? (config.hairTipLift ?? 0) : 0;
  u.uAnimeHairBangsSkinTint.value = active ? (config.hairBangsSkinTint ?? 0) : 0;
  u.uAnimeIlmAoStrength.value = active ? (config.ilmAoStrength ?? 0) : 0;
  u.uAnimeSkinLift.value = active ? (config.skinLift ?? 1) : 1;
  u.uAnimeLipGlossStrength.value = active ? (config.lipGlossStrength ?? 0) : 0;
  u.uAnimeSockTranslucency.value = active ? (config.sockTranslucency ?? 0) : 0;
  u.uAnimeCrystalBloomBoost.value = active ? (config.crystalBloomBoost ?? 1) : 1;

  if (textures) {
    const flowTex = textures.hairFlowMap ?? null;
    const strandTex = textures.hairStrandMask ?? null;
    const shiftTex = textures.hairShiftMap ?? null;
    const upperIlm = textures.upperIlmMap ?? null;
    const lowerIlm = textures.lowerIlmMap ?? null;
    u.uAnimeHairFlowMap.value = flowTex;
    u.uAnimeHasHairFlowMap.value = flowTex ? 1 : 0;
    u.uAnimeHairStrandMask.value = strandTex;
    u.uAnimeHasHairStrandMask.value = strandTex ? 1 : 0;
    u.uAnimeHairShiftMap.value = shiftTex;
    u.uAnimeHasHairShiftMap.value = shiftTex ? 1 : 0;
    u.uAnimeUpperIlmMap.value = upperIlm;
    u.uAnimeHasUpperIlmMap.value = upperIlm ? 1 : 0;
    u.uAnimeLowerIlmMap.value = lowerIlm;
    u.uAnimeHasLowerIlmMap.value = lowerIlm ? 1 : 0;
  }

  const accOn = active && config.accessoryStylized ? 1 : 0;
  u.uAnimeAccMetal.value = accOn;
  u.uAnimeAccCrystal.value = accOn;
  u.uAnimeAccRibbon.value = accOn;
  u.uAnimeCrystalTranslucencyStrength.value = config.crystalTranslucencyStrength;
  u.uAnimeRibbonSheenStrength.value = config.ribbonSheenStrength;
  u.uAnimeRibbonFuzzStrength.value = config.ribbonFuzzStrength;

  const hairColorActive = hairMode === 'flow_dual_color';
  const targetHairShade = new THREE.Color(HAIR_COLOR_SHADE_HEX);
  for (const snap of controller.snapshots) {
    if (snap.role !== 'hair') continue;
    const mat = snap.material;
    if (hairColorActive) {
      mat.shadingShiftFactor = Math.max(-1, Math.min(1, snap.baseShift + HAIR_COLOR_SHIFT_DELTA));
      mat.shadeColorFactor.copy(snap.baseShadeColor).lerp(targetHairShade, HAIR_COLOR_SHADE_MIX);
    } else {
      mat.shadingShiftFactor = snap.baseShift;
      mat.shadeColorFactor.copy(snap.baseShadeColor);
    }
    mat.uniformsNeedUpdate = true;
  }
}
