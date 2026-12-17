import crypto from 'node:crypto';
import type http from 'node:http';

export const MAX_HTTP_BODY_BYTES = 1_048_576; // 1MB

export function sha256(value: string | Buffer): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function verifyInternalToken(
  received: string | string[] | undefined,
  expected: string,
): boolean {
  if (typeof received !== 'string' || received.length === 0 || expected.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(sha256(received), sha256(expected));
}

/**
 * Accepts both the historical `x-neeko-internal-token` header and the
 * standard `Authorization: Bearer` form used by external cron callers.
 */
export function verifyInternalAuthorization(
  headers: http.IncomingHttpHeaders,
  expected: string,
): boolean {
  if (verifyInternalToken(headers['x-neeko-internal-token'], expected)) {
    return true;
  }
  const authorization = headers.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return false;
  }
  return verifyInternalToken(authorization.slice('Bearer '.length).trim(), expected);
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

export async function readRawAndJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_HTTP_BODY_BYTES,
): Promise<{ rawBuffer: Buffer; json: unknown }> {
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

  const rawBuffer = Buffer.concat(chunks);
  const raw = rawBuffer.toString('utf8').trim();
  if (!raw) {
    return { rawBuffer, json: {} };
  }

  try {
    return { rawBuffer, json: JSON.parse(raw) as unknown };
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_HTTP_BODY_BYTES,
): Promise<unknown> {
  const { json } = await readRawAndJsonBody(req, maxBytes);
  return json;
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
  });
  res.end(payload);
}
