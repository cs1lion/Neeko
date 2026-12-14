import { z } from 'zod';
import { AvatarCommandSchema, type AvatarCommand } from './avatar.js';
import type { ActiveMoment, EmotionState, MoodVector } from './emotion.js';

/** Default personality baseline for Neeko: playful, upbeat, warm underneath. */
export const DEFAULT_MOOD_BASELINE: Readonly<MoodVector> = {
  valence: 0.25,
  arousal: 0.45,
  affection: 0.65,
};

/** Exponential decay time constant (minutes). */
export const MOOD_DECAY_TAU_MINUTES = 60;

export const EmotionSignalSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('late_night_coding'),
    localHour: z.number().int().min(0).max(23),
    codingDurationMinutes: z.number().min(0),
    nowIso: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('long_time_no_see'),
    hoursSinceLastContact: z.number().min(0),
    nowIso: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('milestone_celebration'),
    milestoneTitle: z.string().min(1),
    significance: z.number().min(0).max(1),
    nowIso: z.string().datetime(),
  }),
  z.object({
    kind: z.literal('caught_bluffing'),
    severity: z.number().min(0).max(1),
    context: z.string().min(1).optional(),
    nowIso: z.string().datetime(),
  }),
]);
export type EmotionSignal = z.infer<typeof EmotionSignalSchema>;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function addMinutesIso(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

export function isMomentExpired(moment: ActiveMoment, nowMs: number): boolean {
  return nowMs >= Date.parse(moment.expiresAt);
}

/**
 * Helper to create a fresh initial EmotionState anchored at `nowIso`.
 */
export function createInitialEmotionState(
  nowIso: string,
  baseline: MoodVector = DEFAULT_MOOD_BASELINE,
): EmotionState {
  return {
    baseline: { ...baseline },
    current: { ...baseline },
    activeMoment: null,
    updatedAt: nowIso,
  };
}

/**
 * Smoothly decays `state.current` toward `state.baseline` over `elapsedMinutes`
 * using exponential decay, and automatically clears an expired `activeMoment`.
 */
export function decayMood(state: EmotionState, elapsedMinutes: number): EmotionState {
  const safeMinutes = Math.max(0, elapsedMinutes);
  const nextTimestampMs = Date.parse(state.updatedAt) + safeMinutes * 60_000;
  const nextUpdatedAt = new Date(nextTimestampMs).toISOString();

  const activeMoment =
    state.activeMoment && isMomentExpired(state.activeMoment, nextTimestampMs)
      ? null
      : state.activeMoment
        ? { ...state.activeMoment }
        : null;

  if (safeMinutes === 0) {
    return {
      baseline: { ...state.baseline },
      current: { ...state.current },
      activeMoment,
      updatedAt: nextUpdatedAt,
    };
  }

  const factor = Math.exp(-safeMinutes / MOOD_DECAY_TAU_MINUTES);
  const decayChannel = (current: number, baseline: number, min: number, max: number): number =>
    round4(clamp(baseline + (current - baseline) * factor, min, max));

  return {
    baseline: { ...state.baseline },
    current: {
      valence: decayChannel(state.current.valence, state.baseline.valence, -1, 1),
      arousal: decayChannel(state.current.arousal, state.baseline.arousal, 0, 1),
      affection: decayChannel(state.current.affection, state.baseline.affection, 0, 1),
    },
    activeMoment,
    updatedAt: nextUpdatedAt,
  };
}

export const AffectDeltaSchema = z.object({
  dValence: z.number().finite().default(0),
  dArousal: z.number().finite().default(0),
  dAffection: z.number().finite().default(0),
});
export type AffectDelta = z.infer<typeof AffectDeltaSchema>;

export const AffectStimulusSchema = z.object({
  affectDelta: AffectDeltaSchema.optional(),
  turnTainted: z.boolean().optional(),
});
export type AffectStimulus = z.infer<typeof AffectStimulusSchema>;

const MOOD_BOUNDS = {
  valence: { min: -1, max: 1 },
  arousal: { min: 0, max: 1 },
  affection: { min: 0, max: 1 },
} as const;

function sanitizeMoodVector(
  candidate: Partial<MoodVector> | undefined,
  fallback: MoodVector,
): MoodVector {
  const pick = (key: keyof MoodVector): number => {
    const value = candidate?.[key];
    const fallbackValue = Number.isFinite(fallback[key])
      ? fallback[key]
      : DEFAULT_MOOD_BASELINE[key];
    const safe = typeof value === 'number' && Number.isFinite(value) ? value : fallbackValue;
    return round4(clamp(safe, MOOD_BOUNDS[key].min, MOOD_BOUNDS[key].max));
  };
  return {
    valence: pick('valence'),
    arousal: pick('arousal'),
    affection: pick('affection'),
  };
}

function applyDampedDimension(
  current: number,
  delta: number,
  bounds: { readonly min: number; readonly max: number },
): number {
  const span = bounds.max - bounds.min;
  const safeCurrent = clamp(current, bounds.min, bounds.max);
  const u = clamp((safeCurrent - bounds.min) / span, 0, 1);
  const effective = delta > 0 ? delta * (1 - u) : delta < 0 ? delta * u : 0;
  const next = clamp(safeCurrent + effective, bounds.min, bounds.max);
  const rounded = round4(next);
  return clamp(Object.is(rounded, -0) ? 0 : rounded, bounds.min, bounds.max);
}

/**
 * M2.1 nonlinear boundary-damped affective appraisal.
 *
 * - Hard-clamps each raw delta to [-0.20, +0.20].
 * - Damping: Δeff = Δ·(1-u) for Δ>0, Δ·u for Δ<0 (u normalized in [0,1]).
 * - Taint firewall: on `turnTainted === true`, external-influenced appraisals
 *   can never raise valence/affection, and all dimensions are tightly bounded
 *   to prevent slow PUA drift (valence ∈ [-0.05, 0], arousal ∈ [-0.05, 0.05],
 *   affection ∈ [-0.05, 0]).
 * - Non-finite / out-of-range persisted state is repaired fail-closed.
 */
export function applyAffectiveAppraisal(
  state: EmotionState,
  rawStimulus: AffectStimulus,
): EmotionState {
  const safeBaseline = sanitizeMoodVector(state.baseline, DEFAULT_MOOD_BASELINE);
  const safeCurrent = sanitizeMoodVector(state.current, safeBaseline);
  const parsed = AffectStimulusSchema.safeParse(rawStimulus);
  const base: EmotionState = {
    baseline: safeBaseline,
    current: safeCurrent,
    activeMoment: state.activeMoment ? { ...state.activeMoment } : null,
    updatedAt: state.updatedAt,
  };
  if (!parsed.success || !parsed.data.affectDelta) {
    return base;
  }

  const turnTainted = parsed.data.turnTainted === true;
  let dValence = clamp(parsed.data.affectDelta.dValence, -0.2, 0.2);
  let dArousal = clamp(parsed.data.affectDelta.dArousal, -0.2, 0.2);
  let dAffection = clamp(parsed.data.affectDelta.dAffection, -0.2, 0.2);
  if (turnTainted) {
    dValence = clamp(dValence, -0.05, 0);
    dArousal = clamp(dArousal, -0.05, 0.05);
    dAffection = clamp(dAffection, -0.05, 0);
  }

  return {
    ...base,
    current: {
      valence: applyDampedDimension(safeCurrent.valence, dValence, MOOD_BOUNDS.valence),
      arousal: applyDampedDimension(safeCurrent.arousal, dArousal, MOOD_BOUNDS.arousal),
      affection: applyDampedDimension(safeCurrent.affection, dAffection, MOOD_BOUNDS.affection),
    },
  };
}

/**
 * Deterministically evaluates an external/internal signal against Neeko's
 * Emotion Moment thresholds and returns the updated EmotionState.
 */
export function evaluateEmotionMoment(
  state: EmotionState,
  rawSignal: EmotionSignal,
): EmotionState {
  const signal = EmotionSignalSchema.parse(rawSignal);
  const nowMs = Date.parse(signal.nowIso);

  const retainedMoment =
    state.activeMoment && !isMomentExpired(state.activeMoment, nowMs)
      ? { ...state.activeMoment }
      : null;

  const baseResult: EmotionState = {
    baseline: { ...state.baseline },
    current: { ...state.current },
    activeMoment: retainedMoment,
    updatedAt: signal.nowIso,
  };

  switch (signal.kind) {
    case 'late_night_coding': {
      const isLateNight = signal.localHour >= 23 || signal.localHour < 5;
      if (!isLateNight || signal.codingDurationMinutes < 60) {
        return baseResult;
      }
      const intensity = round4(
        clamp(0.55 + Math.min(signal.codingDurationMinutes - 60, 180) / 400, 0.55, 1),
      );
      return {
        ...baseResult,
        current: {
          valence: round4(clamp(state.current.valence * 0.5 + 0.15, -1, 1)),
          arousal: round4(clamp(Math.min(state.current.arousal, 0.35), 0, 1)),
          affection: round4(clamp(state.current.affection + 0.2, 0, 1)),
        },
        activeMoment: {
          type: 'late_night_coding',
          triggeredAt: signal.nowIso,
          expiresAt: addMinutesIso(signal.nowIso, 45),
          intensity,
          reason: `Late-night coding session (${signal.codingDurationMinutes} min at ${signal.localHour}:00)`,
        },
      };
    }

    case 'long_time_no_see': {
      if (signal.hoursSinceLastContact < 48) {
        return baseResult;
      }
      const intensity = round4(
        clamp(0.5 + Math.min(signal.hoursSinceLastContact - 48, 120) / 240, 0.5, 1),
      );
      return {
        ...baseResult,
        current: {
          valence: round4(clamp(-0.25 - 0.15 * intensity, -1, 1)),
          arousal: round4(clamp(0.45 + 0.15 * intensity, 0, 1)),
          affection: round4(clamp(state.current.affection + 0.1, 0, 1)),
        },
        activeMoment: {
          type: 'long_time_no_see',
          triggeredAt: signal.nowIso,
          expiresAt: addMinutesIso(signal.nowIso, 60),
          intensity,
          reason: `No interaction for ${signal.hoursSinceLastContact} hours`,
        },
      };
    }

    case 'milestone_celebration': {
      if (signal.significance < 0.6) {
        return baseResult;
      }
      const intensity = round4(clamp(signal.significance, 0.6, 1));
      return {
        ...baseResult,
        current: {
          valence: round4(clamp(0.7 + 0.3 * intensity, -1, 1)),
          arousal: round4(clamp(0.75 + 0.25 * intensity, 0, 1)),
          affection: round4(clamp(state.current.affection + 0.15, 0, 1)),
        },
        activeMoment: {
          type: 'milestone_celebration',
          triggeredAt: signal.nowIso,
          expiresAt: addMinutesIso(signal.nowIso, 60),
          intensity,
          reason: `Milestone achieved: ${signal.milestoneTitle}`,
        },
      };
    }

    case 'caught_bluffing': {
      if (signal.severity < 0.3) {
        return baseResult;
      }
      const intensity = round4(clamp(0.4 + signal.severity * 0.6, 0.4, 1));
      return {
        ...baseResult,
        current: {
          valence: round4(clamp(-0.15 - 0.25 * signal.severity, -1, 1)),
          arousal: round4(clamp(0.65 + 0.25 * signal.severity, 0, 1)),
          affection: round4(clamp(state.current.affection, 0, 1)),
        },
        activeMoment: {
          type: 'caught_bluffing',
          triggeredAt: signal.nowIso,
          expiresAt: addMinutesIso(signal.nowIso, 25),
          intensity,
          reason: signal.context ? `Caught bluffing: ${signal.context}` : 'Caught bluffing',
        },
      };
    }
  }
}

/**
 * Maps Neeko's current EmotionState (and any active Moment) into a default
 * schema-validated 3D AvatarCommand (expressions, gaze, gesture, room lighting).
 */
export function emotionToAvatarHint(state: EmotionState, nowMs?: number): AvatarCommand {
  const idleLipSync = { active: false, viseme: 'sil' as const, amplitude: 0 };
  const effectiveNowMs = nowMs ?? Date.parse(state.updatedAt);

  if (
    state.activeMoment &&
    !isMomentExpired(state.activeMoment, Number.isFinite(effectiveNowMs) ? effectiveNowMs : Date.now())
  ) {
    const scale = state.activeMoment.intensity;
    switch (state.activeMoment.type) {
      case 'late_night_coding':
        return AvatarCommandSchema.parse({
          expressions: {
            happy: round4(0.2 * scale),
            angry: 0,
            sad: round4(0.15 * scale),
            relaxed: round4(0.6 * scale),
            surprised: 0,
            neutral: round4(1 - 0.5 * scale),
            blush: round4(0.15 * scale),
          },
          gazeTarget: { mode: 'camera', x: 0, y: 0.05, z: 1 },
          gesture: 'nod',
          roomLighting: {
            preset: 'late_night_desk',
            colorHex: '#ffbe76',
            intensity: 0.45,
            ambientColorHex: '#1e2746',
          },
          speechLipSync: idleLipSync,
          transitionMs: 600,
        });

      case 'long_time_no_see':
        return AvatarCommandSchema.parse({
          expressions: {
            happy: 0,
            angry: round4(0.25 * scale),
            sad: round4(0.35 * scale),
            relaxed: 0,
            surprised: 0,
            neutral: 0.2,
            pout: round4(0.85 * scale),
            blush: round4(0.25 * scale),
          },
          gazeTarget: { mode: 'avoid', x: -0.45, y: -0.1, z: 1.2 },
          gesture: 'shrug',
          roomLighting: {
            preset: 'dim_sulk',
            colorHex: '#7c83db',
            intensity: 0.4,
            ambientColorHex: '#25263d',
          },
          speechLipSync: idleLipSync,
          transitionMs: 450,
        });

      case 'milestone_celebration':
        return AvatarCommandSchema.parse({
          expressions: {
            happy: round4(clamp(0.75 + 0.25 * scale, 0, 1)),
            angry: 0,
            sad: 0,
            relaxed: 0.1,
            surprised: round4(0.35 * scale),
            neutral: 0,
            blush: round4(0.3 * scale),
          },
          gazeTarget: { mode: 'camera', x: 0, y: 0.1, z: 0.9 },
          gesture: 'cheer',
          roomLighting: {
            preset: 'neon_celebration',
            colorHex: '#ff6bcb',
            intensity: 0.9,
            ambientColorHex: '#2d1b69',
          },
          speechLipSync: idleLipSync,
          transitionMs: 250,
        });

      case 'caught_bluffing':
        return AvatarCommandSchema.parse({
          expressions: {
            happy: 0,
            angry: round4(0.2 * scale),
            sad: 0,
            relaxed: 0,
            surprised: round4(0.55 * scale),
            neutral: 0.15,
            blush: round4(0.7 * scale),
            smirk: round4(0.15 * scale),
          },
          gazeTarget: { mode: 'avoid', x: 0.55, y: 0.2, z: 1.1 },
          gesture: 'flustered',
          roomLighting: {
            preset: 'sunset',
            colorHex: '#ff8a5b',
            intensity: 0.65,
            ambientColorHex: '#3b2437',
          },
          speechLipSync: idleLipSync,
          transitionMs: 200,
        });
    }
  }

  // Fallback: map continuous MoodVector without an active Moment
  const { valence, arousal, affection } = state.current;
  const happy = valence > 0 ? round4(clamp(valence, 0, 1)) : 0;
  const sad = valence < 0 ? round4(clamp(-valence * 0.75, 0, 1)) : 0;
  const angry = valence < -0.4 && arousal > 0.6 ? round4(clamp((-valence - 0.4) * arousal, 0, 1)) : 0;
  const relaxed = valence >= 0 && arousal < 0.45 ? round4(clamp((0.45 - arousal) * 1.6, 0, 1)) : 0;
  const surprised = arousal > 0.8 ? round4(clamp((arousal - 0.8) * 3, 0, 1)) : 0;
  const neutral = round4(clamp(1 - Math.max(happy, sad, angry, surprised), 0, 1));

  const gesture =
    valence >= 0.6 && arousal >= 0.7
      ? 'wave'
      : valence <= -0.35
        ? 'think'
        : 'idle';

  const roomLighting =
    valence >= 0.4 && affection >= 0.6
      ? {
          preset: 'cozy_warm' as const,
          colorHex: '#ffd1a9',
          intensity: 0.75,
          ambientColorHex: '#3d2c2e',
        }
      : valence <= -0.3
        ? {
            preset: 'dim_sulk' as const,
            colorHex: '#8a94c8',
            intensity: 0.45,
            ambientColorHex: '#23263a',
          }
        : {
            preset: 'daylight' as const,
            colorHex: '#fff4e6',
            intensity: 0.8,
            ambientColorHex: '#cfe0f5',
          };

  return AvatarCommandSchema.parse({
    expressions: {
      happy,
      angry,
      sad,
      relaxed,
      surprised,
      neutral,
      smirk: valence > 0.15 && valence < 0.55 ? 0.2 : undefined,
      blush: affection >= 0.8 ? 0.25 : undefined,
    },
    gazeTarget: {
      mode: valence < -0.4 ? 'wander' : 'camera',
      x: 0,
      y: 0,
      z: 1,
    },
    gesture,
    roomLighting,
    speechLipSync: idleLipSync,
    transitionMs: 350,
  });
}
