import path from 'node:path';
import { initTelemetry } from '@neeko/telemetry';
import { PlaywrightBrowserRunner } from './browser-runner.js';
import { CallbackClient } from './callback-client.js';
import { MockCodingRunner, SubprocessCliCodingRunner, type CodingRunnerAdapter } from './coding-runner.js';
import { JobManager } from './job-manager.js';
import { startHostHttpServer } from './mcp-server.js';
import { RemoteSandboxCodingRunner } from './sandbox-runner.js';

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
  readonly workspaceDir: string;
  readonly runner: CodingRunnerAdapter;
  readonly browserRunner: CodingRunnerAdapter | null;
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
  const sandboxUrl = process.env.NEEKO_MCP_SANDBOX_URL?.trim() || '';
  const sandboxToken = process.env.NEEKO_SANDBOX_WORKER_TOKEN?.trim() || '';
  let runner: CodingRunnerAdapter;
  if (sandboxUrl.length > 0) {
    // Preferred topology: the CLI runs in the isolated coding-sandbox container,
    // never in this control-plane process.
    if (sandboxToken.length === 0) {
      throw new Error('NEEKO_SANDBOX_WORKER_TOKEN is required when NEEKO_MCP_SANDBOX_URL is set');
    }
    runner = new RemoteSandboxCodingRunner({
      baseUrl: sandboxUrl,
      token: sandboxToken,
      progressIntervalMs: parsePositive(process.env.NEEKO_MCP_PROGRESS_INTERVAL_MS, 5_000, 500),
      requestTimeoutMs: parsePositive(process.env.NEEKO_MCP_TIMEOUT_MS, 15_000, 1_000),
    });
    console.log(`[mcp-host] coding domain -> sandbox worker ${sandboxUrl}`);
  } else if (cliBin.length > 0) {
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
    console.warn(
      '[mcp-host] NEEKO_MCP_SANDBOX_URL unset — spawning the coding CLI inside the control-plane container (single-box dev only).',
    );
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
    console.warn('[mcp-host] no coding CLI/sandbox configured — using MockCodingRunner');
  }

  // Phase 5 (#43): browser execution domain is opt-in. Coding-only deployments
  // leave NEEKO_MCP_ENABLE_BROWSER unset and the JobManager then fails closed on
  // domain='browser' submits (never routes social actions to the coding runner).
  let browserRunner: CodingRunnerAdapter | null = null;
  if (process.env.NEEKO_MCP_ENABLE_BROWSER === 'true') {
    const profileDir =
      process.env.NEEKO_BROWSER_PROFILE_DIR?.trim() ||
      path.resolve(process.cwd(), '.mcp-host-browser-profile');
    const cdpUrl = process.env.NEEKO_BROWSER_CDP_URL?.trim() || undefined;
    const allowedDomains = (process.env.NEEKO_BROWSER_ALLOWED_DOMAINS?.trim() || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    browserRunner = new PlaywrightBrowserRunner({
      profileDir,
      cdpUrl,
      headless: process.env.NEEKO_BROWSER_HEADLESS !== 'false',
      allowedDomains: allowedDomains.length > 0 ? new Set(allowedDomains) : undefined,
      timeoutMs: parsePositive(process.env.NEEKO_BROWSER_STEP_TIMEOUT_MS, 45_000, 1_000),
    });
    console.log(
      `[mcp-host] browser domain enabled (${cdpUrl ? `cdp=${cdpUrl}` : `profile=${profileDir}`}, ` +
        `domains=${allowedDomains.length > 0 ? allowedDomains.join(',') : '*'})`,
    );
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
    // Job workspaces never share a directory with state (jobs.json / logs).
    workspaceDir:
      process.env.NEEKO_MCP_WORKSPACE_DIR?.trim() ||
      path.resolve(process.cwd(), '.mcp-host-workspace'),
    runner,
    browserRunner,
  };
}

async function main(): Promise<void> {
  const env = loadEnv();
  const telemetry = initTelemetry({ serviceName: 'neeko-mcp-host' });
  console.log(`[mcp-host] telemetry mode=${telemetry.mode} traceDir=${telemetry.traceDir}`);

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
    browserRunner: env.browserRunner,
    callbackClient,
    defaultCallbackUrl: env.defaultCallbackUrl,
    maxConcurrentJobs: env.maxConcurrentJobs,
    defaultTtlMs: env.defaultTtlMs,
    stateDir: env.stateDir,
    workspaceDir: env.workspaceDir,
    tracer: telemetry.tracer,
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
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[mcp-host] received ${signal}, aborting jobs and closing...`);
    jobManager.abortAll('host_shutdown');
    await telemetry.shutdown().catch(() => undefined);
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[mcp-host] fatal startup error:', err);
  process.exit(1);
});
