import crypto from 'node:crypto';
import type http from 'node:http';

export const MAX_INTERNAL_BODY_BYTES = 1_048_576; // 1MB

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time token verification that hashes both inputs with SHA-256 first
 * so mismatched lengths never throw `RangeError` in `crypto.timingSafeEqual`.
 */
export function verifyInternalToken(
  received: string | string[] | undefined,
  expected: string,
): boolean {
  if (typeof received !== 'string' || received.length === 0 || expected.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(sha256(received), sha256(expected));
}

export function resolveInternalToken(envValue: string | undefined): string {
  if (envValue && envValue.trim().length > 0) {
    return envValue.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('NEEKO_INTERNAL_TOKEN must be set in production');
  }
  return 'neeko-local-dev-internal-token';
}

/**
 * T2 owner control-plane credential verification. Uses the same SHA-256 +
 * timingSafeEqual primitive as verifyInternalToken so mismatched lengths never
 * throw and token material is never logged.
 */
export function verifyOwnerToken(
  received: string | string[] | undefined,
  expected: string,
): boolean {
  return verifyInternalToken(received, expected);
}

/**
 * Resolves the owner control-plane token from `NEEKO_OWNER_TOKEN` with legacy
 * fallback to `NEEKO_OWNER_ACCESS_TOKEN`. Production fails fast when missing or
 * shorter than 24 characters; non-production returns undefined when unset
 * (existing development behavior), and returns the configured token otherwise.
 */
export function resolveOwnerToken(
  primaryEnvValue: string | undefined,
  legacyEnvValue: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string | undefined {
  const raw = (primaryEnvValue?.trim() || legacyEnvValue?.trim() || '').trim();
  if (nodeEnv === 'production') {
    if (raw.length < 24) {
      throw new Error(
        'NEEKO_OWNER_TOKEN (or legacy NEEKO_OWNER_ACCESS_TOKEN) must be set with at least 24 characters in production',
      );
    }
    return raw;
  }
  return raw.length > 0 ? raw : undefined;
}

export class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload exceeds 1MB limit');
    this.name = 'PayloadTooLargeError';
  }
}

export class InvalidJsonBodyError extends Error {
  constructor(message = 'Invalid JSON request body') {
    super(message);
    this.name = 'InvalidJsonBodyError';
  }
}

export async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_INTERNAL_BODY_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
  });
  res.end(payload);
}

/**
 * Control-plane MCP calls return a small JSON object. Prefer `structuredContent`
 * or `structured` passthrough, then fall back to parsing the JSON text block.
 */
export function parseControlPayload(
  result: {
    readonly structured?: Record<string, unknown>;
    readonly structuredContent?: Record<string, unknown>;
    readonly text: string;
  },
  invalidMessage = 'Remote MCP host returned a non-object control payload',
): Record<string, unknown> {
  if (
    result.structuredContent &&
    typeof result.structuredContent === 'object' &&
    !Array.isArray(result.structuredContent)
  ) {
    return result.structuredContent;
  }
  if (
    result.structured &&
    typeof result.structured === 'object' &&
    !Array.isArray(result.structured)
  ) {
    return result.structured;
  }
  const parsed: unknown = JSON.parse(result.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(invalidMessage);
  }
  return parsed as Record<string, unknown>;
}
