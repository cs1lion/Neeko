import { describe, expect, it } from 'vitest';
import { createW3CTraceparent } from '../traceparent.js';

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(01|00)$/;

describe('createW3CTraceparent', () => {
  it('creates a valid non-zero W3C traceparent', () => {
    const header = createW3CTraceparent();
    const match = TRACEPARENT.exec(header);
    expect(match).not.toBeNull();
    expect(match?.[1]).not.toBe('0'.repeat(32));
    expect(match?.[2]).not.toBe('0'.repeat(16));
    expect(match?.[3]).toBe('01');
  });

  it('keeps the parent trace id and regenerates the span id', () => {
    const parent = createW3CTraceparent();
    const child = createW3CTraceparent(parent);
    const parentMatch = TRACEPARENT.exec(parent);
    const childMatch = TRACEPARENT.exec(child);
    expect(childMatch?.[1]).toBe(parentMatch?.[1]);
    expect(childMatch?.[2]).not.toBe(parentMatch?.[2]);
  });

  it('ignores a malformed parent instead of echoing garbage', () => {
    const header = createW3CTraceparent('not-a-traceparent');
    expect(TRACEPARENT.test(header)).toBe(true);
  });
});
