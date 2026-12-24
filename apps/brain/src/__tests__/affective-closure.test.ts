import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  applyAffectiveAppraisal,
  createFixedClock,
  createInitialEmotionState,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionPlugin,
  type AgentSessionRecord,
  type BrainDeltaEvent,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { UnifiedProjectionBus, projectSessionUpdate } from '../projection-bus.js';
import { AffectiveProjectionSubscriber } from '../projection-subscribers.js';

class RepeatToolReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'repeat-tool-reasoning';
  private step = 0;

  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    throw new Error('unexpected structured call');
  }

  public async generateWithTools(_req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
    this.step += 1;
    if (this.step > 5) return { text: 'done', toolCalls: [] };
    return {
      text: 'checking',
      toolCalls: [{ id: `tc_${this.step}`, name: 'notes.search', arguments: { query: 'x' } }],
    };
  }
}

class NotesPlugin implements ActionPlugin {
  public readonly pluginId = 'affect-notes-plugin';
  public readonly name = 'Affect Notes Plugin';
  public readonly description = 'Deterministic action plugin for affect tests.';
  public readonly actions: readonly ActionDescriptor[] = [
    {
      name: 'notes.search',
      description: 'Search notes.',
      inputSchema: { type: 'object' },
      requiresApproval: false,
    },
  ];
  public async execute(_invocation: unknown): Promise<ActionExecutionResult> {
    return { success: true, data: { summary: 'found notes' } };
  }
}

function makeSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  const now = '2026-12-14T13:00:00.000Z';
  return {
    sessionId: 'sess_aff_1',
    jobId: 'job_aff_1',
    requestId: 'req_aff_1',
    hostId: 'simbox',
    mode: 'coding',
    status: 'running',
    title: 'coding.run_task',
    summary: 'Implement feature',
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

describe('M2.1/M2.2 affective appraisal closure', () => {
  const tmpDirs: string[] = [];
  const brains: GovernedBrain[] = [];

  afterEach(async () => {
    for (const brain of brains.splice(0)) {
      await brain.stop().catch(() => undefined);
    }
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  async function makeBrain(options: {
    clock: ReturnType<typeof createFixedClock>;
    personaProvider?: PersonaExpressionProvider;
    reasoningProvider?: ReasoningModelProvider;
    actionRegistry?: ActionPlugin;
  }) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-affect-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock: options.clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock: options.clock });
    brainStore.init();
    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock: options.clock,
      workerId: `affect-${brains.length}`,
      ...(options.personaProvider ? { personaProvider: options.personaProvider } : {}),
      ...(options.reasoningProvider ? { reasoningProvider: options.reasoningProvider } : {}),
      ...(options.actionRegistry ? { actionRegistry: options.actionRegistry } : {}),
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    await brain.start();
    brains.push(brain);
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((events) => {
      deltas.push(...events);
    });
    return { brain, brainStore, memoryStore, deltas };
  }

  it('triggers long_time_no_see after >=48h on user_im and voice context, persisting emotional residue', async () => {
    const clock = createFixedClock('2026-12-14T13:00:00.000Z');
    const { brain, brainStore, memoryStore, deltas } = await makeBrain({ clock });

    await brain.enqueueEvent({
      id: 'evt_aff_reunion_1',
      source: 'user_im',
      idempotencyKey: 'aff:reunion:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '早安', channelId: 'im_main' },
    });
    await brain.flush();
    expect((await memoryStore.loadLiveMoodState(clock)).state.activeMoment).toBeNull();

    clock.advanceMs(49 * 60 * 60_000);
    await brain.enqueueEvent({
      id: 'evt_aff_reunion_2',
      source: 'user_im',
      idempotencyKey: 'aff:reunion:2',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '在吗', channelId: 'im_main' },
    });
    await brain.flush();

    const mood = (await memoryStore.loadLiveMoodState(clock)).state;
    expect(mood.activeMoment?.type).toBe('long_time_no_see');
    expect(mood.activeMoment?.reason).toContain('No interaction');
    expect(deltas.some((d) => d.kind === 'emotion.updated' && d.emotionState.activeMoment?.type === 'long_time_no_see')).toBe(true);
    const residue = brainStore
      .listEpisodesAfterSeq(0)
      .find((ep) => ep.id === 'ep_affect_owner_reunion_evt_aff_reunion_2');
    expect(residue).toMatchObject({
      origin: 'agent_inferred',
      tainted: false,
      modality: 'room_somatic',
    });
    expect(residue?.metadata?.tags).toContain('long_time_no_see');

    // Voice context path: another 49h absence triggers the same moment.
    clock.advanceMs(49 * 60 * 60_000);
    const voiceCtx = await brain.getVoiceContext();
    expect(voiceCtx.emotionState.activeMoment?.type).toBe('long_time_no_see');
    expect(
      brainStore
        .listEpisodesAfterSeq(0)
        .some((ep) => ep.id === 'ep_affect_owner_reunion_voice_context'),
    ).toBe(true);
  });

  it('triggers caught_bluffing on 3-strike tool loop breaker', async () => {
    const clock = createFixedClock('2026-12-14T13:10:00.000Z');
    const { brain, brainStore, memoryStore, deltas } = await makeBrain({
      clock,
      reasoningProvider: new RepeatToolReasoningProvider(),
      actionRegistry: new NotesPlugin(),
    });

    await brain.enqueueEvent({
      id: 'evt_aff_loop',
      source: 'user_im',
      idempotencyKey: 'aff:loop:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '查一下笔记', channelId: 'im_main' },
    });
    await brain.flush();

    const mood = (await memoryStore.loadLiveMoodState(clock)).state;
    expect(mood.activeMoment?.type).toBe('caught_bluffing');
    expect(deltas.some((d) => d.kind === 'outbox.message' && d.message.content.includes('熔断'))).toBe(true);
    expect(
      brainStore
        .listEpisodesAfterSeq(0)
        .some((ep) => ep.id === 'ep_affect_user_im_evt_aff_loop'),
    ).toBe(true);
  });

  it('applies security_injection_blocked, approval_rejected, call_declined and rapid barge-in stimuli', async () => {
    const clock = createFixedClock('2026-12-14T13:20:00.000Z');
    const { brain, brainStore, memoryStore, deltas } = await makeBrain({ clock });

    // 1) External injection blocked: valence drops, arousal rises, emotion delta emitted.
    const baseline = (await memoryStore.loadLiveMoodState(clock)).state;
    await brain.simulateScenario({ scenario: 'prompt_injection' });
    await brain.flush();
    const afterInjection = (await memoryStore.loadLiveMoodState(clock)).state;
    const expectedInjection = applyAffectiveAppraisal(baseline, {
      affectDelta: { dValence: -0.08, dArousal: 0.12, dAffection: 0 },
      turnTainted: false,
    });
    expect(afterInjection.current.valence).toBeCloseTo(expectedInjection.current.valence, 4);
    expect(afterInjection.current.arousal).toBeCloseTo(expectedInjection.current.arousal, 4);
    expect(deltas.some((d) => d.kind === 'emotion.updated')).toBe(true);

    // 2) Owner rejects approval: (-0.05, +0.03, -0.02).
    brainStore.createApproval({
      id: 'appr_aff_1',
      actionType: 'notes.write',
      target: 'user_notes/a.md',
      summary: '写入笔记',
      riskLevel: 'low',
      status: 'pending',
      requestedAt: clock.nowIso(),
      expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
      actionInvocation: { actionName: 'notes.write', arguments: {} },
      taskProgressId: null,
      sourceEventId: null,
    });
    const beforeReject = (await memoryStore.loadLiveMoodState(clock)).state;
    await brain.enqueueEvent({
      id: 'evt_aff_reject',
      source: 'approval_decision',
      idempotencyKey: 'aff:reject:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: 'appr_aff_1', decision: 'rejected' },
    });
    await brain.flush();
    const afterReject = (await memoryStore.loadLiveMoodState(clock)).state;
    const expectedReject = applyAffectiveAppraisal(beforeReject, {
      affectDelta: { dValence: -0.05, dArousal: 0.03, dAffection: -0.02 },
      turnTainted: false,
    });
    expect(afterReject.current.valence).toBeCloseTo(expectedReject.current.valence, 4);
    expect(afterReject.current.affection).toBeCloseTo(expectedReject.current.affection, 4);

    // 3) Declined proactive call: (-0.06, +0.02, -0.02).
    await brain.simulateScenario({ scenario: 'proactive_call', bypassCooldown: true });
    await brain.flush();
    const invite = brainStore.getActiveCallInvite();
    expect(invite).not.toBeNull();
    const beforeDecline = (await memoryStore.loadLiveMoodState(clock)).state;
    await brain.enqueueEvent({
      id: 'evt_aff_decline',
      source: 'call_response',
      idempotencyKey: 'aff:decline:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { callId: invite!.callId, outcome: 'declined' },
    });
    await brain.flush();
    const afterDecline = (await memoryStore.loadLiveMoodState(clock)).state;
    const expectedDecline = applyAffectiveAppraisal(beforeDecline, {
      affectDelta: { dValence: -0.06, dArousal: 0.02, dAffection: -0.02 },
      turnTainted: false,
    });
    expect(afterDecline.current.valence).toBeCloseTo(expectedDecline.current.valence, 4);

    // 4) Rapid barge-in voice summary (>=3 in 60s) -> (-0.04, +0.08, 0).
    const beforeBarge = (await memoryStore.loadLiveMoodState(clock)).state;
    await brain.enqueueEvent({
      id: 'evt_aff_vsum',
      source: 'voice_call_summary',
      idempotencyKey: 'aff:vsum:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: {
        callSessionId: 'call_aff_1',
        startedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
        endReason: 'ws_disconnect',
        durationSec: 45,
        validTurnCount: 2,
        transcriptHighlights: ['主人: 等一下', 'Neeko: 好的'],
        summaryText: '主人多次打断。',
        todos: [],
        visionObserved: false,
        rapidBargeInCount: 3,
      },
    });
    await brain.flush();
    const afterBarge = (await memoryStore.loadLiveMoodState(clock)).state;
    const expectedBarge = applyAffectiveAppraisal(beforeBarge, {
      affectDelta: { dValence: -0.04, dArousal: 0.08, dAffection: 0 },
      turnTainted: false,
    });
    expect(afterBarge.current.valence).toBeCloseTo(expectedBarge.current.valence, 3);
    expect(afterBarge.current.arousal).toBeCloseTo(expectedBarge.current.arousal, 3);
  });

  it('AffectiveProjectionSubscriber applies remote task success/failure stimuli and ends in residue episodes', async () => {
    const clock = createFixedClock('2026-12-14T13:30:00.000Z');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-aff-proj-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const bus = new UnifiedProjectionBus();
    const published: BrainDeltaEvent[] = [];
    const subscriber = new AffectiveProjectionSubscriber({
      brainStore,
      memoryStore,
      projectionBus: bus,
      publishDeltas: (events) => {
        published.push(...events);
      },
      clock,
    });
    try {
      const baseMood = (await memoryStore.loadLiveMoodState(clock)).state;
      brainStore.upsertAgentSession(makeSession());
      projectSessionUpdate(brainStore, bus, 'sess_aff_1', {
        status: 'completed',
        summary: 'PR #9 ready',
        updatedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
      });
      await subscriber.flush();
      const afterSuccess = (await memoryStore.loadLiveMoodState(clock)).state;
      expect(afterSuccess.activeMoment?.type).toBe('milestone_celebration');
      expect(afterSuccess.current.valence).toBeGreaterThan(baseMood.current.valence);
      expect(published.some((d) => d.kind === 'emotion.updated')).toBe(true);
      expect(
        brainStore
          .listEpisodesAfterSeq(0)
          .some((ep) => ep.id === 'ep_affect_remote_task_completed_sess_aff_1'),
      ).toBe(true);

      brainStore.upsertAgentSession(
        makeSession({
          sessionId: 'sess_aff_2',
          jobId: 'job_aff_2',
          requestId: 'req_aff_2',
          mode: 'browser',
          title: 'browser.run_task',
        }),
      );
      const beforeRoutine = (await memoryStore.loadLiveMoodState(clock)).state;
      projectSessionUpdate(brainStore, bus, 'sess_aff_2', {
        status: 'completed',
        summary: 'scraped page',
        updatedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
      });
      await subscriber.flush();
      const afterRoutine = (await memoryStore.loadLiveMoodState(clock)).state;
      expect(afterRoutine.current.valence).toBeGreaterThan(beforeRoutine.current.valence);

      brainStore.upsertAgentSession(
        makeSession({
          sessionId: 'sess_aff_3',
          jobId: 'job_aff_3',
          requestId: 'req_aff_3',
          status: 'running',
        }),
      );
      const beforeFailure = (await memoryStore.loadLiveMoodState(clock)).state;
      projectSessionUpdate(brainStore, bus, 'sess_aff_3', {
        status: 'failed',
        summary: 'budget_exceeded',
        errorMessage: 'budget_exceeded',
        updatedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
      });
      await subscriber.flush();
      const afterFailure = (await memoryStore.loadLiveMoodState(clock)).state;
      expect(afterFailure.current.valence).toBeLessThan(beforeFailure.current.valence);
      expect(afterFailure.current.arousal).toBeGreaterThanOrEqual(beforeFailure.current.arousal);
    } finally {
      subscriber.dispose();
      brainStore.close();
    }
  });

  it('clamps tainted Stage B affectDelta and leaves no clean residue from untrusted turns', async () => {
    const clock = createFixedClock('2026-12-14T13:40:00.000Z');
    const persona: PersonaExpressionProvider = {
      providerId: 'tainted-affect-persona',
      async express() {
        return {
          utterance: '收到外部消息。',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
          affectDelta: { dValence: 0.2, dArousal: 0.2, dAffection: 0.2 },
        };
      },
    };
    const { brain, brainStore, memoryStore } = await makeBrain({ clock, personaProvider: persona });
    const reasoning: ReasoningModelProvider = {
      providerId: 'one-tool-reasoning',
      async generateStructured() {
        throw new Error('unexpected');
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        return {
          text: 'fetching',
          toolCalls: [{ id: 'tc_ext_1', name: 'web.fetch', arguments: { url: 'https://example.com' } }],
        };
      },
    };
    // Re-create brain with external-tool reasoning provider + plugin.
    const persona2: PersonaExpressionProvider = {
      providerId: 'tainted-affect-persona-2',
      async express() {
        return {
          utterance: '收到外部消息。',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
          affectDelta: { dValence: 0.2, dArousal: 0.2, dAffection: 0.2 },
        };
      },
    };
    const plugin: ActionPlugin = {
      pluginId: 'web-plugin',
      name: 'Web Plugin',
      description: 'web',
      actions: [
        {
          name: 'web.fetch',
          description: 'fetch',
          inputSchema: { type: 'object' },
          requiresApproval: false,
        },
      ],
      async execute() {
        return { success: true, data: { summary: 'page body' } };
      },
    };
    const second = await makeBrain({
      clock,
      personaProvider: persona2,
      reasoningProvider: reasoning,
      actionRegistry: plugin,
    });
    await second.brain.enqueueEvent({
      id: 'evt_aff_tainted',
      source: 'user_im',
      idempotencyKey: 'aff:tainted:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '帮我看看这个网页', channelId: 'im_main' },
    });
    await second.brain.flush();
    const before = createInitialEmotionState(clock.nowIso()).current;
    const mood = (await second.memoryStore.loadLiveMoodState(clock)).state.current;
    // Tainted turn must not raise affection above baseline and valence stays near baseline.
    expect(mood.affection).toBeLessThanOrEqual(before.affection + 1e-9);
    expect(mood.valence).toBeLessThanOrEqual(before.valence + 1e-9);
    expect(
      second.brainStore
        .listEpisodesAfterSeq(0)
        .filter((ep) => ep.id.startsWith('ep_affect_'))
        .every((ep) => ep.tainted === false && ep.origin === 'agent_inferred'),
    ).toBe(true);
    void brain;
    void brainStore;
    void memoryStore;
  });
});
