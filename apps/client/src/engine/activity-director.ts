import type {
  RoomAmbientState,
  RoomWeatherCondition,
  RoomZoneId,
} from '@neeko/protocol';
import type {
  ActivityFocusKind,
  ActivityFrameOutput,
  ActivityLayer,
  BaseMotionSlot,
  LifeMode,
  Rng,
} from './types.js';

export interface InitialSpawnParams {
  beijingHour: number;
  weatherCondition: RoomWeatherCondition;
  offlineDurationSec: number;
  activeToolRunning: boolean;
  rng: Rng;
}

export interface InitialSpawnDecision {
  waypointId: string;
  zone: RoomZoneId;
  initialMotion: BaseMotionSlot;
  lifeMode: LifeMode;
  reunionTriggered: boolean;
}

/**
 * Cross-visit continuity spawn resolver:
 * Keeps Neeko's opening room presence coherent with Beijing time, outside weather,
 * active Brain task state, and how long the owner was away.
 */
export function resolveInitialLoftSpawn(params: InitialSpawnParams): InitialSpawnDecision {
  if (params.offlineDurationSec >= 48 * 3600) {
    return {
      waypointId: 'wp_stage_center',
      zone: 'stage',
      initialMotion: 'wave',
      lifeMode: 'quiet_living',
      reunionTriggered: true,
    };
  }

  if (params.activeToolRunning) {
    return {
      waypointId: 'wp_desk_seat',
      zone: 'desk',
      initialMotion: 'typing_desk',
      lifeMode: 'task_focus',
      reunionTriggered: false,
    };
  }

  const isLateNight = params.beijingHour >= 23 || params.beijingHour < 5;
  const roll = params.rng();

  if (isLateNight) {
    const atDesk = roll < 0.55;
    return {
      waypointId: atDesk ? 'wp_desk_seat' : 'wp_sofa_seat',
      zone: atDesk ? 'desk' : 'sofa',
      initialMotion: 'sit_idle',
      lifeMode: 'quiet_living',
      reunionTriggered: false,
    };
  }

  if (params.weatherCondition === 'rain' || params.weatherCondition === 'snow') {
    return {
      waypointId: 'wp_window_stand',
      zone: 'window',
      initialMotion: 'idle',
      lifeMode: 'quiet_living',
      reunionTriggered: false,
    };
  }

  if (roll < 0.36) {
    return {
      waypointId: 'wp_desk_seat',
      zone: 'desk',
      initialMotion: 'sit_idle',
      lifeMode: 'quiet_living',
      reunionTriggered: false,
    };
  }
  if (roll < 0.72) {
    return {
      waypointId: 'wp_sofa_seat',
      zone: 'sofa',
      initialMotion: 'sit_idle',
      lifeMode: 'quiet_living',
      reunionTriggered: false,
    };
  }
  return {
    waypointId: 'wp_stage_center',
    zone: 'stage',
    initialMotion: 'idle',
    lifeMode: 'quiet_living',
    reunionTriggered: false,
  };
}

export interface ActivityDirective {
  layer: ActivityLayer;
  waypointId: string;
  motion: BaseMotionSlot;
  focusKind: ActivityFocusKind;
  dwellDurationSec?: number;
}

const LAYER_RANK: Readonly<Record<ActivityLayer, number>> = {
  autonomous_routine: 1,
  task_focus: 2,
  prop_reaction: 3,
  camera_reflex: 3,
  stage_activity: 4,
};

/**
 * Deterministic arbitration stack separating autonomous living routines,
 * focused task execution, prop/camera reactions, and exclusive stage performances.
 */
export class ActivityPriorityStack {
  private readonly slots: Record<ActivityLayer, ActivityDirective> = {
    autonomous_routine: {
      layer: 'autonomous_routine',
      waypointId: 'wp_stage_center',
      motion: 'idle',
      focusKind: 'camera',
      dwellDurationSec: 22,
    },
    task_focus: {
      layer: 'task_focus',
      waypointId: 'wp_desk_seat',
      motion: 'typing_desk',
      focusKind: 'monitor',
    },
    prop_reaction: {
      layer: 'prop_reaction',
      waypointId: 'wp_stage_center',
      motion: 'idle',
      focusKind: 'camera',
    },
    camera_reflex: {
      layer: 'camera_reflex',
      waypointId: 'wp_stage_center',
      motion: 'idle',
      focusKind: 'camera',
    },
    stage_activity: {
      layer: 'stage_activity',
      waypointId: 'wp_stage_center',
      motion: 'stage_perform',
      focusKind: 'camera',
    },
  };

  private readonly active: Record<ActivityLayer, boolean> = {
    autonomous_routine: true,
    task_focus: false,
    prop_reaction: false,
    camera_reflex: false,
    stage_activity: false,
  };

  /** Zero-allocation in-place slot update for 60fps hot paths. */
  public setLayer(
    layer: ActivityLayer,
    waypointId: string,
    motion: BaseMotionSlot,
    focusKind: ActivityFocusKind,
    dwellDurationSec?: number,
  ): void {
    const slot = this.slots[layer];
    slot.waypointId = waypointId;
    slot.motion = motion;
    slot.focusKind = focusKind;
    slot.dwellDurationSec = dwellDurationSec;
    this.active[layer] = true;
  }

  public push(directive: ActivityDirective): void {
    this.setLayer(
      directive.layer,
      directive.waypointId,
      directive.motion,
      directive.focusKind,
      directive.dwellDurationSec,
    );
  }

  public clear(layer: ActivityLayer): void {
    if (layer === 'autonomous_routine') return;
    this.active[layer] = false;
  }

  public getActive(): ActivityDirective {
    if (this.active.stage_activity) return this.slots.stage_activity;
    if (this.active.camera_reflex && this.active.prop_reaction) {
      return LAYER_RANK.camera_reflex >= LAYER_RANK.prop_reaction
        ? this.slots.camera_reflex
        : this.slots.prop_reaction;
    }
    if (this.active.camera_reflex) return this.slots.camera_reflex;
    if (this.active.prop_reaction) return this.slots.prop_reaction;
    if (this.active.task_focus) return this.slots.task_focus;
    return this.slots.autonomous_routine;
  }
}

export interface ActivityStepInputs {
  ambientState?: RoomAmbientState;
  weatherCondition: RoomWeatherCondition;
  beijingHour: number;
  stageActive: boolean;
  autonomousRoam: boolean;
  currentZone: RoomZoneId;
  isMoving: boolean;
  isSeated: boolean;
}

export interface ActivityStepTarget {
  waypointId: string;
  dwellDurationSec: number;
}

function waypointToZone(waypointId: string): RoomZoneId {
  if (waypointId.startsWith('wp_desk')) return 'desk';
  if (waypointId.startsWith('wp_sofa')) return 'sofa';
  if (waypointId.startsWith('wp_window')) return 'window';
  return 'stage';
}

function writeFocusPointForZone(
  zone: RoomZoneId,
  focusKind: ActivityFocusKind,
  out: ActivityFrameOutput,
): void {
  if (focusKind === 'monitor' || zone === 'desk') {
    out.focusPointX = 0.12;
    out.focusPointY = 1.04;
    out.focusPointZ = -1.32;
    return;
  }
  if (focusKind === 'window' || zone === 'window') {
    out.focusPointX = -1.26;
    out.focusPointY = 1.48;
    out.focusPointZ = -1.78;
    return;
  }
  if (focusKind === 'projection' || zone === 'sofa') {
    out.focusPointX = 1.74;
    out.focusPointY = 1.45;
    out.focusPointZ = 0.34;
    return;
  }
  // Stage / default front camera greeting point
  out.focusPointX = 0;
  out.focusPointY = 1.24;
  out.focusPointZ = 1.5;
}

/**
 * Orchestrates Neeko's calm autonomous loft life (`quiet_living`), sharp task execution
 * posture (`task_focus`), and exclusive performances (`stage_exclusive`).
 */
export class ActivityDirector {
  private readonly rng: Rng;
  private readonly stack = new ActivityPriorityStack();
  private routineRemainingSec = 22;
  private currentRoutineDwellSec = 22;
  private currentRoutineWaypoint = 'wp_stage_center';
  private currentRoutineMotion: BaseMotionSlot = 'idle';
  private currentRoutineFocus: ActivityFocusKind = 'camera';

  private toolCooldownSec = 0;
  private overrideRemainingSec = 0;
  private activeOverrideLayer: 'prop_reaction' | 'camera_reflex' | null = null;

  private readonly targetScratch: ActivityStepTarget = {
    waypointId: 'wp_stage_center',
    dwellDurationSec: 22,
  };

  constructor(rng: Rng) {
    this.rng = rng;
  }

  public setInitialDirective(decision: InitialSpawnDecision): void {
    this.currentRoutineWaypoint = decision.waypointId;
    this.currentRoutineMotion = decision.initialMotion;
    this.currentRoutineFocus =
      decision.zone === 'desk'
        ? 'monitor'
        : decision.zone === 'sofa'
          ? 'projection'
          : decision.zone === 'window'
            ? 'window'
            : 'camera';
    this.currentRoutineDwellSec = decision.reunionTriggered ? 18 : 22 + this.rng() * 12;
    this.routineRemainingSec = this.currentRoutineDwellSec;

    this.stack.setLayer(
      'autonomous_routine',
      this.currentRoutineWaypoint,
      this.currentRoutineMotion,
      this.currentRoutineFocus,
      this.currentRoutineDwellSec,
    );
  }

  public requestOverride(
    layer: 'prop_reaction' | 'camera_reflex',
    waypointId: string,
    motion: BaseMotionSlot,
    focusKind: ActivityFocusKind,
    durationSec: number,
  ): void {
    this.activeOverrideLayer = layer;
    this.overrideRemainingSec = Math.max(0.5, durationSec);
    this.stack.setLayer(layer, waypointId, motion, focusKind);
  }

  public clearOverride(layer: 'prop_reaction' | 'camera_reflex'): void {
    this.stack.clear(layer);
    if (this.activeOverrideLayer === layer) {
      this.activeOverrideLayer = null;
      this.overrideRemainingSec = 0;
    }
  }

  /**
   * Directs Neeko's calm baseline routine to a specific room waypoint (e.g. user clicked
   * a room zone shortcut) and clears transient overrides so she smoothly walks there.
   */
  public setRoutineTarget(
    waypointId: string,
    motion: BaseMotionSlot,
    focusKind: ActivityFocusKind,
    dwellSec = 28,
  ): void {
    this.clearOverride('prop_reaction');
    this.clearOverride('camera_reflex');
    this.currentRoutineWaypoint = waypointId;
    this.currentRoutineMotion = motion;
    this.currentRoutineFocus = focusKind;
    this.currentRoutineDwellSec = Math.max(6, dwellSec);
    this.routineRemainingSec = this.currentRoutineDwellSec;
    this.stack.setLayer(
      'autonomous_routine',
      this.currentRoutineWaypoint,
      this.currentRoutineMotion,
      this.currentRoutineFocus,
      this.currentRoutineDwellSec,
    );
  }

  public step(
    dt: number,
    inputs: ActivityStepInputs,
    out: ActivityFrameOutput,
  ): ActivityStepTarget {
    // 1. Exclusive StageActivity (highest priority)
    if (inputs.stageActive) {
      this.stack.setLayer('stage_activity', 'wp_stage_center', 'stage_perform', 'camera');
    } else {
      this.stack.clear('stage_activity');
    }

    // 2. Timed prop / camera override decay
    if (this.activeOverrideLayer !== null && dt > 0) {
      this.overrideRemainingSec -= dt;
      if (this.overrideRemainingSec <= 0) {
        this.stack.clear(this.activeOverrideLayer);
        this.activeOverrideLayer = null;
        this.overrideRemainingSec = 0;
      }
    }

    // 3. Focused Task Mode separation (`ambientState.activeTool` running, distinct from background ambient alerts)
    const activeTool = inputs.ambientState?.activeTool ?? null;
    const isTaskRunning = activeTool?.status === 'running';

    if (isTaskRunning) {
      this.toolCooldownSec = 4.0;
      this.stack.setLayer('task_focus', 'wp_desk_seat', 'typing_desk', 'monitor');
    } else if (this.toolCooldownSec > 0 && dt > 0) {
      this.toolCooldownSec = Math.max(0, this.toolCooldownSec - dt);
      if (this.toolCooldownSec === 0) {
        this.stack.clear('task_focus');
      }
    } else if (!isTaskRunning && this.toolCooldownSec === 0) {
      this.stack.clear('task_focus');
    }

    // 4. Calm Quiet Living scheduler
    if (inputs.autonomousRoam && !inputs.isMoving && dt > 0) {
      this.routineRemainingSec -= dt;
      if (this.routineRemainingSec <= 0) {
        this.pickNextQuietRoutine(inputs.weatherCondition, inputs.beijingHour);
      }
    }

    this.stack.setLayer(
      'autonomous_routine',
      this.currentRoutineWaypoint,
      this.currentRoutineMotion,
      this.currentRoutineFocus,
      this.currentRoutineDwellSec,
    );

    const active = this.stack.getActive();
    out.layer = active.layer;
    out.lifeMode =
      active.layer === 'stage_activity'
        ? 'stage_exclusive'
        : active.layer === 'task_focus'
          ? 'task_focus'
          : 'quiet_living';
    out.activeZone = waypointToZone(active.waypointId);
    out.recommendedMotion =
      active.layer === 'autonomous_routine' && inputs.isSeated ? 'sit_idle' : active.motion;
    out.focusKind = active.focusKind;
    writeFocusPointForZone(out.activeZone, active.focusKind, out);

    this.targetScratch.waypointId = active.waypointId;
    this.targetScratch.dwellDurationSec = active.dwellDurationSec ?? this.currentRoutineDwellSec;
    return this.targetScratch;
  }

  private pickNextQuietRoutine(
    weatherCondition: RoomWeatherCondition,
    beijingHour: number,
  ): void {
    const roll = this.rng();
    const isNight = beijingHour >= 22 || beijingHour < 6;
    const isRainOrSnow = weatherCondition === 'rain' || weatherCondition === 'snow';

    let nextWp = 'wp_sofa_seat';
    let nextMotion: BaseMotionSlot = 'sit_idle';
    let nextFocus: ActivityFocusKind = 'projection';
    let dwell = 20 + this.rng() * 14;

    if (isRainOrSnow && roll < 0.48 && this.currentRoutineWaypoint !== 'wp_window_stand') {
      nextWp = 'wp_window_stand';
      nextMotion = 'idle';
      nextFocus = 'window';
      dwell = 20 + this.rng() * 10;
    } else if (roll < 0.42 && this.currentRoutineWaypoint !== 'wp_sofa_seat') {
      nextWp = 'wp_sofa_seat';
      nextMotion = 'sit_idle';
      nextFocus = 'projection';
      dwell = 24 + this.rng() * 12;
    } else if (roll < 0.74 && this.currentRoutineWaypoint !== 'wp_desk_seat') {
      nextWp = 'wp_desk_seat';
      nextMotion = 'sit_idle';
      nextFocus = 'monitor';
      dwell = isNight ? 26 + this.rng() * 12 : 20 + this.rng() * 10;
    } else if (roll < 0.88 && this.currentRoutineWaypoint !== 'wp_window_stand') {
      nextWp = 'wp_window_stand';
      nextMotion = 'idle';
      nextFocus = 'window';
      dwell = 19 + this.rng() * 9;
    } else {
      nextWp = 'wp_stage_center';
      nextMotion = this.rng() < 0.45 ? 'stretch' : 'idle';
      nextFocus = 'camera';
      dwell = 18 + this.rng() * 8;
    }

    this.currentRoutineWaypoint = nextWp;
    this.currentRoutineMotion = nextMotion;
    this.currentRoutineFocus = nextFocus;
    this.currentRoutineDwellSec = dwell;
    this.routineRemainingSec = dwell;
  }
}
