import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initTelemetry } from '@neeko/telemetry';
import { loadModelGatewayConfig } from './config.js';
import { startModelGatewayServer, type ModelGatewayServerHandle } from './server.js';

export function isDirectExecution(
  argv1: string | undefined,
  importMetaUrl: string,
): boolean {
  if (!argv1) return false;
  try {
    return pathToFileURL(path.resolve(argv1)).href === importMetaUrl;
  } catch {
    return false;
  }
}

export async function runModelGatewayFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: { readonly registerSignalHandlers?: boolean } = {},
): Promise<{
  readonly handle: ModelGatewayServerHandle;
  readonly shutdown: (signal?: string) => Promise<void>;
}> {
  const telemetry = initTelemetry({ serviceName: 'neeko-model-gateway' });
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const config = loadModelGatewayConfig(env, {
    defaultDataDir: path.join(repoRoot, 'data'),
    allowDevDefaultInternalToken: true,
  });

  if (!env.NEEKO_INTERNAL_TOKEN?.trim() && (env.NODE_ENV ?? process.env.NODE_ENV) !== 'production') {
    console.warn(
      '[model-gateway] Using local dev internal token (set NEEKO_INTERNAL_TOKEN in production).',
    );
  }

  const handle = await startModelGatewayServer({
    config,
    tracer: telemetry.tracer,
    onLog: (line) => console.log(line),
  });

  const snap = handle.pool.getSnapshot();
  const profileSummary = Object.entries(snap.profiles)
    .map(([profile, lanes]) => `${profile}=${lanes.length}`)
    .join(', ');
  const extraSuffix =
    handle.extraBaseUrls.length > 0 ? ` (+ ${handle.extraBaseUrls.join(', ')})` : '';
  console.log(
    `[model-gateway] listening on ${handle.baseUrl}${extraSuffix} (credentials=${snap.credentials.length}, proxyToken=${config.proxyToken ? 'configured' : 'disabled'}, profiles=[${profileSummary}])`,
  );

  let shuttingDown = false;
  const shutdown = async (signal = 'SIGTERM'): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[model-gateway] shutting down (${signal})...`);
    await handle.close();
    await telemetry.shutdown();
  };

  if (options.registerSignalHandlers !== false) {
    process.once('SIGTERM', () => {
      void shutdown('SIGTERM').finally(() => process.exit(0));
    });
    process.once('SIGINT', () => {
      void shutdown('SIGINT').finally(() => process.exit(0));
    });
  }

  return { handle, shutdown };
}

if (isDirectExecution(process.argv[1], import.meta.url)) {
  runModelGatewayFromEnv().catch((err) => {
    console.error('[model-gateway] fatal startup error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
