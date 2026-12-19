import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_STORE_DIR,
  INSTALL_FLAGS,
  PNPM_VERSION,
  buildPnpmEnv,
  copyStoreToTask,
  getInstallEntryCommand,
  getPrepareCommand,
  getVerificationCommands,
} from '../prepare-coding-store.mjs';

describe('prepare-coding-store', () => {
  it('copies metadata only into a new task-local directory and preserves existing data', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-store-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repoRoot = path.join(root, 'task');
    const storeDir = path.join(root, 'store');
    await mkdir(repoRoot);
    await mkdir(storeDir);
    await writeFile(path.join(storeDir, 'metadata'), 'warm');
    const copy = localStoreDir => copyStoreToTask({ repoRoot, storeDir, localStoreDir });
    for (const dir of ['.', '..', '../store', storeDir]) await assert.rejects(copy(dir));
    const dest = await copy('.cache');
    assert.equal(await readFile(path.join(dest, 'metadata'), 'utf8'), 'warm');
    await writeFile(path.join(dest, 'metadata'), 'keep');
    await assert.rejects(copy('.cache'), { code: 'EEXIST' });
    assert.equal(await readFile(path.join(dest, 'metadata'), 'utf8'), 'keep');
  });

  it('pins the image toolchain pnpm version and the no-script install flags', () => {
    assert.equal(PNPM_VERSION, '11.21.0');
    assert.deepEqual(INSTALL_FLAGS, [
      'install',
      '--offline',
      '--frozen-lockfile',
      '--ignore-scripts',
    ]);
  });

  it('builds a fetch command that only warms the mounted store', () => {
    assert.deepEqual(getPrepareCommand(), [
      'pnpm',
      'fetch',
      '--frozen-lockfile',
      '--ignore-scripts',
      '--store-dir',
      DEFAULT_STORE_DIR,
    ]);
  });

  it('returns the worker verification argv in the required order', () => {
    assert.deepEqual(getVerificationCommands('/mnt/pnpm-store'), [
      [
        'pnpm',
        'install',
        '--offline',
        '--frozen-lockfile',
        '--ignore-scripts',
        '--store-dir',
        '/mnt/pnpm-store',
      ],
      ['pnpm', 'typecheck'],
      ['pnpm', 'test'],
    ]);
  });

  it('offers a task-local copy entrypoint without changing the verify argv contract', () => {
    assert.deepEqual(getInstallEntryCommand({ storeDir: '/mnt/pnpm-store' }), [
      'node',
      'scripts/prepare-coding-store.mjs',
      'install',
      '--store-dir',
      '/mnt/pnpm-store',
      '--local-store-dir',
      '.neeko-pnpm-store',
    ]);
  });

  it('drops inherited credentials and disables user/project install configuration', () => {
    const env = buildPnpmEnv(
      {
        PATH: '/usr/bin',
        NEEKO_LLM_API_KEY: 'secret',
        NEEKO_MCP_HOST_AUTH_TOKEN: 'secret',
        NODE_AUTH_TOKEN: 'secret',
        npm_config_userconfig: '/home/user/.npmrc',
      },
      '/tmp/clean-home',
    );
    assert.deepEqual(env, {
      PATH: '/usr/bin',
      HOME: '/tmp/clean-home',
      CI: 'true',
      USERPROFILE: '/tmp/clean-home',
      NPM_CONFIG_USERCONFIG: '/dev/null',
      npm_config_userconfig: '/dev/null',
      NPM_CONFIG_GLOBALCONFIG: '/dev/null',
      npm_config_globalconfig: '/dev/null',
      npm_config_ignore_scripts: 'true',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    });
  });
});
