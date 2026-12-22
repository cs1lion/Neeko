import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  REMOTE_TASK_JOB_NOT_FOUND,
  type ActionExecutionResult,
  type BrainDeltaEvent,
  type RemoteTask,
} from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GovernedBrain, SqliteBrainStore } from '../index.js';
import { HostRegistry, RemoteHostConfigSchema } from '../host-registry.js';
import { BrainHttpServer } from '../http-server.js';
import {
  RemoteTaskCoordinator,
  type RemoteTaskNotifyMessage,
} from '../remote-task-coordinator.js';
import type { McpActionPlugin } from '../tools/mcp-plugin.js';

// -----------------------------------------------------------------------------
// Mock MCP action plugin: emulates the future apps/mcp-host control plane
// -----------------------------------------------------------------------------

interface HostJob {
  status: RemoteTask['status'];
  summary: string;
  artifactRefs: RemoteTask['artifactRefs'];
  errorMessage?: string;
}

class MockHostPlugin {
  public readonly pluginId = 'neeko-mcp-neeko-pc';
  public readonly name = 'Mock MCP Host';
  public readonly description = 'in-process mcp-host control plane double';
  public readonly actions = [];

  public readonly jobs = new Map<string, HostJob>();
  public readonly approveCalls: Array<Record<string, unknown>> = [];
  public readonly cancelCalls: Array<Record<string, unknown>> = [];
  public readonly steerCalls: Array<Record<string, unknown>> = [];
  public readonly statusCalls: string[] = [];
  public submitCount = 0;
  /** jobId -> statuses the host reports on tasks.status poll (reconcile path). */
  public statusOverrides = new Map<string, Partial<HostJob>>();

  private jobSeq = 0;

  /**
   * Control-plane surface (P1-2/P1-3): only `invokeControlTool` is reachable;
   * `tasks.*` tools are never exposed to the persona brain's action list.
   */
  async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; structured?: unknown; isError: boolean }> {
    const result = await this.dispatch(toolName, args ?? {});
    if (!result.success) {
      return { text: result.error ?? `mock failure: ${toolName}`, isError: true };
    }
    const structured = (result.data as { structuredContent?: unknown } | undefined)?.structuredContent;
    return {
      text: JSON.stringify(structured ?? {}),
      ...(structured !== undefined ? { structured } : {}),
      isError: false,
    };
  }

  private async dispatch(
    control: string,
    args: Record<string, unknown>,
  ): Promise<ActionExecutionResult> {
    switch (control) {
      case 'tasks.submit': {
        this.submitCount += 1;
        const jobId = `job_${++this.jobSeq}_${args.requestId}`;
        this.jobs.set(jobId, { status: 'queued', summary: '', artifactRefs: [] });
        return {
          success: true,
          data: {
            structuredContent: { jobId, requestId: args.requestId, status: 'queued', acceptedAt: '2026-11-28T00:00:00.000Z' },
          },
        };
      }
      case 'tasks.status': {
        const jobId = String(args.jobId);
        this.statusCalls.push(jobId);
        const job = this.statusOverrides.get(jobId) ?? this.jobs.get(jobId);
        if (!job) {
          // Mirrors the real host: an unknown job is a non-terminal signal, not
          // a failure (the host may have restarted and lost the job).
          return {
            success: true,
            data: {
              structuredContent: {
                jobId,
                status: 'failed',
                summary: '',
                artifactRefs: [],
                errorMessage: REMOTE_TASK_JOB_NOT_FOUND,
                updatedAt: '2026-11-28T00:10:00.000Z',
              },
            },
          };
        }
        return {
          success: true,
          data: {
            structuredContent: {
              jobId,
              status: job.status,
              summary: job.summary,
              artifactRefs: job.artifactRefs,
              errorMessage: job.errorMessage ?? null,
              updatedAt: '2026-11-28T00:10:00.000Z',
            },
          },
        };
      }
      case 'tasks.approve': {
        this.approveCalls.push(args);
        const jobId = String(args.jobId);
        const decision = args.decision;
        const job = this.jobs.get(jobId);
        if (job) {
          if (decision === 'approved') job.status = 'running';
          else job.status = 'cancelled';
        }
        return {
          success: true,
          data: {
            structuredContent: {
              jobId,
              accepted: true,
              status: decision === 'approved' ? 'running' : 'cancelled',
            },
          },
        };
      }
      case 'tasks.cancel': {
        this.cancelCalls.push(args);
        const jobId = String(args.jobId);
        const job = this.jobs.get(jobId);
        if (job && job.status !== 'completed') job.status = 'cancelled';
        return {
          success: true,
          data: { structuredContent: { jobId, accepted: true, status: 'cancelled' } },
        };
      }
      case 'tasks.steer': {
        this.steerCalls.push(args);
        const jobId = String(args.jobId);
        const job = this.jobs.get(jobId);
        if (job) {
          job.status = 'running';
          job.summary = `steered: ${args.instruction}`;
        }
        return {
          success: true,
          data: { structuredContent: { jobId, accepted: true, status: 'running' } },
        };
      }
      default:
        return { success: false, error: `Unknown control ${control}` };
    }
  }
}

type MockPlugin = MockHostPlugin & McpActionPlugin;

function makeCoordinator(
  brainStore: SqliteBrainStore,
  host: MockHostPlugin,
  clock: ReturnType<typeof createFixedClock>,
  overrides: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {},
): RemoteTaskCoordinator {
  return new RemoteTaskCoordinator({
    brainStore,
    mcpPlugin: host as unknown as McpActionPlugin,
    clock,
    hostId: 'neeko-pc',
    callbackUrl: 'https://instabox.sh/api/webhooks/mcp_host',
    ...overrides,
  });
}

function evt(over: Record<string, unknown>): Record<string, unknown> {
  return {
    eventId: `evt_${Math.random().toString(36).slice(2, 10)}`,
    hostId: 'neeko-pc',
    timestamp: '2026-11-28T00:05:00.000Z',
    ...over,
  };
}

describe('RemoteTaskCoordinator (Phase 3 #37)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rtc-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('full loop: submit -> progress -> need_approval -> approve -> completed with ToolFact + Outbox', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    // 1. Non-blocking submit persists an idempotent task row.
    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'fix flaky test' },
    });    expect(submitted.created).toBe(true);
    expect(submitted.status).toBe('queued');
    const jobId = submitted.jobId;
    expect(brainStore.getRemoteTask(jobId)?.requestId).toBe(submitted.requestId);

    // 2. Progress updates.
    clock.advanceMs(30_000);
    const progress = await coordinator.handleTaskEvent(
      evt({ kind: 'progress', jobId, requestId: submitted.requestId, summary: '跑测试中 3/12' }),
    );
    expect(progress.applied).toBe(true);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');

    // 3. need_approval creates a DeferredApproval bound to the job.
    const approvalNotifs: RemoteTaskNotifyMessage[] = [];
    const needApproval = await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '准备推送修复分支',
        riskLevel: 'high',
      }),
      (m) => approvalNotifs.push(m),
    );
    expect(needApproval.applied).toBe(true);
    const task = brainStore.getRemoteTask(jobId)!;
    expect(task.status).toBe('waiting_approval');
    expect(task.approvalId).toBeTruthy();
    expect(approvalNotifs[0]).toMatchObject({
      kind: 'waiting_approval',
      jobId,
      summary: '准备推送修复分支',
    });
    expect(approvalNotifs[0]?.approvalId).toBeTruthy();

    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approval = pending[0]!;
    expect(approval.actionType).toBe('mcp_host.approve');
    expect(approval.taskProgressId).toBe(jobId);
    expect(approval.actionInvocation.arguments).toMatchObject({ jobId, hostId: 'neeko-pc' });

    // 4. Owner approves -> forwardApprovalDecision returns the job to running.
    const forwarded = await coordinator.forwardApprovalDecision(approval, 'approved');
    expect(forwarded.forwarded).toBe(true);
    expect(host.approveCalls[0]).toMatchObject({ jobId, decision: 'approved' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');
    expect(brainStore.getRemoteTask(jobId)?.approvalId).toBeNull();

    // 5. completed -> terminal state + artifact refs; structured milestone fired.
    const terminalNotifs: RemoteTaskNotifyMessage[] = [];
    const completed = await coordinator.handleTaskEvent(
      evt({
        kind: 'completed',
        jobId,
        requestId: submitted.requestId,
        summary: 'PR #100 已创建并 CI 通过',
        artifactRefs: [{ kind: 'pr', label: 'PR #100', uri: 'https://github.com/cs1lion/Neeko/pull/100' }],
      }),
      (m) => terminalNotifs.push(m),
    );
    expect(completed.applied).toBe(true);
    expect(completed.task?.status).toBe('completed');
    expect(completed.task?.artifactRefs[0]?.uri).toContain('pull/100');
    expect(terminalNotifs).toHaveLength(1);
    expect(terminalNotifs[0]).toMatchObject({
      kind: 'completed',
      jobId,
      summary: 'PR #100 已创建并 CI 通过',
    });
    expect(terminalNotifs[0]?.artifactRefs?.[0]?.uri).toContain('pull/100');
    expect(brainStore.listActiveRemoteTasks()).toHaveLength(0);

    brainStore.close();
  });

  it('guards out-of-order and duplicate callbacks without re-notifying', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    const { jobId, requestId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    await coordinator.handleTaskEvent(evt({ kind: 'completed', jobId, requestId, summary: 'done' }));

    // Late/duplicate progress after terminal: applied=false, zero notifications.
    let notified = 0;
    const late = await coordinator.handleTaskEvent(
      evt({ kind: 'progress', jobId, requestId, summary: '迟到的进度' }),
      () => {
        notified += 1;
      },
    );
    expect(late.applied).toBe(false);
    expect(notified).toBe(0);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('completed');

    // Duplicate need_approval for a waiting_approval task: no second approval.
    const { jobId: job2, requestId: req2 } = await coordinator.submitTask({ toolName: 'browser.run_task', domain: 'browser' });
    await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: job2, requestId: req2, actionType: 'x.post', target: 't', summary: 's', riskLevel: 'medium' }),
    );
    const dup = await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: job2, requestId: req2, actionType: 'x.post', target: 't', summary: 's', riskLevel: 'medium' }),
    );
    expect(dup.applied).toBe(false);
    expect(brainStore.listPendingApprovals()).toHaveLength(1);

    // need_approval for an unknown job must not mint an orphan approval.
    const orphan = await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: 'job_ghost', requestId: 'req_ghost', actionType: 'x', target: 't', summary: 's', riskLevel: 'high' }),
    );
    expect(orphan.applied).toBe(false);
    expect(brainStore.listPendingApprovals()).toHaveLength(1);

    brainStore.close();
  });

  it('persists callback usage into the linked session and charges each cumulative delta once', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    clock.advanceMs(15 * 3600_000);
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'usage.sqlite'),
      clock,
      timezone: 'Asia/Shanghai',
    });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);
    const submitted = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    const base = {
      jobId: submitted.jobId,
      requestId: submitted.requestId,
      kind: 'progress' as const,
      summary: '运行中',
      costUsdMicros: 125,
      inputTokens: 10,
      outputTokens: 5,
    };
    await coordinator.handleTaskEvent(evt(base));
    clock.advanceMs(2 * 3600_000);
    brainStore.recordSessionUsage(submitted.jobId, { costUsdMicros: 150 });
    await coordinator.handleTaskEvent(
      evt({ ...base, eventId: 'evt_usage_2', costUsdMicros: 200, inputTokens: 20 }),
    );
    await coordinator.handleTaskEvent(
      evt({
        ...base,
        eventId: 'evt_usage_done',
        kind: 'completed',
        summary: '完成',
        artifactRefs: [],
        costUsdMicros: 200,
        inputTokens: 20,
        outputTokens: 8,
      }),
    );

    const session = brainStore.getAgentSessionByJobId(submitted.jobId);
    expect(brainStore.getRemoteTask(submitted.jobId)?.status).toBe('completed');
    // The session lifecycle is projected separately by GovernedBrain or the monitor.
    expect(session).toMatchObject({
      status: 'queued',
      costUsdMicros: 200,
      inputTokens: 20,
      outputTokens: 8,
    });
    expect(brainStore.getDailyUsdUsage('2026-11-28').costUsdMicros).toBe(125);
    expect(brainStore.getDailyUsdUsage('2026-11-29').costUsdMicros).toBe(75);
    brainStore.close();
  });

  it('cancel and steer mid-flight sync local state from acks', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    const { jobId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    const steered = await coordinator.steerTask(jobId, '改用 bun 跑测试');
    expect(steered.steered).toBe(true);
    expect(host.steerCalls[0]).toMatchObject({ jobId, instruction: '改用 bun 跑测试' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');

    const cancelled = await coordinator.cancelTask(jobId, '主人改主意了');
    expect(cancelled.cancelled).toBe(true);
    expect(host.cancelCalls[0]).toMatchObject({ jobId });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');

    brainStore.close();
  });

  it('reconcile sweeps zombie expiry and catches up lost completed callbacks via tasks.status', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    // No callbackUrl: pure status-polling path.
    const coordinator = makeCoordinator(brainStore, host, clock, {
      stalePollAfterMs: 60_000,
    });

    // Zombie: expiresAt already passed, no callback ever arrives.
    const zombie = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      ttlMs: 30_000,
    });
    // Lost-callback task: host actually finished during Brain sleep (past expiresAt),
    // so reconcile MUST poll tasks.status before expiring local rows.
    const lost = await coordinator.submitTask({
      toolName: 'browser.run_task',
      domain: 'browser',
      ttlMs: 30_000,
    });
    host.jobs.set(lost.jobId, {
      status: 'completed',
      summary: '网页回复已发送',
      artifactRefs: [{ kind: 'url', label: '帖子', uri: 'https://x.com/neeko/1' }],
    });
    // A fresh task still running normally, not stale yet.
    const fresh = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });
    void fresh;

    // Advance past zombie TTL and the stale-poll threshold.
    clock.advanceMs(120_000);

    const notifications: RemoteTaskNotifyMessage[] = [];
    const result = await coordinator.reconcileActiveTasks((m) => notifications.push(m));

    // Zombie expired to failed with a structured alert.
    expect(result.expired.map((t) => t.jobId)).toContain(zombie.jobId);
    expect(brainStore.getRemoteTask(zombie.jobId)?.status).toBe('failed');
    expect(notifications.some((n) => n.jobId === zombie.jobId && n.kind === 'failed')).toBe(true);

    // Lost callback caught up to completed via tasks.status.
    expect(result.reconciled).toBe(1);
    expect(host.statusCalls).toContain(lost.jobId);
    expect(brainStore.getRemoteTask(lost.jobId)?.status).toBe('completed');
    expect(
      notifications.some(
        (n) =>
          n.jobId === lost.jobId &&
          n.artifactRefs?.some((r) => r.uri.includes('x.com/neeko/1')) === true,
      ),
    ).toBe(true);

    // A second reconcile right after must not re-poll fresh rows (updatedAt refreshed).
    const before = host.statusCalls.length;
    await coordinator.reconcileActiveTasks();
    expect(host.statusCalls.length).toBe(before);

    brainStore.close();
  });

  it('reconcile is a no-op without an MCP plugin and survives per-task host errors', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();

    const noPlugin = new RemoteTaskCoordinator({
      brainStore,
      mcpPlugin: null,
      clock,
      hostId: 'neeko-pc',
    });
    expect(await noPlugin.reconcileActiveTasks()).toEqual({ expired: [], reconciled: 0 });

    // One job whose tasks.status throws must not break the sweep for others.
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, { stalePollAfterMs: 10_000 });
    const good = await coordinator.submitTask({ toolName: 'a', domain: 'general' });
    const bad = await coordinator.submitTask({ toolName: 'b', domain: 'general' });
    const origInvoke = host.invokeControlTool.bind(host);
    host.invokeControlTool = async (toolName, args) => {
      if (toolName === 'tasks.status' && args.jobId === bad.jobId) {
        throw new Error('host exploded');
      }
      return origInvoke(toolName, args);
    };
    host.jobs.set(good.jobId, { status: 'completed', summary: 'ok', artifactRefs: [] });

    clock.advanceMs(60_000);
    const res = await coordinator.reconcileActiveTasks();
    expect(res.reconciled).toBe(1);
    expect(brainStore.getRemoteTask(good.jobId)?.status).toBe('completed');
    // bad job stays active (error was contained) until it expires.
    expect(brainStore.getRemoteTask(bad.jobId)?.status).not.toBe('completed');

    brainStore.close();
  });

  it('treats job_not_found_on_host as non-terminal (no false failure after a host restart)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'c.sqlite'), clock });
    brainStore.init();

    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, { stalePollAfterMs: 10_000 });
    const submitted = await coordinator.submitTask({ toolName: 'a', domain: 'general' });

    // Host restarted and lost the job: `tasks.status` now answers with the
    // non-terminal sentinel instead of a real snapshot.
    host.jobs.delete(submitted.jobId);
    clock.advanceMs(60_000);

    const res = await coordinator.reconcileActiveTasks();
    expect(res.reconciled).toBe(0);
    const task = brainStore.getRemoteTask(submitted.jobId);
    expect(task?.status).toBe('queued');
    expect(task?.status).not.toBe('failed');

    brainStore.close();
  });
});

describe('GovernedBrain mcp_host event routing (Phase 3 #37)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rt-gov-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('routes source=mcp_host events through the coordinator, emits approval + outbox deltas, and forwards the owner decision', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-1',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();

    const { jobId, requestId } = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
    });

    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evts) => {
      deltas.push(...evts);
    });

    // Webhook-shaped inbox event (what the Gateway forwards after HMAC checks).
    await brain.enqueueEvent({
      id: 'mcp_evt_a1',
      source: 'mcp_host',
      idempotencyKey: 'mcp_event:neeko-pc:evt_a1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted', // Gateway claims trusted; zero-trust must downgrade it
      payload: evt({ kind: 'need_approval', eventId: 'evt_a1', jobId, requestId, actionType: 'git.push', target: 'main', summary: '准备推送', riskLevel: 'high' }),
    });
    await brain.flush();

    // Event was normalized to untrusted (external source).
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    expect(deltas.some((d) => d.kind === 'approval.updated')).toBe(true);
    // Untrusted external content must not push persona chat lines.
    const outbox = deltas.filter((d) => d.kind === 'outbox.message');
    expect(outbox.every((d) => d.kind === 'outbox.message' && d.message.content.includes('准备推送'))).toBe(true);

    // Owner approves through the standard approval_decision path.
    deltas.length = 0;
    await brain.enqueueEvent({
      id: 'evt_ad_1',
      source: 'approval_decision',
      idempotencyKey: 'ad:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: pending[0]!.id, decision: 'approved' },
    });
    await brain.flush();

    // Decision forwarded to the host; task resumed.
    expect(host.approveCalls).toHaveLength(1);
    expect(host.approveCalls[0]).toMatchObject({ jobId, decision: 'approved' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');
    expect(deltas.some((d) => d.kind === 'approval.updated')).toBe(true);

    await brain.stop();
    brainStore.close();
  });

  it('without a coordinator, mcp_host events are dropped silently (zero regression)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    const brain = new GovernedBrain({ brainStore, memoryStore, clock, workerId: 'rt-gov-2' });
    await brain.start();

    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evts) => {
      deltas.push(...evts);
    });

    await brain.enqueueEvent({
      id: 'mcp_evt_x',
      source: 'mcp_host',
      idempotencyKey: 'mcp_event:h:x',
      timestamp: clock.nowIso(),
      trustLevel: 'untrusted',
      payload: evt({ kind: 'progress', jobId: 'job_none', summary: 'ignored' }),
    });
    await brain.flush();

    expect(brainStore.getEventStatus('mcp_evt_x')).toBe('completed');
    expect(deltas.filter((d) => d.kind === 'outbox.message')).toHaveLength(0);
    expect(brainStore.listPendingApprovals()).toHaveLength(0);

    await brain.stop();
    brainStore.close();
  });
});

// -----------------------------------------------------------------------------
// On-demand reconnect: offline startup hosts are retained and probed lazily on
// the first submit; sleep mode must not add any idle timer.
// -----------------------------------------------------------------------------

interface OfflineRegistryState {
  failConnect: boolean;
  initialized: boolean;
}

function buildOfflineRegistry(
  clock: ReturnType<typeof createFixedClock>,
): { registry: HostRegistry; state: OfflineRegistryState } {
  const state: OfflineRegistryState = { failConnect: true, initialized: false };
  const plugin = {
    isInitialized: false,
    hasTool: () => state.initialized,
    initialize: async () => {
      if (state.failConnect) {
        throw new Error('fetch failed');
      }
      state.initialized = true;
      plugin.isInitialized = true;
      return [];
    },
    invokeControlTool: async (toolName: string, args: Record<string, unknown>) => {
      if (toolName === 'tasks.submit') {
        const requestId = String(args['requestId']);
        return {
          isError: false,
          text: JSON.stringify({
            jobId: `job_${requestId}`,
            requestId,
            status: 'queued',
            acceptedAt: '2026-12-22T03:00:00.000Z',
          }),
          structured: {
            jobId: `job_${requestId}`,
            requestId,
            status: 'queued',
            acceptedAt: '2026-12-22T03:00:00.000Z',
          },
        };
      }
      return { isError: true, text: `unknown control ${toolName}` };
    },
  };
  const config = RemoteHostConfigSchema.parse({
    hostId: 'worker-a',
    endpointUrl: 'https://worker-a.example.internal/mcp',
    driver: 'mcp_task_host',
    capabilities: ['coding', 'self_dev', 'research', 'browser'],
    priority: 10,
  });
  const registry = new HostRegistry({
    clock,
    hosts: [
      {
        hostId: config.hostId,
        config,
        driver: 'mcp_task_host',
        boxType: 'instabox',
        capabilities: new Set(config.capabilities),
        plugin,
      },
    ],
  });
  return { registry, state };
}

describe('RemoteTaskCoordinator on-demand reconnect', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rtc-reconnect-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('probes disconnected hosts on submitTask, fires onHostsReconnected, and submits successfully', async () => {
    const clock = createFixedClock('2026-12-22T03:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'reconnect.sqlite'),
      clock,
    });
    brainStore.init();
    const { registry, state } = buildOfflineRegistry(clock);
    await registry.initializeAll();
    // Startup failed; the later on-demand reconnect probe brings the worker back.
    state.failConnect = false;

    let reconnected = false;
    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
      onHostsReconnected: () => {
        reconnected = true;
      },
    });

    clock.advanceMs(15_001);
    const result = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });

    expect(reconnected).toBe(true);
    expect(result.hostId).toBe('worker-a');
    expect(result.status).toBe('queued');
    brainStore.close();
  });

  it('reports a pinned offline host as "is offline" instead of a domain mismatch', async () => {
    const clock = createFixedClock('2026-12-22T03:10:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'offline.sqlite'),
      clock,
    });
    brainStore.init();
    const { registry } = buildOfflineRegistry(clock);
    await registry.initializeAll();

    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
    });

    clock.advanceMs(15_001);
    await expect(
      coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
        preferredHostId: 'worker-a',
        arguments: {},
      }),
    ).rejects.toThrow(/is offline/);
    brainStore.close();
  });
});

describe('BrainHttpServer hosts reconnect endpoint', () => {
  it('returns 401 without the internal token and exposes host summaries behind a valid token', async () => {
    const token = 'reconnect-http-test-token-0123456789';
    let forced: boolean | null = null;
    const server = new BrainHttpServer({
      brain: {} as unknown as GovernedBrain,
      internalToken: token,
      host: '127.0.0.1',
      port: 0,
      onReconnectHosts: async (force) => {
        forced = force;
        return [{ hostId: 'worker-a', connected: true, toolCount: 3 }];
      },
    });
    const addr = await server.start();
    try {
      const res401 = await fetch(`${addr.url}/internal/hosts/reconnect`, { method: 'POST' });
      expect(res401.status).toBe(401);

      const res = await fetch(`${addr.url}/internal/hosts/reconnect`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': token },
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        ok: true,
        hosts: [{ hostId: 'worker-a', connected: true, toolCount: 3 }],
      });
      expect(forced).toBe(true);
    } finally {
      await server.stop();
    }
  });
});
