import crypto from 'node:crypto';
import type http from 'node:http';
import { systemClock, type AuthStatus, type Clock } from '@neeko/protocol';
import { sha256 } from './http-utils.js';

export const OWNER_COOKIE_NAME = 'neeko_session' as const;
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_LOGIN_FAILURES = 10;
const MAX_TRACKED_CLIENT_KEYS = 1024;

export interface OwnerAuthManagerOptions {
  readonly nodeEnv?: string;
  readonly ownerAccessToken?: string;
  readonly publicOrigin?: string;
  readonly enableDebugRoutes?: boolean;
  /** Trust `X-Forwarded-For` rightmost hop only when deployed behind a trusted reverse proxy. */
  readonly trustProxy?: boolean;
  readonly clock?: Clock;
}

interface SessionPayload {
  readonly sub: 'owner';
  readonly iat: number;
  readonly exp: number;
}


function parseCookies(cookieHeader: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      map.set(k, decodeURIComponent(v));
    } catch {
      map.set(k, v);
    }
  }
  return map;
}

export class OwnerAuthManager {
  public readonly isProduction: boolean;
  public readonly authRequired: boolean;
  public readonly debugRoutesEnabled: boolean;
  private readonly ownerAccessToken: string;
  private readonly signingKey: Buffer;
  private readonly publicOrigin?: string;
  private readonly trustProxy: boolean;
  private readonly clock: Clock;
  private readonly loginFailures = new Map<string, number[]>();

  constructor(options: OwnerAuthManagerOptions = {}) {
    this.isProduction = options.nodeEnv === 'production';
    this.clock = options.clock ?? systemClock;
    const rawToken = options.ownerAccessToken?.trim() ?? '';

    if (this.isProduction && rawToken.length < 24) {
      throw new Error(
        'NEEKO_OWNER_TOKEN (or legacy NEEKO_OWNER_ACCESS_TOKEN) with >= 24 chars must be set when NODE_ENV=production',
      );
    }

    this.ownerAccessToken = rawToken;
    this.authRequired = rawToken.length > 0;
    this.debugRoutesEnabled = options.enableDebugRoutes ?? !this.isProduction;
    this.publicOrigin = options.publicOrigin?.replace(/\/+$/, '');
    this.trustProxy = options.trustProxy === true;
    this.signingKey = crypto
      .createHmac('sha256', 'neeko-gateway-session-key')
      .update(rawToken || 'local-dev')
      .digest();
  }

  /**
   * Rate-limit key for login attempts. Uses the rightmost X-Forwarded-For hop
   * (the value appended by the nearest trusted proxy) so that a caller cannot
   * rotate the leftmost, client-supplied hops to dodge the per-client limit.
   */
  public resolveClientKey(req: http.IncomingMessage): string {
    if (this.trustProxy) {
      const forwarded = req.headers['x-forwarded-for'];
      if (typeof forwarded === 'string') {
        const hops = forwarded
          .split(',')
          .map((hop) => hop.trim())
          .filter((hop) => hop.length > 0);
        const nearestHop = hops[hops.length - 1];
        if (nearestHop) return nearestHop;
      }
    }
    return req.socket.remoteAddress ?? 'unknown';
  }

  /**
   * Same-origin check shared by CSRF validation and the WebSocket upgrade.
   * Returns true when no Origin header is present (non-browser clients); callers
   * that must reject origin-less requests check that separately.
   */
  public isOriginAllowed(req: http.IncomingMessage): boolean {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!originHeader) return true;
    if (this.publicOrigin) return originHeader === this.publicOrigin;
    const host = req.headers.host;
    if (!host) return false;
    return originHeader === `https://${host}` || originHeader === `http://${host}`;
  }

  private pruneLoginFailures(cutoffMs: number): void {
    for (const [key, timestamps] of this.loginFailures) {
      const last = timestamps[timestamps.length - 1];
      if (last === undefined || last < cutoffMs) {
        this.loginFailures.delete(key);
      }
    }
    while (this.loginFailures.size > MAX_TRACKED_CLIENT_KEYS) {
      const oldest = this.loginFailures.keys().next().value;
      if (oldest === undefined) break;
      this.loginFailures.delete(oldest);
    }
  }

  public verifyLoginToken(clientIp: string, candidateToken: string): {
    readonly ok: boolean;
    readonly rateLimited: boolean;
  } {
    if (!this.authRequired) {
      return { ok: true, rateLimited: false };
    }

    const now = this.clock.nowMs();
    const cutoff = now - LOGIN_WINDOW_MS;
    this.pruneLoginFailures(cutoff);
    const recentFails = (this.loginFailures.get(clientIp) ?? []).filter((ts) => ts >= cutoff);
    if (recentFails.length >= MAX_LOGIN_FAILURES) {
      this.loginFailures.set(clientIp, recentFails);
      return { ok: false, rateLimited: true };
    }

    const matched =
      candidateToken.length > 0 &&
      crypto.timingSafeEqual(sha256(candidateToken), sha256(this.ownerAccessToken));

    if (!matched) {
      recentFails.push(now);
      this.loginFailures.set(clientIp, recentFails);
      return { ok: false, rateLimited: false };
    }

    this.loginFailures.delete(clientIp);
    return { ok: true, rateLimited: false };
  }

  public issueSessionCookie(req: http.IncomingMessage): string {
    const now = this.clock.nowMs();
    const payload: SessionPayload = {
      sub: 'owner',
      iat: now,
      exp: now + SESSION_TTL_MS,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingKey)
      .update(encoded)
      .digest('base64url');
    const value = `${encoded}.${sig}`;

    const isHttps =
      this.isProduction ||
      req.headers['x-forwarded-proto'] === 'https' ||
      Boolean(this.publicOrigin?.startsWith('https://'));

    const attrs = [
      `${OWNER_COOKIE_NAME}=${encodeURIComponent(value)}`,
      'HttpOnly',
      'Path=/',
      'SameSite=Lax',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (isHttps) {
      attrs.push('Secure');
    }
    return attrs.join('; ');
  }

  public clearSessionCookie(req: http.IncomingMessage): string {
    const isHttps =
      this.isProduction ||
      req.headers['x-forwarded-proto'] === 'https' ||
      Boolean(this.publicOrigin?.startsWith('https://'));
    const attrs = [
      `${OWNER_COOKIE_NAME}=`,
      'HttpOnly',
      'Path=/',
      'SameSite=Lax',
      'Max-Age=0',
    ];
    if (isHttps) {
      attrs.push('Secure');
    }
    return attrs.join('; ');
  }

  public isRequestAuthenticated(req: http.IncomingMessage): boolean {
    if (!this.authRequired) return true;
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies.get(OWNER_COOKIE_NAME);
    if (!raw) return false;

    const dot = raw.indexOf('.');
    if (dot === -1) return false;
    const encoded = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!encoded || !sig) return false;

    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(encoded)
      .digest('base64url');
    if (!crypto.timingSafeEqual(sha256(sig), sha256(expectedSig))) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
      if (parsed.sub !== 'owner' || typeof parsed.exp !== 'number') {
        return false;
      }
      return this.clock.nowMs() < parsed.exp;
    } catch {
      return false;
    }
  }

  public verifyCsrfForCookieWrite(req: http.IncomingMessage): boolean {
    if (!this.authRequired) return true;

    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const hasClientHeader = req.headers['x-neeko-client'] === '1';

    if (originHeader) {
      return this.isOriginAllowed(req);
    }

    return hasClientHeader;
  }

  public getAuthStatus(req: http.IncomingMessage): AuthStatus {
    return {
      authenticated: this.isRequestAuthenticated(req),
      authRequired: this.authRequired,
      debugRoutesEnabled: this.debugRoutesEnabled,
    };
  }

  /**
   * Mints a short-lived, strictly path-bound HMAC token so mobile IM cards
   * (e.g. Feishu "open video" button) can access a single media artifact
   * without requiring a browser session cookie.
   */
  public createSignedArtifactToken(pathname: string, ttlMs = 30 * 60_000): string {
    const exp = this.clock.nowMs() + Math.max(1_000, Math.floor(ttlMs));
    const encoded = Buffer.from(JSON.stringify({ p: pathname, exp }), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingKey)
      .update(`artifact:${encoded}`)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  public verifySignedArtifactToken(
    pathname: string,
    token: string | null | undefined,
  ): boolean {
    if (!this.authRequired) return true;
    if (!token) return false;
    const dot = token.indexOf('.');
    if (dot === -1) return false;
    const encoded = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!encoded || !sig) return false;

    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(`artifact:${encoded}`)
      .digest('base64url');
    if (!crypto.timingSafeEqual(sha256(sig), sha256(expectedSig))) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
        p?: unknown;
        exp?: unknown;
      };
      if (parsed.p !== pathname || typeof parsed.exp !== 'number') {
        return false;
      }
      return this.clock.nowMs() < parsed.exp;
    } catch {
      return false;
    }
  }
}
