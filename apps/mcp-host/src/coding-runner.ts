import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type {
  ApprovalRiskLevel,
  ExecutionGitReceipt,
  ExecutionVerificationReceipt,
  RemoteTaskArtifactRef,
} from '@neeko/protocol';

/**
 * Pluggable coding-agent execution adapters (Phase 4, issue #40).
 *
 * `CodingRunnerAdapter` decouples the JobManager state machine from whichever
 * open-source coding CLI lives on the host (OpenCode, Aider, Codex CLI, ...):
 * the runner receives an `AbortSignal`, a throttled progress channel, and a
 * blocking `requestApproval` promise, and returns a compact summary + artifact
 * refs. Raw logs go to the log file, never into callback JSON.
 */

export interface DurableSessionInspection {
  readonly status:
    | 'running'
    | 'waiting_approval'
    | 'waiting_input'
    | 'idle'
    | 'exited'
    | 'failed'
    | 'cancelled';
  readonly summary: string;
  readonly tail: string;
  readonly exitCode: number | null;
  readonly artifactRefs: readonly RemoteTaskArtifactRef[];
  readonly usage?: CodingRunnerUsage;
  readonly workspaceDir?: string;
  readonly worktreeBranch?: string | null;
  readonly gitReceipt?: ExecutionGitReceipt | null;
  readonly verificationReceipt?: ExecutionVerificationReceipt | null;
  readonly pendingApproval: {
    readonly approvalId: string;
    readonly actionType: string;
    readonly target: string;
    readonly summary: string;
    readonly riskLevel: ApprovalRiskLevel;
  } | null;
}

export interface CodingRunnerContext {
  readonly jobId: string;
  readonly requestId: string;
  readonly workspaceDir: string;
  readonly logFilePath: string;
  readonly arguments: Record<string, unknown>;
  readonly signal: AbortSignal;
  readonly role?: 'coding' | 'research' | 'self_dev';
  readonly workspaceMode?: 'dir' | 'git_worktree';
  readonly budgetUsd?: number;
  readonly timeoutMs?: number;
  emitProgress(
    summary: string,
    artifactRefs?: RemoteTaskArtifactRef[],
    usage?: CodingRunnerUsage,
  ): Promise<void>;
  requestApproval(req: {
    actionType: string;
    target: string;
    summary: string;
    riskLevel: ApprovalRiskLevel;
    payload?: Record<string, unknown>;
  }): Promise<{ decision: 'approved' | 'rejected'; note?: string }>;
}

export interface CodingRunnerResult {
  readonly summary: string;
  readonly artifactRefs: readonly RemoteTaskArtifactRef[];
  readonly usage?: CodingRunnerUsage;
  readonly gitReceipt?: ExecutionGitReceipt | null;
  readonly verificationReceipt?: ExecutionVerificationReceipt | null;
}

export interface CodingRunnerUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsdMicros: number;
}

export interface CodingRunnerAdapter {
  readonly runnerId: string;
  readonly supportsDurableReconnect?: boolean;
  run(ctx: CodingRunnerContext): Promise<CodingRunnerResult>;
  steer?(jobId: string, instruction: string): Promise<boolean>;
  inspectDurableSession?(jobId: string): Promise<DurableSessionInspection | null>;
  attachToDurableSession?(ctx: CodingRunnerContext): Promise<CodingRunnerResult>;
  waitForPendingStarts?(): Promise<void>;
}

// -----------------------------------------------------------------------------
// Subprocess CLI runner (generic open-source coding agent bridge)
// -----------------------------------------------------------------------------

export interface SubprocessCliRunnerOptions {
  readonly bin: string;
  readonly args?: readonly string[];
  /** Extra env var NAMES (not values) forwarded from the host process env. */
  readonly envAllowlist?: readonly string[];
  readonly cwd?: string;
  /** Min interval between progress emissions while streaming logs. */
  readonly progressIntervalMs?: number;
  readonly maxInlineErrorChars?: number;
  readonly onLog?: (line: string) => void;
}

const BASE_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV', 'SHELL', 'TMPDIR', 'TEMP', 'TMP'] as const;

/**
 * Neeko control-plane secrets: never forwarded to a coding CLI, even when an
 * operator lists them in `NEEKO_MCP_CODING_ENV_ALLOWLIST`.
 *
 * The previous implementation used a blanket `/(TOKEN|SECRET|KEY|PASSWORD)/`
 * name filter, which also silently dropped the CLI's own model key
 * (`OPENAI_API_KEY`, `NEEKO_CODING_MODEL_API_KEY`, …) — making the documented
 * allowlist unusable. A denylist keyed to *our* names keeps the guarantee while
 * letting the operator pass third-party credentials deliberately.
 */
const DENIED_ENV_NAMES: ReadonlySet<string> = new Set([
  'NEEKO_INTERNAL_TOKEN',
  'NEEKO_GITHUB_TOKEN',
  'NEEKO_LLM_API_KEY',
  'NEEKO_OWNER_TOKEN',
  'NEEKO_CODING_VERIFIER_TOKEN',
]);

const DENIED_ENV_PREFIXES = [
  'NEEKO_MCP_', // host auth token, callback HMAC secret, state/workspace dirs
  'NEEKO_RESEARCH_',
  'NEEKO_CODING_VERIFIER_',
  'NEEKO_SANDBOX_', // sandbox worker bearer token
  'NEEKO_DAYTONA_', // cloud sandbox credentials and model key overrides
  'DAYTONA_',
  'NEEKO_LLM_',
  'NEEKO_OWNER_',
  'NEEKO_INTERNAL_',
  'NEEKO_GITHUB_',
  'NEEKO_EMAIL_',
  'NEEKO_VOICE_',
  'NEEKO_ASR_',
  'NEEKO_TTS_',
  'NEEKO_PERSONA_',
  'NEEKO_SELF_EVO_',
  'NEEKO_FAST_DECISION_',
  'FEISHU_',
  'TELEGRAM_',
  'INSTABOX_',
  'BARK_',
  'X11VNC_',
] as const;

export function isDeniedChildEnvName(name: string): boolean {
  // T4 / AUD-22: compare upper-cased so Windows-style casing variants
  // (e.g. `neeko_owner_token`) cannot bypass the control-plane secret denylist.
  const normalized = name.toUpperCase();
  if (DENIED_ENV_NAMES.has(normalized)) return true;
  return DENIED_ENV_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function sanitizeChildEnv(
  source: NodeJS.ProcessEnv,
  extraAllowedNames: readonly string[] = [],
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const name of [...BASE_ENV_ALLOWLIST, ...extraAllowedNames]) {
    if (isDeniedChildEnvName(name)) continue; // control-plane secrets can never be smuggled
    const value = source[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

export function extractPrompt(args: Record<string, unknown>): string {
  for (const key of ['prompt', 'brief', 'instruction', 'task', 'message']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return JSON.stringify(args).slice(0, 8_000);
}

export function tailLines(text: string, count: number): string {
  return text.split(/\r?\n/).filter((l) => l.length > 0).slice(-count).join('\n');
}

export class SubprocessCliCodingRunner implements CodingRunnerAdapter {
  public readonly runnerId: string;
  private readonly options: SubprocessCliRunnerOptions;
  private readonly steerChannels = new Map<string, (instruction: string) => void>();

  constructor(runnerId: string, options: SubprocessCliRunnerOptions) {
    this.runnerId = runnerId;
    this.options = options;
  }

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    const env = sanitizeChildEnv(process.env, this.options.envAllowlist ?? []);
    const prompt = extractPrompt(ctx.arguments);
    const args = [...(this.options.args ?? [])];
    const useStdin = !args.includes('{{prompt}}');
    const finalArgs = args.map((a) => (a === '{{prompt}}' ? prompt : a));

    const logStream = fs.createWriteStream(ctx.logFilePath, { flags: 'a' });
    const child = spawn(this.options.bin, finalArgs, {
      cwd: this.options.cwd ?? ctx.workspaceDir,
      env,
      detached: process.platform !== 'win32', // own process group for tree cleanup
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    // Cancel-safe kill: SIGTERM the whole group, SIGKILL after a grace window.
    const killTree = () => {
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(-child.pid, 'SIGTERM');
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // group may already be gone
      }
      const hardTimer = setTimeout(() => {
        try {
          if (process.platform !== 'win32' && child.pid) {
            process.kill(-child.pid, 'SIGKILL');
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          // already dead
        }
      }, 3_000);
      hardTimer.unref?.();
    };
    if (ctx.signal.aborted) {
      killTree();
    } else {
      ctx.signal.addEventListener('abort', killTree, { once: true });
    }

    let captured = '';
    let lastProgressAtMs = 0;
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      captured += text;
      if (captured.length > 1_000_000) {
        captured = captured.slice(-500_000); // bounded in-memory tail
      }
      logStream.write(text);
      const now = Date.now();
      if (now - lastProgressAtMs >= (this.options.progressIntervalMs ?? 5_000)) {
        lastProgressAtMs = now;
        void ctx.emitProgress(`${this.runnerId} 运行中… ${tailLines(text, 2)}`).catch(() => undefined);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    const steers: string[] = [];
    this.steerChannels.set(ctx.jobId, (instruction) => {
      steers.push(instruction);
      logStream.write(`\n[neeko steer] ${instruction}\n`);
      // Generic protocol: steering arrives on stdin; CLIs that ignore stdin
      // simply keep running (job steer ack already reported best-effort).
      try {
        child.stdin.write(`\n[steer] ${instruction}\n`);
      } catch {
        // stdin closed
      }
    });

    if (useStdin) {
      child.stdin.write(prompt);
    }
    for (const s of steers.splice(0)) {
      try {
        child.stdin.write(`\n[steer] ${s}\n`);
      } catch {
        // ignore
      }
    }
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    }).finally(() => {
      this.steerChannels.delete(ctx.jobId);
      logStream.end();
      ctx.signal.removeEventListener('abort', killTree);
    });

    if (ctx.signal.aborted) {
      const reason = (ctx.signal as AbortSignal & { reason?: unknown }).reason;
      const message = reason instanceof Error ? reason.message : String(reason ?? 'aborted');
      throw new Error(message === 'cancelled_by_owner' ? 'cancelled_by_owner' : message);
    }

    const tail = tailLines(captured, 12);
    if (exitCode !== 0) {
      throw new Error(
        `${this.runnerId} exited with code ${exitCode}: ${tail.slice(0, this.options.maxInlineErrorChars ?? 400)}`,
      );
    }

    return {
      summary: tail.length > 0 ? tail.slice(0, 500) : `${this.runnerId} finished successfully`,
      artifactRefs: [],
    };
  }

  async steer(jobId: string, instruction: string): Promise<boolean> {
    const channel = this.steerChannels.get(jobId);
    if (!channel) return false;
    channel(instruction);
    return true;
  }
}

// -----------------------------------------------------------------------------
// Programmable mock runner (local dev + Vitest E2E)
// -----------------------------------------------------------------------------

export type MockRunScript = (ctx: CodingRunnerContext) => Promise<CodingRunnerResult>;

export class MockCodingRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'mock-coding-runner';
  public readonly started: string[] = [];

  constructor(private readonly script: MockRunScript) {}

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    this.started.push(ctx.jobId);
    return this.script(ctx);
  }

  async steer(): Promise<boolean> {
    return true;
  }
}
