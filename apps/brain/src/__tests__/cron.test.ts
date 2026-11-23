import { describe, expect, it } from 'vitest';
import { computeNextCronFireAt, parseCronExpression } from '../cron.js';

describe('Zero-dependency 5-field Cron parser', () => {
  it('computes next fire time accurately with timezone support', () => {
    // 2026-11-22T19:30:00Z is 2026-11-23 03:30 Asia/Shanghai (UTC+8)
    // Next 04:00 Asia/Shanghai is 2026-11-22T20:00:00.000Z
    const next = computeNextCronFireAt(
      '0 4 * * *',
      'Asia/Shanghai',
      new Date('2026-11-22T19:30:00.000Z'),
    );
    expect(next?.toISOString()).toBe('2026-11-22T20:00:00.000Z');

    // If already past 04:00 Shanghai (20:30Z = 04:30 CST), rolls to next day 20:00Z
    const nextDay = computeNextCronFireAt(
      '0 4 * * *',
      'Asia/Shanghai',
      new Date('2026-11-22T20:30:00.000Z'),
    );
    expect(nextDay?.toISOString()).toBe('2026-11-23T20:00:00.000Z');
  });

  it('supports steps, ranges, lists, and weekdays', () => {
    const parsed = parseCronExpression('*/15 9-17 * * 1-5');
    expect(parsed.minutes).toEqual([0, 15, 30, 45]);
    // 2026-11-22 is Sunday -> next Monday 09:00 UTC is 2026-11-23T09:00:00.000Z
    const next = computeNextCronFireAt(
      '*/15 9-17 * * 1-5',
      'UTC',
      new Date('2026-11-22T12:00:00.000Z'),
    );
    expect(next?.toISOString()).toBe('2026-11-23T09:00:00.000Z');
  });

  it('returns null cleanly within the 2-year horizon for impossible dates like Feb 30', () => {
    const next = computeNextCronFireAt(
      '0 0 30 2 *',
      'UTC',
      new Date('2026-01-01T00:00:00.000Z'),
    );
    expect(next).toBeNull();
  });
});
