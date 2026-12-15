import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export const DEFAULT_FACE_SDF_SSS_OUTER_HEX = '#F5A66E'; // Warm amber outer penumbra
export const DEFAULT_FACE_SDF_SSS_INNER_HEX = '#F26B8A'; // Rosy inner penumbra

export interface FaceSdfUniforms {
  uFaceSdfMap: { value: THREE.Texture | null };
  uHasFaceSdfMap: { value: number };
  uSdfDualChannel: { value: number };
  uHeadForward: { value: THREE.Vector3 };
  uHeadRight: { value: THREE.Vector3 };
  uSdfLightDir: { value: THREE.Vector3 };
  uSdfSoftness: { value: number };
  uSdfSssOuterColor: { value: THREE.Color };
  uSdfSssInnerColor: { value: THREE.Color };
  uSdfSssIntensity: { value: number };
  uSdfShadowStrength: { value: number };
  uFaceShadowMaskMap: { value: THREE.Texture | null };
  uHasFaceShadowMaskMap: { value: number };
  uFaceShadowMaskStrength: { value: number };
  uBangShadowStrength: { value: number };
  uSdfHorizontalProj: { value: number };
}

export interface FaceSdfShaderOptions {
  /** Optional Face Shadow SDF threshold texture (null = graceful no-op until bound). */
  sdfTexture?: THREE.Texture | null;
  /** When true, sample R for right-side light and G for left-side light at vFaceSdfUv directly (for asymmetric/packed UV islands). */
  dualChannel?: boolean;
  /** Penumbra softness width around SDF threshold (default 0.06). */
  softness?: number;
  /** Warm amber outer penumbra SSS tint. */
  sssOuterColor?: THREE.ColorRepresentation;
  /** Rosy inner penumbra SSS tint. */
  sssInnerColor?: THREE.ColorRepresentation;
  /** Artificial 2D SSS penumbra intensity (default 0.38). */
  sssIntensity?: number;
  /** Blend factor between stock MToon shading and SDF shading [0, 1] (default 1.0). */
  shadowStrength?: number;
  /** Initial world-space light direction vector (from surface toward light). */
  lightDirection?: THREE.Vector3;
  /** Optional G4 Face Shadow Mask texture (R: eye/nose shadow protection, G: forehead bang shadow). */
  shadowMaskTexture?: THREE.Texture | null;
  /** Eye/nose shadow protection strength [0, 1] (default 0.70). */
  maskStrength?: number;
  /** Forehead bang shadow attenuation strength [0, 1] (default 0.42). */
  bangShadowStrength?: number;
  /** When true (G7), project light direction onto head horizontal plane & decouple noisy ShadowMap from SDF. */
  horizontalProj?: boolean;
}

export interface FaceSdfShaderHandle {
  readonly material: MToonMaterial;
  readonly uniforms: FaceSdfUniforms;
  dispose(): void;
}

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';
const FRAGMENT_ANCHOR_SHADING =
  'float shading = getShading( dotNL, shadow, material.shadingShift );\n\n    // toon shaded diffuse\n    reflectedLight.directDiffuse += getDiffuse( material, shading, directLight.color );';
const FRAGMENT_ANCHOR_SHADING_COMPACT =
  'float shading = getShading( dotNL, shadow, material.shadingShift );';
const FRAGMENT_ANCHOR_DIFFUSE =
  'reflectedLight.directDiffuse += getDiffuse( material, shading, directLight.color );';

const FACE_SDF_VERT_DECL = /* glsl */ `
varying vec2 vFaceSdfUv;
`;

const FACE_SDF_VERT_BODY = /* glsl */ `
  #ifdef MTOON_USE_UV
    vFaceSdfUv = uv;
  #else
    vFaceSdfUv = vec2(0.5, 0.5);
  #endif
`;

const FACE_SDF_FRAG_DECL = /* glsl */ `
uniform sampler2D uFaceSdfMap;
uniform float uHasFaceSdfMap;
uniform float uSdfDualChannel;
uniform vec3 uHeadForward;
uniform vec3 uHeadRight;
uniform vec3 uSdfLightDir;
uniform float uSdfSoftness;
uniform vec3 uSdfSssOuterColor;
uniform vec3 uSdfSssInnerColor;
uniform float uSdfSssIntensity;
uniform float uSdfShadowStrength;
uniform sampler2D uFaceShadowMaskMap;
uniform float uHasFaceShadowMaskMap;
uniform float uFaceShadowMaskStrength;
uniform float uBangShadowStrength;
uniform float uSdfHorizontalProj;
varying vec2 vFaceSdfUv;

void computeFaceSdfShading(
  const in float shadow,
  out float outSdfLit,
  out vec3 outSssTint
) {
  vec3 fwd = normalize( uHeadForward );
  vec3 rgt = normalize( uHeadRight );
  vec3 lDir = normalize( uSdfLightDir );
  if ( uSdfHorizontalProj > 0.5 ) {
    vec3 headUp = normalize( cross( rgt, fwd ) );
    vec3 lHoriz = lDir - headUp * dot( lDir, headUp );
    float hLen = length( lHoriz );
    lDir = ( hLen > 1e-4 ) ? ( lHoriz / hLen ) : fwd;
  }
  float frontDot = dot( fwd, lDir );
  float rightDot = dot( rgt, lDir );
  vec2 sdfUv = ( uSdfDualChannel < 0.5 && rightDot < 0.0 ) ? vec2( 1.0 - vFaceSdfUv.x, vFaceSdfUv.y ) : vFaceSdfUv;
  vec4 sdfSample = texture2D( uFaceSdfMap, sdfUv );
  float sdfVal = ( uSdfDualChannel > 0.5 && rightDot < 0.0 ) ? sdfSample.g : sdfSample.r;
  float angleThreshold = acos( clamp( frontDot, -1.0, 1.0 ) ) / 3.14159265;
  float soft = max( 0.005, uSdfSoftness );
  float shadowGate = ( uSdfHorizontalProj > 0.5 ) ? mix( 1.0, shadow, 0.20 ) : shadow;
  float lit = smoothstep( angleThreshold - soft, angleThreshold + soft, sdfVal ) * shadowGate;
  float penumbra = 1.0 - abs( lit * 2.0 - 1.0 );
  vec3 rampColor = mix( uSdfSssInnerColor, uSdfSssOuterColor, lit );
  outSdfLit = lit;
  outSssTint = rampColor * ( penumbra * uSdfSssIntensity * uSdfShadowStrength );
}
`;

const FACE_SDF_SHADING_INJECT = /* glsl */ `
    float shading = getShading( dotNL, shadow, material.shadingShift );
    vec3 faceSdfSss = vec3( 0.0 );
    #ifndef OUTLINE
      if ( uHasFaceSdfMap > 0.5 ) {
        float sdfLit = shading;
        computeFaceSdfShading( shadow, sdfLit, faceSdfSss );
        shading = mix( shading, sdfLit, clamp( uSdfShadowStrength, 0.0, 1.0 ) );
      }
      if ( uHasFaceShadowMaskMap > 0.5 ) {
        vec2 maskRg = texture2D( uFaceShadowMaskMap, vFaceSdfUv ).rg;
        shading = mix( shading, 1.0, clamp( maskRg.r * uFaceShadowMaskStrength, 0.0, 0.85 ) );
        shading = min( shading, 1.0 - clamp( maskRg.g * uBangShadowStrength, 0.0, 0.85 ) * 0.72 );
      }
    #endif

    // toon shaded diffuse
    reflectedLight.directDiffuse += getDiffuse( material, shading, directLight.color );
    #ifndef OUTLINE
      if ( uHasFaceSdfMap > 0.5 ) {
        reflectedLight.directDiffuse += faceSdfSss * material.diffuseColor * directLight.color * RECIPROCAL_PI;
      }
    #endif
`;

const patchedMaterials = new WeakMap<MToonMaterial, FaceSdfShaderHandle>();
const scratchQuat = new THREE.Quaternion();

/**
 * Pure GLSL patcher for `@pixiv/three-vrm` MToonMaterial vertex and fragment shaders.
 * Leaves shaders unmodified if expected MToon anchors are missing.
 */
export function injectFaceSdfGlsl(
  vertexShader: string,
  fragmentShader: string,
): { vertexShader: string; fragmentShader: string; injected: boolean } {
  if (fragmentShader.includes('computeFaceSdfShading')) {
    return { vertexShader, fragmentShader, injected: true };
  }

  const hasVertAnchor = vertexShader.includes(VERTEX_ANCHOR_MAIN);
  const hasFragStruct = fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT);
  const hasFragShading =
    fragmentShader.includes(FRAGMENT_ANCHOR_SHADING) ||
    (fragmentShader.includes(FRAGMENT_ANCHOR_SHADING_COMPACT) &&
      fragmentShader.includes(FRAGMENT_ANCHOR_DIFFUSE));

  if (!hasVertAnchor || !hasFragStruct || !hasFragShading) {
    return { vertexShader, fragmentShader, injected: false };
  }

  const patchedVert = vertexShader.replace(
    VERTEX_ANCHOR_MAIN,
    `${FACE_SDF_VERT_DECL}\n${VERTEX_ANCHOR_MAIN}\n${FACE_SDF_VERT_BODY}`,
  );

  let patchedFrag = fragmentShader.replace(
    FRAGMENT_ANCHOR_STRUCT,
    `${FACE_SDF_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`,
  );

  if (patchedFrag.includes(FRAGMENT_ANCHOR_SHADING)) {
    patchedFrag = patchedFrag.replaceAll(FRAGMENT_ANCHOR_SHADING, FACE_SDF_SHADING_INJECT);
  } else {
    patchedFrag = patchedFrag.replaceAll(
      FRAGMENT_ANCHOR_SHADING_COMPACT,
      `${FRAGMENT_ANCHOR_SHADING_COMPACT}
    vec3 faceSdfSss = vec3( 0.0 );
    #ifndef OUTLINE
      if ( uHasFaceSdfMap > 0.5 ) {
        float sdfLit = shading;
        computeFaceSdfShading( shadow, sdfLit, faceSdfSss );
        shading = mix( shading, sdfLit, clamp( uSdfShadowStrength, 0.0, 1.0 ) );
      }
      if ( uHasFaceShadowMaskMap > 0.5 ) {
        vec2 maskRg = texture2D( uFaceShadowMaskMap, vFaceSdfUv ).rg;
        shading = mix( shading, 1.0, clamp( maskRg.r * uFaceShadowMaskStrength, 0.0, 0.85 ) );
        shading = min( shading, 1.0 - clamp( maskRg.g * uBangShadowStrength, 0.0, 0.85 ) * 0.72 );
      }
    #endif`,
    );
    patchedFrag = patchedFrag.replaceAll(
      FRAGMENT_ANCHOR_DIFFUSE,
      `${FRAGMENT_ANCHOR_DIFFUSE}
    #ifndef OUTLINE
      if ( uHasFaceSdfMap > 0.5 ) {
        reflectedLight.directDiffuse += faceSdfSss * material.diffuseColor * directLight.color * RECIPROCAL_PI;
      }
    #endif`,
    );
  }

  return {
    vertexShader: patchedVert,
    fragmentShader: patchedFrag,
    injected: true,
  };
}

/**
 * Attaches the zero-extra-Draw-Call Face Shadow SDF + 2D SSS penumbra shader extension
 * onto a `@pixiv/three-vrm` `MToonMaterial` via `onBeforeCompile`.
 */
export function patchMToonFaceSdfShader(
  material: MToonMaterial,
  options: FaceSdfShaderOptions = {},
): FaceSdfShaderHandle | null {
  if (material.isOutline) {
    return null;
  }

  const existing = patchedMaterials.get(material);
  if (existing) {
    if (options.sdfTexture !== undefined) {
      setFaceSdfTexture(existing, options.sdfTexture, options.dualChannel);
    } else if (options.dualChannel !== undefined) {
      existing.uniforms.uSdfDualChannel.value = options.dualChannel ? 1 : 0;
    }
    if (options.softness !== undefined) {
      existing.uniforms.uSdfSoftness.value = options.softness;
    }
    if (options.sssIntensity !== undefined) {
      existing.uniforms.uSdfSssIntensity.value = options.sssIntensity;
    }
    if (options.shadowStrength !== undefined) {
      existing.uniforms.uSdfShadowStrength.value = options.shadowStrength;
    }
    if (options.sssOuterColor !== undefined) {
      existing.uniforms.uSdfSssOuterColor.value.set(options.sssOuterColor);
    }
    if (options.sssInnerColor !== undefined) {
      existing.uniforms.uSdfSssInnerColor.value.set(options.sssInnerColor);
    }
    if (options.lightDirection) {
      existing.uniforms.uSdfLightDir.value.copy(options.lightDirection).normalize();
    }
    if (options.shadowMaskTexture !== undefined) {
      setFaceShadowMaskTexture(existing, options.shadowMaskTexture);
    }
    if (options.maskStrength !== undefined) {
      existing.uniforms.uFaceShadowMaskStrength.value = options.maskStrength;
    }
    if (options.bangShadowStrength !== undefined) {
      existing.uniforms.uBangShadowStrength.value = options.bangShadowStrength;
    }
    if (options.horizontalProj !== undefined) {
      existing.uniforms.uSdfHorizontalProj.value = options.horizontalProj ? 1 : 0;
    }
    return existing;
  }

  const sdfTexture = options.sdfTexture ?? null;
  const shadowMaskTexture = options.shadowMaskTexture ?? null;
  const uniforms: FaceSdfUniforms = {
    uFaceSdfMap: { value: sdfTexture },
    uHasFaceSdfMap: { value: sdfTexture ? 1 : 0 },
    uSdfDualChannel: { value: options.dualChannel ? 1 : 0 },
    uHeadForward: { value: new THREE.Vector3(0, 0, 1) },
    uHeadRight: { value: new THREE.Vector3(1, 0, 0) },
    uSdfLightDir: {
      value: (options.lightDirection ? options.lightDirection.clone() : new THREE.Vector3(0.35, 0.45, 0.82)).normalize(),
    },
    uSdfSoftness: { value: options.softness ?? 0.06 },
    uSdfSssOuterColor: { value: new THREE.Color(options.sssOuterColor ?? DEFAULT_FACE_SDF_SSS_OUTER_HEX) },
    uSdfSssInnerColor: { value: new THREE.Color(options.sssInnerColor ?? DEFAULT_FACE_SDF_SSS_INNER_HEX) },
    uSdfSssIntensity: { value: options.sssIntensity ?? 0.38 },
    uSdfShadowStrength: { value: options.shadowStrength ?? 1.0 },
    uFaceShadowMaskMap: { value: shadowMaskTexture },
    uHasFaceShadowMaskMap: { value: shadowMaskTexture ? 1 : 0 },
    uFaceShadowMaskStrength: { value: options.maskStrength ?? 0.7 },
    uBangShadowStrength: { value: options.bangShadowStrength ?? 0.42 },
    uSdfHorizontalProj: { value: options.horizontalProj ? 1 : 0 },
  };

  const matUniforms = material.uniforms as Record<string, { value: unknown }>;
  matUniforms.uFaceSdfMap = uniforms.uFaceSdfMap;
  matUniforms.uHasFaceSdfMap = uniforms.uHasFaceSdfMap;
  matUniforms.uSdfDualChannel = uniforms.uSdfDualChannel;
  matUniforms.uHeadForward = uniforms.uHeadForward;
  matUniforms.uHeadRight = uniforms.uHeadRight;
  matUniforms.uSdfLightDir = uniforms.uSdfLightDir;
  matUniforms.uSdfSoftness = uniforms.uSdfSoftness;
  matUniforms.uSdfSssOuterColor = uniforms.uSdfSssOuterColor;
  matUniforms.uSdfSssInnerColor = uniforms.uSdfSssInnerColor;
  matUniforms.uSdfSssIntensity = uniforms.uSdfSssIntensity;
  matUniforms.uSdfShadowStrength = uniforms.uSdfShadowStrength;
  matUniforms.uFaceShadowMaskMap = uniforms.uFaceShadowMaskMap;
  matUniforms.uHasFaceShadowMaskMap = uniforms.uHasFaceShadowMaskMap;
  matUniforms.uFaceShadowMaskStrength = uniforms.uFaceShadowMaskStrength;
  matUniforms.uBangShadowStrength = uniforms.uBangShadowStrength;
  matUniforms.uSdfHorizontalProj = uniforms.uSdfHorizontalProj;

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;

  material.customProgramCacheKey = () => {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return `${baseKey}|neekoFaceSdf:v2`;
  };

  material.onBeforeCompile = (
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer,
  ) => {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    const res = injectFaceSdfGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;

    shader.uniforms.uFaceSdfMap = uniforms.uFaceSdfMap;
    shader.uniforms.uHasFaceSdfMap = uniforms.uHasFaceSdfMap;
    shader.uniforms.uSdfDualChannel = uniforms.uSdfDualChannel;
    shader.uniforms.uHeadForward = uniforms.uHeadForward;
    shader.uniforms.uHeadRight = uniforms.uHeadRight;
    shader.uniforms.uSdfLightDir = uniforms.uSdfLightDir;
    shader.uniforms.uSdfSoftness = uniforms.uSdfSoftness;
    shader.uniforms.uSdfSssOuterColor = uniforms.uSdfSssOuterColor;
    shader.uniforms.uSdfSssInnerColor = uniforms.uSdfSssInnerColor;
    shader.uniforms.uSdfSssIntensity = uniforms.uSdfSssIntensity;
    shader.uniforms.uSdfShadowStrength = uniforms.uSdfShadowStrength;
    shader.uniforms.uFaceShadowMaskMap = uniforms.uFaceShadowMaskMap;
    shader.uniforms.uHasFaceShadowMaskMap = uniforms.uHasFaceShadowMaskMap;
    shader.uniforms.uFaceShadowMaskStrength = uniforms.uFaceShadowMaskStrength;
    shader.uniforms.uBangShadowStrength = uniforms.uBangShadowStrength;
    shader.uniforms.uSdfHorizontalProj = uniforms.uSdfHorizontalProj;
  };

  material.needsUpdate = true;

  const handle: FaceSdfShaderHandle = {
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

/**
 * Binds or clears the Face Shadow SDF texture at runtime without reallocating shader programs.
 */
export function setFaceSdfTexture(
  handle: FaceSdfShaderHandle,
  texture: THREE.Texture | null,
  dualChannel?: boolean,
): void {
  handle.uniforms.uFaceSdfMap.value = texture;
  handle.uniforms.uHasFaceSdfMap.value = texture ? 1 : 0;
  if (dualChannel !== undefined) {
    handle.uniforms.uSdfDualChannel.value = dualChannel ? 1 : 0;
  }
}

/**
 * Binds or clears the G4 Face Shadow Mask texture (R: eye/nose protection, G: bang shadow)
 * at runtime without reallocating shader programs.
 */
export function setFaceShadowMaskTexture(
  handle: FaceSdfShaderHandle,
  texture: THREE.Texture | null,
): void {
  handle.uniforms.uFaceShadowMaskMap.value = texture;
  handle.uniforms.uHasFaceShadowMaskMap.value = texture ? 1 : 0;
}

/**
 * Zero-allocation per-frame update of `HeadForward`, `HeadRight`, and optional `LightDir`
 * from a VRM `head` Object3D's world quaternion.
 */
export function syncFaceSdfFromHeadObject(
  handle: FaceSdfShaderHandle,
  headObject: THREE.Object3D,
  lightDirection?: THREE.Vector3,
): void {
  headObject.getWorldQuaternion(scratchQuat);
  handle.uniforms.uHeadForward.value.set(0, 0, 1).applyQuaternion(scratchQuat).normalize();
  handle.uniforms.uHeadRight.value.set(1, 0, 0).applyQuaternion(scratchQuat).normalize();
  if (lightDirection) {
    handle.uniforms.uSdfLightDir.value.copy(lightDirection).normalize();
  }
}

/**
 * Traverses a VRM scene root and patches all non-outline face skin `MToonMaterial`s.
 */
export function patchVrmFaceMaterialsWithSdf(
  root: THREE.Object3D,
  options: FaceSdfShaderOptions = {},
  predicate: (material: MToonMaterial) => boolean = (m) => m.name.toLowerCase().includes('face_00_skin'),
): FaceSdfShaderHandle[] {
  const seen = new Set<MToonMaterial>();
  const handles: FaceSdfShaderHandle[] = [];

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      if (!predicate(mat)) continue;
      seen.add(mat);
      const handle = patchMToonFaceSdfShader(mat, options);
      if (handle) handles.push(handle);
    }
  });

  return handles;
}
