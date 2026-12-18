import type { ExpressionId, LiveSignalFrame, VowelWeights } from "./types.js";

/**
 * v3.5 生命力动作库（acting）
 *
 * 针对「人机感」的几条硬规则：
 *  1. 预备（anticipation）→ 主动作（out / back 超调）→ 过冲回弹 → 静止（settle），绝不从 A 匀速滑到 B；
 *  2. 多通道同步演绎：眼（开合/弯月/视线）、眉（高低+眉形）、嘴（口型元音）、腮红、头（3 轴）、
 *     身体（3 轴 + 腾空 bodyLift + 伸缩 squash）、手臂、猫耳、尾巴、呼吸幅度一起配合一个情绪；
 *  3. 节奏不对称：出手快、回收慢，停顿（hold）留白；
 *  4. 动作冲击事件：起跳/落地/摆到位时注入 gust 冲量让发丝/尾巴/裙摆跟着甩（次级动力学）。
 */

export type MotionEase = "io" | "out" | "in" | "back" | "elastic" | "linear";

export interface MotionPose {
  headYaw: number;
  headPitch: number;
  headRoll: number;
  bodyYaw: number;
  bodyPitch: number;
  bodyRoll: number;
  /** px 向上（蹦跳腾空） */
  bodyLift: number;
  /** -1 下蹲蓄力 .. +1 拉伸 */
  squash: number;
  armLiftR: number;
  armLiftL: number;
  handWaveR: number;
  handWaveL: number;
  armPoseHeart: number;
  armPoseWaveL: number;
  armPosePeaceL: number;
  armPoseKissR: number;
  eyeOpenR: number;
  eyeOpenL: number;
  eyeSmile: number;
  browY: number;
  browTilt: number;
  blush: number;
  gazeX: number;
  gazeY: number;
  earDroop: number;
  mouthOpen: number;
  mouthForm: number;
  vowels: VowelWeights;
  tailWag: number;
  breath: number;
  expression: ExpressionId;
}

export interface MotionKey {
  t: number;
  phase: string;
  ease: MotionEase;
  pose: MotionPose;
}

export interface MotionEvent {
  t: number;
  type: "earTwitch" | "gust" | "blink";
  impulseX?: number;
  impulseY?: number;
}

export interface MotionClipSpec {
  id: string;
  label: string;
  group: "loop" | "motion" | "combo";
  duration: number;
  loop: boolean;
  keys: MotionKey[];
  events: MotionEvent[];
}

export interface MotionSample {
  id: string;
  label: string;
  timeSec: number;
  durationSec: number;
  phase: string;
  pose: MotionPose;
}

const ZV: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };

const REST_POSE: MotionPose = {
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  bodyYaw: 0,
  bodyPitch: 0,
  bodyRoll: 0,
  bodyLift: 0,
  squash: 0,
  armLiftR: 0,
  armLiftL: 0,
  handWaveR: 0,
  handWaveL: 0,
  armPoseHeart: 0,
  armPoseWaveL: 0,
  armPosePeaceL: 0,
  armPoseKissR: 0,
  eyeOpenR: 1,
  eyeOpenL: 1,
  eyeSmile: 0,
  browY: 0,
  browTilt: 0,
  blush: 0,
  gazeX: 0,
  gazeY: 0,
  earDroop: 0,
  mouthOpen: 0,
  mouthForm: 0.2,
  vowels: ZV,
  tailWag: 0,
  breath: 0.5,
  expression: "neutral",
};

function K(t: number, phase: string, ease: MotionEase, partial: Partial<MotionPose>): MotionKey {
  const vowels = partial.vowels
    ? { a: partial.vowels.a, e: partial.vowels.e, i: partial.vowels.i, u: partial.vowels.u, o: partial.vowels.o }
    : ZV;
  return { t, phase, ease, pose: { ...REST_POSE, ...partial, vowels } };
}

function restKey(t: number, phase: string, ease: MotionEase = "io"): MotionKey {
  return K(t, phase, ease, {});
}

// ============================================================================
// 动作定义
// ============================================================================

const waveHello: MotionClipSpec = {
  id: "wave_hello",
  label: "挥手打招呼",
  group: "motion",
  duration: 2.7,
  loop: false,
  keys: [
    restKey(0.0, "wave_hello"),
    K(0.22, "wave_hello", "in", {
      armLiftL: 0.16, handWaveL: -0.18, bodyRoll: -1.6, headRoll: -3, breath: 0.62, eyeSmile: 0.12,
    }),
    K(0.55, "wave_hello", "back", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: 0.95, headYaw: 6, headPitch: 4, headRoll: 10, bodyYaw: 3, bodyPitch: 1.5,
      bodyRoll: 3.2, eyeOpenR: 0.94, eyeOpenL: 0.94, eyeSmile: 0.4, browY: 0.36, blush: 0.32,
      mouthOpen: 0.56, mouthForm: 0.62, vowels: { a: 0.82, e: 0.18, i: 0, u: 0, o: 0 },
      earDroop: -0.14, tailWag: 0.85, breath: 0.8,
    }),
    K(0.9, "wave_hello", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.95, headYaw: 7, headPitch: 3, headRoll: 12, bodyRoll: 4, eyeSmile: 0.45,
      browY: 0.32, blush: 0.34, mouthOpen: 0.42, mouthForm: 0.66, vowels: { a: 0.1, e: 0.15, i: 0.75, u: 0, o: 0 },
      earDroop: -0.12, tailWag: -0.72, breath: 0.64,
    }),
    K(1.25, "wave_hello", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: 0.95, headYaw: 5, headPitch: 5, headRoll: 9, bodyRoll: 2.6, eyeSmile: 0.45,
      browY: 0.3, blush: 0.32, mouthOpen: 0.5, mouthForm: 0.6, vowels: { a: 0.05, e: 0.7, i: 0.2, u: 0, o: 0 },
      tailWag: 0.82, breath: 0.78,
    }),
    K(1.6, "wave_hello", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.9, headYaw: 3, headPitch: 1, headRoll: 8, bodyRoll: 1.8, eyeSmile: 0.5,
      browY: 0.26, blush: 0.3, mouthOpen: 0.36, mouthForm: 0.58, vowels: { a: 0.1, e: 0.2, i: 0, u: 0.1, o: 0.62 },
      tailWag: -0.6, breath: 0.58,
    }),
    K(2.0, "wave_hello", "io", {
      armPoseWaveL: 0.5, armLiftL: 0.06, handWaveL: 0.35, headRoll: 4, headPitch: -3, eyeOpenR: 0.38, eyeOpenL: 0.38, eyeSmile: 0.72,
      browY: 0.2, blush: 0.34, mouthOpen: 0.1, mouthForm: 0.7, tailWag: 0.5, breath: 0.66,
    }),
    K(2.4, "wave_hello", "io", {
      armPoseWaveL: 0.05, armLiftL: 0.03, handWaveL: 0.05, headRoll: 1.5, eyeSmile: 0.24, blush: 0.16, mouthForm: 0.32,
      tailWag: 0.12, breath: 0.54,
    }),
    restKey(2.7, "wave_hello", "out"),
  ],
  events: [
    { t: 0.9, type: "earTwitch" },
    { t: 2.05, type: "earTwitch" },
  ],
};

const waveBye: MotionClipSpec = {
  id: "wave_bye",
  label: "挥手告别",
  group: "motion",
  duration: 2.4,
  loop: false,
  keys: [
    restKey(0.0, "wave_bye"),
    K(0.24, "wave_bye", "in", { armPoseWaveL: 0.1, armLiftL: 0.06, handWaveL: 0.12, headPitch: -2, breath: 0.6 }),
    K(0.6, "wave_bye", "back", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.85, headYaw: 4, headPitch: 2, headRoll: -6, bodyRoll: -2.4, eyeSmile: 0.36,
      browY: 0.22, browTilt: -0.22, blush: 0.3, mouthOpen: 0.44, mouthForm: 0.52,
      vowels: { a: 0.4, e: 0.1, i: 0.2, u: 0, o: 0.1 }, earDroop: 0.12, tailWag: 0.35, breath: 0.74,
    }),
    K(1.0, "wave_bye", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: 0.85, headYaw: 3, headPitch: 1, headRoll: -7, bodyRoll: -3, eyeSmile: 0.4,
      browY: 0.18, browTilt: -0.26, blush: 0.32, mouthOpen: 0.36, mouthForm: 0.46,
      vowels: { a: 0.08, e: 0.75, i: 0.05, u: 0, o: 0 }, earDroop: 0.14, tailWag: -0.3, breath: 0.6,
    }),
    K(1.4, "wave_bye", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.8, headYaw: 3, headPitch: 0, headRoll: -5, bodyRoll: -1.8, eyeSmile: 0.36,
      browY: 0.14, browTilt: -0.3, blush: 0.3, mouthOpen: 0.28, mouthForm: 0.42,
      vowels: { a: 0.15, e: 0.1, i: 0.15, u: 0, o: 0.45 }, earDroop: 0.16, tailWag: 0.3, breath: 0.56,
    }),
    K(1.85, "wave_bye", "io", {
      armPoseWaveL: 0.55, armLiftL: 0.05, handWaveL: -0.2, headPitch: -5, headRoll: -3, bodyPitch: -1.5, eyeSmile: 0.3,
      browY: 0.05, browTilt: -0.3, blush: 0.22, mouthOpen: 0.06, mouthForm: 0.34, earDroop: 0.2,
      tailWag: 0.1, breath: 0.58,
    }),
    K(2.15, "wave_bye", "io", {
      armPoseWaveL: 0.05, armLiftL: 0.02, handWaveL: 0, headPitch: -1, headRoll: -1, eyeSmile: 0.14, mouthForm: 0.26,
      earDroop: 0.08, breath: 0.52,
    }),
    restKey(2.4, "wave_bye", "out"),
  ],
  events: [{ t: 0.95, type: "earTwitch" }],
};

const nodYes: MotionClipSpec = {
  id: "nod_yes",
  label: "点头",
  group: "motion",
  duration: 1.05,
  loop: false,
  keys: [
    restKey(0.0, "nod_yes"),
    K(0.12, "nod_yes", "io", { headPitch: 4.5, eyeSmile: 0.18, bodyPitch: 1.0, breath: 0.58 }),
    K(0.38, "nod_yes", "out", {
      headPitch: -19, headRoll: 2, headYaw: 1, bodyPitch: -4.2, bodyLift: 0, eyeSmile: 0.42, browY: 0.16,
      mouthOpen: 0.26, mouthForm: 0.45, vowels: { a: 0.5, e: 0.1, i: 0, u: 0, o: 0 }, tailWag: 0.38,
      breath: 0.42,
    }),
    K(0.7, "nod_yes", "out", {
      headPitch: 5, headRoll: -1, bodyPitch: 1.4, eyeSmile: 0.36, browY: 0.12, mouthOpen: 0.06,
      mouthForm: 0.4, tailWag: -0.22, breath: 0.64,
    }),
    K(0.9, "nod_yes", "io", {
      headPitch: -1.5, headRoll: 0.5, eyeSmile: 0.26, mouthOpen: 0.01, mouthForm: 0.3, tailWag: 0.12, breath: 0.56,
    }),
    restKey(1.05, "nod_yes", "io"),
  ],
  events: [{ t: 0.4, type: "earTwitch" }],
};

const tiltCurious: MotionClipSpec = {
  id: "tilt_curious",
  label: "歪头好奇",
  group: "motion",
  duration: 1.9,
  loop: false,
  keys: [
    restKey(0.0, "tilt_curious"),
    K(0.2, "tilt_curious", "in", { headRoll: -3, headYaw: -3, headPitch: -1.5, breath: 0.56 }),
    K(0.62, "tilt_curious", "back", {
      headRoll: 20, headYaw: -6, headPitch: 5, bodyRoll: 5, bodyYaw: -3, eyeOpenR: 1.09, eyeOpenL: 1.09,
      browY: 0.46, browTilt: -0.2, blush: 0.1, gazeX: 0.34, gazeY: 0.24, mouthOpen: 0.14, mouthForm: -0.04,
      vowels: { a: 0, e: 0.15, i: 0, u: 0, o: 0.35 }, earDroop: -0.24, tailWag: 0.42, breath: 0.72,
    }),
    K(1.12, "tilt_curious", "io", {
      headRoll: 22, headYaw: -5, headPitch: 4, bodyRoll: 5.4, eyeOpenR: 1.06, eyeOpenL: 1.06, browY: 0.4,
      browTilt: -0.22, blush: 0.12, gazeX: 0.28, gazeY: 0.3, mouthOpen: 0.1, mouthForm: 0.0,
      earDroop: -0.2, tailWag: -0.36, breath: 0.58,
    }),
    K(1.55, "tilt_curious", "io", {
      headRoll: 4, headYaw: -1, headPitch: 1, bodyRoll: 1, eyeOpenR: 1.0, eyeOpenL: 1.0, eyeSmile: 0.16,
      browY: 0.14, browTilt: -0.06, blush: 0.08, gazeX: 0.04, gazeY: 0.06, mouthOpen: 0.02, mouthForm: 0.24,
      tailWag: 0.14, breath: 0.54,
    }),
    restKey(1.9, "tilt_curious", "out"),
  ],
  events: [{ t: 1.05, type: "earTwitch" }],
};

const bowThanks: MotionClipSpec = {
  id: "bow_thanks",
  label: "鞠躬道谢",
  group: "motion",
  duration: 2.0,
  loop: false,
  keys: [
    restKey(0.0, "bow_thanks"),
    K(0.24, "bow_thanks", "io", { headPitch: 4, bodyPitch: 2, breath: 0.68, eyeSmile: 0.14 }),
    K(0.74, "bow_thanks", "io", {
      headPitch: -22, bodyPitch: -9, bodyRoll: 0, eyeOpenR: 0.56, eyeOpenL: 0.56, eyeSmile: 0.24,
      browY: 0.1, browTilt: -0.24, blush: 0.28, mouthOpen: 0.05, mouthForm: 0.46, tailWag: 0.22,
      earDroop: 0.18, breath: 0.34,
    }),
    K(1.12, "bow_thanks", "io", {
      headPitch: -24, bodyPitch: -10, eyeOpenR: 0.36, eyeOpenL: 0.36, eyeSmile: 0.26, browTilt: -0.28,
      blush: 0.34, mouthForm: 0.5, tailWag: -0.12, earDroop: 0.24, breath: 0.24,
    }),
    K(1.58, "bow_thanks", "out", {
      headPitch: 4, bodyPitch: 1.4, eyeOpenR: 0.96, eyeOpenL: 0.96, eyeSmile: 0.46, browY: 0.2,
      browTilt: -0.06, blush: 0.3, mouthOpen: 0.14, mouthForm: 0.56, vowels: { a: 0.3, e: 0.1, i: 0, u: 0, o: 0 },
      tailWag: 0.4, earDroop: 0.06, breath: 0.68,
    }),
    K(1.82, "bow_thanks", "io", {
      headPitch: -1, bodyPitch: 0, eyeSmile: 0.26, browY: 0.06, blush: 0.2, mouthOpen: 0.02, mouthForm: 0.34,
      tailWag: 0.1, breath: 0.54,
    }),
    restKey(2.0, "bow_thanks", "io"),
  ],
  events: [{ t: 0.8, type: "earTwitch" }],
};

const heartHands: MotionClipSpec = {
  id: "heart_hands",
  label: "比心",
  group: "motion",
  duration: 2.9,
  loop: false,
  keys: [
    restKey(0.0, "heart_hands"),
    K(0.3, "heart_hands", "in", {
      bodyPitch: -2, headPitch: -4, headRoll: -4, armPoseHeart: 0.06, blush: 0.3, breath: 0.44, eyeSmile: 0.1,
      browTilt: -0.2, mouthForm: 0.12,
    }),
    K(0.78, "heart_hands", "back", {
      armPoseHeart: 1, headPitch: 5, headRoll: 9, headYaw: -4, bodyPitch: 3.2, bodyRoll: 3, bodyLift: 6,
      eyeOpenR: 0.92, eyeOpenL: 0.92, eyeSmile: 0.4, browY: 0.26, browTilt: -0.32, blush: 0.86,
      mouthOpen: 0.24, mouthForm: 0.55, vowels: { a: 0.55, e: 0.25, i: 0, u: 0, o: 0 }, gazeX: -0.22,
      gazeY: 0.08, earDroop: -0.12, tailWag: 0.85, breath: 0.8,
    }),
    K(1.28, "heart_hands", "io", {
      armPoseHeart: 1, headPitch: 4, headRoll: 12.5, headYaw: -3, bodyPitch: 2.6, bodyRoll: 4.6, bodyLift: 0,
      eyeOpenR: 0.88, eyeOpenL: 0.88, eyeSmile: 0.46, browY: 0.24, browTilt: -0.3, blush: 0.96,
      mouthOpen: 0.16, mouthForm: 0.6, vowels: { a: 0.05, e: 0.2, i: 0.5, u: 0, o: 0 }, gazeX: 0.12,
      gazeY: 0.05, earDroop: -0.06, tailWag: -0.78, breath: 0.62,
    }),
    K(1.78, "heart_hands", "io", {
      armPoseHeart: 1, headPitch: 6, headRoll: 6, headYaw: -5, bodyPitch: 3.4, bodyRoll: 1.4, bodyLift: 4,
      eyeOpenR: 0.92, eyeOpenL: 0.92, eyeSmile: 0.6, browY: 0.3, browTilt: -0.26, blush: 0.96,
      mouthOpen: 0.3, mouthForm: 0.64, vowels: { a: 0.7, e: 0.2, i: 0, u: 0, o: 0 }, gazeX: -0.15,
      earDroop: -0.1, tailWag: 0.92, breath: 0.82,
    }),
    K(2.25, "heart_hands", "io", {
      armPoseHeart: 0.5, headPitch: 1, headRoll: 4, headYaw: -2, bodyPitch: 1, bodyRoll: 1, eyeOpenR: 0.97,
      eyeOpenL: 0.97, eyeSmile: 0.42, browY: 0.16, browTilt: -0.14, blush: 0.56, mouthOpen: 0.05,
      mouthForm: 0.52, tailWag: 0.3, breath: 0.58,
    }),
    K(2.62, "heart_hands", "io", {
      armPoseHeart: 0.06, headRoll: 1, eyeSmile: 0.18, blush: 0.2, mouthForm: 0.3, tailWag: -0.08, breath: 0.52,
    }),
    restKey(2.9, "heart_hands", "out"),
  ],
  events: [
    { t: 0.8, type: "earTwitch" },
    { t: 0.8, type: "gust", impulseX: 0.55, impulseY: 0.1 },
    { t: 1.8, type: "earTwitch" },
    { t: 1.8, type: "gust", impulseX: -0.45, impulseY: 0.08 },
  ],
};

const jumpCheer: MotionClipSpec = {
  id: "jump_cheer",
  label: "蹦跳欢呼",
  group: "motion",
  duration: 1.95,
  loop: false,
  keys: [
    restKey(0.0, "jump_cheer"),
    K(0.26, "jump_cheer", "io", {
      squash: -0.6, bodyPitch: -5, headPitch: -8, headRoll: -2, armLiftR: 0.14, armLiftL: 0.14,
      handWaveR: -0.32, handWaveL: -0.32, eyeOpenR: 0.82, eyeOpenL: 0.82, eyeSmile: 0.14, browY: 0.18,
      mouthOpen: 0.08, mouthForm: 0.15, tailWag: -0.25, breath: 0.34, earDroop: 0.22,
    }),
    K(0.38, "jump_cheer", "out", {
      squash: 0.55, bodyLift: 34, bodyPitch: 3, headPitch: 6, headRoll: 2, armLiftR: 0.72, armLiftL: 0.72,
      handWaveR: 0.5, handWaveL: 0.5, eyeOpenR: 1.06, eyeOpenL: 1.06, eyeSmile: 0.45, browY: 0.52,
      blush: 0.34, mouthOpen: 0.42, mouthForm: 0.55, vowels: { a: 0.7, e: 0.3, i: 0, u: 0, o: 0 },
      tailWag: 0.55, breath: 0.66, earDroop: -0.25,
    }),
    K(0.62, "jump_cheer", "out", {
      squash: 0.24, bodyLift: 122, bodyPitch: 4.5, headPitch: 10, headRoll: 6, armLiftR: 0.97, armLiftL: 0.97,
      handWaveR: 0.85, handWaveL: 0.85, eyeOpenR: 0.96, eyeOpenL: 0.96, eyeSmile: 0.72, browY: 0.6,
      blush: 0.46, mouthOpen: 0.52, mouthForm: 0.62, vowels: { a: 0.55, e: 0.15, i: 0.35, u: 0, o: 0 },
      tailWag: 1.0, breath: 0.86, earDroop: -0.3,
    }),
    K(0.84, "jump_cheer", "in", {
      squash: 0.08, bodyLift: 66, bodyPitch: 2, headPitch: 3, headRoll: 1, armLiftR: 0.86, armLiftL: 0.86,
      handWaveR: 0.15, handWaveL: 0.15, eyeOpenR: 0.98, eyeOpenL: 0.98, eyeSmile: 0.56, browY: 0.42,
      blush: 0.42, mouthOpen: 0.34, mouthForm: 0.58, vowels: { a: 0.4, e: 0.2, i: 0, u: 0, o: 0 },
      tailWag: -0.5, breath: 0.55, earDroop: -0.1,
    }),
    K(1.02, "jump_cheer", "in", {
      squash: -0.55, bodyLift: 0, bodyPitch: -4.5, headPitch: -8, headRoll: -3, armLiftR: 0.45, armLiftL: 0.45,
      handWaveR: -0.34, handWaveL: -0.34, eyeOpenR: 0.8, eyeOpenL: 0.8, eyeSmile: 0.5, browY: 0.22,
      blush: 0.4, mouthOpen: 0.16, mouthForm: 0.6, vowels: { a: 0.25, e: 0.1, i: 0, u: 0, o: 0 },
      tailWag: 0.25, breath: 0.28, earDroop: 0.3,
    }),
    K(1.28, "jump_cheer", "back", {
      squash: 0.16, bodyLift: 0, bodyPitch: 1.6, headPitch: 3.5, headRoll: 2, armLiftR: 0.3, armLiftL: 0.3,
      handWaveR: -0.1, handWaveL: -0.1, eyeOpenR: 0.95, eyeOpenL: 0.95, eyeSmile: 0.56, browY: 0.36,
      blush: 0.42, mouthOpen: 0.14, mouthForm: 0.64, vowels: { a: 0.2, e: 0.15, i: 0, u: 0, o: 0 },
      tailWag: -0.34, breath: 0.62, earDroop: 0.04,
    }),
    K(1.62, "jump_cheer", "io", {
      squash: -0.05, bodyPitch: 0.4, headPitch: -0.8, headRoll: -0.6, armLiftR: 0.1, armLiftL: 0.1,
      eyeOpenR: 1.0, eyeOpenL: 1.0, eyeSmile: 0.34, browY: 0.16, blush: 0.26, mouthOpen: 0.03,
      mouthForm: 0.44, tailWag: 0.14, breath: 0.52,
    }),
    restKey(1.95, "jump_cheer", "out"),
  ],
  events: [
    { t: 0.3, type: "earTwitch" },
    { t: 0.36, type: "gust", impulseX: 0.35, impulseY: -1.35 },
    { t: 0.62, type: "gust", impulseX: -0.25, impulseY: -0.55 },
    { t: 1.0, type: "gust", impulseX: 0.45, impulseY: 1.75 },
  ],
};

const shyFidget: MotionClipSpec = {
  id: "shy_fidget",
  label: "害羞扭捏",
  group: "motion",
  duration: 3.0,
  loop: false,
  keys: [
    restKey(0.0, "shy_fidget"),
    K(0.36, "shy_fidget", "io", {
      blush: 0.82, headPitch: -6, headRoll: 6, headYaw: -4, bodyRoll: 2, gazeX: -0.5, gazeY: -0.25,
      eyeOpenR: 0.88, eyeOpenL: 0.88, eyeSmile: 0.12, browY: 0.08, browTilt: -0.5, mouthForm: 0.1,
      mouthOpen: 0.04, earDroop: 0.36, tailWag: 0.25, breath: 0.55,
    }),
    K(0.95, "shy_fidget", "io", {
      blush: 0.95, headPitch: -7, headRoll: 2, headYaw: -7, bodyRoll: -3.6, bodyYaw: -2.4, gazeX: 0.44,
      gazeY: -0.3, eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.1, browY: 0.06, browTilt: -0.55,
      mouthForm: 0.06, mouthOpen: 0.05, armLiftR: 0.08, armLiftL: 0.08, earDroop: 0.4, tailWag: -0.3,
      breath: 0.48,
    }),
    K(1.5, "shy_fidget", "io", {
      blush: 0.95, headPitch: -8, headRoll: 8, headYaw: -2, bodyRoll: 3.6, bodyYaw: 2.2, gazeX: -0.55,
      gazeY: -0.28, eyeOpenR: 0.85, eyeOpenL: 0.85, eyeSmile: 0.1, browTilt: -0.56, mouthForm: 0.06,
      mouthOpen: 0.04, armLiftR: 0.06, armLiftL: 0.1, earDroop: 0.42, tailWag: 0.3, breath: 0.6,
    }),
    K(2.05, "shy_fidget", "io", {
      blush: 0.9, headPitch: -8, headRoll: 3, headYaw: -5, bodyRoll: -2.6, bodyYaw: -1.4, gazeX: 0.36,
      gazeY: -0.34, eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.12, browTilt: -0.5, mouthForm: 0.08,
      mouthOpen: 0.04, armLiftR: 0.07, armLiftL: 0.07, earDroop: 0.38, tailWag: -0.24, breath: 0.52,
    }),
    K(2.55, "shy_fidget", "io", {
      blush: 0.48, headPitch: -3, headRoll: 2, headYaw: -2, bodyRoll: 0.6, gazeX: 0.05, gazeY: -0.12,
      eyeOpenR: 0.96, eyeOpenL: 0.96, eyeSmile: 0.14, browTilt: -0.24, browY: 0.04, mouthForm: 0.22,
      mouthOpen: 0.01, earDroop: 0.18, tailWag: 0.1, breath: 0.54,
    }),
    restKey(3.0, "shy_fidget", "io"),
  ],
  events: [
    { t: 0.95, type: "earTwitch" },
    { t: 2.0, type: "earTwitch" },
  ],
};

const thinkingPose: MotionClipSpec = {
  id: "thinking_pose",
  label: "思考",
  group: "motion",
  duration: 2.7,
  loop: false,
  keys: [
    restKey(0.0, "thinking_pose"),
    K(0.32, "thinking_pose", "io", {
      headPitch: 3, headRoll: 8, headYaw: 8, gazeX: 0.55, gazeY: 0.6, browY: 0.12, browTilt: -0.25,
      mouthForm: -0.14, mouthOpen: 0.1, vowels: { a: 0, e: 0, i: 0, u: 0.3, o: 0.45 }, armLiftR: 0.14,
      handWaveR: -0.22, armLiftL: 0.05, bodyRoll: -1.5, tailWag: -0.15, eyeOpenR: 0.9, eyeOpenL: 0.9,
      earDroop: 0.1, breath: 0.58,
    }),
    K(1.0, "thinking_pose", "io", {
      headPitch: 1, headRoll: 10.5, headYaw: 6, gazeX: 0.45, gazeY: 0.5, browY: 0.1, browTilt: -0.32,
      mouthForm: -0.18, mouthOpen: 0.14, vowels: { a: 0, e: 0, i: 0, u: 0.35, o: 0.3 }, armLiftR: 0.16,
      handWaveR: -0.3, armLiftL: 0.05, bodyRoll: -2.2, tailWag: -0.22, eyeOpenR: 0.86, eyeOpenL: 0.86,
      earDroop: 0.14, breath: 0.46,
    }),
    K(1.58, "thinking_pose", "out", {
      headPitch: 6, headRoll: 4, headYaw: 5, gazeX: 0.35, gazeY: 0.78, browY: 0.38, browTilt: -0.16,
      mouthForm: -0.04, mouthOpen: 0.1, vowels: { a: 0.1, e: 0.1, i: 0, u: 0, o: 0.3 }, armLiftR: 0.1,
      handWaveR: -0.12, armLiftL: 0.04, bodyRoll: -0.6, eyeOpenR: 1.04, eyeOpenL: 1.04, earDroop: -0.08,
      tailWag: 0.2, breath: 0.7,
    }),
    K(2.12, "thinking_pose", "io", {
      headPitch: 2, headRoll: 5, headYaw: 3, gazeX: 0.2, gazeY: 0.32, browY: 0.16, browTilt: -0.08,
      mouthForm: 0.02, mouthOpen: 0.04, armLiftR: 0.04, handWaveR: -0.04, armLiftL: 0.02, bodyRoll: -0.3,
      eyeOpenR: 0.98, eyeOpenL: 0.98, earDroop: 0.02, tailWag: 0.06, breath: 0.54,
    }),
    restKey(2.7, "thinking_pose", "io"),
  ],
  events: [{ t: 1.05, type: "earTwitch" }],
};

const sighClip: MotionClipSpec = {
  id: "sigh",
  label: "叹气",
  group: "motion",
  duration: 2.3,
  loop: false,
  keys: [
    restKey(0.0, "sigh"),
    K(0.32, "sigh", "io", {
      breath: 0.92, bodyLift: 6, headPitch: 5, headRoll: 2, eyeOpenR: 0.92, eyeOpenL: 0.92, browY: 0.25,
      armLiftR: 0.08, armLiftL: 0.08, mouthOpen: 0.04, mouthForm: 0.12,
    }),
    K(0.92, "sigh", "out", {
      breath: 0.14, bodyLift: -4, headPitch: -7, headRoll: 5, bodyPitch: -3.6, eyeOpenR: 0.5, eyeOpenL: 0.5,
      eyeSmile: 0.04, browY: -0.16, browTilt: -0.36, blush: 0.08, mouthOpen: 0.28, mouthForm: -0.08,
      vowels: { a: 0.15, e: 0.12, i: 0, u: 0, o: 0.55 }, earDroop: 0.52, armLiftR: 0.2, armLiftL: 0.2,
      handWaveR: 0.16, handWaveL: 0.16, tailWag: -0.16,
    }),
    K(1.5, "sigh", "io", {
      breath: 0.22, bodyLift: -3, headPitch: -6, headRoll: 4, bodyPitch: -3, eyeOpenR: 0.6, eyeOpenL: 0.6,
      browY: -0.12, browTilt: -0.3, mouthOpen: 0.1, mouthForm: -0.04, earDroop: 0.46, tailWag: -0.08,
      armLiftR: 0.14, armLiftL: 0.14, handWaveR: 0.08, handWaveL: 0.08,
    }),
    K(1.98, "sigh", "io", {
      breath: 0.52, bodyLift: 0, headPitch: 0, headRoll: 2, bodyPitch: 0, eyeOpenR: 0.95, eyeOpenL: 0.95,
      browY: 0.02, browTilt: -0.08, mouthOpen: 0.01, mouthForm: 0.2, earDroop: 0.2, tailWag: 0.04,
      armLiftR: 0.04, armLiftL: 0.04, handWaveR: 0, handWaveL: 0,
    }),
    restKey(2.3, "sigh", "io"),
  ],
  events: [{ t: 1.0, type: "earTwitch" }],
};

const surpriseFlinch: MotionClipSpec = {
  id: "surprise_flinch",
  label: "吃惊后仰",
  group: "motion",
  duration: 1.2,
  loop: false,
  keys: [
    restKey(0.0, "surprise_flinch"),
    K(0.1, "surprise_flinch", "in", {
      squash: -0.12, headPitch: 2, bodyPitch: -1, eyeOpenR: 0.68, eyeOpenL: 0.68, browY: 0.1,
      mouthOpen: 0.02, breath: 0.42,
    }),
    K(0.24, "surprise_flinch", "back", {
      bodyLift: 12, squash: 0.42, bodyPitch: 6.5, bodyRoll: -2.2, headPitch: 9, headRoll: -4, headYaw: 2,
      eyeOpenR: 1.15, eyeOpenL: 1.15, eyeSmile: 0, browY: 0.74, browTilt: 0.0, blush: 0.18,
      mouthOpen: 0.5, mouthForm: -0.24, vowels: { a: 0.22, e: 0, i: 0, u: 0, o: 0.8 }, armLiftR: 0.44,
      armLiftL: 0.44, handWaveR: -0.52, handWaveL: -0.52, earDroop: -0.46, tailWag: -0.52, breath: 0.28,
    }),
    K(0.46, "surprise_flinch", "io", {
      bodyLift: 8, squash: 0.2, bodyPitch: 5.4, bodyRoll: 2, headPitch: 7, headRoll: 3, headYaw: 1,
      eyeOpenR: 1.12, eyeOpenL: 1.12, browY: 0.68, browTilt: -0.05, blush: 0.2, mouthOpen: 0.42,
      mouthForm: -0.22, vowels: { a: 0.2, e: 0, i: 0, u: 0, o: 0.72 }, armLiftR: 0.52, armLiftL: 0.52,
      handWaveR: -0.42, handWaveL: -0.42, earDroop: -0.36, tailWag: 0.3, breath: 0.36,
    }),
    K(0.74, "surprise_flinch", "io", {
      bodyLift: 0, squash: -0.14, bodyPitch: 1.5, bodyRoll: 0, headPitch: 0, headRoll: -1, headYaw: 0,
      eyeOpenR: 0.96, eyeOpenL: 0.96, browY: 0.3, browTilt: -0.08, blush: 0.2, mouthOpen: 0.14,
      mouthForm: 0.04, vowels: { a: 0.2, e: 0, i: 0, u: 0, o: 0.2 }, armLiftR: 0.2, armLiftL: 0.2,
      handWaveR: -0.1, handWaveL: -0.1, earDroop: -0.1, tailWag: -0.18, breath: 0.5,
    }),
    K(0.98, "surprise_flinch", "out", {
      squash: 0.05, headPitch: 1.2, eyeOpenR: 1.0, eyeOpenL: 1.0, browY: 0.1, browTilt: -0.02, blush: 0.18,
      eyeSmile: 0.08, mouthOpen: 0.03, mouthForm: 0.16, armLiftR: 0.05, armLiftL: 0.05, earDroop: 0,
      tailWag: 0.08, breath: 0.54,
    }),
    restKey(1.2, "surprise_flinch", "io"),
  ],
  events: [
    { t: 0.24, type: "earTwitch" },
    { t: 0.26, type: "gust", impulseX: 0.3, impulseY: -1.0 },
    { t: 0.76, type: "gust", impulseX: -0.2, impulseY: 0.9 },
  ],
};

const proudPose: MotionClipSpec = {
  id: "proud_pose",
  label: "摊手得意",
  group: "motion",
  duration: 2.0,
  loop: false,
  keys: [
    restKey(0.0, "proud_pose"),
    K(0.2, "proud_pose", "in", {
      bodyPitch: -2, headPitch: -3, armLiftR: 0.1, armLiftL: 0.1, handWaveR: 0.12, handWaveL: 0.12,
      breath: 0.45, browTilt: 0.04,
    }),
    K(0.54, "proud_pose", "back", {
      bodyPitch: 4.6, bodyLift: 7, headPitch: 8, headRoll: -7, headYaw: -5, eyeOpenR: 0.86, eyeOpenL: 0.86,
      eyeSmile: 0.34, browY: 0.44, browTilt: 0.14, blush: 0.22, mouthForm: 0.7, mouthOpen: 0.16,
      vowels: { a: 0.3, e: 0.05, i: 0, u: 0, o: 0.32 }, armLiftR: 0.38, armLiftL: 0.38, handWaveR: -0.42,
      handWaveL: 0.42, earDroop: -0.2, tailWag: 0.9, breath: 0.84,
    }),
    K(0.98, "proud_pose", "io", {
      bodyPitch: 3.2, bodyLift: 0, headPitch: 6, headRoll: -9.5, headYaw: -4, eyeSmile: 0.4, browY: 0.4,
      browTilt: 0.16, blush: 0.24, mouthForm: 0.72, mouthOpen: 0.08, armLiftR: 0.42, armLiftL: 0.42,
      handWaveR: -0.36, handWaveL: 0.36, earDroop: -0.16, tailWag: -0.7, breath: 0.56,
    }),
    K(1.34, "proud_pose", "back", {
      bodyPitch: 3.8, bodyLift: 4, headPitch: 7, headRoll: -5.5, eyeSmile: 0.38, browY: 0.4, browTilt: 0.14,
      blush: 0.24, mouthForm: 0.74, mouthOpen: 0.06, armLiftR: 0.36, armLiftL: 0.36, handWaveR: -0.3,
      handWaveL: 0.3, earDroop: -0.14, tailWag: 0.82, breath: 0.72,
    }),
    K(1.68, "proud_pose", "io", {
      bodyPitch: 0.5, bodyLift: 0, headPitch: 1, headRoll: 0, eyeSmile: 0.24, browY: 0.14, browTilt: 0.04,
      blush: 0.14, mouthForm: 0.42, mouthOpen: 0.02, armLiftR: 0.09, armLiftL: 0.09, handWaveR: -0.04,
      handWaveL: 0.04, earDroop: -0.04, tailWag: 0.2, breath: 0.54,
    }),
    restKey(2.0, "proud_pose", "out"),
  ],
  events: [
    { t: 0.55, type: "earTwitch" },
    { t: 0.56, type: "gust", impulseX: -0.4, impulseY: -0.3 },
    { t: 1.34, type: "earTwitch" },
  ],
};

const stretchClip: MotionClipSpec = {
  id: "stretch",
  label: "伸懒腰",
  group: "motion",
  duration: 2.7,
  loop: false,
  keys: [
    restKey(0.0, "stretch"),
    K(0.46, "stretch", "io", {
      headPitch: -10, bodyPitch: -5, bodyRoll: -3, squash: -0.16, armLiftR: 0.12, armLiftL: 0.12,
      handWaveR: 0.16, handWaveL: 0.16, eyeOpenR: 0.54, eyeOpenL: 0.54, browY: -0.08, browTilt: -0.22,
      mouthForm: -0.08, breath: 0.66, tailWag: 0.14, earDroop: 0.2,
    }),
    K(1.08, "stretch", "back", {
      bodyLift: 16, squash: 0.56, bodyPitch: 7, headPitch: 16, headRoll: 6, headYaw: -3, eyeOpenR: 0.22,
      eyeOpenL: 0.22, eyeSmile: 0.1, browY: 0.42, browTilt: -0.12, blush: 0.32, mouthOpen: 0.62,
      mouthForm: -0.04, vowels: { a: 0.45, e: 0, i: 0, u: 0, o: 0.42 }, armLiftR: 0.78, armLiftL: 0.78,
      handWaveR: 0.85, handWaveL: 0.85, earDroop: 0.16, tailWag: 0.5, breath: 0.95,
    }),
    K(1.52, "stretch", "io", {
      bodyLift: 13, squash: 0.48, bodyPitch: 6.2, headPitch: 14, headRoll: 7, headYaw: -2, eyeOpenR: 0.14,
      eyeOpenL: 0.14, eyeSmile: 0.12, browY: 0.38, browTilt: -0.14, blush: 0.34, mouthOpen: 0.54,
      mouthForm: -0.06, vowels: { a: 0.4, e: 0, i: 0, u: 0, o: 0.45 }, armLiftR: 0.86, armLiftL: 0.86,
      handWaveR: 0.72, handWaveL: 0.72, earDroop: 0.14, tailWag: -0.26, breath: 0.88,
    }),
    K(1.98, "stretch", "in", {
      bodyLift: 0, squash: -0.14, bodyPitch: -1.8, headPitch: -4, headRoll: 4, eyeOpenR: 0.7, eyeOpenL: 0.7,
      eyeSmile: 0.26, browY: 0.1, browTilt: -0.1, blush: 0.36, mouthOpen: 0.12, mouthForm: 0.3,
      vowels: { a: 0.2, e: 0.1, i: 0, u: 0, o: 0.1 }, armLiftR: 0.28, armLiftL: 0.28, handWaveR: 0.22,
      handWaveL: 0.22, earDroop: 0.16, tailWag: 0.3, breath: 0.3,
    }),
    K(2.3, "stretch", "out", {
      squash: 0.05, bodyPitch: 0.4, headPitch: 2, headRoll: 1.5, eyeOpenR: 1.0, eyeOpenL: 1.0,
      eyeSmile: 0.3, browY: 0.06, browTilt: -0.04, blush: 0.28, mouthOpen: 0.02, mouthForm: 0.38,
      armLiftR: 0.06, armLiftL: 0.06, handWaveR: 0.04, handWaveL: 0.04, earDroop: 0.06, tailWag: 0.1,
      breath: 0.68,
    }),
    restKey(2.7, "stretch", "io"),
  ],
  events: [
    { t: 0.5, type: "earTwitch" },
    { t: 1.1, type: "gust", impulseX: 0.25, impulseY: -0.7 },
    { t: 1.98, type: "earTwitch" },
    { t: 1.98, type: "gust", impulseX: -0.35, impulseY: 1.0 },
  ],
};

// ---- 循环：待机呼吸 / 倾听前倾 ----
const idleClip: MotionClipSpec = {
  id: "idle",
  label: "待机呼吸",
  group: "loop",
  duration: 4.4,
  loop: true,
  keys: [
    K(0.0, "idle", "io", { breath: 0.45, tailWag: 0.12, headRoll: 1.5 }),
    K(1.1, "idle", "io", { headRoll: 3, bodyRoll: 1.6, bodyYaw: 1.2, breath: 0.82, tailWag: 0.5, eyeSmile: 0.06 }),
    K(2.2, "idle", "io", { headRoll: -1.2, bodyRoll: -1.2, bodyYaw: -1, headYaw: 1.6, breath: 0.5, tailWag: -0.4 }),
    K(3.3, "idle", "io", { headRoll: 2, bodyRoll: 0.8, headYaw: -1, breath: 0.86, tailWag: 0.45 }),
    K(4.4, "idle", "io", { breath: 0.45, tailWag: 0.12, headRoll: 1.5 }),
  ],
  events: [],
};

const listenLoop: MotionClipSpec = {
  id: "listen_loop",
  label: "倾听前倾",
  group: "loop",
  duration: 4.2,
  loop: true,
  keys: [
    K(0.0, "listen_loop", "io", {
      bodyPitch: 2.4, headPitch: 3, headRoll: 8, headYaw: 5, eyeOpenR: 1.02, eyeOpenL: 1.02,
      eyeSmile: 0.16, browY: 0.22, browTilt: -0.1, blush: 0.12, gazeX: 0.08, gazeY: 0.12,
      mouthForm: 0.3, earDroop: -0.24, tailWag: 0.2, breath: 0.5,
    }),
    K(1.05, "listen_loop", "io", {
      bodyPitch: 2.8, headPitch: 5.5, headRoll: 10.5, headYaw: 5, eyeSmile: 0.22, browY: 0.28, blush: 0.14,
      gazeX: 0.1, gazeY: 0.15, mouthForm: 0.34, earDroop: -0.26, tailWag: 0.5, breath: 0.8,
    }),
    K(2.1, "listen_loop", "io", {
      bodyPitch: 2.2, headPitch: 1.5, headRoll: 6.5, headYaw: 7, eyeSmile: 0.14, browY: 0.18, blush: 0.1,
      gazeX: 0.05, gazeY: 0.08, mouthForm: 0.28, earDroop: -0.22, tailWag: -0.26, breath: 0.46,
    }),
    K(3.15, "listen_loop", "io", {
      bodyPitch: 2.7, headPitch: 4.5, headRoll: 9, headYaw: 4, eyeSmile: 0.2, browY: 0.26, blush: 0.14,
      gazeX: 0.1, gazeY: 0.12, mouthForm: 0.32, earDroop: -0.24, tailWag: 0.42, breath: 0.76,
    }),
    K(4.2, "listen_loop", "io", {
      bodyPitch: 2.4, headPitch: 3, headRoll: 8, headYaw: 5, eyeOpenR: 1.02, eyeOpenL: 1.02,
      eyeSmile: 0.16, browY: 0.22, browTilt: -0.1, blush: 0.12, gazeX: 0.08, gazeY: 0.12,
      mouthForm: 0.3, earDroop: -0.24, tailWag: 0.2, breath: 0.5,
    }),
  ],
  events: [{ t: 1.2, type: "earTwitch" }, { t: 3.1, type: "earTwitch" }],
};

// ============================================================================
// 连招：自我介绍（挥手 → 歪头好奇 → 比心 → 点头 + 说话口型）
// ============================================================================
const introClip: MotionClipSpec = {
  id: "intro",
  label: "自我介绍连招",
  group: "combo",
  duration: 6.6,
  loop: false,
  keys: [
    // ① 0.0–2.0 挥手打招呼："大家"（da-jia）
    restKey(0.0, "① 挥手打招呼"),
    K(0.3, "① 挥手打招呼", "in", { armPoseWaveL: 0.12, armLiftL: 0.08, handWaveL: -0.18, bodyRoll: -1.5, headRoll: -3, breath: 0.6 }),
    K(0.62, "① 挥手打招呼", "back", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: 0.95, headYaw: 6, headPitch: 4, headRoll: 10, bodyYaw: 3, bodyPitch: 1.5,
      bodyRoll: 3.2, eyeOpenR: 0.93, eyeOpenL: 0.93, eyeSmile: 0.42, browY: 0.36, blush: 0.32,
      mouthOpen: 0.52, mouthForm: 0.62, vowels: { a: 0.8, e: 0.2, i: 0, u: 0, o: 0 }, earDroop: -0.14,
      tailWag: 0.85, breath: 0.8,
    }),
    K(0.95, "① 挥手打招呼", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.95, headRoll: 12, bodyRoll: 4, eyeSmile: 0.46, browY: 0.32, blush: 0.34,
      mouthOpen: 0.44, mouthForm: 0.64, vowels: { a: 0.15, e: 0.1, i: 0.72, u: 0, o: 0 }, tailWag: -0.72,
      breath: 0.64,
    }),
    K(1.3, "① 挥手打招呼", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: 0.95, headYaw: 5, headPitch: 5, headRoll: 9, bodyRoll: 2.6, eyeSmile: 0.46,
      browY: 0.3, blush: 0.32, mouthOpen: 0.5, mouthForm: 0.6, vowels: { a: 0.1, e: 0.75, i: 0.15, u: 0, o: 0 },
      tailWag: 0.82, breath: 0.78,
    }),
    K(1.65, "① 挥手打招呼", "io", {
      armPoseWaveL: 1, armLiftL: 0.12, handWaveL: -0.85, headYaw: 3, headPitch: 2, headRoll: 7, bodyRoll: 1.8, eyeSmile: 0.5,
      browY: 0.26, blush: 0.3, mouthOpen: 0.38, mouthForm: 0.6, vowels: { a: 0.45, e: 0.1, i: 0, u: 0, o: 0.25 },
      tailWag: -0.6, breath: 0.6,
    }),
    // ② 2.0–3.3 歪头好奇："是 Neeko 哦"（si-ni-ko）
    K(2.08, "② 歪头好奇", "in", {
      armPoseWaveL: 0.35, armLiftL: 0.05, handWaveL: -0.1, headRoll: 4, headYaw: 1, headPitch: 2, bodyRoll: 1.5, eyeSmile: 0.34,
      browY: 0.22, blush: 0.26, mouthOpen: 0.2, mouthForm: 0.5, vowels: { a: 0, e: 0, i: 0.6, u: 0, o: 0 },
      tailWag: 0.2, breath: 0.55,
    }),
    K(2.55, "② 歪头好奇", "back", {
      armPoseWaveL: 0, armLiftL: 0.03, handWaveL: 0, headRoll: 20, headYaw: -6, headPitch: 5, bodyRoll: 5, bodyYaw: -3,
      eyeOpenR: 1.06, eyeOpenL: 1.06, eyeSmile: 0.2, browY: 0.46, browTilt: -0.2, blush: 0.18, gazeX: 0.32,
      gazeY: 0.22, mouthOpen: 0.3, mouthForm: 0.25, vowels: { a: 0.05, e: 0.15, i: 0.25, u: 0.1, o: 0.35 },
      earDroop: -0.24, tailWag: 0.45, breath: 0.74,
    }),
    K(3.0, "② 歪头好奇", "io", {
      headRoll: 21, headYaw: -5, headPitch: 4, bodyRoll: 5.2, eyeOpenR: 1.03, eyeOpenL: 1.03, browY: 0.4,
      browTilt: -0.18, blush: 0.2, gazeX: 0.24, gazeY: 0.26, mouthOpen: 0.24, mouthForm: 0.3,
      vowels: { a: 0, e: 0.1, i: 0.15, u: 0, o: 0.5 }, earDroop: -0.2, tailWag: -0.35, breath: 0.6,
    }),
    // ③ 3.3–5.3 比心："诶嘿~"
    K(3.56, "③ 比心", "in", {
      headRoll: 6, headYaw: -4, headPitch: -3, bodyRoll: 2, armPoseHeart: 0.14, blush: 0.42,
      eyeOpenR: 0.92, eyeOpenL: 0.92, eyeSmile: 0.3, browY: 0.2, browTilt: -0.3, mouthOpen: 0.12,
      mouthForm: 0.4, earDroop: 0.06, tailWag: 0.2, breath: 0.48,
    }),
    K(3.98, "③ 比心", "back", {
      armPoseHeart: 1, headPitch: 5, headRoll: 10, headYaw: -4, bodyPitch: 3.2, bodyRoll: 3, bodyLift: 6,
      eyeOpenR: 0.9, eyeOpenL: 0.9, eyeSmile: 0.44, browY: 0.28, browTilt: -0.34, blush: 0.9,
      mouthOpen: 0.3, mouthForm: 0.58, vowels: { a: 0.35, e: 0.4, i: 0, u: 0, o: 0 }, gazeX: -0.2,
      gazeY: 0.08, earDroop: -0.12, tailWag: 0.88, breath: 0.82,
    }),
    K(4.42, "③ 比心", "io", {
      armPoseHeart: 1, headPitch: 4, headRoll: 13, headYaw: -3, bodyPitch: 2.6, bodyRoll: 4.4, bodyLift: 0,
      eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.5, browY: 0.26, browTilt: -0.3, blush: 0.97,
      mouthOpen: 0.24, mouthForm: 0.62, vowels: { a: 0.05, e: 0.15, i: 0.55, u: 0, o: 0 }, gazeX: 0.1,
      earDroop: -0.06, tailWag: -0.8, breath: 0.64,
    }),
    K(4.86, "③ 比心", "io", {
      armPoseHeart: 1, headPitch: 6, headRoll: 7, headYaw: -5, bodyPitch: 3.2, bodyRoll: 1.6, bodyLift: 4,
      eyeOpenR: 0.9, eyeOpenL: 0.9, eyeSmile: 0.6, browY: 0.3, browTilt: -0.28, blush: 0.96,
      mouthOpen: 0.3, mouthForm: 0.64, vowels: { a: 0.55, e: 0.25, i: 0.1, u: 0, o: 0 }, gazeX: -0.12,
      tailWag: 0.9, breath: 0.8,
    }),
    K(5.18, "③ 比心", "io", {
      armPoseHeart: 0.55, headPitch: 2, headRoll: 4, headYaw: -2, bodyPitch: 1.2, bodyRoll: 1, eyeSmile: 0.44,
      browY: 0.22, browTilt: -0.18, blush: 0.68, mouthOpen: 0.14, mouthForm: 0.56,
      vowels: { a: 0.1, e: 0.15, i: 0.1, u: 0, o: 0.15 }, tailWag: 0.3, breath: 0.6,
    }),
    // ④ 5.3–6.4 点头："请多关照"
    K(5.48, "④ 点头致意", "in", {
      armPoseHeart: 0.08, headPitch: 4, headRoll: 1, bodyPitch: 1, eyeOpenR: 0.95, eyeOpenL: 0.95,
      eyeSmile: 0.36, browY: 0.18, browTilt: -0.08, blush: 0.42, mouthOpen: 0.24, mouthForm: 0.5,
      vowels: { a: 0.2, e: 0.15, i: 0.25, u: 0, o: 0.3 }, tailWag: 0.1, breath: 0.62,
    }),
    K(5.78, "④ 点头致意", "out", {
      headPitch: -17, headRoll: 2, headYaw: 1, bodyPitch: -3.8, eyeOpenR: 0.86, eyeOpenL: 0.86,
      eyeSmile: 0.42, browY: 0.14, browTilt: -0.1, blush: 0.42, mouthOpen: 0.28, mouthForm: 0.52,
      vowels: { a: 0.15, e: 0.1, i: 0.15, u: 0, o: 0.45 }, tailWag: 0.36, breath: 0.44,
    }),
    K(6.1, "④ 点头致意", "out", {
      headPitch: 4, headRoll: -1, bodyPitch: 1.2, eyeOpenR: 0.96, eyeOpenL: 0.96, eyeSmile: 0.4,
      browY: 0.14, blush: 0.32, mouthOpen: 0.06, mouthForm: 0.46, tailWag: -0.2, breath: 0.64,
    }),
    K(6.34, "④ 点头致意", "io", {
      headPitch: -1, eyeSmile: 0.24, blush: 0.16, mouthOpen: 0.0, mouthForm: 0.32, tailWag: 0.06, breath: 0.53,
    }),
    restKey(6.6, "④ 点头致意", "io"),
  ],
  events: [
    { t: 0.95, type: "earTwitch" },
    { t: 2.55, type: "earTwitch" },
    { t: 3.98, type: "earTwitch" },
    { t: 3.98, type: "gust", impulseX: 0.55, impulseY: 0.1 },
    { t: 4.86, type: "gust", impulseX: -0.45, impulseY: 0.08 },
    { t: 5.78, type: "earTwitch" },
  ],
};

// ============================================================================
// 连招：撒娇比心（害羞扭捏 → 比心 → 点头）
// ============================================================================
const loveClip: MotionClipSpec = {
  id: "love",
  label: "撒娇比心连招",
  group: "combo",
  duration: 5.3,
  loop: false,
  keys: [
    restKey(0.0, "① 害羞扭捏"),
    K(0.42, "① 害羞扭捏", "io", {
      blush: 0.84, headPitch: -6, headRoll: 6, headYaw: -4, bodyRoll: 2, gazeX: -0.5, gazeY: -0.24,
      eyeOpenR: 0.88, eyeOpenL: 0.88, eyeSmile: 0.12, browTilt: -0.5, browY: 0.08, mouthForm: 0.1,
      mouthOpen: 0.05, earDroop: 0.36, tailWag: 0.25, breath: 0.55,
    }),
    K(0.98, "① 害羞扭捏", "io", {
      blush: 0.95, headPitch: -7, headRoll: 2, headYaw: -7, bodyRoll: -3.4, bodyYaw: -2.2, gazeX: 0.42,
      gazeY: -0.3, eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.1, browTilt: -0.55, mouthForm: 0.08,
      mouthOpen: 0.08, vowels: { a: 0, e: 0.25, i: 0.1, u: 0, o: 0 }, armLiftR: 0.08, armLiftL: 0.08,
      earDroop: 0.4, tailWag: -0.3, breath: 0.48,
    }),
    K(1.5, "① 害羞扭捏", "io", {
      blush: 0.95, headPitch: -8, headRoll: 8, headYaw: -2, bodyRoll: 3.4, bodyYaw: 2, gazeX: -0.52,
      gazeY: -0.28, eyeOpenR: 0.85, eyeOpenL: 0.85, eyeSmile: 0.1, browTilt: -0.56, mouthForm: 0.08,
      mouthOpen: 0.06, vowels: { a: 0.1, e: 0.1, i: 0.25, u: 0, o: 0 }, armLiftR: 0.07, armLiftL: 0.1,
      earDroop: 0.42, tailWag: 0.3, breath: 0.62,
    }),
    K(1.84, "① 害羞扭捏", "in", {
      blush: 0.9, headPitch: -4, headRoll: 4, headYaw: -4, bodyRoll: -1.2, gazeX: 0.2, gazeY: -0.18,
      eyeSmile: 0.18, browTilt: -0.42, mouthForm: 0.2, mouthOpen: 0.06, armPoseHeart: 0.08, breath: 0.5,
    }),
    K(2.22, "② 比心", "back", {
      armPoseHeart: 1, headPitch: 5, headRoll: 10, headYaw: -4, bodyPitch: 3.2, bodyRoll: 3, bodyLift: 6,
      eyeOpenR: 0.9, eyeOpenL: 0.9, eyeSmile: 0.46, browY: 0.28, browTilt: -0.32, blush: 0.92,
      mouthOpen: 0.3, mouthForm: 0.6, vowels: { a: 0.35, e: 0.45, i: 0, u: 0, o: 0 }, gazeX: -0.2,
      gazeY: 0.08, earDroop: -0.12, tailWag: 0.9, breath: 0.82,
    }),
    K(2.68, "② 比心", "io", {
      armPoseHeart: 1, headPitch: 4, headRoll: 13, headYaw: -3, bodyPitch: 2.6, bodyRoll: 4.4, bodyLift: 0,
      eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.5, browY: 0.26, browTilt: -0.3, blush: 0.97,
      mouthOpen: 0.22, mouthForm: 0.62, vowels: { a: 0.05, e: 0.15, i: 0.55, u: 0, o: 0 }, gazeX: 0.1,
      earDroop: -0.06, tailWag: -0.8, breath: 0.64,
    }),
    K(3.14, "② 比心", "io", {
      armPoseHeart: 1, headPitch: 6, headRoll: 7, headYaw: -5, bodyPitch: 3.2, bodyRoll: 1.6, bodyLift: 4,
      eyeOpenR: 0.9, eyeOpenL: 0.9, eyeSmile: 0.6, browY: 0.3, browTilt: -0.28, blush: 0.96,
      mouthOpen: 0.28, mouthForm: 0.64, vowels: { a: 0.55, e: 0.25, i: 0.1, u: 0, o: 0 }, gazeX: -0.12,
      tailWag: 0.9, breath: 0.8,
    }),
    K(3.66, "② 比心", "io", {
      armPoseHeart: 0.5, headPitch: 2, headRoll: 4, headYaw: -2, bodyPitch: 1.2, bodyRoll: 1, eyeSmile: 0.44,
      browY: 0.22, browTilt: -0.2, blush: 0.66, mouthOpen: 0.12, mouthForm: 0.56,
      vowels: { a: 0.1, e: 0.15, i: 0.1, u: 0, o: 0.1 }, tailWag: 0.3, breath: 0.6,
    }),
    K(3.94, "③ 点头", "in", {
      armPoseHeart: 0.08, headPitch: 4, headRoll: 1, bodyPitch: 1, eyeOpenR: 0.95, eyeOpenL: 0.95,
      eyeSmile: 0.38, browY: 0.18, browTilt: -0.1, blush: 0.44, mouthOpen: 0.12, mouthForm: 0.52,
      vowels: { a: 0, e: 0.15, i: 0.2, u: 0, o: 0.25 }, tailWag: 0.1, breath: 0.62,
    }),
    K(4.28, "③ 点头", "out", {
      headPitch: -17, headRoll: 2, bodyPitch: -3.8, eyeOpenR: 0.86, eyeOpenL: 0.86, eyeSmile: 0.44,
      browY: 0.14, browTilt: -0.1, blush: 0.42, mouthOpen: 0.12, mouthForm: 0.54,
      vowels: { a: 0.1, e: 0.1, i: 0.1, u: 0, o: 0.3 }, tailWag: 0.36, breath: 0.44,
    }),
    K(4.66, "③ 点头", "out", {
      headPitch: 4, headRoll: -1, bodyPitch: 1.2, eyeOpenR: 0.96, eyeOpenL: 0.96, eyeSmile: 0.4,
      browY: 0.14, blush: 0.34, mouthOpen: 0.04, mouthForm: 0.46, tailWag: -0.2, breath: 0.64,
    }),
    K(5.0, "③ 点头", "io", {
      headPitch: -1, eyeSmile: 0.24, blush: 0.18, mouthOpen: 0, mouthForm: 0.32, tailWag: 0.06, breath: 0.53,
    }),
    restKey(5.3, "③ 点头", "io"),
  ],
  events: [
    { t: 0.98, type: "earTwitch" },
    { t: 2.22, type: "earTwitch" },
    { t: 2.22, type: "gust", impulseX: 0.55, impulseY: 0.1 },
    { t: 3.14, type: "gust", impulseX: -0.45, impulseY: 0.08 },
    { t: 4.28, type: "earTwitch" },
  ],
};

export const MOTION_CLIPS: MotionClipSpec[] = [
  idleClip,
  waveHello,
  waveBye,
  nodYes,
  tiltCurious,
  bowThanks,
  heartHands,
  jumpCheer,
  shyFidget,
  thinkingPose,
  sighClip,
  surpriseFlinch,
  listenLoop,
  proudPose,
  stretchClip,
  introClip,
  loveClip,
];

export const MOTION_BY_ID: Record<string, MotionClipSpec> = Object.fromEntries(
  MOTION_CLIPS.map((c) => [c.id, c]),
);

export function getMotionClip(id: string | null | undefined): MotionClipSpec | null {
  if (!id) return null;
  return MOTION_BY_ID[id] ?? null;
}

// ============================================================================
// 采样
// ============================================================================

function clamp01(u: number): number {
  return u < 0 ? 0 : u > 1 ? 1 : u;
}

export function applyMotionEase(u: number, ease: MotionEase): number {
  const c = clamp01(u);
  switch (ease) {
    case "linear":
      return c;
    case "in":
      return c * c * c;
    case "out":
      return 1 - Math.pow(1 - c, 3);
    case "back": {
      const c1 = 1.35;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
    }
    case "elastic": {
      if (c <= 0) return 0;
      if (c >= 1) return 1;
      const c4 = (2 * Math.PI) / 3;
      return Math.pow(2, -10 * c) * Math.sin((c * 10 - 0.75) * c4) + 1;
    }
    case "io":
    default:
      return c * c * (3 - 2 * c);
  }
}

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function lerpPose(a: MotionPose, b: MotionPose, u: number): MotionPose {
  return {
    headYaw: lerp(a.headYaw, b.headYaw, u),
    headPitch: lerp(a.headPitch, b.headPitch, u),
    headRoll: lerp(a.headRoll, b.headRoll, u),
    bodyYaw: lerp(a.bodyYaw, b.bodyYaw, u),
    bodyPitch: lerp(a.bodyPitch, b.bodyPitch, u),
    bodyRoll: lerp(a.bodyRoll, b.bodyRoll, u),
    bodyLift: lerp(a.bodyLift, b.bodyLift, u),
    squash: lerp(a.squash, b.squash, u),
    armLiftR: lerp(a.armLiftR, b.armLiftR, u),
    armLiftL: lerp(a.armLiftL, b.armLiftL, u),
    handWaveR: lerp(a.handWaveR, b.handWaveR, u),
    handWaveL: lerp(a.handWaveL, b.handWaveL, u),
    armPoseHeart: lerp(a.armPoseHeart, b.armPoseHeart, u),
    armPoseWaveL: lerp(a.armPoseWaveL, b.armPoseWaveL, u),
    armPosePeaceL: lerp(a.armPosePeaceL, b.armPosePeaceL, u),
    armPoseKissR: lerp(a.armPoseKissR, b.armPoseKissR, u),
    eyeOpenR: lerp(a.eyeOpenR, b.eyeOpenR, u),
    eyeOpenL: lerp(a.eyeOpenL, b.eyeOpenL, u),
    eyeSmile: lerp(a.eyeSmile, b.eyeSmile, u),
    browY: lerp(a.browY, b.browY, u),
    browTilt: lerp(a.browTilt, b.browTilt, u),
    blush: lerp(a.blush, b.blush, u),
    gazeX: lerp(a.gazeX, b.gazeX, u),
    gazeY: lerp(a.gazeY, b.gazeY, u),
    earDroop: lerp(a.earDroop, b.earDroop, u),
    mouthOpen: lerp(a.mouthOpen, b.mouthOpen, u),
    mouthForm: lerp(a.mouthForm, b.mouthForm, u),
    vowels: {
      a: lerp(a.vowels.a, b.vowels.a, u),
      e: lerp(a.vowels.e, b.vowels.e, u),
      i: lerp(a.vowels.i, b.vowels.i, u),
      u: lerp(a.vowels.u, b.vowels.u, u),
      o: lerp(a.vowels.o, b.vowels.o, u),
    },
    tailWag: lerp(a.tailWag, b.tailWag, u),
    breath: lerp(a.breath, b.breath, u),
    expression: u < 0.5 ? a.expression : b.expression,
  };
}

export function sampleMotionAt(clipId: string, timeSec: number): MotionSample | null {
  const clip = MOTION_BY_ID[clipId];
  if (!clip) return null;
  const dur = clip.duration;
  const t = clip.loop ? ((timeSec % dur) + dur) % dur : Math.max(0, Math.min(dur, timeSec));
  const keys = clip.keys;
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return null;
  if (t <= first.t) {
    return { id: clip.id, label: clip.label, timeSec: t, durationSec: dur, phase: first.phase, pose: first.pose };
  }
  if (t >= last.t) {
    return { id: clip.id, label: clip.label, timeSec: t, durationSec: dur, phase: last.phase, pose: last.pose };
  }
  let idx = 0;
  for (let i = 0; i < keys.length - 1; i++) {
    if (t >= keys[i]!.t && t <= keys[i + 1]!.t) {
      idx = i;
      break;
    }
  }
  const a = keys[idx]!;
  const b = keys[idx + 1]!;
  const rawU = (t - a.t) / Math.max(1e-5, b.t - a.t);
  const u = applyMotionEase(rawU, b.ease);
  return {
    id: clip.id,
    label: clip.label,
    timeSec: t,
    durationSec: dur,
    phase: rawU < 0.82 ? a.phase : b.phase,
    pose: lerpPose(a.pose, b.pose, u),
  };
}

export function motionSampleToSignal(
  sample: MotionSample,
  turnId = 0,
  impulseX = 0,
  impulseY = 0,
): LiveSignalFrame {
  const p = sample.pose;
  return {
    pointerX: 0,
    pointerY: 0,
    pointerActive: false,
    speaking: p.mouthOpen > 0.04 && (p.vowels.a + p.vowels.e + p.vowels.i + p.vowels.u + p.vowels.o) > 0.02,
    mouthOpenY: p.mouthOpen,
    mouthForm: p.mouthForm,
    vowels: p.vowels,
    expression: p.expression,
    comboExpression: null,
    turnId,
    overrides: {
      angleX: p.headYaw,
      angleY: p.headPitch,
      angleZ: p.headRoll,
      bodyX: p.bodyYaw,
      bodyY: p.bodyPitch,
      bodyZ: p.bodyRoll,
      bodyLift: p.bodyLift,
      squash: p.squash,
      armLiftR: p.armLiftR,
      armLiftL: p.armLiftL,
      handWaveR: p.handWaveR,
      handWaveL: p.handWaveL,
      armPoseHeart: p.armPoseHeart,
      armPoseWaveL: p.armPoseWaveL,
      armPosePeaceL: p.armPosePeaceL,
      armPoseKissR: p.armPoseKissR,
      eyeBallX: p.gazeX,
      eyeBallY: p.gazeY,
      eyeOpenR: p.eyeOpenR,
      eyeOpenL: p.eyeOpenL,
      eyeSmile: p.eyeSmile,
      browY: p.browY,
      browTilt: p.browTilt,
      blush: p.blush,
      earDroop: p.earDroop,
      mouthOpenY: p.mouthOpen,
      mouthForm: p.mouthForm,
      tailWag: p.tailWag,
      breath: p.breath,
    },
    impulseX,
    impulseY,
  };
}

export function collectMotionEvents(clipId: string, prevTimeSec: number, nextTimeSec: number): MotionEvent[] {
  const clip = MOTION_BY_ID[clipId];
  if (!clip) return [];
  const out: MotionEvent[] = [];
  for (const ev of clip.events) {
    if (ev.t > prevTimeSec && ev.t <= nextTimeSec) out.push(ev);
  }
  return out;
}