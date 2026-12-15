import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { HairPbrReferenceConfig } from './config.js';
import { isOutlineMaterial, isMToon, resolveMaterialRole } from './roles.js';

export interface HairPbrStatus {
  readonly active: boolean;
  readonly swappedSurfaceSlots: number;
  readonly hiddenOutlineSlots: number;
  readonly hairMeshNames: readonly string[];
  readonly tangentComputedMeshes: number;
  readonly geometryWithExistingTangents: number;
  readonly tangentStrategy: 'derivative-tbn' | 'vertex-tangent';
  readonly mapSourceNames: readonly string[];
  readonly roughness: number;
  readonly metalness: number;
  readonly anisotropy: number;
}

interface HairPbrMeshRecord {
  readonly mesh: THREE.Mesh;
  readonly originalMaterial: THREE.Material | THREE.Material[];
}

/**
 * Temporary MeshPhysicalMaterial reference swap for hair (`pbr_reference`).
 *
 * Only hair surface slots are swapped; hair outline slots are rendered through
 * a no-op material (colorWrite=false) so the MToon outline disappears from the
 * reference while primitive groups / draw-slot indices stay valid. Switching
 * back restores the exact original material references.
 */
export class HairPbrReference {
  private readonly root: THREE.Object3D;
  private readonly originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private readonly pbrBySource = new Map<THREE.Material, THREE.MeshPhysicalMaterial>();
  private readonly hiddenOutline: THREE.MeshBasicMaterial;
  private readonly hairMeshes: THREE.Mesh[] = [];
  private readonly hairSource: MToonMaterial | null = null;
  private readonly tangentReport = { computed: 0, existing: 0 };
  private active = false;
  private lastConfig: HairPbrReferenceConfig | null = null;
  private lastStatus: HairPbrStatus = {
    active: false,
    swappedSurfaceSlots: 0,
    hiddenOutlineSlots: 0,
    hairMeshNames: [],
    tangentComputedMeshes: 0,
    geometryWithExistingTangents: 0,
    tangentStrategy: 'derivative-tbn',
    mapSourceNames: [],
    roughness: 0.3,
    metalness: 0,
    anisotropy: 0.85,
  };
  private surfaceSlots = 0;
  private outlineSlots = 0;

  constructor(root: THREE.Object3D) {
    this.root = root;
    this.hiddenOutline = new THREE.MeshBasicMaterial({
      name: 'AnimeLab Hides MToon Hair Outline',
      color: 0xffffff,
      colorWrite: false,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.hiddenOutline.userData.animeRole = 'hair';

    const hairMToonSources: MToonMaterial[] = [];
    const seen = new Set<THREE.Mesh>();

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || seen.has(obj)) return;
      seen.add(obj);
      this.originalMaterials.set(
        obj,
        Array.isArray(obj.material) ? [...obj.material] : obj.material,
      );
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      let meshHasHair = false;
      for (const mat of mats) {
        if (!mat) continue;
        const role = resolveMaterialRole(mat, obj);
        if (role !== 'hair') continue;
        meshHasHair = true;
        if (isOutlineMaterial(mat)) {
          this.outlineSlots += 1;
          continue;
        }
        this.surfaceSlots += 1;
        if (isMToon(mat) && !hairMToonSources.includes(mat)) hairMToonSources.push(mat);
      }
      if (meshHasHair) this.hairMeshes.push(obj);
    });

    const firstSource: MToonMaterial | null = hairMToonSources[0] ?? null;
    this.hairSource = firstSource;
    this.lastStatus = {
      ...this.lastStatus,
      hairMeshNames: this.hairMeshes.map((m) => m.name || '(unnamed)'),
      swappedSurfaceSlots: this.surfaceSlots,
      hiddenOutlineSlots: this.outlineSlots,
      mapSourceNames: firstSource ? [firstSource.name || '(unnamed)'] : [],
    };
  }

  get status(): HairPbrStatus {
    return { ...this.lastStatus, active: this.active };
  }

  private ensureTangents(): void {
    // Intentionally does NOT call geometry.computeTangents(): adding a TANGENT
    // vertex attribute switches three-vrm's MToon program to USE_TANGENT for
    // the whole mesh, while MToon's custom vertex shader does not emit
    // vTangent/vBitangent, causing link failures when switching back from
    // pbr_reference. Three's MeshPhysicalMaterial anisotropy falls back to the
    // derivative-based `getTangentFrame(-vViewPosition, normal, uv)` when the
    // attribute is absent — sufficient for this reference pass, with zero
    // geometry mutation.
    for (const mesh of this.hairMeshes) {
      const geometry = mesh.geometry as THREE.BufferGeometry;
      if (geometry.getAttribute('tangent')) this.tangentReport.existing += 1;
    }
  }

  private getOrCreatePbr(source: MToonMaterial): THREE.MeshPhysicalMaterial {
    const existing = this.pbrBySource.get(source);
    if (existing) return existing;
    const mat = new THREE.MeshPhysicalMaterial({
      name: 'AnimeLab Hair PBR Reference',
      color: source.color.clone(),
      map: source.map ?? null,
      normalMap: source.normalMap ?? null,
      normalScale: source.normalScale.clone(),
      roughness: 0.3,
      metalness: 0,
      anisotropy: 0.85,
      anisotropyRotation: 0,
      envMapIntensity: 0.7,
      side: THREE.DoubleSide,
      transparent: false,
      opacity: 1,
    });
    mat.userData.animeRole = 'hair';
    this.pbrBySource.set(source, mat);
    return mat;
  }

  activate(config: HairPbrReferenceConfig): HairPbrStatus {
    if (!this.hairSource) {
      this.active = false;
      return this.status;
    }
    this.ensureTangents();

    const source = this.hairSource;
    for (const mesh of this.hairMeshes) {
      const original = this.originalMaterials.get(mesh);
      if (!original) continue;
      const origArray = Array.isArray(original) ? original : [original];
      const replaced = origArray.map((mat) => {
        const role = resolveMaterialRole(mat, mesh);
        if (role !== 'hair') return mat;
        if (isOutlineMaterial(mat)) return this.hiddenOutline;
        return isMToon(mat) ? this.getOrCreatePbr(mat ?? source) : this.getOrCreatePbr(source);
      });
      if (Array.isArray(original)) {
        mesh.material = replaced;
      } else {
        mesh.material = replaced[0] ?? original;
      }
    }

    // Apply/update PBR parameters for every cached reference material.
    for (const mat of this.pbrBySource.values()) {
      const changed =
        Math.abs(mat.roughness - config.roughness) > 1e-6 ||
        Math.abs(mat.metalness - config.metalness) > 1e-6 ||
        Math.abs(mat.anisotropy - config.anisotropy) > 1e-6 ||
        Math.abs(mat.envMapIntensity - config.envMapIntensity) > 1e-6;
      mat.roughness = config.roughness;
      mat.metalness = config.metalness;
      mat.anisotropy = config.anisotropy;
      mat.envMapIntensity = config.envMapIntensity;
      if (changed) mat.needsUpdate = true;
    }
    this.lastConfig = { ...config };
    this.active = true;
    this.lastStatus = {
      ...this.lastStatus,
      active: true,
      roughness: this.lastConfig.roughness,
      metalness: this.lastConfig.metalness,
      anisotropy: this.lastConfig.anisotropy,
      tangentComputedMeshes: this.tangentReport.computed,
      geometryWithExistingTangents: this.tangentReport.existing,
      mapSourceNames: [...this.pbrBySource.keys()].map((m) => m.name || '(unnamed)'),
    };
    return this.status;
  }

  deactivate(): void {
    if (!this.active) return;
    for (const [mesh, original] of this.originalMaterials) {
      mesh.material = Array.isArray(original) ? [...original] : original;
    }
    this.active = false;
    this.lastStatus = { ...this.lastStatus, active: false };
  }

  dispose(): void {
    this.deactivate();
    for (const mat of this.pbrBySource.values()) mat.dispose();
    this.pbrBySource.clear();
    this.hiddenOutline.dispose();
  }
}
