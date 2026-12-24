import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Social-account governance for the browser execution domain (Phase 5, #43).
 *
 * The persistent `browser_profile` (logged-in social accounts) is the most
 * sensitive asset on the whole mcp-host, so this module enforces a three-tier
 * policy **in code** — the container-level isolation in
 * `deploy/mcp-host/docker-compose.yml` is only the second line of defence:
 *
 *   Tier 0  read-only            → auto-allow
 *   Tier 1  outward social change → always `need_approval` (riskLevel: high)
 *   Tier 2  forbidden outright    → hard-block, even with an approval
 *
 * Tier 2 exists because an injected page could otherwise talk the agent into
 * probing the intranet (`127.0.0.1:4200` is the MCP control plane itself!) or
 * exfiltrating the session cookies of Neeko's social accounts.
 */

export const READ_ONLY_BROWSER_ACTIONS = [
  'navigate',
  'extract_text',
  'snapshot',
  'screenshot',
  'scroll',
  'read_feed',
] as const;

export const APPROVAL_BROWSER_ACTIONS = [
  'post',
  'reply',
  'comment',
  'like',
  'follow',
  'send_dm',
  'submit_form',
  'upload_file',
  'click_mutating',
] as const;

export const BLOCKED_BROWSER_ACTIONS = [
  'export_cookies',
  'change_account_security',
] as const;

export type BrowserStepAction =
  | (typeof READ_ONLY_BROWSER_ACTIONS)[number]
  | (typeof APPROVAL_BROWSER_ACTIONS)[number]
  | (typeof BLOCKED_BROWSER_ACTIONS)[number];

export type BrowserActionTier = 'read_only' | 'requires_approval' | 'blocked';

const READ_ONLY_SET: ReadonlySet<string> = new Set(READ_ONLY_BROWSER_ACTIONS);
const APPROVAL_SET: ReadonlySet<string> = new Set(APPROVAL_BROWSER_ACTIONS);
const BLOCKED_SET: ReadonlySet<string> = new Set(BLOCKED_BROWSER_ACTIONS);

/**
 * Classify one browser step. Unknown action names are fail-closed (`blocked`)
 * so a new step type can never slip through un-reviewed.
 */
export function classifyBrowserAction(action: string): BrowserActionTier {
  if (READ_ONLY_SET.has(action)) return 'read_only';
  if (APPROVAL_SET.has(action)) return 'requires_approval';
  if (BLOCKED_SET.has(action)) return 'blocked';
  return 'blocked';
}

// -----------------------------------------------------------------------------
// URL safety (intranet / metadata / pseudo-scheme hard block)
// -----------------------------------------------------------------------------

const PRIVATE_IPV4_PATTERNS: ReadonlyArray<(a: number, b: number) => boolean> = [
  (a) => a === 0, // 0.0.0.0/8
  (a) => a === 10, // 10.0.0.0/8
  (a, b) => a === 100 && b >= 64 && b <= 127, // 100.64.0.0/10 CGNAT (Tailscale)
  (a) => a === 127, // loopback
  (a, b) => a === 169 && b === 254, // link-local + cloud metadata 169.254.169.254
  (a, b) => a === 172 && b >= 16 && b <= 31, // 172.16.0.0/12
  (a, b) => a === 192 && b === 168, // 192.168.0.0/16
  (a, b) => a === 198 && (b === 18 || b === 19), // benchmarking
  (a) => a >= 224, // multicast/reserved
];

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true; // malformed => treat as unsafe
  }
  const [a, b] = parts as [number, number, number, number];
  return PRIVATE_IPV4_PATTERNS.some((test) => test(a, b));
}

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
]);

function isPrivateIpv6(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() ?? '';
  if (!ip) return true;
  // ::1 loopback and :: unspecified
  if (ip === '::1' || ip === '::') return true;
  // IPv4-mapped / -compatible: the WHATWG URL parser normalizes
  // `::ffff:127.0.0.1` into the hex form `::ffff:7f00:1`, so re-derive the
  // embedded IPv4 from the last two groups generically.
  const embedded = embeddedIpv4InV6(ip);
  if (embedded) return isPrivateIpv4(embedded);
  // ULA fc00::/7 and link-local fe80::/10
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
  return net.isIP(ip) === 0; // unparsable => unsafe
}

function embeddedIpv4InV6(ip: string): string | null {
  // Covers ::a.b.c.d, ::ffff:a.b.c.d (literal) and their hex-group forms
  // ::h1:h2 / ::ffff:h1:h2 after URL normalization.
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (mapped) {
    const hi = parseInt(mapped[1]!, 16);
    const lo = parseInt(mapped[2]!, 16);
    if (Number.isFinite(hi) && Number.isFinite(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  const dotted = /^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  return dotted?.[1] ?? null;
}

/** Account-security paths an injected page must never drive. */
const SENSITIVE_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /\/settings\/password/i,
  /\/settings\/security/i,
  /\/settings\/sessions?/i,
  /\/account\/security/i,
  /\/account\/password/i,
  /\/security\/2fa/i,
  /\/2fa\b/i,
  /\/two-factor/i,
  /\/passkeys?/i,
  /\/email\/change/i,
  /\/change-?email/i,
  /\/deactivate/i,
  /\/delete-?account/i,
  /\/logout/i,
  /\/sign_?out/i,
];

export type BrowserSelectorPurpose = 'extract' | 'mutate';

/** Password/credential field selectors that must never be read for extract_text. */
const CREDENTIAL_SELECTOR_PATTERNS: ReadonlyArray<RegExp> = [
  /type\s*=\s*["']?password\b/i,
  /autocomplete\s*=\s*["']?(?:current-password|new-password)\b/i,
  /\[[^\]]*\b(?:type|name|id|autocomplete)\b[^\]]*password/i,
];

/** High-risk account-security controls that must never be clicked through mutate. */
const ACCOUNT_SECURITY_SELECTOR_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:delete|close|remove|terminate)[-_\s]?account/i,
  /account[-_\s]?(?:delete|deletion|close|removal|terminate)/i,
  /deactivate/i,
  /(?:change|reset|update|set|modify)[-_\s]?password/i,
  /(?:^|[^a-z0-9])password(?:$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:2fa|mfa|two[-_\s]?factor|twofactor)(?:$|[^a-z0-9])/i,
  /log[-_\s]?out|sign[-_\s]?out/i,
  /account[-_\s]?security|security[-_\s]?(?:settings|center)|passkeys?|change[-_\s]?email|login[-_\s]?email/i,
];

/**
 * High-risk selector guard (AUD-23). This is a minimal, lexical block for
 * obviously credential-reading or account-security-mutating selectors; normal
 * page selectors and submit buttons (e.g. `[data-neeko-submit]`) stay allowed.
 */
export function assertBrowserSelectorSafe(
  selector: string,
  purpose: BrowserSelectorPurpose,
): void {
  const patterns =
    purpose === 'extract' ? CREDENTIAL_SELECTOR_PATTERNS : ACCOUNT_SECURITY_SELECTOR_PATTERNS;
  for (const pattern of patterns) {
    if (pattern.test(selector)) {
      throw new Error(
        `Browser selector blocked by policy (${purpose}): ${selector.slice(0, 120)}`,
      );
    }
  }
}

const MAX_PERCENT_DECODE_PASSES = 8;
const DISALLOWED_BROWSER_PATH_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function assertNoBrowserPathControlChars(decoded: string, rawPath: string): string {
  if (DISALLOWED_BROWSER_PATH_CONTROL_CHARS.test(decoded)) {
    throw new Error(`Browser URL contains disallowed ASCII control characters: ${rawPath}`);
  }
  return decoded;
}

/**
 * Decode percent-encoding for path/account-security checks (AUD-23). Compatible
 * with repeated encoding (`%2573` -> `%73` -> `s`), and fail-closed on invalid
 * percent sequences, excessive nesting, or decoded ASCII control characters.
 */
function decodeBrowserPathForPolicy(rawPath: string): string {
  let decoded = rawPath;
  for (let pass = 0; pass < MAX_PERCENT_DECODE_PASSES; pass += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      throw new Error(`Browser URL contains an invalid percent-encoding: ${rawPath}`);
    }
    if (next === decoded) {
      return assertNoBrowserPathControlChars(next, rawPath);
    }
    decoded = next;
  }
  let extra: string;
  try {
    extra = decodeURIComponent(decoded);
  } catch {
    throw new Error(`Browser URL contains an invalid percent-encoding: ${rawPath}`);
  }
  if (extra !== decoded) {
    throw new Error(`Browser URL contains excessively nested percent-encoding: ${rawPath}`);
  }
  return assertNoBrowserPathControlChars(decoded, rawPath);
}

export type BrowserPinnedTarget = {
  readonly url: URL;
  readonly host: string;
  readonly port: number;
  readonly address: string;
  readonly family: 4 | 6;
};

export function effectiveBrowserUrlPort(url: URL): number {
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Browser URL has an invalid port: ${url.port}`);
    }
    return port;
  }
  return url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80;
}

export interface BrowserDnsLookupRecord {
  readonly address: string;
  readonly family: number;
}

export type BrowserDnsLookupAllFn = (
  hostname: string,
) => Promise<readonly BrowserDnsLookupRecord[]>;

export interface BrowserUrlGuardOptions {
  readonly allowedDomains?: ReadonlySet<string>;
  readonly lookupAll?: BrowserDnsLookupAllFn;
}

const LOCAL_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'] as const;

export function isDisallowedBrowserIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').split('%')[0]?.trim() ?? '';
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function matchesAllowedDomain(host: string, allowedDomains: ReadonlySet<string>): boolean {
  const normalized = normalizeHost(host);
  for (const entry of allowedDomains) {
    const candidate = normalizeHost(entry.trim());
    if (candidate.length === 0 || candidate.includes('*') || candidate.includes('/')) continue;
    if (normalized === candidate) return true;
    // Sub-domains only (`.domain`), never a suffix match like `evil-x.com`.
    if (normalized.endsWith(`.${candidate}`)) return true;
  }
  return false;
}

/**
 * Validate a browser target URL: http(s) only, no embedded credentials, no
 * private/metadata address, no account-security path, and (optionally) only
 * operator-allowlisted domains plus their sub-domains.
 */
export function assertBrowserUrlSafe(
  rawUrl: string,
  options: BrowserUrlGuardOptions = {},
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Browser URL is not parseable: ${rawUrl}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Browser URL scheme is not allowed: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error('Browser URL must not embed credentials');
  }

  const host = normalizeHost(url.hostname);
  if (!host) {
    throw new Error('Browser URL has an empty hostname');
  }
  if (
    LOCAL_HOSTNAMES.has(host) ||
    LOCAL_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new Error(`Browser URL targets a local host: ${host}`);
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 0 && !host.includes('.')) {
    throw new Error(`Browser URL targets a single-label internal host: ${host}`);
  }
  if (ipVersion === 4 && isPrivateIpv4(host)) {
    throw new Error(`Browser URL targets a private/non-public IP: ${host}`);
  }
  if (ipVersion === 6 && isPrivateIpv6(host)) {
    throw new Error(`Browser URL targets a private/non-public IPv6 address: ${host}`);
  }

  const decodedPathname = decodeBrowserPathForPolicy(url.pathname);
  const decodedHash = url.hash.length > 0 ? decodeBrowserPathForPolicy(url.hash) : '';
  for (const pattern of SENSITIVE_PATH_PATTERNS) {
    if (pattern.test(decodedPathname)) {
      throw new Error(`Browser URL targets an account-security path: ${decodedPathname}`);
    }
    if (decodedHash.length > 0 && pattern.test(decodedHash)) {
      throw new Error(`Browser URL targets an account-security path: ${decodedHash}`);
    }
  }

  if (options.allowedDomains && options.allowedDomains.size > 0) {
    if (!matchesAllowedDomain(host, options.allowedDomains)) {
      throw new Error(`Browser URL host is not in NEEKO_BROWSER_ALLOWED_DOMAINS: ${host}`);
    }
  }

  return url;
}

async function assertBrowserHostDnsSafe(
  host: string,
  options: BrowserUrlGuardOptions,
): Promise<void> {
  if (net.isIP(host) !== 0) {
    return;
  }
  const lookupAll: BrowserDnsLookupAllFn =
    options.lookupAll ?? ((hostname) => dns.lookup(hostname, { all: true }));
  const records = await lookupAll(host);
  if (records.length === 0) {
    throw new Error(`Browser URL DNS lookup returned no addresses for ${host}`);
  }
  for (const rec of records) {
    if (isDisallowedBrowserIp(rec.address)) {
      throw new Error(
        `Browser URL resolved to private/non-public IP ${rec.address} for ${host}`,
      );
    }
  }
}

/**
 * Resolve a validated browser URL to ONE pinned IP address (T5 step 2).
 *
 * The URL guard runs first (including account-security path/hash and domain
 * allowlist checks), then DNS is resolved exactly once and every answer must be
 * public. Callers must dial the returned `address` literal instead of the
 * hostname so a DNS rebinding between validation and connect cannot redirect
 * the connection to an internal address.
 */
export async function resolveBrowserUrlPinned(
  rawUrl: string,
  options: BrowserUrlGuardOptions = {},
): Promise<BrowserPinnedTarget> {
  const url = assertBrowserUrlSafe(rawUrl, options);
  const host = normalizeHost(url.hostname);
  const port = effectiveBrowserUrlPort(url);
  const literalFamily = net.isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    return { url, host, port, address: host, family: literalFamily };
  }

  const lookupAll: BrowserDnsLookupAllFn =
    options.lookupAll ?? ((hostname) => dns.lookup(hostname, { all: true }));
  const records = await lookupAll(host);
  if (records.length === 0) {
    throw new Error(`Browser URL DNS lookup returned no addresses for ${host}`);
  }
  let first: { address: string; family: 4 | 6 } | undefined;
  for (const rec of records) {
    const address = rec.address.trim().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
    const family = net.isIP(address);
    if (isDisallowedBrowserIp(address) || (family !== 4 && family !== 6)) {
      throw new Error(
        `Browser URL resolved to private/non-public IP ${rec.address} for ${host}`,
      );
    }
    if (!first) first = { address, family };
  }
  if (!first) {
    throw new Error(`Browser URL DNS lookup returned no usable addresses for ${host}`);
  }
  return { url, host, port, address: first.address, family: first.family };
}

/**
 * Async browser URL guard that enforces all lexical rules from
 * `assertBrowserUrlSafe()` and additionally resolves DNS records to reject
 * public-looking domains (e.g. `127.0.0.1.nip.io` or internal aliases) that
 * point to loopback, RFC1918, CGNAT, link-local, or cloud metadata IPs.
 */
export async function assertBrowserUrlSafeWithDns(
  rawUrl: string,
  options: BrowserUrlGuardOptions = {},
): Promise<URL> {
  const url = assertBrowserUrlSafe(rawUrl, options);
  await assertBrowserHostDnsSafe(normalizeHost(url.hostname), options);
  return url;
}

/**
 * WebSocket variant of `assertBrowserUrlSafe()`: accepts only `ws:`/`wss:` and
 * maps them to `http:`/`https:` before delegating, so credentials, local hosts,
 * private IPs, account-security paths, domain allowlist and DNS rules are
 * byte-for-byte the same rules used for page navigation and HTTP requests.
 */
export function assertBrowserWebSocketUrlSafe(
  rawUrl: string,
  options: BrowserUrlGuardOptions = {},
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Browser URL is not parseable: ${rawUrl}`);
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error(`Browser WebSocket URL scheme is not allowed: ${url.protocol}`);
  }
  const httpEquivalent = new URL(url.toString());
  httpEquivalent.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  assertBrowserUrlSafe(httpEquivalent.toString(), options);
  return url;
}

export async function assertBrowserWebSocketUrlSafeWithDns(
  rawUrl: string,
  options: BrowserUrlGuardOptions = {},
): Promise<URL> {
  const url = assertBrowserWebSocketUrlSafe(rawUrl, options);
  await assertBrowserHostDnsSafe(normalizeHost(url.hostname), options);
  return url;
}

// -----------------------------------------------------------------------------
// Approval request shaping (Tier 1 preview)
// -----------------------------------------------------------------------------

export interface BrowserApprovalPreview {
  readonly actionType: string;
  readonly target: string;
  readonly summary: string;
  readonly riskLevel: 'high';
  readonly payload: {
    readonly action: string;
    readonly url: string | null;
    readonly targetLabel: string | null;
    readonly textPreview: string | null;
  };
}

const TEXT_PREVIEW_CHARS = 300;

/**
 * Build the DeferredApproval payload for a Tier 1 action: the owner must see
 * the destination platform/URL and the full draft preview before anything is
 * published on their behalf.
 */
export function buildBrowserApprovalPreview(params: {
  action: string;
  currentUrl: string | null;
  targetLabel?: string;
  text?: string;
}): BrowserApprovalPreview {
  const textPreview =
    typeof params.text === 'string' && params.text.length > 0
      ? params.text.slice(0, TEXT_PREVIEW_CHARS)
      : null;
  const where = params.targetLabel ?? params.currentUrl ?? 'unknown target';
  return {
    actionType: `browser.${params.action}`,
    target: where,
    summary:
      textPreview !== null
        ? `即将在 ${where} 执行 ${params.action}：${textPreview}`
        : `即将在 ${where} 执行社交操作 ${params.action}`,
    riskLevel: 'high',
    payload: {
      action: params.action,
      url: params.currentUrl,
      targetLabel: params.targetLabel ?? null,
      textPreview,
    },
  };
}