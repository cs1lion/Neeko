import crypto from 'node:crypto';

/**
 * Bearer-token auth for the mcp-host control plane (Phase 4, issue #40).
 *
 * The host exposes long-horizon coding execution and social-account browser
 * automation, so the endpoint is fail-closed by default: without an explicit
 * auth token, every request is rejected with 401. Only an operator-provided
 * dev switch (`NEEKO_MCP_HOST_ALLOW_UNAUTHENTICATED=true`, non-production) can
 * lift this, mirroring how strictly the Neeko Brain handles its internal token.
 */

export interface HostAuthConfig {
  readonly authToken?: string;
  readonly allowUnauthenticated?: boolean;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Constant-time Bearer check. `headerValue` is the raw `authorization` header.
 * Returns true only when auth is explicitly disabled or the bearer token
 * matches the configured token.
 */
export function verifyHostBearer(
  headerValue: string | string[] | undefined,
  config: HostAuthConfig,
): boolean {
  if (config.allowUnauthenticated) {
    return true;
  }

  if (typeof headerValue !== 'string') {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  const candidate = match?.[1]?.trim() ?? '';
  if (!candidate) {
    return false;
  }

  const token = config.authToken?.trim() ?? '';
  if (!token) {
    // Fail closed: no token configured => nobody is authorized.
    return false;
  }
  return safeEqualHex(hashToken(candidate), hashToken(token));
}
