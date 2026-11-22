import { clamp, damp } from './math.js';
import type { BreathingFrameOutput } from './types.js';

const TWO_PI = Math.PI * 2;
const MIN_BREATH_HZ = 0.21; // ~12.6 breaths/min (calm/sleepy)
const MAX_BREATH_HZ = 0.35; // ~21 breaths/min (excited)

/**
 * Zero-allocation natural breathing oscillator modulating chest & shoulder micro-lift.
 */
export class BreathingEngine {
  private phase = 0;
  private smoothedHz = 0.25;

  public step(dt: number, arousal: number, out: BreathingFrameOutput): void {
    if (dt > 0) {
      const targetHz = MIN_BREATH_HZ + clamp(arousal, 0, 1) * (MAX_BREATH_HZ - MIN_BREATH_HZ);
      this.smoothedHz = damp(this.smoothedHz, targetHz, 2.5, dt);
      this.phase = (this.phase + dt * this.smoothedHz * TWO_PI) % TWO_PI;
    }

    // Slightly asymmetric wave: smooth rise and natural resting trough
    const normalized = 0.5 - 0.5 * Math.cos(this.phase);
    const shaped = Math.pow(normalized, 1.35);
    const amplitudeScale = 0.85 + clamp(arousal, 0, 1) * 0.45;

    out.phase = this.phase;
    out.chestLift = shaped * amplitudeScale;
    // Shoulders follow chest with subtle phase lag
    const shoulderWave = 0.5 - 0.5 * Math.cos(this.phase - 0.35);
    out.shoulderLift = Math.pow(shoulderWave, 1.5) * amplitudeScale * 0.6;
  }
}
