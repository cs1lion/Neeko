import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const EXPERIMENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ANIME_ASSETS_DIR = path.resolve(EXPERIMENT_DIR, 'assets');
const CLIENT_PUBLIC_DIR = path.resolve(EXPERIMENT_DIR, '../../../client/public');

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
};

/**
 * Serves `/anime-assets/<file>` from the experiment's local `assets/` folder.
 * Intentionally narrow: GET/HEAD only, no traversal, no directory listing, and
 * missing files fall through to Vite (which returns 404 for non-HTML paths).
 */
function animeAssetsPlugin(): Plugin {
  return {
    name: 'neeko-anime-lab-assets',
    configureServer(server) {
      server.middlewares.use('/anime-assets', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Method Not Allowed');
          return;
        }
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
        } catch {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }
        const relative = pathname.replace(/^\/+/, '');
        if (!relative || relative.includes('..') || relative.includes('\\') || relative.includes('\0')) {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }
        const resolved = path.resolve(ANIME_ASSETS_DIR, relative);
        const insideAssets = path.relative(ANIME_ASSETS_DIR, resolved);
        if (!insideAssets || insideAssets.startsWith('..') || path.isAbsolute(insideAssets)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        let stat: fs.Stats;
        try {
          stat = fs.statSync(resolved);
        } catch {
          // Missing optional sidecar map: answer 204 No Content instead of a
          // 404 so the browser does not emit a network-error console entry;
          // the client checks content-type and falls back gracefully.
          res.statusCode = 204;
          res.setHeader('Cache-Control', 'no-store');
          res.end();
          return;
        }
        if (!stat.isFile()) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Cache-Control', 'no-store');
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(resolved);
        stream.on('error', () => {
          if (!res.headersSent) {
            res.statusCode = 500;
          }
          res.end();
        });
        stream.pipe(res);
      });
    },
  };
}

const rawPort = Number(process.env.ANIME_LAB_PORT ?? 5188);
const labPort = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 5188;

export default defineConfig({
  root: EXPERIMENT_DIR,
  publicDir: CLIENT_PUBLIC_DIR,
  plugins: [animeAssetsPlugin()],
  resolve: {
    dedupe: ['three', '@pixiv/three-vrm', '@react-three/fiber'],
  },
  server: {
    host: '127.0.0.1',
    port: labPort,
    strictPort: true,
    fs: {
      allow: [path.resolve(EXPERIMENT_DIR, '../../..')],
    },
  },
  preview: {
    host: '127.0.0.1',
    port: labPort,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
