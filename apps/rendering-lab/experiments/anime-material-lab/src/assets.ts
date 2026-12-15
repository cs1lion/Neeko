import * as THREE from 'three';

export const HAIR_FLOW_MAP_URL = '/anime-assets/hair_flow_map.png';
export const HAIR_STRAND_MASK_URL = '/anime-assets/hair_strand_mask.png';

export interface OptionalMapStatus {
  readonly url: string;
  readonly loaded: boolean;
  readonly width: number;
  readonly height: number;
  readonly reason: string | null;
}

export interface LabHairAssetState {
  readonly flowMap: THREE.Texture | null;
  readonly strandMask: THREE.Texture | null;
  readonly flowMapStatus: OptionalMapStatus;
  readonly strandMaskStatus: OptionalMapStatus;
}

async function loadOptionalNoColorTexture(url: string): Promise<{
  texture: THREE.Texture | null;
  status: OptionalMapStatus;
}> {
  try {
    if (new URLSearchParams(window.location.search).get('hairAssets') === 'off') {
      return {
        texture: null,
        status: { url, loaded: false, width: 0, height: 0, reason: 'disabled by ?hairAssets=off' },
      };
    }
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      return {
        texture: null,
        status: { url, loaded: false, width: 0, height: 0, reason: `HTTP ${res.status}` },
      };
    }
    if (res.status === 204) {
      return {
        texture: null,
        status: { url, loaded: false, width: 0, height: 0, reason: 'missing (HTTP 204)' },
      };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) {
      return {
        texture: null,
        status: {
          url,
          loaded: false,
          width: 0,
          height: 0,
          reason: `unexpected content-type: ${contentType || '(none)'}`,
        },
      };
    }
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
    const texture = new THREE.Texture(bitmap);
    texture.name = url.split('/').pop() ?? 'anime-asset';
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return {
      texture,
      status: {
        url,
        loaded: true,
        width: bitmap.width,
        height: bitmap.height,
        reason: null,
      },
    };
  } catch (err) {
    return {
      texture: null,
      status: {
        url,
        loaded: false,
        width: 0,
        height: 0,
        reason: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

/**
 * Loads optional hair sidecar maps from `/anime-assets/*`. Missing maps are a
 * normal, graceful state: flow modes fall back to the head-up tangent and the
 * strand mask falls back to a smooth procedural pattern.
 */
export async function loadLabHairAssets(): Promise<LabHairAssetState> {
  const [flow, mask] = await Promise.all([
    loadOptionalNoColorTexture(HAIR_FLOW_MAP_URL),
    loadOptionalNoColorTexture(HAIR_STRAND_MASK_URL),
  ]);
  return {
    flowMap: flow.texture,
    strandMask: mask.texture,
    flowMapStatus: flow.status,
    strandMaskStatus: mask.status,
  };
}
