import { context, trace } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import {
  createSpanLinkFromTraceparent,
  extractContextFromTraceparent,
  generateTraceparent,
  injectTraceparent,
  parseTraceparent,
} from '../w3c.js';

describe('W3C traceparent utilities', () => {
  it('generates valid W3C traceparent headers', () => {
    const tp = generateTraceparent();
    expect(tp).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);

    const parsed = parseTraceparent(tp);
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe('00');
    expect(parsed?.sampled).toBe(true);
  });

  it('rejects malformed, version ff, and all-zero traceparent values', () => {
    expect(parseTraceparent(undefined)).toBeNull();
    expect(parseTraceparent('not-a-header')).toBeNull();
    expect(
      parseTraceparent('ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'),
    ).toBeNull();
    expect(
      parseTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01'),
    ).toBeNull();
    expect(
      parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01'),
    ).toBeNull();
  });

  it('round-trips traceparent through extract -> inject without losing trace_id', () => {
    const incoming =
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const extracted = extractContextFromTraceparent(incoming);
    const spanCtx = trace.getSpanContext(extracted);

    expect(spanCtx?.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(spanCtx?.spanId).toBe('00f067aa0ba902b7');

    const reinjected = injectTraceparent(extracted);
    expect(reinjected).toBe(incoming);
  });

  it('falls back gracefully to base context when header is invalid', () => {
    const base = context.active();
    const extracted = extractContextFromTraceparent('invalid-header', base);
    expect(extracted).toBe(base);
  });

  it('creates an OTel Span Link from persisted remote_task traceparent', () => {
    const tp = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const link = createSpanLinkFromTraceparent(tp, {
      'neeko.remote_task_id': 'task-1',
    });
    expect(link).toBeDefined();
    expect(link?.context.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(link?.context.spanId).toBe('00f067aa0ba902b7');
    expect(link?.context.isRemote).toBe(true);
    expect(link?.attributes?.['neeko.remote_task_id']).toBe('task-1');

    expect(createSpanLinkFromTraceparent('bad')).toBeUndefined();
  });
});
