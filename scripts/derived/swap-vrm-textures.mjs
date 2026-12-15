#!/usr/bin/env node
/**
 * Read-only-input VRM/GLB texture swapper (asset pipeline utility for derived experiments).
 *
 * Replaces embedded image payloads by glTF image name while preserving every
 * non-image bufferView byte-for-byte. Output dimensions must match the original
 * image; the input file is never modified.
 *
 * Usage:
 *   node scripts/derived/swap-vrm-textures.mjs \
 *     --input apps/client/public/models/neeko.vrm \
 *     --output assets/derived/neko_variant/neeko_variant.vrm \
 *     --replace Neeko_Upper_Desktop_2K=path/to/new_upper.png \
 *     [--replace ...]
 */
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseArgs(argv) {
  const opts = { input: null, output: null, replace: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--output' && argv[i + 1]) opts.output = path.resolve(argv[++i]);
    else if (a === '--replace' && argv[i + 1]) {
      const pair = argv[++i];
      const eq = pair.indexOf('=');
      if (eq <= 0) throw new Error(`Invalid --replace value (expected NAME=path): ${pair}`);
      opts.replace.set(pair.slice(0, eq), path.resolve(pair.slice(eq + 1)));
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/derived/swap-vrm-textures.mjs --input <vrm> --output <vrm> --replace <imageName=file.png> [...]');
      process.exit(0);
    } else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.input || !opts.output) throw new Error('--input and --output are required');
  if (opts.replace.size === 0) throw new Error('At least one --replace NAME=path is required');
  return opts;
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20 || buf.readUInt32LE(0) !== GLB_MAGIC) throw new Error(`Invalid GLB: ${filePath}`);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = data;
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('GLB is missing JSON or BIN chunk');
  return { json, bin };
}

function writeGlb(filePath, json, bin) {
  const rawJson = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonChunk.length, 0);
  jh.writeUInt32LE(CHUNK_JSON, 4);
  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binChunk.length, 0);
  bh.writeUInt32LE(CHUNK_BIN, 4);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.concat([header, jh, jsonChunk, bh, binChunk]));
  return total;
}

function imageInfo(bytes) {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { format: 'png', mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { format: 'jpeg', mime: 'image/jpeg', height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + bytes.readUInt16BE(i + 2);
    }
  }
  return { format: 'unknown', mime: 'application/octet-stream', width: null, height: null };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { json, bin } = readGlb(opts.input);
  const images = json.images ?? [];
  const views = json.bufferViews ?? [];

  const replacements = new Map();
  const matchedNames = new Set();
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!opts.replace.has(img.name)) continue;
    if (typeof img.bufferView !== 'number') throw new Error(`Image ${img.name} is not embedded via bufferView`);
    const bv = views[img.bufferView];
    const oldBytes = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
    const oldInfo = imageInfo(oldBytes);
    const newBytes = fs.readFileSync(opts.replace.get(img.name));
    const newInfo = imageInfo(newBytes);
    if (newInfo.format === 'unknown') throw new Error(`Unsupported replacement image format: ${opts.replace.get(img.name)}`);
    if (
      newInfo.width !== null &&
      oldInfo.width !== null &&
      (newInfo.width !== oldInfo.width || newInfo.height !== oldInfo.height)
    ) {
      throw new Error(
        `Dimension mismatch for ${img.name}: original ${oldInfo.width}x${oldInfo.height}, replacement ${newInfo.width}x${newInfo.height}`,
      );
    }
    replacements.set(i, { bytes: newBytes, mime: newInfo.mime });
    matchedNames.add(img.name);
    console.log(
      `replace [${i}] ${img.name}: ${oldInfo.width}x${oldInfo.height} ${oldInfo.format} ${oldBytes.length}B -> ${newInfo.width}x${newInfo.height} ${newInfo.format} ${newBytes.length}B`,
    );
  }
  for (const name of opts.replace.keys()) {
    if (!matchedNames.has(name)) throw new Error(`Image name not found in input VRM: ${name}`);
  }

  const bvToImg = new Map();
  for (let i = 0; i < images.length; i++) {
    if (typeof images[i].bufferView === 'number') bvToImg.set(images[i].bufferView, i);
  }
  const parts = [];
  let cursor = 0;
  for (let bvIdx = 0; bvIdx < views.length; bvIdx++) {
    const bv = views[bvIdx];
    const pad = (4 - (cursor % 4)) % 4;
    if (pad > 0) {
      parts.push(Buffer.alloc(pad, 0));
      cursor += pad;
    }
    let chunk;
    if (bvToImg.has(bvIdx) && replacements.has(bvToImg.get(bvIdx))) {
      const rep = replacements.get(bvToImg.get(bvIdx));
      chunk = rep.bytes;
      images[bvToImg.get(bvIdx)].mimeType = rep.mime;
    } else {
      const start = bv.byteOffset ?? 0;
      chunk = bin.subarray(start, start + bv.byteLength);
    }
    bv.byteOffset = cursor;
    bv.byteLength = chunk.length;
    parts.push(chunk);
    cursor += chunk.length;
  }
  const newBin = Buffer.concat(parts);
  if (json.buffers?.[0]) json.buffers[0].byteLength = newBin.length;
  const total = writeGlb(opts.output, json, newBin);
  const inputSize = fs.statSync(opts.input).size;
  console.log(`GLB ${inputSize} B -> ${total} B -> ${opts.output}`);
}

try {
  main();
} catch (err) {
  console.error(`[swap-vrm-textures] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
