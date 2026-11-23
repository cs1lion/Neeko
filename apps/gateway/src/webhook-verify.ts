import crypto from 'node:crypto';
import type http from 'node:http';

function sha256(val: string): Buffer {
  return crypto.createHash('sha256').update(val, 'utf8').digest();
}

export function verifyGitHubSignature256(
  rawBody: Buffer,
  headerValue: string | string[] | undefined,
  secret: string,
): boolean {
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
  const candidate =
    typeof headers['x-neeko-webhook-secret'] === 'string'
      ? headers['x-neeko-webhook-secret']
      : typeof headers['x-webhook-secret'] === 'string'
        ? headers['x-webhook-secret']
        : '';
  if (!candidate) return false;
  return crypto.timingSafeEqual(sha256(candidate), sha256(secret));
}
