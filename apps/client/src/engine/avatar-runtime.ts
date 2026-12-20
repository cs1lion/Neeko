import { DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT, type RoomZoneId } from '@neeko/protocol';
import {
  ActivityDirector,
  resolveInitialLoftSpawn,
  type ActivityStepInputs,
  type InitialSpawnDecision,
  type InitialSpawnParams,
} from './activity-director.js';
import { BlinkEngine } from './blink-engine.js';
import { BreathingEngine } from './breathing-engine.js';
import {
  CameraAwarenessEngine,
  type CameraAwarenessReaction,
  type CameraAwarenessStepInput,
} from './camera-awareness.js';
import {
  CatEarEngine,
  createInitialCatEarFrameOutput,
  type CatEarStepInput,
} from './cat-ear-engine.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from './choreography-engine.js';
import {
  applyExpressionMutexInPlace,
  createZeroExpressionStateMap,
  CustomExpressionPipeline,
  writeProtocolExpressionTargets,
  type ExpressionCapabilitiesManifestLike,
} from './expression-mapper.js';
import {
  createInitialFacialMicroLifeFrameOutput,
  FacialMicroLifeEngine,
  type FacialMicroLifeStepInput,
} from './facial-micro-life.js';
import { GazeEngine, type AttentionContext, type MouseGazeContext } from './gaze-engine.js';
import { createZeroBonePoseMap, GestureEngine, writeRelaxedIdlePose } from './gesture-engine.js';
import { createInitialComputedLighting, LightingComposer } from './lighting-composer.js';
import { LipSyncEngine, type LipSyncStepInput, type LipSyncStepResult } from './lipsync-engine.js';
import { WaypointNavigator } from './locomotion-engine.js';
import { clamp, clampDt, createSeededRng, damp, SpringScalar } from './math.js';
import { MotionTrackEngine } from './motion-track-engine.js';
import {
  CUSTOM_EXPRESSION_CHANNELS,
  EXPRESSION_CHANNELS,
  VOWEL_VISEMES,
  type AvatarFrameOutput,
  type AvatarRuntimeInputs,
  type BaseMotionSlot,
  type BonePoseMap,
  type ChoreographyMotionSlot,
  type ExpressionChannel,
  type ExpressionStateMap,
  type PokeZone,
  type Rng,
  type StageMotionInput,
} from './types.js';

export interface AvatarRuntimeOptions {
  /** Deterministic PRNG for blink/saccade/speech cadence. Defaults to seeded Mulberry32. */
  rng?: Rng;
}

const CUSTOM_EXPRESSION_CHANNEL_SET = new Set<string>(CUSTOM_EXPRESSION_CHANNELS);

function clampBiasDimension(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, -1, 1) : 0;
}

/**
 * Pure TypeScript, zero-GC headless life engine for Neeko's 3D body & cozy room.
 * Owns all procedural subsystems and mutates a single pre-allocated `AvatarFrameOutput`
 * per frame with hard `dt <= 50ms` clamping.
 */
export class AvatarRuntime {
  private readonly rng: Rng;
  private readonly blinkEngine: BlinkEngine;
  private readonly breathingEngine: BreathingEngine;
  private readonly gazeEngine: GazeEngine;
  private readonly gestureEngine: GestureEngine;
  private readonly motionTrackEngine: MotionTrackEngine;
  private readonly lipSyncEngine: LipSyncEngine;
  private readonly lightingComposer: LightingComposer;
  private readonly navigator: WaypointNavigator;
  private readonly activityDirector: ActivityDirector;
  private readonly cameraAwareness: CameraAwarenessEngine;
  private readonly facialMicroLifeEngine: FacialMicroLifeEngine;
  private readonly catEarEngine: CatEarEngine;
  private readonly baseBonesScratch: BonePoseMap = createZeroBonePoseMap();
  private readonly defaultStageMotion: StageMotionInput = { active: false, beatPulse: 0 };
  private readonly defaultCameraPosScratch = { x: 0, y: 1.24, z: 1.9 };
  private readonly headPosScratch = { x: 0, y: 1.24, z: 0 };
  private readonly attentionCtxScratch: AttentionContext = {
    lifeMode: 'quiet_living',
    focusKind: 'camera',
    focusPointX: 0,
    focusPointY: 1.24,
    focusPointZ: 1.5,
    avatarX: 0,
    avatarY: 0,
    avatarZ: 0,
    avatarYaw: 0,
    headHeightOffsetM: 1.24,
  };
  private readonly mouseCtxScratch: MouseGazeContext = {
    hoverActive: false,
    x: 0,
    y: 0,
    idleSec: 10,
  };
  private activeCameraReflex: CameraAwarenessReaction | null = null;
  private cameraReflexRemainingSec = 0;

  private readonly expressionSprings: Record<ExpressionChannel, SpringScalar>;
  private readonly expressionTargets: ExpressionStateMap;
  private readonly customExpressionPipeline: CustomExpressionPipeline;

  private readonly lipSyncInputScratch: LipSyncStepInput = {
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    micWeights: null,
    simulatedSpeechActive: false,
  };

  private readonly lipSyncResultScratch: LipSyncStepResult = {
    activeSource: 'idle',
    amplitude: 0,
  };

  private readonly activityStepInputScratch: ActivityStepInputs = {
    ambientState: undefined,
    weatherCondition: 'clear',
    beijingHour: 14,
    stageActive: false,
    autonomousRoam: true,
    currentZone: 'stage',
    isMoving: false,
    isSeated: false,
  };

  private readonly cameraAwareStepInputScratch: CameraAwarenessStepInput = {
    cameraPos: { x: 0, y: 1.24, z: 2.2 },
    avatarHeadPos: { x: 0, y: 1.24, z: 0 },
    avatarYaw: 0,
    cameraMode: 'auto',
    touchDragActive: false,
    speakingActive: false,
    stageActive: false,
    callInviteActive: false,
    closenessBias: 0,
  };

  private readonly microLifeInputScratch: FacialMicroLifeStepInput = {
    dt: 0,
    breathingPhase: 0,
    eyePitch: 0,
    activeLipSyncSource: 'idle',
    lipSyncAmplitude: 0,
    mouseHoverActive: false,
    mouseX: 0,
    mouseY: 0,
    touchDragActive: false,
    isMoving: false,
    stageActive: false,
    cameraReflexActive: false,
  };

  private readonly catEarInputScratch: CatEarStepInput = {
    dt: 0,
    elapsedSec: 0,
    breathingPhase: 0,
    lifeMode: 'quiet_living',
    eyeYaw: 0,
    eyePitch: 0,
    headRollRad: 0,
    blink: 0,
    happy: 0,
    angry: 0,
    sad: 0,
    surprised: 0,
    pout: 0,
    smirk: 0,
    blush: 0,
    headVfx: null,
    eyeVfx: null,
    gazeAvoidActive: false,
    tripRecoverActive: false,
    eurekaActive: false,
    badgeThinkingPulse: false,
    mouseHoverActive: false,
    earDirective: null,
  };

  private pokeBlushPulse = 0;
  private modelLacksNativeBlush = false;
  private headHeightOffsetM = 1.24;
  // M4.4 pre-allocated SomaticBiasProfile scalars (hard-clamped, zero frame alloc).
  private somaticBiasGazeDwell = 0;
  private somaticBiasCloseness = 0;
  private somaticBiasBlushSensitivity = 0;
  private somaticBiasSmileBaseline = 0;
  private somaticBiasGestureTempo = 0;
  private somaticBiasVoiceSoftness = 0;

  /** Pre-allocated choreography arbiter for Stage 5A voice directives. */
  public readonly choreography: ChoreographyEngine;
  /** Pre-allocated frame output updated in place on every `step()` call. */
  public readonly frame: AvatarFrameOutput;

  constructor(options: AvatarRuntimeOptions = {}) {
    const rng = options.rng ?? createSeededRng(0x4e45454b); // 'NEEK'
    this.rng = rng;
    this.blinkEngine = new BlinkEngine(rng);
    this.breathingEngine = new BreathingEngine();
    this.gazeEngine = new GazeEngine(rng);
    this.gestureEngine = new GestureEngine();
    this.motionTrackEngine = new MotionTrackEngine();
    this.lipSyncEngine = new LipSyncEngine(rng);
    this.lightingComposer = new LightingComposer();
    this.navigator = new WaypointNavigator(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT, 'wp_stage_center');
    this.activityDirector = new ActivityDirector(rng);
    this.cameraAwareness = new CameraAwarenessEngine();
    this.facialMicroLifeEngine = new FacialMicroLifeEngine(rng);
    this.catEarEngine = new CatEarEngine(rng);
    this.choreography = new ChoreographyEngine();
    this.customExpressionPipeline = new CustomExpressionPipeline();

    this.expressionTargets = createZeroExpressionStateMap();
    const springs = {} as Record<ExpressionChannel, SpringScalar>;
    for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
      const ch = EXPRESSION_CHANNELS[i]!;
      springs[ch] = new SpringScalar(ch === 'neutral' ? 0.5 : 0);
    }
    this.expressionSprings = springs;

    const initialBones = createZeroBonePoseMap();
    writeRelaxedIdlePose(initialBones);

    this.frame = {
      elapsedSec: 0,
      expressions: createZeroExpressionStateMap(),
      customExpressions: this.customExpressionPipeline.values,
      visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      activeLipSyncSource: 'idle',
      lipSyncAmplitude: 0,
      gaze: {
        eyeYaw: 0,
        eyePitch: 0,
        headYaw: 0,
        headPitch: 0,
        torsoYaw: 0,
        parallaxX: 0,
        parallaxY: 0,
      },
      breathing: {
        phase: 0,
        chestLift: 0,
        shoulderLift: 0,
      },
      microLife: createInitialFacialMicroLifeFrameOutput(),
      catEar: createInitialCatEarFrameOutput(),
      bones: initialBones,
      gestureDeltas: createZeroBonePoseMap(),
      hipsOffsetY: 0,
      locomotion: {
        x: 0,
        y: 0,
        z: 0.08,
        yaw: 0,
        zone: 'stage',
        waypointId: 'wp_stage_center',
        posture: 'stand',
        isMoving: false,
        speedMps: 0,
        seatOffsetY: 0,
      },
      activity: {
        lifeMode: 'quiet_living',
        layer: 'autonomous_routine',
        activeZone: 'stage',
        recommendedMotion: 'idle',
        focusPointX: 0,
        focusPointY: 1.24,
        focusPointZ: 1.5,
        focusKind: 'camera',
      },
      cameraReactionSeq: 0,
      latestCameraReaction: null,
      pokeBlushPulse: 0,
      avatarFadeOpacity: 1,
      lighting: createInitialComputedLighting(),
      choreography: createInitialChoreographyFrameOutput(),
      wantsHighFps: false,
    };
  }

  /**
   * Resolves cross-visit initial spawn continuity on room mount and teleports cleanly.
   */
  public applyInitialSpawn(params: Omit<InitialSpawnParams, 'rng'>): InitialSpawnDecision {
    const decision = resolveInitialLoftSpawn({ ...params, rng: this.rng });
    this.navigator.teleportToWaypoint(decision.waypointId);
    this.activityDirector.setInitialDirective(decision);
    this.navigator.step(0, this.frame.locomotion);
    this.frame.activity.lifeMode = decision.lifeMode;
    this.frame.activity.activeZone = decision.zone;
    this.frame.activity.recommendedMotion = decision.initialMotion;
    return decision;
  }

  public requestActivityOverride(
    layer: 'prop_reaction' | 'camera_reflex',
    waypointId: string,
    motion: BaseMotionSlot,
    focusKind: 'camera' | 'monitor' | 'window' | 'projection' | 'stage',
    durationSec: number,
  ): void {
    this.activityDirector.requestOverride(layer, waypointId, motion, focusKind, durationSec);
  }

  /**
   * Walks Neeko smoothly to a chosen loft zone (via Dijkstra WaypointNavigator) and
   * updates her calm baseline routine target so she stays there cleanly when roaming is paused.
   */
  public guideToZone(zone: RoomZoneId): void {
    const target =
      zone === 'desk'
        ? { waypointId: 'wp_desk_seat', motion: 'typing_desk' as const, focusKind: 'monitor' as const }
        : zone === 'sofa'
          ? { waypointId: 'wp_sofa_seat', motion: 'sit_idle' as const, focusKind: 'projection' as const }
          : zone === 'window'
            ? { waypointId: 'wp_window_stand', motion: 'idle' as const, focusKind: 'window' as const }
            : { waypointId: 'wp_stage_center', motion: 'idle' as const, focusKind: 'camera' as const };
    this.activityDirector.setRoutineTarget(target.waypointId, target.motion, target.focusKind, 32);
    this.navigator.setDestination(target.waypointId);
    this.frame.activity.activeZone = zone;
    this.frame.activity.recommendedMotion = target.motion;
    this.frame.activity.focusKind = target.focusKind;
  }

  /**
   * Aligns Neeko's room waypoint & posture when manually previewing a motion slot in CreatorDrawer
   * so seated desk typing sits at the desk chair and standing motions stand cleanly on stage.
   */
  public setPreviewMotionPosture(slot: BaseMotionSlot): void {
    if (slot === 'idle') {
      this.activityDirector.clearOverride('prop_reaction');
      return;
    }
    if (slot === 'typing_desk') {
      if (this.frame.locomotion.waypointId !== 'wp_desk_seat') {
        this.navigator.teleportToWaypoint('wp_desk_seat');
        this.navigator.step(0, this.frame.locomotion);
      }
      this.activityDirector.requestOverride('prop_reaction', 'wp_desk_seat', 'typing_desk', 'monitor', 18);
      return;
    }
    if (slot === 'sit_idle') {
      if (this.frame.locomotion.posture !== 'sit') {
        this.navigator.teleportToWaypoint('wp_sofa_seat');
        this.navigator.step(0, this.frame.locomotion);
      }
      this.activityDirector.requestOverride('prop_reaction', this.frame.locomotion.waypointId, 'sit_idle', 'projection', 15);
      return;
    }
    if (this.frame.locomotion.posture === 'sit') {
      this.navigator.teleportToWaypoint('wp_stage_center');
      this.navigator.step(0, this.frame.locomotion);
    }
    this.activityDirector.requestOverride('prop_reaction', 'wp_stage_center', slot, 'camera', 12);
  }

  public resetAvatarFade(): void {
    this.motionTrackEngine.resetFade();
    this.frame.avatarFadeOpacity = 0;
  }

  public setModelLacksNativeBlush(lacks: boolean): void {
    this.modelLacksNativeBlush = lacks;
  }

  /**
   * Applies capabilities v2.4.0 custom expression slots + mutex adjacency once
   * at load time (mutates preallocated arrays in place, never allocates per frame).
   */
  public configureExpressionCapabilities(
    capabilities: ExpressionCapabilitiesManifestLike,
  ): void {
    this.customExpressionPipeline.configure(capabilities);
    this.choreography.configureExpressionCapabilities(capabilities);
  }

  public getCustomExpressionPipeline(): CustomExpressionPipeline {
    return this.customExpressionPipeline;
  }

  public getExpressionMutexAdjacency(): Int32Array {
    return this.customExpressionPipeline.mutexAdjacency;
  }

  public setHeadHeightOffsetM(headHeightOffsetM: number): void {
    if (Number.isFinite(headHeightOffsetM)) {
      this.headHeightOffsetM = clamp(headHeightOffsetM, 0.5, 2.2);
    }
  }

  public getHeadHeightOffsetM(): number {
    return this.headHeightOffsetM;
  }

  public recordCameraSwitch(): void {
    this.cameraAwareness.recordCameraSwitch();
  }

  public recordUserActivity(): void {
    this.cameraAwareness.recordUserActivity();
  }

  public triggerPoke(zone: PokeZone, ear?: 'left' | 'right'): void {
    this.gestureEngine.triggerPoke(zone);
    if (zone === 'head') {
      this.blinkEngine.triggerBlink();
      this.pokeBlushPulse = 1;
      if (ear) this.catEarEngine.touchEar(ear);
      const glanceX = ear === 'left' ? 0.46 : ear === 'right' ? -0.46 : 0;
      this.gazeEngine.triggerPokeGlance(glanceX, ear ? 0.52 : 0.25, 0.9);
    } else {
      this.gazeEngine.triggerPokeGlance(0, 0.05, 0.75);
    }
  }

  public triggerMomentLipSyncBurst(durationSec = 2.5): void {
    this.lipSyncEngine.triggerMomentBurst(durationSec);
  }

  public clearMomentLipSyncBurst(): void {
    this.lipSyncEngine.clearMomentBurst();
  }

  public triggerBlink(): void {
    this.blinkEngine.triggerBlink();
  }

  /**
   * Advances all procedural systems by `rawDtSeconds` (clamped to `<= 0.05s`)
   * and returns the pre-allocated mutable `AvatarFrameOutput`.
   */
  public step(rawDtSeconds: number, inputs: AvatarRuntimeInputs): AvatarFrameOutput {
    const dt = clampDt(rawDtSeconds);
    this.frame.elapsedSec += dt;

    // M4.4: hard-clamped pure-semantic somatic habit drift (no per-frame allocations)
    const bias = inputs.somaticBias;
    if (bias) {
      this.somaticBiasGazeDwell = clampBiasDimension(bias.gazeDwellBias);
      this.somaticBiasCloseness = clampBiasDimension(bias.closenessBias);
      this.somaticBiasBlushSensitivity = clampBiasDimension(bias.blushSensitivity);
      this.somaticBiasSmileBaseline = clampBiasDimension(bias.smileBaseline);
      this.somaticBiasGestureTempo = clampBiasDimension(bias.gestureTempoBias);
      this.somaticBiasVoiceSoftness = clampBiasDimension(bias.voiceSoftnessBias);
    } else {
      this.somaticBiasGazeDwell = 0;
      this.somaticBiasCloseness = 0;
      this.somaticBiasBlushSensitivity = 0;
      this.somaticBiasSmileBaseline = 0;
      this.somaticBiasGestureTempo = 0;
      this.somaticBiasVoiceSoftness = 0;
    }
    const headPatShyGain = clamp(1 + 0.35 * this.somaticBiasBlushSensitivity, 0.6, 1.4);

    // Decay tap-to-poke blush micro-pulse smoothly
    this.pokeBlushPulse = damp(this.pokeBlushPulse, 0, 2.2, dt);
    if (this.pokeBlushPulse < 0.004) {
      this.pokeBlushPulse = 0;
    }
    this.frame.pokeBlushPulse = this.pokeBlushPulse;

    // 0b. Voice choreography priority arbitration & timeline (zero allocations)
    this.choreography.step(
      dt,
      this.frame.elapsedSec,
      this.frame.locomotion.posture,
      inputs.outfit ?? 'work',
      this.frame.choreography,
    );

    // 1. Expressions via second-order spring-damper
    writeProtocolExpressionTargets(
      inputs.command.expressions,
      this.pokeBlushPulse * headPatShyGain,
      this.expressionTargets,
    );
    if (this.frame.choreography.hasExpressionOverride) {
      const co = this.frame.choreography.expressionOverrides;
      // An explicit lid cue temporarily owns the three channels together. Other moods
      // leave protocol blinks and winks alone, including after a cue expires.
      const hasLidCue = co.blink > 0 || co.blinkLeft > 0 || co.blinkRight > 0;
      for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
        const ch = EXPRESSION_CHANNELS[i]!;
        if (!hasLidCue && (ch === 'blink' || ch === 'blinkLeft' || ch === 'blinkRight')) continue;
        if (ch === 'blush') {
          this.expressionTargets.blush = clamp(
            co.blush + this.pokeBlushPulse * 0.55 * headPatShyGain,
            0,
            1,
          );
        } else {
          this.expressionTargets[ch] = co[ch];
        }
      }
    }
    if (this.cameraReflexRemainingSec > 0 && this.activeCameraReflex && !this.activeCameraReflex.downgraded) {
      const ch = this.activeCameraReflex.expressionChannel;
      this.expressionTargets[ch] = Math.max(
        this.expressionTargets[ch],
        this.activeCameraReflex.expressionWeight,
      );
    }

    // Enforce capability mutex groups across all expression channels + active VFX (zero alloc).
    applyExpressionMutexInPlace(
      this.expressionTargets,
      this.frame.choreography.eyeVfx,
      this.frame.choreography.headVfx,
      this.customExpressionPipeline.mutexAdjacency,
    );
    this.customExpressionPipeline.syncTargetsFromExpressionMap(this.expressionTargets);

    // Map transitionMs to natural spring frequency: snappier for 200ms, softer for 600ms
    const transitionSec = clamp(inputs.command.transitionMs / 1000, 0.12, 1.2);
    const exprOmega = clamp(4.2 / transitionSec, 7.5, 20);
    const exprZeta = 0.86;

    let anyExpressionMoving = false;
    for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
      const ch = EXPRESSION_CHANNELS[i]!;
      if (ch === 'blink') continue; // Blink channel is driven by Poisson blink + protocol max
      if (CUSTOM_EXPRESSION_CHANNEL_SET.has(ch)) continue; // Fixed Float32Array custom pipeline path
      const target = this.expressionTargets[ch];
      const spring = this.expressionSprings[ch];
      const nextVal = clamp(spring.step(target, dt, exprOmega, exprZeta), 0, 1);
      this.frame.expressions[ch] = nextVal < 0.002 ? 0 : nextVal;
      if (!spring.isSettled(target, 0.01)) {
        anyExpressionMoving = true;
      }
    }
    if (this.customExpressionPipeline.step(dt, exprOmega, exprZeta)) {
      anyExpressionMoving = true;
    }
    this.customExpressionPipeline.writeValuesToExpressionMap(this.frame.expressions);

    // 2. Keep a full blink envelope under persistent emotions. Only the renderer
    // knows which custom eyes and eye VFX are actually bound on this model.
    const proceduralBlink = this.blinkEngine.step(dt, this.expressionTargets.blink);
    this.frame.expressions.blink = Math.max(this.expressionTargets.blink, proceduralBlink);

    // 3. Breathing oscillator
    this.breathingEngine.step(dt, inputs.arousal, this.frame.breathing);

    // 4. Activity Director + Waypoint Locomotion (step first so Gaze AttentionArbiter reads fresh posture/focus)
    const stageMotion = inputs.stageMotion ?? this.defaultStageMotion;
    this.activityStepInputScratch.ambientState = inputs.ambientState;
    this.activityStepInputScratch.weatherCondition = inputs.environment?.weatherCondition ?? 'clear';
    this.activityStepInputScratch.beijingHour = inputs.environment?.beijingHour ?? 14;
    this.activityStepInputScratch.stageActive = stageMotion.active;
    this.activityStepInputScratch.autonomousRoam = inputs.autonomousRoam ?? true;
    this.activityStepInputScratch.currentZone = this.frame.locomotion.zone;
    this.activityStepInputScratch.isMoving = this.frame.locomotion.isMoving;
    this.activityStepInputScratch.isSeated = this.frame.locomotion.posture === 'sit';
    const activityTarget = this.activityDirector.step(
      dt,
      this.activityStepInputScratch,
      this.frame.activity,
    );
    this.navigator.setDestination(activityTarget.waypointId);
    this.navigator.step(dt, this.frame.locomotion);

    // 4b. Fourth-wall Camera Awareness Instincts (0-Token frontend reflexes)
    if (this.cameraReflexRemainingSec > 0 && dt > 0) {
      this.cameraReflexRemainingSec = Math.max(0, this.cameraReflexRemainingSec - dt);
      if (this.cameraReflexRemainingSec === 0) {
        this.activeCameraReflex = null;
      }
    }

    const effectiveHeadHeightM =
      inputs.headHeightOffsetM !== undefined && Number.isFinite(inputs.headHeightOffsetM)
        ? clamp(inputs.headHeightOffsetM, 0.5, 2.2)
        : this.headHeightOffsetM;

    this.headPosScratch.x = this.frame.locomotion.x;
    this.headPosScratch.y = effectiveHeadHeightM + this.frame.locomotion.seatOffsetY;
    this.headPosScratch.z = this.frame.locomotion.z;

    if (inputs.cameraWorldPos || inputs.cameraMode) {
      this.cameraAwareStepInputScratch.cameraPos = inputs.cameraWorldPos ?? this.defaultCameraPosScratch;
      this.cameraAwareStepInputScratch.avatarHeadPos = this.headPosScratch;
      this.cameraAwareStepInputScratch.avatarYaw = this.frame.locomotion.yaw;
      this.cameraAwareStepInputScratch.cameraMode = inputs.cameraMode ?? 'auto';
      this.cameraAwareStepInputScratch.touchDragActive = inputs.touchDragActive;
      this.cameraAwareStepInputScratch.speakingActive = inputs.simulatedSpeechActive || inputs.micActive;
      this.cameraAwareStepInputScratch.stageActive = stageMotion.active;
      this.cameraAwareStepInputScratch.callInviteActive = inputs.callInviteActive ?? false;
      this.cameraAwareStepInputScratch.closenessBias = this.somaticBiasCloseness;
      const reaction = this.cameraAwareness.step(dt, this.cameraAwareStepInputScratch);
      if (reaction) {
        this.frame.cameraReactionSeq += 1;
        this.frame.latestCameraReaction = reaction;
        this.activeCameraReflex = reaction;
        this.cameraReflexRemainingSec = reaction.durationSec;
      }
    }

    // 5. Gaze & Head/Torso Biomechanical Chain + AttentionArbiter
    const effectiveGazeTarget =
      this.cameraReflexRemainingSec > 0 && this.activeCameraReflex
        ? this.activeCameraReflex.gazeOverride
        : this.frame.choreography.hasGazeOverride
          ? this.frame.choreography.gazeOverride
          : inputs.command.gazeTarget;

    this.attentionCtxScratch.lifeMode = this.frame.activity.lifeMode;
    this.attentionCtxScratch.focusKind = this.frame.activity.focusKind;
    this.attentionCtxScratch.focusPointX = this.frame.activity.focusPointX;
    this.attentionCtxScratch.focusPointY = this.frame.activity.focusPointY;
    this.attentionCtxScratch.focusPointZ = this.frame.activity.focusPointZ;
    this.attentionCtxScratch.avatarX = this.frame.locomotion.x;
    this.attentionCtxScratch.avatarY = this.frame.locomotion.seatOffsetY;
    this.attentionCtxScratch.avatarZ = this.frame.locomotion.z;
    this.attentionCtxScratch.avatarYaw = this.frame.locomotion.yaw;
    this.attentionCtxScratch.headHeightOffsetM = effectiveHeadHeightM;
    this.attentionCtxScratch.gazeDwellBias = this.somaticBiasGazeDwell;
    if (inputs.cameraWorldPos) {
      this.attentionCtxScratch.cameraX = inputs.cameraWorldPos.x;
      this.attentionCtxScratch.cameraY = inputs.cameraWorldPos.y;
      this.attentionCtxScratch.cameraZ = inputs.cameraWorldPos.z;
    } else {
      this.attentionCtxScratch.cameraX = undefined;
      this.attentionCtxScratch.cameraY = undefined;
      this.attentionCtxScratch.cameraZ = undefined;
    }

    this.mouseCtxScratch.hoverActive = inputs.mouseHoverActive === true;
    this.mouseCtxScratch.x = inputs.mouseX ?? 0;
    this.mouseCtxScratch.y = inputs.mouseY ?? 0;
    this.mouseCtxScratch.idleSec = inputs.mouseIdleSec ?? 10;

    this.gazeEngine.step(
      dt,
      effectiveGazeTarget,
      inputs.touchDragActive,
      inputs.touchX,
      inputs.touchY,
      this.frame.gaze,
      this.attentionCtxScratch,
      this.mouseCtxScratch,
    );

    // 5a. Pre-speech anticipation micro gaze offset (~100ms lead, additive only).
    const choreoFrame = this.frame.choreography;
    if (choreoFrame.anticipationActive) {
      this.frame.gaze.eyeYaw = clamp(
        this.frame.gaze.eyeYaw + choreoFrame.anticipationGazeX,
        -0.28,
        0.28,
      );
      this.frame.gaze.eyePitch = clamp(
        this.frame.gaze.eyePitch + choreoFrame.anticipationGazeY,
        -0.2,
        0.2,
      );
      this.frame.gaze.headYaw = clamp(
        this.frame.gaze.headYaw + choreoFrame.anticipationGazeX * 0.35,
        -0.65,
        0.65,
      );
      this.frame.gaze.headPitch = clamp(
        this.frame.gaze.headPitch + choreoFrame.anticipationHeadPitchRad * 0.5,
        -0.45,
        0.45,
      );
    }

    // 5b. Lip-Sync priority arbiter (manual > mic > moment > simulated > idle)
    this.lipSyncInputScratch.manualViseme = inputs.manualViseme;
    this.lipSyncInputScratch.micActive = inputs.micActive;
    this.lipSyncInputScratch.micAmplitude = inputs.micAmplitude;
    this.lipSyncInputScratch.micViseme = inputs.micViseme;
    this.lipSyncInputScratch.micWeights = inputs.micWeights ?? null;
    this.lipSyncInputScratch.simulatedSpeechActive = inputs.simulatedSpeechActive;

    this.lipSyncEngine.step(
      dt,
      this.lipSyncInputScratch,
      this.frame.visemes,
      this.lipSyncResultScratch,
    );
    this.frame.activeLipSyncSource = this.lipSyncResultScratch.activeSource;
    this.frame.lipSyncAmplitude = this.lipSyncResultScratch.amplitude;
    // M4.4 voiceSoftnessBias gently scales speech mouth amplitude/visemes in place.
    const voiceSoftnessGain = clamp(1 - 0.15 * this.somaticBiasVoiceSoftness, 0.8, 1.15);
    if (voiceSoftnessGain !== 1) {
      for (let i = 0; i < VOWEL_VISEMES.length; i++) {
        const vowel = VOWEL_VISEMES[i]!;
        const scaled = clamp(this.frame.visemes[vowel] * voiceSoftnessGain, 0, 1);
        this.frame.visemes[vowel] = scaled < 0.003 ? 0 : scaled;
      }
      this.frame.lipSyncAmplitude = clamp(this.frame.lipSyncAmplitude * voiceSoftnessGain, 0, 1);
    }

    // 5c. Facial micro-life (warm baseline, eyelid-gaze coupling, breathing modulation, idle/proximity ripples)
    this.microLifeInputScratch.dt = dt;
    this.microLifeInputScratch.breathingPhase = this.frame.breathing.phase;
    this.microLifeInputScratch.eyePitch = this.frame.gaze.eyePitch;
    this.microLifeInputScratch.activeLipSyncSource = this.frame.activeLipSyncSource;
    this.microLifeInputScratch.lipSyncAmplitude = this.frame.lipSyncAmplitude;
    this.microLifeInputScratch.mouseHoverActive = inputs.mouseHoverActive === true;
    this.microLifeInputScratch.mouseX = inputs.mouseX ?? 0;
    this.microLifeInputScratch.mouseY = inputs.mouseY ?? 0;
    this.microLifeInputScratch.touchDragActive = inputs.touchDragActive;
    this.microLifeInputScratch.isMoving = this.frame.locomotion.isMoving;
    this.microLifeInputScratch.stageActive = stageMotion.active;
    this.microLifeInputScratch.cameraReflexActive = this.cameraReflexRemainingSec > 0;
    this.microLifeInputScratch.smileBaseline = this.somaticBiasSmileBaseline;

    this.facialMicroLifeEngine.step(
      this.microLifeInputScratch,
      this.frame.expressions,
      this.frame.visemes,
      this.frame.microLife,
    );

    // 5d. Cat-ear, ahoge, ear-cuff, and eye highlight saccade micro-jiggle (pure TS, 0 alloc)
    const ceIn = this.catEarInputScratch;
    ceIn.dt = dt;
    ceIn.elapsedSec = this.frame.elapsedSec;
    ceIn.breathingPhase = this.frame.breathing.phase;
    ceIn.lifeMode = this.frame.activity.lifeMode;
    ceIn.eyeYaw = this.frame.gaze.eyeYaw;
    ceIn.eyePitch = this.frame.gaze.eyePitch;
    ceIn.headRollRad =
      this.frame.choreography.headRollRad +
      this.frame.choreography.anticipationHeadRollRad;
    ceIn.anticipationEarLift = this.frame.choreography.anticipationEarLiftRad;
    ceIn.blink = this.frame.expressions.blink;
    ceIn.happy = this.frame.expressions.happy;
    ceIn.angry = this.frame.expressions.angry;
    ceIn.sad = this.frame.expressions.sad;
    ceIn.surprised = this.frame.expressions.surprised;
    ceIn.pout = this.frame.expressions.pout;
    ceIn.smirk = this.frame.expressions.smirk;
    ceIn.blush = this.frame.expressions.blush;
    ceIn.headVfx = this.frame.choreography.headVfx;
    ceIn.eyeVfx = this.frame.choreography.eyeVfx;
    ceIn.gazeAvoidActive = effectiveGazeTarget.mode === 'avoid';
    ceIn.tripRecoverActive = this.frame.choreography.motionSlot === 'trip_recover';
    ceIn.eurekaActive = this.frame.choreography.activeComboId === 'eureka_flash';
    ceIn.badgeThinkingPulse = inputs.badgeThinkingPulse === true;
    ceIn.mouseHoverActive = inputs.mouseHoverActive === true;
    ceIn.earDirective = this.choreography.getEarDirective();
    this.catEarEngine.step(ceIn, this.frame.catEar);

    // 6. Procedural Humanoid Base Motion + Normalized Bone pose & gesture engine
    const rawBaseMotion: ChoreographyMotionSlot = stageMotion.active
      ? 'stage_perform'
      : this.frame.locomotion.isMoving
        ? 'walk'
        : this.frame.choreography.motionSlot
          ? this.frame.choreography.motionSlot
          : inputs.baseMotion && inputs.baseMotion !== 'idle'
            ? inputs.baseMotion
            : this.frame.activity.recommendedMotion;
    const activeBaseMotion: ChoreographyMotionSlot =
      this.frame.locomotion.posture === 'sit' &&
      (rawBaseMotion === 'walk' || rawBaseMotion === 'trip_recover')
        ? 'sit_idle'
        : rawBaseMotion;
    const useBaseTrack = activeBaseMotion !== 'idle' || stageMotion.active;
    if (useBaseTrack) {
      this.motionTrackEngine.step(dt, activeBaseMotion, stageMotion, this.baseBonesScratch);
    }

    const effectiveGesture =
      this.cameraReflexRemainingSec > 0 &&
      this.activeCameraReflex &&
      !this.activeCameraReflex.downgraded
        ? this.activeCameraReflex.gesture
        : (this.frame.choreography.gestureOverride ?? inputs.command.gesture);

    const shyBodyBoost = this.modelLacksNativeBlush ? this.frame.expressions.blush : 0;
    const gestureDt = dt * clamp(1 + 0.2 * this.somaticBiasGestureTempo, 0.82, 1.18);
    this.frame.hipsOffsetY = this.gestureEngine.step(
      gestureDt,
      effectiveGesture,
      this.frame.breathing,
      this.frame.gaze,
      shyBodyBoost,
      this.frame.bones,
      useBaseTrack ? this.baseBonesScratch : null,
      this.frame.gestureDeltas,
    );

    // 6b. Avatar async fade-in progression (0.45s)
    this.frame.avatarFadeOpacity = this.motionTrackEngine.stepFade(dt);

    // 7. Room lighting composition (Moment base + LookTuning + Beijing time + weather + neon + screen bounce)
    this.lightingComposer.step(
      dt,
      inputs.command.roomLighting,
      inputs.lookTuning,
      this.frame.lighting,
      inputs.ambientState,
      this.frame.elapsedSec,
      inputs.environment,
      inputs.lookDevPreset,
    );

    // 8. Signal whether current activity deserves 60fps (never pin 60fps when mouse sits idle)
    const activeMouseMotion =
      inputs.mouseHoverActive === true && (inputs.mouseIdleSec ?? 10) < 0.4;
    this.frame.wantsHighFps =
      inputs.touchDragActive ||
      activeMouseMotion ||
      stageMotion.active ||
      this.frame.locomotion.isMoving ||
      activeBaseMotion === 'walk' ||
      this.motionTrackEngine.isCrossFading() ||
      this.frame.avatarFadeOpacity < 1 ||
      this.frame.activeLipSyncSource !== 'idle' ||
      this.frame.lipSyncAmplitude > 0.02 ||
      this.pokeBlushPulse > 0.02 ||
      this.frame.choreography.isActive ||
      anyExpressionMoving ||
      this.gestureEngine.isGestureTransitioning();

    return this.frame;
  }
}
