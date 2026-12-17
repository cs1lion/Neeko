#!/usr/bin/env node
/**
 * Fetches and verifies bundled 3D VRM avatars from GitHub Releases into
 * `apps/client/public/models/`.
 *
 * Asset sets (default: v3):
 *   v3 -> neeko_v3.vrm       (Release assets-vrm-v3, default Neeko v3 model)
 *   g7 -> neeko_g4_v2.vrm    (Release assets-vrm-g7, classic G7 model)
 *
 * Flags:
 *   --set <v3|g7|all>  Select asset set(s) to fetch/check (default: v3)
 *   --check            Verify local file exists and matches glTF header + SHA-256 (no download)
 *   --force            Re-download even if local file is already verified
 *   --skip-verify      Skip SHA-256 verification (for custom NEEKO_VRM_URL overrides)
 *   --optional         Exit 0 with a friendly fallback notice if download fails (used by `pnpm setup`)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

export const VRM_ASSETS = Object.freeze({
  v3: Object.freeze({
    id: 'v3',
    filename: 'neeko_v3.vrm',
    label: 'Neeko v3 (Cream Celestial Cat-Girl)',
    bytes: 19_792_976,
    sha256: '88a5b528a1f443f1638cd32340b5eee24932635c7f7dfe57f72ac4ddc86dd03e',
    releaseTag: 'assets-vrm-v3',
  }),
  g7: Object.freeze({
    id: 'g7',
    filename: 'neeko_g4_v2.vrm',
    label: 'G7 经典 (Neeko_Devil_Catgirl)',
    bytes: 25_271_104,
    sha256: '22d908ac4aff6532694737aa4e64adda1ce82af9a7d4a735b5b7b80beade347d',
    releaseTag: 'assets-vrm-g7',
  }),
});

export const DEFAULT_VRM_ASSET_ID = 'v3';
export const DEFAULT_VRM_FILENAME = VRM_ASSETS[DEFAULT_VRM_ASSET_ID].filename;
export const DEFAULT_VRM_BYTES = VRM_ASSETS[DEFAULT_VRM_ASSET_ID].bytes;
export const DEFAULT_VRM_SHA256 = VRM_ASSETS[DEFAULT_VRM_ASSET_ID].sha256;
export const DEFAULT_VRM_REPO = 'cs1lion/Neeko';
export const DEFAULT_VRM_RELEASE_TAG = VRM_ASSETS[DEFAULT_VRM_ASSET_ID].releaseTag;
const GLTF_MAGIC = Buffer.from('glTF', 'ascii');

export function resolveVrmAsset(assetId = DEFAULT_VRM_ASSET_ID) {
  const asset = VRM_ASSETS[assetId];
  if (!asset) {
    throw new Error(
      `Unknown VRM asset set "${assetId}". Available: ${Object.keys(VRM_ASSETS).join(', ')}`,
    );
  }
  return asset;
}

export function resolveVrmDestPath(
  repoRoot = REPO_ROOT,
  env = process.env,
  assetId = DEFAULT_VRM_ASSET_ID,
) {
  const asset = resolveVrmAsset(assetId);
  const custom = assetId === DEFAULT_VRM_ASSET_ID ? env.NEEKO_VRM_DEST?.trim() : '';
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(repoRoot, custom);
  }
  return path.join(repoRoot, 'apps', 'client', 'public', 'models', asset.filename);
}

export function resolveVrmDownloadUrl(env = process.env, assetId = DEFAULT_VRM_ASSET_ID) {
  const asset = resolveVrmAsset(assetId);
  const isDefault = assetId === DEFAULT_VRM_ASSET_ID;
  const explicit = isDefault ? env.NEEKO_VRM_URL?.trim() : '';
  if (explicit) return explicit;
  const repo = env.NEEKO_VRM_REPO?.trim() || DEFAULT_VRM_REPO;
  const tag = (isDefault && env.NEEKO_VRM_RELEASE_TAG?.trim()) || asset.releaseTag;
  return ['https:/', 'github.com', repo, 'releases', 'download', tag, asset.filename].join('/');
}

export function hasValidGltfMagic(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 12) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, header, 0, 4, 0);
    return bytesRead === 4 && header.equals(GLTF_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

export async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

export async function verifyVrmFile(
  filePath,
  { expectedSha256 = DEFAULT_VRM_SHA256, skipVerify = false } = {},
) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, reason: 'missing' };
  }
  if (!hasValidGltfMagic(filePath)) {
    return { ok: false, reason: 'invalid_gltf_header' };
  }
  if (skipVerify || !expectedSha256) {
    return { ok: true, reason: 'gltf_ok' };
  }
  const actual = await computeFileSha256(filePath);
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    return { ok: false, reason: 'sha256_mismatch', expected: expectedSha256, actual };
  }
  return { ok: true, reason: 'sha256_verified', actual };
}

export async function fetchVrmAsset({
  repoRoot = REPO_ROOT,
  env = process.env,
  assetId = DEFAULT_VRM_ASSET_ID,
  destPath = resolveVrmDestPath(repoRoot, env, assetId),
  downloadUrl = resolveVrmDownloadUrl(env, assetId),
  expectedSha256,
  checkOnly = false,
  force = false,
  skipVerify = false,
  optional = false,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  const asset = resolveVrmAsset(assetId);
  const expected =
    expectedSha256 !== undefined
      ? expectedSha256
      : asset.id === DEFAULT_VRM_ASSET_ID && env.NEEKO_VRM_URL?.trim()
        ? null
        : asset.sha256;

  const existing = await verifyVrmFile(destPath, { expectedSha256: expected, skipVerify });
  if (existing.ok && !force) {
    log(`[assets:vrm] ${asset.id} OK (${existing.reason}): ${path.relative(repoRoot, destPath)}`);
    return { status: 'cached', assetId: asset.id, destPath, ok: true };
  }

  if (checkOnly) {
    log(
      `[assets:vrm] ${asset.id} MISSING or INVALID (${existing.reason}): ${path.relative(repoRoot, destPath)}`,
    );
    return { status: 'invalid', assetId: asset.id, destPath, ok: false, reason: existing.reason };
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    log(`[assets:vrm] Downloading ${asset.filename} (${asset.id}) from ${downloadUrl} ...`);
    const response = await fetchImpl(downloadUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
    }
    const nodeStream = Readable.fromWeb(
      /** @type {import('node:stream/web').ReadableStream} */ (response.body),
    );
    await pipeline(nodeStream, fs.createWriteStream(tmpPath));

    const check = await verifyVrmFile(tmpPath, { expectedSha256: expected, skipVerify });
    if (!check.ok) {
      throw new Error(
        check.reason === 'sha256_mismatch'
          ? `SHA-256 mismatch (expected ${check.expected}, got ${check.actual})`
          : `Downloaded file failed validation (${check.reason})`,
      );
    }

    fs.renameSync(tmpPath, destPath);
    log(`[assets:vrm] ${asset.id} Downloaded and verified: ${path.relative(repoRoot, destPath)}`);
    return { status: 'downloaded', assetId: asset.id, destPath, ok: true };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup errors
    }
    const msg = err instanceof Error ? err.message : String(err);
    log(`[assets:vrm] Could not download ${asset.filename} (${asset.id}): ${msg}`);
    log(
      `[assets:vrm] Fallback: client will render built-in FallbackNeeko 3D avatar, or you can place a .vrm in apps/client/public/models/${asset.filename} (or drag-and-drop into the viewport).`,
    );
    return { status: 'skipped_unavailable', assetId: asset.id, destPath, ok: optional, error: msg };
  }
}

function parseCliArgs(argv) {
  const args = { set: DEFAULT_VRM_ASSET_ID, check: false, force: false, skipVerify: false, optional: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') args.check = true;
    else if (arg === '--force') args.force = true;
    else if (arg === '--skip-verify') args.skipVerify = true;
    else if (arg === '--optional') args.optional = true;
    else if (arg === '--set') {
      const value = argv[i + 1];
      if (!value) throw new Error('Missing value for --set');
      args.set = value;
      i += 1;
    } else if (arg.startsWith('--set=')) {
      args.set = arg.slice('--set='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[assets:vrm] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const assetIds = args.set === 'all' ? Object.keys(VRM_ASSETS) : [args.set];
  for (const id of assetIds) {
    if (!VRM_ASSETS[id]) {
      console.error(
        `[assets:vrm] Unknown asset set "${id}". Available: ${Object.keys(VRM_ASSETS).join(', ')}, all`,
      );
      process.exit(1);
    }
  }
  let allOk = true;
  for (const assetId of assetIds) {
    const result = await fetchVrmAsset({
      assetId,
      checkOnly: args.check,
      force: args.force,
      skipVerify: args.skipVerify,
      optional: args.optional,
    });
    allOk = allOk && result.ok;
  }
  process.exit(allOk ? 0 : 1);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}