#!/usr/bin/env node
/**
 * Apply G7 clean anime MToon material colors, rim subtraction, MatCap factors,
 * and self-colored outline calibration onto a PNG-bearing VRM (read-only input).
 */
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function parseArgs(argv) {
  const opts = { input: null, output: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (argv[i] === '--output' && argv[i + 1]) opts.output = path.resolve(argv[++i]);
  }
  if (!opts.input || !opts.output) {
    throw new Error('Usage: node scripts/derived/g7_tune_vrm_materials.mjs --input <vrm> --output <vrm>');
  }
  return opts;
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  let off = 12;
  let json = null;
  let bin = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8'));
    else if (type === CHUNK_BIN) bin = data;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error('Invalid GLB');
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
}

function tuneMaterial(mat) {
  const mtoon = mat.extensions?.VRMC_materials_mtoon;
  if (!mtoon) return;
  const name = mat.name ?? '';

  if (name === 'Neeko_Body_Upper_SKIN' || name === 'Neeko_Body_Lower_SKIN' || name === 'Neeko_Face_00_SKIN') {
    mtoon.shadeColorFactor = [0.97, 0.80, 0.78];
    mtoon.parametricRimColorFactor = [0.05, 0.035, 0.045];
    mtoon.outlineColorFactor = [0.48, 0.27, 0.24];
    mtoon.outlineWidthFactor = 0.00068;
  } else if (name === 'Neeko_Hair_00_HAIR' || name === 'Neeko_Hair_Bangs') {
    // E1-a: Matte-velvet hair — strip lumpy normal map glare, plastic MatCap, and stock wireframe rim
    delete mat.normalTexture;
    mtoon.parametricRimColorFactor = [0.0, 0.0, 0.0];
    mtoon.parametricRimLiftFactor = 0.0;
    mtoon.matcapFactor = [0.0, 0.0, 0.0];
    mtoon.shadeColorFactor = [0.46, 0.50, 0.84];
    mtoon.giEqualizationFactor = 0.78;
    mtoon.outlineColorFactor = [0.012, 0.015, 0.042];
    mtoon.outlineWidthFactor = 0.00055;
  } else if (name === 'Neeko_CatEars') {
    mtoon.parametricRimColorFactor = [0.04, 0.05, 0.12];
    mtoon.matcapFactor = [0.14, 0.16, 0.24];
    mtoon.outlineColorFactor = [0.018, 0.020, 0.052];
    mtoon.outlineWidthFactor = 0.00068;
  } else if (name === 'Neeko_Jacket_Upper' || name === 'Neeko_Jacket_Lower') {
    // E3: Crisp sky-periwinkle jacket shadow tone
    mtoon.shadeColorFactor = [0.74, 0.80, 0.98];
    mtoon.matcapFactor = [0.48, 0.50, 0.56];
    mtoon.parametricRimColorFactor = [0.12, 0.16, 0.32];
    mtoon.outlineColorFactor = [0.22, 0.26, 0.46];
    mtoon.outlineWidthFactor = 0.00092;
  } else if (name === 'Neeko_Cloth_Dark_Upper' || name === 'Neeko_Cloth_Dark_Lower') {
    // E3: Richer lavender-indigo shade for pleated skirt & ribbons
    mtoon.shadeColorFactor = [0.58, 0.62, 0.92];
    mtoon.matcapFactor = [0.52, 0.52, 0.62];
    mtoon.parametricRimColorFactor = [0.10, 0.14, 0.32];
    mtoon.outlineColorFactor = [0.015, 0.018, 0.045];
    mtoon.outlineWidthFactor = 0.00080;
  } else if (name === 'Mat_LipRim') {
    mtoon.shadingToonyFactor = 0.68;
  } else if (name === 'Neeko_Metal_Upper' || name === 'Neeko_Metal_Lower') {
    mtoon.matcapFactor = [0.85, 0.86, 0.92];
    mtoon.parametricRimColorFactor = [0.28, 0.38, 0.64];
    mtoon.outlineColorFactor = [0.12, 0.13, 0.24];
  } else if (name === 'Neeko_Crystal_Clip') {
    mtoon.matcapFactor = [0.92, 0.92, 0.98];
    mat.emissiveFactor = [0.10, 0.14, 0.22];
  } else if (name === 'Mat_Sclera') {
    if (mat.pbrMetallicRoughness) {
      mat.pbrMetallicRoughness.baseColorFactor = [1.0, 0.996, 1.0, 1.0];
    }
    mtoon.shadeColorFactor = [0.92, 0.92, 0.97];
  }
}

const opts = parseArgs(process.argv.slice(2));
const { json, bin } = readGlb(opts.input);
for (const mat of json.materials ?? []) {
  tuneMaterial(mat);
}
writeGlb(opts.output, json, bin);
console.log(`[g7_tune_vrm_materials] Tuned ${(json.materials ?? []).length} materials -> ${opts.output}`);
