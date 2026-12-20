import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  emotionToAvatarHint,
  type IntrospectionReply,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust, syncProfileFromDreaming } from '@neeko/memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

class SpyReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'spy-self-reasoning';
  public structuredCalls = 0;
  public toolCalls = 0;

  constructor(
    private readonly structured:
      | IntrospectionReply
      | (() => IntrospectionReply),
  ) {}

  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    this.structuredCalls += 1;
    const data = typeof this.structured === 'function' ? this.structured() : this.structured;
    return { data: data as TOutput };
  }

  public async generateWithTools(
    _request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    this.toolCalls += 1;
    return { text: '', toolCalls: [] };
  }
}

class SpyPersonaProvider implements PersonaExpressionProvider {
  public readonly providerId = 'spy-self-persona';
  public lastInput: PersonaExpressionInput | null = null;

  public async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
    this.lastInput = input;
    return {
      utterance: `persona 渲染：${input.facts[0]?.summary ?? ''}`,
      avatarCommand: emotionToAvatarHint(input.emotionState),
      channel: 'im',
      priority: 'normal',
    };
  }
}

describe('M3 self-awareness introspection: grounded LLM + Stage B persona with deterministic fallback', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-self-introspect-'));
  });

  afterEach(async () => {
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  async function makeHarness(options: {
    reasoningProvider?: ReasoningModelProvider;
    personaProvider?: PersonaExpressionProvider;
  }) {
    const clock = createFixedClock('2026-12-19T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();

    brainStore.appendEpisode({
      id: 'ep_trusted',
      modality: 'dialogue',
      source: 'owner_im',
      role: 'user',
      channel: 'feishu',
      summary: '主人说喜欢喝热大麦茶',
      content: '主人说最近不爱冰美式，改成热大麦茶。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: clock.nowIso(),
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人偏好热饮',
      epistemicKind: 'observation',
      confidence: 0.85,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: clock.nowIso(),
      items: [
        {
          text: '喜欢喝热大麦茶',
          epistemicKind: 'observation',
          confidence: 0.85,
          episodeIds: ['ep_trusted'],
          updatedAt: clock.nowIso(),
        },
      ],
    });

    const deltas: import('@neeko/protocol').BrainDeltaEvent[] = [];
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: options.reasoningProvider,
      personaProvider: options.personaProvider,
    });
    brain.onDelta((batch) => {
      deltas.push(...batch);
    });
    await brain.start();
    brainsToStop.push(brain);

    return { brain, brainStore, deltas, clock };
  }

  it('uses the grounded LLM completion and renders it through the Stage B persona pipeline', async () => {
    const reasoning = new SpyReasoningProvider({
      reply: '我喜欢喝热大麦茶，喝着暖乎乎的。',
      citedEpisodeIds: ['ep_trusted'],
      lowConfidence: false,
      matchedTopic: 'preference',
    });
    const persona = new SpyPersonaProvider();
    const { brain, deltas, clock } = await makeHarness({
      reasoningProvider: reasoning,
      personaProvider: persona,
    });

    await brain.enqueueEvent({
      id: 'evt_self_1',
      source: 'user_im',
      idempotencyKey: 'self:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '你喜欢什么？' },
    });
    await brain.flush();

    expect(reasoning.structuredCalls).toBe(1);
    // Self-state route bypasses the tool-brain search loop.
    expect(reasoning.toolCalls).toBe(0);

    const outbox = deltas.filter((delta) => delta.kind === 'outbox.message');
    expect(outbox).toHaveLength(1);
    const message = outbox[0];
    if (message?.kind === 'outbox.message') {
      expect(message.message.content).toContain('persona 渲染：');
      expect(message.message.content).toContain('热大麦茶');
    }
    // Persona facts carry grounded clean provenance, never an invented episode.
    expect(
      persona.lastInput?.facts.some((fact) =>
        (fact.details?.provenanceEpisodeIds as string[] | undefined)?.includes('ep_trusted'),
      ),
    ).toBe(true);
    // Emotion residue (current vs baseline) rides along as a grounded fact.
    expect(persona.lastInput?.facts.some((fact) => fact.factId === 'self_state_residue')).toBe(true);
  });

  it('falls back to the deterministic reply when the LLM cites an unknown episode', async () => {
    const reasoning = new SpyReasoningProvider({
      reply: '我记得 ep_ghost 里说过我喜欢可乐。',
      citedEpisodeIds: ['ep_ghost'],
      lowConfidence: false,
    });
    const { brain, deltas, clock } = await makeHarness({ reasoningProvider: reasoning });

    await brain.enqueueEvent({
      id: 'evt_self_2',
      source: 'user_im',
      idempotencyKey: 'self:2',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '你喜欢什么？' },
    });
    await brain.flush();

    expect(reasoning.structuredCalls).toBe(1);
    expect(reasoning.toolCalls).toBe(0);

    const outbox = deltas.filter((delta) => delta.kind === 'outbox.message');
    const message = outbox[0];
    if (message?.kind === 'outbox.message') {
      // Hallucinated citation rejected; deterministic fallback keeps the grounded fact.
      expect(message.message.content).not.toContain('ep_ghost');
      expect(message.message.content).not.toContain('可乐');
      expect(message.message.content).toContain('热大麦茶');
    }
  });

  it('keeps the deterministic stub path offline without a structured LLM call', async () => {
    const { brain } = await makeHarness({});

    const reply = await brain.answerSelfStateQuestion('你喜欢什么？');
    expect(reply.reply).toContain('热大麦茶');
    expect(reply.citedEpisodeIds).toEqual(['ep_trusted']);
  });

  it('holds an allowed proactive candidate behind a pending approval; only approval releases it', async () => {
    const { brain, brainStore, deltas, clock } = await makeHarness({});

    const result = await brain.recordProactiveCandidate({
      id: 'cand_1',
      origin: 'curiosity',
      text: '想跟主人说句话',
      provenanceEpisodeIds: ['ep_trusted'],
    });

    expect(result.gate.allowed).toBe(true);
    expect(result.approval).not.toBeNull();
    expect(result.approval?.status).toBe('pending');
    expect(
      brainStore.getApproval(result.approval!.id)?.actionInvocation.actionName,
    ).toBe('neeko.send_proactive_message');

    // No external send before approval: the outbox stays empty.
    expect(deltas.filter((delta) => delta.kind === 'outbox.message')).toHaveLength(0);
    const approvalDelta = deltas.find((delta) => delta.kind === 'approval.updated');
    expect(approvalDelta).toBeDefined();
    const signal = deltas.find((delta) => delta.kind === 'self_awareness.updated');
    expect(signal).toBeDefined();
    if (signal?.kind === 'self_awareness.updated') {
      expect(signal.ideaCount).toBe(1);
      expect(typeof signal.gateAllowed).toBe('boolean');
    }

    // Owner approves: the frozen message is released into the outbox.
    deltas.length = 0;
    await brain.enqueueEvent({
      id: 'evt_appr_1',
      source: 'approval_decision',
      idempotencyKey: 'appr:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: result.approval!.id, decision: 'approved' },
    });
    await brain.flush();

    const outbox = deltas.filter((delta) => delta.kind === 'outbox.message');
    // The executed-ack message also rides the outbox; the frozen proactive
    // message is the one tagged proactive.
    const proactive = outbox.filter(
      (delta) => delta.kind === 'outbox.message' && delta.message.metadata?.proactive === true,
    );
    expect(proactive).toHaveLength(1);
    const message = proactive[0];
    if (message?.kind === 'outbox.message') {
      expect(message.message.content).toBe('想跟主人说句话');
      expect(message.message.metadata?.provenanceEpisodeIds).toEqual(['ep_trusted']);
    }
    expect(brainStore.getApproval(result.approval!.id)?.status).toBe('executed');
  });

  it('does not release a rejected proactive candidate into the outbox', async () => {
    const { brain, brainStore, deltas, clock } = await makeHarness({});

    const result = await brain.recordProactiveCandidate({
      id: 'cand_2',
      origin: 'reflection',
      text: '另一句话',
      provenanceEpisodeIds: ['ep_trusted'],
    });
    expect(result.gate.allowed).toBe(true);

    await brain.enqueueEvent({
      id: 'evt_rej_1',
      source: 'approval_decision',
      idempotencyKey: 'rej:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: result.approval!.id, decision: 'rejected' },
    });
    await brain.flush();

    // Rejection still sends an acknowledgment message; the proactive candidate
    // itself must never be released into the outbox.
    const proactive = deltas.filter(
      (delta) => delta.kind === 'outbox.message' && delta.message.metadata?.proactive === true,
    );
    expect(proactive).toHaveLength(0);
    expect(brainStore.getApproval(result.approval!.id)?.status).toBe('rejected');
  });

  it('exposes the residue and proactive approval cards in the self-awareness view', async () => {
    const { brain, brainStore } = await makeHarness({});

    const first = await brain.recordProactiveCandidate({
      id: 'cand_view_1',
      origin: 'curiosity',
      text: '想看看今天有什么有意思的项目',
      provenanceEpisodeIds: ['ep_trusted'],
    });

    const view = await brain.getSelfAwarenessView();
    expect(Number.isFinite(view.residue.dValence)).toBe(true);
    expect(Number.isFinite(view.residue.dArousal)).toBe(true);
    expect(Number.isFinite(view.residue.dAffection)).toBe(true);

    expect(view.proactiveApprovals).toHaveLength(1);
    const pending = view.proactiveApprovals[0]!;
    expect(pending.actionName).toBe('neeko.send_proactive_message');
    expect(pending.status).toBe('pending');
    expect(pending.summary).toBe('想看看今天有什么有意思的项目');
    expect(pending.provenanceEpisodeIds).toEqual(['ep_trusted']);
    expect(brainStore.getApproval(first.approval!.id)?.status).toBe('pending');
  });

  it('exposes retained profile revision history in the self-awareness view', async () => {
    const { brain, brainStore } = await makeHarness({});
    const nowIso = '2026-12-19T12:00:00.000Z';
    syncProfileFromDreaming({ repository: brainStore, nowIso });
    syncProfileFromDreaming({ repository: brainStore, nowIso });

    const view = await brain.getSelfAwarenessView();
    expect(view.profileHistory).toHaveLength(1);
    expect(view.profileHistory[0]?.revision).toBe(1);
    expect(view.profileHistory[0]?.source).toBe('dreaming');
    expect(view.profileHistory[0]?.entryCount).toBeGreaterThan(0);
  });
});
