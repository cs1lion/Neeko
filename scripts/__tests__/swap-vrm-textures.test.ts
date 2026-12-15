import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'derived', 'swap-vrm-textures.mjs');

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function makePng(width: number, height: number, length = 33, seed = 0): Buffer {
  // Minimal PNG header sufficient for dimension parsing (real PNG bytes are not decoded).
  const png = Buffer.alloc(length);
  for (let i = 0; i < length; i++) png[i] = (i * 31 + seed) & 0xff;
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  if (length >= 24) {
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
  }
  return png;
}

function makeJpeg(width: number, height: number, length = 24): Buffer {
  const b = Buffer.alloc(length, 0xab);
  b[0] = 0xff;
  b[1] = 0xd8; // SOI
  b[2] = 0xff;
  b[3] = 0xc0; // SOF0
  b.writeUInt16BE(17, 4); // segment length
  b[6] = 8; // precision
  b.writeUInt16BE(height, 7);
  b.writeUInt16BE(width, 9);
  return b;
}

function buildGlb(json: Record<string, unknown>, bin: Buffer): Buffer {
  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonChunk.length, 0);
  jh.writeUInt32LE(CHUNK_JSON, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binChunk.length, 0);
  bh.writeUInt32LE(CHUNK_BIN, 4);
  return Buffer.concat([header, jh, jsonChunk, bh, binChunk]);
}

interface ParsedGlb {
  json: Record<string, unknown>;
  bin: Buffer;
  declaredTotal: number;
  chunks: { length: number; type: number }[];
}

function parseGlb(buf: Buffer): ParsedGlb {
  expect(buf.length).toBeGreaterThanOrEqual(20);
  expect(buf.readUInt32LE(0)).toBe(GLB_MAGIC);
  expect(buf.readUInt32LE(4)).toBe(2);
  const declaredTotal = buf.readUInt32LE(8);
  expect(declaredTotal).toBe(buf.length);
  let offset = 12;
  let json: Record<string, unknown> | null = null;
  let bin: Buffer | null = null;
  const chunks: { length: number; type: number }[] = [];
  while (offset < buf.length) {
    expect(offset + 8).toBeLessThanOrEqual(buf.length);
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    expect(length % 4).toBe(0);
    expect(offset + 8 + length).toBeLessThanOrEqual(buf.length);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    chunks.push({ length, type });
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
    else if (type === CHUNK_BIN) bin = data;
    offset += 8 + length;
  }
  expect(offset).toBe(buf.length);
  expect(json).not.toBeNull();
  expect(bin).not.toBeNull();
  expect(chunks).toHaveLength(2);
  expect(chunks[0]!.type).toBe(CHUNK_JSON);
  expect(chunks[1]!.type).toBe(CHUNK_BIN);
  return { json: json as Record<string, unknown>, bin: bin as Buffer, declaredTotal, chunks };
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

interface Fixture {
  glbPath: string;
  viewBytes: Buffer[];
  json: Record<string, unknown>;
  bin: Buffer;
}

function makeFixture(tmp: string): Fixture {
  // Non-image bufferViews around and between the image views.
  const positions = Buffer.alloc(36);
  for (let i = 0; i < positions.length; i++) positions[i] = (i * 7 + 3) & 0xff;
  const indices = Buffer.alloc(6);
  indices.writeUInt16LE(0, 0);
  indices.writeUInt16LE(1, 2);
  indices.writeUInt16LE(2, 4);
  const tail = Buffer.alloc(12);
  for (let i = 0; i < tail.length; i++) tail[i] = (i * 13 + 5) & 0xff;
  const imageA = makePng(4, 4, 33, 1);
  const imageB = makePng(8, 2, 37, 2);

  // Lay out views with 4-byte alignment and explicit gap padding between them.
  const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
  const parts: Buffer[] = [];
  let cursor = 0;
  const pushView = (chunk: Buffer): number => {
    const pad = (4 - (cursor % 4)) % 4;
    if (pad > 0) {
      parts.push(Buffer.alloc(pad, 0xee));
      cursor += pad;
    }
    views.push({ buffer: 0, byteOffset: cursor, byteLength: chunk.length });
    parts.push(chunk);
    cursor += chunk.length;
    return views.length - 1;
  };
  const positionsView = pushView(positions);
  const indicesView = pushView(indices);
  const imageAView = pushView(imageA);
  const imageBView = pushView(imageB);
  const tailView = pushView(tail);
  const bin = Buffer.concat(parts);

  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'unit-test' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    images: [
      { name: 'Neeko_Upper_Desktop_2K', mimeType: 'image/png', bufferView: imageAView },
      { name: 'Neeko_Lower_Desktop_2K', mimeType: 'image/png', bufferView: imageBView },
    ],
    textures: [{ source: 0, sampler: 0 }, { source: 1, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9987 }],
    materials: [{ name: 'Neeko_Test', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ name: 'Body', primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    nodes: [{ name: 'Body', mesh: 0 }],
    scenes: [{ nodes: [0] }],
    accessors: [
      { bufferView: positionsView, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: indicesView, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: tailView, componentType: 5126, count: 1, type: 'VEC3' },
    ],
  };
  const glbPath = path.join(tmp, 'input.vrm');
  fs.writeFileSync(glbPath, buildGlb(json, bin));
  return { glbPath, viewBytes: [positions, indices, imageA, imageB, tail], json, bin };
}

describe('scripts/derived/swap-vrm-textures.mjs', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-swap-vrm-'));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('replaces image payloads, updates mimeType/byteLength and preserves non-image bufferViews byte-for-byte', () => {
    const { glbPath, viewBytes } = makeFixture(tmp);
    const newA = makeJpeg(4, 4, 28);
    const newB = makePng(8, 2, 51, 9);
    const newAPath = path.join(tmp, 'new-a.jpg');
    const newBPath = path.join(tmp, 'new-b.png');
    fs.writeFileSync(newAPath, newA);
    fs.writeFileSync(newBPath, newB);
    const outPath = path.join(tmp, 'out', 'nested', 'output.vrm');

    const stdout = execFileSync(
      process.execPath,
      [
        SCRIPT,
        '--input',
        glbPath,
        '--output',
        outPath,
        '--replace',
        `Neeko_Upper_Desktop_2K=${newAPath}`,
        '--replace',
        `Neeko_Lower_Desktop_2K=${newBPath}`,
      ],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(stdout).toContain('replace [0] Neeko_Upper_Desktop_2K: 4x4 png 33B -> 4x4 jpeg 28B');
    expect(stdout).toContain('replace [1] Neeko_Lower_Desktop_2K: 8x2 png 37B -> 8x2 png 51B');
    expect(stdout).toContain('GLB');
    expect(stdout).toContain(outPath);

    const outBuf = fs.readFileSync(outPath);
    const parsed = parseGlb(outBuf);
    const json = parsed.json;
    const views = json.bufferViews as { buffer: number; byteOffset: number; byteLength: number }[];
    const images = json.images as { name: string; mimeType: string; bufferView: number }[];
    const buffers = json.buffers as { byteLength: number }[];
    const asset = json.asset as { version: string };

    expect(asset.version).toBe('2.0');
    expect(json.materials).toHaveLength(1);
    expect(json.textures).toHaveLength(2);

    // Image metadata reflects the replacement payloads.
    expect(images[0]).toMatchObject({ name: 'Neeko_Upper_Desktop_2K', mimeType: 'image/jpeg', bufferView: 2 });
    expect(images[1]).toMatchObject({ name: 'Neeko_Lower_Desktop_2K', mimeType: 'image/png', bufferView: 3 });
    expect(views[2]!.byteLength).toBe(newA.length);
    expect(views[3]!.byteLength).toBe(newB.length);

    // Output views are 4-byte aligned and do not overlap.
    let expectedOffset = 0;
    for (const view of views) {
      expect(view.buffer).toBe(0);
      expect(view.byteOffset % 4).toBe(0);
      expect(view.byteOffset).toBeGreaterThanOrEqual(expectedOffset);
      expectedOffset = view.byteOffset + view.byteLength;
    }
    expect(buffers[0]!.byteLength).toBe(expectedOffset);
    expect(buffers[0]!.byteLength).toBeLessThanOrEqual(parsed.bin.length);
    expect(parsed.bin.length - buffers[0]!.byteLength).toBeLessThan(4);

    // Non-image bufferViews are preserved byte-for-byte.
    const sliceView = (idx: number): Buffer => {
      const view = views[idx]!;
      return parsed.bin.subarray(view.byteOffset, view.byteOffset + view.byteLength);
    };
    expect(sliceView(0).equals(viewBytes[0]!)).toBe(true);
    expect(sliceView(1).equals(viewBytes[1]!)).toBe(true);
    expect(sliceView(4).equals(viewBytes[4]!)).toBe(true);

    // Image bufferViews contain the exact replacement bytes.
    expect(sliceView(2).equals(newA)).toBe(true);
    expect(sliceView(3).equals(newB)).toBe(true);
  });

  it('rejects a replacement with mismatched dimensions with exit 1 and writes no output', () => {
    const { glbPath, viewBytes } = makeFixture(tmp);
    const wrongSize = makePng(4, 8, 33, 7);
    const wrongPath = path.join(tmp, 'wrong.png');
    fs.writeFileSync(wrongPath, wrongSize);
    const outPath = path.join(tmp, 'out', 'should-not-exist.vrm');

    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--input', glbPath, '--output', outPath, '--replace', `Neeko_Upper_Desktop_2K=${wrongPath}`],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Dimension mismatch for Neeko_Upper_Desktop_2K: original 4x4, replacement 4x8');
    expect(fs.existsSync(outPath)).toBe(false);
    expect(fs.existsSync(path.dirname(outPath))).toBe(false);

    // JPEG replacements are validated the same way.
    const wrongJpeg = makeJpeg(3, 4);
    const wrongJpegPath = path.join(tmp, 'wrong.jpg');
    fs.writeFileSync(wrongJpegPath, wrongJpeg);
    const jpegResult = spawnSync(
      process.execPath,
      [SCRIPT, '--input', glbPath, '--output', outPath, '--replace', `Neeko_Upper_Desktop_2K=${wrongJpegPath}`],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(jpegResult.status).toBe(1);
    expect(jpegResult.stderr).toContain('Dimension mismatch for Neeko_Upper_Desktop_2K: original 4x4, replacement 3x4');
    expect(fs.existsSync(outPath)).toBe(false);
    expect(viewBytes[2]!.length).toBe(33);
  });

  it('rejects an unknown image name with exit 1 and writes no output', () => {
    const { glbPath } = makeFixture(tmp);
    const replacement = makePng(4, 4, 33, 5);
    const replacementPath = path.join(tmp, 'replacement.png');
    fs.writeFileSync(replacementPath, replacement);
    const outPath = path.join(tmp, 'out', 'unknown.vrm');

    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--input', glbPath, '--output', outPath, '--replace', `Neeko_Does_Not_Exist=${replacementPath}`],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Image name not found in input VRM: Neeko_Does_Not_Exist');
    expect(fs.existsSync(outPath)).toBe(false);
    expect(fs.existsSync(path.dirname(outPath))).toBe(false);

    // A valid name combined with an unknown name must also fail without output.
    const mixed = spawnSync(
      process.execPath,
      [
        SCRIPT,
        '--input',
        glbPath,
        '--output',
        outPath,
        '--replace',
        `Neeko_Upper_Desktop_2K=${replacementPath}`,
        '--replace',
        `Neeko_Does_Not_Exist=${replacementPath}`,
      ],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(mixed.status).toBe(1);
    expect(mixed.stderr).toContain('Image name not found in input VRM: Neeko_Does_Not_Exist');
    expect(fs.existsSync(outPath)).toBe(false);
  });

  it('leaves the input file unchanged (sha256) on success and failure', () => {
    const { glbPath } = makeFixture(tmp);
    const inputHash = sha256File(glbPath);
    const inputBytes = fs.readFileSync(glbPath);
    const replacementPath = path.join(tmp, 'replacement.png');
    fs.writeFileSync(replacementPath, makePng(4, 4, 41, 11));
    const outPath = path.join(tmp, 'output.vrm');

    execFileSync(
      process.execPath,
      [SCRIPT, '--input', glbPath, '--output', outPath, '--replace', `Neeko_Upper_Desktop_2K=${replacementPath}`],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(sha256File(glbPath)).toBe(inputHash);
    expect(fs.readFileSync(glbPath).equals(inputBytes)).toBe(true);
    expect(fs.existsSync(outPath)).toBe(true);
    expect(sha256File(outPath)).not.toBe(inputHash);

    const badPath = path.join(tmp, 'bad.png');
    fs.writeFileSync(badPath, makePng(4, 9, 33, 12));
    const failed = spawnSync(
      process.execPath,
      [SCRIPT, '--input', glbPath, '--output', path.join(tmp, 'failed.vrm'), '--replace', `Neeko_Upper_Desktop_2K=${badPath}`],
      { encoding: 'utf8', cwd: tmp },
    );
    expect(failed.status).toBe(1);
    expect(sha256File(glbPath)).toBe(inputHash);
    expect(fs.readFileSync(glbPath).equals(inputBytes)).toBe(true);
  });
});
