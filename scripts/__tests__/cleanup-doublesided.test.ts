import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'derived', 'cleanup-doublesided.mjs');

const TARGET_SOLID_MATERIALS = [
  'Neeko_Body_Upper_SKIN',
  'Neeko_Body_Lower_SKIN',
  'Neeko_Face_00_SKIN',
  'Mat_Sclera',
  'Mat_Pupil',
  'Mat_Teeth',
  'Mat_Tongue',
  'Mat_MouthInner',
] as const;

interface GlbMaterial {
  name: string;
  doubleSided?: boolean;
}

interface GlbBufferView {
  buffer: number;
  byteOffset: number;
  byteLength: number;
}

interface GlbJson {
  asset: { version: string };
  buffers: { byteLength: number }[];
  bufferViews: GlbBufferView[];
  materials: GlbMaterial[];
}

function buildGlb(json: GlbJson, bin: Buffer): Buffer {
  const rawJson = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc((4 - (rawJson.length % 4)) % 4, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonChunk.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binChunk.length, 0);
  bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, jsonChunk, bh, binChunk]);
}

function readGlb(filePath: string): { json: GlbJson; bin: Buffer } {
  const buf = fs.readFileSync(filePath);
  let offset = 12;
  let json: GlbJson | null = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8')) as GlbJson;
    else if (type === 0x004e4942) bin = Buffer.from(data);
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('Invalid GLB fixture');
  return { json, bin };
}

function makeFixture(): { dir: string; input: string; bin: Buffer } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-doublesided-'));
  const payload = Buffer.from('solid-mesh-vertex-bytes-1234');
  const bin = Buffer.concat([payload, Buffer.alloc((4 - (payload.length % 4)) % 4, 0)]);
  const json: GlbJson = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: payload.length }],
    materials: [
      ...TARGET_SOLID_MATERIALS.map((name) => ({ name, doubleSided: true })),
      { name: 'Neeko_Hair_00_HAIR', doubleSided: true },
      { name: 'Neeko_Jacket_Upper', doubleSided: true },
      { name: 'Neeko_CatEars', doubleSided: true },
      { name: 'Neeko_Ribbon_Unspecified' },
    ],
  };
  const input = path.join(dir, 'input.vrm');
  fs.writeFileSync(input, buildGlb(json, bin));
  return { dir, input, bin };
}

describe('scripts/derived/cleanup-doublesided.mjs', () => {
  it('sets doubleSided=false on solid materials, preserves non-target materials, BIN bytes and input file', () => {
    const fx = makeFixture();
    try {
      const out = path.join(fx.dir, 'nested', 'output.vrm');
      const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex');

      execFileSync(process.execPath, [SCRIPT, '--input', fx.input, '--output', out], { encoding: 'utf8' });

      expect(crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex')).toBe(beforeHash);
      const { json, bin } = readGlb(out);

      // BIN chunk and bufferViews preserved byte-for-byte.
      expect(bin.equals(fx.bin)).toBe(true);
      expect(json.bufferViews).toEqual([{ buffer: 0, byteOffset: 0, byteLength: 'solid-mesh-vertex-bytes-1234'.length }]);

      const byName = new Map(json.materials.map((m) => [m.name, m]));
      for (const name of TARGET_SOLID_MATERIALS) {
        expect(byName.get(name)?.doubleSided).toBe(false);
      }

      // Non-target materials keep their original doubleSided values.
      expect(byName.get('Neeko_Hair_00_HAIR')?.doubleSided).toBe(true);
      expect(byName.get('Neeko_Jacket_Upper')?.doubleSided).toBe(true);
      expect(byName.get('Neeko_CatEars')?.doubleSided).toBe(true);
      expect(byName.get('Neeko_Ribbon_Unspecified')?.doubleSided).toBeUndefined();
    } finally {
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('refuses to overwrite --input or run without required arguments', () => {
    const fx = makeFixture();
    try {
      const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex');

      const samePath = spawnSync(process.execPath, [SCRIPT, '--input', fx.input, '--output', fx.input], {
        encoding: 'utf8',
      });
      expect(samePath.status).toBe(1);
      expect(crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex')).toBe(beforeHash);

      const missingOut = spawnSync(process.execPath, [SCRIPT, '--input', fx.input], { encoding: 'utf8' });
      expect(missingOut.status).toBe(1);
    } finally {
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
  });
});
