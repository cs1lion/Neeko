import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { InboxEvent } from '@neeko/protocol';
import { HttpBrainTransport } from '../brain-transport.js';
import { FeishuChannelAdapter, type FeishuTransport } from '../channels/feishu-adapter.js';
import { handleSlashCommand } from '../channels/slash-commands.js';

const INTERNAL_TOKEN = 't02-gateway-internal-token-0123456789';
const OWNER_TOKEN = 't02-gateway-owner-token-0123456789-abcd';

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

class MinimalFeishuTransport implements FeishuTransport {
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public async sendText(openId: string, text: string): Promise<{ readonly messageId: string }> {
    this.sentTexts.push({ openId, text });
    return { messageId: `om_t02_${this.sentTexts.length}` };
  }
  public async sendInteractiveCard(): Promise<{ readonly messageId: string }> {
    return { messageId: 'om_t02_card' };
  }
  public async patchInteractiveCard(): Promise<void> {}
  public async start(): Promise<void> {}
  public async stop(): Promise<void> {}
}

describe('T2 · Gateway owner credential scoping on HttpBrainTransport', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  async function startFakeBrain(): Promise<{ baseUrl: string; requests: CapturedRequest[] }> {
    const requests: CapturedRequest[] = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        requests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        const url = req.url ?? '';
        if (url === '/internal/health') {
          res.end(JSON.stringify({ ok: true }));
        } else if (url === '/internal/models') {
          res.end(
            JSON.stringify({
              poolEnabled: true,
              selectedModel: null,
              activeModel: null,
              fallbackActive: false,
              models: [],
            }),
          );
        } else if (url === '/internal/mind/fast-recall') {
          res.end(JSON.stringify({ hit: false, note: '', latencyMs: 0, guidance: null }));
        } else if (url === '/internal/inbox') {
          res.end(JSON.stringify({ inserted: true }));
        } else if (url.endsWith('/cancel')) {
          res.end(JSON.stringify({ cancelledPending: false, abortedInFlight: false }));
        } else if (url === '/internal/simulate') {
          res.end(JSON.stringify({ eventId: 'evt_sim_t02', inserted: true }));
        } else {
          res.end(JSON.stringify({ triggered: true }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    cleanups.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return { baseUrl: `http://127.0.0.1:${port}`, requests };
  }

  function findRequest(requests: CapturedRequest[], method: string, url: string): CapturedRequest {
    const found = requests.find((r) => r.method === method && r.url === url);
    expect(found, `${method} ${url} captured`).toBeDefined();
    return found!;
  }

  it('attaches owner credential only to explicit control-plane mutation methods, never to inbox/cancel/fastRecall/GET', async () => {
    const { baseUrl, requests } = await startFakeBrain();
    const transport = new HttpBrainTransport({
      brainBaseUrl: baseUrl,
      internalToken: INTERNAL_TOKEN,
      ownerToken: OWNER_TOKEN,
    });

    await transport.healthCheck();
    await transport.getModels();
    await transport.fastRecall({
      userText: 'hello',
      channelId: 'voice',
      sessionId: 'sess_t02',
    } as never);
    const inboxEvent: InboxEvent = {
      id: 'evt_t02_1',
      source: 'user_im',
      idempotencyKey: 't02:inbox:1',
      timestamp: '2026-12-24T10:00:00.000Z',
      trustLevel: 'trusted',
      payload: { channel: 'feishu', text: 'hello' },
    };
    await transport.enqueueEvent(inboxEvent);
    await transport.cancelEvent('evt_t02_1');
    await transport.setPreferredModel('test-model');
    await transport.simulate({ scenario: 'nightly_dreaming' });
    await transport.debugEmotion({ action: 'reset' });
    await transport.debugDreaming();

    const nonOwnerRequests: Array<[string, string]> = [
      ['GET', '/internal/health'],
      ['GET', '/internal/models'],
      ['POST', '/internal/mind/fast-recall'],
      ['POST', '/internal/inbox'],
      ['POST', '/internal/inbox/evt_t02_1/cancel'],
    ];
    for (const [method, url] of nonOwnerRequests) {
      const captured = findRequest(requests, method, url);
      expect(captured.headers['x-neeko-owner-token'], `${method} ${url} must not carry owner`).toBeUndefined();
    }

    const ownerRequests: Array<[string, string]> = [
      ['POST', '/internal/models'],
      ['POST', '/internal/simulate'],
      ['POST', '/internal/debug/emotion'],
      ['POST', '/internal/debug/dreaming'],
    ];
    for (const [method, url] of ownerRequests) {
      const captured = findRequest(requests, method, url);
      expect(captured.headers['x-neeko-owner-token'], `${method} ${url} carries owner`).toBe(OWNER_TOKEN);
    }
    // Internal token remains present on all Brain calls.
    for (const captured of requests) {
      expect(captured.headers['x-neeko-internal-token']).toBe(INTERNAL_TOKEN);
    }
  });

  it('keeps IM webhook text on owner-credential-free /internal/inbox while owner /dream slash command carries owner credential', async () => {
    const { baseUrl, requests } = await startFakeBrain();
    const transport = new HttpBrainTransport({
      brainBaseUrl: baseUrl,
      internalToken: INTERNAL_TOKEN,
      ownerToken: OWNER_TOKEN,
    });
    const feishu = new MinimalFeishuTransport();
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner_t02',
      transport: feishu,
      brainTransport: transport,
      publicOrigin: 'https://neeko.example.com',
    });

    // Owner ordinary IM text -> /internal/inbox without owner credential.
    await adapter.handleTextMessage({
      messageId: 'm_t02_owner_text',
      chatId: 'oc_t02',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_t02',
      text: 'hello',
    });
    // Non-owner /dream -> ignored, no Brain request.
    await adapter.handleTextMessage({
      messageId: 'm_t02_stranger_dream',
      chatId: 'oc_t02',
      chatType: 'p2p',
      senderOpenId: 'ou_stranger',
      text: '/dream',
    });
    // Owner /dream -> explicit control-plane call with owner credential.
    await adapter.handleTextMessage({
      messageId: 'm_t02_owner_dream',
      chatId: 'oc_t02',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_t02',
      text: '/dream',
    });

    const inboxCalls = requests.filter((r) => r.url === '/internal/inbox');
    expect(inboxCalls.length).toBeGreaterThanOrEqual(1);
    for (const captured of inboxCalls) {
      expect(captured.headers['x-neeko-owner-token']).toBeUndefined();
    }
    const dreamCalls = requests.filter((r) => r.url === '/internal/debug/dreaming');
    expect(dreamCalls).toHaveLength(1);
    expect(dreamCalls[0]?.headers['x-neeko-owner-token']).toBe(OWNER_TOKEN);

    // Direct slash command helper also routes /dream through debugDreaming only.
    const direct = await handleSlashCommand('/dream', { brainTransport: transport });
    expect(direct).toContain('Dreaming');
    const allDreamCalls = requests.filter((r) => r.url === '/internal/debug/dreaming');
    expect(allDreamCalls).toHaveLength(2);
    expect(allDreamCalls[1]?.headers['x-neeko-owner-token']).toBe(OWNER_TOKEN);
  });

  it('omits owner credential when Gateway has no ownerToken configured (development compatibility)', async () => {
    const { baseUrl, requests } = await startFakeBrain();
    const transport = new HttpBrainTransport({
      brainBaseUrl: baseUrl,
      internalToken: INTERNAL_TOKEN,
    });
    await transport.debugDreaming();
    const captured = findRequest(requests, 'POST', '/internal/debug/dreaming');
    expect(captured.headers['x-neeko-owner-token']).toBeUndefined();
  });
});