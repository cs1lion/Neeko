#!/usr/bin/env node
/**
 * One-command local onboarding script (`pnpm setup`):
 *   1. Verifies Node.js >= 22
 *   2. Bootstraps `.env` from `.env.example` (only if absent) with a generated local
 *      `NEEKO_INTERNAL_TOKEN` and zero-lockout dev auth defaults
 *   3. Verifies bundled 2D Live2D runtime assets in `apps/client/public/neeko-assets/`
 *   4. Verifies or downloads the default Neeko v3 3D VRM model (`neeko_v3.vrm`)
 *   5. Prints the exact next commands to launch Neeko
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchVrmAsset } from './fetch-vrm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

const REQUIRED_NODE_MAJOR = 22;

export function parseEnvKeyValue(rawText, key) {
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq).trim() === key) {
      return trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    }
  }
  return '';
}

export function ensureLocalEnvFile(
  repoRoot = REPO_ROOT,
  { envFileName = '.env', exampleFileName = '.env.example' } = {},
) {
  const envPath = path.join(repoRoot, envFileName);
  const examplePath = path.join(repoRoot, exampleFileName);

  if (fs.existsSync(envPath)) {
    const current = fs.readFileSync(envPath, 'utf8');
    const llmKey = parseEnvKeyValue(current, 'NEEKO_LLM_API_KEY');
    return { created: false, envPath, hasLlmKey: llmKey.length > 0 };
  }

  if (!fs.existsSync(examplePath)) {
    throw new Error(`Missing ${examplePath}; cannot bootstrap .env`);
  }

  const internalToken = crypto.randomBytes(24).toString('hex');
  const template = fs.readFileSync(examplePath, 'utf8');
  const bootstrapped = template.replace(
    /^NEEKO_INTERNAL_TOKEN=replace-with-.*$/m,
    `NEEKO_INTERNAL_TOKEN=${internalToken}`,
  );
  fs.writeFileSync(envPath, bootstrapped, 'utf8');
  return { created: true, envPath, hasLlmKey: false };
}

export function inspectLive2DAssetDir(dir) {
  const rigManifest = path.join(dir, 'neeko_rig_manifest.json');
  const studioMeshes = path.join(dir, 'neeko_studio_meshes.json');
  const partsDir = path.join(dir, 'assets', 'parts');
  const hasRig = fs.existsSync(rigManifest);
  const hasMeshes = fs.existsSync(studioMeshes);
  let manifestPartCount = 0;
  let missingParts = 0;
  if (hasRig) {
    try {
      const manifest = JSON.parse(fs.readFileSync(rigManifest, 'utf8'));
      const parts = Array.isArray(manifest.parts) ? manifest.parts : [];
      manifestPartCount = parts.length;
      missingParts = parts.filter((part) => {
        if (typeof part?.file !== 'string') return true;
        const basename = path.basename(part.file);
        return !fs.existsSync(path.join(partsDir, basename));
      }).length;
    } catch {
      manifestPartCount = 0;
      missingParts = 1;
    }
  }
  let partCount = 0;
  if (fs.existsSync(partsDir)) {
    partCount = fs
      .readdirSync(partsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.png')).length;
  }
  return {
    ok: hasRig && hasMeshes && manifestPartCount > 0 && missingParts === 0,
    hasRig,
    hasMeshes,
    partCount,
    manifestPartCount,
    missingParts,
  };
}

export function checkBundledLive2DAssets(repoRoot = REPO_ROOT) {
  const baseDir = path.join(repoRoot, 'apps', 'client', 'public', 'neeko-assets');
  const hasCatalog = fs.existsSync(path.join(baseDir, 'sets.json'));
  const classic = inspectLive2DAssetDir(path.join(baseDir, 'classic-v2'));
  const v3 = inspectLive2DAssetDir(path.join(baseDir, 'v3'));
  return {
    ok: hasCatalog && classic.ok && v3.ok,
    hasCatalog,
    classic,
    v3,
  };
}

export async function runSetup({
  repoRoot = REPO_ROOT,
  noDownload = false,
  log = console.log,
  fetchImpl = globalThis.fetch,
} = {}) {
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (major < REQUIRED_NODE_MAJOR) {
    throw new Error(`Node.js >= ${REQUIRED_NODE_MAJOR} is required (current: ${process.versions.node})`);
  }
  log(`[setup] Node.js v${process.versions.node} OK`);

  const envResult = ensureLocalEnvFile(repoRoot);
  if (envResult.created) {
    log('[setup] Created .env from .env.example (generated local NEEKO_INTERNAL_TOKEN)');
  } else {
    log('[setup] Existing .env preserved');
  }

  const live2d = checkBundledLive2DAssets(repoRoot);
  if (live2d.ok) {
    log(
      `[setup] Bundled 2D Live2D assets OK (v3: ${live2d.v3.manifestPartCount} parts; classic-v2: ${live2d.classic.manifestPartCount} parts / ${live2d.classic.partCount} PNG)`,
    );
  } else {
    log('[setup] Warning: bundled Live2D assets incomplete under apps/client/public/neeko-assets/');
  }

  const vrmResult = await fetchVrmAsset({
    repoRoot,
    checkOnly: noDownload,
    optional: true,
    fetchImpl,
    log,
  });

  log('');
  log('[setup] Next steps:');
  if (!envResult.hasLlmKey) {
    log('  1. Open .env and fill NEEKO_LLM_API_KEY (Tier 1 section; DeepSeek / OpenRouter / Gemini).');
  } else {
    log('  1. .env already has NEEKO_LLM_API_KEY configured.');
  }
  log('  2. Start Brain + Gateway + 3D/2D Client in one terminal:  pnpm dev:live  (http://localhost:5173)');
  log('  3. Zero-key 2D/3D avatar showcase only:                   pnpm dev:showcase  (http://localhost:5180)');

  return { envResult, live2d, vrmResult };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  await runSetup({ noDownload: args.has('--no-download') });
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(`[setup] Failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
