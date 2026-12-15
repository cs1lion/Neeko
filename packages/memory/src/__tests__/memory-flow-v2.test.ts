import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  createInitialEmotionState,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FileMemoryStore,
  SqliteMemoryRepository,
  compileSpeculativeWorkingSelf,
  createMemoryEngine,
  removeTreeRobust,
  resolveOpenLoopItemsFromText,
  resolveSlotEvidenceEpisodeIds,
  selectableSlotItems,
  type LlmAdapter,
} from '../index.js';

function makeLlm(
  handler: (req: ReasoningStructuredRequest<unknown>) => unknown,
): LlmAdapter {
  return {
    providerId: 'mock-flow-llm',
    async generateStructured<T>(
      req: ReasoningStructuredRequest<T>,
    ): Promise<ReasoningStructuredResponse<T>> {
      return { data: req.outputSchema.parse(handler(req as ReasoningStructuredRequest<unknown>)) };
    },
  };
}

const quietLlm: LlmAdapter = {
  providerId: 'stub-deterministic-reasoning',
  async generateStructured<T>(req: ReasoningStructuredRequest<T>) {
    return { data: req.outputSchema.parse({}) };
  },
};

describe('Memory Flow v2 — active evidence, visibility/character isolation, scoped coexistence', () => {
  const repos: SqliteMemoryRepository[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const repo of repos.splice(0)) {
      try {
        repo.close();
      } catch {
        // ignore
      }
    }
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  function createRepo(clock = createFixedClock('2026-12-15T10:00:00.000Z')) {
    const repo = new SqliteMemoryRepository({ dbPath: ':memory:', clock });
    repo.init();
    repos.push(repo);
    return repo;
  }

  it('W02 supersede attaches only the active item evidence and never resurrects old superseded excerpts', async () => {
    const clock = createFixedClock('2026-12-18T10:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });
    const oldEp = repo.appendEpisode({
      id: 'ep_v2_old_coffee',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人每天早上都喝冰美式咖啡',
      content: '主人每天早上都要来一杯冰美式咖啡。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-01T08:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '喜欢冰美式咖啡',
      items: [
        {
          text: '喜欢冰美式咖啡',
          epistemicKind: 'observation',
          confidence: 0.92,
          episodeIds: [oldEp.id],
          updatedAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [oldEp.id],
      triggerCues: ['咖啡', '冰美式', '提神', '喝什么'],
    });
    const newEp = repo.appendEpisode({
      id: 'ep_v2_new_barley',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人胃不舒服，戒了冰美式改喝热大麦茶',
      content: '最近胃不舒服，戒了冰美式，以后改喝热大麦茶了。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-18T09:00:00.000Z',
    });
    const delta = engine.applyLiveDelta({
      userText: '最近胃不舒服，戒了冰美式，以后改喝热大麦茶了',
      episodeId: newEp.id,
    });
    expect(delta.preferenceUpdated).toBe(true);

    const slot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.preference_life')!;
    expect(slot.provenanceEpisodeIds).toContain(newEp.id);
    expect(slot.items.some((i) => i.superseded === true && i.text.includes('冰美式'))).toBe(true);
    expect(slot.items.some((i) => i.superseded !== true && i.text.includes('大麦茶'))).toBe(true);

    const evidenceIds = resolveSlotEvidenceEpisodeIds(slot);
    expect(evidenceIds[0]).toBe(newEp.id);
    expect(evidenceIds).not.toContain(oldEp.id);

    const recalled = await engine.recall({
      userText: '好困啊，帮我想想喝点什么提神的',
      strategy: 'fast_only',
    });
    const pref = recalled.guidance?.explicitMemories.find(
      (m) => m.slotKey === 'user.preference_life',
    );
    expect(pref).toBeDefined();
    expect(pref?.linkedExcerpts.join('\n')).toContain('大麦茶');
    // The old superseded episode ("每天早上都要来一杯冰美式咖啡") must not appear.
    expect(pref?.linkedExcerpts.join('\n')).not.toContain('每天早上');
    expect(pref?.provenanceEpisodeIds?.[0]).toBe(newEp.id);
    expect(pref?.epistemicKind).toBe('observation');
  });

  it('filters expired items (validUntil) from selectable items and evidence resolution', () => {
    const nowMs = Date.parse('2026-12-15T10:00:00.000Z');
    const slot = {
      id: 1,
      slotKey: 'user.preference_life',
      family: 'user' as const,
      format: 'structured' as const,
      summaryText: '夏天喜欢冰饮',
      items: [
        {
          text: '夏天喜欢冰饮',
          epistemicKind: 'observation' as const,
          confidence: 0.8,
          episodeIds: ['ep_expired'],
          updatedAt: '2026-07-01T00:00:00.000Z',
          validUntil: '2026-09-01T00:00:00.000Z',
        },
        {
          text: '冬天喜欢热饮',
          epistemicKind: 'observation' as const,
          confidence: 0.9,
          episodeIds: ['ep_active'],
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      epistemicKind: 'observation' as const,
      confidence: 0.9,
      evidenceSessionCount: 1,
      modeAffinity: 'companion' as const,
      characterId: 'neeko',
      visibilityScope: 'private:neeko',
      triggerCues: ['喝什么'],
      provenanceEpisodeIds: ['ep_expired', 'ep_active'],
      updatedAt: '2026-11-01T00:00:00.000Z',
    };
    expect(selectableSlotItems(slot, nowMs).map((i) => i.text)).toEqual(['冬天喜欢热饮']);
    expect(resolveSlotEvidenceEpisodeIds(slot, { nowMs })).toEqual(['ep_active']);
  });

  it('preserves visibilityScope when updates omit it and enforces character/visibility filters on lookups', () => {
    const clock = createFixedClock('2026-12-15T10:00:00.000Z');
    const repo = createRepo(clock);
    const shared = repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人喜欢干净桌面',
      visibilityScope: 'shared:loft',
      provenanceEpisodeIds: ['ep_neeko_shared'],
      updatedAt: clock.nowIso(),
    });
    expect(shared.visibilityScope).toBe('shared:loft');
    const updated = repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人喜欢干净桌面和暖色灯光',
      provenanceEpisodeIds: ['ep_neeko_shared'],
      updatedAt: clock.nowIso(),
    });
    expect(updated.visibilityScope).toBe('shared:loft');

    repo.appendEpisode({
      id: 'ep_neeko_only',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: 'neeko 独有记忆',
      content: 'neeko 独有记忆内容',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'neeko',
      visibilityScope: 'private:neeko',
      createdAt: clock.nowIso(),
    });
    repo.appendEpisode({
      id: 'ep_aris_only',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: 'aris 私密记忆',
      content: 'aris 私密记忆内容',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'aris',
      visibilityScope: 'private:aris',
      createdAt: clock.nowIso(),
    });
    expect(
      repo.getEpisodesByIds(['ep_neeko_only', 'ep_aris_only'], { characterId: 'neeko' }).map(
        (ep) => ep.id,
      ),
    ).toEqual(['ep_neeko_only']);
    expect(
      repo
        .getEpisodesByIds(['ep_neeko_only', 'ep_aris_only'], {
          characterId: 'neeko',
          allowedVisibilityScopes: ['shared:loft'],
        })
        .map((ep) => ep.id),
    ).toEqual([]);
  });

  it('Dreaming only ingests episodes for the requested character', async () => {
    const clock = createFixedClock('2026-12-15T23:00:00.000Z');
    const repo = createRepo(clock);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-dream-char-'));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'mem'), clock });
    await memoryStore.init();
    repo.appendEpisode({
      id: 'ep_neeko_clean',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: 'neeko 今天完成了整理',
      content: 'neeko 今天完成了桌面整理。',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'neeko',
      createdAt: '2026-12-15T10:00:00.000Z',
    });
    repo.appendEpisode({
      id: 'ep_aris_private',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: 'ARIS_PRIVATE_SECRET 不应进入 neeko 巩固',
      content: 'ARIS_PRIVATE_SECRET 这是 aris 的私密内容。',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'aris',
      createdAt: '2026-12-15T10:05:00.000Z',
    });
    let capturedPrompt = '';
    const llm = makeLlm((req) => {
      capturedPrompt = req.messages.map((m) => m.content).join('\n');
      return {
        diaryTitle: '角色隔离日记',
        diaryHighlights: ['整理了桌面'],
        reflection: '只处理当前角色可见记忆。',
        noteUpdates: [],
        slotUpdates: [],
      };
    });
    const engine = createMemoryEngine({ repository: repo, memoryStore, clock, llmAdapter: llm });
    const res = await engine.consolidate({ diaryDate: '2026-12-15', characterId: 'neeko' });
    expect(res.executed).toBe(true);
    expect(capturedPrompt).toContain('ep_neeko_clean');
    expect(capturedPrompt).not.toContain('ep_aris_private');
    expect(capturedPrompt).not.toContain('ARIS_PRIVATE_SECRET');
  });

  it('maps LLM item c-indices to the selectable menu (after superseded filtering) and keeps scoped prefs coexisting', async () => {
    const clock = createFixedClock('2026-12-15T10:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({
      repository: repo,
      clock,
      llmAdapter: quietLlm,
    });
    const baselineEp = repo.appendEpisode({
      id: 'ep_solitude',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '平时喜欢独处',
      content: '平时压力大时更喜欢一个人独处。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    const slot = repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '平时喜欢独处',
      items: [
        { text: '平时喜欢独处', epistemicKind: 'observation', confidence: 0.9, episodeIds: [baselineEp.id], updatedAt: '2026-12-01T10:00:00.000Z' },
      ],
      provenanceEpisodeIds: [baselineEp.id],
      triggerCues: ['独处'],
      updatedAt: '2026-12-01T10:00:00.000Z',
    });
    // Add a scoped preference via live delta; the unscoped baseline must survive.
    const scopedEp = repo.appendEpisode({
      id: 'ep_interview_company',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '面试期间希望有人陪伴',
      content: '面试准备期间其实希望能有人陪着。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-15T09:00:00.000Z',
    });
    const delta = engine.applyLiveDelta({
      userText: '面试准备期间我更喜欢有人陪着',
      episodeId: scopedEp.id,
    });
    expect(delta.applied).toBe(true);
    const updatedSlot = repo.getMentalStateSlotById(slot.id)!;
    expect(updatedSlot.items.some((i) => i.text.includes('独处') && i.superseded !== true)).toBe(true);
    expect(updatedSlot.items.some((i) => i.text.includes('有人陪着') && i.superseded !== true)).toBe(true);

    // Now test LLM c-index mapping with raw items [superseded, A(active), B(active)].
    const epA = repo.appendEpisode({
      id: 'ep_item_a',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '活性条目 A',
      content: '活性条目 A 的证据内容。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-15T09:10:00.000Z',
    });
    const epB = repo.appendEpisode({
      id: 'ep_item_b',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '活性条目 B',
      content: '活性条目 B 的证据内容。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-15T09:20:00.000Z',
    });
    const mappingSlot = repo.upsertMentalStateSlot({
      slotKey: 'user.support_pattern',
      summaryText: '支持方式条目',
      items: [
        { text: '旧条目已失效', epistemicKind: 'observation', confidence: 0.8, episodeIds: ['ep_stale'], updatedAt: '2026-11-01T00:00:00.000Z', superseded: true },
        { text: '条目 A 有效', epistemicKind: 'observation', confidence: 0.8, episodeIds: [epA.id], updatedAt: '2026-12-15T09:10:00.000Z' },
        { text: '条目 B 有效', epistemicKind: 'observation', confidence: 0.8, episodeIds: [epB.id], updatedAt: '2026-12-15T09:20:00.000Z' },
      ],
      provenanceEpisodeIds: ['ep_stale', epA.id, epB.id],
      triggerCues: ['支持方式'],
      updatedAt: '2026-12-15T09:20:00.000Z',
    });
    const llm = makeLlm(() => ({
      thinking: '选择第二条可见支持条目。',
      tentativeIntent: '按条目 B 的支持方式回应当前压力。',
      uncertainty: 'low',
      interactionMode: 'companion',
      selectedSlots: [{ id: mappingSlot.id, c: [1], discretion: 'explicit_mention' }],
      selectedEpisodeIds: [],
    }));
    const llmEngine = createMemoryEngine({
      repository: repo,
      clock,
      llmAdapter: llm,
    });
    const recalled = await llmEngine.recall({
      userText: '最近压力有点大，按我舒服的方式支持我',
      strategy: 'llm_preferred',
      recentTurns: [],
    });
    const memory = recalled.guidance?.explicitMemories.find(
      (m) => m.slotKey === 'user.support_pattern',
    );
    expect(memory?.linkedExcerpts.join('\n')).toContain('活性条目 B');
    expect(memory?.linkedExcerpts.join('\n')).not.toContain('活性条目 A');
    expect(recalled.guidance?.tentativeIntent).toBe('按条目 B 的支持方式回应当前压力。');
    expect(recalled.guidance?.uncertainty).toBe('low');
  });

  it('M7.0: text-only slots emit anticipatoryCards while expired structured items stay excluded under FixedClock', () => {
    const clock = createFixedClock('2026-12-20T10:00:00.000Z');
    const repo = createRepo(clock);

    const epResidue = repo.appendEpisode({
      id: 'ep_m70_residue',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '昨晚聊完架构后心情特别踏实',
      content: '昨晚把架构理顺之后心情特别踏实。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-19T22:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.emotional_residue',
      format: 'text',
      summaryText: '昨晚一起理顺架构后的安心余韵',
      items: [],
      provenanceEpisodeIds: [epResidue.id],
      triggerCues: ['踏实', '余韵'],
      updatedAt: '2026-12-19T22:05:00.000Z',
    });

    // Structured open_loop where every item has already expired before clock.nowMs()
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      format: 'structured',
      summaryText: '过期旧待办摘要',
      items: [
        {
          text: '上周交的临时表单',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_m70_old_loop'],
          updatedAt: '2026-12-10T10:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          resolved: false,
        },
      ],
      provenanceEpisodeIds: ['ep_m70_old_loop'],
      triggerCues: ['表单'],
      updatedAt: '2026-12-10T10:00:00.000Z',
    });

    const bundle = compileSpeculativeWorkingSelf({
      repository: repo,
      moodState: createInitialEmotionState(clock.nowIso()),
      clock,
    });

    const residueCard = bundle.anticipatoryCards.find(
      (card) => card.slotKey === 'relationship.emotional_residue',
    );
    expect(residueCard).toBeDefined();
    expect(residueCard?.evidenceSummary).toContain('踏实');
    expect(
      bundle.anticipatoryCards.some((card) => card.slotKey === 'relationship.open_loop'),
    ).toBe(false);
    expect(bundle.somaticPriming.topOpenLoop).toBeNull();

    // Provenance array keeps chronological append order for audit, while
    // resolveSlotEvidenceEpisodeIds resolves the newest episode first.
    const updated = repo.upsertMentalStateSlot({
      slotKey: 'relationship.emotional_residue',
      summaryText: '今天早起喝茶很轻松',
      provenanceEpisodeIds: ['ep_m70_newer'],
      updatedAt: clock.nowIso(),
    });
    expect(updated.provenanceEpisodeIds).toEqual([epResidue.id, 'ep_m70_newer']);
    expect(resolveSlotEvidenceEpisodeIds(updated, { nowMs: clock.nowMs() })).toEqual([
      'ep_m70_newer',
      epResidue.id,
    ]);
  });

  it('M7.1: four-state hybrid escalation gate skips bare greetings, escalates premise assertions/recency conflicts/uncovered mixed entities under fast_first', async () => {
    const clock = createFixedClock('2026-12-20T10:00:00.000Z');
    const repo = createRepo(clock);

    const epLoft = repo.appendEpisode({
      id: 'ep_m71_loft',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '阁楼暖灯叫做焦糖流星',
      content: '主人给阁楼暖灯取名焦糖流星。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-10T10:00:00.000Z',
    });
    const loftSlot = repo.upsertMentalStateSlot({
      slotKey: 'shared.world_rule',
      summaryText: '阁楼暖灯叫焦糖流星',
      items: [
        {
          text: '阁楼暖灯叫焦糖流星',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [epLoft.id],
          updatedAt: '2026-12-10T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [epLoft.id],
      triggerCues: ['好累', '暖灯', '阁楼'],
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.turning_point',
      summaryText: '一起熬夜修完 WebGL 渲染管线',
      items: [
        {
          text: '一起熬夜修完 WebGL 渲染管线',
          epistemicKind: 'observation',
          confidence: 0.92,
          episodeIds: [epLoft.id],
          updatedAt: '2026-12-10T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [epLoft.id],
      triggerCues: ['海边', '那次', '上次'],
    });

    let llmCalls = 0;
    const llm = makeLlm(() => {
      llmCalls += 1;
      return {
        thinking: '核对证据后给出克制澄清。',
        tentativeIntent: '记录里没有一起看海边日出，温和澄清。',
        uncertainty: 'medium',
        evidenceGaps: ['未找到共同去海边看日出的记录'],
        interactionMode: 'companion',
        selectedSlots: [{ id: loftSlot.id, discretion: 'explicit_mention' }],
        selectedEpisodeIds: [],
      };
    });
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: llm });

    // 1) Bare greeting -> zero LLM calls even with live llmAdapter under fast_first
    const greet = await engine.recall({ userText: '早安', strategy: 'fast_first' });
    expect(greet.trace.escalatedToLlm).toBe(false);
    expect(greet.trace.escalationReason).toBe('bare_greeting_fast_pass');
    expect(llmCalls).toBe(0);

    // 2) Premise assertion ("上次我们一起...") -> forced escalation even if cue hits high confidence
    const premise = await engine.recall({
      userText: '上次我们一起去海边看日出，你还记得吗？',
      strategy: 'fast_first',
    });
    expect(premise.trace.escalatedToLlm).toBe(true);
    expect(premise.trace.escalationReason).toBe('premise_assertion');
    expect(premise.trace.escalationBenefit).toBe(1);
    expect(premise.guidance?.evidenceGaps).toContain('未找到共同去海边看日出的记录');
    expect(llmCalls).toBe(1);

    // 3) Mixed entity uncovered ("好累" hits cue with high confidence, but "C++23" is uncovered)
    const mixed = await engine.recall({
      userText: '好累啊，帮我看看刚才说的 C++23 协程报错是什么',
      strategy: 'fast_first',
    });
    expect(mixed.trace.escalatedToLlm).toBe(true);
    expect(mixed.trace.escalationReason).toBe('mixed_entity_uncovered');
    expect(llmCalls).toBe(2);

    // 4) Voice hot-path `fast_only` NEVER escalates even on premise assertion
    const voiceOnly = await engine.recall({
      userText: '上次我们一起去海边看日出，你还记得吗？',
      strategy: 'fast_only',
    });
    expect(voiceOnly.trace.escalatedToLlm).toBe(false);
    expect(llmCalls).toBe(2);
  });

  it('M7.2 (B7 + B8): open-loop recomputes summaryText & preserves characterId/visibilityScope; Dreaming keeps full preview, protects unscoped baseline, isolates character cursors, and blocks assistant-only self-provenance', async () => {
    const clock = createFixedClock('2026-12-20T23:00:00.000Z');
    const repo = createRepo(clock);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m72-b7b8-'));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'mem'), clock });
    await memoryStore.init();

    // B7: multi-character open-loop resolution recomputes summaryText & keeps characterId/visibilityScope
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '未完待办：修自行车刹车；写周报',
      items: [
        {
          text: '修自行车刹车',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_aris_1'],
          resolved: false,
          updatedAt: '2026-12-19T10:00:00.000Z',
        },
        {
          text: '写周报',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_aris_2'],
          resolved: false,
          updatedAt: '2026-12-19T10:00:00.000Z',
        },
      ],
      characterId: 'aris',
      visibilityScope: 'shared:loft',
      updatedAt: '2026-12-19T10:00:00.000Z',
    });

    const resolved = resolveOpenLoopItemsFromText(
      repo,
      '今天终于把自行车刹车修好了',
      clock.nowIso(),
      { characterId: 'aris' },
    );
    expect(resolved.resolvedCount).toBe(1);
    const arisSlot = repo
      .listMentalStateSlots('aris')
      .find((s) => s.slotKey === 'relationship.open_loop')!;
    expect(arisSlot.characterId).toBe('aris');
    expect(arisSlot.visibilityScope).toBe('shared:loft');
    expect(arisSlot.summaryText).toBe('未完待办：写周报');
    expect(arisSlot.summaryText).not.toContain('自行车刹车');
    // Must not accidentally leak into neeko's slots
    expect(
      repo.listMentalStateSlots('neeko').some((s) => s.slotKey === 'relationship.open_loop'),
    ).toBe(false);

    // B8: Seed 14 slots for neeko so slot #14 is beyond old .slice(0, 12) cutoff,
    // plus an unscoped baseline item on user.preference_life.
    for (let i = 1; i <= 13; i += 1) {
      repo.upsertMentalStateSlot({
        slotKey: `user.extra_slot_${String(i).padStart(2, '0')}`,
        summaryText: `扩展槽位 ${i}`,
        updatedAt: clock.nowIso(),
      });
    }
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '平时喜欢安静独处',
      items: [
        {
          text: '平时喜欢安静独处',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: ['ep_baseline'],
          updatedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: ['ep_baseline'],
      updatedAt: '2026-12-01T10:00:00.000Z',
    });

    const epUserNeeko = repo.appendEpisode({
      id: 'ep_b8_neeko_owner',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '面试准备期间希望有人陪着',
      content: '这两周面试准备期间希望有人陪着鼓励我。',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'neeko',
      createdAt: '2026-12-20T18:00:00.000Z',
    });
    const epAssistantOnly = repo.appendEpisode({
      id: 'ep_b8_neeko_assistant',
      modality: 'dialogue',
      source: 'user_im',
      role: 'assistant',
      channel: 'im',
      summary: '助手猜测主人喜欢吃香菜',
      content: '我猜主人应该很喜欢吃香菜吧。',
      origin: 'agent_inferred',
      tainted: false,
      characterId: 'neeko',
      createdAt: '2026-12-20T18:05:00.000Z',
    });
    const epAris = repo.appendEpisode({
      id: 'ep_b8_aris_owner',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: 'Aris 角色独立情节',
      content: 'Aris 记录一条独立工作备忘。',
      origin: 'owner_trusted',
      tainted: false,
      characterId: 'aris',
      createdAt: '2026-12-20T19:00:00.000Z',
    });

    const capturedPrompts: string[] = [];
    const dreamLlm = makeLlm((req) => {
      capturedPrompts.push(req.messages.map((m) => m.content).join('\n'));
      return {
        diaryTitle: 'B8 夜间整理',
        diaryHighlights: ['验证基线保护与防自证'],
        reflection: '保持稳定。',
        noteUpdates: [],
        slotUpdates: [
          {
            slotKey: 'user.preference_life',
            summaryText: '面试准备期间希望有人陪着',
            items: [
              {
                text: '面试准备期间希望有人陪着',
                epistemicKind: 'observation',
                confidence: 0.9,
                episodeIds: [epUserNeeko.id],
                situationalScope: 'interview_prep',
              },
            ],
            epistemicKind: 'observation',
            confidence: 0.9,
            triggerCues: ['面试'],
            provenanceEpisodeIds: [epUserNeeko.id],
          },
          {
            // Should be REJECTED: cites ONLY assistant/agent_inferred episode for a user.* slot!
            slotKey: 'user.self_view',
            summaryText: '主人很喜欢吃香菜',
            items: [
              {
                text: '喜欢吃香菜',
                epistemicKind: 'observation',
                confidence: 0.9,
                episodeIds: [epAssistantOnly.id],
              },
            ],
            epistemicKind: 'observation',
            confidence: 0.9,
            triggerCues: ['香菜'],
            provenanceEpisodeIds: [epAssistantOnly.id],
          },
        ],
      };
    });

    // Consolidate aris FIRST — must NOT advance neeko's cursor!
    const arisEngine = createMemoryEngine({
      repository: repo,
      memoryStore,
      clock,
      characterId: 'aris',
      llmAdapter: makeLlm(() => ({
        diaryTitle: 'Aris 日记',
        diaryHighlights: ['Aris 独立整理'],
        reflection: 'ok',
        noteUpdates: [],
        slotUpdates: [],
      })),
    });
    const arisRes = await arisEngine.consolidate({ diaryDate: '2026-12-20' });
    expect(arisRes.digestedCount).toBe(1);
    expect(epAris.seq).toBeGreaterThan(epUserNeeko.seq);

    // Now consolidate neeko — must still digest neeko's earlier episodes!
    const neekoEngine = createMemoryEngine({
      repository: repo,
      memoryStore,
      clock,
      characterId: 'neeko',
      llmAdapter: dreamLlm,
    });
    const neekoRes = await neekoEngine.consolidate({ diaryDate: '2026-12-20' });
    expect(neekoRes.executed).toBe(true);
    expect(neekoRes.digestedCount).toBe(2);
    // Full slot preview includes all slots (not truncated at 12)
    expect(capturedPrompts[0]).toContain('user.extra_slot_13');
    expect(capturedPrompts[0]).toContain('平时喜欢安静独处');
    // Unscoped baseline item preserved alongside scoped interview_prep item
    const prefSlot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.preference_life')!;
    expect(prefSlot.items.some((i) => i.text === '平时喜欢安静独处')).toBe(true);
    expect(
      prefSlot.items.some(
        (i) => i.text === '面试准备期间希望有人陪着' && i.situationalScope === 'interview_prep',
      ),
    ).toBe(true);
    // Assistant-only provenance rejected for user.self_view
    expect(neekoRes.rejectedSlotUpdates.some((r) => r.slotKey === 'user.self_view')).toBe(true);
    expect(
      repo.listMentalStateSlots('neeko').some((s) => s.slotKey === 'user.self_view'),
    ).toBe(false);
  });

  it('M7.3: enforces asOfIso causal cutoff across repository lookups, fast-clock, and Mind LLM recall', async () => {
    const clock = createFixedClock('2026-12-25T10:00:00.000Z');
    const repo = createRepo(clock);

    const epPast = repo.appendEpisode({
      id: 'ep_asof_past',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '早些时候买了青柠气泡水',
      content: '2026-12-10 买了青柠气泡水放在冰箱。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-10T10:00:00.000Z',
    });
    const epFuture = repo.appendEpisode({
      id: 'ep_asof_future',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '后来改成了乌龙气泡茶',
      content: '2026-12-22 改成了乌龙气泡茶放在冰箱。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-22T10:00:00.000Z',
    });

    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '乌龙气泡茶',
      items: [
        {
          text: '喜欢青柠气泡水',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [epPast.id],
          validFrom: '2026-12-10T10:00:00.000Z',
          updatedAt: '2026-12-10T10:00:00.000Z',
        },
        {
          text: '改喝乌龙气泡茶',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [epFuture.id],
          validFrom: '2026-12-22T10:00:00.000Z',
          updatedAt: '2026-12-22T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [epPast.id, epFuture.id],
      triggerCues: ['冰箱', '气泡', '青柠', '乌龙'],
      updatedAt: '2026-12-22T10:00:00.000Z',
    });

    const cutoffIso = '2026-12-15T12:00:00.000Z';
    expect(repo.listEpisodesAfterSeq(0, { asOfIso: cutoffIso }).map((e) => e.id)).toEqual([
      epPast.id,
    ]);
    expect(
      repo.getEpisodesByIds([epPast.id, epFuture.id], { asOfIso: cutoffIso }).map((e) => e.id),
    ).toEqual([epPast.id]);
    expect(
      repo.searchEpisodesFts('冰箱 气泡', 5, { asOfIso: cutoffIso }).map((e) => e.id),
    ).toEqual([epPast.id]);

    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });
    const pastRecall = await engine.recall({
      userText: '冰箱里那个青柠气泡饮品还有吗？',
      strategy: 'fast_only',
      asOfIso: cutoffIso,
    });
    const pastSerialized = JSON.stringify(pastRecall.guidance);
    expect(pastSerialized).toContain('青柠气泡水');
    expect(pastSerialized).not.toContain('乌龙气泡茶');

    const futureRecall = await engine.recall({
      userText: '冰箱里那个乌龙气泡茶还有吗？',
      strategy: 'fast_only',
      asOfIso: '2026-12-25T10:00:00.000Z',
    });
    expect(JSON.stringify(futureRecall.guidance)).toContain('乌龙气泡茶');
  });

  it('B4: applyLiveDelta deduplicates somaticEvents in-place on user.somatic_trace, preserves baseline items, and immediately drives SomaticBiasProfile', () => {
    const clock = createFixedClock('2026-12-15T14:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    // Seed an existing baseline user.somatic_trace item (unscoped)
    repo.upsertMentalStateSlot({
      slotKey: 'user.somatic_trace',
      summaryText: '晚上累了只想在暖灯下安静瘫沙发',
      items: [
        {
          text: '晚上累了只想在暖灯下安静瘫沙发',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_base_sofa'],
          updatedAt: '2026-12-10T22:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: ['ep_base_sofa'],
      updatedAt: '2026-12-10T22:00:00.000Z',
    });

    const beforeBias = engine.compileWorkingSelf({
      moodState: createInitialEmotionState(clock.nowIso()),
    }).somaticBias;

    const first = engine.applyLiveDelta({
      userText: '',
      episodeId: 'ep_somatic_1',
      moodState: createInitialEmotionState(clock.nowIso()),
      somaticEvents: [
        {
          kind: 'head_pat',
          zone: 'head',
          count: 2,
          maxEscalationLevel: 2,
          summary: '主人温柔地摸了摸 Neeko 的头',
        },
        {
          kind: 'head_pat',
          zone: 'head',
          count: 1,
          maxEscalationLevel: 3,
          summary: '主人又轻轻摸了摸头',
        },
      ],
    });
    expect(first.applied).toBe(true);
    expect(first.somaticUpdated).toBe(true);
    expect(first.updatedSlotKeys).toContain('user.somatic_trace');
    expect(first.workingSelf.somaticBias.blushSensitivity).toBeGreaterThan(
      beforeBias.blushSensitivity,
    );
    expect(first.workingSelf.somaticBias.closenessBias).toBeGreaterThan(beforeBias.closenessBias);

    // Second live delta for the same kind:zone updates in-place instead of appending duplicate spam items.
    engine.applyLiveDelta({
      userText: '',
      episodeId: 'ep_somatic_2',
      moodState: createInitialEmotionState(clock.nowIso()),
      somaticEvents: [
        {
          kind: 'head_pat',
          zone: 'head',
          count: 1,
          maxEscalationLevel: 1,
          summary: '睡前摸头道晚安',
        },
      ],
    });

    const slot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.somatic_trace')!;
    expect(slot.items).toHaveLength(2);
    expect(slot.items.some((i) => i.text === '晚上累了只想在暖灯下安静瘫沙发')).toBe(true);
    const patItems = slot.items.filter((i) => i.situationalScope === 'somatic:head_pat:head');
    expect(patItems).toHaveLength(1);
    expect(patItems[0]?.text).toContain('睡前摸头道晚安');
    expect(patItems[0]?.episodeIds).toEqual(['ep_somatic_1', 'ep_somatic_2']);
  });

  it('M7.3: emits factual-verification directorNote on shared-premise queries and demotes unreferenced emotional slots during practical recaps', async () => {
    const clock = createFixedClock('2026-12-15T16:00:00.000Z');
    const repo = createRepo(clock);

    const epBeach = repo.appendEpisode({
      id: 'ep_beach_solo',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '自己去海边看日出阴天没看着',
      content: '周末我自己去海边走了走，本来想看日出，结果阴天啥也没看着。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-15T08:00:00.000Z',
    });
    const epHouse = repo.appendEpisode({
      id: 'ep_recap_house',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '正事：考虑换离公司近点的房子',
      content: '对了说个正事，室友下个月搬走，考虑换离公司近点的房子。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-17T20:00:00.000Z',
    });
    const epCry = repo.appendEpisode({
      id: 'ep_recap_cry',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '昨晚情绪低落',
      content: '昨晚跟妈妈吵了一架，躲在被子里哭了半天。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-18T23:00:00.000Z',
    });

    repo.upsertMentalStateSlot({
      slotKey: 'user.goal',
      summaryText: '考虑换离公司近点的房子',
      items: [
        {
          text: '考虑换离公司近点的房子',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [epHouse.id],
          updatedAt: '2026-11-17T20:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [epHouse.id],
      triggerCues: ['正事', '房子'],
      updatedAt: '2026-11-17T20:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.emotional_residue',
      summaryText: '昨晚和妈妈吵架后低落难过',
      items: [
        {
          text: '昨晚和妈妈吵架后低落难过',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [epCry.id],
          updatedAt: '2026-11-18T23:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [epCry.id],
      triggerCues: ['昨晚'],
      updatedAt: '2026-11-18T23:00:00.000Z',
    });

    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    const premiseRecall = await engine.recall({
      userText: '上次我们一起去海边看日出是哪天来着？',
      strategy: 'fast_only',
    });
    expect(premiseRecall.guidance?.dqaExcerpts?.some((e) => e.includes(epBeach.content.slice(0, 10)))).toBe(true);
    expect(premiseRecall.guidance?.directorNote).toContain('严禁顺着附和或编造共同经历');

    const recapRecall = await engine.recall({
      userText: '昨晚乱七八糟聊了一堆，帮我拎一下有啥正事该记着',
      strategy: 'fast_only',
    });
    const explicitKeys = recapRecall.guidance?.explicitMemories.map((m) => m.slotKey) ?? [];
    expect(explicitKeys).toContain('user.goal');
    expect(explicitKeys).not.toContain('relationship.emotional_residue');
    expect(
      recapRecall.guidance?.silentInformCues.some((c) => c.startsWith('[relationship.emotional_residue]')),
    ).toBe(true);
  });
});
