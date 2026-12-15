import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export type EyeShaderRole = 'iris' | 'cornea' | 'sclera';

export interface EyeShaderConfig {
  readonly enabled: boolean;
  readonly irisParallaxDepth: number;
  readonly limbalDarkening: number;
  readonly specularStrength: number;
  readonly corneaFresnel: number;
  readonly crescentGlow?: number;
  readonly scleraLift?: number;
  readonly shimmerStrength?: number;
}

export const DEFAULT_EYE_SHADER_CONFIG: EyeShaderConfig = {
  enabled: true,
  irisParallaxDepth: 0.14,
  limbalDarkening: 0.28,
  specularStrength: 0.65,
  corneaFresnel: 0.32,
  crescentGlow: 0.0,
  scleraLift: 0.0,
  shimmerStrength: 0.0,
};

export const DEFAULT_G7_EYE_SHADER_CONFIG: EyeShaderConfig = {
  enabled: true,
  irisParallaxDepth: 0.16,
  limbalDarkening: 0.32,
  specularStrength: 0.85,
  corneaFresnel: 0.38,
  crescentGlow: 0.42,
  scleraLift: 0.18,
  shimmerStrength: 0.55,
};

export interface EyeShaderUniforms {
  uEyeEnabled: { value: number };
  uEyeRole: { value: number };
  uEyeIrisParallax: { value: number };
  uEyeLimbalDarkening: { value: number };
  uEyeSpecStrength: { value: number };
  uEyeCorneaFresnel: { value: number };
  uEyeCrescentGlow: { value: number };
  uEyeScleraLift: { value: number };
  uEyeShimmerStrength: { value: number };
  uEyeTimeSec: { value: number };
  uEyeKeyDirWorld: { value: THREE.Vector3 };
}

export interface EyeShaderHandle {
  readonly material: MToonMaterial;
  readonly role: EyeShaderRole;
  readonly uniforms: EyeShaderUniforms;
  dispose(): void;
}

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';
const FRAGMENT_ANCHOR_MAP_INCLUDE = '#include <map_fragment>';
const FRAGMENT_ANCHOR_MTOON_MAP_END = 'diffuseColor *= sampledDiffuseColor;\n  #endif';
const FRAGMENT_ANCHOR_OPAQUE_INCLUDE = '#include <opaque_fragment>';
const FRAGMENT_ANCHOR_MTOON_OUTPUT = 'gl_FragColor = vec4( col, diffuseColor.a );';

const EYE_VERT_DECL = /* glsl */ `
uniform vec3 uEyeKeyDirWorld;
varying vec2 vEyeUv;
varying vec3 vEyeKeyDirView;
`;

const EYE_VERT_BODY = /* glsl */ `
  vEyeKeyDirView = normalize( ( viewMatrix * vec4( uEyeKeyDirWorld, 0.0 ) ).xyz );
  #ifdef MTOON_USE_UV
    vEyeUv = uv;
  #else
    vEyeUv = vec2( 0.5, 0.5 );
  #endif
`;

const EYE_FRAG_DECL = /* glsl */ `
uniform float uEyeEnabled;
uniform float uEyeRole;
uniform float uEyeIrisParallax;
uniform float uEyeLimbalDarkening;
uniform float uEyeSpecStrength;
uniform float uEyeCorneaFresnel;
uniform float uEyeCrescentGlow;
uniform float uEyeScleraLift;
uniform float uEyeShimmerStrength;
uniform float uEyeTimeSec;
varying vec2 vEyeUv;
varying vec3 vEyeKeyDirView;
`;

const EYE_MAP_INJECT = /* glsl */ `
  #ifndef OUTLINE
    if ( uEyeEnabled > 0.5 && uEyeRole < 1.5 ) {
      vec3 eyeV = normalize( vViewPosition );
      #ifdef FLAT_SHADED
        vec3 eyeN = vec3( 0.0, 0.0, 1.0 );
      #else
        vec3 eyeN = normalize( vNormal );
      #endif
      #ifdef USE_MAP
        vec3 eyeT = normalize( cross( vec3( 0.0, 1.0, 0.0 ), eyeN ) + vec3( 1e-4, 0.0, 0.0 ) );
        vec3 eyeB = normalize( cross( eyeN, eyeT ) );
        vec2 eyeParallaxOffset = clamp(
          vec2( dot( eyeV, eyeT ), dot( eyeV, eyeB ) ) * ( uEyeIrisParallax * 0.025 ),
          vec2( -0.008 ),
          vec2( 0.008 )
        );
        vec2 eyeParallaxUv = clamp( vEyeUv - eyeParallaxOffset, vec2( 0.001 ), vec2( 0.999 ) );
        vec3 eyeParallaxRgb = texture2D( map, eyeParallaxUv ).rgb;
        diffuseColor.rgb = mix( diffuseColor.rgb, eyeParallaxRgb, 0.55 );
      #endif
      float eyeNdotV = clamp( dot( eyeN, eyeV ), 0.0, 1.0 );
      float limbalRing = smoothstep( 0.35, 0.88, 1.0 - eyeNdotV );
      float limbalFactor = clamp( limbalRing * uEyeLimbalDarkening * 0.28, 0.0, 0.45 );
      vec3 limbalRich = pow( max( diffuseColor.rgb, vec3( 1e-4 ) ), vec3( 1.12 ) ) * ( 1.0 - limbalFactor );
      diffuseColor.rgb = mix( diffuseColor.rgb, limbalRich, limbalFactor );
      if ( uEyeCrescentGlow > 0.001 ) {
        float lowerCrescent = smoothstep( -0.04, -0.46, eyeN.y ) * smoothstep( 0.12, 0.62, eyeNdotV );
        vec3 vibrantIris = pow( max( diffuseColor.rgb, vec3( 1e-4 ) ), vec3( 0.84 ) ) * 1.38;
        diffuseColor.rgb += vibrantIris * ( lowerCrescent * uEyeCrescentGlow );
      }
    }
  #endif
`;

function buildEyeOutputInject(colorVar: 'outgoingLight' | 'col'): string {
  return /* glsl */ `
  #ifndef OUTLINE
    if ( uEyeRole > 2.5 ) {
      if ( uEyeEnabled > 0.5 && uEyeScleraLift > 0.001 ) {
        vec3 scN = normalize( normal );
        float upperLidShade = smoothstep( 0.10, 0.55, scN.y );
        vec3 lidTint = mix( vec3( 1.0 ), vec3( 0.84, 0.85, 0.95 ), upperLidShade * 0.55 );
        float lowerClean = smoothstep( 0.35, -0.35, scN.y );
        ${colorVar} = ${colorVar} * lidTint * ( 1.0 + uEyeScleraLift * ( 0.45 + 0.55 * lowerClean ) );
      }
    } else if ( uEyeRole < 1.5 ) {
      if ( uEyeEnabled > 0.5 ) {
        vec3 eyeOutN = normalize( normal );
        vec3 eyeOutV = normalize( vViewPosition );
        vec3 eyeOutL = normalize( vEyeKeyDirView );
        float shimmer = 1.0 + uEyeShimmerStrength * 0.14 * sin( uEyeTimeSec * 2.4 );
        vec3 eyeH1 = normalize( normalize( vec3( -0.32, 0.42, 0.85 ) + eyeOutL * 0.25 ) + eyeOutV );
        vec3 eyeH2 = normalize( normalize( vec3( 0.38, -0.22, 0.90 ) ) + eyeOutV );
        float eyeGlint1 = smoothstep( 0.962, 0.990, clamp( dot( eyeOutN, eyeH1 ), 0.0, 1.0 ) );
        float eyeGlint2 = smoothstep( 0.978, 0.996, clamp( dot( eyeOutN, eyeH2 ), 0.0, 1.0 ) ) * 0.65;
        ${colorVar} += vec3( 1.0, 0.99, 0.98 ) * ( ( eyeGlint1 + eyeGlint2 ) * uEyeSpecStrength * 0.42 * shimmer );
      }
    } else {
      if ( uEyeEnabled > 0.5 ) {
        vec3 N = normalize( normal );
        vec3 V = normalize( vViewPosition );
        vec3 L = normalize( vEyeKeyDirView );
        float shimmer = 1.0 + uEyeShimmerStrength * 0.16 * sin( uEyeTimeSec * 2.4 );
        float fresnel = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 3.4 ) * uEyeCorneaFresnel * 0.32;
        vec3 H1 = normalize( normalize( vec3( -0.30, 0.44, 0.85 ) + L * 0.22 ) + V );
        float primaryGlint = smoothstep( 0.955, 0.991, clamp( dot( N, H1 ), 0.0, 1.0 ) ) * uEyeSpecStrength * 1.15 * shimmer;
        vec3 H2 = normalize( normalize( vec3( 0.36, -0.26, 0.89 ) ) + V );
        float secondaryGlint = smoothstep( 0.974, 0.996, clamp( dot( N, H2 ), 0.0, 1.0 ) ) * uEyeSpecStrength * 0.55 * shimmer;
        vec3 glintColor = vec3( 0.88, 0.94, 1.0 ) * fresnel + vec3( 1.0, 0.99, 0.97 ) * ( primaryGlint + secondaryGlint );
        float fresnelAlpha = fresnel;
        float glintAlpha = clamp( primaryGlint + secondaryGlint, 0.0, 0.94 );
        ${colorVar} = glintColor;
        diffuseColor.a = clamp( fresnelAlpha + glintAlpha, 0.0, 0.94 ) * uEyeEnabled;
      } else {
        diffuseColor.a = 0.0;
      }
    }
  #endif
`;
}

const patchedMaterials = new WeakMap<MToonMaterial, EyeShaderHandle>();

/**
 * Pure GLSL patcher for dedicated anime eye materials (`Neeko_Eye_Iris`, `Neeko_Eye_Cornea`, `Mat_Sclera`).
 * Works both standalone (with `#include <map_fragment>` + `#include <opaque_fragment>`)
 * and on `@pixiv/three-vrm` `MToonMaterial` shaders chained after DesktopCel / AnimeMaterial.
 */
export function injectEyeGlsl(
  vertexShader: string,
  fragmentShader: string,
): { vertexShader: string; fragmentShader: string; injected: boolean } {
  if (fragmentShader.includes('uEyeRole')) {
    return { vertexShader, fragmentShader, injected: true };
  }

  const hasVertAnchor = vertexShader.includes(VERTEX_ANCHOR_MAIN);
  const hasFragStruct = fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT);
  const hasMapAnchor = fragmentShader.includes(FRAGMENT_ANCHOR_MAP_INCLUDE);
  const hasOpaqueInclude = fragmentShader.includes(FRAGMENT_ANCHOR_OPAQUE_INCLUDE);
  const hasMToonOutput = fragmentShader.includes(FRAGMENT_ANCHOR_MTOON_OUTPUT);

  if (!hasVertAnchor || !hasFragStruct || !hasMapAnchor || (!hasOpaqueInclude && !hasMToonOutput)) {
    return { vertexShader, fragmentShader, injected: false };
  }

  const patchedVert = vertexShader.replace(
    VERTEX_ANCHOR_MAIN,
    `${EYE_VERT_DECL}\n${VERTEX_ANCHOR_MAIN}\n${EYE_VERT_BODY}`,
  );

  let patchedFrag = fragmentShader.replace(
    FRAGMENT_ANCHOR_STRUCT,
    `${EYE_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`,
  );

  if (patchedFrag.includes(FRAGMENT_ANCHOR_MTOON_MAP_END)) {
    patchedFrag = patchedFrag.replace(
      FRAGMENT_ANCHOR_MTOON_MAP_END,
      `${FRAGMENT_ANCHOR_MTOON_MAP_END}\n${EYE_MAP_INJECT}`,
    );
  } else {
    patchedFrag = patchedFrag.replace(
      FRAGMENT_ANCHOR_MAP_INCLUDE,
      `${FRAGMENT_ANCHOR_MAP_INCLUDE}\n${EYE_MAP_INJECT}`,
    );
  }

  if (hasOpaqueInclude) {
    patchedFrag = patchedFrag.replace(
      FRAGMENT_ANCHOR_OPAQUE_INCLUDE,
      `${buildEyeOutputInject('outgoingLight')}\n${FRAGMENT_ANCHOR_OPAQUE_INCLUDE}`,
    );
  } else {
    patchedFrag = patchedFrag.replace(
      FRAGMENT_ANCHOR_MTOON_OUTPUT,
      `${buildEyeOutputInject('col')}\n  ${FRAGMENT_ANCHOR_MTOON_OUTPUT}`,
    );
  }

  return {
    vertexShader: patchedVert,
    fragmentShader: patchedFrag,
    injected: true,
  };
}

export function resolveEyeShaderRole(materialName: string): EyeShaderRole | null {
  const n = materialName.toLowerCase();
  if (n.includes('eye_cornea')) return 'cornea';
  if (n.includes('eye_iris')) return 'iris';
  if (n.includes('sclera')) return 'sclera';
  return null;
}

function roleToFloat(role: EyeShaderRole): number {
  if (role === 'sclera') return 3;
  if (role === 'cornea') return 2;
  return 1;
}

export function patchMToonEyeShader(
  material: MToonMaterial,
  role: EyeShaderRole,
  config: Partial<EyeShaderConfig> = {},
): EyeShaderHandle | null {
  if (material.isOutline) {
    return null;
  }

  const resolved: EyeShaderConfig = {
    ...DEFAULT_EYE_SHADER_CONFIG,
    ...config,
  };

  const existing = patchedMaterials.get(material);
  if (existing) {
    existing.uniforms.uEyeEnabled.value = resolved.enabled ? 1 : 0;
    existing.uniforms.uEyeRole.value = roleToFloat(role);
    existing.uniforms.uEyeIrisParallax.value = resolved.irisParallaxDepth;
    existing.uniforms.uEyeLimbalDarkening.value = resolved.limbalDarkening;
    existing.uniforms.uEyeSpecStrength.value = resolved.specularStrength;
    existing.uniforms.uEyeCorneaFresnel.value = resolved.corneaFresnel;
    existing.uniforms.uEyeCrescentGlow.value = resolved.crescentGlow ?? 0;
    existing.uniforms.uEyeScleraLift.value = resolved.scleraLift ?? 0;
    existing.uniforms.uEyeShimmerStrength.value = resolved.shimmerStrength ?? 0;
    return existing;
  }

  const uniforms: EyeShaderUniforms = {
    uEyeEnabled: { value: resolved.enabled ? 1 : 0 },
    uEyeRole: { value: roleToFloat(role) },
    uEyeIrisParallax: { value: resolved.irisParallaxDepth },
    uEyeLimbalDarkening: { value: resolved.limbalDarkening },
    uEyeSpecStrength: { value: resolved.specularStrength },
    uEyeCorneaFresnel: { value: resolved.corneaFresnel },
    uEyeCrescentGlow: { value: resolved.crescentGlow ?? 0 },
    uEyeScleraLift: { value: resolved.scleraLift ?? 0 },
    uEyeShimmerStrength: { value: resolved.shimmerStrength ?? 0 },
    uEyeTimeSec: { value: 0 },
    uEyeKeyDirWorld: { value: new THREE.Vector3(0.45, 0.62, 0.64).normalize() },
  };

  const matUniforms = material.uniforms as Record<string, { value: unknown }>;
  matUniforms.uEyeEnabled = uniforms.uEyeEnabled;
  matUniforms.uEyeRole = uniforms.uEyeRole;
  matUniforms.uEyeIrisParallax = uniforms.uEyeIrisParallax;
  matUniforms.uEyeLimbalDarkening = uniforms.uEyeLimbalDarkening;
  matUniforms.uEyeSpecStrength = uniforms.uEyeSpecStrength;
  matUniforms.uEyeCorneaFresnel = uniforms.uEyeCorneaFresnel;
  matUniforms.uEyeCrescentGlow = uniforms.uEyeCrescentGlow;
  matUniforms.uEyeScleraLift = uniforms.uEyeScleraLift;
  matUniforms.uEyeShimmerStrength = uniforms.uEyeShimmerStrength;
  matUniforms.uEyeTimeSec = uniforms.uEyeTimeSec;
  matUniforms.uEyeKeyDirWorld = uniforms.uEyeKeyDirWorld;

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;

  material.customProgramCacheKey = () => {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return `${baseKey}|neekoEye:v2`;
  };

  material.onBeforeCompile = (
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer,
  ) => {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    const res = injectEyeGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;

    shader.uniforms.uEyeEnabled = uniforms.uEyeEnabled;
    shader.uniforms.uEyeRole = uniforms.uEyeRole;
    shader.uniforms.uEyeIrisParallax = uniforms.uEyeIrisParallax;
    shader.uniforms.uEyeLimbalDarkening = uniforms.uEyeLimbalDarkening;
    shader.uniforms.uEyeSpecStrength = uniforms.uEyeSpecStrength;
    shader.uniforms.uEyeCorneaFresnel = uniforms.uEyeCorneaFresnel;
    shader.uniforms.uEyeCrescentGlow = uniforms.uEyeCrescentGlow;
    shader.uniforms.uEyeScleraLift = uniforms.uEyeScleraLift;
    shader.uniforms.uEyeShimmerStrength = uniforms.uEyeShimmerStrength;
    shader.uniforms.uEyeTimeSec = uniforms.uEyeTimeSec;
    shader.uniforms.uEyeKeyDirWorld = uniforms.uEyeKeyDirWorld;
  };

  material.needsUpdate = true;

  const handle: EyeShaderHandle = {
    material,
    role,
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

export function patchVrmEyeMaterials(
  root: THREE.Object3D,
  config?: Partial<EyeShaderConfig>,
): EyeShaderHandle[] {
  const seen = new Set<MToonMaterial>();
  const handles: EyeShaderHandle[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      const role = resolveEyeShaderRole(mat.name);
      if (!role) continue;
      seen.add(mat);
      const handle = patchMToonEyeShader(mat, role, config);
      if (handle) handles.push(handle);
    }
  });

  return handles;
}

export function syncEyeShaderConfig(
  handles: readonly EyeShaderHandle[],
  config: EyeShaderConfig,
): void {
  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    if (!handle) continue;
    handle.uniforms.uEyeEnabled.value = config.enabled ? 1 : 0;
    handle.uniforms.uEyeIrisParallax.value = config.irisParallaxDepth;
    handle.uniforms.uEyeLimbalDarkening.value = config.limbalDarkening;
    handle.uniforms.uEyeSpecStrength.value = config.specularStrength;
    handle.uniforms.uEyeCorneaFresnel.value = config.corneaFresnel;
    handle.uniforms.uEyeCrescentGlow.value = config.crescentGlow ?? 0;
    handle.uniforms.uEyeScleraLift.value = config.scleraLift ?? 0;
    handle.uniforms.uEyeShimmerStrength.value = config.shimmerStrength ?? 0;
  }
}

export function syncEyeShaderLighting(
  handles: readonly EyeShaderHandle[],
  keyLightDirection: THREE.Vector3,
): void {
  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    if (!handle) continue;
    handle.uniforms.uEyeKeyDirWorld.value.copy(keyLightDirection).normalize();
  }
}

/**
 * Zero-allocation per-frame update of `uEyeTimeSec` for idle cornea catchlight micro-shimmer.
 */
export function syncEyeShaderTime(
  handles: readonly EyeShaderHandle[],
  elapsedSec: number,
): void {
  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    if (!handle) continue;
    handle.uniforms.uEyeTimeSec.value = elapsedSec;
  }
}
