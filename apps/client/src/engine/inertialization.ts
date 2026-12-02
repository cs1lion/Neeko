import { clamp, clampDt } from './math.js';

export interface QuatTuple {
  x: number;
  y: number;
  z: number;
  w: number;
}

export function createIdentityQuatTuple(): QuatTuple {
  return { x: 0, y: 0, z: 0, w: 1 };
}

export function copyQuatTuple(src: Readonly<QuatTuple>, dst: QuatTuple): void {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
  dst.w = src.w;
}

export function normalizeQuatTuple(q: QuatTuple): void {
  const lenSq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
  if (!Number.isFinite(lenSq) || lenSq < 1e-12) {
    q.x = 0;
    q.y = 0;
    q.z = 0;
    q.w = 1;
    return;
  }
  const invLen = 1 / Math.sqrt(lenSq);
  q.x *= invLen;
  q.y *= invLen;
  q.z *= invLen;
  q.w *= invLen;
}

/**
 * Pure TypeScript David Bollo (GDC 2018) quintic-polynomial scalar inertializer.
 * Smoothly decays a pose discontinuity `(x0, v0)` to 0 over `durationSec` with
 * C1 initial velocity continuity, C2 zero-acceleration landing, and strict
 * zero-overshoot guarantees. Zero heap allocations.
 */
export class InertializerScalar {
  public x0 = 0;
  public v0 = 0;
  public a0 = 0;
  public A = 0;
  public B = 0;
  public C = 0;
  public durationSec = 0.25;
  public elapsedSec = 0;
  public active = false;
  public value = 0;

  public reset(): void {
    this.x0 = 0;
    this.v0 = 0;
    this.a0 = 0;
    this.A = 0;
    this.B = 0;
    this.C = 0;
    this.elapsedSec = 0;
    this.active = false;
    this.value = 0;
  }

  public trigger(offset: number, velocity: number, durationSec = 0.28): void {
    if (!Number.isFinite(offset) || !Number.isFinite(velocity)) {
      this.reset();
      return;
    }

    const t1 = clamp(Number.isFinite(durationSec) ? durationSec : 0.28, 0.05, 2.0);
    if (Math.abs(offset) < 1e-6 && Math.abs(velocity) < 1e-6) {
      this.reset();
      return;
    }

    let x0 = offset;
    let v0 = velocity;
    let a0 = 0;

    if (Math.abs(x0) >= 1e-5) {
      // Bollo GDC 2018 overshoot-free clamp:
      // 1. Disallow velocity pushing away from the target (same sign as offset).
      if (x0 * v0 > 0) {
        v0 = 0;
      }
      // 2. Cap inward speed to 5*|x0|/t1 so the quintic reaches zero without crossing it.
      const maxInwardSpeed = (5 * Math.abs(x0)) / t1;
      if (Math.abs(v0) > maxInwardSpeed) {
        v0 = x0 > 0 ? -maxInwardSpeed : maxInwardSpeed;
      }
      a0 = (-8 * v0 * t1 - 20 * x0) / (t1 * t1);
    } else {
      x0 = 0;
      v0 = clamp(v0, -18, 18);
      a0 = 0;
    }

    const t2 = t1 * t1;
    const t3 = t2 * t1;
    const t4 = t3 * t1;
    const t5 = t4 * t1;

    this.x0 = x0;
    this.v0 = v0;
    this.a0 = a0;
    this.A = (-10 * x0 - 6 * v0 * t1 - 1.5 * a0 * t2) / t3;
    this.B = (15 * x0 + 8 * v0 * t1 + 1.5 * a0 * t2) / t4;
    this.C = (-6 * x0 - 3 * v0 * t1 - 0.5 * a0 * t2) / t5;
    this.durationSec = t1;
    this.elapsedSec = 0;
    this.active = true;
    this.value = x0;
  }

  public step(rawDtSec: number): number {
    if (!this.active) {
      this.value = 0;
      return 0;
    }
    const dt = clampDt(rawDtSec);
    if (dt > 0) {
      this.elapsedSec += dt;
    }
    if (this.elapsedSec >= this.durationSec) {
      this.reset();
      return 0;
    }
    const t = this.elapsedSec;
    const val = this.x0 + t * (this.v0 + t * (0.5 * this.a0 + t * (this.A + t * (this.B + t * this.C))));
    if (!Number.isFinite(val)) {
      this.reset();
      return 0;
    }
    this.value = val;
    return val;
  }
}

/**
 * Pure TypeScript quaternion inertializer decaying rotational discontinuities
 * along the shortest-path axis-angle delta using David Bollo's quintic polynomial.
 * Zero heap allocations in hot path.
 */
export class InertializerQuat {
  private readonly scalar = new InertializerScalar();
  private axisX = 0;
  private axisY = 1;
  private axisZ = 0;

  // Pre-allocated scratch tuples
  private readonly qDelta: QuatTuple = createIdentityQuatTuple();
  private readonly qVel: QuatTuple = createIdentityQuatTuple();
  private readonly qOffset: QuatTuple = createIdentityQuatTuple();

  public reset(): void {
    this.scalar.reset();
    this.axisX = 0;
    this.axisY = 1;
    this.axisZ = 0;
  }

  public isActive(): boolean {
    return this.scalar.active;
  }

  public getRemainingAngleRad(): number {
    return this.scalar.active ? Math.abs(this.scalar.value) : 0;
  }

  /**
   * Triggers a quintic inertialization blend from the previous displayed pose
   * (`prevDisplayed`, `prev2Displayed` over `prevDtSec`) to the new clip target `nextTarget`.
   */
  public triggerFromPoses(
    prevDisplayed: Readonly<QuatTuple>,
    prev2Displayed: Readonly<QuatTuple>,
    prevDtSec: number,
    nextTarget: Readonly<QuatTuple>,
    durationSec = 0.28,
  ): void {
    // qDelta = prevDisplayed * inv(nextTarget)
    const nx = -nextTarget.x;
    const ny = -nextTarget.y;
    const nz = -nextTarget.z;
    const nw = nextTarget.w;

    const qd = this.qDelta;
    qd.x = prevDisplayed.w * nx + prevDisplayed.x * nw + prevDisplayed.y * nz - prevDisplayed.z * ny;
    qd.y = prevDisplayed.w * ny - prevDisplayed.x * nz + prevDisplayed.y * nw + prevDisplayed.z * nx;
    qd.z = prevDisplayed.w * nz + prevDisplayed.x * ny - prevDisplayed.y * nx + prevDisplayed.z * nw;
    qd.w = prevDisplayed.w * nw - prevDisplayed.x * nx - prevDisplayed.y * ny - prevDisplayed.z * nz;
    normalizeQuatTuple(qd);

    // Enforce shortest-arc hemisphere (w >= 0)
    if (qd.w < 0) {
      qd.x = -qd.x;
      qd.y = -qd.y;
      qd.z = -qd.z;
      qd.w = -qd.w;
    }

    const sinHalf = Math.sqrt(qd.x * qd.x + qd.y * qd.y + qd.z * qd.z);
    if (sinHalf < 1e-5) {
      this.reset();
      return;
    }

    const invSin = 1 / sinHalf;
    const ux = qd.x * invSin;
    const uy = qd.y * invSin;
    const uz = qd.z * invSin;
    const theta0 = 2 * Math.atan2(sinHalf, clamp(qd.w, 0, 1));

    // Estimate angular velocity along axis u from prev2Displayed -> prevDisplayed
    let v0 = 0;
    if (Number.isFinite(prevDtSec) && prevDtSec > 1e-4) {
      const p2x = -prev2Displayed.x;
      const p2y = -prev2Displayed.y;
      const p2z = -prev2Displayed.z;
      const p2w = prev2Displayed.w;

      const qv = this.qVel;
      qv.x = prevDisplayed.w * p2x + prevDisplayed.x * p2w + prevDisplayed.y * p2z - prevDisplayed.z * p2y;
      qv.y = prevDisplayed.w * p2y - prevDisplayed.x * p2z + prevDisplayed.y * p2w + prevDisplayed.z * p2x;
      qv.z = prevDisplayed.w * p2z + prevDisplayed.x * p2y - prevDisplayed.y * p2x + prevDisplayed.z * p2w;
      qv.w = prevDisplayed.w * p2w - prevDisplayed.x * p2x - prevDisplayed.y * p2y - prevDisplayed.z * p2z;
      normalizeQuatTuple(qv);

      if (qv.w < 0) {
        qv.x = -qv.x;
        qv.y = -qv.y;
        qv.z = -qv.z;
        qv.w = -qv.w;
      }
      const velSinHalf = Math.sqrt(qv.x * qv.x + qv.y * qv.y + qv.z * qv.z);
      if (velSinHalf > 1e-5) {
        const deltaAngle = 2 * Math.atan2(velSinHalf, clamp(qv.w, 0, 1));
        const invVelSin = 1 / velSinHalf;
        const proj = (qv.x * invVelSin) * ux + (qv.y * invVelSin) * uy + (qv.z * invVelSin) * uz;
        v0 = (deltaAngle / prevDtSec) * proj;
      }
    }

    this.axisX = ux;
    this.axisY = uy;
    this.axisZ = uz;
    this.scalar.trigger(theta0, v0, durationSec);
  }

  /**
   * Advances the quintic angle decay by `dt` and writes `qOffset * targetQuat` into `outQuat`.
   */
  public stepAndApply(dt: number, targetQuat: Readonly<QuatTuple>, outQuat: QuatTuple): void {
    const theta = this.scalar.step(dt);
    if (!this.scalar.active || Math.abs(theta) < 1e-6) {
      copyQuatTuple(targetQuat, outQuat);
      normalizeQuatTuple(outQuat);
      return;
    }

    const half = theta * 0.5;
    const s = Math.sin(half);
    const qo = this.qOffset;
    qo.x = this.axisX * s;
    qo.y = this.axisY * s;
    qo.z = this.axisZ * s;
    qo.w = Math.cos(half);

    // outQuat = qOffset * targetQuat
    const tx = targetQuat.x;
    const ty = targetQuat.y;
    const tz = targetQuat.z;
    const tw = targetQuat.w;
    outQuat.x = qo.w * tx + qo.x * tw + qo.y * tz - qo.z * ty;
    outQuat.y = qo.w * ty - qo.x * tz + qo.y * tw + qo.z * tx;
    outQuat.z = qo.w * tz + qo.x * ty - qo.y * tx + qo.z * tw;
    outQuat.w = qo.w * tw - qo.x * tx - qo.y * ty - qo.z * tz;
    normalizeQuatTuple(outQuat);
  }
}

/**
 * Fixed-size pre-allocated bank of `InertializerQuat` slots for an entire humanoid skeleton.
 * Tracks displayed pose history (`prev`, `prev2`) so multi-channel clip cuts and mid-blend
 * barge-ins never produce angular pops or per-frame heap allocations.
 */
export class BoneInertializerBank {
  public readonly boneCount: number;
  private readonly slots: InertializerQuat[];
  private readonly prevDisplayed: QuatTuple[];
  private readonly prev2Displayed: QuatTuple[];
  private readonly initialized: Uint8Array;
  private prevDtSec = 1 / 60;

  constructor(boneCount: number) {
    this.boneCount = Math.max(1, boneCount | 0);
    this.slots = new Array<InertializerQuat>(this.boneCount);
    this.prevDisplayed = new Array<QuatTuple>(this.boneCount);
    this.prev2Displayed = new Array<QuatTuple>(this.boneCount);
    this.initialized = new Uint8Array(this.boneCount);
    for (let i = 0; i < this.boneCount; i++) {
      this.slots[i] = new InertializerQuat();
      this.prevDisplayed[i] = createIdentityQuatTuple();
      this.prev2Displayed[i] = createIdentityQuatTuple();
    }
  }

  public resetAll(): void {
    this.prevDtSec = 1 / 60;
    for (let i = 0; i < this.boneCount; i++) {
      this.slots[i]!.reset();
      this.initialized[i] = 0;
      const p = this.prevDisplayed[i]!;
      const p2 = this.prev2Displayed[i]!;
      p.x = 0;
      p.y = 0;
      p.z = 0;
      p.w = 1;
      p2.x = 0;
      p2.y = 0;
      p2.z = 0;
      p2.w = 1;
    }
  }

  public triggerBone(
    boneIndex: number,
    nextTarget: Readonly<QuatTuple>,
    durationSec = 0.28,
  ): void {
    if (boneIndex < 0 || boneIndex >= this.boneCount) return;
    if (this.initialized[boneIndex] === 0) return;
    this.slots[boneIndex]!.triggerFromPoses(
      this.prevDisplayed[boneIndex]!,
      this.prev2Displayed[boneIndex]!,
      this.prevDtSec,
      nextTarget,
      durationSec,
    );
  }

  public stepBone(
    boneIndex: number,
    dt: number,
    targetQuat: Readonly<QuatTuple>,
    outQuat: QuatTuple,
  ): void {
    if (boneIndex < 0 || boneIndex >= this.boneCount) {
      copyQuatTuple(targetQuat, outQuat);
      return;
    }
    this.slots[boneIndex]!.stepAndApply(dt, targetQuat, outQuat);
  }

  public recordDisplayedBone(boneIndex: number, displayedQuat: Readonly<QuatTuple>): void {
    if (boneIndex < 0 || boneIndex >= this.boneCount) return;
    const prev = this.prevDisplayed[boneIndex]!;
    const prev2 = this.prev2Displayed[boneIndex]!;
    if (this.initialized[boneIndex] === 0) {
      copyQuatTuple(displayedQuat, prev);
      copyQuatTuple(displayedQuat, prev2);
      this.initialized[boneIndex] = 1;
    } else {
      copyQuatTuple(prev, prev2);
      copyQuatTuple(displayedQuat, prev);
    }
  }

  public commitFrameDt(dt: number): void {
    const safe = clampDt(dt);
    if (safe > 1e-4) {
      this.prevDtSec = safe;
    }
  }

  public isBoneActive(boneIndex: number): boolean {
    if (boneIndex < 0 || boneIndex >= this.boneCount) return false;
    return this.slots[boneIndex]!.isActive();
  }

  public getMaxRemainingAngleRad(): number {
    let maxRad = 0;
    for (let i = 0; i < this.boneCount; i++) {
      const r = this.slots[i]!.getRemainingAngleRad();
      if (r > maxRad) maxRad = r;
    }
    return maxRad;
  }
}
