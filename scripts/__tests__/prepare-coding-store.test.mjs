import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_STORE_DIR,
  INSTALL_FLAGS,
  PNPM_VERSION,
  PREPARE_MANIFEST_FILES,
  buildPnpmEnv,
  copyStoreToTask,
  getInstallEntryCommand,
  getPrepareCommand,
  getVerificationCommands,
  installOffline,
  parseArgs,
  prepareStore,
  stagePrepareManifests,
} from '../prepare-coding-store.mjs';

async function writeMinimalRepo(repoRoot, { lockfile = "lockfileVersion: '9.0'\nimporters:\n  .: {}\n" } = {}) {
  await mkdir(repoRoot, { recursive: true });
  await writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'test-repo', version: '0.1.0', private: true, packageManager: `pnpm@${PNPM_VERSION}` }),
    'utf8',
  );
  await writeFile(path.join(repoRoot, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n", 'utf8');
  await writeFile(path.join(repoRoot, 'pnpm-lock.yaml'), lockfile, 'utf8');
  return crypto.createHash('sha256').update(Buffer.from(lockfile, 'utf8')).digest('hex');
}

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
    assert.deepEqual(PREPARE_MANIFEST_FILES, [
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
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

  it('stages read-only source manifests into a writable temp dir, never mutates --repo, and cleans up after success', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-store-ro-'));
    const repoRoot = path.join(root, 'src');
    const storeDir = path.join(root, 'store');
    const stageBase = path.join(root, 'tmp');
    await mkdir(stageBase, { recursive: true });
    t.after(async () => {
      // Restore write perms on POSIX before cleanup
      await chmod(repoRoot, 0o755).catch(() => undefined);
      for (const file of PREPARE_MANIFEST_FILES) {
        await chmod(path.join(repoRoot, file), 0o644).catch(() => undefined);
      }
      await rm(root, { recursive: true, force: true });
    });

    const expectedSha = await writeMinimalRepo(repoRoot);
    await writeFile(path.join(repoRoot, '.npmrc'), '//registry.npmjs.org/:_authToken=leaked\n', 'utf8');
    // Mark source files and directory read-only to simulate /src:ro
    for (const file of PREPARE_MANIFEST_FILES) {
      await chmod(path.join(repoRoot, file), 0o444);
    }
    if (process.platform !== 'win32') {
      await chmod(repoRoot, 0o555);
    }

    let observedCwd = null;
    const result = await prepareStore({
      repoRoot,
      storeDir,
      tempBaseDir: stageBase,
      run: async (argv, { cwd }) => {
        observedCwd = cwd;
        assert.notEqual(path.resolve(cwd), path.resolve(repoRoot));
        // Only the 3 required root manifests are staged (never .npmrc)
        const stagedFiles = (await readdir(cwd)).sort();
        assert.deepEqual(stagedFiles, [...PREPARE_MANIFEST_FILES].sort());
        // Simulate pnpm@11.21.0 writing temp lockfile and creating node_modules in cwd
        await writeFile(path.join(cwd, '.pnpm-lock.yaml.tmp'), 'temp', 'utf8');
        await writeFile(path.join(cwd, 'pnpm-lock.yaml'), 'mutated-in-stage', 'utf8');
        await mkdir(path.join(cwd, 'node_modules', '.pnpm'), { recursive: true });
        return { argv, exitCode: 0, signal: null, output: 'Already up to date\n' };
      },
    });

    assert.ok(observedCwd);
    assert.equal(result.lockfileSha256, expectedSha);
    assert.equal(result.storeDir, path.normalize(storeDir));
    // Staging directory must be completely cleaned up after prepareStore returns
    assert.deepEqual(await readdir(stageBase), []);
    // Source checkout remains completely untouched
    const srcEntries = (await readdir(repoRoot)).sort();
    assert.deepEqual(srcEntries, ['.npmrc', ...PREPARE_MANIFEST_FILES].sort());
    assert.ok(!(await readFile(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8')).includes('mutated'));
  });

  it('cleans up temporary staging directory even when pnpm fetch fails and preserves the original error', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-store-fail-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repoRoot = path.join(root, 'src');
    const storeDir = path.join(root, 'store');
    const stageBase = path.join(root, 'tmp');
    await mkdir(stageBase, { recursive: true });
    await writeMinimalRepo(repoRoot);

    await assert.rejects(
      prepareStore({
        repoRoot,
        storeDir,
        tempBaseDir: stageBase,
        run: async (_argv, { cwd }) => {
          await mkdir(path.join(cwd, 'node_modules'), { recursive: true });
          throw new Error('simulated fetch failure');
        },
      }),
      /simulated fetch failure/,
    );

    assert.deepEqual(await readdir(stageBase), []);
  });

  it('rejects missing manifests, symlinked manifests, and staging base inside repo or store', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-store-edge-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    // Missing pnpm-workspace.yaml
    const incompleteRepo = path.join(root, 'incomplete');
    await mkdir(incompleteRepo, { recursive: true });
    await writeFile(path.join(incompleteRepo, 'package.json'), '{}', 'utf8');
    await writeFile(path.join(incompleteRepo, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n", 'utf8');
    await assert.rejects(
      prepareStore({ repoRoot: incompleteRepo, storeDir: path.join(root, 'store') }),
    );

    // Staging base inside repoRoot must be rejected
    const goodRepo = path.join(root, 'good');
    await writeMinimalRepo(goodRepo);
    await assert.rejects(
      stagePrepareManifests(goodRepo, { tempBaseDir: goodRepo }),
      /cannot be inside repository root/,
    );

    // Staging base inside storeDir must be rejected
    const storeDir = path.join(root, 'store');
    await mkdir(storeDir, { recursive: true });
    await assert.rejects(
      prepareStore({
        repoRoot: goodRepo,
        storeDir,
        tempBaseDir: storeDir,
        run: async () => {
          throw new Error('should not execute run when staging inside storeDir');
        },
      }),
      /must be isolated/,
    );

    // Directory impersonating pnpm-lock.yaml must be rejected
    const dirManifestRepo = path.join(root, 'dir-manifest');
    await writeMinimalRepo(dirManifestRepo);
    await rm(path.join(dirManifestRepo, 'pnpm-lock.yaml'));
    await mkdir(path.join(dirManifestRepo, 'pnpm-lock.yaml'));
    await assert.rejects(
      prepareStore({ repoRoot: dirManifestRepo, storeDir }),
      /must be a regular file/,
    );

    // Symlinked manifest must be rejected when symlinks are supported
    const symRepo = path.join(root, 'sym-manifest');
    await writeMinimalRepo(symRepo);
    const outsideLock = path.join(root, 'outside-lock.yaml');
    await writeFile(outsideLock, "lockfileVersion: '9.0'\n", 'utf8');
    await rm(path.join(symRepo, 'pnpm-lock.yaml'));
    let symlinkCreated = false;
    try {
      await symlink(outsideLock, path.join(symRepo, 'pnpm-lock.yaml'));
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode / admin may disallow file symlinks
    }
    if (symlinkCreated) {
      await assert.rejects(
        prepareStore({ repoRoot: symRepo, storeDir }),
        /must be a regular file/,
      );
    }
  });

  it('keeps installOffline running directly in repoRoot with optional task-local store copy intact', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'neeko-store-install-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repoRoot = path.join(root, 'repo');
    const storeDir = path.join(root, 'mounted-store');
    await writeMinimalRepo(repoRoot);
    await mkdir(storeDir, { recursive: true });
    await writeFile(path.join(storeDir, 'index.json'), '{}', 'utf8');

    let observed = null;
    const result = await installOffline({
      repoRoot,
      storeDir,
      localStoreDir: '.neeko-pnpm-store',
      run: async (argv, opts) => {
        observed = { argv, cwd: opts.cwd };
        return { argv, exitCode: 0, signal: null, output: 'ok' };
      },
    });

    assert.ok(observed);
    assert.equal(path.resolve(observed.cwd), path.resolve(repoRoot));
    assert.equal(result.copiedStore, path.resolve(repoRoot, '.neeko-pnpm-store'));
    assert.equal(await readFile(path.join(result.copiedStore, 'index.json'), 'utf8'), '{}');
    assert.deepEqual(result.command, [
      'pnpm',
      ...INSTALL_FLAGS,
      '--store-dir',
      result.copiedStore,
    ]);
  });

  it('parses CLI arguments cleanly including --src alias and rejects missing option values', () => {
    assert.deepEqual(
      parseArgs(['prepare', '--src', '/src', '--store-dir', '/pnpm/store', '--json']),
      {
        command: 'prepare',
        repoRoot: '/src',
        storeDir: '/pnpm/store',
        localStoreDir: undefined,
        json: true,
      },
    );
    assert.deepEqual(
      parseArgs(['prepare', '--src=/src', '--store-dir=/pnpm/store', '--json']),
      {
        command: 'prepare',
        repoRoot: '/src',
        storeDir: '/pnpm/store',
        localStoreDir: undefined,
        json: true,
      },
    );
    assert.throws(() => parseArgs(['prepare', '--repo']), /requires a value/);
    assert.throws(() => parseArgs(['prepare', '--repo=']), /requires a value/);
    assert.throws(() => parseArgs(['prepare', '--store-dir', '--json']), /requires a value/);
    assert.throws(() => parseArgs(['install', '--local-store-dir']), /requires a value/);
    assert.throws(() => parseArgs(['bogus']), /unknown command/);
    assert.throws(() => parseArgs(['prepare', '--unknown']), /unknown option/);
  });
});
