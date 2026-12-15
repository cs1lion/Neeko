import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export interface BrowThroughConfig {
  readonly enabled: boolean;
  readonly browOpacity: number;
  readonly lashOpacity: number;
}

export const DEFAULT_BROW_THROUGH_CONFIG: BrowThroughConfig = {
  enabled: true,
  browOpacity: 0.48,
  lashOpacity: 0.34,
};

export interface BrowThroughHandle {
  readonly overlayMesh: THREE.SkinnedMesh | THREE.Mesh;
  readonly overlayMaterial: THREE.MeshBasicMaterial;
  readonly bangsMaterials: readonly MToonMaterial[];
  sync(config: Partial<BrowThroughConfig>, maskTexture?: THREE.Texture | null): void;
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

/**
 * Sets up Stencil-gated eyebrow & upper-eyelash transparency through `Neeko_Hair_Bangs`
 * without splitting head geometry or disturbing the 37 facial Morph Targets.
 * Shares GPU vertex/morph buffers and `skeleton`/`morphTargetInfluences` references.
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

  const resolved: BrowThroughConfig = {
    ...DEFAULT_BROW_THROUGH_CONFIG,
    ...config,
  };

  const applyBangsStencil = (active: boolean): void => {
    for (let i = 0; i < bangsMaterials.length; i++) {
      const mat = bangsMaterials[i]!;
      mat.stencilWrite = active;
      mat.stencilRef = 1;
      mat.stencilFunc = THREE.AlwaysStencilFunc;
      mat.stencilFail = THREE.KeepStencilOp;
      mat.stencilZFail = THREE.KeepStencilOp;
      mat.stencilZPass = active ? THREE.ReplaceStencilOp : THREE.KeepStencilOp;
      mat.needsUpdate = true;
    }
  };
  applyBangsStencil(resolved.enabled && browMaskTexture !== null);

  const srcGeom = faceSlot.mesh.geometry;
  const faceGroup = srcGeom.groups.find((g) => g.materialIndex === faceSlot.materialIndex);
  const overlayGeom = new THREE.BufferGeometry();
  for (const attrName of Object.keys(srcGeom.attributes)) {
    const attr = srcGeom.getAttribute(attrName);
    if (attr) overlayGeom.setAttribute(attrName, attr);
  }
  if (srcGeom.index) {
    overlayGeom.setIndex(srcGeom.index);
  }
  overlayGeom.morphAttributes = srcGeom.morphAttributes;
  overlayGeom.morphTargetsRelative = srcGeom.morphTargetsRelative;
  if (faceGroup) {
    overlayGeom.addGroup(faceGroup.start, faceGroup.count, 0);
  } else if (srcGeom.index) {
    overlayGeom.addGroup(0, srcGeom.index.count, 0);
  }

  const uniforms = {
    uBrowMaskMap: { value: browMaskTexture },
    uHasBrowMaskMap: { value: browMaskTexture ? 1 : 0 },
    uBrowThroughEnabled: { value: resolved.enabled ? 1 : 0 },
    uBrowThroughOpacity: { value: resolved.browOpacity },
    uLashThroughOpacity: { value: resolved.lashOpacity },
  };

  const overlayMaterial = new THREE.MeshBasicMaterial({
    name: 'Neeko_BrowThrough_Overlay_Mat',
    map: faceSlot.material.map ?? null,
    color: new THREE.Color('#ffffff'),
    transparent: true,
    depthTest: false,
    depthWrite: false,
    stencilWrite: false,
    stencilRef: 1,
    stencilFunc: THREE.EqualStencilFunc,
    side: THREE.FrontSide,
    toneMapped: true,
  });

  overlayMaterial.customProgramCacheKey = () => 'neekoBrowThrough:v1';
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
  overlayMesh.visible = resolved.enabled && browMaskTexture !== null;
  const parent = faceSlot.mesh.parent ?? root;
  parent.add(overlayMesh);

  return {
    overlayMesh,
    overlayMaterial,
    bangsMaterials,
    sync(nextConfig: Partial<BrowThroughConfig>, nextMask?: THREE.Texture | null): void {
      if (nextMask !== undefined) {
        uniforms.uBrowMaskMap.value = nextMask;
        uniforms.uHasBrowMaskMap.value = nextMask ? 1 : 0;
      }
      if (nextConfig.enabled !== undefined) {
        uniforms.uBrowThroughEnabled.value = nextConfig.enabled ? 1 : 0;
      }
      if (nextConfig.browOpacity !== undefined) {
        uniforms.uBrowThroughOpacity.value = nextConfig.browOpacity;
      }
      if (nextConfig.lashOpacity !== undefined) {
        uniforms.uLashThroughOpacity.value = nextConfig.lashOpacity;
      }
      const active = uniforms.uBrowThroughEnabled.value > 0.5 && uniforms.uHasBrowMaskMap.value > 0.5;
      overlayMesh.visible = active;
      applyBangsStencil(active);
    },
    dispose(): void {
      applyBangsStencil(false);
      overlayMesh.parent?.remove(overlayMesh);
      overlayGeom.dispose();
      overlayMaterial.dispose();
    },
  };
}
