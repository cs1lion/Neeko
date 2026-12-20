import { createFixedClock, type EmotionState } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteMemoryRepository } from '../index.js';
import {
  MAX_PROFILE_SNAPSHOTS,
  addIdea,
  buildIntrospectionContext,
  commitProactiveMessage,
  compileSelfProfile,
  computeMoodResidue,
  evaluateProactiveGate,
  getProactiveGateStatus,
  groupSelfProfileEntriesByAxis,
  listIdeas,
  listProfileHistory,
  recordProactiveIdea,
  rollbackProfileToRevision,
  snapshotSelfProfile,
  updateIdeaStatus,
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

  it('groups MindMem+ self-profile entries by axis with slotKey and computes mood residue', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    const profile = compileSelfProfile({ repository: repo, nowIso: EVENING_NOW });
    const grouped = groupSelfProfileEntriesByAxis(profile.entries);
    expect(grouped.identity.length).toBeGreaterThanOrEqual(1);
    expect(grouped.capability_boundary).toHaveLength(2);
    expect(grouped.preference).toHaveLength(1);
    expect(grouped.preference[0]?.slotKey).toBe('user.preference_life');
    expect(grouped.stance).toHaveLength(1);
    expect(grouped.stance[0]?.slotKey).toBe('role.values_principles');
    expect(grouped.relationship).toHaveLength(2);

    const mood = makeMood();
    const residue = computeMoodResidue(mood);
    expect(residue).toEqual({ dValence: 0.15, dArousal: 0.15, dAffection: 0.1 });

    const ctx = buildIntrospectionContext({
      repository: repo,
      moodState: mood,
      nowIso: EVENING_NOW,
    });
    expect(ctx.mood.baseline).toEqual(mood.baseline);
    expect(ctx.mood.residue).toEqual(residue);
  });

  it('snapshots MindMem+ revisions bounded at N=10 and supports safe reversible rollback', () => {
    const repo = createRepo();
    seedWithSlots(repo);

    // Revision 1: 热大麦茶
    const r1 = snapshotSelfProfile({
      repository: repo,
      nowIso: EVENING_NOW,
      source: 'mindmem_snapshot',
    });
    expect(r1.revision).toBe(1);
    expect(listProfileHistory({ repository: repo })).toHaveLength(0);
    expect(r1.entries.some((e) => e.summary === '喜欢喝热大麦茶')).toBe(true);

    // Update MindMem+ slot and snapshot revisions 2..12 (should retain newest 10 in history)
    for (let rev = 2; rev <= 12; rev += 1) {
      const ts = new Date(Date.parse(EVENING_NOW) + rev * 60_000).toISOString();
      repo.upsertMentalStateSlot({
        slotKey: 'user.preference_life',
        summaryText: `偏好版本 ${rev}`,
        epistemicKind: 'observation',
        confidence: 0.85,
        provenanceEpisodeIds: ['ep_trusted'],
        updatedAt: ts,
        items: [
          {
            text: `偏好版本 ${rev}`,
            epistemicKind: 'observation',
            confidence: 0.85,
            episodeIds: ['ep_trusted'],
            updatedAt: ts,
          },
        ],
      });
      const snap = snapshotSelfProfile({
        repository: repo,
        nowIso: ts,
        source: rev % 2 === 0 ? 'dreaming' : 'mindmem_snapshot',
      });
      expect(snap.revision).toBe(rev);
    }

    const history = listProfileHistory({ repository: repo });
    expect(history).toHaveLength(MAX_PROFILE_SNAPSHOTS);
    expect(history[0]?.revision).toBe(11);
    expect(history.at(-1)?.revision).toBe(2);

    // Evicted revision 1 or invalid revision returns null without mutating active profile
    expect(
      rollbackProfileToRevision({ repository: repo, targetRevision: 1, nowIso: LATE_NOW }),
    ).toBeNull();
    expect(
      rollbackProfileToRevision({ repository: repo, targetRevision: 0, nowIso: LATE_NOW }),
    ).toBeNull();
    expect(compileSelfProfile({ repository: repo, nowIso: LATE_NOW }).revision).toBe(12);

    // Safe rollback to revision 2
    const rolled = rollbackProfileToRevision({
      repository: repo,
      targetRevision: 2,
      nowIso: LATE_NOW,
    });
    expect(rolled).not.toBeNull();
    expect(rolled?.revision).toBe(13);
    expect(rolled?.generatedAt).toBe(LATE_NOW);
    expect(rolled?.entries.some((e) => e.summary === '偏好版本 2')).toBe(true);

    // Prior revision 12 was snapshotted as 'rollback', so rollback itself is reversible
    const afterHistory = listProfileHistory({ repository: repo });
    expect(afterHistory).toHaveLength(MAX_PROFILE_SNAPSHOTS);
    expect(afterHistory[0]?.revision).toBe(12);
    expect(afterHistory[0]?.source).toBe('rollback');
    expect(afterHistory[0]?.capturedAt).toBe(LATE_NOW);

    const undone = rollbackProfileToRevision({
      repository: repo,
      targetRevision: 12,
      nowIso: NEXT_DAY_NOW,
    });
    expect(undone?.revision).toBe(14);
    expect(undone?.entries.some((e) => e.summary === '偏好版本 12')).toBe(true);
  });

  it('keeps proactive gate status, duplicate idea idempotency, and updateIdeaStatus quota-clean', () => {
    const repo = createRepo();

    const quietStatus = getProactiveGateStatus({
      repository: repo,
      nowIso: QUIET_NOW,
      timezone: TIMEZONE,
    });
    expect(quietStatus.allowed).toBe(false);
    expect(quietStatus.reason).toBe('quiet_hours');
    expect(quietStatus.quietHours.active).toBe(true);
    expect(quietStatus.usedToday).toBe(0);
    expect(quietStatus.remainingToday).toBe(2);

    // Denied attempt during quiet hours writes nothing and consumes no quota
    const quietAttempt = recordProactiveIdea({
      repository: repo,
      id: 'idea_quiet',
      origin: 'curiosity',
      text: '半夜不该发出的念头',
      nowIso: QUIET_NOW,
      timezone: TIMEZONE,
    });
    expect(quietAttempt.idea).toBeNull();
    expect(quietAttempt.quotaConsumed).toBe(false);
    expect(listIdeas(repo)).toHaveLength(0);

    // Evening attempt succeeds and consumes exactly 1 quota slot
    const first = recordProactiveIdea({
      repository: repo,
      id: 'idea_evening_1',
      origin: 'reflection',
      text: '整理一下今天的阁楼灵感',
      moodHint: '平静',
      provenanceEpisodeIds: ['ep_trusted'],
      nowIso: EVENING_NOW,
      timezone: TIMEZONE,
    });
    expect(first.quotaConsumed).toBe(true);
    expect(first.idea?.createdAt).toBe(EVENING_NOW);
    expect(first.gate.usedToday).toBe(1);
    expect(first.gate.remainingToday).toBe(1);
    expect(first.gate.reason).toBe('cooldown');

    // Duplicate ID must NOT re-consume quota even after cooldown passes
    const dup = recordProactiveIdea({
      repository: repo,
      id: 'idea_evening_1',
      origin: 'reflection',
      text: '重复提交不应再次扣配额',
      nowIso: LATE_NOW,
      timezone: TIMEZONE,
    });
    expect(dup.quotaConsumed).toBe(false);
    expect(dup.idea?.text).toBe('整理一下今天的阁楼灵感');
    expect(dup.gate.usedToday).toBe(1);
    expect(dup.gate.remainingToday).toBe(1);

    // updateIdeaStatus cleanly transitions with nowIso and never consumes gate quota
    const updated = updateIdeaStatus({
      repository: repo,
      id: 'idea_evening_1',
      status: 'acted',
      nowIso: LATE_NOW,
    });
    expect(updated?.status).toBe('acted');
    expect(updated?.createdAt).toBe(EVENING_NOW);
    expect(updated?.updatedAt).toBe(LATE_NOW);
    expect(updated?.provenanceEpisodeIds).toEqual(['ep_trusted']);

    const gateAfterUpdate = getProactiveGateStatus({
      repository: repo,
      nowIso: LATE_NOW,
      timezone: TIMEZONE,
    });
    expect(gateAfterUpdate.usedToday).toBe(1);
    expect(gateAfterUpdate.remainingToday).toBe(1);
    expect(gateAfterUpdate.allowed).toBe(true);
  });
});
