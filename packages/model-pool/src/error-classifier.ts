import type { ClassifiedProviderError } from './types.js';

const ONE_SECOND_MS = 1_000;
const ONE_MINUTE_MS = 60_000;
const ONE_HOUR_MS = 3_600_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const LONG_RETRY_DAILY_THRESHOLD_MS = ONE_HOUR_MS;

const PT_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const PT_OFFSET_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  timeZoneName: 'shortOffset',
});

/** Returns `YYYY-MM-DD` in America/Los_Angeles (Google daily quota reset zone). */
export function pacificDateKey(nowMs: number): string {
  return PT_DATE_FORMAT.format(new Date(nowMs));
}

function getPacificOffsetMs(epochMs: number): number {
  const parts = PT_OFFSET_FORMAT.formatToParts(new Date(epochMs));
  const tzName = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-8';
  const m = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/i);
  if (!m) return -8 * ONE_HOUR_MS;
  const sign = m[1] === '-' ? -1 : 1;
  const hours = Number(m[2] ?? 0);
  const mins = Number(m[3] ?? 0);
  return sign * (hours * 60 + mins) * ONE_MINUTE_MS;
}

/**
 * Computes the next `00:00 America/Los_Angeles` epoch timestamp (DST-aware).
 */
export function nextPacificMidnightMs(nowMs: number): number {
  const todayKey = pacificDateKey(nowMs);
  const [y, m, d] = todayKey.split('-').map((n) => Number(n)) as [number, number, number];
  const approxTomorrowUtc = Date.UTC(y, m - 1, d + 1, 8, 0, 0);
  const offsetMs = getPacificOffsetMs(approxTomorrowUtc);
  const exactMidnightUtc = Date.UTC(y, m - 1, d + 1, 0, 0, 0) - offsetMs;
  if (exactMidnightUtc <= nowMs) {
    const nextApprox = Date.UTC(y, m - 1, d + 2, 8, 0, 0);
    return Date.UTC(y, m - 1, d + 2, 0, 0, 0) - getPacificOffsetMs(nextApprox);
  }
  return exactMidnightUtc;
}

/** Parses Retry-After (seconds or HTTP-date) or Google RetryInfo duration (e.g. `"42.5s"`). */
export function parseRetryDelayMs(raw: string | null | undefined, nowMs: number): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const googleDuration = trimmed.match(/^(\d+(?:\.\d+)?)s$/i);
  if (googleDuration) {
    const secs = Number(googleDuration[1]);
    return Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs * ONE_SECOND_MS) : undefined;
  }

  const numericSeconds = Number(trimmed);
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0 && /^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.ceil(numericSeconds * ONE_SECOND_MS);
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return undefined;
}

interface ParsedGoogleErrorBody {
  readonly code?: number;
  readonly status?: string;
  readonly message: string;
  readonly reasons: readonly string[];
  readonly quotaIds: readonly string[];
  readonly retryDelayRaw?: string;
}

function parseErrorBody(bodyText: string): ParsedGoogleErrorBody {
  const fallback: ParsedGoogleErrorBody = {
    message: bodyText.slice(0, 400),
    reasons: [],
    quotaIds: [],
  };
  if (!bodyText.trim()) return fallback;
  try {
    const rawJson: unknown = JSON.parse(bodyText);
    const json = (
      Array.isArray(rawJson)
        ? (rawJson.find((item) => item && typeof item === 'object') ?? {})
        : rawJson && typeof rawJson === 'object'
          ? rawJson
          : {}
    ) as Record<string, unknown>;
    const errObj =
      (json.error && typeof json.error === 'object' ? (json.error as Record<string, unknown>) : null) ??
      json;
    const code = typeof errObj.code === 'number' ? errObj.code : undefined;
    const status = typeof errObj.status === 'string' ? errObj.status : undefined;
    const message =
      typeof errObj.message === 'string' ? errObj.message : bodyText.slice(0, 400);
    const reasons: string[] = [];
    const quotaIds: string[] = [];
    let retryDelayRaw: string | undefined;

    if (Array.isArray(errObj.details)) {
      for (const detail of errObj.details) {
        if (!detail || typeof detail !== 'object') continue;
        const d = detail as Record<string, unknown>;
        if (typeof d.reason === 'string') reasons.push(d.reason);
        if (typeof d.quotaId === 'string') quotaIds.push(d.quotaId);
        if (typeof d.retryDelay === 'string') retryDelayRaw = d.retryDelay;
        if (Array.isArray(d.violations)) {
          for (const v of d.violations) {
            if (!v || typeof v !== 'object') continue;
            const vr = v as Record<string, unknown>;
            if (typeof vr.quotaId === 'string') quotaIds.push(vr.quotaId);
            if (typeof vr.quotaMetric === 'string') quotaIds.push(vr.quotaMetric);
          }
        }
      }
    }
    return { code, status, message, reasons, quotaIds, retryDelayRaw };
  } catch {
    return fallback;
  }
}

export interface ErrorInput {
  readonly httpStatus?: number;
  readonly bodyText?: string;
  readonly message?: string;
  readonly retryAfterHeader?: string | null;
}

/**
 * Classifies provider failures into exact pool state-machine actions.
 * Strictly avoids failing over on `400` / schema / safety errors.
 */
export function classifyProviderError(
  input: unknown,
  nowMs: number,
): ClassifiedProviderError {
  const errObj = (input && typeof input === 'object' ? input : {}) as ErrorInput & {
    status?: number;
    name?: string;
  };
  const status =
    typeof errObj.httpStatus === 'number'
      ? errObj.httpStatus
      : typeof errObj.status === 'number'
        ? errObj.status
        : undefined;
  const rawMessage =
    typeof errObj.message === 'string'
      ? errObj.message
      : typeof input === 'string'
        ? input
        : String(input ?? 'unknown error');
  const bodyText = typeof errObj.bodyText === 'string' ? errObj.bodyText : '';
  const parsed = parseErrorBody(bodyText);
  const combined = `${parsed.status ?? ''} ${parsed.message} ${parsed.reasons.join(' ')} ${parsed.quotaIds.join(' ')} ${rawMessage}`;
  const lower = combined.toLowerCase();

  const retryFromHeader = parseRetryDelayMs(errObj.retryAfterHeader ?? null, nowMs);
  const retryFromBody = parseRetryDelayMs(parsed.retryDelayRaw, nowMs);
  const retryAfterMs = retryFromBody ?? retryFromHeader;

  if (status === 429 || parsed.status === 'RESOURCE_EXHAUSTED') {
    const isPerDay =
      /per[\s_-]*day|daily|free_allowance_exhausted|requestsperday/i.test(combined) ||
      (retryAfterMs !== undefined && retryAfterMs >= LONG_RETRY_DAILY_THRESHOLD_MS);
    if (isPerDay) {
      return {
        errorClass: 'daily_exhausted',
        httpStatus: status ?? 429,
        retryAfterMs:
          retryAfterMs !== undefined && retryAfterMs >= LONG_RETRY_DAILY_THRESHOLD_MS
            ? retryAfterMs
            : Math.max(ONE_MINUTE_MS, nextPacificMidnightMs(nowMs) - nowMs),
        reason: parsed.quotaIds[0] ?? 'daily_quota_exhausted',
      };
    }
    return {
      errorClass: 'rate_limited',
      httpStatus: status ?? 429,
      retryAfterMs:
        retryAfterMs !== undefined && retryAfterMs > 0
          ? retryAfterMs
          : DEFAULT_RATE_LIMIT_COOLDOWN_MS,
      reason: parsed.quotaIds[0] ?? 'rate_limit_exceeded',
    };
  }

  if (status === 401) {
    return {
      errorClass: 'credential_invalid',
      httpStatus: 401,
      reason: 'unauthorized',
    };
  }

  if (status === 403) {
    const keyOrBilling =
      /api_key_invalid|invalid api key|api key not valid|billing|suspended|disabled|unregistered callers/i.test(
        lower,
      );
    if (keyOrBilling || !/model.*not|safety|blocked/i.test(lower)) {
      return {
        errorClass: 'credential_invalid',
        httpStatus: 403,
        reason: parsed.reasons[0] ?? 'forbidden_credential',
      };
    }
  }

  if (status === 404) {
    return {
      errorClass: 'model_unavailable',
      httpStatus: 404,
      reason: 'model_not_found',
    };
  }

  if (
    status === 400 ||
    status === 422 ||
    /safety|content_filter|prohibited_content|recitation|invalid_argument|schema/i.test(lower)
  ) {
    return {
      errorClass: 'bad_request',
      httpStatus: status,
      reason: parsed.status ?? 'bad_request_or_safety',
    };
  }

  if (status === 402) {
    return {
      errorClass: 'credential_invalid',
      httpStatus: 402,
      reason: 'insufficient_credits',
    };
  }

  if (
    (status !== undefined && status >= 500 && status <= 599) ||
    status === 408 ||
    /timeout|timed out|aborted|fetch failed|econnreset|enotfound|eai_again|socket hang up|network/i.test(
      lower,
    )
  ) {
    return {
      errorClass: 'transient',
      httpStatus: status,
      reason: status ? `http_${status}` : 'network_or_timeout',
    };
  }

  if (/model .* (not found|does not exist|not supported|deprecated|retired)/i.test(lower)) {
    return {
      errorClass: 'model_unavailable',
      httpStatus: status,
      reason: 'model_unsupported',
    };
  }

  return {
    errorClass: 'bad_request',
    httpStatus: status,
    reason: 'unclassified_error',
  };
}
