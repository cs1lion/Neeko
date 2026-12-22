import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GovernedBrain, SqliteBrainStore } from '../../apps/brain/src/index.js';
import { BrainHttpServer } from '../../apps/brain/src/http-server.js';
import { HttpBrainTransport } from '../../apps/gateway/src/brain-transport.js';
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
