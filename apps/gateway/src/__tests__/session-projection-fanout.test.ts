import {
  createInitialEmotionState,
  emotionToAvatarHint,
  createIdleAmbientState,
  PROTOCOL_VERSION,
  ServerToClientMessageSchema,
  VoiceServerMessageSchema,
  createFixedClock,
  type ProjectionEvent,
} from '@neeko/protocol';
import WebSocket, { type RawData } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';

function createFakeTransport(nowIso: string): BrainTransport {
  const clock = createFixedClock(nowIso);
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      const emotionState = createInitialEmotionState(nowIso);
      return {
        emotionState,
        avatarCommand: emotionToAvatarHint(emotionState, clock.nowMs()),
        ambientState: createIdleAmbientState(nowIso),
        weatherState: null,
        pendingApprovals: [],
        activeCallInvite: null,
        recentOutbox: [],
        memorySummary: {
          diaryCount: 0,
          noteCount: 0,
          pendingApprovalCount: 0,
          lastDreamingDate: null,
          lastDigestedAt: null,
        },
      };
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: async () => ({}),
    debugDreaming: async () => ({}),
  };
}

async function waitForMessage<T>(
  ws: WebSocket,
  predicate: (value: unknown) => value is T,
  timeoutMs = 3_000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);
    const onMessage = (raw: RawData) => {
      const parsed: unknown = JSON.parse(raw.toString());
      if (predicate(parsed)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(parsed);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('M1.2 Gateway session.projected fan-out', () => {
  let gateway: GatewayServer | null = null;
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      ws.terminate();
    }
    await gateway?.stop();
    gateway = null;
  });

  it('broadcasts session.projected to /ws and relays voice.session_projected to active /ws/voice', async () => {
    const token = 'm12-internal-token';
    gateway = new GatewayServer({
      brainTransport: createFakeTransport('2026-12-14T09:00:00.000Z'),
      internalToken: token,
      host: '127.0.0.1',
      port: 0,
      voiceHandler: { onConnect: () => ({}) },
    });
    const addr = await gateway.start();

    const mainWs = new WebSocket(`${addr.wsUrl}/ws`);
    const voiceWs = new WebSocket(`${addr.wsUrl}/ws/voice`);
    sockets.push(mainWs, voiceWs);
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        mainWs.once('open', () => resolve());
        mainWs.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        voiceWs.once('open', () => resolve());
        voiceWs.once('error', reject);
      }),
    ]);

    const projection: ProjectionEvent = {
      seq: 7,
      kind: 'session.progress',
      sessionId: 'sess_fanout_1',
      mode: 'coding',
      status: 'running',
      summary: 'Running compile',
      costUsdMicros: 1200,
      approvalId: null,
      timestamp: '2026-12-14T09:00:00.000Z',
    };

    const mainWait = waitForMessage(
      mainWs,
      (value): value is { type: string; projection?: ProjectionEvent } =>
        typeof value === 'object' &&
        value !== null &&
        (value as { type?: unknown }).type === 'session.projected',
    );
    const voiceWait = waitForMessage(
      voiceWs,
      (value): value is { type: string; projection?: ProjectionEvent } =>
        typeof value === 'object' &&
        value !== null &&
        (value as { type?: unknown }).type === 'voice.session_projected',
    );

    const res = await fetch(`${addr.url}/internal/brain-events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': token,
      },
      body: JSON.stringify({
        events: [
          {
            kind: 'session.projected',
            projection,
            timestamp: projection.timestamp,
          },
        ],
      }),
    });
    expect(res.status).toBe(200);

    const mainMessage = ServerToClientMessageSchema.parse(await mainWait);
    expect(mainMessage.type).toBe('session.projected');
    if (mainMessage.type === 'session.projected') {
      expect(mainMessage.projection).toEqual(projection);
    }

    const voiceMessage = VoiceServerMessageSchema.parse(await voiceWait);
    expect(voiceMessage.type).toBe('voice.session_projected');
    if (voiceMessage.type === 'voice.session_projected') {
      expect(voiceMessage.projection).toEqual(projection);
      expect(voiceMessage.projection.seq).toBe(7);
    }
    expect(PROTOCOL_VERSION).toBe(1);
  });
});
