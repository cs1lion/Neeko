import {
  FileMemoryStore,
  SqliteMemoryRepository,
  addIdea,
  commitProactiveMessage,
  removeTreeRobust,
  snapshotSelfProfile,
} from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GovernedBrain } from '../governed-brain.js';
import type { BrainStore } from '../brain-store.js';
import { BrainHttpServer, type SelfAwarenessHttpResponse } from '../http-server.js';
import { SplitBrainStore } from '../split-brain-store.js';
import { acquireTestLease } from './test-lease.js';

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
};

describe('BrainHttpServer self-awareness endpoint', () => {
  let server: BrainHttpServer;
  let baseUrl = '';

  beforeAll(async () => {
    const brain = {
      getSelfAwarenessView: async () => FIXED_VIEW,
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
    const body = (await res.json()) as SelfAwarenessHttpResponse;
    expect(body.generatedAt).toBe(FIXED_VIEW.generatedAt);
    expect(body.profile.entries).toHaveLength(1);
    expect(body.entriesByAxis.identity).toHaveLength(1);
    expect(body.introspection.openLoops).toEqual(FIXED_VIEW.introspection.openLoops);
    expect(body.ideas).toHaveLength(1);
    expect(body.gate).toEqual({ allowed: true, reason: 'allowed' });
    expect(body.gateStatus.dailyCap).toBe(2);
    expect(body.profileHistory).toEqual([]);
  });

  it('serves grounded MindMem+ entriesByAxis, mood residue, gateStatus quota, and profileHistory from a real GovernedBrain', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-brain-self-http-'));
    const nowIso = '2026-12-18T12:00:00.000Z';
    const splitStore = new SplitBrainStore({
      brainDbPath: path.join(tmpDir, 'brain.sqlite'),
      memoryDbPath: path.join(tmpDir, 'memory.sqlite'),
      timezone: 'Asia/Shanghai',
    });
    splitStore.init();
    acquireTestLease(splitStore);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory') });
    await memoryStore.saveMoodState(
      {
        baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
        current: { valence: 0.45, arousal: 0.55, affection: 0.85 },
        activeMoment: null,
        updatedAt: '2026-12-18T12:10:00.000Z',
      },
      'test_seed_mood',
    );

    const repo = splitStore as unknown as SqliteMemoryRepository;
    repo.appendEpisode({
      id: 'ep_real_1',
      modality: 'dialogue',
      source: 'owner_im',
      role: 'user',
      channel: 'feishu',
      summary: '主人偏好极简奶油风抽屉',
      content: '主人说界面要坚持极简奶油风。',
      origin: 'owner_trusted',
      createdAt: nowIso,
    });
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_interaction',
      summaryText: '偏好极简奶油风交互',
      epistemicKind: 'observation',
      confidence: 0.88,
      provenanceEpisodeIds: ['ep_real_1'],
      updatedAt: nowIso,
      items: [
        {
          text: '偏好极简奶油风交互',
          epistemicKind: 'observation',
          confidence: 0.88,
          episodeIds: ['ep_real_1'],
          updatedAt: nowIso,
        },
      ],
    });
    snapshotSelfProfile({ repository: repo, nowIso, source: 'mindmem_snapshot' });
    repo.upsertMentalStateSlot({
      slotKey: 'user.preference_interaction',
      summaryText: '偏好瓷白奶油玻璃交互',
      epistemicKind: 'observation',
      confidence: 0.92,
      provenanceEpisodeIds: ['ep_real_1'],
      updatedAt: '2026-12-18T12:05:00.000Z',
      items: [
        {
          text: '偏好瓷白奶油玻璃交互',
          epistemicKind: 'observation',
          confidence: 0.92,
          episodeIds: ['ep_real_1'],
          updatedAt: '2026-12-18T12:05:00.000Z',
        },
      ],
    });
    snapshotSelfProfile({
      repository: repo,
      nowIso: '2026-12-18T12:05:00.000Z',
      source: 'dreaming',
    });
    addIdea({
      repository: repo,
      id: 'idea_real_1',
      origin: 'reflection',
      text: '整理完阁楼想请主人看看新版抽屉',
      moodHint: '期待',
      provenanceEpisodeIds: ['ep_real_1'],
      nowIso,
    });
    commitProactiveMessage({
      repository: repo,
      nowIso: '2026-12-18T10:00:00.000Z',
      timezone: 'Asia/Shanghai',
    });

    const realBrain = new GovernedBrain({
      brainStore: splitStore as unknown as BrainStore,
      memoryStore,
      clock: createFixedClock('2026-12-18T12:10:00.000Z'),
      timezone: 'Asia/Shanghai',
    });
    const realServer = new BrainHttpServer({
      brain: realBrain,
      internalToken: TOKEN,
      host: '127.0.0.1',
      port: 0,
    });

    try {
      const addr = await realServer.start();
      const res = await fetch(`${addr.url}/internal/self-awareness`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as SelfAwarenessHttpResponse;
      expect(body.profile.revision).toBe(2);
      expect(body.entriesByAxis.preference).toHaveLength(1);
      expect(body.entriesByAxis.preference[0]?.summary).toBe('偏好瓷白奶油玻璃交互');
      expect(body.entriesByAxis.preference[0]?.slotKey).toBe('user.preference_interaction');
      expect(body.residue).toEqual({ dValence: 0.25, dArousal: 0.15, dAffection: 0.15 });
      expect(body.gateStatus.allowed).toBe(true);
      expect(body.gateStatus.usedToday).toBe(1);
      expect(body.gateStatus.remainingToday).toBe(1);
      expect(body.gateStatus.dailyCap).toBe(2);
      expect(body.profileHistory).toHaveLength(1);
      expect(body.profileHistory[0]?.revision).toBe(1);
      expect(body.ideas).toHaveLength(1);
    } finally {
      await realServer.stop();
      splitStore.close();
      await removeTreeRobust(tmpDir);
    }
  });
});
