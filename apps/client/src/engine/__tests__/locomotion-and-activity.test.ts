import {
  createIdleAmbientState,
  DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT,
  type RoomObstacleBox,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { ActivityDirector, ActivityPriorityStack, resolveInitialLoftSpawn } from '../activity-director.js';
import { WaypointNavigator } from '../locomotion-engine.js';
import { createSeededRng } from '../math.js';

function isPointInsideBox(x: number, z: number, box: RoomObstacleBox, margin = 0): boolean {
  return (
    x >= box.minX - margin &&
    x <= box.maxX + margin &&
    z >= box.minZ - margin &&
    z <= box.maxZ + margin
  );
}

describe('WaypointNavigator', () => {
  it('initializes at the target waypoint with exact blueprint coordinates and posture', () => {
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
    expect(out.yaw).toBeCloseTo(0, 5);
    expect(out.zone).toBe('stage');
    expect(out.waypointId).toBe('wp_stage_center');
    expect(out.posture).toBe('stand');
    expect(out.isMoving).toBe(false);
    expect(out.seatOffsetY).toBe(0);
  });

  it('routes across all 6 waypoints without intersecting desk or sofa obstacles along standing paths', () => {
    const navigator = new WaypointNavigator(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT, 'wp_desk_front');
    const out = {
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      zone: 'desk' as const,
      waypointId: 'wp_desk_front',
      posture: 'stand' as const,
      isMoving: false,
      speedMps: 0,
      seatOffsetY: 0,
    };

    // Route wp_desk_front -> wp_window_stand must reject the clipped direct edge and detour cleanly
    navigator.setDestination('wp_window_stand');
    let steps = 0;
    while (steps < 600) {
      navigator.step(0.02, out);
      steps += 1;
      for (const box of DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT.obstacles) {
        expect(isPointInsideBox(out.x, out.z, box, 0.005)).toBe(false);
      }
      if (!out.isMoving && out.waypointId === 'wp_window_stand') {
        break;
      }
    }

    expect(out.waypointId).toBe('wp_window_stand');
    expect(out.zone).toBe('window');
    expect(out.isMoving).toBe(false);

    // Every standing waypoint in the blueprint must be reachable from stage center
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
  });

  it('turns smoothly toward travel heading, decelerates on arrival, and clamps huge dt spikes', () => {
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

    navigator.setDestination('wp_sofa_front');
    // Huge delta spike (e.g. tab resume) must be clamped to <= 50ms so avatar never teleports
    navigator.step(10.0, out);
    expect(out.isMoving).toBe(true);
    expect(Math.hypot(out.x, out.z - 0.08)).toBeLessThan(0.1);

    let peakSpeed = 0;
    let approachSpeed = 0;
    for (let i = 0; i < 400; i++) {
      navigator.step(0.02, out);
      if (out.speedMps > peakSpeed) {
        peakSpeed = out.speedMps;
      }
      const dist = Math.hypot(out.x - -0.74, out.z - 0.34);
      if (dist > 0.03 && dist < 0.12) {
        approachSpeed = out.speedMps;
      }
      if (!out.isMoving && out.waypointId === 'wp_sofa_front') break;
    }

    expect(out.waypointId).toBe('wp_sofa_front');
    expect(peakSpeed).toBeGreaterThan(0.4);
    expect(approachSpeed).toBeLessThan(peakSpeed);
  });

  it('aligns seatHeightY and facingYawRad when settling into sofa or desk sit waypoints', () => {
    const navigator = new WaypointNavigator(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT, 'wp_sofa_front');
    const out = {
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      zone: 'sofa' as const,
      waypointId: 'wp_sofa_front',
      posture: 'stand' as const,
      isMoving: false,
      speedMps: 0,
      seatOffsetY: 0,
    };

    navigator.setDestination('wp_sofa_seat');
    for (let i = 0; i < 300; i++) {
      navigator.step(0.02, out);
    }

    expect(out.waypointId).toBe('wp_sofa_seat');
    expect(out.posture).toBe('sit');
    expect(out.yaw).toBeCloseTo(Math.PI / 2, 2);
    // Sofa seatHeightY (0.42) < standing hips Y (~0.64) -> negative seatOffsetY
    expect(out.seatOffsetY).toBeLessThan(-0.15);
    expect(out.seatOffsetY).toBeGreaterThanOrEqual(-0.35);

    navigator.teleportToWaypoint('wp_desk_seat');
    navigator.step(0.02, out);
    expect(out.posture).toBe('sit');
    expect(out.yaw).toBeCloseTo(Math.PI, 2);
    expect(out.seatOffsetY).toBeLessThan(-0.12);
    expect(out.seatOffsetY).toBeGreaterThan(-0.26);
  });
});

describe('resolveInitialLoftSpawn', () => {
  it('welcomes owner at stage center when offline >= 48h regardless of rain', () => {
    const spawn = resolveInitialLoftSpawn({
      beijingHour: 15,
      weatherCondition: 'rain',
      offlineDurationSec: 49 * 3600,
      activeToolRunning: false,
      rng: createSeededRng(1),
    });

    expect(spawn.waypointId).toBe('wp_stage_center');
    expect(spawn.zone).toBe('stage');
    expect(spawn.initialMotion).toBe('wave');
    expect(spawn.reunionTriggered).toBe(true);
    expect(spawn.lifeMode).toBe('quiet_living');
  });

  it('places Neeko in focused desk mode when an active tool is running', () => {
    const spawn = resolveInitialLoftSpawn({
      beijingHour: 14,
      weatherCondition: 'rain',
      offlineDurationSec: 600,
      activeToolRunning: true,
      rng: createSeededRng(2),
    });

    expect(spawn.waypointId).toBe('wp_desk_seat');
    expect(spawn.zone).toBe('desk');
    expect(spawn.lifeMode).toBe('task_focus');
    expect(spawn.initialMotion).toBe('sit_idle');
  });

  it('places Neeko by the window during non-late-night rain or snow', () => {
    const rainSpawn = resolveInitialLoftSpawn({
      beijingHour: 16,
      weatherCondition: 'rain',
      offlineDurationSec: 1200,
      activeToolRunning: false,
      rng: createSeededRng(3),
    });
    expect(rainSpawn.waypointId).toBe('wp_window_stand');
    expect(rainSpawn.zone).toBe('window');

    const snowSpawn = resolveInitialLoftSpawn({
      beijingHour: 20,
      weatherCondition: 'snow',
      offlineDurationSec: 1200,
      activeToolRunning: false,
      rng: createSeededRng(4),
    });
    expect(snowSpawn.waypointId).toBe('wp_window_stand');
    expect(snowSpawn.zone).toBe('window');
  });

  it('prefers desk or sofa late at night (23:00-05:00)', () => {
    const visited = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const spawn = resolveInitialLoftSpawn({
        beijingHour: 2,
        weatherCondition: 'rain',
        offlineDurationSec: 900,
        activeToolRunning: false,
        rng: createSeededRng(seed),
      });
      visited.add(spawn.waypointId);
      expect(['wp_desk_seat', 'wp_sofa_seat']).toContain(spawn.waypointId);
    }
    expect(visited.size).toBe(2);
  });

  it('distributes daytime clear spawns deterministically across desk, sofa, and stage', () => {
    const zones = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const spawn = resolveInitialLoftSpawn({
        beijingHour: 14,
        weatherCondition: 'clear',
        offlineDurationSec: 300,
        activeToolRunning: false,
        rng: createSeededRng(seed * 97),
      });
      zones.add(spawn.zone);
    }
    expect(zones.has('desk')).toBe(true);
    expect(zones.has('sofa')).toBe(true);
    expect(zones.has('stage')).toBe(true);
  });
});

describe('ActivityPriorityStack & ActivityDirector', () => {
  it('enforces strict priority preemption (autonomous_routine < task_focus < prop/camera < stage_activity)', () => {
    const stack = new ActivityPriorityStack();
    expect(stack.getActive().layer).toBe('autonomous_routine');

    stack.push({
      layer: 'task_focus',
      waypointId: 'wp_desk_seat',
      motion: 'sit_idle',
      focusKind: 'monitor',
    });
    expect(stack.getActive().layer).toBe('task_focus');

    stack.push({
      layer: 'prop_reaction',
      waypointId: 'wp_desk_front',
      motion: 'hands_on_hips',
      focusKind: 'camera',
    });
    expect(stack.getActive().layer).toBe('prop_reaction');

    stack.push({
      layer: 'stage_activity',
      waypointId: 'wp_stage_center',
      motion: 'stage_perform',
      focusKind: 'stage',
    });
    expect(stack.getActive().layer).toBe('stage_activity');

    stack.clear('stage_activity');
    expect(stack.getActive().layer).toBe('prop_reaction');

    stack.clear('prop_reaction');
    expect(stack.getActive().layer).toBe('task_focus');

    stack.clear('task_focus');
    expect(stack.getActive().layer).toBe('autonomous_routine');
  });

  it('separates calm quiet_living routines from focused task execution and resumes cleanly after stage override', () => {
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

    const target1 = director.step(0.05, {
      ambientState: baseAmbient,
      weatherCondition: 'clear',
      beijingHour: 15,
      stageActive: false,
      autonomousRoam: true,
      currentZone: 'sofa',
      isMoving: false,
      isSeated: true,
    }, out);

    // Calm dwell must be >= 18s (never hyperactive pacing)
    expect(target1.dwellDurationSec).toBeGreaterThanOrEqual(18);
    expect(out.lifeMode).toBe('quiet_living');

    // Tool starts running -> switches immediately to task_focus targeting desk seat & monitor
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
    const taskTarget = director.step(0.05, {
      ambientState: runningAmbient,
      weatherCondition: 'clear',
      beijingHour: 15,
      stageActive: false,
      autonomousRoam: true,
      currentZone: 'sofa',
      isMoving: false,
      isSeated: true,
    }, out);

    expect(out.lifeMode).toBe('task_focus');
    expect(out.layer).toBe('task_focus');
    expect(out.focusKind).toBe('monitor');
    expect(taskTarget.waypointId).toBe('wp_desk_seat');

    // Stage activity preempts everything -> moves to wp_stage_center
    const stageTarget = director.step(0.05, {
      ambientState: runningAmbient,
      weatherCondition: 'clear',
      beijingHour: 15,
      stageActive: true,
      autonomousRoam: true,
      currentZone: 'desk',
      isMoving: false,
      isSeated: true,
    }, out);

    expect(out.lifeMode).toBe('stage_exclusive');
    expect(out.layer).toBe('stage_activity');
    expect(out.recommendedMotion).toBe('stage_perform');
    expect(stageTarget.waypointId).toBe('wp_stage_center');

    // Clearing stage & finishing tool returns to quiet_living after brief cooldown
    const finishedAmbient = {
      ...baseAmbient,
      activeTool: {
        ...runningAmbient.activeTool,
        status: 'completed' as const,
      },
    };
    for (let i = 0; i < 120; i++) {
      director.step(0.05, {
        ambientState: finishedAmbient,
        weatherCondition: 'clear',
        beijingHour: 15,
        stageActive: false,
        autonomousRoam: true,
        currentZone: 'stage',
        isMoving: false,
        isSeated: false,
      }, out);
    }
    expect(out.lifeMode).toBe('quiet_living');
    expect(out.layer).toBe('autonomous_routine');
  });
});
