import * as THREE from 'three';

export interface LabTextureSidecars {
  readonly faceSdfTexture?: THREE.Texture | null;
  readonly faceShadowMaskTexture?: THREE.Texture | null;
  readonly faceBrowMaskTexture?: THREE.Texture | null;
  readonly hairSpecMaskTexture?: THREE.Texture | null;
  readonly hairShiftMapTexture?: THREE.Texture | null;
  readonly upperIlmTexture?: THREE.Texture | null;
  readonly lowerIlmTexture?: THREE.Texture | null;
}

export interface LabTextureRow {
  readonly id: string;
  readonly name: string;
  /** Unique material texture slots that reference this texture (e.g. `map`, `normalMap`). */
  readonly slots: readonly string[];
  /** How many distinct materials use this texture. */
  readonly materialCount: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly colorSpace: 'sRGB' | 'Linear' | 'Other';
  readonly flipY: boolean;
  readonly source: 'embedded' | 'sidecar';
  readonly thumbnailDataUrl: string | null;
}

const MATERIAL_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'emissiveMap',
  'shadeMultiplyTexture',
  'matcapTexture',
  'rimMultiplyTexture',
  'shadingShiftTexture',
  'outlineWidthMultiplyTexture',
  'uvAnimationMaskTexture',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'alphaMap',
] as const;

function textureColorSpaceLabel(tex: THREE.Texture): 'sRGB' | 'Linear' | 'Other' {
  if (tex.colorSpace === THREE.SRGBColorSpace) return 'sRGB';
  if (tex.colorSpace === THREE.NoColorSpace || tex.colorSpace === '') return 'Linear';
  return 'Other';
}

function isDrawableImage(image: unknown): image is CanvasImageSource & {
  width?: number;
  height?: number;
  naturalWidth?: number;
  naturalHeight?: number;
} {
  if (!image || typeof image !== 'object') return false;
  if (Array.isArray(image)) return false; // CompressedTexture mip arrays are not canvas-drawable
  const candidate = image as { width?: unknown; height?: unknown; data?: unknown };
  if (candidate.data !== undefined) return false; // DataTexture
  return (
    typeof (image as { width?: unknown }).width === 'number' ||
    typeof (image as { naturalWidth?: unknown }).naturalWidth === 'number'
  );
}

function textureDimensions(tex: THREE.Texture): { width: number | null; height: number | null } {
  const image = tex.image as
    | { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number }
    | null
    | undefined;
  if (!image || Array.isArray(image) || (image as { data?: unknown }).data !== undefined) {
    return { width: null, height: null };
  }
  const width = image.naturalWidth ?? image.width ?? null;
  const height = image.naturalHeight ?? image.height ?? null;
  return {
    width: typeof width === 'number' && width > 0 ? width : null,
    height: typeof height === 'number' && height > 0 ? height : null,
  };
}

/** Draws a small upright preview of a runtime texture (browser only; null in Node / compressed). */
function makeThumbnailDataUrl(tex: THREE.Texture, size: number): string | null {
  if (typeof document === 'undefined') return null;
  const image = tex.image;
  if (!isDrawableImage(image)) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.clearRect(0, 0, size, size);
    if (!tex.flipY) {
      ctx.translate(0, size);
      ctx.scale(1, -1);
    }
    ctx.drawImage(image, 0, 0, size, size);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function buildRow(
  tex: THREE.Texture,
  slots: string[],
  materialCount: number,
  source: 'embedded' | 'sidecar',
  thumbnailSize: number,
): LabTextureRow {
  const dims = textureDimensions(tex);
  const sidecarFallbackName = slots.includes('sidecar:faceSdf')
    ? 'neeko_face_sdf'
    : slots.includes('sidecar:faceShadowMask')
      ? 'neeko_g4_face_shadow_mask'
      : slots.includes('sidecar:faceBrowMask')
        ? 'neeko_face_brow_mask'
        : slots.includes('sidecar:hairSpecMask')
          ? 'neeko_hair_spec_mask'
          : slots.includes('sidecar:hairShiftMap')
            ? 'neeko_hair_shift_map'
            : slots.includes('sidecar:upperIlm')
              ? 'neeko_upper_ilm'
              : slots.includes('sidecar:lowerIlm')
                ? 'neeko_lower_ilm'
                : '';
  return {
    id: tex.uuid,
    name: tex.name || sidecarFallbackName || '(unnamed texture)',
    slots,
    materialCount,
    width: dims.width,
    height: dims.height,
    colorSpace: textureColorSpaceLabel(tex),
    flipY: tex.flipY,
    source,
    thumbnailDataUrl: makeThumbnailDataUrl(tex, thumbnailSize),
  };
}

/**
 * Collects unique runtime textures referenced by VRM materials (deduped by
 * Texture identity) plus the sidecar masks attached by the loader. Pure read-only
 * traversal; safe to call right after model load.
 */
export function collectLabTextureRows(
  root: THREE.Object3D,
  sidecars: LabTextureSidecars = {},
  thumbnailSize = 40,
): LabTextureRow[] {
  const map = new Map<
    THREE.Texture,
    { slots: Set<string>; materials: Set<string>; source: 'embedded' | 'sidecar' }
  >();

  const register = (
    tex: THREE.Texture,
    slot: string,
    materialName: string,
    source: 'embedded' | 'sidecar',
  ): void => {
    let entry = map.get(tex);
    if (!entry) {
      entry = { slots: new Set<string>(), materials: new Set<string>(), source };
      map.set(tex, entry);
    }
    entry.slots.add(slot);
    entry.materials.add(materialName);
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      const record = mat as unknown as Record<string, unknown>;
      const materialName = mat.name || '(unnamed)';
      for (const slot of MATERIAL_TEXTURE_SLOTS) {
        const tex = record[slot];
        if (tex instanceof THREE.Texture) register(tex, slot, materialName, 'embedded');
      }
    }
  });

  const sidecarEntries: Array<[THREE.Texture | null | undefined, string]> = [
    [sidecars.faceSdfTexture, 'sidecar:faceSdf'],
    [sidecars.faceShadowMaskTexture, 'sidecar:faceShadowMask'],
    [sidecars.faceBrowMaskTexture, 'sidecar:faceBrowMask'],
    [sidecars.hairSpecMaskTexture, 'sidecar:hairSpecMask'],
    [sidecars.hairShiftMapTexture, 'sidecar:hairShiftMap'],
    [sidecars.upperIlmTexture, 'sidecar:upperIlm'],
    [sidecars.lowerIlmTexture, 'sidecar:lowerIlm'],
  ];
  for (const [tex, slot] of sidecarEntries) {
    if (tex instanceof THREE.Texture) register(tex, slot, slot, 'sidecar');
  }

  const rows: LabTextureRow[] = [];
  for (const [tex, entry] of map) {
    rows.push(
      buildRow(
        tex,
        [...entry.slots].sort(),
        entry.materials.size,
        entry.source,
        thumbnailSize,
      ),
    );
  }
  rows.sort((a, b) => {
    if (a.source !== b.source) return a.source === 'embedded' ? -1 : 1;
    const areaDiff = (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0);
    if (areaDiff !== 0) return areaDiff;
    return a.name.localeCompare(b.name);
  });
  return rows;
}
