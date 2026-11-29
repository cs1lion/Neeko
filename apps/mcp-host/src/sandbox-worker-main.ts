import { runSandboxWorkerFromEnv } from './sandbox-worker.js';

/**
 * `coding-sandbox` container entrypoint. Kept as a tiny separate module so the
 * control-plane `main.ts` never imports the sandbox worker (and vice versa).
 */
void runSandboxWorkerFromEnv().catch((err: unknown) => {
  console.error('[sandbox-worker] fatal startup error:', err);
  process.exit(1);
});
