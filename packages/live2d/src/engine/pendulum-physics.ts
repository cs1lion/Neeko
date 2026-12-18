import { clamp } from "./math.js";
import type { RigParameters } from "./types.js";

interface PendulumSegment {
  angle: number;
  vel: number;
  omega: number; // natural angular frequency (rad/s)
  damping: number; // damping ratio (0.15..0.95)
  gain: number; // input coupling gain
  maxAngle: number; // soft clamp radians
}

export interface PhysicsGroupOutput {
  /** Horizontal bend/sway per segment (normalized roughly -1..+1) */
  seg: [number, number, number];
  /** Vertical bounce/stretch component */
  bounce: number;
}

export type PhysicsStateMap = Record<string, PhysicsGroupOutput>;

export interface PhysicsCategoryScales {
  hair: number;
  cloth: number;
  acc: number;
}

type PhysicsCategory = "hair" | "cloth" | "acc" | "face" | "core";

interface ChainSpec {
  id: string;
  category: PhysicsCategory;
  segments: Array<{
    omega: number;
    damping: number;
    gain: number;
    maxAngle: number;
  }>;
  bounceOmega: number;
  bounceDamping: number;
  bounceGain: number;
  inputFn: (
    p: RigParameters,
    dp: RigParameters,
    impulseX: number,
    impulseY: number,
  ) => { driveX: number; driveY: number };
}


function softLimit(v: number, limit: number): number {
  if (limit <= 0) return 0;
  return limit * Math.tanh(v / limit);
}

/**
 * 10-group multi-segment spring-pendulum physics engine.
 * Fixed internal sub-stepping (120 Hz) guarantees unconditional numerical stability
 * across 30/60/120/240 FPS monitors with zero NaN blow-ups.
 */
export class PendulumPhysicsEngine {
  private readonly specs: ChainSpec[];
  private readonly chains = new Map<string, PendulumSegment[]>();
  private readonly bounces = new Map<
    string,
    { pos: number; vel: number; omega: number; damping: number; gain: number }
  >();
  private prevParams: RigParameters | null = null;
  private accumulator = 0;
  private readonly fixedDt = 1 / 120;

  constructor() {
    this.specs = [
      // 1. Front bangs center (2-seg crisp light hair)
      {
        id: "hair_front_center",
        category: "hair",
        segments: [
          { omega: 13.5, damping: 0.34, gain: 1.0, maxAngle: 0.85 },
          { omega: 10.5, damping: 0.28, gain: 1.25, maxAngle: 1.0 },
          { omega: 9.0, damping: 0.25, gain: 0.5, maxAngle: 0.9 },
        ],
        bounceOmega: 15.0,
        bounceDamping: 0.42,
        bounceGain: 0.55,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.22 - p.angleZ * 0.022 - dp.bodyX * 0.14 + ix * 0.9,
          driveY: -dp.angleY * 0.12 - dp.bodyY * 0.1 + iy * 0.6,
        }),
      },
      // 2. Front bangs side (slightly looser than center)
      {
        id: "hair_front_side",
        category: "hair",
        segments: [
          { omega: 12.2, damping: 0.31, gain: 1.15, maxAngle: 1.0 },
          { omega: 9.4, damping: 0.25, gain: 1.4, maxAngle: 1.15 },
          { omega: 8.2, damping: 0.24, gain: 0.7, maxAngle: 1.1 },
        ],
        bounceOmega: 13.5,
        bounceDamping: 0.38,
        bounceGain: 0.65,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.28 - p.angleZ * 0.028 - dp.bodyX * 0.18 + ix * 1.1,
          driveY: -dp.angleY * 0.15 - dp.bodyY * 0.12 + iy * 0.7,
        }),
      },
      // 3. Side hair locks (3-segment silky S-wave drape)
      {
        id: "hair_side",
        category: "hair",
        segments: [
          { omega: 10.2, damping: 0.28, gain: 1.15, maxAngle: 1.05 },
          { omega: 7.8, damping: 0.22, gain: 1.45, maxAngle: 1.2 },
          { omega: 6.2, damping: 0.18, gain: 1.65, maxAngle: 1.3 },
        ],
        bounceOmega: 11.5,
        bounceDamping: 0.34,
        bounceGain: 0.75,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.32 - p.angleZ * 0.035 - dp.bodyX * 0.24 - p.bodyZ * 0.03 + ix * 1.25,
          driveY: -dp.angleY * 0.18 - dp.bodyY * 0.15 + iy * 0.8,
        }),
      },
      // 4. Back hair main (lush heavier long hair)
      {
        id: "hair_back",
        category: "hair",
        segments: [
          { omega: 7.4, damping: 0.3, gain: 1.05, maxAngle: 0.95 },
          { omega: 5.8, damping: 0.24, gain: 1.3, maxAngle: 1.1 },
          { omega: 4.8, damping: 0.2, gain: 1.5, maxAngle: 1.2 },
        ],
        bounceOmega: 8.5,
        bounceDamping: 0.36,
        bounceGain: 0.6,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.3 - p.angleZ * 0.032 - dp.bodyX * 0.32 + ix * 1.1,
          driveY: -dp.angleY * 0.15 - dp.bodyY * 0.18 + iy * 0.7,
        }),
      },
      // 5. Back hair outer wings (15% lighter & livelier than main back hair for volumetric fluff)
      {
        id: "hair_back_wing",
        category: "hair",
        segments: [
          { omega: 8.6, damping: 0.24, gain: 1.25, maxAngle: 1.15 },
          { omega: 6.5, damping: 0.19, gain: 1.55, maxAngle: 1.3 },
          { omega: 5.4, damping: 0.17, gain: 1.75, maxAngle: 1.35 },
        ],
        bounceOmega: 9.8,
        bounceDamping: 0.3,
        bounceGain: 0.8,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.36 - p.angleZ * 0.038 - dp.bodyX * 0.35 + ix * 1.35,
          driveY: -dp.angleY * 0.18 - dp.bodyY * 0.2 + iy * 0.85,
        }),
      },
      // 6. Cat ears (high-Q snappy bounce!)
      {
        id: "ear",
        category: "acc",
        segments: [
          { omega: 18.5, damping: 0.24, gain: 1.35, maxAngle: 1.1 },
          { omega: 15.0, damping: 0.22, gain: 0.9, maxAngle: 0.9 },
          { omega: 12.0, damping: 0.22, gain: 0.4, maxAngle: 0.8 },
        ],
        bounceOmega: 19.5,
        bounceDamping: 0.26,
        bounceGain: 1.1,
        inputFn: (_p, dp, ix, iy) => ({
          driveX: -dp.angleZ * 0.34 - dp.angleX * 0.18 + ix * 1.2,
          driveY: -dp.angleY * 0.32 - dp.browY * 0.45 - dp.eyeOpenR * 0.15 + iy * 1.1,
        }),
      },
      // 7. Eye jelly (iris subtle squash/stretch)
      {
        id: "eye_jelly",
        category: "face",
        segments: [
          { omega: 22.0, damping: 0.3, gain: 1.0, maxAngle: 1.0 },
          { omega: 18.0, damping: 0.3, gain: 0.5, maxAngle: 0.8 },
          { omega: 15.0, damping: 0.3, gain: 0.2, maxAngle: 0.6 },
        ],
        bounceOmega: 23.0,
        bounceDamping: 0.28,
        bounceGain: 1.2,
        inputFn: (_p, dp, ix, iy) => ({
          driveX: dp.eyeBallX * 1.6 - dp.angleX * 0.06 + ix * 0.4,
          driveY: dp.eyeBallY * 1.6 + (dp.eyeOpenR + dp.eyeOpenL) * 0.9 + iy * 0.4,
        }),
      },
      // 8a. Eye highlight main (fast sparkly follow)
      {
        id: "eye_highlight_main",
        category: "face",
        segments: [
          { omega: 24.0, damping: 0.24, gain: 1.2, maxAngle: 1.1 },
          { omega: 19.0, damping: 0.22, gain: 0.7, maxAngle: 1.0 },
          { omega: 16.0, damping: 0.22, gain: 0.3, maxAngle: 0.8 },
        ],
        bounceOmega: 25.0,
        bounceDamping: 0.22,
        bounceGain: 1.35,
        inputFn: (_p, dp, ix, iy) => ({
          driveX: dp.eyeBallX * 2.1 - dp.angleX * 0.08 + ix * 0.5,
          driveY: dp.eyeBallY * 2.1 + (dp.eyeOpenR + dp.eyeOpenL) * 1.2 + iy * 0.5,
        }),
      },
      // 8b. Eye highlight sub (lagged secondary jelly twinkle)
      {
        id: "eye_highlight_sub",
        category: "face",
        segments: [
          { omega: 17.5, damping: 0.19, gain: 1.35, maxAngle: 1.2 },
          { omega: 13.5, damping: 0.18, gain: 1.1, maxAngle: 1.1 },
          { omega: 11.0, damping: 0.18, gain: 0.5, maxAngle: 0.9 },
        ],
        bounceOmega: 18.0,
        bounceDamping: 0.18,
        bounceGain: 1.45,
        inputFn: (_p, dp, ix, iy) => ({
          driveX: dp.eyeBallX * 2.5 - dp.angleX * 0.1 + ix * 0.65,
          driveY: dp.eyeBallY * 2.5 + (dp.eyeOpenR + dp.eyeOpenL) * 1.45 + iy * 0.65,
        }),
      },
      // 9. Upper eyelash rebound
      {
        id: "eyelash",
        category: "face",
        segments: [
          { omega: 26.0, damping: 0.34, gain: 1.0, maxAngle: 1.0 },
          { omega: 20.0, damping: 0.34, gain: 0.5, maxAngle: 0.8 },
          { omega: 16.0, damping: 0.34, gain: 0.2, maxAngle: 0.6 },
        ],
        bounceOmega: 26.0,
        bounceDamping: 0.3,
        bounceGain: 1.25,
        inputFn: (_p, dp) => ({
          driveX: -dp.angleX * 0.05,
          driveY: (dp.eyeOpenR + dp.eyeOpenL) * 1.4,
        }),
      },
      // 10. Jacket straps (dramatic low-damping 3-segment whip!)
      {
        id: "strap",
        category: "cloth",
        segments: [
          { omega: 9.2, damping: 0.2, gain: 1.35, maxAngle: 1.2 },
          { omega: 6.8, damping: 0.16, gain: 1.75, maxAngle: 1.35 },
          { omega: 5.2, damping: 0.14, gain: 2.0, maxAngle: 1.45 },
        ],
        bounceOmega: 10.5,
        bounceDamping: 0.26,
        bounceGain: 0.85,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.55 - p.bodyZ * 0.065 - dp.angleX * 0.18 + ix * 1.7,
          driveY: -dp.bodyY * 0.25 - dp.breath * 0.35 + iy * 1.0,
        }),
      },
      // 11a. Outer skirt (structured heavier cloth)
      {
        id: "skirt_outer",
        category: "cloth",
        segments: [
          { omega: 6.8, damping: 0.32, gain: 1.05, maxAngle: 0.95 },
          { omega: 5.2, damping: 0.26, gain: 1.3, maxAngle: 1.1 },
          { omega: 4.5, damping: 0.24, gain: 0.8, maxAngle: 1.0 },
        ],
        bounceOmega: 8.0,
        bounceDamping: 0.38,
        bounceGain: 0.5,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.48 - p.bodyZ * 0.05 - dp.angleX * 0.1 + ix * 1.15,
          driveY: -dp.breath * 0.35 - dp.bodyY * 0.18 + iy * 0.6,
        }),
      },
      // 11b. Inner holographic skirt (lighter & faster phase offset -> peeks out dynamically!)
      {
        id: "skirt_inner",
        category: "cloth",
        segments: [
          { omega: 9.4, damping: 0.22, gain: 1.35, maxAngle: 1.15 },
          { omega: 7.2, damping: 0.18, gain: 1.6, maxAngle: 1.28 },
          { omega: 5.8, damping: 0.16, gain: 1.2, maxAngle: 1.2 },
        ],
        bounceOmega: 11.0,
        bounceDamping: 0.28,
        bounceGain: 0.7,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.62 - p.bodyZ * 0.065 - dp.angleX * 0.14 + ix * 1.45,
          driveY: -dp.breath * 0.45 - dp.bodyY * 0.22 + iy * 0.8,
        }),
      },
      // 12. Jacket body
      {
        id: "jacket",
        category: "cloth",
        segments: [
          { omega: 8.2, damping: 0.36, gain: 0.85, maxAngle: 0.8 },
          { omega: 6.5, damping: 0.32, gain: 1.0, maxAngle: 0.9 },
          { omega: 5.5, damping: 0.3, gain: 0.6, maxAngle: 0.8 },
        ],
        bounceOmega: 9.5,
        bounceDamping: 0.42,
        bounceGain: 0.45,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.35 - p.bodyZ * 0.035 + ix * 0.8,
          driveY: -dp.breath * 0.3 - dp.bodyY * 0.16 + iy * 0.5,
        }),
      },
      // 13. Cat tail (responsive 3-segment feline S-wave + resonant swish & idle wag)
      {
        id: "tail",
        category: "acc",
        segments: [
          { omega: 7.4, damping: 0.24, gain: 1.35, maxAngle: 1.3 },
          { omega: 5.6, damping: 0.2, gain: 1.65, maxAngle: 1.45 },
          { omega: 4.5, damping: 0.17, gain: 1.95, maxAngle: 1.6 },
        ],
        bounceOmega: 7.2,
        bounceDamping: 0.28,
        bounceGain: 0.85,
        inputFn: (p, dp, ix, iy) => ({
          driveX: p.tailWag * 1.15 - dp.bodyX * 0.55 - p.bodyZ * 0.05 + ix * 1.5,
          driveY: p.breath * 0.3 - dp.bodyY * 0.25 + Math.abs(p.tailWag) * 0.2 + iy * 0.9,
        }),
      },
      // 13b. Torso physical inertia (subtle underdamped sway follow-through & elastic rebound)
      {
        id: "torso_inertia",
        category: "core",
        segments: [
          { omega: 10.5, damping: 0.34, gain: 0.95, maxAngle: 0.85 },
          { omega: 8.6, damping: 0.28, gain: 1.15, maxAngle: 0.95 },
          { omega: 7.4, damping: 0.26, gain: 0.7, maxAngle: 0.8 },
        ],
        bounceOmega: 11.5,
        bounceDamping: 0.32,
        bounceGain: 0.95,
        inputFn: (_p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.14 - dp.bodyZ * 0.1 - dp.angleX * 0.025 + ix * 0.48,
          driveY: -dp.bodyY * 0.16 - dp.breath * 0.28 - Math.abs(dp.bodyX) * 0.032 + iy * 0.45,
        }),
      },
      // 14. Small rigid/dangling accessories (hair clip, choker pendant, brooch/belt)
      {
        id: "hair_clip",
        category: "acc",
        segments: [
          { omega: 16.5, damping: 0.26, gain: 1.15, maxAngle: 1.0 },
          { omega: 13.0, damping: 0.25, gain: 0.6, maxAngle: 0.8 },
          { omega: 11.0, damping: 0.25, gain: 0.3, maxAngle: 0.7 },
        ],
        bounceOmega: 17.5,
        bounceDamping: 0.28,
        bounceGain: 0.9,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.angleX * 0.25 - p.angleZ * 0.03 + ix * 1.1,
          driveY: -dp.angleY * 0.22 + iy * 0.9,
        }),
      },
      {
        id: "pendant",
        category: "acc",
        segments: [
          { omega: 14.5, damping: 0.22, gain: 1.25, maxAngle: 1.1 },
          { omega: 11.0, damping: 0.2, gain: 0.8, maxAngle: 0.9 },
          { omega: 9.0, damping: 0.2, gain: 0.4, maxAngle: 0.7 },
        ],
        bounceOmega: 15.0,
        bounceDamping: 0.28,
        bounceGain: 0.85,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.42 - p.bodyZ * 0.04 - dp.angleX * 0.14 + ix * 1.2,
          driveY: -dp.breath * 0.4 - dp.bodyY * 0.2 + iy * 0.8,
        }),
      },
      {
        id: "accessory_soft",
        category: "acc",
        segments: [
          { omega: 10.5, damping: 0.32, gain: 0.9, maxAngle: 0.85 },
          { omega: 8.5, damping: 0.28, gain: 1.0, maxAngle: 0.9 },
          { omega: 7.0, damping: 0.26, gain: 0.6, maxAngle: 0.8 },
        ],
        bounceOmega: 11.0,
        bounceDamping: 0.36,
        bounceGain: 0.5,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.35 - p.bodyZ * 0.04 + ix * 0.85,
          driveY: -dp.breath * 0.25 + iy * 0.5,
        }),
      },
      // 15. Arms & hands subtle inertia
      {
        id: "arm",
        category: "cloth",
        segments: [
          { omega: 8.5, damping: 0.4, gain: 0.8, maxAngle: 0.75 },
          { omega: 7.0, damping: 0.36, gain: 0.9, maxAngle: 0.8 },
          { omega: 6.0, damping: 0.34, gain: 0.5, maxAngle: 0.7 },
        ],
        bounceOmega: 9.0,
        bounceDamping: 0.44,
        bounceGain: 0.45,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.28 - p.bodyZ * 0.03 + ix * 0.65,
          driveY: -dp.breath * 0.3 + iy * 0.45,
        }),
      },
      {
        id: "hand",
        category: "cloth",
        segments: [
          { omega: 10.0, damping: 0.32, gain: 1.0, maxAngle: 0.9 },
          { omega: 8.0, damping: 0.28, gain: 0.9, maxAngle: 0.85 },
          { omega: 6.5, damping: 0.28, gain: 0.5, maxAngle: 0.7 },
        ],
        bounceOmega: 10.5,
        bounceDamping: 0.36,
        bounceGain: 0.6,
        inputFn: (p, dp, ix, iy) => ({
          driveX: -dp.bodyX * 0.36 - p.bodyZ * 0.045 + ix * 0.85,
          driveY: -dp.breath * 0.38 + iy * 0.6,
        }),
      },
    ];

    this.reset();
  }

  reset(): void {
    this.chains.clear();
    this.bounces.clear();
    this.prevParams = null;
    this.accumulator = 0;
    for (const spec of this.specs) {
      this.chains.set(
        spec.id,
        spec.segments.map((s) => ({
          angle: 0,
          vel: 0,
          omega: s.omega,
          damping: s.damping,
          gain: s.gain,
          maxAngle: s.maxAngle,
        })),
      );
      this.bounces.set(spec.id, {
        pos: 0,
        vel: 0,
        omega: spec.bounceOmega,
        damping: spec.bounceDamping,
        gain: spec.bounceGain,
      });
    }
  }

  step(
    dt: number,
    params: RigParameters,
    strength: number,
    impulseX = 0,
    impulseY = 0,
    categoryScales: PhysicsCategoryScales = { hair: 1, cloth: 1, acc: 1 },
  ): PhysicsStateMap {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    const prev = this.prevParams ?? params;
    const invDt = safeDt > 1e-4 ? 1 / safeDt : 0;

    // Clamped parameter velocities so sudden slider jumps never explode physics
    const dp: RigParameters = {
      angleX: clamp((params.angleX - prev.angleX) * invDt, -140, 140),
      angleY: clamp((params.angleY - prev.angleY) * invDt, -140, 140),
      angleZ: clamp((params.angleZ - prev.angleZ) * invDt, -140, 140),
      bodyX: clamp((params.bodyX - prev.bodyX) * invDt, -55, 55),
      bodyY: clamp((params.bodyY - prev.bodyY) * invDt, -55, 55),
      bodyZ: clamp((params.bodyZ - prev.bodyZ) * invDt, -55, 55),
      eyeBallX: clamp((params.eyeBallX - prev.eyeBallX) * invDt, -10, 10),
      eyeBallY: clamp((params.eyeBallY - prev.eyeBallY) * invDt, -10, 10),
      eyeOpenR: clamp((params.eyeOpenR - prev.eyeOpenR) * invDt, -12, 12),
      eyeOpenL: clamp((params.eyeOpenL - prev.eyeOpenL) * invDt, -12, 12),
      eyeSmile: clamp((params.eyeSmile - prev.eyeSmile) * invDt, -8, 8),
      browY: clamp((params.browY - prev.browY) * invDt, -8, 8),
      mouthOpenY: clamp((params.mouthOpenY - prev.mouthOpenY) * invDt, -12, 12),
      mouthForm: clamp((params.mouthForm - prev.mouthForm) * invDt, -8, 8),
      breath: clamp((params.breath - prev.breath) * invDt, -4, 4),
      tailWag: clamp((params.tailWag - prev.tailWag) * invDt, -6, 6),
      armLiftR: clamp((params.armLiftR - prev.armLiftR) * invDt, -6, 6),
      armLiftL: clamp((params.armLiftL - prev.armLiftL) * invDt, -6, 6),
      handWaveR: clamp((params.handWaveR - prev.handWaveR) * invDt, -10, 10),
      handWaveL: clamp((params.handWaveL - prev.handWaveL) * invDt, -10, 10),
      armPoseWaveL: clamp((params.armPoseWaveL - prev.armPoseWaveL) * invDt, -6, 6),
      armPosePeaceL: clamp((params.armPosePeaceL - prev.armPosePeaceL) * invDt, -6, 6),
      armPoseKissR: clamp((params.armPoseKissR - prev.armPoseKissR) * invDt, -6, 6),
    };
    this.prevParams = { ...params };

    const liftDrive = clamp((((params.bodyLift ?? 0) - (prev.bodyLift ?? 0)) * invDt) / 320, -1.5, 1.5);

    const masterStrength = clamp(strength, 0, 2.0);
    this.accumulator += safeDt;
    const maxSteps = 12;
    let steps = 0;

    while (this.accumulator >= this.fixedDt && steps < maxSteps) {
      this.accumulator -= this.fixedDt;
      steps++;
      const h = this.fixedDt;

      for (const spec of this.specs) {
        const segs = this.chains.get(spec.id)!;
        const b = this.bounces.get(spec.id)!;
        const catMul =
          spec.category === "hair"
            ? clamp(categoryScales.hair, 0, 2.0)
            : spec.category === "cloth"
              ? clamp(categoryScales.cloth, 0, 2.0)
              : spec.category === "acc"
                ? clamp(categoryScales.acc, 0, 2.0)
                : 1.0;
        const scaledStrength = clamp(masterStrength * catMul, 0, 2.2);
        const { driveX, driveY } = spec.inputFn(params, dp, impulseX, impulseY);
        const liftMul =
          spec.category === "hair" ? 0.85 : spec.category === "cloth" ? 0.6 : spec.category === "acc" ? 0.5 : 0;
        const driveYTotal = driveY + liftDrive * liftMul;

        let parentAngle = 0;
        let parentVel = 0;
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          if (!s) continue;
          const target =
            (i === 0 ? driveX : parentAngle * 0.62 - parentVel * 0.055 + driveX * 0.35) *
            s.gain *
            scaledStrength;
          const acc = s.omega * s.omega * (target - s.angle) - 2 * s.damping * s.omega * s.vel;
          s.vel = clamp(s.vel + acc * h, -18, 18);
          s.angle = softLimit(s.angle + s.vel * h, s.maxAngle * Math.max(0.5, scaledStrength));
          parentAngle = s.angle;
          parentVel = s.vel;
        }

        const targetB = driveYTotal * b.gain * scaledStrength;
        const accB = b.omega * b.omega * (targetB - b.pos) - 2 * b.damping * b.omega * b.vel;
        b.vel = clamp(b.vel + accB * h, -16, 16);
        b.pos = softLimit(b.pos + b.vel * h, 1.1 * Math.max(0.5, scaledStrength));
      }
    }

    const out: PhysicsStateMap = {};
    for (const spec of this.specs) {
      const segs = this.chains.get(spec.id)!;
      const b = this.bounces.get(spec.id)!;
      out[spec.id] = {
        seg: [segs[0]?.angle ?? 0, segs[1]?.angle ?? 0, segs[2]?.angle ?? 0],
        bounce: b.pos,
      };
    }
    return out;
  }
}
