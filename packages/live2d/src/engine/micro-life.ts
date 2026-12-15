export interface MicroLifeFrame {
  breath: number;
  idleAngleX: number;
  idleAngleY: number;
  idleAngleZ: number;
  idleBodyX: number;
  idleBodyY: number;
  idleBodyZ: number;
  idleTailWag: number;
  saccadeX: number;
  saccadeY: number;
  blinkOpenR: number;
  blinkOpenL: number;
  earTwitchR: number;
  earTwitchL: number;
}

/** Deterministic fast PRNG (Mulberry32) so headless unit tests are 100% reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Autonomous life generator:
 *  - Organic dual-harmonic breathing
 *  - Lively idle weight shift & upper-body sway
 *  - Natural randomized blinking (with occasional double-blinks & micro R/L offset)
 *  - Subtle ocular micro-saccades
 *  - Tail lazy wag and periodic cat-ear twitches
 */
export class MicroLifeController {
  private readonly rand: () => number;
  private time = 0;

  private nextBlinkAt = 2.6;
  private blinkElapsed = -1;
  private blinkDuration = 0.19;
  private pendingDoubleBlink = false;

  private nextSaccadeAt = 1.4;
  private targetSacX = 0;
  private targetSacY = 0;
  private curSacX = 0;
  private curSacY = 0;

  private nextTwitchAt = 4.2;
  private twitchElapsed = -1;
  private twitchSide: "R" | "L" | "both" = "R";

  constructor(seed = 20261211) {
    this.rand = mulberry32(seed);
  }

  reset(): void {
    this.time = 0;
    this.nextBlinkAt = 2.6;
    this.blinkElapsed = -1;
    this.pendingDoubleBlink = false;
    this.nextSaccadeAt = 1.4;
    this.targetSacX = 0;
    this.targetSacY = 0;
    this.curSacX = 0;
    this.curSacY = 0;
    this.nextTwitchAt = 4.2;
    this.twitchElapsed = -1;
  }

  step(dt: number, autoIdle: boolean, autoBlink: boolean, suppressBlink: boolean): MicroLifeFrame {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    this.time += safeDt;
    const t = this.time;

    // 1. Dual-harmonic organic breathing (0..1)
    const breath = autoIdle
      ? 0.5 + 0.42 * Math.sin(t * 1.65) + 0.08 * Math.sin(t * 3.3 - 0.8)
      : 0.5;

    // 2. Lively living idle posture & weight shift
    const idleAngleX = autoIdle ? 3.8 * Math.sin(t * 0.58) + 1.6 * Math.sin(t * 1.13 + 0.7) : 0;
    const idleAngleY = autoIdle ? 2.4 * Math.sin(t * 0.47 + 1.1) + 0.9 * Math.cos(t * 0.95) : 0;
    const idleAngleZ = autoIdle ? 3.2 * Math.sin(t * 0.42 + 0.4) + 1.1 * Math.sin(t * 0.89 + 2.0) : 0;
    const idleBodyX = autoIdle ? 2.8 * Math.sin(t * 0.48 + 0.3) + 0.9 * Math.sin(t * 0.92) : 0;
    const idleBodyY = autoIdle ? 1.6 * Math.sin(t * 0.82 + 0.5) : 0;
    const idleBodyZ = autoIdle ? 2.6 * Math.sin(t * 0.41 + 1.2) + 0.8 * Math.cos(t * 0.85) : 0;
    const idleTailWag = autoIdle ? 0.65 * Math.sin(t * 1.25) + 0.28 * Math.sin(t * 2.15 + 0.9) : 0;

    // 3. Natural blinking (fast close 36%, gentle elastic open 52%)
    let blinkOpenR = 1.0;
    let blinkOpenL = 1.0;
    if (autoBlink && !suppressBlink) {
      if (this.blinkElapsed < 0 && t >= this.nextBlinkAt) {
        this.blinkElapsed = 0;
        this.blinkDuration = 0.165 + this.rand() * 0.055;
        if (!this.pendingDoubleBlink && this.rand() < 0.22) {
          this.pendingDoubleBlink = true;
        }
      }
      if (this.blinkElapsed >= 0) {
        this.blinkElapsed += safeDt;
        const evalBlink = (elapsed: number): number => {
          const u = elapsed / this.blinkDuration;
          if (u <= 0 || u >= 1) return 1.0;
          if (u < 0.36) {
            const k = u / 0.36;
            return 1.0 - k * k;
          }
          if (u < 0.48) {
            return 0.0;
          }
          const k = (u - 0.48) / 0.52;
          return 1.0 - (1.0 - k) * (1.0 - k);
        };
        blinkOpenR = evalBlink(this.blinkElapsed);
        blinkOpenL = evalBlink(this.blinkElapsed - 0.007);

        if (this.blinkElapsed >= this.blinkDuration + 0.01) {
          this.blinkElapsed = -1;
          if (this.pendingDoubleBlink) {
            this.pendingDoubleBlink = false;
            this.nextBlinkAt = t + 0.13 + this.rand() * 0.08;
          } else {
            this.nextBlinkAt = t + 2.4 + this.rand() * 3.2;
          }
        }
      }
    } else {
      this.blinkElapsed = -1;
    }

    // 4. Micro-saccades
    if (autoIdle) {
      if (t >= this.nextSaccadeAt) {
        this.nextSaccadeAt = t + 0.9 + this.rand() * 2.1;
        this.targetSacX = (this.rand() * 2 - 1) * 0.14;
        this.targetSacY = (this.rand() * 2 - 1) * 0.09;
      }
      const alpha = 1 - Math.exp(-safeDt * 14);
      this.curSacX += (this.targetSacX - this.curSacX) * alpha;
      this.curSacY += (this.targetSacY - this.curSacY) * alpha;
    } else {
      this.curSacX = 0;
      this.curSacY = 0;
    }

    // 5. Periodic cat-ear micro-twitch
    let earTwitchR = 0;
    let earTwitchL = 0;
    if (autoIdle) {
      if (this.twitchElapsed < 0 && t >= this.nextTwitchAt) {
        this.twitchElapsed = 0;
        const r = this.rand();
        this.twitchSide = r < 0.42 ? "R" : r < 0.84 ? "L" : "both";
      }
      if (this.twitchElapsed >= 0) {
        this.twitchElapsed += safeDt;
        const dur = 0.28;
        if (this.twitchElapsed < dur) {
          const u = this.twitchElapsed / dur;
          const env = Math.sin(u * Math.PI) * Math.sin(u * Math.PI * 2.0);
          if (this.twitchSide === "R" || this.twitchSide === "both") earTwitchR = env;
          if (this.twitchSide === "L" || this.twitchSide === "both") earTwitchL = env * 0.85;
        } else {
          this.twitchElapsed = -1;
          this.nextTwitchAt = t + 4.5 + this.rand() * 5.0;
        }
      }
    }

    return {
      breath,
      idleAngleX,
      idleAngleY,
      idleAngleZ,
      idleBodyX,
      idleBodyY,
      idleBodyZ,
      idleTailWag,
      saccadeX: this.curSacX,
      saccadeY: this.curSacY,
      blinkOpenR,
      blinkOpenL,
      earTwitchR,
      earTwitchL,
    };
  }
}
