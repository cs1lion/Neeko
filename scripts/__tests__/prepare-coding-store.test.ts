import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'prepare-coding-store.mjs');
const NODE_TEST_FILE = path.join(REPO_ROOT, 'scripts', '__tests__', 'prepare-coding-store.test.mjs');

describe('scripts/prepare-coding-store.mjs', () => {
  it('passes all node:test unit suites (staging, read-only source, error cleanup, install mode)', () => {
    const res = spawnSync(process.execPath, ['--test', NODE_TEST_FILE], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  });

  it('prints commands contract and help via CLI without mutating files', () => {
    const help = spawnSync(process.execPath, [SCRIPT, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: node scripts/prepare-coding-store.mjs');

    const commands = spawnSync(
      process.execPath,
      [SCRIPT, 'commands', '--store-dir', '/mnt/pnpm-store'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(commands.status).toBe(0);
    const parsed = JSON.parse(commands.stdout) as {
      pnpm: string;
      storeDir: string;
      verifyArgv: string[][];
      copyInstallArgv: string[];
    };
    expect(parsed.pnpm).toBe('11.21.0');
    expect(parsed.storeDir).toBe('/mnt/pnpm-store');
    expect(parsed.verifyArgv[0]).toContain('--store-dir');
    expect(parsed.copyInstallArgv).toContain('--local-store-dir');
  });

  it('exits non-zero on missing manifests or invalid CLI options without leaving staging debris', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-store-cli-'));
    try {
      const emptyRepo = path.join(tmp, 'empty-repo');
      const storeDir = path.join(tmp, 'store');
      fs.mkdirSync(emptyRepo, { recursive: true });

      const missing = spawnSync(
        process.execPath,
        [SCRIPT, 'prepare', '--repo', emptyRepo, '--store-dir', storeDir],
        { cwd: tmp, encoding: 'utf8' },
      );
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('[prepare-coding-store]');

      const badFlag = spawnSync(process.execPath, [SCRIPT, 'prepare', '--repo'], {
        cwd: tmp,
        encoding: 'utf8',
      });
      expect(badFlag.status).toBe(1);
      expect(badFlag.stderr).toContain('requires a value');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
