import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_VRM_FILENAME,
  UNIFIED_VRM_RELEASE_TAG,
  VRM_ASSETS,
  VRM_MANIFEST_PATH,
  fetchVrmAsset,
  hasValidGltfMagic,
  resolveVrmCandidateUrls,
  resolveVrmDownloadUrl,
  verifyVrmFile,
} from '../fetch-vrm.mjs';
import { checkBundledLive2DAssets, ensureLocalEnvFile, REPO_ROOT } from '../setup.mjs';

describe('PR-4 Turnkey Assets & Onboarding (fetch-vrm & setup)', () => {
  it('verifies bundled Live2D runtime asset sets (v3 default + classic-v2) under apps/client/public/neeko-assets', () => {
    const check = checkBundledLive2DAssets(REPO_ROOT);
    assert.equal(check.ok, true);
    assert.equal(check.hasCatalog, true);
    assert.equal(check.v3.hasRig, true);
    assert.equal(check.v3.hasMeshes, true);
    assert.equal(check.v3.manifestPartCount, 46);
    assert.equal(check.v3.missingParts, 0);
    assert.equal(check.v3.partCount, 46);
    assert.equal(check.classic.hasRig, true);
    assert.equal(check.classic.hasMeshes, true);
    assert.equal(check.classic.manifestPartCount, 59);
    assert.equal(check.classic.missingParts, 0);
    assert.equal(check.classic.partCount, 62);
  });

  it('resolves default GitHub Release URL (v3) and honors per-set / tag overrides', () => {
    const defaultUrl = resolveVrmDownloadUrl({});
    assert.ok(defaultUrl.endsWith(`/cs1lion/Neeko/releases/download/assets-vrm-v3-20261218/${DEFAULT_VRM_FILENAME}`));

    const g7Url = resolveVrmDownloadUrl({}, 'g7');
    assert.ok(g7Url.endsWith(`/cs1lion/Neeko/releases/download/assets-vrm-g7-20261218/${VRM_ASSETS.g7.filename}`));

    const taggedUrl = resolveVrmDownloadUrl({
      NEEKO_VRM_REPO: 'myorg/neeko-fork',
      NEEKO_VRM_RELEASE_TAG: 'v1.0.0',
    });
    assert.ok(taggedUrl.endsWith(`/myorg/neeko-fork/releases/download/v1.0.0/${DEFAULT_VRM_FILENAME}`));

    assert.equal(fs.existsSync(VRM_MANIFEST_PATH), true);
    for (const asset of Object.values(VRM_ASSETS)) {
      assert.equal(asset.sha256.length, 64);
      assert.ok(asset.bytes > 0);
      assert.ok(resolveVrmDownloadUrl({}, asset.id).endsWith(`/${asset.releaseTag}/${asset.filename}`));
      const candidates = resolveVrmCandidateUrls({}, asset.id);
      assert.equal(candidates.length, 2);
      assert.ok(candidates[1].endsWith(`/${UNIFIED_VRM_RELEASE_TAG}/${asset.filename}`));
    }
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

      // Falls back to unified assets-vrm release when per-set tag returns 404
      const seenUrls = [];
      const fallbackRes = await fetchVrmAsset({
        repoRoot: tmpDir,
        assetId: 'g7',
        destPath: path.join(tmpDir, 'models', 'fallback_g7.vrm'),
        expectedSha256: expectedSha,
        fetchImpl: async (url) => {
          seenUrls.push(String(url));
          if (String(url).includes('/assets-vrm-g7-20261218/')) {
            return new Response('not found', { status: 404 });
          }
          return new Response(fakePayload, { status: 200 });
        },
        log: () => {},
      });
      assert.equal(fallbackRes.ok, true);
      assert.equal(fallbackRes.status, 'downloaded');
      assert.equal(seenUrls.length, 2);
      assert.ok(seenUrls[0].includes('/assets-vrm-g7-20261218/'));
      assert.ok(seenUrls[1].includes(`/${UNIFIED_VRM_RELEASE_TAG}/`));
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
