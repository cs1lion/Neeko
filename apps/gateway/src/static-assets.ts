import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.vrm': 'model/gltf-binary',
  '.vrma': 'model/gltf-binary',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.pcm': 'application/octet-stream',
  '.ico': 'image/x-icon',
};

function isInsideRoot(rootDir: string, candidate: string): boolean {
  const rel = path.relative(rootDir, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function tryServeStaticAsset(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  distDir: string,
  pathname: string,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/internal/') ||
    pathname === '/ws' ||
    pathname === '/ws/voice'
  ) {
    return false;
  }

  const rootResolved = path.resolve(distDir);
  let decodedRel: string;
  try {
    decodedRel = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return true;
  }
  const requestedRel = decodedRel === '' ? 'index.html' : decodedRel;
  let candidate = path.resolve(rootResolved, requestedRel);

  if (!isInsideRoot(rootResolved, candidate)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }

  let stat = await fs.stat(candidate).catch(() => null);
  if (!stat || !stat.isFile()) {
    // SPA fallback for extensionless client routes
    if (!path.extname(requestedRel)) {
      const indexCandidate = path.resolve(rootResolved, 'index.html');
      const indexStat = await fs.stat(indexCandidate).catch(() => null);
      if (indexStat?.isFile()) {
        candidate = indexCandidate;
        stat = indexStat;
      }
    }
  }

  if (!stat || !stat.isFile()) {
    return false;
  }

  const ext = path.extname(candidate).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const normalizedRel = path.relative(rootResolved, candidate).replace(/\\/g, '/');

  let cacheControl = 'public, max-age=3600';
  if (ext === '.html' || normalizedRel.startsWith('worklets/')) {
    cacheControl = 'no-cache';
  } else if (normalizedRel === 'audio/fillers/manifest.json') {
    // Short cache: the filler manifest is re-baked whenever voice directives change.
    cacheControl = 'public, max-age=300';
  } else if (normalizedRel.startsWith('audio/fillers/') && ext === '.pcm') {
    // Baked PCM fillers are content-addressed by id and never edited in place; a long
    // max-age keeps iPhone Safari on local disk cache and skips the edge TTFB entirely.
    cacheControl = 'public, max-age=604800';
  } else if (normalizedRel.startsWith('assets/')) {
    cacheControl = 'public, max-age=31536000, immutable';
  } else if (ext === '.vrm' || ext === '.vrma' || ext === '.glb') {
    cacheControl = 'public, max-age=300, stale-while-revalidate=604800';
  }

  const ifNoneMatch = req.headers['if-none-match'];
  if (typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim() === etag)) {
    res.writeHead(304, {
      etag,
      'cache-control': cacheControl,
    });
    res.end();
    return true;
  }

  res.writeHead(200, {
    'content-type': contentType,
    'content-length': stat.size,
    'cache-control': cacheControl,
    etag,
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }

  await new Promise<void>((resolve) => {
    const stream = fsSync.createReadStream(candidate);
    const cleanup = () => {
      stream.destroy();
      resolve();
    };
    res.once('close', cleanup);
    stream.once('error', () => {
      res.removeListener('close', cleanup);
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
      resolve();
    });
    stream.once('end', () => {
      res.removeListener('close', cleanup);
      resolve();
    });
    stream.pipe(res);
  });
  return true;
}
