import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export const DEFAULT_FACE_SDF_SSS_OUTER_HEX = '#F5A66E'; // Warm amber outer penumbra
export const DEFAULT_FACE_SDF_SSS_INNER_HEX = '#F26B8A'; // Rosy inner penumbra

export interface FaceSdfUniforms {
  uFaceSdfMap: { value: THREE.Texture | null };
  uHasFaceSdfMap: { value: number };
  uHeadForward: { value: THREE.Vector3 };
  uHeadRight: { value: THREE.Vector3 };
  uSdfLightDir: { value: THREE.Vector3 };
  uSdfSoftness: { value: number };
  uSdfSssOuterColor: { value: THREE.Color };
  uSdfSssInnerColor: { value: THREE.Color };
  uSdfSssIntensity: { value: number };
  uSdfShadowStrength: { value: number };
  uUseLocalFaceCoords: { value: number };
  uFaceBoundsMin: { value: THREE.Vector3 };
  uFaceBoundsSize: { value: THREE.Vector3 };
}

export interface FaceSdfShaderOptions {
  /** Optional Face Shadow SDF threshold texture (null = graceful no-op until bound). */
  sdfTexture?: THREE.Texture | null;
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
varying vec3 vFaceSdfLocalPos;
`;

const FACE_SDF_VERT_BODY = /* glsl */ `
  vFaceSdfLocalPos = position;
  #ifdef MTOON_USE_UV
    vFaceSdfUv = uv;
  #else
    vFaceSdfUv = vec2(0.5, 0.5);
  #endif
`;

const FACE_SDF_FRAG_DECL = /* glsl */ `
uniform sampler2D uFaceSdfMap;
uniform float uHasFaceSdfMap;
uniform vec3 uHeadForward;
uniform vec3 uHeadRight;
uniform vec3 uSdfLightDir;
uniform float uSdfSoftness;
uniform vec3 uSdfSssOuterColor;
uniform vec3 uSdfSssInnerColor;
uniform float uSdfSssIntensity;
uniform float uSdfShadowStrength;
uniform float uUseLocalFaceCoords;
uniform vec3 uFaceBoundsMin;
uniform vec3 uFaceBoundsSize;
varying vec2 vFaceSdfUv;
varying vec3 vFaceSdfLocalPos;

void computeFaceSdfShading(
  const in float shadow,
  const in vec3 directLightDirView,
  const in vec3 diffuseRgb,
  out float outSdfLit,
  out vec3 outSssTint,
  out float outKeyWeight
) {
  vec3 fwd = normalize( uHeadForward );
  vec3 rgt = normalize( uHeadRight );
  vec3 lDir = normalize( uSdfLightDir );
  // Gate SDF + 2D SSS to the primary key light so rim / lamp / bounce lights never double-stack SSS
  vec3 sdfLightView = normalize( ( viewMatrix * vec4( lDir, 0.0 ) ).xyz );
  float keyMatch = smoothstep( 0.84, 0.97, dot( normalize( directLightDirView ), sdfLightView ) );

  // Project light direction onto head horizontal (XZ) plane with smooth top-light elevation fade
  float fwdComp = dot( fwd, lDir );
  float rgtComp = dot( rgt, lDir );
  float horizLen = length( vec2( fwdComp, rgtComp ) );
  float frontDot = horizLen > 1e-4 ? ( fwdComp / horizLen ) : 1.0;
  float elevFade = smoothstep( 0.08, 0.38, horizLen );

  vec2 sdfUv = rgtComp >= 0.0 ? vFaceSdfUv : vec2( 1.0 - vFaceSdfUv.x, vFaceSdfUv.y );
  float frontFaceMask = 1.0;
  if ( uUseLocalFaceCoords > 0.5 ) {
    vec3 normPos = clamp( ( vFaceSdfLocalPos - uFaceBoundsMin ) / max( uFaceBoundsSize, vec3( 1e-4 ) ), 0.0, 1.0 );
    vec2 localCoord = vec2( normPos.x, normPos.y );
    sdfUv = rgtComp >= 0.0 ? localCoord : vec2( 1.0 - localCoord.x, localCoord.y );
    // Linear-space front skin mask (fair linear skin has dSat ~0.25-0.38; exclude dark ink & blue/gold irises)
    float luma = dot( diffuseRgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    float isBlueOrGold = max(
      smoothstep( 0.025, 0.08, diffuseRgb.b - diffuseRgb.r ),
      smoothstep( 0.14, 0.24, diffuseRgb.g - diffuseRgb.b )
    );
    float skinOnly = smoothstep( 0.20, 0.40, luma ) * ( 1.0 - isBlueOrGold );
    frontFaceMask = smoothstep( 0.46, 0.66, normPos.z ) * skinOnly;
  }
  float sdfVal = texture2D( uFaceSdfMap, sdfUv ).r;
  float angleThreshold = acos( clamp( frontDot, -1.0, 1.0 ) ) / 3.14159265;
  float soft = max( 0.005, uSdfSoftness );
  float lit = smoothstep( angleThreshold - soft, angleThreshold + soft, sdfVal ) * shadow;
  float penumbra = 1.0 - abs( lit * 2.0 - 1.0 );
  vec3 rampColor = mix( uSdfSssInnerColor, uSdfSssOuterColor, lit );
  float activeWeight = clamp( uSdfShadowStrength, 0.0, 1.0 ) * keyMatch * elevFade * frontFaceMask;
  outSdfLit = lit;
  outKeyWeight = activeWeight;
  outSssTint = rampColor * ( penumbra * uSdfSssIntensity * activeWeight );
}
`;

const FACE_SDF_SHADING_INJECT = /* glsl */ `
    float shading = getShading( dotNL, shadow, material.shadingShift );
    vec3 faceSdfSss = vec3( 0.0 );
    #ifndef OUTLINE
      if ( uHasFaceSdfMap > 0.5 ) {
        float sdfLit = shading;
        float sdfKeyWeight = 0.0;
        computeFaceSdfShading( shadow, directLight.direction, material.diffuseColor, sdfLit, faceSdfSss, sdfKeyWeight );
        shading = mix( shading, sdfLit, sdfKeyWeight );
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
        float sdfKeyWeight = 0.0;
        computeFaceSdfShading( shadow, directLight.direction, material.diffuseColor, sdfLit, faceSdfSss, sdfKeyWeight );
        shading = mix( shading, sdfLit, sdfKeyWeight );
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
 *
 * - Gracefully no-ops in shader when `sdfTexture` is `null` (`uHasFaceSdfMap = 0`).
 * - Idempotent: repeated calls return the existing `FaceSdfShaderHandle` and update options.
 * - Skips outline materials (`material.isOutline === true`).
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
      setFaceSdfTexture(existing, options.sdfTexture);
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
    return existing;
  }

  const sdfTexture = options.sdfTexture ?? null;
  const uniforms: FaceSdfUniforms = {
    uFaceSdfMap: { value: sdfTexture },
    uHasFaceSdfMap: { value: sdfTexture ? 1 : 0 },
    uHeadForward: { value: new THREE.Vector3(0, 0, 1) },
    uHeadRight: { value: new THREE.Vector3(1, 0, 0) },
    uSdfLightDir: {
      value: (options.lightDirection ? options.lightDirection.clone() : new THREE.Vector3(0.35, 0.45, 0.82)).normalize(),
    },
    uSdfSoftness: { value: options.softness ?? 0.06 },
    uSdfSssOuterColor: { value: new THREE.Color(options.sssOuterColor ?? DEFAULT_FACE_SDF_SSS_OUTER_HEX) },
    uSdfSssInnerColor: { value: new THREE.Color(options.sssInnerColor ?? DEFAULT_FACE_SDF_SSS_INNER_HEX) },
    uSdfSssIntensity: { value: options.sssIntensity ?? 0.22 },
    uSdfShadowStrength: { value: options.shadowStrength ?? 1.0 },
    uUseLocalFaceCoords: { value: 0 },
    uFaceBoundsMin: { value: new THREE.Vector3(-0.1, 1.38, -0.02) },
    uFaceBoundsSize: { value: new THREE.Vector3(0.2, 0.28, 0.22) },
  };

  // Expose uniforms on material.uniforms so Three.js ShaderMaterial keeps them live
  const matUniforms = material.uniforms as Record<string, { value: unknown }>;
  matUniforms.uFaceSdfMap = uniforms.uFaceSdfMap;
  matUniforms.uHasFaceSdfMap = uniforms.uHasFaceSdfMap;
  matUniforms.uHeadForward = uniforms.uHeadForward;
  matUniforms.uHeadRight = uniforms.uHeadRight;
  matUniforms.uSdfLightDir = uniforms.uSdfLightDir;
  matUniforms.uSdfSoftness = uniforms.uSdfSoftness;
  matUniforms.uSdfSssOuterColor = uniforms.uSdfSssOuterColor;
  matUniforms.uSdfSssInnerColor = uniforms.uSdfSssInnerColor;
  matUniforms.uSdfSssIntensity = uniforms.uSdfSssIntensity;
  matUniforms.uSdfShadowStrength = uniforms.uSdfShadowStrength;
  matUniforms.uUseLocalFaceCoords = uniforms.uUseLocalFaceCoords;
  matUniforms.uFaceBoundsMin = uniforms.uFaceBoundsMin;
  matUniforms.uFaceBoundsSize = uniforms.uFaceBoundsSize;

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;

  material.customProgramCacheKey = () => {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(material) : '';
    return `${baseKey}|neekoFaceSdf:v1`;
  };

  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(material, shader, renderer);
    }

    const res = injectFaceSdfGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;

    shader.uniforms.uFaceSdfMap = uniforms.uFaceSdfMap;
    shader.uniforms.uHasFaceSdfMap = uniforms.uHasFaceSdfMap;
    shader.uniforms.uHeadForward = uniforms.uHeadForward;
    shader.uniforms.uHeadRight = uniforms.uHeadRight;
    shader.uniforms.uSdfLightDir = uniforms.uSdfLightDir;
    shader.uniforms.uSdfSoftness = uniforms.uSdfSoftness;
    shader.uniforms.uSdfSssOuterColor = uniforms.uSdfSssOuterColor;
    shader.uniforms.uSdfSssInnerColor = uniforms.uSdfSssInnerColor;
    shader.uniforms.uSdfSssIntensity = uniforms.uSdfSssIntensity;
    shader.uniforms.uSdfShadowStrength = uniforms.uSdfShadowStrength;
    shader.uniforms.uUseLocalFaceCoords = uniforms.uUseLocalFaceCoords;
    shader.uniforms.uFaceBoundsMin = uniforms.uFaceBoundsMin;
    shader.uniforms.uFaceBoundsSize = uniforms.uFaceBoundsSize;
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
): void {
  handle.uniforms.uFaceSdfMap.value = texture;
  handle.uniforms.uHasFaceSdfMap.value = texture ? 1 : 0;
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
 * Generates a clean, symmetric procedural anime Face Shadow SDF threshold map (linear NoColorSpace)
 * as a zero-network fallback when `/models/face_sdf.png` is not bundled.
 * Convention: right-side key light (`rgtComp >= 0`) keeps the right cheek & nose bridge lit longer
 * while sweeping a soft diagonal anime shadow across the left cheek as azimuth rotates.
 */
export function createProceduralFaceSdfTexture(size = 128): THREE.DataTexture {
  const dim = Math.max(16, Math.min(512, Math.floor(size)));
  const data = new Uint8Array(dim * dim * 4);

  for (let y = 0; y < dim; y++) {
    const v = (y + 0.5) / dim; // 0 = chin/bottom, 1 = forehead/top
    const dyNose = v - 0.52;
    const dyCheek = v - 0.44;
    for (let x = 0; x < dim; x++) {
      const u = (x + 0.5) / dim; // 0 = left cheek, 1 = right cheek
      // Smooth horizontal sweep biased so front light (threshold ~0) lights the entire face cleanly
      let threshold = 0.06 + u * 0.86;
      // Subtle nose bridge ridge around center-right keeps a crisp anime nose highlight
      const noseRidge = Math.exp(-((u - 0.51) * (u - 0.51)) / 0.008 - (dyNose * dyNose) / 0.045);
      threshold += noseRidge * 0.085;
      // Gentle cheek softness avoids harsh vertical cut across mid-face
      const cheekCurve = Math.exp(-(dyCheek * dyCheek) / 0.09);
      threshold += (u - 0.5) * 0.05 * cheekCurve;

      const byte = Math.max(0, Math.min(255, Math.round(threshold * 255)));
      const idx = (y * dim + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, dim, dim, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

const FACE_SKIN_EXCLUDE_RE =
  /(eyebrow|eyelash|eyeline|eyewhite|eyehighlight|iris|sclera|pupil|mouth|lip|tongue|teeth|tooth|blush|tear|vfx|outline)/;

const FACE_SIBLING_FEATURE_RE = /(sclera|pupil|lip|mouth|teeth|tongue|iris)/;

export function isDefaultFaceSkinMaterial(material: MToonMaterial): boolean {
  const lower = material.name.toLowerCase();
  if (FACE_SKIN_EXCLUDE_RE.test(lower)) {
    return false;
  }
  if (lower.includes('face_00_skin') || lower.includes('face_skin')) {
    return true;
  }
  return lower.includes('face');
}

function isHeadMeshFaceSkinMaterial(
  meshName: string,
  material: MToonMaterial,
  siblingMaterials: readonly THREE.Material[],
): boolean {
  if (isDefaultFaceSkinMaterial(material)) return true;
  const lowerMat = material.name.toLowerCase();
  if (FACE_SKIN_EXCLUDE_RE.test(lowerMat)) return false;
  if (!meshName.toLowerCase().includes('head')) return false;
  // Tripo/Blender head meshes with generic material names (e.g. tripo_mat_*) paired with sclera/mouth siblings
  const hasFaceFeatureSibling = siblingMaterials.some(
    (m) => m !== material && FACE_SIBLING_FEATURE_RE.test(m.name.toLowerCase()),
  );
  if (hasFaceFeatureSibling) return true;
  const shade = material.shadeColorFactor;
  return shade.r > shade.b + 0.04 && shade.r > 0.72;
}

/**
 * Traverses a VRM scene root and patches all non-outline face skin `MToonMaterial`s.
 */
export function patchVrmFaceMaterialsWithSdf(
  root: THREE.Object3D,
  options: FaceSdfShaderOptions = {},
  predicate?: (material: MToonMaterial) => boolean,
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
      const matched = predicate
        ? predicate(mat)
        : isHeadMeshFaceSkinMaterial(obj.name, mat, mats);
      if (!matched) continue;
      seen.add(mat);
      const handle = patchMToonFaceSdfShader(mat, options);
      if (handle) handles.push(handle);
    }
  });

  return handles;
}
