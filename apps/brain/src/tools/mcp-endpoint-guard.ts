import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  assertUrlSafe,
  createPinnedLookup,
  type LookupAllFn,
  type LookupRecord,
} from './ssrf-guard.js';

/**
 * Endpoint safety for the remote MCP host (issue #27).
 *
 * The global `ssrf-guard.ts` policy stays untouched: `web.fetch_summary` must
 * keep blocking private/CGNAT ranges. Because a self-owned MCP host legitimately
 * lives on a Tailscale or LAN address, this guard adds an operator-maintained
 * *exact-host* allowlist in front of the same strict validation instead of
 * loosening the global rules. The allowlist only ever comes from env config
 * (never from remote/tool-controlled data), so it is a deliberate opt-in trust
 * boundary.
 *
 * All outbound MCP requests go through `createPinnedMcpFetch`: the same DNS
 * lookup that passes validation is pinned into the socket `lookup` callback,
 * so a second resolution cannot rebind to loopback/private/metadata IPs. TLS
 * still uses the URL hostname for SNI and certificate hostname verification.
 */

export interface McpEndpointGuardOptions {
  /**
   * Operator-configured exact hostnames or IPs (e.g. Tailscale IP, LAN host,
   * `127.0.0.1`). Matching is case-insensitive and trailing-dot insensitive.
   * Only exact hosts are honored; wildcard/path/credential-bearing entries are
   * ignored.
   */
  readonly allowedHosts?: ReadonlySet<string>;
  readonly lookupAll?: LookupAllFn;
}

export interface McpPinnedFetchOptions extends McpEndpointGuardOptions {
  /** Time allowed for connect + response headers per attempt (default 15s). */
  readonly responseHeaderTimeoutMs?: number;
  readonly maxRedirects?: number;
}

export interface McpEndpointResolution {
  readonly url: URL;
  readonly records: readonly LookupRecord[];
  readonly allowlisted: boolean;
}

function normalizeHost(raw: string): string {
  return raw.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '').trim();
}

function isHostAllowlisted(host: string, allowedHosts: ReadonlySet<string>): boolean {
  const normalized = normalizeHost(host);
  for (const candidate of allowedHosts) {
    const c = candidate.trim();
    if (c.length === 0) continue;
    // Never trust wildcard-ish or path-ish entries; exact hosts only.
    if (c.includes('*') || c.includes('/') || c.includes('@')) continue;
    if (normalizeHost(c) === normalized) return true;
  }
  return false;
}

function parseMcpEndpointUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid MCP endpoint URL: ${rawUrl}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported MCP endpoint protocol: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error('MCP endpoint URL must not embed credentials');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('Invalid empty MCP endpoint hostname');
  }
  return url;
}

async function defaultLookupAll(hostname: string): Promise<readonly LookupRecord[]> {
  const dns = await import('node:dns/promises');
  return dns.lookup(hostname, { all: true });
}

/**
 * Validate an MCP Streamable HTTP endpoint:
 * - always restricted to `http:` / `https:` with no embedded URL credentials;
 * - a host explicitly present in `allowedHosts` is accepted as-is (this is how
 *   a Tailscale/LAN/localhost MCP host is meant to be reachable);
 * - everything else falls back to the strict public-only `assertUrlSafe`
 *   (DNS pinned, private/CGNAT/metadata ranges blocked).
 */
export async function assertMcpEndpointSafe(
  rawUrl: string,
  options: McpEndpointGuardOptions = {},
): Promise<URL> {
  const url = parseMcpEndpointUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (options.allowedHosts && isHostAllowlisted(host, options.allowedHosts)) {
    return url;
  }
  await assertUrlSafe(url, options.lookupAll ?? defaultLookupAll);
  return url;
}

/**
 * Resolve the exact addresses an MCP request is allowed to connect to.
 * Non-allowlisted hosts run the strict public-only policy; allowlisted hosts
 * are trusted but still pinned to concrete records so the connection cannot
 * drift to a different address between resolution and connect.
 */
export async function resolveMcpEndpoint(
  rawUrl: string,
  options: McpEndpointGuardOptions = {},
): Promise<McpEndpointResolution> {
  const url = parseMcpEndpointUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');

  if (options.allowedHosts && isHostAllowlisted(host, options.allowedHosts)) {
    const family = net.isIP(host);
    if (family !== 0) {
      return { url, records: [{ address: host, family }], allowlisted: true };
    }
    const records = await (options.lookupAll ?? defaultLookupAll)(host);
    if (records.length === 0) {
      throw new Error(`DNS lookup returned no addresses for ${host}`);
    }
    return { url, records, allowlisted: true };
  }

  const records = await assertUrlSafe(url, options.lookupAll ?? defaultLookupAll);
  return { url, records, allowlisted: false };
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

interface PinnedRequestParams {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Buffer | undefined;
  readonly signal: AbortSignal | undefined;
}

function createAbortError(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

function mergeHeaders(
  base?: RequestInit['headers'],
  override?: RequestInit['headers'],
): Record<string, string> {
  const merged = new Headers(base);
  if (override) {
    new Headers(override).forEach((value, key) => {
      merged.set(key, value);
    });
  }
  const out: Record<string, string> = {};
  merged.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function stripHeaders(
  headers: Record<string, string>,
  excluded: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (excluded.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

function stripEntityHeaders(headers: Record<string, string>): Record<string, string> {
  return stripHeaders(
    headers,
    new Set(['content-type', 'content-length', 'content-encoding']),
  );
}

const CROSS_ORIGIN_STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'cookie2',
  'mcp-session-id',
]);

async function normalizeRequestBody(
  body: RequestInit['body'] | undefined,
): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  if (body instanceof ReadableStream) {
    return Buffer.from(await new Response(body).arrayBuffer());
  }
  throw new TypeError('Unsupported request body type for pinned MCP fetch');
}

/**
 * Perform one HTTP(S) request pinned to `record.address`. The socket lookup
 * returns only that validated address while `hostname` (and HTTPS `servername`)
 * remain the URL hostname, so certificate hostname verification stays enabled.
 */
function performPinnedRequest(
  url: URL,
  record: LookupRecord,
  params: PinnedRequestParams,
  responseHeaderTimeoutMs: number,
): Promise<Response> {
  const isHttps = url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
  const requestHeaders = { ...params.headers };
  if (params.body && params.body.byteLength > 0) {
    if (!Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'content-length')) {
      requestHeaders['content-length'] = String(params.body.byteLength);
    }
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let req: http.ClientRequest | undefined;

    const removeAbortListener = (): void => {
      params.signal?.removeEventListener('abort', onAbort);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      removeAbortListener();
      const err = new Error(`MCP request timed out after ${responseHeaderTimeoutMs}ms`);
      req?.destroy(err);
      reject(err);
    }, responseHeaderTimeoutMs);
    timer.unref?.();

    const onAbort = (): void => {
      req?.destroy(createAbortError(params.signal));
    };

    try {
      req = transport.request(
        {
          protocol: url.protocol,
          hostname,
          port,
          path: `${url.pathname}${url.search}`,
          method: params.method,
          agent: false,
          headers: requestHeaders,
          host: url.host,
          lookup: createPinnedLookup(record),
          ...(isHttps && net.isIP(hostname) === 0 ? { servername: hostname } : {}),
        },
        (res) => {
          if (settled) {
            res.resume();
            return;
          }
          settled = true;
          clearTimeout(timer);

          const status = res.statusCode ?? 502;
          const statusText = res.statusMessage ?? '';
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(key, item);
            } else {
              responseHeaders.append(key, value);
            }
          }

          const hasNoBody =
            params.method === 'HEAD' || status === 204 || status === 205 || status === 304;
          if (hasNoBody) {
            res.resume();
            removeAbortListener();
            resolve(new Response(null, { status, statusText, headers: responseHeaders }));
            return;
          }

          let streamEnded = false;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              res.on('data', (chunk: Buffer | string) => {
                controller.enqueue(
                  typeof chunk === 'string' ? Buffer.from(chunk) : new Uint8Array(chunk),
                );
              });
              res.on('end', () => {
                streamEnded = true;
                removeAbortListener();
                try {
                  controller.close();
                } catch {
                  // Stream already closed/cancelled.
                }
              });
              res.on('error', (err) => {
                streamEnded = true;
                removeAbortListener();
                controller.error(err);
              });
              res.on('close', () => {
                if (!streamEnded) {
                  streamEnded = true;
                  removeAbortListener();
                  try {
                    controller.error(new Error('MCP response closed before end'));
                  } catch {
                    // Stream already closed/cancelled.
                  }
                }
              });
            },
            cancel() {
              res.destroy();
            },
          });
          resolve(new Response(body, { status, statusText, headers: responseHeaders }));
        },
      );
    } catch (err) {
      settled = true;
      clearTimeout(timer);
      removeAbortListener();
      reject(err);
      return;
    }

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeAbortListener();
      reject(params.signal?.aborted ? createAbortError(params.signal) : err);
    });

    if (params.signal) {
      if (params.signal.aborted) {
        settled = true;
        clearTimeout(timer);
        req.destroy();
        reject(createAbortError(params.signal));
        return;
      }
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (params.body && params.body.byteLength > 0) {
      req.end(params.body);
    } else {
      req.end();
    }
  });
}

async function performPinnedRequestWithFallback(
  url: URL,
  records: readonly LookupRecord[],
  params: PinnedRequestParams,
  responseHeaderTimeoutMs: number,
): Promise<Response> {
  let lastError: unknown;
  for (const record of records) {
    if (params.signal?.aborted) throw createAbortError(params.signal);
    try {
      return await performPinnedRequest(url, record, params, responseHeaderTimeoutMs);
    } catch (err) {
      if (params.signal?.aborted) throw createAbortError(params.signal);
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError ?? 'MCP pinned request failed'));
}

/**
 * Fetch implementation for MCP traffic. Every request (JSON POST, SSE GET,
 * session DELETE, artifact download and each redirect hop) is validated and
 * immediately pinned to the validated DNS record.
 */
export function createPinnedMcpFetch(options: McpPinnedFetchOptions = {}): typeof fetch {
  const guardOptions: McpEndpointGuardOptions = {
    ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.lookupAll ? { lookupAll: options.lookupAll } : {}),
  };
  const responseHeaderTimeoutMs = options.responseHeaderTimeoutMs ?? 15_000;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;

  const pinnedFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const requestInput = input instanceof Request ? input : undefined;
    const rawUrl =
      input instanceof Request
        ? input.url
        : input instanceof URL
          ? input.toString()
          : input;
    let currentUrl = new URL(rawUrl);
    const redirectMode = init?.redirect ?? 'follow';
    let method = (init?.method ?? requestInput?.method ?? 'GET').toUpperCase();
    let headers = mergeHeaders(requestInput?.headers, init?.headers);
    let body: Buffer | undefined;
    if (init?.body !== undefined) {
      body = await normalizeRequestBody(init.body);
    } else if (requestInput && requestInput.body !== null) {
      body = Buffer.from(await requestInput.clone().arrayBuffer());
    }
    const signal = init?.signal ?? requestInput?.signal ?? undefined;
    let redirects = 0;

    for (;;) {
      const resolution = await resolveMcpEndpoint(currentUrl.toString(), guardOptions);
      const response = await performPinnedRequestWithFallback(
        resolution.url,
        resolution.records,
        { method, headers, body, signal },
        responseHeaderTimeoutMs,
      );

      if (!REDIRECT_STATUSES.has(response.status)) {
        return response;
      }
      if (redirectMode === 'manual') {
        return response;
      }
      if (redirectMode === 'error') {
        await response.body?.cancel().catch(() => undefined);
        throw new TypeError(`Redirect encountered with redirect mode "error" (HTTP ${response.status})`);
      }
      const location = response.headers.get('location');
      if (!location) {
        return response;
      }
      if (redirects >= maxRedirects) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`Too many MCP redirects (limit ${maxRedirects})`);
      }
      const nextUrl = new URL(location, resolution.url);
      await response.body?.cancel().catch(() => undefined);
      if (nextUrl.origin !== resolution.url.origin) {
        headers = stripHeaders(headers, CROSS_ORIGIN_STRIPPED_HEADERS);
      }
      if (
        (response.status === 303 && method !== 'HEAD') ||
        ((response.status === 301 || response.status === 302) && method === 'POST')
      ) {
        method = 'GET';
        body = undefined;
        headers = stripEntityHeaders(headers);
      }
      currentUrl = nextUrl;
      redirects += 1;
    }
  };

  return pinnedFetch;
}