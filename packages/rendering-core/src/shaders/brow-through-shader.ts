import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export interface BrowThroughConfig {
  readonly enabled: boolean;
  readonly browOpacity: number;
  readonly lashOpacity: number;
  readonly realtimeBangsShadow?: boolean;
  readonly bangsShadowStrength?: number;
}

export const DEFAULT_BROW_THROUGH_CONFIG: BrowThroughConfig = {
  enabled: true,
  browOpacity: 0.48,
  lashOpacity: 0.34,
  realtimeBangsShadow: true,
  bangsShadowStrength: 0.26,
};

export interface BrowThroughHandle {
  readonly overlayMesh: THREE.SkinnedMesh | THREE.Mesh;
  readonly overlayMaterial: THREE.MeshBasicMaterial;
  readonly bangsShadowMesh: THREE.SkinnedMesh | THREE.Mesh | null;
  readonly bangsShadowMaterial: THREE.MeshBasicMaterial | null;
  readonly bangsMaterials: readonly MToonMaterial[];
  sync(config: Partial<BrowThroughConfig>, maskTexture?: THREE.Texture | null): void;
  syncLightDirection(lightDirWorld: THREE.Vector3, headObject?: THREE.Object3D | null): void;
  dispose(): void;
}

const BROW_FRAG_UNIFORMS = /* glsl */ `
uniform sampler2D uBrowMaskMap;
uniform float uHasBrowMaskMap;
uniform float uBrowThroughEnabled;
uniform float uBrowThroughOpacity;
uniform float uLashThroughOpacity;
`;

const BROW_MAP_INJECT = /* glsl */ `
  if ( uBrowThroughEnabled > 0.5 && uHasBrowMaskMap > 0.5 ) {
    vec2 browRg = texture2D( uBrowMaskMap, vMapUv ).rg;
    float pixLuma = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
    float inkGate = 1.0 - smoothstep( 0.20, 0.44, pixLuma );
    float browA = max( browRg.r * uBrowThroughOpacity, browRg.g * uLashThroughOpacity ) * inkGate;
    if ( browA < 0.03 ) discard;
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.16, 0.10, 0.14 ), 0.35 );
    diffuseColor.a = clamp( browA, 0.0, 0.88 );
  } else {
    discard;
  }
`;

const BANGS_SHADOW_VERT_UNIFORM = /* glsl */ `
uniform vec3 uBangsShadowOffsetWorld;
`;

const BANGS_SHADOW_VERT_INJECT = /* glsl */ `
vec4 neekoBangsWorldPos = modelMatrix * vec4( transformed, 1.0 );
neekoBangsWorldPos.xyz += uBangsShadowOffsetWorld;
vec4 mvPosition = viewMatrix * neekoBangsWorldPos;
gl_Position = projectionMatrix * mvPosition;
`;

const BANGS_SHADOW_FRAG_UNIFORM = /* glsl */ `
uniform float uBangsShadowAlpha;
`;

const BANGS_SHADOW_FRAG_INJECT = /* glsl */ `
  if ( uBangsShadowAlpha <= 0.004 ) discard;
  diffuseColor.a = clamp( uBangsShadowAlpha, 0.0, 0.65 );
`;

const scratchBangsQuat = new THREE.Quaternion();
const scratchHeadFwd = new THREE.Vector3();
const scratchHeadRight = new THREE.Vector3();
const scratchHeadUp = new THREE.Vector3();
const scratchLightDir = new THREE.Vector3();

/**
 * Pure GLSL patcher for the `MeshBasicMaterial` brow/lash overlay pass.
 */
export function injectBrowThroughGlsl(
  fragmentShader: string,
): { fragmentShader: string; injected: boolean } {
  if (fragmentShader.includes('uBrowMaskMap')) {
    return { fragmentShader, injected: true };
  }
  const mapAnchor = '#include <map_fragment>';
  const commonAnchor = '#include <common>';
  if (!fragmentShader.includes(mapAnchor) || !fragmentShader.includes(commonAnchor)) {
    return { fragmentShader, injected: false };
  }
  let patched = fragmentShader.replace(commonAnchor, `${commonAnchor}\n${BROW_FRAG_UNIFORMS}`);
  patched = patched.replace(mapAnchor, `${mapAnchor}\n${BROW_MAP_INJECT}`);
  return { fragmentShader: patched, injected: true };
}

/**
 * Pure GLSL patcher for the E2-a real-time hardware stencil bangs shadow overlay.
 */
export function injectBangsShadowGlsl(
  vertexShader: string,
  fragmentShader: string,
): { vertexShader: string; fragmentShader: string; injected: boolean } {
  if (
    vertexShader.includes('uBangsShadowOffsetWorld') &&
    fragmentShader.includes('uBangsShadowAlpha')
  ) {
    return { vertexShader, fragmentShader, injected: true };
  }
  const commonAnchor = '#include <common>';
  const projectAnchor = '#include <project_vertex>';
  const mapAnchor = '#include <map_fragment>';
  if (
    !vertexShader.includes(commonAnchor) ||
    !vertexShader.includes(projectAnchor) ||
    !fragmentShader.includes(commonAnchor) ||
    !fragmentShader.includes(mapAnchor)
  ) {
    return { vertexShader, fragmentShader, injected: false };
  }
  let patchedVert = vertexShader.replace(
    commonAnchor,
    `${commonAnchor}\n${BANGS_SHADOW_VERT_UNIFORM}`,
  );
  patchedVert = patchedVert.replace(projectAnchor, BANGS_SHADOW_VERT_INJECT);
  let patchedFrag = fragmentShader.replace(
    commonAnchor,
    `${commonAnchor}\n${BANGS_SHADOW_FRAG_UNIFORM}`,
  );
  patchedFrag = patchedFrag.replace(mapAnchor, `${mapAnchor}\n${BANGS_SHADOW_FRAG_INJECT}`);
  return { vertexShader: patchedVert, fragmentShader: patchedFrag, injected: true };
}

function findFaceSkinSlot(
  root: THREE.Object3D,
): { mesh: THREE.Mesh; materialIndex: number; material: MToonMaterial } | null {
  let found: { mesh: THREE.Mesh; materialIndex: number; material: MToonMaterial } | null = null;
  root.traverse((obj) => {
    if (found || !(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline) continue;
      if (mat.name.toLowerCase().includes('face_00_skin')) {
        found = { mesh: obj, materialIndex: i, material: mat };
        return;
      }
    }
  });
  return found;
}

function findBangsSlot(
  root: THREE.Object3D,
): { mesh: THREE.Mesh; materialIndex: number; material: MToonMaterial } | null {
  let found: { mesh: THREE.Mesh; materialIndex: number; material: MToonMaterial } | null = null;
  root.traverse((obj) => {
    if (found || !(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline) continue;
      if (mat.name.toLowerCase().includes('hair_bangs')) {
        found = { mesh: obj, materialIndex: i, material: mat };
        return;
      }
    }
  });
  return found;
}

function collectBangsMaterials(root: THREE.Object3D): MToonMaterial[] {
  const seen = new Set<MToonMaterial>();
  const bangs: MToonMaterial[] = [];
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline || seen.has(mat)) continue;
      if (mat.name.toLowerCase().includes('hair_bangs')) {
        seen.add(mat);
        bangs.push(mat);
      }
    }
  });
  return bangs;
}

function collectNonBangsHairMaterials(root: THREE.Object3D): {
  materials: MToonMaterial[];
  meshes: THREE.Mesh[];
} {
  const seen = new Set<MToonMaterial>();
  const materials: MToonMaterial[] = [];
  const meshes = new Set<THREE.Mesh>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const mat = mats[i] as MToonMaterial | undefined;
      if (!mat || (mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) continue;
      if (mat.isOutline) continue;
      const lower = mat.name.toLowerCase();
      if (
        (lower.includes('hair') && !lower.includes('hair_bangs')) ||
        lower.includes('crystal')
      ) {
        meshes.add(obj);
        if (!seen.has(mat)) {
          seen.add(mat);
          materials.push(mat);
        }
      }
    }
  });
  return { materials, meshes: [...meshes] };
}

function cloneSubSlotGeometry(srcGeom: THREE.BufferGeometry, materialIndex: number): THREE.BufferGeometry {
  const slotGroup = srcGeom.groups.find((g) => g.materialIndex === materialIndex);
  const geom = new THREE.BufferGeometry();
  for (const attrName of Object.keys(srcGeom.attributes)) {
    const attr = srcGeom.getAttribute(attrName);
    if (attr) geom.setAttribute(attrName, attr);
  }
  if (srcGeom.index) {
    geom.setIndex(srcGeom.index);
  }
  geom.morphAttributes = srcGeom.morphAttributes;
  geom.morphTargetsRelative = srcGeom.morphTargetsRelative;
  if (slotGroup) {
    geom.addGroup(slotGroup.start, slotGroup.count, 0);
  } else if (srcGeom.index) {
    geom.addGroup(0, srcGeom.index.count, 0);
  }
  return geom;
}

/**
 * Sets up 3-bit Stencil-gated eyebrow/upper-eyelash transparency (`0x01`) and
 * E2-a real-time projected bangs cast shadow (`0x02`) across `Neeko_Face_00_SKIN`
 * without disturbing geometry or the 37 facial Morph Targets.
 */
export function setupBrowThroughBangs(
  root: THREE.Object3D,
  browMaskTexture: THREE.Texture | null,
  config: Partial<BrowThroughConfig> = {},
): BrowThroughHandle | null {
  const faceSlot = findFaceSkinSlot(root);
  const bangsMaterials = collectBangsMaterials(root);
  if (!faceSlot || bangsMaterials.length === 0) {
    return null;
  }

  const bangsSlot = findBangsSlot(root);
  const nonBangsHair = collectNonBangsHairMaterials(root);

  let browEnabled = config.enabled ?? DEFAULT_BROW_THROUGH_CONFIG.enabled;
  let realtimeShadowEnabled =
    config.realtimeBangsShadow ?? DEFAULT_BROW_THROUGH_CONFIG.realtimeBangsShadow ?? true;
  let bangsShadowStrength =
    config.bangsShadowStrength ?? DEFAULT_BROW_THROUGH_CONFIG.bangsShadowStrength ?? 0.26;
  let currentShadowFade = 1.0;

  const bangsShadowOffsetWorld = new THREE.Vector3(0.0, -0.011, -0.006);

  const applyStencils = (browActive: boolean, shadowActive: boolean): void => {
    // Bit 0x02: face skin mask
    faceSlot.mesh.renderOrder = 0;
    faceSlot.material.stencilWrite = shadowActive;
    faceSlot.material.stencilWriteMask = 0x02;
    faceSlot.material.stencilRef = 0x02;
    faceSlot.material.stencilFunc = THREE.AlwaysStencilFunc;
    faceSlot.material.stencilFail = THREE.KeepStencilOp;
    faceSlot.material.stencilZFail = THREE.KeepStencilOp;
    faceSlot.material.stencilZPass = shadowActive ? THREE.ReplaceStencilOp : THREE.KeepStencilOp;
    faceSlot.material.needsUpdate = true;

    // Bit 0x01 = 1 (bangs visible for brow-through), bit 0x02 = 0 (bangs clear face shadow bit)
    const bangsActive = browActive || shadowActive;
    if (bangsSlot) {
      bangsSlot.mesh.renderOrder = bangsActive ? 1 : 0;
    }
    for (let i = 0; i < bangsMaterials.length; i++) {
      const mat = bangsMaterials[i]!;
      mat.stencilWrite = bangsActive;
      mat.stencilWriteMask = 0x03;
      mat.stencilRef = 1;
      mat.stencilFunc = THREE.AlwaysStencilFunc;
      mat.stencilFail = THREE.KeepStencilOp;
      mat.stencilZFail = THREE.KeepStencilOp;
      mat.stencilZPass = bangsActive ? THREE.ReplaceStencilOp : THREE.KeepStencilOp;
      mat.needsUpdate = true;
    }

    // Occluding side hair / clip clears bit 0x02 when in front of face
    for (let i = 0; i < nonBangsHair.meshes.length; i++) {
      nonBangsHair.meshes[i]!.renderOrder = shadowActive ? 1 : 0;
    }
    for (let i = 0; i < nonBangsHair.materials.length; i++) {
      const mat = nonBangsHair.materials[i]!;
      mat.stencilWrite = shadowActive;
      mat.stencilWriteMask = 0x02;
      mat.stencilRef = 0x00;
      mat.stencilFunc = THREE.AlwaysStencilFunc;
      mat.stencilFail = THREE.KeepStencilOp;
      mat.stencilZFail = THREE.KeepStencilOp;
      mat.stencilZPass = shadowActive ? THREE.ReplaceStencilOp : THREE.KeepStencilOp;
      mat.needsUpdate = true;
    }
  };

  const initialBrowActive = browEnabled && browMaskTexture !== null;
  const initialShadowActive = browEnabled && realtimeShadowEnabled && bangsSlot !== null;
  applyStencils(initialBrowActive, initialShadowActive);

  // 1. Brow-through overlay sharing Neeko_Face_00_SKIN buffers
  const overlayGeom = cloneSubSlotGeometry(faceSlot.mesh.geometry, faceSlot.materialIndex);
  const uniforms = {
    uBrowMaskMap: { value: browMaskTexture },
    uHasBrowMaskMap: { value: browMaskTexture ? 1 : 0 },
    uBrowThroughEnabled: { value: browEnabled ? 1 : 0 },
    uBrowThroughOpacity: {
      value: config.browOpacity ?? DEFAULT_BROW_THROUGH_CONFIG.browOpacity,
    },
    uLashThroughOpacity: {
      value: config.lashOpacity ?? DEFAULT_BROW_THROUGH_CONFIG.lashOpacity,
    },
  };

  const overlayMaterial = new THREE.MeshBasicMaterial({
    name: 'Neeko_BrowThrough_Overlay_Mat',
    map: faceSlot.material.map ?? null,
    color: new THREE.Color('#ffffff'),
    transparent: true,
    depthTest: false,
    depthWrite: false,
    stencilWrite: false,
    stencilFuncMask: 0x01,
    stencilRef: 0x01,
    stencilFunc: THREE.EqualStencilFunc,
    side: THREE.FrontSide,
    toneMapped: true,
  });

  overlayMaterial.customProgramCacheKey = () => 'neekoBrowThrough:v2';
  overlayMaterial.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    const res = injectBrowThroughGlsl(shader.fragmentShader);
    shader.fragmentShader = res.fragmentShader;
    shader.uniforms.uBrowMaskMap = uniforms.uBrowMaskMap;
    shader.uniforms.uHasBrowMaskMap = uniforms.uHasBrowMaskMap;
    shader.uniforms.uBrowThroughEnabled = uniforms.uBrowThroughEnabled;
    shader.uniforms.uBrowThroughOpacity = uniforms.uBrowThroughOpacity;
    shader.uniforms.uLashThroughOpacity = uniforms.uLashThroughOpacity;
  };

  let overlayMesh: THREE.SkinnedMesh | THREE.Mesh;
  if (faceSlot.mesh instanceof THREE.SkinnedMesh) {
    const skinned = new THREE.SkinnedMesh(overlayGeom, overlayMaterial);
    skinned.bind(faceSlot.mesh.skeleton, faceSlot.mesh.bindMatrix);
    skinned.morphTargetDictionary = faceSlot.mesh.morphTargetDictionary;
    skinned.morphTargetInfluences = faceSlot.mesh.morphTargetInfluences;
    overlayMesh = skinned;
  } else {
    const plain = new THREE.Mesh(overlayGeom, overlayMaterial);
    plain.morphTargetDictionary = faceSlot.mesh.morphTargetDictionary;
    plain.morphTargetInfluences = faceSlot.mesh.morphTargetInfluences;
    overlayMesh = plain;
  }

  overlayMesh.name = 'Neeko_BrowThrough_Overlay';
  overlayMesh.frustumCulled = false;
  overlayMesh.renderOrder = 20;
  overlayMesh.visible = initialBrowActive;
  const faceParent = faceSlot.mesh.parent ?? root;
  faceParent.add(overlayMesh);

  // 2. E2-a Real-time screen/stencil bangs shadow overlay sharing Neeko_Hair_Bangs geometry
  let bangsShadowMesh: THREE.SkinnedMesh | THREE.Mesh | null = null;
  let bangsShadowGeom: THREE.BufferGeometry | null = null;
  let bangsShadowMaterial: THREE.MeshBasicMaterial | null = null;
  const shadowUniforms = {
    uBangsShadowOffsetWorld: { value: bangsShadowOffsetWorld },
    uBangsShadowAlpha: { value: bangsShadowStrength * currentShadowFade },
  };

  if (bangsSlot) {
    bangsShadowGeom = cloneSubSlotGeometry(bangsSlot.mesh.geometry, bangsSlot.materialIndex);
    bangsShadowMaterial = new THREE.MeshBasicMaterial({
      name: 'Neeko_BangsShadow_Overlay_Mat',
      color: new THREE.Color('#6b4156'),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.EqualStencilFunc,
      stencilFuncMask: 0x03,
      stencilRef: 0x02,
      stencilWriteMask: 0x02,
      stencilFail: THREE.KeepStencilOp,
      stencilZFail: THREE.KeepStencilOp,
      stencilZPass: THREE.ZeroStencilOp,
      side: THREE.DoubleSide,
      toneMapped: true,
    });

    bangsShadowMaterial.customProgramCacheKey = () => 'neekoBangsShadow:v1';
    bangsShadowMaterial.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      const res = injectBangsShadowGlsl(shader.vertexShader, shader.fragmentShader);
      shader.vertexShader = res.vertexShader;
      shader.fragmentShader = res.fragmentShader;
      shader.uniforms.uBangsShadowOffsetWorld = shadowUniforms.uBangsShadowOffsetWorld;
      shader.uniforms.uBangsShadowAlpha = shadowUniforms.uBangsShadowAlpha;
    };

    if (bangsSlot.mesh instanceof THREE.SkinnedMesh) {
      const skinnedShadow = new THREE.SkinnedMesh(bangsShadowGeom, bangsShadowMaterial);
      skinnedShadow.bind(bangsSlot.mesh.skeleton, bangsSlot.mesh.bindMatrix);
      skinnedShadow.morphTargetDictionary = bangsSlot.mesh.morphTargetDictionary;
      skinnedShadow.morphTargetInfluences = bangsSlot.mesh.morphTargetInfluences;
      bangsShadowMesh = skinnedShadow;
    } else {
      const plainShadow = new THREE.Mesh(bangsShadowGeom, bangsShadowMaterial);
      plainShadow.morphTargetDictionary = bangsSlot.mesh.morphTargetDictionary;
      plainShadow.morphTargetInfluences = bangsSlot.mesh.morphTargetInfluences;
      bangsShadowMesh = plainShadow;
    }

    bangsShadowMesh.name = 'Neeko_BangsShadow_Overlay';
    bangsShadowMesh.frustumCulled = false;
    bangsShadowMesh.renderOrder = 18;
    bangsShadowMesh.visible = initialShadowActive;
    const bangsParent = bangsSlot.mesh.parent ?? root;
    bangsParent.add(bangsShadowMesh);
  }

  return {
    overlayMesh,
    overlayMaterial,
    bangsShadowMesh,
    bangsShadowMaterial,
    bangsMaterials,
    sync(nextConfig: Partial<BrowThroughConfig>, nextMask?: THREE.Texture | null): void {
      if (nextMask !== undefined) {
        uniforms.uBrowMaskMap.value = nextMask;
        uniforms.uHasBrowMaskMap.value = nextMask ? 1 : 0;
      }
      if (nextConfig.enabled !== undefined) {
        browEnabled = nextConfig.enabled;
        uniforms.uBrowThroughEnabled.value = nextConfig.enabled ? 1 : 0;
      }
      if (nextConfig.browOpacity !== undefined) {
        uniforms.uBrowThroughOpacity.value = nextConfig.browOpacity;
      }
      if (nextConfig.lashOpacity !== undefined) {
        uniforms.uLashThroughOpacity.value = nextConfig.lashOpacity;
      }
      if (nextConfig.realtimeBangsShadow !== undefined) {
        realtimeShadowEnabled = nextConfig.realtimeBangsShadow;
      }
      if (nextConfig.bangsShadowStrength !== undefined) {
        bangsShadowStrength = nextConfig.bangsShadowStrength;
        shadowUniforms.uBangsShadowAlpha.value =
          realtimeShadowEnabled ? bangsShadowStrength * currentShadowFade : 0;
      }
      const browActive =
        uniforms.uBrowThroughEnabled.value > 0.5 && uniforms.uHasBrowMaskMap.value > 0.5;
      const shadowActive = browEnabled && realtimeShadowEnabled && bangsShadowMesh !== null;
      overlayMesh.visible = browActive;
      if (bangsShadowMesh) {
        bangsShadowMesh.visible = shadowActive;
      }
      shadowUniforms.uBangsShadowAlpha.value = shadowActive
        ? bangsShadowStrength * currentShadowFade
        : 0;
      applyStencils(browActive, shadowActive);
    },
    syncLightDirection(lightDirWorld: THREE.Vector3, headObject?: THREE.Object3D | null): void {
      const target = headObject ?? faceSlot.mesh;
      target.getWorldQuaternion(scratchBangsQuat);
      scratchHeadFwd.set(0, 0, 1).applyQuaternion(scratchBangsQuat).normalize();
      scratchHeadRight.set(1, 0, 0).applyQuaternion(scratchBangsQuat).normalize();
      scratchHeadUp.set(0, 1, 0).applyQuaternion(scratchBangsQuat).normalize();

      scratchLightDir.copy(lightDirWorld).normalize();
      const lightRight = scratchLightDir.dot(scratchHeadRight);
      const lightUp = scratchLightDir.dot(scratchHeadUp);
      const lightFwd = scratchLightDir.dot(scratchHeadFwd);

      currentShadowFade = Math.max(0, Math.min(1, (lightFwd + 0.15) / 0.45));
      shadowUniforms.uBangsShadowAlpha.value =
        browEnabled && realtimeShadowEnabled ? bangsShadowStrength * currentShadowFade : 0;

      const shiftRight = Math.max(-0.85, Math.min(0.85, lightRight)) * -0.011;
      const shiftUp = -(0.0085 + Math.max(-0.2, Math.min(0.85, lightUp)) * 0.0075);
      const shiftFwd = -0.006;

      bangsShadowOffsetWorld
        .set(0, 0, 0)
        .addScaledVector(scratchHeadRight, shiftRight)
        .addScaledVector(scratchHeadUp, shiftUp)
        .addScaledVector(scratchHeadFwd, shiftFwd);
    },
    dispose(): void {
      applyStencils(false, false);
      overlayMesh.parent?.remove(overlayMesh);
      overlayGeom.dispose();
      overlayMaterial.dispose();
      if (bangsShadowMesh) {
        bangsShadowMesh.parent?.remove(bangsShadowMesh);
      }
      bangsShadowGeom?.dispose();
      bangsShadowMaterial?.dispose();
    },
  };
}
