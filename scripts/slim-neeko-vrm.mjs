import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_VRM_PATH = path.join(REPO_ROOT, 'apps', 'client', 'public', 'models', 'neeko.vrm');
const DEFAULT_TOOLS_DIR = path.join(os.tmpdir(), 'neeko-ktx2-tools');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const JSON_CHUNK_TYPE = 0x4e4f534a; // 'JSON'
const BIN_CHUNK_TYPE = 0x004e4942; // 'BIN\0'

const PNG_Keep_Names = new Set([
  'Shader_NoneBlack',
  'MatcapWarp',
  'Shader_NoneNormal',
  'Neeko_HardSpec_MatCap',
  'Neeko_Hair_AngelRing_MatCap',
  'Neeko_Face_OutlineMask',
  'Neeko_Blush_Tex',
]);

/**
 * Per-texture slimming policy keyed by image name (or thumbnail role).
 * Keeps Face (1024x1024), Eyes (1024x512), Brows/Eyeline (1024x256), Hair (512x1024 / 1024x1024),
 * and primary Tops_01_CLOTH (_14, 2048x2048) at 100% native resolution while encoding into KTX2.
 */
const TEXTURE_OVERRIDES = {
  _10: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'Body skin 2048->1024 UASTC' },
  _11: { mode: 'uastc', maxDim: 1024, srgb: false, normal: true, note: 'Body normal 2048->1024 UASTC' },
  _16: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'Secondary cloth 2048->1024 UASTC' },
  _17: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'Onepiece trim 2048->1024 UASTC' },
  _05: { mode: 'etc1s', maxDim: 256, srgb: false, normal: true, note: 'Flat face normal 1024->256 ETC1S' },
  _19: { mode: 'etc1s', maxDim: null, srgb: true, normal: false, note: 'Hair emissive mask ETC1S' },
  Neeko_Acc_Emissive: { mode: 'etc1s', maxDim: null, srgb: true, normal: false, note: 'Accessory emissive mask ETC1S' },
  // G3 (Neeko_Devil_Catgirl, 12 PNG desktop set): keep the four 2K desktop basecolors at full
  // resolution; downscale shared 2K shade maps to 1K and 1K normal maps to 512 so the conservative
  // KTX2 VRAM estimate (1 byte/texel + mips) stays inside the <= 30 MiB mobile budget guard.
  Neeko_Upper_Shade_2K: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'G3 Shade 2048->1024 UASTC' },
  Neeko_Lower_Shade_2K: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'G3 Shade 2048->1024 UASTC' },
  Neeko_Hair_Shade_2K: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'G3 Shade 2048->1024 UASTC' },
  Neeko_Head_Shade_2K: { mode: 'uastc', maxDim: 1024, srgb: true, normal: false, note: 'G3 Shade 2048->1024 UASTC' },
  Neeko_Upper_Normal_1K: { mode: 'uastc', maxDim: 512, srgb: false, normal: true, note: 'G3 Normal 1024->512 UASTC' },
  Neeko_Lower_Normal_1K: { mode: 'uastc', maxDim: 512, srgb: false, normal: true, note: 'G3 Normal 1024->512 UASTC' },
  Neeko_Hair_Normal_1K: { mode: 'uastc', maxDim: 512, srgb: false, normal: true, note: 'G3 Normal 1024->512 UASTC' },
};

function parseArgs(argv) {
  const opts = {
    input: DEFAULT_VRM_PATH,
    output: DEFAULT_VRM_PATH,
    toolsDir: process.env.NEEKO_KTX2_TOOLS_DIR || DEFAULT_TOOLS_DIR,
    dryRun: false,
    noInstall: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) opts.input = path.resolve(argv[++i]);
    else if (arg === '--output' && argv[i + 1]) opts.output = path.resolve(argv[++i]);
    else if (arg === '--tools-dir' && argv[i + 1]) opts.toolsDir = path.resolve(argv[++i]);
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-install') opts.noInstall = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/slim-neeko-vrm.mjs [--input <path>] [--output <path>] [--tools-dir <path>] [--dry-run] [--no-install]',
      );
      process.exit(0);
    }
  }
  return opts;
}

async function resolveKtx2Tools(toolsDir, noInstall) {
  const tryLoadFrom = async (baseDir) => {
    const ktxEntry = path.join(baseDir, 'node_modules', 'ktx2-encoder', 'dist', 'node', 'index.js');
    if (!fs.existsSync(ktxEntry)) {
      throw new Error(`Missing ktx2-encoder at ${ktxEntry}`);
    }
    const req = createRequire(path.join(baseDir, 'package.json'));
    const ktxMod = await import(pathToFileURL(ktxEntry).href);
    const sharpMod = await import(pathToFileURL(req.resolve('sharp')).href);
    return {
      encodeToKTX2: ktxMod.encodeToKTX2,
      sharp: sharpMod.default,
    };
  };

  try {
    return await tryLoadFrom(REPO_ROOT);
  } catch {
    // Fallback to standalone cached tool directory so root lockfile stays clean
  }

  const pkgMarker = path.join(toolsDir, 'node_modules', 'ktx2-encoder', 'package.json');
  const sharpMarker = path.join(toolsDir, 'node_modules', 'sharp', 'package.json');
  if (!fs.existsSync(pkgMarker) || !fs.existsSync(sharpMarker)) {
    if (noInstall) {
      throw new Error(
        `ktx2-encoder and sharp not found in ${REPO_ROOT} or ${toolsDir} (--no-install set).`,
      );
    }
    fs.mkdirSync(toolsDir, { recursive: true });
    const pkgJsonPath = path.join(toolsDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      fs.writeFileSync(pkgJsonPath, JSON.stringify({ name: 'neeko-ktx2-tools', private: true, type: 'module' }));
    }
    console.log(`[slim-neeko-vrm] Bootstrapping ktx2-encoder + sharp in ${toolsDir}...`);
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['install', '--no-save', 'ktx2-encoder@^0.6.0', 'sharp@^0.35.0'], {
      cwd: toolsDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }

  return tryLoadFrom(toolsDir);
}

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.byteLength < 20 || buf.readUInt32LE(0) !== GLB_MAGIC || buf.readUInt32LE(4) !== GLB_VERSION) {
    throw new Error(`Invalid GLB header in ${filePath}`);
  }
  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (offset + 8 <= buf.byteLength) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + chunkLen;
    if (chunkType === JSON_CHUNK_TYPE) {
      json = JSON.parse(buf.subarray(start, end).toString('utf8'));
    } else if (chunkType === BIN_CHUNK_TYPE) {
      bin = buf.subarray(start, end);
    }
    offset = end;
  }
  if (!json) throw new Error(`Missing JSON chunk in ${filePath}`);
  return { json, bin, totalBytes: buf.byteLength };
}

function writeGlb(filePath, json, binBuffer) {
  const rawJson = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc(jsonPad, 0x20)]);

  const binPad = (4 - (binBuffer.length % 4)) % 4;
  const binChunk = Buffer.concat([binBuffer, Buffer.alloc(binPad, 0x00)]);

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLen);
  let pos = 0;
  out.writeUInt32LE(GLB_MAGIC, pos); pos += 4;
  out.writeUInt32LE(GLB_VERSION, pos); pos += 4;
  out.writeUInt32LE(totalLen, pos); pos += 4;

  out.writeUInt32LE(jsonChunk.length, pos); pos += 4;
  out.writeUInt32LE(JSON_CHUNK_TYPE, pos); pos += 4;
  jsonChunk.copy(out, pos); pos += jsonChunk.length;

  out.writeUInt32LE(binChunk.length, pos); pos += 4;
  out.writeUInt32LE(BIN_CHUNK_TYPE, pos); pos += 4;
  binChunk.copy(out, pos);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, out);
  return totalLen;
}

function readImageDimensions(bytes, mimeType) {
  if (mimeType === 'image/png' && bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (
    mimeType === 'image/ktx2' &&
    bytes.length >= 28 &&
    bytes[0] === 0xab &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x58
  ) {
    return { width: bytes.readUInt32LE(20), height: bytes.readUInt32LE(24) };
  }
  return { width: 0, height: 0 };
}

function estimateGpuVramBytes(width, height, mimeType) {
  const bytesPerTexel = mimeType === 'image/ktx2' ? 1 : 4;
  return Math.round(width * height * bytesPerTexel * (4 / 3));
}

function buildNormalImageSet(json) {
  const texToImg = (json.textures || []).map((t) => {
    if (typeof t.source === 'number') return t.source;
    return t.extensions?.KHR_texture_basisu?.source;
  });
  const normalImgs = new Set();
  for (const mat of json.materials || []) {
    const texIdx = mat.normalTexture?.index;
    if (typeof texIdx === 'number' && typeof texToImg[texIdx] === 'number') {
      normalImgs.add(texToImg[texIdx]);
    }
  }
  return normalImgs;
}

function pickPolicy(imgIdx, imgName, width, height, mimeType, thumbnailIdx, normalImgSet) {
  if (mimeType === 'image/ktx2') {
    return { mode: 'keep-ktx2', maxDim: null, srgb: true, normal: normalImgSet.has(imgIdx), note: 'Already KTX2' };
  }
  if (imgIdx === thumbnailIdx) {
    return { mode: 'png-resize', maxDim: 256, srgb: true, normal: false, note: 'VRM thumbnail 256x256 PNG' };
  }
  if (PNG_Keep_Names.has(imgName) || Math.max(width, height) <= 128) {
    return { mode: 'keep-png', maxDim: null, srgb: true, normal: false, note: 'Keep small/mask PNG' };
  }
  const override = TEXTURE_OVERRIDES[imgName];
  if (override) {
    return override;
  }
  const isNormal = normalImgSet.has(imgIdx) || /_nml$/i.test(imgName);
  return {
    mode: 'uastc',
    maxDim: null,
    srgb: !isNormal,
    normal: isNormal,
    note: isNormal ? 'Full-res normal UASTC' : 'Full-res sRGB UASTC',
  };
}

function computeTargetSize(width, height, maxDim) {
  if (!maxDim || Math.max(width, height) <= maxDim) {
    return { width, height };
  }
  const scale = maxDim / Math.max(width, height);
  // Keep multiple-of-4 dimensions for BasisU block compression
  const w = Math.max(4, Math.round((width * scale) / 4) * 4);
  const h = Math.max(4, Math.round((height * scale) / 4) * 4);
  return { width: w, height: h };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.input)) {
    throw new Error(`Input VRM not found: ${opts.input}`);
  }

  const { json, bin, totalBytes: inputBytes } = parseGlb(opts.input);
  const images = json.images || [];
  const bufferViews = json.bufferViews || [];
  const thumbnailIdx = json.extensions?.VRMC_vrm?.meta?.thumbnailImage ?? -1;
  const normalImgSet = buildNormalImageSet(json);

  const { encodeToKTX2, sharp } = opts.dryRun ? { encodeToKTX2: null, sharp: null } : await resolveKtx2Tools(opts.toolsDir, opts.noInstall);

  const imageDecoder = sharp
    ? async (pngBuf) => {
        const { data, info } = await sharp(pngBuf)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        return { data: new Uint8Array(data), width: info.width, height: info.height };
      }
    : null;

  const newImagePayloads = new Map();
  const auditRows = [];
  let beforeVramBytes = 0;
  let afterVramBytes = 0;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const bv = bufferViews[img.bufferView];
    const oldBytes = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    const oldMime = img.mimeType || 'image/png';
    const { width, height } = readImageDimensions(oldBytes, oldMime);
    const oldVram = estimateGpuVramBytes(width, height, oldMime);
    beforeVramBytes += oldVram;

    const name = img.name || `image_${i}`;
    const policy = pickPolicy(i, name, width, height, oldMime, thumbnailIdx, normalImgSet);
    const target = computeTargetSize(width, height, policy.maxDim);

    let newBytes = oldBytes;
    let newMime = oldMime;

    if (!opts.dryRun) {
      if (policy.mode === 'png-resize') {
        newBytes = await sharp(oldBytes)
          .resize(target.width, target.height, { kernel: sharp.kernel.lanczos3 })
          .png({ compressionLevel: 9 })
          .toBuffer();
        newMime = 'image/png';
      } else if (policy.mode === 'uastc' || policy.mode === 'etc1s') {
        let sourcePng = oldBytes;
        if (target.width !== width || target.height !== height) {
          sourcePng = await sharp(oldBytes)
            .resize(target.width, target.height, { kernel: sharp.kernel.lanczos3 })
            .png()
            .toBuffer();
        }
        const encodeOpts =
          policy.mode === 'uastc'
            ? {
                isUASTC: true,
                isKTX2File: true,
                generateMipmap: true,
                needSupercompression: true,
                enableRDO: true,
                rdoQualityLevel: 1.5,
                uastcLDRQualityLevel: 2,
                isYFlip: false,
                isNormalMap: policy.normal,
                isPerceptual: policy.srgb,
                isSetKTX2SRGBTransferFunc: policy.srgb,
                imageDecoder,
              }
            : {
                isUASTC: false,
                isKTX2File: true,
                generateMipmap: true,
                qualityLevel: 220,
                compressionLevel: 2,
                isYFlip: false,
                isNormalMap: policy.normal,
                isPerceptual: policy.srgb,
                isSetKTX2SRGBTransferFunc: policy.srgb,
                imageDecoder,
              };
        const encoded = await encodeToKTX2(new Uint8Array(sourcePng), encodeOpts);
        newBytes = Buffer.from(encoded);
        newMime = 'image/ktx2';
      }
    } else {
      if (policy.mode === 'uastc' || policy.mode === 'etc1s') {
        newMime = 'image/ktx2';
      }
    }

    const newVram = estimateGpuVramBytes(target.width, target.height, newMime);
    afterVramBytes += newVram;
    newImagePayloads.set(i, { bytes: newBytes, mimeType: newMime });

    auditRows.push({
      idx: i,
      name,
      before: `${width}x${height} ${oldMime.replace('image/', '')}`,
      after: `${target.width}x${target.height} ${newMime.replace('image/', '')}`,
      beforeVramMB: +(oldVram / 1048576).toFixed(2),
      afterVramMB: +(newVram / 1048576).toFixed(2),
      afterKB: +(newBytes.length / 1024).toFixed(1),
      note: policy.note,
    });
  }

  console.table(auditRows);
  const beforeMB = +(beforeVramBytes / 1048576).toFixed(2);
  const afterMB = +(afterVramBytes / 1048576).toFixed(2);
  console.log(`Decoded GPU VRAM: ${beforeMB} MB -> ${afterMB} MB (-${(((beforeMB - afterMB) / beforeMB) * 100).toFixed(1)}%)`);

  if (opts.dryRun) {
    console.log('[slim-neeko-vrm] Dry run complete; no file written.');
    return;
  }

  // Rebuild BIN chunk preserving all non-image bufferViews byte-for-byte (4-byte aligned)
  const binParts = [];
  let cursor = 0;
  const bvToImgIdx = new Map();
  for (let i = 0; i < images.length; i++) {
    if (typeof images[i].bufferView === 'number') {
      bvToImgIdx.set(images[i].bufferView, i);
    }
  }

  for (let bvIdx = 0; bvIdx < bufferViews.length; bvIdx++) {
    const bv = bufferViews[bvIdx];
    const pad = (4 - (cursor % 4)) % 4;
    if (pad > 0) {
      binParts.push(Buffer.alloc(pad, 0));
      cursor += pad;
    }

    let chunkBytes;
    if (bvToImgIdx.has(bvIdx)) {
      const imgIdx = bvToImgIdx.get(bvIdx);
      const payload = newImagePayloads.get(imgIdx);
      chunkBytes = payload.bytes;
      images[imgIdx].mimeType = payload.mimeType;
    } else {
      const start = bv.byteOffset || 0;
      chunkBytes = bin.subarray(start, start + bv.byteLength);
    }

    bv.byteOffset = cursor;
    bv.byteLength = chunkBytes.length;
    binParts.push(chunkBytes);
    cursor += chunkBytes.length;
  }

  const newBin = Buffer.concat(binParts);
  if (json.buffers?.[0]) {
    json.buffers[0].byteLength = newBin.length;
  }

  // Wire KHR_texture_basisu on textures backed by KTX2 images
  let hasKtx2 = false;
  for (const tex of json.textures || []) {
    const imgIdx = typeof tex.source === 'number' ? tex.source : tex.extensions?.KHR_texture_basisu?.source;
    if (typeof imgIdx === 'number' && images[imgIdx]?.mimeType === 'image/ktx2') {
      hasKtx2 = true;
      tex.extensions = { ...(tex.extensions ?? {}), KHR_texture_basisu: { source: imgIdx } };
      delete tex.source;
    }
  }

  if (hasKtx2) {
    json.extensionsUsed = Array.from(new Set([...(json.extensionsUsed ?? []), 'KHR_texture_basisu']));
    json.extensionsRequired = Array.from(new Set([...(json.extensionsRequired ?? []), 'KHR_texture_basisu']));
  }

  const outputBytes = writeGlb(opts.output, json, newBin);
  console.log(
    `GLB size: ${(inputBytes / 1048576).toFixed(2)} MB -> ${(outputBytes / 1048576).toFixed(2)} MB -> wrote ${opts.output}`,
  );
}

main().catch((err) => {
  console.error('[slim-neeko-vrm] Failed:', err);
  process.exit(1);
});
