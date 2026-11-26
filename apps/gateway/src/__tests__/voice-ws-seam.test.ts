import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  encodeVoiceAudioUpFrame,
  PROTOCOL_VERSION,
  VOICE_CLOSE_CODE_REPLACED,
} from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import {
  createProxyAwareWebSocket,
  redactAuthHeaders,
  sanitizeDiagnosticError,
} from '../voice/ws-proxy.js';
import type { VoiceWsSessionFactory } from '../voice/voice-ws-server.js';

const OWNER_TOKEN = 'owner-secret-token-at-least-24-chars';

function createStubTransport(): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('not needed');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_1', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ ok: true }),
  };
}

async function loginForCookie(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: OWNER_TOKEN }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie');
  expect(setCookie).toBeTruthy();
  return setCookie!.split(';')[0]!;
}

describe('Task 2 — Gateway /ws/voice seam, 4009 mutex takeover & ws-proxy redaction', () => {
  const servers: GatewayServer[] = [];
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets) {
      try {
        s.terminate();
      } catch {
        // ignore
      }
    }
    sockets.length = 0;
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.stop();
    }
  });

  it('redacts sensitive headers and bearer secrets from diagnostic errors', () => {
    const redacted = redactAuthHeaders({
      Authorization: 'Bearer sk-super-secret-value',
      'x-api-key': 'ibsec_secret_123',
      'Content-Type': 'application/json',
    });
    expect(redacted).toEqual({
      Authorization: '[REDACTED]',
      'x-api-key': '[REDACTED]',
      'Content-Type': 'application/json',
    });

    const sanitized = sanitizeDiagnosticError(
      new Error('Handshake failed Authorization: Bearer sk-abc123456 x-api-key=secret_xyz'),
    );
    expect(sanitized).not.toContain('sk-abc123456');
    expect(sanitized).not.toContain('secret_xyz');
    expect(sanitized).toContain('[REDACTED]');
  });

  it('passes EnvHttpProxyAgent dispatcher to undici WebSocket when HTTPS_PROXY is set', () => {
    const ctorSpy = vi.fn().mockImplementation((url: string, init: unknown) => ({ url, init }));
    createProxyAwareWebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
      headers: { Authorization: 'Bearer ibsec_123' },
      env: { HTTPS_PROXY: 'http://127.0.0.1:8888' },
      WebSocketImpl: ctorSpy as unknown as typeof import('undici').WebSocket,
    });
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    const [, initArg] = ctorSpy.mock.calls[0] as [string, { dispatcher?: unknown; headers?: unknown }];
    expect(initArg.dispatcher).toBeDefined();
    expect(initArg.headers).toEqual({ Authorization: 'Bearer ibsec_123' });

    const directSpy = vi.fn().mockImplementation((url: string, init: unknown) => ({ url, init }));
    createProxyAwareWebSocket('wss://dashscope.aliyuncs.com/api-ws/v1/inference', {
      env: {},
      WebSocketImpl: directSpy as unknown as typeof import('undici').WebSocket,
    });
    const [, directInit] = directSpy.mock.calls[0] as [string, { dispatcher?: unknown }];
    expect(directInit.dispatcher).toBeUndefined();
  });

  it('rejects unauthenticated (401) and cross-origin (403) /ws/voice upgrades', async () => {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: OWNER_TOKEN,
      publicOrigin: 'https://neeko.example.com',
    });
    const server = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-test-token',
      port: 0,
      ownerAuth,
    });
    servers.push(server);
    const started = await server.start();

    // 1) No cookie -> 401
    const unauthStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${started.wsUrl}/ws/voice`);
      sockets.push(ws);
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => reject(new Error('Should not open without cookie')));
      ws.once('error', () => {
        // expected after unexpected-response
      });
    });
    expect(unauthStatus).toBe(401);

    // 2) Valid cookie + mismatched Origin -> 403
    const cookie = await loginForCookie(started.url);
    const badOriginStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${started.wsUrl}/ws/voice`, {
        headers: {
          Cookie: cookie,
          Origin: 'https://evil.attacker.example',
        },
      });
      sockets.push(ws);
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => reject(new Error('Should not open from cross-origin')));
      ws.once('error', () => {
        // expected
      });
    });
    expect(badOriginStatus).toBe(403);
  });

  it('grants lock immediately to new connection, closes prior with 4009 without blocking on slow cleanup, and forwards binary/ping frames', async () => {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: OWNER_TOKEN,
      publicOrigin: 'https://neeko.example.com',
    });

    let resolveSlowCleanup!: () => void;
    const slowCleanupPromise = new Promise<void>((resolve) => {
      resolveSlowCleanup = resolve;
    });
    const events: string[] = [];
    const receivedFrames: Array<{ sessionId: string; turnId: number; bytes: number }> = [];

    const voiceHandler: VoiceWsSessionFactory = {
      onConnect(ctx) {
        events.push(`connect:${ctx.sessionId}:replaced=${ctx.replacedPrior}`);
        return {
          onClientMessage(msg) {
            events.push(`msg:${ctx.sessionId}:${msg.type}`);
          },
          onBinaryFrame(frame) {
            if (frame.frameType === 0x01) {
              receivedFrames.push({
                sessionId: ctx.sessionId,
                turnId: frame.turnId,
                bytes: frame.pcmBytes.byteLength,
              });
            }
          },
          async onClose(reason) {
            events.push(`close_start:${ctx.sessionId}:${reason}`);
            if (reason === 'replaced') {
              await slowCleanupPromise;
            }
            events.push(`close_done:${ctx.sessionId}:${reason}`);
          },
        };
      },
    };

    const server = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-test-token',
      port: 0,
      ownerAuth,
      voiceHandler,
    });
    servers.push(server);
    const started = await server.start();
    const cookie = await loginForCookie(started.url);

    // Connect socket 1
    const ws1 = new WebSocket(`${started.wsUrl}/ws/voice`, {
      headers: { Cookie: cookie, Origin: 'https://neeko.example.com' },
    });
    sockets.push(ws1);
    await new Promise<void>((resolve, reject) => {
      ws1.once('open', () => resolve());
      ws1.once('error', reject);
    });

    const ws1Closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws1.once('close', (code, reasonBuf) => {
        resolve({ code, reason: reasonBuf.toString('utf8') });
      });
    });

    // Connect socket 2 while ws1's cleanup will stay pending (slowCleanupPromise)
    const ws2 = new WebSocket(`${started.wsUrl}/ws/voice`, {
      headers: { Cookie: cookie, Origin: 'https://neeko.example.com' },
    });
    sockets.push(ws2);
    await new Promise<void>((resolve, reject) => {
      ws2.once('open', () => resolve());
      ws2.once('error', reject);
    });

    // ws1 MUST receive 4009 immediately, and ws2 MUST be active immediately without awaiting slowCleanupPromise
    const closedInfo = await ws1Closed;
    expect(closedInfo.code).toBe(VOICE_CLOSE_CODE_REPLACED);

    const pongReceived = new Promise<number>((resolve) => {
      ws2.on('message', (data, isBinary) => {
        if (!isBinary) {
          const parsed = JSON.parse(data.toString()) as { type: string; clientTimeMs?: number };
          if (parsed.type === 'voice.pong') {
            resolve(parsed.clientTimeMs ?? -1);
          }
        }
      });
    });

    ws2.send(JSON.stringify({ type: 'voice.ping', clientTimeMs: 12345 }));
    expect(await pongReceived).toBe(12345);

    ws2.send(
      JSON.stringify({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
      }),
    );
    ws2.send(encodeVoiceAudioUpFrame(1, new Uint8Array([1, 2, 3, 4])));

    // Allow microtasks/socket flush while slowCleanupPromise is STILL unresolved
    await new Promise((r) => setTimeout(r, 40));
    expect(receivedFrames).toHaveLength(1);
    expect(receivedFrames[0]?.turnId).toBe(1);
    expect(receivedFrames[0]?.bytes).toBe(4);
    expect(events.some((e) => e.startsWith('close_done:'))).toBe(false);

    // Finish background cleanup cleanly
    resolveSlowCleanup();
    await new Promise((r) => setTimeout(r, 30));
    expect(events.some((e) => e.endsWith(':replaced') && e.startsWith('close_done:'))).toBe(true);
  });
});
