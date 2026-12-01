import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { isDeniedChildEnvName, sanitizeChildEnv } from './coding-runner.js';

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

export async function startSandboxWorker(
  options: SandboxWorkerOptions,
): Promise<RunningSandboxWorker> {
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const logRoot = path.join(workspaceRoot, '.logs');
  fs.mkdirSync(logRoot, { recursive: true });

  const jobs = new Map<string, SandboxJob>();
  const maxConcurrent = Math.max(1, options.maxConcurrentJobs ?? 2);
  const defaultTimeoutMs = Math.max(1_000, options.defaultTimeoutMs ?? 30 * 60_000);
  const argsTemplate = options.argsTemplate ?? ['{{prompt}}'];
  const log = options.onLog ?? ((line: string) => console.log(`[sandbox-worker] ${line}`));

  const runningCount = (): number =>
    [...jobs.values()].filter((job) => job.status === 'running').length;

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
    if (runningCount() >= maxConcurrent) {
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
        sendJson(res, 200, { ok: true, service: 'neeko-coding-sandbox', running: runningCount() });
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
        const jobId = decodeURIComponent(jobMatch[1]!);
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

      sendJson(res, 404, { error: 'not_found' });
    })().catch((err: unknown) => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    });
  });
  server.keepAliveTimeout = 5_000;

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
    },
  };
}

/** Container entrypoint (`coding-sandbox.Dockerfile` CMD). */
export async function runSandboxWorkerFromEnv(): Promise<void> {
  const token = process.env.NEEKO_SANDBOX_WORKER_TOKEN?.trim() ?? '';
  if (token.length < 16) {
    console.error('[sandbox-worker] refusing to start: NEEKO_SANDBOX_WORKER_TOKEN missing/short');
    process.exit(1);
  }
  const bin = process.env.NEEKO_MCP_CODING_CLI_BIN?.trim() ?? '';
  if (bin.length === 0) {
    console.error('[sandbox-worker] refusing to start: NEEKO_MCP_CODING_CLI_BIN unset');
    process.exit(1);
  }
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

  const worker = await startSandboxWorker({
    port: Number(process.env.NEEKO_SANDBOX_WORKER_PORT ?? 4210),
    host: process.env.NEEKO_SANDBOX_WORKER_BIND ?? '0.0.0.0',
    token,
    workspaceRoot: process.env.NEEKO_SANDBOX_WORKSPACE_DIR?.trim() || '/workspace',
    bin,
    argsTemplate,
    envAllowlist,
    maxConcurrentJobs: Number(process.env.NEEKO_SANDBOX_MAX_CONCURRENT_JOBS ?? 2),
    defaultTimeoutMs: Number(process.env.NEEKO_SANDBOX_JOB_TIMEOUT_MS ?? 30 * 60_000),
  });
  console.log(`[sandbox-worker] listening on ${worker.url} (bin=${bin})`);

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
