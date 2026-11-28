import { assertUrlSafe, type LookupAllFn } from './ssrf-guard.js';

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

  if (options.allowedHosts && isHostAllowlisted(host, options.allowedHosts)) {
    return url;
  }

  if (options.lookupAll) {
    await assertUrlSafe(url, options.lookupAll);
  } else {
    const dns = await import('node:dns/promises');
    await assertUrlSafe(url, (hostname) => dns.lookup(hostname, { all: true }));
  }
  return url;
}
