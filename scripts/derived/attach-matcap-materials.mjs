#!/usr/bin/env node
/**
 * Attach MToon MatCap textures to derived VRM/GLB materials (G3 material-differentiation experiment).
 *
 * Read-only on the input GLB: appends each unique MatCap PNG as a new bufferView/image/texture
 * (clamped sampler) and sets `VRMC_materials_mtoon.matcapTexture` + `matcapFactor` on the
 * requested materials. All existing bufferViews are preserved byte-for-byte.
 *
 * Usage:
 *   node scripts/derived/attach-matcap-materials.mjs \
 *     --input base.vrm --output out.vrm \
 *     --matcap hair_angel=path/matcap_hair_angel.png --matcap crystal=path/matcap_crystal.png ... \
 *     --assign Neeko_Hair_00_HAIR=hair_angel:0.62,0.65,0.78 \
 *     --assign Neeko_Jacket_Upper=jacket_satin:0.34,0.36,0.42 [...]
 */
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const MTOON_EXT = 'VRMC_materials_mtoon';

function parseArgs(argv) {
  const opts = { input: null, output: null, matcaps: new Map(), assigns: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--output' && argv[i + 1]) opts.output = path.resolve(argv[++i]);
    else if (a === '--matcap' && argv[i + 1]) {
      const pair = argv[++i];
      const eq = pair.indexOf('=');
      if (eq <= 0) throw new Error(`Invalid --matcap (expected name=path): ${pair}`);
      opts.matcaps.set(pair.slice(0, eq), path.resolve(pair.slice(eq + 1)));
    } else if (a === '--assign' && argv[i + 1]) {
      const spec = argv[++i];
      const eq = spec.indexOf('=');
      if (eq <= 0) throw new Error(`Invalid --assign (expected Material=name[:r,g,b]): ${spec}`);
      const material = spec.slice(0, eq);
      const rhs = spec.slice(eq + 1);
      const colon = rhs.indexOf(':');
      const texName = colon >= 0 ? rhs.slice(0, colon) : rhs;
      let factor = [1, 1, 1];
      if (colon >= 0) {
        const nums = rhs.slice(colon + 1).split(',').map(Number);
        if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n))) {
          throw new Error(`Invalid matcap factor in --assign ${spec}`);
        }
        factor = nums;
      }
      opts.assigns.push({ material, texName, factor });
    } else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/derived/attach-matcap-materials.mjs --input <vrm> --output <vrm> --matcap <name>=<png> [...] --assign <Material>=<name>[:r,g,b] [...]');
      process.exit(0);
    } else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.input || !opts.output) throw new Error('--input and --output are required');
  if (opts.matcaps.size === 0) throw new Error('At least one --matcap is required');
  if (opts.assigns.length === 0) throw new Error('At least one --assign is required');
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

function pngInfo(bytes) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
    throw new Error('MatCap replacement must be a PNG file');
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { json, bin } = readGlb(opts.input);
  const views = json.bufferViews ?? (json.bufferViews = []);
  const images = json.images ?? (json.images = []);
  const textures = json.textures ?? (json.textures = []);
  const samplers = json.samplers ?? (json.samplers = []);
  const materials = json.materials ?? [];
  json.extensionsUsed = Array.from(new Set([...(json.extensionsUsed ?? []), MTOON_EXT]));

  // Dedicated clamped sampler for MatCap lookups (linear, no mipmaps, no repeating).
  const clampSampler = { magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 };
  samplers.push(clampSampler);
  const samplerIndex = samplers.length - 1;

  const appended = [];
  let cursor = bin.length;
  const padTo4 = () => {
    const pad = (4 - (cursor % 4)) % 4;
    if (pad > 0) {
      appended.push(Buffer.alloc(pad, 0));
      cursor += pad;
    }
  };

  const texIndexByName = new Map();
  for (const [name, file] of opts.matcaps) {
    const bytes = fs.readFileSync(file);
    const dims = pngInfo(bytes);
    padTo4();
    const bufferView = views.length;
    views.push({ buffer: 0, byteOffset: cursor, byteLength: bytes.length });
    appended.push(bytes);
    cursor += bytes.length;
    const imageIndex = images.length;
    images.push({ name, mimeType: 'image/png', bufferView });
    const textureIndex = textures.length;
    textures.push({ name: `${name}_texture`, source: imageIndex, sampler: samplerIndex });
    texIndexByName.set(name, textureIndex);
    console.log(`matcap ${name}: ${dims.width}x${dims.height} ${bytes.length}B -> image#${imageIndex} texture#${textureIndex}`);
  }

  for (const assign of opts.assigns) {
    const texIdx = texIndexByName.get(assign.texName);
    if (texIdx === undefined) throw new Error(`Unknown matcap name in --assign: ${assign.texName}`);
    const mat = materials.find((m) => m.name === assign.material);
    if (!mat) throw new Error(`Material not found: ${assign.material}`);
    mat.extensions = mat.extensions ?? {};
    const mtoon = mat.extensions[MTOON_EXT];
    if (!mtoon) throw new Error(`Material ${assign.material} has no ${MTOON_EXT} extension`);
    mtoon.matcapTexture = { index: texIdx };
    mtoon.matcapFactor = assign.factor;
    console.log(`assign ${assign.material}: matcap=${assign.texName} (texture#${texIdx}) factor=[${assign.factor.join(', ')}]`);
  }

  const newBin = Buffer.concat([bin, ...appended]);
  if (json.buffers?.[0]) json.buffers[0].byteLength = newBin.length;
  const total = writeGlb(opts.output, json, newBin);
  console.log(`GLB ${fs.statSync(opts.input).size} B -> ${total} B -> ${opts.output}`);
}

try {
  main();
} catch (err) {
  console.error(`[attach-matcap-materials] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
