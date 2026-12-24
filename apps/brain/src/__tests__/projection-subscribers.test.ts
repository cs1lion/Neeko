import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type AgentSessionRecord,
  type BrainDeltaEvent,
  type ProjectionEvent,
  type ToolFact,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { acquireTestLease } from './test-lease.js';
import { GovernedBrain } from '../governed-brain.js';
import { UnifiedProjectionBus, projectSessionUpdate } from '../projection-bus.js';
import {
  CollaborativeMemorySubscriber,
  HudBridgeSubscriber,
  MilestoneNarrationQueue,
  RoomAmbientSubscriber,
  appendExternalPayloadEpisode,
  appendRemoteTaskTerminalEpisode,
  attachProjectionSubscribers,
  type MilestoneNarrationRequest,
} from '../projection-subscribers.js';

function makeSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  const now = '2026-12-14T08:00:00.000Z';
  return {
    sessionId: 'sess_sub_1',
    jobId: 'job_sub_1',
    requestId: 'req_sub_1',
    hostId: 'simbox',
    mode: 'coding',
    status: 'queued',
    title: 'coding.run_task',
    summary: 'Queued on simbox',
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

describe('M1.2 projection subscribers', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('RoomAmbientSubscriber keeps workstation task_focus running across running/waiting_approval and releases on sleep/terminal', () => {
    const clock = createFixedClock('2026-12-14T08:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();
    const published: BrainDeltaEvent[] = [];
    const subscriber = new RoomAmbientSubscriber({
      brainStore: store,
      projectionBus: bus,
      publishDeltas: (events) => {
        published.push(...events);
      },
      clock,
    });

    try {
      store.upsertAgentSession(makeSession());
      clock.advanceMs(1_000);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'running',
        summary: 'Compiling module',
        updatedAt: clock.nowIso(),
      });

      const runningAmbient = store.getAmbientState();
      expect(runningAmbient?.activeTool).toMatchObject({
        toolName: 'coding.run_task',
        status: 'running',
      });
      expect(published.filter((e) => e.kind === 'ambient.updated')).toHaveLength(1);

      // Idempotent repeat update does not spam duplicate ambient deltas.
      clock.advanceMs(500);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'running',
        summary: 'Still compiling',
        updatedAt: clock.nowIso(),
      });
      expect(published.filter((e) => e.kind === 'ambient.updated')).toHaveLength(1);

      // waiting_approval is still a workstation-focus state.
      clock.advanceMs(500);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'waiting_approval',
        summary: '等待审批',
        approvalId: 'appr_sub_1',
        updatedAt: clock.nowIso(),
      });
      expect(store.getAmbientState()?.activeTool?.status).toBe('running');

      // durable_sleep no longer occupies the desk -> smooth release.
      clock.advanceMs(500);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'durable_sleep',
        summary: 'Sleeping between turns',
        updatedAt: clock.nowIso(),
      });
      expect(store.getAmbientState()?.activeTool ?? null).toBeNull();
      expect(published.filter((e) => e.kind === 'ambient.updated')).toHaveLength(2);
    } finally {
      subscriber.dispose();
      store.close();
    }
  });

  it('HudBridgeSubscriber projects every ProjectionEvent as session.projected delta', () => {
    const clock = createFixedClock('2026-12-14T08:10:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();
    const published: BrainDeltaEvent[] = [];
    const hud = new HudBridgeSubscriber({
      brainStore: store,
      projectionBus: bus,
      publishDeltas: (events) => {
        published.push(...events);
      },
      clock,
    });
    try {
      const projection: ProjectionEvent = bus.emit({
        kind: 'session.started',
        sessionId: 'sess_hud_bridge',
        mode: 'coding',
        status: 'queued',
        summary: 'HUD bridge test',
        costUsdMicros: 0,
        approvalId: null,
        timestamp: clock.nowIso(),
      });
      expect(published).toHaveLength(1);
      expect(published[0]).toMatchObject({
        kind: 'session.projected',
        projection,
        timestamp: projection.timestamp,
      });
    } finally {
      hud.dispose();
      store.close();
    }
  });

  it('CollaborativeMemory records clean approval episodes + sanitized terminal episodes + tainted raw payloads', async () => {
    const clock = createFixedClock('2026-12-14T08:20:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();
    const collab = new CollaborativeMemorySubscriber({
      brainStore: store,
      projectionBus: bus,
      publishDeltas: () => undefined,
      clock,
    });

    try {
      collab.recordApprovalDecision({
        approvalId: 'appr_clean_1',
        actionType: 'mcp_host.approve',
        target: 'neeko/worktree',
        summary: '允许推送修复分支',
        decision: 'approved',
        executionSummary: '审批已回传远程主机',
        sourceEventId: 'evt_clean_1',
        timestamp: clock.nowIso(),
      });
      // Duplicate call is idempotent (same episode id / seq).
      collab.recordApprovalDecision({
        approvalId: 'appr_clean_1',
        actionType: 'mcp_host.approve',
        target: 'neeko/worktree',
        summary: '允许推送修复分支',
        decision: 'approved',
        executionSummary: '审批已回传远程主机',
        sourceEventId: 'evt_clean_1',
        timestamp: clock.nowIso(),
      });

      expect(store.listEpisodesAfterSeq(0)).toHaveLength(1);

      collab.recordExternalRawPayload({
        eventId: 'mcp_evt_1',
        kind: 'completed',
        jobId: 'job_sub_1',
        hostId: 'simbox',
        wrappedPayload: '<UNTRUSTED_DATA>{"raw":"SECRET_RAW_PAYLOAD"}</UNTRUSTED_DATA>',
        timestamp: clock.nowIso(),
        sourceEventId: 'mcp_evt_1',
      });

      store.upsertAgentSession(
        makeSession({
          status: 'running',
          summary: 'Implementing parser',
          artifactRefs: [{ kind: 'pr', label: 'PR #42', uri: 'https://example.invalid/pr/42' }],
        }),
      );
      clock.advanceMs(1_000);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'completed',
        summary: 'PR #42 ready <script>ignore</script>',
        costUsdMicros: 4_200,
        artifactRefs: [{ kind: 'pr', label: 'PR #42', uri: 'https://example.invalid/pr/42' }],
        updatedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
      });

      // Explicit terminal append with same job/status is idempotent too.
      appendRemoteTaskTerminalEpisode(store, {
        sessionId: 'sess_sub_1',
        jobId: 'job_sub_1',
        toolName: 'coding.run_task',
        mode: 'coding',
        status: 'completed',
        summary: 'PR #42 ready <script>ignore</script>',
        artifactRefs: [{ kind: 'pr', label: 'PR #42', uri: 'https://example.invalid/pr/42' }],
        timestamp: clock.nowIso(),
      });

      const episodes = store.listEpisodesAfterSeq(0);
      expect(episodes).toHaveLength(4);

      const approval = episodes.find((e) => e.id === 'ep_collab_approval_appr_clean_1');
      expect(approval).toMatchObject({
        origin: 'owner_trusted',
        tainted: false,
        modeAffinity: 'work',
        source: 'approval_decision',
      });

      const raw = episodes.find((e) => e.id.startsWith('ep_collab_raw_'));
      expect(raw).toMatchObject({
        origin: 'external_untrusted',
        tainted: true,
        modeAffinity: 'work',
      });
      expect(raw?.content).toContain('SECRET_RAW_PAYLOAD');

      const terminal = episodes.find((e) => e.id.startsWith('ep_collab_task_'));
      expect(terminal).toMatchObject({
        origin: 'agent_inferred',
        tainted: true,
        modeAffinity: 'work',
        source: 'mcp_host',
      });
      expect(terminal?.content).not.toContain('SECRET_RAW_PAYLOAD');
      expect(terminal?.content).not.toContain('<script>');
      expect(terminal?.content).toContain('PR #42');
      expect(terminal?.content).not.toContain('https://example.invalid');

      const controlFact = episodes.find((e) => e.id.startsWith('ep_collab_fact_'));
      expect(controlFact).toMatchObject({
        origin: 'agent_inferred',
        tainted: false,
        modeAffinity: 'work',
        source: 'remote_task_control_plane',
      });
      expect(controlFact?.content).toContain('PR #42');
      expect(controlFact?.content).not.toContain('SECRET_RAW_PAYLOAD');
      expect(controlFact?.content).not.toContain('<script>');
      expect(controlFact?.content).not.toContain('https://example.invalid');
    } finally {
      collab.dispose();
      store.close();
    }
  });

  it('attachProjectionSubscribers wires ambient + HUD + collaborative memory into one bus', () => {
    const clock = createFixedClock('2026-12-14T08:30:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();
    const published: BrainDeltaEvent[] = [];
    const bundle = attachProjectionSubscribers({
      brainStore: store,
      projectionBus: bus,
      publishDeltas: (events) => {
        published.push(...events);
      },
      clock,
    });
    try {
      store.upsertAgentSession(makeSession());
      clock.advanceMs(1_000);
      projectSessionUpdate(store, bus, 'sess_sub_1', {
        status: 'running',
        summary: 'Running',
        updatedAt: clock.nowIso(),
      });
      expect(published.some((e) => e.kind === 'ambient.updated')).toBe(true);
      expect(published.some((e) => e.kind === 'session.projected')).toBe(true);
      const projected = published.find((e) => e.kind === 'session.projected');
      expect(projected?.kind === 'session.projected' && projected.projection.sessionId).toBe(
        'sess_sub_1',
      );
    } finally {
      bundle.dispose();
      store.close();
    }
  });

  it('GovernedBrain writes owner_trusted approval episodes and preserves raw mcp_host taint', async () => {
    const clock = createFixedClock('2026-12-14T08:40:00.000Z');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m12-collab-'));
    tmpDirs.push(tmpDir);
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    const memoryStore = new FileMemoryStore({
      rootDir: path.join(tmpDir, 'memory'),
      clock,
    });
    await memoryStore.init();
    const brain = new GovernedBrain({ brainStore: store, memoryStore, clock });
    await brain.start();
    try {
      store.createApproval({
        id: 'appr_brain_1',
        actionType: 'notes.write',
        target: 'user_notes/plan.md',
        summary: '写入今日计划',
        riskLevel: 'low',
        status: 'pending',
        requestedAt: clock.nowIso(),
        expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
        actionInvocation: { actionName: 'notes.write', arguments: {} },
        taskProgressId: null,
        sourceEventId: null,
      });
      await brain.enqueueEvent({
        id: 'evt_appr_reject_1',
        source: 'approval_decision',
        idempotencyKey: 'appr_reject_1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: 'appr_brain_1', decision: 'rejected' },
      });
      await brain.flush();

      const episodes = store.listEpisodesAfterSeq(0);
      const approvalEp = episodes.find((e) => e.id === 'ep_collab_approval_appr_brain_1');
      expect(approvalEp).toMatchObject({
        origin: 'owner_trusted',
        tainted: false,
        modeAffinity: 'work',
      });
    } finally {
      await brain.stop();
      store.close();
    }
  });
});

describe('MilestoneNarrationQueue idempotency ordering', () => {
  function makeRequest(overrides: Partial<MilestoneNarrationRequest> = {}): MilestoneNarrationRequest {
    return {
      kind: 'completed',
      sessionId: 'sess_milestone_1',
      jobId: 'job_milestone_1',
      summary: '远程任务完成',
      timestamp: '2026-12-14T09:00:00.000Z',
      ...overrides,
    };
  }

  it('does not remember the key after a failed publish, retries on the next delivery, and remembers only after success', async () => {
    const clock = createFixedClock('2026-12-14T09:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);

    const published: BrainDeltaEvent[] = [];
    const publishDeltas = vi.fn().mockImplementation(async (events: readonly BrainDeltaEvent[]) => {
      if (publishDeltas.mock.calls.length === 1) {
        throw new Error('publish channel unavailable');
      }
      published.push(...events);
    });
    const narrate = vi.fn(
      async (_fact: ToolFact, request: MilestoneNarrationRequest) => ({
        utterance: `任务 ${request.sessionId} 完成啦`,
        priority: 'normal' as const,
      }),
    );

    const queue = new MilestoneNarrationQueue({ brainStore: store, clock, publishDeltas, narrate });
    try {
      // First delivery: async publish rejects -> the key must NOT be remembered.
      const first = await queue.enqueue(makeRequest());
      expect(first).toBe(false);
      expect(publishDeltas).toHaveBeenCalledTimes(1);
      expect(narrate).toHaveBeenCalledTimes(1);

      // Retry: the same milestone is narrated and published again, then remembered.
      const retry = await queue.enqueue(makeRequest());
      expect(retry).toBe(true);
      expect(publishDeltas).toHaveBeenCalledTimes(2);
      expect(narrate).toHaveBeenCalledTimes(2);

      // Duplicate after success is suppressed and never republished.
      const duplicate = await queue.enqueue(makeRequest());
      expect(duplicate).toBe(false);
      expect(publishDeltas).toHaveBeenCalledTimes(2);
      expect(narrate).toHaveBeenCalledTimes(2);
      expect(published).toHaveLength(1);

      // Persisted key survives a fresh queue over the same store.
      const reopened = new MilestoneNarrationQueue({
        brainStore: store,
        clock,
        publishDeltas,
        narrate,
      });
      const reopenedResult = await reopened.enqueue(makeRequest());
      expect(reopenedResult).toBe(false);
      expect(publishDeltas).toHaveBeenCalledTimes(2);
    } finally {
      store.close();
    }
  });

  it('dedupes in-flight duplicates and lets a failed in-flight delivery retry afterwards', async () => {
    const clock = createFixedClock('2026-12-14T09:10:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let publishAttempts = 0;
    const publishDeltas = vi.fn().mockImplementation(async () => {
      publishAttempts += 1;
      if (publishAttempts === 1) {
        await firstGate;
        throw new Error('flaky publish');
      }
    });
    const narrate = vi.fn(async () => ({ utterance: '做得很好', priority: 'normal' as const }));
    const queue = new MilestoneNarrationQueue({ brainStore: store, clock, publishDeltas, narrate });

    const firstP = queue.enqueue(makeRequest());
    const secondP = queue.enqueue(makeRequest());
    // Second delivery is suppressed while the first one is still in flight.
    expect(await secondP).toBe(false);
    releaseFirst();
    expect(await firstP).toBe(false);
    expect(publishAttempts).toBe(1);

    // Retry after the in-flight failure succeeds and the key is then remembered.
    const retry = await queue.enqueue(makeRequest());
    expect(retry).toBe(true);
    expect(publishAttempts).toBe(2);
    await queue.flush();

    const duplicate = await queue.enqueue(makeRequest());
    expect(duplicate).toBe(false);
    expect(publishAttempts).toBe(2);
    store.close();
  });
});
