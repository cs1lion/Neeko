import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'audit-vrm.mjs');

const REQUIRED_BONES = [
  'hips',
  'spine',
  'head',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
];

function buildGlb(json: Record<string, unknown>, bin: Buffer): Buffer {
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

function makePng(width = 1, height = 2, length = 33): Buffer {
  // Minimal PNG header sufficient for dimension parsing (real PNG bytes are not decoded).
  const png = Buffer.alloc(length);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  if (length >= 24) {
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
  }
  return png;
}

function makeJpeg(width: number, height: number): Buffer {
  const b = Buffer.alloc(20);
  b[0] = 0xff;
  b[1] = 0xd8;
  // APP0 segment (length 4) followed by a standalone RST0 marker (length-less).
  b[2] = 0xff;
  b[3] = 0xe0;
  b.writeUInt16BE(4, 4);
  b[8] = 0xff;
  b[9] = 0xd0;
  // SOF0: FF C0, length 17, precision 8, height, width.
  b[10] = 0xff;
  b[11] = 0xc0;
  b.writeUInt16BE(17, 12);
  b[14] = 8;
  b.writeUInt16BE(height, 15);
  b.writeUInt16BE(width, 17);
  return b;
}

function makeKtx2(width: number, height: number, vkFormat = 0, supercompressionScheme = 1): Buffer {
  const b = Buffer.alloc(48);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32LE(vkFormat, 12);
  b.writeUInt32LE(1, 16); // typeSize
  b.writeUInt32LE(width, 20);
  b.writeUInt32LE(height, 24);
  b.writeUInt32LE(1, 32); // layerCount
  b.writeUInt32LE(1, 36); // faceCount
  b.writeUInt32LE(10, 40); // levelCount
  b.writeUInt32LE(supercompressionScheme, 44);
  return b;
}

function makeWebpLossless(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(b.length - 8, 4);
  b.write('WEBP', 8, 'ascii');
  b.write('VP8L', 12, 'ascii');
  b.writeUInt32LE(b.length - 20, 16);
  b[20] = 0x2f;
  b.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  return b;
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

describe('scripts/audit-vrm.mjs', () => {
  it('parses VRM 1.0 meta, MToon materials, geometry attributes, images and spring bones', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-audit-vrm-'));
    try {
      const png = makePng(1, 2);
      // 3 vertices * 3 floats + 3 indices (uint16) padded to 4.
      const positions = Buffer.alloc(36);
      const indices = Buffer.alloc(8);
      indices.writeUInt16LE(0, 0);
      indices.writeUInt16LE(1, 2);
      indices.writeUInt16LE(2, 4);
      const bin = Buffer.concat([positions, indices, png]);
      const gltf = {
        asset: { version: '2.0', generator: 'unit-test' },
        extensionsUsed: ['VRMC_vrm', 'VRMC_materials_mtoon', 'VRMC_springBone'],
        scenes: [{ nodes: [0] }],
        nodes: [{ name: 'Body', mesh: 0, skin: 0 }],
        meshes: [
          {
            name: 'body_mesh',
            primitives: [
              {
                attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, JOINTS_0: 3, WEIGHTS_0: 4 },
                indices: 5,
                material: 0,
              },
            ],
          },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, -1], max: [1, 2, 1] },
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC2' },
          { bufferView: 0, componentType: 5121, count: 3, type: 'VEC4' },
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC4' },
          { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 6 },
          { buffer: 0, byteOffset: 44, byteLength: png.length },
        ],
        buffers: [{ byteLength: bin.length }],
        images: [{ name: 'tex_png', mimeType: 'image/png', bufferView: 2 }],
        textures: [{ source: 0, sampler: 0 }],
        samplers: [{ magFilter: 9729, minFilter: 9987 }],
        materials: [
          {
            name: 'Neeko_Test',
            alphaMode: 'OPAQUE',
            doubleSided: true,
            pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
            extensions: {
              VRMC_materials_mtoon: {
                specVersion: '1.0',
                shadeColorFactor: [0.5, 0.4, 0.4],
                shadingShiftFactor: -0.1,
                shadingToonyFactor: 0.72,
                outlineWidthMode: 'worldCoordinates',
                outlineWidthFactor: 0.001,
                parametricRimColorFactor: [0, 0, 0],
              },
            },
          },
        ],
        skins: [{ joints: [0] }],
        extensions: {
          VRMC_vrm: {
            specVersion: '1.0',
            meta: {
              name: 'Audit_Test',
              version: '1.0',
              authors: ['unit-test'],
              licenseUrl: 'https://vrm.dev/licenses/1.0/',
              avatarPermission: 'onlyAuthor',
              allowExcessivelyViolentUsage: false,
              allowExcessivelySexualUsage: false,
              commercialUsage: 'personalNonProfit',
              allowRedistribution: false,
              modification: 'prohibited',
              allowPoliticalOrReligiousUsage: false,
              allowAntisocialOrHateUsage: false,
              creditNotation: 'required',
            },
            humanoid: { humanBones: { head: { node: 0 } } },
            expressions: { preset: { happy: {} }, custom: { extra: {} } },
          },
          VRMC_springBone: { springs: [{ joints: [{ node: 0 }, { node: 0 }] }], colliders: [{}], colliderGroups: [{}] },
        },
      };
      const glbPath = path.join(tmp, 'sample.vrm');
      const outPath = path.join(tmp, 'out', 'audit.json');
      const extractDir = path.join(tmp, 'tex');
      const compareA = path.join(tmp, 'compareA');
      const compareB = path.join(tmp, 'compareB');
      fs.writeFileSync(glbPath, buildGlb(gltf, bin));
      const inputHash = sha256File(glbPath);
      const fileBytesBefore = fs.readFileSync(glbPath);
      fs.mkdirSync(compareA, { recursive: true });
      fs.mkdirSync(compareB, { recursive: true });
      fs.writeFileSync(path.join(compareA, 'dup.png'), png);
      fs.writeFileSync(path.join(compareB, 'dup.png'), png);

      const stdout = execFileSync(
        process.execPath,
        [SCRIPT, glbPath, '--json', outPath, '--extract', extractDir, '--compare', compareA, '--compare', compareB],
        { encoding: 'utf8', cwd: tmp },
      );
      const [report] = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(report.specVersion).toContain('VRM 1.0');
      expect(report.meta.name).toBe('Audit_Test');
      expect(report.meta.allowedUserName).toBe('onlyAuthor');
      expect(report.meta.avatarPermission).toBe('onlyAuthor');
      expect(report.meta.allowRedistribution).toBe(false);
      expect(report.meta.creditNotation).toBe('required');
      expect(report.totals.triangles).toBe(1);
      expect(report.totals.uniqueMorphTargetNames).toBe(0);
      expect(report.totals.vramEstimateModel).toContain('raw RGBA8');
      expect(report.attributeUsage).toMatchObject({ POSITION: 1, NORMAL: 1, TEXCOORD_0: 1 });
      expect(report.attributeUsage.TANGENT).toBeUndefined();
      expect(report.glb.jsonChunkBytes).toBeGreaterThan(0);
      expect(report.materials[0].mtoon.outlineWidthMode).toBe('worldCoordinates');
      expect(report.materials[0].mtoon.giEqualizationFactor).toBe(0.9);
      expect(report.materials[0].mtoon.uvAnimationMaskPresent).toBe(false);
      expect(report.materials[0].doubleSided).toBe(true);
      expect(stdout).toContain('rim=n');
      expect(report.vrm.spring).toEqual({ springs: 1, joints: 2, colliders: 1, colliderGroups: 1 });
      expect(report.vrm.expressionsCount).toEqual({ presets: 1, custom: 1, total: 2 });
      expect(Array.isArray(report.vrm.missingHumanBones)).toBe(true);
      expect(report.vrm.missingHumanBones).toContain('hips');
      expect(report.vrm.missingHumanBones).not.toContain('head');
      expect(report.images[0]).toMatchObject({ source: 'embedded', format: 'png', width: 1, height: 2, byteLength: 33 });
      // --compare dirs merge instead of the last dir replacing earlier matches.
      expect(report.images[0].matchesLocalFiles).toHaveLength(2);
      expect(report.images[0].matchesLocalFiles.every((p: string) => p.endsWith('/dup.png'))).toBe(true);
      expect(path.isAbsolute(report.file)).toBe(false);
      expect(fs.readdirSync(extractDir).length).toBe(1);
      // Input file is never modified by auditing.
      expect(sha256File(glbPath)).toBe(inputHash);
      expect(fs.readFileSync(glbPath).equals(fileBytesBefore)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('unions morph target names across multiple meshes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-audit-morph-'));
    try {
      const positions = Buffer.alloc(36);
      const indices = Buffer.alloc(8);
      const bin = Buffer.concat([positions, indices]);
      const gltf = {
        asset: { version: '2.0', generator: 'unit-test' },
        meshes: [
          {
            name: 'Face',
            primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets: [{ POSITION: 0 }, { POSITION: 0 }] }],
            extras: { targetNames: ['Basis.001', 'EA_aa'] },
          },
          {
            name: 'Blush',
            primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets: [{ POSITION: 0 }, { POSITION: 0 }, { POSITION: 0 }] }],
            extras: { targetNames: ['EA_aa', 'NEEKO_BLUSH', 'VFX_STAR'] },
          },
          { name: 'NoMorphs', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, 0, -1], max: [1, 2, 1] },
          { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 6 },
        ],
        buffers: [{ byteLength: bin.length }],
      };
      const glbPath = path.join(tmp, 'multi.vrm');
      const outPath = path.join(tmp, 'out.json');
      fs.writeFileSync(glbPath, buildGlb(gltf, bin));
      execFileSync(process.execPath, [SCRIPT, glbPath, '--json', outPath], { encoding: 'utf8' });
      const [report] = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(report.totals.morphTargetsAcrossPrimitives).toBe(5);
      expect(report.totals.uniqueMorphTargetNames).toBe(4);
      expect(report.totals.morphTargetNames).toEqual(['Basis.001', 'EA_aa', 'NEEKO_BLUSH', 'VFX_STAR']);
      expect(report.meshes.map((m: { targetNamesCount: number }) => m.targetNamesCount)).toEqual([2, 3, 0]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('audits VRM 0.x meta, expressions, spring collider groups and lookAt shapes', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-audit-vrm0-'));
    try {
      const gltf = {
        asset: { version: '2.0', generator: 'unit-test-vrm0' },
        extensionsUsed: ['VRM'],
        nodes: [{ name: 'j0' }],
        extensions: {
          VRM: {
            exporterVersion: 'VRoid Studio-2.13.0',
            meta: {
              title: 'Sample',
              author: 'pixiv VRoid Project',
              allowedUserName: 'Everyone',
              commercialUssageName: 'Allow',
              violentUssageName: 'Allow',
              sexualUssageName: 'Allow',
              licenseName: 'CC_BY_NC_SA',
            },
            humanoid: { humanBones: REQUIRED_BONES.map((bone) => ({ bone, node: 0 })) },
            blendShapeMaster: {
              blendShapeGroups: [
                { presetName: 'a', name: 'A' },
                { presetName: 'unknown', name: 'Custom' },
              ],
            },
            secondaryAnimation: {
              boneGroups: [{ bones: [0, 0] }, { bones: [0] }],
              colliderGroups: [
                { node: 0, colliders: [{}, {}, {}] },
                { node: 0, colliders: [{}] },
              ],
            },
            firstPerson: {
              lookAtTypeName: 'BlendShape',
              lookAtHorizontalInner: { xRange: 90, yRange: 8 },
              lookAtHorizontalOuter: { xRange: 90, yRange: 12 },
              lookAtVerticalDown: { xRange: 90, yRange: 10 },
              lookAtVerticalUp: { xRange: 90, yRange: 10 },
            },
          },
        },
      };
      const glbPath = path.join(tmp, 'vrm0.vrm');
      const outPath = path.join(tmp, 'out.json');
      fs.writeFileSync(glbPath, buildGlb(gltf, Buffer.alloc(4)));
      execFileSync(process.execPath, [SCRIPT, glbPath, '--json', outPath], { encoding: 'utf8' });
      const [report] = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(report.specVersion).toContain('VRM 0.x');
      expect(report.meta.authors).toEqual(['pixiv VRoid Project']);
      expect(report.meta.licenseName).toBe('CC_BY_NC_SA');
      expect(report.vrm.missingHumanBones).toEqual([]);
      expect(report.vrm.spring).toEqual({ springs: 2, joints: 3, colliders: 4, colliderGroups: 2 });
      expect(report.vrm.expressionsCount).toEqual({ presets: 1, custom: 1, total: 2 });
      expect(report.vrm.lookAt).toMatchObject({
        type: 'BlendShape',
        source: 'VRM0.firstPerson',
        rangeMapHorizontalInner: { inputMaxValue: 90, outputScale: 8 },
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses JPEG, KTX2, WebP, truncated and data-URI/external images without throwing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-audit-images-'));
    try {
      const png = makePng(1, 2);
      const pngTruncated = makePng(1, 2, 16);
      const jpeg = makeJpeg(64, 32);
      const ktx2 = makeKtx2(512, 256, 0, 1);
      const ktx2Truncated = makeKtx2(512, 256).subarray(0, 16);
      const webp = makeWebpLossless(100, 50);
      const chunks = [png, pngTruncated, jpeg, ktx2, ktx2Truncated, webp];
      const bufferViews: { buffer: number; byteOffset: number; byteLength: number }[] = [];
      let offset = 0;
      for (const chunk of chunks) {
        bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: chunk.length });
        offset += chunk.length;
      }
      const bin = Buffer.concat(chunks);
      const gltf = {
        asset: { version: '2.0', generator: 'unit-test' },
        buffers: [{ byteLength: bin.length }],
        bufferViews,
        images: [
          { name: 'png', mimeType: 'image/png', bufferView: 0 },
          { name: 'png_trunc', mimeType: 'image/png', bufferView: 1 },
          { name: 'jpeg', mimeType: 'image/jpeg', bufferView: 2 },
          { name: 'ktx2', mimeType: 'image/ktx2', bufferView: 3 },
          { name: 'ktx2_trunc', mimeType: 'image/ktx2', bufferView: 4 },
          { name: 'webp', mimeType: 'image/webp', bufferView: 5 },
          { name: 'data_uri', uri: `data:image/png;base64,${png.toString('base64')}` },
          { name: 'external', mimeType: 'image/png', uri: 'https://example.com/remote.png' },
        ],
      };
      const glbPath = path.join(tmp, 'images.vrm');
      const outPath = path.join(tmp, 'out.json');
      fs.writeFileSync(glbPath, buildGlb(gltf, bin));
      execFileSync(process.execPath, [SCRIPT, glbPath, '--json', outPath], { encoding: 'utf8' });
      const [report] = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      expect(report.images[0]).toMatchObject({ source: 'embedded', format: 'png', width: 1, height: 2 });
      expect(report.images[1]).toMatchObject({ format: 'png', width: null, height: null });
      expect(report.images[2]).toMatchObject({ format: 'jpeg', width: 64, height: 32 });
      expect(report.images[3]).toMatchObject({ format: 'ktx2', width: 512, height: 256, vkFormat: 0, supercompressionScheme: 1 });
      expect(report.images[4]).toMatchObject({ format: 'ktx2', width: null, height: null });
      expect(report.images[5]).toMatchObject({ format: 'webp', width: 100, height: 50 });
      expect(report.images[6]).toMatchObject({ source: 'data-uri', format: 'png', width: 1, height: 2 });
      expect(report.images[7]).toMatchObject({
        source: 'external',
        format: 'external',
        uri: 'https://example.com/remote.png',
        byteLength: 0,
        sha256: null,
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects missing option values, unknown flags and malformed GLBs with clear errors', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-audit-args-'));
    try {
      const missing = spawnSync(process.execPath, [SCRIPT, 'some.vrm', '--json', '--extract', 'out'], {
        cwd: tmp,
        encoding: 'utf8',
      });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('Missing value for --json');
      expect(fs.existsSync(path.join(tmp, '--extract'))).toBe(false);

      const unknown = spawnSync(process.execPath, [SCRIPT, '--bogus', 'x'], { cwd: tmp, encoding: 'utf8' });
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain('Unknown option: --bogus');

      // Support --flag=value form for a valid tiny GLB.
      const gltf = { asset: { version: '2.0', generator: 'unit-test' } };
      const glbPath = path.join(tmp, 'eq.vrm');
      const outPath = path.join(tmp, 'eq.json');
      fs.writeFileSync(glbPath, buildGlb(gltf, Buffer.alloc(4)));
      execFileSync(process.execPath, [SCRIPT, glbPath, `--json=${outPath}`], { encoding: 'utf8' });
      expect(JSON.parse(fs.readFileSync(outPath, 'utf8'))).toHaveLength(1);

      const badMagic = path.join(tmp, 'bad.vrm');
      fs.writeFileSync(badMagic, 'not a glb file at all');
      const bad = spawnSync(process.execPath, [SCRIPT, badMagic], { encoding: 'utf8' });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('AUDIT FAILED');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
