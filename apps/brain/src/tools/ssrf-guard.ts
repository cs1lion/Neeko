import dns from 'node:dns/promises';
import net from 'node:net';

export interface LookupRecord {
  readonly address: string;
  readonly family: number;
}

export type LookupAllFn = (hostname: string) => Promise<readonly LookupRecord[]>;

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

function parseIpv4MappedIpv6(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted?.[1]) return dotted[1];

  const hexMatch = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMatch?.[1] && hexMatch[2]) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function isDisallowedIp(rawIp: string): boolean {
  const ip = rawIp.split('%')[0]?.trim() ?? '';
  const family = net.isIP(ip);
  if (family === 4) {
    return isDisallowedIpv4(ip);
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    const mappedV4 = parseIpv4MappedIpv6(lower);
    if (mappedV4) return isDisallowedIpv4(mappedV4);

    const firstGroup = parseInt(lower.split(':')[0] || '0', 16);
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    if ((firstGroup & 0xfe00) === 0xfc00) return true;
    if ((firstGroup & 0xffc0) === 0xfe80) return true;
    if ((firstGroup & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function assertUrlSafe(url: URL, lookupAll: LookupAllFn): Promise<void> {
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

  if (net.isIP(host) !== 0) {
    if (isDisallowedIp(host)) {
      throw new Error(`SSRF blocked private or non-public IP: ${host}`);
    }
    return;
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

export async function ssrfSafeFetch(
  rawUrl: string,
  options: SsrfSafeFetchOptions = {},
): Promise<SsrfSafeFetchResult> {
  const lookupAll: LookupAllFn =
    options.lookupAll ?? ((hostname) => dns.lookup(hostname, { all: true }));
  const fetchFn = options.fetchFn ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBodyBytes = options.maxBodyBytes ?? 512 * 1024;
  const timeoutMs = options.timeoutMs ?? 10_000;

  let currentUrl = new URL(rawUrl);
  const startedMs = Date.now();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertUrlSafe(currentUrl, lookupAll);

    const res = await fetchFn(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'user-agent': 'Neeko-Brain/0.1',
        accept: 'text/html, text/plain, application/json;q=0.9, */*;q=0.5',
        ...(options.headers ?? {}),
      },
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

  throw new Error(`Too many redirects (limit ${maxRedirects})`);
}
