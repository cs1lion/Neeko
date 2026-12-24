import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {
  buildModelPoolConfigFromEnv,
  type CredentialProvider,
  type ModelCapability,
  type ModelPoolConfig,
  type ModelTransport,
  type PoolCredentialConfig,
  type PoolProfileEntry,
} from '@neeko/model-pool';

export const DEFAULT_MODEL_GATEWAY_HOST = '127.0.0.1';
export const DEFAULT_MODEL_GATEWAY_PORT = 4102;
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;
export const DEFAULT_CHAT_TOTAL_DEADLINE_MS = 45_000;
export const DEFAULT_CHAT_MAX_ATTEMPTS = 6;
export const DEFAULT_RPM_WAIT_BUDGET_MS = 1_500;
export const DEFAULT_DECISION_DEADLINE_MS = 220;
export const DEFAULT_DECISION_MAX_ATTEMPTS = 2;
export const DEFAULT_PROXY_ALLOWED_PROFILES: readonly string[] = ['coding'];

export const DEV_DEFAULT_INTERNAL_TOKEN = 'neeko-local-dev-internal-token';

export interface ModelGatewayConfig {
  readonly host: string;
  readonly extraHosts: readonly string[];
  readonly port: number;
  readonly internalToken: string;
  readonly proxyToken: string;
  readonly proxyAllowedProfiles: ReadonlySet<string>;
  readonly dbPath: string;
  readonly maxBodyBytes: number;
  readonly chatTimeoutMs: number;
  readonly chatTotalDeadlineMs: number;
  readonly chatMaxAttempts: number;
  readonly rpmWaitBudgetMs: number;
  readonly decisionDeadlineMs: number;
  readonly decisionMaxAttempts: number;
  readonly poolConfig: ModelPoolConfig;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface LoadModelGatewayConfigOptions {
  /** Default directory for `model-pool.sqlite` when `NEEKO_MODEL_POOL_DB_PATH` is unset. */
  readonly defaultDataDir?: string;
  /**
   * When true (CLI/main entrypoint), falls back to a dev-only internal token
   * outside `NODE_ENV=production`. Library callers default to fail-closed (`false`).
   */
  readonly allowDevDefaultInternalToken?: boolean;
}

const VALID_CAPABILITIES = new Set<ModelCapability>([
  'text.reason',
  'audio.transcribe',
  'tts',
  'embedding',
  'live.voice',
  'live.translate',
  'live.transcribe',
  'decision',
  'aqa',
  'vision',
  'robotics',
]);

const VALID_TRANSPORTS = new Set<ModelTransport>([
  'google-openai-compat',
  'google-decisions',
  'google-tts',
  'google-embedding',
  'google-live',
  'google-aqa',
  'openai-compat',
]);

const VALID_PROVIDERS = new Set<CredentialProvider>(['google', 'openai-compatible']);

const PROFILE_ALIAS_TO_LOGICAL: Readonly<Record<string, string>> = {
  coding: 'coding',
  'neeko/coding': 'coding',
  'neeko-coding': 'coding',
  'text.reason': 'text.reason',
  'neeko/text.reason': 'text.reason',
  'neeko/default': 'text.reason',
  default: 'text.reason',
  auto: 'text.reason',
  mind: 'mind',
  'neeko/mind': 'mind',
  dreaming: 'dreaming',
  'neeko/dreaming': 'dreaming',
  vision: 'vision',
  'neeko/vision': 'vision',
  decision: 'decision',
  'neeko/decision': 'decision',
  'audio.transcribe': 'audio.transcribe',
  'neeko/audio.transcribe': 'audio.transcribe',
  robotics: 'robotics',
  'neeko/robotics': 'robotics',
};

const LOGICAL_PROFILE_TO_CAPABILITY: Readonly<Record<string, ModelCapability>> = {
  coding: 'text.reason',
  mind: 'text.reason',
  dreaming: 'text.reason',
  'text.reason': 'text.reason',
  vision: 'vision',
  decision: 'decision',
  'audio.transcribe': 'audio.transcribe',
  robotics: 'robotics',
};

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Splits a comma-separated host list, trims entries, drops empties, and
 * de-duplicates while preserving first-seen order.
 */
export function parseHostList(raw: string | undefined): readonly string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Fail-closed bind-address policy for the gateway (:4102).
 *
 * Allowed IP literals:
 * - IPv4 loopback 127.0.0.0/8, RFC1918 (10/8, 172.16/12, 192.168/16),
 *   Tailscale CGNAT 100.64.0.0/10, link-local 169.254.0.0/16.
 * - IPv6 loopback ::1/128, ULA fc00::/7, link-local fe80::/10, and
 *   IPv4-mapped addresses embedded in the ranges above.
 *
 * Rejected: wildcard 0.0.0.0/8 and ::/128, public/global unicast, multicast,
 * reserved/test-net ranges, non-canonical IPv4 spellings (integer, octal,
 * hexadecimal, abbreviated forms), hostnames/domains, and IPv6 zone IDs.
 * Only canonical IP literals are accepted; the actual bound address is
 * verified again after listen() in server.ts.
 */
function isAllowedBindIpv4(raw: string): boolean {
  const parts = raw.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return false; // 0.0.0.0/8 wildcard
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  if (a === 169 && b === 254) return true; // link-local
  // 192.0.0.0/24, 198.18.0.0/15, 224.0.0.0/4 multicast/reserved and all
  // public/global unicast addresses are rejected.
  return false;
}

function expandIpv6Groups(raw: string): number[] | null {
  const lower = raw.toLowerCase().split('%')[0] ?? '';
  const doubleColonParts = lower.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (tok.includes('.')) {
        if (out.length !== 6) return null;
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

function isAllowedBindIpv6(raw: string): boolean {
  const groups = expandIpv6Groups(raw);
  if (!groups) return false;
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
  // ::ffff:a.b.c.d (IPv4-mapped): classify the embedded v4 address.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isAllowedBindIpv4(`${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`);
  }
  // ::/128 unspecified rejected; ::1/128 loopback allowed.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
    return g7 === 1;
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  // Global unicast, multicast ff00::/8, deprecated site-local fec0::/10,
  // Teredo, 6to4, NAT64, etc. rejected.
  return false;
}

/**
 * Strictly parse a canonical IP literal (no hostnames, no zone IDs).
 *
 * IPv4 must be four decimal octets with no leading zeros (except "0").
 * IPv6 must already be in the lowercase compressed form produced by the WHATWG
 * URL parser (e.g. `::1`, `fd00::1`, `::ffff:7f00:1`). Anything the OS resolver
 * might reinterpret (e.g. `0`, `0x0`, `127.1`, `2130706433`, `0177.0.0.1`) is
 * rejected before listen().
 */
export function canonicalizeBindIpLiteral(host: string): string | null {
  if (host.length === 0 || host !== host.trim() || host.includes('%')) return null;

  const family = net.isIP(host);
  if (family === 4) {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    if (parts.some((p) => !/^(?:0|[1-9]\d{0,2})$/.test(p))) return null;
    if (parts.some((p) => Number(p) > 255)) return null;
    return host;
  }
  if (family === 6) {
    try {
      const canonical = new URL(`http://[${host}]`).hostname;
      return canonical === `[${host}]` ? host : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Validates a gateway bind address (primary host or `EXTRA_HOSTS` entry).
 * Throws a descriptive `Error` for wildcard, public/global unicast, malformed
 * IP literals, or any hostname/domain input.
 */
export function assertAllowedBindHost(host: string, source: string): void {
  const canonical = canonicalizeBindIpLiteral(host);
  if (canonical === null) {
    throw new Error(
      `Invalid bind host "${host}" in ${source}: only canonical IP literals are allowed ` +
        '(IPv4 dotted-quad without leading zeros, or canonical IPv6); hostnames/domains are not allowed',
    );
  }
  const family = net.isIP(canonical);
  if (family === 4) {
    if (!isAllowedBindIpv4(canonical)) {
      throw new Error(
        `Invalid bind host "${host}" in ${source}: public/global or wildcard IPv4 is not allowed; ` +
          'loopback, RFC1918, Tailscale CGNAT (100.64.0.0/10) and link-local only',
      );
    }
    return;
  }
  if (family === 6) {
    if (!isAllowedBindIpv6(canonical)) {
      throw new Error(
        `Invalid bind host "${host}" in ${source}: global/public IPv6 or wildcard :: is not allowed; ` +
          'loopback, ULA (fc00::/7) and link-local (fe80::/10) only',
      );
    }
    return;
  }
  throw new Error(`Invalid bind host "${host}" in ${source}: unsupported IP literal`);
}

/**
 * Defense in depth: after the OS accepts listen(), confirm the socket actually
 * bound the canonical address requested (not 0.0.0.0/::, a different family,
 * or an unexpected address).
 */
/**
 * Normalize the address reported by `server.address()` for comparison.
 * Some Node/libuv combinations report IPv4-mapped addresses in dotted form
 * (`::ffff:127.0.0.1`) even when the requested bind literal was the canonical
 * WHATWG form (`::ffff:7f00:1`); compare them semantically via the URL parser.
 */
function normalizeActualBoundAddress(address: string): string | null {
  const direct = canonicalizeBindIpLiteral(address);
  if (direct !== null) return direct;
  const mapped = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(address);
  if (!mapped) return null;
  if (mapped.slice(1).some((octet) => !/^(?:0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255)) {
    return null;
  }
  try {
    return new URL(`http://[${address}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

export function assertBoundAddressMatches(
  actual: { readonly address: string; readonly family: string } | string | null | undefined,
  expectedHost: string,
  source: string,
): void {
  if (!actual || typeof actual === 'string') {
    throw new Error(`Invalid bind result for "${expectedHost}" in ${source}: socket has no address`);
  }
  const expected = canonicalizeBindIpLiteral(expectedHost);
  const actualCanonical = normalizeActualBoundAddress(actual.address);
  const expectedFamily = expected ? `IPv${net.isIP(expected)}` : '';
  if (!expected || !actualCanonical || actualCanonical !== expected || actual.family !== expectedFamily) {
    throw new Error(
      `Invalid bind result for "${expectedHost}" in ${source}: socket bound ` +
        `${actual.address} (${actual.family})`,
    );
  }
}

export function parseProxyAllowedProfiles(raw: string | undefined): ReadonlySet<string> {
  if (!raw || !raw.trim()) {
    return new Set(DEFAULT_PROXY_ALLOWED_PROFILES);
  }
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry !== 'decision');
  return new Set(parsed);
}

/**
 * Resolves the logical profile name (used for proxy allowlist authorization)
 * and the underlying `ModelPool` capability from the `x-neeko-profile` header
 * or a profile alias in the JSON `model` field.
 */
export function resolveChatProfile(
  profileHeader: string | undefined,
  requestedModel: string | undefined,
): {
  readonly logicalProfile: string;
  readonly poolCapability: ModelCapability | null;
  readonly isModelAlias: boolean;
} {
  const headerTrimmed = profileHeader?.trim().toLowerCase() ?? '';
  if (headerTrimmed.length > 0) {
    const logical = PROFILE_ALIAS_TO_LOGICAL[headerTrimmed] ?? headerTrimmed;
    const modelTrimmed = requestedModel?.trim().toLowerCase() ?? '';
    return {
      logicalProfile: logical,
      poolCapability: LOGICAL_PROFILE_TO_CAPABILITY[logical] ?? null,
      isModelAlias: modelTrimmed.length === 0 || Object.hasOwn(PROFILE_ALIAS_TO_LOGICAL, modelTrimmed),
    };
  }

  const modelTrimmed = requestedModel?.trim().toLowerCase() ?? '';
  if (modelTrimmed.length > 0 && Object.hasOwn(PROFILE_ALIAS_TO_LOGICAL, modelTrimmed)) {
    const logical = PROFILE_ALIAS_TO_LOGICAL[modelTrimmed]!;
    return {
      logicalProfile: logical,
      poolCapability: LOGICAL_PROFILE_TO_CAPABILITY[logical] ?? null,
      isModelAlias: true,
    };
  }

  return {
    logicalProfile: 'text.reason',
    poolCapability: 'text.reason',
    isModelAlias: modelTrimmed.length === 0,
  };
}

/**
 * Validates and loads an optional secret-free JSON `ModelPoolConfig` file
 * (references env var names only, never literal API key values).
 */
export function loadModelPoolConfigFile(filePath: string): ModelPoolConfig {
  const rawText = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Model pool config JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  const rawCreds = obj.credentials;
  const rawProfiles = obj.profiles;
  if (!rawCreds || typeof rawCreds !== 'object' || Array.isArray(rawCreds)) {
    throw new Error('Model pool config JSON missing "credentials" object');
  }
  if (!rawProfiles || typeof rawProfiles !== 'object' || Array.isArray(rawProfiles)) {
    throw new Error('Model pool config JSON missing "profiles" object');
  }

  const credentials: Record<string, PoolCredentialConfig> = {};
  for (const [id, entry] of Object.entries(rawCreds as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid credential entry "${id}"`);
    }
    const rec = entry as Record<string, unknown>;
    const provider = rec.provider;
    const apiKeyEnv = rec.apiKeyEnv;
    const baseUrl = rec.baseUrl;
    if (typeof provider !== 'string' || !VALID_PROVIDERS.has(provider as CredentialProvider)) {
      throw new Error(`Invalid provider for credential "${id}"`);
    }
    if (typeof apiKeyEnv !== 'string' || !/^[A-Z][A-Z0-9_]{0,127}$/.test(apiKeyEnv.trim())) {
      throw new Error(`Credential "${id}" apiKeyEnv must be an uppercase env var name`);
    }
    if (baseUrl !== undefined && (typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl.trim()))) {
      throw new Error(`Credential "${id}" baseUrl must be an http(s) URL`);
    }
    credentials[id] = {
      id,
      provider: provider as CredentialProvider,
      apiKeyEnv: apiKeyEnv.trim(),
      ...(typeof baseUrl === 'string' ? { baseUrl: baseUrl.trim() } : {}),
    };
  }

  const profiles: Partial<Record<ModelCapability, PoolProfileEntry[]>> = {};
  for (const [capKey, list] of Object.entries(rawProfiles as Record<string, unknown>)) {
    if (!VALID_CAPABILITIES.has(capKey as ModelCapability)) {
      throw new Error(`Unknown model-pool capability "${capKey}"`);
    }
    if (!Array.isArray(list)) {
      throw new Error(`Profile "${capKey}" must be an array`);
    }
    const validated: PoolProfileEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`Invalid profile entry in "${capKey}"`);
      }
      const rec = item as Record<string, unknown>;
      if (typeof rec.model !== 'string' || !rec.model.trim()) {
        throw new Error(`Profile entry in "${capKey}" missing model`);
      }
      if (
        typeof rec.transport !== 'string' ||
        !VALID_TRANSPORTS.has(rec.transport as ModelTransport)
      ) {
        throw new Error(`Profile entry "${rec.model}" in "${capKey}" has invalid transport`);
      }
      if (
        !Array.isArray(rec.credentials) ||
        rec.credentials.some((c) => typeof c !== 'string' || !c.trim())
      ) {
        throw new Error(`Profile entry "${rec.model}" in "${capKey}" has invalid credentials`);
      }
      const entryBaseUrl =
        typeof rec.baseUrl === 'string' && /^https?:\/\//i.test(rec.baseUrl.trim())
          ? rec.baseUrl.trim()
          : undefined;
      validated.push({
        model: rec.model.trim(),
        transport: rec.transport as ModelTransport,
        credentials: (rec.credentials as string[]).map((c) => c.trim()),
        ...(entryBaseUrl ? { baseUrl: entryBaseUrl } : {}),
        ...(typeof rec.supportsTools === 'boolean' ? { supportsTools: rec.supportsTools } : {}),
        ...(typeof rec.supportsJson === 'boolean' ? { supportsJson: rec.supportsJson } : {}),
        ...(typeof rec.supportsVision === 'boolean' ? { supportsVision: rec.supportsVision } : {}),
        ...(typeof rec.crossModelCompatible === 'boolean'
          ? { crossModelCompatible: rec.crossModelCompatible }
          : {}),
      });
    }
    profiles[capKey as ModelCapability] = validated;
  }

  return { credentials, profiles };
}

export function loadModelGatewayConfig(
  env: Readonly<Record<string, string | undefined>>,
  options: LoadModelGatewayConfigOptions = {},
): ModelGatewayConfig {
  const hostTokens = parseHostList(
    env.NEEKO_MODEL_GATEWAY_HOST?.trim() || env.NEEKO_MODEL_PROXY_BIND?.trim(),
  );
  const host = hostTokens[0] ?? DEFAULT_MODEL_GATEWAY_HOST;
  assertAllowedBindHost(host, 'NEEKO_MODEL_GATEWAY_HOST');
  const sourceExtras = hostTokens.slice(1);
  const extraEnvTokens = parseHostList(env.NEEKO_MODEL_GATEWAY_EXTRA_HOSTS);
  for (const candidate of [...sourceExtras, ...extraEnvTokens]) {
    assertAllowedBindHost(candidate, 'NEEKO_MODEL_GATEWAY_EXTRA_HOSTS');
  }
  const extraSeen = new Set<string>([host]);
  const extraHosts: string[] = [];
  for (const candidate of [...sourceExtras, ...extraEnvTokens]) {
    if (extraSeen.has(candidate)) continue;
    extraSeen.add(candidate);
    extraHosts.push(candidate);
  }
  const port = parseNonNegativeInt(
    env.NEEKO_MODEL_GATEWAY_PORT ?? env.NEEKO_MODEL_PROXY_PORT,
    DEFAULT_MODEL_GATEWAY_PORT,
    65_535,
  );

  const nodeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  let internalToken = env.NEEKO_INTERNAL_TOKEN?.trim() ?? '';
  if (!internalToken && options.allowDevDefaultInternalToken) {
    if (nodeEnv === 'production') {
      throw new Error('NEEKO_INTERNAL_TOKEN must be set in production');
    }
    internalToken = DEV_DEFAULT_INTERNAL_TOKEN;
  }

  const proxyToken = env.NEEKO_MODEL_PROXY_TOKEN?.trim() ?? '';
  if (internalToken && proxyToken && internalToken === proxyToken) {
    throw new Error(
      'NEEKO_MODEL_PROXY_TOKEN must be distinct from NEEKO_INTERNAL_TOKEN',
    );
  }

  const proxyAllowedProfiles = parseProxyAllowedProfiles(env.NEEKO_MODEL_PROXY_ALLOWED_PROFILES);

  const dataDir =
    env.NEEKO_DATA_DIR?.trim() || options.defaultDataDir || path.resolve(process.cwd(), 'data');
  const dbPath =
    env.NEEKO_MODEL_POOL_DB_PATH?.trim() || path.join(dataDir, 'model-pool.sqlite');

  const configPath = env.NEEKO_MODEL_POOL_CONFIG_PATH?.trim() || '';
  const poolConfig = configPath
    ? loadModelPoolConfigFile(configPath)
    : buildModelPoolConfigFromEnv(env);

  return {
    host,
    extraHosts,
    port,
    internalToken,
    proxyToken,
    proxyAllowedProfiles,
    dbPath,
    maxBodyBytes: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_MAX_BODY_BYTES,
      DEFAULT_MAX_BODY_BYTES,
      1024,
      32 * 1024 * 1024,
    ),
    chatTimeoutMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_TIMEOUT_MS,
      DEFAULT_CHAT_TIMEOUT_MS,
      100,
      300_000,
    ),
    chatTotalDeadlineMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_TOTAL_DEADLINE_MS,
      DEFAULT_CHAT_TOTAL_DEADLINE_MS,
      1_000,
      300_000,
    ),
    chatMaxAttempts: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_MAX_ATTEMPTS,
      DEFAULT_CHAT_MAX_ATTEMPTS,
      1,
      20,
    ),
    rpmWaitBudgetMs: parseNonNegativeInt(
      env.NEEKO_MODEL_GATEWAY_RPM_WAIT_BUDGET_MS,
      DEFAULT_RPM_WAIT_BUDGET_MS,
      10_000,
    ),
    decisionDeadlineMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_DECISION_DEADLINE_MS,
      DEFAULT_DECISION_DEADLINE_MS,
      20,
      5_000,
    ),
    decisionMaxAttempts: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_DECISION_MAX_ATTEMPTS,
      DEFAULT_DECISION_MAX_ATTEMPTS,
      1,
      4,
    ),
    poolConfig,
    env,
  };
}
