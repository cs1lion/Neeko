import { execFile, spawn } from 'node:child_process';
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
import { parsePorcelainStatusZ } from './git-receipt.js';

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const MAX_OUTPUT_TAIL_CHARS = 4_000;
const MAX_CAPTURED_LOG_BYTES = 2 * 1024 * 1024;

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

export interface RunExecutionVerificationInput {
  readonly jobId: string;
  readonly requestId?: string | null;
  readonly workspaceDir: string;
  readonly repoRoot?: string | null;
  readonly branchName: string;
  readonly headCommit: string;
  readonly profile: ExecutionVerificationProfile;
  readonly envAllowlist?: readonly string[];
  readonly logDir?: string;
  readonly commandTimeoutOverrideMs?: number;
  readonly commandExecutor?: VerificationCommandExecutor;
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
  try {
    if (process.platform !== 'win32' && pid) {
      process.kill(-pid, 'SIGKILL');
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // process already exited
    }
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

interface PreparedOfflineDeps {
  readonly ready: boolean;
  readonly reason?: string;
  cleanup(): void;
}

/**
 * Offline dependency preparation for an isolated git worktree (Design Point 2).
 *
 * Reuses `repoRoot/node_modules` via a temporary symlink/junction when the
 * worktree lacks `node_modules`, and removes any temporary link before the
 * post-verify `git status` check so the worktree stays spotless. Never touches
 * the network.
 */
function prepareOfflineNodeModules(
  workspaceDir: string,
  repoRoot?: string | null,
): PreparedOfflineDeps {
  const worktreeNodeModules = path.join(workspaceDir, 'node_modules');
  if (fs.existsSync(worktreeNodeModules)) {
    return { ready: true, cleanup: () => undefined };
  }

  const trimmedRepoRoot = repoRoot?.trim() ?? '';
  if (trimmedRepoRoot.length > 0) {
    const repoNodeModules = path.join(trimmedRepoRoot, 'node_modules');
    if (fs.existsSync(repoNodeModules)) {
      try {
        fs.symlinkSync(
          repoNodeModules,
          worktreeNodeModules,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        return {
          ready: true,
          cleanup: () => {
            try {
              const stat = fs.lstatSync(worktreeNodeModules);
              if (stat.isSymbolicLink()) {
                fs.unlinkSync(worktreeNodeModules);
              }
            } catch {
              // ignore cleanup errors if already removed
            }
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ready: false,
          reason: `missing_offline_node_modules: link_failed (${msg})`,
          cleanup: () => undefined,
        };
      }
    }
  }

  return {
    ready: false,
    reason: 'missing_offline_node_modules: worktree and repoRoot both lack node_modules',
    cleanup: () => undefined,
  };
}

/**
 * Execute the whitelisted deterministic verification commands for `profile`
 * inside the isolated worktree and return an authoritative receipt bound to
 * `headCommit`. Checks post-verify HEAD and worktree cleanliness to detect
 * any mutation caused by verification scripts.
 */
export async function runExecutionVerification(
  input: RunExecutionVerificationInput,
): Promise<ExecutionVerificationReceipt> {
  const headCommit = input.headCommit.trim();
  if (!GIT_SHA_RE.test(headCommit)) {
    throw new Error(`invalid_verification_head_commit: ${input.headCommit}`);
  }

  const commandIds = REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE[input.profile];
  const executor = input.commandExecutor ?? defaultCommandExecutor;
  const env = buildVerifyEnv(input.envAllowlist);
  const needsNodeModules = commandIds.some(
    (id) => VERIFICATION_COMMAND_WHITELIST[id].requiresNodeModules,
  );
  const offlineDeps = needsNodeModules
    ? prepareOfflineNodeModules(input.workspaceDir, input.repoRoot)
    : { ready: true, cleanup: () => undefined };

  const commandResults: ExecutionVerificationCommandResult[] = [];
  if (input.logDir) {
    fs.mkdirSync(input.logDir, { recursive: true });
  }

  try {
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
