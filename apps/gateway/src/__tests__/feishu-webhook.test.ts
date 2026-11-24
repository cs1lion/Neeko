import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createFixedClock, type InboxEvent } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import {
  FeishuChannelAdapter,
  type FeishuTransport,
  type FeishuInboundTextMessage,
} from '../channels/feishu-adapter.js';
import { FeishuWebhookReceiver } from '../feishu-webhook.js';

const OWNER_OPEN_ID = 'ou_owner_123';
const VERIFICATION_TOKEN = 'feishu-verification-token';
const ENCRYPT_KEY = 'feishu-encrypt-key';

function createStubBrainTransport(events: InboxEvent[]): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    enqueueEvent: async (event) => {
      events.push(event);
      return { inserted: true };
    },
    simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ triggered: true }),
  };
}

class NoopFeishuTransport implements FeishuTransport {
  public startCalls = 0;
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public async sendText(openId: string, text: string): Promise<{ readonly messageId: string }> {
    this.sentTexts.push({ openId, text });
    return { messageId: 'om_sent' };
  }
  public async sendInteractiveCard(): Promise<{ readonly messageId: string }> {
    return { messageId: 'om_card' };
  }
  public async patchInteractiveCard(): Promise<void> {}
  public async start(): Promise<void> {
    this.startCalls += 1;
  }
  public async stop(): Promise<void> {}
}

function makePlainTextEvent(overrides: {
  eventId: string;
  messageId?: string;
  sender?: string;
  chatType?: string;
  text?: string;
}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: overrides.eventId,
      token: VERIFICATION_TOKEN,
      event_type: 'im.message.receive_v1',
    },
    event: {
      sender: {
        sender_id: { open_id: overrides.sender ?? OWNER_OPEN_ID },
      },
      message: {
        message_id: overrides.messageId ?? `om_${overrides.eventId}`,
        chat_id: 'oc_p2p',
        chat_type: overrides.chatType ?? 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: overrides.text ?? 'hello' }),
        create_time: '1763892000000',
      },
    },
  };
}

function makeCardEvent(overrides: {
  eventId: string;
  operator?: string;
  approvalId?: string;
  decision?: string;
  legacy?: boolean;
}): Record<string, unknown> {
  const value = {
    approvalId: overrides.approvalId ?? 'appr_1',
    decision: overrides.decision ?? 'approved',
  };
  if (overrides.legacy) {
    return {
      token: VERIFICATION_TOKEN,
      event_id: overrides.eventId,
      open_id: overrides.operator ?? OWNER_OPEN_ID,
      open_message_id: 'om_card_1',
      action_value: value,
    };
  }
  return {
    schema: '2.0',
    header: {
      event_id: overrides.eventId,
      token: VERIFICATION_TOKEN,
      event_type: 'card.action.trigger',
    },
    event: {
      operator: { open_id: overrides.operator ?? OWNER_OPEN_ID },
      context: { open_message_id: 'om_card_1', open_chat_id: 'oc_p2p' },
      action: { value },
    },
  };
}

async function startReceiverServer(receiver: FeishuWebhookReceiver): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/feishu/events') {
      void receiver.handleEventsRequest(req, res);
      return;
    }
    if (req.url === '/api/feishu/cards') {
      void receiver.handleCardsRequest(req, res);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const rawBody = JSON.stringify(body);
  const requestHeaders: Record<string, string> = {
    'content-type': 'application/json',
    ...headers,
  };
  // Card callbacks require a signature now; tests that focus on payload
  // parsing sign legacy 40-hex SHA-1 requests with the fixture token.
  if (
    url.endsWith('/api/feishu/cards') &&
    !requestHeaders['x-lark-signature'] &&
    !requestHeaders['X-Lark-Signature']
  ) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = 'test-card-nonce';
    requestHeaders['x-lark-request-timestamp'] = timestamp;
    requestHeaders['x-lark-request-nonce'] = nonce;
    requestHeaders['x-lark-signature'] = signFeishuPayload(
      'sha1',
      rawBody,
      timestamp,
      nonce,
      VERIFICATION_TOKEN,
    );
  }
  return fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: rawBody,
  });
}

async function postRawJson(
  url: string,
  rawBody: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody,
  });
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

describe('Single-box Feishu HTTP webhook receiver', () => {
  it('does not start the WebSocket transport in webhook mode', async () => {
    const transport = new NoopFeishuTransport();
    const logs: string[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: OWNER_OPEN_ID,
      transport,
      brainTransport: createStubBrainTransport([]),
      connectionMode: 'webhook',
      onLog: (line) => logs.push(line),
    });
    await adapter.start();
    expect(transport.startCalls).toBe(0);
    expect(logs.join('\n')).toContain('webhook mode ready');
  });

  it('reuses the adapter p2p + owner allowlist gate for webhook events', async () => {
    const events: InboxEvent[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: OWNER_OPEN_ID,
      transport: new NoopFeishuTransport(),
      brainTransport: createStubBrainTransport(events),
      connectionMode: 'webhook',
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: (msg) => adapter.handleTextMessage(msg),
      onCardAction: (action) => adapter.handleCardAction(action),
    });
    const server = await startReceiverServer(receiver);
    try {
      const group = await postJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({
          eventId: 'evt_group',
          chatType: 'group',
          sender: OWNER_OPEN_ID,
        }),
      );
      expect(group.status).toBe(200);
      expect(events).toHaveLength(0);

      const stranger = await postJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_stranger', sender: 'ou_stranger' }),
      );
      expect(stranger.status).toBe(200);
      expect(events).toHaveLength(0);

      const owner = await postJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_owner', sender: OWNER_OPEN_ID }),
      );
      expect(owner.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toMatchObject({ channel: 'feishu', openId: OWNER_OPEN_ID });
    } finally {
      await server.close();
    }
  });

  it('answers url_verification only after verification token check', async () => {
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async () => {},
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const good = await postJson(`${server.baseUrl}/api/feishu/events`, {
        type: 'url_verification',
        challenge: 'challenge-123',
        token: VERIFICATION_TOKEN,
      });
      expect(good.status).toBe(200);
      expect(await good.json()).toEqual({ challenge: 'challenge-123' });

      const bad = await postJson(`${server.baseUrl}/api/feishu/events`, {
        type: 'url_verification',
        challenge: 'challenge-123',
        token: 'wrong-token',
      });
      expect(bad.status).toBe(401);

      const cardsGood = await postJson(`${server.baseUrl}/api/feishu/cards`, {
        type: 'url_verification',
        challenge: 'cards-challenge',
        token: VERIFICATION_TOKEN,
      });
      expect(cardsGood.status).toBe(200);
      expect(await cardsGood.json()).toEqual({ challenge: 'cards-challenge' });
    } finally {
      await server.close();
    }
  });

  it('ACKs a valid plaintext event immediately, before the slow Brain dispatch resolves, and dedupes event_id', async () => {
    const seen: FeishuInboundTextMessage[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async (msg) => {
        seen.push(msg);
        await gate;
      },
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const body = makePlainTextEvent({ eventId: 'evt_plain_1' });
      const ack = await postJson(`${server.baseUrl}/api/feishu/events`, body);
      expect(ack.status).toBe(200);
      // The 200 arrived while the callback is still blocked on the gate.
      expect(seen).toHaveLength(1);

      const duplicate = await postJson(`${server.baseUrl}/api/feishu/events`, {
        ...body,
        event: {
          ...(body.event as Record<string, unknown>),
          message: {
            ...((body.event as Record<string, unknown>).message as Record<string, unknown>),
            message_id: 'om_same_event_new_message',
          },
        },
      });
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toEqual({ ok: true, duplicate: true });
      expect(seen).toHaveLength(1);

      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      await server.close();
    }
  });

  it('rejects wrong tokens, encrypted payloads without a key, stale/bad signatures and oversized bodies', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const wrongTokenBody = makePlainTextEvent({ eventId: 'evt_wrong_token' });
      (wrongTokenBody.header as Record<string, unknown>).token = 'nope';
      const wrongToken = await postJson(`${server.baseUrl}/api/feishu/events`, wrongTokenBody);
      expect(wrongToken.status).toBe(401);

      const encryptedWithoutKey = await postJson(`${server.baseUrl}/api/feishu/events`, {
        encrypt: 'not-a-real-payload',
      });
      expect(encryptedWithoutKey.status).toBe(401);

      const tooLarge = await postJson(`${server.baseUrl}/api/feishu/events`, {
        token: VERIFICATION_TOKEN,
        padding: 'x'.repeat(300 * 1024),
      });
      expect(tooLarge.status).toBe(413);

      const encryptedReceiver = new FeishuWebhookReceiver({
        verificationToken: VERIFICATION_TOKEN,
        encryptKey: ENCRYPT_KEY,
        clock,
        onTextMessage: async () => {},
        onCardAction: async () => {},
      });
      const encryptedServer = await startReceiverServer(encryptedReceiver);
      try {
        const plaintextChallenge = await postJson(
          `${encryptedServer.baseUrl}/api/feishu/events`,
          {
            type: 'url_verification',
            token: VERIFICATION_TOKEN,
            challenge: 'plaintext-challenge-with-key',
          },
        );
        expect(plaintextChallenge.status).toBe(200);
        expect(await plaintextChallenge.json()).toEqual({
          challenge: 'plaintext-challenge-with-key',
        });

        const encryptedChallengeIv = Buffer.from('fedcba9876543210', 'utf8');
        const challengeCipher = crypto.createCipheriv(
          'aes-256-cbc',
          crypto.createHash('sha256').update(ENCRYPT_KEY).digest(),
          encryptedChallengeIv,
        );
        const challengeCiphertext = Buffer.concat([
          challengeCipher.update(
            JSON.stringify({
              type: 'url_verification',
              token: VERIFICATION_TOKEN,
              challenge: 'encrypted-challenge',
            }),
            'utf8',
          ),
          challengeCipher.final(),
        ]);
        const encryptedChallenge = await postJson(
          `${encryptedServer.baseUrl}/api/feishu/events`,
          {
            encrypt: Buffer.concat([encryptedChallengeIv, challengeCiphertext]).toString(
              'base64',
            ),
          },
        );
        expect(encryptedChallenge.status).toBe(200);
        expect(await encryptedChallenge.json()).toEqual({
          challenge: 'encrypted-challenge',
        });

        const plain = makePlainTextEvent({ eventId: 'evt_encrypted_1' });
        const iv = Buffer.from('0123456789abcdef', 'utf8');
        const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
        const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
        const ciphertext = Buffer.concat([
          cipher.update(JSON.stringify(plain), 'utf8'),
          cipher.final(),
        ]);
        const encrypted = Buffer.concat([iv, ciphertext]).toString('base64');
        const body = JSON.stringify({ encrypt: encrypted });
        const timestamp = String(Math.floor(clock.nowMs() / 1000));
        const nonce = 'nonce-1';
        const signature = crypto
          .createHash('sha256')
          .update(`${timestamp}${nonce}${ENCRYPT_KEY}${body}`)
          .digest('hex');

        const ok = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': timestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': signature,
          },
          body,
        });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true });

        const badSignature = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': timestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': 'deadbeef',
          },
          body,
        });
        expect(badSignature.status).toBe(401);

        const staleTimestamp = String(Math.floor(clock.nowMs() / 1000) - 10 * 60);
        const staleSignature = crypto
          .createHash('sha256')
          .update(`${staleTimestamp}${nonce}${ENCRYPT_KEY}${body}`)
          .digest('hex');
        const stale = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': staleTimestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': staleSignature,
          },
          body,
        });
        expect(stale.status).toBe(401);
      } finally {
        await encryptedServer.close();
      }
    } finally {
      await server.close();
    }
  });

  it('accepts legacy 40-hex SHA-1 card signatures and rejects tampered rawBody or wrong token', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const logs: string[] = [];
    let accepted = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {
        accepted += 1;
        return { toast: { type: 'success', content: 'ok' } };
      },
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const timestamp = String(Math.floor(clock.nowMs() / 1000));
      const nonce = 'card-legacy-nonce';
      const body = makeCardEvent({ eventId: 'evt_card_sha1' });
      const rawBody = JSON.stringify(body);
      const signature = signFeishuPayload(
        'sha1',
        rawBody,
        timestamp,
        nonce,
        VERIFICATION_TOKEN,
      );
      const ok = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      });
      expect(ok.status).toBe(200);
      expect(accepted).toBe(1);

      const unsignedResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        rawBody,
      );
      expect(unsignedResponse.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain('missing X-Lark-Signature');

      const tampered = JSON.stringify(
        makeCardEvent({ eventId: 'evt_card_sha1', decision: 'rejected' }),
      );
      const tamperedResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        tampered,
        {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': signature,
        },
      );
      expect(tamperedResponse.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain(
        'invalid X-Lark-Signature (route=cards sigLen=40 isEncrypted=false hasTimestamp=true timestampKind=numeric hasNonce=true)',
      );
      expect(logs.join('\n')).not.toContain(VERIFICATION_TOKEN);
      expect(logs.join('\n')).not.toContain(signature);

      const wrongTokenBody = makeCardEvent({ eventId: 'evt_card_sha1_wrong_token' });
      (wrongTokenBody.header as Record<string, unknown>).token = 'wrong-token';
      const wrongTokenRaw = JSON.stringify(wrongTokenBody);
      const wrongTokenSignature = signFeishuPayload(
        'sha1',
        wrongTokenRaw,
        timestamp,
        nonce,
        VERIFICATION_TOKEN,
      );
      const wrongTokenResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        wrongTokenRaw,
        {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': wrongTokenSignature,
        },
      );
      expect(wrongTokenResponse.status).toBe(401);
      expect(accepted).toBe(1);

      const wrongSignatureBody = makeCardEvent({ eventId: 'evt_card_sha1_wrong_sig' });
      const wrongSignatureRaw = JSON.stringify(wrongSignatureBody);
      const wrongSignature = signFeishuPayload(
        'sha1',
        wrongSignatureRaw,
        timestamp,
        nonce,
        'wrong-verification-token',
      );
      const wrongSignatureResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        wrongSignatureRaw,
        {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': wrongSignature,
        },
      );
      expect(wrongSignatureResponse.status).toBe(401);
      expect(accepted).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('accepts encrypted v2 card callbacks with Go time.Time timestamp headers and rejects stale ones', async () => {
    const clock = createFixedClock('2026-11-24T07:18:55.000Z');
    const logs: string[] = [];
    let accepted = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      encryptKey: ENCRYPT_KEY,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {
        accepted += 1;
        return { toast: { type: 'success', content: 'ok' } };
      },
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const plain = makeCardEvent({ eventId: 'evt_card_go_time' });
      const iv = Buffer.from('0123456789abcdef', 'utf8');
      const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(plain), 'utf8'),
        cipher.final(),
      ]);
      const rawBody = JSON.stringify({
        encrypt: Buffer.concat([iv, ciphertext]).toString('base64'),
      });
      const timestamp =
        '2026-11-24 15:18:55.014278016 +0800 CST m=+941069.033264998';
      const nonce = 'go-time-nonce';
      const signature = signFeishuPayload(
        'sha256',
        rawBody,
        timestamp,
        nonce,
        ENCRYPT_KEY,
      );
      const ok = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      });
      expect(ok.status).toBe(200);
      expect(accepted).toBe(1);

      const staleTimestamp =
        '2026-11-24 14:18:55.014278016 +0800 CST m=+941069.033264998';
      const staleSignature = signFeishuPayload(
        'sha256',
        rawBody,
        staleTimestamp,
        nonce,
        ENCRYPT_KEY,
      );
      const stale = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': staleTimestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': staleSignature,
      });
      expect(stale.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain(
        'invalid X-Lark-Signature (route=cards sigLen=64 isEncrypted=true hasTimestamp=true timestampKind=go-time hasNonce=true)',
      );
      expect(logs.join('\n')).not.toContain(staleSignature);
    } finally {
      await server.close();
    }
  });

  it('expires the in-memory event_id dedupe entry after ten minutes', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const seen: string[] = [];
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async (msg) => {
        seen.push(msg.messageId);
      },
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const first = await postJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_ttl', messageId: 'om_ttl_1' }),
      );
      expect(first.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(seen).toEqual(['om_ttl_1']);

      clock.advanceMs(11 * 60_000);
      const second = await postJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_ttl', messageId: 'om_ttl_2' }),
      );
      expect(second.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(seen).toEqual(['om_ttl_1', 'om_ttl_2']);
    } finally {
      await server.close();
    }
  });

  it('accepts v2 and legacy card actions, rejects unauthorized operators, and dedupes card event ids', async () => {
    const events: InboxEvent[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: OWNER_OPEN_ID,
      transport: new NoopFeishuTransport(),
      brainTransport: createStubBrainTransport(events),
      connectionMode: 'webhook',
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: (msg) => adapter.handleTextMessage(msg),
      onCardAction: (action) => adapter.handleCardAction(action),
    });
    const server = await startReceiverServer(receiver);
    try {
      const authorized = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_v2' }),
      );
      expect(authorized.status).toBe(200);
      expect(await authorized.json()).toMatchObject({
        toast: { type: 'success' },
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.source).toBe('approval_decision');

      const duplicate = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_v2' }),
      );
      expect(duplicate.status).toBe(200);
      expect(events).toHaveLength(1);

      const unauthorized = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_unauthorized', operator: 'ou_stranger' }),
      );
      expect(unauthorized.status).toBe(200);
      expect(await unauthorized.json()).toMatchObject({
        toast: { type: 'error' },
      });
      expect(events).toHaveLength(1);

      const legacy = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_legacy', legacy: true }),
      );
      expect(legacy.status).toBe(200);
      expect(events).toHaveLength(2);

      const invalid = await postJson(`${server.baseUrl}/api/feishu/cards`, {
        token: VERIFICATION_TOKEN,
        event_id: 'evt_card_invalid',
        open_id: OWNER_OPEN_ID,
      });
      expect(invalid.status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it('rolls back card dedupe entry when dispatch returns an error toast so retry succeeds', async () => {
    let attempts = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async () => {},
      onCardAction: async () => {
        attempts += 1;
        if (attempts === 1) {
          return { toast: { type: 'error', content: '提交审批状态失败，请稍后重试' } };
        }
        return { toast: { type: 'success', content: '已提交批准指令' } };
      },
    });
    const server = await startReceiverServer(receiver);
    try {
      const first = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_retry_1' }),
      );
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ toast: { type: 'error' } });

      const retry = await postJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_retry_1' }),
      );
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ toast: { type: 'success' } });
      expect(attempts).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('allows unsigned encrypted url_verification on /api/feishu/cards while rejecting unsigned encrypted card actions', async () => {
    const encryptPayload = (plainObj: Record<string, unknown>): string => {
      const iv = Buffer.from('0123456789abcdef', 'utf8');
      const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(plainObj), 'utf8'),
        cipher.final(),
      ]);
      return Buffer.concat([iv, ciphertext]).toString('base64');
    };

    const logs: string[] = [];
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      encryptKey: ENCRYPT_KEY,
      onTextMessage: async () => {},
      onCardAction: async () => ({ toast: { type: 'success', content: 'ok' } }),
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const encryptedChallenge = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        JSON.stringify({
          encrypt: encryptPayload({
            type: 'url_verification',
            token: VERIFICATION_TOKEN,
            challenge: 'cards-encrypted-challenge',
          }),
        }),
      );
      expect(logs).toEqual([]);
      expect(encryptedChallenge.status).toBe(200);
      expect(await encryptedChallenge.json()).toEqual({
        challenge: 'cards-encrypted-challenge',
      });

      const unsignedCardAction = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        JSON.stringify({
          encrypt: encryptPayload(makeCardEvent({ eventId: 'evt_card_unsigned_enc' })),
        }),
      );
      expect(unsignedCardAction.status).toBe(401);
    } finally {
      await server.close();
    }
  });
});
