import { describe, expect, it } from 'vitest';
import {
  fetchSelfAwareness,
  parseSelfAwarenessView,
} from '../gateway-client.js';

const VALID_PAYLOAD = {
  generatedAt: '2026-12-18T12:15:00.000Z',
  profile: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    revision: 3,
    entries: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在云端阁楼里的数字搭档。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
      {
        axis: 'preference',
        summary: '偏爱瓷白奶油极简界面',
        provenanceEpisodeIds: ['ep_1', 'ep_2'],
        confidence: 0.88,
        source: 'live_delta',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_interaction',
      },
    ],
  },
  introspection: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    mood: {
      valence: 0.4,
      arousal: 0.5,
      affection: 0.85,
      baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
      activeMoment: { type: 'milestone_celebration', reason: '测试全绿庆祝' },
    },
    openLoops: [{ slotKey: 'relationship.open_loop', text: '周末一起整理素材' }],
    profileEntries: [],
    relevantEpisodes: [],
  },
  ideas: [
    {
      id: 'idea_1',
      origin: 'curiosity',
      text: '整理一下阁楼灯光灵感',
      status: 'drafted',
      moodHint: '好奇',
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
    cooldownMs: 5_400_000,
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
      entryCount: 1,
    },
  ],
};

describe('fetchSelfAwareness & parseSelfAwarenessView', () => {
  it('fetches and normalizes a grounded MindMem+ self-awareness view', async () => {
    let calledUrl = '';
    let calledCredentials: RequestCredentials | undefined;
    const mockFetch: typeof fetch = async (input, init) => {
      calledUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calledCredentials = init?.credentials;
      return new Response(JSON.stringify(VALID_PAYLOAD), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    };

    const view = await fetchSelfAwareness(mockFetch);
    expect(calledUrl).toBe('/api/room/self-awareness');
    expect(calledCredentials).toBe('same-origin');
    expect(view).not.toBeNull();
    expect(view?.profile.revision).toBe(3);
    // Fallback axis grouping runs automatically when entriesByAxis is omitted
    expect(view?.entriesByAxis.identity).toHaveLength(1);
    expect(view?.entriesByAxis.preference).toHaveLength(1);
    expect(view?.entriesByAxis.preference[0]?.provenanceEpisodeIds).toEqual(['ep_1', 'ep_2']);
    // Residue derived from mood baseline when top-level residue is omitted
    expect(view?.residue).toEqual({ dValence: 0.2, dArousal: 0.1, dAffection: 0.15 });
    expect(view?.gateStatus.remainingToday).toBe(1);
    expect(view?.profileHistory).toHaveLength(1);
  });

  it('returns null on non-200, non-JSON, malformed payloads, or network errors', async () => {
    const unauthorizedFetch: typeof fetch = async () => new Response('unauthorized', { status: 401 });
    expect(await fetchSelfAwareness(unauthorizedFetch)).toBeNull();

    const htmlFetch: typeof fetch = async () =>
      new Response('<html>fallback</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    expect(await fetchSelfAwareness(htmlFetch)).toBeNull();

    const invalidFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ generatedAt: '2026-12-18T12:00:00.000Z' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    expect(await fetchSelfAwareness(invalidFetch)).toBeNull();

    const throwingFetch: typeof fetch = async () => {
      throw new Error('offline');
    };
    expect(await fetchSelfAwareness(throwingFetch)).toBeNull();

    expect(parseSelfAwarenessView(null)).toBeNull();
    expect(parseSelfAwarenessView([])).toBeNull();
  });
});
