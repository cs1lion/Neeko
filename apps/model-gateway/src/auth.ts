import crypto from 'node:crypto';
import type http from 'node:http';
import type { ModelPoolConfig } from '@neeko/model-pool';

export type AuthRole = 'internal' | 'proxy';

export interface AuthResult {
  readonly authenticated: boolean;
  readonly role: AuthRole | null;
}

export interface RouteAuthDecision {
  readonly allowed: boolean;
  readonly status: 200 | 401 | 403;
  readonly code?: 'unauthorized' | 'forbidden_route' | 'forbidden_profile';
  readonly message?: string;
  readonly role: AuthRole | null;
}

export interface ModelGatewayAuthOptions {
  readonly internalToken: string;
  readonly proxyToken: string;
  readonly proxyAllowedProfiles: ReadonlySet<string>;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time token comparison. Always returns `false` if either input is
 * empty (strictly fail-closed).
 */
export function constantTimeTokenEquals(received: string, expected: string): boolean {
  if (received.length === 0 || expected.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(sha256(received), sha256(expected));
}

function readSingleHeader(
  headers: http.IncomingHttpHeaders,
  name: string,
): string {
  const value = headers[name.toLowerCase()];
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
  return '';
}

function extractBearerToken(authHeader: string): string {
  if (!authHeader) return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? '';
}

/**
 * Fail-closed dual-token authenticator for `@neeko/model-gateway`:
 * - `NEEKO_INTERNAL_TOKEN` (`internal`): allowed on `/v1/*`, `/internal/*`, `/health/quota`.
 * - `NEEKO_MODEL_PROXY_TOKEN` (`proxy`): ONLY allowed on `/v1/*` for explicitly
 *   whitelisted profiles (default `coding`), NEVER `/internal/*`, `/health/quota`, or `decision`.
 */
export class ModelGatewayAuth {
  private readonly internalToken: string;
  private readonly proxyToken: string;
  private readonly proxyAllowedProfiles: ReadonlySet<string>;

  constructor(options: ModelGatewayAuthOptions) {
    this.internalToken = options.internalToken.trim();
    this.proxyToken = options.proxyToken.trim();
    this.proxyAllowedProfiles = options.proxyAllowedProfiles;
  }

  public authenticate(headers: http.IncomingHttpHeaders): AuthResult {
    const internalHeader = readSingleHeader(headers, 'x-neeko-internal-token');
    if (internalHeader.length > 0) {
      if (constantTimeTokenEquals(internalHeader, this.internalToken)) {
        return { authenticated: true, role: 'internal' };
      }
      return { authenticated: false, role: null };
    }

    const proxyHeader = readSingleHeader(headers, 'x-neeko-model-proxy-token');
    if (proxyHeader.length > 0) {
      if (constantTimeTokenEquals(proxyHeader, this.proxyToken)) {
        return { authenticated: true, role: 'proxy' };
      }
      return { authenticated: false, role: null };
    }

    const bearer = extractBearerToken(readSingleHeader(headers, 'authorization'));
    if (bearer.length > 0) {
      if (constantTimeTokenEquals(bearer, this.internalToken)) {
        return { authenticated: true, role: 'internal' };
      }
      if (constantTimeTokenEquals(bearer, this.proxyToken)) {
        return { authenticated: true, role: 'proxy' };
      }
    }

    return { authenticated: false, role: null };
  }

  public authorizeInternalRoute(headers: http.IncomingHttpHeaders): RouteAuthDecision {
    const auth = this.authenticate(headers);
    if (!auth.authenticated || !auth.role) {
      return {
        allowed: false,
        status: 401,
        code: 'unauthorized',
        message: 'Missing or invalid authentication token',
        role: null,
      };
    }
    if (auth.role !== 'internal') {
      return {
        allowed: false,
        status: 403,
        code: 'forbidden_route',
        message: 'Proxy token is not authorized for internal or quota-health routes',
        role: auth.role,
      };
    }
    return { allowed: true, status: 200, role: 'internal' };
  }

  public authorizeV1Route(
    headers: http.IncomingHttpHeaders,
    logicalProfile: string,
  ): RouteAuthDecision {
    const auth = this.authenticate(headers);
    if (!auth.authenticated || !auth.role) {
      return {
        allowed: false,
        status: 401,
        code: 'unauthorized',
        message: 'Missing or invalid authentication token',
        role: null,
      };
    }
    if (auth.role === 'internal') {
      return { allowed: true, status: 200, role: 'internal' };
    }
    const normalized = logicalProfile.trim().toLowerCase();
    if (normalized === 'decision' || !this.proxyAllowedProfiles.has(normalized)) {
      return {
        allowed: false,
        status: 403,
        code: 'forbidden_profile',
        message: `Profile "${normalized || 'unknown'}" is not permitted for scoped proxy token`,
        role: 'proxy',
      };
    }
    return { allowed: true, status: 200, role: 'proxy' };
  }
}

const GENERIC_KEY_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\bdtn_[A-Za-z0-9_-]{12,}/g,
  /\bib[pk]_[A-Za-z0-9_-]{8,}/g,
  /(Bearer\s+)[^\s"',;]+/gi,
  /((?:x-goog-api-key|x-api-key|authorization|api_key|apiKey)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
];

/**
 * Builds a deterministic secret-redaction function covering every configured
 * credential value, internal/proxy token, and common vendor API key formats.
 */
export function createSecretRedactor(
  poolConfig: ModelPoolConfig,
  env: Readonly<Record<string, string | undefined>>,
  extraSecrets: readonly string[] = [],
): (text: string) => string {
  const secretSet = new Set<string>();
  for (const cred of Object.values(poolConfig.credentials)) {
    const val = env[cred.apiKeyEnv]?.trim() ?? '';
    if (val.length >= 4) secretSet.add(val);
  }
  for (const raw of extraSecrets) {
    const trimmed = raw.trim();
    if (trimmed.length >= 4) secretSet.add(trimmed);
  }
  // Longest first so substring tokens do not leave partial fragments.
  const secrets = [...secretSet].sort((a, b) => b.length - a.length);

  return (input: string): string => {
    let out = input;
    for (const secret of secrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join('[REDACTED]');
      }
    }
    for (const pattern of GENERIC_KEY_PATTERNS) {
      out = out.replace(pattern, (match, prefix?: string) =>
        typeof prefix === 'string' && prefix.length > 0 ? `${prefix}[REDACTED]` : '[REDACTED]',
      );
    }
    return out;
  };
}
