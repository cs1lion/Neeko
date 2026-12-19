/**
 * DirectorNet-V1 bridge: map a predicted 3-beat plan onto the runtime inputs
 * that VrmAvatar consumes (`baseMotion`, command expression weights, gaze mode).
 *
 * Pure adapter, zero allocations in steady state beyond the selected-channel
 * expression record. Does not touch the choreography/cue arbitration; callers
 * decide when to apply a director plan (e.g. a new utterance with no guarded
 * cue override).
 */

import type { ExpressionWeights } from '@neeko/protocol';
import type {
  AvatarRuntimeInputs,
  BaseMotionSlot,
  ChoreographyMotionSlot,
  ExpressionChannel,
} from './types.js';
import type { EarDirectiveToken, PerformanceFoleyCategory, PerformanceGazeToken } from '@neeko/protocol';
import {
  predictDirectorV1,
  type DirectorV1Input,
  type DirectorV1Result,
} from './director-net-v1.js';

/** Preset VRM expression keys carried directly by ExpressionWeights; the rest go to `custom`. */
const PRESET_EXPR: ReadonlySet<string> = new Set([
  'happy',
  'angry',
  'sad',
  'relaxed',
  'surprised',
  'neutral',
  'smirk',
  'blush',
  'pout',
]);

/** Transient choreography-only slots that should not overwrite `inputs.baseMotion`. */
const NON_BASE_MOTION_SLOTS: ReadonlySet<string> = new Set(['trip_recover', 'peek']);

export interface DirectorV1Applied {
  readonly result: DirectorV1Result;
  readonly motionSlot: ChoreographyMotionSlot | null;
  readonly expression: ExpressionChannel;
  readonly intensity: number;
  readonly gaze: PerformanceGazeToken;
  readonly ear: EarDirectiveToken;
  readonly foley: PerformanceFoleyCategory | null;
}

function applyExpression(weights: ExpressionWeights, channel: ExpressionChannel, intensity: number): void {
  const mutable = weights as unknown as Record<string, number | undefined>;
  for (const key of PRESET_EXPR) {
    mutable[key] = 0;
  }
  weights.custom = {};
  if (PRESET_EXPR.has(channel)) {
    mutable[channel] = intensity;
    return;
  }
  weights.custom = { [channel]: intensity };
}

/** Write the main beat of a DirectorV1 plan onto the runtime inputs in place. */
export function applyDirectorV1ToInputs(
  inputs: AvatarRuntimeInputs,
  result: DirectorV1Result,
): DirectorV1Applied {
  const main = result.beats[1];
  if (main.motionSlot !== null && !NON_BASE_MOTION_SLOTS.has(main.motionSlot)) {
    inputs.baseMotion = main.motionSlot as BaseMotionSlot;
  }
  applyExpression(inputs.command.expressions, main.expression, main.intensity);
  inputs.command.gazeTarget.mode = main.gaze;
  return {
    result,
    motionSlot: main.motionSlot,
    expression: main.expression,
    intensity: main.intensity,
    gaze: main.gaze,
    ear: main.ear,
    foley: main.foley,
  };
}

/** Predict a DirectorV1 plan and apply its main beat to the runtime inputs. */
export function predictAndApplyDirectorV1(
  inputs: AvatarRuntimeInputs,
  input: DirectorV1Input,
): DirectorV1Applied {
  const result = predictDirectorV1(input);
  return applyDirectorV1ToInputs(inputs, result);
}
