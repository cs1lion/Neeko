import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import { createModels, createProvider, type Models } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  createFixedClock,
  type ExecutionGitReceipt,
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
import { collectExecutionGitReceipt } from '../git-receipt.js';
import { JobManager } from '../job-manager.js';

const execFileAsync = promisify(execFile);

async function initTempRepo(repoDir: string): Promise<string> {
  await fsp.mkdir(repoDir, { recursive: true });
  await execFileAsync('git', ['init'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.email', 'test@neeko.local'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'Neeko Test'], { cwd: repoDir });
  await fsp.mkdir(path.join(repoDir, 'docs'), { recursive: true });
  await fsp.writeFile(path.join(repoDir, 'docs', 'old name.md'), 'initial\n', 'utf8');
  await execFileAsync('git', ['add', '.'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'initial commit'], { cwd: repoDir });
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoDir });
  return stdout.trim();
}

function createScriptedWorktreeModels(onCall?: (cwd: string) => Promise<void> | void): Models {
  const testModel: Model<'openai-completions'> = {
    id: 'neeko-b4a-sim',
    name: 'Neeko B4a Sim',
    api: 'openai-completions',
    provider: 'neeko-b4a-sim',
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
        content: [{ type: 'text', text: 'b4a-sim-done' }],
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
      id: 'neeko-b4a-sim',
      name: 'Neeko B4a Sim Provider',
      auth: {
        apiKey: {
          name: 'B4a Sim Auth',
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

describe('P0-B4a execution-domain git receipt collection & propagation', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-b4a-receipt-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }, 30_000);

  it('collects -z raw diff with spaces, non-ASCII paths, and renames (both old and new paths)', async () => {
    const repoDir = path.join(tmpDir, 'repo-clean');
    const baseCommit = await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-clean');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_clean', 'HEAD'],
      { cwd: repoDir },
    );

    await execFileAsync('git', ['mv', 'docs/old name.md', 'docs/new name.md'], { cwd: worktreeDir });
    await fsp.writeFile(path.join(worktreeDir, 'docs', '中文 笔记.md'), 'hello utf8\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: worktreeDir });
    await execFileAsync('git', ['commit', '-m', 'rename and add utf8 doc'], { cwd: worktreeDir });

    const receipt = await collectExecutionGitReceipt({
      jobId: 'job_clean',
      requestId: 'self_dev:evo_clean',
      workspaceDir: worktreeDir,
      baseCommit,
    });

    expect(receipt.jobId).toBe('job_clean');
    expect(receipt.requestId).toBe('self_dev:evo_clean');
    expect(receipt.branchName).toBe('neeko-evo/job_clean');
    expect(receipt.baseCommit).toBe(baseCommit);
    expect(receipt.headCommit).not.toBe(baseCommit);
    expect(receipt.worktreeClean).toBe(true);
    expect(receipt.dirtyPaths).toEqual([]);
    expect(receipt.symlinkPaths).toEqual([]);
    expect(receipt.changedPaths).toContain('docs/old name.md');
    expect(receipt.changedPaths).toContain('docs/new name.md');
    expect(receipt.changedPaths).toContain('docs/中文 笔记.md');
  });

  it('marks dirty worktree fail-closed without implicit commit when modified or untracked files exist', async () => {
    const repoDir = path.join(tmpDir, 'repo-dirty');
    const baseCommit = await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-dirty');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_dirty', 'HEAD'],
      { cwd: repoDir },
    );

    await fsp.writeFile(path.join(worktreeDir, 'docs', 'old name.md'), 'modified\n', 'utf8');
    await fsp.writeFile(path.join(worktreeDir, 'docs', 'untracked file.md'), 'new\n', 'utf8');

    const receipt = await collectExecutionGitReceipt({
      jobId: 'job_dirty',
      requestId: 'self_dev:evo_dirty',
      workspaceDir: worktreeDir,
      baseCommit,
    });

    expect(receipt.worktreeClean).toBe(false);
    expect(receipt.headCommit).toBe(baseCommit);
    expect(receipt.changedPaths).toEqual([]);
    expect(receipt.dirtyPaths).toContain('docs/old name.md');
    expect(receipt.dirtyPaths).toContain('docs/untracked file.md');
  });

  it('detects git mode 120000 symlinks in committed diff even without OS symlink elevation', async () => {
    const repoDir = path.join(tmpDir, 'repo-symlink');
    const baseCommit = await initTempRepo(repoDir);
    const worktreeDir = path.join(tmpDir, 'wt-symlink');
    await execFileAsync(
      'git',
      ['worktree', 'add', worktreeDir, '-b', 'neeko-evo/job_sym', 'HEAD'],
      { cwd: repoDir },
    );

    // Stage a git symlink object (mode 120000) directly in the index so this works
    // deterministically on both Windows and Linux.
    const targetFile = path.join(tmpDir, 'sym-target.txt');
    await fsp.writeFile(targetFile, '../apps/brain/src/security.ts', 'utf8');
    const { stdout: realBlob } = await execFileAsync('git', ['hash-object', '-w', targetFile], {
      cwd: worktreeDir,
    });
    await execFileAsync(
      'git',
      ['update-index', '--add', '--cacheinfo', `120000,${realBlob.trim()},docs/alias-security.ts`],
      { cwd: worktreeDir },
    );
    await execFileAsync('git', ['commit', '-m', 'add git symlink'], { cwd: worktreeDir });
    // Restore clean working tree matching HEAD so only symlink detection triggers
    await execFileAsync('git', ['checkout', '--', 'docs/alias-security.ts'], { cwd: worktreeDir });

    const receipt = await collectExecutionGitReceipt({
      jobId: 'job_sym',
      requestId: 'self_dev:evo_sym',
      workspaceDir: worktreeDir,
      baseCommit,
    });

    expect(receipt.worktreeClean).toBe(true);
    expect(receipt.changedPaths).toContain('docs/alias-security.ts');
    expect(receipt.symlinkPaths).toContain('docs/alias-security.ts');
  });

  it('persists worktreeBaseCommit and populates gitReceipt before exited status in PiDurableSessionDriver', async () => {
    const repoDir = path.join(tmpDir, 'repo-driver');
    const baseCommit = await initTempRepo(repoDir);
    const wsRoot = path.join(tmpDir, 'ws-driver');
    const dbPath = path.join(tmpDir, 'driver-state', 'sessions.sqlite');
    const sessionId = 'job_driver_b4a';
    const expectedWorktreeDir = path.join(wsRoot, `wt-${sessionId}`);

    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      repoRoot: repoDir,
      models: createScriptedWorktreeModels(async (cwd) => {
        await fsp.writeFile(path.join(cwd, 'docs', 'b4a-added.md'), 'from durable driver\n', 'utf8');
        await execFileAsync('git', ['add', 'docs/b4a-added.md'], { cwd });
        await execFileAsync('git', ['commit', '-m', 'durable driver change'], { cwd });
      }),
      defaultModel: { provider: 'neeko-b4a-sim', modelId: 'neeko-b4a-sim' },
      enableCodingTools: false,
    });

    try {
      const started = await driver.startSession({
        sessionId,
        requestId: 'self_dev:evo_driver_1',
        prompt: `CWD=${expectedWorktreeDir}`,
        role: 'self_dev',
        workspaceMode: 'git_worktree',
      });
      expect(started.worktreeBaseCommit).toBe(baseCommit);
      expect(started.worktreeBranch).toBe(`neeko-evo/${sessionId}`);

      await waitUntilAsync(async () => {
        const snap = await driver.getSession(sessionId);
        return snap?.status === 'exited';
      }, 15_000);

      const exited = await driver.getSession(sessionId);
      expect(exited?.status).toBe('exited');
      expect(exited?.gitReceipt).toBeTruthy();
      expect(exited?.gitReceipt?.jobId).toBe(sessionId);
      expect(exited?.gitReceipt?.requestId).toBe('self_dev:evo_driver_1');
      expect(exited?.gitReceipt?.baseCommit).toBe(baseCommit);
      expect(exited?.gitReceipt?.headCommit).not.toBe(baseCommit);
      expect(exited?.gitReceipt?.worktreeClean).toBe(true);
      expect(exited?.gitReceipt?.changedPaths).toEqual(['docs/b4a-added.md']);
    } finally {
      await driver.close();
    }

    // Reopen driver from SQLite and verify baseCommit + gitReceipt survive restart
    const reopened = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      repoRoot: repoDir,
      models: createScriptedWorktreeModels(),
      defaultModel: { provider: 'neeko-b4a-sim', modelId: 'neeko-b4a-sim' },
      enableCodingTools: false,
    });
    try {
      const hydrated = await reopened.getSession(sessionId);
      expect(hydrated?.worktreeBaseCommit).toBe(baseCommit);
      expect(hydrated?.gitReceipt?.changedPaths).toEqual(['docs/b4a-added.md']);
      expect(fs.existsSync(expectedWorktreeDir)).toBe(true);
    } finally {
      await reopened.close();
    }
  }, 60_000);

  it('propagates bound gitReceipt via JobManager completed callback and tasks.status, dropping mismatched jobId', async () => {
    const clock = createFixedClock('2026-12-18T16:00:00.000Z');
    const events: RemoteTaskEvent[] = [];
    const callbackClient = {
      async send(_url: string, event: RemoteTaskEvent) {
        events.push(event);
        return { delivered: true, attempts: 1, statusCode: 202 };
      },
    } as unknown as CallbackClient;

    let forgedJobId: string | null = null;
    const runner: CodingRunnerAdapter = {
      runnerId: 'b4a-test-runner',
      async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
        const receipt: ExecutionGitReceipt = {
          jobId: forgedJobId ?? ctx.jobId,
          workspaceDir: `/workspace/wt-${ctx.jobId}`,
          branchName: `neeko-evo/${ctx.jobId}`,
          baseCommit: '1'.repeat(40),
          headCommit: '2'.repeat(40),
          worktreeClean: true,
          dirtyPaths: [],
          changedPaths: ['docs/README.md'],
          symlinkPaths: [],
          collectedAt: '2026-12-18T16:00:00.000Z',
        };
        return {
          summary: 'done with receipt',
          artifactRefs: [],
          gitReceipt: receipt,
        };
      },
      async inspectDurableSession(jobId: string): Promise<DurableSessionInspection | null> {
        return {
          status: 'exited',
          summary: 'done with receipt',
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
      hostId: 'host-b4a',
      runner,
      clock,
      callbackClient,
      defaultCallbackUrl: 'http://127.0.0.1:4100/api/webhooks/mcp_host',
      stateDir: path.join(tmpDir, 'jm-state'),
      workspaceDir: path.join(tmpDir, 'jm-ws'),
    });

    try {
      // 1. Valid receipt gets bound with job's requestId
      const ok = manager.submit({
        requestId: 'self_dev:evo_ok',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'ok' },
      });
      await waitUntilAsync(async () => manager.getStatus(ok.jobId)?.status === 'completed');

      const completedEvt = events.find((e) => e.kind === 'completed' && e.jobId === ok.jobId);
      expect(completedEvt?.kind).toBe('completed');
      if (completedEvt?.kind === 'completed') {
        expect(completedEvt.gitReceipt?.jobId).toBe(ok.jobId);
        expect(completedEvt.gitReceipt?.requestId).toBe('self_dev:evo_ok');
        expect(completedEvt.gitReceipt?.changedPaths).toEqual(['docs/README.md']);
      }
      const statusSnap = await manager.getStatusWithWorkspace(ok.jobId);
      expect(statusSnap?.gitReceipt?.requestId).toBe('self_dev:evo_ok');

      // 2. Cross-job forged receipt is dropped (fail-closed)
      forgedJobId = 'job_other_victim';
      const bad = manager.submit({
        requestId: 'self_dev:evo_bad',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'bad' },
      });
      await waitUntilAsync(async () => manager.getStatus(bad.jobId)?.status === 'completed');

      const badEvt = events.find((e) => e.kind === 'completed' && e.jobId === bad.jobId);
      expect(badEvt?.kind).toBe('completed');
      if (badEvt?.kind === 'completed') {
        expect(badEvt.gitReceipt).toBeUndefined();
      }
      const badSnap = await manager.getStatusWithWorkspace(bad.jobId);
      expect(badSnap?.gitReceipt).toBeUndefined();
    } finally {
      manager.abortAll();
    }
  });
});
