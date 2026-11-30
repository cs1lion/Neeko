import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../../../public');
const ANIMATIONS_DIR = path.join(PUBLIC_DIR, 'animations');
const ANIMATIONS_MANIFEST_PATH = path.join(ANIMATIONS_DIR, 'manifest.json');
const FILLERS_MANIFEST_PATH = path.join(PUBLIC_DIR, 'audio/fillers/manifest.json');
const FOLEY_MANIFEST_PATH = path.join(PUBLIC_DIR, 'audio/foley/manifest.json');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK_TYPE = 0x4e4f534a; // 'JSON'
const BIN_CHUNK_TYPE = 0x004e4942; // 'BIN\0'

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

interface GlbAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4';
}

interface GlbBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GlbJson {
  asset?: { version?: string };
  nodes?: Array<{ name?: string }>;
  extensionsUsed?: string[];
  extensions?: {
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
