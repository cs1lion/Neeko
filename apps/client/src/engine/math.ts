import type { Rng } from './types.js';

/** Hard upper bound on frame delta time (50ms) to prevent background-resume explosions. */
export const MAX_DT_SECONDS = 0.05;

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampDt(rawDtSeconds: number): number {
  if (!Number.isFinite(rawDtSeconds) || rawDtSeconds <= 0) {
    return 0;
  }
  return rawDtSeconds > MAX_DT_SECONDS ? MAX_DT_SECONDS : rawDtSeconds;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  if (dt <= 0) return current;
  const factor = 1 - Math.exp(-lambda * dt);
  return current + (target - current) * factor;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic Mulberry32 PRNG returning numbers in [0, 1).
 */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Zero-allocation exact analytical second-order spring-damper solver.
 * Unconditionally stable across all frequency/damping combinations.
 */
export class SpringScalar {
  public value: number;
  public velocity: number;

  constructor(initialValue = 0) {
    this.value = initialValue;
    this.velocity = 0;
  }

  public reset(value: number): void {
    this.value = value;
    this.velocity = 0;
  }

  /**
   * Advances the spring toward `target` over `dt` seconds.
   * @param omega Angular natural frequency (rad/s), e.g. 10–18 for lively facial motion.
   * @param zeta Damping ratio (0.7–0.9 slight overshoot, 1.0 critically damped).
   */
  public step(target: number, dt: number, omega = 12, zeta = 0.85): number {
    if (dt <= 0) return this.value;
    const safeOmega = omega > 0.001 ? omega : 0.001;
    const safeZeta = zeta > 0.05 ? zeta : 0.05;

    const x0 = this.value - target;
    const v0 = this.velocity;

    if (Math.abs(x0) < 1e-6 && Math.abs(v0) < 1e-6) {
      this.value = target;
      this.velocity = 0;
      return this.value;
    }

    if (safeZeta < 0.9999) {
      // Underdamped: smooth organic spring feel
      const expTerm = Math.exp(-safeZeta * safeOmega * dt);
      const omegaD = safeOmega * Math.sqrt(1 - safeZeta * safeZeta);
      const cosTerm = Math.cos(omegaD * dt);
      const sinTerm = Math.sin(omegaD * dt);

      const c1 = x0;
      const c2 = (v0 + safeZeta * safeOmega * x0) / omegaD;

      const nextX = expTerm * (c1 * cosTerm + c2 * sinTerm);
      const nextV =
        expTerm *
        ((c2 * omegaD - c1 * safeZeta * safeOmega) * cosTerm -
          (c1 * omegaD + c2 * safeZeta * safeOmega) * sinTerm);

      this.value = target + nextX;
      this.velocity = nextV;
    } else if (safeZeta <= 1.0001) {
      // Critically damped
      const expTerm = Math.exp(-safeOmega * dt);
      const c1 = x0;
      const c2 = v0 + safeOmega * x0;
      const nextX = expTerm * (c1 + c2 * dt);
      const nextV = expTerm * (c2 - safeOmega * (c1 + c2 * dt));
      this.value = target + nextX;
      this.velocity = nextV;
    } else {
      // Overdamped
      const root = Math.sqrt(safeZeta * safeZeta - 1);
      const r1 = -safeOmega * (safeZeta - root);
      const r2 = -safeOmega * (safeZeta + root);
      const c2 = (v0 - r1 * x0) / (r2 - r1);
      const c1 = x0 - c2;
      const e1 = Math.exp(r1 * dt);
      const e2 = Math.exp(r2 * dt);
      this.value = target + c1 * e1 + c2 * e2;
      this.velocity = c1 * r1 * e1 + c2 * r2 * e2;
    }

    return this.value;
  }

  public isSettled(target: number, epsilon = 0.002): boolean {
    return Math.abs(this.value - target) < epsilon && Math.abs(this.velocity) < epsilon * 5;
  }
}

/**
 * Parses a 6-digit hex color string into normalized linear-ish [0, 1] RGB tuple in place.
 */
export function parseHexIntoRgb(hex: string, out: [number, number, number]): void {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (clean.length !== 6) {
    out[0] = 1;
    out[1] = 1;
    out[2] = 1;
    return;
  }
  const num = Number.parseInt(clean, 16);
  if (!Number.isFinite(num)) {
    out[0] = 1;
    out[1] = 1;
    out[2] = 1;
    return;
  }
  out[0] = ((num >> 16) & 0xff) / 255;
  out[1] = ((num >> 8) & 0xff) / 255;
  out[2] = (num & 0xff) / 255;
}

export function dampRgbInPlace(
  current: [number, number, number],
  target: readonly [number, number, number],
  lambda: number,
  dt: number,
): void {
  current[0] = damp(current[0], target[0], lambda, dt);
  current[1] = damp(current[1], target[1], lambda, dt);
  current[2] = damp(current[2], target[2], lambda, dt);
}

/**
 * Applies a color temperature offset [-1, 1] (-1 cool blue, +1 warm amber) into `out` in place.
 */
export function applyWarmthToRgbInPlace(
  base: readonly [number, number, number],
  warmthOffset: number,
  out: [number, number, number],
): void {
  const w = clamp(warmthOffset, -1, 1);
  if (w >= 0) {
    out[0] = clamp(base[0] + w * 0.16, 0, 1);
    out[1] = clamp(base[1] + w * 0.04, 0, 1);
    out[2] = clamp(base[2] - w * 0.18, 0, 1);
  } else {
    const cool = -w;
    out[0] = clamp(base[0] - cool * 0.16, 0, 1);
    out[1] = clamp(base[1] + cool * 0.02, 0, 1);
    out[2] = clamp(base[2] + cool * 0.18, 0, 1);
  }
}
