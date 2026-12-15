#!/usr/bin/env node
/**
 * Clean up unnecessary `doubleSided: true` flags on closed solid materials in a VRM/GLB.
 *
 * Read-only on the input GLB: parses JSON + BIN chunks, sets `doubleSided: false` on
 * confirmed solid closed-volume materials (skin, sclera, pupil, teeth, tongue, mouth inner)
 * while keeping hair, thin cloth, ribbons and cat ears untouched. All bufferViews and the
 * BIN chunk are preserved byte-for-byte.
 *
 * Usage:
 *   node scripts/derived/cleanup-doublesided.mjs --input in.vrm --output out.vrm
 */
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export const DEFAULT_SOLID_MATERIALS = [
  'Neeko_Body_Upper_SKIN',
  'Neeko_Body_Lower_SKIN',
  'Neeko_Face_00_SKIN',
  'Mat_Sclera',
  'Mat_Pupil',
  'Mat_Teeth',
  'Mat_Tongue',
  'Mat_MouthInner',
];

function parseArgs(argv) {
  const opts = { input: null, output: null, materials: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (a === '--output' && argv[i + 1]) opts.output = path.resolve(argv[++i]);
    else if (a === '--material' && argv[i + 1]) opts.materials.push(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node scripts/derived/cleanup-doublesided.mjs --input <vrm> --output <vrm> [--material <name> ...]',
      );
      process.exit(0);
    } else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.input || !opts.output) throw new Error('--input and --output are required');
  if (opts.input === opts.output) throw new Error('--output must differ from --input (never overwrite input file)');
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

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targetNames = new Set(opts.materials.length > 0 ? opts.materials : DEFAULT_SOLID_MATERIALS);
  const { json, bin } = readGlb(opts.input);
  const materials = json.materials ?? [];

  let updated = 0;
  let kept = 0;
  for (const mat of materials) {
    if (typeof mat.name === 'string' && targetNames.has(mat.name)) {
      const prev = mat.doubleSided;
      mat.doubleSided = false;
      updated++;
      console.log(`cleanup ${mat.name}: doubleSided ${String(prev)} -> false`);
    } else {
      kept++;
    }
  }

  const total = writeGlb(opts.output, json, bin);
  console.log(
    `GLB ${fs.statSync(opts.input).size} B -> ${total} B (updated=${updated}, kept=${kept}) -> ${opts.output}`,
  );
}

try {
  main();
} catch (err) {
  console.error(`[cleanup-doublesided] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
