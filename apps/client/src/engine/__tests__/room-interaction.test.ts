import {
  createIdleAmbientState,
  DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT,
  type RoomObstacleBox,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { ActivityDirector, ActivityPriorityStack, resolveInitialLoftSpawn } from '../activity-director.js';
import { WaypointNavigator } from '../locomotion-engine.js';
import { createSeededRng } from '../math.js';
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

function isPointInsideBox(x: number, z: number, box: RoomObstacleBox, margin = 0): boolean {
  return (
    x >= box.minX - margin &&
    x <= box.maxX + margin &&
    z >= box.minZ - margin &&
    z <= box.maxZ + margin
  );
}

describe('TouchGestureTracker (anti-accidental tap & drag gaze mapping)', () => {
  it('enforces <10px and <300ms thresholds, rejects drags/long-press/multi-touch, and maps drag gaze to [-1, 1]', () => {
    expect(TAP_MAX_DISTANCE_PX).toBe(10);
    expect(TAP_MAX_DURATION_MS).toBe(300);

    const tracker = new TouchGestureTracker();

    // 1. Valid quick tap: 9px move within 280ms -> tap (never enters drag)
    tracker.onPointerDown({ pointerId: 1, clientX: 100, clientY: 200, timeMs: 1000 });
    expect(
      tracker.onPointerMove({ pointerId: 1, clientX: 109, clientY: 200, timeMs: 1120 }, VIEWPORT),
    ).toBe(false);
    expect(tracker.isDragging()).toBe(false);
    expect(
      tracker.onPointerUp({ pointerId: 1, clientX: 109, clientY: 200, timeMs: 1280 }),
    ).toEqual({ kind: 'tap', clientX: 109, clientY: 200 });

    // 2. Drag to viewport corner -> enters drag and maps gazeX/gazeY to [1, 1]
    tracker.onPointerDown({ pointerId: 2, clientX: 195, clientY: 422, timeMs: 2000 });
    expect(
      tracker.onPointerMove({ pointerId: 2, clientX: 390, clientY: 0, timeMs: 2050 }, VIEWPORT),
    ).toBe(true);
    expect(tracker.isDragging()).toBe(true);
    expect(tracker.gazeX).toBeCloseTo(1, 5);
    expect(tracker.gazeY).toBeCloseTo(1, 5);
    expect(
      tracker.onPointerUp({ pointerId: 2, clientX: 390, clientY: 0, timeMs: 2120 }),
    ).toEqual({ kind: 'drag_end' });

    // 3. Long press >= 300ms with 0px displacement -> drag_end (never tap)
    tracker.onPointerDown({ pointerId: 3, clientX: 150, clientY: 300, timeMs: 3000 });
    expect(
      tracker.onPointerUp({ pointerId: 3, clientX: 150, clientY: 300, timeMs: 3350 }),
    ).toEqual({ kind: 'drag_end' });

    // 4. Multi-touch pinch -> never tap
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

    const r1 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r1.escalationLevel).toBe(1);
    expect(r1.activityOverride).toBeNull();
    expect(r1.quipText.length).toBeGreaterThan(0);

    engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(true);

    engine.step(5.0);
    const r2 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r2.escalationLevel).toBe(2);
    expect(r2.activityOverride?.waypointId).toBe('wp_desk_front');
    expect(r2.activityOverride?.motion).toBe('hands_on_hips');

    for (let i = 0; i < 80; i++) engine.step(0.05);
    expect(engine.state.lampOn).toBe(true);

    engine.step(2.0);
    const r3 = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(engine.state.lampOn).toBe(false);
    expect(r3.escalationLevel).toBe(3);
    expect(r3.activityOverride?.waypointId).toBe('wp_sofa_seat');
    expect(r3.activityOverride?.motion).toBe('sit_idle');
    expect(r3.activityOverride?.durationSec).toBe(20);
    expect(r3.requestCloudReplyInRoom).toBe(true);

    engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    for (let i = 0; i < 1300; i++) engine.step(0.05);
    const afterCooldown = engine.handlePropTap('desk_lamp', { lifeMode: 'quiet_living' });
    expect(afterCooldown.escalationLevel).toBe(1);
  });

  it('handles retro_monitor, neon_switch, window_sill, sofa_cushion, projection_wall, and stage_rug easter egg', () => {
    const engine = new RoomInteractionEngine();

    expect(engine.handlePropTap('retro_monitor', { lifeMode: 'quiet_living' }).openDeskBrief).toBe(true);

    const neon1 = engine.handlePropTap('neon_switch', {
      lifeMode: 'quiet_living',
      currentNeonTheme: 'cream_daily',
    });
    expect(neon1.nextNeonTheme).toBe('sakura_glow');

    const win1 = engine.handlePropTap('window_sill', {
      lifeMode: 'quiet_living',
      currentWeatherOverride: null,
    });
    expect(win1.nextWeatherOverride).toBe('rain');
    expect(win1.activityOverride?.waypointId).toBe('wp_window_stand');

    const sofa = engine.handlePropTap('sofa_cushion', { lifeMode: 'quiet_living' });
    expect(sofa.activityOverride?.waypointId).toBe('wp_sofa_seat');
    expect(sofa.activityOverride?.motion).toBe('sit_idle');

    expect(engine.state.cinemaPreviewActive).toBe(false);
    engine.handlePropTap('projection_wall', { lifeMode: 'quiet_living' });
    expect(engine.state.cinemaPreviewActive).toBe(true);

    const stage = engine.handlePropTap('stage_rug', { lifeMode: 'quiet_living' });
    expect(stage.stageToggle).toBe(true);
    expect(engine.state.stageActive).toBe(true);

    const pulseValues = new Set<number>();
    for (let i = 0; i < 40; i++) {
      engine.step(0.05);
      pulseValues.add(Math.round(engine.state.stageBeatPulse * 100));
    }
    expect(pulseValues.size).toBeGreaterThan(5);

    for (let i = 0; i < 280; i++) engine.step(0.05);
    expect(engine.state.stageActive).toBe(false);
    expect(engine.state.stageBeatPulse).toBe(0);
  });
});

describe('WaypointNavigator, InitialLoftSpawn & ActivityDirector', () => {
  it('routes across all 6 waypoints obstacle-free, clamps dt spikes, and aligns sit posture', () => {
    const navigator = new WaypointNavigator(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT, 'wp_stage_center');
    const out = {
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      zone: 'stage' as const,
      waypointId: 'wp_stage_center',
      posture: 'stand' as const,
      isMoving: false,
      speedMps: 0,
      seatOffsetY: 0,
    };

    navigator.step(0, out);
    expect(out.x).toBeCloseTo(0, 5);
    expect(out.z).toBeCloseTo(0.08, 5);
    expect(out.posture).toBe('stand');

    navigator.teleportToWaypoint('wp_desk_front');
    navigator.setDestination('wp_window_stand');
    let obstacleHit = false;
    for (let steps = 0; steps < 600; steps++) {
      navigator.step(0.02, out);
      for (const box of DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT.obstacles) {
        if (isPointInsideBox(out.x, out.z, box, 0.005)) obstacleHit = true;
      }
      if (!out.isMoving && out.waypointId === 'wp_window_stand') break;
    }
    expect(obstacleHit).toBe(false);
    expect(out.waypointId).toBe('wp_window_stand');
    expect(out.zone).toBe('window');

    for (const wp of DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT.waypoints) {
      navigator.teleportToWaypoint('wp_stage_center');
      navigator.setDestination(wp.id);
      for (let i = 0; i < 600; i++) {
        navigator.step(0.02, out);
        if (!out.isMoving && out.waypointId === wp.id) break;
      }
      expect(out.waypointId).toBe(wp.id);
      expect(out.zone).toBe(wp.zone);
    }

    // Huge dt spike clamping + deceleration on arrival
    navigator.teleportToWaypoint('wp_stage_center');
    navigator.setDestination('wp_sofa_front');
    navigator.step(10.0, out);
    expect(out.isMoving).toBe(true);
    expect(Math.hypot(out.x, out.z - 0.08)).toBeLessThan(0.1);

    let peakSpeed = 0;
    let approachSpeed = 0;
    for (let i = 0; i < 400; i++) {
      navigator.step(0.02, out);
      if (out.speedMps > peakSpeed) peakSpeed = out.speedMps;
      const dist = Math.hypot(out.x - -0.74, out.z - 0.34);
      if (dist > 0.03 && dist < 0.12) approachSpeed = out.speedMps;
      if (!out.isMoving && out.waypointId === 'wp_sofa_front') break;
    }
    expect(out.waypointId).toBe('wp_sofa_front');
    expect(peakSpeed).toBeGreaterThan(0.4);
    expect(approachSpeed).toBeLessThan(peakSpeed);

    // Sofa & desk sit alignment (recalibrated for 143cm / 0.75m standingHipsHeightM)
    navigator.setDestination('wp_sofa_seat');
    for (let i = 0; i < 300; i++) navigator.step(0.02, out);
    expect(out.posture).toBe('sit');
    expect(out.yaw).toBeCloseTo(Math.PI / 2, 2);
    expect(out.seatOffsetY).toBeCloseTo(-0.33, 2);

    navigator.teleportToWaypoint('wp_desk_seat');
    navigator.step(0.02, out);
    expect(out.posture).toBe('sit');
    expect(out.yaw).toBeCloseTo(Math.PI, 2);
    expect(out.seatOffsetY).toBeCloseTo(-0.29, 2);
  });

  it('resolves initial loft spawn continuity across reunion, task focus, rain/snow, night, and daytime', () => {
    const reunion = resolveInitialLoftSpawn({
      beijingHour: 15,
      weatherCondition: 'rain',
      offlineDurationSec: 49 * 3600,
      activeToolRunning: false,
      rng: createSeededRng(1),
    });
    expect(reunion.waypointId).toBe('wp_stage_center');
    expect(reunion.initialMotion).toBe('wave');
    expect(reunion.reunionTriggered).toBe(true);

    const task = resolveInitialLoftSpawn({
      beijingHour: 14,
      weatherCondition: 'rain',
      offlineDurationSec: 600,
      activeToolRunning: true,
      rng: createSeededRng(2),
    });
    expect(task.waypointId).toBe('wp_desk_seat');
    expect(task.lifeMode).toBe('task_focus');

    const rain = resolveInitialLoftSpawn({
      beijingHour: 16,
      weatherCondition: 'rain',
      offlineDurationSec: 1200,
      activeToolRunning: false,
      rng: createSeededRng(3),
    });
    expect(rain.waypointId).toBe('wp_window_stand');

    const lateNightVisited = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const s = resolveInitialLoftSpawn({
        beijingHour: 2,
        weatherCondition: 'rain',
        offlineDurationSec: 900,
        activeToolRunning: false,
        rng: createSeededRng(seed),
      });
      lateNightVisited.add(s.waypointId);
    }
    expect(lateNightVisited).toEqual(new Set(['wp_desk_seat', 'wp_sofa_seat']));

    const dayZones = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const s = resolveInitialLoftSpawn({
        beijingHour: 14,
        weatherCondition: 'clear',
        offlineDurationSec: 300,
        activeToolRunning: false,
        rng: createSeededRng(seed * 97),
      });
      dayZones.add(s.zone);
    }
    expect(dayZones).toEqual(new Set(['desk', 'sofa', 'stage']));
  });

  it('enforces ActivityPriorityStack preemption and separates quiet_living, task_focus, and stage_exclusive', () => {
    const stack = new ActivityPriorityStack();
    expect(stack.getActive().layer).toBe('autonomous_routine');
    stack.push({ layer: 'task_focus', waypointId: 'wp_desk_seat', motion: 'sit_idle', focusKind: 'monitor' });
    expect(stack.getActive().layer).toBe('task_focus');
    stack.push({ layer: 'prop_reaction', waypointId: 'wp_desk_front', motion: 'hands_on_hips', focusKind: 'camera' });
    expect(stack.getActive().layer).toBe('prop_reaction');
    stack.push({ layer: 'stage_activity', waypointId: 'wp_stage_center', motion: 'stage_perform', focusKind: 'stage' });
    expect(stack.getActive().layer).toBe('stage_activity');
    stack.clear('stage_activity');
    expect(stack.getActive().layer).toBe('prop_reaction');
    stack.clear('prop_reaction');
    expect(stack.getActive().layer).toBe('task_focus');
    stack.clear('task_focus');
    expect(stack.getActive().layer).toBe('autonomous_routine');

    const director = new ActivityDirector(createSeededRng(0x5b2a));
    const baseAmbient = createIdleAmbientState(new Date().toISOString());
    const out = {
      lifeMode: 'quiet_living' as const,
      layer: 'autonomous_routine' as const,
      activeZone: 'stage' as const,
      recommendedMotion: 'idle' as const,
      focusPointX: 0,
      focusPointY: 1.24,
      focusPointZ: 1.5,
      focusKind: 'camera' as const,
    };

    const target1 = director.step(
      0.05,
      {
        ambientState: baseAmbient,
        weatherCondition: 'clear',
        beijingHour: 15,
        stageActive: false,
        autonomousRoam: true,
        currentZone: 'sofa',
        isMoving: false,
        isSeated: true,
      },
      out,
    );
    expect(target1.dwellDurationSec).toBeGreaterThanOrEqual(18);
    expect(out.lifeMode).toBe('quiet_living');

    const runningAmbient = {
      ...baseAmbient,
      activeTool: {
        toolName: 'github.inspect_ci',
        category: 'github' as const,
        label: '正在巡检仓库 CI',
        status: 'running' as const,
        startedAt: new Date().toISOString(),
      },
    };
    const taskTarget = director.step(
      0.05,
      {
        ambientState: runningAmbient,
        weatherCondition: 'clear',
        beijingHour: 15,
        stageActive: false,
        autonomousRoam: true,
        currentZone: 'sofa',
        isMoving: false,
        isSeated: true,
      },
      out,
    );
    expect(out.lifeMode).toBe('task_focus');
    expect(out.focusKind).toBe('monitor');
    expect(taskTarget.waypointId).toBe('wp_desk_seat');

    const stageTarget = director.step(
      0.05,
      {
        ambientState: runningAmbient,
        weatherCondition: 'clear',
        beijingHour: 15,
        stageActive: true,
        autonomousRoam: true,
        currentZone: 'desk',
        isMoving: false,
        isSeated: true,
      },
      out,
    );
    expect(out.lifeMode).toBe('stage_exclusive');
    expect(out.recommendedMotion).toBe('stage_perform');
    expect(stageTarget.waypointId).toBe('wp_stage_center');

    const finishedAmbient = {
      ...baseAmbient,
      activeTool: { ...runningAmbient.activeTool, status: 'completed' as const },
    };
    for (let i = 0; i < 120; i++) {
      director.step(
        0.05,
        {
          ambientState: finishedAmbient,
          weatherCondition: 'clear',
          beijingHour: 15,
          stageActive: false,
          autonomousRoam: true,
          currentZone: 'stage',
          isMoving: false,
          isSeated: false,
        },
        out,
      );
    }
    expect(out.lifeMode).toBe('quiet_living');
    expect(out.layer).toBe('autonomous_routine');
  });
});
