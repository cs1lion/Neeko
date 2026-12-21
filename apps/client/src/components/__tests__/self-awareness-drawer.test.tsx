import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SelfAwarenessView } from '../../live/self-awareness-types.js';
import {
  SelfAwarenessDrawer,
  buildAxisGroups,
  formatConfidencePercent,
  formatGateReasonLabel,
  formatQuietWindow,
  formatSignedResidue,
} from '../SelfAwarenessDrawer.js';

const LIVE_VIEW: SelfAwarenessView = {
  generatedAt: '2026-12-18T12:15:00.000Z',
  profile: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    revision: 3,
    entries: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在赛博奶油阁楼的数字生命体。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
      {
        axis: 'preference',
        summary: '喜欢瓷白奶油极简抽屉与低打扰提醒',
        provenanceEpisodeIds: ['ep_1', 'ep_2'],
        confidence: 0.88,
        source: 'live_delta',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_interaction',
      },
      {
        axis: 'stance',
        summary: '绝不客服腔，未验证绝不谎称已完成',
        provenanceEpisodeIds: ['ep_1'],
        confidence: 0.92,
        source: 'dreaming',
        observedAt: '2026-12-18T11:30:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'role.values_principles',
      },
      {
        axis: 'capability_boundary',
        summary: '外部写操作必须走主人审批。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
      {
        axis: 'relationship',
        summary: '和主人建立了直接坦诚的默契搭档关系',
        provenanceEpisodeIds: ['ep_3'],
        confidence: 0.45,
        source: 'live_delta',
        observedAt: '2026-12-18T11:45:00.000Z',
        superseded: false,
        lowConfidence: true,
        slotKey: 'relationship.stage',
      },
    ],
  },
  entriesByAxis: {
    identity: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在赛博奶油阁楼的数字生命体。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
    ],
    preference: [
      {
        axis: 'preference',
        summary: '喜欢瓷白奶油极简抽屉与低打扰提醒',
        provenanceEpisodeIds: ['ep_1', 'ep_2'],
        confidence: 0.88,
        source: 'live_delta',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_interaction',
      },
    ],
    stance: [
      {
        axis: 'stance',
        summary: '绝不客服腔，未验证绝不谎称已完成',
        provenanceEpisodeIds: ['ep_1'],
        confidence: 0.92,
        source: 'dreaming',
        observedAt: '2026-12-18T11:30:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'role.values_principles',
      },
    ],
    capability_boundary: [
      {
        axis: 'capability_boundary',
        summary: '外部写操作必须走主人审批。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
    ],
    relationship: [
      {
        axis: 'relationship',
        summary: '和主人建立了直接坦诚的默契搭档关系',
        provenanceEpisodeIds: ['ep_3'],
        confidence: 0.45,
        source: 'live_delta',
        observedAt: '2026-12-18T11:45:00.000Z',
        superseded: false,
        lowConfidence: true,
        slotKey: 'relationship.stage',
      },
    ],
  },
  introspection: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    mood: {
      valence: 0.4,
      arousal: 0.35,
      affection: 0.85,
      baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
      residue: { dValence: 0.2, dArousal: -0.05, dAffection: 0.15 },
      activeMoment: { type: 'milestone_celebration', reason: '抽屉升级完成' },
    },
    openLoops: [{ slotKey: 'relationship.open_loop', text: '周末一起看实测录屏' }],
    profileEntries: [],
    relevantEpisodes: [],
  },
  residue: { dValence: 0.2, dArousal: -0.05, dAffection: 0.15 },
  ideas: [
    {
      id: 'idea_1',
      origin: 'reflection',
      text: '回头总结一份阁楼视觉规范笔记',
      status: 'drafted',
      moodHint: '专注',
      provenanceEpisodeIds: ['ep_1'],
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
    },
  ],
  gate: { allowed: true, reason: 'allowed' },
  gateStatus: {
    allowed: true,
    reason: 'allowed',
    usedToday: 1,
    dailyCap: 2,
    remainingToday: 1,
    cooldownMs: 90 * 60_000,
    quietHours: {
      startHour: 0,
      endHour: 7,
      active: false,
      timezone: 'Asia/Shanghai',
    },
    lastProactiveAtIso: '2026-12-18T10:00:00.000Z',
  },
  profileHistory: [
    {
      revision: 2,
      capturedAt: '2026-12-18T12:05:00.000Z',
      source: 'dreaming',
      entryCount: 4,
    },
    {
      revision: 1,
      capturedAt: '2026-12-18T11:00:00.000Z',
      source: 'mindmem_snapshot',
      entryCount: 3,
    },
  ],
  proactiveApprovals: [
    {
      id: 'appr_pending_1',
      status: 'pending',
      summary: '想问问主人阁楼新抽屉要不要先截个图看看',
      target: 'proactive:idea_pending_1',
      requestedAt: '2026-12-18T11:30:00.000Z',
      provenanceEpisodeIds: ['ep_real_1'],
    },
    {
      id: 'appr_executed_1',
      status: 'executed',
      summary: '提醒主人今天该整理 Charakuru 素材了',
      target: 'proactive:idea_done_1',
      requestedAt: '2026-12-18T10:00:00.000Z',
      provenanceEpisodeIds: [],
    },
  ],
};

describe('SelfAwarenessDrawer (Porcelain Cream Atelier)', () => {
  it('formats residue, confidence, quiet window, gate labels, and axis groups cleanly', () => {
    expect(formatSignedResidue(0.2)).toBe('+0.20');
    expect(formatSignedResidue(-0.05)).toBe('-0.05');
    expect(formatSignedResidue(-0)).toBe('0.00');
    expect(formatConfidencePercent(0.88)).toBe('88%');
    expect(formatQuietWindow(0, 7)).toBe('00:00–07:00');
    expect(formatGateReasonLabel('quiet_hours')).toBe('静默时段暂停');
    expect(formatGateReasonLabel('cooldown')).toBe('冷却中暂不打扰');
    expect(formatGateReasonLabel('daily_cap')).toBe('今日配额已满');

    const groups = buildAxisGroups(LIVE_VIEW);
    expect(groups.map((g) => g.axis)).toEqual([
      'identity',
      'preference',
      'stance',
      'capability_boundary',
      'relationship',
    ]);
  });

  it('renders nothing when closed and not exiting', () => {
    const html = renderToStaticMarkup(
      <SelfAwarenessDrawer
        open={false}
        isOnline
        loading={false}
        view={LIVE_VIEW}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toBe('');
  });

  it('renders MindMem+ axes, provenance count, confidence badges, mood residue, idea book, proactive gate, and read-only history with Porcelain Cream tokens', () => {
    const html = renderToStaticMarkup(
      <SelfAwarenessDrawer
        open
        isOnline
        loading={false}
        view={LIVE_VIEW}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );

    // Porcelain Cream Atelier surface & responsive desktop rail classes
    expect(html).toContain('neeko-drawer-sheet');
    expect(html).toContain('--neeko-rail-width');
    expect(html).toContain('lg:neeko-enter-rail');
    // Zero legacy dark slate / fuchsia hardcoded styles
    expect(html).not.toContain('bg-slate-');
    expect(html).not.toContain('bg-fuchsia-');

    // Grounded MindMem+ content
    expect(html).toContain('MINDMEM+ · r3 · 实时只读');
    expect(html).toContain('身份认同');
    expect(html).toContain('偏好习惯');
    expect(html).toContain('立场原则');
    expect(html).toContain('能力边界');
    expect(html).toContain('关系默契');
    expect(html).toContain('出处 2 条');
    expect(html).toContain('SOUL 种子');
    expect(html).toContain('置信 88%');
    expect(html).toContain('置信 45% · 低');
    expect(html).toContain('user.preference_interaction');

    // Mood residue & open loop
    expect(html).toContain('愉悦残差 +0.20');
    expect(html).toContain('兴奋残差 -0.05');
    expect(html).toContain('亲近残差 +0.15');
    expect(html).toContain('周末一起看实测录屏');

    // Idea book & proactive gate status
    expect(html).toContain('允许主动开口');
    expect(html).toContain('剩余 1 / 2');
    expect(html).toContain('00:00–07:00');
    expect(html).toContain('90m');
    expect(html).toContain('回头总结一份阁楼视觉规范笔记');

    // Read-only revision history
    expect(html).toContain('r2');
    expect(html).toContain('Dreaming 复盘');
    expect(html).toContain('r1');
    expect(html).toContain('MindMem+ 快照');
    expect(html).toContain('2 / 10');
  });

  it('renders offline sample preview and online loading skeleton cleanly', () => {
    const offlineHtml = renderToStaticMarkup(
      <SelfAwarenessDrawer
        open
        isOnline={false}
        loading={false}
        view={null}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(offlineHtml).toContain('离线示例');
    expect(offlineHtml).toContain('SOUL 种子');

    const loadingHtml = renderToStaticMarkup(
      <SelfAwarenessDrawer
        open
        isOnline
        loading
        view={null}
        onRefresh={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(loadingHtml).toContain('neeko-skeleton');
    expect(loadingHtml).toContain('正在读取 MindMem+ 自我认知档案');
  });
});
