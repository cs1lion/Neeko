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
  SomaticBiasProfile,
  Viseme,
  VoiceBodyOutfit,
} from '@neeko/protocol';
import type { CameraAwarenessReaction } from './camera-awareness.js';
import type { CatEarFrameOutput } from './cat-ear-engine.js';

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
  | 'trip_recover'
  | 'peek'
  | 'thinking_chin'
  | 'typing_desk'
  | 'adjust_glasses'
  | 'shy_fidget'
  | 'cheer_jump'
  | 'sleepy_nod'
  | 'head_pat_happy'
  | 'cheek_poke_shy'
  | 'eureka_point'
  | 'cat_ear_pose'
  | 'look_away_shy'
  | 'arms_cross_pout'
  | 'facepalm_sigh'
  | 'lean_forward_curious'
  | 'nod_fast_twice'
  | 'shoulder_shrug'
  | 'cover_mouth_laugh'
  | 'rub_eye_sleepy'
  | 'head_tilt_confused'
  | 'small_fist_pump'
  | 'wave_dismissive'
  | 'hand_on_chest'
  | 'idle_relaxed_shift'
  | 'sit_chin_rest'
  | 'hair_tuck_shy'
  | 'stretch_desk'
  | 'drink_sip'
  | 'sigh_relax'
  | 'listen_head_tilt'
  | 'read_note_nod'
  | 'tilt_head_curious'
  | 'stage_perform';

export type ChoreographyMotionSlot = BaseMotionSlot | 'trip_recover' | 'peek';

export type HeadVfxChannel = 'vfx_anger' | 'vfx_question' | 'vfx_bulb';
export type EyeVfxChannel = 'star_eyes' | 'dark_eyes' | 'spiral_eyes';
export type InternBadgeState = 'idle' | 'thinking' | 'alert' | 'eureka';

export interface ChoreographyFrameOutput {
  activeTurnId: number;
  activePriority: 0 | 1 | 2;
  activeComboId: ChoreographyPresetId | null;
  hasExpressionOverride: boolean;
  expressionOverrides: ExpressionStateMap;
  hasGazeOverride: boolean;
  gazeOverride: AvatarCommand['gazeTarget'];
  gestureOverride: AvatarGesture | null;
  motionSlot: ChoreographyMotionSlot | null;
  headVfx: HeadVfxChannel | null;
  eyeVfx: EyeVfxChannel | null;
  headRollRad: number;
  headPitchOffsetRad: number;
  badgeState: InternBadgeState;
  badgeEmissiveIntensity: number;
  outfitPreset: VoiceBodyOutfit;
  waitingForTts: boolean;
  isActive: boolean;
  /** Pre-speech (~100ms lead) micro anticipation state; never owns skeletal locks. */
  anticipationActive: boolean;
  anticipationSegmentId: number;
  anticipationLeadMs: number;
  anticipationProgress: number;
  anticipationGazeX: number;
  anticipationGazeY: number;
  anticipationHeadRollRad: number;
  anticipationHeadPitchRad: number;
  anticipationEarLiftRad: number;
  anticipationFoley: 'breath_inhale' | null;
}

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
  'CatSmile',
  'WinkTongue',
  'TongueOut',
  'EyeDilate',
  'EyeShrink',
  'EyeSquint',
  'EyeCross',
] as const;

export type ExpressionChannel = (typeof EXPRESSION_CHANNELS)[number];

/** Capability v2.4.0 custom expression channels activated by the data-driven pipeline. */
export const CUSTOM_EXPRESSION_CHANNELS = [
  'CatSmile',
  'WinkTongue',
  'TongueOut',
  'EyeDilate',
  'EyeShrink',
  'EyeSquint',
  'EyeCross',
] as const;
export type CustomExpressionChannel = (typeof CUSTOM_EXPRESSION_CHANNELS)[number];

export const CUSTOM_MOUTH_CHANNELS = ['CatSmile', 'WinkTongue', 'TongueOut'] as const;
export const CUSTOM_EYE_CHANNELS = [
  'EyeDilate',
  'EyeShrink',
  'EyeSquint',
  'EyeCross',
] as const;

export const OUTFIT_NODE_IDS = [
  'Accessory_Glasses',
  'Accessory_Headphones',
  'Accessory_Hairpin',
  'Accessory_InternBadge',
] as const;

export type OutfitNodeId = (typeof OUTFIT_NODE_IDS)[number];

export type OutfitVisibilityMap = Record<OutfitNodeId, boolean>;

export const DEFAULT_WORK_OUTFIT: Readonly<OutfitVisibilityMap> = {
  Accessory_Glasses: true,
  Accessory_Headphones: false,
  Accessory_Hairpin: true,
  Accessory_InternBadge: true,
};

export const DEFAULT_OFF_DUTY_OUTFIT: Readonly<OutfitVisibilityMap> = {
  Accessory_Glasses: false,
  Accessory_Headphones: true,
  Accessory_Hairpin: true,
  Accessory_InternBadge: true,
};

export const VFX_EYE_EXPRESSIONS = ['star_eyes', 'dark_eyes', 'spiral_eyes'] as const;
export type VfxEyeExpression = (typeof VFX_EYE_EXPRESSIONS)[number];

export const VFX_HEAD_EXPRESSIONS = ['vfx_anger', 'vfx_question', 'vfx_bulb'] as const;
export type VfxHeadExpression = (typeof VFX_HEAD_EXPRESSIONS)[number];

export interface VfxOverrideState {
  eye: VfxEyeExpression | null;
  head: VfxHeadExpression | null;
  forceBlushPout: boolean;
}

export type ChoreographyPresetId =
  | 'tsundere_retort'
  | 'eureka_flash'
  | 'blank_out'
  | 'flustered_intern'
  | 'off_duty_ritual';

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

export type FacialMicroLifeRippleKind = 'none' | 'squint' | 'sigh' | 'mouth_uptick';

export interface FacialMicroLifeFrameOutput {
  baselineRelaxed: number;
  baselineHappy: number;
  gazeEyelidDroop: number;
  upwardEyeBrighten: number;
  proximityActive: boolean;
  proximityWeight: number;
  idleRippleKind: FacialMicroLifeRippleKind;
  idleRippleWeight: number;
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
  /** Fixed-capacity Float32Array custom expression slots (aligned with configured capabilities). */
  customExpressions: Float32Array;
  visemes: VisemeWeightMap;
  activeLipSyncSource: LipSyncSource;
  lipSyncAmplitude: number;
  gaze: GazeFrameOutput;
  breathing: BreathingFrameOutput;
  microLife: FacialMicroLifeFrameOutput;
  catEar: CatEarFrameOutput;
  bones: BonePoseMap;
  gestureDeltas: BonePoseMap;
  hipsOffsetY: number;
  locomotion: LocomotionFrameOutput;
  activity: ActivityFrameOutput;
  cameraReactionSeq: number;
  latestCameraReaction: CameraAwarenessReaction | null;
  pokeBlushPulse: number;
  avatarFadeOpacity: number;
  lighting: ComputedLighting;
  choreography: ChoreographyFrameOutput;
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
  micWeights?: VisemeWeightMap;
  simulatedSpeechActive: boolean;
  baseMotion?: BaseMotionSlot;
  stageMotion?: StageMotionInput;
  autonomousRoam?: boolean;
  outfit?: VoiceBodyOutfit;
  cameraWorldPos?: { x: number; y: number; z: number };
  cameraMode?: CameraDirectorMode;
  headHeightOffsetM?: number;
  callInviteActive?: boolean;
  outfitVisibility?: OutfitVisibilityMap;
  badgeThinkingPulse?: boolean;
  vfxOverride?: VfxOverrideState;
  mouseHoverActive?: boolean;
  mouseX?: number;
  mouseY?: number;
  mouseIdleSec?: number;
  lookDevPreset?: LookDevLightingPreset;
  /** M4.4: pure-semantic 6-dim habit drift from `SessionSnapshot.somaticBias`. */
  somaticBias?: SomaticBiasProfile | null;
}

export type ActiveGestureState = {
  gesture: AvatarGesture;
  elapsedSec: number;
};

import type { LookDevLightingPreset } from './lookdev-qa.js';

export type RoomLightingInput = RoomLighting;
