import { HttpBrainTransport } from './brain-transport.js';
import { GatewayServer } from './gateway-server.js';
import { resolveInternalToken } from './http-utils.js';
import { LocalWakeController } from './wake-controller.js';

async function main(): Promise<void> {
  const port = Number(process.env.NEEKO_GATEWAY_PORT ?? 4100);
  const host = process.env.NEEKO_GATEWAY_HOST ?? '127.0.0.1';
  const brainUrl = (process.env.NEEKO_BRAIN_URL ?? 'http://127.0.0.1:4101').replace(/\/$/, '');
  const internalToken = resolveInternalToken(process.env.NEEKO_INTERNAL_TOKEN);

  if (!process.env.NEEKO_INTERNAL_TOKEN && process.env.NODE_ENV !== 'production') {
    console.warn('[gateway] Using local dev internal token (set NEEKO_INTERNAL_TOKEN in production).');
  }

  const transport = new HttpBrainTransport({
    brainBaseUrl: brainUrl,
    internalToken,
    wakeController: new LocalWakeController(),
  });

  const server = new GatewayServer({
    brainTransport: transport,
    internalToken,
    host,
    port,
  });

  const addr = await server.start();
  console.log(`[gateway] Listening on ${addr.url} (brain=${brainUrl}, epoch=${server.serverEpoch})`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[gateway] Received ${signal}, closing...`);
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[gateway] Fatal startup error:', err);
  process.exit(1);
});
