import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIVE2D_ASSET_SETS } from '@neeko/live2d';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../../../public');
const ANIMATIONS_DIR = path.join(PUBLIC_DIR, 'animations');
const BASIS_DIR = path.join(PUBLIC_DIR, 'basis');
const MODELS_DIR = path.join(PUBLIC_DIR, 'models');
const LIVE2D_ASSETS_DIR = path.join(PUBLIC_DIR, 'neeko-assets');
const NEEKO_VRM_PATH = path.join(MODELS_DIR, 'neeko.vrm');
const NEEKO_G4_VRM_PATH = path.join(MODELS_DIR, 'neeko_g4_v1.vrm');
const NEEKO_G7_VRM_PATH = path.join(MODELS_DIR, 'neeko_g4_v2.vrm');
const NEEKO_V3_VRM_PATH = path.join(MODELS_DIR, 'neeko_v3.vrm');
const NEEKO_G4_FACE_SHADOW_MASK_PATH = path.join(MODELS_DIR, 'neeko_g4_face_shadow_mask.png');
const NEEKO_G7_SIDECARS = [
  'neeko_face_brow_mask.png',
  'neeko_face_sdf_g7.png',
  'neeko_hair_shift_map.png',
  'neeko_upper_ilm.png',
  'neeko_lower_ilm.png',
] as const;
const ANIMATIONS_MANIFEST_PATH = path.join(ANIMATIONS_DIR, 'manifest.json');
const FILLERS_MANIFEST_PATH = path.join(PUBLIC_DIR, 'audio/fillers/manifest.json');
const FOLEY_MANIFEST_PATH = path.join(PUBLIC_DIR, 'audio/foley/manifest.json');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK_TYPE = 0x4e4f534a; // 'JSON'
const BIN_CHUNK_TYPE = 0x004e4942; // 'BIN\0'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KTX2_IDENTIFIER = Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_FACE_MORPH_TARGETS = 37;
const MIN_TOTAL_MORPH_TARGETS = 37;

const SECONDARY_BONE_PATTERN = /(J_Sec_|CoatSkirt|SpringBone|Hair\d|Bust|Skirt|Ribbon)/i;
const REQUIRED_HUMANOID_BONES = ['hips', 'spine', 'head'] as const;

interface FillerManifestEntry {
  id: string;
  durationMs: number;
  audioUrl: string;
  byteLength: number;
}

function hash8(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

interface GlbSparseAccessor {
  count: number;
  indices?: { bufferView: number; byteOffset?: number; componentType: number };
  values?: { bufferView: number; byteOffset?: number };
}

interface GlbAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4';
  sparse?: GlbSparseAccessor;
}

interface GlbBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GlbImage {
  name?: string;
  mimeType?: string;
  bufferView?: number;
}

interface GlbMesh {
  name?: string;
  primitives?: Array<{
    targets?: Array<{ POSITION?: number }>;
  }>;
}

interface GlbJson {
  asset?: { version?: string };
  nodes?: Array<{ name?: string; children?: number[] }>;
  meshes?: GlbMesh[];
  skins?: Array<{ joints?: number[]; inverseBindMatrices?: number }>;
  materials?: Array<{ name?: string }>;
  images?: GlbImage[];
  textures?: Array<{
    source?: number;
    extensions?: {
      KHR_texture_basisu?: { source?: number };
    };
  }>;
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: {
    VRMC_vrm?: {
      specVersion?: string;
      meta?: {
        thumbnailImage?: number;
        name?: string;
        version?: string;
        authors?: string[];
        allowRedistribution?: boolean;
        modification?: string;
        avatarPermission?: string;
        commercialUsage?: string;
        creditNotation?: string;
      };
      humanoid?: {
        humanBones?: Record<string, { node?: number }>;
      };
      expressions?: {
        preset?: Record<string, unknown>;
        custom?: Record<string, unknown>;
      };
    };
    VRMC_springBone?: unknown;
    VRMC_vrm_animation?: {
      specVersion?: string;
      humanoid?: {
        humanBones?: Record<string, { node?: number }>;
      };
    };
  };
  accessors?: GlbAccessor[];
  bufferViews?: GlbBufferView[];
  animations?: Array<{
    channels?: Array<{
      sampler: number;
      target: { node?: number; path?: string };
    }>;
    samplers?: Array<{
      input: number;
      output: number;
      interpolation?: string;
    }>;
  }>;
}

interface ParsedImageHeader {
  format: 'png' | 'jpeg' | 'ktx2';
  width: number;
  height: number;
  levelCount: number;
}

function parseImageHeader(bytes: Buffer): ParsedImageHeader {
  if (bytes.byteLength >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return {
      format: 'png',
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
      levelCount: 1,
    };
  }
  if (bytes.byteLength >= 48 && bytes.subarray(0, 12).equals(KTX2_IDENTIFIER)) {
    return {
      format: 'ktx2',
      width: bytes.readUInt32LE(20),
      height: bytes.readUInt32LE(24),
      levelCount: Math.max(1, bytes.readUInt32LE(40)),
    };
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 1 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset]!;
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > bytes.byteLength) break;
      const segLen = bytes.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > bytes.byteLength) break;
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) && segLen >= 7) {
        return { format: 'jpeg', width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3), levelCount: 1 };
      }
      offset += segLen;
    }
    throw new Error('JPEG image missing SOF0/SOF2 dimensions');
  }
  throw new Error(`Unsupported embedded image header (magic=${bytes.subarray(0, 8).toString('hex')})`);
}

function estimateImageGpuVramBytes(header: ParsedImageHeader): number {
  const bytesPerTexel = header.format === 'ktx2' ? 1 : 4;
  return Math.round(header.width * header.height * bytesPerTexel * (4 / 3));
}

interface ParsedGlb {
  json: GlbJson;
  bin: Buffer;
}

function parseGlb(filePath: string): ParsedGlb {
  const buf = fs.readFileSync(filePath);
  expect(buf.byteLength).toBeGreaterThanOrEqual(20);
  expect(buf.readUInt32LE(0)).toBe(GLB_MAGIC);
  expect(buf.readUInt32LE(4)).toBe(2);
  expect(buf.readUInt32LE(8)).toBeLessThanOrEqual(buf.byteLength);

  let offset = 12;
  let json: GlbJson | null = null;
  let bin = Buffer.alloc(0);

  while (offset + 8 <= buf.byteLength) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    expect(dataEnd).toBeLessThanOrEqual(buf.byteLength);

    if (chunkType === JSON_CHUNK_TYPE) {
      json = JSON.parse(buf.subarray(dataStart, dataEnd).toString('utf8')) as GlbJson;
    } else if (chunkType === BIN_CHUNK_TYPE) {
      bin = buf.subarray(dataStart, dataEnd);
    }
    offset = dataEnd;
  }

  if (!json) {
    throw new Error(`Missing JSON chunk in ${filePath}`);
  }
  return { json, bin };
}

function componentCountForType(type: GlbAccessor['type']): number {
  switch (type) {
    case 'SCALAR':
      return 1;
    case 'VEC2':
      return 2;
    case 'VEC3':
      return 3;
    case 'VEC4':
      return 4;
    case 'MAT4':
      return 16;
  }
}

function readFloat32Accessor(parsed: ParsedGlb, accessorIndex: number): Float32Array {
  const accessor = parsed.json.accessors?.[accessorIndex];
  if (!accessor) {
    throw new Error(`Missing accessor ${accessorIndex}`);
  }
  expect(accessor.componentType).toBe(5126);
  const numComponents = componentCountForType(accessor.type);
  const bv = parsed.json.bufferViews?.[accessor.bufferView ?? -1];
  if (!bv) {
    throw new Error(`Missing bufferView for accessor ${accessorIndex}`);
  }
  const baseOffset = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = bv.byteStride ?? numComponents * 4;
  const out = new Float32Array(accessor.count * numComponents);
  for (let i = 0; i < accessor.count; i++) {
    const elemOffset = baseOffset + i * stride;
    for (let c = 0; c < numComponents; c++) {
      out[i * numComponents + c] = parsed.bin.readFloatLE(elemOffset + c * 4);
    }
  }
  return out;
}

function validateSparseMorphAccessors(parsed: ParsedGlb): number {
  let sparseCount = 0;
  const bufferViews = parsed.json.bufferViews ?? [];
  const accessors = parsed.json.accessors ?? [];
  for (const mesh of parsed.json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      for (const target of primitive.targets ?? []) {
        const accessor = accessors[target.POSITION ?? -1];
        if (!accessor || !accessor.sparse || accessor.sparse.count <= 0) continue;
        sparseCount++;
        const sparse = accessor.sparse;
        expect(sparse.count).toBeLessThanOrEqual(accessor.count);
        expect(accessor.type).toBe('VEC3');
        expect(accessor.componentType).toBe(5126);
        const idxInfo = sparse.indices;
        const valInfo = sparse.values;
        expect(idxInfo).toBeDefined();
        expect(valInfo).toBeDefined();
        const idxBv = bufferViews[idxInfo!.bufferView ?? -1];
        const valBv = bufferViews[valInfo!.bufferView ?? -1];
        expect(idxBv).toBeDefined();
        expect(valBv).toBeDefined();
        expect(idxInfo!.componentType).toBe(5123);
        const idxStart = (idxBv!.byteOffset ?? 0) + (idxInfo!.byteOffset ?? 0);
        const valStart = (valBv!.byteOffset ?? 0) + (valInfo!.byteOffset ?? 0);
        expect(idxStart + sparse.count * 2).toBeLessThanOrEqual(parsed.bin.byteLength);
        expect(valStart + sparse.count * 12).toBeLessThanOrEqual(parsed.bin.byteLength);
        let previous = -1;
        for (let i = 0; i < sparse.count; i++) {
          const index = parsed.bin.readUInt16LE(idxStart + i * 2);
          expect(index).toBeGreaterThan(previous);
          expect(index).toBeLessThan(accessor.count);
          previous = index;
        }
      }
    }
  }
  return sparseCount;
}

function hasNodeNamed(parsed: ParsedGlb, name: string): boolean {
  return (parsed.json.nodes ?? []).some((node) => node.name === name);
}

function assertEarBoneRig(parsed: ParsedGlb, expectedJointCount: number): void {
  const skin = parsed.json.skins?.[0];
  expect(skin?.joints).toHaveLength(expectedJointCount);
  const joints = skin?.joints ?? [];
  const nodes = parsed.json.nodes ?? [];
  const headNode = parsed.json.extensions?.VRMC_vrm?.humanoid?.humanBones?.head?.node;
  expect(typeof headNode).toBe('number');
  for (const name of ['LeftCatEar_Base', 'RightCatEar_Base']) {
    const index = nodes.findIndex((node) => node.name === name);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(joints).toContain(index);
    expect(nodes[headNode!]?.children).toContain(index);
  }
  const inverseBind = parsed.json.accessors?.[skin?.inverseBindMatrices ?? -1];
  expect(inverseBind).toBeDefined();
  expect(inverseBind?.type).toBe('MAT4');
  expect(inverseBind?.count).toBe(joints.length);
}

function quaternionErrorDeg(
  q0: readonly [number, number, number, number],
  q1: readonly [number, number, number, number],
): number {
  const dot = Math.abs(q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3]);
  const clamped = Math.min(1, Math.max(-1, dot));
  return ((2 * Math.acos(clamped)) * 180) / Math.PI;
}

describe('Baked filler manifest integrity', () => {
  it('ships >= 20 fillers with `?v=<8-char content hash>` URLs matching on-disk PCM bytes', () => {
    const manifest = JSON.parse(
      fs.readFileSync(FILLERS_MANIFEST_PATH, 'utf8'),
    ) as FillerManifestEntry[];
    expect(manifest.length).toBeGreaterThanOrEqual(20);

    for (const entry of manifest) {
      expect(entry.audioUrl).toMatch(/^\/audio\/fillers\/[a-z0-9_]+\.pcm\?v=[0-9a-f]{8}$/);
      expect(entry.durationMs).toBeGreaterThanOrEqual(400);
      expect(entry.durationMs).toBeLessThan(6_000);

      const pcmPath = path.join(PUBLIC_DIR, entry.audioUrl.replace(/^\//, '').split('?')[0]!);
      const bytes = fs.readFileSync(pcmPath);
      expect(entry.byteLength).toBe(bytes.byteLength);
      expect(entry.audioUrl.split('?v=')[1]).toBe(hash8(bytes));
    }
  });

  it('validates optional foley manifest entries when present', () => {
    if (!fs.existsSync(FOLEY_MANIFEST_PATH)) return;
    const manifest = JSON.parse(
      fs.readFileSync(FOLEY_MANIFEST_PATH, 'utf8'),
    ) as FillerManifestEntry[];
    expect(manifest.length).toBeGreaterThan(0);

    for (const entry of manifest) {
      expect(entry.audioUrl).toMatch(/^\/audio\/foley\/[a-z0-9_]+\.pcm\?v=[0-9a-f]{8}$/);
      expect(entry.durationMs).toBeGreaterThanOrEqual(150);
      expect(entry.durationMs).toBeLessThan(3_000);

      const pcmPath = path.join(PUBLIC_DIR, entry.audioUrl.replace(/^\//, '').split('?')[0]!);
      const bytes = fs.readFileSync(pcmPath);
      expect(entry.byteLength).toBe(bytes.byteLength);
      expect(entry.audioUrl.split('?v=')[1]).toBe(hash8(bytes));
    }
  });
});

describe('VRMA purity and loop integrity', () => {
  const vrmaFiles = fs
    .readdirSync(ANIMATIONS_DIR)
    .filter((name) => name.toLowerCase().endsWith('.vrma'))
    .sort();

  const manifest = JSON.parse(fs.readFileSync(ANIMATIONS_MANIFEST_PATH, 'utf8')) as {
    slots?: Record<string, { url: string; loop: boolean }>;
  };

  it('finds VRMA files in public/animations/', () => {
    expect(vrmaFiles.length).toBeGreaterThanOrEqual(8);
  });

  for (const fileName of vrmaFiles) {
    const fullPath = path.join(ANIMATIONS_DIR, fileName);
    const slotKey = fileName.replace(/\.vrma$/i, '');
    const slotMeta = manifest.slots?.[slotKey];
    const isRetargetedSlot = fileName !== 'wave.vrma';

    it(`${fileName} is a valid GLB with VRMC_vrm_animation`, () => {
      const parsed = parseGlb(fullPath);
      expect(parsed.json.asset?.version).toBe('2.0');
      expect(parsed.json.extensionsUsed ?? []).toContain('VRMC_vrm_animation');

      const vrmaExt = parsed.json.extensions?.VRMC_vrm_animation;
      expect(vrmaExt?.specVersion).toBe('1.0');
      const humanBones = vrmaExt?.humanoid?.humanBones ?? {};
      for (const reqBone of REQUIRED_HUMANOID_BONES) {
        expect(typeof humanBones[reqBone]?.node).toBe('number');
      }

      const anim = parsed.json.animations?.[0];
      expect(anim).toBeDefined();
      expect((anim?.channels ?? []).length).toBeGreaterThan(0);
    });

    if (isRetargetedSlot) {
      it(`${fileName} contains zero J_Sec_*/CoatSkirt/hair/springbone tracks`, () => {
        const parsed = parseGlb(fullPath);
        const humanBones = parsed.json.extensions?.VRMC_vrm_animation?.humanoid?.humanBones ?? {};
        const humanoidNodeSet = new Set<number>(
          Object.values(humanBones)
            .map((entry) => entry.node)
            .filter((idx): idx is number => typeof idx === 'number'),
        );

        const channels = parsed.json.animations?.[0]?.channels ?? [];
        for (const ch of channels) {
          const targetNode = ch.target.node;
          expect(typeof targetNode).toBe('number');
          const nodeName = parsed.json.nodes?.[targetNode!]?.name ?? '';
          expect(nodeName).not.toMatch(SECONDARY_BONE_PATTERN);
          expect(humanoidNodeSet.has(targetNode!)).toBe(true);
        }
      });
    }

    if (slotMeta?.loop) {
      it(`${fileName} looping clip has < 2° start-vs-end error and minimal horizontal Hips drift`, () => {
        const parsed = parseGlb(fullPath);
        const anim = parsed.json.animations?.[0]!;
        const samplers = anim.samplers ?? [];
        const channels = anim.channels ?? [];
        const humanBones = parsed.json.extensions?.VRMC_vrm_animation?.humanoid?.humanBones ?? {};
        const hipsNode = humanBones.hips?.node;

        for (const ch of channels) {
          const sampler = samplers[ch.sampler]!;
          const values = readFloat32Accessor(parsed, sampler.output);

          if (ch.target.path === 'rotation') {
            expect(values.length).toBeGreaterThanOrEqual(8);
            const last = values.length - 4;
            const errDeg = quaternionErrorDeg(
              [values[0]!, values[1]!, values[2]!, values[3]!],
              [values[last]!, values[last + 1]!, values[last + 2]!, values[last + 3]!],
            );
            expect(errDeg).toBeLessThan(2.0);
          }

          if (ch.target.path === 'translation' && ch.target.node === hipsNode) {
            expect(values.length).toBeGreaterThanOrEqual(6);
            const last = values.length - 3;
            const endDriftXZ = Math.hypot(values[last]! - values[0]!, values[last + 2]! - values[2]!);
            expect(endDriftXZ).toBeLessThan(0.01);

            let maxExtentXZ = 0;
            for (let i = 0; i < values.length; i += 3) {
              const r = Math.hypot(values[i]!, values[i + 2]!);
              if (r > maxExtentXZ) maxExtentXZ = r;
            }
            expect(maxExtentXZ).toBeLessThan(0.08);
          }
        }
      });
    }
  }
});

describe('VRM KTX2 runtime & GPU VRAM budget guard', () => {
  it('ships BasisU transcoder assets under public/basis/ for KTX2Loader', () => {
    const jsPath = path.join(BASIS_DIR, 'basis_transcoder.js');
    const wasmPath = path.join(BASIS_DIR, 'basis_transcoder.wasm');
    expect(fs.existsSync(jsPath)).toBe(true);
    expect(fs.existsSync(wasmPath)).toBe(true);
    expect(fs.statSync(jsPath).size).toBeGreaterThan(10_000);
    expect(fs.statSync(wasmPath).size).toBeGreaterThan(100_000);
  });

  it('parses both PNG and KTX2 headers and computes deterministic GPU VRAM', () => {
    const fakePng = Buffer.alloc(32);
    PNG_SIGNATURE.copy(fakePng, 0);
    fakePng.writeUInt32BE(256, 16);
    fakePng.writeUInt32BE(256, 20);
    const pngHdr = parseImageHeader(fakePng);
    expect(pngHdr).toEqual({ format: 'png', width: 256, height: 256, levelCount: 1 });
    expect(estimateImageGpuVramBytes(pngHdr)).toBe(Math.round(256 * 256 * 4 * (4 / 3)));

    const fakeKtx2 = Buffer.alloc(48);
    KTX2_IDENTIFIER.copy(fakeKtx2, 0);
    fakeKtx2.writeUInt32LE(1024, 20);
    fakeKtx2.writeUInt32LE(512, 24);
    fakeKtx2.writeUInt32LE(11, 40);
    const ktxHdr = parseImageHeader(fakeKtx2);
    expect(ktxHdr).toEqual({ format: 'ktx2', width: 1024, height: 512, levelCount: 11 });
    expect(estimateImageGpuVramBytes(ktxHdr)).toBe(Math.round(1024 * 512 * 1 * (4 / 3)));

    const fakeJpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x00, 0x08, 0x00, 0x03, 0x01, 0x22, 0x00,
      0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
    ]);
    const jpgHdr = parseImageHeader(fakeJpeg);
    expect(jpgHdr).toEqual({ format: 'jpeg', width: 2048, height: 1024, levelCount: 1 });
    expect(estimateImageGpuVramBytes(jpgHdr)).toBe(Math.round(2048 * 1024 * 4 * (4 / 3)));
  });

  it('verifies VRM 1.0 extensions, valid images, and morph target non-regression on neeko.vrm', () => {
    if (!fs.existsSync(NEEKO_VRM_PATH)) return;

    const parsed = parseGlb(NEEKO_VRM_PATH);
    const extensionsUsed = parsed.json.extensionsUsed ?? [];
    expect(extensionsUsed).toContain('VRMC_vrm');
    expect(extensionsUsed).toContain('VRMC_materials_mtoon');
    expect(extensionsUsed).toContain('VRMC_springBone');
    expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
    expect(parsed.json.extensions?.VRMC_springBone).toBeDefined();

    const images = parsed.json.images ?? [];
    expect(images.length).toBeGreaterThanOrEqual(4);

    let totalVramBytes = 0;
    let ktx2Count = 0;
    for (let i = 0; i < images.length; i++) {
      const img = images[i]!;
      const bv = parsed.json.bufferViews?.[img.bufferView ?? -1];
      expect(bv).toBeDefined();
      const start = bv!.byteOffset ?? 0;
      const bytes = parsed.bin.subarray(start, start + bv!.byteLength);
      const header = parseImageHeader(bytes);
      expect(header.width).toBeGreaterThan(0);
      expect(header.height).toBeGreaterThan(0);

      if (header.format === 'ktx2') {
        ktx2Count++;
        expect(img.mimeType).toBe('image/ktx2');
        expect(header.levelCount).toBeGreaterThanOrEqual(1);
      } else if (header.format === 'jpeg') {
        expect(img.mimeType).toBe('image/jpeg');
      } else {
        expect(img.mimeType).toBe('image/png');
      }

      if (i === parsed.json.extensions?.VRMC_vrm?.meta?.thumbnailImage) {
        expect(header.width).toBeLessThanOrEqual(256);
        expect(header.height).toBeLessThanOrEqual(256);
      }

      totalVramBytes += estimateImageGpuVramBytes(header);
    }

    if (ktx2Count > 0) {
      expect(extensionsUsed).toContain('KHR_texture_basisu');
    }
    expect(totalVramBytes).toBeGreaterThan(0);

    const meshes = parsed.json.meshes ?? [];
    let totalMorphTargets = 0;
    let maxFaceMorphTargets = 0;
    for (const mesh of meshes) {
      const count = mesh.primitives?.[0]?.targets?.length ?? 0;
      totalMorphTargets += count;
      if (/face|head/i.test(mesh.name ?? '')) {
        maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
      }
    }
    expect(maxFaceMorphTargets).toBeGreaterThanOrEqual(MIN_FACE_MORPH_TARGETS);
    expect(totalMorphTargets).toBeGreaterThanOrEqual(MIN_TOTAL_MORPH_TARGETS);
  });

  it('verifies G4 production assets (neeko_g4_face_shadow_mask.png and neeko_g4_v1.vrm if present)', () => {
    expect(fs.existsSync(NEEKO_G4_FACE_SHADOW_MASK_PATH)).toBe(true);
    const maskHeader = parseImageHeader(fs.readFileSync(NEEKO_G4_FACE_SHADOW_MASK_PATH));
    expect(maskHeader.format).toBe('png');
    expect(maskHeader.width).toBeGreaterThan(0);
    expect(maskHeader.height).toBeGreaterThan(0);
    if (!fs.existsSync(NEEKO_G4_VRM_PATH)) return;
    const parsed = parseGlb(NEEKO_G4_VRM_PATH);
    const extensionsUsed = parsed.json.extensionsUsed ?? [];
    expect(extensionsUsed).toContain('VRMC_vrm');
    expect(extensionsUsed).toContain('KHR_texture_basisu');
    expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
    let maxFaceMorphTargets = 0;
    for (const mesh of parsed.json.meshes ?? []) {
      const count = mesh.primitives?.[0]?.targets?.length ?? 0;
      if (/face|head/i.test(mesh.name ?? '')) maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
    }
    expect(maxFaceMorphTargets).toBeGreaterThanOrEqual(MIN_FACE_MORPH_TARGETS);
    const materialNames = new Set((parsed.json.materials ?? []).map((m) => m.name ?? ''));
    expect(materialNames.has('Neeko_Eye_Iris')).toBe(true);
    expect(materialNames.has('Neeko_Eye_Cornea')).toBe(true);
    expect(materialNames.has('Neeko_Hair_Bangs')).toBe(true);
  });

  it('verifies G7 production sidecars and neeko_g4_v2.vrm (if present)', () => {
    for (const fileName of NEEKO_G7_SIDECARS) {
      const sidecarPath = path.join(MODELS_DIR, fileName);
      expect(fs.existsSync(sidecarPath)).toBe(true);
      const header = parseImageHeader(fs.readFileSync(sidecarPath));
      expect(header.format).toBe('png');
      expect(header.width).toBeGreaterThanOrEqual(512);
      expect(header.height).toBeGreaterThanOrEqual(512);
    }
    if (!fs.existsSync(NEEKO_G7_VRM_PATH)) return;
    const parsed = parseGlb(NEEKO_G7_VRM_PATH);
    const extensionsUsed = parsed.json.extensionsUsed ?? [];
    expect(extensionsUsed).toContain('VRMC_vrm');
    expect(extensionsUsed).toContain('KHR_texture_basisu');
    expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.version).toBe('1.0.0');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.authors).toEqual(['cs1lion']);
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.allowRedistribution).toBe(true);
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.modification).toBe('allowModificationRedistribution');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.avatarPermission).toBe('everyone');
    let maxFaceMorphTargets = 0;
    for (const mesh of parsed.json.meshes ?? []) {
      const count = mesh.primitives?.[0]?.targets?.length ?? 0;
      if (/face|head/i.test(mesh.name ?? '')) maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
    }
    expect(maxFaceMorphTargets).toBeGreaterThanOrEqual(MIN_FACE_MORPH_TARGETS);
    const materialNames = new Set((parsed.json.materials ?? []).map((m) => m.name ?? ''));
    expect(materialNames.has('Neeko_Eye_Iris')).toBe(true);
    expect(materialNames.has('Neeko_Eye_Cornea')).toBe(true);
    expect(materialNames.has('Neeko_Hair_Bangs')).toBe(true);
    expect(materialNames.has('Mat_Sclera')).toBe(true);
    expect(materialNames.has('Mat_LipRim')).toBe(true);
  });

  it('verifies the Neeko v3 production VRM (neeko_v3.vrm if present)', () => {
    if (!fs.existsSync(NEEKO_V3_VRM_PATH)) return;
    const parsed = parseGlb(NEEKO_V3_VRM_PATH);
    const extensionsUsed = parsed.json.extensionsUsed ?? [];
    expect(extensionsUsed).toContain('VRMC_vrm');
    expect(extensionsUsed).toContain('VRMC_materials_mtoon');
    expect(extensionsUsed).toContain('VRMC_springBone');
    expect(extensionsUsed).toContain('KHR_texture_basisu');
    expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.name).toBe('Neeko v3 · Cream Celestial Cat-Girl');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.version).toBe('1.0.0');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.authors).toEqual(['cs1lion']);
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.allowRedistribution).toBe(true);
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.modification).toBe('allowModificationRedistribution');
    expect(parsed.json.extensions?.VRMC_vrm?.meta?.avatarPermission).toBe('everyone');

    const humanBones = Object.keys(parsed.json.extensions?.VRMC_vrm?.humanoid?.humanBones ?? {});
    expect(humanBones.length).toBe(54);
    const presets = Object.keys(parsed.json.extensions?.VRMC_vrm?.expressions?.preset ?? {});
    const customs = Object.keys(parsed.json.extensions?.VRMC_vrm?.expressions?.custom ?? {});
    expect(presets.length).toBe(18);
    expect(customs.length).toBe(47);
    expect(customs).toEqual(expect.arrayContaining(['pout', 'smirk', 'shy', 'joy_soft', 'thinking']));

    const images = parsed.json.images ?? [];
    expect(images.length).toBe(4);
    expect(images.map((img) => img.name)).toEqual([
      'upper_body_basecolor',
      'lower_body_basecolor',
      'head_basecolor',
      'hair_basecolor',
    ]);
    for (const img of images) {
      const bv = parsed.json.bufferViews?.[img.bufferView ?? -1];
      expect(bv).toBeDefined();
      const bytes = parsed.bin.subarray(bv!.byteOffset ?? 0, (bv!.byteOffset ?? 0) + bv!.byteLength);
      const header = parseImageHeader(bytes);
      expect(header.width).toBeGreaterThan(0);
      expect(header.height).toBeGreaterThan(0);
      expect(img.mimeType).toBe('image/ktx2');
    }

    const meshes = parsed.json.meshes ?? [];
    let totalMorphTargets = 0;
    let maxFaceMorphTargets = 0;
    for (const mesh of meshes) {
      const count = mesh.primitives?.[0]?.targets?.length ?? 0;
      totalMorphTargets += count;
      if (/face|head/i.test(mesh.name ?? '')) {
        maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
      }
    }
    expect(maxFaceMorphTargets).toBe(26);
    expect(totalMorphTargets).toBe(26);

    const materialNames = (parsed.json.materials ?? []).map((m) => m.name ?? '');
    expect(materialNames.length).toBe(4);
    expect(materialNames).toEqual([
      'Neeko_V3_Cloth_Bodice',
      'Neeko_V3_Cloth_Skirt',
      'Neeko_V3_Face_Skin',
      'Neeko_V3_Hair',
    ]);
  });

  describe('optimized dual-VRM candidates (optional local bake output)', () => {
    const REPO_ROOT = path.resolve(__dirname, '../../../../..');
    const CANDIDATE_DIR = path.join(REPO_ROOT, '.eval-results/dual-vrm/release');
    const CANDIDATE_V3 = path.join(REPO_ROOT, '.eval-results/dual-vrm/final/neeko_v3.vrm');
    const CANDIDATE_G7 = path.join(CANDIDATE_DIR, 'neeko_g4_v2.vrm');

    it('verifies the optimized v3 candidate: KTX2 mips, material roles, sparse morphs, ear rig, and owner-approved license', () => {
      if (!fs.existsSync(CANDIDATE_V3)) return;
      const parsed = parseGlb(CANDIDATE_V3);
      const extensionsUsed = parsed.json.extensionsUsed ?? [];
      expect(extensionsUsed).toContain('VRMC_vrm');
      expect(extensionsUsed).toContain('VRMC_materials_mtoon');
      expect(extensionsUsed).toContain('VRMC_springBone');
      expect(extensionsUsed).toContain('KHR_texture_basisu');
      expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.name).toBe('Neeko v3 · Cream Celestial Cat-Girl');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.version).toBe('1.0.0');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.authors).toEqual(['cs1lion']);
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.allowRedistribution).toBe(true);
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.modification).toBe('allowModificationRedistribution');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.avatarPermission).toBe('everyone');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.commercialUsage).toBe('personalNonProfit');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.creditNotation).toBe('required');

      const humanBones = Object.keys(parsed.json.extensions?.VRMC_vrm?.humanoid?.humanBones ?? {});
      expect(humanBones.length).toBe(54);
      const presets = Object.keys(parsed.json.extensions?.VRMC_vrm?.expressions?.preset ?? {});
      const customs = Object.keys(parsed.json.extensions?.VRMC_vrm?.expressions?.custom ?? {});
      expect(presets.length).toBe(18);
      expect(customs.length).toBe(47);

      assertEarBoneRig(parsed, 131);

      const images = parsed.json.images ?? [];
      expect(images.map((image) => image.name)).toEqual([
        'upper_body_basecolor',
        'lower_body_basecolor',
        'head_basecolor',
        'hair_basecolor',
      ]);
      for (const img of images) {
        const bv = parsed.json.bufferViews?.[img.bufferView ?? -1];
        expect(bv).toBeDefined();
        const bytes = parsed.bin.subarray(bv!.byteOffset ?? 0, (bv!.byteOffset ?? 0) + bv!.byteLength);
        const header = parseImageHeader(bytes);
        expect(header.format).toBe('ktx2');
        expect(header.width).toBeGreaterThanOrEqual(2048);
        expect(header.height).toBe(header.width);
        expect(header.levelCount).toBeGreaterThanOrEqual(10);
        expect(img.mimeType).toBe('image/ktx2');
      }

      const meshes = parsed.json.meshes ?? [];
      let totalMorphTargets = 0;
      let maxFaceMorphTargets = 0;
      for (const mesh of meshes) {
        const count = mesh.primitives?.[0]?.targets?.length ?? 0;
        totalMorphTargets += count;
        if (/face|head/i.test(mesh.name ?? '')) {
          maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
        }
      }
      expect(maxFaceMorphTargets).toBe(26);
      expect(totalMorphTargets).toBe(26);
      expect(validateSparseMorphAccessors(parsed)).toBe(26);

      const materialNames = (parsed.json.materials ?? []).map((m) => m.name ?? '');
      expect(materialNames).toEqual([
        'Neeko_V3_Cloth_Bodice',
        'Neeko_V3_Cloth_Skirt',
        'Neeko_V3_Face_Skin',
        'Neeko_V3_Hair',
      ]);
    });

    it('verifies the optimized G7 candidate: ear rig, sparse morphs, materials, and owner-approved license', () => {
      if (!fs.existsSync(CANDIDATE_G7)) return;
      const parsed = parseGlb(CANDIDATE_G7);
      const extensionsUsed = parsed.json.extensionsUsed ?? [];
      expect(extensionsUsed).toContain('VRMC_vrm');
      expect(extensionsUsed).toContain('KHR_texture_basisu');
      expect(parsed.json.extensions?.VRMC_vrm?.specVersion).toBe('1.0');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.version).toBe('1.0.0');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.authors).toEqual(['cs1lion']);
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.allowRedistribution).toBe(true);
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.modification).toBe('allowModificationRedistribution');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.avatarPermission).toBe('everyone');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.commercialUsage).toBe('personalNonProfit');
      expect(parsed.json.extensions?.VRMC_vrm?.meta?.creditNotation).toBe('required');

      assertEarBoneRig(parsed, 124);
      expect(hasNodeNamed(parsed, 'LeftCatEar_Base')).toBe(true);
      expect(hasNodeNamed(parsed, 'RightCatEar_Base')).toBe(true);
      expect(validateSparseMorphAccessors(parsed)).toBeGreaterThan(0);

      let maxFaceMorphTargets = 0;
      for (const mesh of parsed.json.meshes ?? []) {
        const count = mesh.primitives?.[0]?.targets?.length ?? 0;
        if (/face|head/i.test(mesh.name ?? '')) maxFaceMorphTargets = Math.max(maxFaceMorphTargets, count);
      }
      expect(maxFaceMorphTargets).toBeGreaterThanOrEqual(MIN_FACE_MORPH_TARGETS);
      const materialNames = new Set((parsed.json.materials ?? []).map((m) => m.name ?? ''));
      expect(materialNames.has('Neeko_Eye_Iris')).toBe(true);
      expect(materialNames.has('Neeko_Eye_Cornea')).toBe(true);
      expect(materialNames.has('Neeko_Hair_Bangs')).toBe(true);
      expect(materialNames.has('Mat_Sclera')).toBe(true);
      expect(materialNames.has('Mat_LipRim')).toBe(true);
    });
  });

  it('verifies bundled Live2D asset sets (v3 default + classic-v2) match sets.json and stay runtime-complete', () => {
    const catalogPath = path.join(LIVE2D_ASSETS_DIR, 'sets.json');
    expect(fs.existsSync(catalogPath)).toBe(true);
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8')) as {
      default: string;
      sets: Array<{ id: string; label: string; assetBaseUrl: string; character: string }>;
    };
    expect(catalog.default).toBe('v3');
    expect(catalog.sets).toEqual(LIVE2D_ASSET_SETS);

    for (const set of catalog.sets) {
      const dir = path.join(PUBLIC_DIR, set.assetBaseUrl.replace(/^\/+/, ''));
      const manifest = JSON.parse(
        fs.readFileSync(path.join(dir, 'neeko_rig_manifest.json'), 'utf8'),
      ) as {
        schema_version: string;
        character: string;
        part_count: number;
        parts: Array<{ id: string; file: string }>;
      };
      const meshes = JSON.parse(
        fs.readFileSync(path.join(dir, 'neeko_studio_meshes.json'), 'utf8'),
      ) as { schema_version: string; part_count: number; meshes: Record<string, unknown> };
      expect(manifest.schema_version).toBe('1.0.0');
      expect(meshes.schema_version).toBe('1.0.0');
      expect(manifest.character).toBe(set.character);
      expect(manifest.part_count).toBe(manifest.parts.length);
      expect(meshes.part_count).toBe(manifest.parts.length);
      expect(Object.keys(meshes.meshes).sort()).toEqual(manifest.parts.map((p) => p.id).sort());
      for (const part of manifest.parts) {
        expect(part.file).toMatch(/^assets\/parts\/[^/\\]+\.png$/);
        expect(fs.existsSync(path.join(dir, part.file))).toBe(true);
      }
      const pngCount = fs
        .readdirSync(path.join(dir, 'assets', 'parts'))
        .filter((name) => name.toLowerCase().endsWith('.png')).length;
      expect(pngCount).toBeGreaterThanOrEqual(manifest.parts.length);
    }

    const v3 = catalog.sets.find((set) => set.id === 'v3');
    expect(v3?.character).toBe('Neeko v3 (Cream Celestial Cat-Girl)');
  });
});
