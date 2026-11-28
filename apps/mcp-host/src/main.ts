import path from 'node:path';
import { CallbackClient } from './callback-client.js';
import { MockCodingRunner, SubprocessCliCodingRunner, type CodingRunnerAdapter } from './coding-runner.js';
import { JobManager } from './job-manager.js';
import { startHostHttpServer } from './mcp-server.js';

/**
 * `apps/mcp-host` entrypoint (Phase 4, issue #40).
 *
 * Physically isolated remote execution machine for Neeko: exposes the
 * `tasks.*` MCP control plane over Streamable HTTP (Bearer auth, fail-closed)
 * and pushes signed progress/approval/terminal callbacks back to the Gateway.
 * Deployment target is `deploy/mcp-host/docker-compose.yml` (dual-domain
 * isolation: coding-sandbox vs browser-runtime).
 */

interface HostEnv {
  readonly hostId: string;
  readonly port: number;
  readonly authToken?: string;
  readonly allowUnauthenticated: boolean;
  readonly callbackSecret?: string;
  readonly defaultCallbackUrl?: string;
  readonly maxConcurrentJobs: number;
  readonly defaultTtlMs: number;
  readonly stateDir: string;
  readonly runner: CodingRunnerAdapter;
}

function parsePositive(raw: string | undefined, fallback: number, min: number): number {
  const parsed = Number(raw?.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(min, parsed);
}

function loadEnv(): HostEnv {
  const authToken = process.env.NEEKO_MCP_HOST_AUTH_TOKEN?.trim() || undefined;
  const allowUnauthenticated =
    process.env.NEEKO_MCP_HOST_ALLOW_UNAUTHENTICATED === 'true' &&
    process.env.NODE_ENV !== 'production';

  const cliBin = process.env.NEEKO_MCP_CODING_CLI_BIN?.trim() || '';
  let runner: CodingRunnerAdapter;
  if (cliBin.length > 0) {
    let cliArgs: string[] = ['{{prompt}}'];
    const rawArgs = process.env.NEEKO_MCP_CODING_CLI_ARGS_JSON?.trim();
    if (rawArgs) {
      const parsedArgs: unknown = JSON.parse(rawArgs);
      if (!Array.isArray(parsedArgs) || parsedArgs.some((a) => typeof a !== 'string')) {
        throw new Error('NEEKO_MCP_CODING_CLI_ARGS_JSON must be a JSON array of strings');
      }
      cliArgs = parsedArgs as string[];
    }
    const envAllowlist = (process.env.NEEKO_MCP_CODING_ENV_ALLOWLIST?.trim() || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    runner = new SubprocessCliCodingRunner(process.env.NEEKO_MCP_RUNNER_ID?.trim() || 'coding-cli', {
      bin: cliBin,
      args: cliArgs,
      envAllowlist,
      progressIntervalMs: parsePositive(process.env.NEEKO_MCP_PROGRESS_INTERVAL_MS, 5_000, 500),
      onLog: (line) => console.log(`[mcp-host][runner] ${line}`),
    });
  } else {
    // No CLI configured: safe mock runner so the control plane is still
    // testable end-to-end without a coding agent installed.
    runner = new MockCodingRunner(async (ctx) => {
      await ctx.emitProgress('mock runner: working');
      return { summary: `mock task ${ctx.jobId} completed`, artifactRefs: [] };
    });
    console.warn('[mcp-host] NEEKO_MCP_CODING_CLI_BIN unset — using MockCodingRunner');
  }

  return {
    hostId: process.env.NEEKO_MCP_HOST_ID?.trim() || 'neeko-pc',
    port: parsePositive(process.env.NEEKO_MCP_HOST_PORT, 4200, 1),
    authToken,
    allowUnauthenticated,
    callbackSecret: process.env.NEEKO_MCP_CALLBACK_SECRET?.trim() || undefined,
    defaultCallbackUrl: process.env.NEEKO_MCP_DEFAULT_CALLBACK_URL?.trim() || undefined,
    maxConcurrentJobs: parsePositive(process.env.NEEKO_MCP_MAX_CONCURRENT_JOBS, 2, 1),
    defaultTtlMs: parsePositive(process.env.NEEKO_MCP_TASK_TTL_MS, 30 * 60_000, 1_000),
    // Containers must set NEEKO_MCP_STATE_DIR=/data/state (see deploy compose);
    // the cwd default keeps bare local runs inside the workspace.
    stateDir: process.env.NEEKO_MCP_STATE_DIR?.trim() || path.resolve(process.cwd(), '.mcp-host-state'),
    runner,
  };
}

async function main(): Promise<void> {
  const env = loadEnv();

  if (!env.authToken && !env.allowUnauthenticated) {
    console.error(
      '[mcp-host] refusing to start: set NEEKO_MCP_HOST_AUTH_TOKEN (or NEEKO_MCP_HOST_ALLOW_UNAUTHENTICATED=true outside production).',
    );
    process.exit(1);
  }

  const callbackClient = env.callbackSecret
    ? new CallbackClient({
        secret: env.callbackSecret,
        onLog: (line) => console.log(`[mcp-host] ${line}`),
      })
    : null;
  if (!callbackClient) {
    console.warn(
      '[mcp-host] NEEKO_MCP_CALLBACK_SECRET unset — callbacks disabled; Brain polling (tasks.status) is the only status channel.',
    );
  }

  const jobManager = new JobManager({
    hostId: env.hostId,
    runner: env.runner,
    callbackClient,
    defaultCallbackUrl: env.defaultCallbackUrl,
    maxConcurrentJobs: env.maxConcurrentJobs,
    defaultTtlMs: env.defaultTtlMs,
    stateDir: env.stateDir,
    onLog: (line) => console.log(`[mcp-host] ${line}`),
  });

  const server = await startHostHttpServer({
    jobManager,
    host: process.env.NEEKO_MCP_HOST_BIND?.trim() || '0.0.0.0',
    port: env.port,
    authToken: env.authToken,
    allowUnauthenticated: env.allowUnauthenticated,
  });
  console.log(`[mcp-host] listening on ${server.url} (host=${env.hostId}, runner=${env.runner.runnerId})`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[mcp-host] received ${signal}, aborting jobs and closing...`);
    jobManager.abortAll('host_shutdown');
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[mcp-host] fatal startup error:', err);
  process.exit(1);
});
