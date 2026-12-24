import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDelivery } from '../coding-artifacts.js';
import {
  HybridCodingExecutor,
  parseCodingExecutorMode,
  resolveHybridRoute,
  type CodingExecutor,
  type CodingExecutorRequest,
  type CodingExecutorResult,
} from '../coding-executor.js';
import { createVerifier } from '../coding-verifier.js';
import type {
  DaytonaClientAdapter,
  DaytonaSandboxHandle,
} from '../daytona-coding-executor.js';
import {
  PiDurableSessionDriver,
  type DurableSessionDriver,
  type DurableSessionSnapshot,
} from '../durable-driver.js';
import { withPiCoding } from '../pi-coding-driver.js';
import { RemoteSandboxCodingRunner } from '../sandbox-runner.js';
import { buildPiCodingConfigFromEnv, startSandboxWorker } from '../sandbox-worker.js';

const TEST_VERIFIER_TOKEN = 'verifier-test-token-0123456789abcdef';

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c', 'user.name=Test Author',
      '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false',
      '-c', 'core.autocrlf=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();
}

function makeUnifiedPatch(filePath: string, content: string): Buffer {
  return Buffer.from(
    [
      `diff --git a/${filePath} b/${filePath}`,
      'new file mode 100644',
      'index 0000000000000000000000000000000000000000..1111111111111111111111111111111111111111',
      '--- /dev/null',
      `+++ b/${filePath}`,
      '@@ -0,0 +1,1 @@',
      `+${content}`,
      '',
    ].join('\n'),
    'utf8',
  );
}

function makeRequest(overrides: Partial<CodingExecutorRequest> = {}): CodingExecutorRequest {
  return {
    jobId: 'job_1_aaaabbbb',
    workspaceDir: '/tmp/ws',
    baseSha: 'a'.repeat(40),
    prompt: 'implement feature',
    budgetUsd: 1,
    timeoutMs: 30_000,
    signal: new AbortController().signal,
    onReady: () => undefined,
    onProgress: () => undefined,
    onUsage: () => undefined,
    onSource: () => undefined,
    onFatal: () => undefined,
    ...overrides,
  };
}

describe('CodingExecutor env parsing and HybridCodingExecutor pre-dispatch routing', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('defaults NEEKO_CODING_EXECUTOR to local and rejects invalid modes', () => {
    expect(parseCodingExecutorMode(undefined)).toBe('local');
    expect(parseCodingExecutorMode('')).toBe('local');
    expect(parseCodingExecutorMode('  LOCAL  ')).toBe('local');
    expect(parseCodingExecutorMode('daytona')).toBe('daytona');
    expect(parseCodingExecutorMode('hybrid')).toBe('hybrid');
    expect(() => parseCodingExecutorMode('modal')).toThrow(/invalid_coding_executor/);
    expect(() => parseCodingExecutorMode('unknown')).toThrow(/invalid_coding_executor/);

    const cfgDefault = buildPiCodingConfigFromEnv(
      {
        NEEKO_CODING_BUDGET_USD: '2',
        NEEKO_CODING_INPUT_PRICE: '1',
        NEEKO_CODING_OUTPUT_PRICE: '2',
      },
      '/data/pi-state',
      2,
    );
    expect(cfgDefault.executorMode).toBe('local');
    expect(cfgDefault.localMaxConcurrent).toBe(2);
    expect(cfgDefault.daytona).toBeUndefined();
    expect(cfgDefault.verifierToken).toBe('');

    const cfgVerifierToken = buildPiCodingConfigFromEnv(
      {
        NEEKO_CODING_BUDGET_USD: '2',
        NEEKO_CODING_INPUT_PRICE: '1',
        NEEKO_CODING_OUTPUT_PRICE: '2',
        NEEKO_CODING_VERIFIER_TOKEN: '  verifier-token-0123456789abcdef  ',
      },
      '/data/pi-state',
      2,
    );
    expect(cfgVerifierToken.verifierToken).toBe('verifier-token-0123456789abcdef');

    const cfgHybrid = buildPiCodingConfigFromEnv(
      {
        NEEKO_CODING_EXECUTOR: 'hybrid',
        NEEKO_CODING_BUDGET_USD: '2',
        NEEKO_CODING_INPUT_PRICE: '1',
        NEEKO_CODING_OUTPUT_PRICE: '2',
        NEEKO_CODING_REPO_URL: 'https://github.com/cs1lion/Neeko.git',
        NEEKO_CODING_LOCAL_MAX_CONCURRENT: '1',
        NEEKO_DAYTONA_API_KEY: 'dtn_test_key_value',
        NEEKO_DAYTONA_TARGET: 'us',
        NEEKO_DAYTONA_TTL_MINUTES: '20',
        NEEKO_DAYTONA_MAX_CONCURRENT: '5',
        NEEKO_DAYTONA_MODEL_BASE_URL: 'https://gateway.example.com/neeko/v1',
        NEEKO_DAYTONA_MODEL_ID: 'gpt-4.1-mini',
        NEEKO_DAYTONA_MODEL_SECRET_NAME: 'neeko-model-secret',
        NEEKO_DAYTONA_MODEL_SECRET_ENV: 'OPENAI_API_KEY',
      },
      '/data/pi-state',
      2,
    );
    expect(cfgHybrid.executorMode).toBe('hybrid');
    expect(cfgHybrid.localMaxConcurrent).toBe(1);
    expect(cfgHybrid.repoUrl).toBe('https://github.com/cs1lion/Neeko.git');
    expect(cfgHybrid.daytona).toMatchObject({
      target: 'us',
      ttlMinutes: 20,
      maxConcurrent: 5,
      modelBaseUrl: 'https://gateway.example.com/neeko/v1',
      modelId: 'gpt-4.1-mini',
      modelSecretName: 'neeko-model-secret',
      modelSecretEnv: 'OPENAI_API_KEY',
    });
    expect(cfgHybrid.daytona?.domainAllowList).toBeUndefined();
  });

  it('sandbox-worker refuses pi_coding startup without NEEKO_CODING_VERIFIER_TOKEN (T9 / D-03)', async () => {
    const repoRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-worker-token-'));
    cleanups.push(() => fs.rm(stateDir, { recursive: true, force: true, maxRetries: 5 }));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NEEKO_SANDBOX_WORKER_TOKEN: 'sandbox-worker-token-0123456789abcdef',
      NEEKO_SANDBOX_DRIVER: 'pi_durable',
      NEEKO_SANDBOX_ENGINE: 'pi_coding',
      NEEKO_PI_STATE_DIR: stateDir,
      NEEKO_SANDBOX_WORKSPACE_DIR: stateDir,
      NEEKO_SANDBOX_WORKER_PORT: '0',
      NEEKO_CODING_BUDGET_USD: '1',
      NEEKO_CODING_INPUT_PRICE: '1',
      NEEKO_CODING_OUTPUT_PRICE: '2',
      NEEKO_CODING_MODEL_BASE_URL: 'http://127.0.0.1:1/v1',
      NEEKO_CODING_MODEL_ID: 'fake',
    };
    delete env.NEEKO_CODING_VERIFIER_TOKEN;
    const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', 'apps/mcp-host/src/sandbox-worker-main.ts'],
        { cwd: repoRootDir, env, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stderr = '';
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        // A worker that got as far as listening failed the fail-closed requirement.
        // Kill it immediately instead of waiting for the cold-start watchdog.
        if (stdout.includes('listening')) child.kill('SIGKILL');
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      // Cold start of tsx + the durable-driver import chain can take tens of seconds
      // on a loaded Windows host; this is a hang guard, not a behavioural deadline.
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 60_000);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, stderr });
      });
    });
    expect(result.stderr).toContain('NEEKO_CODING_VERIFIER_TOKEN');
    expect(result.code).not.toBe(0);
    expect(result.code).not.toBeNull();
  }, 90_000);

  it('implements all 4 Hybrid pre-dispatch rules cleanly', () => {
    const repoUrl = 'https://github.com/example-org/neeko.git';

    // Rule 4: local default (zero cost) when local slot is available
    expect(
      resolveHybridRoute({
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'local', reason: 'local_default_zero_cost' });

    // Rule 3: local saturated -> overflow to Daytona
    expect(
      resolveHybridRoute({
        activeLocal: 2,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'daytona', reason: 'local_saturated_overflow' });

    // Rule 1a: local private coding-research pins to local even when saturated
    expect(
      resolveHybridRoute({
        executionOptions: { requiresResearch: true },
        activeLocal: 2,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'local', reason: 'local_required_research_or_repo' });
    expect(
      resolveHybridRoute({
        activeLocal: 2,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: true,
      }),
    ).toEqual({ executor: 'local', reason: 'local_required_research_or_repo' });

    // Rule 1b: missing remote repoUrl pins to local even when saturated
    expect(
      resolveHybridRoute({
        activeLocal: 2,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'local', reason: 'local_required_research_or_repo' });

    // Rule 2: explicit cloud isolation routes to Daytona even when local is idle
    expect(
      resolveHybridRoute({
        executionOptions: { executor: 'daytona' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'daytona', reason: 'explicit_cloud_isolation' });
    expect(
      resolveHybridRoute({
        executionOptions: { isolation: 'cloud' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: true,
      }),
    ).toEqual({ executor: 'daytona', reason: 'explicit_cloud_isolation' });

    // Rule 2 fail-closed when Daytona is not configured or repoUrl missing
    expect(() =>
      resolveHybridRoute({
        executionOptions: { isolation: 'cloud' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: false,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toThrow(/daytona_not_configured/);
    expect(() =>
      resolveHybridRoute({
        executionOptions: { executor: 'daytona' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        localResearchEnabled: false,
      }),
    ).toThrow(/daytona_repo_url_required/);
    expect(() =>
      resolveHybridRoute({
        executionOptions: { isolation: 'cloud', requiresResearch: true },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: true,
      }),
    ).toThrow(/cloud_research_not_supported/);
    expect(() =>
      resolveHybridRoute({
        executionOptions: { executor: 'local', isolation: 'cloud' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: repoUrl,
        localResearchEnabled: false,
      }),
    ).toThrow(/conflicting_executor_options/);
  });

  it('overflows to Daytona under concurrent local saturation, releases slots on throw/cancel, and NEVER falls back to local on cloud failure', async () => {
    let releaseLocal1!: () => void;
    let localCalls = 0;
    let cloudCalls = 0;

    const fakeLocal: CodingExecutor = {
      kind: 'local',
      async execute(req): Promise<CodingExecutorResult> {
        localCalls += 1;
        if (req.jobId === 'job_1_11111111') {
          await new Promise<void>((resolve) => {
            releaseLocal1 = resolve;
          });
        }
        if (req.jobId === 'job_3_33333333') {
          throw new Error('local_boom');
        }
        return {
          summary: `local:${req.jobId}`,
          usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 20 },
          sources: [],
          executor: 'local',
          routeReason: 'local_mode',
        };
      },
    };

    const fakeDaytona: CodingExecutor = {
      kind: 'daytona',
      async execute(req): Promise<CodingExecutorResult> {
        cloudCalls += 1;
        if (req.jobId === 'job_4_44444444') {
          throw new Error('cloud_quota_exhausted: HTTP 429');
        }
        return {
          summary: `cloud:${req.jobId}`,
          usage: { inputTokens: 20, outputTokens: 10, costUsdMicros: 40 },
          sources: [],
          executor: 'daytona',
          routeReason: 'daytona_mode',
          patch: makeUnifiedPatch('overflow.txt', 'ok'),
        };
      },
    };

    const logs: string[] = [];
    const hybrid = new HybridCodingExecutor({
      local: fakeLocal,
      daytona: fakeDaytona,
      localMaxConcurrent: 1,
      daytonaMaxConcurrent: 2,
      defaultRepoUrl: 'https://github.com/example-org/neeko.git',
      onLog: (line) => logs.push(line),
    });

    // Job 1 holds the single local slot -> Job 2 overflows to Daytona simultaneously!
    const p1 = hybrid.execute(makeRequest({ jobId: 'job_1_11111111' }));
    expect(hybrid.getActiveLocalCount()).toBe(1);
    const r2 = await hybrid.execute(makeRequest({ jobId: 'job_2_22222222' }));
    expect(r2.executor).toBe('daytona');
    expect(r2.routeReason).toBe('local_saturated_overflow');
    expect(hybrid.getActiveCloudCount()).toBe(0);

    // Release Job 1 and verify local slot returns cleanly to 0
    releaseLocal1();
    const r1 = await p1;
    expect(r1.executor).toBe('local');
    expect(r1.routeReason).toBe('local_default_zero_cost');
    expect(hybrid.getActiveLocalCount()).toBe(0);

    // Job 3 throws in local -> slot MUST NOT leak
    await expect(hybrid.execute(makeRequest({ jobId: 'job_3_33333333' }))).rejects.toThrow(
      /local_boom/,
    );
    expect(hybrid.getActiveLocalCount()).toBe(0);

    // Job 4 routes to Daytona explicitly and hits cloud_quota_exhausted -> STRICTLY ZERO fallback to local!
    const localCountBeforeCloudFail = localCalls;
    await expect(
      hybrid.execute(
        makeRequest({
          jobId: 'job_4_44444444',
          executionOptions: { isolation: 'cloud' },
        }),
      ),
    ).rejects.toThrow(/^cloud_quota_exhausted:/);
    expect(localCalls).toBe(localCountBeforeCloudFail);
    expect(cloudCalls).toBe(2);
    expect(hybrid.getActiveCloudCount()).toBe(0);
    expect(hybrid.getActiveLocalCount()).toBe(0);
    expect(logs.some((l) => l.includes('route=daytona reason=local_saturated_overflow'))).toBe(true);
  });

  it('fails closed in withPiCoding when executorMode=daytona has no Daytona config', () => {
    const fakeInner: DurableSessionDriver = {
      startSession: vi.fn(),
      getSession: vi.fn(),
      sendMessage: vi.fn(),
      deliverApprovalSignal: vi.fn(),
      cancelSession: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    expect(() =>
      withPiCoding(fakeInner, '/tmp/ws', {
        repoRoot: '/tmp/repo',
        stateDir: '/tmp/state',
        baseUrl: 'http://127.0.0.1:1/v1',
        modelId: 'm',
        verifierUrl: 'http://127.0.0.1:1/verify',
        verifierToken: TEST_VERIFIER_TOKEN,
        pricing: { input: 1, output: 2 },
        maxTokens: 512,
        budgetUsd: 1,
        executorMode: 'daytona',
      }),
    ).toThrow(/daytona_not_configured/);
  });

  it('wires RemoteSandboxCodingRunner -> startSandboxWorker -> hybrid withPiCoding -> local coding-verifier end-to-end', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-hybrid-http-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoRoot = path.join(root, 'repo');
    const workspaceRoot = path.join(root, 'workspace');
    const stateDir = path.join(root, 'state');
    await fs.mkdir(repoRoot, { recursive: true });
    git(repoRoot, 'init', '-q');
    await fs.writeFile(path.join(repoRoot, 'README.md'), 'base\n', 'utf8');
    git(repoRoot, 'add', '.');
    git(repoRoot, 'commit', '-qm', 'base');
    const baseSha = git(repoRoot, 'rev-parse', 'HEAD');

    const verifierServer = createVerifier({
      repoRoot,
      workspaceRoot,
      commands: [[process.execPath, '-e', 'process.exit(0)']],
      token: TEST_VERIFIER_TOKEN,
    });
    verifierServer.listen(0, '127.0.0.1');
    await once(verifierServer, 'listening');
    cleanups.push(async () => {
      verifierServer.closeAllConnections?.();
      await new Promise<void>((resolve) => verifierServer.close(() => resolve()));
    });
    const verifierAddr = verifierServer.address();
    if (!verifierAddr || typeof verifierAddr === 'string') throw new Error('verifier did not bind');
    const verifierUrl = `http://127.0.0.1:${verifierAddr.port}/verify`;

    let releaseLocal!: () => void;
    let localStarted!: () => void;
    const localStartedPromise = new Promise<void>((resolve) => {
      localStarted = resolve;
    });
    let localInvocations = 0;

    const fakeLocal: CodingExecutor = {
      kind: 'local',
      async execute(req): Promise<CodingExecutorResult> {
        localInvocations += 1;
        localStarted();
        await new Promise<void>((resolve) => {
          releaseLocal = resolve;
        });
        await fs.writeFile(path.join(req.workspaceDir, 'local.txt'), 'from-local\n', 'utf8');
        const usage = { inputTokens: 100, outputTokens: 20, costUsdMicros: 140 };
        req.onUsage(usage);
        return {
          summary: 'local completed',
          usage,
          sources: [],
          executor: 'local',
          routeReason: 'local_mode',
        };
      },
    };

    const cloudPatch = makeUnifiedPatch('cloud.txt', 'from-daytona');
    const deletedSandboxes: string[] = [];
    let failNextCloudWith429 = false;
    const fakeDaytonaClient: DaytonaClientAdapter = {
      async create() {
        if (failNextCloudWith429) {
          const err = new Error('HTTP 429 quota exceeded') as Error & { statusCode?: number };
          err.name = 'DaytonaRateLimitError';
          err.statusCode = 429;
          throw err;
        }
        const handle: DaytonaSandboxHandle = {
          id: 'sbx_hybrid_overflow',
          async executeCommand(command) {
            if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${baseSha}\n` };
            if (command.includes('diff --cached')) {
              return { exitCode: 0, stdout: `${cloudPatch.length}\n` };
            }
            return { exitCode: 0, stdout: 'cloud edited' };
          },
          async uploadFile() {},
          async downloadFile(remotePath) {
            if (remotePath.endsWith('result.json')) {
              return Buffer.from(
                JSON.stringify({
                  ok: true,
                  summary: 'cloud overflow completed',
                  usage: { inputTokens: 80, outputTokens: 40, costUsdMicros: 160 },
                }),
              );
            }
            return cloudPatch;
          },
        };
        return handle;
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedSandboxes.push(sbx.id);
      },
    };

    const { DaytonaCodingExecutor } = await import('../daytona-coding-executor.js');
    const hybrid = new HybridCodingExecutor({
      local: fakeLocal,
      daytona: new DaytonaCodingExecutor({
        client: fakeDaytonaClient,
        repoUrl: 'https://github.com/example-org/neeko.git',
        modelBaseUrl: 'https://gateway.example.com/v1',
      }),
      localMaxConcurrent: 1,
      daytonaMaxConcurrent: 2,
      defaultRepoUrl: 'https://github.com/example-org/neeko.git',
    });

    const token = 'hybrid-worker-test-token-123456';
    const worker = await startSandboxWorker({
      host: '127.0.0.1',
      port: 0,
      token,
      workspaceRoot,
      bin: process.execPath,
      maxConcurrentJobs: 1,
      driver: new PiDurableSessionDriver({
        workspaceRoot,
        repoRoot,
        dbPath: path.join(stateDir, 'pi.sqlite'),
      }),
      piCoding: {
        repoRoot,
        stateDir,
        baseUrl: 'http://127.0.0.1:1/v1',
        modelId: 'fake',
        verifierUrl,
        verifierToken: TEST_VERIFIER_TOKEN,
        pricing: { input: 1, output: 2 },
        maxTokens: 512,
        budgetUsd: 1,
        executorMode: 'hybrid',
        localMaxConcurrent: 1,
        executor: hybrid,
      },
    });
    cleanups.push(() => worker.close());

    // Invalid executor/isolation arguments return HTTP 400
    const badRes = await fetch(`${worker.url}/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sessionId: 'job_99_aaaabbbb',
        prompt: 'bad',
        role: 'coding',
        executor: 'invalid',
      }),
    });
    expect(badRes.status).toBe(400);

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: worker.url,
      token,
      useDurableSessions: true,
      pollIntervalMs: 30,
    });

    // Submit Job 1 (holds local slot)
    const job1Id = 'job_1_1111aaaa';
    const job1Promise = runner.run({
      jobId: job1Id,
      requestId: 'req_1',
      workspaceDir: path.join(workspaceRoot, job1Id),
      logFilePath: path.join(root, 'j1.log'),
      arguments: { prompt: 'local job' },
      signal: new AbortController().signal,
      role: 'coding',
      emitProgress: async () => undefined,
      requestApproval: async () => ({ decision: 'rejected' }),
    });
    await localStartedPromise;

    // Submit Job 2 while local slot is full -> overflows to Daytona and verifies locally!
    const job2Id = 'job_2_2222bbbb';
    const job2Result = await runner.run({
      jobId: job2Id,
      requestId: 'req_2',
      workspaceDir: path.join(workspaceRoot, job2Id),
      logFilePath: path.join(root, 'j2.log'),
      arguments: { prompt: 'overflow job' },
      signal: new AbortController().signal,
      role: 'coding',
      emitProgress: async () => undefined,
      requestApproval: async () => ({ decision: 'rejected' }),
    });

    expect(job2Result.artifactRefs).toHaveLength(2);
    expect(deletedSandboxes).toEqual(['sbx_hybrid_overflow']);
    const job2Evidence = await readDelivery(
      workspaceRoot,
      job2Id,
      'verification.json',
      job2Result.artifactRefs,
    );
    expect(JSON.parse(job2Evidence!.toString('utf8'))).toMatchObject({
      jobId: job2Id,
      baseSha,
      changedFiles: ['cloud.txt'],
      executor: 'daytona',
      routeReason: 'local_saturated_overflow',
    });

    // Release Job 1 and confirm local completion
    releaseLocal();
    const job1Result = await job1Promise;
    expect(job1Result.artifactRefs).toHaveLength(2);
    const job1Evidence = await readDelivery(
      workspaceRoot,
      job1Id,
      'verification.json',
      job1Result.artifactRefs,
    );
    expect(JSON.parse(job1Evidence!.toString('utf8'))).toMatchObject({
      jobId: job1Id,
      baseSha,
      changedFiles: ['local.txt'],
      executor: 'local',
      routeReason: 'local_default_zero_cost',
    });

    // Job 3 explicitly requests cloud isolation and hits 429 -> fails with cloud_quota_exhausted, ZERO local fallback!
    failNextCloudWith429 = true;
    const localBeforeJob3 = localInvocations;
    const job3Id = 'job_3_3333cccc';
    await expect(
      runner.run({
        jobId: job3Id,
        requestId: 'req_3',
        workspaceDir: path.join(workspaceRoot, job3Id),
        logFilePath: path.join(root, 'j3.log'),
        arguments: { prompt: 'cloud isolated job', isolation: 'cloud' },
        signal: new AbortController().signal,
        role: 'coding',
        emitProgress: async () => undefined,
        requestApproval: async () => ({ decision: 'rejected' }),
      }),
    ).rejects.toThrow(/cloud_quota_exhausted/);
    expect(localInvocations).toBe(localBeforeJob3);
  }, 30_000);

  it('enforces localMaxConcurrent on concurrent local-pinned jobs without slot leaks', async () => {
    let releaseFirst!: () => void;
    let peakConcurrentLocal = 0;
    let runningLocal = 0;

    const fakeLocal: CodingExecutor = {
      kind: 'local',
      async execute(req): Promise<CodingExecutorResult> {
        runningLocal += 1;
        peakConcurrentLocal = Math.max(peakConcurrentLocal, runningLocal);
        try {
          if (req.jobId === 'job_50_11111111') {
            await new Promise<void>((resolve) => {
              releaseFirst = resolve;
            });
          }
          return {
            summary: `local:${req.jobId}`,
            usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 20 },
            sources: [],
            executor: 'local',
            routeReason: 'local_mode',
          };
        } finally {
          runningLocal -= 1;
        }
      },
    };

    const fakeDaytona: CodingExecutor = {
      kind: 'daytona',
      async execute(): Promise<CodingExecutorResult> {
        throw new Error('daytona must not be called for local-pinned jobs');
      },
    };

    const hybrid = new HybridCodingExecutor({
      local: fakeLocal,
      daytona: fakeDaytona,
      localMaxConcurrent: 1,
      daytonaMaxConcurrent: 4,
      defaultRepoUrl: 'https://github.com/example-org/neeko.git',
    });

    const p1 = hybrid.execute(
      makeRequest({ jobId: 'job_50_11111111', executionOptions: { requiresResearch: true } }),
    );
    expect(hybrid.getActiveLocalCount()).toBe(1);

    // Concurrent local-pinned jobs (research, explicit local, or missing repoUrl) MUST fail closed instead of bypassing localMaxConcurrent!
    await expect(
      hybrid.execute(
        makeRequest({ jobId: 'job_51_22222222', executionOptions: { requiresResearch: true } }),
      ),
    ).rejects.toThrow(/^local_capacity_exhausted$/);
    await expect(
      hybrid.execute(
        makeRequest({ jobId: 'job_52_33333333', executionOptions: { isolation: 'local' } }),
      ),
    ).rejects.toThrow(/^local_capacity_exhausted$/);

    expect(hybrid.getActiveLocalCount()).toBe(1);
    expect(peakConcurrentLocal).toBe(1);

    releaseFirst();
    await p1;
    expect(hybrid.getActiveLocalCount()).toBe(0);

    // Subsequent local-pinned job succeeds cleanly once the slot is released
    const after = await hybrid.execute(
      makeRequest({ jobId: 'job_53_44444444', executionOptions: { requiresResearch: true } }),
    );
    expect(after.executor).toBe('local');
    expect(after.routeReason).toBe('local_required_research_or_repo');
    expect(hybrid.getActiveLocalCount()).toBe(0);
  });

  it('fails closed in RemoteSandboxCodingRunner on invalid executor/isolation/repoUrl/requiresResearch without dispatching local', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const runner = new RemoteSandboxCodingRunner({
      baseUrl: 'http://127.0.0.1:4210',
      token: 'runner-test-token-123456',
      useDurableSessions: true,
      fetchImpl: fetchSpy,
    });

    const invalidCases: Array<{ args: Record<string, unknown>; expected: RegExp }> = [
      { args: { prompt: 'x', executor: 'modal' }, expected: /invalid_coding_executor_option/ },
      { args: { prompt: 'x', isolation: 'daytona' }, expected: /invalid_coding_isolation_option/ },
      { args: { prompt: 'x', repoUrl: '   ' }, expected: /invalid_coding_repo_url_option/ },
      { args: { prompt: 'x', requiresResearch: 'true' }, expected: /invalid_coding_requires_research_option/ },
    ];

    for (const tc of invalidCases) {
      await expect(
        runner.run({
          jobId: 'job_60_aaaabbbb',
          requestId: 'req_invalid',
          workspaceDir: '/tmp/ws',
          logFilePath: '/tmp/log',
          arguments: tc.args,
          signal: new AbortController().signal,
          role: 'coding',
          emitProgress: async () => undefined,
          requestApproval: async () => ({ decision: 'rejected' }),
        }),
        JSON.stringify(tc.args),
      ).rejects.toThrow(tc.expected);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('honors daytonaMaxConcurrent > maxConcurrentJobs in pure daytona mode while preserving non-coding cap and queuing burst verifications', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-daytona-cap-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoRoot = path.join(root, 'repo');
    const workspaceRoot = path.join(root, 'workspace');
    const stateDir = path.join(root, 'state');
    await fs.mkdir(repoRoot, { recursive: true });
    git(repoRoot, 'init', '-q');
    await fs.writeFile(path.join(repoRoot, 'README.md'), 'base\n', 'utf8');
    git(repoRoot, 'add', '.');
    git(repoRoot, 'commit', '-qm', 'base');
    const baseSha = git(repoRoot, 'rev-parse', 'HEAD');

    const verifierServer = createVerifier({
      repoRoot,
      workspaceRoot,
      commands: [[process.execPath, '-e', 'setTimeout(() => process.exit(0), 250)']],
      token: TEST_VERIFIER_TOKEN,
    });
    verifierServer.listen(0, '127.0.0.1');
    await once(verifierServer, 'listening');
    cleanups.push(async () => {
      verifierServer.closeIdleConnections?.();
      verifierServer.closeAllConnections?.();
      await new Promise<void>((resolve) => verifierServer.close(() => resolve()));
    });
    const verifierAddr = verifierServer.address();
    if (!verifierAddr || typeof verifierAddr === 'string') throw new Error('verifier did not bind');
    const verifierUrl = `http://127.0.0.1:${verifierAddr.port}/verify`;

    const startedJobs: string[] = [];
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    let allThreeStarted!: () => void;
    const allThreeStartedPromise = new Promise<void>((resolve) => {
      allThreeStarted = resolve;
    });
    let releaseCloudJobs!: () => void;
    const releaseCloudJobsPromise = new Promise<void>((resolve) => {
      releaseCloudJobs = resolve;
    });

    const fakeDaytona: CodingExecutor = {
      kind: 'daytona',
      async execute(req): Promise<CodingExecutorResult> {
        startedJobs.push(req.jobId);
        if (startedJobs.length === 1) {
          firstStarted();
        }
        if (startedJobs.length === 3) {
          allThreeStarted();
        }
        await releaseCloudJobsPromise;
        const usage = { inputTokens: 60, outputTokens: 30, costUsdMicros: 120 };
        req.onUsage(usage);
        return {
          summary: `daytona:${req.jobId}`,
          usage,
          sources: [],
          executor: 'daytona',
          routeReason: 'daytona_mode',
          patch: makeUnifiedPatch(`${req.jobId}.txt`, `ok-${req.jobId}`),
        };
      },
    };

    const logs: string[] = [];
    const token = 'daytona-cap-worker-token-123456';
    const worker = await startSandboxWorker({
      host: '127.0.0.1',
      port: 0,
      token,
      workspaceRoot,
      bin: process.execPath,
      maxConcurrentJobs: 1,
      driver: new PiDurableSessionDriver({
        workspaceRoot,
        repoRoot,
        dbPath: path.join(stateDir, 'pi.sqlite'),
      }),
      piCoding: {
        repoRoot,
        stateDir,
        baseUrl: 'http://127.0.0.1:1/v1',
        modelId: 'fake',
        verifierUrl,
        verifierToken: TEST_VERIFIER_TOKEN,
        pricing: { input: 1, output: 2 },
        maxTokens: 512,
        budgetUsd: 1,
        executorMode: 'daytona',
        daytona: { maxConcurrent: 3 },
        executor: fakeDaytona,
        verifierRetry: {
          busyRetryInitialDelayMs: 40,
          busyRetryMaxDelayMs: 120,
          busyRetryTimeoutMs: 20_000,
        },
        onLog: (line) => logs.push(line),
      },
    });
    cleanups.push(() => worker.close());

    const postSession = (payload: Record<string, unknown>) =>
      fetch(`${worker.url}/sessions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

    // Start 1st coding job (totalActiveCount=1): non-coding role MUST already be capped at maxConcurrentJobs=1
    const codingIds = ['job_71_1111aaaa', 'job_72_2222bbbb', 'job_73_3333cccc'] as const;
    const firstCoding = await postSession({
      sessionId: codingIds[0],
      prompt: `cloud task ${codingIds[0]}`,
      role: 'coding',
    });
    expect(firstCoding.status).toBe(200);
    await firstStartedPromise;

    const nonCoding = await postSession({
      sessionId: 'job_75_5555eeee',
      prompt: 'self dev task',
      role: 'self_dev',
    });
    expect(nonCoding.status).toBe(429);
    expect(await nonCoding.json()).toEqual({ accepted: false, error: 'sandbox_busy' });

    // 2nd & 3rd concurrent coding jobs are still admitted in pure daytona mode (daytona.maxConcurrent=3 > maxConcurrentJobs=1)
    const remainingCoding = await Promise.all(
      codingIds.slice(1).map((sessionId) =>
        postSession({ sessionId, prompt: `cloud task ${sessionId}`, role: 'coding' }),
      ),
    );
    expect(remainingCoding.map((res) => res.status)).toEqual([200, 200]);
    await allThreeStartedPromise;

    // 4th coding job exceeds daytona.maxConcurrent=3 -> HTTP 429 sandbox_busy
    const fourthCoding = await postSession({
      sessionId: 'job_74_4444dddd',
      prompt: 'fourth cloud task',
      role: 'coding',
    });
    expect(fourthCoding.status).toBe(429);
    expect(await fourthCoding.json()).toEqual({ accepted: false, error: 'sandbox_busy' });

    // Release all 3 simultaneously -> all 3 pass through real 2-slot createVerifier() with zero drops!
    releaseCloudJobs();

    for (const jobId of codingIds) {
      await vi.waitFor(
        async () => {
          const res = await fetch(`${worker.url}/sessions/${jobId}`, {
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.status).toBe(200);
          const snap = (await res.json()) as DurableSessionSnapshot;
          expect(snap.status, JSON.stringify(snap)).toBe('exited');
          expect(snap.artifactRefs).toHaveLength(2);
          const evidence = await readDelivery(
            workspaceRoot,
            jobId,
            'verification.json',
            snap.artifactRefs,
          );
          expect(JSON.parse(evidence!.toString('utf8'))).toMatchObject({
            jobId,
            baseSha,
            changedFiles: [`${jobId}.txt`],
            executor: 'daytona',
            routeReason: 'daytona_mode',
          });
        },
        { timeout: 20_000, interval: 50 },
      );
    }

    expect(logs.some((line) => line.includes('verifier_busy'))).toBe(true);
  }, 30_000);
});
