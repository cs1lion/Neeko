import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpBrainTransport, type BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import {
  SELF_AWARENESS_ROOM_ROUTE,
  type SelfAwarenessViewResponse,
} from '../self-awareness-proxy.js';

const INTERNAL_TOKEN = 'gateway-self-awareness-internal-token-0123456789';
const OWNER_TOKEN = 'gateway-self-awareness-owner-secret-0123456789';

const SAMPLE_BRAIN_VIEW: SelfAwarenessViewResponse = {
  generatedAt: '2026-12-18T12:15:00.000Z',
  profile: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    revision: 2,
    entries: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在云端小房间的 3D 数字生命体。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '2026-12-18T12:15:00.000Z',
        superseded: false,
        lowConfidence: false,
      },
      {
        axis: 'preference',
        summary: '喜欢安静柔和的瓷白奶油主题',
        provenanceEpisodeIds: ['ep_gw_1'],
        confidence: 0.9,
        source: 'live_delta',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_life',
      },
    ],
  },
  entriesByAxis: {
    identity: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在云端小房间的 3D 数字生命体。',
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
        summary: '喜欢安静柔和的瓷白奶油主题',
        provenanceEpisodeIds: ['ep_gw_1'],
        confidence: 0.9,
        source: 'live_delta',
        observedAt: '2026-12-18T12:00:00.000Z',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_life',
      },
    ],
    stance: [],
    capability_boundary: [],
    relationship: [],
  },
  introspection: {
    characterId: 'neeko',
    generatedAt: '2026-12-18T12:15:00.000Z',
    mood: {
      valence: 0.4,
      arousal: 0.5,
      affection: 0.85,
      baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
      residue: { dValence: 0.2, dArousal: 0.1, dAffection: 0.15 },
      activeMoment: null,
    },
    openLoops: [{ slotKey: 'relationship.open_loop', text: '周末一起整理素材' }],
    profileEntries: [],
    relevantEpisodes: [{ episodeId: 'ep_gw_1', slotKey: 'user.preference_life', excerpt: '喜欢瓷白奶油主题' }],
  },
  residue: { dValence: 0.2, dArousal: 0.1, dAffection: 0.15 },
  ideas: [
    {
      id: 'idea_gw_1',
      origin: 'curiosity',
      text: '回头给主人汇报今天的阁楼灵感',
      status: 'drafted',
      moodHint: '好奇',
      provenanceEpisodeIds: ['ep_gw_1'],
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
      revision: 1,
      capturedAt: '2026-12-18T12:00:00.000Z',
      source: 'mindmem_snapshot',
      entryCount: 1,
    },
  ],
  proactiveApprovals: [
    {
      id: 'appr_gw_1',
      status: 'pending',
      summary: '想问问主人要不要先看看新抽屉截图',
      target: 'proactive:idea_gw_1',
      requestedAt: '2026-12-18T12:10:00.000Z',
      provenanceEpisodeIds: ['ep_gw_1'],
    },
  ],
};

describe('Gateway self-awareness read-only proxy (/api/room/self-awareness)', () => {
  let brainStubServer: http.Server | null = null;
  let gatewayServer: GatewayServer | null = null;
  let gatewayUrl = '';
  let sessionCookie = '';
  let receivedBrainToken = '';

  beforeAll(async () => {
    brainStubServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      receivedBrainToken = String(req.headers['x-neeko-internal-token'] ?? '');
      if (receivedBrainToken !== INTERNAL_TOKEN) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
        return;
      }
      if (req.method === 'GET' && url.pathname === '/internal/self-awareness') {
        const body = JSON.stringify(SAMPLE_BRAIN_VIEW);
        res
          .writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(body, 'utf8'),
          })
          .end(body);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => {
      brainStubServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const brainAddr = brainStubServer.address() as AddressInfo;

    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: OWNER_TOKEN,
    });
    const transport = new HttpBrainTransport({
      brainBaseUrl: `http://127.0.0.1:${brainAddr.port}`,
      internalToken: INTERNAL_TOKEN,
    });

    gatewayServer = new GatewayServer({
      brainTransport: transport,
      internalToken: INTERNAL_TOKEN,
      ownerAuth,
      host: '127.0.0.1',
      port: 0,
    });
    const gwAddr = await gatewayServer.start();
    gatewayUrl = gwAddr.url;

    const loginRes = await fetch(`${gatewayUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-client': '1',
      },
      body: JSON.stringify({ token: OWNER_TOKEN }),
    });
    expect(loginRes.status).toBe(200);
    sessionCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(sessionCookie).toContain('neeko_session=');
  });

  afterAll(async () => {
    await gatewayServer?.stop();
    if (brainStubServer) {
      await new Promise<void>((resolve) => brainStubServer!.close(() => resolve()));
    }
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${gatewayUrl}${SELF_AWARENESS_ROOM_ROUTE}`);
    expect(res.status).toBe(401);
  });

  it('rejects cross-origin GET requests with 403', async () => {
    const res = await fetch(`${gatewayUrl}${SELF_AWARENESS_ROOM_ROUTE}`, {
      headers: {
        cookie: sessionCookie,
        origin: 'https://evil.example',
      },
    });
    expect(res.status).toBe(403);
  });

  it('rejects mutating POST requests with 403 (missing CSRF) or 405 (read-only)', async () => {
    const noCsrf = await fetch(`${gatewayUrl}${SELF_AWARENESS_ROOM_ROUTE}`, {
      method: 'POST',
      headers: { cookie: sessionCookie },
      body: '{}',
    });
    expect(noCsrf.status).toBe(403);

    const withCsrf = await fetch(`${gatewayUrl}${SELF_AWARENESS_ROOM_ROUTE}`, {
      method: 'POST',
      headers: {
        cookie: sessionCookie,
        'x-neeko-client': '1',
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(withCsrf.status).toBe(405);
    expect(withCsrf.headers.get('allow')).toBe('GET');
  });

  it('proxies grounded MindMem+ self-awareness view over real Gateway -> HttpBrainTransport -> Brain HTTP chain', async () => {
    const res = await fetch(`${gatewayUrl}${SELF_AWARENESS_ROOM_ROUTE}`, {
      headers: { cookie: sessionCookie },
    });
    expect(res.status).toBe(200);
    expect(receivedBrainToken).toBe(INTERNAL_TOKEN);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    const body = (await res.json()) as SelfAwarenessViewResponse;
    expect(body.profile.revision).toBe(2);
    expect(body.entriesByAxis?.preference).toHaveLength(1);
    expect(body.entriesByAxis?.preference[0]?.summary).toBe('喜欢安静柔和的瓷白奶油主题');
    expect(body.entriesByAxis?.preference[0]?.provenanceEpisodeIds).toEqual(['ep_gw_1']);
    expect(body.residue).toEqual({ dValence: 0.2, dArousal: 0.1, dAffection: 0.15 });
    expect(body.gateStatus?.remainingToday).toBe(1);
    expect(body.gateStatus?.dailyCap).toBe(2);
    expect(body.profileHistory).toHaveLength(1);
    expect(body.ideas).toHaveLength(1);
    expect(body.proactiveApprovals).toHaveLength(1);
    expect(body.proactiveApprovals?.[0]?.status).toBe('pending');
    expect(body.proactiveApprovals?.[0]?.provenanceEpisodeIds).toEqual(['ep_gw_1']);
  });

  it('returns 501 when transport does not implement getSelfAwareness', async () => {
    const minimalTransport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async () => ({ inserted: true }),
      simulate: async () => ({ eventId: 'evt', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };
    const devAuth = new OwnerAuthManager({ nodeEnv: 'development' });
    const bareGateway = new GatewayServer({
      brainTransport: minimalTransport,
      internalToken: INTERNAL_TOKEN,
      ownerAuth: devAuth,
      host: '127.0.0.1',
      port: 0,
    });
    try {
      const addr = await bareGateway.start();
      const res = await fetch(`${addr.url}${SELF_AWARENESS_ROOM_ROUTE}`);
      expect(res.status).toBe(501);
    } finally {
      await bareGateway.stop();
    }
  });
});
