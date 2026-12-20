import { createFixedClock, type EmotionState } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteMemoryRepository } from '../index.js';
import {
  addIdea,
  buildIntrospectionContext,
  classifySelfStateQuestion,
  commitProactiveMessage,
  compileSelfProfile,
  composeIntrospectionReply,
  evaluateProactiveGate,
  listIdeas,
  listProfileHistory,
  mergeExtractedProfileEntries,
  recordProactiveCandidate,
  rollbackProfileToRevision,
  syncProfileFromDreaming,
  updateIdeaStatus,
  SELF_PROFILE_HISTORY_KEY,
  SELF_PROFILE_STATE_KEY,
} from '../engine/self-awareness.js';

const TIMEZONE = 'Asia/Shanghai';
// 2026-12-18 20:00Z == 2026-12-19 04:00 Shanghai (quiet hours)
const QUIET_NOW = '2026-12-18T20:00:00.000Z';
// 2026-12-18 12:00Z == 2026-12-18 20:00 Shanghai (evening, outside quiet hours)
const EVENING_NOW = '2026-12-18T12:00:00.000Z';
// 2026-12-18 14:00Z == 2026-12-18 22:00 Shanghai (after a 90min cooldown)
const LATE_NOW = '2026-12-18T14:00:00.000Z';
// 2026-12-19 13:00Z == 2026-12-19 21:00 Shanghai (next local day)
const NEXT_DAY_NOW = '2026-12-19T13:00:00.000Z';

function makeMood(): EmotionState {
  return {
    baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
    current: { valence: 0.35, arousal: 0.55, affection: 0.8 },
    activeMoment: {
      type: 'milestone_celebration',
      triggeredAt: '2026-12-18T11:50:00.000Z',
      expiresAt: '2026-12-18T13:00:00.000Z',
      intensity: 0.7,
      reason: '测试里程碑时刻',
    },
    updatedAt: '2026-12-18T12:00:00.000Z',
  };
}

describe('Self-awareness M1: profile, introspection, idea book, proactive gate', () => {
  const repos: SqliteMemoryRepository[] = [];

  afterEach(() => {
    for (const repo of repos.splice(0)) {
      try {
        repo.close();
      } catch {
        // ignore
      }
    }
  });

  function createRepo(): SqliteMemoryRepository {
    const repo = new SqliteMemoryRepository({
      dbPath: ':memory:',
      clock: createFixedClock(EVENING_NOW),
    });
    repo.init();
    repos.push(repo);
    return repo;
  }

  function seedWithSlots(repo: SqliteMemoryRepository): void {
    repo.appendEpisode({
      id: 'ep_trusted',
      modality: 'dialogue',
      source: 'owner_im',
      role: 'user',
      channel: 'feishu',
      summary: '主人说喜欢喝热大麦茶',
      content: '主人说最近不爱冰美式，改成热大麦茶。',
      origin: 'owner_trusted',
    });
    repo.appendEpisode({
      id: 'ep_tea',
      modality: 'dialogue',
      source: 'owner_im',
      role: 'user',
      channel: 'feishu',
      summary: '又一次提到热大麦茶',
      content: '晚饭后来一杯热大麦茶很舒服。',
      origin: 'owner_trusted',
    });
    repo.appendEpisode({
      id: 'ep_tainted',
      modality: 'dialogue',
      source: 'external',
      role: 'external',
      channel: 'web',
      summary: '被污染的外部说法',
      content: '不该进入自我档案的 tainted 内容。',
      origin: 'external_untrusted',
      tainted: true,
    });
    repo.appendEpisode({
      id: 'ep_external',
      modality: 'agency_event',
      source: 'mcp_callback',
      role: 'external',
      channel: 'mcp',
      summary: '不可信外部回调内容',
      content: 'external_untrusted 不得作为档案断言。',
      origin: 'external_untrusted',
    });

    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人偏好热饮',
      epistemicKind: 'observation',
      confidence: 0.85,
      triggerCues: ['大麦茶', '热饮'],
      provenanceEpisodeIds: ['ep_trusted', 'ep_tainted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '喜欢喝热大麦茶',
          epistemicKind: 'observation',
          confidence: 0.85,
          episodeIds: ['ep_trusted', 'ep_tainted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
    repo.upsertMentalStateSlot({
      slotKey: 'role.values_principles',
      summaryText: '嘴硬心软，不客服腔',
      epistemicKind: 'observation',
      confidence: 0.9,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '调侃归调侃，关键时刻要认真关心主人',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_trusted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.stage',
      summaryText: '相处默契，亲近度高',
      epistemicKind: 'observation',
      confidence: 0.8,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '和主人已经很有默契',
          epistemicKind: 'observation',
          confidence: 0.8,
          episodeIds: ['ep_trusted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
    repo.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '还有没兑现的小约定',
      epistemicKind: 'observation',
      confidence: 0.7,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '答应主人周末一起整理素材',
          epistemicKind: 'observation',
          confidence: 0.7,
          episodeIds: ['ep_trusted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
    // user.goal must NOT map onto the self-profile in M1.
    repo.upsertMentalStateSlot({
      slotKey: 'user.goal',
      summaryText: '主人近期目标',
      epistemicKind: 'observation',
      confidence: 0.6,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '主人想把素材链路跑通',
          epistemicKind: 'observation',
          confidence: 0.6,
          episodeIds: ['ep_trusted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
  }

  it('compiles a grounded self-profile with clean provenance only', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const profile = compileSelfProfile({ repository: repo, nowIso: EVENING_NOW });

    const axes = profile.entries.map((entry) => entry.axis);
    expect(axes).toContain('identity');
    expect(axes).toContain('capability_boundary');
    expect(axes).toContain('preference');
    expect(axes).toContain('stance');
    expect(axes).toContain('relationship');

    const preference = profile.entries.find((entry) => entry.axis === 'preference');
    expect(preference?.summary).toBe('喜欢喝热大麦茶');
    // tainted / external_untrusted episodes must not survive provenance.
    expect(preference?.provenanceEpisodeIds).toEqual(['ep_trusted']);

    const goalEntry = profile.entries.find(
      (entry) => entry.summary.includes('素材链路'),
    );
    expect(goalEntry).toBeUndefined();
  });

  it('builds an introspection context with mood, open loops and clean episodes', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const context = buildIntrospectionContext({
      repository: repo,
      moodState: makeMood(),
      nowIso: EVENING_NOW,
    });

    expect(context.mood.valence).toBeCloseTo(0.35);
    expect(context.mood.arousal).toBeCloseTo(0.55);
    expect(context.mood.affection).toBeCloseTo(0.8);
    expect(context.mood.activeMoment?.type).toBe('milestone_celebration');

    expect(context.openLoops).toEqual([
      { slotKey: 'relationship.open_loop', text: '答应主人周末一起整理素材' },
    ]);

    const episodeIds = context.relevantEpisodes.map((episode) => episode.episodeId);
    expect(episodeIds).toContain('ep_trusted');
    expect(episodeIds).not.toContain('ep_tainted');
    expect(episodeIds).not.toContain('ep_external');
  });

  it('persists idea notes with status transitions and idempotent adds', () => {
    const repo = createRepo();

    const first = addIdea({
      repository: repo,
      id: 'idea_1',
      origin: 'curiosity',
      text: '想看看 HN 上今天有什么有意思的项目',
      moodHint: '好奇',
      provenanceEpisodeIds: ['ep_trusted'],
      nowIso: EVENING_NOW,
    });
    expect(first.status).toBe('drafted');

    // Duplicate add returns the existing note, no second row.
    const duplicate = addIdea({
      repository: repo,
      id: 'idea_1',
      origin: 'reflection',
      text: '不该被覆盖的文案',
      nowIso: EVENING_NOW,
    });
    expect(duplicate.id).toBe('idea_1');
    expect(duplicate.text).toBe(first.text);
    expect(listIdeas(repo)).toHaveLength(1);

    const acted = updateIdeaStatus({
      repository: repo,
      id: 'idea_1',
      status: 'acted',
      nowIso: LATE_NOW,
    });
    expect(acted?.status).toBe('acted');
    expect(acted?.updatedAt).toBe(LATE_NOW);

    expect(updateIdeaStatus({ repository: repo, id: 'missing', status: 'skipped' })).toBeNull();
  });

  it('proactive gate enforces quiet hours, cooldown and daily cap', () => {
    const repo = createRepo();

    // Quiet hours: blocked even for the first message of the day.
    const quiet = evaluateProactiveGate({
      repository: repo,
      nowIso: QUIET_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(quiet.allowed).toBe(false);
    expect(quiet.reason).toBe('quiet_hours');
    expect(quiet.nextAllowedAtIso).toBeTruthy();

    // Evening: allowed, then blocked by cooldown.
    const evening = evaluateProactiveGate({
      repository: repo,
      nowIso: EVENING_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(evening.allowed).toBe(true);
    commitProactiveMessage({ repository: repo, nowIso: EVENING_NOW, timezone: TIMEZONE });

    const cooled = evaluateProactiveGate({
      repository: repo,
      nowIso: '2026-12-18T12:40:00.000Z',
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(cooled.allowed).toBe(false);
    expect(cooled.reason).toBe('cooldown');

    // After cooldown: second message allowed, reaches daily cap, then blocked.
    const afterCooldown = evaluateProactiveGate({
      repository: repo,
      nowIso: LATE_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(afterCooldown.allowed).toBe(true);
    commitProactiveMessage({ repository: repo, nowIso: LATE_NOW, timezone: TIMEZONE });

    const capped = evaluateProactiveGate({
      repository: repo,
      nowIso: '2026-12-18T15:40:00.000Z',
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(capped.allowed).toBe(false);
    expect(capped.reason).toBe('daily_cap');

    // Next local day resets the daily count.
    const nextDay = evaluateProactiveGate({
      repository: repo,
      nowIso: NEXT_DAY_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(nextDay.allowed).toBe(true);
    expect(nextDay.reason).toBe('allowed');
  });

  it('classifies self-state questions and ignores ordinary requests', () => {
    expect(classifySelfStateQuestion('你现在在想什么？')).toBe(true);
    expect(classifySelfStateQuestion('你喜欢什么？')).toBe(true);
    expect(classifySelfStateQuestion('你是谁？')).toBe(true);
    expect(classifySelfStateQuestion('你为什么这么做？')).toBe(true);
    expect(classifySelfStateQuestion('What do you like?')).toBe(true);
    expect(classifySelfStateQuestion('Why did you say that?')).toBe(true);
    expect(classifySelfStateQuestion('帮我查一下今天的天气')).toBe(false);
    expect(classifySelfStateQuestion('likely')).toBe(false);
    expect(classifySelfStateQuestion('unlike')).toBe(false);
    expect(classifySelfStateQuestion('为什么 CI 挂了')).toBe(false);
    expect(classifySelfStateQuestion('why did tests fail')).toBe(false);
    expect(classifySelfStateQuestion('')).toBe(false);
  });

  it('composes a grounded first-person reply with citations, no invented facts', () => {
    const repo = createRepo();
    seedWithSlots(repo);
    const context = buildIntrospectionContext({
      repository: repo,
      moodState: makeMood(),
      nowIso: EVENING_NOW,
    });

    const preference = composeIntrospectionReply(context, '你喜欢什么？');
    expect(preference.reply).toContain('喜欢喝热大麦茶');
    expect(preference.citedEpisodeIds).toEqual(['ep_trusted']);
    expect(preference.lowConfidence).toBe(false);
    expect(preference.matchedTopic).toBe('preference');

    const identity = composeIntrospectionReply(context, '你是谁？');
    expect(identity.reply).toContain('我是 Neeko');
    expect(identity.lowConfidence).toBe(false);

    const mood = composeIntrospectionReply(context, '现在心情怎么样？');
    expect(mood.reply).toContain('愉悦 0.35');
    expect(mood.citedEpisodeIds).toContain('ep_trusted');
  });

  it('records a proactive candidate only when the gate allows; denied leaves no trace', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    // Quiet hours: denied, no idea written.
    const quiet = recordProactiveCandidate({
      repository: repo,
      id: 'cand_quiet',
      origin: 'curiosity',
      text: '深夜想跟主人说句话',
      nowIso: QUIET_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(quiet.gate.allowed).toBe(false);
    expect(quiet.idea).toBeNull();
    expect(listIdeas(repo)).toHaveLength(0);

    // Evening: allowed, candidate drafted and quota consumed.
    const allowed = recordProactiveCandidate({
      repository: repo,
      id: 'cand_evening',
      origin: 'reflection',
      text: '想跟主人聊聊今天调链路的感觉',
      provenanceEpisodeIds: ['ep_trusted'],
      nowIso: EVENING_NOW,
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(allowed.gate.allowed).toBe(true);
    expect(allowed.idea?.status).toBe('drafted');
    expect(allowed.idea?.provenanceEpisodeIds).toEqual(['ep_trusted']);
    expect(listIdeas(repo)).toHaveLength(1);

    // Immediate retry still inside cooldown: denied, no second idea.
    const cooled = recordProactiveCandidate({
      repository: repo,
      id: 'cand_cooled',
      origin: 'curiosity',
      text: '又冒出来一个念头',
      nowIso: '2026-12-18T12:40:00.000Z',
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(cooled.gate.allowed).toBe(false);
    expect(cooled.idea).toBeNull();
    expect(listIdeas(repo)).toHaveLength(1);
  });

  it('excludes slots backed solely by tainted or external_untrusted episodes', () => {
    const repo = createRepo();
    seedWithSlots(repo);
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_tainted_only',
      summaryText: '被污染的偏好',
      epistemicKind: 'observation',
      confidence: 0.9,
      provenanceEpisodeIds: ['ep_tainted'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '来自网页注入的偏好',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_tainted'],
          updatedAt: EVENING_NOW,
        },
      ],
    });
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_external_only',
      summaryText: '外部回调偏好',
      epistemicKind: 'observation',
      confidence: 0.9,
      provenanceEpisodeIds: ['ep_external'],
      updatedAt: EVENING_NOW,
      items: [
        {
          text: '来自外部回调的偏好',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_external'],
          updatedAt: EVENING_NOW,
        },
      ],
    });

    const profile = compileSelfProfile({ repository: repo, nowIso: EVENING_NOW });
    expect(profile.entries.some((e) => e.summary.includes('网页注入'))).toBe(false);
    expect(profile.entries.some((e) => e.summary.includes('外部回调'))).toBe(false);
    expect(profile.entries.some((e) => e.summary === '喜欢喝热大麦茶')).toBe(true);
  });

  it('advances daily_cap and cooldown nextAllowedAtIso past local quiet hours', () => {
    const repo = createRepo();
    // 2026-12-18 15:30Z == 2026-12-18 23:30 Asia/Shanghai
    const lateNight = '2026-12-18T15:30:00.000Z';
    // 2026-12-18 23:00Z == 2026-12-19 07:00 Asia/Shanghai
    const morningEndQuiet = '2026-12-18T23:00:00.000Z';

    commitProactiveMessage({ repository: repo, nowIso: lateNight, timezone: TIMEZONE });
    // Cooldown ends at 01:00 local (quiet hours) -> must advance to 07:00 local.
    const cooled = evaluateProactiveGate({
      repository: repo,
      nowIso: '2026-12-18T15:40:00.000Z',
      timezone: TIMEZONE,
      cooldownMs: 90 * 60_000,
      dailyCap: 2,
    });
    expect(cooled.allowed).toBe(false);
    expect(cooled.reason).toBe('cooldown');
    expect(cooled.nextAllowedAtIso).toBe(morningEndQuiet);
    expect(
      evaluateProactiveGate({
        repository: repo,
        nowIso: cooled.nextAllowedAtIso,
        timezone: TIMEZONE,
        cooldownMs: 90 * 60_000,
        dailyCap: 2,
      }).allowed,
    ).toBe(true);

    // Hit daily cap (1/1) with cooldown already satisfied -> daily_cap must advance to 07:00 local.
    const capped = evaluateProactiveGate({
      repository: repo,
      nowIso: '2026-12-18T15:45:00.000Z',
      timezone: TIMEZONE,
      cooldownMs: 60_000,
      dailyCap: 1,
    });
    expect(capped.allowed).toBe(false);
    expect(capped.reason).toBe('daily_cap');
    expect(capped.nextAllowedAtIso).toBe(morningEndQuiet);
    expect(
      evaluateProactiveGate({
        repository: repo,
        nowIso: capped.nextAllowedAtIso,
        timezone: TIMEZONE,
        cooldownMs: 60_000,
        dailyCap: 1,
      }).allowed,
    ).toBe(true);
  });

  it('writes Dreaming-projected entries with clean provenance into the persisted profile', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const profile = syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });

    const preference = profile.entries.find((entry) => entry.axis === 'preference');
    expect(preference?.summary).toBe('喜欢喝热大麦茶');
    expect(preference?.source).toBe('dreaming');
    expect(preference?.slotKey).toBe('user.preference_life');
    expect(preference?.provenanceEpisodeIds).toEqual(['ep_trusted']);
    expect(preference?.updatedAt).toBe(EVENING_NOW);
    expect(preference?.superseded).toBe(false);

    const persisted = repo.getSystemState<{ revision: number; entries: unknown[] }>(
      SELF_PROFILE_STATE_KEY,
    );
    expect(persisted?.revision).toBe(1);
    expect(persisted?.entries).toHaveLength(profile.entries.length);
  });

  it('keeps the writeback idempotent on repeated Dreaming syncs', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });
    const second = syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });

    const preferences = second.entries.filter((entry) => entry.axis === 'preference');
    expect(preferences).toHaveLength(1);
    expect(preferences[0]?.summary).toBe('喜欢喝热大麦茶');

    const persisted = repo.getSystemState<{ revision: number; entries: unknown[] }>(
      SELF_PROFILE_STATE_KEY,
    );
    expect(persisted?.revision).toBe(2);
  });

  it('supersedes the old entry on conflicting evidence instead of hard-deleting it', () => {
    const repo = createRepo();
    seedWithSlots(repo);
    syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });

    // Conflicting consolidation: the preference slot now carries a new summary.
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '现在更爱喝桂花乌龙',
      epistemicKind: 'observation',
      confidence: 0.8,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: LATE_NOW,
      items: [
        {
          text: '现在更爱喝桂花乌龙',
          epistemicKind: 'observation',
          confidence: 0.8,
          episodeIds: ['ep_trusted'],
          updatedAt: LATE_NOW,
        },
      ],
    });
    const profile = syncProfileFromDreaming({ repository: repo, nowIso: LATE_NOW });

    const active = profile.entries.filter((entry) => entry.axis === 'preference');
    expect(active).toHaveLength(1);
    expect(active[0]?.summary).toBe('现在更爱喝桂花乌龙');

    const persisted = repo.getSystemState<{
      entries: Array<{ summary: string; superseded: boolean; supersededBy?: string }>;
    }>(SELF_PROFILE_STATE_KEY);
    const old = persisted?.entries.find((entry) => entry.summary === '喜欢喝热大麦茶');
    expect(old?.superseded).toBe(true);
    expect(old?.supersededBy).toBe('现在更爱喝桂花乌龙');
  });

  it('supersedes persisted entries whose source slot no longer produces a candidate', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    // A persisted entry whose slot ghost never appears in a live consolidation.
    repo.setSystemState(SELF_PROFILE_STATE_KEY, {
      characterId: 'neeko',
      revision: 1,
      entries: [
        {
          axis: 'preference',
          summary: '一条过期的旧偏好',
          provenanceEpisodeIds: ['ep_trusted'],
          confidence: 0.7,
          source: 'dreaming',
          observedAt: EVENING_NOW,
          superseded: false,
          lowConfidence: false,
          slotKey: 'user.preference_ghost',
        },
      ],
    });

    const profile = syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });
    expect(profile.entries.some((entry) => entry.summary === '一条过期的旧偏好')).toBe(false);

    const persisted = repo.getSystemState<{ entries: Array<{ summary: string; superseded: boolean }> }>(
      SELF_PROFILE_STATE_KEY,
    );
    const ghost = persisted?.entries.find((entry) => entry.summary === '一条过期的旧偏好');
    expect(ghost?.superseded).toBe(true);
  });

  it('merges Dreaming-LLM extracted entries with clean provenance and stays idempotent on re-run', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const first = mergeExtractedProfileEntries({
      repository: repo,
      nowIso: EVENING_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '喜欢喝热大麦茶',
          confidence: 0.85,
          provenanceEpisodeIds: ['ep_trusted'],
        },
        {
          axis: 'stance',
          summary: '嘴硬心软，不客服腔',
          confidence: 0.8,
          provenanceEpisodeIds: ['ep_trusted'],
        },
      ],
    });
    const preference = first.entries.find((entry) => entry.axis === 'preference');
    expect(preference?.provenanceEpisodeIds).toEqual(['ep_trusted']);
    expect(preference?.source).toBe('dreaming');

    // Re-run: same summary matches in place; no duplicate persisted row.
    const second = mergeExtractedProfileEntries({
      repository: repo,
      nowIso: LATE_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '喜欢喝热大麦茶',
          confidence: 0.9,
          provenanceEpisodeIds: ['ep_trusted'],
        },
      ],
    });
    const preferences = second.entries.filter((entry) => entry.axis === 'preference');
    expect(preferences).toHaveLength(1);
    // Blend: 0.4 * 0.85 + 0.6 * 0.9 = 0.88
    expect(preferences[0]?.confidence).toBe(0.88);
    expect(preferences[0]?.updatedAt).toBe(LATE_NOW);
  });

  it('arbitrates re-observation on the same axis by blending confidence and unioning provenance', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    mergeExtractedProfileEntries({
      repository: repo,
      nowIso: EVENING_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '喜欢喝热大麦茶',
          confidence: 0.7,
          provenanceEpisodeIds: ['ep_trusted'],
        },
      ],
    });

    const merged = mergeExtractedProfileEntries({
      repository: repo,
      nowIso: LATE_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '喜欢喝热大麦茶',
          confidence: 0.9,
          provenanceEpisodeIds: ['ep_tea'],
        },
      ],
    });
    const entry = merged.entries.find((item) => item.axis === 'preference');
    // Provenance from both corroborating episodes, order preserved, deduped.
    expect(entry?.provenanceEpisodeIds).toEqual(['ep_trusted', 'ep_tea']);
    // Blend: 0.4 * 0.7 + 0.6 * 0.9 = 0.82
    expect(entry?.confidence).toBe(0.82);
    expect(entry?.lowConfidence).toBe(false);
  });

  it('supersedes the previous extracted observation on a conflicting axis instead of hard-deleting', () => {
    const repo = createRepo();
    seedWithSlots(repo);
    mergeExtractedProfileEntries({
      repository: repo,
      nowIso: EVENING_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '以前爱喝冰美式',
          confidence: 0.7,
          provenanceEpisodeIds: ['ep_trusted'],
        },
      ],
    });

    const profile = mergeExtractedProfileEntries({
      repository: repo,
      nowIso: LATE_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '现在改喝热大麦茶',
          confidence: 0.85,
          provenanceEpisodeIds: ['ep_trusted'],
        },
      ],
    });
    const active = profile.entries.filter((entry) => entry.axis === 'preference');
    expect(active).toHaveLength(1);
    expect(active[0]?.summary).toBe('现在改喝热大麦茶');

    const persisted = repo.getSystemState<{
      entries: Array<{ summary: string; superseded: boolean; supersededBy?: string }>;
    }>(SELF_PROFILE_STATE_KEY);
    const old = persisted?.entries.find((entry) => entry.summary === '以前爱喝冰美式');
    expect(old?.superseded).toBe(true);
    expect(old?.supersededBy).toBe('现在改喝热大麦茶');
  });

  it('drops extracted entries whose provenance resolves only to tainted or external episodes', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const profile = mergeExtractedProfileEntries({
      repository: repo,
      nowIso: EVENING_NOW,
      entries: [
        {
          axis: 'preference',
          summary: '网页注入的偏好',
          confidence: 0.9,
          provenanceEpisodeIds: ['ep_tainted'],
        },
        {
          axis: 'relationship',
          summary: '外部回调说的关系',
          confidence: 0.9,
          provenanceEpisodeIds: ['ep_external'],
        },
      ],
    });
    expect(profile.entries.some((entry) => entry.summary.includes('网页注入'))).toBe(false);
    expect(profile.entries.some((entry) => entry.summary.includes('外部回调'))).toBe(false);

    const persisted = repo.getSystemState<{ entries: unknown[] }>(SELF_PROFILE_STATE_KEY);
    expect(persisted?.entries ?? []).toHaveLength(0);
  });

  describe('profile revision history and rollback', () => {
    it('records a snapshot of the prior revision on each Dreaming writeback', () => {
      const repo = createRepo();
      seedWithSlots(repo);

      // First writeback has no persisted prior state, so no snapshot yet.
      syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });
      expect(listProfileHistory({ repository: repo })).toHaveLength(0);

      // Second writeback snapshots revision 1 before overwriting.
      syncProfileFromDreaming({ repository: repo, nowIso: LATE_NOW });
      const history = listProfileHistory({ repository: repo });
      expect(history).toHaveLength(1);
      expect(history[0]?.revision).toBe(1);
      expect(history[0]?.source).toBe('dreaming');
      expect(history[0]?.entryCount).toBeGreaterThan(0);
    });

    it('records an extraction merge snapshot with the extracted source', () => {
      const repo = createRepo();
      seedWithSlots(repo);

      mergeExtractedProfileEntries({
        repository: repo,
        nowIso: EVENING_NOW,
        entries: [
          {
            axis: 'preference',
            summary: '喜欢喝热大麦茶',
            confidence: 0.85,
            provenanceEpisodeIds: ['ep_trusted'],
          },
        ],
      });
      mergeExtractedProfileEntries({
        repository: repo,
        nowIso: LATE_NOW,
        entries: [
          {
            axis: 'preference',
            summary: '喜欢喝热大麦茶',
            confidence: 0.9,
            provenanceEpisodeIds: ['ep_trusted'],
          },
        ],
      });

      const history = listProfileHistory({ repository: repo });
      expect(history).toHaveLength(1);
      expect(history[0]?.source).toBe('extracted');
    });

    it('rolls back to a retained revision, increments the revision and keeps provenance', () => {
      const repo = createRepo();
      seedWithSlots(repo);
      syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });

      // Conflicting consolidation: the preference slot now carries a new summary.
      repo.upsertMentalStateSlot({
        slotKey: 'user.preference_life',
        summaryText: '现在更爱喝桂花乌龙',
        epistemicKind: 'observation',
        confidence: 0.8,
        provenanceEpisodeIds: ['ep_trusted'],
        updatedAt: LATE_NOW,
        items: [
          {
            text: '现在更爱喝桂花乌龙',
            epistemicKind: 'observation',
            confidence: 0.8,
            episodeIds: ['ep_trusted'],
            updatedAt: LATE_NOW,
          },
        ],
      });
      syncProfileFromDreaming({ repository: repo, nowIso: LATE_NOW });

      const rolled = rollbackProfileToRevision({
        repository: repo,
        targetRevision: 1,
        nowIso: NEXT_DAY_NOW,
      });
      expect(rolled).not.toBeNull();

      const active = rolled!.entries.filter((entry) => entry.axis === 'preference');
      expect(active).toHaveLength(1);
      expect(active[0]?.summary).toBe('喜欢喝热大麦茶');
      expect(active[0]?.provenanceEpisodeIds).toEqual(['ep_trusted']);

      const persisted = repo.getSystemState<{ revision: number; entries: unknown[] }>(
        SELF_PROFILE_STATE_KEY,
      );
      expect(persisted?.revision).toBe(3);

      // The pre-rollback revision is itself snapshotted so the rollback stays reversible.
      const history = listProfileHistory({ repository: repo });
      expect(history).toContainEqual(
        expect.objectContaining({ revision: 2, source: 'rollback' }),
      );
    });

    it('returns null and leaves the profile untouched when the target revision is unknown', () => {
      const repo = createRepo();
      seedWithSlots(repo);
      syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });

      const before = repo.getSystemState<{ revision: number }>(SELF_PROFILE_STATE_KEY);
      const rolled = rollbackProfileToRevision({
        repository: repo,
        targetRevision: 99,
        nowIso: NEXT_DAY_NOW,
      });
      expect(rolled).toBeNull();
      const after = repo.getSystemState<{ revision: number }>(SELF_PROFILE_STATE_KEY);
      expect(after?.revision).toBe(before?.revision);
    });

    it('keeps the rollback itself reversible through the history trail', () => {
      const repo = createRepo();
      seedWithSlots(repo);
      syncProfileFromDreaming({ repository: repo, nowIso: EVENING_NOW });
      repo.upsertMentalStateSlot({
        slotKey: 'user.preference_life',
        summaryText: '现在更爱喝桂花乌龙',
        epistemicKind: 'observation',
        confidence: 0.8,
        provenanceEpisodeIds: ['ep_trusted'],
        updatedAt: LATE_NOW,
        items: [
          {
            text: '现在更爱喝桂花乌龙',
            epistemicKind: 'observation',
            confidence: 0.8,
            episodeIds: ['ep_trusted'],
            updatedAt: LATE_NOW,
          },
        ],
      });
      syncProfileFromDreaming({ repository: repo, nowIso: LATE_NOW });

      rollbackProfileToRevision({ repository: repo, targetRevision: 1, nowIso: NEXT_DAY_NOW });
      const reverted = rollbackProfileToRevision({
        repository: repo,
        targetRevision: 2,
        nowIso: NEXT_DAY_NOW,
      });
      expect(reverted).not.toBeNull();
      const active = reverted!.entries.filter((entry) => entry.axis === 'preference');
      expect(active[0]?.summary).toBe('现在更爱喝桂花乌龙');
    });

    it('caps the retained snapshots at the configured history window', () => {
      const repo = createRepo();
      seedWithSlots(repo);

      for (let i = 0; i < 12; i += 1) {
        syncProfileFromDreaming({ repository: repo, nowIso: LATE_NOW });
      }
      const history = listProfileHistory({ repository: repo });
      expect(history.length).toBeLessThanOrEqual(10);
    });
  });
});
