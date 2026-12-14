import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FileMemoryStore,
  SqliteMemoryRepository,
  computeEvidenceSessionCount,
  createMemoryEngine,
  queryFastClock,
  removeTreeRobust,
  type LlmAdapter,
  type MemoryTraceSink,
} from '../index.js';

function makeLlm(
  handler: (req: ReasoningStructuredRequest<unknown>) => unknown,
): LlmAdapter {
  return {
    providerId: 'mock-memory-llm',
    async generateStructured<TOutput>(
      req: ReasoningStructuredRequest<TOutput>,
    ): Promise<ReasoningStructuredResponse<TOutput>> {
      return {
        data: req.outputSchema.parse(handler(req as ReasoningStructuredRequest<unknown>)),
      };
    },
  };
}

const quietLlm: LlmAdapter = {
  providerId: 'stub-deterministic-reasoning',
  async generateStructured<TOutput>(
    req: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    return { data: req.outputSchema.parse({}) };
  },
};

describe('M3 @neeko/memory engine (ports, W02/W05/W08/W09/R02/R06/R10, FTS5, migration)', () => {
  const tmpDirs: string[] = [];
  const repos: SqliteMemoryRepository[] = [];

  afterEach(async () => {
    for (const repo of repos.splice(0)) {
      try {
        repo.close();
      } catch {
        // ignore
      }
    }
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  function createRepo(clock = createFixedClock('2026-12-06T20:00:00.000Z')) {
    const repo = new SqliteMemoryRepository({ dbPath: ':memory:', clock });
    repo.init();
    repos.push(repo);
    return repo;
  }

  it('W02: 0-LLM applyLiveDelta immediately supersedes observation & hypothesis old preference, writes new cues, recompiles working self and emits memory.updated', async () => {
    const clock = createFixedClock('2026-12-18T20:00:00.000Z');
    const repo = createRepo(clock);
    const events: Array<{ kind: string; updatedSlotKeys: readonly string[] }> = [];
    const traceSink: MemoryTraceSink = {
      onMemoryUpdated: (event) => events.push(event),
    };
    const engine = createMemoryEngine({ repository: repo, clock, traceSink, llmAdapter: quietLlm });

    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人喜欢喝冰美式',
      epistemicKind: 'observation',
      confidence: 0.9,
      triggerCues: ['冰美式', '咖啡'],
      provenanceEpisodeIds: ['ep_old_1'],
      updatedAt: '2026-12-03T10:00:00.000Z',
      items: [
        {
          text: '喜欢喝冰美式',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_old_1'],
          updatedAt: '2026-12-03T10:00:00.000Z',
        },
        {
          text: '可能也喜欢黑咖啡',
          epistemicKind: 'hypothesis',
          confidence: 0.6,
          episodeIds: ['ep_old_2'],
          updatedAt: '2026-12-04T10:00:00.000Z',
        },
      ],
    });

    const ep = engine.ingestEpisode({
      id: 'ep_barley',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '最近胃不舒服，戒咖啡改喝热大麦茶了',
      content: '最近胃不舒服，戒咖啡改喝热大麦茶了',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: clock.nowIso(),
    });

    const result = engine.applyLiveDelta({
      userText: '最近胃不舒服，戒咖啡改喝热大麦茶了',
      episodeId: ep.id,
      turnIndex: 1,
    });

    expect(result.applied).toBe(true);
    expect(result.preferenceUpdated).toBe(true);
    expect(result.supersededItemCount).toBe(2);
    expect(result.updatedSlotKeys).toContain('user.preference_life');
    expect(result.memoryUpdatedEvent?.kind).toBe('memory.updated');
    expect(events).toHaveLength(1);
    expect(events[0]?.updatedSlotKeys).toContain('user.preference_life');

    const slot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.preference_life')!;
    expect(slot.items).toHaveLength(3);
    const oldItems = slot.items.filter((i) => i.text.includes('冰美式') || i.text.includes('黑咖啡'));
    expect(oldItems).toHaveLength(2);
    for (const oldItem of oldItems) {
      expect(oldItem.superseded).toBe(true);
      expect(oldItem.supersededBy).toContain('大麦茶');
      expect(oldItem.validUntil).toBe(clock.nowIso());
    }
    const newItem = slot.items.find((i) => i.text.includes('大麦茶'))!;
    expect(newItem.epistemicKind).toBe('observation');
    expect(newItem.superseded).not.toBe(true);
    expect(newItem.episodeIds).toContain('ep_barley');
    expect(newItem.decayHalfLifeDays).toBe(21);
    expect(newItem.salience).toBeGreaterThan(0);
    expect(slot.triggerCues.some((c) => c.includes('大麦茶') || c.includes('热饮'))).toBe(true);
    expect(slot.triggerCues).toContain('喝点什么');
    expect(slot.summaryText).toContain('大麦茶');
    expect(slot.summaryText).not.toContain('冰美式');
    expect(slot.provenanceEpisodeIds).toContain('ep_barley');

    // Recall at 25th-day-like query must point to barley tea, never iced americano.
    const recalled = await engine.recall({
      userText: '好困啊，帮我想想喝点什么提提神',
      strategy: 'fast_only',
    });
    const prefMem = recalled.guidance?.explicitMemories.find(
      (m) => m.slotKey === 'user.preference_life',
    );
    expect(prefMem).toBeDefined();
    expect(prefMem?.summary).toContain('大麦茶');
    expect(prefMem?.summary).not.toContain('冰美式');
    expect(recalled.guidance?.directorNote ?? '').not.toContain('冰美式');

    // Prefix cache deterministic bytes / SHA-256 over 5 renders (R10).
    const hashes = new Set<string>();
    const prefixes = new Set<string>();
    for (let i = 0; i < 5; i += 1) {
      const bundle = engine.compileWorkingSelf({});
      hashes.add(bundle.prefixSha256);
      prefixes.add(bundle.prefixContext);
      expect(bundle.prefixSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(bundle.prefixContext).not.toContain('冰美式');
      expect(Object.keys(bundle.somaticBias)).toHaveLength(6);
      for (const value of Object.values(bundle.somaticBias)) {
        expect(value).toBeGreaterThanOrEqual(-1);
        expect(value).toBeLessThanOrEqual(1);
      }
      for (const value of Object.values(bundle.somaticBias)) {
        expect(Number.isFinite(value)).toBe(true);
      }
    }
    expect(hashes.size).toBe(1);
    expect(prefixes.size).toBe(1);
  });

  it('situational coexistence: scoped preference items coexist and unscoped/other-scope items are preserved', () => {
    const clock = createFixedClock('2026-12-20T08:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '工作日喝热美式；周末喝手冲',
      items: [
        {
          text: '工作日早上喝热美式',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: '2026-12-01T08:00:00.000Z',
          situationalScope: 'work',
          salience: 0.7,
          decayHalfLifeDays: 21,
        },
        {
          text: '周末喝手冲咖啡',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: '2026-12-01T08:00:00.000Z',
          situationalScope: 'weekend',
          salience: 0.7,
          decayHalfLifeDays: 21,
        },
      ],
    });

    const res = engine.applyLiveDelta({
      userText: '周末改喝热大麦茶了',
      episodeId: 'ep_weekend_change',
      nowIso: clock.nowIso(),
    });
    expect(res.preferenceUpdated).toBe(true);
    const slot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.preference_life')!;
    const workItem = slot.items.find((i) => i.text.includes('工作日'))!;
    const weekendOld = slot.items.find((i) => i.text.includes('周末喝手冲'))!;
    const newItem = slot.items.find((i) => i.text.includes('大麦茶'))!;
    expect(workItem.superseded).not.toBe(true);
    expect(weekendOld.superseded).toBe(true);
    expect(newItem.situationalScope).toBe('weekend');
    expect(slot.items.filter((i) => i.superseded !== true)).toHaveLength(2);
  });

  it('W05: cancelResolvedOpenLoopsFromText resolves slot items independently of cancelled timer IDs', () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    repo.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '周末要把自行车刹车修一下',
      items: [
        {
          text: '周末要把自行车刹车修一下',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_bike'],
          resolved: false,
          updatedAt: '2026-12-02T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: ['ep_bike'],
    });

    // First via applyLiveDelta commitment creation -> resolution path.
    const added = engine.applyLiveDelta({
      userText: '明天上午记得提醒我提交周报',
      episodeId: 'ep_todo',
      nowIso: clock.nowIso(),
    });
    expect(added.addedOpenLoopCount).toBe(1);
    const afterAdd = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.open_loop')!;
    expect(afterAdd.items.some((i) => i.text.includes('提交周报') && i.resolved === false)).toBe(
      true,
    );

    const resolved = engine.applyLiveDelta({
      userText: '今天终于把车推去修好了',
      episodeId: 'ep_bike_done',
      nowIso: clock.nowIso(),
    });
    expect(resolved.resolvedOpenLoopCount).toBeGreaterThanOrEqual(1);
    const slot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.open_loop')!;
    const bike = slot.items.find((i) => i.text.includes('自行车刹车'))!;
    expect(bike.resolved).toBe(true);
    const weekly = slot.items.find((i) => i.text.includes('提交周报'))!;
    expect(weekly.resolved).toBe(false);
  });

  it('W09: recordMention cools down for 2 turns or 30 minutes and downweights repeat mentions', async () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    repo.upsertMentalStateSlot({
      slotKey: 'relationship.gift',
      summaryText: '上周买的新键盘 Keychron Q1',
      items: [
        {
          text: '上周买的新键盘 Keychron Q1',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: '2026-11-28T10:00:00.000Z',
          salience: 0.8,
        },
      ],
      triggerCues: ['新键盘', 'Keychron'],
    });

    const first = engine.recordMention({
      slotKey: 'relationship.gift',
      itemText: 'Keychron',
      turnIndex: 1,
    });
    expect(first.updated).toBe(true);
    expect(first.cooledDown).toBe(false);
    expect(first.mentionCount).toBe(1);
    expect(first.effectiveWeightMultiplier).toBe(1);
    expect(first.lastMentionedAt).toBe(clock.nowIso());

    // Next turn: cooled down -> repeat mention is downweighted, not re-boosted.
    const second = engine.recordMention({
      slotKey: 'relationship.gift',
      itemIndex: 0,
      turnIndex: 2,
    });
    expect(second.cooledDown).toBe(true);
    expect(second.mentionCount).toBe(1);
    expect(second.effectiveWeightMultiplier).toBeLessThan(1);
    expect(second.confidence).toBeLessThan(0.9);

    // During cooldown recall must not explicitly parrot the keyboard item.
    const duringCooldown = await engine.recall({
      userText: '新键盘 Keychron 怎么样',
      strategy: 'fast_only',
      turnIndex: 2,
    });
    const serialized = JSON.stringify(duringCooldown.guidance ?? {});
    expect(serialized).not.toContain('Keychron Q1');

    // After 2 turns pass, mentioning is allowed again.
    const afterTwoTurns = engine.recordMention({
      slotKey: 'relationship.gift',
      itemIndex: 0,
      turnIndex: 4,
    });
    expect(afterTwoTurns.cooledDown).toBe(false);
    expect(afterTwoTurns.mentionCount).toBe(2);

    // After 30 minutes pass, cooldown also expires (time window).
    clock.advanceMs(31 * 60_000);
    const after30Min = engine.recordMention({
      slotKey: 'relationship.gift',
      itemIndex: 0,
    });
    expect(after30Min.cooledDown).toBe(false);
    expect(after30Min.mentionCount).toBe(3);
  });

  it('R02/R06: consolidate rejects fabricated provenance, counts real sessions (>=2 for promotion), and audits rejections', async () => {
    const clock = createFixedClock('2026-12-06T04:00:00.000Z');
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m3-r02-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    const repo = createRepo(clock);

    repo.appendEpisode({
      id: 'ep_s1',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '一次性吐槽：开会好烦',
      content: '今天开会好烦，随口说以后都别理我。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-05T10:00:00.000Z',
    });

    const llm1 = makeLlm(() => ({
      diaryTitle: '夜间笔记',
      diaryHighlights: ['一次会议吐槽'],
      reflection: '先观察，不急着固化成永久原则。',
      noteUpdates: [],
      slotUpdates: [
        {
          slotKey: 'user.psychology_pattern',
          summaryText: '脑补的不存在共同经历',
          items: [],
          epistemicKind: 'observation',
          confidence: 0.99,
          triggerCues: ['海边'],
          provenanceEpisodeIds: ['ep_fabricated'],
        },
        {
          slotKey: 'user.support_pattern',
          summaryText: '主人心情不好时需要安静陪伴',
          items: [
            {
              text: '心情不好时只想要安静陪伴',
              epistemicKind: 'observation',
              confidence: 0.95,
              episodeIds: ['ep_s1'],
              resolved: false,
            },
          ],
          epistemicKind: 'observation',
          confidence: 0.95,
          triggerCues: ['好烦', '心情不好'],
          provenanceEpisodeIds: ['ep_s1'],
        },
      ],
    }));
    const engine1 = createMemoryEngine({
      repository: repo,
      memoryStore,
      clock,
      llmAdapter: llm1,
    });
    const res1 = await engine1.consolidate({ diaryDate: '2026-12-06' });
    expect(res1.executed).toBe(true);
    expect(res1.rejectedSlotUpdateCount).toBe(1);
    expect(res1.rejectedSlotUpdates[0]?.slotKey).toBe('user.psychology_pattern');
    expect(res1.updatedSlotKeys).toContain('user.support_pattern');
    const audit = repo.getSystemState<Array<{ slotKey: string }>>(
      'dreaming_provenance_audit',
    );
    expect(audit?.[0]?.slotKey).toBe('user.psychology_pattern');

    const slotsAfter1 = repo.listMentalStateSlots('neeko');
    expect(slotsAfter1.some((s) => s.slotKey === 'user.psychology_pattern')).toBe(false);
    const support1 = slotsAfter1.find((s) => s.slotKey === 'user.support_pattern')!;
    // One evidence session only -> hypothesis downgrade (R06).
    expect(support1.epistemicKind).toBe('hypothesis');
    expect(support1.confidence).toBeLessThanOrEqual(0.55);
    expect(support1.evidenceSessionCount).toBe(1);
    expect(support1.provenanceEpisodeIds).toEqual(['ep_s1']);

    // Second independent session on a different date -> promotion allowed.
    clock.setNow('2026-12-07T04:00:00.000Z');
    repo.appendEpisode({
      id: 'ep_s2',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '又一次说心情不好想静静陪着',
      content: '心情不好时真的只想要安静陪伴，别说大道理。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-07T03:00:00.000Z',
    });
    const llm2 = makeLlm(() => ({
      diaryTitle: '夜间笔记',
      diaryHighlights: ['第二次独立确认'],
      reflection: '重复证据出现，可升级为观察。',
      noteUpdates: [],
      slotUpdates: [
        {
          slotKey: 'user.support_pattern',
          summaryText: '主人心情不好时需要安静陪伴',
          items: [
            {
              text: '心情不好时只想要安静陪伴',
              epistemicKind: 'observation',
              confidence: 0.95,
              episodeIds: ['ep_s2'],
              resolved: false,
            },
          ],
          epistemicKind: 'observation',
          confidence: 0.95,
          triggerCues: ['好烦', '心情不好'],
          provenanceEpisodeIds: ['ep_s2'],
        },
      ],
    }));
    const engine2 = createMemoryEngine({
      repository: repo,
      memoryStore,
      clock,
      llmAdapter: llm2,
    });
    const res2 = await engine2.consolidate({ diaryDate: '2026-12-07' });
    expect(res2.executed).toBe(true);
    const support2 = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.support_pattern')!;
    expect(support2.epistemicKind).toBe('observation');
    expect(support2.evidenceSessionCount).toBe(2);
    expect(support2.provenanceEpisodeIds).toEqual(['ep_s1', 'ep_s2']);
    expect(support2.items[0]?.decayHalfLifeDays).toBe(21);

    // Real session count semantics: same day <4h => 1; >=4h or different date => +1.
    const base = {
      seq: 1,
      id: 'a',
      modality: 'dialogue' as const,
      source: 'user_im',
      role: 'user' as const,
      channel: 'im',
      summary: 'a',
      content: 'a',
      origin: 'owner_trusted' as const,
      tainted: false,
      modeAffinity: 'companion' as const,
      characterId: 'neeko',
      visibilityScope: 'private:neeko',
      metadata: {},
    };
    expect(
      computeEvidenceSessionCount([
        { ...base, seq: 1, id: 'a', createdAt: '2026-12-01T10:00:00.000Z' },
        { ...base, seq: 2, id: 'b', createdAt: '2026-12-01T12:00:00.000Z' },
      ]),
    ).toBe(1);
    expect(
      computeEvidenceSessionCount([
        { ...base, seq: 1, id: 'a', createdAt: '2026-12-01T10:00:00.000Z' },
        { ...base, seq: 2, id: 'b', createdAt: '2026-12-01T14:00:00.000Z' },
      ]),
    ).toBe(2);
    expect(
      computeEvidenceSessionCount([
        { ...base, seq: 1, id: 'a', createdAt: '2026-12-01T23:30:00.000Z' },
        { ...base, seq: 2, id: 'b', createdAt: '2026-12-02T00:10:00.000Z' },
      ]),
    ).toBe(2);
  });

  it('W08: FadeMem differential half-life keeps 2-month milestone recall strong while trivia decays (180d vs 21d)', async () => {
    const clock = createFixedClock('2026-12-01T12:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    repo.appendEpisode({
      id: 'ep_milestone',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '一起完成第一个里程碑并约定专属暗号',
      content: '两个月前我们一起完成了第一个大里程碑，还定下了专属暗号「银蓝星云」。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-10-01T12:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.turning_point',
      summaryText: '一起完成第一个里程碑，约定专属暗号银蓝星云',
      items: [
        {
          text: '一起完成第一个里程碑并约定暗号银蓝星云',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: ['ep_milestone'],
          updatedAt: '2026-10-01T12:00:00.000Z',
          validFrom: '2026-10-01T12:00:00.000Z',
          salience: 0.9,
          decayHalfLifeDays: 180,
        },
      ],
      provenanceEpisodeIds: ['ep_milestone'],
      updatedAt: '2026-10-01T12:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'user.somatic_trace',
      summaryText: '某天随口说喜欢蓝色杯子',
      items: [
        {
          text: '买了蓝色杯子',
          epistemicKind: 'observation',
          confidence: 0.5,
          episodeIds: [],
          updatedAt: '2026-10-01T12:00:00.000Z',
          validFrom: '2026-10-01T12:00:00.000Z',
          salience: 0.45,
          decayHalfLifeDays: 21,
        },
      ],
      updatedAt: '2026-10-01T12:00:00.000Z',
    });

    // 60 days later (2 months) -> milestone should still anchor original episode details.
    const recalledMilestone = await engine.recall({
      userText: '还记得我们的里程碑和暗号吗',
      strategy: 'fast_only',
    });
    const tp = recalledMilestone.guidance?.explicitMemories.find(
      (m) => m.slotKey === 'relationship.turning_point',
    );
    expect(tp).toBeDefined();
    expect(tp?.linkedExcerpts.join('\n')).toContain('银蓝星云');

    // Trivia with 21d half-life decays below activation threshold after 60 days.
    const recalledTrivia = await engine.recall({
      userText: '蓝色杯子',
      strategy: 'fast_only',
    });
    const trivia = recalledTrivia.guidance?.explicitMemories.find(
      (m) => m.slotKey === 'user.somatic_trace',
    );
    expect(trivia).toBeUndefined();

    // Consolidate writes differential half-life metadata from slot/text class.
    repo.appendEpisode({
      id: 'ep_fade',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '聊起里程碑和日常琐事',
      content: '里程碑：完成大版本；日常：买了杯奶茶。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-01T12:00:00.000Z',
    });
    const fadeLlm = makeLlm(() => ({
      diaryTitle: '夜间笔记',
      diaryHighlights: ['里程碑与琐事'],
      reflection: '差异化衰减。',
      noteUpdates: [],
      slotUpdates: [
        {
          slotKey: 'relationship.gift',
          summaryText: '共享信物里程碑',
          items: [
            {
              text: '周年纪念信物',
              epistemicKind: 'observation',
              confidence: 0.9,
              episodeIds: ['ep_fade'],
            },
          ],
          epistemicKind: 'observation',
          confidence: 0.9,
          triggerCues: ['信物'],
          provenanceEpisodeIds: ['ep_fade'],
        },
        {
          slotKey: 'user.somatic_trace',
          summaryText: '日常琐事',
          items: [
            {
              text: '今天喝了杯奶茶',
              epistemicKind: 'observation',
              confidence: 0.5,
              episodeIds: ['ep_fade'],
            },
          ],
          epistemicKind: 'observation',
          confidence: 0.5,
          triggerCues: ['奶茶'],
          provenanceEpisodeIds: ['ep_fade'],
        },
      ],
    }));
    const fadeEngine = createMemoryEngine({
      repository: repo,
      clock: createFixedClock('2026-11-02T04:00:00.000Z'),
      llmAdapter: fadeLlm,
    });
    const consolidated = await fadeEngine.consolidate({ diaryDate: '2026-11-02' });
    expect(consolidated.executed).toBe(true);
    const gift = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.gift')!;
    expect(gift.items[0]?.decayHalfLifeDays).toBe(180);
    const triviaSlot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.somatic_trace')!;
    const newestTrivia = triviaSlot.items.find((i) => i.text.includes('奶茶'))!;
    expect(newestTrivia.decayHalfLifeDays).toBe(21);
  });

  it('mixed FTS5: "好累 + Keychron 键盘" forces parallel FTS and surfaces both slot & episodic evidence', async () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    repo.appendEpisode({
      id: 'ep_keychron',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '买了 Keychron Q1 Pro 机械键盘',
      content: '上周刚入手一把 Keychron Q1 Pro 茶轴无线机械键盘。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-28T10:00:00.000Z',
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '约定有空提醒练习写作',
      triggerCues: ['好累', '改天'],
      items: [
        {
          text: '练习写作十分钟',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          resolved: false,
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: [],
    });

    const res = queryFastClock({
      repository: repo,
      userText: '好累啊，上周买的 Keychron 键盘是什么轴来着？',
      clock,
    });
    expect(res.forcedFts).toBe(true);
    expect(res.ftsHitCount).toBeGreaterThan(0);
    expect(res.guidance?.explicitMemories.some((m) => m.slotKey === 'relationship.open_loop')).toBe(
      true,
    );
    expect((res.guidance?.dqaExcerpts ?? []).join('\n')).toContain('Keychron Q1 Pro');

    const recalled = await engine.recall({
      userText: '好累啊，上周买的 Keychron 键盘是什么轴来着？',
      strategy: 'fast_only',
    });
    expect(recalled.ftsHitCount).toBeGreaterThan(0);
    expect((recalled.guidance?.dqaExcerpts ?? []).join('\n')).toContain('Keychron Q1 Pro');
    expect(
      recalled.guidance?.explicitMemories.some((m) => m.slotKey === 'relationship.open_loop'),
    ).toBe(true);
  });

  it('live delta milestone writes a 180-day half-life turning point and W09 cooldown suppresses one item in a multi-item slot', async () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const repo = createRepo(clock);
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: quietLlm });

    const milestone = engine.applyLiveDelta({
      userText: '今天我们一起完成了一个大里程碑，还约定过专属暗号银蓝星云',
      episodeId: 'ep_ms',
      nowIso: clock.nowIso(),
    });
    expect(milestone.milestoneUpdated).toBe(true);
    const tpSlot = repo
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.turning_point')!;
    expect(tpSlot.items[0]?.decayHalfLifeDays).toBe(180);
    expect(tpSlot.items[0]?.salience).toBeGreaterThanOrEqual(0.85);

    repo.upsertMentalStateSlot({
      slotKey: 'relationship.gift',
      summaryText: '主人送过蓝白猫爪马克杯，上周还买了新键盘 Keychron',
      items: [
        {
          text: '蓝白猫爪马克杯',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: clock.nowIso(),
        },
        {
          text: '上周买的新键盘 Keychron Q1',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: clock.nowIso(),
        },
      ],
      triggerCues: ['马克杯', '新键盘', 'Keychron'],
    });
    const mention = engine.recordMention({
      slotKey: 'relationship.gift',
      itemText: 'Keychron',
      turnIndex: 1,
    });
    expect(mention.cooledDown).toBe(false);
    const recalled = await engine.recall({
      userText: '新键盘 Keychron Q1',
      strategy: 'fast_only',
      turnIndex: 2,
    });
    const serialized = JSON.stringify(recalled.guidance ?? {});
    expect(serialized).not.toContain('Keychron Q1');
    // Non-cooled sibling item in the same slot remains available.
    const mugRecall = await engine.recall({
      userText: '蓝白猫爪马克杯',
      strategy: 'fast_only',
      turnIndex: 2,
    });
    expect(JSON.stringify(mugRecall.guidance ?? {})).toContain('马克杯');
  });

  it('LLM escalation injects Top-8 compact candidates and merges selectedEpisodeIds + LinkedEvidence deduped capped at 16', async () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const repo = createRepo(clock);
    for (let i = 1; i <= 14; i += 1) {
      repo.appendEpisode({
        id: `ep_note_${i}`,
        modality: 'dialogue',
        source: 'user_im',
        role: 'user',
        channel: 'im',
        summary: `项目笔记第 ${i} 条关于架构的决定`,
        content: `项目笔记第 ${i} 条：架构决定细节 ${i}。`,
        origin: 'owner_trusted',
        tainted: false,
        createdAt: `2026-12-0${Math.min(9, i)}T10:00:00.000Z`,
      });
    }
    const slot = repo.upsertMentalStateSlot({
      slotKey: 'user.reality_context',
      summaryText: '主人正在推进架构项目笔记',
      triggerCues: ['项目笔记'],
      provenanceEpisodeIds: ['ep_note_1'],
      updatedAt: clock.nowIso(),
    });

    let capturedPrompt = '';
    const manyIds = Array.from({ length: 20 }, (_, idx) => `ep_note_${idx + 1}`);
    const llm = makeLlm((req) => {
      capturedPrompt = req.messages.map((m) => m.content).join('\n');
      return {
        thinking: '从候选证据里挑选最相关的笔记。',
        interactionMode: 'companion',
        selectedSlots: [{ id: slot.id, discretion: 'explicit_mention' }],
        selectedEpisodeIds: [...manyIds, 'ep_does_not_exist'],
        ftsHints: ['项目笔记'],
      };
    });
    const engine = createMemoryEngine({ repository: repo, clock, llmAdapter: llm });
    const result = await engine.recall({
      userText: '帮我回忆一下项目笔记里的架构决定',
      strategy: 'llm_preferred',
      recentTurns: [],
    });

    expect(capturedPrompt).toContain('Candidate Episodes (Top 8)');
    const candidateLines = capturedPrompt
      .split('\n')
      .filter((line) => /^- \[id=ep_/.test(line));
    expect(candidateLines.length).toBeLessThanOrEqual(8);
    expect(candidateLines.length).toBeGreaterThan(0);

    expect(result.trace.escalatedToLlm).toBe(true);
    expect(result.guidance?.engine).toBe('llm_escalated');
    expect(result.selectedEpisodeIds.length).toBeLessThanOrEqual(16);
    expect(new Set(result.selectedEpisodeIds).size).toBe(result.selectedEpisodeIds.length);
    expect(result.selectedEpisodeIds).not.toContain('ep_does_not_exist');
    expect(result.linkedEvidence.length).toBeLessThanOrEqual(16);
    expect(new Set(result.linkedEvidence.map((e) => e.episodeId)).size).toBe(
      result.linkedEvidence.length,
    );
    const linkedCount =
      result.guidance?.explicitMemories.reduce((acc, m) => acc + m.linkedExcerpts.length, 0) ?? 0;
    expect(linkedCount).toBeLessThanOrEqual(16);
    expect(result.guidance?.linkedEvidence?.length ?? 0).toBeLessThanOrEqual(16);
  });
});
