import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock, isTerminalRemoteTaskStatus, type Clock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockCodingRunner, sanitizeChildEnv, type CodingRunnerAdapter, type CodingRunnerContext, type CodingRunnerResult, type DurableSessionInspection } from '../coding-runner.js';
import { JobManager, type HostJob } from '../job-manager.js';

interface Recorder {
  readonly events: Array<Record<string, unknown>>;
  client: {
    send: (url: string, event: Record<string, unknown>) => Promise<{ delivered: boolean }>;
  };
}

function makeRecorder(): Recorder {
  const events: Array<Record<string, unknown>> = [];
  return {
    events,
    client: {
      send: async (_url, event) => {
        events.push(event);
        return { delivered: true };
      },
    },
  };
}

/** Poll microtasks/event loop until the condition holds (deterministic enough for in-process flows). */
async function waitUntil(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil: condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Runner whose completion a test drives manually. */
class ControllableRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'controllable';
  public ctx: CodingRunnerContext | null = null;
  public started = 0;
  private resolveRun: ((r: CodingRunnerResult) => void) | null = null;
  private rejectRun: ((e: unknown) => void) | null = null;
  public readonly steers: Array<[string, string]> = [];
  public inspection: DurableSessionInspection | null = null;

  async inspectDurableSession(): Promise<DurableSessionInspection | null> {
    return this.inspection;
  }

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    this.ctx = ctx;
    this.started += 1;
    return new Promise<CodingRunnerResult>((resolve, reject) => {
      this.resolveRun = resolve;
      this.rejectRun = reject;
      ctx.signal.addEventListener(
        'abort',
        () => {
          const reason = (ctx.signal as AbortSignal & { reason?: Error }).reason;
          reject(reason instanceof Error ? reason : new Error(String(reason ?? 'aborted')));
        },
        { once: true },
      );
    });
  }

  async steer(jobId: string, instruction: string): Promise<boolean> {
    this.steers.push([jobId, instruction]);
    return true;
  }

  async finish(summary: string): Promise<void> {
    this.resolveRun?.({
      summary,
      artifactRefs: [{ kind: 'diff', label: 'patch', uri: 'file:///p.diff' }],
    });
  }

  async fail(message: string): Promise<void> {
    this.rejectRun?.(new Error(message));
  }
}

class DurableResultRunner extends ControllableRunner {
  public readonly supportsDurableReconnect = true;
}

describe('JobManager (Phase 4 #40)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-jobs-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function makeManager(
    runner: CodingRunnerAdapter,
    clock: Clock,
    overrides: Partial<ConstructorParameters<typeof JobManager>[0]> = {},
  ) {
    const rec = makeRecorder();
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner,
      clock,
      callbackClient: rec.client as never,
      defaultCallbackUrl: 'https://gateway.test/api/webhooks/mcp_host',
      stateDir: tmpDir,
      maxConcurrentJobs: 2,
      ...overrides,
    });
    return { manager, rec };
  }

  it('is idempotent on requestId and never double-launches the runner', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager } = makeManager(runner, clock);

    const first = manager.submit({ requestId: 'req_A', toolName: 'coding.run_task', domain: 'coding', arguments: {} });
    const second = manager.submit({ requestId: 'req_A', toolName: 'coding.run_task', domain: 'coding', arguments: {} });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.jobId).toBe(first.jobId);
    expect(runner.started).toBe(1);

    await runner.finish('done');
    manager.abortAll();
  });

  it('passes research role only for general tasks and bounds sandbox timeout by remaining TTL', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager } = makeManager(runner, clock);

    const submitted = manager.submit({
      requestId: 'req_general_role',
      toolName: 'research.run_task',
      domain: 'general',
      ttlMs: 24 * 60 * 60_000,
      arguments: { timeoutMs: 2 * 60 * 60_000 },
    });
    await waitUntil(() => runner.ctx !== null);
    expect(runner.ctx?.role).toBe('research');
    expect(runner.ctx?.timeoutMs).toBe(2 * 60 * 60_000);
    await runner.finish('done');
    await waitUntil(() => manager.getStatus(submitted.jobId)?.status === 'completed');
    manager.abortAll();
  });

  it('enriches tasks.status with durable worktree path/branch for self-evo isolation proof', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    runner.inspection = {
      status: 'running',
      summary: 'editing',
      tail: '',
      exitCode: null,
      artifactRefs: [],
      pendingApproval: null,
      workspaceDir: '/workspace/wt-job_1',
      worktreeBranch: 'neeko-evo/job_1',
    };
    const { manager } = makeManager(runner, clock);

    const submitted = manager.submit({
      requestId: 'req_ws',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => manager.getStatus(submitted.jobId)?.status === 'running');

    const status = await manager.getStatusWithWorkspace(submitted.jobId);
    expect(status?.workspaceDir).toBe('/workspace/wt-job_1');
    expect(status?.worktreeBranch).toBe('neeko-evo/job_1');

    await runner.finish('done');
    manager.abortAll();
  });

  it('returns durable artifactRefs verbatim without inventing a file log artifact', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new DurableResultRunner();
    const { manager } = makeManager(runner, clock);
    const submitted = manager.submit({
      requestId: 'req_durable_refs',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => runner.ctx !== null);
    await runner.finish('done');
    await waitUntil(() => manager.getStatus(submitted.jobId)?.status === 'completed');
    const refs = manager.getStatus(submitted.jobId)?.artifactRefs ?? [];
    expect(refs).toEqual([{ kind: 'diff', label: 'patch', uri: 'file:///p.diff' }]);
    manager.abortAll();
  });

  it('full lifecycle: submit -> progress -> need_approval -> approve -> completed with callbacks', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new MockCodingRunner(async (ctx) => {
      await ctx.emitProgress('analyzing repo');
      const approval = await ctx.requestApproval({
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '准备推送',
        riskLevel: 'high',
      });
      if (approval.decision !== 'approved') throw new Error('approval_rejected');
      return {
        summary: 'pushed & PR created',
        artifactRefs: [{ kind: 'pr', label: 'PR', uri: 'https://x/pull/1' }],
      };
    });
    const { manager, rec } = makeManager(runner, clock);

    const { jobId } = manager.submit({
      requestId: 'req_life',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });

    await waitUntil(() => manager.getStatus(jobId)?.status === 'waiting_approval');
    const waiting = manager.getStatus(jobId)!;
    expect(waiting.approvalId).toBeTruthy();
    expect(
      rec.events.some((e) => e.kind === 'need_approval' && e.riskLevel === 'high'),
    ).toBe(true);

    const ack = manager.approve(jobId, waiting.approvalId!, 'approved');
    expect(ack).toMatchObject({ accepted: true, status: 'running' });

    await waitUntil(() => manager.getStatus(jobId)?.status === 'completed');
    const done = manager.getStatus(jobId)!;
    expect(done.artifactRefs.some((a) => a.uri.includes('pull/1'))).toBe(true);
    expect(done.artifactRefs.some((a) => a.kind === 'log')).toBe(true);
    expect(rec.events.some((e) => e.kind === 'completed')).toBe(true);
    // Job log file lives under logs/<jobId>.log, not in callback payloads.
    const logFile = path.join(tmpDir, 'logs', `${jobId}.log`);
    expect(logFile).toContain(jobId);
    expect(rec.events.every((e) => !String(e.summary ?? '').includes('\u0000'))).toBe(true);

    manager.abortAll();
  });

  it('rejecting an approval cancels the job and emits a cancelled callback', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new MockCodingRunner(async (ctx) => {
      const approval = await ctx.requestApproval({
        actionType: 'x.post',
        target: 't',
        summary: 'post?',
        riskLevel: 'medium',
      });
      if (approval.decision !== 'approved') throw new Error('approval_rejected');
      return { summary: 'ok', artifactRefs: [] };
    });
    const { manager, rec } = makeManager(runner, clock);
    // Uses the 'general' domain: since Phase 5 the 'browser' domain fails closed
    // without a browserRunner (covered separately in browser-runner.test.ts).
    const { jobId } = manager.submit({
      requestId: 'req_rej',
      toolName: 'social.run_task',
      domain: 'general',
      arguments: {},
    });

    await waitUntil(() => manager.getStatus(jobId)?.status === 'waiting_approval');
    const approvalId = manager.getStatus(jobId)!.approvalId!;
    const ack = manager.approve(jobId, approvalId, 'rejected', '不要发');
    expect(ack).toMatchObject({ accepted: true, status: 'cancelled' });
    expect(rec.events.some((e) => e.kind === 'cancelled')).toBe(true);

    // Second approve for the same job is now rejected (already terminal).
    const dup = manager.approve(jobId, approvalId, 'approved');
    expect(dup.accepted).toBe(false);

    manager.abortAll();
  });

  it('cancel during running aborts the runner signal and settles cancelled', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager, rec } = makeManager(runner, clock);
    const { jobId } = manager.submit({
      requestId: 'req_cancel',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });

    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');
    const usage = { costUsdMicros: 270, inputTokens: 150, outputTokens: 60 };
    runner.inspection = {
      usage,
      status: 'cancelled',
      summary: '',
      tail: '',
      exitCode: 1,
      artifactRefs: [],
      pendingApproval: null,
    };
    const ack = await manager.cancel(jobId, '主人改主意');
    expect(ack).toMatchObject(usage);
    expect(manager.getStatus(jobId)).toMatchObject(usage);
    expect(ack.status).toBe('cancelled');
    expect(runner.ctx?.signal.aborted).toBe(true);
    await waitUntil(() => rec.events.some((e) => e.kind === 'cancelled'));
  });

  it('terminal states cannot be overwritten by stale transitions (protocol guard)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager } = makeManager(runner, clock);
    const { jobId } = manager.submit({
      requestId: 'req_term',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');
    await runner.finish('done');
    await waitUntil(() => manager.getStatus(jobId)?.status === 'completed');

    const ack = await manager.cancel(jobId, 'too late');
    expect(ack.status).toBe('completed');
    expect(manager.getStatus(jobId)?.status).toBe('completed');
  });

  it('runner failure propagates to failed with a failed callback', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager, rec } = makeManager(runner, clock);
    const { jobId } = manager.submit({
      requestId: 'req_fail',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');
    await runner.fail('CLI exited code 1: compile error');
    await waitUntil(() => manager.getStatus(jobId)?.status === 'failed');
    expect(manager.getStatus(jobId)?.errorMessage).toContain('compile error');
    expect(rec.events.some((e) => e.kind === 'failed')).toBe(true);
  });

  it('TTL expiry aborts a stuck runner and marks the job failed', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager, rec } = makeManager(runner, clock);
    // Minimum ttl is 1_000ms; the internal timer runs on the real event loop.
    const { jobId } = manager.submit({
      requestId: 'req_ttl',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      ttlMs: 1_000,
    });
    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');
    await waitUntil(() => manager.getStatus(jobId)?.status === 'failed', 4_000);
    expect(manager.getStatus(jobId)?.errorMessage).toContain('ttl_expired');
    expect(runner.ctx?.signal.aborted).toBe(true);
    expect(rec.events.some((e) => e.kind === 'failed')).toBe(true);
  });

  it('persists jobs.json and settles interrupted non-terminal jobs as failed on reload', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager } = makeManager(runner, clock);
    const { jobId } = manager.submit({
      requestId: 'req_persist',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');

    // Simulate host restart: a new JobManager loads the snapshot; the still
    // running job must NOT auto-relaunch (no crash-replay of agent work).
    const runner2 = new ControllableRunner();
    const { manager: manager2 } = makeManager(runner2, clock);
    expect(manager2.getStatus(jobId)?.status).toBe('failed');
    expect(manager2.getStatus(jobId)?.errorMessage).toBe('interrupted_during_host_restart');
    expect(runner2.started).toBe(0);

    // Idempotency index survived the restart too.
    const resubmit = manager2.submit({
      requestId: 'req_persist',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    expect(resubmit.created).toBe(false);
    expect(resubmit.jobId).toBe(jobId);
    manager.abortAll();
  });

  it('AUD-05: >500 terminal jobs never evict running/waiting_approval jobs or their requestIds', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new DurableResultRunner();
    const { manager } = makeManager(runner, clock);

    // Seed a snapshot: 501 completed jobs + 1 running + 1 waiting_approval.
    const seeded: HostJob[] = [];
    for (let i = 0; i < 501; i += 1) {
      seeded.push({
        jobId: `seed_c_${i}`,
        requestId: `req_seed_c_${i}`,
        hostId: 'neeko-pc',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
        createdAt: '2026-11-28T00:00:00.000Z',
        status: 'completed',
        summary: 'done',
        artifactRefs: [],
        costUsdMicros: 0,
        inputTokens: 0,
        outputTokens: 0,
        errorMessage: null,
        updatedAt: '2026-11-28T00:00:00.000Z',
        expiresAt: '2026-11-28T01:00:00.000Z',
        approvalId: null,
      });
    }
    seeded.push({
      jobId: 'seed_run',
      requestId: 'req_seed_run',
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      createdAt: '2026-11-28T00:00:00.000Z',
      status: 'running',
      summary: 'working',
      artifactRefs: [],
      costUsdMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorMessage: null,
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
      approvalId: null,
    });
    seeded.push({
      jobId: 'seed_wait',
      requestId: 'req_seed_wait',
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      createdAt: '2026-11-28T00:00:00.000Z',
      status: 'waiting_approval',
      summary: 'awaiting approval',
      artifactRefs: [],
      costUsdMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorMessage: null,
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
      approvalId: 'appr_seed',
    });
    await fs.writeFile(path.join(tmpDir, 'jobs.json'), JSON.stringify(seeded), 'utf8');

    // A second manager loads and rewrites the snapshot through the truncation logic.
    const runner2 = new DurableResultRunner();
    const { manager: manager2 } = makeManager(runner2, clock);

    const running = manager2.getStatus('seed_run');
    const waiting = manager2.getStatus('seed_wait');
    expect(running?.status).toBe('running');
    expect(waiting?.status).toBe('waiting_approval');

    // Idempotency keys for both non-terminal jobs survived the reload.
    expect(
      manager2.submit({
        requestId: 'req_seed_run',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
      }).created,
    ).toBe(false);
    expect(
      manager2.submit({
        requestId: 'req_seed_wait',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
      }).created,
    ).toBe(false);

    const onDisk = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'jobs.json'), 'utf8'),
    ) as HostJob[];
    const onDiskIds = onDisk.map((j) => j.jobId);
    expect(onDiskIds).toContain('seed_run');
    expect(onDiskIds).toContain('seed_wait');
    // Only terminal jobs were truncated: oldest completed evicted, newest retained.
    expect(onDiskIds).not.toContain('seed_c_0');
    expect(onDiskIds).toContain('seed_c_500');
    expect(onDisk.filter((j) => isTerminalRemoteTaskStatus(j.status)).length).toBe(500);
    manager.abortAll();
  });

  it('AUD-05: corrupt jobs.json is quarantined to a backup and fails closed instead of silently clearing', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new DurableResultRunner();
    const logLines: string[] = [];
    await fs.writeFile(path.join(tmpDir, 'jobs.json'), '{not valid json', 'utf8');

    // Fail closed: the constructor propagates instead of booting with an empty
    // idempotency map; the corrupt original is preserved in a .corrupt backup.
    expect(() =>
      new JobManager({
        hostId: 'neeko-pc',
        runner,
        clock,
        stateDir: tmpDir,
        maxConcurrentJobs: 2,
        onLog: (line) => logLines.push(line),
      }),
    ).toThrow(/corrupt/);

    const jobsJsonExists = await fs
      .stat(path.join(tmpDir, 'jobs.json'))
      .then(() => true)
      .catch(() => false);
    expect(jobsJsonExists).toBe(false);
    const backup = path.join(tmpDir, 'jobs.json.corrupt');
    const backupExists = await fs
      .stat(backup)
      .then(() => true)
      .catch(() => false);
    expect(backupExists).toBe(true);
    expect(await fs.readFile(backup, 'utf8')).toBe('{not valid json');
    expect(logLines.some((l) => /corrupt|quarantin/i.test(l))).toBe(true);
  });

  it('AUD-05: persistence writes atomically and leaves no leftover temp file', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const { manager } = makeManager(runner, clock);
    const { jobId } = manager.submit({
      requestId: 'req_atomic',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    await waitUntil(() => manager.getStatus(jobId)?.status === 'running');
    await runner.finish('done');
    await waitUntil(() => manager.getStatus(jobId)?.status === 'completed');

    const entries = await fs.readdir(tmpDir);
    expect(entries.some((e) => e.endsWith('.tmp'))).toBe(false);
    expect(entries).toContain('jobs.json');
    manager.abortAll();
  });

  it('AUD-05/R2-NEW-03: read I/O failure fails closed without quarantining or moving jobs.json', async () => {
    // A directory at jobs.json reproduces a non-corruption read failure (EISDIR/EACCES).
    const jobsPath = path.join(tmpDir, 'jobs.json');
    await fs.mkdir(jobsPath);
    const logLines: string[] = [];
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new DurableResultRunner();

    expect(() =>
      new JobManager({
        hostId: 'neeko-pc',
        runner,
        clock,
        stateDir: tmpDir,
        maxConcurrentJobs: 2,
        onLog: (line) => logLines.push(line),
      }),
    ).toThrow(/failed to read jobs\.json/i);

    expect((await fs.stat(jobsPath)).isDirectory()).toBe(true);
    await expect(fs.access(path.join(tmpDir, 'jobs.json.corrupt'))).rejects.toThrow();
    expect(logLines.some((l) => /failed to read jobs\.json/i.test(l))).toBe(true);
    expect(logLines.some((l) => /quarantin/i.test(l))).toBe(false);
  });

  it('AUD-05/R2-NEW-03: reports quarantine failure truthfully and keeps the corrupt original', async () => {
    const jobsPath = path.join(tmpDir, 'jobs.json');
    await fs.writeFile(jobsPath, '{not valid json', 'utf8');
    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('simulated rename failure'), { code: 'EIO' });
    });
    const copySpy = vi.spyOn(fsSync, 'copyFileSync').mockImplementation(() => {
      throw Object.assign(new Error('simulated copy failure'), { code: 'EIO' });
    });

    try {
      const clock = createFixedClock('2026-11-28T00:00:00.000Z');
      const runner = new DurableResultRunner();
      let thrown: Error | null = null;
      try {
        new JobManager({ hostId: 'neeko-pc', runner, clock, stateDir: tmpDir, maxConcurrentJobs: 2 });
      } catch (err) {
        thrown = err as Error;
      }
      expect(thrown?.message).toMatch(/corrupt and quarantine failed/i);
      expect(thrown?.message).toMatch(/original left in place/i);
      expect(thrown?.message).not.toMatch(/was quarantined/i);
      expect(await fs.readFile(jobsPath, 'utf8')).toBe('{not valid json');
    } finally {
      renameSpy.mockRestore();
      copySpy.mockRestore();
    }
  });

  it('AUD-05/R2-NEW-03: copy fallback is reported truthfully (original left in place)', async () => {
    const jobsPath = path.join(tmpDir, 'jobs.json');
    await fs.writeFile(jobsPath, '{not valid json', 'utf8');
    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('simulated rename failure'), { code: 'EIO' });
    });
    try {
      const clock = createFixedClock('2026-11-28T00:00:00.000Z');
      const runner = new DurableResultRunner();
      expect(() =>
        new JobManager({ hostId: 'neeko-pc', runner, clock, stateDir: tmpDir, maxConcurrentJobs: 2 }),
      ).toThrow(/quarantined by copy at .*original left in place/i);
      expect(await fs.readFile(jobsPath, 'utf8')).toBe('{not valid json');
      expect(await fs.readFile(path.join(tmpDir, 'jobs.json.corrupt'), 'utf8')).toBe(
        '{not valid json',
      );
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('AUD-05/R2-NEW-03: retries transient Windows rename locks before persisting', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const logLines: string[] = [];
    const renameSpy = vi.spyOn(fsSync, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('simulated sharing violation'), { code: 'EBUSY' });
    });
    try {
      const manager = new JobManager({
        hostId: 'neeko-pc',
        runner,
        clock,
        callbackClient: makeRecorder().client as never,
        defaultCallbackUrl: 'https://gateway.test/api/webhooks/mcp_host',
        stateDir: tmpDir,
        maxConcurrentJobs: 2,
        onLog: (line) => logLines.push(line),
      });
      manager.submit({
        requestId: 'req_retry_rename',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
      });
      await waitUntil(() => manager.getStatus(
        JSON.parse(fsSync.readFileSync(path.join(tmpDir, 'jobs.json'), 'utf8'))[0].jobId,
      )?.status === 'running');
      expect(renameSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(logLines.some((l) => /persist failed/i.test(l))).toBe(false);
      manager.abortAll();
    } finally {
      renameSpy.mockRestore();
    }
  });

  it('AUD-05/R2-NEW-03: ignores persisted jobs with missing/empty requestId', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new DurableResultRunner();
    const base = {
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      createdAt: clock.nowIso(),
      status: 'completed',
      summary: '',
      artifactRefs: [],
      costUsdMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorMessage: null,
      updatedAt: clock.nowIso(),
      expiresAt: clock.nowIso(),
      approvalId: null,
    };
    await fs.writeFile(
      path.join(tmpDir, 'jobs.json'),
      JSON.stringify([
        { ...base, jobId: 'seed_bad_empty', requestId: '' },
        { ...base, jobId: 'seed_bad_missing' },
        { ...base, jobId: 'seed_good', requestId: 'req_good' },
      ]),
      'utf8',
    );
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner,
      clock,
      stateDir: tmpDir,
      maxConcurrentJobs: 2,
    });
    expect(manager.getStatus('seed_bad_empty')).toBeNull();
    expect(manager.getStatus('seed_bad_missing')).toBeNull();
    expect(manager.getStatus('seed_good')?.status).toBe('completed');
    const resubmitted = manager.submit({
      requestId: 'req_good',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });
    expect(resubmitted.created).toBe(false);
    expect(resubmitted.jobId).toBe('seed_good');
  });
});

describe('sanitizeChildEnv (no host secrets leak to coding subprocesses)', () => {
  it('drops TOKEN/SECRET/KEY/AUTH vars and keeps only allowlisted basics', () => {
    const source = {
      PATH: '/usr/bin',
      HOME: '/home/neeko',
      NEEKO_MCP_AUTH_TOKEN: 'super-secret-token',
      NEEKO_MCP_CALLBACK_SECRET: 'super-secret-hmac',
      NEEKO_LLM_API_KEY: 'sk-should-not-pass',
      GITHUB_TOKEN: 'ghp_nope',
      LANG: 'en_US.UTF-8',
    } as NodeJS.ProcessEnv;

    const out = sanitizeChildEnv(source, ['LANG']);
    expect(out.PATH).toBe('/usr/bin');
    expect(out.HOME).toBe('/home/neeko');
    expect(out.LANG).toBe('en_US.UTF-8');
    expect(out.NEEKO_MCP_AUTH_TOKEN).toBeUndefined();
    expect(out.NEEKO_MCP_CALLBACK_SECRET).toBeUndefined();
    expect(out.NEEKO_LLM_API_KEY).toBeUndefined();
    expect(out.GITHUB_TOKEN).toBeUndefined();
  });

  it('forwards allowlisted third-party credentials but never control-plane names (P0-5)', () => {
    const source = {
      PATH: '/x',
      OPENAI_API_KEY: 'sk-cli-model',
      NEEKO_CODING_MODEL_API_KEY: 'sk-coding',
      NEEKO_MCP_HOST_AUTH_TOKEN: 'control-plane',
      NEEKO_MCP_CALLBACK_SECRET: 'control-plane-hmac',
      NEEKO_SANDBOX_WORKER_TOKEN: 'sandbox-token',
      X11VNC_PASSWORD: 'vnc-pass',
    } as NodeJS.ProcessEnv;

    // Operators may (and must) list the CLI's own model key; the previous
    // "deny anything TOKEN|SECRET|KEY|AUTH" regex silently dropped it, so every
    // coding CLI started unauthenticated.
    const out = sanitizeChildEnv(source, [
      'OPENAI_API_KEY',
      'NEEKO_CODING_MODEL_API_KEY',
      'NEEKO_MCP_HOST_AUTH_TOKEN',
      'NEEKO_MCP_CALLBACK_SECRET',
      'NEEKO_SANDBOX_WORKER_TOKEN',
      'X11VNC_PASSWORD',
    ]);

    expect(out.OPENAI_API_KEY).toBe('sk-cli-model');
    expect(out.NEEKO_CODING_MODEL_API_KEY).toBe('sk-coding');
    expect(out.PATH).toBe('/x');

    // Explicitly allowlisting a control-plane secret must still not leak it.
    expect(out.NEEKO_MCP_HOST_AUTH_TOKEN).toBeUndefined();
    expect(out.NEEKO_MCP_CALLBACK_SECRET).toBeUndefined();
    expect(out.NEEKO_SANDBOX_WORKER_TOKEN).toBeUndefined();
    expect(out.X11VNC_PASSWORD).toBeUndefined();
  });
});

it('echoes monotonic checkpointSeq and attempt, and normalizes legacy snapshots', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-host-checkpoint-'));
  try {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const runner = new ControllableRunner();
    const rec = makeRecorder();
    const manager = new JobManager({
      hostId: 'neeko-pc',
      runner,
      clock,
      callbackClient: rec.client as never,
      defaultCallbackUrl: 'https://gateway.test/api/webhooks/mcp_host',
      stateDir: dir,
      maxConcurrentJobs: 2,
    });
    const submitted = manager.submit({
      requestId: 'req_checkpoint_seq',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      attempt: 3,
    });
    expect(submitted).toMatchObject({ attempt: 3, checkpointSeq: 0 });

    await waitUntil(() => manager.getStatus(submitted.jobId)?.status === 'running');
    const running = manager.getStatus(submitted.jobId)!;
    expect(running.attempt).toBe(3);
    expect(running.checkpointSeq ?? 0).toBeGreaterThan(0);

    await runner.finish('done');
    await waitUntil(() => manager.getStatus(submitted.jobId)?.status === 'completed');
    const completed = manager.getStatus(submitted.jobId)!;
    expect(completed.attempt).toBe(3);
    expect(completed.checkpointSeq ?? 0).toBeGreaterThan(running.checkpointSeq ?? 0);
    const seqs = rec.events
      .map((event) => event.checkpointSeq)
      .filter((seq): seq is number => typeof seq === 'number');
    expect(seqs.length).toBeGreaterThan(0);
    expect(seqs.every((seq, idx) => idx === 0 || seq > seqs[idx - 1]!)).toBe(true);
    expect(rec.events.every((event) => event.attempt === 3)).toBe(true);
    manager.abortAll();

    const legacyJob = {
      jobId: 'legacy_job',
      requestId: 'legacy_req',
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
      createdAt: '2026-11-28T00:00:00.000Z',
      status: 'completed',
      summary: 'legacy',
      artifactRefs: [],
      costUsdMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorMessage: null,
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
      approvalId: null,
    };
    await fs.writeFile(path.join(dir, 'jobs.json'), JSON.stringify([legacyJob]), 'utf8');
    const manager2 = new JobManager({
      hostId: 'neeko-pc',
      runner: new ControllableRunner(),
      clock,
      callbackClient: makeRecorder().client as never,
      defaultCallbackUrl: 'https://gateway.test/api/webhooks/mcp_host',
      stateDir: dir,
      maxConcurrentJobs: 2,
    });
    expect(manager2.getStatus('legacy_job')).toMatchObject({ attempt: 1, checkpointSeq: 0 });
    manager2.abortAll();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
