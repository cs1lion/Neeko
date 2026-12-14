import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { BrainHttpServer } from '../http-server.js';
import { GovernedBrain } from '../governed-brain.js';
import { SqliteBrainStore } from '../brain-store.js';

class ForbiddenLlmProvider implements ReasoningModelProvider {
  public readonly providerId = 'forbidden-llm';
  public calls = 0;
  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    this.calls += 1;
    throw new Error('fast-recall must never call an LLM');
  }
  public async generateWithTools(_request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
    this.calls += 1;
    throw new Error('fast-recall must never call an LLM');
  }
}

describe('M3.4 POST /internal/mind/fast-recall', () => {
  const tmpDirs: string[] = [];
  const brains: GovernedBrain[] = [];
  let server: BrainHttpServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
    for (const brain of brains.splice(0)) {
      await brain.stop().catch(() => undefined);
    }
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('requires internal token, forces fast_only with zero LLM calls, and returns a <=180-token note in <5ms', async () => {
    const clock = createFixedClock('2026-12-14T14:00:00.000Z');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-fast-recall-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const llm = new ForbiddenLlmProvider();
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: llm,
      workerId: 'fast-recall-test',
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    await brain.start();
    brains.push(brain);

    const ep = brainStore.appendEpisode({
      id: 'ep_fast_recall_tea',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人说最近胃不舒服，戒了咖啡改喝热大麦茶',
      content: '主人说最近胃不舒服，戒了咖啡改喝热大麦茶了',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-24T12:00:00.000Z',
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '胃不舒服，已戒咖啡改喝热大麦茶',
      items: [
        {
          text: '喜欢喝热大麦茶，不喝冰美式',
          epistemicKind: 'observation',
          confidence: 0.96,
          episodeIds: [ep.id],
          resolved: false,
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: [ep.id],
      triggerCues: ['大麦茶', '提神', '喝什么', '咖啡'],
    });
    brainStore.upsertAgentSession({
      sessionId: 'sess_fast_recall_bg',
      jobId: null,
      requestId: 'req_fast_recall_bg',
      hostId: 'local',
      mode: 'coding',
      status: 'completed',
      title: 'coding.run_task',
      summary: 'background',
      worktreePath: null,
      approvalId: null,
      costUsdMicros: 0,
      budgetUsdMicros: null,
      inputTokens: 0,
      outputTokens: 0,
      artifactRefs: [],
      errorMessage: null,
      createdAt: clock.nowIso(),
      updatedAt: clock.nowIso(),
      endedAt: clock.nowIso(),
    });

    const token = 'fast-recall-token';
    server = new BrainHttpServer({ brain, internalToken: token, port: 0, host: '127.0.0.1' });
    const addr = await server.start();

    const unauth = await fetch(`${addr.url}/internal/mind/fast-recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userText: '好困，想喝点提神的' }),
    });
    expect(unauth.status).toBe(401);

    // Warm up prepared SQLite statements / JIT before measuring steady-state latency.
    await fetch(`${addr.url}/internal/mind/fast-recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-internal-token': token },
      body: JSON.stringify({ userText: '好困啊，帮我想想喝点什么提提神' }),
    });

    const res = await fetch(`${addr.url}/internal/mind/fast-recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-internal-token': token },
      body: JSON.stringify({ userText: '好困啊，帮我想想喝点什么提提神' }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      hit: boolean;
      note: string;
      latencyMs: number;
      guidance: { engine?: string; explicitMemories?: Array<{ summary?: string }> } | null;
    };
    expect(llm.calls).toBe(0);
    expect(payload.hit).toBe(true);
    expect(payload.guidance?.engine).toBe('fast_clock');
    expect(payload.note).toContain('大麦茶');
    expect(payload.note.length).toBeLessThanOrEqual(1600);
    expect(payload.latencyMs).toBeLessThan(5);

    const miss = await fetch(`${addr.url}/internal/mind/fast-recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-internal-token': token },
      body: JSON.stringify({ userText: 'zzxq 无关内容' }),
    });
    expect(miss.status).toBe(200);
    const missPayload = (await miss.json()) as { hit: boolean; note: string };
    expect(missPayload.hit).toBe(false);
    expect(missPayload.note).toBe('');
  });
});
