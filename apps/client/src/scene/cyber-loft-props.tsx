import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const LOFT_WALL_HEIGHT = 2.72;
export const LOFT_RIDGE_HEIGHT = 3.22;
export const LOFT_HALF_WIDTH = 2.4;
export const LOFT_ROOF_PITCH_RAD = Math.atan2(
  LOFT_RIDGE_HEIGHT - LOFT_WALL_HEIGHT,
  LOFT_HALF_WIDTH,
);
export const LOFT_ROOF_SLOPE_LEN = Math.hypot(
  LOFT_HALF_WIDTH,
  LOFT_RIDGE_HEIGHT - LOFT_WALL_HEIGHT,
);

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
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.BufferGeometry {
  _pos.set(x, y, z);
  _euler.set(rx, ry, rz);
  _quat.setFromEuler(_euler);
  _scale.set(sx, sy, sz);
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

function addSphere(
  list: THREE.BufferGeometry[],
  radius: number,
  wSegs: number,
  hSegs: number,
  x: number,
  y: number,
  z: number,
  sx = 1,
  sy = 1,
  sz = 1,
): void {
  const geo = new THREE.SphereGeometry(radius, wSegs, hSegs);
  list.push(applyTransform(geo, x, y, z, 0, 0, 0, sx, sy, sz));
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
 * Adds a 4-point Gemini `✦` star built from 4 indexed 4-sided pyramid spikes.
 */
function addFourPointStar(
  list: THREE.BufferGeometry[],
  outerR: number,
  armThick: number,
  depthScale: number,
  x: number,
  y: number,
  z: number,
  rx = 0,
  ry = 0,
  rz = 0,
): void {
  const localArms: ReadonlyArray<readonly [number, number, number]> = [
    [0, outerR * 0.5, 0],
    [0, -outerR * 0.5, Math.PI],
    [outerR * 0.5, 0, -Math.PI / 2],
    [-outerR * 0.5, 0, Math.PI / 2],
  ];
  const parentEuler = new THREE.Euler(rx, ry, rz);
  const parentQuat = new THREE.Quaternion().setFromEuler(parentEuler);
  const parentPos = new THREE.Vector3(x, y, z);
  const parentMat = new THREE.Matrix4().compose(parentPos, parentQuat, new THREE.Vector3(1, 1, 1));

  for (const [lx, ly, rotZ] of localArms) {
    const geo = new THREE.CylinderGeometry(0.0005, armThick, outerR, 4);
    applyTransform(geo, lx, ly, 0, 0, 0, rotZ, 1, 1, depthScale);
    geo.applyMatrix4(parentMat);
    list.push(geo);
  }
}

/**
 * Adds a flat single-sided 4-point `✦` star facing `-Y` (so ceiling stars cull cleanly from above `+Y`).
 * Built from 2 crossed diamond quads with standard `position`, `normal`, `uv`, `index`.
 */
function addFlatCeilingStar(
  list: THREE.BufferGeometry[],
  outerR: number,
  armThick: number,
  x: number,
  y: number,
  z: number,
  pitchRz: number,
): void {
  // Two intersecting thin diamonds lying in the XZ plane facing -Y (`rx = Math.PI / 2`)
  const p0 = new THREE.PlaneGeometry(armThick * 1.4, outerR * 2);
  applyTransform(p0, 0, 0, 0, Math.PI / 2, 0, 0);
  const p1 = new THREE.PlaneGeometry(outerR * 2, armThick * 1.4);
  applyTransform(p1, 0, 0, 0, Math.PI / 2, 0, 0);
  // Taper endpoints by pulling corners via scale/rotation on 4 slim triangles? Wait: PlaneGeometry is 2 quads.
  // Better: 4 thin diamond arms using 2 rotated planes (gives a crisp 4-point cross/star silhouette).
  // Even sharper: squeeze 2nd quad at 45 deg? No, cross of 2 tapered diamonds: let's build an exact 8-vertex indexed flat star!
  p0.dispose();
  p1.dispose();

  const innerR = outerR * 0.24;
  // Local XZ plane, normal pointing -Y (for FrontSide downward visibility)
  const verts = new Float32Array([
    0, 0, 0, // 0 center
    0, 0, -outerR, // 1 N
    innerR, 0, -innerR, // 2 NE
    outerR, 0, 0, // 3 E
    innerR, 0, innerR, // 4 SE
    0, 0, outerR, // 5 S
    -innerR, 0, innerR, // 6 SW
    -outerR, 0, 0, // 7 W
    -innerR, 0, -innerR, // 8 NW
  ]);
  const normals = new Float32Array(9 * 3);
  const uvs = new Float32Array(9 * 2);
  for (let i = 0; i < 9; i++) {
    normals[i * 3 + 1] = -1;
    uvs[i * 2] = (verts[i * 3]! / outerR) * 0.5 + 0.5;
    uvs[i * 2 + 1] = (verts[i * 3 + 2]! / outerR) * 0.5 + 0.5;
  }
  // Winding clockwise when viewed from +Y -> counter-clockwise when viewed from -Y (FrontSide downward!)
  const indices = [
    0, 1, 2,
    0, 2, 3,
    0, 3, 4,
    0, 4, 5,
    0, 5, 6,
    0, 6, 7,
    0, 7, 8,
    0, 8, 1,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  list.push(applyTransform(geo, x, y, z, 0, 0, pitchRz));
}

/**
 * Adds a 5-sided open-top box (`-Y` bottom + 4 walls, omitting `+Y` top cap)
 * so `FrontSide` ceiling beams/coves render cleanly from inside the room while
 * auto-culling from above during 360° dollhouse orbit.
 */
function addOpenTopBox(
  list: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rz = 0,
): void {
  const local: THREE.BufferGeometry[] = [];
  addPlane(local, w, d, 0, -h * 0.5, 0, Math.PI / 2, 0, 0);
  addPlane(local, w, h, 0, 0, d * 0.5, 0, 0, 0);
  addPlane(local, w, h, 0, 0, -d * 0.5, 0, Math.PI, 0);
  addPlane(local, d, h, w * 0.5, 0, 0, 0, Math.PI / 2, 0);
  addPlane(local, d, h, -w * 0.5, 0, 0, 0, -Math.PI / 2, 0);
  for (const g of local) {
    list.push(applyTransform(g, x, y, z, 0, 0, rz));
  }
}

/**
 * Adds a pentagonal gable wall (`FrontSide` inward) matching the pitched skylight roof.
 */
export function buildGableWallGeometry(
  width: number,
  wallHeight: number,
  ridgeHeight: number,
  facingPositiveZ: boolean,
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const positions = new Float32Array([
    -hw, 0, 0,
    hw, 0, 0,
    hw, wallHeight, 0,
    0, ridgeHeight, 0,
    -hw, wallHeight, 0,
  ]);
  const nz = facingPositiveZ ? 1 : -1;
  const normals = new Float32Array([
    0, 0, nz,
    0, 0, nz,
    0, 0, nz,
    0, 0, nz,
    0, 0, nz,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, wallHeight / ridgeHeight,
    0.5, 1,
    0, wallHeight / ridgeHeight,
  ]);
  const indices = facingPositiveZ
    ? [0, 1, 2, 0, 2, 4, 4, 2, 3]
    : [0, 2, 1, 0, 4, 2, 4, 3, 2];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds 1 curved cord TubeGeometry + 14 star-bulb positions for the left-wall fairy string lights.
 */
export function buildFairyStringLights(): {
  cordGeo: THREE.BufferGeometry;
  bulbPositions: Array<[number, number, number]>;
} {
  const arcPts: THREE.Vector3[] = [];
  const bulbPositions: Array<[number, number, number]> = [];
  const segments = 24;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const z = -0.3 + t * 1.28;
    const subT = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    const sag = 4 * subT * (1 - subT) * 0.24;
    const anchorY = t < 0.5 ? 1.54 - t * 0.08 : 1.5 - (t - 0.5) * 0.08;
    const y = anchorY - sag;
    arcPts.push(new THREE.Vector3(-2.355, y, z));
    if (i > 0 && i < segments && i % 2 === 1) {
      bulbPositions.push([-2.345, y - 0.014, z]);
    }
  }
  bulbPositions.push([-2.345, 1.52, -0.26]);
  bulbPositions.push([-2.345, 1.44, 0.94]);

  const curve = new THREE.CatmullRomCurve3(arcPts);
  const cordGeo = new THREE.TubeGeometry(curve, 24, 0.004, 4, false);
  return { cordGeo, bulbPositions };
}

/**
 * Builds a single crisp 4-point `✦` fan rotor facing `+Z` in the XY plane so
 * `.rotation.z` spins flat against the front PC intake without sideways clipping.
 */
export function buildPcFanStarGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  addFourPointStar(parts, 0.046, 0.012, 0.4, 0, 0, 0, 0, 0, 0);
  addCylinder(parts, 0.011, 0.011, 0.008, 10, 0, 0, 0, Math.PI / 2, 0, 0);
  return mergeAndDispose(parts);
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
  wallsShell: THREE.BufferGeometry;
  ceilingShell: THREE.BufferGeometry;
  staticContactShadows: THREE.BufferGeometry;
  codeMonitorScreens: THREE.BufferGeometry;
  titaniumMetal: THREE.BufferGeometry;
  darkGraphite: THREE.BufferGeometry;
  inwardBaseboards: THREE.BufferGeometry;
  astralBlueHdrAccents: THREE.BufferGeometry;
  astralVioletHdrAccents: THREE.BufferGeometry;
  astralPinkHdrAccents: THREE.BufferGeometry;
  cofferBeams: THREE.BufferGeometry;
  dynamicNeonCoves: THREE.BufferGeometry;
  sofaVelvet: THREE.BufferGeometry;
  catTowerPlush: THREE.BufferGeometry;
  woodConsole: THREE.BufferGeometry;
  frostedGlass: THREE.BufferGeometry;
  cyberPlantLeaves: THREE.BufferGeometry;
  fairyCord: THREE.BufferGeometry;
  pcFanStar: THREE.BufferGeometry;
  fairyBulbPositions: Array<[number, number, number]>;
  dispose(): void;
}

/**
 * Builds aggressively batched static geometries for the Astral Glass Lab x Gemini Catgirl Loft:
 * - Uses inward-only `FrontSide` planes for all back-wall (`-Z`), right-wall (`+X`), and ceiling (`-Y`) mounts
 *   so 360° Free Orbit never leaves floating handles, window mullions, or roof coves outside the shell.
 * - Batches walls, ceiling, code monitors, static contact shadows, and sofa/chair cushions to keep wide DC <= 90.
 */
export function buildCyberLoftGeometries(): CyberLoftMergedGeometries {
  const walls: THREE.BufferGeometry[] = [];
  const ceilings: THREE.BufferGeometry[] = [];
  const staticShadows: THREE.BufferGeometry[] = [];
  const codeScreens: THREE.BufferGeometry[] = [];
  const metal: THREE.BufferGeometry[] = [];
  const graphite: THREE.BufferGeometry[] = [];
  const baseboards: THREE.BufferGeometry[] = [];
  const blueHdr: THREE.BufferGeometry[] = [];
  const violetHdr: THREE.BufferGeometry[] = [];
  const pinkHdr: THREE.BufferGeometry[] = [];
  const coffers: THREE.BufferGeometry[] = [];
  const neonCoves: THREE.BufferGeometry[] = [];
  const sofa: THREE.BufferGeometry[] = [];
  const catTower: THREE.BufferGeometry[] = [];
  const consoleParts: THREE.BufferGeometry[] = [];
  const glass: THREE.BufferGeometry[] = [];
  const plantLeaves: THREE.BufferGeometry[] = [];

  // ── 1. 360° Cutaway Shell (Inward FrontSide Walls + Pitched Skylight Roof) ──
  const backGable = buildGableWallGeometry(4.8, LOFT_WALL_HEIGHT, LOFT_RIDGE_HEIGHT, true);
  walls.push(applyTransform(backGable, 0, 0, -1.86));
  const frontGable = buildGableWallGeometry(4.8, LOFT_WALL_HEIGHT, LOFT_RIDGE_HEIGHT, false);
  walls.push(applyTransform(frontGable, 0, 0, 1.9));
  addPlane(walls, 3.76, LOFT_WALL_HEIGHT, -2.4, LOFT_WALL_HEIGHT * 0.5, 0.02, 0, Math.PI / 2, 0);
  addPlane(walls, 3.76, LOFT_WALL_HEIGHT, 2.4, LOFT_WALL_HEIGHT * 0.5, 0.02, 0, -Math.PI / 2, 0);

  addPlane(
    ceilings,
    LOFT_ROOF_SLOPE_LEN,
    3.76,
    -1.2,
    2.97,
    0.02,
    Math.PI / 2,
    LOFT_ROOF_PITCH_RAD,
    0,
  );
  addPlane(
    ceilings,
    LOFT_ROOF_SLOPE_LEN,
    3.76,
    1.2,
    2.97,
    0.02,
    Math.PI / 2,
    -LOFT_ROOF_PITCH_RAD,
    0,
  );

  // Static desk & sofa contact shadows (1 batched DC)
  addPlane(staticShadows, 2.0, 1.05, 0.28, 0.003, -1.3, -Math.PI / 2, 0, 0);
  addPlane(staticShadows, 1.6, 1.05, -1.28, 0.003, 0.34, -Math.PI / 2, 0, Math.PI / 2);

  // ── 2. Inward-Facing Baseboards + Gemini Aurora Floor LED Strips ──
  addPlane(baseboards, 4.8, 0.12, 0, 0.06, -1.852, 0, 0, 0);
  addPlane(blueHdr, 2.36, 0.016, -1.18, 0.124, -1.85, 0, 0, 0);
  addPlane(pinkHdr, 2.36, 0.016, 1.18, 0.124, -1.85, 0, 0, 0);

  addPlane(baseboards, 4.8, 0.12, 0, 0.06, 1.892, 0, Math.PI, 0);
  addPlane(violetHdr, 4.72, 0.016, 0, 0.124, 1.89, 0, Math.PI, 0);

  addPlane(baseboards, 3.76, 0.12, -2.392, 0.06, 0.02, 0, Math.PI / 2, 0);
  addPlane(blueHdr, 3.68, 0.016, -2.39, 0.124, 0.02, 0, Math.PI / 2, 0);

  addPlane(baseboards, 3.76, 0.12, 2.392, 0.06, 0.02, 0, -Math.PI / 2, 0);
  addPlane(pinkHdr, 3.68, 0.016, 2.39, 0.124, 0.02, 0, -Math.PI / 2, 0);

  // ── 3. Pitched Skylight Roof Beams & Dual `✦` Roof Coves (open-top / downward FrontSide) ──
  addOpenTopBox(coffers, 0.14, 0.09, 3.76, 0, LOFT_RIDGE_HEIGHT - 0.04, 0.02);
  addOpenTopBox(coffers, 0.12, 0.09, 3.76, -2.34, LOFT_WALL_HEIGHT - 0.03, 0.02);
  addOpenTopBox(coffers, 0.12, 0.09, 3.76, 2.34, LOFT_WALL_HEIGHT - 0.03, 0.02);

  const rafterZ = [-1.78, -0.58, 0.64, 1.82];
  for (const rzPos of rafterZ) {
    addOpenTopBox(coffers, LOFT_ROOF_SLOPE_LEN, 0.075, 0.09, -1.2, 2.95, rzPos, LOFT_ROOF_PITCH_RAD);
    addOpenTopBox(coffers, LOFT_ROOF_SLOPE_LEN, 0.075, 0.09, 1.2, 2.95, rzPos, -LOFT_ROOF_PITCH_RAD);
  }

  // Dual Glowing Roof Coves (`addOpenTopBox` omits `+Y`) + Flat Downward `-Y` `✦` Stars
  // so roof coves & stars cull cleanly from above in top-down orbit
  for (const side of [-1, 1] as const) {
    const cx = side * 1.2;
    const cy = 2.945;
    const pitch = side === -1 ? LOFT_ROOF_PITCH_RAD : -LOFT_ROOF_PITCH_RAD;

    const coveGroup: THREE.BufferGeometry[] = [];
    addOpenTopBox(coveGroup, 1.56, 0.018, 0.022, 0, 0, -1.06);
    addOpenTopBox(coveGroup, 1.56, 0.018, 0.022, 0, 0, 1.06);
    addOpenTopBox(coveGroup, 0.022, 0.018, 2.12, -0.78, 0, 0);
    addOpenTopBox(coveGroup, 0.022, 0.018, 2.12, 0.78, 0, 0);
    for (const g of coveGroup) {
      neonCoves.push(applyTransform(g, cx, cy, 0.02, 0, 0, pitch));
    }
    addFlatCeilingStar(neonCoves, 0.42, 0.08, cx, cy - 0.004, 0.02, pitch);
  }

  // Inward-only FrontSide gable eave aurora strips (cull cleanly from `-Z` and `+Z`)
  addPlane(blueHdr, 2.42, 0.02, -1.2, 2.91, -1.848, 0, 0, LOFT_ROOF_PITCH_RAD);
  addPlane(pinkHdr, 2.42, 0.02, 1.2, 2.91, -1.848, 0, 0, -LOFT_ROOF_PITCH_RAD);
  addPlane(violetHdr, 2.42, 0.018, -1.2, 2.91, 1.888, 0, Math.PI, -LOFT_ROOF_PITCH_RAD);
  addPlane(violetHdr, 2.42, 0.018, 1.2, 2.91, 1.888, 0, Math.PI, LOFT_ROOF_PITCH_RAD);

  // ── 4. Back Aurora Bay Window + Flush Roof Skylight (`+Z` inward / `-Y` downward FrontSide) ──
  // Pure `+Z` inward frames & mullions so `-Z` rear orbit culls 100% cleanly
  addPlane(metal, 1.44, 0.08, -1.26, 2.46, -1.78, 0, 0, 0); // Transom header
  addPlane(metal, 1.44, 0.06, -1.26, 0.71, -1.78, 0, 0, 0); // Sill fascia
  addPlane(metal, 1.44, 0.14, -1.26, 0.74, -1.71, -Math.PI / 2, 0, 0); // Sill top (`+Y`, thin shelf inside room)
  addPlane(metal, 0.075, 1.76, -1.94, 1.59, -1.78, 0, 0, 0); // Left jamb
  addPlane(metal, 0.075, 1.76, -0.58, 1.59, -1.78, 0, 0, 0); // Right jamb
  addPlane(metal, 0.028, 1.7, -1.49, 1.59, -1.79, 0, 0, 0); // Mullion 1
  addPlane(metal, 0.028, 1.7, -1.03, 1.59, -1.79, 0, 0, 0); // Mullion 2
  addPlane(blueHdr, 1.36, 0.014, -1.26, 0.745, -1.66, 0, 0, 0);

  // Flush Skylight Panes along the pitched left roof above the bay window (`x = -1.26, z = -1.16`)
  addPlane(
    glass,
    1.36,
    1.16,
    -1.26,
    2.948,
    -1.16,
    Math.PI / 2,
    LOFT_ROOF_PITCH_RAD,
    0,
  );
  addOpenTopBox(metal, 1.36, 0.024, 0.036, -1.26, 2.945, -1.72, LOFT_ROOF_PITCH_RAD);
  addOpenTopBox(metal, 1.36, 0.024, 0.036, -1.26, 2.945, -0.60, LOFT_ROOF_PITCH_RAD);
  addOpenTopBox(metal, 0.028, 0.024, 1.12, -1.49, 2.898, -1.16, LOFT_ROOF_PITCH_RAD);
  addOpenTopBox(metal, 0.028, 0.024, 1.12, -1.03, 2.992, -1.16, LOFT_ROOF_PITCH_RAD);

  // Window sill props: Mini Cyber-Plant + Retro Handheld
  addCylinder(graphite, 0.056, 0.042, 0.085, 8, -1.68, 0.785, -1.71);
  addCylinder(blueHdr, 0.058, 0.058, 0.01, 8, -1.68, 0.828, -1.71);
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI * 2 * i) / 6;
    addBox(
      plantLeaves,
      0.024,
      0.105,
      0.008,
      -1.68 + Math.cos(a) * 0.025,
      0.865,
      -1.71 + Math.sin(a) * 0.025,
      0.42,
      -a + Math.PI / 2,
      0,
    );
  }
  addBox(graphite, 0.14, 0.02, 0.07, -0.88, 0.768, -1.71, -0.52, -0.22, 0);
  addPlane(pinkHdr, 0.064, 0.042, -0.88, 0.778, -1.705, -0.52 - Math.PI / 2, -0.22, 0);

  // ── 5. Right Frosted Sliding Doors (`[2.36, 0, -1.06]`, pure `-X` FrontSide inward planes) ──
  addPlane(metal, 0.075, 2.26, 2.36, 1.13, -1.66, 0, -Math.PI / 2, 0); // Left jamb
  addPlane(metal, 0.075, 2.26, 2.36, 1.13, -0.46, 0, -Math.PI / 2, 0); // Right jamb
  addPlane(metal, 1.30, 0.09, 2.356, 2.26, -1.06, 0, -Math.PI / 2, 0); // Overhead track
  addPlane(metal, 1.24, 0.03, 2.36, 0.015, -1.06, 0, -Math.PI / 2, 0); // Threshold
  addPlane(blueHdr, 0.016, 2.16, 2.345, 1.11, -1.63, 0, -Math.PI / 2, 0);
  addPlane(pinkHdr, 0.016, 2.16, 2.345, 1.11, -0.49, 0, -Math.PI / 2, 0);
  // Inward-only `-X` door pull handles (never float outside `+X` orbit!)
  addPlane(metal, 0.022, 0.24, 2.344, 1.08, -1.14, 0, -Math.PI / 2, 0);
  addPlane(metal, 0.022, 0.24, 2.344, 1.08, -0.98, 0, -Math.PI / 2, 0);
  // Door control switch backing aligned to neon_switch `[2.32, 1.18, -0.34]`
  addPlane(graphite, 0.16, 0.21, 2.358, 1.18, -0.34, 0, -Math.PI / 2, 0);

  // ── 6. Straight-Edged Frosted Glass L-Desk (`obs_desk` AABB aligned!) ──
  addBox(glass, 1.74, 0.032, 0.58, 0.29, 0.745, -1.33);
  addBox(glass, 0.48, 0.032, 0.66, -0.34, 0.745, -1.29);
  addBox(glass, 0.032, 0.725, 0.62, -0.564, 0.365, -1.29);
  addBox(glass, 0.032, 0.725, 0.56, 1.144, 0.365, -1.33);
  addBox(glass, 1.66, 0.44, 0.022, 0.29, 0.42, -1.605);

  addBox(blueHdr, 0.48, 0.014, 0.012, -0.34, 0.745, -0.958);
  addBox(violetHdr, 1.26, 0.014, 0.012, 0.53, 0.745, -1.038);
  addBox(blueHdr, 0.012, 0.014, 0.66, -0.582, 0.745, -1.29);
  addBox(pinkHdr, 0.012, 0.014, 0.58, 1.162, 0.745, -1.33);
  addBox(blueHdr, 0.012, 0.72, 0.012, -0.58, 0.365, -0.975);
  addBox(pinkHdr, 0.012, 0.72, 0.012, 1.16, 0.365, -1.045);

  // Transparent RGB PC Tower ON Desk (`[0.97, 0.97, -1.27]`)
  addBox(graphite, 0.20, 0.03, 0.38, 0.97, 0.778, -1.27);
  addBox(graphite, 0.20, 0.024, 0.38, 0.97, 1.165, -1.27);
  addBox(graphite, 0.025, 0.40, 0.38, 1.058, 0.97, -1.27);
  addBox(graphite, 0.20, 0.40, 0.025, 0.97, 0.97, -1.45);
  addBox(glass, 0.014, 0.36, 0.34, 0.874, 0.97, -1.27);
  addBox(pinkHdr, 0.014, 0.018, 0.22, 0.93, 0.96, -1.28);
  addBox(blueHdr, 0.014, 0.36, 0.012, 1.05, 0.97, -1.078);
  addBox(violetHdr, 0.014, 0.36, 0.012, 0.89, 0.97, -1.078);

  // Triple Monitors + Upper Wide Code Display (batched code screens into 1 DC!)
  addBox(metal, 0.14, 0.014, 0.11, 0.24, 0.768, -1.49);
  addBox(metal, 0.04, 0.18, 0.036, 0.24, 0.86, -1.49);
  addBox(graphite, 0.51, 0.32, 0.034, 0.24, 1.01, -1.46);

  addBox(metal, 0.036, 0.17, 0.034, -0.20, 0.85, -1.41, 0, 0.34, 0);
  addBox(graphite, 0.36, 0.27, 0.03, -0.20, 0.98, -1.39, 0, 0.34, 0);
  addPlane(codeScreens, 0.32, 0.23, -0.194, 0.98, -1.374, 0, 0.34, 0);

  addBox(metal, 0.036, 0.17, 0.034, 0.64, 0.85, -1.41, 0, -0.28, 0);
  addBox(graphite, 0.36, 0.27, 0.03, 0.64, 0.98, -1.39, 0, -0.28, 0);
  addPlane(codeScreens, 0.32, 0.23, 0.635, 0.98, -1.374, 0, -0.28, 0);

  // Upper wide code display on back wall (`+Z` inward FrontSide planes -> culls cleanly from `-Z`)
  addPlane(graphite, 0.82, 0.41, 0.24, 1.40, -1.80, 0, 0, 0);
  addPlane(violetHdr, 0.82, 0.014, 0.24, 1.188, -1.795, 0, 0, 0);
  addPlane(codeScreens, 0.76, 0.36, 0.24, 1.40, -1.79, 0, 0, 0);

  // Desk Mat, RGB Keyboard, Cat-Paw Wrist Rest, Mouse, Cat-Ear Mug (shifted clear to x=0.78, z=-1.08)
  addBox(metal, 0.72, 0.006, 0.30, 0.26, 0.764, -1.16);
  addBox(graphite, 0.34, 0.02, 0.125, 0.24, 0.778, -1.18);
  addBox(blueHdr, 0.348, 0.007, 0.132, 0.24, 0.771, -1.18);
  addBox(pinkHdr, 0.32, 0.016, 0.055, 0.24, 0.775, -1.07);
  for (let i = 0; i < 4; i++) {
    addSphere(pinkHdr, 0.012, 6, 6, 0.16 + i * 0.052, 0.784, -1.088, 1, 0.5, 1);
  }
  addBox(graphite, 0.06, 0.022, 0.095, 0.50, 0.778, -1.17);
  addBox(pinkHdr, 0.012, 0.008, 0.024, 0.50, 0.788, -1.19);
  // Cat-ear mug cleanly in open glass desk space (`[0.78, 0.799, -1.08]`)
  addCylinder(pinkHdr, 0.034, 0.032, 0.075, 12, 0.78, 0.799, -1.08);
  addCylinder(pinkHdr, 0.002, 0.013, 0.024, 4, 0.758, 0.844, -1.08);
  addCylinder(pinkHdr, 0.002, 0.013, 0.024, 4, 0.802, 0.844, -1.08);

  // Desk Orb Lamp Stand at `[-0.36, 0.761, -1.30]`
  addCylinder(metal, 0.058, 0.068, 0.024, 14, -0.36, 0.773, -1.30);
  addCylinder(violetHdr, 0.062, 0.062, 0.008, 14, -0.36, 0.785, -1.30);

  // ── 7. Cat-Ear Gaming Chair at `[0.28, 0, -0.84]` (seat top strictly y = 0.44) ──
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
  addBox(sofa, 0.4, 0.05, 0.38, 0.28, 0.415, -0.84); // Batched chair seat cushion (`y_top = 0.44`)
  addBox(metal, 0.048, 0.18, 0.03, 0.28, 0.45, -0.66, 0.2, 0, 0);
  addBox(graphite, 0.36, 0.48, 0.044, 0.28, 0.74, -0.64, -0.1, 0, 0);
  addBox(violetHdr, 0.37, 0.014, 0.048, 0.28, 0.98, -0.665, -0.1, 0, 0);
  addCylinder(graphite, 0.004, 0.048, 0.11, 4, 0.15, 1.03, -0.67, -0.1, 0, 0.14);
  addCylinder(graphite, 0.004, 0.048, 0.11, 4, 0.41, 1.03, -0.67, -0.1, 0, -0.14);
  addCylinder(pinkHdr, 0.003, 0.026, 0.065, 4, 0.15, 1.025, -0.685, -0.1, 0, 0.14);
  addCylinder(pinkHdr, 0.003, 0.026, 0.065, 4, 0.41, 1.025, -0.685, -0.1, 0, -0.14);
  addFourPointStar(violetHdr, 0.085, 0.02, 0.35, 0.28, 0.76, -0.614, -0.1, 0, 0);

  // ── 8. Velvet Cat-Ear Sofa (`[-1.28, 0, 0.34]`, seat top strictly y = 0.388) ──
  addBox(sofa, 0.74, 0.38, 0.14, -1.28, 0.28, -0.29);
  addBox(sofa, 0.74, 0.38, 0.14, -1.28, 0.28, 0.97);
  addBox(sofa, 1.18, 0.178, 0.68, -1.24, 0.299, 0.34, 0, Math.PI / 2, 0); // Batched seat cushion
  // Batched sofa backrest (`group(-1.53, 0.5, 0.34, ry=PI/2) -> box(rx=-0.14)`)
  const backGeo = new THREE.BoxGeometry(1.24, 0.44, 0.18);
  applyTransform(backGeo, 0, 0, 0, -0.14, 0, 0);
  applyTransform(backGeo, -1.53, 0.5, 0.34, 0, Math.PI / 2, 0);
  sofa.push(backGeo);

  addBox(violetHdr, 0.62, 0.016, 1.24, -1.26, 0.055, 0.34);
  addCylinder(sofa, 0.005, 0.075, 0.15, 4, -1.53, 0.77, -0.14, 0, Math.PI / 4, -0.12);
  addCylinder(sofa, 0.005, 0.075, 0.15, 4, -1.53, 0.77, 0.82, 0, Math.PI / 4, -0.12);
  addCylinder(pinkHdr, 0.003, 0.042, 0.09, 4, -1.495, 0.765, -0.14, 0, Math.PI / 4, -0.12);
  addCylinder(pinkHdr, 0.003, 0.042, 0.09, 4, -1.495, 0.765, 0.82, 0, Math.PI / 4, -0.12);

  // ── 9. Multi-Tier Cat Climbing Tower (`obs_cat_tower`: `[-2.36..-1.66, -1.32..-0.44]`) ──
  addBox(catTower, 0.56, 0.045, 0.62, -2.02, 0.0225, -0.88);
  addBox(catTower, 0.38, 0.34, 0.38, -2.10, 0.215, -0.72);
  addCylinder(consoleParts, 0.036, 0.036, 0.78, 10, -2.12, 0.64, -1.06);
  addCylinder(consoleParts, 0.032, 0.032, 0.48, 10, -1.84, 0.28, -0.62);
  addBox(catTower, 0.30, 0.036, 0.28, -1.84, 0.52, -0.62);
  addBox(catTower, 0.34, 0.038, 0.34, -1.96, 0.72, -0.94);
  addCylinder(catTower, 0.19, 0.17, 0.07, 16, -2.12, 1.05, -1.06);
  addCylinder(pinkHdr, 0.195, 0.195, 0.012, 16, -2.12, 1.088, -1.06);
  addCylinder(metal, 0.003, 0.003, 0.12, 6, -1.84, 0.64, -0.94);
  addSphere(pinkHdr, 0.022, 8, 8, -1.84, 0.57, -0.94);

  // ── 10. Left Wall Neon Centerpiece: Gemini `✦` + Aurora Wave + Neon Cat Silhouette ──
  addFourPointStar(violetHdr, 0.28, 0.052, 0.25, -2.375, 1.72, 0.34, 0, Math.PI / 2, 0);
  addBox(blueHdr, 0.014, 0.02, 0.26, -2.382, 1.70, 0.04, 0.22, 0, 0);
  addBox(blueHdr, 0.014, 0.02, 0.24, -2.382, 1.74, -0.18, -0.22, 0, 0);
  addBox(pinkHdr, 0.014, 0.02, 0.26, -2.382, 1.70, 0.64, -0.22, 0, 0);
  addBox(pinkHdr, 0.014, 0.02, 0.24, -2.382, 1.74, 0.86, 0.22, 0, 0);
  addBox(pinkHdr, 0.014, 0.12, 0.09, -2.38, 1.86, -0.20);
  addCylinder(pinkHdr, 0.044, 0.044, 0.014, 12, -2.38, 1.95, -0.20, 0, 0, Math.PI / 2);
  addCylinder(pinkHdr, 0.002, 0.016, 0.04, 4, -2.38, 2.00, -0.23);
  addCylinder(pinkHdr, 0.002, 0.016, 0.04, 4, -2.38, 2.00, -0.17);
  addBox(pinkHdr, 0.012, 0.014, 0.09, -2.38, 1.84, -0.12, -0.55, 0, 0);

  // ── 11. Crescent Moon Cat Shelf + Plushie Shelf + SW Console & Star Jars ──
  const moonPts: ReadonlyArray<readonly [number, number, number]> = [
    [2.26, 1.18, 0.55],
    [2.18, 1.12, 0.18],
    [2.08, 1.11, -0.12],
    [1.99, 1.17, -0.52],
    [1.94, 1.28, -1.05],
  ];
  for (const [my, mz, mrot] of moonPts) {
    addBox(consoleParts, 0.14, 0.045, 0.11, -2.30, my, mz, mrot, 0, 0);
  }
  addBox(violetHdr, 0.14, 0.012, 0.11, -2.30, 1.97, 1.25);
  addSphere(sofa, 0.042, 8, 8, -2.29, 2.02, 1.23, 1, 0.75, 1.2);
  addFourPointStar(blueHdr, 0.048, 0.012, 0.3, -2.29, 2.20, 1.32, 0, Math.PI / 2, 0);

  addBox(consoleParts, 0.16, 0.024, 0.36, -2.30, 1.56, 1.24);
  addSphere(pinkHdr, 0.045, 8, 8, -2.28, 1.62, 1.16, 0.9, 1.1, 0.9);
  addSphere(violetHdr, 0.036, 8, 8, -2.28, 1.61, 1.31, 0.9, 1.05, 0.9);

  addBox(consoleParts, 0.36, 0.032, 0.74, -2.18, 0.51, 1.34);
  addBox(consoleParts, 0.36, 0.028, 0.74, -2.18, 0.27, 1.34);
  addBox(consoleParts, 0.36, 0.028, 0.74, -2.18, 0.06, 1.34);
  addBox(consoleParts, 0.36, 0.46, 0.028, -2.18, 0.28, 0.985);
  addBox(consoleParts, 0.36, 0.46, 0.028, -2.18, 0.28, 1.695);
  addBox(graphite, 0.02, 0.46, 0.72, -2.35, 0.28, 1.34);
  addBox(graphite, 0.12, 0.04, 0.22, -2.14, 0.31, 1.22);
  addBox(blueHdr, 0.06, 0.02, 0.12, -2.12, 0.33, 1.22);
  addBox(pinkHdr, 0.14, 0.035, 0.16, -2.14, 0.10, 1.44);

  addCylinder(glass, 0.055, 0.055, 0.14, 12, -2.16, 0.595, 1.18);
  addCylinder(metal, 0.044, 0.044, 0.016, 12, -2.16, 0.67, 1.18);
  addFourPointStar(blueHdr, 0.036, 0.01, 0.5, -2.16, 0.59, 1.18, 0, Math.PI / 4, 0);
  addCylinder(glass, 0.052, 0.052, 0.13, 12, -2.20, 0.59, 1.46);
  addCylinder(metal, 0.042, 0.042, 0.016, 12, -2.20, 0.66, 1.46);
  addFourPointStar(pinkHdr, 0.034, 0.01, 0.5, -2.20, 0.585, 1.46, 0, -Math.PI / 4, 0);

  addBox(graphite, 0.08, 0.065, 0.64, -2.33, 0.84, 1.34);
  addBox(violetHdr, 0.014, 0.014, 0.60, -2.288, 0.84, 1.34);

  // ── 12. Door-Side Holo Visualizer Frame (`[2.34, 1.48, 0.56]`, pure `-X` FrontSide planes) ──
  addPlane(metal, 1.44, 0.86, 2.34, 1.48, 0.56, 0, -Math.PI / 2, 0);
  addPlane(blueHdr, 0.018, 0.8, 2.332, 1.48, -0.14, 0, -Math.PI / 2, 0);
  addPlane(pinkHdr, 0.018, 0.8, 2.332, 1.48, 1.26, 0, -Math.PI / 2, 0);

  // ── 13. Back Wall Floating Desk Holo Frames (`+Z` inward FrontSide planes) ──
  addPlane(blueHdr, 0.27, 0.27, -0.36, 1.42, -1.824, 0, 0, 0);
  addPlane(violetHdr, 0.27, 0.27, 0.84, 1.42, -1.824, 0, 0, 0);
  addPlane(metal, 0.72, 0.52, 1.46, 1.56, -1.83, 0, 0, 0);
  addPlane(pinkHdr, 0.68, 0.014, 1.46, 1.298, -1.82, 0, 0, 0);

  const wallsShell = mergeAndDispose(walls);
  const ceilingShell = mergeAndDispose(ceilings);
  const staticContactShadows = mergeAndDispose(staticShadows);
  const codeMonitorScreens = mergeAndDispose(codeScreens);
  const titaniumMetal = mergeAndDispose(metal);
  const darkGraphite = mergeAndDispose(graphite);
  const inwardBaseboards = mergeAndDispose(baseboards);
  const astralBlueHdrAccents = mergeAndDispose(blueHdr);
  const astralVioletHdrAccents = mergeAndDispose(violetHdr);
  const astralPinkHdrAccents = mergeAndDispose(pinkHdr);
  const cofferBeams = mergeAndDispose(coffers);
  const dynamicNeonCoves = mergeAndDispose(neonCoves);
  const sofaVelvet = mergeAndDispose(sofa);
  const catTowerPlush = mergeAndDispose(catTower);
  const woodConsole = mergeAndDispose(consoleParts);
  const frostedGlass = mergeAndDispose(glass);
  const cyberPlantLeaves = mergeAndDispose(plantLeaves);

  const fairy = buildFairyStringLights();
  const pcFanStar = buildPcFanStarGeometry();

  return {
    wallsShell,
    ceilingShell,
    staticContactShadows,
    codeMonitorScreens,
    titaniumMetal,
    darkGraphite,
    inwardBaseboards,
    astralBlueHdrAccents,
    astralVioletHdrAccents,
    astralPinkHdrAccents,
    cofferBeams,
    dynamicNeonCoves,
    sofaVelvet,
    catTowerPlush,
    woodConsole,
    frostedGlass,
    cyberPlantLeaves,
    fairyCord: fairy.cordGeo,
    pcFanStar,
    fairyBulbPositions: fairy.bulbPositions,
    dispose() {
      wallsShell.dispose();
      ceilingShell.dispose();
      staticContactShadows.dispose();
      codeMonitorScreens.dispose();
      titaniumMetal.dispose();
      darkGraphite.dispose();
      inwardBaseboards.dispose();
      astralBlueHdrAccents.dispose();
      astralVioletHdrAccents.dispose();
      astralPinkHdrAccents.dispose();
      cofferBeams.dispose();
      dynamicNeonCoves.dispose();
      sofaVelvet.dispose();
      catTowerPlush.dispose();
      woodConsole.dispose();
      frostedGlass.dispose();
      cyberPlantLeaves.dispose();
      fairy.cordGeo.dispose();
      pcFanStar.dispose();
    },
  };
}
