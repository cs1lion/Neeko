#!/usr/bin/env node
/**
 * Fetches and verifies the default G7 production 3D VRM avatar (`neeko_g4_v2.vrm`)
 * from GitHub Releases into `apps/client/public/models/neeko_g4_v2.vrm`.
 *
 * Flags:
 *   --check        Verify local file exists and matches glTF header + SHA-256 (no download)
 *   --force        Re-download even if local file is already verified
 *   --skip-verify  Skip SHA-256 verification (for custom NEEKO_VRM_URL overrides)
 *   --optional     Exit 0 with a friendly fallback notice if download fails (used by `pnpm setup`)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

export const DEFAULT_VRM_FILENAME = 'neeko_g4_v2.vrm';
export const DEFAULT_VRM_BYTES = 25_271_104;
export const DEFAULT_VRM_SHA256 =
  '22d908ac4aff6532694737aa4e64adda1ce82af9a7d4a735b5b7b80beade347d';
export const DEFAULT_VRM_REPO = 'cs1lion/Neeko';
export const DEFAULT_VRM_RELEASE_TAG = 'assets-vrm-g7';
const GLTF_MAGIC = Buffer.from('glTF', 'ascii');

export function resolveVrmDestPath(repoRoot = REPO_ROOT, env = process.env) {
  const custom = env.NEEKO_VRM_DEST?.trim();
  if (custom) {
    return path.isAbsolute(custom) ? custom : path.resolve(repoRoot, custom);
  }
  return path.join(repoRoot, 'apps', 'client', 'public', 'models', DEFAULT_VRM_FILENAME);
}

export function resolveVrmDownloadUrl(env = process.env) {
  const explicit = env.NEEKO_VRM_URL?.trim();
  if (explicit) return explicit;
  const repo = env.NEEKO_VRM_REPO?.trim() || DEFAULT_VRM_REPO;
  const tag = env.NEEKO_VRM_RELEASE_TAG?.trim() || DEFAULT_VRM_RELEASE_TAG;
  return ['https:/', 'github.com', repo, 'releases', 'download', tag, DEFAULT_VRM_FILENAME].join(
    '/',
  );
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
  destPath = resolveVrmDestPath(repoRoot, env),
  downloadUrl = resolveVrmDownloadUrl(env),
  expectedSha256 = env.NEEKO_VRM_URL?.trim() ? null : DEFAULT_VRM_SHA256,
  checkOnly = false,
  force = false,
  skipVerify = false,
  optional = false,
  fetchImpl = globalThis.fetch,
  log = console.log,
} = {}) {
  const existing = await verifyVrmFile(destPath, { expectedSha256, skipVerify });
  if (existing.ok && !force) {
    log(`[assets:vrm] OK (${existing.reason}): ${path.relative(repoRoot, destPath)}`);
    return { status: 'cached', destPath, ok: true };
  }

  if (checkOnly) {
    log(
      `[assets:vrm] MISSING or INVALID (${existing.reason}): ${path.relative(repoRoot, destPath)}`,
    );
    return { status: 'invalid', destPath, ok: false, reason: existing.reason };
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    log(`[assets:vrm] Downloading ${DEFAULT_VRM_FILENAME} from ${downloadUrl} ...`);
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

    const check = await verifyVrmFile(tmpPath, { expectedSha256, skipVerify });
    if (!check.ok) {
      throw new Error(
        check.reason === 'sha256_mismatch'
          ? `SHA-256 mismatch (expected ${check.expected}, got ${check.actual})`
          : `Downloaded file failed validation (${check.reason})`,
      );
    }

    fs.renameSync(tmpPath, destPath);
    log(`[assets:vrm] Downloaded and verified: ${path.relative(repoRoot, destPath)}`);
    return { status: 'downloaded', destPath, ok: true };
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore temp cleanup errors
    }
    const msg = err instanceof Error ? err.message : String(err);
    log(`[assets:vrm] Could not download ${DEFAULT_VRM_FILENAME}: ${msg}`);
    log(
      '[assets:vrm] Fallback: client will render built-in FallbackNeeko 3D avatar, or you can place a .vrm in apps/client/public/models/neeko_g4_v2.vrm (or drag-and-drop into the viewport).',
    );
    return { status: 'skipped_unavailable', destPath, ok: optional, error: msg };
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const result = await fetchVrmAsset({
    checkOnly: args.has('--check'),
    force: args.has('--force'),
    skipVerify: args.has('--skip-verify'),
    optional: args.has('--optional'),
  });
  process.exit(result.ok ? 0 : 1);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  void main();
}
