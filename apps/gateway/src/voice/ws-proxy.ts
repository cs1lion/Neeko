import { EnvHttpProxyAgent, WebSocket as UndiciWebSocket, type Dispatcher } from 'undici';

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'cookie',
  'token',
]);

/**
 * Return a shallow copy of HTTP/WS headers with any credential-bearing header
 * replaced by `[REDACTED]` for safe diagnostics.
 */
export function redactAuthHeaders(
  headers: Readonly<Record<string, string | undefined>> = {},
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    safe[key] = SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) ? '[REDACTED]' : value;
  }
  return safe;
}

/**
 * Strip Bearer tokens, ibsec_/sk- keys, and explicit credential assignments from
 * error strings before logging.
 */
export function sanitizeDiagnosticError(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message || error.name
      : typeof error === 'string'
        ? error
        : 'Unknown connection error';

  return raw
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/(authorization|x-api-key|api-key|api_key|token)\s*[:=]\s*["']?[^\s,;}"']+["']?/gi, '$1=[REDACTED]')
    .replace(/\b(?:sk|ibsec|rk)_[A-Za-z0-9._-]{4,}/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9._-]{4,}/g, '[REDACTED]');
}

/**
 * Extract a non-empty diagnostic message from undici/browser WebSocket ErrorEvents
 * (`undici@8` fires `ErrorEvent` with `message === ""` and `error: TypeError`).
 */
export function extractWebSocketErrorMessage(ev: unknown, fallback: string): string {
  const rec = ev as { message?: unknown; error?: unknown } | undefined;
  const msg = typeof rec?.message === 'string' ? rec.message.trim() : '';
  if (msg) return msg;
  const err = rec?.error;
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  return fallback;
}

export function hasProxyEnv(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy);
}

export function createProxyDispatcher(
  env: Record<string, string | undefined> = process.env,
): Dispatcher | undefined {
  if (!hasProxyEnv(env)) {
    return undefined;
  }
  return new EnvHttpProxyAgent({
    httpProxy: env.HTTP_PROXY ?? env.http_proxy,
    httpsProxy: env.HTTPS_PROXY ?? env.https_proxy,
    noProxy: env.NO_PROXY ?? env.no_proxy,
  });
}

export interface ProxyWebSocketInit {
  readonly protocols?: string | string[];
  readonly headers?: Record<string, string>;
  readonly env?: Record<string, string | undefined>;
  readonly dispatcher?: Dispatcher;
}

export type ProxyWebSocketFactory = (
  url: string,
  init: ProxyWebSocketInit,
) => UndiciWebSocket;

export interface CreateProxyAwareWebSocketOptions extends ProxyWebSocketInit {
  readonly WebSocketImpl?: typeof UndiciWebSocket;
}

/**
 * Open an upstream `wss://` connection using `undici.WebSocket` + `EnvHttpProxyAgent`
 * whenever `HTTPS_PROXY`/`HTTP_PROXY` is set so InstaBox outbound proxy rules apply.
 */
export function createProxyAwareWebSocket(
  url: string,
  options: CreateProxyAwareWebSocketOptions = {},
): UndiciWebSocket {
  const dispatcher = options.dispatcher ?? createProxyDispatcher(options.env ?? process.env);
  const WsCtor = options.WebSocketImpl ?? UndiciWebSocket;
  return new WsCtor(url, {
    ...(options.protocols !== undefined ? { protocols: options.protocols } : {}),
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
    ...(dispatcher !== undefined ? { dispatcher } : {}),
  });
}
