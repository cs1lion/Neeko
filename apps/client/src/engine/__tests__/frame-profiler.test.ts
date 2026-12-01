import { describe, expect, it } from 'vitest';
import {
  createInitialFrameProfilerSnapshot,
  FrameProfiler,
  PROFILE_SUBSYSTEMS,
} from '../frame-profiler.js';

describe('FrameProfiler', () => {
  it('records subsystem timings into fixed ring buffers and computes avg/p95/max accurately', () => {
    let fakeClockMs = 100;
    const profiler = new FrameProfiler({
      capacity: 10,
      budgetMs: 16.67,
      nowMs: () => fakeClockMs,
    });
    const snap = createInitialFrameProfilerSnapshot(10, 16.67);

    // Record 10 frames with deterministic durations (10th frame spikes over budget)
    for (let f = 1; f <= 10; f++) {
      profiler.beginFrame();

      profiler.beginSubsystem('runtime');
      fakeClockMs += f === 10 ? 10 : 1;
      profiler.endSubsystem('runtime');

      profiler.beginSubsystem('mixer');
      fakeClockMs += 0.5;
      profiler.endSubsystem('mixer');

      profiler.recordSubsystemMs('compositor', 0.4);
      profiler.recordSubsystemMs('expressions', 0.3);
      profiler.recordSubsystemMs('lookAt', 0.2);

      profiler.beginSubsystem('springBones');
      fakeClockMs += f === 10 ? 8 : 0.5;
      profiler.endSubsystem('springBones');

      // Explicit totalMs or elapsed since beginFrame
      fakeClockMs += f === 10 ? 2 : 0;
      profiler.endFrame();
    }

    profiler.snapshotInto(snap);
    expect(snap.sampleCount).toBe(10);
    expect(snap.overBudgetCount).toBe(1);
    expect(snap.subsystems.runtime.lastMs).toBeCloseTo(10, 5);
    expect(snap.subsystems.runtime.maxMs).toBeCloseTo(10, 5);
    expect(snap.subsystems.runtime.avgMs).toBeCloseTo((9 * 1 + 10) / 10, 5);
    expect(snap.subsystems.runtime.p95Ms).toBeCloseTo(10, 5);
    expect(snap.subsystems.compositor.avgMs).toBeCloseTo(0.4, 5);
    expect(snap.subsystems.total.maxMs).toBeCloseTo(20.5, 5);
  });

  it('wraps around ring buffer capacity without growing memory and resets cleanly', () => {
    const profiler = new FrameProfiler({ capacity: 4, budgetMs: 16.67 });
    const snap = createInitialFrameProfilerSnapshot(4, 16.67);

    for (let i = 1; i <= 6; i++) {
      profiler.beginFrame();
      for (const sub of PROFILE_SUBSYSTEMS) {
        if (sub !== 'total') {
          profiler.recordSubsystemMs(sub, i);
        }
      }
      profiler.endFrame(i * 6);
    }

    profiler.snapshotInto(snap);
    expect(snap.sampleCount).toBe(4);
    expect(profiler.getTotalRecordedFrames()).toBe(6);
    // Retained samples are [3, 4, 5, 6]
    expect(snap.subsystems.runtime.avgMs).toBeCloseTo((3 + 4 + 5 + 6) / 4, 5);
    expect(snap.subsystems.runtime.lastMs).toBeCloseTo(6, 5);
    expect(snap.subsystems.total.lastMs).toBeCloseTo(36, 5);

    profiler.reset();
    profiler.snapshotInto(snap);
    expect(snap.sampleCount).toBe(0);
    expect(snap.overBudgetCount).toBe(0);
    expect(snap.subsystems.runtime.avgMs).toBe(0);
  });
});
