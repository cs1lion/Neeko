import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultCapabilityCandidates,
  loadNeekoCapabilities,
} from '../voice/voice-action-guard.js';

const REPO_CAPABILITIES = path.resolve(
  __dirname,
  '../../../client/public/models/neeko_capabilities.json',
);

const RESTORE: Array<() => void> = [];

afterEach(() => {
  while (RESTORE.length > 0) RESTORE.pop()!();
});

describe('voice action guard capability manifest resolution', () => {
  it('keeps the developer checkout public/ manifest as the first candidate', () => {
    const candidates = defaultCapabilityCandidates({});
    expect(candidates[0]).toBe(
      path.resolve(process.cwd(), 'apps/client/public/models/neeko_capabilities.json'),
    );
  });

  it('includes NEEKO_CLIENT_DIST_DIR/models manifest for the all-in-one cloud layout', () => {
    const distManifest = path.join(
      '/opt/neeko/apps/client/dist',
      'models/neeko_capabilities.json',
    );
    const candidates = defaultCapabilityCandidates({
      NEEKO_CLIENT_DIST_DIR: '/opt/neeko/apps/client/dist',
    });
    expect(candidates).toContain(distManifest);
    expect(candidates.indexOf(distManifest)).toBe(1);
  });

  it('loads the manifest from the deployed dist layout when public/ is absent', () => {
    const distRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-dist-'));
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-cwd-'));
    fs.mkdirSync(path.join(distRoot, 'models'), { recursive: true });
    fs.copyFileSync(REPO_CAPABILITIES, path.join(distRoot, 'models', 'neeko_capabilities.json'));

    const previousDist = process.env.NEEKO_CLIENT_DIST_DIR;
    const previousCwd = process.cwd();
    RESTORE.push(() => {
      process.chdir(previousCwd);
      if (previousDist === undefined) delete process.env.NEEKO_CLIENT_DIST_DIR;
      else process.env.NEEKO_CLIENT_DIST_DIR = previousDist;
      fs.rmSync(distRoot, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    });

    process.env.NEEKO_CLIENT_DIST_DIR = distRoot;
    process.chdir(workDir);

    const loaded = loadNeekoCapabilities();
    expect(loaded.version).toBeTruthy();
    expect(typeof loaded.animations.slots).toBe('object');
    expect(Object.keys(loaded.animations.slots).length).toBeGreaterThan(0);
  });
});
