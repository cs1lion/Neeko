import { describe, expect, it } from 'vitest';
import { InboxEventSchema, TraceparentSchema } from '../index.js';

const VALID = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('W3C traceparent protocol validation', () => {
  it('accepts canonical 00 lowercase traceparent values', () => {
    expect(TraceparentSchema.parse(VALID)).toBe(VALID);
  });

  it('rejects malformed, uppercase, wrong-version, and all-zero values', () => {
    for (const value of [
      'not-a-traceparent',
      VALID.toUpperCase(),
      'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7',
    ]) {
      expect(TraceparentSchema.safeParse(value).success).toBe(false);
    }
  });

  it('blocks malformed traceparent at the InboxEvent boundary', () => {
    const event = {
      id: 'evt_bad_trace',
      source: 'user_im' as const,
      idempotencyKey: 'bad-trace',
      timestamp: new Date().toISOString(),
      trustLevel: 'trusted' as const,
      payload: {},
      traceparent: 'malformed',
    };
    expect(InboxEventSchema.safeParse(event).success).toBe(false);
  });
});
