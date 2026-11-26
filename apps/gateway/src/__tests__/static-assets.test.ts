import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tryServeStaticAsset } from '../static-assets.js';

describe('Step 5B / T3 — Gateway static asset MIME, ETag/304 & tiered Cache-Control', () => {
  let distDir: string;
  let server: http.Server | null = null;

  beforeEach(async () => {
    distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-static-cache-'));
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'models'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'animations'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'worklets'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'audio', 'fillers'), { recursive: true });

    await fs.writeFile(path.join(distDir, 'index.html'), '<html><body>Neeko</body></html>', 'utf8');
    await fs.writeFile(path.join(distDir, 'assets', 'app-1234.js'), 'console.log(1);', 'utf8');
    await fs.writeFile(path.join(distDir, 'models', 'neeko.vrm'), Buffer.from('glTFbinaryvrm'));
    await fs.writeFile(path.join(distDir, 'animations', 'idle.vrma'), Buffer.from('glTFbinaryvrma'));
    await fs.writeFile(path.join(distDir, 'worklets', 'voice-capture-processor.js'), 'registerProcessor("x",class{});', 'utf8');
    await fs.writeFile(
      path.join(distDir, 'audio', 'fillers', 'confirm_01.pcm'),
      Buffer.from([0, 0, 1, 0, 2, 0]),
    );
    await fs.writeFile(
      path.join(distDir, 'audio', 'fillers', 'manifest.json'),
      JSON.stringify([{ id: 'confirm_01' }]),
      'utf8',
    );
  });

  afterEach(async () => {
    if (server) {
      const srv = server;
      server = null;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    await fs.rm(distDir, { recursive: true, force: true });
  });

  async function startStaticServer(): Promise<string> {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      void tryServeStaticAsset(req, res, distDir, url.pathname).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end('Not found');
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    return `http://127.0.0.1:${addr.port}`;
  }

  it('serves .vrma/.vrm with model/gltf-binary, ETag, stale-while-revalidate & 304 Not Modified', async () => {
    const baseUrl = await startStaticServer();

    const vrmaRes = await fetch(`${baseUrl}/animations/idle.vrma`);
    expect(vrmaRes.status).toBe(200);
    expect(vrmaRes.headers.get('content-type')).toBe('model/gltf-binary');
    expect(vrmaRes.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=604800');
    const etag = vrmaRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const cachedRes = await fetch(`${baseUrl}/animations/idle.vrma`, {
      headers: { 'if-none-match': etag! },
    });
    expect(cachedRes.status).toBe(304);
    expect(await cachedRes.text()).toBe('');

    const assetRes = await fetch(`${baseUrl}/assets/app-1234.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const headRes = await fetch(`${baseUrl}/models/neeko.vrm`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('model/gltf-binary');
    expect(headRes.headers.get('content-length')).toBe(String(Buffer.from('glTFbinaryvrm').byteLength));
    expect(await headRes.text()).toBe('');

    const htmlRes = await fetch(`${baseUrl}/index.html`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');

    const workletRes = await fetch(`${baseUrl}/worklets/voice-capture-processor.js`);
    expect(workletRes.status).toBe(200);
    expect(workletRes.headers.get('cache-control')).toBe('no-cache');

    // Baked PCM fillers: long-lived cache so iOS Safari reuses local disk and skips edge TTFB.
    const pcmRes = await fetch(`${baseUrl}/audio/fillers/confirm_01.pcm`);
    expect(pcmRes.status).toBe(200);
    expect(pcmRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(pcmRes.headers.get('cache-control')).toBe('public, max-age=604800');

    const pcmHead = await fetch(`${baseUrl}/audio/fillers/confirm_01.pcm`, { method: 'HEAD' });
    expect(pcmHead.status).toBe(200);
    expect(pcmHead.headers.get('cache-control')).toBe('public, max-age=604800');
    expect(await pcmHead.text()).toBe('');

    // Manifest stays short-cached so a re-baked filler list is picked up quickly.
    const manifestRes = await fetch(`${baseUrl}/audio/fillers/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(manifestRes.headers.get('cache-control')).toBe('public, max-age=300');
  });
});
