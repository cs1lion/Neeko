import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { ExecutionVerificationProfileSchema } from '@neeko/protocol';
import { parseCodingExecutorMode } from './coding-executor.js';
import { MIN_VERIFIER_TOKEN_LENGTH } from './coding-verifier.js';
import { isDeniedChildEnvName, sanitizeChildEnv } from './coding-runner.js';
import {
  clampDaytonaTtlMinutes,
  isDaytonaConfigured,
  type DaytonaExecutorConfig,
} from './daytona-coding-executor.js';
import { withPiCoding, type PiCodingConfig } from './pi-coding-driver.js';
import {
  PiDurableSessionDriver,
  type DurableSessionDriver,
  type DurableSessionRole,
  type DurableWorkspaceMode,
} from './durable-driver.js';

/**
 * Coding-sandbox worker (Phase 4 hardening).
 *
 * Runs INSIDE the `coding-sandbox` container and is the only place a coding CLI
 * is ever spawned. The control plane (`mcp-host`) talks to it over `coding_net`
 * with a dedicated bearer token that is unrelated to the host auth token or the
 * callback HMAC secret. This is what actually delivers the dual-domain red line:
 * before this worker existed, `SubprocessCliCodingRunner` spawned the CLI inside
 * the control-plane container (same UID, same `/proc`, same state volume).
 *
 * Contract (internal, not MCP):
 *   POST /jobs                { jobId, prompt, timeoutMs? } -> accept
 *   GET  /jobs/:jobId         -> status snapshot (+ tail for progress)
 *   POST /jobs/:jobId/cancel  -> kill process group
 *   GET  /health              -> liveness
 */

export interface SandboxJobSnapshot {
  readonly jobId: string;
  readonly status: 'running' | 'exited' | 'failed' | 'cancelled';
  readonly exitCode: number | null;
  readonly tail: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

interface SandboxJob {
  readonly jobId: string;
  status: SandboxJobSnapshot['status'];
  exitCode: number | null;
  tail: string;
  readonly startedAt: string;
  endedAt: string | null;
  readonly child: ChildProcessWithoutNullStreams;
  readonly logStream: fs.WriteStream;
  killTimer: ReturnType<typeof setTimeout> | null;
}

export interface SandboxWorkerOptions {
  readonly port: number;
  readonly host?: string;
  readonly token: string;
  readonly workspaceRoot: string;
  readonly bin: string;
  readonly argsTemplate?: readonly string[];
  readonly envAllowlist?: readonly string[];
  readonly maxConcurrentJobs?: number;
  readonly defaultTimeoutMs?: number;
  readonly piCoding?: PiCodingConfig;
  readonly driver?: DurableSessionDriver;
  readonly onLog?: (line: string) => void;
}

export interface RunningSandboxWorker {
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024;
const TAIL_CHARS = 8_000;

function safeEqual(a: string, b: string): boolean {
  const left = crypto.createHash('sha256').update(a).digest();
  const right = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

function nowIso(): string {
  return new Date().toISOString();
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('payload_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function safeDecodeUriComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export async function startSandboxWorker(
  options: SandboxWorkerOptions,
): Promise<RunningSandboxWorker> {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const maxConcurrent = Math.max(1, options.maxConcurrentJobs ?? 2);
  if (options.piCoding) {
    if (!options.driver) {
      throw new Error('pi_coding requires pi_durable for non-coding roles');
    }
    const resolvedPiCoding: PiCodingConfig = {
      ...options.piCoding,
      localMaxConcurrent: options.piCoding.localMaxConcurrent ?? maxConcurrent,
      onLog: options.piCoding.onLog ?? options.onLog,
    };
    options = {
      ...options,
      piCoding: resolvedPiCoding,
      driver: withPiCoding(options.driver, workspaceRoot, resolvedPiCoding),
    };
  }
  const logRoot = path.join(workspaceRoot, '.logs');
  fs.mkdirSync(logRoot, { recursive: true });

  const jobs = new Map<string, SandboxJob>();
  const defaultTimeoutMs = Math.max(1_000, options.defaultTimeoutMs ?? 30 * 60_000);
  const argsTemplate = options.argsTemplate ?? ['{{prompt}}'];
  const log = options.onLog ?? ((line: string) => console.log(`[sandbox-worker] ${line}`));

  const runningCount = (): number =>
    [...jobs.values()].filter((job) => job.status === 'running').length;
  const activeDurableCount = (): number => options.driver?.getActiveSessionCount?.() ?? 0;
  const totalActiveCount = (): number => runningCount() + activeDurableCount();

  const snapshot = (job: SandboxJob): SandboxJobSnapshot => ({
    jobId: job.jobId,
    status: job.status,
    exitCode: job.exitCode,
    tail: job.tail,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
  });

  const killGroup = (job: SandboxJob): void => {
    const child = job.child;
    try {
      if (process.platform !== 'win32' && child.pid) {
        process.kill(-child.pid, 'SIGTERM');
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      // already gone
    }
    const hard = setTimeout(() => {
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        // already gone
      }
    }, 3_000);
    hard.unref?.();
  };

  const startJob = (
    jobId: string,
    prompt: string,
    timeoutMs: number,
  ): SandboxJobSnapshot => {
    const existing = jobs.get(jobId);
    if (existing) {
      return snapshot(existing);
    }
    if (totalActiveCount() >= maxConcurrent) {
      throw new Error('sandbox_busy');
    }

    // Defence in depth: the route already validates `^[A-Za-z0-9_.-]{1,120}$`,
    // but `.`/`..` match that pattern and would escape the workspace root.
    const jobDir = path.resolve(workspaceRoot, jobId);
    if (!jobDir.startsWith(`${workspaceRoot}${path.sep}`) || jobDir === workspaceRoot) {
      throw new Error('invalid_job_id');
    }
    fs.mkdirSync(jobDir, { recursive: true });
    const logFile = path.join(logRoot, `${jobId}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });

    const useStdin = !argsTemplate.includes('{{prompt}}');
    const argv = argsTemplate.map((arg) => (arg === '{{prompt}}' ? prompt : arg));
    const env = sanitizeChildEnv(process.env, options.envAllowlist ?? []);

    const child = spawn(options.bin, argv, {
      cwd: jobDir,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;

    const job: SandboxJob = {
      jobId,
      status: 'running',
      exitCode: null,
      tail: '',
      startedAt: nowIso(),
      endedAt: null,
      child,
      logStream,
      killTimer: null,
    };
    jobs.set(jobId, job);

    const onData = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      logStream.write(text);
      job.tail = `${job.tail}${text}`.slice(-TAIL_CHARS);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.once('error', (err) => {
      job.status = 'failed';
      job.exitCode = -1;
      job.endedAt = nowIso();
      job.tail = `${job.tail}\n[spawn error] ${err.message}`.slice(-TAIL_CHARS);
      log(`job ${jobId} spawn failed: ${err.message}`);
      logStream.end();
    });

    child.once('close', (code, signal) => {
      if (job.status === 'running') {
        job.status = code === 0 ? 'exited' : 'failed';
      }
      job.exitCode = code;
      job.endedAt = nowIso();
      if (job.killTimer) clearTimeout(job.killTimer);
      logStream.end();
      log(`job ${jobId} finished status=${job.status} code=${code ?? 'null'} signal=${signal ?? 'none'}`);
    });

    const timer = setTimeout(() => {
      job.status = 'failed';
      job.tail = `${job.tail}\n[timeout] ${timeoutMs}ms exceeded`.slice(-TAIL_CHARS);
      killGroup(job);
    }, timeoutMs);
    timer.unref?.();
    job.killTimer = timer;

    if (useStdin) {
      child.stdin.write(prompt);
    }
    child.stdin.end();

    log(`job ${jobId} started (bin=${options.bin}, cwd=${jobDir})`);
    return snapshot(job);
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'neeko-coding-sandbox',
          running: runningCount(),
          activeDurableSessions: activeDurableCount(),
          durableSessions: Boolean(options.driver),
        });
        return;
      }

      const auth = req.headers.authorization ?? '';
      const presented = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
      if (!presented || !safeEqual(presented, options.token)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/jobs') {
        let body: { jobId?: unknown; prompt?: unknown; timeoutMs?: unknown };
        try {
          body = JSON.parse((await readBody(req)).toString('utf8')) as typeof body;
        } catch (err) {
          const tooLarge = err instanceof Error && err.message === 'payload_too_large';
          sendJson(res, tooLarge ? 413 : 400, { error: tooLarge ? 'payload_too_large' : 'invalid_json' });
          return;
        }
        const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
        const prompt = typeof body.prompt === 'string' ? body.prompt : '';
        if (
          !jobId ||
          !/^[A-Za-z0-9_.-]{1,120}$/.test(jobId) ||
          jobId === '.' ||
          jobId === '..' ||
          prompt.length === 0
        ) {
          sendJson(res, 400, { error: 'jobId and prompt are required (jobId must be path-safe)' });
          return;
        }
        const timeoutMs =
          typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0
            ? Math.max(1_000, Math.floor(body.timeoutMs))
            : defaultTimeoutMs;
        try {
          sendJson(res, 200, { accepted: true, ...startJob(jobId, prompt, timeoutMs) });
        } catch (err) {
          const busy = err instanceof Error && err.message === 'sandbox_busy';
          sendJson(res, busy ? 429 : 500, {
            accepted: false,
            error: busy ? 'sandbox_busy' : err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      const jobMatch = /^\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
      if (jobMatch) {
        const jobId = safeDecodeUriComponent(jobMatch[1]!);
        if (jobId === null) {
          sendJson(res, 400, { error: 'invalid_path_encoding' });
          return;
        }
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { error: 'job_not_found' });
          return;
        }
        if (req.method === 'GET' && !jobMatch[2]) {
          sendJson(res, 200, snapshot(job));
          return;
        }
        if (req.method === 'POST' && jobMatch[2]) {
          if (job.status === 'running') {
            job.status = 'cancelled';
            killGroup(job);
          }
          sendJson(res, 200, { cancelled: true, ...snapshot(job) });
          return;
        }
      }

      if (req.method === 'POST' && url.pathname === '/sessions') {
        if (!options.driver) {
          sendJson(res, 501, { error: 'durable_sessions_not_configured' });
          return;
        }
        let body: {
          sessionId?: unknown;
          requestId?: unknown;
          prompt?: unknown;
          role?: unknown;
          workspaceMode?: unknown;
          verificationProfile?: unknown;
          timeoutMs?: unknown;
          budgetUsd?: unknown;
          executor?: unknown;
          isolation?: unknown;
          repoUrl?: unknown;
          requiresResearch?: unknown;
        };
        try {
          body = JSON.parse((await readBody(req)).toString('utf8')) as typeof body;
        } catch (err) {
          const tooLarge = err instanceof Error && err.message === 'payload_too_large';
          sendJson(res, tooLarge ? 413 : 400, {
            error: tooLarge ? 'payload_too_large' : 'invalid_json',
          });
          return;
        }
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const prompt = typeof body.prompt === 'string' ? body.prompt : '';
        if (
          !sessionId ||
          !/^[A-Za-z0-9_.-]{1,120}$/.test(sessionId) ||
          sessionId === '.' ||
          sessionId === '..' ||
          prompt.length === 0
        ) {
          sendJson(res, 400, {
            error: 'sessionId and prompt are required (sessionId must be path-safe)',
          });
          return;
        }
        const role: DurableSessionRole | undefined =
          body.role === 'coding' || body.role === 'research' || body.role === 'self_dev'
            ? body.role
            : undefined;
        const workspaceMode: DurableWorkspaceMode | undefined =
          body.workspaceMode === 'dir' || body.workspaceMode === 'git_worktree'
            ? body.workspaceMode
            : undefined;
        const timeoutMs =
          typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs) && body.timeoutMs > 0
            ? Math.max(1_000, Math.floor(body.timeoutMs))
            : defaultTimeoutMs;
        let budgetUsd: number | undefined;
        if (body.budgetUsd !== undefined) {
          if (
            typeof body.budgetUsd !== 'number' ||
            !Number.isFinite(body.budgetUsd) ||
            body.budgetUsd <= 0
          ) {
            sendJson(res, 400, { error: 'budgetUsd must be a finite positive number' });
            return;
          }
          budgetUsd = body.budgetUsd;
        }
        let executor: 'local' | 'daytona' | undefined;
        if (body.executor !== undefined) {
          if (body.executor !== 'local' && body.executor !== 'daytona') {
            sendJson(res, 400, { error: 'executor must be local or daytona' });
            return;
          }
          executor = body.executor;
        }
        let isolation: 'local' | 'cloud' | undefined;
        if (body.isolation !== undefined) {
          if (body.isolation !== 'local' && body.isolation !== 'cloud') {
            sendJson(res, 400, { error: 'isolation must be local or cloud' });
            return;
          }
          isolation = body.isolation;
        }
        let repoUrl: string | undefined;
        if (body.repoUrl !== undefined) {
          if (
            typeof body.repoUrl !== 'string' ||
            body.repoUrl.trim().length === 0 ||
            body.repoUrl.trim().length > 2048
          ) {
            sendJson(res, 400, { error: 'repoUrl must be a non-empty string up to 2048 chars' });
            return;
          }
          repoUrl = body.repoUrl.trim();
        }
        let requiresResearch: boolean | undefined;
        if (body.requiresResearch !== undefined) {
          if (typeof body.requiresResearch !== 'boolean') {
            sendJson(res, 400, { error: 'requiresResearch must be a boolean' });
            return;
          }
          requiresResearch = body.requiresResearch;
        }
        const localCodingCap = Math.max(1, options.piCoding?.localMaxConcurrent ?? maxConcurrent);
        const daytonaReady =
          isDaytonaConfigured(options.piCoding?.daytona) || Boolean(options.piCoding?.executor);
        const daytonaCodingCap = Math.max(1, options.piCoding?.daytona?.maxConcurrent ?? 4);
        const isHybridCoding =
          options.piCoding?.executorMode === 'hybrid' && role === 'coding' && daytonaReady;
        const isDaytonaCoding =
          options.piCoding?.executorMode === 'daytona' && role === 'coding' && daytonaReady;
        const effectiveMaxConcurrent = isHybridCoding
          ? localCodingCap + daytonaCodingCap
          : isDaytonaCoding
            ? daytonaCodingCap
            : maxConcurrent;
        const existing = await options.driver.getSession(sessionId);
        if (!existing && totalActiveCount() >= effectiveMaxConcurrent) {
          sendJson(res, 429, { accepted: false, error: 'sandbox_busy' });
          return;
        }
        const requestId =
          typeof body.requestId === 'string' && body.requestId.trim().length > 0
            ? body.requestId.trim()
            : undefined;
        const parsedProfile =
          body.verificationProfile !== undefined
            ? ExecutionVerificationProfileSchema.safeParse(body.verificationProfile)
            : null;
        if (parsedProfile && !parsedProfile.success) {
          sendJson(res, 400, { error: 'verificationProfile must be L1, L2, or L3' });
          return;
        }
        const snap = await options.driver.startSession({
          sessionId,
          ...(requestId ? { requestId } : {}),
          prompt,
          ...(role ? { role } : {}),
          ...(workspaceMode ? { workspaceMode } : {}),
          ...(parsedProfile?.success ? { verificationProfile: parsedProfile.data } : {}),
          timeoutMs,
          ...(budgetUsd !== undefined ? { budgetUsd } : {}),
          ...(executor !== undefined ? { executor } : {}),
          ...(isolation !== undefined ? { isolation } : {}),
          ...(repoUrl !== undefined ? { repoUrl } : {}),
          ...(requiresResearch !== undefined ? { requiresResearch } : {}),
        });
        sendJson(res, 200, { accepted: true, ...snap });
        return;
      }

      const sessionMatch = /^\/sessions\/([^/]+)(?:\/(send|signal|cancel))?$/.exec(url.pathname);
      if (sessionMatch) {
        if (!options.driver) {
          sendJson(res, 501, { error: 'durable_sessions_not_configured' });
          return;
        }
        const sessionId = safeDecodeUriComponent(sessionMatch[1]!);
        if (sessionId === null) {
          sendJson(res, 400, { error: 'invalid_path_encoding' });
          return;
        }
        const action = sessionMatch[2];
        if (req.method === 'GET' && !action) {
          const snap = await options.driver.getSession(sessionId);
          if (!snap) {
            sendJson(res, 404, { error: 'session_not_found' });
            return;
          }
          sendJson(res, 200, snap);
          return;
        }
        if (req.method === 'POST' && action === 'send') {
          let body: { instruction?: unknown; mode?: unknown };
          try {
            body = JSON.parse((await readBody(req)).toString('utf8')) as typeof body;
          } catch (err) {
            const tooLarge = err instanceof Error && err.message === 'payload_too_large';
            sendJson(res, tooLarge ? 413 : 400, {
              error: tooLarge ? 'payload_too_large' : 'invalid_json',
            });
            return;
          }
          const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
          if (!instruction) {
            sendJson(res, 400, { error: 'instruction is required' });
            return;
          }
          const mode =
            body.mode === 'followup' || body.mode === 'reply_input' ? body.mode : 'steer';
          const accepted = await options.driver.sendMessage(sessionId, instruction, mode);
          if (!accepted) {
            const existing = await options.driver.getSession(sessionId);
            sendJson(res, existing ? 409 : 404, {
              accepted: false,
              error: existing ? 'session_not_active' : 'session_not_found',
            });
            return;
          }
          sendJson(res, 200, { accepted: true, sessionId, mode });
          return;
        }
        if (req.method === 'POST' && action === 'signal') {
          let body: { approvalId?: unknown; decision?: unknown; reason?: unknown };
          try {
            body = JSON.parse((await readBody(req)).toString('utf8')) as typeof body;
          } catch (err) {
            const tooLarge = err instanceof Error && err.message === 'payload_too_large';
            sendJson(res, tooLarge ? 413 : 400, {
              error: tooLarge ? 'payload_too_large' : 'invalid_json',
            });
            return;
          }
          const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
          const decision =
            body.decision === 'approved' || body.decision === 'rejected' ? body.decision : null;
          if (!approvalId || !decision) {
            sendJson(res, 400, { error: 'approvalId and decision (approved|rejected) are required' });
            return;
          }
          const reason = typeof body.reason === 'string' ? body.reason : undefined;
          const delivered = await options.driver.deliverApprovalSignal(
            sessionId,
            approvalId,
            decision,
            reason,
          );
          if (!delivered) {
            sendJson(res, 409, { delivered: false, error: 'approval_signal_not_accepted' });
            return;
          }
          sendJson(res, 200, { delivered: true, sessionId, approvalId, decision });
          return;
        }
        if (req.method === 'POST' && action === 'cancel') {
          const snap = await options.driver.cancelSession(sessionId);
          if (!snap) {
            sendJson(res, 404, { error: 'session_not_found' });
            return;
          }
          sendJson(res, 200, { cancelled: true, ...snap });
          return;
        }
      }

      sendJson(res, 404, { error: 'not_found' });
    })().catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });
  server.keepAliveTimeout = 5_000;

  await options.driver?.init?.();

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host ?? '0.0.0.0', () => resolve());
  });
  const address = server.address() as AddressInfo;

  return {
    url: `http://${address.address}:${address.port}`,
    port: address.port,
    close: async () => {
      for (const job of jobs.values()) {
        if (job.status === 'running') {
          job.status = 'cancelled';
          killGroup(job);
        }
      }
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await options.driver?.close();
    },
  };
}

function parseOptionalPositiveInt(raw: string | undefined, max?: number): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`expected positive integer, got: ${raw}`);
  }
  return max !== undefined ? Math.min(max, parsed) : parsed;
}

export function buildPiCodingConfigFromEnv(
  env: NodeJS.ProcessEnv,
  piStateDir: string,
  defaultLocalMaxConcurrent = 2,
): PiCodingConfig {
  const executorMode = parseCodingExecutorMode(env.NEEKO_CODING_EXECUTOR);
  const repoUrl = env.NEEKO_CODING_REPO_URL?.trim() || undefined;
  const localMaxConcurrent =
    parseOptionalPositiveInt(env.NEEKO_CODING_LOCAL_MAX_CONCURRENT) ??
    Math.max(1, defaultLocalMaxConcurrent);
  const daytonaApiKey = env.NEEKO_DAYTONA_API_KEY?.trim() || env.DAYTONA_API_KEY?.trim() || undefined;
  const daytonaApiUrl = env.NEEKO_DAYTONA_API_URL?.trim() || env.DAYTONA_API_URL?.trim() || undefined;
  const daytonaTarget = env.NEEKO_DAYTONA_TARGET?.trim() || env.DAYTONA_TARGET?.trim() || undefined;
  const daytonaSnapshot = env.NEEKO_DAYTONA_SNAPSHOT?.trim() || undefined;
  const daytonaLanguage = env.NEEKO_DAYTONA_LANGUAGE?.trim() || undefined;
  const daytonaTtlMinutes = env.NEEKO_DAYTONA_TTL_MINUTES?.trim()
    ? clampDaytonaTtlMinutes(parseOptionalPositiveInt(env.NEEKO_DAYTONA_TTL_MINUTES))
    : undefined;
  const daytonaMaxConcurrent = parseOptionalPositiveInt(env.NEEKO_DAYTONA_MAX_CONCURRENT, 32);
  const daytonaModelBaseUrl = env.NEEKO_DAYTONA_MODEL_BASE_URL?.trim() || undefined;
  const daytonaModelId = env.NEEKO_DAYTONA_MODEL_ID?.trim() || undefined;
  const daytonaModelSecretName = env.NEEKO_DAYTONA_MODEL_SECRET_NAME?.trim() || undefined;
  const daytonaModelSecretEnv = env.NEEKO_DAYTONA_MODEL_SECRET_ENV?.trim() || undefined;
  const daytonaModelApiKey = env.NEEKO_DAYTONA_MODEL_API_KEY?.trim() || undefined;
  // Opt-in ONLY for Daytona Tier 3+. Keep undefined by default (Tier 1/2 HTTP 400).
  const daytonaDomainAllowList = env.NEEKO_DAYTONA_DOMAIN_ALLOW_LIST?.trim() || undefined;
  const daytonaAgentCommand = env.NEEKO_DAYTONA_AGENT_CMD?.trim() || undefined;

  const hasAnyDaytonaField = Boolean(
    daytonaApiKey ||
      daytonaApiUrl ||
      daytonaTarget ||
      daytonaSnapshot ||
      daytonaModelBaseUrl ||
      daytonaModelSecretName ||
      daytonaModelApiKey ||
      daytonaDomainAllowList ||
      daytonaAgentCommand,
  );
  const daytona: DaytonaExecutorConfig | undefined = hasAnyDaytonaField
    ? {
        ...(daytonaApiKey ? { apiKey: daytonaApiKey } : {}),
        ...(daytonaApiUrl ? { apiUrl: daytonaApiUrl } : {}),
        ...(daytonaTarget ? { target: daytonaTarget } : {}),
        ...(daytonaSnapshot ? { snapshot: daytonaSnapshot } : {}),
        ...(daytonaLanguage ? { language: daytonaLanguage } : {}),
        ...(daytonaTtlMinutes !== undefined ? { ttlMinutes: daytonaTtlMinutes } : {}),
        ...(daytonaMaxConcurrent !== undefined ? { maxConcurrent: daytonaMaxConcurrent } : {}),
        ...(repoUrl ? { repoUrl } : {}),
        ...(daytonaModelBaseUrl ? { modelBaseUrl: daytonaModelBaseUrl } : {}),
        ...(daytonaModelId ? { modelId: daytonaModelId } : {}),
        ...(daytonaModelSecretName ? { modelSecretName: daytonaModelSecretName } : {}),
        ...(daytonaModelSecretEnv ? { modelSecretEnv: daytonaModelSecretEnv } : {}),
        ...(daytonaModelApiKey ? { modelApiKey: daytonaModelApiKey } : {}),
        ...(daytonaDomainAllowList ? { domainAllowList: daytonaDomainAllowList } : {}),
        ...(daytonaAgentCommand ? { agentCommand: daytonaAgentCommand } : {}),
      }
    : undefined;

  return {
    repoRoot: env.NEEKO_CODING_REPO_ROOT?.trim() || '/repo',
    stateDir: piStateDir,
    baseUrl: env.NEEKO_CODING_MODEL_BASE_URL?.trim() || '',
    modelId: env.NEEKO_CODING_MODEL_ID?.trim() || '',
    maxTokens: Number(env.NEEKO_CODING_MAX_TOKENS || 4096),
    budgetUsd: Number(env.NEEKO_CODING_BUDGET_USD),
    pricing: {
      input: Number(env.NEEKO_CODING_INPUT_PRICE),
      output: Number(env.NEEKO_CODING_OUTPUT_PRICE),
    },
    verifierUrl: env.NEEKO_CODING_VERIFIER_URL?.trim() || 'http://coding-verifier:8790/verify',
    verifierToken: env.NEEKO_CODING_VERIFIER_TOKEN?.trim() || '',
    executorMode,
    localMaxConcurrent,
    ...(repoUrl ? { repoUrl } : {}),
    ...(daytona ? { daytona } : {}),
    ...(env.NEEKO_RESEARCH_TOKEN?.trim()
      ? {
          research: {
            url: env.NEEKO_RESEARCH_URL?.trim() || 'http://coding-research:8787/research',
            token: env.NEEKO_RESEARCH_TOKEN.trim(),
          },
        }
      : {}),
  };
}

/** Container entrypoint (`coding-sandbox.Dockerfile` CMD). */
export async function runSandboxWorkerFromEnv(): Promise<void> {
  const token = process.env.NEEKO_SANDBOX_WORKER_TOKEN?.trim() ?? '';
  if (token.length < 16) {
    console.error('[sandbox-worker] refusing to start: NEEKO_SANDBOX_WORKER_TOKEN missing/short');
    process.exit(1);
  }
  const driverMode = process.env.NEEKO_SANDBOX_DRIVER?.trim() || 'cli';
  const bin = process.env.NEEKO_MCP_CODING_CLI_BIN?.trim() ?? '';
  if (driverMode !== 'pi_durable' && bin.length === 0) {
    console.error('[sandbox-worker] refusing to start: NEEKO_MCP_CODING_CLI_BIN unset');
    process.exit(1);
  }
  const workspaceRoot = process.env.NEEKO_SANDBOX_WORKSPACE_DIR?.trim() || '/workspace';
  const piStateDir = process.env.NEEKO_PI_STATE_DIR?.trim() || '/data/pi-state';
  const repoRoot = process.env.NEEKO_SANDBOX_REPO_ROOT?.trim() || undefined;
  const rawArgs = process.env.NEEKO_MCP_CODING_CLI_ARGS_JSON?.trim();
  let argsTemplate: string[] = ['{{prompt}}'];
  if (rawArgs) {
    const parsed: unknown = JSON.parse(rawArgs);
    if (!Array.isArray(parsed) || parsed.some((arg) => typeof arg !== 'string')) {
      throw new Error('NEEKO_MCP_CODING_CLI_ARGS_JSON must be a JSON array of strings');
    }
    argsTemplate = parsed as string[];
  }
  const envAllowlist = (process.env.NEEKO_MCP_CODING_ENV_ALLOWLIST?.trim() || '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  for (const name of envAllowlist) {
    if (isDeniedChildEnvName(name)) {
      console.warn(`[sandbox-worker] allowlist entry ${name} is a control-plane secret — ignored`);
    }
  }
  const driver =
    driverMode === 'pi_durable'
      ? new PiDurableSessionDriver({
          dbPath: path.join(piStateDir, 'sessions.sqlite'),
          workspaceRoot,
          envAllowlist,
          ...(repoRoot ? { repoRoot } : {}),
        })
      : undefined;
  await driver?.init();
  const env = process.env;
  const engine = env.NEEKO_SANDBOX_ENGINE?.trim() || 'pi_durable';
  if (engine !== 'pi_durable' && engine !== 'pi_coding') {
    throw new Error('invalid sandbox engine');
  }
  const maxConcurrentJobs = Math.max(1, Number(env.NEEKO_SANDBOX_MAX_CONCURRENT_JOBS ?? 2) || 2);
  const piCoding: PiCodingConfig | undefined =
    engine === 'pi_coding'
      ? buildPiCodingConfigFromEnv(env, piStateDir, maxConcurrentJobs)
      : undefined;
  if (piCoding && piCoding.verifierToken.length < MIN_VERIFIER_TOKEN_LENGTH) {
    console.error(
      `[sandbox-worker] refusing to start: NEEKO_CODING_VERIFIER_TOKEN missing/short (min ${MIN_VERIFIER_TOKEN_LENGTH} chars)`,
    );
    process.exit(1);
  }

  const worker = await startSandboxWorker({
    port: Number(process.env.NEEKO_SANDBOX_WORKER_PORT ?? 4210),
    host: process.env.NEEKO_SANDBOX_WORKER_BIND ?? '0.0.0.0',
    token,
    workspaceRoot,
    bin: bin || process.execPath,
    argsTemplate,
    envAllowlist,
    maxConcurrentJobs,
    defaultTimeoutMs: Number(process.env.NEEKO_SANDBOX_JOB_TIMEOUT_MS ?? 30 * 60_000),
    ...(driver ? { driver } : {}),
    ...(piCoding ? { piCoding } : {}),
  });
  console.log(
    `[sandbox-worker] listening on ${worker.url} (driver=${driverMode}, engine=${engine}` +
      `${piCoding ? `, executor=${piCoding.executorMode ?? 'local'}` : ''})`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[sandbox-worker] received ${signal}, killing jobs...`);
    void worker.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
