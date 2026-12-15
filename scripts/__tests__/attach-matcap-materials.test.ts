import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'derived', 'attach-matcap-materials.mjs');

function makePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function buildGlb(json: Record<string, unknown>, bin: Buffer): Buffer {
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

function readGlb(filePath: string): { json: Record<string, any>; bin: Buffer } {
  const buf = fs.readFileSync(filePath);
  let offset = 12;
  let json: Record<string, any> | null = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = Buffer.from(data);
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('bad glb');
  return { json, bin };
}

function fixture(): { dir: string; input: string; json: Record<string, any>; bin: Buffer } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-matcap-'));
  const payload = Buffer.from('non-image-payload-bytes');
  const bin = Buffer.concat([payload, Buffer.alloc((4 - (payload.length % 4)) % 4, 0)]);
  const json = {
    asset: { version: '2.0' },
    extensionsUsed: ['VRMC_vrm', 'VRMC_materials_mtoon'],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: payload.length }],
    images: [],
    textures: [],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    materials: [
      { name: 'Neeko_Hair_00_HAIR', extensions: { VRMC_materials_mtoon: { specVersion: '1.0' } } },
      { name: 'Mat_Plain' },
    ],
  };
  const input = path.join(dir, 'input.vrm');
  fs.writeFileSync(input, buildGlb(json, bin));
  return { dir, input, json, bin };
}

describe('scripts/derived/attach-matcap-materials.mjs', () => {
  it('appends MatCap textures, assigns matcapTexture + matcapFactor, preserves existing bufferViews and input', () => {
    const fx = fixture();
    try {
      const matcapPath = path.join(fx.dir, 'hair_angel.png');
      const matcapBytes = makePng(128, 128);
      fs.writeFileSync(matcapPath, matcapBytes);
      const out = path.join(fx.dir, 'out', 'out.vrm');
      const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex');
      execFileSync(process.execPath, [SCRIPT, '--input', fx.input, '--output', out, '--matcap', `hair_angel=${matcapPath}`, '--assign', 'Neeko_Hair_00_HAIR=hair_angel:0.62,0.65,0.78'], { encoding: 'utf8' });

      expect(crypto.createHash('sha256').update(fs.readFileSync(fx.input)).digest('hex')).toBe(beforeHash);
      const { json, bin } = readGlb(out);
      // Existing payload preserved byte-for-byte.
      const originalBv = json.bufferViews[0];
      expect(bin.subarray(originalBv.byteOffset, originalBv.byteOffset + originalBv.byteLength).toString()).toBe('non-image-payload-bytes');
      // New texture/image/sampler wired.
      expect(json.images).toHaveLength(1);
      expect(json.images[0]).toMatchObject({ name: 'hair_angel', mimeType: 'image/png' });
      expect(json.textures).toHaveLength(1);
      expect(json.textures[0].sampler).toBe(1);
      expect(json.samplers[1]).toEqual({ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 });
      const newBv = json.bufferViews[json.images[0].bufferView];
      expect(newBv.byteOffset % 4).toBe(0);
      expect(bin.subarray(newBv.byteOffset, newBv.byteOffset + newBv.byteLength).equals(matcapBytes)).toBe(true);
      // Declared buffer length covers the appended payload; the BIN chunk is only 4-byte padded.
      const declaredEnd = newBv.byteOffset + newBv.byteLength;
      expect(json.buffers[0].byteLength).toBeGreaterThanOrEqual(declaredEnd);
      expect(json.buffers[0].byteLength - declaredEnd).toBeLessThan(4);
      expect(bin.length - json.buffers[0].byteLength).toBeGreaterThanOrEqual(0);
      expect(bin.length - json.buffers[0].byteLength).toBeLessThan(4);
      // Material extension points at the new texture with the requested factor.
      const mtoon = json.materials[0].extensions.VRMC_materials_mtoon;
      expect(mtoon.matcapTexture).toEqual({ index: 0 });
      expect(mtoon.matcapFactor).toEqual([0.62, 0.65, 0.78]);
      // Material without MToon extension is untouched.
      expect(json.materials[1].extensions).toBeUndefined();
    } finally {
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('rejects unknown materials, non-MToon materials and non-PNG matcaps with exit code 1', () => {
    const fx = fixture();
    try {
      const png = path.join(fx.dir, 'c.png');
      fs.writeFileSync(png, makePng(64, 64));
      const bad = path.join(fx.dir, 'bad.png');
      fs.writeFileSync(bad, Buffer.from('not a png file at all........'));
      const cases = [
        ['--matcap', `c=${png}`, '--assign', 'Missing_Material=c:1,1,1'],
        ['--matcap', `c=${png}`, '--assign', 'Mat_Plain=c:1,1,1'],
        ['--matcap', `c=${bad}`, '--assign', 'Neeko_Hair_00_HAIR=c:1,1,1'],
        ['--matcap', `c=${png}`, '--assign', 'Neeko_Hair_00_HAIR=unknown:1,1,1'],
      ];
      for (const extra of cases) {
        const out = path.join(fx.dir, 'should-not-exist.vrm');
        const res = spawnSync(process.execPath, [SCRIPT, '--input', fx.input, '--output', out, ...extra], { encoding: 'utf8' });
        expect(res.status).toBe(1);
        expect(fs.existsSync(out)).toBe(false);
      }
    } finally {
      fs.rmSync(fx.dir, { recursive: true, force: true });
    }
  });
});
