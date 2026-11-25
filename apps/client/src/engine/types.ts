import type {
  AvatarCommand,
  AvatarGesture,
  CameraDirectorMode,
  RoomAmbientState,
  RoomLighting,
  RoomNeonTheme,
  RoomQualityTier,
  RoomWeatherCondition,
  RoomZoneId,
  Viseme,
} from '@neeko/protocol';
import type { CameraAwarenessReaction } from './camera-awareness.js';

export type CameraPreset = 'bust' | 'closeup' | 'room';

export type LifeMode = 'quiet_living' | 'task_focus' | 'stage_exclusive';

export type ActivityLayer =
  | 'autonomous_routine'
  | 'task_focus'
  | 'prop_reaction'
  | 'camera_reflex'
  | 'stage_activity';

export type ActivityFocusKind = 'camera' | 'monitor' | 'window' | 'projection' | 'stage';

export type CreatorTab = 'emotion' | 'simulate' | 'look' | 'voice' | 'perf';

export type ModelSourceKind = 'placeholder' | 'default_vrm' | 'local_vrm';

export type PokeZone = 'head' | 'body';

export type LipSyncSource = 'manual' | 'mic' | 'moment' | 'simulated' | 'idle';

export type VowelViseme = Exclude<Viseme, 'sil'>;

export const VOWEL_VISEMES: readonly VowelViseme[] = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;

export type Rng = () => number;

export interface EulerMutable {
  x: number;
  y: number;
  z: number;
}

export const NORMALIZED_BONE_NAMES = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
] as const;

export type NormalizedBoneName = (typeof NORMALIZED_BONE_NAMES)[number];

export type BaseMotionSlot =
  | 'idle'
  | 'walk'
  | 'sit_idle'
  | 'wave'
  | 'stretch'
  | 'hands_on_hips'
  | 'stage_perform';

export interface StageMotionInput {
  active: boolean;
  clipName?: string;
  audioTimeSec?: number;
  beatPulse: number;
}

export type BonePoseMap = Record<NormalizedBoneName, EulerMutable>;

export const EXPRESSION_CHANNELS = [
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
  'neutral',
  'blink',
  'blinkLeft',
  'blinkRight',
  'blush',
  'pout',
  'smirk',
] as const;

export type ExpressionChannel = (typeof EXPRESSION_CHANNELS)[number];

export type ExpressionStateMap = Record<ExpressionChannel, number>;

export type VisemeWeightMap = Record<VowelViseme, number>;

export interface LookTuning {
  /** Color temperature offset in [-1, 1] (-1 cooler, +1 warmer). */
  warmthOffset: number;
  /** Ambient + key brightness multiplier in [0.5, 1.5]. */
  brightnessMultiplier: number;
  /** Rim light intensity multiplier in [0, 2]. */
  rimLightIntensity: number;
  /** MToon shade softness shift in [-0.5, 0.5] (negative sharper, positive softer). */
  shadeSoftnessOffset: number;
}

export const DEFAULT_LOOK_TUNING: Readonly<LookTuning> = {
  warmthOffset: 0,
  brightnessMultiplier: 1,
  rimLightIntensity: 1,
  shadeSoftnessOffset: 0,
};

export interface ModelMetrics {
  /** Total model height in meters (from grounded y=0 to top of head). */
  height: number;
  /** World Y coordinate of the head bone center (meters). */
  headY: number;
  /** World Y coordinate of the chest bone center (meters). */
  chestY: number;
}

export const DEFAULT_PLACEHOLDER_METRICS: Readonly<ModelMetrics> = {
  height: 1.48,
  headY: 1.24,
  chestY: 0.92,
};

export interface GazeFrameOutput {
  /** Eye horizontal angle in radians (+ left / viewer right, - right / viewer left). */
  eyeYaw: number;
  /** Eye vertical angle in radians (+ up, - down). */
  eyePitch: number;
  /** Head yaw contribution in radians (Normalized Bone Y). */
  headYaw: number;
  /** Head pitch contribution in radians (Normalized Bone X, + nods down). */
  headPitch: number;
  /** Subtle upper-torso follow yaw in radians (clamped within spine/chest limits). */
  torsoYaw: number;
  /** Subtle normalized parallax offset in [-1, 1] for Companion CameraRig. */
  parallaxX: number;
  parallaxY: number;
}

export interface LocomotionFrameOutput {
  x: number;
  y: number;
  z: number;
  yaw: number;
  zone: RoomZoneId;
  waypointId: string;
  posture: 'stand' | 'sit';
  isMoving: boolean;
  speedMps: number;
  seatOffsetY: number;
}

export interface ActivityFrameOutput {
  lifeMode: LifeMode;
  layer: ActivityLayer;
  activeZone: RoomZoneId;
  recommendedMotion: BaseMotionSlot;
  focusPointX: number;
  focusPointY: number;
  focusPointZ: number;
  focusKind: ActivityFocusKind;
}

export interface BreathingFrameOutput {
  phase: number;
  chestLift: number;
  shoulderLift: number;
}

export interface ComputedLighting {
  keyColorRgb: [number, number, number];
  keyIntensity: number;
  ambientColorRgb: [number, number, number];
  ambientIntensity: number;
  shadowTintRgb: [number, number, number];
  rimColorRgb: [number, number, number];
  rimIntensity: number;
  windowColorRgb: [number, number, number];
  windowIntensity: number;
  skyTopRgb: [number, number, number];
  skyBottomRgb: [number, number, number];
  starOpacity: number;
  lampColorRgb: [number, number, number];
  lampIntensity: number;
  monitorColorRgb: [number, number, number];
  neonColorRgb: [number, number, number];
  neonIntensity: number;
  screenBounceRgb: [number, number, number];
  bgTopRgb: [number, number, number];
  bgBottomRgb: [number, number, number];
}

export interface AvatarFrameOutput {
  elapsedSec: number;
  expressions: ExpressionStateMap;
  visemes: VisemeWeightMap;
  activeLipSyncSource: LipSyncSource;
  lipSyncAmplitude: number;
  gaze: GazeFrameOutput;
  breathing: BreathingFrameOutput;
  bones: BonePoseMap;
  hipsOffsetY: number;
  locomotion: LocomotionFrameOutput;
  activity: ActivityFrameOutput;
  cameraReactionSeq: number;
  latestCameraReaction: CameraAwarenessReaction | null;
  pokeBlushPulse: number;
  avatarFadeOpacity: number;
  lighting: ComputedLighting;
  /** True while transient motion (gesture/transition/lip-sync/poke) warrants 60fps. */
  wantsHighFps: boolean;
}

export interface LoftEnvironmentInputs {
  beijingHour: number;
  weatherCondition: RoomWeatherCondition;
  neonTheme: RoomNeonTheme;
  beatPulse: number;
  screenBounceRgb?: readonly [number, number, number];
  lampOn?: boolean;
  cinemaPreviewActive?: boolean;
}

export interface AvatarRuntimeInputs {
  command: AvatarCommand;
  arousal: number;
  lookTuning: LookTuning;
  ambientState?: RoomAmbientState;
  environment?: LoftEnvironmentInputs;
  qualityTier?: RoomQualityTier;
  touchDragActive: boolean;
  touchX: number;
  touchY: number;
  manualViseme: VowelViseme | null;
  micActive: boolean;
  micAmplitude: number;
  micViseme: VowelViseme;
  simulatedSpeechActive: boolean;
  baseMotion?: BaseMotionSlot;
  stageMotion?: StageMotionInput;
  autonomousRoam?: boolean;
  cameraWorldPos?: { x: number; y: number; z: number };
  cameraMode?: CameraDirectorMode;
  callInviteActive?: boolean;
}

export type ActiveGestureState = {
  gesture: AvatarGesture;
  elapsedSec: number;
};

export type RoomLightingInput = RoomLighting;
