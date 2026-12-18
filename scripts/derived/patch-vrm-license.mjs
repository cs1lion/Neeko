#!/usr/bin/env node
/**
 * Deterministic VRM 1.0 license-metadata patcher.
 *
 * Rewrites ONLY the GLB JSON chunk's `extensions.VRMC_vrm.meta` fields from an
 * owner-approved JSON file. The BIN chunk (geometry, textures, rig) is copied
 * byte-for-byte, and inputs are never overwritten in place.
 *
 * Usage:
 *   node scripts/derived/patch-vrm-license.mjs \
 *     --input <source.vrm> --output <patched.vrm> --meta <meta.json> \
 *     [--expect-sha256 <source-sha256>] [--dry-run]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const PLACEHOLDER_AUTHOR = '__CHARAKIT_REVIEW__';

const ENUMS = {
  avatarPermission: ['onlyAuthor', 'onlySeparatelyLicensedPerson', 'everyone'],
  commercialUsage: ['personalNonProfit', 'personalProfit', 'corporation'],
  modification: ['prohibited', 'allowModification', 'allowModificationRedistribution'],
  creditNotation: ['required', 'unnecessary'],
};
const BOOLEAN_KEYS = [
  'allowExcessivelyViolentUsage',
  'allowExcessivelySexualUsage',
  'allowRedistribution',
  'allowPoliticalOrReligiousUsage',
  'allowAntisocialOrHateUsage',
];
const STRING_KEYS = ['name', 'version', 'licenseUrl'];
const ALLOWED_KEYS = new Set([...Object.keys(ENUMS), ...BOOLEAN_KEYS, ...STRING_KEYS, 'authors', 'contactInformation']);

function parseArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    i += 1;
    if (key === 'input') args.input = path.resolve(value);
    else if (key === 'output') args.output = path.resolve(value);
    else if (key === 'meta') args.meta = path.resolve(value);
    else if (key === 'expect-sha256') args.expectSha256 = value.toLowerCase();
    else throw new Error(`Unknown option: --${key}`);
  }
  if (!args.input || !args.output || !args.meta) {
    throw new Error('Required: --input <source.vrm> --output <patched.vrm> --meta <meta.json>');
  }
  if (args.input === args.output) throw new Error('Refusing to overwrite input in place');
  return args;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readGlb(buf) {
  if (buf.length < 20) throw new Error('File too small to be GLB');
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLength = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC) throw new Error('Invalid GLB magic');
  if (version !== 2) throw new Error(`Unsupported GLB version ${version}`);
  if (declaredLength !== buf.length) throw new Error('GLB declared length mismatch');
  const chunks = [];
  let offset = 12;
  let jsonIndex = -1;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > buf.length) throw new Error('Truncated GLB chunk');
    const data = buf.subarray(start, start + length);
    if (type === CHUNK_JSON) {
      if (jsonIndex !== -1) throw new Error('Multiple JSON chunks');
      jsonIndex = chunks.length;
    }
    chunks.push({ type, data });
    offset = start + length;
  }
  if (offset !== buf.length) throw new Error('Trailing GLB bytes');
  if (jsonIndex === -1) throw new Error('Missing JSON chunk');
  return { chunks, jsonIndex };
}

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Meta patch must be a JSON object');
  }
  for (const key of Object.keys(patch)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`Unsupported VRM meta field: ${key}`);
  }
  for (const key of STRING_KEYS) {
    if (key in patch && (typeof patch[key] !== 'string' || patch[key].trim() === '')) {
      throw new Error(`${key} must be a non-empty string`);
    }
  }
  if ('version' in patch && patch.version.trim().toLowerCase() === 'undefined') {
    throw new Error('version must not be the "undefined" placeholder');
  }
  if ('contactInformation' in patch && typeof patch.contactInformation !== 'string') {
    throw new Error('contactInformation must be a string');
  }
  if ('authors' in patch) {
    if (!Array.isArray(patch.authors) || patch.authors.length === 0) {
      throw new Error('authors must be a non-empty array');
    }
    for (const author of patch.authors) {
      if (typeof author !== 'string' || author.trim() === '') throw new Error('Invalid author entry');
      if (author.includes(PLACEHOLDER_AUTHOR)) throw new Error('Refusing placeholder author');
    }
  }
  for (const [key, allowed] of Object.entries(ENUMS)) {
    if (key in patch && !allowed.includes(patch[key])) {
      throw new Error(`${key} must be one of: ${allowed.join(', ')}`);
    }
  }
  for (const key of BOOLEAN_KEYS) {
    if (key in patch && typeof patch[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  }
}

function padTo4(buf, padByte) {
  const pad = (4 - (buf.length % 4)) % 4;
  return pad === 0 ? buf : Buffer.concat([buf, Buffer.alloc(pad, padByte)]);
}

export function patchVrmLicense(inputBuf, metaPatch) {
  validatePatch(metaPatch);
  const { chunks, jsonIndex } = readGlb(inputBuf);
  const jsonChunk = chunks[jsonIndex];
  const json = JSON.parse(jsonChunk.data.toString('utf8'));
  const meta = json?.extensions?.VRMC_vrm?.meta;
  if (!meta || typeof meta !== 'object') throw new Error('Missing extensions.VRMC_vrm.meta');
  const before = structuredClone(meta);
  Object.assign(meta, metaPatch);
  const newJson = padTo4(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const outChunks = chunks.map((chunk, index) =>
    index === jsonIndex ? { type: CHUNK_JSON, data: newJson } : chunk,
  );
  const total = 12 + outChunks.reduce((sum, chunk) => sum + 8 + chunk.data.length, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const parts = [header];
  for (const chunk of outChunks) {
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.writeUInt32LE(chunk.data.length, 0);
    chunkHeader.writeUInt32LE(chunk.type, 4);
    parts.push(chunkHeader, chunk.data);
  }
  const outputBuf = Buffer.concat(parts);
  const binBefore = chunks.find((c) => c.type === CHUNK_BIN)?.data;
  const binAfter = outChunks.find((c) => c.type === CHUNK_BIN)?.data;
  if (binBefore && binAfter && !binBefore.equals(binAfter)) {
    throw new Error('Internal error: BIN chunk changed');
  }
  return { outputBuf, before, after: structuredClone(meta) };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputBuf = fs.readFileSync(args.input);
  const inputSha = sha256(inputBuf);
  if (args.expectSha256 && args.expectSha256 !== inputSha) {
    throw new Error(`Input SHA-256 mismatch: expected ${args.expectSha256}, got ${inputSha}`);
  }
  const metaPatch = JSON.parse(fs.readFileSync(args.meta, 'utf8'));
  const { outputBuf, before, after } = patchVrmLicense(inputBuf, metaPatch);
  const outputSha = sha256(outputBuf);
  if (!args.dryRun) {
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, outputBuf);
  }
  console.log(JSON.stringify({
    input: args.input,
    output: args.output,
    dryRun: args.dryRun,
    inputBytes: inputBuf.length,
    outputBytes: outputBuf.length,
    inputSha256: inputSha,
    outputSha256: outputSha,
    before,
    after,
  }, null, 2));
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('patch-vrm-license.mjs')) {
  main();
}