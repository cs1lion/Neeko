import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_SRC_ENTRY = path.resolve(__dirname, '../client/src/index.ts');
const CLIENT_PUBLIC_DIR = path.resolve(__dirname, '../client/public');
const BUNDLED_LIVE2D_DIR = path.join(CLIENT_PUBLIC_DIR, 'neeko-assets');
const LIVE2D_CLASSIC_OVERRIDE_ROOT = process.env.NEEKO_LIVE2D_ROOT?.trim()
  ? path.resolve(process.env.NEEKO_LIVE2D_ROOT.trim())
  : null;
const LIVE2D_V3_OVERRIDE_ROOT = process.env.NEEKO_LIVE2D_V3_ROOT?.trim()
  ? path.resolve(process.env.NEEKO_LIVE2D_V3_ROOT.trim())
  : null;
const LIVE2D_OVERRIDE_ROOTS = [LIVE2D_CLASSIC_OVERRIDE_ROOT, LIVE2D_V3_OVERRIDE_ROOT].filter(
  (root): root is string => root !== null,
);

const CLIENT_PUBLIC_PREFIXES = ['/models/', '/animations/', '/basis/', '/audio/', '/neeko-assets/'] as const;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.vrm': 'model/gltf-binary',
  '.vrma': 'model/gltf-binary',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.pcm': 'application/octet-stream',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.ktx2': 'image/ktx2',
};

function isPathInside(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sendStaticFile(res: ServerResponse, filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function resolveLive2DWorkspaceFile(root: string, relPath: string): string | null {
  if (relPath === 'neeko_rig_manifest.json' || relPath === 'neeko_studio_meshes.json') {
    return path.join(root, 'output', relPath);
  }
  if (relPath.startsWith('assets/parts/') && relPath.toLowerCase().endsWith('.png')) {
    const relName = relPath.slice('assets/parts/'.length);
    if (!relName || relName.includes('/') || relName.includes('\\')) return null;
    const partsRoot = path.join(root, 'assets', 'parts');
    const resolved = path.resolve(partsRoot, relName);
    return isPathInside(partsRoot, resolved) ? resolved : null;
  }
  return null;
}

function resolveLive2DAssetFile(pathname: string): string | null {
  if (LIVE2D_V3_OVERRIDE_ROOT && pathname.startsWith('/neeko-assets/v3/')) {
    return resolveLive2DWorkspaceFile(
      LIVE2D_V3_OVERRIDE_ROOT,
      pathname.slice('/neeko-assets/v3/'.length),
    );
  }
  if (LIVE2D_CLASSIC_OVERRIDE_ROOT && pathname.startsWith('/neeko-assets/classic-v2/')) {
    return resolveLive2DWorkspaceFile(
      LIVE2D_CLASSIC_OVERRIDE_ROOT,
      pathname.slice('/neeko-assets/classic-v2/'.length),
    );
  }
  return null;
}

function resolveClientPublicFile(pathname: string): string | null {
  const matchesPrefix = CLIENT_PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (!matchesPrefix) return null;
  const relPath = pathname.replace(/^\/+/, '');
  const resolved = path.resolve(CLIENT_PUBLIC_DIR, relPath);
  return isPathInside(CLIENT_PUBLIC_DIR, resolved) ? resolved : null;
}

function createShowcaseStaticMiddleware() {
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
      next();
      return;
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      next();
      return;
    }

    const live2dFile = resolveLive2DAssetFile(pathname);
    if (live2dFile && sendStaticFile(res, live2dFile)) {
      return;
    }

    const clientPublicFile = resolveClientPublicFile(pathname);
    if (clientPublicFile && sendStaticFile(res, clientPublicFile)) {
      return;
    }

    next();
  };
}

function copyDirRecursive(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) copyDirRecursive(src, dest);
    else if (entry.isFile()) fs.copyFileSync(src, dest);
  }
}

function copyLive2DWorkspaceToDir(root: string, destRoot: string): void {
  const outputDir = path.join(root, 'output');
  const partsDir = path.join(root, 'assets', 'parts');
  if (!fs.existsSync(outputDir) && !fs.existsSync(partsDir)) {
    return;
  }

  fs.mkdirSync(destRoot, { recursive: true });
  for (const jsonName of ['neeko_rig_manifest.json', 'neeko_studio_meshes.json']) {
    const src = path.join(outputDir, jsonName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(destRoot, jsonName));
    }
  }

  if (fs.existsSync(partsDir)) {
    const destParts = path.join(destRoot, 'assets', 'parts');
    fs.mkdirSync(destParts, { recursive: true });
    for (const entry of fs.readdirSync(partsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.png')) {
        fs.copyFileSync(path.join(partsDir, entry.name), path.join(destParts, entry.name));
      }
    }
  }
}

function copyLive2DAssetsToDist(outDir: string): void {
  const destRoot = path.resolve(outDir, 'neeko-assets');
  copyDirRecursive(BUNDLED_LIVE2D_DIR, destRoot);
  if (LIVE2D_CLASSIC_OVERRIDE_ROOT) {
    copyLive2DWorkspaceToDir(LIVE2D_CLASSIC_OVERRIDE_ROOT, path.join(destRoot, 'classic-v2'));
  }
  if (LIVE2D_V3_OVERRIDE_ROOT) {
    copyLive2DWorkspaceToDir(LIVE2D_V3_OVERRIDE_ROOT, path.join(destRoot, 'v3'));
  }
}

function showcaseAssetsPlugin(): Plugin {
  const middleware = createShowcaseStaticMiddleware();
  let resolvedOutDir = path.resolve(__dirname, 'dist');

  return {
    name: 'neeko-showcase-assets',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
    writeBundle(options) {
      const targetOutDir = options.dir ? path.resolve(options.dir) : resolvedOutDir;
      copyLive2DAssetsToDist(targetOutDir);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), showcaseAssetsPlugin()],
  publicDir: false,
  resolve: {
    alias: {
      '@neeko/client': CLIENT_SRC_ENTRY,
    },
    dedupe: [
      'react',
      'react-dom',
      'three',
      '@react-three/fiber',
      '@pixiv/three-vrm',
      '@pixiv/three-vrm-animation',
    ],
  },
  server: {
    host: true,
    port: 5180,
    strictPort: false,
    fs: {
      allow: [path.resolve(__dirname, '../..'), ...LIVE2D_OVERRIDE_ROOTS],
    },
  },
  preview: {
    host: true,
    port: 4180,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
