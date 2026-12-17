import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  syncLive2DAssetSet,
  validateLive2DWorkspace,
} from '../sync-live2d-assets.mjs';

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function writeWorkspace(root, { partFiles = ['Head_Face.png'], omitFile = null, meshExtra = null } = {}) {
  fs.mkdirSync(path.join(root, 'output'), { recursive: true });
  fs.mkdirSync(path.join(root, 'assets', 'parts'), { recursive: true });
  const parts = partFiles.map((name, i) => ({
    id: name.replace(/\.png$/, ''),
    file: `assets/parts/${name}`,
    z_index: i,
  }));
  for (const name of partFiles) {
    if (name === omitFile) continue;
    fs.writeFileSync(path.join(root, 'assets', 'parts', name), ONE_PX_PNG);
  }
  const meshes = {
    schema_version: '1.0.0',
    character: 'Test',
    part_count: parts.length,
    meshes: Object.fromEntries(parts.map((p) => [p.id, { id: p.id }])),
  };
  if (meshExtra) meshes.meshes[meshExtra] = { id: meshExtra };
  fs.writeFileSync(
    path.join(root, 'output', 'neeko_rig_manifest.json'),
    JSON.stringify({
      schema_version: '1.0.0',
      character: 'Test',
      part_count: parts.length,
      parts,
    }),
  );
  fs.writeFileSync(path.join(root, 'output', 'neeko_studio_meshes.json'), JSON.stringify(meshes));
}

describe('Live2D asset set sync (scripts/sync-live2d-assets.mjs)', () => {
  it('validates a complete workspace and reports missing files or mesh drift', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-live2d-sync-'));
    try {
      const src = path.join(tmp, 'src');
      writeWorkspace(src);
      const ok = validateLive2DWorkspace(src);
      assert.equal(ok.ok, true);
      assert.equal(ok.manifestParts, 1);
      assert.equal(ok.parts[0].basename, 'Head_Face.png');

      const missing = path.join(tmp, 'missing');
      writeWorkspace(missing, { omitFile: 'Head_Face.png' });
      const bad = validateLive2DWorkspace(missing);
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('missing PNG')));

      const drift = path.join(tmp, 'drift');
      writeWorkspace(drift, { meshExtra: 'Ghost_Part' });
      const driftReport = validateLive2DWorkspace(drift);
      assert.equal(driftReport.ok, false);
      assert.ok(driftReport.errors.some((e) => e.includes('Ghost_Part')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('copies runtime files, prunes stale PNGs, and supports --check comparison', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-live2d-sync-'));
    try {
      const repo = path.join(tmp, 'repo');
      const src = path.join(tmp, 'src');
      writeWorkspace(src, { partFiles: ['Head_Face.png', 'Cat_Tail.png'] });
      // A stray authoring artifact that is not referenced by the manifest must not be copied.
      fs.writeFileSync(path.join(src, 'assets', 'parts', 'parts_manifest.json'), '{}');

      const targetDir = path.join(repo, 'apps', 'client', 'public', 'neeko-assets', 'classic-v2');
      fs.mkdirSync(path.join(targetDir, 'assets', 'parts'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'assets', 'parts', 'Stale_Part.png'), ONE_PX_PNG);

      const synced = syncLive2DAssetSet({ repoRoot: repo, setId: 'classic-v2', sourceRoot: src });
      assert.equal(synced.ok, true);
      assert.equal(synced.manifestParts, 2);
      assert.deepEqual(synced.removed, ['Stale_Part.png']);
      assert.equal(fs.existsSync(path.join(targetDir, 'assets', 'parts', 'Head_Face.png')), true);
      assert.equal(fs.existsSync(path.join(targetDir, 'assets', 'parts', 'parts_manifest.json')), false);
      assert.equal(fs.existsSync(path.join(targetDir, 'assets', 'parts', 'Stale_Part.png')), false);

      const inSync = syncLive2DAssetSet({
        repoRoot: repo,
        setId: 'classic-v2',
        sourceRoot: src,
        checkOnly: true,
      });
      assert.equal(inSync.ok, true);
      assert.equal(inSync.inSync, true);

      // Editing the source makes --check report a mismatch without writing.
      fs.writeFileSync(path.join(src, 'assets', 'parts', 'Cat_Tail.png'), Buffer.concat([ONE_PX_PNG, Buffer.from([0])]));
      const drifted = syncLive2DAssetSet({
        repoRoot: repo,
        setId: 'classic-v2',
        sourceRoot: src,
        checkOnly: true,
      });
      assert.equal(drifted.ok, false);
      assert.deepEqual(drifted.mismatched, ['Cat_Tail.png']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});