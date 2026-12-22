import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GovernedBrain, SqliteBrainStore } from '../../apps/brain/src/index.js';
import { BrainHttpServer } from '../../apps/brain/src/http-server.js';
import {
  enforceMediaArtifactByteLimit,
  HttpBrainTransport,
  type MediaArtifactStreamResult,
} from '../../apps/gateway/src/brain-transport.js';
import {
  FeishuChannelAdapter,
  type FeishuTransport,
  type FeishuVideoPayload,
} from '../../apps/gateway/src/channels/feishu-adapter.js';
import { GatewayServer } from '../../apps/gateway/src/gateway-server.js';
import { OwnerAuthManager } from '../../apps/gateway/src/owner-auth.js';
import { FileMemoryStore } from '../../packages/memory/src/index.js';
import type { Clock } from '../../packages/protocol/src/index.js';

function createClock(iso = '2026-12-22T03:00:00.000Z'): Clock & { advance(ms: number): void } {
  let ms = Date.parse(iso);
  return {
    nowMs: () => ms,
    now: () => new Date(ms),
    nowIso: () => new Date(ms).toISOString(),
    advance: (delta: number) => {
      ms += delta;
    },
  };
}

describe('media artifact streaming delivery & Feishu sendVideo end-to-end', () => {
  const INTERNAL_TOKEN = 'test-internal-media-token';
  const OWNER_TOKEN = 'test-owner-media-secret-token-32chars';
  const JOB_ID = 'job_1700000000000_deadbeef';
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-media-delivery-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('streams verified MP4 through Brain -> Gateway with path-bound HMAC tokens & cookie auth, and delivers via Feishu sendVideo', async () => {
    const clock = createClock();
    const mediaRoot = path.join(tmpDir, 'artifacts', 'media');
    const jobDir = path.join(mediaRoot, JOB_ID);
    await fs.mkdir(jobDir, { recursive: true });
    const mp4Bytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypmp42', 'ascii'),
      crypto.randomBytes(1024),
    ]);
    const sha256 = crypto.createHash('sha256').update(mp4Bytes).digest('hex');
    await fs.writeFile(path.join(jobDir, 'video.mp4'), mp4Bytes);

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'media-e2e-brain',
      mindStrategy: 'fast_only',
    });
    await brain.start();

    const brainServer = new BrainHttpServer({
      brain,
      internalToken: INTERNAL_TOKEN,
      host: '127.0.0.1',
      port: 0,
      mediaArtifactsRoot: mediaRoot,
    });
    const brainAddr = await brainServer.start();
    let gatewayServer: GatewayServer | null = null;
    try {
      const transport = new HttpBrainTransport({
        brainBaseUrl: brainAddr.url,
        internalToken: INTERNAL_TOKEN,
      });
      const ownerAuth = new OwnerAuthManager({
        nodeEnv: 'production',
        ownerAccessToken: OWNER_TOKEN,
        publicOrigin: 'https://neeko.example.com',
        clock,
      });
      gatewayServer = new GatewayServer({
        brainTransport: transport,
        internalToken: INTERNAL_TOKEN,
        host: '127.0.0.1',
        port: 0,
        ownerAuth,
      });
      const gwAddr = await gatewayServer.start();

      const pathname = `/api/artifacts/media/${JOB_ID}/video.mp4`;

      // 1. Unauthenticated -> 401
      const unauth = await fetch(`${gwAddr.url}${pathname}`);
      expect(unauth.status).toBe(401);

      // 2. Tampered signature -> 401
      const tampered = await fetch(`${gwAddr.url}${pathname}?sig=bad.signature`);
      expect(tampered.status).toBe(401);

      // 3. Signature minted for a different jobId -> 401
      const wrongPathSig = ownerAuth.createSignedArtifactToken(
        '/api/artifacts/media/job_1700000000000_cafebabe/video.mp4',
      );
      const wrongPathRes = await fetch(
        `${gwAddr.url}${pathname}?sig=${encodeURIComponent(wrongPathSig)}`,
      );
      expect(wrongPathRes.status).toBe(401);

      // 4. Valid path-bound signed URL -> 200 streaming exact MP4 bytes
      const validSig = ownerAuth.createSignedArtifactToken(pathname, 60_000);
      const signedRes = await fetch(`${gwAddr.url}${pathname}?sig=${encodeURIComponent(validSig)}`);
      expect(signedRes.status).toBe(200);
      expect(signedRes.headers.get('content-type')).toBe('video/mp4');
      expect(signedRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(signedRes.headers.get('cache-control')).toBe('private, no-store');
      expect(Buffer.from(await signedRes.arrayBuffer())).toEqual(mp4Bytes);

      // 5. Expired signature -> 401
      clock.advance(61_000);
      const expiredRes = await fetch(
        `${gwAddr.url}${pathname}?sig=${encodeURIComponent(validSig)}`,
      );
      expect(expiredRes.status).toBe(401);

      // 6. Owner session cookie -> 200 streaming exact MP4 bytes
      const setCookie = ownerAuth.issueSessionCookie({ headers: {} } as never);
      const cookiePair = setCookie.split(';')[0]!;
      const cookieRes = await fetch(`${gwAddr.url}${pathname}`, {
        headers: { cookie: cookiePair },
      });
      expect(cookieRes.status).toBe(200);
      expect(Buffer.from(await cookieRes.arrayBuffer())).toEqual(mp4Bytes);

      // 7. Feishu delivery: injects signed HTTPS link into card + streams MP4 + verifies sha256 + cleans tmp
      const sentCards: Array<Record<string, unknown>> = [];
      const sentVideos: Array<{ filePath: string; bytes: Buffer; fileName?: string; durationMs?: number }> = [];
      const mockTransport: FeishuTransport = {
        async sendText() {
          return { messageId: 'om_txt' };
        },
        async sendInteractiveCard(_openId, card) {
          sentCards.push(card);
          return { messageId: 'om_card_1' };
        },
        async patchInteractiveCard() {},
        async sendVideo(_openId, video: FeishuVideoPayload) {
          const bytes = await fs.readFile(video.filePath);
          sentVideos.push({
            filePath: video.filePath,
            bytes,
            fileName: video.fileName,
            durationMs: video.durationMs,
          });
          return { messageId: 'om_vid_1', fileKey: 'file_vid_1' };
        },
        async start() {},
        async stop() {},
      };

      const adapter = new FeishuChannelAdapter({
        allowedOpenId: 'ou_owner',
        transport: mockTransport,
        brainTransport: transport,
        publicOrigin: 'https://neeko.example.com',
        signMediaArtifactUrl: (jobId, fileName) => {
          const p = `/api/artifacts/media/${encodeURIComponent(jobId)}/${encodeURIComponent(fileName)}`;
          const sig = ownerAuth.createSignedArtifactToken(p);
          return `https://neeko.example.com${p}?sig=${encodeURIComponent(sig)}`;
        },
      });

      const delivered = await adapter.send({
        id: 'out_vid_ok',
        channel: 'im',
        priority: 'normal',
        content: '视频生成完成',
        createdAt: clock.nowIso(),
        metadata: {
          feishuCard: {
            title: '视频生成完成',
            markdown: '720P 5s 已就绪',
            template: 'green',
          },
          feishuMedia: {
            kind: 'video',
            jobId: JOB_ID,
            fileName: 'video.mp4',
            sha256,
            byteLength: mp4Bytes.byteLength,
            durationSec: 5,
          },
        },
      });
      expect(delivered).toEqual({ delivered: true, externalMessageId: 'om_vid_1' });
      expect(sentCards).toHaveLength(1);
      expect(JSON.stringify(sentCards[0])).toContain(`https://neeko.example.com${pathname}?sig=`);
      expect(sentVideos).toHaveLength(1);
      expect(sentVideos[0]?.bytes).toEqual(mp4Bytes);
      expect(sentVideos[0]?.durationMs).toBe(5_000);
      // Temp file must have been cleaned up.
      await expect(fs.access(sentVideos[0]!.filePath)).rejects.toThrow();

      // 8. SHA-256 mismatch degrades gracefully to card-only (no sendVideo call, no crash).
      const mismatchOut = await adapter.send({
        id: 'out_vid_bad_sha',
        channel: 'im',
        priority: 'normal',
        content: '视频生成完成',
        createdAt: clock.nowIso(),
        metadata: {
          feishuCard: {
            title: '视频生成完成',
            markdown: 'sha mismatch test',
            template: 'green',
          },
          feishuMedia: {
            kind: 'video',
            jobId: JOB_ID,
            fileName: 'video.mp4',
            sha256: '0'.repeat(64),
            byteLength: mp4Bytes.byteLength,
          },
        },
      });
      expect(mismatchOut).toEqual({ delivered: true, externalMessageId: 'om_card_1' });
      expect(sentVideos).toHaveLength(1); // still 1 — upload skipped on mismatch
    } finally {
      await gatewayServer?.stop();
      await brainServer.stop();
      await brain.stop();
    }
  });
});

describe('media artifact stream actual-byte enforcement (transport-level)', () => {
  const JOB_ID = 'job_1700000000000_deadbeef';
  const INTERNAL_TOKEN = 'test-internal-enforce-token';
  const LIMIT_BYTES = 40;
  const CHUNK_SIZE = 16;
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close().catch(() => undefined);
    }
  });

  function makeChunks(count: number): Uint8Array[] {
    return Array.from({ length: count }, (_, i) => {
      const chunk = new Uint8Array(CHUNK_SIZE);
      chunk.fill(0x61 + (i % 26));
      return chunk;
    });
  }

  function streamHandler(chunks: Uint8Array[]) {
    return (_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.on('error', () => undefined);
      res.writeHead(200, { 'content-type': 'video/mp4' });
      let i = 0;
      const writeNext = () => {
        if (res.writableEnded || res.destroyed) return;
        if (i >= chunks.length) {
          res.end();
          return;
        }
        res.write(chunks[i]!);
        i += 1;
        setTimeout(writeNext, 10);
      };
      writeNext();
    };
  }

  async function startEnforceServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ baseUrl: string }> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    closers.push(async () => {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return { baseUrl: `http://127.0.0.1:${port}` };
  }

  async function drainStream(media: MediaArtifactStreamResult): Promise<{
    readBytes: number;
    error: unknown;
  }> {
    const reader = media.stream.getReader();
    let readBytes = 0;
    let error: unknown;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        readBytes += next.value.byteLength;
      }
    } catch (err) {
      error = err;
    }
    return { readBytes, error };
  }

  it('interrupts a chunked stream without content-length once actual bytes exceed the limit', async () => {
    const chunks = makeChunks(4); // 64 actual bytes > 40 limit
    const { baseUrl } = await startEnforceServer(streamHandler(chunks));
    const transport = new HttpBrainTransport({
      brainBaseUrl: baseUrl,
      internalToken: INTERNAL_TOKEN,
      mediaMaxBytes: LIMIT_BYTES,
    });
    const media = await transport.openMediaArtifactStream(JOB_ID, 'video.mp4');
    expect(media).not.toBeNull();
    const { readBytes, error } = await drainStream(media!);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('exceeds maxBytes');
    expect(readBytes).toBeLessThanOrEqual(LIMIT_BYTES);
  });

  it('intercepts a small-declared / large-actual body by counting real bytes, cancelling the source reader', async () => {
    // The upstream declared a small length but the actual streamed body is
    // larger; enforcement counts delivered bytes (not the header) and aborts.
    const chunks = makeChunks(4); // 64 actual bytes > 40 limit
    const sourceCancelled: Array<boolean> = [false];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
      cancel() {
        sourceCancelled[0] = true;
      },
    });
    const limited = enforceMediaArtifactByteLimit(body, LIMIT_BYTES);
    const { readBytes, error } = await drainStream({
      stream: limited,
      contentType: 'video/mp4',
    });
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('exceeds maxBytes');
    expect(readBytes).toBeLessThanOrEqual(LIMIT_BYTES);
    expect(sourceCancelled[0]).toBe(true);
  });

  it('passes a compliant in-limit stream through unchanged', async () => {
    const chunks = makeChunks(2); // 32 bytes <= 40
    const expected = Buffer.concat(chunks);
    const { baseUrl } = await startEnforceServer(streamHandler(chunks));
    const transport = new HttpBrainTransport({
      brainBaseUrl: baseUrl,
      internalToken: INTERNAL_TOKEN,
      mediaMaxBytes: LIMIT_BYTES,
    });
    const media = await transport.openMediaArtifactStream(JOB_ID, 'video.mp4');
    expect(media).not.toBeNull();
    const reader = media!.stream.getReader();
    const parts: Buffer[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      parts.push(Buffer.from(next.value));
    }
    expect(Buffer.concat(parts)).toEqual(expected);
  });
});
