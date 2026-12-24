import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai';
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { defineExtension, defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertLocalDiskWalPath,
  createTestDurableDriver,
  openLocalWalIndexDb,
  PiDurableSessionDriver,
  resolveDriverIndexDbPath,
  resolveModelPricing,
  SanitizedNodeExecutionEnv,
  type DurableSessionSnapshot,
} from '../durable-driver.js';
import { JobManager } from '../job-manager.js';
import { RemoteSandboxCodingRunner } from '../sandbox-runner.js';
import { startSandboxWorker } from '../sandbox-worker.js';

const execFileAsync = promisify(execFile);

async function waitUntil(cond: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) {
      throw new Error('waitUntil timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function waitUntilAsync(cond: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > deadline) {
      throw new Error('waitUntilAsync timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function createWorktreeTestModels() {
  const testModel: Model<'openai-completions'> = {
    id: 'neeko-worktree-sim',
    name: 'neeko-worktree-sim',
    api: 'openai-completions',
    provider: 'neeko-worktree-sim',
    baseUrl: 'http://127.0.0.1:0/sim',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 32_000,
    maxTokens: 2_048,
  };

  const simStream = (reqModel: Model<Api>) => {
    const eventStream = createAssistantMessageEventStream();
    setTimeout(() => {
      const msg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: 'worktree session completed cleanly' }],
        api: reqModel.api,
        provider: reqModel.provider,
        model: reqModel.id,
        usage: {
          input: 10,
          output: 10,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 20,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: Date.now(),
      };
      eventStream.push({ type: 'start', partial: msg });
      eventStream.push({ type: 'done', reason: 'stop', message: msg });
      eventStream.end(msg);
    }, 60);
    return eventStream;
  };

  const models = createModels();
  models.setProvider(
    createProvider({
      id: 'neeko-worktree-sim',
      name: 'Neeko Worktree Test Provider',
      auth: {
        apiKey: {
          name: 'Worktree Test Auth',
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

describe('Durable session flow (pi-durable@1.10.0 + cross-container protocol)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-durable-flow-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }, 30_000);

  it('AUD-21: WAL local-disk boundary enables wal on local temp disk and rejects UNC/URL paths', () => {
    const indexDbPath = resolveDriverIndexDbPath(path.join(tmpDir, 'pi-state', 'sessions.sqlite'));
    const db = openLocalWalIndexDb(indexDbPath);
    try {
      const row = db.prepare('PRAGMA journal_mode').get() as { readonly journal_mode?: string };
      expect(row.journal_mode?.toLowerCase()).toBe('wal');
      // WAL sidecar files stay next to the local index DB.
      expect(fs.existsSync(indexDbPath)).toBe(true);
    } finally {
      db.close();
    }

    for (const networkPath of [
      '\\\\fileserver\\share\\neeko\\sessions.sqlite',
      '//fileserver/share/neeko/sessions.sqlite',
      'file:///tmp/neeko/sessions.sqlite',
    ]) {
      expect(() => assertLocalDiskWalPath(networkPath)).toThrow(/wal_requires_local_disk/);
    }
    expect(assertLocalDiskWalPath(indexDbPath)).toBe(path.resolve(indexDbPath));
  });

  it('supports 2 concurrent durable sessions isolated in separate dirs over HTTP', async () => {
    const clock = createFixedClock('2026-12-13T10:00:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws');
    const stateDir = path.join(tmpDir, 'state');
    const dbPath = path.join(tmpDir, 'pi-state', 'sessions.sqlite');
    let sideEffects = 0;

    const driver = createTestDurableDriver({
      dbPath,
      workspaceRoot: wsRoot,
      stepDelayMs: 80,
      onSideEffect: () => {
        sideEffects += 1;
      },
    });
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: 'durable-flow-token-123456',
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver,
    });

    try {
      const health = (await (await fetch(`${worker.url}/health`)).json()) as {
        durableSessions?: boolean;
      };
      expect(health.durableSessions).toBe(true);

      const runner = new RemoteSandboxCodingRunner({
        baseUrl: worker.url,
        token: 'durable-flow-token-123456',
        pollIntervalMs: 30,
        useDurableSessions: true,
      });
      const jm = new JobManager({
        hostId: 'sim-box-1',
        runner,
        clock,
        stateDir,
        workspaceDir: wsRoot,
        maxConcurrentJobs: 2,
      });

      const j1 = jm.submit({
        requestId: 'req_conc_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'task 1' },
      });
      const j2 = jm.submit({
        requestId: 'req_conc_2',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'task 2' },
      });

      await waitUntil(
        () =>
          jm.getStatus(j1.jobId)?.status === 'completed' &&
          jm.getStatus(j2.jobId)?.status === 'completed',
      );
      expect(sideEffects).toBe(2);
      expect(fs.existsSync(path.join(wsRoot, j1.jobId))).toBe(true);
      expect(fs.existsSync(path.join(wsRoot, j2.jobId))).toBe(true);
      await jm.close();
    } finally {
      await worker.close();
    }
  });

  it('parks beforeTool approval, forwards signal wake on approve, and completes', async () => {
    const clock = createFixedClock('2026-12-13T10:05:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-appr');
    const stateDir = path.join(tmpDir, 'state-appr');
    const dbPath = path.join(tmpDir, 'pi-state-appr', 'sessions.sqlite');
    let sideEffects = 0;

    const driver = createTestDurableDriver({
      dbPath,
      workspaceRoot: wsRoot,
      requireApproval: true,
      stepDelayMs: 20,
      onSideEffect: () => {
        sideEffects += 1;
      },
    });
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: 'durable-flow-token-123456',
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver,
    });

    try {
      const runner = new RemoteSandboxCodingRunner({
        baseUrl: worker.url,
        token: 'durable-flow-token-123456',
        pollIntervalMs: 30,
        useDurableSessions: true,
      });
      const jm = new JobManager({
        hostId: 'sim-box-appr',
        runner,
        clock,
        stateDir,
        workspaceDir: wsRoot,
      });

      const sub = jm.submit({
        requestId: 'req_appr_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'push changes safely' },
      });

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'waiting_approval');
      expect(sideEffects).toBe(0);
      const approvalId = jm.getStatus(sub.jobId)?.approvalId;
      expect(approvalId).toBeTruthy();

      const ack = jm.resolveApproval(sub.jobId, approvalId!, 'approved', '主人批准');
      expect(ack.accepted).toBe(true);

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'completed');
      expect(sideEffects).toBe(1);
      await jm.close();
    } finally {
      await worker.close();
    }
  });

  it('delivers mid-flight steer via POST /sessions/:id/send', async () => {
    const clock = createFixedClock('2026-12-13T10:10:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-steer');
    const stateDir = path.join(tmpDir, 'state-steer');
    const steers: string[] = [];

    const driver = createTestDurableDriver({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      stepDelayMs: 180,
      onSteer: (instruction) => steers.push(instruction),
    });
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: 'durable-flow-token-123456',
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver,
    });

    try {
      const runner = new RemoteSandboxCodingRunner({
        baseUrl: worker.url,
        token: 'durable-flow-token-123456',
        pollIntervalMs: 30,
        useDurableSessions: true,
      });
      const jm = new JobManager({
        hostId: 'sim-box-steer',
        runner,
        clock,
        stateDir,
        workspaceDir: wsRoot,
      });

      const sub = jm.submit({
        requestId: 'req_steer_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'run initial analysis' },
      });

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'running');
      const ack = await jm.steer(sub.jobId, 'prioritize regression tests');
      expect(ack.accepted).toBe(true);
      expect(steers).toEqual(['prioritize regression tests']);

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'completed');
      await jm.close();
    } finally {
      await worker.close();
    }
  });

  it('T10: steer issued right after running waits for the in-flight /sessions start before POST /send', async () => {
    const clock = createFixedClock('2026-12-13T10:11:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-steer-gate');
    const stateDir = path.join(tmpDir, 'state-steer-gate');
    const token = 'durable-flow-token-123456';

    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    let sessionId = '';
    let startCompleted = false;
    let sessionExited = false;
    const order: string[] = [];

    const jsonResponse = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const snapshot = (status: 'running' | 'exited') => ({
      sessionId,
      status,
      tail: '',
      summary: status === 'exited' ? 'steered session finished' : '会话已启动',
      artifactRefs: [],
      pendingApproval: null,
      exitCode: status === 'exited' ? 0 : null,
      startedAt: '2026-12-13T10:11:00.000Z',
      updatedAt: '2026-12-13T10:11:00.000Z',
      endedAt: status === 'exited' ? '2026-12-13T10:11:00.000Z' : null,
    });

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const pathname = new URL(url).pathname;
      if (method === 'POST' && pathname === '/sessions') {
        sessionId = (JSON.parse(String(init?.body ?? '{}')) as { sessionId: string }).sessionId;
        order.push('POST /sessions begin');
        await startGate;
        startCompleted = true;
        order.push('POST /sessions respond');
        return jsonResponse(200, { accepted: true, ...snapshot('running') });
      }
      if (method === 'POST' && pathname === `/sessions/${sessionId}/send`) {
        order.push(`POST /send startCompleted=${startCompleted}`);
        if (!startCompleted) {
          return jsonResponse(404, { accepted: false, error: 'session_not_found' });
        }
        sessionExited = true;
        return jsonResponse(200, { accepted: true, sessionId, mode: 'steer' });
      }
      if (method === 'GET' && pathname === `/sessions/${sessionId}`) {
        return jsonResponse(200, snapshot(sessionExited ? 'exited' : 'running'));
      }
      return jsonResponse(404, { error: 'not_found' });
    };

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: 'http://127.0.0.1:4210',
      token,
      pollIntervalMs: 10,
      useDurableSessions: true,
      fetchImpl,
    });
    const jm = new JobManager({
      hostId: 'sim-box-steer-gate',
      runner,
      clock,
      stateDir,
      workspaceDir: wsRoot,
    });

    try {
      const sub = jm.submit({
        requestId: 'req_steer_gate_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'run initial analysis' },
      });
      expect(jm.getStatus(sub.jobId)?.status).toBe('running');
      await waitUntil(() => order.includes('POST /sessions begin'));

      // The job is observable as `running` while POST /sessions is still pending in the sandbox.
      const steerPromise = jm.steer(sub.jobId, 'prioritize regression tests');
      // Old code dispatches POST /send synchronously here against an uncreated session
      // (startCompleted=false -> HTTP 404 -> accepted:false).
      const sendDispatchedBeforeStart = order.some((entry) => entry.startsWith('POST /send'));
      releaseStart();
      const ack = await steerPromise;

      expect(sendDispatchedBeforeStart).toBe(false);
      expect(ack.accepted).toBe(true);
      expect(order).toEqual([
        'POST /sessions begin',
        'POST /sessions respond',
        'POST /send startCompleted=true',
      ]);

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'completed');
      await jm.close();
    } finally {
      releaseStart();
    }
  });

  it('survives true dual-side sandbox + JobManager restart on shared sessions.sqlite with zero duplicate side effects', async () => {
    const clock = createFixedClock('2026-12-13T10:15:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-rec');
    const stateDir = path.join(tmpDir, 'state-rec');
    const dbPath = path.join(tmpDir, 'pi-state-rec', 'sessions.sqlite');
    const token = 'durable-flow-token-123456';
    let sideEffectCount = 0;

    const driver1 = createTestDurableDriver({
      dbPath,
      workspaceRoot: wsRoot,
      requireApproval: true,
      stepDelayMs: 20,
      onSideEffect: () => {
        sideEffectCount += 1;
      },
    });
    const worker1 = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token,
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver: driver1,
    });
    let worker1Closed = false;
    let worker2: Awaited<ReturnType<typeof startSandboxWorker>> | null = null;

    try {
      const runner1 = new RemoteSandboxCodingRunner({
        baseUrl: worker1.url,
        token,
        pollIntervalMs: 30,
        useDurableSessions: true,
      });
      const manager1 = new JobManager({
        hostId: 'sim-box-rec',
        runner: runner1,
        clock,
        stateDir,
        workspaceDir: wsRoot,
      });

      const sub = manager1.submit({
        requestId: 'req_rec_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'long durable job with approval' },
      });

      await waitUntil(() => manager1.getStatus(sub.jobId)?.status === 'waiting_approval');
      const originalHostApprovalId = manager1.getStatus(sub.jobId)?.approvalId;
      expect(originalHostApprovalId).toBeTruthy();
      expect(sideEffectCount).toBe(0);

      const preRestartRes = await fetch(`${worker1.url}/sessions/${encodeURIComponent(sub.jobId)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(preRestartRes.status).toBe(200);
      const preRestartSnap = (await preRestartRes.json()) as DurableSessionSnapshot;
      const persistedApprovalId = preRestartSnap.pendingApproval?.approvalId;
      expect(persistedApprovalId).toBeTruthy();

      // True dual-side shutdown: stop BOTH host JobManager AND sandbox-worker (+ driver1 / SQLite)
      await manager1.close();
      await worker1.close();
      worker1Closed = true;
      expect(fs.existsSync(dbPath)).toBe(true);

      // Instantiate brand-new driver2 + worker2 + manager2 on the exact same sessions.sqlite
      const driver2 = createTestDurableDriver({
        dbPath,
        workspaceRoot: wsRoot,
        requireApproval: true,
        stepDelayMs: 20,
        onSideEffect: () => {
          sideEffectCount += 1;
        },
      });
      worker2 = await startSandboxWorker({
        port: 0,
        host: '127.0.0.1',
        token,
        workspaceRoot: wsRoot,
        bin: process.execPath,
        driver: driver2,
      });

      const getRes = await fetch(`${worker2.url}/sessions/${encodeURIComponent(sub.jobId)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(getRes.status).toBe(200);
      const persistedSnap = (await getRes.json()) as DurableSessionSnapshot;
      expect(persistedSnap.sessionId).toBe(sub.jobId);
      expect(persistedSnap.status).toBe('waiting_approval');
      expect(persistedSnap.pendingApproval?.approvalId).toBe(persistedApprovalId);

      const runner2 = new RemoteSandboxCodingRunner({
        baseUrl: worker2.url,
        token,
        pollIntervalMs: 30,
        useDurableSessions: true,
      });
      const manager2 = new JobManager({
        hostId: 'sim-box-rec',
        runner: runner2,
        clock,
        stateDir,
        workspaceDir: wsRoot,
      });
      const recRes = await manager2.reconcileOnStartup();
      expect(recRes.reconnected).toBe(1);
      expect(recRes.failed).toBe(0);

      await waitUntil(() => manager2.getStatus(sub.jobId)?.status === 'waiting_approval');
      // Let the reattached runner report its first cumulative usage snapshot.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(manager2.getStatus(sub.jobId)?.status).toBe('waiting_approval');
      const resumedApprovalId = manager2.getStatus(sub.jobId)?.approvalId;
      expect(resumedApprovalId).toBe(originalHostApprovalId);
      const ack = manager2.resolveApproval(
        sub.jobId,
        originalHostApprovalId!,
        'approved',
        'approved after dual restart',
      );
      expect(ack.accepted).toBe(true);

      await waitUntil(() => manager2.getStatus(sub.jobId)?.status === 'completed');
      expect(sideEffectCount).toBe(1);
      await manager2.close();
    } finally {
      if (!worker1Closed) {
        await worker1.close();
      }
      if (worker2) {
        await worker2.close();
      }
    }
  });

  it('converges a restarted durable session with a missing active submission to failed (AUD-21)', async () => {
    const wsRoot = path.join(tmpDir, 'ws-aud21');
    const dbPath = path.join(tmpDir, 'pi-state-aud21', 'sessions.sqlite');
    const sessionId = 'aud21-missing-submission';

    // Seed a real conversation + submission + persisted index record, then
    // simulate vendor-side cleanup: keep the conversation, drop the active
    // submission so both restart lookups miss, and force the index record back
    // to an active running state.
    const driver1 = createTestDurableDriver({ dbPath, workspaceRoot: wsRoot });
    try {
      await driver1.startSession({ sessionId, prompt: 'restart convergence audit' });
    } finally {
      await driver1.close();
    }

    const vendorDb = new DatabaseSync(dbPath);
    try {
      const convRow = vendorDb
        .prepare('SELECT id FROM neeko_conversations ORDER BY id DESC LIMIT 1')
        .get() as { id: number } | undefined;
      if (convRow) {
        vendorDb.prepare('DELETE FROM neeko_submissions WHERE conversation_id = ?').run(convRow.id);
      }
    } finally {
      vendorDb.close();
    }

    const indexDb = new DatabaseSync(resolveDriverIndexDbPath(dbPath));
    try {
      indexDb
        .prepare(
          'UPDATE neeko_driver_sessions SET status = ?, ended_at = NULL, error = NULL, exit_code = NULL, pending_approval_json = NULL WHERE session_id = ?',
        )
        .run('running', sessionId);
    } finally {
      indexDb.close();
    }

    const driver2 = createTestDurableDriver({ dbPath, workspaceRoot: wsRoot });
    try {
      const snap2 = await driver2.getSession(sessionId);
      expect(snap2).not.toBeNull();
      expect(snap2!.status).toBe('failed');
      expect(snap2!.error).toBe('submission_not_found_after_restart');
      expect(snap2!.endedAt).toBeTruthy();
    } finally {
      await driver2.close();
    }

    // The terminal state must be persisted, not revived on a second restart.
    const driver3 = createTestDurableDriver({ dbPath, workspaceRoot: wsRoot });
    try {
      const snap3 = await driver3.getSession(sessionId);
      expect(snap3).not.toBeNull();
      expect(snap3!.status).toBe('failed');
      expect(snap3!.error).toBe('submission_not_found_after_restart');
    } finally {
      await driver3.close();
    }
  });

  it('fails closed when workspaceMode is git_worktree and repoRoot is missing or not a git repository', async () => {
    const wsRoot = path.join(tmpDir, 'ws-wt-fail');
    const nonGitDir = path.join(tmpDir, 'not-a-git-repo');
    await fsp.mkdir(nonGitDir, { recursive: true });

    const driverNoRepo = new PiDurableSessionDriver({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      enableCodingTools: false,
    });
    const driverNonGit = new PiDurableSessionDriver({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      repoRoot: nonGitDir,
      enableCodingTools: false,
    });

    try {
      await expect(
        driverNoRepo.startSession({
          sessionId: 'wt_missing_repo',
          prompt: 'should fail without repoRoot',
          workspaceMode: 'git_worktree',
        }),
      ).rejects.toThrow(/git_worktree_requires_repo_root/);
      expect(fs.existsSync(path.join(wsRoot, 'wt-wt_missing_repo'))).toBe(false);
      expect(fs.existsSync(path.join(wsRoot, 'wt_missing_repo'))).toBe(false);

      await expect(
        driverNonGit.startSession({
          sessionId: 'wt_non_git',
          prompt: 'should fail on non-git repoRoot',
          workspaceMode: 'git_worktree',
        }),
      ).rejects.toThrow();
      expect(fs.existsSync(path.join(wsRoot, 'wt-wt_non_git'))).toBe(false);
      expect(fs.existsSync(path.join(wsRoot, 'wt_non_git'))).toBe(false);
    } finally {
      await driverNoRepo.close();
      await driverNonGit.close();
    }
  });

  it('preserves isolated git_worktree and branch when a session exits cleanly, and cleans up on cancel', async () => {
    const repoDir = path.join(tmpDir, 'git-repo');
    const wsRoot = path.join(tmpDir, 'ws-wt-ok');
    const dbPath = path.join(tmpDir, 'pi-state-wt', 'sessions.sqlite');
    await fsp.mkdir(repoDir, { recursive: true });

    await execFileAsync('git', ['init'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.email', 'test@neeko.local'], { cwd: repoDir });
    await execFileAsync('git', ['config', 'user.name', 'Neeko Test'], { cwd: repoDir });
    await fsp.writeFile(path.join(repoDir, 'README.md'), 'hello worktree\n', 'utf8');
    await execFileAsync('git', ['add', 'README.md'], { cwd: repoDir });
    await execFileAsync('git', ['commit', '-m', 'initial commit'], { cwd: repoDir });

    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      repoRoot: repoDir,
      models: createWorktreeTestModels(),
      defaultModel: { provider: 'neeko-worktree-sim', modelId: 'neeko-worktree-sim' },
      enableCodingTools: false,
    });

    try {
      // 1. Clean exit preserves worktree + branch for review / PR creation
      const okSessionId = 'sess_wt_preserve';
      const okWorktreeDir = path.join(wsRoot, `wt-${okSessionId}`);
      const snap = await driver.startSession({
        sessionId: okSessionId,
        prompt: 'verify isolated worktree preserved on clean exit',
        workspaceMode: 'git_worktree',
      });
      expect(snap.workspaceMode).toBe('git_worktree');
      expect(snap.workspaceDir).toBe(okWorktreeDir);
      expect(snap.worktreeBranch).toBe(`neeko-evo/${okSessionId}`);
      expect(fs.existsSync(okWorktreeDir)).toBe(true);
      expect(fs.existsSync(path.join(okWorktreeDir, 'README.md'))).toBe(true);

      await waitUntilAsync(async () => {
        const cur = await driver.getSession(okSessionId);
        return cur?.status === 'exited';
      }, 10_000);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fs.existsSync(okWorktreeDir)).toBe(true);
      const { stdout: preservedBranch } = await execFileAsync(
        'git',
        ['branch', '--list', `neeko-evo/${okSessionId}`],
        { cwd: repoDir },
      );
      expect(preservedBranch.trim()).toContain(`neeko-evo/${okSessionId}`);

      // 2. Cancelled session cleans up both worktree and branch
      const cancelSessionId = 'sess_wt_cancel';
      const cancelWorktreeDir = path.join(wsRoot, `wt-${cancelSessionId}`);
      await driver.startSession({
        sessionId: cancelSessionId,
        prompt: 'verify isolated worktree cleaned up on cancel',
        workspaceMode: 'git_worktree',
      });
      expect(fs.existsSync(cancelWorktreeDir)).toBe(true);
      await driver.cancelSession(cancelSessionId);

      await waitUntil(() => !fs.existsSync(cancelWorktreeDir), 10_000);
      await waitUntilAsync(async () => {
        const { stdout } = await execFileAsync(
          'git',
          ['branch', '--list', `neeko-evo/${cancelSessionId}`],
          { cwd: repoDir },
        );
        return stdout.trim().length === 0;
      }, 10_000);
      expect(fs.existsSync(cancelWorktreeDir)).toBe(false);
    } finally {
      await driver.close();
    }
  }, 60_000);

  it('strips NEEKO_SANDBOX_WORKER_TOKEN and control-plane secrets from shell subprocesses', async () => {
    const wsDir = path.join(tmpDir, 'ws-sanitized-env');
    await fsp.mkdir(wsDir, { recursive: true });

    const prevSandboxToken = process.env.NEEKO_SANDBOX_WORKER_TOKEN;
    const prevHostToken = process.env.NEEKO_MCP_HOST_AUTH_TOKEN;
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    const prevAllowed = process.env.NEEKO_TEST_PUBLIC_FLAG;
    process.env.NEEKO_SANDBOX_WORKER_TOKEN = 'secret-worker-token-must-not-leak';
    process.env.NEEKO_MCP_HOST_AUTH_TOKEN = 'secret-host-token-must-not-leak';
    process.env.OPENAI_API_KEY = ['sk', 'must', 'not', 'leak'].join('-');
    process.env.NEEKO_TEST_PUBLIC_FLAG = 'allowed-value-123';

    try {
      const env = new SanitizedNodeExecutionEnv({
        cwd: wsDir,
        envAllowlist: ['NEEKO_SANDBOX_WORKER_TOKEN', 'NEEKO_TEST_PUBLIC_FLAG'],
      });
      let output = '';
      const res = await env.exec(
        'printf "SBX=%s|HOST=%s|OAI=%s|PUB=%s" "${NEEKO_SANDBOX_WORKER_TOKEN:-}" "${NEEKO_MCP_HOST_AUTH_TOKEN:-}" "${OPENAI_API_KEY:-}" "${NEEKO_TEST_PUBLIC_FLAG:-}"',
        {
          env: {
            NEEKO_SANDBOX_SMUGGLED: 'denied-override',
            SAFE_EXTRA: 'ok',
          },
          onOutput: (text) => {
            output += text;
          },
        },
        BACKGROUND_CONTEXT,
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.exitCode).toBe(0);
      }
      expect(output).toBe('SBX=|HOST=|OAI=|PUB=allowed-value-123');
    } finally {
      if (prevSandboxToken === undefined) delete process.env.NEEKO_SANDBOX_WORKER_TOKEN;
      else process.env.NEEKO_SANDBOX_WORKER_TOKEN = prevSandboxToken;
      if (prevHostToken === undefined) delete process.env.NEEKO_MCP_HOST_AUTH_TOKEN;
      else process.env.NEEKO_MCP_HOST_AUTH_TOKEN = prevHostToken;
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      if (prevAllowed === undefined) delete process.env.NEEKO_TEST_PUBLIC_FLAG;
      else process.env.NEEKO_TEST_PUBLIC_FLAG = prevAllowed;
    }
  });

  it('forwards budgetUsd and timeoutMs via RemoteSandboxCodingRunner and rejects invalid budgetUsd fail-closed with 400', async () => {
    const wsRoot = path.join(tmpDir, 'ws-budget-fwd');
    const token = 'durable-flow-token-123456';
    const capturedStarts: Array<{ budgetUsd?: number; timeoutMs?: number }> = [];

    const innerDriver = createTestDurableDriver({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      stepDelayMs: 20,
    });
    const origStartSession = innerDriver.startSession.bind(innerDriver);
    innerDriver.startSession = async (req) => {
      capturedStarts.push({ budgetUsd: req.budgetUsd, timeoutMs: req.timeoutMs });
      return origStartSession(req);
    };
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token,
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver: innerDriver,
    });

    try {
      const runner = new RemoteSandboxCodingRunner({
        baseUrl: worker.url,
        token,
        pollIntervalMs: 20,
        useDurableSessions: true,
      });

      const controller = new AbortController();
      const result = await runner.run({
        jobId: 'job_budget_fwd_ok',
        requestId: 'req_budget_fwd_ok',
        workspaceDir: wsRoot,
        logFilePath: path.join(tmpDir, 'budget_fwd.log'),
        arguments: { prompt: 'run with explicit budget', budgetUsd: 0.25, timeoutMs: 45_000 },
        signal: controller.signal,
        emitProgress: async () => undefined,
        requestApproval: async () => ({ decision: 'approved' }),
      });
      expect(result.summary).toContain('durable session finished cleanly');
      expect(capturedStarts).toEqual([{ budgetUsd: 0.25, timeoutMs: 45_000 }]);

      await expect(
        runner.run({
          jobId: 'job_budget_fwd_bad',
          requestId: 'req_budget_fwd_bad',
          workspaceDir: wsRoot,
          logFilePath: path.join(tmpDir, 'budget_fwd_bad.log'),
          arguments: { prompt: 'invalid zero budget', budgetUsd: 0 },
          signal: controller.signal,
          emitProgress: async () => undefined,
          requestApproval: async () => ({ decision: 'approved' }),
        }),
      ).rejects.toThrow(/HTTP 400/);
      expect(capturedStarts).toHaveLength(1);
    } finally {
      await worker.close();
    }
  });

  it('enforces maxConcurrentJobs on POST /sessions with HTTP 429 sandbox_busy', async () => {
    const wsRoot = path.join(tmpDir, 'ws-gate');
    const dbPath = path.join(tmpDir, 'pi-state-gate', 'sessions.sqlite');
    const token = 'durable-flow-token-123456';

    const driver = createTestDurableDriver({
      dbPath,
      workspaceRoot: wsRoot,
      requireApproval: true,
      stepDelayMs: 20,
    });
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token,
      workspaceRoot: wsRoot,
      bin: process.execPath,
      maxConcurrentJobs: 1,
      driver,
    });

    try {
      const firstRes = await fetch(`${worker.url}/sessions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'sess_gate_1',
          prompt: 'park session 1 at waiting_approval',
        }),
      });
      expect(firstRes.status).toBe(200);

      await waitUntilAsync(async () => {
        const res = await fetch(`${worker.url}/sessions/sess_gate_1`, {
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) return false;
        const snap = (await res.json()) as DurableSessionSnapshot;
        return snap.status === 'waiting_approval';
      });

      const secondRes = await fetch(`${worker.url}/sessions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'sess_gate_2',
          prompt: 'should be rejected by maxConcurrentJobs gate',
        }),
      });
      expect(secondRes.status).toBe(429);
      const secondBody = (await secondRes.json()) as { accepted?: boolean; error?: string };
      expect(secondBody).toEqual({ accepted: false, error: 'sandbox_busy' });
    } finally {
      await worker.close();
    }
  });

  it('enforces CB4A zero raw API keys in coding-sandbox compose definition', () => {
    const composePath = path.resolve(
      process.cwd(),
      'deploy',
      'mcp-host',
      'docker-compose.yml',
    );
    const compose = fs.readFileSync(composePath, 'utf8');
    const sandboxStart = compose.indexOf('\n  coding-sandbox:');
    const egressStart = compose.indexOf('\n  egress-proxy:');
    expect(sandboxStart).toBeGreaterThan(-1);
    expect(egressStart).toBeGreaterThan(sandboxStart);

    const sandboxBlock = compose.slice(sandboxStart, egressStart);
    expect(sandboxBlock).not.toMatch(/^\s*OPENAI_API_KEY\s*:/m);
    expect(sandboxBlock).not.toMatch(/^\s*ANTHROPIC_API_KEY\s*:/m);
    expect(sandboxBlock).not.toMatch(/^\s*DEEPSEEK_API_KEY\s*:/m);
    expect(sandboxBlock).not.toMatch(/^\s*NEEKO_CODING_MODEL_API_KEY\s*:/m);
    expect(sandboxBlock).toContain(
      'NEEKO_CODING_MODEL_BASE_URL: ${NEEKO_CODING_MODEL_BASE_URL:-http://egress-proxy:8080/neeko/v1}',
    );
    expect(compose).toMatch(/coding_net:\s*\r?\n\s*internal:\s*true/);
  });

  it('accrues real costUsdMicros and enforces synchronous budgetUsd hard stop across multi-turn tool calls', async () => {
    let completionCalls = 0;
    const mockOpenAiServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        completionCalls += 1;
        let body = '';
        req.on('data', (chunk) => {
          body += String(chunk);
        });
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          if (completionCalls <= 3) {
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: 'tool_calls',
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: `call_budget_${completionCalls}`,
                          type: 'function',
                          function: {
                            name: 'budget_echo_tool',
                            arguments: JSON.stringify({ step: `turn-${completionCalls}` }),
                          },
                        },
                      ],
                    },
                  },
                ],
                usage: {
                  prompt_tokens: 10,
                  completion_tokens: 5,
                  total_tokens: 15,
                },
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: { content: 'unexpected extra turn' },
                },
              ],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockOpenAiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockOpenAiServer failed to bind');
    }

    const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
    const prevModelId = process.env.NEEKO_CODING_MODEL_ID;
    process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
    process.env.NEEKO_CODING_MODEL_ID = 'custom-budget-test-model';

    const wsRoot = path.join(tmpDir, 'budget-ws');
    const dbPath = path.join(tmpDir, 'budget-sessions.sqlite');
    const echoTool = defineTool({
      name: 'budget_echo_tool',
      description: 'Deterministic tool for multi-turn budget enforcement test.',
      parameters: obj({ step: str() }),
      execute: async (args) => ({
        output: [{ type: 'text', text: `done:${args.step}` }],
      }),
    });
    const echoExt = defineExtension({
      name: 'budget-echo-ext',
      tools: [echoTool as unknown as ToolRegistration],
    });

    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      extraExtensions: [echoExt],
      enableCodingTools: false,
    });

    try {
      await driver.startSession({
        sessionId: 'sess_budget_stop',
        prompt: 'run multi-turn tool loop until budget exceeded',
        budgetUsd: 0.0001,
      });

      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_budget_stop');
        return snap !== null && snap.status === 'failed';
      }, 8_000);

      await new Promise((resolve) => setTimeout(resolve, 150));

      const snap = await driver.getSession('sess_budget_stop');
      expect(snap).not.toBeNull();
      expect(snap!.status).toBe('failed');
      expect(snap!.error).toBe('budget_exceeded');
      expect(snap!.usage.costUsdMicros).toBeGreaterThan(0);
      expect(snap!.usage.costUsdMicros).toBeGreaterThanOrEqual(100);
      expect(completionCalls).toBe(2);

      const db = new DatabaseSync(resolveDriverIndexDbPath(dbPath));
      try {
        const row = db
          .prepare('SELECT status, error, usage_json FROM neeko_driver_sessions WHERE session_id = ?')
          .get('sess_budget_stop') as { status: string; error: string | null; usage_json: string } | undefined;
        expect(row?.status).toBe('failed');
        expect(row?.error).toBe('budget_exceeded');
        const persistedUsage = JSON.parse(row!.usage_json) as { costUsdMicros: number };
        expect(persistedUsage.costUsdMicros).toBeGreaterThanOrEqual(100);
      } finally {
        db.close();
      }
    } finally {
      await driver.close();
      await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
      if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
      else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
      if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
      else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
    }
  });

  it('sends only cancel and zero rejection signal when aborted while awaiting requestApproval', async () => {
    let cancelCalls = 0;
    let signalCalls = 0;
    const mockWorker = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/sessions/job_cancel_dedupe') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sessionId: 'job_cancel_dedupe',
            status: 'waiting_approval',
            tail: '[waiting_approval] high risk step',
            summary: 'approval needed',
            exitCode: null,
            artifactRefs: [],
            pendingApproval: {
              approvalId: 'appr_cancel_dedupe_1',
              actionType: 'git.push',
              target: 'origin/main',
              summary: 'push changes',
              riskLevel: 'high',
            },
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/sessions/job_cancel_dedupe/cancel') {
        cancelCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && req.url === '/sessions/job_cancel_dedupe/signal') {
        signalCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockWorker.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockWorker.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockWorker failed to bind');
    }

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      token: 'local-runner-header',
      pollIntervalMs: 20,
      useDurableSessions: true,
    });

    const controller = new AbortController();
    let approvalStarted = false;

    try {
      const attachPromise = runner.attachToDurableSession({
        jobId: 'job_cancel_dedupe',
        requestId: 'req_cancel_dedupe',
        workspaceDir: tmpDir,
        logFilePath: path.join(tmpDir, 'job_cancel_dedupe.log'),
        arguments: { prompt: 'awaiting approval then cancelled' },
        signal: controller.signal,
        emitProgress: async () => undefined,
        requestApproval: async () =>
          await new Promise((_resolve, reject) => {
            approvalStarted = true;
            controller.signal.addEventListener(
              'abort',
              () => reject(new Error('approval_aborted_by_cancel')),
              { once: true },
            );
          }),
      });

      await waitUntil(() => approvalStarted, 3_000);
      controller.abort('owner_cancelled');

      await expect(attachPromise).rejects.toThrow('cancelled_by_owner');
      await waitUntil(() => cancelCalls >= 1, 3_000);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(cancelCalls).toBe(1);
      expect(signalCalls).toBe(0);
    } finally {
      await new Promise<void>((resolve) => mockWorker.close(() => resolve()));
    }
  });

  it('skips /signal when requestApproval resolves after owner cancel abort', async () => {
    let cancelCalls = 0;
    let signalCalls = 0;
    const mockWorker = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/sessions/job_cancel_resolve_dedupe') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sessionId: 'job_cancel_resolve_dedupe',
            status: 'waiting_approval',
            tail: '[waiting_approval] high risk step',
            summary: 'approval needed',
            exitCode: null,
            artifactRefs: [],
            pendingApproval: {
              approvalId: 'appr_cancel_resolve_1',
              actionType: 'git.push',
              target: 'origin/main',
              summary: 'push changes',
              riskLevel: 'high',
            },
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/sessions/job_cancel_resolve_dedupe/cancel') {
        cancelCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && req.url === '/sessions/job_cancel_resolve_dedupe/signal') {
        signalCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockWorker.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockWorker.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockWorker failed to bind');
    }

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      token: 'sandbox-test-token',
      pollIntervalMs: 20,
      useDurableSessions: true,
    });

    const controller = new AbortController();
    let approvalStarted = false;

    try {
      const attachPromise = runner.attachToDurableSession({
        jobId: 'job_cancel_resolve_dedupe',
        requestId: 'req_cancel_resolve_dedupe',
        workspaceDir: tmpDir,
        logFilePath: path.join(tmpDir, 'job_cancel_resolve_dedupe.log'),
        arguments: { prompt: 'awaiting approval then cancelled with resolved rejection' },
        signal: controller.signal,
        emitProgress: async () => undefined,
        requestApproval: async () =>
          await new Promise((resolve) => {
            approvalStarted = true;
            controller.signal.addEventListener(
              'abort',
              () => resolve({ decision: 'rejected' }),
              { once: true },
            );
          }),
      });

      await waitUntil(() => approvalStarted, 3_000);
      controller.abort('owner_cancelled');

      await expect(attachPromise).rejects.toThrow('cancelled_by_owner');
      await waitUntil(() => cancelCalls >= 1, 3_000);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(cancelCalls).toBe(1);
      expect(signalCalls).toBe(0);
    } finally {
      await new Promise<void>((resolve) => mockWorker.close(() => resolve()));
    }
  });

  it('isolates per-session costUsdMicros and budget_exceeded across 2 concurrent multi-turn sessions', async () => {
    expect(resolveModelPricing('openai/gpt-4o-mini-2024-07-18')).toEqual({
      input: 0.15,
      output: 0.6,
      cacheRead: 0.075,
      cacheWrite: 0.15,
    });

    let tightCalls = 0;
    let generousCalls = 0;
    const mockOpenAiServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            messages?: Array<{ role?: string; content?: string }>;
          };
          const userContent = (body.messages ?? [])
            .filter((m) => m.role === 'user')
            .map((m) => m.content ?? '')
            .join('\n');
          const isTight = userContent.includes('session:tight');

          if (isTight) {
            tightCalls += 1;
            const callNum = tightCalls;
            const promptTokens = 200;
            const completionTokens = callNum === 1 ? 50 : 100;
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                id: `cmpl_tight_${callNum}`,
                object: 'chat.completion',
                choices: [
                  {
                    index: 0,
                    finish_reason: 'tool_calls',
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: `tc_tight_${callNum}`,
                          type: 'function',
                          function: {
                            name: 'budget_echo_tool',
                            arguments: JSON.stringify({ step: `tight-${callNum}` }),
                          },
                        },
                      ],
                    },
                  },
                ],
                usage: {
                  prompt_tokens: promptTokens,
                  completion_tokens: completionTokens,
                  total_tokens: promptTokens + completionTokens,
                },
              }),
            );
            return;
          }

          generousCalls += 1;
          const callNum = generousCalls;
          const isFinal = callNum >= 3;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              id: `cmpl_gen_${callNum}`,
              object: 'chat.completion',
              choices: [
                {
                  index: 0,
                  finish_reason: isFinal ? 'stop' : 'tool_calls',
                  message: isFinal
                    ? { role: 'assistant', content: 'generous session completed' }
                    : {
                        role: 'assistant',
                        content: null,
                        tool_calls: [
                          {
                            id: `tc_gen_${callNum}`,
                            type: 'function',
                            function: {
                              name: 'budget_echo_tool',
                              arguments: JSON.stringify({ step: `gen-${callNum}` }),
                            },
                          },
                        ],
                      },
                },
              ],
              usage: {
                prompt_tokens: 400,
                completion_tokens: 100,
                total_tokens: 500,
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockOpenAiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockOpenAiServer failed to bind');
    }

    const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
    const prevModelId = process.env.NEEKO_CODING_MODEL_ID;
    process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
    process.env.NEEKO_CODING_MODEL_ID = 'openai/gpt-4o-mini-2024-07-18';

    const wsRoot = path.join(tmpDir, 'conc-budget-ws');
    const dbPath = path.join(tmpDir, 'conc-budget-sessions.sqlite');
    const echoTool = defineTool({
      name: 'budget_echo_tool',
      description: 'Deterministic tool for concurrent multi-turn budget isolation test.',
      parameters: obj({ step: str() }),
      execute: async (args) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return {
          output: [{ type: 'text', text: `done:${args.step}` }],
        };
      },
    });
    const echoExt = defineExtension({
      name: 'conc-budget-echo-ext',
      tools: [echoTool as unknown as ToolRegistration],
    });

    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      extraExtensions: [echoExt],
      enableCodingTools: false,
    });

    try {
      await Promise.all([
        driver.startSession({
          sessionId: 'sess_conc_tight',
          prompt: 'session:tight run multi-turn tool loop',
          budgetUsd: 0.0001,
        }),
        driver.startSession({
          sessionId: 'sess_conc_generous',
          prompt: 'session:generous run multi-turn tool loop',
          budgetUsd: 0.05,
        }),
      ]);

      await waitUntilAsync(async () => {
        const [tightSnap, genSnap] = await Promise.all([
          driver.getSession('sess_conc_tight'),
          driver.getSession('sess_conc_generous'),
        ]);
        return tightSnap?.status === 'failed' && genSnap?.status === 'exited';
      }, 10_000);

      await new Promise((resolve) => setTimeout(resolve, 150));

      const tightSnap = await driver.getSession('sess_conc_tight');
      const genSnap = await driver.getSession('sess_conc_generous');

      expect(tightSnap?.status).toBe('failed');
      expect(tightSnap?.error).toBe('budget_exceeded');
      expect(tightSnap?.usage.costUsdMicros).toBe(150);
      expect(tightCalls).toBe(2);

      expect(genSnap?.status).toBe('exited');
      expect(genSnap?.exitCode).toBe(0);
      expect(genSnap?.error).toBeNull();
      expect(genSnap?.usage.costUsdMicros).toBe(360);
      expect(generousCalls).toBe(3);
    } finally {
      await driver.close();
      await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
      if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
      else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
      if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
      else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
    }
  });

  it('aborts underlying pi-durable conversation on direct rejection signal with zero extra LLM turns', async () => {
    let completionCalls = 0;
    const mockOpenAiServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        completionCalls += 1;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          if (completionCalls === 1) {
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: 'tool_calls',
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: 'call_reject_abort_1',
                          type: 'function',
                          function: {
                            name: 'bash',
                            arguments: JSON.stringify({ command: 'git push origin main' }),
                          },
                        },
                      ],
                    },
                  },
                ],
                usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: 'stop',
                  message: { content: 'unexpected second turn after rejection' },
                },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockOpenAiServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockOpenAiServer failed to bind');
    }

    const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
    const prevModelId = process.env.NEEKO_CODING_MODEL_ID;
    process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
    process.env.NEEKO_CODING_MODEL_ID = 'gpt-4o-mini';

    const wsRoot = path.join(tmpDir, 'reject-abort-ws');
    const dbPath = path.join(tmpDir, 'reject-abort', 'sessions.sqlite');
    const driver = new PiDurableSessionDriver({
      dbPath,
      workspaceRoot: wsRoot,
      enableCodingTools: true,
    });

    try {
      await driver.startSession({
        sessionId: 'sess_direct_reject_abort',
        prompt: 'push to main',
      });

      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_direct_reject_abort');
        return snap?.status === 'waiting_approval' && Boolean(snap.pendingApproval?.approvalId);
      }, 8_000);

      const parkedSnap = await driver.getSession('sess_direct_reject_abort');
      const delivered = await driver.deliverApprovalSignal(
        'sess_direct_reject_abort',
        parkedSnap!.pendingApproval!.approvalId,
        'rejected',
        'unsafe push to main',
      );
      expect(delivered).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 200));

      const finalSnap = await driver.getSession('sess_direct_reject_abort');
      expect(finalSnap?.status).toBe('cancelled');
      expect(finalSnap?.summary).toContain('unsafe push to main');
      expect(finalSnap?.tail).toContain('unsafe push to main');
      expect(completionCalls).toBe(1);

      const db = new DatabaseSync(resolveDriverIndexDbPath(dbPath));
      try {
        const row = db
          .prepare('SELECT status, summary FROM neeko_driver_sessions WHERE session_id = ?')
          .get('sess_direct_reject_abort') as { status: string; summary: string } | undefined;
        expect(row?.status).toBe('cancelled');
        expect(row?.summary).toContain('unsafe push to main');
      } finally {
        db.close();
      }
    } finally {
      await driver.close();
      await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
      if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
      else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
      if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
      else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
    }
  });

  it('T4: write/edit touching existing high-risk file patterns require approval while normal edits proceed', async () => {
    const wsRoot = path.join(tmpDir, 'ws-highrisk-write');
    await fsp.mkdir(path.join(wsRoot, 'nested'), { recursive: true });
    const securityFile = path.join(wsRoot, 'nested', 'security.ts');
    await fsp.writeFile(securityFile, 'export const guard = true;\n', 'utf8');
    const normalFile = path.join(wsRoot, 'notes.txt');

    const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
    const prevModelId = process.env.NEEKO_CODING_MODEL_ID;

    const withScenarioDriver = async <T,>(
      sessionId: string,
      toolName: 'write' | 'edit',
      toolArgs: Record<string, unknown>,
      run: (driver: PiDurableSessionDriver) => Promise<T>,
    ): Promise<T> => {
      let completionCalls = 0;
      const mockOpenAiServer = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/v1/chat/completions') {
          completionCalls += 1;
          req.resume();
          req.on('end', () => {
            res.writeHead(200, { 'content-type': 'application/json' });
            if (completionCalls === 1) {
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      finish_reason: 'tool_calls',
                      message: {
                        content: null,
                        tool_calls: [
                          {
                            id: `call_t4_${sessionId}`,
                            type: 'function',
                            function: { name: toolName, arguments: JSON.stringify(toolArgs) },
                          },
                        ],
                      },
                    },
                  ],
                  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
                }),
              );
              return;
            }
            res.end(
              JSON.stringify({
                choices: [{ finish_reason: 'stop', message: { content: 'completed' } }],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
              }),
            );
          });
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve) => {
        mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = mockOpenAiServer.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('mockOpenAiServer failed to bind');
      }
      process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
      process.env.NEEKO_CODING_MODEL_ID = 'gpt-4o-mini';

      const driver = new PiDurableSessionDriver({
        dbPath: path.join(tmpDir, 't4-highrisk-write', `${sessionId}.sqlite`),
        workspaceRoot: wsRoot,
        enableCodingTools: true,
      });
      try {
        await driver.startSession({ sessionId, prompt: `T4 ${toolName}` });
        return await run(driver);
      } finally {
        await driver.close();
        await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
        if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
        else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
        if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
        else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
      }
    };

    // 1) `write` to a high-risk file pattern must park for approval, then apply after approval.
    await withScenarioDriver(
      'sess_t4_write_security',
      'write',
      { path: path.join(wsRoot, 'nested', 'security.ts'), content: 'export const guard = false;\n' },
      async (driver) => {
        await waitUntilAsync(async () => {
          const snap = await driver.getSession('sess_t4_write_security');
          return snap?.status === 'waiting_approval' || snap?.status === 'exited';
        }, 8_000);
        const parked = await driver.getSession('sess_t4_write_security');
        expect(parked?.status).toBe('waiting_approval');
        expect(parked?.pendingApproval?.actionType).toBe('security.core_touch');
        expect(parked?.pendingApproval?.riskLevel).toBe('high');
        expect(parked?.pendingApproval?.target).toContain('security.ts');

        const approved = await driver.deliverApprovalSignal(
          'sess_t4_write_security',
          parked!.pendingApproval!.approvalId,
          'approved',
        );
        expect(approved).toBe(true);
        await waitUntilAsync(async () => {
          const snap = await driver.getSession('sess_t4_write_security');
          return snap?.status === 'exited';
        }, 8_000);
        expect(await fsp.readFile(securityFile, 'utf8')).toBe('export const guard = false;\n');
      },
    );

    // 2) `edit` to a high-risk file pattern (relative path) must also require approval.
    await withScenarioDriver(
      'sess_t4_edit_security',
      'edit',
      {
        path: 'nested/security.ts',
        edits: [{ oldText: 'guard = true', newText: 'guard = true' }],
      },
      async (driver) => {
        await waitUntilAsync(async () => {
          const snap = await driver.getSession('sess_t4_edit_security');
          return snap?.status === 'waiting_approval' || snap?.status === 'exited';
        }, 8_000);
        const parked = await driver.getSession('sess_t4_edit_security');
        expect(parked?.status).toBe('waiting_approval');
        expect(parked?.pendingApproval?.actionType).toBe('security.core_touch');
        expect(parked?.pendingApproval?.target).toContain('security.ts');
      },
    );

    // 3) Ordinary `write` and `edit` must NOT require approval.
    await withScenarioDriver(
      'sess_t4_write_normal',
      'write',
      { path: path.join(wsRoot, 'notes.txt'), content: 'ordinary note\n' },
      async (driver) => {
        await waitUntilAsync(async () => {
          const snap = await driver.getSession('sess_t4_write_normal');
          return snap?.status === 'exited' || snap?.status === 'waiting_approval';
        }, 8_000);
        const snap = await driver.getSession('sess_t4_write_normal');
        expect(snap?.status).toBe('exited');
        expect(snap?.pendingApproval).toBeNull();
        expect(await fsp.readFile(normalFile, 'utf8')).toBe('ordinary note\n');
      },
    );

    await withScenarioDriver(
      'sess_t4_edit_normal',
      'edit',
      { path: normalFile, edits: [{ oldText: 'ordinary note', newText: 'ordinary edit' }] },
      async (driver) => {
        await waitUntilAsync(async () => {
          const snap = await driver.getSession('sess_t4_edit_normal');
          return snap?.status === 'exited' || snap?.status === 'waiting_approval';
        }, 8_000);
        const snap = await driver.getSession('sess_t4_edit_normal');
        expect(snap?.status).toBe('exited');
        expect(snap?.pendingApproval).toBeNull();
        expect(await fsp.readFile(normalFile, 'utf8')).toBe('ordinary edit\n');
      },
    );
  });

  it('R2-NEW-16: concurrent approval-gated tool calls retain distinct pending approval slots', async () => {
    const clock = createFixedClock('2026-12-13T11:00:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-parallel-approvals');
    let sideEffects = 0;
    const driver = createTestDurableDriver({
      dbPath: path.join(tmpDir, 'pi-state-parallel', 'sessions.sqlite'),
      workspaceRoot: wsRoot,
      requireApproval: true,
      parallelApprovalCalls: 2,
      stepDelayMs: 10,
      onSideEffect: () => {
        sideEffects += 1;
      },
    });
    try {
      await driver.startSession({
        sessionId: 'sess_parallel_approvals',
        prompt: 'run two approval-gated calls in parallel',
      });

      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_parallel_approvals');
        return (snap?.pendingApprovals?.length ?? 0) === 2;
      }, 8_000);

      const parked = await driver.getSession('sess_parallel_approvals');
      expect(parked?.status).toBe('waiting_approval');
      const approvals = parked?.pendingApprovals ?? [];
      expect(approvals).toHaveLength(2);
      expect(new Set(approvals.map((a) => a.approvalId)).size).toBe(2);
      expect(new Set(approvals.map((a) => a.signalKey)).size).toBe(2);
      expect(parked?.pendingApproval?.approvalId).toBe(approvals[0]?.approvalId);

      // Persisted as a multi-slot JSON array (reloadable on restart).
      const rawDb = new DatabaseSync(resolveDriverIndexDbPath(path.join(tmpDir, 'pi-state-parallel', 'sessions.sqlite')));
      try {
        const row = rawDb
          .prepare('SELECT pending_approval_json FROM neeko_driver_sessions WHERE session_id = ?')
          .get('sess_parallel_approvals') as { pending_approval_json: string | null } | undefined;
        const persisted = JSON.parse(row?.pending_approval_json ?? '[]') as Array<{ approvalId: string }>;
        expect(Array.isArray(persisted)).toBe(true);
        expect(persisted.map((p) => p.approvalId)).toEqual(approvals.map((a) => a.approvalId));
      } finally {
        rawDb.close();
      }

      // Approve the first call: the second slot must remain parked, not be lost.
      const firstDelivered = await driver.deliverApprovalSignal(
        'sess_parallel_approvals',
        approvals[0]!.approvalId,
        'approved',
      );
      expect(firstDelivered).toBe(true);
      const afterFirst = await driver.getSession('sess_parallel_approvals');
      expect(afterFirst?.pendingApprovals?.map((a) => a.approvalId)).toEqual([approvals[1]!.approvalId]);
      expect(afterFirst?.pendingApproval?.approvalId).toBe(approvals[1]!.approvalId);

      const secondDelivered = await driver.deliverApprovalSignal(
        'sess_parallel_approvals',
        approvals[1]!.approvalId,
        'approved',
      );
      expect(secondDelivered).toBe(true);
      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_parallel_approvals');
        return snap?.status === 'exited';
      }, 8_000);

      const finalSnap = await driver.getSession('sess_parallel_approvals');
      expect(finalSnap?.pendingApproval).toBeNull();
      expect(finalSnap?.pendingApprovals ?? []).toHaveLength(0);
      expect(sideEffects).toBe(2);

      // Unknown/stale approval id is rejected without touching the queue.
      expect(
        await driver.deliverApprovalSignal('sess_parallel_approvals', 'appr_stale', 'approved'),
      ).toBe(false);
    } finally {
      await driver.close();
    }
  });

  it('R2-NEW-16: rejecting one of two concurrent approval slots cancels session and invalidates the other slot', async () => {
    const clock = createFixedClock('2026-12-13T11:05:00.000Z');
    let sideEffects = 0;
    const driver = createTestDurableDriver({
      dbPath: path.join(tmpDir, 'pi-state-parallel-reject', 'sessions.sqlite'),
      workspaceRoot: path.join(tmpDir, 'ws-parallel-reject'),
      requireApproval: true,
      parallelApprovalCalls: 2,
      stepDelayMs: 10,
      onSideEffect: () => {
        sideEffects += 1;
      },
    });
    try {
      await driver.startSession({
        sessionId: 'sess_parallel_reject',
        prompt: 'run two approval-gated calls, reject first',
      });
      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_parallel_reject');
        return (snap?.pendingApprovals?.length ?? 0) === 2;
      }, 8_000);
      const parked = await driver.getSession('sess_parallel_reject');
      const [first, second] = parked!.pendingApprovals!;

      expect(
        await driver.deliverApprovalSignal(
          'sess_parallel_reject',
          first!.approvalId,
          'rejected',
          'owner rejected one parallel call',
        ),
      ).toBe(true);
      const cancelled = await driver.getSession('sess_parallel_reject');
      expect(cancelled?.status).toBe('cancelled');
      expect(cancelled?.pendingApproval).toBeNull();
      expect(cancelled?.pendingApprovals ?? []).toHaveLength(0);
      // The second slot is no longer deliverable after cancellation.
      expect(
        await driver.deliverApprovalSignal('sess_parallel_reject', second!.approvalId, 'approved'),
      ).toBe(false);
      expect(sideEffects).toBe(0);
    } finally {
      await driver.close();
    }
  });

  it('R2-NEW-16: legacy single-object pending_approval_json hydrates as one pending slot', async () => {
    const dbPath = path.join(tmpDir, 'pi-state-legacy-approval', 'sessions.sqlite');
    const driver = createTestDurableDriver({
      dbPath,
      workspaceRoot: path.join(tmpDir, 'ws-legacy-approval'),
      requireApproval: true,
      stepDelayMs: 10,
    });
    let approvalId = '';
    try {
      await driver.startSession({
        sessionId: 'sess_legacy_approval',
        prompt: 'single legacy approval',
      });
      await waitUntilAsync(async () => {
        const snap = await driver.getSession('sess_legacy_approval');
        return Boolean(snap?.pendingApproval?.approvalId);
      }, 8_000);
      const snap = await driver.getSession('sess_legacy_approval');
      approvalId = snap!.pendingApproval!.approvalId;
      expect(snap?.pendingApprovals).toHaveLength(1);
    } finally {
      await driver.close();
    }

    const rawDb = new DatabaseSync(resolveDriverIndexDbPath(dbPath));
    try {
      const row = rawDb
        .prepare('SELECT pending_approval_json FROM neeko_driver_sessions WHERE session_id = ?')
        .get('sess_legacy_approval') as { pending_approval_json: string | null } | undefined;
      const current = JSON.parse(row?.pending_approval_json ?? '[]') as Array<Record<string, unknown>>;
      expect(current).toHaveLength(1);
      // Rewrite as the legacy single-object shape written by pre-fix versions.
      rawDb
        .prepare('UPDATE neeko_driver_sessions SET pending_approval_json = ? WHERE session_id = ?')
        .run(JSON.stringify(current[0]), 'sess_legacy_approval');
    } finally {
      rawDb.close();
    }

    const reopened = createTestDurableDriver({
      dbPath,
      workspaceRoot: path.join(tmpDir, 'ws-legacy-approval'),
      requireApproval: true,
      stepDelayMs: 10,
    });
    try {
      const hydrated = await reopened.getSession('sess_legacy_approval');
      expect(hydrated?.status).toBe('waiting_approval');
      expect(hydrated?.pendingApproval?.approvalId).toBe(approvalId);
      expect(hydrated?.pendingApprovals?.map((a) => a.approvalId)).toEqual([approvalId]);
    } finally {
      await reopened.close();
    }
  });

  it('PREMERGE (AUD-21 x R2-NEW-16): missing submission on restart converges and clears all parallel approval slots', async () => {
    const dbPath = path.join(tmpDir, 'pi-state-aud21-r2new16', 'sessions.sqlite');
    const wsRoot = path.join(tmpDir, 'ws-aud21-r2new16');
    const sessionId = 'sess_aud21_r2new16';
    const d1 = createTestDurableDriver({ dbPath, workspaceRoot: wsRoot, requireApproval: true, parallelApprovalCalls: 2, stepDelayMs: 10 });
    let slotIds: string[] = [];
    try {
      await d1.startSession({ sessionId, prompt: 'two parallel approvals before restart' });
      await waitUntilAsync(async () => ((await d1.getSession(sessionId))?.pendingApprovals?.length ?? 0) === 2, 8_000);
      slotIds = ((await d1.getSession(sessionId))?.pendingApprovals ?? []).map((a) => a.approvalId);
      expect(slotIds).toHaveLength(2);
    } finally { await d1.close(); }
    const vdb = new DatabaseSync(dbPath);
    try {
      const c = vdb.prepare('SELECT id FROM neeko_conversations ORDER BY id DESC LIMIT 1').get() as { id: number } | undefined;
      if (c) vdb.prepare('DELETE FROM neeko_submissions WHERE conversation_id = ?').run(c.id);
    } finally { vdb.close(); }
    const d2 = createTestDurableDriver({ dbPath, workspaceRoot: wsRoot, requireApproval: true, parallelApprovalCalls: 2, stepDelayMs: 10 });
    try {
      const s2 = await d2.getSession(sessionId);
      expect(s2?.status).toBe('failed');
      expect(s2?.error).toBe('submission_not_found_after_restart');
      expect(s2?.pendingApproval).toBeNull();
      expect(s2?.pendingApprovals ?? []).toHaveLength(0);
      expect(await d2.deliverApprovalSignal(sessionId, slotIds[0]!, 'approved')).toBe(false);
      expect(await d2.deliverApprovalSignal(sessionId, slotIds[1]!, 'approved')).toBe(false);
    } finally { await d2.close(); }
    const rdb = new DatabaseSync(resolveDriverIndexDbPath(dbPath));
    try {
      const row = rdb.prepare('SELECT status, pending_approval_json FROM neeko_driver_sessions WHERE session_id = ?').get(sessionId) as { status: string; pending_approval_json: string | null } | undefined;
      expect(row?.status).toBe('failed');
      expect(row?.pending_approval_json).toBeNull();
    } finally { rdb.close(); }
  });
  it('forwards approval rejection note from JobManager to POST /sessions/:id/signal without premature /cancel race', async () => {
    const clock = createFixedClock('2026-12-14T08:00:00.000Z');
    const wsRoot = path.join(tmpDir, 'ws-reject-note');
    const stateDir = path.join(tmpDir, 'state-reject-note');
    const token = 'durable-flow-token-123456';
    let sideEffects = 0;
    const deliveredSignals: Array<{ decision: 'approved' | 'rejected'; reason?: string }> = [];
    let cancelCalls = 0;

    const driver = createTestDurableDriver({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      requireApproval: true,
      stepDelayMs: 20,
      onSideEffect: () => {
        sideEffects += 1;
      },
    });
    const origDeliver = driver.deliverApprovalSignal.bind(driver);
    driver.deliverApprovalSignal = async (sessionId, approvalId, decision, reason) => {
      deliveredSignals.push({ decision, ...(reason !== undefined ? { reason } : {}) });
      return origDeliver(sessionId, approvalId, decision, reason);
    };
    const origCancel = driver.cancelSession.bind(driver);
    driver.cancelSession = async (sessionId) => {
      cancelCalls += 1;
      return origCancel(sessionId);
    };

    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token,
      workspaceRoot: wsRoot,
      bin: process.execPath,
      driver,
    });

    try {
      const runner = new RemoteSandboxCodingRunner({
        baseUrl: worker.url,
        token,
        pollIntervalMs: 25,
        useDurableSessions: true,
      });
      const jm = new JobManager({
        hostId: 'sim-box-reject-note',
        runner,
        clock,
        stateDir,
        workspaceDir: wsRoot,
      });

      const sub = jm.submit({
        requestId: 'req_reject_note_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'attempt risky git push' },
      });

      await waitUntil(() => jm.getStatus(sub.jobId)?.status === 'waiting_approval');
      const approvalId = jm.getStatus(sub.jobId)?.approvalId;
      expect(approvalId).toBeTruthy();

      const ack = jm.resolveApproval(sub.jobId, approvalId!, 'rejected', '不要推送到主分支');
      expect(ack).toMatchObject({ accepted: true, status: 'cancelled' });

      await waitUntil(() => deliveredSignals.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(deliveredSignals).toEqual([
        { decision: 'rejected', reason: '不要推送到主分支' },
      ]);
      expect(cancelCalls).toBe(0);
      expect(sideEffects).toBe(0);

      const sandboxSnap = await driver.getSession(sub.jobId);
      expect(sandboxSnap?.status).toBe('cancelled');
      expect(sandboxSnap?.summary).toContain('不要推送到主分支');
      await jm.close();
    } finally {
      await worker.close();
    }
  });

  it('retries approved signal on next poll when POST /sessions/:id/signal returns HTTP 500 then 200', async () => {
    let signalAttempts = 0;
    let approvedDelivered = false;
    const receivedDecisions: Array<{ approvalId?: string; decision?: string; reason?: string }> = [];

    const mockWorker = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/sessions/job_signal_retry') {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (!approvedDelivered) {
          res.end(
            JSON.stringify({
              sessionId: 'job_signal_retry',
              status: 'waiting_approval',
              tail: '[waiting_approval] awaiting retryable signal',
              summary: 'approval needed',
              exitCode: null,
              artifactRefs: [],
              pendingApproval: {
                approvalId: 'appr_signal_retry_1',
                actionType: 'git.push',
                target: 'origin/main',
                summary: 'push changes',
                riskLevel: 'high',
              },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            sessionId: 'job_signal_retry',
            status: 'exited',
            tail: 'done',
            summary: 'completed after signal retry',
            exitCode: 0,
            artifactRefs: [],
            pendingApproval: null,
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/sessions/job_signal_retry/signal') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          signalAttempts += 1;
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            approvalId?: string;
            decision?: string;
            reason?: string;
          };
          receivedDecisions.push(body);
          if (signalAttempts === 1) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'transient_signal_failure' }));
            return;
          }
          approvedDelivered = true;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockWorker.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = mockWorker.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('mockWorker failed to bind');
    }

    const runner = new RemoteSandboxCodingRunner({
      baseUrl: `http://127.0.0.1:${addr.port}`,
      token: 'local-unit',
      pollIntervalMs: 20,
      useDurableSessions: true,
    });
    const controller = new AbortController();

    try {
      const result = await runner.attachToDurableSession({
        jobId: 'job_signal_retry',
        requestId: 'req_signal_retry',
        workspaceDir: tmpDir,
        logFilePath: path.join(tmpDir, 'job_signal_retry.log'),
        arguments: { prompt: 'retry approved signal after transient 500' },
        signal: controller.signal,
        emitProgress: async () => undefined,
        requestApproval: async () => ({ decision: 'approved', note: 'retry-ok' }),
      });

      expect(result.summary).toBe('completed after signal retry');
      expect(signalAttempts).toBe(2);
      expect(receivedDecisions).toEqual([
        { approvalId: 'appr_signal_retry_1', decision: 'approved', reason: 'retry-ok' },
        { approvalId: 'appr_signal_retry_1', decision: 'approved', reason: 'retry-ok' },
      ]);
    } finally {
      await new Promise<void>((resolve) => mockWorker.close(() => resolve()));
    }
  });
});
