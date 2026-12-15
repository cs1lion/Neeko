import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export type EyeShaderRole = 'iris' | 'cornea';

export interface EyeShaderConfig {
  readonly enabled: boolean;
  readonly irisParallaxDepth: number;
  readonly limbalDarkening: number;
  readonly specularStrength: number;
  readonly corneaFresnel: number;
}

export const DEFAULT_EYE_SHADER_CONFIG: EyeShaderConfig = {
  enabled: true,
  irisParallaxDepth: 0.14,
  limbalDarkening: 0.28,
  specularStrength: 0.65,
  corneaFresnel: 0.32,
};

export interface EyeShaderUniforms {
  uEyeEnabled: { value: number };
  uEyeRole: { value: number };
  uEyeIrisParallax: { value: number };
  uEyeLimbalDarkening: { value: number };
  uEyeSpecStrength: { value: number };
  uEyeCorneaFresnel: { value: number };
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
    }
  #endif
`;

function buildEyeOutputInject(colorVar: 'outgoingLight' | 'col'): string {
  return /* glsl */ `
  #ifndef OUTLINE
    if ( uEyeRole < 1.5 ) {
      if ( uEyeEnabled > 0.5 ) {
        vec3 eyeOutN = normalize( normal );
        vec3 eyeOutV = normalize( vViewPosition );
        vec3 eyeOutL = normalize( vEyeKeyDirView );
        vec3 eyeH1 = normalize( normalize( eyeOutL + vec3( 0.0, 0.22, 0.18 ) ) + eyeOutV );
        vec3 eyeH2 = normalize( normalize( vec3( -eyeOutL.x * 0.65, 0.36, 0.72 ) ) + eyeOutV );
        float eyeGlint1 = smoothstep( 0.965, 0.992, clamp( dot( eyeOutN, eyeH1 ), 0.0, 1.0 ) );
        float eyeGlint2 = smoothstep( 0.980, 0.996, clamp( dot( eyeOutN, eyeH2 ), 0.0, 1.0 ) ) * 0.55;
        ${colorVar} += vec3( 1.0, 0.99, 0.98 ) * ( ( eyeGlint1 + eyeGlint2 ) * uEyeSpecStrength * 0.35 );
      }
    } else {
      if ( uEyeEnabled > 0.5 ) {
        vec3 N = normalize( normal );
        vec3 V = normalize( vViewPosition );
        vec3 L = normalize( vEyeKeyDirView );
        vec3 H = normalize( L + V );
        float fresnel = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 3.4 ) * uEyeCorneaFresnel * 0.32;
        float primaryGlint = smoothstep( 0.955, 0.992, clamp( dot( N, H ), 0.0, 1.0 ) ) * uEyeSpecStrength * 0.95;
        vec3 H2 = normalize( normalize( vec3( -L.x * 0.55, -0.35, 0.75 ) ) + V );
        float secondaryGlint = smoothstep( 0.972, 0.995, clamp( dot( N, H2 ), 0.0, 1.0 ) ) * uEyeSpecStrength * 0.35;
        vec3 glintColor = vec3( 0.88, 0.94, 1.0 ) * fresnel + vec3( 1.0, 0.99, 0.97 ) * ( primaryGlint + secondaryGlint );
        float fresnelAlpha = fresnel;
        float glintAlpha = clamp( primaryGlint + secondaryGlint, 0.0, 0.92 );
        ${colorVar} = glintColor;
        diffuseColor.a = clamp( fresnelAlpha + glintAlpha, 0.0, 0.92 ) * uEyeEnabled;
      } else {
        diffuseColor.a = 0.0;
      }
    }
  #endif
`;
}

const patchedMaterials = new WeakMap<MToonMaterial, EyeShaderHandle>();

/**
 * Pure GLSL patcher for dedicated anime eye materials (`Neeko_Eye_Iris` and `Neeko_Eye_Cornea`).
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
  return null;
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
    existing.uniforms.uEyeRole.value = role === 'cornea' ? 2 : 1;
    existing.uniforms.uEyeIrisParallax.value = resolved.irisParallaxDepth;
    existing.uniforms.uEyeLimbalDarkening.value = resolved.limbalDarkening;
    existing.uniforms.uEyeSpecStrength.value = resolved.specularStrength;
    existing.uniforms.uEyeCorneaFresnel.value = resolved.corneaFresnel;
    return existing;
  }

  const uniforms: EyeShaderUniforms = {
    uEyeEnabled: { value: resolved.enabled ? 1 : 0 },
    uEyeRole: { value: role === 'cornea' ? 2 : 1 },
    uEyeIrisParallax: { value: resolved.irisParallaxDepth },
    uEyeLimbalDarkening: { value: resolved.limbalDarkening },
    uEyeSpecStrength: { value: resolved.specularStrength },
    uEyeCorneaFresnel: { value: resolved.corneaFresnel },
    uEyeKeyDirWorld: { value: new THREE.Vector3(0.45, 0.62, 0.64).normalize() },
  };

  const matUniforms = material.uniforms as Record<string, { value: unknown }>;
  matUniforms.uEyeEnabled = uniforms.uEyeEnabled;
  matUniforms.uEyeRole = uniforms.uEyeRole;
  matUniforms.uEyeIrisParallax = uniforms.uEyeIrisParallax;
  matUniforms.uEyeLimbalDarkening = uniforms.uEyeLimbalDarkening;
  matUniforms.uEyeSpecStrength = uniforms.uEyeSpecStrength;
  matUniforms.uEyeCorneaFresnel = uniforms.uEyeCorneaFresnel;
  matUniforms.uEyeKeyDirWorld = uniforms.uEyeKeyDirWorld;

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;

  material.customProgramCacheKey = () => {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return `${baseKey}|neekoEye:v1`;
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
