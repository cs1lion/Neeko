#!/usr/bin/env node

/**
 * Prepare and consume a pnpm store for isolated coding verification.
 *
 * The source checkout is read-only during `prepare`. `pnpm fetch` fills only
 * the mounted store and never creates a workspace install. Verification uses
 * the argv returned by getVerificationCommands(), so the worker does not need
 * to trust arbitrary task-provided environment variables.
 */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, cp, mkdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PNPM_VERSION = '11.21.0';
export const DEFAULT_REPO_ROOT = '/src';
export const DEFAULT_STORE_DIR = '/pnpm/store';
export const INSTALL_FLAGS = Object.freeze([
  'install',
  '--offline',
  '--frozen-lockfile',
  '--ignore-scripts',
]);

const SAFE_ENV_KEYS = Object.freeze([
  'CI',
  'COREPACK_HOME',
  'LANG',
  'LC_ALL',
  'PATH',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
]);

function requireAbsolutePath(value, label) {
  const resolved = String(value ?? '').trim();
  const absolute = resolved.startsWith('/') || path.isAbsolute(resolved) || path.win32.isAbsolute(resolved);
  if (!resolved || !absolute) {
    throw new Error(`${label} must be an absolute path`);
  }
  return resolved.startsWith('/') ? path.posix.normalize(resolved) : path.normalize(resolved);
}

function resolveLocalStorePath(repoRoot, value) {
  const raw = String(value ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(raw) || raw === '.' || raw === '..') {
    throw new Error('local store must be a new directory directly inside the task');
  }
  return path.resolve(repoRoot, raw);
}

function storeHome(storeDir) {
  return path.join(storeDir, '.pnpm-home');
}

function isWithin(parent, child) {
  const parentPath = path.resolve(parent);
  const childPath = path.resolve(child);
  return childPath === parentPath || childPath.startsWith(`${parentPath}${path.sep}`);
}

export function buildPnpmEnv(baseEnv = process.env, home = '/tmp/neeko-coding-home') {
  const env = {};
  for (const key of SAFE_ENV_KEYS) {
    if (typeof baseEnv[key] === 'string' && baseEnv[key] !== '') env[key] = baseEnv[key];
  }
  env.HOME = home;
  env.CI = 'true';
  env.USERPROFILE = home;
  env.NPM_CONFIG_USERCONFIG = '/dev/null';
  env.npm_config_userconfig = '/dev/null';
  env.NPM_CONFIG_GLOBALCONFIG = '/dev/null';
  env.npm_config_globalconfig = '/dev/null';
  env.npm_config_ignore_scripts = 'true';
  env.npm_config_audit = 'false';
  env.npm_config_fund = 'false';
  return env;
}

export function getPrepareCommand(storeDir = DEFAULT_STORE_DIR) {
  const store = requireAbsolutePath(storeDir, 'store directory');
  return ['pnpm', 'fetch', '--frozen-lockfile', '--ignore-scripts', '--store-dir', store];
}

export function getVerificationCommands(storeDir = DEFAULT_STORE_DIR) {
  const store = requireAbsolutePath(storeDir, 'store directory');
  return [
    ['pnpm', ...INSTALL_FLAGS, '--store-dir', store],
    ['pnpm', 'typecheck'],
    ['pnpm', 'test'],
  ];
}

export function getInstallEntryCommand({
  storeDir = DEFAULT_STORE_DIR,
  localStoreDir = '.neeko-pnpm-store',
} = {}) {
  const store = requireAbsolutePath(storeDir, 'store directory');
  if (!String(localStoreDir).trim()) throw new Error('local store directory must not be empty');
  return [
    'node',
    'scripts/prepare-coding-store.mjs',
    'install',
    '--store-dir',
    store,
    '--local-store-dir',
    String(localStoreDir),
  ];
}

export async function runCommand(
  argv,
  { cwd, env = process.env, spawnImpl = spawn, maxOutputChars = 16_384 } = {},
) {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((arg) => typeof arg !== 'string')) {
    throw new Error('command argv must be a non-empty string array');
  }
  if (!cwd) throw new Error('command cwd is required');
  return new Promise((resolve, reject) => {
    const child = spawnImpl(argv[0], argv.slice(1), {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const append = (chunk) => {
      if (output.length < maxOutputChars) {
        output += chunk.toString('utf8').slice(0, maxOutputChars - output.length);
      }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.once('error', reject);
    child.once('close', (code, signal) => {
      const result = { argv: [...argv], exitCode: code ?? -1, signal: signal ?? null, output };
      if (result.exitCode !== 0) {
        reject(new Error(`${argv.join(' ')} failed (exit ${result.exitCode}): ${output}`));
      } else {
        resolve(result);
      }
    });
  });
}

async function assertRepoRoot(repoRoot) {
  const root = await realpath(repoRoot);
  for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    await access(path.join(root, file));
  }
  return root;
}

async function sha256File(filePath) {
  const data = await readFile(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

export async function prepareStore({
  repoRoot = DEFAULT_REPO_ROOT,
  storeDir = DEFAULT_STORE_DIR,
  env,
  run = runCommand,
} = {}) {
  const root = await assertRepoRoot(repoRoot);
  const store = requireAbsolutePath(storeDir, 'store directory');
  await mkdir(store, { recursive: true });
  const result = await run(getPrepareCommand(store), {
    cwd: root,
    env: env ?? buildPnpmEnv(process.env, storeHome(store)),
  });
  return {
    repoRoot: root,
    storeDir: store,
    lockfileSha256: await sha256File(path.join(root, 'pnpm-lock.yaml')),
    command: result.argv,
    output: result.output,
  };
}

export async function copyStoreToTask({ storeDir, repoRoot, localStoreDir }) {
  const source = await realpath(requireAbsolutePath(storeDir, 'store directory'));
  const destination = resolveLocalStorePath(await realpath(repoRoot), localStoreDir);
  if (isWithin(source, destination)) {
    throw new Error('local store directory cannot be inside the mounted store');
  }
  // Never remove or merge a caller-selected path, including an existing symlink.
  await mkdir(destination, { mode: 0o700 });
  await cp(source, destination, { recursive: true, force: false });
  return destination;
}

export async function installOffline({
  repoRoot = process.cwd(),
  storeDir = DEFAULT_STORE_DIR,
  localStoreDir,
  env,
  run = runCommand,
} = {}) {
  const root = await assertRepoRoot(repoRoot);
  const mountedStore = requireAbsolutePath(storeDir, 'store directory');
  let effectiveStore = mountedStore;
  let copiedStore = null;
  if (localStoreDir !== undefined) {
    copiedStore = await copyStoreToTask({
      storeDir: mountedStore,
      repoRoot: root,
      localStoreDir,
    });
    effectiveStore = copiedStore;
  }
  const command = ['pnpm', ...INSTALL_FLAGS, '--store-dir', effectiveStore];
  const result = await run(command, {
    cwd: root,
    env: env ?? buildPnpmEnv(process.env, storeHome(effectiveStore)),
  });
  return {
    repoRoot: root,
    storeDir: effectiveStore,
    copiedStore,
    command: result.argv,
    output: result.output,
  };
}

function parseArgs(argv) {
  const options = {
    command: 'prepare',
    repoRoot: process.cwd(),
    storeDir: DEFAULT_STORE_DIR,
    localStoreDir: undefined,
    json: false,
  };
  let commandSeen = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!commandSeen && !arg.startsWith('-')) {
      if (!['prepare', 'install', 'commands'].includes(arg)) throw new Error(`unknown command: ${arg}`);
      options.command = arg;
      commandSeen = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--repo') {
      options.repoRoot = argv[++i];
      continue;
    }
    if (arg === '--store-dir') {
      options.storeDir = argv[++i];
      continue;
    }
    if (arg === '--local-store-dir') {
      options.localStoreDir = argv[++i];
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.command = 'help';
      continue;
    }
    throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function printHelp() {
  console.log('Usage: node scripts/prepare-coding-store.mjs <prepare|install|commands> [options]');
  console.log('  --repo <absolute-path>             trusted checkout, default /src');
  console.log('  --store-dir <absolute-path>        mounted pnpm store, default /pnpm/store');
  console.log('  --local-store-dir <path>           copy mounted store before install');
  console.log('  --json                              print a machine-readable result');
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.command === 'help') {
    printHelp();
    return 0;
  }
  if (options.command === 'commands') {
    const result = {
      image: 'node:22.22-slim',
      pnpm: PNPM_VERSION,
      storeDir: requireAbsolutePath(options.storeDir, 'store directory'),
      env: {
        NPM_CONFIG_USERCONFIG: '/dev/null',
        NPM_CONFIG_GLOBALCONFIG: '/dev/null',
        npm_config_ignore_scripts: 'true',
      },
      verifyArgv: getVerificationCommands(options.storeDir),
      copyInstallArgv: getInstallEntryCommand({ storeDir: options.storeDir }),
    };
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  const result = options.command === 'prepare'
    ? await prepareStore({ repoRoot: options.repoRoot, storeDir: options.storeDir })
    : await installOffline({
        repoRoot: options.repoRoot,
        storeDir: options.storeDir,
        localStoreDir: options.localStoreDir,
      });
  console.log(options.json ? JSON.stringify(result, null, 2) : `${options.command} complete: ${result.storeDir}`);
  return 0;
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((error) => {
    console.error(`[prepare-coding-store] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
