import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
  type AgentSessionRecord,
  type ProjectionEvent,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GovernedBrain,
  SessionMonitor,
  SqliteBrainStore,
  UnifiedProjectionBus,
  buildToolBrainStaticPrefix,
  type McpActionCaller,
  type SessionMilestoneEvent,
} from '../index.js';

class CapturingReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'capturing-test-reasoning';
  public readonly requests: ReasoningToolRequest[] = [];
  private readonly responder: (request: ReasoningToolRequest, idx: number) => ReasoningToolResponse;

  constructor(
    responder?: (request: ReasoningToolRequest, idx: number) => ReasoningToolResponse,
  ) {
    this.responder =
      responder ??
      (() => ({
        text: 'Observation complete.',
        toolCalls: [],
        usage: { inputTokens: 100, outputTokens: 50 },
      }));
  }

  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    throw new Error('Unexpected generateStructured call');
  }

  public async generateWithTools(
    request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    const idx = this.requests.length;
    this.requests.push(request);
    return this.responder(request, idx);
  }
}

class UnsortedTestActionPlugin implements ActionPlugin {
  public readonly pluginId = 'unsorted-test-actions';
  public readonly name = 'Unsorted Test Actions';
  public readonly description = 'Actions deliberately declared out of alphabetical order.';
  public readonly actions: readonly ActionDescriptor[] = [
    {
      name: 'zeta.lookup',
      description: 'Zeta lookup action.',
      inputSchema: { type: 'object' },
      requiresApproval: false,
    },
    {
      name: 'alpha.fetch',
      description: 'Alpha fetch action.',
      inputSchema: { type: 'object' },
      requiresApproval: false,
    },
    {
      name: 'middle.write',
      description: 'Middle write action.',
      inputSchema: { type: 'object' },
      requiresApproval: true,
    },
  ];

  public async execute(_invocation: ActionInvocation): Promise<ActionExecutionResult> {
    return { success: true, data: {} };
  }
}

function makeSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  const now = '2026-12-14T03:00:00.000Z';
  return {
    sessionId: 'sess_001',
    jobId: 'job_001',
    requestId: 'req_001',
    hostId: 'simular-box',
    mode: 'coding',
    status: 'queued',
    title: 'Fix auth module',
    summary: 'Queued on worker',
    worktreePath: null,
    approvalId: null,
    costUsdMicros: 0,
    budgetUsdMicros: null,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    endedAt: null,
    ...overrides,
  };
}

describe('SessionMonitor, USD Hard Fuse, and Prompt Cache Prefix Stability', () => {
  let tmpDir: string;
  let brainStore: SqliteBrainStore;
  let memoryStore: FileMemoryStore;
  let clock: ReturnType<typeof createFixedClock>;
  let preStartLease: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-session-monitor-'));
    clock = createFixedClock('2026-12-14T03:00:00.000Z');
    brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'brain.db'),
      clock,
    });
    brainStore.init();
    preStartLease = acquireTestLease(brainStore);
    memoryStore = new FileMemoryStore({
      rootDir: path.join(tmpDir, 'memory'),
      clock,
    });
    await memoryStore.init();
  });

  afterEach(async () => {
    brainStore.close();
    await removeTreeRobust(tmpDir);
  });

  it('Test 1 (Out-of-Band Non-Blocking): slow 200ms tasks.status RPC does not block GovernedBrain user_im turn', async () => {
    brainStore.upsertAgentSession(makeSession({ sessionId: 'sess_slow', jobId: 'job_slow' }));

    let slowRpcResolved = false;
    let releaseSlowRpc: () => void = () => undefined;
    let markSlowRpcStarted: () => void = () => undefined;
    const slowRpcStarted = new Promise<void>((resolve) => {
      markSlowRpcStarted = resolve;
    });
    const mcpCaller: McpActionCaller = {
      invokeControlTool: async (toolName, args) => {
        if (toolName === 'tasks.status') {
          markSlowRpcStarted();
          await new Promise<void>((resolve) => {
            releaseSlowRpc = resolve;
          });
          slowRpcResolved = true;
          return {
            isError: false,
            text: JSON.stringify({
              jobId: String(args['jobId']),
              status: 'running',
              summary: 'Still compiling...',
              updatedAt: clock.nowIso(),
            }),
          };
        }
        return { isError: false, text: '{}' };
      },
    };

    const projectionBus = new UnifiedProjectionBus();
    const monitor = new SessionMonitor({
      brainStore,
      mcpCaller,
      projectionBus,
      clock,
    });

    const reasoningProvider = new CapturingReasoningProvider();
    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider,
      projectionBus,
      sessionMonitor: monitor,
      soulLoader: async () => ({ loaded: true, content: 'Neeko core soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();

    try {
      const pollPromise = monitor.pollOnce();
      await slowRpcStarted;

      const t0 = performance.now();
      await brain.enqueueEvent({
        id: 'evt_fast_im_1',
        source: 'user_im',
        trustLevel: 'trusted',
        idempotencyKey: 'idem_fast_im_1',
        timestamp: clock.nowIso(),
        payload: {
          text: '帮我查一下今天的安排',
          channelId: 'im_main',
        },
      });
      await brain.flush();
      const elapsedMs = performance.now() - t0;

      // The 200ms-equivalent status RPC is still parked: the IM turn never awaited it.
      expect(slowRpcResolved).toBe(false);
      expect(elapsedMs).toBeLessThan(1_000);

      releaseSlowRpc();
      const pollResult = await pollPromise;
      expect(slowRpcResolved).toBe(true);
      expect(pollResult.polled).toBe(1);
      expect(pollResult.updated).toBe(1);
    } finally {
      releaseSlowRpc();
      monitor.stop();
      await brain.stop();
    }
  });

  it('Test 2 (Milestone Gating + Projection Bus): noisy running updates emit projection events without onMilestone; waiting_approval and completed fire onMilestone', async () => {
    brainStore.upsertAgentSession(makeSession({ sessionId: 'sess_gate', jobId: 'job_gate' }));

    const projectionBus = new UnifiedProjectionBus();
    const projectionEvents: ProjectionEvent[] = [];
    projectionBus.subscribe((ev) => {
      projectionEvents.push(ev);
    });

    const milestones: SessionMilestoneEvent[] = [];
    const responses: Array<Record<string, unknown>> = [
      {
        jobId: 'job_gate',
        status: 'running',
        summary: 'Step 1/3: indexing repo',
        updatedAt: clock.nowIso(),
      },
      {
        jobId: 'job_gate',
        status: 'running',
        summary: 'Step 2/3: running unit tests',
        updatedAt: clock.nowIso(),
      },
      {
        jobId: 'job_gate',
        status: 'waiting_approval',
        summary: 'Needs approval to push branch',
        approvalId: 'appr_remote_42',
        updatedAt: clock.nowIso(),
      },
      {
        jobId: 'job_gate',
        status: 'waiting_approval',
        summary: 'Still waiting for approval',
        approvalId: 'appr_remote_42',
        updatedAt: clock.nowIso(),
      },
      {
        jobId: 'job_gate',
        status: 'completed',
        summary: 'Branch pushed and PR opened',
        updatedAt: clock.nowIso(),
      },
    ];
    let stepIdx = 0;

    const mcpCaller: McpActionCaller = {
      invokeControlTool: async () => {
        const payload = responses[stepIdx] ?? responses[responses.length - 1]!;
        stepIdx += 1;
        return {
          isError: false,
          structured: payload,
          text: JSON.stringify(payload),
        };
      },
    };

    const monitor = new SessionMonitor({
      brainStore,
      mcpCaller,
      projectionBus,
      clock,
      onMilestone: (m) => {
        milestones.push(m);
      },
    });

    // Poll 1: queued -> running (noisy progress)
    await monitor.pollOnce();
    // Poll 2: running -> running (noisy progress)
    await monitor.pollOnce();
    expect(milestones).toHaveLength(0);
    expect(projectionEvents.map((e) => e.kind)).toEqual(['session.started', 'session.progress']);
    expect(brainStore.getAgentSession('sess_gate')?.summary).toBe('Step 2/3: running unit tests');

    // Poll 3: running -> waiting_approval (high-signal milestone)
    await monitor.pollOnce();
    expect(milestones).toHaveLength(1);
    expect(milestones[0]?.kind).toBe('waiting_approval');
    expect(milestones[0]?.session.approvalId).toBe('appr_remote_42');
    expect(milestones[0]?.projectionEvent?.kind).toBe('session.waiting_approval');

    // Poll 4: waiting_approval -> waiting_approval (same status, must NOT re-fire onMilestone)
    await monitor.pollOnce();
    expect(milestones).toHaveLength(1);

    // Poll 5: waiting_approval -> completed (high-signal milestone)
    await monitor.pollOnce();
    expect(milestones).toHaveLength(2);
    expect(milestones[1]?.kind).toBe('completed');
    expect(milestones[1]?.projectionEvent?.kind).toBe('session.completed');
  });

  it('Test 3 (USD Hard Fuse): GovernedBrain halts reasoning after daily USD budget exhaustion and SessionMonitor cancels & fails sessions on overshoot', async () => {
    const reasoningProvider = new CapturingReasoningProvider(() => ({
      text: 'Checked status.',
      toolCalls: [],
      usage: { inputTokens: 1_000, outputTokens: 1_000 },
    }));

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider,
      dailyUsdBudgetMicros: 5_000,
      soulLoader: async () => ({ loaded: true, content: 'Neeko core soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();

    try {
      expect(brain.isDailyUsdBudgetExhausted()).toBe(false);

      // Turn 1 consumes >= 5_000 micros (1000*2 + 1000*8 = 10_000 micros)
      await brain.enqueueEvent({
        id: 'evt_usd_1',
        source: 'user_im',
        trustLevel: 'trusted',
        idempotencyKey: 'idem_usd_1',
        timestamp: clock.nowIso(),
        payload: { text: '分析一下昨天日志里的报错原因', channelId: 'im_main' },
      });
      await brain.flush();

      expect(reasoningProvider.requests).toHaveLength(1);
      expect(brain.isDailyUsdBudgetExhausted()).toBe(true);
      expect(brain.isDailyBudgetExhausted()).toBe(true);

      // Turn 2 must make 0 extra calls to reasoningProvider.generateWithTools
      await brain.enqueueEvent({
        id: 'evt_usd_2',
        source: 'user_im',
        trustLevel: 'trusted',
        idempotencyKey: 'idem_usd_2',
        timestamp: clock.nowIso(),
        payload: { text: '再帮我查一下今天的构建状态', channelId: 'im_main' },
      });
      await brain.flush();

      expect(reasoningProvider.requests).toHaveLength(1);

      // SessionMonitor per-session USD fuse — seed both remote_tasks and agent_sessions
      // atomically so the terminal transition can reconcile them in one transaction.
      brainStore.createRemoteTaskWithSession(
        {
          jobId: 'job_fuse',
          requestId: 'req_fuse',
          hostId: 'simular-box',
          toolName: 'coding.run_task',
          domain: 'coding',
          status: 'running',
          summary: 'Running expensive step',
          artifactRefs: [],
          createdAt: clock.nowIso(),
          updatedAt: clock.nowIso(),
          expiresAt: '2026-12-14T04:00:00.000Z',
        },
        () =>
          makeSession({
            sessionId: 'sess_fuse',
            jobId: 'job_fuse',
            requestId: 'req_fuse',
            status: 'running',
            budgetUsdMicros: 1_000,
            costUsdMicros: 200,
          }),
      );

      const cancelCalls: Array<Record<string, unknown>> = [];
      const fuseMilestones: SessionMilestoneEvent[] = [];
      const projectionBus = new UnifiedProjectionBus();
      const projectionEvents: ProjectionEvent[] = [];
      projectionBus.subscribe((event) => {
        projectionEvents.push(event);
      });

      const mcpCaller: McpActionCaller = {
        invokeControlTool: async (toolName, args) => {
          if (toolName === 'tasks.status') {
            const payload = {
              jobId: String(args['jobId']),
              status: 'running',
              summary: 'Running expensive step',
              costUsdMicros: 1_500,
              updatedAt: clock.nowIso(),
            };
            return { isError: false, structured: payload, text: JSON.stringify(payload) };
          }
          if (toolName === 'tasks.cancel') {
            cancelCalls.push(args);
            // A signed callback can observe a later turn while cancel is in flight.
            brainStore.recordSessionUsage('job_fuse', { costUsdMicros: 1_600 });
            return {
              isError: false,
              text: JSON.stringify({
                jobId: String(args['jobId']),
                accepted: true,
                status: 'cancelled',
              }),
            };
          }
          return { isError: false, text: '{}' };
        },
      };

      const monitor = new SessionMonitor({
        brainStore,
        mcpCaller,
        projectionBus,
        clock,
        onMilestone: (m) => {
          fuseMilestones.push(m);
        },
      });

      const result = await monitor.pollOnce();
      expect(result.fuseTripped).toBe(1);
      expect(cancelCalls).toEqual([{ jobId: 'job_fuse', reason: 'budget_exceeded' }]);

      const taskAfterFuse = brainStore.getRemoteTask('job_fuse');
      expect(taskAfterFuse?.status).toBe('cancelled');
      expect(taskAfterFuse?.errorMessage).toBe('budget_exceeded');

      const updated = brainStore.getAgentSession('sess_fuse');
      expect(updated?.status).toBe('cancelled');
      expect(updated?.errorMessage).toBe('budget_exceeded');
      expect(updated?.costUsdMicros).toBe(1_600);
      expect(updated?.endedAt).not.toBeNull();

      expect(projectionEvents.filter((e) => e.kind === 'session.cancelled')).toHaveLength(1);
      expect(fuseMilestones).toHaveLength(1);
      expect(fuseMilestones[0]?.kind).toBe('budget_exceeded');
      expect(fuseMilestones[0]?.projectionEvent?.kind).toBe('session.cancelled');
    } finally {
      await brain.stop();
    }
  });

  it('Test 3b (R2-NEW-04): cancel throw/isError/non-terminal keeps task+session active for retry; terminal ack converges', async () => {
    const projectionBus = new UnifiedProjectionBus();
    const projectionEvents: ProjectionEvent[] = [];
    projectionBus.subscribe((event) => projectionEvents.push(event));
    const milestones: SessionMilestoneEvent[] = [];
    const logLines: string[] = [];
    let cancelMode: 'throw' | 'isError' | 'running' | 'failed' = 'throw';

    brainStore.createRemoteTaskWithSession(
      {
        jobId: 'job_retry',
        requestId: 'req_retry',
        hostId: 'simular-box',
        toolName: 'coding.run_task',
        domain: 'coding',
        status: 'running',
        summary: 'Running expensive step',
        artifactRefs: [],
        createdAt: clock.nowIso(),
        updatedAt: clock.nowIso(),
        expiresAt: '2026-12-14T04:00:00.000Z',
      },
      () =>
        makeSession({
          sessionId: 'sess_retry',
          jobId: 'job_retry',
          requestId: 'req_retry',
          status: 'running',
          budgetUsdMicros: 1_000,
          costUsdMicros: 200,
        }),
    );

    const mcpCaller: McpActionCaller = {
      invokeControlTool: async (toolName, args) => {
        if (toolName === 'tasks.status') {
          const payload = {
            jobId: String(args['jobId']),
            status: 'running',
            summary: 'Running expensive step',
            costUsdMicros: 1_500,
            updatedAt: clock.nowIso(),
          };
          return { isError: false, structured: payload, text: JSON.stringify(payload) };
        }
        if (toolName === 'tasks.cancel') {
          if (cancelMode === 'throw') throw new Error('control channel unavailable');
          if (cancelMode === 'isError') return { isError: true, text: 'host busy' };
          const status = cancelMode === 'running' ? 'running' : 'failed';
          return {
            isError: false,
            text: JSON.stringify({ jobId: String(args['jobId']), accepted: true, status }),
          };
        }
        return { isError: false, text: '{}' };
      },
    };

    const monitor = new SessionMonitor({
      brainStore,
      mcpCaller,
      projectionBus,
      clock,
      onMilestone: (m) => {
        milestones.push(m);
      },
      onLog: (line) => logLines.push(line),
    });

    for (const mode of ['throw', 'isError', 'running'] as const) {
      cancelMode = mode;
      const result = await monitor.pollOnce();
      expect(result.fuseTripped).toBe(0);
      expect(result.updated).toBe(0);
      expect(brainStore.getAgentSession('sess_retry')?.status).toBe('running');
      expect(brainStore.getRemoteTask('job_retry')?.status).toBe('running');
    }
    expect(logLines.filter((l) => /did not converge/.test(l))).toHaveLength(3);
    expect(projectionEvents.filter((e) => e.kind === 'session.failed')).toHaveLength(0);
    expect(milestones).toHaveLength(0);

    // Next poll gets an explicit terminal ack and converges both rows.
    cancelMode = 'failed';
    const converged = await monitor.pollOnce();
    expect(converged.fuseTripped).toBe(1);
    expect(brainStore.getRemoteTask('job_retry')?.status).toBe('failed');
    expect(brainStore.getAgentSession('sess_retry')?.status).toBe('failed');
    expect(brainStore.getAgentSession('sess_retry')?.errorMessage).toBe('budget_exceeded');
    expect(projectionEvents.filter((e) => e.kind === 'session.failed')).toHaveLength(1);
    expect(milestones).toHaveLength(1);
    expect(milestones[0]?.kind).toBe('budget_exceeded');
  });

  it('Test 4 (Prompt Cache Prefix Stability): static prefix up to User Rules and sorted toolDefs stay byte-identical across turns while agent_sessions mutate', async () => {
    const routingContent = 'Always prefer read-only tools before proposing writes.';
    const reasoningProvider = new CapturingReasoningProvider();
    const actionRegistry = new UnsortedTestActionPlugin();
    const projectionBus = new UnifiedProjectionBus();

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider,
      actionRegistry,
      projectionBus,
      soulLoader: async () => ({ loaded: true, content: 'Neeko core soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({
        loaded: true,
        content: routingContent,
        path: 'soul/ops/tool-routing.md',
      }),
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();

    try {
      const userRules = await memoryStore.readUserRules();
      const expectedStaticPrefix = buildToolBrainStaticPrefix(routingContent, userRules);

      // Mutate agent_sessions before Turn 1
      brainStore.upsertAgentSession(
        makeSession({
          sessionId: 'sess_cache_1',
          jobId: 'job_cache_1',
          requestId: 'req_cache_1',
          status: 'running',
          summary: 'Compiling module A at 03:00:01',
        }),
      );

      await brain.enqueueEvent({
        id: 'evt_cache_1',
        source: 'user_im',
        trustLevel: 'trusted',
        idempotencyKey: 'idem_cache_1',
        timestamp: clock.nowIso(),
        payload: { text: '查一下 PR #101 的变更内容', channelId: 'im_main' },
      });
      await brain.flush();

      // Advance clock and mutate agent_sessions heavily before Turn 2
      clock.advanceMs(45_000);
      brainStore.updateAgentSessionFastPath('sess_cache_1', {
        status: 'waiting_approval',
        summary: 'Waiting approval at 03:00:45 with totally different text',
        approvalId: 'appr_xyz_999',
        costUsdMicros: 42_000,
      });
      brainStore.upsertAgentSession(
        makeSession({
          sessionId: 'sess_cache_2',
          jobId: 'job_cache_2',
          requestId: 'req_cache_2',
          status: 'completed',
          summary: 'Second session finished',
        }),
      );

      await brain.enqueueEvent({
        id: 'evt_cache_2',
        source: 'user_im',
        trustLevel: 'trusted',
        idempotencyKey: 'idem_cache_2',
        timestamp: clock.nowIso(),
        payload: { text: '再帮我查一下 PR #102 的状态', channelId: 'im_main' },
      });
      await brain.flush();

      expect(reasoningProvider.requests).toHaveLength(2);
      const req1 = reasoningProvider.requests[0]!;
      const req2 = reasoningProvider.requests[1]!;

      // Static prefix up to User Rules is byte-identical across turns
      expect(req1.systemPrompt.startsWith(expectedStaticPrefix)).toBe(true);
      expect(req2.systemPrompt.startsWith(expectedStaticPrefix)).toBe(true);
      expect(req1.systemPrompt.slice(0, expectedStaticPrefix.length)).toBe(
        req2.systemPrompt.slice(0, expectedStaticPrefix.length),
      );

      // Tool definitions are deterministically sorted and identical across turns
      const names1 = (req1.tools ?? []).map((t) => t.name);
      const names2 = (req2.tools ?? []).map((t) => t.name);
      expect(names1).toEqual(['alpha.fetch', 'middle.write', 'zeta.lookup']);
      expect(names2).toEqual(names1);
      expect(JSON.stringify(req1.tools)).toBe(JSON.stringify(req2.tools));
    } finally {
      await brain.stop();
    }
  });
});
