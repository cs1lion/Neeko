import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../packages/protocol/src/index.js';
import type {
  FeishuCardActionResponse,
  FeishuCardActionTrigger,
  FeishuInboundTextMessage,
} from '../../apps/gateway/src/channels/feishu-adapter.js';
import { FeishuWebhookReceiver } from '../../apps/gateway/src/feishu-webhook.js';
import {
  createFeishuEdgeHandler,
  type FeishuEdgeEnv,
  type FeishuEdgeExecutionContext,
} from '../../deploy/feishu-worker/worker.mjs';

const VERIFICATION_TOKEN = 'test-feishu-verification-token';
const ENCRYPT_KEY = 'test-feishu-encrypt-key';
const OWNER_OPEN_ID = 'ou_owner_edge_001';
const APP_ID = 'cli_test_edge_app';
const APP_SECRET = 'test_edge_app_secret';
const INSTABOX_API_KEY = 'ibk_test_edge_wake_key';
const INSTABOX_MACHINE_ID = 'mach_edge_control_01';

interface MockExternalCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly bodyText: string;
}

interface UpstreamHarness {
  readonly baseUrl: string;
  readonly eventRequests: number[];
  readonly cardRequests: number[];
  readonly healthRequests: number[];
  readonly receivedMessages: FeishuInboundTextMessage[];
  readonly receivedCardActions: FeishuCardActionTrigger[];
  close: () => Promise<void>;
}

function encryptFeishuPayload(plainObj: Record<string, unknown>, encryptKey: string): string {
  const iv = Buffer.from('0123456789abcdef', 'utf8');
  const key = crypto.createHash('sha256').update(encryptKey).digest();
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(plainObj), 'utf8'),
    cipher.final(),
  ]);
  return Buffer.concat([iv, ciphertext]).toString('base64');
}

function signFeishuPayload(
  algorithm: 'sha1' | 'sha256',
  rawBody: string,
  timestamp: string,
  nonce: string,
  key: string,
): string {
  return crypto
    .createHash(algorithm)
    .update(
      Buffer.concat([
        Buffer.from(timestamp, 'utf8'),
        Buffer.from(nonce, 'utf8'),
        Buffer.from(key, 'utf8'),
        Buffer.from(rawBody, 'utf8'),
      ]),
    )
    .digest('hex');
}

function makeTextEventPayload(options: {
  eventId: string;
  messageId?: string;
  senderOpenId?: string;
  chatType?: string;
  text?: string;
  token?: string;
}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: options.eventId,
      token: options.token ?? VERIFICATION_TOKEN,
      event_type: 'im.message.receive_v1',
    },
    event: {
      sender: {
        sender_id: { open_id: options.senderOpenId ?? OWNER_OPEN_ID },
      },
      message: {
        message_id: options.messageId ?? `om_${options.eventId}`,
        chat_id: 'oc_p2p_edge',
        chat_type: options.chatType ?? 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: options.text ?? '你好 Neeko' }),
        create_time: '1763892000000',
      },
    },
  };
}

function makeCardEventPayload(options: {
  eventId: string;
  operatorOpenId?: string;
  approvalId?: string;
  decision?: string;
  token?: string;
}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: options.eventId,
      token: options.token ?? VERIFICATION_TOKEN,
      event_type: 'card.action.trigger',
    },
    event: {
      operator: { open_id: options.operatorOpenId ?? OWNER_OPEN_ID },
      context: { open_message_id: 'om_card_edge_1', open_chat_id: 'oc_p2p_edge' },
      action: {
        value: {
          approvalId: options.approvalId ?? 'appr_edge_1',
          decision: options.decision ?? 'approved',
        },
      },
    },
  };
}

function createWaitUntilCollector(): {
  readonly ctx: FeishuEdgeExecutionContext;
  readonly tasks: Promise<unknown>[];
  readonly flush: () => Promise<void>;
} {
  const tasks: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(promise: Promise<unknown>): void {
        tasks.push(promise);
      },
    },
    tasks,
    async flush(): Promise<void> {
      await Promise.all(tasks);
    },
  };
}

function createRoutingFetch(): {
  readonly fetchImpl: typeof fetch;
  readonly feishuTokenCalls: MockExternalCall[];
  readonly feishuReactionCalls: MockExternalCall[];
  readonly instaboxWakeCalls: MockExternalCall[];
} {
  const feishuTokenCalls: MockExternalCall[] = [];
  const feishuReactionCalls: MockExternalCall[] = [];
  const instaboxWakeCalls: MockExternalCall[] = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const parsed = new URL(url);

    if (parsed.hostname === 'open.feishu.cn' || parsed.hostname === 'open.larksuite.com') {
      const bodyText =
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof Uint8Array
            ? Buffer.from(init.body).toString('utf8')
            : '';
      const record: MockExternalCall = { url, method, headers, bodyText };
      if (parsed.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
        feishuTokenCalls.push(record);
        return new Response(
          JSON.stringify({
            code: 0,
            tenant_access_token: 't-edge-mock-token',
            expire: 7200,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reactions$/.test(parsed.pathname)) {
        feishuReactionCalls.push(record);
        return new Response(JSON.stringify({ code: 0, data: { reaction_id: 'rx_1' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 404, msg: 'unexpected feishu path' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (parsed.hostname === 'api.instabox.sh') {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      instaboxWakeCalls.push({ url, method, headers, bodyText });
      return new Response(JSON.stringify({ ok: true, state: 'waking' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    // All local upstream requests go through real globalThis.fetch against the local http.Server.
    return globalThis.fetch(input, init);
  };

  return { fetchImpl, feishuTokenCalls, feishuReactionCalls, instaboxWakeCalls };
}

async function startUpstreamServer(options: {
  encryptKey?: string;
  clock?: ReturnType<typeof createFixedClock>;
  failEventsFirstN?: number;
  failCardsStatus?: number;
  stallCards?: boolean;
  failHealthFirstN?: number;
  cardResponse?: FeishuCardActionResponse;
} = {}): Promise<UpstreamHarness> {
  const receivedMessages: FeishuInboundTextMessage[] = [];
  const receivedCardActions: FeishuCardActionTrigger[] = [];
  const eventRequests: number[] = [];
  const cardRequests: number[] = [];
  const healthRequests: number[] = [];

  const receiver = new FeishuWebhookReceiver({
    verificationToken: VERIFICATION_TOKEN,
    ...(options.encryptKey ? { encryptKey: options.encryptKey } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    onTextMessage: async (msg) => {
      receivedMessages.push(msg);
    },
    onCardAction: async (action) => {
      receivedCardActions.push(action);
      return options.cardResponse ?? { toast: { type: 'success', content: '已提交批准指令' } };
    },
  });

  let eventAttempt = 0;
  let cardAttempt = 0;
  let healthAttempt = 0;
  const openStalledResponses = new Set<http.ServerResponse>();

  const server = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      healthAttempt += 1;
      healthRequests.push(healthAttempt);
      if (healthAttempt <= (options.failHealthFirstN ?? 0)) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, state: 'sleeping' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/feishu/events') {
      eventAttempt += 1;
      eventRequests.push(eventAttempt);
      if (eventAttempt <= (options.failEventsFirstN ?? 0)) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'machine sleeping' }));
        return;
      }
      void receiver.handleEventsRequest(req, res);
      return;
    }

    if (req.url === '/api/feishu/cards') {
      cardAttempt += 1;
      cardRequests.push(cardAttempt);
      if (options.stallCards) {
        openStalledResponses.add(res);
        req.on('close', () => {
          openStalledResponses.delete(res);
          if (!res.writableEnded) {
            res.destroy();
          }
        });
        return;
      }
      if (options.failCardsStatus) {
        res.writeHead(options.failCardsStatus, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'machine sleeping' }));
        return;
      }
      void receiver.handleCardsRequest(req, res);
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    eventRequests,
    cardRequests,
    healthRequests,
    receivedMessages,
    receivedCardActions,
    async close(): Promise<void> {
      for (const res of openStalledResponses) {
        res.destroy();
      }
      openStalledResponses.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Feishu Cloudflare Worker edge gatekeeper (integration with real FeishuWebhookReceiver)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close().catch(() => undefined);
    }
  });

  function baseEnv(upstreamOrigin: string, overrides: Partial<FeishuEdgeEnv> = {}): FeishuEdgeEnv {
    return {
      NEEKO_UPSTREAM_ORIGIN: upstreamOrigin,
      FEISHU_VERIFICATION_TOKEN: VERIFICATION_TOKEN,
      FEISHU_APP_ID: APP_ID,
      FEISHU_APP_SECRET: APP_SECRET,
      FEISHU_ALLOWED_OPEN_ID: OWNER_OPEN_ID,
      FEISHU_DOMAIN: 'feishu',
      FEISHU_ACK_EMOJI: 'OnIt',
      INSTABOX_API_KEY,
      INSTABOX_MACHINE_ID,
      ...overrides,
    };
  }

  it('1. serves GET /health with 200, returns 404 on unknown paths, and 405 on non-POST webhooks', async () => {
    const handler = createFeishuEdgeHandler({ log: () => {} });
    const env = baseEnv('http://127.0.0.1:9');

    const healthGet = await handler(new Request('https://edge.example.com/health', { method: 'GET' }), env);
    expect(healthGet.status).toBe(200);
    expect(await healthGet.json()).toEqual({ ok: true, service: 'neeko-feishu-edge' });

    const healthHead = await handler(new Request('https://edge.example.com/health', { method: 'HEAD' }), env);
    expect(healthHead.status).toBe(200);

    const healthPost = await handler(new Request('https://edge.example.com/health', { method: 'POST' }), env);
    expect(healthPost.status).toBe(405);

    const notFound = await handler(new Request('https://edge.example.com/api/unknown', { method: 'POST' }), env);
    expect(notFound.status).toBe(404);

    const eventsGet = await handler(new Request('https://edge.example.com/api/feishu/events', { method: 'GET' }), env);
    expect(eventsGet.status).toBe(405);

    const cardsPut = await handler(new Request('https://edge.example.com/api/feishu/cards', { method: 'PUT' }), env);
    expect(cardsPut.status).toBe(405);
  });

  it('2. answers plaintext and encrypted url_verification directly at the edge without touching upstream', async () => {
    const upstream = await startUpstreamServer({ encryptKey: ENCRYPT_KEY });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      log: () => {},
    });

    const plainEnv = baseEnv(upstream.baseUrl);
    const encEnv = baseEnv(upstream.baseUrl, { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });

    const plainEvents = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'url_verification',
          token: VERIFICATION_TOKEN,
          challenge: 'plain-events-challenge',
        }),
      }),
      plainEnv,
    );
    expect(plainEvents.status).toBe(200);
    expect(await plainEvents.json()).toEqual({ challenge: 'plain-events-challenge' });

    const plainCardsWithEncryptKey = await handler(
      new Request('https://edge.example.com/api/feishu/cards', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'url_verification',
          token: VERIFICATION_TOKEN,
          challenge: 'plain-cards-challenge',
        }),
      }),
      encEnv,
    );
    expect(plainCardsWithEncryptKey.status).toBe(200);
    expect(await plainCardsWithEncryptKey.json()).toEqual({ challenge: 'plain-cards-challenge' });

    const encryptedEvents = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          encrypt: encryptFeishuPayload(
            {
              type: 'url_verification',
              token: VERIFICATION_TOKEN,
              challenge: 'enc-events-challenge',
            },
            ENCRYPT_KEY,
          ),
        }),
      }),
      encEnv,
    );
    expect(encryptedEvents.status).toBe(200);
    expect(await encryptedEvents.json()).toEqual({ challenge: 'enc-events-challenge' });

    const encryptedCards = await handler(
      new Request('https://edge.example.com/api/feishu/cards', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          encrypt: encryptFeishuPayload(
            {
              type: 'url_verification',
              token: VERIFICATION_TOKEN,
              challenge: 'enc-cards-challenge',
            },
            ENCRYPT_KEY,
          ),
        }),
      }),
      encEnv,
    );
    expect(encryptedCards.status).toBe(200);
    expect(await encryptedCards.json()).toEqual({ challenge: 'enc-cards-challenge' });

    expect(upstream.eventRequests).toHaveLength(0);
    expect(upstream.cardRequests).toHaveLength(0);
    expect(routing.feishuTokenCalls).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
    expect(routing.instaboxWakeCalls).toHaveLength(0);
  });

  it('3. rejects wrong token, bad signature, unsigned encrypted business events, and stale timestamps with 401 and zero side effects', async () => {
    const clock = createFixedClock('2026-12-21T08:00:00.000Z');
    const upstream = await startUpstreamServer({ encryptKey: ENCRYPT_KEY, clock });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      nowMs: () => clock.nowMs(),
      log: () => {},
    });
    const collector = createWaitUntilCollector();
    const plainEnv = baseEnv(upstream.baseUrl);
    const encEnv = baseEnv(upstream.baseUrl, { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });

    // Wrong token (plaintext)
    const wrongTokenRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeTextEventPayload({ eventId: 'evt_bad_token', token: 'wrong-token' })),
      }),
      plainEnv,
      collector.ctx,
    );
    expect(wrongTokenRes.status).toBe(401);

    const encryptedBody = JSON.stringify({
      encrypt: encryptFeishuPayload(makeTextEventPayload({ eventId: 'evt_enc_auth' }), ENCRYPT_KEY),
    });
    const freshTs = String(Math.floor(clock.nowMs() / 1000));
    const nonce = 'auth-nonce-1';

    // Bad X-Lark-Signature
    const badSigRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': freshTs,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': '0'.repeat(64),
        },
        body: encryptedBody,
      }),
      encEnv,
      collector.ctx,
    );
    expect(badSigRes.status).toBe(401);

    // Unsigned encrypted business event
    const unsignedEncRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: encryptedBody,
      }),
      encEnv,
      collector.ctx,
    );
    expect(unsignedEncRes.status).toBe(401);

    // Stale timestamp (> 5 minutes old) with otherwise valid signature
    const staleTs = String(Math.floor(clock.nowMs() / 1000) - 6 * 60);
    const staleSig = signFeishuPayload('sha256', encryptedBody, staleTs, nonce, ENCRYPT_KEY);
    const staleRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': staleTs,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': staleSig,
        },
        body: encryptedBody,
      }),
      encEnv,
      collector.ctx,
    );
    expect(staleRes.status).toBe(401);

    await collector.flush();
    expect(collector.tasks).toHaveLength(0);
    expect(routing.feishuTokenCalls).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
    expect(routing.instaboxWakeCalls).toHaveLength(0);
    expect(upstream.eventRequests).toHaveLength(0);
    expect(upstream.receivedMessages).toHaveLength(0);
  });

  it('4. recovers encrypted im.message.receive_v1 across cold-start 503s, adds OnIt reaction, wakes InstaBox once, and delivers exact raw bytes to real FeishuWebhookReceiver', async () => {
    const clock = createFixedClock('2026-12-21T08:10:00.000Z');
    const upstream = await startUpstreamServer({
      encryptKey: ENCRYPT_KEY,
      clock,
      failEventsFirstN: 2,
    });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const sleepCalls: number[] = [];
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        clock.advanceMs(ms);
      },
      nowMs: () => clock.nowMs(),
      log: () => {},
    });
    const collector = createWaitUntilCollector();
    const env = baseEnv(upstream.baseUrl, { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });

    const plainEvent = makeTextEventPayload({
      eventId: 'evt_cold_start_enc',
      messageId: 'om_cold_start_enc_1',
      text: '醒醒，帮我查下部署状态',
    });
    const rawBody = JSON.stringify({
      encrypt: encryptFeishuPayload(plainEvent, ENCRYPT_KEY),
    });
    const timestamp = String(Math.floor(clock.nowMs() / 1000));
    const nonce = 'cold-start-nonce';
    const signature = signFeishuPayload('sha256', rawBody, timestamp, nonce, ENCRYPT_KEY);

    const response = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': signature,
        },
        body: rawBody,
      }),
      env,
      collector.ctx,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(collector.tasks).toHaveLength(1);

    await collector.flush();
    // Wait one macrotask so FeishuWebhookReceiver's fire-and-forget onTextMessage settles.
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(routing.feishuTokenCalls).toHaveLength(1);
    expect(JSON.parse(routing.feishuTokenCalls[0]!.bodyText)).toEqual({
      app_id: APP_ID,
      app_secret: APP_SECRET,
    });

    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(routing.feishuReactionCalls[0]!.url).toBe(
      'https://open.feishu.cn/open-apis/im/v1/messages/om_cold_start_enc_1/reactions',
    );
    expect(routing.feishuReactionCalls[0]!.headers.get('authorization')).toBe(
      'Bearer t-edge-mock-token',
    );
    expect(JSON.parse(routing.feishuReactionCalls[0]!.bodyText)).toEqual({
      reaction_type: { emoji_type: 'OnIt' },
    });

    expect(routing.instaboxWakeCalls).toHaveLength(1);
    expect(routing.instaboxWakeCalls[0]!.url).toBe(
      `https://api.instabox.sh/v1/machines/${INSTABOX_MACHINE_ID}/wake`,
    );
    expect(routing.instaboxWakeCalls[0]!.headers.get('authorization')).toBe(
      `Bearer ${INSTABOX_API_KEY}`,
    );

    expect(upstream.eventRequests).toEqual([1, 2, 3]);
    expect(sleepCalls).toEqual([1_000, 1_500]);
    expect(upstream.receivedMessages).toHaveLength(1);
    expect(upstream.receivedMessages[0]).toMatchObject({
      messageId: 'om_cold_start_enc_1',
      senderOpenId: OWNER_OPEN_ID,
      chatType: 'p2p',
      text: '醒醒，帮我查下部署状态',
    });
  });

  it('5. delivers plaintext events end-to-end to real FeishuWebhookReceiver and adds OnIt reaction', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    const collector = createWaitUntilCollector();
    const env = baseEnv(upstream.baseUrl);

    const response = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          makeTextEventPayload({
            eventId: 'evt_plain_ok',
            messageId: 'om_plain_ok_1',
            text: '明文模式测试消息',
          }),
        ),
      }),
      env,
      collector.ctx,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });

    await collector.flush();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(routing.feishuTokenCalls).toHaveLength(1);
    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(routing.feishuReactionCalls[0]!.url).toContain('/om_plain_ok_1/reactions');
    expect(JSON.parse(routing.feishuReactionCalls[0]!.bodyText)).toEqual({
      reaction_type: { emoji_type: 'OnIt' },
    });
    expect(upstream.eventRequests).toEqual([1]);
    expect(upstream.receivedMessages).toHaveLength(1);
    expect(upstream.receivedMessages[0]).toMatchObject({
      messageId: 'om_plain_ok_1',
      senderOpenId: OWNER_OPEN_ID,
      text: '明文模式测试消息',
    });
  });

  it('6. skips emoji reaction for group chats or non-owner senders while still forwarding to upstream for gateway audit', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    const collector = createWaitUntilCollector();
    const env = baseEnv(upstream.baseUrl);

    const groupRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          makeTextEventPayload({
            eventId: 'evt_group_guard',
            messageId: 'om_group_guard',
            chatType: 'group',
            senderOpenId: OWNER_OPEN_ID,
            text: '群聊消息',
          }),
        ),
      }),
      env,
      collector.ctx,
    );
    expect(groupRes.status).toBe(200);

    const strangerRes = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          makeTextEventPayload({
            eventId: 'evt_stranger_guard',
            messageId: 'om_stranger_guard',
            chatType: 'p2p',
            senderOpenId: 'ou_stranger_999',
            text: '陌生人私聊',
          }),
        ),
      }),
      env,
      collector.ctx,
    );
    expect(strangerRes.status).toBe(200);

    await collector.flush();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(routing.feishuTokenCalls).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
    expect(upstream.eventRequests).toEqual([1, 2]);
    expect(upstream.receivedMessages).toHaveLength(2);
    expect(upstream.receivedMessages.map((m) => m.messageId)).toEqual([
      'om_group_guard',
      'om_stranger_guard',
    ]);
  });

  it('7. deduplicates repeated event_id at the edge without repeating reaction or upstream forward', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    const collector = createWaitUntilCollector();
    const env = baseEnv(upstream.baseUrl);
    const body = JSON.stringify(
      makeTextEventPayload({
        eventId: 'evt_dedupe_edge_1',
        messageId: 'om_dedupe_edge_1',
        text: '去重测试',
      }),
    );

    const first = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
      env,
      collector.ctx,
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const second = await handler(
      new Request('https://edge.example.com/api/feishu/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }),
      env,
      collector.ctx,
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, duplicate: true });

    await collector.flush();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(collector.tasks).toHaveLength(1);
    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(upstream.eventRequests).toEqual([1]);
    expect(upstream.receivedMessages).toHaveLength(1);
  });

  it('8. passes signed /api/feishu/cards callbacks (including Go time.Time timestamps) to real FeishuWebhookReceiver and returns its toast JSON', async () => {
    const clock = createFixedClock('2026-11-24T07:18:55.000Z');
    const upstream = await startUpstreamServer({
      encryptKey: ENCRYPT_KEY,
      clock,
      cardResponse: { toast: { type: 'success', content: '已批准本次操作' } },
    });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const handler = createFeishuEdgeHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async () => {},
      nowMs: () => clock.nowMs(),
      log: () => {},
    });
    const env = baseEnv(upstream.baseUrl, { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });

    const rawBody = JSON.stringify({
      encrypt: encryptFeishuPayload(
        makeCardEventPayload({
          eventId: 'evt_card_go_time_edge',
          approvalId: 'appr_go_99',
          decision: 'approved',
        }),
        ENCRYPT_KEY,
      ),
    });
    const goTimestamp = '2026-11-24 15:18:55.014278016 +0800 CST m=+941069.033264998';
    const nonce = 'card-go-nonce';
    const signature = signFeishuPayload('sha256', rawBody, goTimestamp, nonce, ENCRYPT_KEY);

    const response = await handler(
      new Request('https://edge.example.com/api/feishu/cards', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': goTimestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': signature,
        },
        body: rawBody,
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      toast: { type: 'success', content: '已批准本次操作' },
    });
    expect(upstream.cardRequests).toEqual([1]);
    expect(upstream.receivedCardActions).toHaveLength(1);
    expect(upstream.receivedCardActions[0]).toMatchObject({
      operatorOpenId: OWNER_OPEN_ID,
      actionValue: { approvalId: 'appr_go_99', decision: 'approved' },
    });
    expect(routing.instaboxWakeCalls).toHaveLength(0);
  });

  it('9. degrades /api/feishu/cards to a waking toast on upstream 503 or timeout and wakes/polls /api/health in background', async () => {
    // Subcase A: upstream returns 503
    const clockA = createFixedClock('2026-12-21T09:00:00.000Z');
    const upstream503 = await startUpstreamServer({
      clock: clockA,
      failCardsStatus: 503,
      failHealthFirstN: 1,
    });
    closers.push(() => upstream503.close());
    const routingA = createRoutingFetch();
    const handlerA = createFeishuEdgeHandler({
      fetchImpl: routingA.fetchImpl,
      sleep: async (ms) => {
        clockA.advanceMs(ms);
      },
      nowMs: () => clockA.nowMs(),
      log: () => {},
    });
    const collectorA = createWaitUntilCollector();
    const envA = baseEnv(upstream503.baseUrl);

    const cardBodyA = JSON.stringify(makeCardEventPayload({ eventId: 'evt_card_sleep_503' }));
    const tsA = String(Math.floor(clockA.nowMs() / 1000));
    const nonceA = 'card-503-nonce';
    const sigA = signFeishuPayload('sha1', cardBodyA, tsA, nonceA, VERIFICATION_TOKEN);

    const resA = await handlerA(
      new Request('https://edge.example.com/api/feishu/cards', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': tsA,
          'x-lark-request-nonce': nonceA,
          'x-lark-signature': sigA,
        },
        body: cardBodyA,
      }),
      envA,
      collectorA.ctx,
    );

    expect(resA.status).toBe(200);
    expect(await resA.json()).toEqual({
      toast: {
        type: 'info',
        content: '正在唤醒 Neeko 大脑，请 5 秒后再点一次',
      },
    });
    expect(collectorA.tasks).toHaveLength(1);
    await collectorA.flush();
    expect(routingA.instaboxWakeCalls).toHaveLength(1);
    expect(upstream503.healthRequests).toEqual([1, 2]);

    // Subcase B: upstream stalls past CARD_FORWARD_TIMEOUT_MS
    const clockB = createFixedClock('2026-12-21T09:05:00.000Z');
    const upstreamStall = await startUpstreamServer({
      clock: clockB,
      stallCards: true,
      failHealthFirstN: 0,
    });
    closers.push(() => upstreamStall.close());
    const routingB = createRoutingFetch();
    const handlerB = createFeishuEdgeHandler({
      fetchImpl: routingB.fetchImpl,
      sleep: async (ms) => {
        clockB.advanceMs(ms);
      },
      nowMs: () => clockB.nowMs(),
      log: () => {},
    });
    const collectorB = createWaitUntilCollector();
    const envB = baseEnv(upstreamStall.baseUrl, { CARD_FORWARD_TIMEOUT_MS: '300' });

    const cardBodyB = JSON.stringify(makeCardEventPayload({ eventId: 'evt_card_sleep_timeout' }));
    const tsB = String(Math.floor(clockB.nowMs() / 1000));
    const nonceB = 'card-timeout-nonce';
    const sigB = signFeishuPayload('sha1', cardBodyB, tsB, nonceB, VERIFICATION_TOKEN);

    const resB = await handlerB(
      new Request('https://edge.example.com/api/feishu/cards', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': tsB,
          'x-lark-request-nonce': nonceB,
          'x-lark-signature': sigB,
        },
        body: cardBodyB,
      }),
      envB,
      collectorB.ctx,
    );

    expect(resB.status).toBe(200);
    expect(await resB.json()).toEqual({
      toast: {
        type: 'info',
        content: '正在唤醒 Neeko 大脑，请 5 秒后再点一次',
      },
    });
    expect(collectorB.tasks).toHaveLength(1);
    await collectorB.flush();
    expect(routingB.instaboxWakeCalls).toHaveLength(1);
    expect(upstreamStall.healthRequests).toEqual([1]);
  });
});
