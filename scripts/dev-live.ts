import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

interface ManagedChild {
  readonly name: string;
  readonly proc: ChildProcess;
}

const repoRoot = process.cwd();

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Load the repository-root `.env` for local runs before spawning children.
 * Existing environment variables always win; values are never printed.
 */
function loadRootEnvFile(): void {
  if (process.env.NODE_ENV === 'production') return;
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  let applied = 0;
  try {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!ENV_KEY_PATTERN.test(key) || process.env[key] !== undefined) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
      applied += 1;
    }
  } catch {
    return;
  }
  console.log(`[dev:live] loaded ${envPath} (${applied} new vars; existing environment preserved)`);
}

loadRootEnvFile();
const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const viteCli = path.join(repoRoot, 'apps', 'client', 'node_modules', 'vite', 'bin', 'vite.js');
const internalToken = process.env.NEEKO_INTERNAL_TOKEN ?? 'neeko-local-dev-internal-token';
const brainPort = Number(process.env.NEEKO_BRAIN_PORT ?? 4101);

const children: ManagedChild[] = [];
let shuttingDown = false;

function resolveUnifiedDataDir(): string {
  const raw = process.env.NEEKO_DATA_DIR?.trim();
  if (!raw) return path.join(repoRoot, 'data');
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(repoRoot, raw);
}

const unifiedDataDir = resolveUnifiedDataDir();

function spawnNodeService(
  name: string,
  nodeArgs: string[],
  cwd: string,
): ManagedChild {
  const proc = spawn(process.execPath, nodeArgs, {
    cwd,
    env: {
      ...process.env,
      NEEKO_DATA_DIR: unifiedDataDir,
      NEEKO_INTERNAL_TOKEN: internalToken,
    },
    stdio: 'inherit',
  });

  proc.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(`[dev:live] ${name} exited unexpectedly (code=${code}, signal=${signal})`);
      void shutdown(1);
    }
  });

  const entry = { name, proc };
  children.push(entry);
  return entry;
}

function forceKillProcessTree(proc: ChildProcess): void {
  if (proc.exitCode !== null || proc.signalCode !== null || proc.pid === undefined) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
    killer.unref();
    return;
  }
  try {
    proc.kill('SIGKILL');
  } catch {
    // Ignore if already exited
  }
}

async function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      forceKillProcessTree(proc);
      resolve();
    }, timeoutMs);

    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function requestGracefulBrainShutdown(): Promise<void> {
  try {
    const ownerToken =
      process.env.NEEKO_OWNER_TOKEN?.trim() ||
      process.env.NEEKO_OWNER_ACCESS_TOKEN?.trim() ||
      '';
    await fetch(`http://127.0.0.1:${brainPort}/internal/shutdown`, {
      method: 'POST',
      headers: {
        'x-neeko-internal-token': internalToken,
        ...(ownerToken.length > 0 ? { 'x-neeko-owner-token': ownerToken } : {}),
      },
      signal: AbortSignal.timeout(1_500),
    });
  } catch {
    // Brain may already be stopped or not listening yet
  }
}

async function shutdown(exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[dev:live] Shutting down Brain, Gateway, and Client...');

  await requestGracefulBrainShutdown();

  for (const child of children) {
    if (child.proc.exitCode === null && child.proc.signalCode === null) {
      try {
        child.proc.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
    }
  }

  await Promise.all(children.map((c) => waitForExit(c.proc, 2_000)));
  process.exit(exitCode);
}

spawnNodeService(
  'brain',
  ['--disable-warning=ExperimentalWarning', tsxCli, 'src/main.ts'],
  path.join(repoRoot, 'apps', 'brain'),
);

spawnNodeService(
  'gateway',
  [tsxCli, 'src/main.ts'],
  path.join(repoRoot, 'apps', 'gateway'),
);

spawnNodeService(
  'client',
  [viteCli, '--host'],
  path.join(repoRoot, 'apps', 'client'),
);

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

if (process.platform === 'win32' && process.stdin.isTTY) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  rl.on('SIGINT', () => {
    rl.close();
    void shutdown(0);
  });
}
