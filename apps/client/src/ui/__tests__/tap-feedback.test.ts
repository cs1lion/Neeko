import { describe, expect, it } from 'vitest';
import {
  TAP_BURST_DURATION_MS,
  appendTapBurst,
  createTapBurst,
  getNextBurstPruneDelayMs,
  pruneExpiredTapBursts,
} from '../tap-feedback.js';

describe('Porcelain Tactile Tap Feedback Queue', () => {
  it('clamps burst coordinates cleanly inside viewport safe margins', () => {
    const burst = createTapBurst({
      id: 1,
      x: 4,
      y: 10,
      kind: 'pat',
      label: '摸摸头 ♪',
      nowMs: 1000,
      viewportWidth: 390,
      viewportHeight: 844,
    });
    expect(burst.x).toBe(24);
    expect(burst.y).toBe(56);
    expect(burst.label).toBe('摸摸头 ♪');
  });

  it('prunes expired bursts and caps concurrent bursts for mobile smoothness', () => {
    let list = appendTapBurst(
      [],
      createTapBurst({ id: 1, x: 100, y: 100, kind: 'ripple', nowMs: 1000 }),
      1000,
      3,
    );
    list = appendTapBurst(
      list,
      createTapBurst({ id: 2, x: 120, y: 120, kind: 'ripple', nowMs: 1100 }),
      1100,
      3,
    );
    list = appendTapBurst(
      list,
      createTapBurst({ id: 3, x: 140, y: 140, kind: 'pat', nowMs: 1200 }),
      1200,
      3,
    );
    list = appendTapBurst(
      list,
      createTapBurst({ id: 4, x: 160, y: 160, kind: 'poke', nowMs: 1300 }),
      1300,
      3,
    );

    expect(list.map((b) => b.id)).toEqual([2, 3, 4]);

    // Advance past ripple duration for id=2 (1100 + 560 = 1660), while pat/poke survive
    const afterRipple = pruneExpiredTapBursts(list, 1700);
    expect(afterRipple.map((b) => b.id)).toEqual([3, 4]);

    // Next prune delay should point to poke (id=4: 1300 + 1050 - 1700 = 650) vs pat (id=3: 1200 + 1150 - 1700 = 650)
    const delay = getNextBurstPruneDelayMs(afterRipple, 1700);
    expect(delay).toBe(TAP_BURST_DURATION_MS.pat - 500);
  });

  it('returns null prune delay when no bursts are active', () => {
    expect(getNextBurstPruneDelayMs([], 2000)).toBeNull();
  });
});
