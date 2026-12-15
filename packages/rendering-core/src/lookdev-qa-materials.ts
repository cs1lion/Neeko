import * as THREE from 'three';
import type { LookDevViewMode } from './lookdev-qa.js';

export interface AvatarQaMaterialCache {
  originals: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
  faceOriginalReceiveShadow: Map<THREE.Mesh, boolean>;
  overlayOriginalVisible: Map<THREE.Mesh, boolean>;
  silhouetteMat: THREE.MeshBasicMaterial;
  unlitByOriginal: Map<THREE.Material, THREE.MeshBasicMaterial>;
}

function getMeshMaterials(mat: THREE.Material | THREE.Material[]): THREE.Material[] {
  return Array.isArray(mat) ? mat : [mat];
}

function createUnlitClone(src: THREE.Material): THREE.MeshBasicMaterial {
  const maybeMap = (src as unknown as { map?: THREE.Texture | null }).map ?? null;
  const maybeAlphaMap = (src as unknown as { alphaMap?: THREE.Texture | null }).alphaMap ?? null;
  const maybeColor = (src as unknown as { color?: THREE.Color }).color;
  const maybeOpacity = typeof src.opacity === 'number' ? src.opacity : 1;
  const alphaTest = typeof src.alphaTest === 'number' ? src.alphaTest : 0;
  return new THREE.MeshBasicMaterial({
    color: maybeColor ? maybeColor.clone() : new THREE.Color(0xffffff),
    map: maybeMap,
    alphaMap: maybeAlphaMap,
    transparent: src.transparent,
    opacity: maybeOpacity,
    alphaTest,
    side: src.side,
    depthWrite: src.depthWrite,
    toneMapped: false,
  });
}

export function createAvatarQaMaterialCache(root: THREE.Object3D): AvatarQaMaterialCache {
  const originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const faceOriginalReceiveShadow = new Map<THREE.Mesh, boolean>();
  const overlayOriginalVisible = new Map<THREE.Mesh, boolean>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name === 'Neeko_BrowThrough_Overlay' || mesh.name === 'Neeko_BangsShadow_Overlay') {
      overlayOriginalVisible.set(mesh, mesh.visible);
      return;
    }
    originals.set(mesh, mesh.material);
    if (/^(Face|Head|head_)/.test(mesh.name)) {
      faceOriginalReceiveShadow.set(mesh, mesh.receiveShadow);
    }
  });

  const silhouetteMat = new THREE.MeshBasicMaterial({
    color: 0x050409,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  return {
    originals,
    faceOriginalReceiveShadow,
    overlayOriginalVisible,
    silhouetteMat,
    unlitByOriginal: new Map(),
  };
}

export function applyFaceReceiveShadow(
  cache: AvatarQaMaterialCache | null | undefined,
  faceReceiveShadow: boolean,
): void {
  if (!cache) return;
  for (const [mesh] of cache.faceOriginalReceiveShadow) {
    mesh.receiveShadow = faceReceiveShadow;
  }
}

export function applyAvatarQaMaterialMode(
  cache: AvatarQaMaterialCache | null | undefined,
  viewMode: LookDevViewMode,
): void {
  if (!cache) return;

  for (const [overlayMesh, origVis] of cache.overlayOriginalVisible) {
    overlayMesh.visible = viewMode === 'normal' ? origVis : false;
  }

  for (const [mesh, origMat] of cache.originals) {
    if (viewMode === 'normal') {
      if (mesh.material !== origMat) {
        mesh.material = origMat;
      }
      continue;
    }

    if (viewMode === 'silhouette') {
      if (Array.isArray(origMat)) {
        mesh.material = origMat.map((mat) =>
          mat.transparent ? getOrCreateSilhouetteVariant(cache, mat) : cache.silhouetteMat,
        );
      } else {
        mesh.material = origMat.transparent
          ? getOrCreateSilhouetteVariant(cache, origMat)
          : cache.silhouetteMat;
      }
      continue;
    }

    // unlit mode: inspect base albedo / linework without directional shadow pollution
    if (Array.isArray(origMat)) {
      mesh.material = origMat.map((mat) => getOrCreateUnlit(cache, mat));
    } else {
      mesh.material = getOrCreateUnlit(cache, origMat);
    }
  }
}

function getOrCreateUnlit(
  cache: AvatarQaMaterialCache,
  src: THREE.Material,
): THREE.MeshBasicMaterial {
  let cached = cache.unlitByOriginal.get(src);
  if (!cached) {
    cached = createUnlitClone(src);
    cache.unlitByOriginal.set(src, cached);
  }
  return cached;
}

const silhouetteVariantKey = new WeakMap<THREE.Material, THREE.MeshBasicMaterial>();

function getOrCreateSilhouetteVariant(
  cache: AvatarQaMaterialCache,
  src: THREE.Material,
): THREE.MeshBasicMaterial {
  const existing = silhouetteVariantKey.get(src);
  if (existing) return existing;
  const maybeMap = (src as unknown as { map?: THREE.Texture | null }).map ?? null;
  const mat = new THREE.MeshBasicMaterial({
    color: 0x050409,
    alphaMap: maybeMap,
    transparent: src.transparent,
    alphaTest: typeof src.alphaTest === 'number' && src.alphaTest > 0 ? src.alphaTest : 0.25,
    side: THREE.DoubleSide,
    depthWrite: !src.transparent,
    toneMapped: false,
  });
  silhouetteVariantKey.set(src, mat);
  cache.unlitByOriginal.set(mat, mat);
  return mat;
}

export function disposeAvatarQaMaterialCache(cache: AvatarQaMaterialCache | null | undefined): void {
  if (!cache) return;
  applyAvatarQaMaterialMode(cache, 'normal');
  cache.silhouetteMat.dispose();
  for (const mat of cache.unlitByOriginal.values()) {
    mat.dispose();
  }
  cache.unlitByOriginal.clear();
  cache.originals.clear();
  cache.faceOriginalReceiveShadow.clear();
  cache.overlayOriginalVisible.clear();
  void getMeshMaterials;
}
