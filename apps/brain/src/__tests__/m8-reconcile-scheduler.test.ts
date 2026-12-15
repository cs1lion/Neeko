import type { ProjectionEvent } from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnifiedProjectionBus } from '../projection-bus.js';
import { RemoteTaskReconcileScheduler } from '../remote-task-coordinator.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('M8.1 P0-2: RemoteTaskReconcileScheduler (on-demand idle sleep)', () => {
  it('registers zero timers and executes zero reconciles over 30 idle minutes when no remote tasks exist', async () => {
    vi.useFakeTimers();
    const bus = new UnifiedProjectionBus();
    let activeCount = 0;
    const reconcile = vi.fn(async () => {});

    const scheduler = new RemoteTaskReconcileScheduler({
      hasActiveTasks: () => activeCount > 0,
      reconcile,
      intervalMs: 300_000,
      projectionBus: bus,
    });

    try {
      expect(scheduler.syncRunningState()).toBe(false);
      expect(scheduler.isRunning()).toBe(false);

      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(reconcile).not.toHaveBeenCalled();
      expect(scheduler.isRunning()).toBe(false);

      // Starting a remote task wakes the scheduler via projection bus
      activeCount = 1;
      const startedEvent: ProjectionEvent = {
        seq: 1,
        sessionId: 'sess_1',
        kind: 'session.started',
        mode: 'coding',
        status: 'running',
        summary: 'running',
        costUsdMicros: 0,
        timestamp: '2026-12-15T12:00:00.000Z',
      };
      bus.emit(startedEvent);
      expect(scheduler.isRunning()).toBe(true);

      await vi.advanceTimersByTimeAsync(300_000);
      expect(reconcile).toHaveBeenCalledTimes(1);

      // Draining all remote tasks stops the scheduler automatically
      activeCount = 0;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(scheduler.isRunning()).toBe(false);

      // Subsequent 30 idle minutes produce zero additional wakeups
      const callsBeforeIdle = reconcile.mock.calls.length;
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(reconcile).toHaveBeenCalledTimes(callsBeforeIdle);
    } finally {
      scheduler.dispose();
    }
  });
});
