import type { ExpressionWeights } from '@neeko/protocol';
import { clamp } from './math.js';
import type { ExpressionStateMap } from './types.js';

export function createZeroExpressionStateMap(): ExpressionStateMap {
  return {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    neutral: 0,
    blink: 0,
    blinkLeft: 0,
    blinkRight: 0,
    blush: 0,
    pout: 0,
    smirk: 0,
  };
}

/**
 * Writes protocol `ExpressionWeights` into a pre-allocated logical target map.
 */
export function writeProtocolExpressionTargets(
  source: ExpressionWeights,
  pokeBlushPulse: number,
  out: ExpressionStateMap,
): void {
  out.happy = clamp(source.happy, 0, 1);
  out.angry = clamp(source.angry, 0, 1);
  out.sad = clamp(source.sad, 0, 1);
  out.relaxed = clamp(source.relaxed, 0, 1);
  out.surprised = clamp(source.surprised, 0, 1);
  out.neutral = clamp(source.neutral, 0, 1);
  out.blink = clamp(source.blink ?? 0, 0, 1);
  out.blinkLeft = clamp(source.winkLeft ?? 0, 0, 1);
  out.blinkRight = clamp(source.winkRight ?? 0, 0, 1);
  out.blush = clamp((source.blush ?? 0) + pokeBlushPulse * 0.55, 0, 1);
  out.pout = clamp(source.pout ?? 0, 0, 1);
  out.smirk = clamp(source.smirk ?? 0, 0, 1);
}
