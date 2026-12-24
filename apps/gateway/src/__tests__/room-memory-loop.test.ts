import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FileMemoryStore,
  removeTreeRobust,
  StubReasoningProvider,
} from '../../../../packages/memory/src/index.js';
import {
  DeskBriefResponseSchema,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  ServerToClientMessageSchema,
  type ChannelAdapter,
  type Clock,
  type OutboxMessage,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ServerToClientMessage,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  BrainHttpServer,
  GovernedBrain,
  SerialReversePusher,
  SqliteBrainStore,
} from '../../../brain/src/index.js';
import {
  ChannelHub,
  GatewayServer,
  HttpBrainTransport,
  LocalWakeController,
  OwnerAuthManager,
} from '../index.js';

interface MutableClock extends Clock {
  advanceByMs(deltaMs: number): void;
  setMs(epochMs: number): void;
}

function createMutableTestClock(initialIso: string): MutableClock {
  let currentMs = Date.parse(initialIso);
  return {
    now: () => new Date(currentMs),
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    advanceByMs: (deltaMs: number) => {
      currentMs += deltaMs;
    },
    setMs: (epochMs: number) => {
      currentMs = epochMs;
    },
  };
}

function createWsClient(url: string, headers: Record<string, string>) {
  const messages: ServerToClientMessage[] = [];
  const waiters = new Set<() => void>();
  const ws = new WebSocket(url, { headers });

  const openPromise = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WS open timeout')), 3_000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  ws.on('message', (data) => {
    const parsed = ServerToClientMessageSchema.parse(JSON.parse(data.toString()));
    messages.push(parsed);
    for (const fn of [...waiters]) fn();
  });

  async function waitFor(predicate: (msg: ServerToClientMessage) => boolean, timeoutMs = 3_000) {
    const hit = messages.find(predicate);
    if (hit) return hit;
    return new Promise<ServerToClientMessage>((resolve, reject) => {
      const check = () => {
        const m = messages.find(predicate);
        if (m) {
          clearTimeout(timer);
          waiters.delete(check);
          resolve(m);
        }
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        reject(new Error(`Timeout waiting for WS message; seen=${messages.map((m) => m.type).join(',')}`));
      }, timeoutMs);
      waiters.add(check);
    });
  }

  return { ws, openPromise, messages, waitFor };
}

describe('Step 5B / T8 — Desk brief API, silent_remember, roomOnly reply & Dreaming E2E loop', () => {
  let tmpDir: string;
  const cleanupFns: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-room-loop-'));
  });

  afterEach(async () => {
    while (cleanupFns.length > 0) {
      const fn = cleanupFns.pop();
      if (fn) await fn();
    }
    await removeTreeRobust(tmpDir);
  });

  it('processes silent_remember without IM/LLM burn, digests into diary/user_notes via Dreaming, serves /api/room/desk-brief, and gates reply_in_room', async () => {
    const clock = createMutableTestClock('2026-11-24T12:00:00.000Z');
    const internalToken = 'test-internal-token-5b';
    const ownerToken = 'owner-secret-passphrase';

    const personaExpressSpy = vi.fn(
      async (req: PersonaExpressionInput): Promise<PersonaExpressionOutput> => ({
        channel: 'im',
        priority: 'normal',
        utterance: `哼，${req.facts[0]?.summary ?? '我记在小本本上了'}`,
        avatarCommand: emotionToAvatarHint(req.emotionState),
        suggestedMoment: null,
      }),
    );
    const spyPersonaProvider: PersonaExpressionProvider = {
      providerId: 'spy-persona',
      express: personaExpressSpy,
    };

    const imDelivered: OutboxMessage[] = [];
    const spyImAdapter: ChannelAdapter & { start?: () => Promise<void>; stop?: () => Promise<void> } = {
      channelId: 'feishu',
      supportedChannels: ['im', 'call_invite'],
      async send(msg) {
        imDelivered.push(msg);
        return { delivered: true, externalMessageId: `mock_${imDelivered.length}` };
      },
    };

    let gatewayUrl = '';
    const pusher = new SerialReversePusher({
      gatewayEventsUrl: () => `${gatewayUrl}/internal/brain-events`,
      internalToken,
    });

    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath: ':memory:', clock }),
      memoryStore,
      reasoningProvider: new StubReasoningProvider(),
      personaProvider: spyPersonaProvider,
      clock,
      workerId: 'room-loop-brain',
      leaseTtlMs: 24 * 60 * 60 * 1000,
    });
    brain.onDelta((events) => pusher.push(events));
    await brain.start();

    const brainHttp = new BrainHttpServer({ brain, internalToken, port: 0, host: '127.0.0.1' });
    const brainAddr = await brainHttp.start();

    const transport = new HttpBrainTransport({
      brainBaseUrl: brainAddr.url,
      internalToken,
      wakeController: new LocalWakeController(),
    });

    let channelHub: ChannelHub | null = null;
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'test',
      ownerAccessToken: ownerToken,
      enableDebugRoutes: true,
    });
    const gateway = new GatewayServer({
      brainTransport: transport,
      internalToken,
      ownerAuth,
      port: 0,
      host: '127.0.0.1',
      onBrainDeltaEvents: async (events) => {
        await channelHub?.handleBrainDeltaEvents(events);
      },
    });
    channelHub = new ChannelHub({
      adapters: [spyImAdapter],
      brainTransport: transport,
    });
    await channelHub.start();

    const gwAddr = await gateway.start();
    gatewayUrl = gwAddr.url;

    cleanupFns.push(async () => {
      await gateway.stop();
      await channelHub?.stop();
      await brainHttp.stop();
      await brain.stop();
    });

    // 1. Security checks: public webhook must reject room_interaction (403); unauthenticated desk-brief -> 401
    const webhookRes = await fetch(`${gwAddr.url}/api/webhooks/room_interaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ summary: 'forged' }),
    });
    expect(webhookRes.status).toBe(403);

    const unauthBrief = await fetch(`${gwAddr.url}/api/room/desk-brief`);
    expect(unauthBrief.status).toBe(401);

    // Log in as owner to obtain session cookie
    const loginRes = await fetch(`${gwAddr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: JSON.stringify({ token: ownerToken }),
    });
    expect(loginRes.status).toBe(200);
    const cookieHeader = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookieHeader.length).toBeGreaterThan(5);

    // 2. Connect WS client as authenticated owner
    const client = createWsClient(`${gwAddr.wsUrl}/ws`, { cookie: cookieHeader });
    cleanupFns.push(async () => {
      client.ws.close();
    });
    await client.openPromise;
    await client.waitFor((m) => m.type === 'session.snapshot');

    // 3. Send room.interaction with deliveryMode='silent_remember'
    client.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.interaction',
        interaction: {
          clientEventId: 'room_evt_silent_1',
          interactionKind: 'prop_toggle',
          zone: 'sofa',
          propId: 'desk_lamp',
          escalationLevel: 3,
          count: 3,
          deliveryMode: 'silent_remember',
          summary: '主人在 60 秒内连续关掉书桌台灯 3 次，Neeko 去沙发装死',
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 80));
    await brain.flush();
    await client.waitFor((m) => m.type === 'emotion.updated');

    // silent_remember MUST cost 0 persona LLM calls and emit 0 IM pushes
    expect(personaExpressSpy).toHaveBeenCalledTimes(0);
    expect(imDelivered).toHaveLength(0);

    // 4. Trigger Nightly Dreaming -> consumes room_interaction into diary/YYYY-MM-DD.md & room-habits
    const dreamRes = await fetch(`${gwAddr.url}/api/debug/dreaming`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-client': '1', cookie: cookieHeader },
      body: JSON.stringify({}),
    });
    expect(dreamRes.status).toBe(202);
    await brain.flush();
    // 1 Dreaming persona summary call is fine; check IM still clean or test diary content directly
    const diaryText = await memoryStore.readDiary('2026-11-24');
    expect(diaryText).not.toBeNull();
    expect(diaryText).toContain('连续关掉书桌台灯 3 次');

    const roomHabits = await memoryStore.readUserNoteBySlug('room-habits');
    expect(roomHabits).not.toBeNull();

    // 5. Authenticated GET /api/room/desk-brief returns validated diary + user_notes digest
    const briefRes = await fetch(`${gwAddr.url}/api/room/desk-brief`, {
      headers: { cookie: cookieHeader },
    });
    expect(briefRes.status).toBe(200);
    const briefJson = DeskBriefResponseSchema.parse(await briefRes.json());
    expect(briefJson.diaries.length).toBeGreaterThanOrEqual(1);
    expect(briefJson.diaries[0]!.excerpt).toContain('台灯');
    expect(briefJson.notes.some((n) => n.slug === 'room-habits')).toBe(true);

    // 6. Test reply_in_room (roomOnly WS bubble, 0 IM push, and 10m cooldown)
    const callsBeforeReply = personaExpressSpy.mock.calls.length;
    const imCountBeforeReply = imDelivered.length;

    client.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.interaction',
        interaction: {
          clientEventId: 'room_evt_reply_1',
          interactionKind: 'visit_reunion',
          zone: 'stage',
          escalationLevel: 1,
          count: 1,
          deliveryMode: 'reply_in_room',
          summary: '主人时隔 50 小时重新回到小房间',
        },
      }),
    );

    await new Promise((r) => setTimeout(r, 80));
    await brain.flush();
    const replyOutbox = await client.waitFor(
      (m) => m.type === 'outbox.message' && m.message.metadata?.roomOnly === true,
    );
    expect(replyOutbox.type).toBe('outbox.message');
    expect(personaExpressSpy.mock.calls.length).toBe(callsBeforeReply + 1);
    // IM adapter MUST NOT receive room-only bubble!
    expect(imDelivered.length).toBe(imCountBeforeReply);

    // Second reply_in_room 1 minute later (< 10m cooldown) degrades silently without persona LLM call
    clock.advanceByMs(60_000);
    client.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.interaction',
        interaction: {
          clientEventId: 'room_evt_reply_2',
          interactionKind: 'prop_toggle',
          zone: 'sofa',
          propId: 'desk_lamp',
          escalationLevel: 3,
          count: 3,
          deliveryMode: 'reply_in_room',
          summary: '1 分钟内又触发了台灯 3 级脾气',
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    await brain.flush();
    expect(personaExpressSpy.mock.calls.length).toBe(callsBeforeReply + 1);

    // 7. PR-6: Test room.chat over /ws (roomOnly reply with replyToClientMessageId, 0 external IM push, idempotent dedup)
    const callsBeforeChat = personaExpressSpy.mock.calls.length;
    const imCountBeforeChat = imDelivered.length;
    client.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.chat',
        text: '今晚在房间陪我写会代码吧',
        clientMessageId: 'rchat_e2e_1',
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    await brain.flush();

    const chatReply = await client.waitFor(
      (m) =>
        m.type === 'outbox.message' &&
        m.message.metadata?.roomOnly === true &&
        m.message.metadata?.replyToClientMessageId === 'rchat_e2e_1',
    );
    expect(chatReply.type).toBe('outbox.message');
    if (chatReply.type === 'outbox.message') {
      expect(chatReply.message.metadata?.channelId).toBe('web_room');
    }
    expect(personaExpressSpy.mock.calls.length).toBe(callsBeforeChat + 1);
    expect(imDelivered.length).toBe(imCountBeforeChat);

    // Replaying identical clientMessageId must be idempotently ignored
    client.ws.send(
      JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.chat',
        text: '今晚在房间陪我写会代码吧',
        clientMessageId: 'rchat_e2e_1',
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    await brain.flush();
    expect(personaExpressSpy.mock.calls.length).toBe(callsBeforeChat + 1);
  });
});
