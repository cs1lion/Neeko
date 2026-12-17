import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_VRM_FILENAME,
  fetchVrmAsset,
  hasValidGltfMagic,
  resolveVrmDownloadUrl,
  verifyVrmFile,
} from '../fetch-vrm.mjs';
import { checkBundledLive2DAssets, ensureLocalEnvFile, REPO_ROOT } from '../setup.mjs';

describe('PR-4 Turnkey Assets & Onboarding (fetch-vrm & setup)', () => {
  it('verifies bundled 64 Live2D runtime assets under apps/client/public/neeko-assets', () => {
    const check = checkBundledLive2DAssets(REPO_ROOT);
    assert.equal(check.ok, true);
    assert.equal(check.hasRig, true);
    assert.equal(check.hasMeshes, true);
    assert.equal(check.partCount, 62);
  });

  it('resolves default GitHub Release URL and honors NEEKO_VRM_URL / tag overrides', () => {
    const defaultUrl = resolveVrmDownloadUrl({});
    assert.ok(defaultUrl.endsWith(`/cs1lion/Neeko/releases/download/assets-vrm-g7/${DEFAULT_VRM_FILENAME}`));

    const taggedUrl = resolveVrmDownloadUrl({
      NEEKO_VRM_REPO: 'myorg/neeko-fork',
      NEEKO_VRM_RELEASE_TAG: 'v1.0.0',
    });
    assert.ok(taggedUrl.endsWith(`/myorg/neeko-fork/releases/download/v1.0.0/${DEFAULT_VRM_FILENAME}`));
  });

  it('validates glTF magic header and SHA-256, and caches verified VRM downloads', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-vrm-test-'));
    try {
      const fakePayload = Buffer.concat([Buffer.from('glTF', 'ascii'), Buffer.alloc(64, 0x2a)]);
      const expectedSha = crypto.createHash('sha256').update(fakePayload).digest('hex');
      const destPath = path.join(tmpDir, 'models', DEFAULT_VRM_FILENAME);

      let fetchCount = 0;
      const fakeFetch = async () => {
        fetchCount += 1;
        return new Response(fakePayload, { status: 200 });
      };

      const first = await fetchVrmAsset({
        repoRoot: tmpDir,
        destPath,
        downloadUrl: 'memory://vrm',
        expectedSha256: expectedSha,
        fetchImpl: fakeFetch,
        log: () => {},
      });
      assert.equal(first.ok, true);
      assert.equal(first.status, 'downloaded');
      assert.equal(fetchCount, 1);
      assert.equal(hasValidGltfMagic(destPath), true);

      const verified = await verifyVrmFile(destPath, { expectedSha256: expectedSha });
      assert.equal(verified.ok, true);
      assert.equal(verified.reason, 'sha256_verified');

      // Second call hits cache without re-downloading
      const second = await fetchVrmAsset({
        repoRoot: tmpDir,
        destPath,
        downloadUrl: 'memory://vrm',
        expectedSha256: expectedSha,
        fetchImpl: fakeFetch,
        log: () => {},
      });
      assert.equal(second.ok, true);
      assert.equal(second.status, 'cached');
      assert.equal(fetchCount, 1);

      // Optional mode degrades cleanly on 404 without throwing
      const failed = await fetchVrmAsset({
        repoRoot: tmpDir,
        destPath: path.join(tmpDir, 'models', 'missing.vrm'),
        downloadUrl: 'memory://404',
        expectedSha256: expectedSha,
        optional: true,
        fetchImpl: async () => new Response('not found', { status: 404 }),
        log: () => {},
      });
      assert.equal(failed.ok, true);
      assert.equal(failed.status, 'skipped_unavailable');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bootstraps local env file with random internal token and preserves existing file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-setup-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'template.cfg'),
        [
          '# NEEKO_OWNER_TOKEN=replace-with-at-least-24-random-characters',
          'NEEKO_INTERNAL_TOKEN=replace-with-shared-internal-hmac-or-bearer-token',
          'NEEKO_LLM_API_KEY=',
        ].join('\n'),
        'utf8',
      );

      const first = ensureLocalEnvFile(tmpDir, {
        envFileName: 'local.cfg',
        exampleFileName: 'template.cfg',
      });
      assert.equal(first.created, true);
      assert.equal(first.hasLlmKey, false);

      const written = fs.readFileSync(path.join(tmpDir, 'local.cfg'), 'utf8');
      assert.doesNotMatch(written, /replace-with-shared-internal/);
      assert.match(written, /^NEEKO_INTERNAL_TOKEN=[0-9a-f]{48}$/m);

      // Second call preserves existing file and detects configured LLM key
      fs.writeFileSync(
        path.join(tmpDir, 'local.cfg'),
        written.replace('NEEKO_LLM_API_KEY=', 'NEEKO_LLM_API_KEY=sk-test-placeholder'),
        'utf8',
      );
      const second = ensureLocalEnvFile(tmpDir, {
        envFileName: 'local.cfg',
        exampleFileName: 'template.cfg',
      });
      assert.equal(second.created, false);
      assert.equal(second.hasLlmKey, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
