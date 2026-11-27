import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);

function applyTransform(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): THREE.BufferGeometry {
  _pos.set(x, y, z);
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _scale.set(1, 1, 1);
  _mat4.compose(_pos, _quat, _scale);
  geo.applyMatrix4(_mat4);
  return geo;
}

function addBox(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): void {
  const geo = new THREE.BoxGeometry(w, h, d);
  list.push(applyTransform(geo, x, y, z, rx, ry, rz));
}

function addCylinder(
  list: THREE.BufferGeometry[],
  rTop: number,
  rBot: number,
  h: number,
  segs: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): void {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs);
  list.push(applyTransform(geo, x, y, z, rx, ry, rz));
}

function addPlane(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): void {
  const geo = new THREE.PlaneGeometry(w, h);
  list.push(applyTransform(geo, x, y, z, rx, ry, rz));
}

/**
 * Adds a 5-sided open-top box (`-Y` bottom + 4 walls, omitting `+Y` top cap)
 * so `FrontSide` ceiling beams render cleanly from inside the room while
 * becoming transparent from above during 360° dollhouse orbit.
 */
function addOpenTopBox(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
): void {
  addPlane(list, w, d, x, y - h * 0.5, z, Math.PI / 2, 0, 0);
  addPlane(list, w, h, x, y, z + d * 0.5, 0, 0, 0);
  addPlane(list, w, h, x, y, z - d * 0.5, 0, Math.PI, 0);
  addPlane(list, d, h, x + w * 0.5, y, z, 0, Math.PI / 2, 0);
  addPlane(list, d, h, x - w * 0.5, y, z, 0, -Math.PI / 2, 0);
}

/**
 * Adds a 5-sided box omitting the `-Z` back face so back-wall (`z=-1.86`)
 * frames/mounts disappear cleanly when orbiting behind `-Z` in 360° Free Orbit.
 */
function addOpenBackBox(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
): void {
  addPlane(list, w, h, x, y, z + d * 0.5, 0, 0, 0); // +Z front
  addPlane(list, d, h, x + w * 0.5, y, z, 0, Math.PI / 2, 0); // +X
  addPlane(list, d, h, x - w * 0.5, y, z, 0, -Math.PI / 2, 0); // -X
  addPlane(list, w, d, x, y + h * 0.5, z, -Math.PI / 2, 0, 0); // +Y
  addPlane(list, w, d, x, y - h * 0.5, z, Math.PI / 2, 0, 0); // -Y
}

/**
 * Adds a 5-sided box omitting the `+X` outer face so right-wall (`x=2.4`)
 * door frames/panels disappear cleanly when orbiting outside `+X`.
 */
function addOpenRightBox(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
): void {
  addPlane(list, d, h, x - w * 0.5, y, z, 0, -Math.PI / 2, 0); // -X inward
  addPlane(list, w, h, x, y, z + d * 0.5, 0, 0, 0); // +Z
  addPlane(list, w, h, x, y, z - d * 0.5, 0, Math.PI, 0); // -Z
  addPlane(list, w, d, x, y + h * 0.5, z, -Math.PI / 2, 0, 0); // +Y
  addPlane(list, w, d, x, y - h * 0.5, z, Math.PI / 2, 0, 0); // -Y
}

/**
 * Adds an inward-only L-shaped corner column (2 interior faces) so corners frame
 * the room richly from inside while auto-culling cleanly from outside walls.
 */
function addInwardCornerColumn(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  inwardX: 1 | -1,
  inwardZ: 1 | -1,
): void {
  addPlane(
    list,
    w,
    h,
    x,
    y,
    z + inwardZ * d * 0.5,
    0,
    inwardZ > 0 ? 0 : Math.PI,
    0,
  );
  addPlane(
    list,
    d,
    h,
    x + inwardX * w * 0.5,
    y,
    z,
    0,
    inwardX > 0 ? Math.PI / 2 : -Math.PI / 2,
    0,
  );
}

function mergeAndDispose(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) {
    return new THREE.BufferGeometry();
  }
  merged.computeBoundingSphere();
  return merged;
}

export interface CyberLoftMergedGeometries {
  titaniumMetal: THREE.BufferGeometry;
  darkGraphite: THREE.BufferGeometry;
  inwardBaseboards: THREE.BufferGeometry;
  cyanHdrAccents: THREE.BufferGeometry;
  coralHdrAccents: THREE.BufferGeometry;
  cofferBeams: THREE.BufferGeometry;
  dynamicNeonCoves: THREE.BufferGeometry;
  sofaArmrests: THREE.BufferGeometry;
  cyberPlantLeaves: THREE.BufferGeometry;
  dispose(): void;
}

/**
 * Builds aggressively batched static geometries for the Cyber-Neon Loft so the
 * full 3D room delivers high architectural detail inside <= 42 draw calls
 * and wall-mounted elements auto-cull cleanly in 360° Free Orbit.
 */
export function buildCyberLoftGeometries(): CyberLoftMergedGeometries {
  const metal: THREE.BufferGeometry[] = [];
  const graphite: THREE.BufferGeometry[] = [];
  const baseboards: THREE.BufferGeometry[] = [];
  const cyanHdr: THREE.BufferGeometry[] = [];
  const coralHdr: THREE.BufferGeometry[] = [];
  const coffers: THREE.BufferGeometry[] = [];
  const neonCoves: THREE.BufferGeometry[] = [];
  const sofaArms: THREE.BufferGeometry[] = [];
  const plantLeaves: THREE.BufferGeometry[] = [];

  // ── 1. Inward-Only Corner Structural Columns (auto-cull outside walls) ──
  addInwardCornerColumn(metal, 0.08, 3.05, 0.08, -2.36, 1.525, -1.82, 1, 1);
  addInwardCornerColumn(metal, 0.08, 3.05, 0.08, 2.36, 1.525, -1.82, -1, 1);
  addInwardCornerColumn(metal, 0.07, 3.05, 0.07, -2.365, 1.525, 1.865, 1, -1);
  addInwardCornerColumn(metal, 0.07, 3.05, 0.07, 2.365, 1.525, 1.865, -1, -1);

  // ── 2. Inward-Facing Dollhouse Cutaway Baseboards + Floor Cyan LED Strips ──
  addPlane(baseboards, 4.8, 0.12, 0, 0.06, -1.852, 0, 0, 0);
  addPlane(cyanHdr, 4.72, 0.016, 0, 0.124, -1.85, 0, 0, 0);
  addPlane(baseboards, 4.8, 0.12, 0, 0.06, 1.892, 0, Math.PI, 0);
  addPlane(cyanHdr, 4.72, 0.016, 0, 0.124, 1.89, 0, Math.PI, 0);
  addPlane(baseboards, 3.76, 0.12, -2.392, 0.06, 0.02, 0, Math.PI / 2, 0);
  addPlane(cyanHdr, 3.68, 0.016, -2.39, 0.124, 0.02, 0, Math.PI / 2, 0);
  addPlane(baseboards, 3.76, 0.12, 2.392, 0.06, 0.02, 0, -Math.PI / 2, 0);
  addPlane(cyanHdr, 3.68, 0.016, 2.39, 0.124, 0.02, 0, -Math.PI / 2, 0);

  // ── 3. Coffered Ceiling Open-Top Beams & Dual HDR Neon Coves (y=2.99) ──
  addOpenTopBox(coffers, 4.8, 0.1, 0.14, 0, 3.0, -1.78);
  addOpenTopBox(coffers, 4.8, 0.1, 0.14, 0, 3.0, 1.82);
  addOpenTopBox(coffers, 0.14, 0.1, 3.76, -2.32, 3.0, 0.02);
  addOpenTopBox(coffers, 0.14, 0.1, 3.76, 2.32, 3.0, 0.02);
  addOpenTopBox(coffers, 4.6, 0.08, 0.1, 0, 3.01, -0.58);
  addOpenTopBox(coffers, 4.6, 0.08, 0.1, 0, 3.01, 0.64);
  addOpenTopBox(coffers, 0.1, 0.08, 3.6, -0.78, 3.01, 0.02);
  addOpenTopBox(coffers, 0.1, 0.08, 3.6, 0.78, 3.01, 0.02);

  addOpenTopBox(neonCoves, 3.4, 0.022, 0.026, 0, 2.95, -1.72);
  addOpenTopBox(neonCoves, 0.026, 0.022, 2.5, -2.23, 2.95, 0.02);
  addOpenTopBox(neonCoves, 0.026, 0.022, 2.5, 2.23, 2.95, 0.02);
  addOpenTopBox(neonCoves, 1.38, 0.018, 0.022, 0, 2.96, -0.52);
  addOpenTopBox(neonCoves, 1.38, 0.018, 0.022, 0, 2.96, 0.58);

  // ── 4. Recessed Panoramic Cyber Bay Window ([-1.26, 1.54, -1.82], open-back -Z) ──
  addOpenBackBox(metal, 1.42, 0.08, 0.18, -1.26, 2.37, -1.77); // Top header
  addOpenBackBox(metal, 1.44, 0.06, 0.22, -1.26, 0.71, -1.75); // Deep sill
  addOpenBackBox(metal, 0.075, 1.66, 0.18, -1.93, 1.54, -1.77); // Left jamb
  addOpenBackBox(metal, 0.075, 1.66, 0.18, -0.59, 1.54, -1.77); // Right jamb
  addOpenBackBox(metal, 0.03, 1.58, 0.05, -1.26, 1.54, -1.79); // Center mullion
  addOpenBackBox(metal, 1.26, 0.11, 0.12, -1.26, 2.27, -1.76); // Valance box
  addBox(graphite, 1.22, 0.016, 0.07, -1.26, 2.18, -1.76, 0.25, 0, 0);
  addBox(graphite, 1.22, 0.016, 0.07, -1.26, 2.12, -1.76, 0.25, 0, 0);
  addOpenBackBox(cyanHdr, 1.24, 0.015, 0.015, -1.26, 2.205, -1.72);
  addOpenBackBox(cyanHdr, 1.26, 0.014, 0.014, -1.26, 0.745, -1.66);

  // Window sill props: Mini Potted Cyber-Plant + Retro Handheld Console
  addCylinder(graphite, 0.058, 0.042, 0.085, 6, -1.68, 0.785, -1.72);
  addCylinder(cyanHdr, 0.06, 0.06, 0.01, 6, -1.68, 0.828, -1.72);
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI * 2 * i) / 6;
    addBox(
      plantLeaves,
      0.024,
      0.11,
      0.008,
      -1.68 + Math.cos(a) * 0.025,
      0.865,
      -1.72 + Math.sin(a) * 0.025,
      0.42,
      -a + Math.PI / 2,
      0,
    );
  }
  addBox(graphite, 0.15, 0.022, 0.072, -0.88, 0.768, -1.71, -0.52, -0.22, 0);
  addPlane(cyanHdr, 0.068, 0.044, -0.88, 0.778, -1.705, -0.52 - Math.PI / 2, -0.22, 0);
  addBox(coralHdr, 0.016, 0.01, 0.016, -0.825, 0.774, -1.705, -0.52, -0.22, 0);

  // ── 5. Cyber Sliding Door ([2.37, 0, -1.15] facing -X, open-right +X) ──
  addOpenRightBox(metal, 0.07, 2.26, 0.075, 2.365, 1.13, -1.66); // Left jamb
  addOpenRightBox(metal, 0.07, 2.26, 0.075, 2.365, 1.13, -0.64); // Right jamb
  addOpenRightBox(metal, 0.085, 0.09, 1.12, 2.36, 2.26, -1.15); // Overhead track beam
  addOpenRightBox(metal, 0.06, 0.022, 1.06, 2.365, 0.011, -1.15); // Threshold sill
  // Brushed titanium split chamfered panels (distinct contrast against dark acoustic wall)
  addOpenRightBox(metal, 0.028, 2.16, 0.45, 2.374, 1.11, -1.40);
  addOpenRightBox(metal, 0.028, 2.16, 0.45, 2.374, 1.11, -0.90);
  // Crisp cyan LED door frame strips, center frosted glass slit HDR core & handle bars
  addPlane(cyanHdr, 0.018, 2.16, 2.328, 1.11, -1.635, 0, -Math.PI / 2, 0);
  addPlane(cyanHdr, 0.018, 2.16, 2.328, 1.11, -0.665, 0, -Math.PI / 2, 0);
  addBox(cyanHdr, 0.016, 2.04, 0.032, 2.352, 1.11, -1.15); // Center slit glow
  addBox(cyanHdr, 0.014, 0.018, 0.98, 2.34, 2.215, -1.15); // Header accent
  addBox(cyanHdr, 0.014, 0.24, 0.018, 2.354, 1.08, -1.25); // Left door pull handle
  addBox(cyanHdr, 0.014, 0.24, 0.018, 2.354, 1.08, -1.05); // Right door pull handle
  // Keypad backing next to right jamb
  addOpenRightBox(graphite, 0.028, 0.2, 0.16, 2.366, 1.18, -0.54);

  // ── 6. Cyber-Gamer Battlestation Desk ([0.28, 0, -1.30]) ──
  addBox(graphite, 1.76, 0.05, 0.66, 0.28, 0.74, -1.30);
  addBox(cyanHdr, 1.76, 0.014, 0.012, 0.28, 0.74, -0.968);
  addBox(coralHdr, 0.012, 0.014, 0.66, -0.602, 0.74, -1.30);
  addBox(coralHdr, 0.012, 0.014, 0.66, 1.162, 0.74, -1.30);
  addBox(metal, 0.05, 0.715, 0.05, -0.50, 0.358, -1.55);
  addBox(metal, 0.05, 0.715, 0.05, -0.50, 0.358, -1.05);
  addBox(metal, 0.055, 0.045, 0.56, -0.50, 0.035, -1.30);
  addBox(metal, 0.05, 0.715, 0.05, 1.06, 0.358, -1.55);
  addBox(metal, 0.05, 0.715, 0.05, 1.06, 0.358, -1.05);
  addBox(metal, 0.055, 0.045, 0.56, 1.06, 0.035, -1.30);
  addBox(metal, 1.56, 0.04, 0.04, 0.28, 0.22, -1.55);

  // Under-Desk Mini-ITX RGB PC Tower ([0.88, 0.23, -1.32]): internal fans & GPU bar proud on -X side behind glass
  addBox(graphite, 0.22, 0.42, 0.40, 0.88, 0.23, -1.32);
  addCylinder(cyanHdr, 0.056, 0.056, 0.012, 16, 0.766, 0.31, -1.23, 0, 0, Math.PI / 2);
  addCylinder(cyanHdr, 0.056, 0.056, 0.012, 16, 0.766, 0.16, -1.40, 0, 0, Math.PI / 2);
  addBox(coralHdr, 0.012, 0.018, 0.22, 0.766, 0.23, -1.32);
  addBox(cyanHdr, 0.014, 0.36, 0.012, 0.96, 0.23, -1.118); // Front panel RGB strip

  // Curved-bezel primary monitor & vertical code side monitor
  addBox(metal, 0.14, 0.015, 0.12, 0.12, 0.772, -1.42, 0, 0.14, 0);
  addBox(metal, 0.045, 0.18, 0.04, 0.12, 0.86, -1.43, 0, 0.14, 0);
  addBox(graphite, 0.54, 0.34, 0.04, 0.12, 1.02, -1.36, 0, 0.14, 0);
  addBox(metal, 0.04, 0.18, 0.04, -0.28, 0.85, -1.30, 0, 0.42, 0);
  addBox(graphite, 0.26, 0.36, 0.03, -0.28, 0.98, -1.25, 0, 0.42, 0);

  // Desk mat, RGB mechanical keyboard & wireless mouse
  addBox(metal, 0.72, 0.008, 0.28, 0.14, 0.769, -1.14);
  addBox(graphite, 0.34, 0.022, 0.13, 0.12, 0.783, -1.14);
  addBox(cyanHdr, 0.348, 0.008, 0.138, 0.12, 0.776, -1.14);
  addBox(graphite, 0.062, 0.024, 0.10, 0.39, 0.784, -1.14);
  addBox(coralHdr, 0.012, 0.012, 0.024, 0.39, 0.793, -1.16);

  // Cantilevered Cyber Ring Desk Lamp Arm
  addCylinder(metal, 0.085, 0.095, 0.028, 16, 0.84, 0.779, -1.24);
  addBox(metal, 0.022, 0.22, 0.022, 0.88, 0.88, -1.31, 0.32, 0, 0.16);
  addBox(metal, 0.02, 0.18, 0.02, 0.86, 1.03, -1.29, -0.45, 0, -0.14);

  // ── 7. Ergonomic Cyber Gaming Chair at [0.28, 0, -0.84] (seat top strictly y=0.44) ──
  addCylinder(metal, 0.028, 0.032, 0.31, 12, 0.28, 0.23, -0.84);
  addCylinder(metal, 0.055, 0.055, 0.04, 12, 0.28, 0.075, -0.84);
  for (let i = 0; i < 5; i++) {
    const a = (Math.PI * 2 * i) / 5;
    const midR = 0.14;
    const tipR = 0.25;
    addBox(
      metal,
      0.032,
      0.025,
      0.24,
      0.28 + Math.sin(a) * midR,
      0.06,
      -0.84 + Math.cos(a) * midR,
      0,
      a,
      0,
    );
    addCylinder(
      graphite,
      0.022,
      0.022,
      0.022,
      10,
      0.28 + Math.sin(a) * tipR,
      0.022,
      -0.84 + Math.cos(a) * tipR,
      0,
      0,
      Math.PI / 2,
    );
  }
  addBox(metal, 0.048, 0.16, 0.03, 0.28, 0.44, -0.66, 0.22, 0, 0);
  addBox(graphite, 0.34, 0.21, 0.042, 0.28, 0.56, -0.64, -0.12, 0, 0);
  addBox(cyanHdr, 0.35, 0.016, 0.046, 0.28, 0.665, -0.65, -0.12, 0, 0);

  // ── 8. Modular Cyber Lounge Sofa ([-1.28, 0, 0.34]) & Side Table ([-1.36, 0, 1.26]) ──
  addBox(sofaArms, 0.74, 0.36, 0.14, -1.28, 0.28, -0.29);
  addBox(sofaArms, 0.74, 0.36, 0.14, -1.28, 0.28, 0.97);
  addBox(cyanHdr, 0.62, 0.018, 1.24, -1.26, 0.055, 0.34);
  addCylinder(metal, 0.11, 0.14, 0.025, 16, -1.36, 0.015, 1.26);
  addCylinder(metal, 0.026, 0.026, 0.39, 12, -1.36, 0.21, 1.26);
  addCylinder(cyanHdr, 0.195, 0.195, 0.014, 24, -1.36, 0.415, 1.26);
  addCylinder(coralHdr, 0.032, 0.028, 0.095, 12, -1.32, 0.478, 1.24);
  addCylinder(cyanHdr, 0.005, 0.005, 0.05, 6, -1.31, 0.535, 1.24, 0.22, 0, 0.15);

  // ── 9. Cinema Media Wall ([1.86, 1.56, 0.34]) & Back Wall Decor (open-back -Z) ──
  addBox(metal, 0.05, 0.96, 1.62, 1.86, 1.56, 0.34);
  addBox(metal, 0.075, 0.065, 0.96, 1.83, 0.99, 0.34);
  addBox(cyanHdr, 0.016, 0.88, 0.024, 1.83, 1.56, -0.50);
  addBox(cyanHdr, 0.016, 0.88, 0.024, 1.83, 1.56, 1.18);
  addBox(cyanHdr, 0.016, 0.016, 0.64, 1.79, 0.99, 0.34);

  // Back wall Floating Pegboard + Shelf above desk (open-back so -Z orbit culls cleanly)
  addOpenBackBox(graphite, 1.06, 0.34, 0.02, 0.12, 1.72, -1.84);
  addOpenBackBox(graphite, 1.06, 0.028, 0.16, 0.12, 1.50, -1.77);
  addOpenBackBox(metal, 0.03, 0.09, 0.12, -0.28, 1.44, -1.79);
  addOpenBackBox(metal, 0.03, 0.09, 0.12, 0.52, 1.44, -1.79);
  addOpenBackBox(cyanHdr, 1.06, 0.01, 0.01, 0.12, 1.50, -1.688);
  // Collectibles on shelf
  addBox(graphite, 0.09, 0.11, 0.022, -0.24, 1.57, -1.76, -0.15, 0.12, 0);
  addBox(cyanHdr, 0.07, 0.06, 0.026, -0.24, 1.58, -1.758, -0.15, 0.12, 0);
  addBox(graphite, 0.09, 0.11, 0.022, -0.11, 1.57, -1.75, -0.15, -0.08, 0);
  addBox(coralHdr, 0.07, 0.06, 0.026, -0.11, 1.58, -1.748, -0.15, -0.08, 0);
  addBox(coralHdr, 0.065, 0.065, 0.065, 0.42, 1.565, -1.75, 0.4, 0.7, 0.3);

  // Holo Mood Board frame ([1.24, 1.60, -1.82], open-back -Z)
  addOpenBackBox(metal, 0.94, 0.64, 0.03, 1.24, 1.60, -1.83);
  addOpenBackBox(cyanHdr, 0.88, 0.014, 0.014, 1.24, 1.275, -1.808);

  // Tactile Neon Switch Panel ([1.34, 1.12, -1.83], open-back -Z)
  addOpenBackBox(graphite, 0.15, 0.20, 0.032, 1.34, 1.12, -1.835);
  addOpenBackBox(cyanHdr, 0.042, 0.065, 0.018, 1.305, 1.12, -1.815);
  addOpenBackBox(coralHdr, 0.042, 0.065, 0.018, 1.375, 1.12, -1.815);

  const titaniumMetal = mergeAndDispose(metal);
  const darkGraphite = mergeAndDispose(graphite);
  const inwardBaseboards = mergeAndDispose(baseboards);
  const cyanHdrAccents = mergeAndDispose(cyanHdr);
  const coralHdrAccents = mergeAndDispose(coralHdr);
  const cofferBeams = mergeAndDispose(coffers);
  const dynamicNeonCoves = mergeAndDispose(neonCoves);
  const sofaArmrests = mergeAndDispose(sofaArms);
  const cyberPlantLeaves = mergeAndDispose(plantLeaves);

  return {
    titaniumMetal,
    darkGraphite,
    inwardBaseboards,
    cyanHdrAccents,
    coralHdrAccents,
    cofferBeams,
    dynamicNeonCoves,
    sofaArmrests,
    cyberPlantLeaves,
    dispose() {
      titaniumMetal.dispose();
      darkGraphite.dispose();
      inwardBaseboards.dispose();
      cyanHdrAccents.dispose();
      coralHdrAccents.dispose();
      cofferBeams.dispose();
      dynamicNeonCoves.dispose();
      sofaArmrests.dispose();
      cyberPlantLeaves.dispose();
    },
  };
}
