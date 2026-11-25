import { describe, expect, it } from 'vitest';
import {
  LAMP_ESCALATION_WINDOW_SEC,
  RoomInteractionEngine,
} from '../room-interaction-engine.js';
import {
  TAP_MAX_DISTANCE_PX,
  TAP_MAX_DURATION_MS,
  TouchGestureTracker,
} from '../touch-gesture.js';

const VIEWPORT = { left: 0, top: 0, width: 390, height: 844 };

describe('TouchGestureTracker iPhone tap anti-accidental trigger (<10px && <300ms, no multi-touch)', () => {
  it('enforces <10px and <300ms thresholds and rejects drags and multi-touch pinches', () => {
    expect(TAP_MAX_DISTANCE_PX).toBe(10);
    expect(TAP_MAX_DURATION_MS).toBe(300);

    const tracker = new TouchGestureTracker();

    // 1. Valid quick tap: 9px move within 280ms -> tap
    tracker.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, timeMs: 1000 });
    expect(
      tracker.onPointerMove({ pointerId: 1, clientX: 109, clientY: 200, timeMs: 1120 }, VIEWPORT),
    ).toBe(false);
    expect(
      tracker.onPointerUp({ pointerId: 1, clientX: 109, clientY: 200, timeMs: 1280 }),
    ).toEqual({ kind: 'tap', clientX: 109, clientY: 200 });

    // 2. Drag >= 10px in short time -> drag_end (never tap)
    tracker.onPointerDown({ pointerId: 2, clientX: 100, clientY: 200, timeMs: 2000 });
    expect(
      tracker.onPointerMove({ pointerId: 2, clientX: 114, clientY: 200, timeMs: 2050 }, VIEWPORT),
    ).toBe(true);
    expect(
      tracker.onPointerUp({ pointerId: 2, clientX: 114, clientY: 200, timeMs: 2120 }),
    ).toEqual({ kind: 'drag_end' });

    // 3. Long press >= 300ms with 0px displacement -> never tap
    tracker.onPointerDown({ pointerId: 3, clientX: 150, clientY: 300, timeMs: 3000 });
    expect(
      tracker.onPointerUp({ pointerId: 3, clientX: 150, clientY: 300, timeMs: 3350 }),
    ).toEqual({ kind: 'drag_end' });

    // 4. Multi-touch pinch (2nd pointer joins before 1st releases) -> never tap
    tracker.onPointerDown({ pointerId: 4, clientX: 120, clientY: 220, timeMs: 4000 });
    tracker.onPointerDown({ pointerId: 5, clientX: 220, clientY: 320, timeMs: 4030 });
    expect(
      tracker.onPointerUp({ pointerId: 4, clientX: 121, clientY: 221, timeMs: 4120 }),
    ).toEqual({ kind: 'drag_end' });
    expect(
      tracker.onPointerUp({ pointerId: 5, clientX: 220, clientY: 320, timeMs: 4140 }),
    ).toEqual({ kind: 'none' });
  });
});

describe('RoomInteractionEngine (60s 3-stage lamp escalation, 5 props & stage easter egg)', () => {
  it('runs 3-stage 60s desk_lamp escalation (quips -> walk & relight -> 20s sofa sulk) and decays after 60s', () => {
    expect(LAMP_ESCALATION_WINDOW_SEC).toBe(60);
    const engine = new RoomInteractionEngine();
    expect(engine.state.lampOn).toBe(true);

    // Level 1: 1st toggle off -> startled look, lamp turns off
    const r1 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r1.escalationLevel).toBe(1);
    expect(r1.activityOverride).toBeNull();
    expect(r1.quipText.length).toBeGreaterThan(0);

    // Turn lamp back on cleanly
    engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(true);

    // Level 2: 2nd toggle off within 60s -> walks back to wp_desk_front and restores lamp!
    engine.step(5.0);
    const r2 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r2.escalationLevel).toBe(2);
    expect(r2.activityOverride?.waypointId).toBe('wp_desk_front');
    expect(r2.activityOverride?.motion).toBe('hands_on_hips');

    // Step 4s until Neeko walks up to desk & clicks lamp back on
    for (let i = 0; i < 80; i++) {
      engine.step(0.05);
    }
    expect(engine.state.lampOn).toBe(true);

    // Level 3: 3rd toggle off within 60s -> dramatic 20s sulk on sofa!
    engine.step(2.0);
    const r3 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r3.escalationLevel).toBe(3);
    expect(r3.activityOverride?.waypointId).toBe('wp_sofa_seat');
    expect(r3.activityOverride?.motion).toBe('sit_idle');
    expect(r3.activityOverride?.durationSec).toBe(20);
    expect(r3.requestCloudReplyInRoom).toBe(true);

    // Wait > 60s -> window decays so next off resets back to Level 1
    engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' }); // turn on
    for (let i = 0; i < 1300; i++) {
      engine.step(0.05);
    }
    const afterCooldown = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(afterCooldown.escalationLevel).toBe(1);
  });

  it('handles retro_monitor, neon_switch, window_sill, sofa_cushion, projection_wall, and stage_rug easter egg', () => {
    const engine = new RoomInteractionEngine();

    // Retro monitor -> opens Desk Brief drawer
    const mon = engine.handlePropTap('retro_monitor', { lifeMode: 'quiet_living' });
    expect(mon.openDeskBrief).toBe(true);

    // Neon switch -> cycles theme
    const neon1 = engine.handlePropTap('neon_switch', {
      lifeMode: 'quiet_living',
      currentNeonTheme: 'cream_daily',
    });
    expect(neon1.nextNeonTheme).toBe('sakura_glow');

    // Window sill -> cycles weather to cloudy/rain and walks to window on rain in quiet_living
    const win1 = engine.handlePropTap('window_sill', {
      lifeMode: 'quiet_living',
      currentWeatherOverride: null,
    });
    expect(win1.nextWeatherOverride).toBe('rain');
    expect(win1.activityOverride?.waypointId).toBe('wp_window_stand');

    // Sofa cushion -> invites Neeko to sofa seat
    const sofa = engine.handlePropTap('sofa_cushion', { lifeMode: 'quiet_living' });
    expect(sofa.activityOverride?.waypointId).toBe('wp_sofa_seat');
    expect(sofa.activityOverride?.motion).toBe('sit_idle');

    // Projection wall -> toggles cinema preview bounce light
    expect(engine.state.cinemaPreviewActive).toBe(false);
    engine.handlePropTap('projection_wall', { lifeMode: 'quiet_living' });
    expect(engine.state.cinemaPreviewActive).toBe(true);

    // Stage rug easter egg -> activates rhythmic beatPulse performance, stops cleanly after duration
    const stage = engine.handlePropTap('stage_rug', { lifeMode: 'quiet_living' });
    expect(stage.stageToggle).toBe(true);
    expect(engine.state.stageActive).toBe(true);

    const pulseValues = new Set<number>();
    for (let i = 0; i < 40; i++) {
      engine.step(0.05);
      pulseValues.add(Math.round(engine.state.stageBeatPulse * 100));
    }
    expect(pulseValues.size).toBeGreaterThan(5);

    // Advance past 14s stage preview duration -> stops automatically
    for (let i = 0; i < 280; i++) {
      engine.step(0.05);
    }
    expect(engine.state.stageActive).toBe(false);
    expect(engine.state.stageBeatPulse).toBe(0);
  });
});
