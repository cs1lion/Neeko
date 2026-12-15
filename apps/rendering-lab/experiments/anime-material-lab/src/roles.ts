import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';

export const ROLE_IDS = [
  'hair',
  'metal',
  'crystal',
  'ribbon',
  'cloth',
  'jacket',
  'skin',
  'face',
  'other',
] as const;
export type Role = (typeof ROLE_IDS)[number];

export const ISOLATION_ROLES = ['hair', 'metal', 'crystal', 'ribbon', 'cloth', 'jacket', 'skin', 'face'] as const;

export const ROLE_SHADER_ID: Readonly<Record<Role, number>> = {
  hair: 0,
  metal: 1,
  crystal: 2,
  ribbon: 3,
  cloth: 4,
  jacket: 5,
  skin: 6,
  face: 7,
  other: 8,
};

export interface RoleMaskColor {
  readonly hex: string;
  readonly rgb: readonly [number, number, number];
}

/** Flat unlit role-ID pass colors (RGB 0..255). Black background comes from clear color. */
export const ROLE_ID_COLORS: Readonly<Record<Role, RoleMaskColor>> = {
  hair: { hex: '#ff0000', rgb: [255, 0, 0] },
  metal: { hex: '#00ff00', rgb: [0, 255, 0] },
  crystal: { hex: '#0000ff', rgb: [0, 0, 255] },
  ribbon: { hex: '#ffff00', rgb: [255, 255, 0] },
  cloth: { hex: '#ff00ff', rgb: [255, 0, 255] },
  jacket: { hex: '#00ffff', rgb: [0, 255, 255] },
  skin: { hex: '#ff8000', rgb: [255, 128, 0] },
  face: { hex: '#80ff00', rgb: [128, 255, 0] },
  other: { hex: '#808080', rgb: [128, 128, 128] },
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLE_IDS as readonly string[]).includes(value);
}

function stripOutlineSuffix(name: string): string {
  return name
    .replace(/\s*\[ribbon\]\s*$/i, '')
    .replace(/\s*\(outline\)\s*$/i, '')
    .replace(/_outline$/i, '')
    .trim();
}

function objectChainHas(obj: THREE.Object3D | null | undefined, pattern: RegExp): boolean {
  let cur: THREE.Object3D | null | undefined = obj;
  let depth = 0;
  while (cur && depth < 4) {
    if (pattern.test(cur.name)) return true;
    cur = cur.parent;
    depth += 1;
  }
  return false;
}

export function isRibbonMesh(mesh: THREE.Object3D): boolean {
  if (objectChainHas(mesh, /hair/i)) return false;
  return objectChainHas(mesh, /Spring_04_ribbons/i) || objectChainHas(mesh, /ribbon/i);
}

/**
 * Resolves a render role for a material slot. `userData.animeRole` (used for
 * the cloned ribbon materials) always wins, followed by material name rules and
 * finally mesh name heuristics.
 */
export function resolveMaterialRole(
  material: THREE.Material | null | undefined,
  mesh?: THREE.Object3D | null,
): Role {
  if (material) {
    const tagged = material.userData?.animeRole;
    if (isRole(tagged)) return tagged;
  }
  if (mesh?.userData?.animeRole === 'ribbon' || (mesh && isRibbonMesh(mesh) && !material?.name)) {
    return 'ribbon';
  }
  const rawName = material?.name ?? '';
  const name = stripOutlineSuffix(rawName).toLowerCase();
  if (name.includes('crystal')) return 'crystal';
  if (name.includes('metal')) return 'metal';
  if (name.includes('hair')) return 'hair';
  if (name.includes('jacket')) return 'jacket';
  if (name.includes('cloth') || name.includes('catears') || name.includes('cat_ears')) return 'cloth';
  if (name.includes('face')) return 'face';
  if (name.includes('skin') || name.includes('body')) return 'skin';
  if (mesh?.userData?.animeRole === 'ribbon' || (mesh && isRibbonMesh(mesh))) return 'ribbon';
  return 'other';
}

export function isOutlineMaterial(material: THREE.Material | null | undefined): boolean {
  return Boolean(
    material &&
      (material as { isOutline?: unknown }).isOutline === true,
  );
}

export function isMToon(material: THREE.Material | null | undefined): material is MToonMaterial {
  return Boolean(
    material &&
      (material as { isMToonMaterial?: unknown }).isMToonMaterial === true,
  );
}

export interface RibbonCloneSummary {
  readonly meshNames: readonly string[];
  readonly clonedMaterialNames: readonly string[];
  readonly originalMaterialNames: readonly string[];
  readonly slotCount: number;
}

/**
 * Clones the material slot arrays of ribbon meshes (Spring_04_ribbons) so the
 * ribbon primitives can diverge from other cloth. Run inside
 * `onBeforeMeasurePose` so the clones participate in the production
 * DesktopCel / FaceSDF patching pass that follows.
 *
 * Material array length and primitive groups are preserved exactly => zero
 * additional draw calls. Original cloth materials remain untouched for the
 * skirt / tail / other dark cloth meshes.
 */
export function cloneRibbonMaterials(root: THREE.Object3D): RibbonCloneSummary {
  const meshNames: string[] = [];
  const clonedMaterialNames: string[] = [];
  const originalMaterialNames: string[] = [];
  let slotCount = 0;

  const tagClone = (source: THREE.Material): THREE.Material => {
    const clone = source.clone();
    clone.userData = { ...(clone.userData ?? {}), animeRole: 'ribbon' };
    // Keep the public name (so production DesktopCel still resolves Cloth),
    // while marking the clone clearly for diagnostics.
    clone.name = source.name ? `${source.name} [Ribbon]` : 'Ribbon [Ribbon]';
    return clone;
  };

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (!isRibbonMesh(obj)) return;
    if (obj.userData?.animeLabRibbonCloned === true) return;

    const orig = obj.material;
    meshNames.push(obj.name || '(unnamed ribbon mesh)');

    if (Array.isArray(orig)) {
      obj.material = orig.map((mat) => {
        originalMaterialNames.push(mat.name || '(unnamed)');
        const clone = tagClone(mat);
        clonedMaterialNames.push(clone.name);
        slotCount += 1;
        return clone;
      });
    } else if (orig) {
      originalMaterialNames.push(orig.name || '(unnamed)');
      const clone = tagClone(orig);
      clonedMaterialNames.push(clone.name);
      slotCount += 1;
      obj.material = clone;
    }

    obj.userData = { ...(obj.userData ?? {}), animeLabRibbonCloned: true, animeRole: 'ribbon' };
  });

  return { meshNames, clonedMaterialNames, originalMaterialNames, slotCount };
}

export interface MeshPrimitiveDiagnostic {
  readonly index: number;
  readonly materialIndex: number;
  readonly role: Role;
  readonly materialName: string;
  readonly isOutline: boolean;
  readonly triangles: number;
}

export interface MeshDiagnostic {
  readonly name: string;
  readonly type: string;
  readonly role: Role;
  readonly isSkinned: boolean;
  readonly vertices: number;
  readonly triangles: number;
  readonly primitives: readonly MeshPrimitiveDiagnostic[];
}

export interface RoleCountSummary {
  readonly meshes: number;
  readonly primitives: number;
  readonly triangles: number;
}

export interface SceneRoleDiagnostics {
  readonly meshes: readonly MeshDiagnostic[];
  readonly uniqueMaterialNames: readonly string[];
  readonly meshCount: number;
  readonly primitiveCount: number;
  readonly triangleCount: number;
  readonly materialSlotCount: number;
  readonly outlineSlotCount: number;
  readonly byRole: Readonly<Record<Role, RoleCountSummary>>;
}

function countGeometryTriangles(geometry: THREE.BufferGeometry, start = 0, count?: number): number {
  const index = geometry.getIndex();
  const total = index ? index.count : (geometry.getAttribute('position')?.count ?? 0);
  const slice = count === undefined ? total : Math.min(total, count);
  return Math.floor(Math.max(0, slice - start) / 3);
}

function buildRangeDescriptor(
  geometry: THREE.BufferGeometry,
  materials: THREE.Material[],
): Array<{ materialIndex: number; start: number; count: number }> {
  const groups = geometry.groups;
  if (groups.length > 0) {
    return groups.map((g) => ({
      materialIndex: g.materialIndex ?? 0,
      start: g.start,
      count: g.count,
    }));
  }
  const index = geometry.getIndex();
  const total = index ? index.count : (geometry.getAttribute('position')?.count ?? 0);
  const multi = materials.length > 1 && total > 0;
  if (multi) {
    const per = Math.ceil(total / materials.length);
    return materials.map((_, i) => ({
      materialIndex: i,
      start: i * per,
      count: Math.max(0, Math.min(per, total - i * per)),
    }));
  }
  return [{ materialIndex: 0, start: 0, count: total }];
}

/**
 * Collects mesh/material/role diagnostics without fabricating primitive counts:
 * when geometry.groups are present each group is one primitive slot; otherwise
 * the mesh is treated as one primitive (one draw slot per non-empty material).
 */
export function collectSceneRoleDiagnostics(root: THREE.Object3D): SceneRoleDiagnostics {
  const meshes: MeshDiagnostic[] = [];
  const uniqueMaterialNames = new Set<string>();
  const byRole: Record<Role, { meshes: Set<string>; primitives: number; triangles: number }> = {
    hair: { meshes: new Set(), primitives: 0, triangles: 0 },
    metal: { meshes: new Set(), primitives: 0, triangles: 0 },
    crystal: { meshes: new Set(), primitives: 0, triangles: 0 },
    ribbon: { meshes: new Set(), primitives: 0, triangles: 0 },
    cloth: { meshes: new Set(), primitives: 0, triangles: 0 },
    jacket: { meshes: new Set(), primitives: 0, triangles: 0 },
    skin: { meshes: new Set(), primitives: 0, triangles: 0 },
    face: { meshes: new Set(), primitives: 0, triangles: 0 },
    other: { meshes: new Set(), primitives: 0, triangles: 0 },
  };
  let triangleCount = 0;
  let primitiveCount = 0;
  let materialSlotCount = 0;
  let outlineSlotCount = 0;

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geometry = obj.geometry as THREE.BufferGeometry;
    const materials = (Array.isArray(obj.material) ? obj.material : [obj.material]).filter(
      (m): m is THREE.Material => Boolean(m),
    );
    const descriptors = buildRangeDescriptor(geometry, materials);
    const primitives: MeshPrimitiveDiagnostic[] = [];
    let meshTriangles = 0;
    let meshPrimitiveCount = 0;

    for (let i = 0; i < descriptors.length; i++) {
      const desc = descriptors[i]!;
      const mat = materials[desc.materialIndex] ?? materials[0];
      const role = resolveMaterialRole(mat, obj);
      const outline = isOutlineMaterial(mat);
      const tris = countGeometryTriangles(geometry, desc.start, desc.count);
      if (mat?.name) uniqueMaterialNames.add(mat.name);
      materialSlotCount += 1;
      if (outline) {
        outlineSlotCount += 1;
      } else {
        meshTriangles += tris;
        meshPrimitiveCount += 1;
        byRole[role].primitives += 1;
        byRole[role].triangles += tris;
      }
      primitives.push({
        index: i,
        materialIndex: desc.materialIndex,
        role,
        materialName: mat?.name ?? '(none)',
        isOutline: outline,
        triangles: outline ? 0 : tris,
      });
    }

    // Report the dominant surface role at mesh level and credit the mesh to
    // every surface role it contributes to.
    const counts = new Map<Role, number>();
    for (const p of primitives) {
      if (p.isOutline) continue;
      counts.set(p.role, (counts.get(p.role) ?? 0) + p.triangles);
    }
    let meshRole: Role = 'other';
    let best = -1;
    for (const [role, tris] of counts) {
      if (tris > best) {
        best = tris;
        meshRole = role;
      }
    }
    if (counts.size === 0) {
      const firstRole = primitives.find((p) => p.role)?.role;
      if (firstRole) meshRole = firstRole;
    }
    for (const role of counts.keys()) byRole[role].meshes.add(obj.uuid);

    triangleCount += meshTriangles;
    primitiveCount += meshPrimitiveCount;
    meshes.push({
      name: obj.name || '(unnamed mesh)',
      type: obj instanceof THREE.SkinnedMesh ? 'SkinnedMesh' : 'Mesh',
      role: meshRole,
      isSkinned: obj instanceof THREE.SkinnedMesh,
      vertices: geometry.getAttribute('position')?.count ?? 0,
      triangles: meshTriangles,
      primitives,
    });
  });

  const roleSummary = {} as Record<Role, RoleCountSummary>;
  for (const role of ROLE_IDS) {
    const entry = byRole[role];
    roleSummary[role] = {
      meshes: entry.meshes.size,
      primitives: entry.primitives,
      triangles: entry.triangles,
    };
  }

  return {
    meshes,
    uniqueMaterialNames: [...uniqueMaterialNames].sort(),
    meshCount: meshes.length,
    primitiveCount,
    triangleCount,
    materialSlotCount,
    outlineSlotCount,
    byRole: roleSummary,
  };
}
