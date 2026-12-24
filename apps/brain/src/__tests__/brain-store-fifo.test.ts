import { acquireTestLease } from './test-lease.js';
import { createFixedClock } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';

describe('SqliteBrainStore timer deterministic FIFO ordering', () => {
  it('preserves insertion order in listTimers() and fireDueTimers() for same-millisecond timers', () => {
    const clock = createFixedClock('2026-12-06T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);

    // Insert non-lexicographical IDs at identical timestamp to ensure rowid tie-breaking is active.
    const ids = ['tmr_z', 'tmr_a', 'tmr_m'];
    for (const id of ids) {
      store.upsertTimer({
        id,
        kind: 'follow_up',
        label: `Label ${id}`,
        status: 'pending',
        createdAt: clock.nowIso(),
        fireAt: clock.nowIso(),
        payload: { seqTag: id },
      });
    }

    expect(store.listTimers().map((t) => t.id)).toEqual(ids);

    const fired = store.fireDueTimers();
    expect(fired.map((f) => f.timer.id)).toEqual(ids);
    store.close();
  });
});
