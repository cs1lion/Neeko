import { describe, expect, it } from 'vitest';
import { createRateLimitedOtlpErrorLogger } from '../init.js';

describe('createRateLimitedOtlpErrorLogger', () => {
  it('logs once per interval and reports suppressed failures', () => {
    let clock = 1_000;
    const warnings: string[] = [];
    const log = createRateLimitedOtlpErrorLogger('OTLP export failed', {
      intervalMs: 60_000,
      now: () => clock,
      warn: (message) => warnings.push(message),
    });

    log(new Error('connect ECONNREFUSED'));
    clock += 1_000;
    log(new Error('connect ECONNREFUSED'));
    expect(warnings).toHaveLength(1);

    clock += 60_000;
    log(new Error('connect ECONNREFUSED'));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('ECONNREFUSED');
    expect(warnings[1]).toContain('1 similar errors suppressed');
  });
});
