import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

interface Project {
  repoRoot: string;
  workspaceDir: string;
  signal: AbortSignal;
}

type Check = { command: string[]; exitCode: number; output: string };
export const MAX_CODING_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_PATCH = MAX_CODING_PATCH_BYTES;
const PROTECTED_VERIFICATION_INPUTS = new Set([
  'scripts/ci/check-hygiene.mjs',
  'scripts/ci/run-typecheck.mjs',
  'scripts/verify-closure.ts',
  'apps/mcp-host/src/git-receipt.ts',
  'apps/mcp-host/src/verification-runner.ts',
  'apps/brain/src/__tests__/brain-core.test.ts',
  'apps/brain/src/__tests__/governed-brain-redlines.test.ts',
  'packages/telemetry/src/__tests__/redacting-span-processor.test.ts',
  'tests/architecture/invariants.test.ts',
]);
const PROTECTED_CONFIG_RE = /(?:^|\/)(?:package\.json|pnpm-(?:workspace|lock)\.yaml|\.?pnpmfile\.[cm]?js|tsconfig[^/]*\.json|vitest[^/]*\.[cm]?[jt]s|node_modules|\.neeko-pnpm-store)(?:$|\/)|^scripts\/ci\//i;

function isProtectedCodingPath(file: string): boolean {
  const normalized = file.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  return PROTECTED_VERIFICATION_INPUTS.has(normalized) || PROTECTED_CONFIG_RE.test(normalized);
}
const MAX_LOG = 8_192;
const windows = process.platform === 'win32';

// Never resolve a binary via the checkout's current directory on Windows. Run
// pnpm's Node entry point directly instead of interpolating argv into cmd.exe.
function executable([bin, ...args]: readonly string[]): [string, string[]] {
  if (!bin) throw new Error('Missing command');
  if (bin === 'node') return [process.execPath, args];
  if (!windows) return [bin, args];
  const pnpm = /^pnpm(?:\.cmd)?$/i.test(path.basename(bin));
  const name = pnpm ? 'pnpm.cmd' : bin.endsWith('.exe') ? bin : `${bin}.exe`;
  const file = path.isAbsolute(bin) ? bin : (process.env.PATH ?? '').split(path.delimiter)
    .filter(dir => path.isAbsolute(dir)).map(dir => path.join(dir, name)).find(p => existsSync(p));
  if (!file) throw new Error('Executable unavailable');
  if (!pnpm) return [file, args];
  const entry = readFileSync(file, 'utf8').match(/"%(?:~dp0|dp0%)[\\/]?([^"\r\n]*?pnpm\.[cm]?js)"/i)?.[1];
  if (!entry) throw new Error('Unsupported pnpm shim');
  return [process.execPath, [path.resolve(path.dirname(file), entry), ...args]];
}

function environment(home: string, git: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home };
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (git) Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file', GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: path.join(home, '.neeko-empty-hooks'),
  });
  if (!git && !windows) Object.assign(env, {
    CI: 'true', COREPACK_HOME: '/opt/corepack', COREPACK_ENABLE_NETWORK: '0',
    VITEST_MAX_FORKS: '2',
    PNPM_CONFIG_OFFLINE: 'true', PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false',
    PNPM_CONFIG_STORE_DIR: path.join(home, 'repo', '.neeko-pnpm-store'),
  });
  return env;
}

function redact(text: string): string {
  for (const [key, value] of Object.entries(process.env)) {
    if (value && /token|secret|password|auth|key|credential|^NEEKO_|^GIT_/i.test(key) && value.length >= 4) {
      text = text.replaceAll(value, '[redacted]');
    }
  }
  return text.replace(/\b(?:bearer\s+|[\w.-]*(?:token|secret|password|api[_-]?key)\s*[:=]\s*)\S+/gi, '[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+/g, '[redacted]');
}

function run(argv: readonly string[], cwd: string, home: string, signal: AbortSignal, git = false, input?: Buffer) {
  signal.throwIfAborted();
  return new Promise<{ stdout: Buffer; output: string; exitCode: number }>((resolve, reject) => {
    const [bin, args] = executable(argv);
    const env = environment(home, git);
    if (git) {
      const globalConfig = path.join(home, '.neeko-gitconfig');
      writeFileSync(globalConfig, '[safe]\n\tdirectory = *\n', { mode: 0o600 });
      env.GIT_CONFIG_GLOBAL = globalConfig;
    }
    if (git && argv[1] === 'clone') {
      env.GIT_CONFIG_COUNT = '4';
      env.GIT_CONFIG_KEY_1 = 'safe.directory';
      env.GIT_CONFIG_VALUE_1 = '*';
      env.GIT_CONFIG_KEY_2 = 'safe.directory';
      env.GIT_CONFIG_VALUE_2 = argv.at(-2);
      env.GIT_CONFIG_KEY_3 = 'safe.directory';
      env.GIT_CONFIG_VALUE_3 = path.join(argv.at(-2) ?? '', '.git');
    }
    const child = spawn(bin, args, {
      cwd, env, shell: false, detached: !windows, windowsHide: true,
    });
    let stopping = false;
    const stop = () => {
      if (stopping || !child.pid) return;
      stopping = true;
      if (windows) {
        const kill = spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)],
          { windowsHide: true, stdio: 'ignore', env: environment(home, false) });
        kill.once('error', () => child.kill());
        kill.once('close', code => { if (code) child.kill(); });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let log = '';
    const diagnostic = (chunk: Buffer) => {
      if (log.length < MAX_LOG) log += chunk.toString('utf8').slice(0, MAX_LOG - log.length);
    };
    child.stderr.on('data', diagnostic);
    child.stdout.on('data', git ? (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_PATCH) stop();
      else chunks.push(chunk);
    } : diagnostic);
    child.stdin.on('error', () => { /* early exit is handled by close */ });
    child.stdin.end(input);
    child.once('error', () => { log = 'Unable to start process'; });
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (bytes > MAX_PATCH) return reject(new Error('Coding patch exceeds 2 MiB limit'));
      const exitCode = code ?? -1;
      const output = redact(log).slice(0, MAX_LOG);
      if (exitCode !== 0) {
        const command = git ? `git ${argv[1]}` : redact(argv.join(' ')).slice(0, 512);
        return reject(new Error(`${command} failed (exit ${exitCode}): ${output}`));
      }
      resolve({ stdout: Buffer.concat(chunks), output, exitCode });
    });
  });
}

async function clone(source: string, dir: string, home: string, signal: AbortSignal) {
  await run(['git', 'clone', '--no-local', '--no-hardlinks', '--no-recurse-submodules', '--no-checkout',
    '--template=', '--no-tags', '--', source, dir], home, home, signal, true);
  const git = async (args: string[], input?: Buffer) =>
    (await run(['git', ...args], dir, home, signal, true, input)).stdout;
  await git(['remote', 'remove', 'origin']);
  return git;
}

export async function prepareCodingProject({ repoRoot, workspaceDir, signal }: Project): Promise<{ baseSha: string }> {
  signal.throwIfAborted();
  const source = await realpath(repoRoot);
  const dir = path.resolve(workspaceDir);
  const taskName = path.basename(dir);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(taskName) || taskName === '.' || taskName === '..') {
    throw new Error('Coding workspace basename is not a valid task name');
  }
  let parent = dir;
  while (path.dirname(parent) !== parent && !existsSync(parent)) parent = path.dirname(parent);
  const relative = path.relative(source, await realpath(parent));
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    throw new Error('Coding workspace must be outside source repository');
  }
  const before = existsSync(dir) ? lstatSync(dir) : undefined;
  if (before?.isSymbolicLink()) throw new Error('Coding workspace must not be a symlink');
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory() || (await readdir(dir)).length) throw new Error('Expected empty coding workspace');
  const git = await clone(source, dir, path.dirname(dir), signal);
  const baseSha = (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim();
  await git(['checkout', '--no-recurse-submodules', '-B', `neeko-task/${taskName}`, baseSha]);
  return { baseSha };
}

// Git for Windows may flatten a junction into ordinary files, losing the link
// mode. Check each candidate and its parents before Git opens their contents.
function rejectWindowsLinks(dir: string, candidates: Buffer) {
  const visited = new Set<string>();
  for (const file of new TextDecoder('utf-8', { fatal: true }).decode(candidates).split('\0')) {
    let current = dir;
    for (const part of file.split('/')) {
      current = path.join(current, part);
      if (visited.has(current)) continue;
      const stat = lstatSync(current, { throwIfNoEntry: false });
      if (!stat) break; // deleted
      if (stat.isSymbolicLink()) throw new Error('Symlinks and junctions are not allowed in coding patches');
      if (!stat.isDirectory()) break;
      visited.add(current);
    }
  }
}

function changedPaths(raw: Buffer): string[] {
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(raw).split('\0');
  const files: string[] = [];
  for (let i = 0; i < entries.length - 1; i += 2) {
    const file = entries[i + 1];
    if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(entries[i]!)) {
      throw new Error('Symlinks and submodules are not allowed in coding patches');
    }
    if (!file || /[\x00-\x1f\\:]/.test(file) || file.split('/').some(part =>
      /^(?:\.{0,2}|\.git|\.gitmodules|\.gitconfig|\.env(?:rc|\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|\.?credentials(?:\..*)?|\.?secrets?(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i.test(part))) {
      throw new Error('Unsafe or sensitive coding patch path');
    }
    files.push(file);
  }
  if (!files.length) throw new Error('Empty coding patch');
  return files;
}

export async function verifyCodingProject({ repoRoot, workspaceDir, baseSha, signal, commands }: Project & {
  baseSha: string;
  commands: readonly (readonly string[])[];
}): Promise<{ patch: Buffer; changedFiles: string[]; checks: Check[] }> {
  signal.throwIfAborted();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baseSha)) throw new Error('Invalid coding base SHA');
  if (!commands.length || commands.some(cmd => !cmd[0]?.trim() || cmd.some(arg => typeof arg !== 'string' || arg.includes('\0')))) {
    throw new Error('Expected non-empty verification commands');
  }
  const fixed = commands.map(cmd => [...cmd]);
  if (!(await lstat(workspaceDir)).isDirectory()) throw new Error('Invalid coding workspace');
  const home = await mkdtemp(path.join(tmpdir(), 'neeko-verify-'));
  try {
    const clean = path.join(home, 'repo');
    const git = await clone(await realpath(repoRoot), clean, home, signal);
    await git(['checkout', '--no-recurse-submodules', '--detach', baseSha]);
    // Use only the trusted clone's index, objects, config and hooks. The task's
    // working files include its commits as well as uncommitted additions/deletions.
    const workTree = [`--git-dir=${path.join(clean, '.git')}`, `--work-tree=${path.resolve(workspaceDir)}`];
    if (windows) rejectWindowsLinks(workspaceDir, await git([...workTree, 'ls-files', '-coz', '--exclude-standard']));
    await git([...workTree, 'add', '-A']);
    const diff = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv'];
    const changedFiles = changedPaths(await git([...diff, '--raw', '-z', baseSha, '--']));
    // Keep baseline scripts, dependency manifests and B4b verification entrypoints intact.
    if (changedFiles.some(file => isProtectedCodingPath(file))) {
      throw new Error('Verification configuration changes are not allowed');
    }
    const patch = await git([...diff, '--binary', '--full-index', baseSha, '--']);
    if (!patch.length) throw new Error('Empty coding patch');
    await git(['reset', '--mixed', baseSha]);
    await git(['apply', '--check', '--index', '-'], patch);
    await git(['apply', '--index', '-'], patch);
    const checks: Check[] = [];
    for (const command of fixed) {
      const { exitCode, output } = await run(command, clean, home, signal);
      checks.push({ command, exitCode, output });
    }
    return { patch, changedFiles, checks };
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function assertSafeUnifiedPatch(patch: Buffer): void {
  if (patch.length === 0) throw new Error('Empty coding patch');
  if (patch.length > MAX_PATCH) throw new Error('Coding patch exceeds 2 MiB limit');
  const text = patch.toString('latin1');
  let inHeader = false;
  let sawDiff = false;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith('diff --git ')) {
      sawDiff = true;
      inHeader = true;
      continue;
    }
    if (!inHeader) continue;
    if (line.startsWith('@@ ') || line === 'GIT binary patch') {
      inHeader = false;
      continue;
    }
    const modeMatch = /^(?:new file mode|deleted file mode|old mode|new mode)\s+([0-7]{6})$/.exec(line);
    if (modeMatch && modeMatch[1] !== '100644' && modeMatch[1] !== '100755') {
      throw new Error('Symlinks and submodules are not allowed in coding patches');
    }
    const indexMatch = /^index\s+[0-9a-f]+\.\.[0-9a-f]+\s+([0-7]{6})$/.exec(line);
    if (indexMatch && indexMatch[1] !== '100644' && indexMatch[1] !== '100755') {
      throw new Error('Symlinks and submodules are not allowed in coding patches');
    }
  }
  if (!sawDiff) throw new Error('Invalid coding patch format');
}

export async function applyCodingPatch({
  workspaceDir,
  patch,
  signal,
}: {
  readonly workspaceDir: string;
  readonly patch: Buffer;
  readonly signal: AbortSignal;
}): Promise<void> {
  signal.throwIfAborted();
  assertSafeUnifiedPatch(patch);
  const resolved = path.resolve(workspaceDir);
  if (!(await lstat(resolved)).isDirectory()) throw new Error('Invalid coding workspace');
  const home = await mkdtemp(path.join(tmpdir(), 'neeko-apply-'));
  try {
    await run(['git', '-c', 'core.symlinks=false', 'apply', '--check', '--whitespace=nowarn', '-'], resolved, home, signal, true, patch);
    await run(['git', '-c', 'core.symlinks=false', 'apply', '--whitespace=nowarn', '-'], resolved, home, signal, true, patch);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
