import { createHash } from 'node:crypto';
import { ENV_KEYS } from './constants.js';

export const DEFAULT_MAX_PAYLOAD_BYTES = 4096;

// We intentionally match inside token/secret words so camelCase keys such as
// `accessToken`, `refreshToken`, `clientSecret`, and `openaiApiKey` are caught.
// `(?!s)` keeps metric keys such as `input_tokens` / `output_tokens` / `max_tokens`
// readable; plural `tokens` is the one shape we must never treat as a secret.
const SENSITIVE_KEY_PATTERN =
  /(token(?!s)|api[-_]?key|secret|password|passwd|authorization|cookie|credential|private[-_]?key|access[-_]?key)/i;

const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;

// Common bare credential prefixes that are not introduced by a `Bearer` header.
const SECRET_PREFIX_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;

const AWS_ACCESS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/g;

// A bare JWT (three base64url segments), e.g. copied outside a Bearer header.
const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const REDACTED_MARKER = '[REDACTED]';
const TRUNCATED_SUFFIX = '...[TRUNCATED]';

export interface TruncatedPayload {
  serialized: string;
  originalBytes: number;
  truncated: boolean;
}

function redactString(input: string): string {
  return input
    .replace(BEARER_TOKEN_PATTERN, `Bearer ${REDACTED_MARKER}`)
    .replace(SECRET_PREFIX_PATTERN, REDACTED_MARKER)
    .replace(AWS_ACCESS_KEY_PATTERN, REDACTED_MARKER)
    .replace(JWT_PATTERN, REDACTED_MARKER);
}

/**
 * Recursively redacts sensitive object keys and Bearer tokens inside strings,
 * guarding against true circular references via an ancestor stack (so shared
 * non-circular references are preserved intact).
 */
export function redactValue(
  value: unknown,
  ancestors: Set<object> = new Set(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactString(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[Binary ${value.byteLength} bytes]`;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }

  if (ancestors.has(value)) {
    return '[Circular]';
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, ancestors));
    }

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = REDACTED_MARKER;
      } else {
        out[key] = redactValue(val, ancestors);
      }
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Truncates a UTF-8 string cleanly to at most `maxBytes` without splitting
 * multi-byte characters.
 */
function sliceUtf8Bytes(input: string, maxBytes: number): string {
  const buf = Buffer.from(input, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return input;
  }
  let end = maxBytes;
  // Back up over UTF-8 continuation bytes (10xxxxxx)
  while (end > 0) {
    const byte = buf[end];
    if (byte === undefined || (byte & 0xc0) !== 0x80) {
      break;
    }
    end -= 1;
  }
  return buf.subarray(0, end).toString('utf8');
}

/**
 * Redacts, serializes, and truncates tool arguments or results to `maxBytes`.
 */
export function serializeAndTruncate(
  value: unknown,
  maxBytes: number = DEFAULT_MAX_PAYLOAD_BYTES,
): TruncatedPayload {
  const redacted = redactValue(value);
  const raw =
    typeof redacted === 'string'
      ? redacted
      : (JSON.stringify(redacted) ?? String(redacted));

  const originalBytes = Buffer.byteLength(raw, 'utf8');
  if (originalBytes <= maxBytes) {
    return {
      serialized: raw,
      originalBytes,
      truncated: false,
    };
  }

  const sliced = sliceUtf8Bytes(raw, maxBytes);
  return {
    serialized: `${sliced}${TRUNCATED_SUFFIX}`,
    originalBytes,
    truncated: true,
  };
}

/**
 * Returns the first 12 hex characters of SHA-256 for prompt/soul version hashing.
 */
export function hashContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Returns true only when raw prompt/completion content capture is explicitly enabled.
 */
export function shouldCaptureContent(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const flag = env[ENV_KEYS.CAPTURE_CONTENT]?.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}
