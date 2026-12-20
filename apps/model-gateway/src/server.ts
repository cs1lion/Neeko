import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Tracer } from '@opentelemetry/api';
import {
  ModelPool,
  SqliteModelPoolStore,
  type ModelPoolStore,
  type PoolClock,
} from '@neeko/model-pool';
import { createSecretRedactor, ModelGatewayAuth } from './auth.js';
import type { ModelGatewayConfig } from './config.js';
import {
  defaultSleep,
  ModelGatewayProxyHandlers,
  sendJson,
  type SleepFn,
} from './proxy-handlers.js';

export interface ModelGatewayServerOptions {
  readonly config: ModelGatewayConfig;
  /** Optional pre-built pool (if omitted, created from `config.poolConfig` + SQLite store). */
  readonly pool?: ModelPool;
  /** Optional custom store (overrides `config.dbPath`; ignored when `pool` is passed). */
  readonly store?: ModelPoolStore;
  readonly clock?: PoolClock;
  readonly fetchFn?: typeof fetch;
  readonly sleepFn?: SleepFn;
  readonly tracer?: Tracer;
  readonly onLog?: (line: string) => void;
}

export interface ModelGatewayServerHandle {
  readonly server: http.Server;
  readonly pool: ModelPool;
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

const systemClock: PoolClock = {
  nowMs: () => Date.now(),
};

function createStoreForConfig(config: ModelGatewayConfig): ModelPoolStore {
  return new SqliteModelPoolStore(config.dbPath);
}

/**
 * Starts the central Neeko Model Quota Gateway HTTP server (default `127.0.0.1:4102`).
 */
export async function startModelGatewayServer(
  options: ModelGatewayServerOptions,
): Promise<ModelGatewayServerHandle> {
  const { config } = options;
  const clock = options.clock ?? systemClock;
  const ownsPool = !options.pool;
  const pool =
    options.pool ??
    new ModelPool({
      config: config.poolConfig,
      store: options.store ?? createStoreForConfig(config),
      clock,
    });

  const auth = new ModelGatewayAuth({
    internalToken: config.internalToken,
    proxyToken: config.proxyToken,
    proxyAllowedProfiles: config.proxyAllowedProfiles,
  });

  const redact = createSecretRedactor(config.poolConfig, config.env, [
    config.internalToken,
    config.proxyToken,
  ]);

  const handlers = new ModelGatewayProxyHandlers({
    config,
    pool,
    auth,
    redact,
    fetchFn: options.fetchFn ?? fetch,
    clock,
    sleepFn: options.sleepFn ?? defaultSleep,
    tracer: options.tracer,
    onLog: options.onLog,
  });

  const server = http.createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      sendJson(res, 400, { error: { code: 'bad_url', message: 'Invalid request URL' } });
      return;
    }

    const handleAsync = async (): Promise<void> => {
      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, { ok: true, service: 'neeko-model-gateway' });
        return;
      }

      if (method === 'GET' && pathname === '/health/quota') {
        handlers.handleHealthQuota(req, res);
        return;
      }

      if (method === 'POST' && pathname === '/v1/chat/completions') {
        await handlers.handleChatCompletions(req, res);
        return;
      }

      if (method === 'POST' && pathname === '/internal/decision') {
        await handlers.handleInternalDecision(req, res);
        return;
      }

      // Fail-closed: any unknown `/internal/*` route still enforces internal auth first.
      if (pathname.startsWith('/internal/')) {
        const authDecision = auth.authorizeInternalRoute(req.headers);
        if (!authDecision.allowed) {
          sendJson(res, authDecision.status, {
            error: {
              code: authDecision.code ?? 'forbidden',
              message: authDecision.message ?? 'Forbidden',
            },
          });
          return;
        }
      }

      sendJson(res, 404, {
        error: {
          code: 'not_found',
          message: `Route ${method} ${pathname} not found`,
        },
      });
    };

    handleAsync().catch((err) => {
      const safeMsg = redact(err instanceof Error ? err.message : String(err));
      options.onLog?.(`[model-gateway] unhandled error: ${safeMsg}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: {
            code: 'internal_error',
            message: 'Internal gateway error',
          },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const baseUrlHost = config.host.includes(':') ? `[${config.host}]` : config.host;

  let closed = false;
  return {
    server,
    pool,
    host: config.host,
    port: boundPort,
    baseUrl: `http://${baseUrlHost}:${boundPort}`,
    close: async () => {
      if (closed) return;
      closed = true;
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      if (ownsPool) {
        pool.close();
      }
    },
  };
}
