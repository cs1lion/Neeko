import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'derived', 'patch-vrm-license.mjs');

function buildGlb(meta: Record<string, unknown>, bin: Buffer): Buffer {
  const json = { asset: { version: '2.0' }, extensions: { VRMC_vrm: { specVersion: '1.0', meta } } };
  const jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)]);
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

function parseOutput(file: string): { json: any; bin: Buffer } {
  const buf = fs.readFileSync(file);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binHeader = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binHeader);
  return { json, bin: buf.subarray(binHeader + 8, binHeader + 8 + binLen) };
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('patch-vrm-license.mjs', () => {
  it('rewrites only VRMC_vrm.meta and keeps BIN bytes intact', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-vrm-meta-'));
    try {
      const bin = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const input = path.join(tmp, 'in.vrm');
      const output = path.join(tmp, 'out.vrm');
      const metaFile = path.join(tmp, 'meta.json');
      fs.writeFileSync(input, buildGlb({
        name: 'Neeko', version: 'undefined', authors: ['__CHARAKIT_REVIEW__'],
        allowRedistribution: false, modification: 'prohibited', avatarPermission: 'onlyAuthor',
      }, bin));
      fs.writeFileSync(metaFile, JSON.stringify({
        authors: ['cs1lion'], version: '1.0.0', allowRedistribution: true,
        modification: 'allowModificationRedistribution', avatarPermission: 'everyone',
      }));
      const out = JSON.parse(execFileSync(process.execPath, [
        SCRIPT, '--input', input, '--output', output, '--meta', metaFile,
        '--expect-sha256', sha256(fs.readFileSync(input)),
      ], { encoding: 'utf8' }));
      expect(out.before.authors).toEqual(['__CHARAKIT_REVIEW__']);
      expect(out.after.authors).toEqual(['cs1lion']);
      expect(fs.existsSync(output)).toBe(true);
      const parsed = parseOutput(output);
      expect(parsed.json.extensions.VRMC_vrm.meta.allowRedistribution).toBe(true);
      expect(parsed.json.extensions.VRMC_vrm.meta.modification).toBe('allowModificationRedistribution');
      expect(parsed.bin.subarray(0, bin.length).equals(bin)).toBe(true);
      expect(parsed.bin.subarray(bin.length).every((b) => b === 0)).toBe(true);
      expect(fs.readFileSync(input).equals(buildGlb({
        name: 'Neeko', version: 'undefined', authors: ['__CHARAKIT_REVIEW__'],
        allowRedistribution: false, modification: 'prohibited', avatarPermission: 'onlyAuthor',
      }, bin))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects placeholder authors, invalid enums, and in-place overwrite', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-vrm-meta-'));
    try {
      const input = path.join(tmp, 'in.vrm');
      const output = path.join(tmp, 'out.vrm');
      fs.writeFileSync(input, buildGlb({
        name: 'Neeko', version: 'undefined', authors: ['__CHARAKIT_REVIEW__'],
        allowRedistribution: false, modification: 'prohibited', avatarPermission: 'onlyAuthor',
      }, Buffer.from([1, 2, 3, 4])));
      const run = (meta: Record<string, unknown>, out = output) => {
        const metaFile = path.join(tmp, 'meta.json');
        fs.writeFileSync(metaFile, JSON.stringify(meta));
        return execFileSync(process.execPath, [SCRIPT, '--input', input, '--output', out, '--meta', metaFile], {
          encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        });
      };
      expect(() => run({ authors: ['__CHARAKIT_REVIEW__'] })).toThrow();
      expect(() => run({ modification: 'anything' })).toThrow();
      expect(() => run({ unknownField: true })).toThrow();
      expect(() => run({ authors: ['cs1lion'] }, input)).toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});