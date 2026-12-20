import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GovernedBrain } from '../governed-brain.js';
import { BrainHttpServer } from '../http-server.js';

const TOKEN = 'self-awareness-http-test-token-0123456789';

const FIXED_VIEW = {
  generatedAt: '2026-12-18T12:00:00.000Z',
  profile: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:00:00.000Z',
    revision: 1,
    entries: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在云端小房间的 3D 数字生命体。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
    ],
  },
  introspection: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:00:00.000Z',
    mood: { valence: 0.35, arousal: 0.55, affection: 0.8, activeMoment: null },
    openLoops: [{ slotKey: 'relationship.open_loop', text: '答应主人周末一起整理素材' }],
    profileEntries: [],
    relevantEpisodes: [],
  },
  ideas: [
    {
      id: 'idea_1',
      origin: 'curiosity',
      text: '想看看今天有什么有意思的项目',
      status: 'drafted',
      provenanceEpisodeIds: [],
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
    },
  ],
  gate: { allowed: true, reason: 'allowed' },
  residue: { dValence: 0.15, dArousal: 0.15, dAffection: 0.1 },
  proactiveApprovals: [
    {
      actionName: 'neeko.send_proactive_message',
      status: 'pending',
      summary: '想看看今天有什么有意思的项目',
      provenanceEpisodeIds: [],
    },
  ],
};

describe('BrainHttpServer self-awareness endpoint', () => {
  let server: BrainHttpServer;
  let baseUrl = '';

  beforeAll(async () => {
    const brain = {
      getSelfAwarenessView: async () => FIXED_VIEW,
      answerSelfStateQuestion: async (question: string) => ({
        reply: `关于「${question}」，我手头的依据还不多。`,
        citedEpisodeIds: ['ep_work'],
        lowConfidence: true,
        matchedTopic: 'mood',
      }),
    } as unknown as GovernedBrain;
    server = new BrainHttpServer({
      brain,
      internalToken: TOKEN,
      host: '127.0.0.1',
      port: 0,
    });
    const addr = await server.start();
    baseUrl = addr.url;
  });

  afterAll(async () => {
    await server.stop();
  });

  it('rejects unauthorized requests with 401', async () => {
    const res = await fetch(`${baseUrl}/internal/self-awareness`);
    expect(res.status).toBe(401);
  });

  it('returns the self-awareness view behind the internal token', async () => {
    const res = await fetch(`${baseUrl}/internal/self-awareness`, {
      headers: { 'x-neeko-internal-token': TOKEN },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as typeof FIXED_VIEW;
    expect(body.generatedAt).toBe(FIXED_VIEW.generatedAt);
    expect(body.profile.entries).toHaveLength(1);
    expect(body.introspection.openLoops).toEqual(FIXED_VIEW.introspection.openLoops);
    expect(body.ideas).toHaveLength(1);
    expect(body.gate).toEqual({ allowed: true, reason: 'allowed' });
  });

  it('rejects unauthorized reply requests with 401', async () => {
    const res = await fetch(`${baseUrl}/internal/self-awareness/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: '你在想什么' }),
    });
    expect(res.status).toBe(401);
  });

  it('returns the deterministic introspection reply behind the internal token', async () => {
    const res = await fetch(`${baseUrl}/internal/self-awareness/reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-internal-token': TOKEN },
      body: JSON.stringify({ question: '你喜欢什么' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reply: string;
      citedEpisodeIds: string[];
      lowConfidence: boolean;
    };
    expect(body.reply).toContain('你喜欢什么');
    expect(body.citedEpisodeIds).toEqual(['ep_work']);
    expect(body.lowConfidence).toBe(true);
  });
});
