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
import { createFeishuFcHandler, type FeishuFcEnv } from '../../deploy/feishu-worker/fc-handler.mjs';

const VERIFICATION_TOKEN = 'test-feishu-verification-token';
const ENCRYPT_KEY = 'test-feishu-encrypt-key';
const OWNER_OPEN_ID = 'ou_owner_fc_001';
const APP_ID = 'cli_test_fc_app';
const APP_SECRET = 'test_fc_app_secret';
const INSTABOX_API_KEY = 'ibk_test_fc_wake_key';
const INSTABOX_MACHINE_ID = 'mach_fc_control_01';
const FC_DOMAIN = 'edge-test.cn-hongkong.fcapp.run';

interface AsyncInvocation {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly bodyBytes: Uint8Array;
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

/** FC normalizes HTTP header keys by uppercasing the first letter of each segment. */
function fcNormalizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const normalized = key
      .split('-')
      .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
      .join('-');
    out[normalized] = value;
  }
  return out;
}

function makeFcEvent(options: {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  domainName?: string;
}): Record<string, unknown> {
  const method = options.method ?? 'POST';
  const domainName = options.domainName ?? FC_DOMAIN;
  return {
    version: 'v1',
    rawPath: options.path,
    headers: fcNormalizeHeaders(options.headers ?? {}),
    queryParameters: {},
    body: options.body ?? '',
    isBase64Encoded: false,
    requestContext: {
      accountId: 'acct_test',
      domainName,
      domainPrefix: domainName.split('.')[0],
      http: {
        method,
        path: options.path,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'vitest-fc',
      },
      requestId: 'req_sync_test',
      time: '2026-12-21T08:00:00Z',
      timeEpoch: 0,
    },
  };
}

/** Build the HTTP-trigger event FC delivers for an async self-invocation. */
function asyncInvocationToFcEvent(inv: AsyncInvocation): Record<string, unknown> {
  const url = new URL(inv.url);
  const headers: Record<string, string> = {};
  inv.headers.forEach((value, key) => {
    const normalized = key
      .split('-')
      .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
      .join('-');
    headers[normalized] = value;
  });
  return {
    version: 'v1',
    rawPath: url.pathname,
    headers,
    queryParameters: {},
    body: inv.bodyText,
    isBase64Encoded: false,
    requestContext: {
      accountId: 'acct_test',
      domainName: url.hostname,
      domainPrefix: url.hostname.split('.')[0],
      http: {
        method: inv.method,
        path: url.pathname,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'fc-async-invoke',
      },
      requestId: 'req_async_test',
      time: '2026-12-21T08:00:00Z',
      timeEpoch: 0,
    },
  };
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
        chat_id: 'oc_p2p_fc',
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
      context: { open_message_id: 'om_card_fc_1', open_chat_id: 'oc_p2p_fc' },
      action: {
        value: {
          approvalId: options.approvalId ?? 'appr_fc_1',
          decision: options.decision ?? 'approved',
        },
      },
    },
  };
}

function createRoutingFetch(): {
  readonly fetchImpl: typeof fetch;
  readonly asyncInvocations: AsyncInvocation[];
  readonly feishuTokenCalls: Array<{ url: string; bodyText: string }>;
  readonly feishuReactionCalls: Array<{ url: string; headers: Headers; bodyText: string }>;
  readonly instaboxWakeCalls: Array<{ url: string; headers: Headers }>;
} {
  const asyncInvocations: AsyncInvocation[] = [];
  const feishuTokenCalls: Array<{ url: string; bodyText: string }> = [];
  const feishuReactionCalls: Array<{ url: string; headers: Headers; bodyText: string }> = [];
  const instaboxWakeCalls: Array<{ url: string; headers: Headers }> = [];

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

    if (parsed.hostname.endsWith('.fcapp.run')) {
      if ((headers.get('x-fc-invocation-type') ?? '').toLowerCase() !== 'async') {
        throw new Error(`unexpected synchronous self-call to ${url}`);
      }
      let bodyBytes: Uint8Array;
      if (init?.body instanceof Uint8Array) {
        bodyBytes = new Uint8Array(init.body);
      } else if (typeof init?.body === 'string') {
        bodyBytes = new TextEncoder().encode(init.body);
      } else {
        bodyBytes = new Uint8Array(0);
      }
      asyncInvocations.push({
        url,
        method,
        headers,
        bodyBytes,
        bodyText: Buffer.from(bodyBytes).toString('utf8'),
      });
      return new Response(null, { status: 202 });
    }

    if (parsed.hostname === 'open.feishu.cn' || parsed.hostname === 'open.larksuite.com') {
      const bodyText =
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof Uint8Array
            ? Buffer.from(init.body).toString('utf8')
            : '';
      if (parsed.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
        feishuTokenCalls.push({ url, bodyText });
        return new Response(
          JSON.stringify({ code: 0, tenant_access_token: 't-fc-mock-token', expire: 7200 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reactions$/.test(parsed.pathname)) {
        feishuReactionCalls.push({ url, headers, bodyText });
        return new Response(JSON.stringify({ code: 0, data: { reaction_id: 'rx_fc_1' } }), {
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
      instaboxWakeCalls.push({ url, headers });
      return new Response(JSON.stringify({ ok: true, state: 'waking' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return globalThis.fetch(input, init);
  };

  return { fetchImpl, asyncInvocations, feishuTokenCalls, feishuReactionCalls, instaboxWakeCalls };
}

async function startUpstreamServer(options: {
  encryptKey?: string;
  clock?: ReturnType<typeof createFixedClock>;
  failEventsFirstN?: number;
  failCardsStatus?: number;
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
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Feishu Aliyun FC 3.0 edge gatekeeper (sync ingress + async self-invocation)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close().catch(() => undefined);
    }
  });

  function baseEnv(upstreamOrigin: string, overrides: Partial<FeishuFcEnv> = {}): FeishuFcEnv {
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

  it('1. serves /health, 404 and 405 through the FC HTTP event shape', async () => {
    const handler = createFeishuFcHandler({ log: () => {}, env: baseEnv('http://127.0.0.1:9') });

    const health = await handler(makeFcEvent({ method: 'GET', path: '/health' }));
    expect(health.statusCode).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true, service: 'neeko-feishu-edge' });

    const healthPost = await handler(makeFcEvent({ method: 'POST', path: '/health' }));
    expect(healthPost.statusCode).toBe(405);

    const notFound = await handler(makeFcEvent({ method: 'POST', path: '/api/unknown' }));
    expect(notFound.statusCode).toBe(404);

    const eventsGet = await handler(makeFcEvent({ method: 'GET', path: '/api/feishu/events' }));
    expect(eventsGet.statusCode).toBe(405);

    // FC Node.js 20 runtime passes the HTTP event as a Buffer.
    const bufferEvent = await handler(Buffer.from(JSON.stringify(makeFcEvent({ method: 'GET', path: '/health' }))));
    expect(bufferEvent.statusCode).toBe(200);
    expect(JSON.parse(bufferEvent.body)).toEqual({ ok: true, service: 'neeko-feishu-edge' });

    const invalidEvent = await handler({ nope: true });
    expect(invalidEvent.statusCode).toBe(400);
  });

  it('2. answers plaintext and encrypted url_verification without touching upstream', async () => {
    const routing = createRoutingFetch();
    const env = baseEnv('http://127.0.0.1:9', { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });
    const handler = createFeishuFcHandler({ fetchImpl: routing.fetchImpl, log: () => {}, env });

    const plain = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'url_verification',
          token: VERIFICATION_TOKEN,
          challenge: 'plain-fc-challenge',
        }),
      }),
    );
    expect(plain.statusCode).toBe(200);
    expect(JSON.parse(plain.body)).toEqual({ challenge: 'plain-fc-challenge' });

    const encrypted = await handler(
      makeFcEvent({
        path: '/api/feishu/cards',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          encrypt: encryptFeishuPayload(
            { type: 'url_verification', token: VERIFICATION_TOKEN, challenge: 'enc-fc-challenge' },
            ENCRYPT_KEY,
          ),
        }),
      }),
    );
    expect(encrypted.statusCode).toBe(200);
    expect(JSON.parse(encrypted.body)).toEqual({ challenge: 'enc-fc-challenge' });

    expect(routing.asyncInvocations).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
  });

  it('3. rejects wrong token and bad signatures with 401 and no side effects', async () => {
    const clock = createFixedClock('2026-12-21T08:00:00.000Z');
    const routing = createRoutingFetch();
    const env = baseEnv('http://127.0.0.1:9', { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });
    const handler = createFeishuFcHandler({
      fetchImpl: routing.fetchImpl,
      nowMs: () => clock.nowMs(),
      log: () => {},
      env,
    });

    const wrongToken = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeTextEventPayload({ eventId: 'evt_fc_bad_token', token: 'wrong' })),
      }),
    );
    expect(wrongToken.statusCode).toBe(401);

    const rawBody = JSON.stringify({
      encrypt: encryptFeishuPayload(makeTextEventPayload({ eventId: 'evt_fc_bad_sig' }), ENCRYPT_KEY),
    });
    const ts = String(Math.floor(clock.nowMs() / 1000));
    const badSig = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': ts,
          'x-lark-request-nonce': 'fc-nonce',
          'x-lark-signature': '0'.repeat(64),
        },
        body: rawBody,
      }),
    );
    expect(badSig.statusCode).toBe(401);

    expect(routing.asyncInvocations).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
  });

  it('4. encrypted im.message.receive_v1: sync ingress adds OnIt and hands off to async forward that survives 503s and delivers exact bytes', async () => {
    const clock = createFixedClock('2026-12-21T08:10:00.000Z');
    const upstream = await startUpstreamServer({
      encryptKey: ENCRYPT_KEY,
      clock,
      failEventsFirstN: 2,
    });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const sleepCalls: number[] = [];
    const env = baseEnv(upstream.baseUrl, { FEISHU_ENCRYPT_KEY: ENCRYPT_KEY });
    const handler = createFeishuFcHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        clock.advanceMs(ms);
      },
      nowMs: () => clock.nowMs(),
      log: () => {},
      env,
    });

    const plainEvent = makeTextEventPayload({
      eventId: 'evt_fc_cold_start',
      messageId: 'om_fc_cold_start_1',
      text: '醒醒，香港门房报到',
    });
    const rawBody = JSON.stringify({
      encrypt: encryptFeishuPayload(plainEvent, ENCRYPT_KEY),
    });
    const timestamp = String(Math.floor(clock.nowMs() / 1000));
    const nonce = 'fc-cold-start-nonce';
    const signature = signFeishuPayload('sha256', rawBody, timestamp, nonce, ENCRYPT_KEY);

    const ingress = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': signature,
        },
        body: rawBody,
      }),
    );

    // Sync ingress responds 200 immediately, with the OnIt reaction already sent.
    expect(ingress.statusCode).toBe(200);
    expect(JSON.parse(ingress.body)).toEqual({ ok: true });
    expect(routing.feishuTokenCalls).toHaveLength(1);
    expect(JSON.parse(routing.feishuTokenCalls[0]!.bodyText)).toEqual({
      app_id: APP_ID,
      app_secret: APP_SECRET,
    });
    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(routing.feishuReactionCalls[0]!.url).toBe(
      'https://open.feishu.cn/open-apis/im/v1/messages/om_fc_cold_start_1/reactions',
    );
    expect(JSON.parse(routing.feishuReactionCalls[0]!.bodyText)).toEqual({
      reaction_type: { emoji_type: 'OnIt' },
    });
    // No upstream attempt happens inside the synchronous invocation.
    expect(upstream.eventRequests).toHaveLength(0);

    // Exactly one async self-invocation carrying the raw bytes and Feishu headers.
    expect(routing.asyncInvocations).toHaveLength(1);
    const inv = routing.asyncInvocations[0]!;
    expect(inv.url).toBe(`https://${FC_DOMAIN}/api/feishu/events`);
    expect(inv.headers.get('x-fc-invocation-type')).toBe('Async');
    expect(inv.headers.get('x-neeko-fc-task')).toBe('forward');
    expect(inv.headers.get('x-lark-signature')).toBe(signature);
    expect(inv.headers.get('x-lark-request-timestamp')).toBe(timestamp);
    expect(inv.headers.get('x-lark-request-nonce')).toBe(nonce);
    expect(inv.bodyText).toBe(rawBody);

    // Deliver the async invocation event to the same handler (full CPU budget).
    const asyncResult = await handler(asyncInvocationToFcEvent(inv));
    expect(asyncResult.statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(upstream.eventRequests).toEqual([1, 2, 3]);
    expect(sleepCalls).toEqual([1_000, 1_500]);
    expect(routing.instaboxWakeCalls).toHaveLength(1);
    expect(routing.instaboxWakeCalls[0]!.url).toBe(
      `https://api.instabox.sh/v1/machines/${INSTABOX_MACHINE_ID}/wake`,
    );
    expect(routing.instaboxWakeCalls[0]!.headers.get('authorization')).toBe(
      `Bearer ${INSTABOX_API_KEY}`,
    );
    expect(upstream.receivedMessages).toHaveLength(1);
    expect(upstream.receivedMessages[0]).toMatchObject({
      messageId: 'om_fc_cold_start_1',
      senderOpenId: OWNER_OPEN_ID,
      chatType: 'p2p',
      text: '醒醒，香港门房报到',
    });
    // Reaction must not be re-sent by the async task.
    expect(routing.feishuReactionCalls).toHaveLength(1);
  });

  it('5. plaintext events end-to-end: ingress + async forward delivers to the real receiver', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({ fetchImpl: routing.fetchImpl, sleep: async () => {}, log: () => {}, env });

    const rawBody = JSON.stringify(
      makeTextEventPayload({ eventId: 'evt_fc_plain_ok', messageId: 'om_fc_plain_1', text: '明文模式测试消息' }),
    );
    const ingress = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: { 'content-type': 'application/json' },
        body: rawBody,
      }),
    );
    expect(ingress.statusCode).toBe(200);
    expect(JSON.parse(ingress.body)).toEqual({ ok: true });
    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(routing.asyncInvocations).toHaveLength(1);

    await handler(asyncInvocationToFcEvent(routing.asyncInvocations[0]!));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(upstream.eventRequests).toEqual([1]);
    expect(upstream.receivedMessages).toHaveLength(1);
    expect(upstream.receivedMessages[0]).toMatchObject({
      messageId: 'om_fc_plain_1',
      senderOpenId: OWNER_OPEN_ID,
      text: '明文模式测试消息',
    });
  });

  it('6. skips OnIt for group chats or non-owner senders but still forwards', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({ fetchImpl: routing.fetchImpl, sleep: async () => {}, log: () => {}, env });

    const groupRes = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          makeTextEventPayload({ eventId: 'evt_fc_group', chatType: 'group', text: '群聊消息' }),
        ),
      }),
    );
    expect(groupRes.statusCode).toBe(200);
    expect(routing.feishuReactionCalls).toHaveLength(0);

    const strangerRes = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          makeTextEventPayload({
            eventId: 'evt_fc_stranger',
            senderOpenId: 'ou_stranger_999',
            text: '陌生人私聊',
          }),
        ),
      }),
    );
    expect(strangerRes.statusCode).toBe(200);
    expect(routing.feishuReactionCalls).toHaveLength(0);
    expect(routing.asyncInvocations).toHaveLength(2);

    for (const inv of routing.asyncInvocations) {
      await handler(asyncInvocationToFcEvent(inv));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(upstream.eventRequests).toHaveLength(2);
    expect(upstream.receivedMessages).toHaveLength(2);
  });

  it('7. dedupes repeated event_id at the ingress without duplicate reactions or async tasks', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({ fetchImpl: routing.fetchImpl, sleep: async () => {}, log: () => {}, env });

    const body = JSON.stringify(
      makeTextEventPayload({ eventId: 'evt_fc_dup', messageId: 'om_fc_dup_1', text: '重复事件' }),
    );
    const first = await handler(
      makeFcEvent({ path: '/api/feishu/events', headers: { 'content-type': 'application/json' }, body }),
    );
    expect(JSON.parse(first.body)).toEqual({ ok: true });
    const second = await handler(
      makeFcEvent({ path: '/api/feishu/events', headers: { 'content-type': 'application/json' }, body }),
    );
    expect(JSON.parse(second.body)).toEqual({ ok: true, duplicate: true });
    expect(routing.feishuReactionCalls).toHaveLength(1);
    expect(routing.asyncInvocations).toHaveLength(1);
  });

  it('8. awake card callback is passed through synchronously with the upstream response', async () => {
    const clock = createFixedClock('2026-12-21T08:20:00.000Z');
    const upstream = await startUpstreamServer({
      clock,
      cardResponse: { toast: { type: 'success', content: '已提交批准指令' } },
    });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({
      fetchImpl: routing.fetchImpl,
      nowMs: () => clock.nowMs(),
      log: () => {},
      env,
    });

    const cardBody = JSON.stringify(makeCardEventPayload({ eventId: 'evt_fc_card_awake' }));
    const ts = String(Math.floor(clock.nowMs() / 1000));
    const nonce = 'fc-card-awake-nonce';
    const sig = signFeishuPayload('sha1', cardBody, ts, nonce, VERIFICATION_TOKEN);
    const res = await handler(
      makeFcEvent({
        path: '/api/feishu/cards',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': ts,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': sig,
        },
        body: cardBody,
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ toast: { type: 'success', content: '已提交批准指令' } });
    expect(upstream.cardRequests).toHaveLength(1);
    expect(upstream.receivedCardActions).toHaveLength(1);
    expect(routing.asyncInvocations).toHaveLength(0);
  });

  it('9. sleeping card callback returns the wake toast and schedules async /api/health polling', async () => {
    const clock = createFixedClock('2026-12-21T08:30:00.000Z');
    const upstream = await startUpstreamServer({
      clock,
      failCardsStatus: 503,
      failHealthFirstN: 2,
    });
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const sleepCalls: number[] = [];
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({
      fetchImpl: routing.fetchImpl,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        clock.advanceMs(ms);
      },
      nowMs: () => clock.nowMs(),
      log: () => {},
      env,
    });

    const cardBody = JSON.stringify(makeCardEventPayload({ eventId: 'evt_fc_card_sleep' }));
    const ts = String(Math.floor(clock.nowMs() / 1000));
    const nonce = 'fc-card-sleep-nonce';
    const sig = signFeishuPayload('sha1', cardBody, ts, nonce, VERIFICATION_TOKEN);
    const res = await handler(
      makeFcEvent({
        path: '/api/feishu/cards',
        headers: {
          'content-type': 'application/json',
          'x-lark-request-timestamp': ts,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': sig,
        },
        body: cardBody,
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      toast: { type: 'info', content: '正在唤醒 Neeko 大脑，请 5 秒后再点一次' },
    });
    expect(upstream.cardRequests).toHaveLength(1);
    expect(routing.asyncInvocations).toHaveLength(1);
    const inv = routing.asyncInvocations[0]!;
    expect(inv.headers.get('x-neeko-fc-task')).toBe('wake-upstream');
    expect(inv.headers.get('x-fc-invocation-type')).toBe('Async');

    await handler(asyncInvocationToFcEvent(inv));
    expect(upstream.healthRequests).toEqual([1, 2, 3]);
    expect(sleepCalls).toEqual([1_000, 1_500]);
  });

  it('10. async background tasks without valid internal auth are ignored', async () => {
    const upstream = await startUpstreamServer();
    closers.push(() => upstream.close());
    const routing = createRoutingFetch();
    const env = baseEnv(upstream.baseUrl);
    const handler = createFeishuFcHandler({ fetchImpl: routing.fetchImpl, sleep: async () => {}, log: () => {}, env });

    const forged = await handler(
      makeFcEvent({
        path: '/api/feishu/events',
        headers: {
          'content-type': 'application/json',
          'x-neeko-fc-task': 'forward',
          'x-neeko-fc-task-auth': 'forged-auth',
        },
        body: JSON.stringify(makeTextEventPayload({ eventId: 'evt_fc_forged' })),
      }),
    );
    expect(forged.statusCode).toBe(200);
    expect(upstream.eventRequests).toHaveLength(0);
    expect(routing.feishuReactionCalls).toHaveLength(0);
  });
});