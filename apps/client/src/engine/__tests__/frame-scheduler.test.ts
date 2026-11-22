import { describe, expect, it } from 'vitest';
import { FrameScheduler } from '../frame-scheduler.js';

describe('FrameScheduler', () => {
  it('runs at 60fps while active, steps down to 30fps after idle timeout, and wakes instantly on activity', () => {
    const scheduler = new FrameScheduler(0, { idleTimeoutMs: 6000, activeFps: 60, idleFps: 30 });

    // Simulate 120Hz ProMotion display ticks (8.333ms) during active 60fps window (first 1s)
    let activeRenders = 0;
    for (let i = 0; i < 120; i++) {
      const decision = scheduler.tick(i * (1000 / 120), false);
      expect(decision.mode).toBe('active_60');
      if (decision.shouldRender) activeRenders += 1;
    }
    expect(activeRenders).toBeGreaterThanOrEqual(58);
    expect(activeRenders).toBeLessThanOrEqual(62);

    // Advance past 6000ms idle threshold and measure 1s of 60Hz VSync ticks (16.667ms)
    let idleRenders = 0;
    for (let i = 0; i < 60; i++) {
      const nowMs = 7000 + i * (1000 / 60);
      const decision = scheduler.tick(nowMs, false);
      expect(decision.mode).toBe('idle_30');
      expect(decision.targetFps).toBe(30);
      if (decision.shouldRender) idleRenders += 1;
    }
    expect(idleRenders).toBeGreaterThanOrEqual(29);
    expect(idleRenders).toBeLessThanOrEqual(31);

    // Activity wakes back to 60fps immediately
    scheduler.markActivity(8500);
    const wakeDecision = scheduler.tick(8517, false);
    expect(wakeDecision.mode).toBe('active_60');
    expect(wakeDecision.targetFps).toBe(60);
  });

  it('pauses completely to 0fps when hidden and resumes cleanly with clamped dt', () => {
    const scheduler = new FrameScheduler(100);
    scheduler.tick(100, false);

    scheduler.setHidden(true, 200);
    const paused = scheduler.tick(50_000, true);
    expect(paused.mode).toBe('paused');
    expect(paused.shouldRender).toBe(false);
    expect(paused.targetFps).toBe(0);

    // Resume after 50 seconds in background
    scheduler.setHidden(false, 50_200);
    const resumed = scheduler.tick(50_216, false);
    expect(resumed.mode).toBe('active_60');
    expect(resumed.shouldRender).toBe(true);
    expect(resumed.deltaSec).toBeLessThanOrEqual(0.05);
  });

  it('respects manual forceIdleFps (30fps power saver)', () => {
    const scheduler = new FrameScheduler(0);
    scheduler.setForceIdleFps(true);
    const decision = scheduler.tick(16, true);
    expect(decision.mode).toBe('idle_30');
    expect(decision.targetFps).toBe(30);
  });
});
