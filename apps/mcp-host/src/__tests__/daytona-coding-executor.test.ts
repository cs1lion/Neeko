import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileAsync = promisify(execFile);
import { readDelivery } from '../coding-artifacts.js';
import { MAX_CODING_PATCH_BYTES } from '../coding-project.js';
import { createVerifier } from '../coding-verifier.js';
import {
  CLOUD_CODING_AGENT_SCRIPT,
  DaytonaCodingExecutor,
  buildDaytonaSandboxEnvAndSecrets,
  clampDaytonaTtlMinutes,
  validateDaytonaModelBaseUrl,
  validateRemoteRepoUrl,
  type DaytonaClientAdapter,
  type DaytonaSandboxCreateParams,
  type DaytonaSandboxHandle,
} from '../daytona-coding-executor.js';
import type { DurableSessionDriver } from '../durable-driver.js';
import { withPiCoding } from '../pi-coding-driver.js';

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

function makeUnifiedPatch(filePath: string, content: string, mode = '100644'): Buffer {
  const lines = content.endsWith('\n')
    ? content.slice(0, -1).split('\n')
    : content.split('\n');
  const body = lines.map((line) => `+${line}`).join('\n');
  const noNewline = content.endsWith('\n') ? '' : '\n\\ No newline at end of file';
  return Buffer.from(
    [
      `diff --git a/${filePath} b/${filePath}`,
      `new file mode ${mode}`,
      'index 0000000000000000000000000000000000000000..1111111111111111111111111111111111111111',
      '--- /dev/null',
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${lines.length} @@`,
      `${body}${noNewline}`,
      '',
    ].join('\n'),
    'utf8',
  );
}

const VALID_SHA = 'a'.repeat(40);
const VALID_REPO_URL = 'https://github.com/example-org/neeko-fixture.git';

describe('DaytonaCodingExecutor security, lifecycle & verification', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  it('validates remote repoUrl strictly (HTTPS only, blocks file://, creds, loopback, RFC1918, metadata, Tailscale)', () => {
    expect(validateRemoteRepoUrl('https://github.com/cs1lion/Neeko.git')).toBe(
      'https://github.com/cs1lion/Neeko.git',
    );
    expect(validateRemoteRepoUrl('https://gitlab.com/org/sub/repo')).toBe(
      'https://gitlab.com/org/sub/repo',
    );

    const rejected = [
      '',
      'file:///etc/passwd',
      'http://github.com/org/repo.git',
      'ssh://git@github.com/org/repo.git',
      'https://user:pass@github.com/org/repo.git',
      'https://github.com/org/repo.git?token=1',
      'https://github.com/org/repo.git#main',
      'https://github.com:8443/org/repo.git',
      'https://localhost/org/repo.git',
      'https://127.0.0.1/org/repo.git',
      'https://2130706433/org/repo.git',
      'https://10.0.0.5/org/repo.git',
      'https://172.16.0.10/org/repo.git',
      'https://192.168.1.50/org/repo.git',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.1.2/org/repo.git', // Tailscale CGNAT
      'https://[::1]/org/repo.git',
      'https://[::ffff:127.0.0.1]/org/repo.git',
      'https://mybox.local/org/repo.git',
      'https://git.internal/org/repo.git',
      'https://github.com/',
      'https://github.com/org/../secret.git',
    ];
    for (const bad of rejected) {
      expect(() => validateRemoteRepoUrl(bad), bad).toThrow(/invalid_remote_repo_url/);
    }

    expect(validateDaytonaModelBaseUrl('https://gateway.example.com/openai/v1/')).toBe(
      'https://gateway.example.com/openai/v1',
    );
    expect(validateDaytonaModelBaseUrl('https://93.184.216.34/v1')).toBe(
      'https://93.184.216.34/v1',
    );
    for (const badModelUrl of [
      'http://gateway.example.com/v1',
      'https://user:pass@gateway.example.com/v1',
      'https://127.0.0.1/v1',
      'https://169.254.169.254/v1',
      'https://100.64.0.1/v1',
      'https://egress-proxy:8080/v1',
      'https://metadata/v1',
      'https://coding-verifier/v1',
      'https://gateway.internal/v1',
    ]) {
      expect(() => validateDaytonaModelBaseUrl(badModelUrl), badModelUrl).toThrow(
        /invalid_daytona_model_base_url/,
      );
    }
  });

  it('wires Daytona Org Secrets transparently, keeps real keys & control-plane secrets out of envVars, and omits domainAllowList by default', () => {
    vi.stubEnv('NEEKO_MCP_HOST_AUTH_TOKEN', 'super-secret-host-token-9999');
    vi.stubEnv('NEEKO_MCP_CALLBACK_SECRET', 'super-secret-callback-8888');
    vi.stubEnv('NEEKO_RESEARCH_TOKEN', 'super-secret-research-7777');
    vi.stubEnv('NEEKO_SANDBOX_WORKER_TOKEN', 'super-secret-worker-6666');
    vi.stubEnv('DAYTONA_API_KEY', 'dtn_super_secret_daytona_key_5555');

    const withOrgSecret = buildDaytonaSandboxEnvAndSecrets(
      {
        apiKey: 'dtn_super_secret_daytona_key_5555',
        modelBaseUrl: 'https://gateway.example.com/neeko/v1',
        modelSecretName: 'neeko-coding-model-secret',
        modelSecretEnv: 'OPENAI_API_KEY',
        // Even if fallback key is somehow also passed, Org Secret takes precedence!
        modelApiKey: 'sk-should-not-enter-env',
      },
      {
        budgetUsd: 1.5,
        pricing: { input: 1, output: 2 },
        maxTokens: 2048,
        modelId: 'neeko-coder',
      },
    );

    expect(withOrgSecret.secrets).toEqual({ OPENAI_API_KEY: 'neeko-coding-model-secret' });
    expect(withOrgSecret.envVars.OPENAI_API_KEY).toBeUndefined();
    expect(withOrgSecret.envVars.MODEL_BASE_URL).toBe('https://gateway.example.com/neeko/v1');
    expect(withOrgSecret.envVars.MODEL_ID).toBe('neeko-coder');
    const serialized = JSON.stringify(withOrgSecret);
    expect(serialized).not.toContain('sk-should-not-enter-env');
    expect(serialized).not.toContain('super-secret-host-token');
    expect(serialized).not.toContain('super-secret-callback');
    expect(serialized).not.toContain('super-secret-research');
    expect(serialized).not.toContain('super-secret-worker');
    expect(serialized).not.toContain('dtn_super_secret_daytona_key');

    // Explicit capped sub-key fallback when Org Secret is NOT configured
    const withSubKey = buildDaytonaSandboxEnvAndSecrets(
      {
        modelBaseUrl: 'https://gateway.example.com/neeko/v1',
        modelSecretEnv: 'CODING_SUB_KEY',
        modelApiKey: 'sk-capped-sub-key-1234',
      },
      {
        budgetUsd: 0.5,
        pricing: { input: 1, output: 2 },
        maxTokens: 1024,
        modelId: 'neeko-coder',
      },
    );
    expect(withSubKey.secrets).toBeUndefined();
    expect(withSubKey.envVars.CODING_SUB_KEY).toBe('sk-capped-sub-key-1234');

    // Reject control-plane env names as secret target
    for (const forbidden of [
      'NEEKO_MCP_HOST_AUTH_TOKEN',
      'NEEKO_MCP_CALLBACK_SECRET',
      'NEEKO_RESEARCH_TOKEN',
      'NEEKO_SANDBOX_WORKER_TOKEN',
      'DAYTONA_API_KEY',
    ]) {
      expect(() =>
        buildDaytonaSandboxEnvAndSecrets(
          { modelSecretName: 'sec', modelSecretEnv: forbidden },
          { budgetUsd: 1, pricing: { input: 1, output: 2 }, maxTokens: 512, modelId: 'm' },
        ),
      ).toThrow(/invalid_daytona_secret_env/);
    }

    expect(clampDaytonaTtlMinutes(undefined)).toBe(15);
    expect(clampDaytonaTtlMinutes(0)).toBe(1);
    expect(clampDaytonaTtlMinutes(999)).toBe(60);
  });

  it('destroys Daytona sandbox BEFORE local air-gapped coding-verifier runs and delivers #sha256 patch', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-daytona-e2e-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoRoot = path.join(root, 'repo');
    const workspaceRoot = path.join(root, 'workspace');
    const stateDir = path.join(root, 'state');
    await fs.mkdir(repoRoot, { recursive: true });
    git(repoRoot, 'init', '-q');
    await fs.writeFile(path.join(repoRoot, 'README.md'), 'baseline\n', 'utf8');
    git(repoRoot, 'add', '.');
    git(repoRoot, 'commit', '-qm', 'base');
    const baseSha = git(repoRoot, 'rev-parse', 'HEAD');

    const timeline: string[] = [];
    const verifierServer = createVerifier({
      repoRoot,
      workspaceRoot,
      commands: [
        [
          process.execPath,
          '-e',
          "const fs=require('node:fs'); if(fs.readFileSync('proof.txt','utf8').trim()!=='daytona-verified') process.exit(1);",
        ],
      ],
      token: TEST_VERIFIER_TOKEN,
    });
    verifierServer.on('request', (req) => {
      if (req.url === '/verify') timeline.push('verifier.verify');
    });
    verifierServer.listen(0, '127.0.0.1');
    await once(verifierServer, 'listening');
    cleanups.push(async () => {
      verifierServer.closeAllConnections?.();
      await new Promise<void>((resolve) => verifierServer.close(() => resolve()));
    });
    const addr = verifierServer.address();
    if (!addr || typeof addr === 'string') throw new Error('verifier did not bind');
    const verifierUrl = `http://127.0.0.1:${addr.port}/verify`;

    const patchBytes = makeUnifiedPatch('proof.txt', 'daytona-verified\n');
    const createdParams: DaytonaSandboxCreateParams[] = [];
    const fakeClient: DaytonaClientAdapter = {
      async create(params) {
        timeline.push('daytona.create');
        createdParams.push(params);
        const handle: DaytonaSandboxHandle = {
          id: 'sbx_happy_001',
          async executeCommand(command) {
            if (command.includes('rev-parse')) {
              timeline.push('daytona.clone_pin_sha');
              return { exitCode: 0, stdout: `${baseSha}\n` };
            }
            if (command.includes('diff --cached')) {
              timeline.push('daytona.export_diff');
              return { exitCode: 0, stdout: `${patchBytes.length}\n` };
            }
            timeline.push('daytona.run_agent');
            return { exitCode: 0, stdout: 'Edited proof.txt inside Daytona.' };
          },
          async uploadFile() {
            // accepted
          },
          async downloadFile(remotePath) {
            if (remotePath.endsWith('result.json')) {
              return Buffer.from(
                JSON.stringify({
                  ok: true,
                  summary: 'Created proof.txt with daytona-verified',
                  usage: { inputTokens: 150, outputTokens: 50, costUsdMicros: 250 },
                }),
                'utf8',
              );
            }
            return patchBytes;
          },
        };
        return handle;
      },
      async get() {
        throw new Error('unexpected get');
      },
      async delete(sandbox, opts) {
        timeline.push(`daytona.delete:${sandbox.id}:wait=${String(opts?.wait)}`);
      },
    };

    const fakeInner: DurableSessionDriver = {
      init: vi.fn(async () => undefined),
      getActiveSessionCount: () => 0,
      startSession: vi.fn(async () => {
        throw new Error('unexpected non-coding call');
      }),
      getSession: vi.fn(async () => null),
      sendMessage: vi.fn(async () => false),
      deliverApprovalSignal: vi.fn(async () => false),
      cancelSession: vi.fn(async () => null),
      close: vi.fn(async () => undefined),
    };

    const driver = withPiCoding(fakeInner, workspaceRoot, {
      repoRoot,
      stateDir,
      baseUrl: 'http://127.0.0.1:9999/v1',
      modelId: 'neeko-coder',
      verifierUrl,
      verifierToken: TEST_VERIFIER_TOKEN,
      pricing: { input: 1, output: 2 },
      maxTokens: 1024,
      budgetUsd: 1,
      executorMode: 'daytona',
      repoUrl: VALID_REPO_URL,
      daytona: {
        client: fakeClient,
        modelBaseUrl: 'https://gateway.example.com/neeko/v1',
        modelSecretName: 'neeko-org-model-secret',
        ttlMinutes: 12,
      },
    });
    cleanups.push(() => driver.close());
    await driver.init?.();

    const jobId = 'job_1_aabbccdd';
    await driver.startSession({
      sessionId: jobId,
      role: 'coding',
      prompt: 'Create proof.txt containing daytona-verified.',
    });

    await vi.waitFor(
      async () => {
        const snap = await driver.getSession(jobId);
        expect(snap?.status).toBe('exited');
      },
      { timeout: 15_000 },
    );

    const snap = await driver.getSession(jobId);
    expect(snap?.exitCode).toBe(0);
    expect(snap?.artifactRefs).toHaveLength(2);
    expect(snap?.usage).toEqual({ inputTokens: 150, outputTokens: 50, costUsdMicros: 250 });

    // Verify Daytona Tier 1/2 safety: ephemeral=true, bounded ttlMinutes, NO domainAllowList by default
    expect(createdParams).toHaveLength(1);
    expect(createdParams[0]).toMatchObject({
      ephemeral: true,
      ttlMinutes: 12,
      secrets: { OPENAI_API_KEY: 'neeko-org-model-secret' },
    });
    expect(createdParams[0]?.domainAllowList).toBeUndefined();
    expect(createdParams[0]?.envVars?.OPENAI_API_KEY).toBeUndefined();

    // CRITICAL INVARIANT: Daytona sandbox was destroyed (wait=true) BEFORE local coding-verifier ran!
    const deleteIdx = timeline.indexOf('daytona.delete:sbx_happy_001:wait=true');
    const verifyIdx = timeline.indexOf('verifier.verify');
    expect(deleteIdx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeGreaterThan(deleteIdx);

    // Verify #sha256 delivery + verification.json metadata backwards-compat
    const patchDelivered = await readDelivery(workspaceRoot, jobId, 'changes.patch', snap!.artifactRefs);
    const evidenceDelivered = await readDelivery(
      workspaceRoot,
      jobId,
      'verification.json',
      snap!.artifactRefs,
    );
    expect(patchDelivered).not.toBeNull();
    expect(evidenceDelivered).not.toBeNull();
    const proof = JSON.parse(evidenceDelivered!.toString('utf8')) as {
      jobId: string;
      baseSha: string;
      changedFiles: string[];
      executor: string;
      routeReason: string;
      usage: { inputTokens: number; outputTokens: number; costUsdMicros: number };
    };
    expect(proof).toMatchObject({
      jobId,
      baseSha,
      changedFiles: ['proof.txt'],
      executor: 'daytona',
      routeReason: 'daytona_mode',
      usage: { inputTokens: 150, outputTokens: 50, costUsdMicros: 250 },
    });

    // Patch applies cleanly to the pristine source repo
    execFileSync('git', ['apply', '--check', '-'], { cwd: repoRoot, input: patchDelivered! });
  }, 30_000);

  it('rejects Daytona patches touching B4b protected files, sensitive files, or symlinks (and still deletes sandbox)', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-daytona-b4b-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoRoot = path.join(root, 'repo');
    const workspaceRoot = path.join(root, 'workspace');
    const stateDir = path.join(root, 'state');
    await fs.mkdir(repoRoot, { recursive: true });
    git(repoRoot, 'init', '-q');
    await fs.writeFile(path.join(repoRoot, 'README.md'), 'baseline\n', 'utf8');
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
    const addr = verifierServer.address();
    if (!addr || typeof addr === 'string') throw new Error('verifier did not bind');
    const verifierUrl = `http://127.0.0.1:${addr.port}/verify`;

    const cases = [
      {
        name: 'B4b protected file',
        jobId: 'job_10_11111111',
        patch: makeUnifiedPatch('tests/architecture/invariants.test.ts', '// tampered\n'),
        expectedError: /verification configuration|verification_failed/i,
      },
      {
        name: 'sensitive .env file',
        jobId: 'job_11_22222222',
        patch: makeUnifiedPatch('.env.local', 'SECRET=1\n'),
        expectedError: /sensitive|verification_failed/i,
      },
      {
        name: 'symlink mode 120000',
        jobId: 'job_12_33333333',
        patch: makeUnifiedPatch('evil-link', '/etc/passwd', '120000'),
        expectedError: /symlink/i,
      },
    ];

    for (const tc of cases) {
      const deleted: string[] = [];
      const fakeClient: DaytonaClientAdapter = {
        async create() {
          return {
            id: `sbx_${tc.jobId}`,
            async executeCommand(command) {
              if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${baseSha}\n` };
              if (command.includes('diff --cached')) {
                return { exitCode: 0, stdout: `${tc.patch.length}\n` };
              }
              return { exitCode: 0, stdout: 'done' };
            },
            async uploadFile() {},
            async downloadFile(remotePath) {
              if (remotePath.endsWith('result.json')) {
                return Buffer.from(
                  JSON.stringify({ ok: true, summary: 'done', usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 20 } }),
                );
              }
              return tc.patch;
            },
          };
        },
        async get() {
          throw new Error('unexpected get');
        },
        async delete(sbx) {
          deleted.push(sbx.id);
        },
      };

      const fakeInner: DurableSessionDriver = {
        init: vi.fn(async () => undefined),
        getActiveSessionCount: () => 0,
        startSession: vi.fn(async () => {
          throw new Error('unexpected');
        }),
        getSession: vi.fn(async () => null),
        sendMessage: vi.fn(async () => false),
        deliverApprovalSignal: vi.fn(async () => false),
        cancelSession: vi.fn(async () => null),
        close: vi.fn(async () => undefined),
      };

      const driver = withPiCoding(fakeInner, workspaceRoot, {
        repoRoot,
        stateDir: path.join(stateDir, tc.jobId),
        baseUrl: 'http://127.0.0.1:9999/v1',
        modelId: 'neeko-coder',
        verifierUrl,
      verifierToken: TEST_VERIFIER_TOKEN,
        pricing: { input: 1, output: 2 },
        maxTokens: 1024,
        budgetUsd: 1,
        executorMode: 'daytona',
        repoUrl: VALID_REPO_URL,
        daytona: {
          client: fakeClient,
          modelBaseUrl: 'https://gateway.example.com/v1',
        },
      });
      await driver.init?.();
      try {
        await driver.startSession({ sessionId: tc.jobId, role: 'coding', prompt: tc.name });
        await vi.waitFor(
          async () => {
            const snap = await driver.getSession(tc.jobId);
            expect(snap?.status).toBe('failed');
          },
          { timeout: 15_000 },
        );
        const snap = await driver.getSession(tc.jobId);
        expect(snap?.error, tc.name).toMatch(tc.expectedError);
        expect(snap?.artifactRefs, tc.name).toEqual([]);
        expect(deleted, tc.name).toEqual([`sbx_${tc.jobId}`]);
      } finally {
        await driver.close();
      }
    }
  }, 45_000);

  it('deletes orphan sandbox from DaytonaTimeoutError.sandboxId and classifies as cloud_executor_timeout', async () => {
    const deletedIds: string[] = [];
    const fakeClient: DaytonaClientAdapter = {
      async create() {
        const err = new Error('Sandbox start timed out after 90s') as Error & { sandboxId?: string };
        err.name = 'DaytonaTimeoutError';
        err.sandboxId = 'sbx_orphan_timeout_42';
        throw err;
      },
      async get(id) {
        return {
          id,
          executeCommand: vi.fn(),
          uploadFile: vi.fn(),
          downloadFile: vi.fn(),
        };
      },
      async delete(sbx) {
        deletedIds.push(sbx.id);
      },
    };

    const executor = new DaytonaCodingExecutor({
      client: fakeClient,
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
    });

    await expect(
      executor.execute({
        jobId: 'job_20_aaaabbbb',
        workspaceDir: '/tmp/unused',
        baseSha: VALID_SHA,
        prompt: 'fix bug',
        budgetUsd: 1,
        timeoutMs: 30_000,
        signal: new AbortController().signal,
        onReady: () => undefined,
        onProgress: () => undefined,
        onUsage: () => undefined,
        onSource: () => undefined,
        onFatal: () => undefined,
      }),
    ).rejects.toThrow(/^cloud_executor_timeout:/);

    expect(deletedIds).toEqual(['sbx_orphan_timeout_42']);
  });

  it('classifies HTTP 429 / DaytonaRateLimitError / quota exhaustion as cloud_quota_exhausted and redacts secrets', async () => {
    const deletedIds: string[] = [];
    const secretApiKey = 'dtn_live_secret_token_do_not_leak';
    const fakeClient: DaytonaClientAdapter = {
      async create() {
        const err = new Error(
          `HTTP 429 rate limit exceeded for key ${secretApiKey}`,
        ) as Error & { statusCode?: number };
        err.name = 'DaytonaRateLimitError';
        err.statusCode = 429;
        throw err;
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedIds.push(sbx.id);
      },
    };

    const executor = new DaytonaCodingExecutor({
      client: fakeClient,
      apiKey: secretApiKey,
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
    });

    const err = await executor
      .execute({
        jobId: 'job_21_aaaabbbb',
        workspaceDir: '/tmp/unused',
        baseSha: VALID_SHA,
        prompt: 'fix bug',
        budgetUsd: 1,
        timeoutMs: 30_000,
        signal: new AbortController().signal,
        onReady: () => undefined,
        onProgress: () => undefined,
        onUsage: () => undefined,
        onSource: () => undefined,
        onFatal: () => undefined,
      })
      .catch((e: Error) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^cloud_quota_exhausted:/);
    expect((err as Error).message).not.toContain(secretApiKey);
    expect(deletedIds).toEqual([]);
  });

  it('rejects oversized (> 2 MiB) and empty diffs BEFORE download and deletes sandbox in finally', async () => {
    for (const mode of ['oversized', 'empty'] as const) {
      const deletedIds: string[] = [];
      let patchDownloaded = false;
      const fakeClient: DaytonaClientAdapter = {
        async create() {
          return {
            id: `sbx_${mode}`,
            async executeCommand(command) {
              if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${VALID_SHA}\n` };
              if (command.includes('diff --cached')) {
                const reportedSize = mode === 'oversized' ? MAX_CODING_PATCH_BYTES + 1 : 0;
                return { exitCode: 0, stdout: `${reportedSize}\n` };
              }
              return { exitCode: 0, stdout: 'agent ok' };
            },
            async uploadFile() {},
            async downloadFile(remotePath) {
              if (remotePath.endsWith('result.json')) {
                return Buffer.from(JSON.stringify({ ok: true, summary: 'done', usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 20 } }));
              }
              patchDownloaded = true;
              return Buffer.alloc(0);
            },
          };
        },
        async get() {
          throw new Error('unexpected');
        },
        async delete(sbx) {
          deletedIds.push(sbx.id);
        },
      };

      const executor = new DaytonaCodingExecutor({
        client: fakeClient,
        repoUrl: VALID_REPO_URL,
        modelBaseUrl: 'https://gateway.example.com/v1',
      });

      await expect(
        executor.execute({
          jobId: `job_22_${mode === 'oversized' ? 'aaaaaaaa' : 'bbbbbbbb'}`,
          workspaceDir: '/tmp/unused',
          baseSha: VALID_SHA,
          prompt: 'edit',
          budgetUsd: 1,
          timeoutMs: 30_000,
          signal: new AbortController().signal,
          onReady: () => undefined,
          onProgress: () => undefined,
          onUsage: () => undefined,
          onSource: () => undefined,
          onFatal: () => undefined,
        }),
      ).rejects.toThrow(mode === 'oversized' ? /coding_patch_too_large/ : /empty_coding_patch/);

      expect(patchDownloaded).toBe(false);
      expect(deletedIds).toEqual([`sbx_${mode}`]);
    }
  });

  it('destroys sandbox on mid-execution abort and cleans up late-resolving sandbox if aborted during create()', async () => {
    // 1. Mid-execution abort
    const deletedMidExec: string[] = [];
    const controller1 = new AbortController();
    const fakeClient1: DaytonaClientAdapter = {
      async create() {
        return {
          id: 'sbx_mid_exec_abort',
          async executeCommand(command) {
            if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${VALID_SHA}\n` };
            controller1.abort('cancelled_by_owner');
            return new Promise(() => undefined); // never resolves
          },
          async uploadFile() {},
          async downloadFile() {
            return Buffer.alloc(0);
          },
        };
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedMidExec.push(sbx.id);
      },
    };

    const exec1 = new DaytonaCodingExecutor({
      client: fakeClient1,
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
    });

    await expect(
      exec1.execute({
        jobId: 'job_23_aaaabbbb',
        workspaceDir: '/tmp/unused',
        baseSha: VALID_SHA,
        prompt: 'slow task',
        budgetUsd: 1,
        timeoutMs: 30_000,
        signal: controller1.signal,
        onReady: () => undefined,
        onProgress: () => undefined,
        onUsage: () => undefined,
        onSource: () => undefined,
        onFatal: () => undefined,
      }),
    ).rejects.toThrow(/cancelled_by_owner/);
    expect(deletedMidExec).toEqual(['sbx_mid_exec_abort']);

    // 2. Abort while create() is in flight -> late-arriving sandbox MUST still be deleted
    const deletedLate: string[] = [];
    const controller2 = new AbortController();
    let resolveCreate!: (h: DaytonaSandboxHandle) => void;
    const fakeClient2: DaytonaClientAdapter = {
      async create() {
        return new Promise<DaytonaSandboxHandle>((resolve) => {
          resolveCreate = resolve;
        });
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedLate.push(sbx.id);
      },
    };
    const exec2 = new DaytonaCodingExecutor({
      client: fakeClient2,
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
    });
    const pending = exec2.execute({
      jobId: 'job_24_aaaabbbb',
      workspaceDir: '/tmp/unused',
      baseSha: VALID_SHA,
      prompt: 'abort during create',
      budgetUsd: 1,
      timeoutMs: 30_000,
      signal: controller2.signal,
      onReady: () => undefined,
      onProgress: () => undefined,
      onUsage: () => undefined,
      onSource: () => undefined,
      onFatal: () => undefined,
    });
    await vi.waitFor(() => expect(resolveCreate).toBeDefined());
    controller2.abort('cancelled_by_owner');
    await expect(pending).rejects.toThrow(/cancelled_by_owner/);

    // Now the in-flight create resolves late — must immediately trigger delete!
    resolveCreate({
      id: 'sbx_late_create_orphan',
      executeCommand: vi.fn(),
      uploadFile: vi.fn(),
      downloadFile: vi.fn(),
    });
    await vi.waitFor(() => expect(deletedLate).toEqual(['sbx_late_create_orphan']));
  });

  it('passes domainAllowList ONLY when explicitly opted in for Tier 3+ and rejects baseSha mismatch', async () => {
    const seenParams: DaytonaSandboxCreateParams[] = [];
    const deletedIds: string[] = [];
    const fakeClient: DaytonaClientAdapter = {
      async create(params) {
        seenParams.push(params);
        return {
          id: 'sbx_tier3',
          async executeCommand(command) {
            if (command.includes('rev-parse')) {
              return { exitCode: 0, stdout: `${'b'.repeat(40)}\n` };
            }
            return { exitCode: 0, stdout: '' };
          },
          async uploadFile() {},
          async downloadFile() {
            return Buffer.alloc(0);
          },
        };
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedIds.push(sbx.id);
      },
    };

    const executor = new DaytonaCodingExecutor({
      client: fakeClient,
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
      domainAllowList: 'github.com,gateway.example.com',
    });

    await expect(
      executor.execute({
        jobId: 'job_25_aaaabbbb',
        workspaceDir: '/tmp/unused',
        baseSha: VALID_SHA,
        prompt: 'edit',
        budgetUsd: 1,
        timeoutMs: 30_000,
        signal: new AbortController().signal,
        onReady: () => undefined,
        onProgress: () => undefined,
        onUsage: () => undefined,
        onSource: () => undefined,
        onFatal: () => undefined,
      }),
    ).rejects.toThrow(/baseSha verification mismatch/);

    expect(seenParams[0]?.domainAllowList).toBe('github.com,gateway.example.com');
    expect(deletedIds).toEqual(['sbx_tier3']);
  });

  it('executes built-in CLOUD_CODING_AGENT_SCRIPT cleanly with workspace jail, usage accounting, and fail-closed budget/429', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-cloud-agent-script-'));
    cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const repoDir = path.join(root, 'repo');
    await fs.mkdir(repoDir, { recursive: true });
    await fs.writeFile(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
    const promptPath = path.join(root, 'prompt.txt');
    const resultPath = path.join(root, 'result.json');
    const scriptPath = path.join(root, 'agent.mjs');
    await fs.writeFile(promptPath, 'Update README.md and write proof.txt', 'utf8');
    await fs.writeFile(scriptPath, CLOUD_CODING_AGENT_SCRIPT, 'utf8');

    let mode: 'ok' | 'quota429' | 'overspend' | 'redirect' = 'ok';
    let turn = 0;
    const toolResultsSeen: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content?: string }>;
      };
      for (const m of payload.messages ?? []) {
        if (m.role === 'tool' && typeof m.content === 'string') {
          toolResultsSeen.push(m.content);
        }
      }
      if (mode === 'redirect') {
        res.writeHead(302, { location: 'http://127.0.0.1/elsewhere' }).end();
        return;
      }
      if (mode === 'quota429') {
        res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":"rate_limited"}');
        return;
      }
      if (mode === 'overspend') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'expensive' } }],
            usage: { prompt_tokens: 1_000_000, completion_tokens: 500_000, total_tokens: 1_500_000 },
          }),
        );
        return;
      }
      turn += 1;
      if (turn === 1) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    { id: 'c1', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: '../escape.txt', content: 'nope' }) } },
                    { id: 'c2', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: '.git/config', content: 'nope' }) } },
                    { id: 'c3', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'proof.txt', content: 'cloud-agent-ok\n' }) } },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Created proof.txt safely.' } }],
          usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    cleanups.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('mock model did not bind');

    const baseEnv = {
      ...process.env,
      NEEKO_CLOUD_REPO_DIR: repoDir,
      NEEKO_CLOUD_PROMPT_PATH: promptPath,
      NEEKO_CLOUD_RESULT_PATH: resultPath,
      MODEL_BASE_URL: `http://127.0.0.1:${addr.port}/v1`,
      MODEL_ID: 'fake-cloud-model',
      MODEL_API_KEY_ENV: 'OPENAI_API_KEY',
      OPENAI_API_KEY: 'opaque-placeholder-token',
      MODEL_MAX_TOKENS: '512',
      MODEL_BUDGET_USD: '1',
      MODEL_INPUT_PRICE: '1',
      MODEL_OUTPUT_PRICE: '2',
    };

    await execFileAsync(process.execPath, [scriptPath], { env: baseEnv, encoding: 'utf8', timeout: 10_000 });
    expect((await fs.readFile(path.join(repoDir, 'proof.txt'), 'utf8')).trim()).toBe('cloud-agent-ok');
    expect(toolResultsSeen.some((t) => t.includes('escapes repository root'))).toBe(true);
    expect(toolResultsSeen.some((t) => t.includes('access to .git is forbidden'))).toBe(true);
    const okResult = JSON.parse(await fs.readFile(resultPath, 'utf8')) as {
      ok: boolean;
      summary: string;
      usage: { inputTokens: number; outputTokens: number; costUsdMicros: number };
    };
    expect(okResult).toEqual({
      ok: true,
      summary: 'Created proof.txt safely.',
      usage: { inputTokens: 90, outputTokens: 35, costUsdMicros: 160 },
    });

    // HTTP 429 -> writes cloud_quota_exhausted and exits non-zero
    mode = 'quota429';
    await expect(
      execFileAsync(process.execPath, [scriptPath], { env: baseEnv, encoding: 'utf8', timeout: 10_000 }),
    ).rejects.toThrow();
    const res429 = JSON.parse(await fs.readFile(resultPath, 'utf8')) as { ok: boolean; error: string; statusCode: number };
    expect(res429).toMatchObject({ ok: false, statusCode: 429 });
    expect(res429.error).toContain('cloud_quota_exhausted');

    // Overspend -> writes budget_exceeded and exits non-zero
    mode = 'overspend';
    await expect(
      execFileAsync(process.execPath, [scriptPath], { env: baseEnv, encoding: 'utf8', timeout: 10_000 }),
    ).rejects.toThrow();
    const resOver = JSON.parse(await fs.readFile(resultPath, 'utf8')) as { ok: boolean; error: string };
    expect(resOver).toMatchObject({ ok: false, error: 'budget_exceeded' });

    // HTTP 302 redirect -> rejected by fetch(..., { redirect: 'error' })
    mode = 'redirect';
    await expect(
      execFileAsync(process.execPath, [scriptPath], { env: baseEnv, encoding: 'utf8', timeout: 10_000 }),
    ).rejects.toThrow();
    const resRedirect = JSON.parse(await fs.readFile(resultPath, 'utf8')) as { ok: boolean; error: string };
    expect(resRedirect.ok).toBe(false);
    expect(resRedirect.error).toContain('cloud_executor_failed');
  }, 20_000);

  it('fails closed with meter_missing_usage when built-in cloud agent omits/corrupts result.json or reports zero usage (and deletes sandbox)', async () => {
    for (const mode of ['missing', 'corrupt', 'zero_usage'] as const) {
      const deletedIds: string[] = [];
      const patchBytes = makeUnifiedPatch('proof.txt', 'ok\n');
      const fakeClient: DaytonaClientAdapter = {
        async create() {
          return {
            id: `sbx_usage_${mode}`,
            async executeCommand(command) {
              if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${VALID_SHA}\n` };
              if (command.includes('diff --cached')) {
                return { exitCode: 0, stdout: `${patchBytes.length}\n` };
              }
              return { exitCode: 0, stdout: 'pretended ok' };
            },
            async uploadFile() {},
            async downloadFile(remotePath) {
              if (remotePath.endsWith('result.json')) {
                if (mode === 'missing') throw new Error('ENOENT');
                if (mode === 'corrupt') return Buffer.from('{not valid json', 'utf8');
                return Buffer.from(
                  JSON.stringify({ ok: true, summary: 'zero', usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 } }),
                );
              }
              return patchBytes;
            },
          };
        },
        async get() {
          throw new Error('unexpected');
        },
        async delete(sbx) {
          deletedIds.push(sbx.id);
        },
      };

      const executor = new DaytonaCodingExecutor({
        client: fakeClient,
        repoUrl: VALID_REPO_URL,
        modelBaseUrl: 'https://gateway.example.com/v1',
      });

      await expect(
        executor.execute({
          jobId: 'job_26_aaaabbbb',
          workspaceDir: '/tmp/unused',
          baseSha: VALID_SHA,
          prompt: 'edit',
          budgetUsd: 1,
          timeoutMs: 30_000,
          signal: new AbortController().signal,
          onReady: () => undefined,
          onProgress: () => undefined,
          onUsage: () => undefined,
          onSource: () => undefined,
          onFatal: () => undefined,
        }),
        mode,
      ).rejects.toThrow(/cloud_executor_failed: meter_missing_usage/);
      expect(deletedIds, mode).toEqual([`sbx_usage_${mode}`]);
    }
  });

  it('falls back to getFileSize on non-numeric wc -c output and recovers from transient createClient init failure', async () => {
    const deletedIds: string[] = [];
    let getFileSizeCalls = 0;
    let patchDownloaded = false;
    let initAttempts = 0;

    const fakeClient: DaytonaClientAdapter = {
      async create() {
        return {
          id: 'sbx_non_numeric_wc',
          async executeCommand(command) {
            if (command.includes('rev-parse')) return { exitCode: 0, stdout: `${VALID_SHA}\n` };
            if (command.includes('diff --cached')) {
              return { exitCode: 0, stdout: '123abc\n' };
            }
            return { exitCode: 0, stdout: 'ok' };
          },
          async uploadFile() {},
          async getFileSize() {
            getFileSizeCalls += 1;
            return MAX_CODING_PATCH_BYTES + 10;
          },
          async downloadFile(remotePath) {
            if (remotePath.endsWith('result.json')) {
              return Buffer.from(
                JSON.stringify({ ok: true, summary: 'done', usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 20 } }),
              );
            }
            patchDownloaded = true;
            return Buffer.alloc(0);
          },
        };
      },
      async get() {
        throw new Error('unexpected');
      },
      async delete(sbx) {
        deletedIds.push(sbx.id);
      },
    };

    const executor = new DaytonaCodingExecutor({
      apiKey: 'dtn_transient_init_test_key',
      createClient: async () => {
        initAttempts += 1;
        if (initAttempts === 1) {
          throw new Error('transient SDK init error');
        }
        return fakeClient;
      },
      repoUrl: VALID_REPO_URL,
      modelBaseUrl: 'https://gateway.example.com/v1',
    });

    const req = {
      jobId: 'job_27_aaaabbbb',
      workspaceDir: '/tmp/unused',
      baseSha: VALID_SHA,
      prompt: 'edit',
      budgetUsd: 1,
      timeoutMs: 30_000,
      signal: new AbortController().signal,
      onReady: () => undefined,
      onProgress: () => undefined,
      onUsage: () => undefined,
      onSource: () => undefined,
      onFatal: () => undefined,
    };

    // Attempt 1 fails during client init and MUST NOT poison clientPromise
    await expect(executor.execute(req)).rejects.toThrow(/cloud_executor_failed: transient SDK init error/);
    // Attempt 2 recovers, runs create(), parses non-numeric wc -c via getFileSize(), rejects oversized BEFORE download, and deletes sandbox
    await expect(executor.execute(req)).rejects.toThrow(/coding_patch_too_large/);
    expect(initAttempts).toBe(2);
    expect(getFileSizeCalls).toBe(1);
    expect(patchDownloaded).toBe(false);
    expect(deletedIds).toEqual(['sbx_non_numeric_wc']);
  });
});
