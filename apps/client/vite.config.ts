import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type PluginOption } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Bundled Live2D runtime assets live in `apps/client/public/neeko-assets/`:
//   v3         -> `/neeko-assets/v3/*` (default set)
//   classic-v2 -> `/neeko-assets/classic-v2/*` (classic set)
// Set `NEEKO_LIVE2D_ROOT` / `NEEKO_LIVE2D_V3_ROOT` only when authoring live edits
// against an external rig workspace (`output/` + `assets/parts/`).
const LIVE2D_CLASSIC_OVERRIDE_ROOT = process.env.NEEKO_LIVE2D_ROOT?.trim()
  ? path.resolve(process.env.NEEKO_LIVE2D_ROOT.trim())
  : null;
const LIVE2D_V3_OVERRIDE_ROOT = process.env.NEEKO_LIVE2D_V3_ROOT?.trim()
  ? path.resolve(process.env.NEEKO_LIVE2D_V3_ROOT.trim())
  : null;
const LIVE2D_OVERRIDE_ROOTS = [LIVE2D_CLASSIC_OVERRIDE_ROOT, LIVE2D_V3_OVERRIDE_ROOT].filter(
  (root): root is string => root !== null,
);

const LIVE2D_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function isPathInside(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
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

function sendStaticLive2DFile(res: ServerResponse, filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const contentType = LIVE2D_MIME_BY_EXT[ext] ?? 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(filePath).pipe(res);
  return true;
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
  if (LIVE2D_CLASSIC_OVERRIDE_ROOT) {
    copyLive2DWorkspaceToDir(
      LIVE2D_CLASSIC_OVERRIDE_ROOT,
      path.resolve(outDir, 'neeko-assets', 'classic-v2'),
    );
  }
  if (LIVE2D_V3_OVERRIDE_ROOT) {
    copyLive2DWorkspaceToDir(
      LIVE2D_V3_OVERRIDE_ROOT,
      path.resolve(outDir, 'neeko-assets', 'v3'),
    );
  }
}

function clientLive2DAssetsPlugin(): Plugin {
  let resolvedOutDir = path.resolve(__dirname, 'dist');
  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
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
    if (live2dFile && sendStaticLive2DFile(res, live2dFile)) {
      return;
    }

    next();
  };

  return {
    name: 'neeko-client-live2d-assets',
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

export default defineConfig(({ mode }) => {
  const enableHttps = mode === 'https';
  const plugins: PluginOption[] = [react(), tailwindcss(), clientLive2DAssetsPlugin()];

  if (enableHttps) {
    plugins.push(basicSsl());
  }

  const gatewayTarget = process.env.VITE_GATEWAY_PROXY_TARGET ?? 'http://127.0.0.1:4100';

  return {
    plugins,
    resolve: {
      dedupe: ['three', '@react-three/fiber', '@pixiv/three-vrm'],
    },
    server: {
      host: true,
      port: 5173,
      strictPort: false,
      fs: {
        allow: [path.resolve(__dirname, '../..'), ...LIVE2D_OVERRIDE_ROOTS],
      },
      proxy: {
        '/api': {
          target: gatewayTarget,
          changeOrigin: true,
        },
        '/ws': {
          target: gatewayTarget,
          ws: true,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: true,
      port: 4173,
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
      rolldownOptions: {
        output: {
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                name: 'vrm',
                test: /@pixiv[\\/]three-vrm/,
                priority: 40,
              },
              {
                name: 'three-addons',
                test: /three[\\/]examples[\\/]/,
                priority: 35,
              },
              {
                name: 'three-core',
                test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?three[\\/]build[\\/]/,
                priority: 30,
              },
              {
                name: 'r3f',
                test: /@react-three[\\/]|react-reconciler/,
                priority: 25,
              },
              {
                name: 'react-vendor',
                test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?(?:react|react-dom|scheduler)[\\/]/,
                priority: 20,
              },
              {
                name: 'protocol-vendor',
                test: /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?zod[\\/]/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
  };
});
