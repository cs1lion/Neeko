import { z } from 'zod';

const TRACEPARENT_REGEX = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * W3C traceparent validator for values crossing process boundaries.
 *
 * The lowercase-only format is intentional: all producers in this repo use
 * `createW3CTraceparent()` / OTel injectors, which emit canonical lowercase.
 * Rejecting malformed values here keeps them out of SQLite and out of callbacks.
 */
export function isValidTraceparent(value: string): boolean {
  if (!TRACEPARENT_REGEX.test(value)) {
    return false;
  }
  const [, traceId, spanId] = value.split('-');
  return Boolean(
    traceId &&
      spanId &&
      !/^0+$/.test(traceId) &&
      !/^0+$/.test(spanId),
  );
}

export const TraceparentSchema = z
  .string()
  .min(1)
  .max(55)
  .refine(isValidTraceparent, {
    message: 'traceparent must be a valid W3C 00-<32hex>-<16hex>-<2hex> value',
  });
