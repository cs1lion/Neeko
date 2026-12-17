import crypto from 'node:crypto';
import type http from 'node:http';
import { sha256 } from './http-utils.js';

export function verifyGitHubSignature256(
  rawBody: Buffer,
  headerValue: string | string[] | undefined,
  secret: string,
): boolean {
  if (!secret || secret.trim().length === 0) {
    return false;
  }
  if (typeof headerValue !== 'string' || !headerValue.startsWith('sha256=')) {
    return false;
  }
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return crypto.timingSafeEqual(sha256(headerValue), sha256(expected));
}

export function verifyEmailWebhookSecret(
  headers: http.IncomingHttpHeaders,
  secret: string,
): boolean {
  if (!secret || secret.trim().length === 0) {
    return false;
  }
  const candidate =
    typeof headers['x-neeko-webhook-secret'] === 'string'
      ? headers['x-neeko-webhook-secret']
      : typeof headers['x-webhook-secret'] === 'string'
        ? headers['x-webhook-secret']
        : '';
  if (!candidate) return false;
  return crypto.timingSafeEqual(sha256(candidate), sha256(secret));
}

export interface McpHostSignatureOptions {
  readonly nowMs?: number;
  readonly maxSkewMs?: number;
}

const DEFAULT_MCP_CALLBACK_MAX_SKEW_MS = 5 * 60_000;

/**
 * HMAC-SHA256 + timestamp anti-replay verification for `POST /api/webhooks/mcp_host`
 * (Phase 3 #37). Signed string is `${timestamp}.${rawBody}` so a valid signature
 * can never be replayed beyond the allowed clock-skew window.
 *
 * `timestamp` accepts Unix milliseconds or an ISO-8601 string; `signature` must
 * be `sha256=<hex>` and is compared in constant time.
 */
export function verifyMcpHostSignature(
  rawBody: Buffer,
  timestampHeader: string | string[] | undefined,
  signatureHeader: string | string[] | undefined,
  secret: string,
  options: McpHostSignatureOptions = {},
): boolean {
  if (!secret || secret.trim().length === 0) {
    return false;
  }
  const rawTimestamp = typeof timestampHeader === 'string' ? timestampHeader.trim() : '';
  const rawSignature = typeof signatureHeader === 'string' ? signatureHeader.trim() : '';
  if (!rawTimestamp || !rawSignature || !rawSignature.startsWith('sha256=')) {
    return false;
  }

  // Unix milliseconds or ISO-8601; anything else is a replay-suspect header.
  const tsMs = /^\d+$/.test(rawTimestamp)
    ? Number(rawTimestamp)
    : Date.parse(rawTimestamp);
  if (!Number.isFinite(tsMs) || tsMs <= 0) {
    return false;
  }

  const nowMs = options.nowMs ?? Date.now();
  const maxSkewMs = options.maxSkewMs ?? DEFAULT_MCP_CALLBACK_MAX_SKEW_MS;
  if (Math.abs(nowMs - tsMs) > maxSkewMs) {
    return false;
  }

  const expected = `sha256=${crypto
    .createHmac('sha256', secret)
    .update(`${rawTimestamp}.${rawBody.toString('utf8')}`, 'utf8')
    .digest('hex')}`;

  if (rawSignature.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(rawSignature, 'utf8'), Buffer.from(expected, 'utf8'));
}
