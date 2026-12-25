import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export interface LookupRecord {
  readonly address: string;
  readonly family: number;
}

export type LookupAllFn = (hostname: string) => Promise<readonly LookupRecord[]>;

/**
 * Build a Node socket `lookup` callback pinned to one already-validated DNS
 * record. The socket connects to `record.address`, while the request hostname
 * (and HTTPS SNI / certificate hostname verification) stays the original name,
 * so a second DNS lookup cannot rebind to a private/loopback address.
 *
 * The callback must stay asynchronous, like `dns.lookup`: if connect() then fails
 * immediately (e.g. ENETUNREACH without an IPv6 route), a synchronous callback emits
 * the socket error before `http` attaches its handler, which crashes the process.
 */
export function createPinnedLookup(record: LookupRecord): LookupFunction {
  return (_hostname, options, callback) => {
    process.nextTick(() => {
      if (options.all) {
        callback(null, [{ address: record.address, family: record.family }]);
      } else {
        callback(null, record.address, record.family);
      }
    });
  };
}

export interface SsrfSafeFetchOptions {
  readonly lookupAll?: LookupAllFn;
  readonly fetchFn?: typeof fetch;
  readonly maxRedirects?: number;
  readonly maxBodyBytes?: number;
  readonly timeoutMs?: number;
  readonly headers?: Record<string, string>;
}

export interface SsrfSafeFetchResult {
  readonly finalUrl: string;
  readonly status: number;
  readonly contentType: string;
  readonly bodyText: string;
  readonly elapsedMs: number;
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // 224.0.0.0/4 multicast & reserved
  return false;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function expandIpv6Groups(raw: string): number[] | null {
  const lower = raw.toLowerCase();
  const doubleColonParts = lower.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = tok.split('.').map((p) => Number(p));
        if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        out.push(((v4[0]! << 8) | v4[1]!) >>> 0, ((v4[2]! << 8) | v4[3]!) >>> 0);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export function isDisallowedIp(rawIp: string): boolean {
  const ip = rawIp.split('%')[0]?.trim() ?? '';
  const family = net.isIP(ip);
  if (family === 4) {
    return isDisallowedIpv4(ip);
  }
  if (family === 6) {
    const groups = expandIpv6Groups(ip);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];

    // ::/128 (unspecified) and ::1/128 (loopback)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 <= 1) {
      return true;
    }
    // ::/96 (IPv4-compatible IPv6)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isDisallowedIpv4(groupsToIpv4(g6, g7));
    }
    // ::ffff:0:0:0/96 (SIIT IPv4-translated)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isDisallowedIpv4(groupsToIpv4(g6, g7));
    }
    // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
    if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
      return true;
    }
    // 100::/64 (Discard-Only)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
      return true;
    }
    // 2001::/32 (Teredo) and 2001:2::/48 (Benchmarking)
    if (g0 === 0x2001 && (g1 === 0 || (g1 === 2 && g2 === 0))) {
      return true;
    }
    // 2002::/16 (6to4, embeds IPv4 in g1..g2)
    if (g0 === 0x2002) {
      return true;
    }
    // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    if ((g0 & 0xffc0) === 0xfe80) return true;
    if ((g0 & 0xffc0) === 0xfec0) return true;
    if ((g0 & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

/**
 * Shared strict public-URL validation (protocol, embedded credentials, DNS
 * result pinning against private/CGNAT/metadata ranges). Exported so the MCP
 * endpoint guard can reuse the exact same policy without weakening it.
 */
export async function assertUrlSafe(
  url: URL,
  lookupAll: LookupAllFn,
): Promise<readonly LookupRecord[]> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`SSRF blocked unsupported protocol: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error('SSRF blocked URL with embedded credentials');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('Invalid empty URL hostname');
  }

  const ipFamily = net.isIP(host);
  if (ipFamily !== 0) {
    if (isDisallowedIp(host)) {
      throw new Error(`SSRF blocked private or non-public IP: ${host}`);
    }
    return [{ address: host, family: ipFamily }];
  }

  const records = await lookupAll(host);
  if (records.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${host}`);
  }
  for (const rec of records) {
    if (isDisallowedIp(rec.address)) {
      throw new Error(`SSRF blocked private/non-public DNS address ${rec.address} for ${host}`);
    }
  }
  return records;
}

async function readBoundedBody(res: Response, maxBodyBytes: number): Promise<string> {
  const contentLength = res.headers.get('content-length');
  if (contentLength && Number(contentLength) > maxBodyBytes) {
    throw new Error(`Response body exceeds ${maxBodyBytes} byte limit`);
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBodyBytes) {
      throw new Error(`Response body exceeds ${maxBodyBytes} byte limit`);
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response body exceeds ${maxBodyBytes} byte limit`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * Direct HTTP/HTTPS request pinned to the already-validated DNS record so a
 * second lookup cannot rebind to loopback/private/metadata IPs (TOCTOU) and
 * environment HTTP(S)_PROXY variables are bypassed.
 */
async function pinnedDirectRequest(
  url: URL,
  pinned: LookupRecord,
  options: {
    readonly headers: Record<string, string>;
    readonly timeoutMs: number;
    readonly maxBodyBytes: number;
  },
): Promise<{
  readonly status: number;
  readonly location: string | null;
  readonly contentType: string;
  readonly bodyText: string;
}> {
  const isHttps = url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const hostHeader = url.host;
  const servername = url.hostname.replace(/^\[|\]$/g, '');

  return new Promise((resolve, reject) => {
    let settled = false;
    let req: http.ClientRequest | undefined;
    let activeRes: http.IncomingMessage | undefined;

    const timer = setTimeout(() => {
      const err = new Error(`SSRF request timed out after ${options.timeoutMs}ms`);
      finish(err, undefined, true);
    }, options.timeoutMs);

    const finish = (
      err: Error | null,
      value?: Awaited<ReturnType<typeof pinnedDirectRequest>>,
      destroyTransport = false,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (destroyTransport) {
        activeRes?.destroy(err ?? undefined);
        req?.destroy(err ?? undefined);
      }
      if (err) reject(err);
      else if (value) resolve(value);
    };

    try {
      req = transport.request(
        {
          protocol: url.protocol,
          hostname: servername,
          port: url.port ? Number(url.port) : isHttps ? 443 : 80,
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          agent: false,
          headers: {
            host: hostHeader,
            ...options.headers,
          },
          lookup: createPinnedLookup(pinned),
          ...(isHttps && net.isIP(servername) === 0 ? { servername } : {}),
        },
        (res) => {
          if (settled) {
            res.on('error', () => {});
            res.destroy();
            return;
          }
          activeRes = res;
          res.on('error', (err) => finish(err));

          const status = res.statusCode ?? 0;
          const rawLoc = res.headers.location;
          const location =
            typeof rawLoc === 'string' ? rawLoc : Array.isArray(rawLoc) ? (rawLoc[0] ?? null) : null;
          const contentType =
            typeof res.headers['content-type'] === 'string'
              ? res.headers['content-type']
              : 'text/plain';

          if (status >= 300 && status < 400) {
            // Redirects are handled from headers alone. Destroy the transport instead of
            // draining an untrusted body so a stalled redirect body cannot pin the socket.
            finish(null, { status, location, contentType, bodyText: '' }, true);
            return;
          }

          const contentLength = res.headers['content-length'];
          if (contentLength && Number(contentLength) > options.maxBodyBytes) {
            res.destroy();
            finish(new Error(`Response body exceeds ${options.maxBodyBytes} byte limit`));
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.byteLength;
            if (total > options.maxBodyBytes) {
              res.destroy();
              finish(new Error(`Response body exceeds ${options.maxBodyBytes} byte limit`));
              return;
            }
            chunks.push(buf);
          });
          res.on('end', () => {
            finish(null, {
              status,
              location,
              contentType,
              bodyText: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );
      req.on('error', (err) => finish(err));
      req.end();
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)), undefined, true);
      return;
    }
  });
}

export async function ssrfSafeFetch(
  rawUrl: string,
  options: SsrfSafeFetchOptions = {},
): Promise<SsrfSafeFetchResult> {
  const lookupAll: LookupAllFn =
    options.lookupAll ?? ((hostname) => dns.lookup(hostname, { all: true }));
  const customFetchFn = options.fetchFn;
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBodyBytes = options.maxBodyBytes ?? 512 * 1024;
  const timeoutMs = options.timeoutMs ?? 10_000;

  let currentUrl = new URL(rawUrl);
  const startedMs = Date.now();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const records = await assertUrlSafe(currentUrl, lookupAll);
    const requestHeaders = {
      'user-agent': 'Neeko-Brain/0.1',
      accept: 'text/html, text/plain, application/json;q=0.9, */*;q=0.5',
      ...(options.headers ?? {}),
    };

    if (customFetchFn) {
      const res = await customFetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: requestHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(`Redirect HTTP ${res.status} missing Location header`);
        }
        if (hop >= maxRedirects) {
          throw new Error(`Too many redirects (limit ${maxRedirects})`);
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }

      const bodyText = await readBoundedBody(res, maxBodyBytes);
      return {
        finalUrl: currentUrl.toString(),
        status: res.status,
        contentType: res.headers.get('content-type') ?? 'text/plain',
        bodyText,
        elapsedMs: Date.now() - startedMs,
      };
    }

    let pinnedRes: Awaited<ReturnType<typeof pinnedDirectRequest>> | null = null;
    let lastErr: unknown = null;
    for (const record of records) {
      try {
        pinnedRes = await pinnedDirectRequest(currentUrl, record, {
          headers: requestHeaders,
          timeoutMs,
          maxBodyBytes,
        });
        break;
      } catch (err) {
        lastErr = err;
        if (err instanceof Error && err.message.includes('Response body exceeds')) {
          throw err;
        }
      }
    }
    if (!pinnedRes) {
      throw lastErr instanceof Error ? lastErr : new Error('SSRF pinned request failed');
    }

    if (pinnedRes.status >= 300 && pinnedRes.status < 400) {
      if (!pinnedRes.location) {
        throw new Error(`Redirect HTTP ${pinnedRes.status} missing Location header`);
      }
      if (hop >= maxRedirects) {
        throw new Error(`Too many redirects (limit ${maxRedirects})`);
      }
      currentUrl = new URL(pinnedRes.location, currentUrl);
      continue;
    }

    return {
      finalUrl: currentUrl.toString(),
      status: pinnedRes.status,
      contentType: pinnedRes.contentType,
      bodyText: pinnedRes.bodyText,
      elapsedMs: Date.now() - startedMs,
    };
  }

  throw new Error(`Too many redirects (limit ${maxRedirects})`);
}
