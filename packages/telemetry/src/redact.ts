import { createHash } from 'node:crypto';
import { ATTR, ENV_KEYS } from './constants.js';

export const DEFAULT_MAX_PAYLOAD_BYTES = 4096;

// We intentionally match inside token/secret words so camelCase keys such as
// `accessToken`, `refreshToken`, `clientSecret`, and `openaiApiKey` are caught.
// `(?!s)` keeps metric keys such as `input_tokens` / `output_tokens` / `max_tokens`
// readable; plural `tokens` is the one shape we must never treat as a secret.
const SENSITIVE_KEY_PATTERN =
  /(token(?!s)|api[-_]?key|google[-_]?key|gemini[-_]?key|secret|password|passwd|authorization|cookie|credential|private[-_]?key|access[-_]?key|signing[-_]?key|hmac[-_]?key)/i;

const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const BASIC_AUTH_PATTERN = /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi;

// Common bare credential prefixes that are not introduced by a `Bearer` header,
// including Daytona (`dtn_`), InstaBox private port/API (`ibp_`, `ibk_`),
// Google AI Studio (`AIza...`), and Google OAuth access/refresh tokens (`ya29.`, `1//`).
const SECRET_PREFIX_PATTERN =
  /(?<![A-Za-z0-9_])(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|dtn_[A-Za-z0-9_-]{8,}|ibp_[A-Za-z0-9_-]{8,}|ibk_[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|1\/\/[0-9A-Za-z_-]{20,})(?![A-Za-z0-9_-])/g;

// Inline env-var or HTTP header secret assignments inside logs, errors, or command text.
const SENSITIVE_ASSIGNMENT_PATTERN =
  /(?<![A-Za-z0-9_"])((?:NEEKO_(?:MODEL_PROXY_TOKEN|INTERNAL_TOKEN|MCP_CALLBACK_SECRETS_JSON|MCP_CALLBACK_SECRET|MCP_HOST_AUTH_TOKEN|DAYTONA_API_KEY|GOOGLE_KEY_[A-Za-z0-9_]+)|DAYTONA_API_KEY|INSTABOX_API_KEY|SIMULAR_API_KEY|x-neeko-model-proxy-token|x-neeko-internal-token|x-goog-api-key|x-api-key)\s*[:=]\s*)(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\{[^}\r\n]*\}|\[REDACTED\]|[^\s,;'"&]+)/gi;

// Fallback for malformed/truncated JSON snippets containing sensitive multi-box keys.
const SENSITIVE_QUOTED_PAIR_PATTERN =
  /("(?:NEEKO_(?:MODEL_PROXY_TOKEN|INTERNAL_TOKEN|MCP_CALLBACK_SECRETS_JSON|MCP_CALLBACK_SECRET|MCP_HOST_AUTH_TOKEN|DAYTONA_API_KEY|GOOGLE_KEY_[A-Za-z0-9_]+)|x-neeko-model-proxy-token|x-neeko-internal-token|x-goog-api-key|x-api-key)"\s*:\s*)(?:"(?:\\.|[^"\\])*"|\{[^}\r\n]*\})/gi;

// Sensitive query/fragment parameters in URLs (e.g. Simular Live View takeoverUrl,
// OAuth callback URLs, signed artifact links) while preserving safe path/view params.
const SENSITIVE_URL_PARAM_PATTERN =
  /([?&#](?:[A-Za-z0-9._-]*?(?:token(?!s)|secret|api[-_]?key|auth(?:orization)?|signature|sig|passwd|password|credential|session(?:[-_]?(?:id|key|token))?|oauth[-_]?code|code|jwt|ticket|key))=)(?:\[REDACTED\]|[^&#\s"'<>),;]+)/gi;

const AWS_ACCESS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/g;

// A bare JWT (three base64url segments), e.g. copied outside a Bearer header.
const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

const REDACTED_MARKER = '[REDACTED]';
const TRUNCATED_SUFFIX = '...[TRUNCATED]';

// ---------------------------------------------------------------------------
// Purely synchronous PII rules (#77 Wave 1.1b).
// All patterns use digit/word lookarounds so a long numeric id (Snowflake,
// GitHub id, nanosecond timestamp) is never partially matched from the middle.
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** Mainland China mobile numbers (optionally `+86` / space / dash separated). */
const CN_PHONE_PATTERN =
  /(?<![0-9A-Za-z])(?:\+?86[-\s]?)?1[3-9]\d(?:[-\s]?\d{4}){2}(?![0-9A-Za-z])/g;

/**
 * 18-char resident id: 6-digit region + `19xx`/`20xx` birth year + valid
 * month/day + 3-digit sequence + check char. The birth-year window is what
 * keeps random 18-digit ids (Snowflake etc.) from being mis-redacted.
 */
const CN_ID_CARD_PATTERN =
  /(?<![0-9A-Za-z])\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx](?![0-9A-Za-z])/g;

/** 13–19 digit candidates (with optional space/dash grouping) before prefix + Luhn. */
const BANK_CARD_CANDIDATE_PATTERN = /(?<![0-9A-Za-z])(?:\d[ -]?){12,18}\d(?![0-9A-Za-z])/g;

const REDACTED_EMAIL = '[REDACTED_EMAIL]';
const REDACTED_PHONE = '[REDACTED_PHONE]';
const REDACTED_ID_CARD = '[REDACTED_ID_CARD]';
const REDACTED_BANK_CARD = '[REDACTED_BANK_CARD]';

/** Standard Luhn (mod-10) check used by every major card network. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Common card-network IIN prefixes. Length alone is never enough: this plus
 * Luhn is what keeps Snowflake ids / timestamps out of the redaction path.
 */
function hasKnownCardPrefix(digits: string): boolean {
  const two = Number(digits.slice(0, 2));
  const three = Number(digits.slice(0, 3));
  const four = Number(digits.slice(0, 4));
  if (digits.startsWith('4')) return true; // Visa
  if (two >= 51 && two <= 55) return true; // Mastercard
  if (four >= 2221 && four <= 2720) return true; // Mastercard 2-series
  if (two === 34 || two === 37) return true; // American Express
  if (digits.startsWith('6011') || two === 65) return true; // Discover
  if (three >= 644 && three <= 649) return true; // Discover
  if (two === 62) return true; // UnionPay
  if (four >= 3528 && four <= 3589) return true; // JCB
  if ((three >= 300 && three <= 305) || two === 36 || two === 38) return true; // Diners
  return false;
}

function redactBankCardCandidates(input: string): string {
  return input.replace(BANK_CARD_CANDIDATE_PATTERN, (candidate) => {
    const digits = candidate.replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) return candidate;
    if (!hasKnownCardPrefix(digits)) return candidate;
    if (!passesLuhn(digits)) return candidate;
    return REDACTED_BANK_CARD;
  });
}

export interface TruncatedPayload {
  serialized: string;
  originalBytes: number;
  truncated: boolean;
}

/**
 * Redacts credentials and basic PII inside a single string. Exported so span
 * status messages, event attributes, and link attributes share one rule set.
 */
export function redactString(input: string): string {
  return redactBankCardCandidates(
    input
      .replace(SENSITIVE_ASSIGNMENT_PATTERN, `$1${REDACTED_MARKER}`)
      .replace(SENSITIVE_QUOTED_PAIR_PATTERN, `$1"${REDACTED_MARKER}"`)
      .replace(SENSITIVE_URL_PARAM_PATTERN, `$1${REDACTED_MARKER}`)
      .replace(BEARER_TOKEN_PATTERN, `Bearer ${REDACTED_MARKER}`)
      .replace(BASIC_AUTH_PATTERN, `Basic ${REDACTED_MARKER}`)
      .replace(SECRET_PREFIX_PATTERN, REDACTED_MARKER)
      .replace(AWS_ACCESS_KEY_PATTERN, REDACTED_MARKER)
      .replace(JWT_PATTERN, REDACTED_MARKER)
      .replace(EMAIL_PATTERN, REDACTED_EMAIL)
      .replace(CN_PHONE_PATTERN, REDACTED_PHONE)
      .replace(CN_ID_CARD_PATTERN, REDACTED_ID_CARD),
  );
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
 * Tool payloads are serialized strings at the span boundary. Parse JSON-shaped
 * payloads back into objects before redacting so nested `token` / `apiKey`
 * fields are caught too, then re-serialize to preserve the attribute contract.
 */
function redactToolPayload(value: unknown): unknown {
  if (typeof value !== 'string') {
    return redactValue(value);
  }
  const trimmed = value.trim();
  const isJsonShaped =
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'));
  if (!isJsonShaped) {
    return redactValue(value);
  }
  try {
    return JSON.stringify(redactValue(JSON.parse(trimmed)));
  } catch {
    return redactValue(value);
  }
}

/**
 * Single attribute-level redaction entry point shared by the JSONL sink and the
 * upstream `RedactingSpanProcessor`, so both exports can never drift apart.
 */
export function redactSpanAttributes(
  attributes: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = REDACTED_MARKER;
    } else {
      out[key] =
        key === ATTR.NEEKO_TOOL_ARGS || key === ATTR.NEEKO_TOOL_RESULT
          ? redactToolPayload(value)
          : redactValue(value);
    }
  }
  return out;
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
