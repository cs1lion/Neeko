import type {
  AvatarCommand,
  AvatarGesture,
  ExpressionWeights,
  GazeTarget,
  VoiceBodyState,
} from '@neeko/protocol';
import {
  createZeroBonePoseMap,
  writeRelaxedIdlePose,
  type BaseMotionSlot,
  type FoleyCategory,
  type LoadedVrmaLibrary,
  type NormalizedBoneName,
  type SceneBridge,
  type VisemeWeightMap,
  type VowelViseme,
} from '@neeko/client';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import type { HandPoseTag, ShowcaseSample } from '../live2d/engine/showcase-sequence';
import type { ExpressionId, VowelWeights } from '../live2d/engine/types';
import type { LipSyncSample } from '../live2d/live/audio-lipsync';
import type { NeekoLive2DPlayer } from '../live2d/runtime';

export type ShowcaseActionId =
  | 'nod'
  | 'shake'
  | 'wave'
  | 'earTwitch'
  | 'gust'
  | 'pokeHead';

export interface Mapped3DExpression {
  expressions: ExpressionWeights;
  blinkLeft: number;
  blinkRight: number;
}

export interface Mapped3DVowels {
  micAmplitude: number;
  micViseme: VowelViseme;
  micWeights: VisemeWeightMap;
}

export interface SyncedLipSyncFrame {
  speaking: boolean;
  amplitude: number;
  dominantViseme: VowelViseme;
  weights3d: VisemeWeightMap;
  sample2d: LipSyncSample;
}

export interface ShowcaseLipSyncFeeder {
  active: boolean;
  amplitude: number;
  viseme: VowelViseme;
  weights: VisemeWeightMap;
}

export interface ShowcaseSyncTargets {
  live2d?: NeekoLive2DPlayer | null;
  bridge?: SceneBridge | null;
  feeder?: ShowcaseLipSyncFeeder | null;
  onFoley?: (category: FoleyCategory) => void;
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function clampSigned(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < -1 ? -1 : value > 1 ? 1 : value;
}

export function createShowcaseLipSyncFeeder(): ShowcaseLipSyncFeeder {
  return {
    active: false,
    amplitude: 0,
    viseme: 'aa',
    weights: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
  };
}

export function createDefaultShowcaseCommand(): AvatarCommand {
  return {
    expressions: {
      happy: 0.22,
      angry: 0,
      sad: 0,
      relaxed: 0.15,
      surprised: 0,
      neutral: 0.65,
      blink: 0,
      winkLeft: 0,
      winkRight: 0,
      blush: 0,
      pout: 0,
      smirk: 0,
    },
    gazeTarget: {
      mode: 'camera',
      x: 0,
      y: 0,
      z: 1,
    },
    gesture: 'idle',
    roomLighting: {
      preset: 'daylight',
      colorHex: '#fff4e6',
      intensity: 0.85,
      ambientColorHex: '#d8e6ff',
    },
    transitionMs: 180,
  };
}

/**
 * Maps Live2D expression + eyeOpenL/R into VRM 3D ExpressionWeights.
 * - `shy` maps to `blush: 0.9, relaxed: 0.35`.
 * - `eyeOpenL/R` map to `blinkLeft = 1 - eyeOpenL`, `blinkRight = 1 - eyeOpenR`
 *   (wired onto protocol `winkLeft`/`winkRight` so AvatarRuntime preserves one-eye Wink).
 */
export function mapExpressionTo3D(
  expr: ExpressionId,
  eyeOpenL = 1,
  eyeOpenR = 1,
): Mapped3DExpression {
  const blinkLeft = clampUnit(1 - clampUnit(eyeOpenL));
  const blinkRight = clampUnit(1 - clampUnit(eyeOpenR));
  const symmetricClose =
    Math.abs(blinkLeft - blinkRight) < 0.15 && Math.min(blinkLeft, blinkRight) > 0.15
      ? Math.min(blinkLeft, blinkRight)
      : 0;

  const base: ExpressionWeights = {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    neutral: 0,
    blink: symmetricClose,
    winkLeft: blinkLeft,
    winkRight: blinkRight,
    blush: 0,
    pout: 0,
    smirk: 0,
  };

  switch (expr) {
    case 'happy':
      base.happy = 0.9;
      base.relaxed = 0.15;
      base.blush = 0.25;
      break;
    case 'surprised':
      base.surprised = 0.9;
      break;
    case 'shy':
      base.blush = 0.9;
      base.relaxed = 0.35;
      break;
    case 'neutral':
    default:
      base.happy = 0.22;
      base.relaxed = 0.15;
      base.neutral = 0.65;
      break;
  }

  return {
    expressions: base,
    blinkLeft,
    blinkRight,
  };
}

/**
 * Maps Live2D head yaw/pitch degrees ([-30, +30]) + eyeGazeX/Y ([-1, +1])
 * into 3D point gaze target strictly clamped to [-1, 1].
 */
export function mapGazeTo3D(
  headYawDeg: number,
  headPitchDeg: number,
  eyeGazeX: number,
  eyeGazeY: number,
): GazeTarget {
  const safeYaw = Number.isFinite(headYawDeg) ? headYawDeg : 0;
  const safePitch = Number.isFinite(headPitchDeg) ? headPitchDeg : 0;
  const safeEyeX = clampSigned(eyeGazeX);
  const safeEyeY = clampSigned(eyeGazeY);

  const normYaw = clampSigned(safeYaw / 30);
  const normPitch = clampSigned(safePitch / 30);

  return {
    mode: 'point',
    x: clampSigned(normYaw * 0.7 + safeEyeX * 0.45),
    y: clampSigned(normPitch * 0.7 + safeEyeY * 0.45),
    z: 1,
  };
}

const VISEME_ORDER: readonly VowelViseme[] = ['aa', 'ee', 'ih', 'ou', 'oh'] as const;

export function findDominantViseme(weights: Readonly<VisemeWeightMap>): VowelViseme {
  let best: VowelViseme = 'aa';
  let bestVal = -1;
  for (const key of VISEME_ORDER) {
    const val = clampUnit(weights[key]);
    if (val > bestVal) {
      bestVal = val;
      best = key;
    }
  }
  return best;
}

/**
 * Maps 2D AEIOU vowel weights + mouthOpen into 3D `micWeights`, `micAmplitude`, and dominant `micViseme`.
 */
export function mapVowelsTo3D(vowels: VowelWeights, mouthOpen: number): Mapped3DVowels {
  const open = clampUnit(mouthOpen);
  const a = clampUnit(vowels.a);
  const e = clampUnit(vowels.e);
  const i = clampUnit(vowels.i);
  const u = clampUnit(vowels.u);
  const o = clampUnit(vowels.o);

  const micWeights: VisemeWeightMap = {
    aa: clampUnit(a * open),
    ee: clampUnit(e * open),
    ih: clampUnit(i * open),
    ou: clampUnit(u * open),
    oh: clampUnit(o * open),
  };

  const sum = micWeights.aa + micWeights.ee + micWeights.ih + micWeights.ou + micWeights.oh;
  if (sum <= 1e-4 && open > 0.02) {
    micWeights.aa = open;
  }

  return {
    micAmplitude: open,
    micViseme: findDominantViseme(micWeights),
    micWeights,
  };
}

/**
 * Reverse maps 3D MFCC 5-vowel viseme weights + amplitude to a 2D `LipSyncSample` for `pushLipSync`.
 */
export function map3DWeightsTo2DLipSync(
  weights: Readonly<VisemeWeightMap>,
  amplitude: number,
): LipSyncSample {
  const open = clampUnit(amplitude);
  const a = clampUnit(weights.aa);
  const e = clampUnit(weights.ee);
  const i = clampUnit(weights.ih);
  const u = clampUnit(weights.ou);
  const o = clampUnit(weights.oh);
  const speaking = open > 0.03;

  const sum = a + e + i + u + o;
  const vowels: VowelWeights =
    speaking && sum > 1e-4
      ? { a: a / sum, e: e / sum, i: i / sum, u: u / sum, o: o / sum }
      : speaking
        ? { a: 1, e: 0, i: 0, u: 0, o: 0 }
        : { a: 0, e: 0, i: 0, u: 0, o: 0 };

  const mouthForm = clampSigned((vowels.i + vowels.e) * 0.65 - (vowels.u + vowels.o) * 0.55 + 0.15);

  return {
    speaking,
    mouthOpenY: open,
    mouthForm,
    vowels,
  };
}

/**
 * Builds a synchronized 2D + 3D lip-sync frame from MFCC 3D weights & RMS amplitude.
 */
export function buildSyncedLipSyncFrom3D(
  weights: Readonly<VisemeWeightMap>,
  amplitude: number,
): SyncedLipSyncFrame {
  const open = clampUnit(amplitude);
  const weights3d: VisemeWeightMap = {
    aa: clampUnit(weights.aa),
    ee: clampUnit(weights.ee),
    ih: clampUnit(weights.ih),
    ou: clampUnit(weights.ou),
    oh: clampUnit(weights.oh),
  };
  const speaking = open > 0.03;
  return {
    speaking,
    amplitude: open,
    dominantViseme: findDominantViseme(weights3d),
    weights3d,
    sample2d: map3DWeightsTo2DLipSync(weights3d, open),
  };
}

const SIM_SYLLABLES: ReadonlyArray<{
  readonly vowel: keyof VowelWeights;
  readonly dur: number;
  readonly amp: number;
}> = [
  { vowel: 'e', dur: 0.18, amp: 0.62 },
  { vowel: 'a', dur: 0.24, amp: 0.88 },
  { vowel: 'i', dur: 0.19, amp: 0.56 },
  { vowel: 'o', dur: 0.26, amp: 0.82 },
  { vowel: 'u', dur: 0.2, amp: 0.6 },
  { vowel: 'a', dur: 0.14, amp: 0.0 },
  { vowel: 'a', dur: 0.22, amp: 0.8 },
  { vowel: 'e', dur: 0.2, amp: 0.68 },
  { vowel: 'i', dur: 0.18, amp: 0.52 },
  { vowel: 'o', dur: 0.24, amp: 0.76 },
  { vowel: 'u', dur: 0.2, amp: 0.58 },
  { vowel: 'a', dur: 0.3, amp: 0.0 },
];

const SIM_TOTAL_DUR = SIM_SYLLABLES.reduce((acc, s) => acc + s.dur, 0);

/**
 * Deterministic simulated speech waveform producing identical AEIOU timing for 2D & 3D.
 */
export function sampleSimulatedSpeechSynced(timeSec: number): SyncedLipSyncFrame {
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  let local = ((safeTime % SIM_TOTAL_DUR) + SIM_TOTAL_DUR) % SIM_TOTAL_DUR;
  let cur = SIM_SYLLABLES[0]!;
  let u = 0;

  for (const item of SIM_SYLLABLES) {
    if (local <= item.dur) {
      cur = item;
      u = local / Math.max(1e-4, item.dur);
      break;
    }
    local -= item.dur;
  }

  let env = 0;
  if (cur.amp > 0) {
    if (u < 0.28) {
      env = Math.sin((u / 0.28) * Math.PI * 0.5);
    } else {
      const k = (u - 0.28) / 0.72;
      env = Math.pow(Math.max(0, Math.cos(k * Math.PI * 0.5)), 1.15);
    }
  }

  const open = clampUnit(cur.amp * env);
  const speaking = open > 0.03;
  const vowels: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };
  if (speaking) {
    vowels[cur.vowel] = 1;
  }

  const mapped3d = mapVowelsTo3D(vowels, open);
  const mouthForm =
    cur.vowel === 'i' || cur.vowel === 'e'
      ? 0.52
      : cur.vowel === 'u' || cur.vowel === 'o'
        ? -0.32
        : 0.2;

  return {
    speaking,
    amplitude: mapped3d.micAmplitude,
    dominantViseme: mapped3d.micViseme,
    weights3d: mapped3d.micWeights,
    sample2d: {
      speaking,
      mouthOpenY: open,
      mouthForm,
      vowels,
    },
  };
}

/**
 * Semantic hand/arm pose mapping from Live2D Showcase tags to 3D VRMA BaseMotionSlot.
 */
export function mapHandPoseTo3DMotion(handPose: HandPoseTag): BaseMotionSlot {
  switch (handPose) {
    case 'wave':
      return 'wave';
    case 'peace':
      return 'eureka_point';
    case 'kiss':
      return 'cheek_poke_shy';
    case 'relaxed':
    default:
      return 'idle';
  }
}

export function resolveShowcaseMotionSlot(
  handPoseL: HandPoseTag,
  handPoseR: HandPoseTag,
): BaseMotionSlot {
  if (handPoseL !== 'relaxed') return mapHandPoseTo3DMotion(handPoseL);
  if (handPoseR !== 'relaxed') return mapHandPoseTo3DMotion(handPoseR);
  return 'idle';
}

function writeWeightsInPlace(src: Readonly<VisemeWeightMap>, dst: VisemeWeightMap): void {
  dst.aa = clampUnit(src.aa);
  dst.ee = clampUnit(src.ee);
  dst.ih = clampUnit(src.ih);
  dst.ou = clampUnit(src.ou);
  dst.oh = clampUnit(src.oh);
}

/**
 * Attaches a lightweight playback lip-sync & Foley adapter to `bridge.voiceController`
 * so `RenderController`'s per-frame `syncVoiceLipSyncInputs(bridge)` reads our 5-vowel weights
 * without modifying any internal `apps/client` code.
 */
export function attachShowcaseVoiceControllerAdapter(
  bridge: SceneBridge,
  feeder: ShowcaseLipSyncFeeder,
  callbacks?: {
    onUnlockAudio?: () => void;
    onPlayFoley?: (category: FoleyCategory) => void;
  },
): void {
  const adapter = {
    isPlaybackLipSyncActive(): boolean {
      return feeder.active;
    },
    samplePlaybackLipSyncInto(out: {
      amplitude: number;
      viseme: VowelViseme;
      weights?: VisemeWeightMap;
    }): void {
      out.amplitude = feeder.active ? clampUnit(feeder.amplitude) : 0;
      out.viseme = feeder.viseme;
      if (out.weights) {
        if (feeder.active) {
          writeWeightsInPlace(feeder.weights, out.weights);
        } else {
          out.weights.aa = 0;
          out.weights.ee = 0;
          out.weights.ih = 0;
          out.weights.ou = 0;
          out.weights.oh = 0;
        }
      }
    },
    getCurrentBodyState(): VoiceBodyState {
      return {
        posture: bridge.runtime.frame.locomotion.posture,
        outfit: bridge.inputs.outfit ?? 'work',
        lastInteractionSec: 0,
      };
    },
    unlockAudioContextOnGesture(): void {
      callbacks?.onUnlockAudio?.();
    },
    playFoley(category: FoleyCategory): Promise<boolean> {
      callbacks?.onPlayFoley?.(category);
      return Promise.resolve(true);
    },
  };

  bridge.voiceController = adapter as unknown as SceneBridge['voiceController'];
}

export function applyLipSyncTo3DBridge(
  mapped: Mapped3DVowels,
  speaking: boolean,
  bridge: SceneBridge,
  feeder?: ShowcaseLipSyncFeeder | null,
): void {
  const active = speaking && mapped.micAmplitude > 0.02;
  bridge.inputs.micActive = active;
  bridge.inputs.micAmplitude = active ? mapped.micAmplitude : 0;
  bridge.inputs.micViseme = mapped.micViseme;
  if (!bridge.inputs.micWeights) {
    bridge.inputs.micWeights = { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 };
  }
  if (active) {
    writeWeightsInPlace(mapped.micWeights, bridge.inputs.micWeights);
  } else {
    bridge.inputs.micWeights.aa = 0;
    bridge.inputs.micWeights.ee = 0;
    bridge.inputs.micWeights.ih = 0;
    bridge.inputs.micWeights.ou = 0;
    bridge.inputs.micWeights.oh = 0;
  }

  if (feeder) {
    feeder.active = active;
    feeder.amplitude = active ? mapped.micAmplitude : 0;
    feeder.viseme = mapped.micViseme;
    if (active) {
      writeWeightsInPlace(mapped.micWeights, feeder.weights);
    } else {
      feeder.weights.aa = 0;
      feeder.weights.ee = 0;
      feeder.weights.ih = 0;
      feeder.weights.ou = 0;
      feeder.weights.oh = 0;
    }
  }
}

export function pushSyncedLipSyncFrame(
  frame: SyncedLipSyncFrame,
  targets: ShowcaseSyncTargets,
): void {
  if (targets.live2d) {
    targets.live2d.pushLipSync(frame.sample2d);
  }
  if (targets.bridge) {
    applyLipSyncTo3DBridge(
      {
        micAmplitude: frame.amplitude,
        micViseme: frame.dominantViseme,
        micWeights: frame.weights3d,
      },
      frame.speaking,
      targets.bridge,
      targets.feeder,
    );
  } else if (targets.feeder) {
    targets.feeder.active = frame.speaking;
    targets.feeder.amplitude = frame.amplitude;
    targets.feeder.viseme = frame.dominantViseme;
    writeWeightsInPlace(frame.weights3d, targets.feeder.weights);
  }
}

export function clearSyncedLipSync(targets: ShowcaseSyncTargets): void {
  targets.live2d?.lipSync.stop();
  if (targets.feeder) {
    targets.feeder.active = false;
    targets.feeder.amplitude = 0;
    targets.feeder.viseme = 'aa';
    targets.feeder.weights.aa = 0;
    targets.feeder.weights.ee = 0;
    targets.feeder.weights.ih = 0;
    targets.feeder.weights.ou = 0;
    targets.feeder.weights.oh = 0;
  }
  if (targets.bridge) {
    targets.bridge.inputs.micActive = false;
    targets.bridge.inputs.micAmplitude = 0;
    targets.bridge.inputs.micViseme = 'aa';
    if (targets.bridge.inputs.micWeights) {
      targets.bridge.inputs.micWeights.aa = 0;
      targets.bridge.inputs.micWeights.ee = 0;
      targets.bridge.inputs.micWeights.ih = 0;
      targets.bridge.inputs.micWeights.ou = 0;
      targets.bridge.inputs.micWeights.oh = 0;
    }
  }
}

/**
 * Applies a sampled `SHOWCASE_CLIP_V1` frame directly onto 3D `SceneBridge.inputs`
 * (and optional `ShowcaseLipSyncFeeder` so R3F `syncVoiceLipSyncInputs` keeps the 5-vowel weights).
 */
export function applyShowcaseSampleTo3DBridge(
  sample: ShowcaseSample,
  bridge: SceneBridge,
  feeder?: ShowcaseLipSyncFeeder | null,
): void {
  const f = sample.frame;
  const exprMapped = mapExpressionTo3D(f.expression, f.eyeOpenL, f.eyeOpenR);
  const gazeMapped = mapGazeTo3D(f.headYawDeg, f.headPitchDeg, f.eyeGazeX, f.eyeGazeY);
  const motionSlot = resolveShowcaseMotionSlot(f.handPoseL, f.handPoseR);
  const vowelsMapped = mapVowelsTo3D(f.vowels, f.mouthOpen);

  let gesture: AvatarGesture = 'idle';
  if (motionSlot === 'wave') gesture = 'wave';
  else if (motionSlot === 'eureka_point') gesture = 'cheer';
  else if (motionSlot === 'cheek_poke_shy') gesture = 'flustered';

  bridge.inputs.command = {
    ...bridge.inputs.command,
    expressions: exprMapped.expressions,
    gazeTarget: gazeMapped,
    gesture,
    transitionMs: 120,
  };
  bridge.inputs.baseMotion = motionSlot;
  applyLipSyncTo3DBridge(vowelsMapped, f.mouthOpen > 0.04, bridge, feeder);
}

export function applySyncedExpression(
  expr: ExpressionId,
  targets: ShowcaseSyncTargets,
): void {
  targets.live2d?.setExpression(expr);
  if (targets.bridge) {
    const mapped = mapExpressionTo3D(expr, 1, 1);
    targets.bridge.inputs.command = {
      ...targets.bridge.inputs.command,
      expressions: mapped.expressions,
      transitionMs: 220,
    };
    targets.bridge.scheduler.markActivity(
      typeof performance !== 'undefined' ? performance.now() : Date.now(),
    );
  }
}

const CALM_RELAXED_UPPER_BONES: readonly NormalizedBoneName[] = [
  'spine',
  'chest',
  'upperChest',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
] as const;

const CALM_RELAXED_UPPER_BONE_SET = new Set<string>(CALM_RELAXED_UPPER_BONES);
const CALM_UPRIGHT_HEAD_BONES = new Set<string>(['neck', 'head']);
const CALM_HAND_BONES = new Set<string>(['leftHand', 'rightHand']);
const CALM_LOWER_BODY_BONES = new Set<string>([
  'hips',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
  'leftToes',
  'rightToes',
]);

function buildConstantQuaternionTrack(
  name: string,
  times: ArrayLike<number>,
  q: THREE.Quaternion,
): THREE.QuaternionKeyframeTrack {
  const safeTimes = times.length >= 2 ? Array.from(times) : [0, 1];
  const values = new Float32Array(safeTimes.length * 4);
  for (let i = 0; i < safeTimes.length; i += 1) {
    values[i * 4] = q.x;
    values[i * 4 + 1] = q.y;
    values[i * 4 + 2] = q.z;
    values[i * 4 + 3] = q.w;
  }
  return new THREE.QuaternionKeyframeTrack(name, safeTimes, values);
}

function buildDampedQuaternionTrack(
  track: THREE.QuaternionKeyframeTrack,
  anchor: THREE.Quaternion,
  keepMotionRatio: number,
): THREE.QuaternionKeyframeTrack {
  const count = Math.floor(track.values.length / 4);
  if (count === 0) {
    return buildConstantQuaternionTrack(track.name, track.times, anchor);
  }
  const values = new Float32Array(count * 4);
  const sampleQ = new THREE.Quaternion();
  const outQ = new THREE.Quaternion();
  const ratio = clampUnit(keepMotionRatio);

  for (let i = 0; i < count; i += 1) {
    sampleQ.set(
      track.values[i * 4] ?? 0,
      track.values[i * 4 + 1] ?? 0,
      track.values[i * 4 + 2] ?? 0,
      track.values[i * 4 + 3] ?? 1,
    );
    sampleQ.normalize();
    if (anchor.dot(sampleQ) < 0) {
      sampleQ.set(-sampleQ.x, -sampleQ.y, -sampleQ.z, -sampleQ.w);
    }
    outQ.copy(anchor).slerp(sampleQ, ratio).normalize();
    values[i * 4] = outQ.x;
    values[i * 4 + 1] = outQ.y;
    values[i * 4 + 2] = outQ.z;
    values[i * 4 + 3] = outQ.w;
  }
  return new THREE.QuaternionKeyframeTrack(track.name, Array.from(track.times), values);
}

function buildDampedVectorTrack(
  track: THREE.VectorKeyframeTrack,
  keepMotionRatio: number,
): THREE.VectorKeyframeTrack {
  const count = Math.floor(track.values.length / 3);
  if (count === 0) return track.clone();
  const x0 = track.values[0] ?? 0;
  const y0 = track.values[1] ?? 0;
  const z0 = track.values[2] ?? 0;
  const values = new Float32Array(count * 3);
  const ratio = clampUnit(keepMotionRatio);
  for (let i = 0; i < count; i += 1) {
    const x = track.values[i * 3] ?? x0;
    const y = track.values[i * 3 + 1] ?? y0;
    const z = track.values[i * 3 + 2] ?? z0;
    values[i * 3] = x0 + (x - x0) * ratio;
    values[i * 3 + 1] = y0 + (y - y0) * ratio;
    values[i * 3 + 2] = z0 + (z - z0) * ratio;
  }
  return new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), values);
}

/**
 * Produces a calmed clone of the `idle` VRMAnimation:
 * - Retains all lowerBody tracks so `VrmAvatar.canRunBaseClip` stays true and other `.vrma` slots play cleanly.
 * - Settles `head`/`neck` to upright identity and `spine`/`chest`/`upperChest`/shoulders/arms to
 *   `writeRelaxedIdlePose` (eliminating Mixamo 2s cyclic head-bobbing and arm-swinging while letting
 *   `EmbodiedPostureOverlay` provide slow natural breathing).
 * - Preserves relaxed finger curl from frame 0 and damps hips/leg weight-shift sway.
 */
export function calmIdleVrmAnimation(source: VRMAnimation): VRMAnimation {
  const calmed = new VRMAnimation();
  calmed.duration = source.duration;
  calmed.restHipsPosition.copy(source.restHipsPosition);
  calmed.lookAtTrack = source.lookAtTrack ? source.lookAtTrack.clone() : null;

  for (const [key, track] of source.expressionTracks.preset.entries()) {
    calmed.expressionTracks.preset.set(key, track.clone());
  }
  for (const [key, track] of source.expressionTracks.custom.entries()) {
    calmed.expressionTracks.custom.set(key, track.clone());
  }
  for (const [key, track] of source.humanoidTracks.translation.entries()) {
    calmed.humanoidTracks.translation.set(key, buildDampedVectorTrack(track, 0.12));
  }

  const relaxedPose = createZeroBonePoseMap();
  writeRelaxedIdlePose(relaxedPose);
  const identityQ = new THREE.Quaternion();
  const eulerScratch = new THREE.Euler();
  const relaxedQ = new THREE.Quaternion();
  const frame0Q = new THREE.Quaternion();

  for (const [boneName, track] of source.humanoidTracks.rotation.entries()) {
    if (CALM_UPRIGHT_HEAD_BONES.has(boneName)) {
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, identityQ),
      );
      continue;
    }

    if (CALM_RELAXED_UPPER_BONE_SET.has(boneName)) {
      const euler = relaxedPose[boneName as NormalizedBoneName];
      eulerScratch.set(euler.x, euler.y, euler.z, 'XYZ');
      relaxedQ.setFromEuler(eulerScratch).normalize();
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, relaxedQ),
      );
      continue;
    }

    if (CALM_HAND_BONES.has(boneName)) {
      if (track.values.length >= 4) {
        frame0Q
          .set(
            track.values[0] ?? 0,
            track.values[1] ?? 0,
            track.values[2] ?? 0,
            track.values[3] ?? 1,
          )
          .normalize();
        if (identityQ.dot(frame0Q) < 0) {
          frame0Q.set(-frame0Q.x, -frame0Q.y, -frame0Q.z, -frame0Q.w);
        }
        frame0Q.slerp(identityQ, 0.7).normalize();
      } else {
        frame0Q.copy(identityQ);
      }
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, frame0Q),
      );
      continue;
    }

    if (CALM_LOWER_BODY_BONES.has(boneName)) {
      if (track.values.length >= 4) {
        frame0Q
          .set(
            track.values[0] ?? 0,
            track.values[1] ?? 0,
            track.values[2] ?? 0,
            track.values[3] ?? 1,
          )
          .normalize();
      } else {
        frame0Q.copy(identityQ);
      }
      const keepRatio = boneName === 'hips' ? 0.12 : 0.15;
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildDampedQuaternionTrack(track, frame0Q, keepRatio),
      );
      continue;
    }

    // Finger bones & any remaining humanoid tracks: lock cleanly at frame 0 (preserves natural relaxed curl)
    if (track.values.length >= 4) {
      frame0Q
        .set(
          track.values[0] ?? 0,
          track.values[1] ?? 0,
          track.values[2] ?? 0,
          track.values[3] ?? 1,
        )
        .normalize();
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, frame0Q),
      );
    } else {
      calmed.humanoidTracks.rotation.set(boneName, track.clone());
    }
  }

  // Ensure relaxed upper-body bones exist even if an idle clip omitted them
  for (const bone of CALM_RELAXED_UPPER_BONES) {
    if (!calmed.humanoidTracks.rotation.has(bone as VRMHumanBoneName)) {
      const euler = relaxedPose[bone];
      eulerScratch.set(euler.x, euler.y, euler.z, 'XYZ');
      relaxedQ.setFromEuler(eulerScratch).normalize();
      calmed.humanoidTracks.rotation.set(
        bone as VRMHumanBoneName,
        buildConstantQuaternionTrack(`${bone}.quaternion`, [0, Math.max(1, source.duration)], relaxedQ),
      );
    }
  }

  return calmed;
}

/**
 * Returns a shallow-cloned `LoadedVrmaLibrary` whose `'idle'` slot is replaced with
 * a calmed standing animation while preserving all other `.vrma` motion slots untouched.
 */
export function calmVrmaLibraryIdle(library: LoadedVrmaLibrary): LoadedVrmaLibrary {
  const idleAnim = library.animations.get('idle');
  if (!idleAnim) return library;
  const animations = new Map(library.animations);
  animations.set('idle', calmIdleVrmAnimation(idleAnim));
  return {
    animations,
    loopByKey: new Map(library.loopByKey),
  };
}

let pendingActionResetTimer: ReturnType<typeof setTimeout> | null = null;

export function cancelPendingSyncedActionReset(): void {
  if (pendingActionResetTimer !== null) {
    clearTimeout(pendingActionResetTimer);
    pendingActionResetTimer = null;
  }
}

export function reset3DBridgeToCalmIdle(
  bridge: SceneBridge | null | undefined,
  expression?: ExpressionId,
): void {
  if (!bridge) return;
  const nextExpressions = expression
    ? mapExpressionTo3D(expression, 1, 1).expressions
    : bridge.inputs.command.expressions;
  bridge.inputs.baseMotion = 'idle';
  bridge.inputs.command = {
    ...bridge.inputs.command,
    expressions: nextExpressions,
    gesture: 'idle',
    gazeTarget: { mode: 'camera', x: 0, y: 0, z: 1 },
    transitionMs: 240,
  };
  bridge.scheduler.markActivity(
    typeof performance !== 'undefined' ? performance.now() : Date.now(),
  );
}

const ACTION_AUTO_RESET_MS: Readonly<Partial<Record<ShowcaseActionId, number>>> = {
  nod: 1850,
  shake: 1850,
  wave: 2400,
  earTwitch: 2200,
  gust: 2200,
};

export function dispatchSyncedAction(
  action: ShowcaseActionId,
  targets: ShowcaseSyncTargets,
): void {
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { live2d, bridge, onFoley } = targets;

  cancelPendingSyncedActionReset();

  switch (action) {
    case 'nod':
      live2d?.triggerGesture('nod');
      if (bridge) {
        bridge.inputs.baseMotion = 'idle';
        bridge.inputs.command = {
          ...bridge.inputs.command,
          gesture: 'nod',
          transitionMs: 180,
        };
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('backchannel_uhhuh');
      break;

    case 'shake':
      live2d?.triggerGesture('shake');
      if (bridge) {
        bridge.inputs.baseMotion = 'idle';
        bridge.inputs.command = {
          ...bridge.inputs.command,
          gesture: 'shake_head',
          transitionMs: 180,
        };
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('sigh_pout');
      break;

    case 'wave':
      live2d?.triggerGesture('tailSwish');
      live2d?.triggerGust(1.1, -0.2);
      if (bridge) {
        bridge.inputs.baseMotion = 'wave';
        bridge.inputs.command = {
          ...bridge.inputs.command,
          gesture: 'wave',
          transitionMs: 180,
        };
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('emotion_giggle');
      break;

    case 'earTwitch':
      live2d?.triggerGesture('earTwitch');
      if (bridge) {
        bridge.inputs.baseMotion = 'cat_ear_pose';
        bridge.runtime.triggerPoke('body');
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('emotion_giggle');
      break;

    case 'gust':
      live2d?.triggerGust(1.65, -0.35);
      live2d?.triggerGesture('tailSwish');
      if (bridge) {
        bridge.inputs.baseMotion = 'stretch';
        bridge.inputs.command = {
          ...bridge.inputs.command,
          gesture: 'shrug',
          transitionMs: 220,
        };
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('breath_exhale');
      break;

    case 'pokeHead':
      live2d?.triggerGesture('earTwitch');
      live2d?.triggerGesture('tailSwish');
      live2d?.triggerGust(0.95, -0.45);
      if (bridge) {
        bridge.runtime.triggerPoke('head');
        bridge.runtime.choreography.triggerPokeReaction('head', {
          posture: bridge.runtime.frame.locomotion.posture,
          outfit: bridge.inputs.outfit ?? 'work',
          lastInteractionSec: 0,
        });
        bridge.scheduler.markActivity(nowMs);
      }
      onFoley?.('emotion_shy');
      break;
  }

  const resetDelayMs = ACTION_AUTO_RESET_MS[action];
  if (bridge && resetDelayMs !== undefined) {
    pendingActionResetTimer = setTimeout(() => {
      pendingActionResetTimer = null;
      bridge.inputs.baseMotion = 'idle';
      bridge.inputs.command = {
        ...bridge.inputs.command,
        gesture: 'idle',
        transitionMs: 260,
      };
      bridge.scheduler.markActivity(
        typeof performance !== 'undefined' ? performance.now() : Date.now(),
      );
    }, resetDelayMs);
  }
}
