import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export enum DesktopCelProfile {
  Skin = 0,
  Hair = 1,
  Cloth = 2,
  Metal = 3,
  Crystal = 4,
}

/** Baseline anisotropic specular intensity for the Hair profile (used by the Rendering Lab G3 A/B slider). */
export const DEFAULT_HAIR_SPEC_INTENSITY = 0.44;

/** Clamp a hair specular scale to the supported [0, 2] range (non-finite values fall back to 1). */
export function clampHairSpecScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.max(0, Math.min(2, scale));
}

/**
 * Applies `hairSpecScale` to every DesktopCel Hair-profile handle, leaving
 * Cloth/Metal/Crystal/Skin profiles untouched. Shared by profile application
 * and the Rendering Lab live slider.
 */
export function applyDesktopCelHairSpecScale(
  handles: readonly (DesktopCelShaderHandle | null | undefined)[],
  scale: number,
): void {
  const safeScale = clampHairSpecScale(scale);
  for (const handle of handles) {
    if (!handle) continue;
    if (handle.uniforms.uCelProfile.value === DesktopCelProfile.Hair) {
      handle.uniforms.uCelSpecIntensity.value = DEFAULT_HAIR_SPEC_INTENSITY * safeScale;
    }
  }
}

export interface DesktopCelUniforms {
  uCelProfile: { value: number };
  uCelGiScale: { value: number };
  uCelSecondaryLightScale: { value: number };
  uCelUseKeyFilter: { value: number };
  uCelKeyDirWorld: { value: THREE.Vector3 };
  uCelHeadUpWorld: { value: THREE.Vector3 };
  uHairSpecMask: { value: THREE.Texture | null };
  uHasHairSpecMask: { value: number };
  uCelSpecColor: { value: THREE.Color };
  uCelSpecSecondaryColor: { value: THREE.Color };
  uCelSpecIntensity: { value: number };
}

export interface DesktopCelOptions {
  profile?: DesktopCelProfile;
  giScale?: number;
  secondaryLightScale?: number;
  useKeyFilter?: boolean;
  keyLightDirection?: THREE.Vector3;
  headUpDirection?: THREE.Vector3;
  hairSpecMask?: THREE.Texture | null;
  specColor?: THREE.ColorRepresentation;
  specSecondaryColor?: THREE.ColorRepresentation;
  specIntensity?: number;
}

export interface DesktopCelShaderHandle {
  readonly material: MToonMaterial;
  readonly uniforms: DesktopCelUniforms;
  dispose(): void;
}

export interface OutlineDistanceHandle {
  readonly material: MToonMaterial;
  readonly uniforms: { uCelOutlineDistanceAdaptive: { value: number } };
  dispose(): void;
}

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';

const RE_DIRECT_OLD_R157 = `  void RE_Direct_MToon( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in MToonMaterial material, const in float shadow, inout ReflectedLight reflectedLight ) {
    float dotNL = clamp( dot( geometryNormal, directLight.direction ), -1.0, 1.0 );
    vec3 irradiance = directLight.color;

    // directSpecular will be used for rim lighting, not an actual specular
    reflectedLight.directSpecular += irradiance;

    irradiance *= dotNL;

    float shading = getShading( dotNL, shadow, material.shadingShift );

    // toon shaded diffuse
    reflectedLight.directDiffuse += getDiffuse( material, shading, directLight.color );
  }`;

const RE_INDIRECT_OLD_R157 = `  void RE_IndirectDiffuse_MToon( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in MToonMaterial material, inout ReflectedLight reflectedLight ) {
    // indirect diffuse will use diffuseColor, no shadeColor involved
    reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );

    // directSpecular will be used for rim lighting, not an actual specular
    reflectedLight.directSpecular += irradiance;
  }`;

const DESKTOP_CEL_VERT_DECL = /* glsl */ `
uniform vec3 uCelKeyDirWorld;
uniform vec3 uCelHeadUpWorld;
varying vec3 vCelKeyDirView;
varying vec3 vCelHeadUpView;
varying vec2 vCelUv;
`;

const DESKTOP_CEL_VERT_BODY = /* glsl */ `
  vCelKeyDirView = normalize( ( viewMatrix * vec4( uCelKeyDirWorld, 0.0 ) ).xyz );
  vCelHeadUpView = normalize( ( viewMatrix * vec4( uCelHeadUpWorld, 0.0 ) ).xyz );
  #ifdef MTOON_USE_UV
    vCelUv = uv;
  #else
    vCelUv = vec2( 0.5, 0.5 );
  #endif
`;

const DESKTOP_CEL_FRAG_DECL = /* glsl */ `
uniform float uCelProfile;
uniform float uCelGiScale;
uniform float uCelSecondaryLightScale;
uniform float uCelUseKeyFilter;
uniform sampler2D uHairSpecMask;
uniform float uHasHairSpecMask;
uniform vec3 uCelSpecColor;
uniform vec3 uCelSpecSecondaryColor;
uniform float uCelSpecIntensity;
varying vec3 vCelKeyDirView;
varying vec3 vCelHeadUpView;
varying vec2 vCelUv;

vec3 computeDesktopCelSpecular(
  const in vec3 N,
  const in vec3 viewDir,
  const in vec3 lightDir,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor
) {
  if ( uCelSpecIntensity <= 0.001 ) {
    return vec3( 0.0 );
  }
  vec3 V = normalize( viewDir );
  vec3 L = normalize( lightDir );
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float litGate = mix( 0.14, 1.0, shading );

  // Profile 1: Hair — Sleek Kajiya-Kay Anisotropic Double Angel Ring
  if ( uCelProfile > 0.5 && uCelProfile < 1.5 ) {
    vec3 upV = normalize( vCelHeadUpView );
    vec3 strandDir = normalize( -upV - N * dot( -upV, N ) + vec3( 1e-4, 1e-4, 0.0 ) );
    float maskVal = ( uHasHairSpecMask > 0.5 ) ? texture2D( uHairSpecMask, vCelUv ).r : 0.72;
    float shift1 = ( maskVal - 0.5 ) * 0.24 + 0.09;
    float shift2 = ( maskVal - 0.5 ) * 0.36 - 0.14;
    vec3 T1 = normalize( strandDir + N * shift1 );
    vec3 T2 = normalize( strandDir + N * shift2 );
    float sinTH1 = sqrt( max( 0.0, 1.0 - pow( clamp( dot( T1, H ), -1.0, 1.0 ), 2.0 ) ) );
    float sinTH2 = sqrt( max( 0.0, 1.0 - pow( clamp( dot( T2, H ), -1.0, 1.0 ), 2.0 ) ) );
    float ring1 = smoothstep( 0.78, 0.89, pow( sinTH1, 52.0 ) ) * ( 0.40 + 0.60 * maskVal );
    float ring2 = smoothstep( 0.65, 0.82, pow( sinTH2, 22.0 ) ) * ( 0.22 * maskVal );
    float frontLight = smoothstep( -0.15, 0.55, dot( N, L ) );
    return ( uCelSpecColor * ring1 + uCelSpecSecondaryColor * ring2 ) * ( litGate * frontLight * uCelSpecIntensity ) * lightColor * RECIPROCAL_PI;
  }

  // Profile 2: Cloth — Subtle Fabric Edge Velvet Sheen (no plastic ball highlight)
  if ( uCelProfile > 1.5 && uCelProfile < 2.5 ) {
    float velvet = pow( 1.0 - NdotV, 3.6 ) * mix( 0.22, 1.0, shading );
    return uCelSpecColor * ( velvet * 0.16 * uCelSpecIntensity ) * lightColor * RECIPROCAL_PI;
  }

  // Profile 3: Metal — Crisp Stylized Metallic Specular + Rim Bounce
  if ( uCelProfile > 2.5 && uCelProfile < 3.5 ) {
    float specSharp = smoothstep( 0.83, 0.90, pow( NdotH, 48.0 ) );
    float specBroad = smoothstep( 0.54, 0.74, pow( NdotH, 12.0 ) ) * 0.24;
    float fres = pow( 1.0 - NdotV, 2.8 ) * 0.35;
    vec3 metalTint = mix( vec3( 1.0 ), diffuseColor * 1.45, 0.45 ) * uCelSpecColor;
    return metalTint * ( ( specSharp + specBroad ) * litGate + fres ) * uCelSpecIntensity * lightColor * RECIPROCAL_PI;
  }

  // Profile 4: Crystal — Diamond Facet Glint + Iridescent Fresnel Edge
  if ( uCelProfile > 3.5 ) {
    float facet = smoothstep( 0.87, 0.94, pow( NdotH, 72.0 ) ) * 1.15;
    float fres = pow( 1.0 - NdotV, 2.3 );
    vec3 irid = mix( uCelSpecColor, uCelSpecSecondaryColor, smoothstep( 0.15, 0.85, 1.0 - NdotV ) );
    return ( uCelSpecColor * facet * litGate + irid * fres * 0.55 ) * uCelSpecIntensity * lightColor * RECIPROCAL_PI;
  }

  return vec3( 0.0 );
}
`;

const RE_DIRECT_DESKTOP_CEL = `  void RE_Direct_MToon( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in MToonMaterial material, const in float rawShadow, inout ReflectedLight reflectedLight ) {
    float dotNL = clamp( dot( geometryNormal, directLight.direction ), -1.0, 1.0 );
    vec3 irradiance = directLight.color;
    float celIsKey = ( uCelUseKeyFilter > 0.5 ) ? step( 0.78, dot( normalize( vCelKeyDirView ), normalize( directLight.direction ) ) ) : 1.0;

    // directSpecular drives MToon rim lighting; weight cleanly so extra lights don't clip rim
    reflectedLight.directSpecular += irradiance * mix( 0.80, 1.0, celIsKey );

    irradiance *= dotNL;

    if ( celIsKey > 0.5 ) {
      float shadow = ( uCelProfile < 0.5 ) ? mix( 1.0, rawShadow, 0.32 ) : rawShadow;
      float shading = getShading( dotNL, shadow, material.shadingShift );

    // toon shaded diffuse
    reflectedLight.directDiffuse += getDiffuse( material, shading, directLight.color );

      #ifndef OUTLINE
        reflectedLight.directDiffuse += computeDesktopCelSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor );
      #endif
    } else {
      float secWrap = smoothstep( 0.08, 0.72, dotNL ) * rawShadow;
      reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( mix( material.shadeColor * 0.45, material.diffuseColor, 0.55 ) ) * ( secWrap * uCelSecondaryLightScale );
    }
  }`;

const RE_INDIRECT_DESKTOP_CEL = `  void RE_IndirectDiffuse_MToon( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in MToonMaterial material, inout ReflectedLight reflectedLight ) {
    // Desktop Cel fix: respect giEqualizationFactor AND anchor indirect fill toward shadeColor so shadows never wash grey
    float celGiWeight = clamp( 1.0 - giEqualizationFactor, 0.0, 1.0 ) * uCelGiScale;
    vec3 celGiTint = mix( material.shadeColor, material.diffuseColor, 0.22 );
    reflectedLight.indirectDiffuse += irradiance * celGiWeight * BRDF_Lambert( celGiTint );

    // directSpecular will be used for rim lighting, kept restrained so environment light doesn't bloom rim
    reflectedLight.directSpecular += irradiance * ( 0.25 * celGiWeight );
  }`;

const patchedMaterials = new WeakMap<MToonMaterial, DesktopCelShaderHandle>();
const scratchUp = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();

/**
 * Pure GLSL patcher for `@pixiv/three-vrm` MToonMaterial.
 * Preserves the internal `float shading = getShading(...)` + `reflectedLight.directDiffuse += getDiffuse(...)`
 * anchor inside the Key Light branch so `injectFaceSdfGlsl` composes cleanly afterward.
 */
export function injectDesktopCelGlsl(
  vertexShader: string,
  fragmentShader: string,
): { vertexShader: string; fragmentShader: string; injected: boolean } {
  if (fragmentShader.includes('computeDesktopCelSpecular')) {
    return { vertexShader, fragmentShader, injected: true };
  }

  const hasVertAnchor = vertexShader.includes(VERTEX_ANCHOR_MAIN);
  const hasFragStruct = fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT);
  const hasDirectAnchor = fragmentShader.includes(RE_DIRECT_OLD_R157);
  const hasIndirectAnchor = fragmentShader.includes(RE_INDIRECT_OLD_R157);

  if (!hasVertAnchor || !hasFragStruct || !hasDirectAnchor || !hasIndirectAnchor) {
    return { vertexShader, fragmentShader, injected: false };
  }

  const patchedVert = vertexShader.replace(
    VERTEX_ANCHOR_MAIN,
    `${DESKTOP_CEL_VERT_DECL}\n${VERTEX_ANCHOR_MAIN}\n${DESKTOP_CEL_VERT_BODY}`,
  );

  let patchedFrag = fragmentShader.replace(
    FRAGMENT_ANCHOR_STRUCT,
    `${DESKTOP_CEL_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`,
  );
  patchedFrag = patchedFrag.replace(RE_DIRECT_OLD_R157, RE_DIRECT_DESKTOP_CEL);
  patchedFrag = patchedFrag.replace(RE_INDIRECT_OLD_R157, RE_INDIRECT_DESKTOP_CEL);

  return {
    vertexShader: patchedVert,
    fragmentShader: patchedFrag,
    injected: true,
  };
}

export function resolveDesktopCelProfile(materialName: string): DesktopCelProfile {
  const n = materialName.toLowerCase();
  if (n.includes('hair') && !n.includes('crystal')) return DesktopCelProfile.Hair;
  if (n.includes('crystal')) return DesktopCelProfile.Crystal;
  if (n.includes('metal')) return DesktopCelProfile.Metal;
  if (n.includes('jacket') || n.includes('cloth') || n.includes('catears')) {
    return DesktopCelProfile.Cloth;
  }
  return DesktopCelProfile.Skin;
}

function getProfileDefaults(profile: DesktopCelProfile): {
  giScale: number;
  secondaryLightScale: number;
  specColor: string;
  specSecondaryColor: string;
  specIntensity: number;
} {
  switch (profile) {
    case DesktopCelProfile.Hair:
      return {
        giScale: 0.42,
        secondaryLightScale: 0.22,
        specColor: '#98bcff',
        specSecondaryColor: '#5c78e0',
        specIntensity: DEFAULT_HAIR_SPEC_INTENSITY,
      };
    case DesktopCelProfile.Cloth:
      return {
        giScale: 0.44,
        secondaryLightScale: 0.22,
        specColor: '#dce6ff',
        specSecondaryColor: '#9fb4ff',
        specIntensity: 0.85,
      };
    case DesktopCelProfile.Metal:
      return {
        giScale: 0.55,
        secondaryLightScale: 0.30,
        specColor: '#fff2d8',
        specSecondaryColor: '#b8d0ff',
        specIntensity: 1.05,
      };
    case DesktopCelProfile.Crystal:
      return {
        giScale: 0.55,
        secondaryLightScale: 0.28,
        specColor: '#e8f6ff',
        specSecondaryColor: '#f48fd0',
        specIntensity: 1.10,
      };
    case DesktopCelProfile.Skin:
    default:
      return {
        giScale: 0.62,
        secondaryLightScale: 0.22,
        specColor: '#ffffff',
        specSecondaryColor: '#ffffff',
        specIntensity: 0.0,
      };
  }
}

export function patchMToonDesktopCelShader(
  material: MToonMaterial,
  options: DesktopCelOptions = {},
): DesktopCelShaderHandle | null {
  if (material.isOutline || material.name.toLowerCase().includes('eye_cornea')) {
    return null;
  }

  const profile = options.profile ?? resolveDesktopCelProfile(material.name);
  const defaults = getProfileDefaults(profile);

  const existing = patchedMaterials.get(material);
  if (existing) {
    existing.uniforms.uCelProfile.value = profile;
    if (options.giScale !== undefined) existing.uniforms.uCelGiScale.value = options.giScale;
    if (options.secondaryLightScale !== undefined) {
      existing.uniforms.uCelSecondaryLightScale.value = options.secondaryLightScale;
    }
    if (options.useKeyFilter !== undefined) {
      existing.uniforms.uCelUseKeyFilter.value = options.useKeyFilter ? 1 : 0;
    }
    if (options.keyLightDirection) {
      existing.uniforms.uCelKeyDirWorld.value.copy(options.keyLightDirection).normalize();
    }
    if (options.headUpDirection) {
      existing.uniforms.uCelHeadUpWorld.value.copy(options.headUpDirection).normalize();
    }
    if (options.hairSpecMask !== undefined) {
      existing.uniforms.uHairSpecMask.value = options.hairSpecMask;
      existing.uniforms.uHasHairSpecMask.value = options.hairSpecMask ? 1 : 0;
    }
    if (options.specColor !== undefined) existing.uniforms.uCelSpecColor.value.set(options.specColor);
    if (options.specSecondaryColor !== undefined) {
      existing.uniforms.uCelSpecSecondaryColor.value.set(options.specSecondaryColor);
    }
    if (options.specIntensity !== undefined) {
      existing.uniforms.uCelSpecIntensity.value = options.specIntensity;
    }
    return existing;
  }

  const hairSpecMask = options.hairSpecMask ?? null;
  const uniforms: DesktopCelUniforms = {
    uCelProfile: { value: profile },
    uCelGiScale: { value: options.giScale ?? defaults.giScale },
    uCelSecondaryLightScale: { value: options.secondaryLightScale ?? defaults.secondaryLightScale },
    uCelUseKeyFilter: { value: (options.useKeyFilter ?? true) ? 1 : 0 },
    uCelKeyDirWorld: {
      value: (options.keyLightDirection
        ? options.keyLightDirection.clone()
        : new THREE.Vector3(0.45, 0.62, 0.64)
      ).normalize(),
    },
    uCelHeadUpWorld: {
      value: (options.headUpDirection
        ? options.headUpDirection.clone()
        : new THREE.Vector3(0, 1, 0)
      ).normalize(),
    },
    uHairSpecMask: { value: hairSpecMask },
    uHasHairSpecMask: { value: hairSpecMask ? 1 : 0 },
    uCelSpecColor: { value: new THREE.Color(options.specColor ?? defaults.specColor) },
    uCelSpecSecondaryColor: {
      value: new THREE.Color(options.specSecondaryColor ?? defaults.specSecondaryColor),
    },
    uCelSpecIntensity: { value: options.specIntensity ?? defaults.specIntensity },
  };

  const matUniforms = material.uniforms as Record<string, { value: unknown }>;
  matUniforms.uCelProfile = uniforms.uCelProfile;
  matUniforms.uCelGiScale = uniforms.uCelGiScale;
  matUniforms.uCelSecondaryLightScale = uniforms.uCelSecondaryLightScale;
  matUniforms.uCelUseKeyFilter = uniforms.uCelUseKeyFilter;
  matUniforms.uCelKeyDirWorld = uniforms.uCelKeyDirWorld;
  matUniforms.uCelHeadUpWorld = uniforms.uCelHeadUpWorld;
  matUniforms.uHairSpecMask = uniforms.uHairSpecMask;
  matUniforms.uHasHairSpecMask = uniforms.uHasHairSpecMask;
  matUniforms.uCelSpecColor = uniforms.uCelSpecColor;
  matUniforms.uCelSpecSecondaryColor = uniforms.uCelSpecSecondaryColor;
  matUniforms.uCelSpecIntensity = uniforms.uCelSpecIntensity;

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;

  material.customProgramCacheKey = () => {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return `${baseKey}|neekoDesktopCel:v1`;
  };

  material.onBeforeCompile = (
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer,
  ) => {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    const res = injectDesktopCelGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;

    shader.uniforms.uCelProfile = uniforms.uCelProfile;
    shader.uniforms.uCelGiScale = uniforms.uCelGiScale;
    shader.uniforms.uCelSecondaryLightScale = uniforms.uCelSecondaryLightScale;
    shader.uniforms.uCelUseKeyFilter = uniforms.uCelUseKeyFilter;
    shader.uniforms.uCelKeyDirWorld = uniforms.uCelKeyDirWorld;
    shader.uniforms.uCelHeadUpWorld = uniforms.uCelHeadUpWorld;
    shader.uniforms.uHairSpecMask = uniforms.uHairSpecMask;
    shader.uniforms.uHasHairSpecMask = uniforms.uHasHairSpecMask;
    shader.uniforms.uCelSpecColor = uniforms.uCelSpecColor;
    shader.uniforms.uCelSpecSecondaryColor = uniforms.uCelSpecSecondaryColor;
    shader.uniforms.uCelSpecIntensity = uniforms.uCelSpecIntensity;
  };

  material.needsUpdate = true;

  const handle: DesktopCelShaderHandle = {
    material,
    uniforms,
    dispose() {
      material.onBeforeCompile = prevOnBeforeCompile;
      material.customProgramCacheKey = prevCacheKey;
      patchedMaterials.delete(material);
      material.needsUpdate = true;
    },
  };

  patchedMaterials.set(material, handle);
  return handle;
}

export function patchVrmDesktopCelMaterials(
  root: THREE.Object3D,
  hairSpecMask: THREE.Texture | null = null,
  options: Omit<DesktopCelOptions, 'profile' | 'hairSpecMask'> = {},
): DesktopCelShaderHandle[] {
  const seen = new Set<MToonMaterial>();
  const handles: DesktopCelShaderHandle[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      if (mat.name.toLowerCase().includes('eye_cornea')) continue;
      seen.add(mat);
      const profile = resolveDesktopCelProfile(mat.name);
      const handle = patchMToonDesktopCelShader(mat, {
        ...options,
        profile,
        hairSpecMask: profile === DesktopCelProfile.Hair ? hairSpecMask : null,
      });
      if (handle) handles.push(handle);
    }
  });

  return handles;
}

export function syncDesktopCelLighting(
  handles: readonly DesktopCelShaderHandle[],
  keyLightDirection: THREE.Vector3,
  headObject?: THREE.Object3D | null,
): void {
  if (headObject) {
    scratchUp.set(0, 1, 0).applyQuaternion(headObject.getWorldQuaternion(tmpQuat)).normalize();
  } else {
    scratchUp.set(0, 1, 0);
  }
  for (let i = 0; i < handles.length; i++) {
    const h = handles[i]!;
    h.uniforms.uCelKeyDirWorld.value.copy(keyLightDirection).normalize();
    h.uniforms.uCelHeadUpWorld.value.copy(scratchUp);
  }
}

const OUTLINE_OFFSET_ANCHOR = 'vec3 outlineOffset = outlineWidthFactor * worldNormalLength * objectNormal;';

/**
 * Pure GLSL patcher adding camera-distance-adaptive outline width scaling
 * to `@pixiv/three-vrm` outline `MToonMaterial` vertex shaders.
 */
export function injectOutlineDistanceGlsl(
  vertexShader: string,
): { vertexShader: string; injected: boolean } {
  if (vertexShader.includes('uCelOutlineDistanceAdaptive')) {
    return { vertexShader, injected: true };
  }
  if (!vertexShader.includes(VERTEX_ANCHOR_MAIN) || !vertexShader.includes(OUTLINE_OFFSET_ANCHOR)) {
    return { vertexShader, injected: false };
  }
  let patchedVert = vertexShader.replace(
    VERTEX_ANCHOR_MAIN,
    `uniform float uCelOutlineDistanceAdaptive;\n${VERTEX_ANCHOR_MAIN}`,
  );
  patchedVert = patchedVert.replace(
    OUTLINE_OFFSET_ANCHOR,
    `float neekoOutlineDistScale = mix( 1.0, clamp( length( mvPosition.xyz ) * 0.65, 0.52, 1.32 ), uCelOutlineDistanceAdaptive );\n    vec3 outlineOffset = outlineWidthFactor * neekoOutlineDistScale * worldNormalLength * objectNormal;`,
  );
  return { vertexShader: patchedVert, injected: true };
}

const patchedOutlineMaterials = new WeakMap<MToonMaterial, OutlineDistanceHandle>();

/**
 * Patches all `isOutline === true` `MToonMaterial` instances under `root` for
 * distance-adaptive outline thickness (C2).
 */
export function patchVrmOutlineMaterials(
  root: THREE.Object3D,
  enabled = true,
): OutlineDistanceHandle[] {
  const seen = new Set<MToonMaterial>();
  const handles: OutlineDistanceHandle[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline !== true || seen.has(mat)) continue;
      seen.add(mat);

      const existing = patchedOutlineMaterials.get(mat);
      if (existing) {
        existing.uniforms.uCelOutlineDistanceAdaptive.value = enabled ? 1 : 0;
        handles.push(existing);
        continue;
      }

      const uniforms = { uCelOutlineDistanceAdaptive: { value: enabled ? 1 : 0 } };
      const matUniforms = mat.uniforms as Record<string, { value: unknown }>;
      matUniforms.uCelOutlineDistanceAdaptive = uniforms.uCelOutlineDistanceAdaptive;

      const prevOnBeforeCompile = mat.onBeforeCompile;
      const prevCacheKey = mat.customProgramCacheKey;

      mat.customProgramCacheKey = () => {
        const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(mat) : '';
        return `${baseKey}|neekoOutlineDist:v1`;
      };

      mat.onBeforeCompile = (
        shader: THREE.WebGLProgramParametersWithUniforms,
        renderer: THREE.WebGLRenderer,
      ) => {
        if (typeof prevOnBeforeCompile === 'function') {
          prevOnBeforeCompile.call(mat, shader, renderer);
        }
        const res = injectOutlineDistanceGlsl(shader.vertexShader);
        shader.vertexShader = res.vertexShader;
        shader.uniforms.uCelOutlineDistanceAdaptive = uniforms.uCelOutlineDistanceAdaptive;
      };

      mat.needsUpdate = true;
      const handle: OutlineDistanceHandle = {
        material: mat,
        uniforms,
        dispose() {
          mat.onBeforeCompile = prevOnBeforeCompile;
          mat.customProgramCacheKey = prevCacheKey;
          patchedOutlineMaterials.delete(mat);
          mat.needsUpdate = true;
        },
      };
      patchedOutlineMaterials.set(mat, handle);
      handles.push(handle);
    }
  });

  return handles;
}
