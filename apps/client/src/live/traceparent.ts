/**
 * Zero-dependency W3C traceparent generation for the browser client.
 *
 * `apps/client` must never import the OpenTelemetry SDK (the Gateway is the first
 * OTel-enabled hop); this keeps the mobile bundle free of SDK weight while
 * still correlating a voice turn with the Gateway's `neeko.voice.turn` span.
 */

const TRACEPARENT_REGEX = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

function randomNonZeroHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  let hex = '';
  do {
    crypto.getRandomValues(buffer);
    hex = Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('');
  } while (/^0+$/.test(hex));
  return hex;
}

interface ParsedTraceparent {
  readonly version: string;
  readonly traceId: string;
  readonly traceFlags: string;
}

function parseTraceparent(value: string | undefined): ParsedTraceparent | null {
  if (!value) return null;
  const match = TRACEPARENT_REGEX.exec(value.trim().toLowerCase());
  if (!match) return null;
  const [, version, traceId, spanId, flags] = match;
  if (
    !version ||
    !traceId ||
    !spanId ||
    !flags ||
    version === 'ff' ||
    /^0+$/.test(traceId) ||
    /^0+$/.test(spanId)
  ) {
    return null;
  }
  return { version, traceId, traceFlags: flags };
}

/**
 * Creates a valid W3C traceparent. When a parent is supplied, the trace id is
 * preserved and only the span id is regenerated (a child span), so start/end
 * frames of one utterance stay inside the same trace.
 */
export function createW3CTraceparent(
  parentTraceparent?: string,
  sampled = true,
): string {
  const parent = parseTraceparent(parentTraceparent);
  const traceId = parent?.traceId ?? randomNonZeroHex(16);
  const spanId = randomNonZeroHex(8);
  const flags = sampled ? '01' : '00';
  return `00-${traceId}-${spanId}-${flags}`;
}
