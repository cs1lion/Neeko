import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  ExecutionVerificationReceiptSchema,
  REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE,
  type ExecutionVerificationCommandId,
  type ExecutionVerificationCommandResult,
  type ExecutionVerificationProfile,
  type ExecutionVerificationReceipt,
} from '@neeko/protocol';
import { sanitizeChildEnv } from './coding-runner.js';
import { parsePorcelainStatusZ, parseRawDiffZ } from './git-receipt.js';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const MAX_OUTPUT_TAIL_CHARS = 4_000;
const MAX_CAPTURED_LOG_BYTES = 2 * 1024 * 1024;
const MAX_OVERLAY_META_FILE_BYTES = 512 * 1024;
const OFFLINE_INSTALL_TIMEOUT_MS = 300_000;

const WINDOWS_VERIFY_ENV_ALLOWLIST = [
  'SYSTEMROOT',
  'SystemRoot',
  'COMSPEC',
  'ComSpec',
  'PATHEXT',
  'WINDIR',
  'USERPROFILE',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'APPDATA',
  'LOCALAPPDATA',
  'Path',
] as const;

const ROOT_NODE_MODULES_SKIP_ENTRIES = new Set(['.vite', '.vite-temp', '.cache']);

/**
 * Exact verification scripts, harnesses, and regression tests that MUST NOT be
 * modified relative to `baseCommit` when the execution domain runs verification.
 */
const PROTECTED_VERIFICATION_INPUT_EXACT = new Set([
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

const PROTECTED_VERIFICATION_CONFIG_RE =
  /(?:^|\/)(?:tsconfig(?:\.[^/]+)?\.json|vitest\.config\.[^/]+)$/i;

const ROOT_PROTECTED_SCRIPT_KEYS = [
  'typecheck',
  'ci:hygiene',
  'lint:arch',
  'eval:unit',
  'verify:closure',
] as const;

export interface VerificationCommandSpec {
  readonly id: ExecutionVerificationCommandId;
  readonly bin: string;
  readonly args: readonly string[];
  readonly display: string;
  readonly timeoutMs: number;
  readonly requiresNodeModules: boolean;
}

/**
 * Hardcoded execution-domain verification command whitelist (P0-B4b).
 *
 * Every command executes with `shell: false` and a sanitized environment
 * (zero control-plane secrets). `ci_hygiene` intentionally runs only the
 * primary hygiene gate `scripts/ci/check-hygiene.mjs` (protected in L4).
 */
export const VERIFICATION_COMMAND_WHITELIST: Readonly<
  Record<ExecutionVerificationCommandId, VerificationCommandSpec>
> = {
  ci_hygiene: {
    id: 'ci_hygiene',
    bin: process.execPath,
    args: ['scripts/ci/check-hygiene.mjs'],
    display: 'node scripts/ci/check-hygiene.mjs',
    timeoutMs: 60_000,
    requiresNodeModules: false,
  },
  typecheck: {
    id: 'typecheck',
    bin: process.execPath,
    args: ['scripts/ci/run-typecheck.mjs'],
    display: 'node scripts/ci/run-typecheck.mjs',
    timeoutMs: 300_000,
    requiresNodeModules: true,
  },
  lint_arch: {
    id: 'lint_arch',
    bin: process.execPath,
    args: ['node_modules/vitest/vitest.mjs', 'run', 'tests/architecture/invariants.test.ts'],
    display: 'node node_modules/vitest/vitest.mjs run tests/architecture/invariants.test.ts',
    timeoutMs: 120_000,
    requiresNodeModules: true,
  },
  eval_unit: {
    id: 'eval_unit',
    bin: process.execPath,
    args: [
      'node_modules/vitest/vitest.mjs',
      'run',
      'packages/telemetry/src/__tests__/redacting-span-processor.test.ts',
      'apps/brain/src/__tests__/brain-core.test.ts',
      'apps/brain/src/__tests__/governed-brain-redlines.test.ts',
    ],
    display:
      'node node_modules/vitest/vitest.mjs run (telemetry redacting + brain-core + governed-brain-redlines)',
    timeoutMs: 180_000,
    requiresNodeModules: true,
  },
  verify_closure: {
    id: 'verify_closure',
    bin: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', '--import', 'tsx', 'scripts/verify-closure.ts'],
    display: 'node --disable-warning=ExperimentalWarning --import tsx scripts/verify-closure.ts',
    timeoutMs: 180_000,
    requiresNodeModules: true,
  },
};

export interface VerificationCommandExecResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly outputTail: string;
  readonly fullOutput?: string;
}

export type VerificationCommandExecutor = (
  spec: VerificationCommandSpec,
  ctx: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env: Record<string, string>;
  },
) => Promise<VerificationCommandExecResult>;

export type OfflineDepsInstaller = (ctx: {
  readonly cwd: string;
  readonly storeDir: string;
  readonly env: Record<string, string>;
}) => Promise<{ readonly ok: boolean; readonly error?: string }>;

export interface RunExecutionVerificationInput {
  readonly jobId: string;
  readonly requestId?: string | null;
  readonly workspaceDir: string;
  readonly repoRoot?: string | null;
  /** Optional pre-installed full-workspace deps root (defaults to `NEEKO_VERIFY_DEPS_ROOT`). */
  readonly depsRoot?: string | null;
  /** Optional offline pnpm store fallback (defaults to `NEEKO_PNPM_STORE_DIR`). */
  readonly pnpmStoreDir?: string | null;
  readonly branchName: string;
  /** Base commit SHA used to detect verification-input tampering relative to `headCommit`. */
  readonly baseCommit?: string | null;
  readonly headCommit: string;
  readonly profile: ExecutionVerificationProfile;
  readonly envAllowlist?: readonly string[];
  readonly logDir?: string;
  readonly commandTimeoutOverrideMs?: number;
  readonly commandExecutor?: VerificationCommandExecutor;
  readonly offlineInstaller?: OfflineDepsInstaller;
  readonly collectedAt?: string;
}

function buildVerifyEnv(extraAllowedNames: readonly string[] = []): Record<string, string> {
  const platformExtras = process.platform === 'win32' ? WINDOWS_VERIFY_ENV_ALLOWLIST : [];
  const clean = sanitizeChildEnv(process.env, [...platformExtras, ...extraAllowedNames]);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(clean)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

function truncateTail(text: string, maxChars = MAX_OUTPUT_TAIL_CHARS): string {
  if (text.length <= maxChars) return text;
  return text.slice(text.length - maxChars);
}

function killSubprocessTree(pid: number | undefined, child: ReturnType<typeof spawn>): void {
  if (pid) {
    if (process.platform === 'win32') {
      try {
        // Kill the entire process tree on Windows so child `tsc` / worker forks
        // spawned by `run-typecheck.mjs` or `vitest` never linger after timeout.
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
          try {
            child.kill('SIGKILL');
          } catch {
            // process already exited
          }
        });
        return;
      } catch {
        // fall through to direct kill
      }
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
        return;
      } catch {
        // fall through to direct kill
      }
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // process already exited
  }
}

async function defaultCommandExecutor(
  spec: VerificationCommandSpec,
  ctx: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env: Record<string, string>;
  },
): Promise<VerificationCommandExecResult> {
  return new Promise<VerificationCommandExecResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let captured = '';

    const child = spawn(spec.bin, [...spec.args], {
      cwd: ctx.cwd,
      env: ctx.env,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const append = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      if (captured.length < MAX_CAPTURED_LOG_BYTES) {
        captured += text;
        if (captured.length > MAX_CAPTURED_LOG_BYTES) {
          captured = captured.slice(captured.length - MAX_CAPTURED_LOG_BYTES);
        }
      } else {
        captured = (captured + text).slice(-MAX_CAPTURED_LOG_BYTES);
      }
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      killSubprocessTree(child.pid, child);
    }, ctx.timeoutMs);
    timer.unref?.();

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? null : exitCode,
        timedOut,
        outputTail: truncateTail(captured),
        fullOutput: captured,
      });
    };

    child.once('error', (err) => {
      captured += `\n[spawn_error] ${err.message}`;
      finish(1);
    });

    child.once('close', (code) => {
      finish(code);
    });
  });
}

function sha256Lockfile(filePath: string): string {
  // Normalize CRLF -> LF so lockfile comparison stays consistent across
  // Windows worktrees (git core.autocrlf=true) and Linux verify-deps images.
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function isDirectoryTarget(targetPath: string): boolean {
  try {
    return fs.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function createDirLink(targetPath: string, linkPath: string): void {
  fs.symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

interface WorkspacePackageInfo {
  readonly name: string;
  readonly relDir: string;
  readonly absDir: string;
  readonly declaredDeps: readonly string[];
  readonly hasAnyDependencies: boolean;
}

function discoverWorkspacePackages(rootDir: string): WorkspacePackageInfo[] {
  const packages: WorkspacePackageInfo[] = [];
  for (const group of ['packages', 'apps'] as const) {
    const groupDir = path.join(rootDir, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const absDir = path.join(groupDir, entry.name);
      const pkgJsonPath = path.join(absDir, 'package.json');
      if (!fs.existsSync(pkgJsonPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
          name?: unknown;
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
          peerDependencies?: Record<string, unknown>;
          optionalDependencies?: Record<string, unknown>;
        };
        const name = typeof parsed.name === 'string' ? parsed.name.trim() : '';
        if (!name) continue;
        const depKeys = [
          ...Object.keys(parsed.dependencies ?? {}),
          ...Object.keys(parsed.devDependencies ?? {}),
          ...Object.keys(parsed.peerDependencies ?? {}),
          ...Object.keys(parsed.optionalDependencies ?? {}),
        ];
        const hasAnyDependencies =
          Object.keys(parsed.dependencies ?? {}).length > 0 ||
          Object.keys(parsed.devDependencies ?? {}).length > 0;
        packages.push({
          name,
          relDir: `${group}/${entry.name}`,
          absDir,
          declaredDeps: depKeys,
          hasAnyDependencies,
        });
      } catch {
        // ignore unreadable package.json
      }
    }
  }
  return packages;
}

function hasCompleteWorkspaceNodeModules(
  rootDir: string,
  workspacePkgs: readonly WorkspacePackageInfo[],
): boolean {
  if (!fs.existsSync(path.join(rootDir, 'node_modules'))) {
    return false;
  }
  for (const pkg of workspacePkgs) {
    if (!pkg.hasAnyDependencies) continue;
    if (!fs.existsSync(path.join(rootDir, pkg.relDir, 'node_modules'))) {
      return false;
    }
  }
  return true;
}

function listAllNodeModulesPaths(
  workspaceDir: string,
  workspacePkgs: readonly WorkspacePackageInfo[],
): string[] {
  return [
    path.join(workspaceDir, 'node_modules'),
    ...workspacePkgs.map((pkg) => path.join(pkg.absDir, 'node_modules')),
  ];
}

async function defaultOfflineInstaller(ctx: {
  readonly cwd: string;
  readonly storeDir: string;
  readonly env: Record<string, string>;
}): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const args = [
    'install',
    '--offline',
    '--frozen-lockfile',
    '--ignore-scripts',
    '--store-dir',
    ctx.storeDir,
  ];
  const installEnv: Record<string, string> = {
    ...ctx.env,
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    PLAYWRIGHT_SKIP_BROWSER_GC: '1',
  };
  const commandSpec: VerificationCommandSpec =
    process.platform === 'win32'
      ? {
          id: 'typecheck',
          bin: process.env.ComSpec || 'cmd.exe',
          args: ['/d', '/s', '/c', 'pnpm', ...args],
          display: `pnpm ${args.join(' ')}`,
          timeoutMs: OFFLINE_INSTALL_TIMEOUT_MS,
          requiresNodeModules: false,
        }
      : {
          id: 'typecheck',
          bin: 'pnpm',
          args,
          display: `pnpm ${args.join(' ')}`,
          timeoutMs: OFFLINE_INSTALL_TIMEOUT_MS,
          requiresNodeModules: false,
        };
  const res = await defaultCommandExecutor(commandSpec, {
    cwd: ctx.cwd,
    timeoutMs: OFFLINE_INSTALL_TIMEOUT_MS,
    env: installEnv,
  });
  if (res.exitCode === 0 && !res.timedOut) {
    return { ok: true };
  }
  return {
    ok: false,
    error: res.timedOut
      ? 'offline_pnpm_install_timed_out'
      : `offline_pnpm_install_failed(exit=${String(res.exitCode)}): ${res.outputTail.slice(-300)}`,
  };
}

interface PreparedOfflineDeps {
  readonly ready: boolean;
  readonly reason?: string;
  cleanup(): void;
}

/**
 * Offline dependency preparation for an isolated pnpm monorepo git worktree (P0-B4b).
 *
 * Strategy (zero network, fail-closed):
 * 1. If the worktree already has complete root + per-package `node_modules`, reuse as-is.
 * 2. Priority 1 (zero-copy workspace overlay): pick the first candidate `depsRoot`
 *    (`input.depsRoot` -> `NEEKO_VERIFY_DEPS_ROOT` -> `input.repoRoot`) whose
 *    `pnpm-lock.yaml` SHA-256 matches the worktree and whose per-package
 *    `node_modules` cover all workspace packages. Create real `node_modules`
 *    overlay directories inside the worktree: link third-party packages to
 *    `depsRoot` realpaths while redirecting ALL `@neeko/*` (and any workspace
 *    package) links directly to the CURRENT worktree's source directories.
 * 3. Priority 2 (offline pnpm store fallback): when lockfile changed or no
 *    matching `depsRoot` is available, run `pnpm install --offline --frozen-lockfile
 *    --ignore-scripts --store-dir <pnpmStoreDir>` if configured.
 * 4. Teardown explicitly unlinks every created symlink/junction before removing
 *    temporary overlay directories, leaving `depsRoot` untouched and the worktree
 *    spotless before the post-verify `git status` check.
 */
async function prepareOfflineNodeModules(input: {
  readonly workspaceDir: string;
  readonly repoRoot?: string | null;
  readonly depsRoot?: string | null;
  readonly pnpmStoreDir?: string | null;
  readonly offlineInstaller?: OfflineDepsInstaller;
  readonly env: Record<string, string>;
}): Promise<PreparedOfflineDeps> {
  const workspacePkgs = discoverWorkspacePackages(input.workspaceDir);
  if (hasCompleteWorkspaceNodeModules(input.workspaceDir, workspacePkgs)) {
    return { ready: true, cleanup: () => undefined };
  }

  const workspacePkgMap = new Map<string, string>(
    workspacePkgs.map((pkg) => [pkg.name, pkg.absDir]),
  );

  const worktreeLockPath = path.join(input.workspaceDir, 'pnpm-lock.yaml');
  const worktreeLockHash = fs.existsSync(worktreeLockPath)
    ? sha256Lockfile(worktreeLockPath)
    : null;
  const resolvedWorktree = path.resolve(input.workspaceDir);

  const candidateRoots: string[] = [];
  const seenCandidates = new Set<string>();
  for (const raw of [input.depsRoot, process.env.NEEKO_VERIFY_DEPS_ROOT, input.repoRoot]) {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) continue;
    const abs = path.resolve(trimmed);
    if (abs === resolvedWorktree || seenCandidates.has(abs)) continue;
    seenCandidates.add(abs);
    candidateRoots.push(abs);
  }

  const skipReasons: string[] = [];

  for (const depsRoot of candidateRoots) {
    if (!fs.existsSync(path.join(depsRoot, 'node_modules'))) {
      skipReasons.push(`${depsRoot}:no_root_node_modules`);
      continue;
    }

    if (worktreeLockHash !== null) {
      const depsLockPath = path.join(depsRoot, 'pnpm-lock.yaml');
      if (!fs.existsSync(depsLockPath)) {
        skipReasons.push(`${depsRoot}:missing_lockfile`);
        continue;
      }
      if (sha256Lockfile(depsLockPath) !== worktreeLockHash) {
        skipReasons.push(`${depsRoot}:lockfile_mismatch`);
        continue;
      }
    }

    if (!hasCompleteWorkspaceNodeModules(depsRoot, workspacePkgs)) {
      skipReasons.push(`${depsRoot}:incomplete_workspace_node_modules`);
      continue;
    }

    const createdLinks: string[] = [];
    const createdTopDirs: string[] = [];

    const cleanupOverlay = (): void => {
      for (let i = createdLinks.length - 1; i >= 0; i -= 1) {
        const linkPath = createdLinks[i]!;
        try {
          if (fs.lstatSync(linkPath).isSymbolicLink()) {
            fs.unlinkSync(linkPath);
          }
        } catch {
          // ignore if already removed
        }
      }
      for (let i = createdTopDirs.length - 1; i >= 0; i -= 1) {
        const dirPath = createdTopDirs[i]!;
        try {
          fs.rmSync(dirPath, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    };

    try {
      // 1. Root `worktree/node_modules` overlay (real dir so Vitest/Vite can write .vite-temp)
      const worktreeRootNm = path.join(input.workspaceDir, 'node_modules');
      if (!fs.existsSync(worktreeRootNm)) {
        fs.mkdirSync(worktreeRootNm, { recursive: true });
        createdTopDirs.push(worktreeRootNm);

        const depsRootNm = path.join(depsRoot, 'node_modules');
        for (const entry of fs.readdirSync(depsRootNm, { withFileTypes: true })) {
          if (ROOT_NODE_MODULES_SKIP_ENTRIES.has(entry.name)) continue;
          const src = path.join(depsRootNm, entry.name);
          const dst = path.join(worktreeRootNm, entry.name);

          if (entry.name.startsWith('@') && isDirectoryTarget(src)) {
            fs.mkdirSync(dst, { recursive: true });
            for (const sub of fs.readdirSync(src, { withFileTypes: true })) {
              const fullName = `${entry.name}/${sub.name}`;
              const subSrc = path.join(src, sub.name);
              const subDst = path.join(dst, sub.name);
              const localTarget = workspacePkgMap.get(fullName);
              if (localTarget) {
                createDirLink(localTarget, subDst);
                createdLinks.push(subDst);
              } else if (isDirectoryTarget(subSrc)) {
                createDirLink(fs.realpathSync(subSrc), subDst);
                createdLinks.push(subDst);
              }
            }
          } else if (workspacePkgMap.has(entry.name)) {
            createDirLink(workspacePkgMap.get(entry.name)!, dst);
            createdLinks.push(dst);
          } else if (isDirectoryTarget(src)) {
            createDirLink(fs.realpathSync(src), dst);
            createdLinks.push(dst);
          } else if (entry.isFile()) {
            const stat = fs.statSync(src);
            if (stat.size <= MAX_OVERLAY_META_FILE_BYTES) {
              fs.copyFileSync(src, dst);
            }
          }
        }
      }

      // 2. Per-package `worktree/<pkg>/node_modules` overlays with @neeko/* pointed to worktree
      for (const pkg of workspacePkgs) {
        const dstPkgNm = path.join(pkg.absDir, 'node_modules');
        if (fs.existsSync(dstPkgNm)) continue;
        const srcPkgNm = path.join(depsRoot, pkg.relDir, 'node_modules');
        const needsWorkspaceLinks = pkg.declaredDeps.some((dep) => workspacePkgMap.has(dep));
        if (!fs.existsSync(srcPkgNm) && !needsWorkspaceLinks) continue;

        fs.mkdirSync(dstPkgNm, { recursive: true });
        createdTopDirs.push(dstPkgNm);
        const linkedWorkspaceDeps = new Set<string>();

        if (fs.existsSync(srcPkgNm)) {
          for (const entry of fs.readdirSync(srcPkgNm, { withFileTypes: true })) {
            const src = path.join(srcPkgNm, entry.name);
            const dst = path.join(dstPkgNm, entry.name);
            if (entry.name.startsWith('@') && isDirectoryTarget(src)) {
              fs.mkdirSync(dst, { recursive: true });
              for (const sub of fs.readdirSync(src, { withFileTypes: true })) {
                const fullName = `${entry.name}/${sub.name}`;
                const subSrc = path.join(src, sub.name);
                const subDst = path.join(dst, sub.name);
                const localTarget = workspacePkgMap.get(fullName);
                if (localTarget) {
                  createDirLink(localTarget, subDst);
                  createdLinks.push(subDst);
                  linkedWorkspaceDeps.add(fullName);
                } else if (isDirectoryTarget(subSrc)) {
                  createDirLink(fs.realpathSync(subSrc), subDst);
                  createdLinks.push(subDst);
                }
              }
            } else if (workspacePkgMap.has(entry.name)) {
              createDirLink(workspacePkgMap.get(entry.name)!, dst);
              createdLinks.push(dst);
              linkedWorkspaceDeps.add(entry.name);
            } else if (isDirectoryTarget(src)) {
              createDirLink(fs.realpathSync(src), dst);
              createdLinks.push(dst);
            }
          }
        }

        // Guarantee every declared workspace dependency resolves to the current worktree
        for (const depName of pkg.declaredDeps) {
          if (linkedWorkspaceDeps.has(depName)) continue;
          const localTarget = workspacePkgMap.get(depName);
          if (!localTarget) continue;
          if (depName.includes('/')) {
            const [scope, pkgLeaf] = depName.split('/');
            if (!scope || !pkgLeaf) continue;
            const scopeDir = path.join(dstPkgNm, scope);
            fs.mkdirSync(scopeDir, { recursive: true });
            const linkPath = path.join(scopeDir, pkgLeaf);
            if (!fs.existsSync(linkPath)) {
              createDirLink(localTarget, linkPath);
              createdLinks.push(linkPath);
            }
          } else {
            const linkPath = path.join(dstPkgNm, depName);
            if (!fs.existsSync(linkPath)) {
              createDirLink(localTarget, linkPath);
              createdLinks.push(linkPath);
            }
          }
          linkedWorkspaceDeps.add(depName);
        }
      }

      return { ready: true, cleanup: cleanupOverlay };
    } catch (err) {
      cleanupOverlay();
      const msg = err instanceof Error ? err.message : String(err);
      skipReasons.push(`${depsRoot}:overlay_failed(${msg})`);
    }
  }

  // Priority 2: offline pnpm store install fallback (e.g. L3 lockfile update or bare container clone)
  const storeDir = input.pnpmStoreDir?.trim() || process.env.NEEKO_PNPM_STORE_DIR?.trim() || '';
  if (storeDir.length > 0 && fs.existsSync(storeDir)) {
    const nmPaths = listAllNodeModulesPaths(input.workspaceDir, workspacePkgs);
    const preExisting = new Set(nmPaths.filter((p) => fs.existsSync(p)));
    const cleanupInstalled = (): void => {
      for (const nmPath of nmPaths) {
        if (preExisting.has(nmPath)) continue;
        try {
          fs.rmSync(nmPath, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    };

    const installer = input.offlineInstaller ?? defaultOfflineInstaller;
    const installRes = await installer({
      cwd: input.workspaceDir,
      storeDir,
      env: input.env,
    });
    if (installRes.ok) {
      return { ready: true, cleanup: cleanupInstalled };
    }
    cleanupInstalled();
    skipReasons.push(`offline_store:${installRes.error ?? 'install_failed'}`);
  }

  return {
    ready: false,
    reason:
      skipReasons.length > 0
        ? `missing_offline_node_modules (${skipReasons.join('; ')})`
        : 'missing_offline_node_modules: worktree, depsRoot/repoRoot, and offline pnpm store unavailable',
    cleanup: () => undefined,
  };
}

function normalizeGitPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

async function readGitJsonAtRef(
  workspaceDir: string,
  ref: string,
  repoRelPath: string,
): Promise<{ readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly missing: boolean }> {
  try {
    const { stdout } = await execFileAsync('git', ['show', `${ref}:${repoRelPath}`], {
      cwd: workspaceDir,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    });
    const parsed = JSON.parse(stdout) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, missing: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (err) {
    const stderr = (err as { stderr?: string } | null)?.stderr ?? '';
    const missing = /does not exist|exists on disk, but not in|Invalid object name/i.test(stderr);
    return { ok: false, missing };
  }
}

/**
 * Execution-domain defense against agent-tampered verification inputs (P0-B4b).
 *
 * Inspects `git diff --raw -z -M <baseCommit> <headCommit>` and rejects edits
 * to protected verification scripts/tests, any `tsconfig*.json` or `vitest.config.*`,
 * and any deletion/modification of `scripts.typecheck` (or root verification scripts)
 * inside `package.json`.
 */
async function detectVerificationInputTampering(
  workspaceDir: string,
  baseCommit: string,
  headCommit: string,
): Promise<string[]> {
  const violations: string[] = [];
  const { stdout: rawDiff } = await execFileAsync(
    'git',
    ['diff', '--raw', '-z', '-M', baseCommit, headCommit],
    {
      cwd: workspaceDir,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    },
  );
  const { changedPaths } = parseRawDiffZ(rawDiff);

  for (const rawPath of changedPaths) {
    const norm = normalizeGitPath(rawPath);
    if (
      PROTECTED_VERIFICATION_INPUT_EXACT.has(norm) ||
      PROTECTED_VERIFICATION_CONFIG_RE.test(norm)
    ) {
      violations.push(rawPath);
      continue;
    }

    if (norm === 'package.json' || norm.endsWith('/package.json')) {
      const [basePkg, headPkg] = await Promise.all([
        readGitJsonAtRef(workspaceDir, baseCommit, rawPath),
        readGitJsonAtRef(workspaceDir, headCommit, rawPath),
      ]);
      if (!headPkg.ok) {
        violations.push(`${rawPath}:invalid_or_deleted_package_json`);
        continue;
      }
      const baseScripts =
        basePkg.ok &&
        basePkg.data.scripts &&
        typeof basePkg.data.scripts === 'object' &&
        !Array.isArray(basePkg.data.scripts)
          ? (basePkg.data.scripts as Record<string, unknown>)
          : {};
      const headScripts =
        headPkg.data.scripts &&
        typeof headPkg.data.scripts === 'object' &&
        !Array.isArray(headPkg.data.scripts)
          ? (headPkg.data.scripts as Record<string, unknown>)
          : {};

      if (norm === 'package.json') {
        for (const key of ROOT_PROTECTED_SCRIPT_KEYS) {
          if (baseScripts[key] !== headScripts[key]) {
            violations.push(`${rawPath}:scripts.${key}`);
          }
        }
      } else if (basePkg.ok && baseScripts.typecheck !== undefined) {
        if (headScripts.typecheck !== baseScripts.typecheck) {
          violations.push(`${rawPath}:scripts.typecheck`);
        }
      }
    }
  }

  return violations;
}

/**
 * Execute the whitelisted deterministic verification commands for `profile`
 * inside the isolated worktree and return an authoritative receipt bound to
 * `headCommit`. Checks verification-input immutability (when `baseCommit` is
 * provided) and post-verify HEAD/cleanliness to detect any tampering or drift.
 */
export async function runExecutionVerification(
  input: RunExecutionVerificationInput,
): Promise<ExecutionVerificationReceipt> {
  const headCommit = input.headCommit.trim();
  if (!GIT_SHA_RE.test(headCommit)) {
    throw new Error(`invalid_verification_head_commit: ${input.headCommit}`);
  }
  const baseCommit = input.baseCommit?.trim() ?? '';
  if (baseCommit.length > 0 && !GIT_SHA_RE.test(baseCommit)) {
    throw new Error(`invalid_verification_base_commit: ${input.baseCommit}`);
  }

  const commandIds = REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE[input.profile];
  const executor = input.commandExecutor ?? defaultCommandExecutor;
  const env = buildVerifyEnv(input.envAllowlist);

  // Fail closed BEFORE executing any command if the commit tampered with
  // verification scripts, regression tests, tsconfig/vitest configs, or
  // `scripts.typecheck` in package.json.
  if (baseCommit.length > 0) {
    const tamperedPaths = await detectVerificationInputTampering(
      input.workspaceDir,
      baseCommit,
      headCommit,
    );
    if (tamperedPaths.length > 0) {
      const nowIso = input.collectedAt ?? new Date().toISOString();
      const reason = truncateTail(
        `verification_input_tampered: ${tamperedPaths.slice(0, 10).join(', ')}`,
      );
      const tamperedResults: ExecutionVerificationCommandResult[] = commandIds.map((id) => ({
        id,
        command: VERIFICATION_COMMAND_WHITELIST[id].display,
        passed: false,
        exitCode: 1,
        timedOut: false,
        startedAt: nowIso,
        endedAt: nowIso,
        durationMs: 0,
        outputTail: reason,
      }));
      return ExecutionVerificationReceiptSchema.parse({
        jobId: input.jobId,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        workspaceDir: input.workspaceDir,
        branchName: input.branchName,
        headCommit,
        profile: input.profile,
        commands: tamperedResults,
        passedCount: 0,
        totalCount: tamperedResults.length,
        passed: false,
        postVerifyHeadCommit: headCommit,
        postVerifyWorktreeClean: true,
        collectedAt: nowIso,
      });
    }
  }

  const needsNodeModules = commandIds.some(
    (id) => VERIFICATION_COMMAND_WHITELIST[id].requiresNodeModules,
  );
  const offlineDeps = needsNodeModules
    ? await prepareOfflineNodeModules({
        workspaceDir: input.workspaceDir,
        repoRoot: input.repoRoot,
        depsRoot: input.depsRoot,
        pnpmStoreDir: input.pnpmStoreDir,
        offlineInstaller: input.offlineInstaller,
        env,
      })
    : { ready: true, cleanup: () => undefined };

  const commandResults: ExecutionVerificationCommandResult[] = [];

  try {
    if (input.logDir) {
      fs.mkdirSync(input.logDir, { recursive: true });
    }

    for (const id of commandIds) {
      const spec = VERIFICATION_COMMAND_WHITELIST[id];
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();

      if (spec.requiresNodeModules && !offlineDeps.ready) {
        const endedAt = new Date().toISOString();
        commandResults.push({
          id: spec.id,
          command: spec.display,
          passed: false,
          exitCode: 1,
          timedOut: false,
          startedAt,
          endedAt,
          durationMs: Math.max(0, Date.now() - startedMs),
          outputTail: truncateTail(offlineDeps.reason ?? 'missing_offline_node_modules'),
        });
        continue;
      }

      const timeoutMs = Math.max(
        50,
        Math.floor(input.commandTimeoutOverrideMs ?? spec.timeoutMs),
      );
      const execRes = await executor(spec, {
        cwd: input.workspaceDir,
        timeoutMs,
        env,
      });
      const endedMs = Date.now();
      const endedAt = new Date(endedMs).toISOString();
      const durationMs = Math.max(0, endedMs - startedMs);
      const outputTail = truncateTail(execRes.outputTail);
      const passed = execRes.exitCode === 0 && !execRes.timedOut;

      let logRef: string | undefined;
      if (input.logDir) {
        const safeJobId = input.jobId.replace(/[^A-Za-z0-9_.-]/g, '_');
        const logPath = path.join(input.logDir, `${safeJobId}-verify-${spec.id}.log`);
        try {
          fs.writeFileSync(logPath, execRes.fullOutput ?? outputTail, 'utf8');
          logRef = `file://${logPath.replace(/\\/g, '/')}`;
        } catch {
          // non-fatal; outputTail still carries diagnostics
        }
      }

      commandResults.push({
        id: spec.id,
        command: spec.display,
        passed,
        exitCode: execRes.exitCode,
        timedOut: execRes.timedOut,
        startedAt,
        endedAt,
        durationMs,
        outputTail,
        ...(logRef ? { logRef } : {}),
      });
    }
  } finally {
    offlineDeps.cleanup();
  }

  // Post-verify immutability check: ensure HEAD did not move and no dirty/untracked
  // files were left behind by any verification script.
  const [postHeadRes, postStatusRes] = await Promise.all([
    execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: input.workspaceDir,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    }),
    execFileAsync('git', ['status', '--porcelain=v1', '-z', '-uall'], {
      cwd: input.workspaceDir,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
    }),
  ]);
  const postVerifyHeadCommit = postHeadRes.stdout.trim();
  if (!GIT_SHA_RE.test(postVerifyHeadCommit)) {
    throw new Error(`invalid_post_verify_head_commit: ${postVerifyHeadCommit}`);
  }
  const postDirtyPaths = parsePorcelainStatusZ(postStatusRes.stdout);
  const postVerifyWorktreeClean = postDirtyPaths.length === 0;

  const passedCount = commandResults.filter((c) => c.passed).length;
  const totalCount = commandResults.length;
  const headUnchanged = postVerifyHeadCommit.toLowerCase() === headCommit.toLowerCase();
  const passed =
    totalCount === commandIds.length &&
    passedCount === totalCount &&
    headUnchanged &&
    postVerifyWorktreeClean;

  return ExecutionVerificationReceiptSchema.parse({
    jobId: input.jobId,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    workspaceDir: input.workspaceDir,
    branchName: input.branchName,
    headCommit,
    profile: input.profile,
    commands: commandResults,
    passedCount,
    totalCount,
    passed,
    postVerifyHeadCommit,
    postVerifyWorktreeClean,
    collectedAt: input.collectedAt ?? new Date().toISOString(),
  });
}
