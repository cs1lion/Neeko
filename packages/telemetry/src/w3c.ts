import { randomBytes } from 'node:crypto';
import {
  context,
  trace,
  TraceFlags,
  type Context,
  type Link,
  type Span,
  type TextMapGetter,
  type TextMapSetter,
} from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';

const TRACEPARENT_REGEX =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const ALL_ZERO_TRACE_ID = '0'.repeat(32);
const ALL_ZERO_SPAN_ID = '0'.repeat(16);

const propagator = new W3CTraceContextPropagator();

export interface ParsedTraceparent {
  version: string;
  traceId: string;
  spanId: string;
  traceFlags: number;
  sampled: boolean;
}

type Carrier = Record<string, string | undefined>;

const carrierGetter: TextMapGetter<Carrier> = {
  keys(carrier) {
    return Object.keys(carrier);
  },
  get(carrier, key) {
    return carrier[key];
  },
};

const carrierSetter: TextMapSetter<Carrier> = {
  set(carrier, key, value) {
    carrier[key] = value;
  },
};

function randomNonZeroHex(bytes: number): string {
  while (true) {
    const hex = randomBytes(bytes).toString('hex');
    if (!/^0+$/.test(hex)) {
      return hex;
    }
  }
}

/**
 * Generates a valid W3C traceparent string: `00-<32hex>-<16hex>-<01|00>`.
 */
export function generateTraceparent(sampled = true): string {
  const traceId = randomNonZeroHex(16);
  const spanId = randomNonZeroHex(8);
  const flags = sampled ? '01' : '00';
  return `00-${traceId}-${spanId}-${flags}`;
}

/**
 * Parses and validates a W3C traceparent header. Returns null if malformed.
 */
export function parseTraceparent(
  header: string | undefined | null,
): ParsedTraceparent | null {
  if (!header || typeof header !== 'string') {
    return null;
  }
  const normalized = header.trim().toLowerCase();
  const match = TRACEPARENT_REGEX.exec(normalized);
  if (!match) {
    return null;
  }

  const [, version, traceId, spanId, flagsHex] = match;
  if (
    !version ||
    !traceId ||
    !spanId ||
    !flagsHex ||
    version === 'ff' ||
    traceId === ALL_ZERO_TRACE_ID ||
    spanId === ALL_ZERO_SPAN_ID
  ) {
    return null;
  }

  const traceFlags = Number.parseInt(flagsHex, 16);
  return {
    version,
    traceId,
    spanId,
    traceFlags,
    sampled: (traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED,
  };
}

/**
 * Extracts an OTel Context from a W3C traceparent string.
 * Falls back cleanly to `baseContext` if the header is missing or invalid.
 */
export function extractContextFromTraceparent(
  traceparent: string | undefined | null,
  baseContext: Context = context.active(),
): Context {
  const parsed = parseTraceparent(traceparent);
  if (!parsed) {
    return baseContext;
  }
  const normalizedHeader = `${parsed.version}-${parsed.traceId}-${parsed.spanId}-${parsed.traceFlags
    .toString(16)
    .padStart(2, '0')}`;
  return propagator.extract(
    baseContext,
    { traceparent: normalizedHeader },
    carrierGetter,
  );
}

/**
 * Injects the active (or given) OTel Context into a W3C traceparent string.
 */
export function injectTraceparent(
  ctx: Context = context.active(),
): string | undefined {
  const carrier: Carrier = {};
  propagator.inject(ctx, carrier, carrierSetter);
  return carrier.traceparent;
}

/**
 * Injects a W3C traceparent directly from an explicit Span reference.
 */
export function injectTraceparentFromSpan(span: Span): string | undefined {
  return injectTraceparent(trace.setSpan(context.active(), span));
}

/**
 * Converts a persisted W3C traceparent (e.g. from SQLite `remote_tasks` or
 * MCP webhook callbacks) into an OpenTelemetry Span Link.
 */
export function createSpanLinkFromTraceparent(
  traceparent: string | undefined | null,
  attributes?: Record<string, string | number | boolean>,
): Link | undefined {
  const parsed = parseTraceparent(traceparent);
  if (!parsed) {
    return undefined;
  }
  return {
    context: {
      traceId: parsed.traceId,
      spanId: parsed.spanId,
      traceFlags: parsed.traceFlags,
      isRemote: true,
    },
    attributes,
  };
}
