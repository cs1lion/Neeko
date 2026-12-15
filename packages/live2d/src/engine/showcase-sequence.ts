import type { ExpressionId, LiveSignalFrame, VowelWeights } from "./types.js";

/**
 * 3D-Portable Expressive Character Showcase Specification (Pure Headless, Zero DOM, Zero RNG).
 *
 * A cohesive, story-driven 20.0-second anime performance designed for side-by-side
 * 2D Live2D <-> 3D (VRM / Three.js / Unity / Blender) synchronized playback:
 *   01 (0.0–3.8s)   挥手打招呼   — Cheerful arm-lift wave, warm "Hi~" lip-sync, friendly tilt & tail wag
 *   02 (3.8–7.4s)   俏皮比耶互动 — Jaunty peace-sign pose, lively left/right look-around (±28°) & torso bounce
 *   03 (7.4–10.6s)  贴近俏皮 Wink — Cheeky head tilt (+22°), blush, crisp one-eye wink & locked gaze
 *   04 (10.6–14.8s) 甜美飞吻     — Hand-to-lips pursed "u/o" kiss -> outward blow-kiss sweep -> happy smile
 *   05 (14.8–17.8s) 元气律动展示 — Energetic torso sway (±10°) + look up/down (+26°/-22°) + inertia/hair/skirt
 *   06 (17.8–20.0s) 开心谢幕致意 — Gracious happy closed-eye bow, ear twitch & smooth return to neutral 0°
 *
 * Every keyframe carries explicit physical units (degrees, normalized 0..1 visemes, semantic hand poses)
 * so a 3D humanoid rig can reproduce the exact same beats and timing in lockstep.
 */

export type ShowcaseEase = "smoothstep" | "linear";
export type HandPoseTag = "relaxed" | "wave" | "peace" | "kiss";

export interface ShowcaseKeyframe {
  /** Timestamp in seconds from clip start */
  t: number;
  /** Human-readable performance beat label */
  phase: string;
  /** Easing curve from previous keyframe to this keyframe */
  ease?: ShowcaseEase;
  // --- Head (degrees, -30..+30) ---
  headYawDeg: number;
  headPitchDeg: number;
  headRollDeg: number;
  // --- Torso / Spine (degrees, -10..+10) ---
  bodyYawDeg: number;
  bodyPitchDeg: number;
  bodyRollDeg: number;
  // --- Arms & Hands (2D articulated + 3D humanoid/finger semantic tags) ---
  armLiftR: number; // 0..1
  armLiftL: number; // 0..1
  handWaveR: number; // -1..+1
  handWaveL: number; // -1..+1
  handPoseR: HandPoseTag;
  handPoseL: HandPoseTag;
  // --- Eyes & Brows ---
  eyeGazeX: number; // -1..+1
  eyeGazeY: number; // -1..+1
  eyeOpenL: number; // 0..1
  eyeOpenR: number; // 0..1
  browY: number; // -1..+1
  // --- Mouth / Standard AEIOU Visemes ---
  mouthOpen: number; // 0..1
  mouthForm: number; // -1..+1
  vowels: VowelWeights;
  // --- Expression & Secondary Appendages ---
  expression: ExpressionId;
  tailWag: number; // -1..+1
  breath: number; // 0..1
}

export interface ShowcaseEvent {
  t: number;
  type: "earTwitch" | "gust";
  impulseX?: number;
  impulseY?: number;
}

export interface ShowcaseClipSpec {
  schemaVersion: "neeko.showcase.v2";
  title: string;
  durationSec: number;
  fpsHint: number;
  coordinateConvention: Record<string, string>;
  keyframes: ShowcaseKeyframe[];
  events: ShowcaseEvent[];
}

export interface ShowcaseSample {
  timeSec: number;
  durationSec: number;
  phase: string;
  frame: ShowcaseKeyframe;
}

const ZERO_VOWELS: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };

function kf(
  t: number,
  phase: string,
  partial: Partial<Omit<ShowcaseKeyframe, "t" | "phase">> = {},
): ShowcaseKeyframe {
  return {
    t,
    phase,
    ease: partial.ease ?? "smoothstep",
    headYawDeg: partial.headYawDeg ?? 0,
    headPitchDeg: partial.headPitchDeg ?? 0,
    headRollDeg: partial.headRollDeg ?? 0,
    bodyYawDeg: partial.bodyYawDeg ?? 0,
    bodyPitchDeg: partial.bodyPitchDeg ?? 0,
    bodyRollDeg: partial.bodyRollDeg ?? 0,
    armLiftR: partial.armLiftR ?? 0,
    armLiftL: partial.armLiftL ?? 0,
    handWaveR: partial.handWaveR ?? 0,
    handWaveL: partial.handWaveL ?? 0,
    handPoseR: partial.handPoseR ?? "relaxed",
    handPoseL: partial.handPoseL ?? "relaxed",
    eyeGazeX: partial.eyeGazeX ?? 0,
    eyeGazeY: partial.eyeGazeY ?? 0,
    eyeOpenL: partial.eyeOpenL ?? 1,
    eyeOpenR: partial.eyeOpenR ?? 1,
    browY: partial.browY ?? 0,
    mouthOpen: partial.mouthOpen ?? 0,
    mouthForm: partial.mouthForm ?? 0.28,
    vowels: partial.vowels ?? ZERO_VOWELS,
    expression: partial.expression ?? "neutral",
    tailWag: partial.tailWag ?? 0,
    breath: partial.breath ?? 0.5,
  };
}

export const SHOWCASE_CLIP_V1: ShowcaseClipSpec = {
  schemaVersion: "neeko.showcase.v2",
  title: "Neeko 互动演出套装（挥手问候 · 比耶 · Wink · 飞吻 · 谢幕）",
  durationSec: 20.0,
  fpsHint: 60,
  coordinateConvention: {
    headYawDeg: "+right / -left, range [-30, +30] deg (maps to VRM humanoid.head.y)",
    headPitchDeg: "+up / -down, range [-30, +30] deg (maps to VRM humanoid.head.x)",
    headRollDeg: "+right-tilt / -left-tilt, range [-30, +30] deg (maps to VRM humanoid.head.z)",
    bodyYawDeg: "+right / -left, range [-10, +10] deg (maps to VRM spine/chest.y)",
    bodyPitchDeg: "+up / -down, range [-10, +10] deg (maps to VRM spine/chest.x)",
    bodyRollDeg: "+right-tilt / -left-tilt, range [-10, +10] deg (maps to VRM spine/chest.z)",
    armLift: "0=rest, 1=raised greeting/pose (maps to 3D upperArm + lowerArm raise)",
    handWave: "-1..+1 wrist/forearm wave oscillation (maps to 3D forearm/hand wave)",
    handPose: "semantic 3D finger pose tag: relaxed | wave | peace | kiss",
    eyeGaze: "normalized [-1, +1] (maps to VRM lookAt yaw/pitch)",
    eyeOpen: "0=closed, 1=open (maps to VRM 1 - blinkLeft/blinkRight; R=0 & L=1 for Wink)",
    vowels: "standard AEIOU weights [0, 1] (maps to VRM aa/ee/ih/ou/oh)",
    tailWag: "normalized [-1, +1] (maps to 3D tail bone chain yaw)",
  },
  keyframes: [
    // =========================================================================
    // 01 · 挥手打招呼 (0.0 – 3.8s): 抬手热情挥手 + "Hi~!" 问候口型 + 轻歪头 + 摇尾
    // =========================================================================
    kf(0.0, "01 · 挥手打招呼", { breath: 0.45, tailWag: 0.1 }),
    kf(0.55, "01 · 挥手打招呼", {
      headYawDeg: 8,
      headPitchDeg: 6,
      headRollDeg: 10,
      bodyYawDeg: 3,
      bodyPitchDeg: 2,
      bodyRollDeg: 4,
      armLiftL: 0.9,
      handWaveL: 0.95,
      handPoseL: "wave",
      browY: 0.35,
      mouthOpen: 0.72,
      mouthForm: 0.55,
      vowels: { a: 0.85, e: 0.15, i: 0, u: 0, o: 0 },
      expression: "neutral",
      tailWag: 0.9,
      breath: 0.78,
    }),
    kf(1.1, "01 · 挥手打招呼", {
      headYawDeg: 10,
      headPitchDeg: 3,
      headRollDeg: 12,
      bodyYawDeg: 4,
      bodyRollDeg: 5,
      armLiftL: 0.95,
      handWaveL: -0.95,
      handPoseL: "wave",
      browY: 0.3,
      mouthOpen: 0.55,
      mouthForm: 0.75,
      vowels: { a: 0, e: 0.2, i: 0.9, u: 0, o: 0 },
      expression: "happy",
      tailWag: -0.85,
      breath: 0.62,
    }),
    kf(1.65, "01 · 挥手打招呼", {
      headYawDeg: 6,
      headPitchDeg: 5,
      headRollDeg: 8,
      bodyYawDeg: 2.5,
      bodyRollDeg: 3,
      armLiftL: 0.92,
      handWaveL: 0.95,
      handPoseL: "wave",
      browY: 0.25,
      mouthOpen: 0.62,
      mouthForm: 0.55,
      vowels: { a: 0.1, e: 0.85, i: 0.1, u: 0, o: 0 },
      expression: "happy",
      tailWag: 0.95,
      breath: 0.76,
    }),
    kf(2.2, "01 · 挥手打招呼", {
      headYawDeg: 4,
      headPitchDeg: -8,
      headRollDeg: 6,
      bodyYawDeg: 2,
      bodyPitchDeg: -2.5,
      bodyRollDeg: 2,
      armLiftL: 0.88,
      handWaveL: -0.9,
      handPoseL: "wave",
      mouthOpen: 0.45,
      mouthForm: 0.45,
      vowels: { a: 0, e: 0, i: 0, u: 0.1, o: 0.8 },
      expression: "neutral",
      tailWag: -0.7,
      breath: 0.52,
    }),
    kf(2.85, "01 · 挥手打招呼", {
      headYawDeg: 0,
      headPitchDeg: 2,
      headRollDeg: 2,
      armLiftL: 0.7,
      handWaveL: 0.45,
      handPoseL: "wave",
      eyeOpenL: 0.03,
      eyeOpenR: 0.03,
      tailWag: 0.55,
      breath: 0.6,
    }),
    kf(3.45, "01 · 挥手打招呼", {
      headYawDeg: 0,
      headPitchDeg: 0,
      headRollDeg: 0,
      armLiftL: 0.25,
      handPoseL: "relaxed",
      tailWag: 0.15,
      breath: 0.5,
    }),

    // =========================================================================
    // 02 · 俏皮比耶互动 (3.8 – 7.4s): 亮出比耶姿态 + 左右元气环顾 (±28°) + 躯干律动
    // =========================================================================
    kf(4.15, "02 · 俏皮比耶", {
      headYawDeg: -24,
      headPitchDeg: 8,
      headRollDeg: 14,
      bodyYawDeg: -8,
      bodyPitchDeg: 3,
      bodyRollDeg: 7,
      armLiftL: 0.95,
      handWaveL: 0.35,
      handPoseL: "peace",
      eyeGazeX: 0.72,
      eyeGazeY: 0.15,
      browY: 0.45,
      mouthOpen: 0.48,
      mouthForm: 0.75,
      vowels: { a: 0, e: 0.35, i: 0.85, u: 0, o: 0 },
      expression: "surprised",
      tailWag: 1.0,
      breath: 0.82,
    }),
    kf(5.05, "02 · 俏皮比耶", {
      headYawDeg: -28,
      headPitchDeg: 6,
      headRollDeg: 16,
      bodyYawDeg: -9,
      bodyPitchDeg: 2,
      bodyRollDeg: 8,
      armLiftL: 0.95,
      handWaveL: -0.25,
      handPoseL: "peace",
      eyeGazeX: 0.85,
      eyeGazeY: 0.12,
      browY: 0.4,
      mouthOpen: 0.22,
      mouthForm: 0.7,
      vowels: { a: 0, e: 0.2, i: 0.6, u: 0, o: 0 },
      expression: "happy",
      tailWag: -0.8,
      breath: 0.65,
    }),
    kf(6.15, "02 · 俏皮比耶", {
      headYawDeg: 28,
      headPitchDeg: 6,
      headRollDeg: -14,
      bodyYawDeg: 9,
      bodyPitchDeg: 3,
      bodyRollDeg: -8,
      armLiftL: 0.95,
      handWaveL: 0.4,
      handPoseL: "peace",
      eyeGazeX: -0.85,
      eyeGazeY: 0.12,
      browY: 0.45,
      mouthOpen: 0.55,
      mouthForm: 0.6,
      vowels: { a: 0.75, e: 0.25, i: 0, u: 0, o: 0 },
      expression: "surprised",
      tailWag: 0.95,
      breath: 0.8,
    }),
    kf(7.05, "02 · 俏皮比耶", {
      headYawDeg: 22,
      headPitchDeg: 4,
      headRollDeg: -10,
      bodyYawDeg: 7,
      bodyRollDeg: -6,
      armLiftL: 0.85,
      handPoseL: "peace",
      eyeGazeX: -0.65,
      eyeGazeY: 0.1,
      browY: 0.3,
      expression: "neutral",
      tailWag: -0.5,
      breath: 0.55,
    }),

    // =========================================================================
    // 03 · 贴近俏皮 Wink (7.4 – 10.6s): 歪头贴近 + 单眼弯月笑眼 Wink + 甜美微红脸颊
    // =========================================================================
    kf(8.15, "03 · 俏皮 Wink", {
      headYawDeg: -10,
      headPitchDeg: 8,
      headRollDeg: 22,
      bodyYawDeg: -4,
      bodyPitchDeg: 3,
      bodyRollDeg: 7,
      armLiftR: 0.18,
      armLiftL: 0.72,
      handWaveL: -0.2,
      handPoseL: "peace",
      eyeGazeX: 0.35,
      eyeGazeY: 0.15,
      eyeOpenR: 0.0,
      eyeOpenL: 1.0,
      browY: 0.18,
      mouthOpen: 0.22,
      mouthForm: 0.85,
      vowels: { a: 0, e: 0.35, i: 0.7, u: 0, o: 0 },
      expression: "shy",
      tailWag: 0.9,
      breath: 0.74,
    }),
    kf(9.35, "03 · 俏皮 Wink", {
      headYawDeg: -8,
      headPitchDeg: 10,
      headRollDeg: 23,
      bodyYawDeg: -3.5,
      bodyPitchDeg: 3.5,
      bodyRollDeg: 7.5,
      armLiftL: 0.75,
      handWaveL: 0.25,
      handPoseL: "peace",
      eyeGazeX: 0.32,
      eyeGazeY: 0.18,
      eyeOpenR: 0.0,
      eyeOpenL: 1.0,
      browY: 0.22,
      mouthOpen: 0.15,
      mouthForm: 0.88,
      vowels: { a: 0, e: 0.2, i: 0.5, u: 0, o: 0 },
      expression: "shy",
      tailWag: -0.85,
      breath: 0.62,
    }),
    kf(10.25, "03 · 俏皮 Wink", {
      headYawDeg: 0,
      headPitchDeg: 4,
      headRollDeg: 4,
      bodyYawDeg: 0,
      bodyRollDeg: 1,
      armLiftL: 0.25,
      handPoseL: "relaxed",
      eyeOpenR: 1.0,
      eyeOpenL: 1.0,
      expression: "shy",
      tailWag: 0.35,
      breath: 0.55,
    }),

    // =========================================================================
    // 04 · 甜美飞吻 (10.6 – 14.8s): 抬手聚吻（嘟嘴 u/o）→ 轻送飞吻（挥出 + 抬头 + 开心闭眼）
    // =========================================================================
    kf(11.35, "04 · 甜美飞吻 · 聚吻", {
      headYawDeg: 8,
      headPitchDeg: 10,
      headRollDeg: -14,
      bodyYawDeg: 3.5,
      bodyPitchDeg: 3,
      bodyRollDeg: -5,
      armLiftR: 0.98,
      handWaveR: -0.55,
      handPoseR: "kiss",
      eyeGazeX: -0.25,
      eyeGazeY: 0.15,
      eyeOpenL: 0.62,
      eyeOpenR: 0.62,
      browY: 0.2,
      mouthOpen: 0.46,
      mouthForm: -0.8,
      vowels: { a: 0, e: 0, i: 0, u: 0.92, o: 0.35 },
      expression: "shy",
      tailWag: 0.75,
      breath: 0.78,
    }),
    kf(12.2, "04 · 甜美飞吻 · 聚吻", {
      headYawDeg: 10,
      headPitchDeg: 12,
      headRollDeg: -16,
      bodyYawDeg: 4,
      bodyPitchDeg: 4,
      bodyRollDeg: -5.5,
      armLiftR: 1.0,
      handWaveR: -0.6,
      handPoseR: "kiss",
      eyeGazeX: -0.28,
      eyeGazeY: 0.18,
      eyeOpenL: 0.55,
      eyeOpenR: 0.55,
      browY: 0.25,
      mouthOpen: 0.52,
      mouthForm: -0.82,
      vowels: { a: 0, e: 0, i: 0, u: 0.85, o: 0.65 },
      expression: "shy",
      tailWag: -0.65,
      breath: 0.85,
    }),
    kf(13.0, "04 · 甜美飞吻 · 送出", {
      headYawDeg: 18,
      headPitchDeg: 24,
      headRollDeg: -8,
      bodyYawDeg: 6.5,
      bodyPitchDeg: 6.5,
      bodyRollDeg: -4,
      armLiftR: 0.88,
      handWaveR: 1.0,
      handPoseR: "kiss",
      eyeGazeX: -0.35,
      eyeGazeY: 0.45,
      browY: 0.55,
      mouthOpen: 0.65,
      mouthForm: 0.45,
      vowels: { a: 0.8, e: 0.1, i: 0, u: 0, o: 0.25 },
      expression: "happy",
      tailWag: 1.0,
      breath: 0.42,
    }),
    kf(14.1, "04 · 甜美飞吻 · 微笑", {
      headYawDeg: 8,
      headPitchDeg: 6,
      headRollDeg: -4,
      bodyYawDeg: 3,
      bodyPitchDeg: 2,
      bodyRollDeg: -2,
      armLiftR: 0.42,
      handWaveR: 0.35,
      handPoseR: "relaxed",
      expression: "happy",
      tailWag: -0.95,
      breath: 0.65,
    }),

    // =========================================================================
    // 05 · 元气律动展示 (14.8 – 17.8s): 躯干大摆动惯性回弹 + 抬头/低头自然视线范围
    // =========================================================================
    kf(15.35, "05 · 元气律动展示", {
      headYawDeg: -14,
      headPitchDeg: 26,
      headRollDeg: 14,
      bodyYawDeg: -10,
      bodyPitchDeg: 6.5,
      bodyRollDeg: 9.5,
      armLiftR: 0.42,
      armLiftL: 0.42,
      handWaveR: 0.45,
      handWaveL: -0.45,
      eyeGazeX: 0.4,
      eyeGazeY: 0.85,
      browY: 0.6,
      expression: "neutral",
      tailWag: 1.0,
      breath: 0.88,
    }),
    kf(16.35, "05 · 元气律动展示", {
      headYawDeg: 14,
      headPitchDeg: -22,
      headRollDeg: -14,
      bodyYawDeg: 10,
      bodyPitchDeg: -6.5,
      bodyRollDeg: -9.5,
      armLiftR: 0.35,
      armLiftL: 0.48,
      handWaveR: -0.45,
      handWaveL: 0.5,
      eyeGazeX: -0.4,
      eyeGazeY: -0.78,
      browY: -0.25,
      expression: "neutral",
      tailWag: -1.0,
      breath: 0.24,
    }),
    kf(17.35, "05 · 元气律动展示", {
      headYawDeg: 0,
      headPitchDeg: 2,
      headRollDeg: 2,
      bodyYawDeg: 0,
      bodyPitchDeg: 1,
      bodyRollDeg: 1,
      armLiftR: 0.15,
      armLiftL: 0.15,
      tailWag: 0.65,
      breath: 0.58,
    }),

    // =========================================================================
    // 06 · 开心谢幕致意 (17.8 – 20.0s): 温柔颔首致谢 + 开心闭眼笑 + 平滑归位
    // =========================================================================
    kf(18.55, "06 · 开心谢幕致意", {
      headYawDeg: 0,
      headPitchDeg: -14,
      headRollDeg: 8,
      bodyYawDeg: 0,
      bodyPitchDeg: -5,
      bodyRollDeg: 3.5,
      armLiftR: 0.28,
      armLiftL: 0.28,
      expression: "happy",
      tailWag: -0.85,
      breath: 0.72,
    }),
    kf(19.3, "06 · 开心谢幕致意", {
      headYawDeg: 0,
      headPitchDeg: 2,
      headRollDeg: 3,
      bodyPitchDeg: 1,
      bodyRollDeg: 1,
      expression: "happy",
      tailWag: 0.55,
      breath: 0.56,
    }),
    kf(20.0, "06 · 演出完成归位", {
      expression: "neutral",
      tailWag: 0,
      breath: 0.5,
    }),
  ],
  events: [
    { t: 1.2, type: "earTwitch" },
    { t: 13.0, type: "gust", impulseX: 1.15, impulseY: -0.35 },
    { t: 15.8, type: "gust", impulseX: -1.1, impulseY: -0.25 },
    { t: 18.6, type: "earTwitch" },
  ],
};

function lerp(a: number, b: number, u: number): number {
  return a + (b - a) * u;
}

function applyEase(u: number, ease: ShowcaseEase | undefined): number {
  const c = u < 0 ? 0 : u > 1 ? 1 : u;
  if (ease === "linear") return c;
  return c * c * (3 - 2 * c);
}

/**
 * Pure deterministic time-indexed sampler for the expressive showcase choreography.
 * Identical `timeSec` ALWAYS produces the exact same pose for lockstep 2D/3D demos.
 */
export function sampleShowcaseAt(
  timeSec: number,
  loop = false,
  clip: ShowcaseClipSpec = SHOWCASE_CLIP_V1,
): ShowcaseSample {
  const dur = clip.durationSec;
  const kfs = clip.keyframes;
  const t = loop
    ? ((timeSec % dur) + dur) % dur
    : Math.max(0, Math.min(dur, timeSec));

  const first = kfs[0]!;
  if (t <= first.t) {
    return { timeSec: t, durationSec: dur, phase: first.phase, frame: first };
  }
  const last = kfs[kfs.length - 1]!;
  if (t >= last.t) {
    return { timeSec: t, durationSec: dur, phase: last.phase, frame: last };
  }

  let idx = 0;
  for (let i = 0; i < kfs.length - 1; i++) {
    const curr = kfs[i]!;
    const next = kfs[i + 1]!;
    if (t >= curr.t && t <= next.t) {
      idx = i;
      break;
    }
  }

  const a = kfs[idx]!;
  const b = kfs[idx + 1]!;
  const span = Math.max(1e-5, b.t - a.t);
  const rawU = (t - a.t) / span;
  const u = applyEase(rawU, b.ease);

  const frame: ShowcaseKeyframe = {
    t,
    phase: rawU < 0.85 ? a.phase : b.phase,
    ease: b.ease,
    headYawDeg: lerp(a.headYawDeg, b.headYawDeg, u),
    headPitchDeg: lerp(a.headPitchDeg, b.headPitchDeg, u),
    headRollDeg: lerp(a.headRollDeg, b.headRollDeg, u),
    bodyYawDeg: lerp(a.bodyYawDeg, b.bodyYawDeg, u),
    bodyPitchDeg: lerp(a.bodyPitchDeg, b.bodyPitchDeg, u),
    bodyRollDeg: lerp(a.bodyRollDeg, b.bodyRollDeg, u),
    armLiftR: lerp(a.armLiftR, b.armLiftR, u),
    armLiftL: lerp(a.armLiftL, b.armLiftL, u),
    handWaveR: lerp(a.handWaveR, b.handWaveR, u),
    handWaveL: lerp(a.handWaveL, b.handWaveL, u),
    handPoseR: rawU < 0.5 ? a.handPoseR : b.handPoseR,
    handPoseL: rawU < 0.5 ? a.handPoseL : b.handPoseL,
    eyeGazeX: lerp(a.eyeGazeX, b.eyeGazeX, u),
    eyeGazeY: lerp(a.eyeGazeY, b.eyeGazeY, u),
    eyeOpenL: lerp(a.eyeOpenL, b.eyeOpenL, u),
    eyeOpenR: lerp(a.eyeOpenR, b.eyeOpenR, u),
    browY: lerp(a.browY, b.browY, u),
    mouthOpen: lerp(a.mouthOpen, b.mouthOpen, u),
    mouthForm: lerp(a.mouthForm, b.mouthForm, u),
    vowels: {
      a: lerp(a.vowels.a, b.vowels.a, u),
      e: lerp(a.vowels.e, b.vowels.e, u),
      i: lerp(a.vowels.i, b.vowels.i, u),
      u: lerp(a.vowels.u, b.vowels.u, u),
      o: lerp(a.vowels.o, b.vowels.o, u),
    },
    expression: rawU < 0.5 ? a.expression : b.expression,
    tailWag: lerp(a.tailWag, b.tailWag, u),
    breath: lerp(a.breath, b.breath, u),
  };

  return {
    timeSec: t,
    durationSec: dur,
    phase: frame.phase,
    frame,
  };
}

/**
 * Converts a deterministic showcase sample directly into a LiveSignalFrame
 * for `NeekoLive2DRuntime.step(dt, signal)`.
 */
export function showcaseSampleToSignal(
  sample: ShowcaseSample,
  turnId = 0,
  impulseX = 0,
  impulseY = 0,
): LiveSignalFrame {
  const f = sample.frame;
  const speaking = f.mouthOpen > 0.04;
  return {
    pointerX: 0,
    pointerY: 0,
    pointerActive: false,
    speaking,
    mouthOpenY: f.mouthOpen,
    mouthForm: f.mouthForm,
    vowels: f.vowels,
    expression: f.expression,
    turnId,
    overrides: {
      angleX: f.headYawDeg,
      angleY: f.headPitchDeg,
      angleZ: f.headRollDeg,
      bodyX: f.bodyYawDeg,
      bodyY: f.bodyPitchDeg,
      bodyZ: f.bodyRollDeg,
      armLiftR: f.armLiftR,
      armLiftL: f.armLiftL,
      handWaveR: f.handWaveR,
      handWaveL: f.handWaveL,
      armPoseWaveL: f.handPoseL === "wave" ? 1 : 0,
      armPosePeaceL: f.handPoseL === "peace" ? 1 : 0,
      armPoseKissR: f.handPoseR === "kiss" ? 1 : 0,
      eyeBallX: f.eyeGazeX,
      eyeBallY: f.eyeGazeY,
      eyeOpenL: f.eyeOpenL,
      eyeOpenR: f.eyeOpenR,
      browY: f.browY,
      mouthOpenY: f.mouthOpen,
      mouthForm: f.mouthForm,
      tailWag: f.tailWag,
      breath: f.breath,
    },
    impulseX,
    impulseY,
  };
}

/**
 * Returns any discrete showcase events whose timestamp fell in `(prevTimeSec, nextTimeSec]`.
 */
export function collectShowcaseEvents(
  prevTimeSec: number,
  nextTimeSec: number,
  clip: ShowcaseClipSpec = SHOWCASE_CLIP_V1,
): ShowcaseEvent[] {
  const out: ShowcaseEvent[] = [];
  for (const ev of clip.events) {
    if (ev.t > prevTimeSec && ev.t <= nextTimeSec) {
      out.push(ev);
    }
  }
  return out;
}

/**
 * Serializes the canonical showcase specification to formatted JSON for 3D VRM/Three.js sync.
 */
export function exportShowcaseClipJson(clip: ShowcaseClipSpec = SHOWCASE_CLIP_V1): string {
  return JSON.stringify(clip, null, 2);
}
