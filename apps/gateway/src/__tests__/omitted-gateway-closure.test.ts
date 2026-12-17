import type http from 'node:http';
import { createFixedClock, type EmailMessageDetail, type EmailProxySendRequest } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { EmailProxyService, EmailRateLimitError, type EmailTransport } from '../email-proxy.js';
import { OwnerAuthManager } from '../owner-auth.js';
import { AliyunParaformerAsrAdapter } from '../voice/asr-paraformer.js';
import { decodeMsgpack, FishAudioTtsStreamProvider } from '../voice/tts-fish.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';

interface MockWs {
  readyState: number;
  binaryType: string;
  closed: boolean;
  addEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  send: (data: unknown) => void;
  close: () => void;
}

function createControllableSocket() {
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const sent: unknown[] = [];
  const sock: MockWs = {
    readyState: 0,
    binaryType: 'arraybuffer',
    closed: false,
    addEventListener(type, cb) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    removeEventListener(type, cb) {
      const list = listeners.get(type) ?? [];
      const idx = list.indexOf(cb);
      if (idx >= 0) list.splice(idx, 1);
    },
    send(data) {
      sent.push(data);
    },
    close() {
      sock.closed = true;
      sock.readyState = 3;
    },
  };
  return {
    sock,
    sent,
    emit(type: string, ev: unknown = {}) {
      if (type === 'open') sock.readyState = 1;
      for (const cb of [...(listeners.get(type) ?? [])]) cb(ev);
    },
  };
}

describe('Omitted Gateway Closure Regressions (N-04, N-13, N-17)', () => {
  it('N-04: Fish decodeMsgpack decodes uint64 (0xcf) and int64 (0xd3) without throwing', () => {
    // 0xcf uint64 = 1734400000000 (epoch ms > uint32)
    const u64Buf = new Uint8Array(9);
    u64Buf[0] = 0xcf;
    new DataView(u64Buf.buffer).setBigUint64(1, 1734400000000n, false);
    expect(decodeMsgpack(u64Buf)).toBe(1734400000000);

    // 0xd3 int64 = -5000000000
    const i64Buf = new Uint8Array(9);
    i64Buf[0] = 0xd3;
    new DataView(i64Buf.buffer).setBigInt64(1, -5000000000n, false);
    expect(decodeMsgpack(i64Buf)).toBe(-5000000000);
  });

  it('N-04: Paraformer ASR enforces connect, task-started, and task-finished timeouts', async () => {
    // 1) Connect timeout
    const hangingConnect = createControllableSocket();
    const asrConnect = new AliyunParaformerAsrAdapter({
      apiKey: 'k',
      connectTimeoutMs: 60,
      createSocket: () =>
        hangingConnect.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >,
    });
    const s1 = await asrConnect.startUtterance(1);
    await expect(s1.finishUtterance()).rejects.toThrow(/connect timed out/i);
    expect(hangingConnect.sock.closed).toBe(true);

    // 2) task-started timeout
    const hangingStart = createControllableSocket();
    const asrStart = new AliyunParaformerAsrAdapter({
      apiKey: 'k',
      startTimeoutMs: 60,
      createSocket: () => {
        queueMicrotask(() => hangingStart.emit('open'));
        return hangingStart.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const s2 = await asrStart.startUtterance(2);
    await expect(s2.finishUtterance()).rejects.toThrow(/task-started timed out/i);

    // 3) task-finished timeout
    const hangingFinish = createControllableSocket();
    const asrFinish = new AliyunParaformerAsrAdapter({
      apiKey: 'k',
      finishTimeoutMs: 60,
      createSocket: () => {
        queueMicrotask(() => {
          hangingFinish.emit('open');
          setTimeout(() => {
            const runMsg = JSON.parse(String(hangingFinish.sent[0])) as {
              header: { task_id: string };
            };
            hangingFinish.emit('message', {
              data: JSON.stringify({
                header: { task_id: runMsg.header.task_id, event: 'task-started' },
              }),
            });
          }, 5);
        });
        return hangingFinish.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const s3 = await asrFinish.startUtterance(3);
    await expect(s3.finishUtterance()).rejects.toThrow(/task-finished timed out/i);
  });

  it('N-04: Fish TTS and MiniMax TTS enforce handshake and finish timeouts', async () => {
    // Fish handshake timeout
    const fishHang = createControllableSocket();
    const fish1 = new FishAudioTtsStreamProvider({
      apiKey: 'k',
      connectTimeoutMs: 60,
      createSocket: () =>
        fishHang.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >,
    });
    await expect(fish1.connect(1, { voiceId: 'v1' })).rejects.toThrow(/handshake timed out/i);

    // Fish finish timeout
    const fishFinishHang = createControllableSocket();
    const fish2 = new FishAudioTtsStreamProvider({
      apiKey: 'k',
      finishTimeoutMs: 60,
      createSocket: () => {
        queueMicrotask(() => fishFinishHang.emit('open'));
        return fishFinishHang.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const fishSess = await fish2.connect(2, { voiceId: 'v1' });
    await expect(fishSess.finishText()).rejects.toThrow(/finish timed out/i);

    // MiniMax handshake timeout
    const mmHang = createControllableSocket();
    const mm1 = new MiniMaxTtsStreamProvider({
      apiKey: 'k',
      connectTimeoutMs: 60,
      createSocket: () =>
        mmHang.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >,
    });
    await expect(mm1.connect(3, { voiceId: 'v1' })).rejects.toThrow(/handshake timed out/i);

    // MiniMax finish timeout
    const mmFinishHang = createControllableSocket();
    const mm2 = new MiniMaxTtsStreamProvider({
      apiKey: 'k',
      finishTimeoutMs: 60,
      createSocket: () => {
        queueMicrotask(() => {
          mmFinishHang.emit('open');
          setTimeout(() => {
            mmFinishHang.emit('message', {
              data: JSON.stringify({ event: 'task_started' }),
            });
          }, 5);
        });
        return mmFinishHang.sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const mmSess = await mm2.connect(4, { voiceId: 'v1' });
    await expect(mmSess.finishText()).rejects.toThrow(/task_finished timed out/i);
  });

  it('N-13: OwnerAuthManager ignores spoofed X-Forwarded-For unless trustProxy=true', () => {
    const directAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: 'neeko-prod-token-0123456789abcdef',
    });
    const req1 = {
      headers: { 'x-forwarded-for': '203.0.113.1' },
      socket: { remoteAddress: '198.51.100.50' },
    } as unknown as http.IncomingMessage;
    const req2 = {
      headers: { 'x-forwarded-for': '203.0.113.2' },
      socket: { remoteAddress: '198.51.100.50' },
    } as unknown as http.IncomingMessage;

    expect(directAuth.resolveClientKey(req1)).toBe('198.51.100.50');
    expect(directAuth.resolveClientKey(req2)).toBe('198.51.100.50');

    const proxyAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: 'neeko-prod-token-0123456789abcdef',
      trustProxy: true,
    });
    expect(proxyAuth.resolveClientKey(req1)).toBe('203.0.113.1');
    expect(proxyAuth.resolveClientKey(req2)).toBe('203.0.113.2');
  });

  it('N-17: EmailProxyService returns { message: null } for missing UID and enforces concurrent hourly send limit with failure rollback', async () => {
    const clock = createFixedClock('2026-12-17T12:00:00.000Z');
    let failNextSend = false;
    let sendCount = 0;

    const transport: EmailTransport = {
      async listMessages() {
        return [];
      },
      async readMessage(_uid: number): Promise<EmailMessageDetail | null> {
        return null;
      },
      async sendMessage(_req: EmailProxySendRequest) {
        await new Promise((r) => setTimeout(r, 25));
        if (failNextSend) {
          failNextSend = false;
          throw new Error('smtp temporary failure');
        }
        sendCount += 1;
        return { messageId: `msg_${sendCount}` };
      },
    };

    const proxy = new EmailProxyService({ transport, clock, hourlySendLimit: 2 });

    // Missing UID returns { message: null }
    expect(await proxy.read({ uid: 404 })).toEqual({ message: null });

    const payload = {
      approvalId: 'appr_1',
      to: ['owner@example.com'],
      subject: 'Hello',
      body: 'World',
    };

    // Failed send rolls back its rate-limit reservation
    failNextSend = true;
    await expect(proxy.send(payload)).rejects.toThrow(/smtp temporary failure/);

    // Fire 3 concurrent sends with hourlySendLimit=2 -> exactly 2 succeed, 1 gets EmailRateLimitError
    const results = await Promise.allSettled([
      proxy.send(payload),
      proxy.send(payload),
      proxy.send(payload),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(EmailRateLimitError);
  });
});
