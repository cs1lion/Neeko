import { clamp, smoothstep } from './math.js';
import type { Rng } from './types.js';

const CLOSE_DURATION_SEC = 0.065;
const HOLD_DURATION_SEC = 0.025;
const OPEN_DURATION_SEC = 0.11;
const TOTAL_BLINK_DURATION_SEC = CLOSE_DURATION_SEC + HOLD_DURATION_SEC + OPEN_DURATION_SEC;

const MIN_INTERVAL_SEC = 1.2;
const MAX_INTERVAL_SEC = 6.8;
/** Mean ~0.27 blinks/sec (~16 blinks/min, natural relaxed human rate). */
const POISSON_LAMBDA_PER_SEC = 0.27;
const DOUBLE_BLINK_PROBABILITY = 0.12;
const DOUBLE_BLINK_GAP_SEC = 0.18;

/**
 * Deterministic, zero-allocation Poisson blink engine with asymmetric eyelid envelope
 * and occasional natural double-blinks.
 */
export class BlinkEngine {
  private readonly rng: Rng;
  private timeUntilNextBlink: number;
  private blinkProgressSec: number;
  private blinking: boolean;
  private pendingDoubleBlink: boolean;
  public weight = 0;

  constructor(rng: Rng) {
    this.rng = rng;
    this.blinking = false;
    this.blinkProgressSec = 0;
    this.pendingDoubleBlink = false;
    this.timeUntilNextBlink = this.sampleNextInterval();
  }

  private sampleNextInterval(): number {
    const u = clamp(this.rng(), 1e-6, 0.999999);
    const exponential = -Math.log(1 - u) / POISSON_LAMBDA_PER_SEC;
    return clamp(exponential, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
  }

  public triggerBlink(): void {
    if (!this.blinking) {
      this.blinking = true;
      this.blinkProgressSec = 0;
    }
  }

  public isBlinking(): boolean {
    return this.blinking;
  }

  public getTimeUntilNextBlink(): number {
    return this.timeUntilNextBlink;
  }

  /**
   * Steps the blink engine by `dt` seconds and returns blink closure weight in [0, 1].
   */
  public step(dt: number, suppressedBySmileWeight = 0): number {
    if (dt <= 0) {
      return this.weight;
    }

    if (!this.blinking) {
      this.timeUntilNextBlink -= dt;
      if (this.timeUntilNextBlink <= 0) {
        this.blinking = true;
        this.blinkProgressSec = 0;
        if (this.pendingDoubleBlink) {
          this.pendingDoubleBlink = false;
          this.timeUntilNextBlink = this.sampleNextInterval();
        } else if (this.rng() < DOUBLE_BLINK_PROBABILITY) {
          this.pendingDoubleBlink = true;
          this.timeUntilNextBlink = DOUBLE_BLINK_GAP_SEC;
        } else {
          this.timeUntilNextBlink = this.sampleNextInterval();
        }
      }
    }

    if (this.blinking) {
      this.blinkProgressSec += dt;
      if (this.blinkProgressSec >= TOTAL_BLINK_DURATION_SEC) {
        this.blinking = false;
        this.blinkProgressSec = 0;
        this.weight = 0;
      } else if (this.blinkProgressSec < CLOSE_DURATION_SEC) {
        this.weight = smoothstep(0, CLOSE_DURATION_SEC, this.blinkProgressSec);
      } else if (this.blinkProgressSec < CLOSE_DURATION_SEC + HOLD_DURATION_SEC) {
        this.weight = 1;
      } else {
        const openT = this.blinkProgressSec - (CLOSE_DURATION_SEC + HOLD_DURATION_SEC);
        this.weight = 1 - smoothstep(0, OPEN_DURATION_SEC, openT);
      }
    } else {
      this.weight = 0;
    }

    // Reduce heavy eyelid clip when smiling intensely (prevents ugly eye mesh overlap)
    const smileDamping = 1 - clamp(suppressedBySmileWeight, 0, 1) * 0.45;
    this.weight = clamp(this.weight * smileDamping, 0, 1);
    return this.weight;
  }
}
