import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import { createModels, createProvider, type Models } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  createFixedClock,
  type ExecutionGitReceipt,
  type ExecutionVerificationCommandId,
  type ExecutionVerificationReceipt,
  type RemoteTaskEvent,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallbackClient } from '../callback-client.js';
import type {
  CodingRunnerAdapter,
  CodingRunnerContext,
  CodingRunnerResult,
  DurableSessionInspection,
} from '../coding-runner.js';
import { PiDurableSessionDriver } from '../durable-driver.js';
import { JobManager } from '../job-manager.js';
import {
  VERIFICATION_COMMAND_WHITELIST,
  runExecutionVerification,
  type VerificationCommandExecResult,
} from '../verification-runner.js';

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REAL_REPO_ROOT = path.resolve(THIS_DIR, '../../../..');

async function initTempRepo(repoDir: string): Promise<string> {
  await fsp.mkdir(repoDir, { recursive: true });
  await execFileAsync('git', ['init'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.email', 'test@neeko.local'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'Neeko Test'], { cwd: repoDir });
  await fsp.mkdir(path.join(repoDir, 'docs'), { recursive: true });
  await fsp.writeFile(path.join(repoDir, 'docs', 'README.md'), 'initial\n', 'utf8');
  await execFileAsync('git', ['add', '.'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'initial commit'], { cwd: repoDir });
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoDir });
  return stdout.trim();
}

function createScriptedWorktreeModels(onCall?: (cwd: string) => Promise<void> | void): Models {
  const testModel: Model<'openai-completions'> = {
    id: 'neeko-b4b-sim',
    name: 'Neeko B4b Sim',
    api: 'openai-completions',
    provider: 'neeko-b4b-sim',
    baseUrl: 'http://127.0.0.1:0/sim',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_768,
    maxTokens: 1_024,
  };

  const simStream = (
    model: Model<Api>,
    context: { messages: ReadonlyArray<{ content?: unknown }> },
  ) => {
    const stream = createAssistantMessageEventStream();
    void (async () => {
      const promptText = context.messages
        .map((m) => (typeof m.content === 'string' ? m.content : ''))
        .join('\n');
      const cwdMatch = /CWD=(.+)/.exec(promptText);
      if (onCall && cwdMatch?.[1]) {
        await onCall(cwdMatch[1].trim());
      }
      const msg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'b4b-sim-done' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: Date.now(),
      };
      stream.push({ type: 'start', partial: { ...msg, content: [] } });
      stream.push({ type: 'done', reason: 'stop', message: msg });
      stream.end(msg);
    })();
    return stream;
  };

  const models = createModels();
  models.setProvider(
    createProvider({
      id: 'neeko-b4b-sim',
      name: 'Neeko B4b Sim Provider',
      auth: {
        apiKey: {
          name: 'B4b Sim Auth',
          resolve: async () => ({ auth: { apiKey: 'test-key' } }),
        },
      },
      models: [testModel],
      api: {
        'openai-completions': {
          stream: simStream,
          streamSimple: simStream,
        },
      },
    }),
  );
  return models;
}

async function waitUntilAsync(fn: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitUntilAsync timed out');
}

describe('P0-B4b execution-domain deterministic verification runner & propagation', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-b4b-verify-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }, 30_000);

  it('defines strictly whitelisted commands with ci_hygiene running check-hygiene.mjs only', () => {
    expect(Object.keys(VERIFICATION_COMMAND_WHITELIST).sort()).toEqual([
      'ci_hygiene',
      'eval_unit',
      'lint_arch',
      'typecheck',
      'verify_closure',
    ]);
    expect(VERIFICATION_COMMAND_WHITELIST.ci_hygiene.args).toEqual([
      'scripts/ci/check-hygiene.mjs',
    ]);
    expect(VERIFICATION_COMMAND_WHITELIST.ci_hygiene.display).not.toContain('check-hygiene.test.mjs');
    expect(VERIFICATION_COMMAND_WHITELIST.ci_hygiene.requiresNodeModules).toBe(false);
    expect(VERIFICATION_COMMAND_WHITELIST.typecheck.requiresNodeModules).toBe(true);
  });

  it('executes real subprocesses, truncates outputTail, enforces timeouts, and detects post-verify mutations', async () => {
    const repoDir = path.join(tmpDir, 'repo-real');
    await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-real');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_real', 'HEAD'],
      { cwd: repoDir },
    );

    // Commit a benign scripts/ci/check-hygiene.mjs that prints > 6 KiB and exits 0
    const ciDir = path.join(worktreeDir, 'scripts', 'ci');
    await fsp.mkdir(ciDir, { recursive: true });
    await fsp.writeFile(
      path.join(ciDir, 'check-hygiene.mjs'),
      "console.log('X'.repeat(6000) + 'TAIL_MARKER');\n",
      'utf8',
    );
    await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'add mock hygiene script'], { cwd: worktreeDir });
    const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const headCommit = headOut.trim();

    // 1. Happy path L1 real subprocess execution with log file + tail truncation
    const logDir = path.join(tmpDir, 'verify-logs');
    const okReceipt = await runExecutionVerification({
      jobId: 'job_real',
      requestId: 'self_dev:evo_real',
      workspaceDir: worktreeDir,
      branchName: 'neeko-evo/job_real',
      headCommit,
      profile: 'L1',
      logDir,
    });
    expect(okReceipt.passed).toBe(true);
    expect(okReceipt.passedCount).toBe(1);
    expect(okReceipt.totalCount).toBe(1);
    expect(okReceipt.postVerifyHeadCommit).toBe(headCommit);
    expect(okReceipt.postVerifyWorktreeClean).toBe(true);
    expect(okReceipt.commands[0]?.id).toBe('ci_hygiene');
    expect(okReceipt.commands[0]?.exitCode).toBe(0);
    expect(okReceipt.commands[0]?.timedOut).toBe(false);
    expect(okReceipt.commands[0]?.outputTail.length).toBeLessThanOrEqual(4_096);
    expect(okReceipt.commands[0]?.outputTail).toContain('TAIL_MARKER');
    expect(okReceipt.commands[0]?.logRef).toContain('job_real');

    // 2. Timeout enforcement kills hung verification script fail-closed
    await fsp.writeFile(
      path.join(ciDir, 'check-hygiene.mjs'),
      'setTimeout(() => {}, 30000);\n',
      'utf8',
    );
    await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'make script hang'], { cwd: worktreeDir });
    const { stdout: hangHead } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });

    const timeoutReceipt = await runExecutionVerification({
      jobId: 'job_real',
      requestId: 'self_dev:evo_real',
      workspaceDir: worktreeDir,
      branchName: 'neeko-evo/job_real',
      headCommit: hangHead.trim(),
      profile: 'L1',
      commandTimeoutOverrideMs: 250,
    });
    expect(timeoutReceipt.passed).toBe(false);
    expect(timeoutReceipt.commands[0]?.timedOut).toBe(true);
    expect(timeoutReceipt.commands[0]?.passed).toBe(false);

    // 3. Post-verify worktree mutation is caught even if script exits 0
    await fsp.writeFile(
      path.join(ciDir, 'check-hygiene.mjs'),
      "import fs from 'node:fs';\nfs.writeFileSync('dirty-after-verify.tmp', 'mutated');\n",
      'utf8',
    );
    await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'make script dirty worktree'], { cwd: worktreeDir });
    const { stdout: mutateHead } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });

    const mutatedReceipt = await runExecutionVerification({
      jobId: 'job_real',
      requestId: 'self_dev:evo_real',
      workspaceDir: worktreeDir,
      branchName: 'neeko-evo/job_real',
      headCommit: mutateHead.trim(),
      profile: 'L1',
    });
    expect(mutatedReceipt.commands[0]?.exitCode).toBe(0);
    expect(mutatedReceipt.postVerifyWorktreeClean).toBe(false);
    expect(mutatedReceipt.passed).toBe(false);
  }, 30_000);

  it('reuses repoRoot/node_modules offline when worktree lacks node_modules, cleans temp link, and fails closed when unavailable', async () => {
    const repoDir = path.join(tmpDir, 'repo-deps');
    await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-deps');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_deps', 'HEAD'],
      { cwd: repoDir },
    );
    const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const headCommit = headOut.trim();

    // Case A: repoRoot/node_modules missing -> L2 commands requiring node_modules fail closed
    const executedWhenMissing: ExecutionVerificationCommandId[] = [];
    const missingDepsReceipt = await runExecutionVerification({
      jobId: 'job_deps',
      requestId: 'self_dev:evo_deps',
      workspaceDir: worktreeDir,
      repoRoot: repoDir,
      branchName: 'neeko-evo/job_deps',
      headCommit,
      profile: 'L2',
      commandExecutor: async (cmd): Promise<VerificationCommandExecResult> => {
        executedWhenMissing.push(cmd.id);
        return { exitCode: 0, timedOut: false, outputTail: 'ok' };
      },
    });
    expect(missingDepsReceipt.passed).toBe(false);
    // ci_hygiene does not require node_modules, but typecheck/lint_arch/eval_unit fail closed
    expect(executedWhenMissing).toEqual(['ci_hygiene']);
    const tcFail = missingDepsReceipt.commands.find((c) => c.id === 'typecheck');
    expect(tcFail?.passed).toBe(false);
    expect(tcFail?.outputTail).toContain('missing_offline_node_modules');

    // Case B: repoRoot/node_modules exists -> linked into worktree for verification, then unlinked cleanly
    const repoNodeModules = path.join(repoDir, 'node_modules');
    await fsp.mkdir(repoNodeModules, { recursive: true });
    await fsp.writeFile(path.join(repoNodeModules, 'sentinel.txt'), 'ok', 'utf8');

    let sawNodeModulesInsideWorktree = false;
    const okDepsReceipt = await runExecutionVerification({
      jobId: 'job_deps',
      requestId: 'self_dev:evo_deps',
      workspaceDir: worktreeDir,
      repoRoot: repoDir,
      branchName: 'neeko-evo/job_deps',
      headCommit,
      profile: 'L2',
      commandExecutor: async (cmd): Promise<VerificationCommandExecResult> => {
        if (cmd.id === 'typecheck') {
          sawNodeModulesInsideWorktree = fs.existsSync(
            path.join(worktreeDir, 'node_modules', 'sentinel.txt'),
          );
        }
        return { exitCode: 0, timedOut: false, outputTail: `${cmd.id} ok` };
      },
    });
    expect(sawNodeModulesInsideWorktree).toBe(true);
    expect(okDepsReceipt.passed).toBe(true);
    expect(okDepsReceipt.passedCount).toBe(4);
    expect(okDepsReceipt.totalCount).toBe(4);
    expect(okDepsReceipt.postVerifyWorktreeClean).toBe(true);
    // Temporary node_modules link removed after verification so worktree stays clean
    expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
  });

  it('keeps PiDurableSessionDriver status exited and preserves worktree on failing verification receipt, persisting across reopen', async () => {
    const repoDir = path.join(tmpDir, 'repo-driver-b4b');
    await initTempRepo(repoDir);
    const wsRoot = path.join(tmpDir, 'ws-driver-b4b');
    const dbPath = path.join(tmpDir, 'driver-state', 'sessions.sqlite');
    const sessionId = 'job_driver_b4b';
    const expectedWorktreeDir = path.join(wsRoot, `wt-${sessionId}`);

    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      repoRoot: repoDir,
      models: createScriptedWorktreeModels(async (cwd) => {
        await fsp.writeFile(path.join(cwd, 'docs', 'b4b-doc.md'), 'updated doc\n', 'utf8');
        await execFileAsync('git', ['add', 'docs/b4b-doc.md'], { cwd });
        await execFileAsync('git', ['commit', '-m', 'b4b driver doc change'], { cwd });
      }),
      defaultModel: { provider: 'neeko-b4b-sim', modelId: 'neeko-b4b-sim' },
      enableCodingTools: false,
      verificationRunner: async (input) => ({
        jobId: input.jobId,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        workspaceDir: input.workspaceDir,
        branchName: input.branchName,
        headCommit: input.headCommit,
        profile: input.profile,
        commands: [
          {
            id: 'ci_hygiene',
            command: 'node scripts/ci/check-hygiene.mjs',
            passed: false,
            exitCode: 1,
            timedOut: false,
            startedAt: '2026-12-19T00:00:00.000Z',
            endedAt: '2026-12-19T00:00:01.000Z',
            durationMs: 1_000,
            outputTail: 'simulated hygiene failure',
          },
        ],
        passedCount: 0,
        totalCount: 1,
        passed: false,
        postVerifyHeadCommit: input.headCommit,
        postVerifyWorktreeClean: true,
        collectedAt: '2026-12-19T00:00:01.000Z',
      }),
    });

    try {
      await driver.startSession({
        sessionId,
        requestId: 'self_dev:evo_driver_b4b',
        prompt: `CWD=${expectedWorktreeDir}`,
        role: 'self_dev',
        workspaceMode: 'git_worktree',
        verificationProfile: 'L1',
      });

      await waitUntilAsync(async () => {
        const snap = await driver.getSession(sessionId);
        return snap?.status === 'exited';
      }, 15_000);

      const exited = await driver.getSession(sessionId);
      // Design Point 3: failed verification still exits cleanly and preserves worktree
      expect(exited?.status).toBe('exited');
      expect(fs.existsSync(expectedWorktreeDir)).toBe(true);
      expect(exited?.gitReceipt?.worktreeClean).toBe(true);
      expect(exited?.verificationReceipt?.passed).toBe(false);
      expect(exited?.verificationReceipt?.headCommit).toBe(exited?.gitReceipt?.headCommit);
      expect(exited?.verificationReceipt?.commands[0]?.outputTail).toContain(
        'simulated hygiene failure',
      );
    } finally {
      await driver.close();
    }

    // Reopen from SQLite and verify verificationReceipt survives restart
    const reopened = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      repoRoot: repoDir,
      models: createScriptedWorktreeModels(),
      defaultModel: { provider: 'neeko-b4b-sim', modelId: 'neeko-b4b-sim' },
      enableCodingTools: false,
    });
    try {
      const hydrated = await reopened.getSession(sessionId);
      expect(hydrated?.verificationReceipt?.passed).toBe(false);
      expect(hydrated?.verificationReceipt?.profile).toBe('L1');
    } finally {
      await reopened.close();
    }
  }, 60_000);

  it('propagates bound verificationReceipt in JobManager and drops commit-mismatched receipts fail-closed', async () => {
    const clock = createFixedClock('2026-12-19T00:00:00.000Z');
    const events: RemoteTaskEvent[] = [];
    const callbackClient = {
      async send(_url: string, event: RemoteTaskEvent) {
        events.push(event);
        return { delivered: true, attempts: 1, statusCode: 202 };
      },
    } as unknown as CallbackClient;

    let forgedVerifyHead: string | null = null;
    const runner: CodingRunnerAdapter = {
      runnerId: 'b4b-test-runner',
      async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
        const headCommit = '2'.repeat(40);
        const gitReceipt: ExecutionGitReceipt = {
          jobId: ctx.jobId,
          workspaceDir: `/workspace/wt-${ctx.jobId}`,
          branchName: `neeko-evo/${ctx.jobId}`,
          baseCommit: '1'.repeat(40),
          headCommit,
          worktreeClean: true,
          dirtyPaths: [],
          changedPaths: ['docs/README.md'],
          symlinkPaths: [],
          collectedAt: '2026-12-19T00:00:00.000Z',
        };
        const verificationReceipt: ExecutionVerificationReceipt = {
          jobId: ctx.jobId,
          workspaceDir: `/workspace/wt-${ctx.jobId}`,
          branchName: `neeko-evo/${ctx.jobId}`,
          headCommit: forgedVerifyHead ?? headCommit,
          profile: 'L1',
          commands: [
            {
              id: 'ci_hygiene',
              command: 'node scripts/ci/check-hygiene.mjs',
              passed: true,
              exitCode: 0,
              timedOut: false,
              startedAt: '2026-12-19T00:00:00.000Z',
              endedAt: '2026-12-19T00:00:01.000Z',
              durationMs: 1_000,
              outputTail: 'hygiene ok',
            },
          ],
          passedCount: 1,
          totalCount: 1,
          passed: true,
          postVerifyHeadCommit: forgedVerifyHead ?? headCommit,
          postVerifyWorktreeClean: true,
          collectedAt: '2026-12-19T00:00:01.000Z',
        };
        return {
          summary: 'done with verify receipt',
          artifactRefs: [],
          gitReceipt,
          verificationReceipt,
        };
      },
      async inspectDurableSession(jobId: string): Promise<DurableSessionInspection | null> {
        return {
          status: 'exited',
          summary: 'done with verify receipt',
          tail: '',
          exitCode: 0,
          artifactRefs: [],
          pendingApproval: null,
          workspaceDir: `/workspace/wt-${jobId}`,
          worktreeBranch: `neeko-evo/${jobId}`,
        };
      },
    };

    const manager = new JobManager({
      hostId: 'host-b4b',
      runner,
      clock,
      callbackClient,
      defaultCallbackUrl: 'http://127.0.0.1:4100/api/webhooks/mcp_host',
      stateDir: path.join(tmpDir, 'jm-state'),
      workspaceDir: path.join(tmpDir, 'jm-ws'),
    });

    try {
      const ok = manager.submit({
        requestId: 'self_dev:evo_v_ok',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'ok' },
      });
      await waitUntilAsync(async () => manager.getStatus(ok.jobId)?.status === 'completed');

      const completedEvt = events.find((e) => e.kind === 'completed' && e.jobId === ok.jobId);
      expect(completedEvt?.kind).toBe('completed');
      if (completedEvt?.kind === 'completed') {
        expect(completedEvt.verificationReceipt?.jobId).toBe(ok.jobId);
        expect(completedEvt.verificationReceipt?.requestId).toBe('self_dev:evo_v_ok');
        expect(completedEvt.verificationReceipt?.passed).toBe(true);
      }
      const statusSnap = await manager.getStatusWithWorkspace(ok.jobId);
      expect(statusSnap?.verificationReceipt?.requestId).toBe('self_dev:evo_v_ok');

      // Mismatched headCommit relative to gitReceipt is dropped fail-closed
      forgedVerifyHead = '9'.repeat(40);
      const bad = manager.submit({
        requestId: 'self_dev:evo_v_bad',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'bad' },
      });
      await waitUntilAsync(async () => manager.getStatus(bad.jobId)?.status === 'completed');

      const badEvt = events.find((e) => e.kind === 'completed' && e.jobId === bad.jobId);
      expect(badEvt?.kind).toBe('completed');
      if (badEvt?.kind === 'completed') {
        expect(badEvt.verificationReceipt).toBeUndefined();
      }
      const badSnap = await manager.getStatusWithWorkspace(bad.jobId);
      expect(badSnap?.verificationReceipt).toBeUndefined();
    } finally {
      manager.abortAll();
    }
  });

  it('builds full pnpm workspace overlay pointing @neeko/* to current worktree, supports offline store fallback on lockfile drift, and cleans up even when logDir creation throws', async () => {
    const repoDir = path.join(tmpDir, 'repo-ws');
    await fsp.mkdir(path.join(repoDir, 'packages', 'protocol', 'src'), { recursive: true });
    await fsp.mkdir(path.join(repoDir, 'apps', 'brain', 'src'), { recursive: true });
    await fsp.writeFile(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'neeko-monorepo', private: true }),
      'utf8',
    );
    await fsp.writeFile(path.join(repoDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8');
    await fsp.writeFile(
      path.join(repoDir, 'packages', 'protocol', 'package.json'),
      JSON.stringify({ name: '@neeko/protocol', dependencies: { zod: '3.25.76' } }),
      'utf8',
    );
    await fsp.writeFile(
      path.join(repoDir, 'packages', 'protocol', 'src', 'index.ts'),
      "export const origin = 'base-repo';\n",
      'utf8',
    );
    await fsp.writeFile(
      path.join(repoDir, 'apps', 'brain', 'package.json'),
      JSON.stringify({ name: '@neeko/brain', dependencies: { '@neeko/protocol': 'workspace:*' } }),
      'utf8',
    );
    await initTempRepo(repoDir);

    // Populate simulated pnpm isolated layout inside depsRoot (repoDir)
    const zodReal = path.join(repoDir, 'node_modules', '.pnpm', 'zod@3.25.76', 'node_modules', 'zod');
    await fsp.mkdir(zodReal, { recursive: true });
    await fsp.writeFile(path.join(zodReal, 'index.js'), 'export const z = 1;\n', 'utf8');
    await fsp.mkdir(path.join(repoDir, 'packages', 'protocol', 'node_modules'), { recursive: true });
    fs.symlinkSync(
      zodReal,
      path.join(repoDir, 'packages', 'protocol', 'node_modules', 'zod'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await fsp.mkdir(path.join(repoDir, 'apps', 'brain', 'node_modules', '@neeko'), {
      recursive: true,
    });
    fs.symlinkSync(
      path.join(repoDir, 'packages', 'protocol'),
      path.join(repoDir, 'apps', 'brain', 'node_modules', '@neeko', 'protocol'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const worktreeDir = path.join(tmpDir, 'wt-ws');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_ws', 'HEAD'],
      { cwd: repoDir },
    );
    const { stdout: baseOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const baseCommit = baseOut.trim();
    await fsp.writeFile(
      path.join(worktreeDir, 'packages', 'protocol', 'src', 'index.ts'),
      "export const origin = 'worktree-edited';\n",
      'utf8',
    );
    await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'edit protocol in worktree'], { cwd: worktreeDir });
    const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const headCommit = headOut.trim();

    // 1. Overlay links zod from depsRoot AND redirects @neeko/protocol to CURRENT worktree
    let resolvedProtocolTarget = '';
    let resolvedProtocolContent = '';
    let sawZodInProtocol = false;
    const overlayReceipt = await runExecutionVerification({
      jobId: 'job_ws',
      requestId: 'self_dev:evo_ws',
      workspaceDir: worktreeDir,
      depsRoot: repoDir,
      branchName: 'neeko-evo/job_ws',
      baseCommit,
      headCommit,
      profile: 'L2',
      commandExecutor: async (cmd): Promise<VerificationCommandExecResult> => {
        if (cmd.id === 'typecheck') {
          const protoLink = path.join(
            worktreeDir,
            'apps',
            'brain',
            'node_modules',
            '@neeko',
            'protocol',
          );
          resolvedProtocolTarget = fs.realpathSync(protoLink);
          resolvedProtocolContent = fs.readFileSync(
            path.join(protoLink, 'src', 'index.ts'),
            'utf8',
          );
          sawZodInProtocol = fs.existsSync(
            path.join(worktreeDir, 'packages', 'protocol', 'node_modules', 'zod', 'index.js'),
          );
        }
        return { exitCode: 0, timedOut: false, outputTail: 'ok' };
      },
    });
    expect(
      overlayReceipt.passed,
      overlayReceipt.commands.map((c) => `${c.id}:${c.passed}:${c.outputTail}`).join('\n'),
    ).toBe(true);
    expect(sawZodInProtocol).toBe(true);
    expect(resolvedProtocolTarget).toBe(
      fs.realpathSync(path.join(worktreeDir, 'packages', 'protocol')),
    );
    expect(resolvedProtocolContent).toContain('worktree-edited');
    // Teardown removed all temporary node_modules overlays without touching repoDir
    expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(worktreeDir, 'packages', 'protocol', 'node_modules'))).toBe(
      false,
    );
    expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(zodReal, 'index.js'))).toBe(true);

    // 2. If logDir points to an existing regular file and mkdirSync throws, overlay is STILL cleaned up
    const blockingFile = path.join(tmpDir, 'not-a-dir');
    await fsp.writeFile(blockingFile, 'file', 'utf8');
    await expect(
      runExecutionVerification({
        jobId: 'job_ws_logfail',
        requestId: 'self_dev:evo_ws_logfail',
        workspaceDir: worktreeDir,
        depsRoot: repoDir,
        branchName: 'neeko-evo/job_ws',
        baseCommit,
        headCommit,
        profile: 'L2',
        logDir: blockingFile,
        commandExecutor: async (): Promise<VerificationCommandExecResult> => ({
          exitCode: 0,
          timedOut: false,
          outputTail: 'ok',
        }),
      }),
    ).rejects.toThrow();
    expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);

    // 3. Lockfile drift skips depsRoot overlay and falls back to offline pnpmStoreDir installer
    await fsp.writeFile(
      path.join(worktreeDir, 'pnpm-lock.yaml'),
      'lockfileVersion: 9.0\n# mutated\n',
      'utf8',
    );
    await execFileAsync('git', ['add', 'pnpm-lock.yaml'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'update lockfile'], { cwd: worktreeDir });
    const { stdout: lockHeadOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const fakeStore = path.join(tmpDir, 'offline-pnpm-store');
    await fsp.mkdir(fakeStore, { recursive: true });
    let offlineInstallerCalledWith: string | null = null;
    const fallbackReceipt = await runExecutionVerification({
      jobId: 'job_ws_fallback',
      requestId: 'self_dev:evo_ws_fallback',
      workspaceDir: worktreeDir,
      depsRoot: repoDir,
      pnpmStoreDir: fakeStore,
      branchName: 'neeko-evo/job_ws',
      baseCommit,
      headCommit: lockHeadOut.trim(),
      profile: 'L2',
      offlineInstaller: async ({ cwd, storeDir }) => {
        offlineInstallerCalledWith = storeDir;
        await fsp.mkdir(path.join(cwd, 'node_modules'), { recursive: true });
        return { ok: true };
      },
      commandExecutor: async (): Promise<VerificationCommandExecResult> => ({
        exitCode: 0,
        timedOut: false,
        outputTail: 'ok',
      }),
    });
    expect(offlineInstallerCalledWith).toBe(fakeStore);
    expect(fallbackReceipt.passed).toBe(true);
    expect(fallbackReceipt.postVerifyWorktreeClean).toBe(true);
    expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
  }, 30_000);

  it('fails closed without running commands when verification tests, tsconfig, or package.json typecheck scripts are tampered relative to baseCommit', async () => {
    const repoDir = path.join(tmpDir, 'repo-tamper');
    await fsp.mkdir(path.join(repoDir, 'apps', 'brain', 'src', '__tests__'), { recursive: true });
    await fsp.writeFile(
      path.join(repoDir, 'apps', 'brain', 'src', '__tests__', 'brain-core.test.ts'),
      'export const orig = true;\n',
      'utf8',
    );
    await fsp.writeFile(
      path.join(repoDir, 'apps', 'brain', 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
      'utf8',
    );
    await fsp.writeFile(
      path.join(repoDir, 'apps', 'brain', 'package.json'),
      JSON.stringify({ name: '@neeko/brain', scripts: { typecheck: 'tsc --noEmit' } }),
      'utf8',
    );
    await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-tamper');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_tamper', 'HEAD'],
      { cwd: repoDir },
    );
    const { stdout: baseOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
      cwd: worktreeDir,
    });
    const baseCommit = baseOut.trim();

    const tamperCases: Array<{ readonly label: string; readonly mutate: () => Promise<void> }> = [
      {
        label: 'brain-core.test.ts modified',
        mutate: async () => {
          await fsp.writeFile(
            path.join(worktreeDir, 'apps', 'brain', 'src', '__tests__', 'brain-core.test.ts'),
            'export const weakened = true;\n',
            'utf8',
          );
        },
      },
      {
        label: 'apps/brain/tsconfig.json modified',
        mutate: async () => {
          await fsp.writeFile(
            path.join(worktreeDir, 'apps', 'brain', 'tsconfig.json'),
            JSON.stringify({ compilerOptions: { strict: false } }),
            'utf8',
          );
        },
      },
      {
        label: 'apps/brain/package.json typecheck script removed',
        mutate: async () => {
          await fsp.writeFile(
            path.join(worktreeDir, 'apps', 'brain', 'package.json'),
            JSON.stringify({ name: '@neeko/brain', scripts: {} }),
            'utf8',
          );
        },
      },
    ];

    for (const tc of tamperCases) {
      await execFileAsync('git', ['reset', '--hard', baseCommit], { cwd: worktreeDir });
      await tc.mutate();
      await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
      await execFileAsync('git', ['commit', '-m', tc.label], { cwd: worktreeDir });
      const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });

      let executedCount = 0;
      const receipt = await runExecutionVerification({
        jobId: 'job_tamper',
        requestId: 'self_dev:evo_tamper',
        workspaceDir: worktreeDir,
        branchName: 'neeko-evo/job_tamper',
        baseCommit,
        headCommit: headOut.trim(),
        profile: 'L2',
        commandExecutor: async (): Promise<VerificationCommandExecResult> => {
          executedCount += 1;
          return { exitCode: 0, timedOut: false, outputTail: 'ok' };
        },
      });
      expect(executedCount, tc.label).toBe(0);
      expect(receipt.passed, tc.label).toBe(false);
      expect(receipt.commands[0]?.outputTail, tc.label).toContain('verification_input_tampered');
    }
  }, 30_000);

  it('runs real non-mocked L2 verification on a clean git worktree of the monorepo and catches a deliberate cross-package type error', async () => {
    const branchName = `neeko-evo/b4b-real-l2-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const worktreeDir = path.join(tmpDir, 'real-l2-wt');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', branchName, 'HEAD'],
      { cwd: REAL_REPO_ROOT },
    );

    try {
      // Confirm genuinely clean git worktree without any pre-existing node_modules
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'packages', 'protocol', 'node_modules'))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);

      const { stdout: baseOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });
      const baseCommit = baseOut.trim();

      // 1. Positive real L2: add a worktree-only export in @neeko/protocol AND consume it in apps/brain.
      //    If apps/brain/node_modules/@neeko/protocol leaked back to REAL_REPO_ROOT, tsc would fail!
      const protoFile = path.join(worktreeDir, 'packages', 'protocol', 'src', 'remote-task.ts');
      const brainFile = path.join(worktreeDir, 'apps', 'brain', 'src', 'cron.ts');
      const origProto = await fsp.readFile(protoFile, 'utf8');
      const origBrain = await fsp.readFile(brainFile, 'utf8');
      await fsp.writeFile(
        protoFile,
        `${origProto}\nexport const B4B_WORKTREE_PROOF = 'worktree-ok' as const;\n`,
        'utf8',
      );
      await fsp.writeFile(
        brainFile,
        `import { B4B_WORKTREE_PROOF } from '@neeko/protocol';\n${origBrain}\nexport const __b4bBrainProof: 'worktree-ok' = B4B_WORKTREE_PROOF;\n`,
        'utf8',
      );
      await execFileAsync(
        'git',
        ['add', 'packages/protocol/src/remote-task.ts', 'apps/brain/src/cron.ts'],
        { cwd: worktreeDir },
      );
      await execFileAsync(
        'git',
        [
          '-c',
          'user.email=test@neeko.local',
          '-c',
          'user.name=Neeko Test',
          'commit',
          '-m',
          'test: valid cross-package worktree edit',
        ],
        { cwd: worktreeDir },
      );
      const { stdout: okHeadOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });
      const okHead = okHeadOut.trim();

      const okReceipt = await runExecutionVerification({
        jobId: 'job_real_l2_ok',
        requestId: 'self_dev:evo_real_l2_ok',
        workspaceDir: worktreeDir,
        repoRoot: REAL_REPO_ROOT,
        branchName,
        baseCommit,
        headCommit: okHead,
        profile: 'L2',
      });
      expect(
        okReceipt.passed,
        okReceipt.commands.map((c) => `${c.id}:${c.passed}:${c.outputTail.slice(-200)}`).join('\n'),
      ).toBe(true);
      expect(okReceipt.passedCount).toBe(4);
      expect(okReceipt.totalCount).toBe(4);
      expect(okReceipt.postVerifyHeadCommit).toBe(okHead);
      expect(okReceipt.postVerifyWorktreeClean).toBe(true);
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'packages', 'protocol', 'node_modules'))).toBe(
        false,
      );
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);

      // 2. Negative counter-proof: break the exported type in worktree's @neeko/protocol;
      //    real `typecheck` MUST fail fail-closed and still clean up the overlay.
      await fsp.writeFile(
        protoFile,
        `${origProto}\nexport const B4B_WORKTREE_PROOF: number = 'broken-type';\n`,
        'utf8',
      );
      await execFileAsync('git', ['add', 'packages/protocol/src/remote-task.ts'], {
        cwd: worktreeDir,
      });
      await execFileAsync(
        'git',
        [
          '-c',
          'user.email=test@neeko.local',
          '-c',
          'user.name=Neeko Test',
          'commit',
          '-m',
          'test: deliberate broken type in protocol',
        ],
        { cwd: worktreeDir },
      );
      const { stdout: badHeadOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });

      const badReceipt = await runExecutionVerification({
        jobId: 'job_real_l2_bad',
        requestId: 'self_dev:evo_real_l2_bad',
        workspaceDir: worktreeDir,
        repoRoot: REAL_REPO_ROOT,
        branchName,
        baseCommit,
        headCommit: badHeadOut.trim(),
        profile: 'L2',
      });
      expect(badReceipt.passed).toBe(false);
      const tc = badReceipt.commands.find((c) => c.id === 'typecheck');
      expect(tc?.passed).toBe(false);
      expect(tc?.exitCode).not.toBe(0);
      expect(tc?.outputTail).toMatch(/TS2322|B4B_WORKTREE_PROOF/);
      expect(badReceipt.postVerifyWorktreeClean).toBe(true);
      expect(fs.existsSync(path.join(worktreeDir, 'node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktreeDir, 'apps', 'brain', 'node_modules'))).toBe(false);
    } finally {
      await execFileAsync('git', ['worktree', 'remove', '--force', worktreeDir], {
        cwd: REAL_REPO_ROOT,
      }).catch(() => undefined);
      await execFileAsync('git', ['branch', '-D', branchName], { cwd: REAL_REPO_ROOT }).catch(
        () => undefined,
      );
    }
  }, 180_000);
});
