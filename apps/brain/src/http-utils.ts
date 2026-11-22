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
