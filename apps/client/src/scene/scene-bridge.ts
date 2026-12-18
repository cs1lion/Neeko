import type * as THREE from 'three';
import { createRoomLightState } from './room-light.js';
import {
  createIdleAmbientState,
  DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT,
  type AvatarCommand,
  type CameraDirectorMode,
  type RoomZoneId,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
} from '@neeko/protocol';
import { MicLipSyncAnalyzer, type MicSampleMutable } from '../audio/mic-lipsync.js';
import type { VoiceSessionController } from '../audio/voice-session-controller.js';
import { AvatarRuntime } from '../engine/avatar-runtime.js';
import type { CameraAwarenessReaction } from '../engine/camera-awareness.js';
import { CameraDirector } from '../engine/camera-framing.js';
import { FrameProfiler } from '../engine/frame-profiler.js';
import { FrameScheduler, type FrameRateMode } from '../engine/frame-scheduler.js';
import {
  createDefaultLookDevQaState,
  type LookDevQaState,
} from '../engine/lookdev-qa.js';
import {
  RoomInteractionEngine,
  type InteractiveTargetId,
} from '../engine/room-interaction-engine.js';
import { TouchGestureTracker } from '../engine/touch-gesture.js';
import {
  DEFAULT_LOOK_TUNING,
  DEFAULT_PLACEHOLDER_METRICS,
  DEFAULT_WORK_OUTFIT,
  type AvatarRuntimeInputs,
  type CameraPreset,
  type ChoreographyPresetId,
  type LookTuning,
  type ModelMetrics,
  type PokeZone,
} from '../engine/types.js';

export type ClientRenderingProfileId =
  | 'baseline'
  | 'anime_v1_aces'
  | 'anime_v1_agx'
  | 'g4_anime'
  | 'g7_anime';

export interface TelemetrySnapshot {
  fps: number;
  targetFps: number;
  mode: FrameRateMode;
  drawCalls: number;
  triangles: number;
}

export interface OrbitTransitionState {
  active: boolean;
  targetPos: { x: number; y: number; z: number };
  targetLookAt: { x: number; y: number; z: number };
  targetFov: number;
  seq: number;
}

export interface SceneBridge {
  readonly runtime: AvatarRuntime;
  readonly scheduler: FrameScheduler;
  readonly frameProfiler: FrameProfiler;
  readonly cameraDirector: CameraDirector;
  readonly roomInteraction: RoomInteractionEngine;
  readonly touchTracker: TouchGestureTracker;
  readonly micAnalyzer: MicLipSyncAnalyzer;
  readonly micSampleScratch: MicSampleMutable;
  voiceController?: VoiceSessionController;
  readonly inputs: AvatarRuntimeInputs;

  cameraPreset: CameraPreset;
  cameraMode: CameraDirectorMode;
  drawerOpen: boolean;
  freeOrbit: boolean;
  readonly orbitTransition: OrbitTransitionState;
  modelMetrics: ModelMetrics;
  showTelemetry: boolean;
  lastFrameDeltaSec: number;
  scaledFrameDeltaSec: number;
  outfitTransitionSeq: number;
  lookDevQa: LookDevQaState;
  readonly roomLight: ReturnType<typeof createRoomLightState>;
  renderingProfileId: ClientRenderingProfileId;

  /** Lightweight invisible proxy meshes raycasted on tap (0 draw calls). */
  proxyColliders: {
    head: THREE.Object3D | null;
    chest: THREE.Object3D | null;
    leftEar: THREE.Object3D | null;
    rightEar: THREE.Object3D | null;
  };
  propColliders: Partial<Record<InteractiveTargetId, THREE.Object3D | null>>;
  activeCamera: THREE.Camera | null;
  glRenderer: THREE.WebGLRenderer | null;

  onPokeVisualCallback: ((zone: PokeZone) => void) | null;
  onPropTapCallback: ((propId: InteractiveTargetId) => void) | null;
  onUserActivityCallback: (() => void) | null;
  onRoomNotification: ((quipText: string) => void) | null;
  onCameraReaction: ((reaction: CameraAwarenessReaction, zone: RoomZoneId) => void) | null;
  onTelemetryPush: ((snapshot: TelemetrySnapshot) => void) | null;
  onOneShotMotionComplete: (() => void) | null;
  onChoreographyActiveChange: ((activeId: ChoreographyPresetId | null) => void) | null;
  onBodyPostureChange: ((posture: VoiceBodyPosture) => void) | null;
  onChoreographyOutfitChange: ((outfit: VoiceBodyOutfit) => void) | null;
}

export function createSceneBridge(
  initialCommand: AvatarCommand,
  initialArousal: number,
  initialLookTuning: LookTuning = DEFAULT_LOOK_TUNING,
  initialPreset: CameraPreset = 'bust',
  initialShowTelemetry = false,
  initialCameraMode: CameraDirectorMode = 'auto',
): SceneBridge {
  return {
    runtime: new AvatarRuntime(),
    scheduler: new FrameScheduler(typeof performance !== 'undefined' ? performance.now() : 0),
    frameProfiler: new FrameProfiler(),
    cameraDirector: new CameraDirector(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT),
    roomInteraction: new RoomInteractionEngine(),
    touchTracker: new TouchGestureTracker(),
    micAnalyzer: new MicLipSyncAnalyzer(),
    micSampleScratch: {
      amplitude: 0,
      viseme: 'aa',
      weights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    },
    inputs: {
      command: initialCommand,
      arousal: initialArousal,
      lookTuning: { ...initialLookTuning },
      ambientState: createIdleAmbientState(new Date().toISOString()),
      touchDragActive: false,
      touchX: 0,
      touchY: 0,
      mouseHoverActive: false,
      mouseX: 0,
      mouseY: 0,
      mouseIdleSec: 10,
      manualViseme: null,
      micActive: false,
      micAmplitude: 0,
      micViseme: 'aa',
      micWeights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      simulatedSpeechActive: false,
      baseMotion: 'idle',
      stageMotion: { active: false, beatPulse: 0 },
      autonomousRoam: true,
      outfit: 'work',
      cameraWorldPos: { x: 0, y: 1.24, z: 1.8 },
      cameraMode: initialCameraMode,
      callInviteActive: false,
      outfitVisibility: { ...DEFAULT_WORK_OUTFIT },
      badgeThinkingPulse: false,
      vfxOverride: { eye: null, head: null, forceBlushPout: false },
      somaticBias: null,
    },
    cameraPreset: initialPreset,
    cameraMode: initialCameraMode,
    drawerOpen: false,
    freeOrbit: initialCameraMode === 'free_orbit',
    orbitTransition: {
      active: false,
      targetPos: { x: 0.04, y: 1.24, z: 1.85 },
      targetLookAt: { x: 0, y: 1.1, z: 0 },
      targetFov: 36,
      seq: 0,
    },
    modelMetrics: { ...DEFAULT_PLACEHOLDER_METRICS },
    showTelemetry: initialShowTelemetry,
    lastFrameDeltaSec: 1 / 60,
    scaledFrameDeltaSec: 1 / 60,
    outfitTransitionSeq: 0,
    lookDevQa: createDefaultLookDevQaState(),
    roomLight: createRoomLightState(),
    renderingProfileId: 'g7_anime',
    proxyColliders: {
      head: null,
      chest: null,
      leftEar: null,
      rightEar: null,
    },
    propColliders: {},
    activeCamera: null,
    glRenderer: null,
    onPokeVisualCallback: null,
    onPropTapCallback: null,
    onUserActivityCallback: null,
    onRoomNotification: null,
    onCameraReaction: null,
    onTelemetryPush: null,
    onOneShotMotionComplete: null,
    onChoreographyActiveChange: null,
    onBodyPostureChange: null,
    onChoreographyOutfitChange: null,
  };
}

function zeroVisemeWeights(weights: { aa: number; ih: number; ou: number; ee: number; oh: number } | undefined): void {
  if (!weights) return;
  weights.aa = 0;
  weights.ih = 0;
  weights.ou = 0;
  weights.ee = 0;
  weights.oh = 0;
}

function copyVisemeWeights(
  src: { aa: number; ih: number; ou: number; ee: number; oh: number } | undefined,
  dst: { aa: number; ih: number; ou: number; ee: number; oh: number } | undefined,
): void {
  if (!dst) return;
  if (!src) {
    zeroVisemeWeights(dst);
    return;
  }
  dst.aa = src.aa;
  dst.ih = src.ih;
  dst.ou = src.ou;
  dst.ee = src.ee;
  dst.oh = src.oh;
}

/**
 * Feeds live lip-sync amplitude & 5-vowel viseme weights into `bridge.inputs`, preferring
 * active voice playback (`AudioWorklet -> AnalyserNode`) over standalone mic testing.
 */
export function syncVoiceLipSyncInputs(bridge: SceneBridge): void {
  zeroVisemeWeights(bridge.micSampleScratch.weights);
  if (bridge.voiceController?.isPlaybackLipSyncActive()) {
    bridge.voiceController.samplePlaybackLipSyncInto(bridge.micSampleScratch);
    bridge.inputs.micActive = true;
    bridge.inputs.micAmplitude = bridge.micSampleScratch.amplitude;
    bridge.inputs.micViseme = bridge.micSampleScratch.viseme;
    copyVisemeWeights(bridge.micSampleScratch.weights, bridge.inputs.micWeights);
    return;
  }
  if (bridge.micAnalyzer.isActive()) {
    bridge.micAnalyzer.sampleInto(bridge.micSampleScratch);
    bridge.inputs.micActive = true;
    bridge.inputs.micAmplitude = bridge.micSampleScratch.amplitude;
    bridge.inputs.micViseme = bridge.micSampleScratch.viseme;
    copyVisemeWeights(bridge.micSampleScratch.weights, bridge.inputs.micWeights);
    return;
  }
  bridge.inputs.micActive = false;
  bridge.inputs.micAmplitude = 0;
  bridge.inputs.micViseme = 'aa';
  zeroVisemeWeights(bridge.inputs.micWeights);
}
