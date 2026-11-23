import path from 'node:path';
import { FileMemoryStore } from '@neeko/memory';
import { GovernedBrain } from './governed-brain.js';
import { BrainHttpServer } from './http-server.js';
import { resolveInternalToken } from './http-utils.js';
import { SerialReversePusher } from './reverse-pusher.js';
import { installSqliteWarningFilter } from './sqlite-compat.js';
import { SqliteBrainStore } from './brain-store.js';

installSqliteWarningFilter();

async function main(): Promise<void> {
  const dataRoot = path.resolve(process.env.NEEKO_DATA_DIR ?? path.join(process.cwd(), 'data'));
  const port = Number(process.env.NEEKO_BRAIN_PORT ?? 4101);
  const host = process.env.NEEKO_BRAIN_HOST ?? '127.0.0.1';
  const gatewayUrl = (process.env.NEEKO_GATEWAY_URL ?? 'http://127.0.0.1:4100').replace(/\/$/, '');
  const internalToken = resolveInternalToken(process.env.NEEKO_INTERNAL_TOKEN);

  if (!process.env.NEEKO_INTERNAL_TOKEN && process.env.NODE_ENV !== 'production') {
    console.warn('[brain] Using local dev internal token (set NEEKO_INTERNAL_TOKEN in production).');
  }

  const memoryStore = new FileMemoryStore({ rootDir: path.join(dataRoot, 'memory') });
  const brainStore = new SqliteBrainStore({ dbPath: path.join(dataRoot, 'brain', 'brain.sqlite') });
  const pusher = new SerialReversePusher({
    gatewayEventsUrl: `${gatewayUrl}/internal/brain-events`,
    internalToken,
  });

  const brain = new GovernedBrain({
    brainStore,
    memoryStore,
    workerId: `brain-${process.pid}`,
  });
  brain.onDelta((events) => pusher.push(events));

  await brain.start();

  const httpServer = new BrainHttpServer({
    brain,
    internalToken,
    host,
    port,
  });
  const addr = await httpServer.start();
  console.log(`[brain] Listening on ${addr.url} (data=${dataRoot})`);

  const tickInterval = setInterval(() => {
    void brain.tick().then(() => brain.flush());
  }, 2_000);
  tickInterval.unref?.();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[brain] Received ${signal}, releasing worker lease...`);
    clearInterval(tickInterval);
    await httpServer.stop();
    await brain.stop();
    await pusher.drain();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[brain] Fatal startup error:', err);
  process.exit(1);
});
