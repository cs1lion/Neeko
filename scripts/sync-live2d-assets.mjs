#!/usr/bin/env node
/**
 * Syncs a bundled Live2D runtime asset set from an external authoring workspace
 * into `apps/client/public/neeko-assets` (manifest + studio meshes + referenced PNG parts).
 *
 * Usage:
 *   node scripts/sync-live2d-assets.mjs --set v3            [--from D:/Neeko-Live2D/v3] [--check]
 *   node scripts/sync-live2d-assets.mjs --set classic-v2    [--from D:/Neeko-Live2D]    [--check]
 *   node scripts/sync-live2d-assets.mjs --set all           [--check]
 *
 * Only files referenced by `output/neeko_rig_manifest.json` are copied; stray PNGs,
 * PSDs, previews and QA artifacts in the authoring workspace are ignored.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

export const LIVE2D_ASSET_SET_TARGETS = Object.freeze({
  v3: {
    id: 'v3',
    repoRelDir: path.join('apps', 'client', 'public', 'neeko-assets', 'v3'),
    defaultSource: 'D:/Neeko-Live2D/v3',
  },
  'classic-v2': {
    id: 'classic-v2',
    repoRelDir: path.join('apps', 'client', 'public', 'neeko-assets', 'classic-v2'),
    defaultSource: 'D:/Neeko-Live2D',
  },
});

const MANIFEST_REL = path.join('output', 'neeko_rig_manifest.json');
const MESHES_REL = path.join('output', 'neeko_studio_meshes.json');
const PARTS_REL = path.join('assets', 'parts');
const PART_FILE_RE = /^assets\/parts\/[^/\\]+\.png$/;

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function readJson(filePath, errors, label) {
  if (!fs.existsSync(filePath)) {
    errors.push(`${label} missing: ${filePath}`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    errors.push(`${label} is not valid JSON (${filePath}): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Validates an external Live2D workspace (or a bundled target dir) for runtime completeness:
 * manifest part_count / parts, mesh coverage, and every referenced PNG on disk.
 */
export function validateLive2DWorkspace(sourceRoot) {
  const errors = [];
  const manifestPath = path.join(sourceRoot, MANIFEST_REL);
  const meshesPath = path.join(sourceRoot, MESHES_REL);
  const partsDir = path.join(sourceRoot, PARTS_REL);

  const manifest = readJson(manifestPath, errors, 'rig manifest');
  const meshes = readJson(meshesPath, errors, 'studio meshes');
  if (!manifest || !meshes) {
    return { ok: false, errors, sourceRoot, parts: [], totalBytes: 0 };
  }

  const manifestParts = Array.isArray(manifest.parts) ? manifest.parts : [];
  if (manifestParts.length === 0) errors.push('rig manifest has no parts');
  if (Number.isInteger(manifest.part_count) && manifest.part_count !== manifestParts.length) {
    errors.push(`rig manifest part_count=${manifest.part_count} but parts.length=${manifestParts.length}`);
  }

  const meshPartIds = new Set(Object.keys(meshes.meshes ?? {}));
  if (Number.isInteger(meshes.part_count) && meshes.part_count !== manifestParts.length) {
    errors.push(`studio meshes part_count=${meshes.part_count} but manifest has ${manifestParts.length} parts`);
  }
  if (!fs.existsSync(partsDir)) errors.push(`parts directory missing: ${partsDir}`);

  const parts = [];
  const seenIds = new Set();
  let partBytes = 0;
  for (const part of manifestParts) {
    const id = typeof part?.id === 'string' ? part.id : '';
    const file = typeof part?.file === 'string' ? part.file : '';
    if (!id) {
      errors.push('rig manifest contains a part without id');
      continue;
    }
    if (seenIds.has(id)) errors.push(`duplicate part id in manifest: ${id}`);
    seenIds.add(id);
    if (!PART_FILE_RE.test(file)) {
      errors.push(`${id}: unsupported part file path "${file}"`);
      continue;
    }
    if (!meshPartIds.has(id)) errors.push(`${id}: missing from neeko_studio_meshes.json`);
    const basename = file.slice('assets/parts/'.length);
    const absPath = path.join(partsDir, basename);
    if (!fs.existsSync(absPath)) {
      errors.push(`${id}: missing PNG ${file}`);
      continue;
    }
    const bytes = fs.statSync(absPath).size;
    partBytes += bytes;
    parts.push({ id, file, basename, absPath, bytes });
  }

  for (const meshId of meshPartIds) {
    if (!seenIds.has(meshId)) errors.push(`${meshId}: present in studio meshes but not in manifest`);
  }

  const totalBytes =
    partBytes +
    (fs.existsSync(manifestPath) ? fs.statSync(manifestPath).size : 0) +
    (fs.existsSync(meshesPath) ? fs.statSync(meshesPath).size : 0);

  return {
    ok: errors.length === 0,
    errors,
    sourceRoot,
    manifestPath,
    meshesPath,
    manifestParts: manifestParts.length,
    meshParts: meshPartIds.size,
    character: typeof manifest.character === 'string' ? manifest.character : null,
    parts,
    totalBytes,
  };
}

/**
 * Copies validated runtime files into a bundled set directory. With `checkOnly`, compares
 * the existing bundle against the source without writing.
 */
export function syncLive2DAssetSet({
  repoRoot = REPO_ROOT,
  setId = 'v3',
  sourceRoot,
  checkOnly = false,
} = {}) {
  const target = LIVE2D_ASSET_SET_TARGETS[setId];
  if (!target) {
    throw new Error(
      `Unknown Live2D asset set "${setId}". Available: ${Object.keys(LIVE2D_ASSET_SET_TARGETS).join(', ')}`,
    );
  }
  const resolvedSource = path.resolve(sourceRoot ?? target.defaultSource);
  const targetDir = path.join(repoRoot, target.repoRelDir);
  const validation = validateLive2DWorkspace(resolvedSource);
  if (!validation.ok) {
    return { ok: false, setId, targetDir, sourceRoot: resolvedSource, ...validation, copied: [], removed: [] };
  }

  const targetManifest = path.join(targetDir, 'neeko_rig_manifest.json');
  const targetMeshes = path.join(targetDir, 'neeko_studio_meshes.json');
  const targetPartsDir = path.join(targetDir, PARTS_REL);
  const referencedBasenames = new Set(validation.parts.map((p) => p.basename));
  const existingPngs = fs.existsSync(targetPartsDir)
    ? fs
        .readdirSync(targetPartsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.png'))
        .map((e) => e.name)
    : [];

  if (checkOnly) {
    const missing = [];
    const mismatched = [];
    for (const pair of [
      [validation.manifestPath, targetManifest],
      [validation.meshesPath, targetMeshes],
    ]) {
      if (!fs.existsSync(pair[1])) missing.push(path.basename(pair[1]));
      else if (sha256File(pair[0]) !== sha256File(pair[1])) mismatched.push(path.basename(pair[1]));
    }
    for (const part of validation.parts) {
      const dst = path.join(targetPartsDir, part.basename);
      if (!fs.existsSync(dst)) missing.push(part.basename);
      else if (sha256File(part.absPath) !== sha256File(dst)) mismatched.push(part.basename);
    }
    const extra = existingPngs.filter((name) => !referencedBasenames.has(name));
    const inSync = missing.length === 0 && mismatched.length === 0;
    return {
      ok: inSync,
      inSync,
      checkOnly: true,
      setId,
      targetDir,
      sourceRoot: resolvedSource,
      manifestParts: validation.manifestParts,
      character: validation.character,
      totalBytes: validation.totalBytes,
      missing,
      mismatched,
      extra,
      copied: [],
      removed: [],
    };
  }

  fs.mkdirSync(targetPartsDir, { recursive: true });
  const copied = [];
  for (const [src, dst] of [
    [validation.manifestPath, targetManifest],
    [validation.meshesPath, targetMeshes],
  ]) {
    fs.copyFileSync(src, dst);
    copied.push(path.basename(dst));
  }
  for (const part of validation.parts) {
    fs.copyFileSync(part.absPath, path.join(targetPartsDir, part.basename));
    copied.push(path.join('assets', 'parts', part.basename));
  }
  const removed = [];
  for (const name of existingPngs) {
    if (referencedBasenames.has(name)) continue;
    fs.rmSync(path.join(targetPartsDir, name), { force: true });
    removed.push(name);
  }

  return {
    ok: true,
    checkOnly: false,
    setId,
    targetDir,
    sourceRoot: resolvedSource,
    manifestParts: validation.manifestParts,
    character: validation.character,
    totalBytes: validation.totalBytes,
    copied,
    removed,
  };
}

function parseArgs(argv) {
  const args = { set: 'v3', from: null, check: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') args.check = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--set' || arg === '--from') {
      const value = argv[i + 1];
      if (!value) throw new Error(`Missing value for ${arg}`);
      if (arg === '--set') args.set = value;
      else args.from = value;
      i += 1;
    } else if (arg.startsWith('--set=')) {
      args.set = arg.slice('--set='.length);
    } else if (arg.startsWith('--from=')) {
      args.from = arg.slice('--from='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[assets:live2d] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (args.help) {
    console.log(
      'Usage: node scripts/sync-live2d-assets.mjs --set <v3|classic-v2|all> [--from <workspace>] [--check]',
    );
    return;
  }
  const ids = args.set === 'all' ? Object.keys(LIVE2D_ASSET_SET_TARGETS) : [args.set];
  if (args.from && ids.length > 1) {
    console.error('[assets:live2d] --from can only be used with a single --set');
    process.exit(1);
  }

  let allOk = true;
  for (const setId of ids) {
    if (!LIVE2D_ASSET_SET_TARGETS[setId]) {
      console.error(
        `[assets:live2d] Unknown set "${setId}". Available: ${Object.keys(LIVE2D_ASSET_SET_TARGETS).join(', ')}`,
      );
      process.exit(1);
    }
    const result = syncLive2DAssetSet({
      setId,
      sourceRoot: args.from ?? undefined,
      checkOnly: args.check,
    });
    allOk = allOk && result.ok;
    if (!result.ok && result.errors?.length) {
      console.error(`[assets:live2d] ${setId} invalid source (${result.sourceRoot}):`);
      for (const error of result.errors) console.error(`  - ${error}`);
    } else if (result.checkOnly) {
      const miB = (result.totalBytes / (1024 * 1024)).toFixed(2);
      if (result.inSync) {
        console.log(
          `[assets:live2d] ${setId} in sync (${result.manifestParts} parts, ${miB} MiB): ${result.targetDir}`,
        );
      } else {
        console.log(
          `[assets:live2d] ${setId} OUT OF SYNC: missing=[${(result.missing ?? []).join(', ')}] mismatched=[${(result.mismatched ?? []).join(', ')}] extraPng=[${(result.extra ?? []).join(', ')}]`,
        );
      }
    } else {
      const miB = (result.totalBytes / (1024 * 1024)).toFixed(2);
      console.log(
        `[assets:live2d] Synced ${setId}: ${result.manifestParts} parts, ${miB} MiB -> ${result.targetDir}` +
          (result.removed.length > 0 ? ` (pruned ${result.removed.length} stale PNG)` : ''),
      );
    }
  }
  process.exit(allOk ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}