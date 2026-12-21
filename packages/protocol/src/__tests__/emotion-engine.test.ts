import { describe, expect, it } from 'vitest';
import {
  AvatarCommandSchema,
  createInitialEmotionState,
  decayMood,
  DEFAULT_MOOD_BASELINE,
  emotionToAvatarHint,
  evaluateEmotionMoment,
  type EmotionState,
} from '../index.js';

const BASE_TIME = '2026-11-22T10:00:00.000Z';

describe('decayMood', () => {
  it('smoothly decays mood toward baseline without mutating input state', () => {
    const excited: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.95, arousal: 0.95, affection: 0.95 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };

    const after30 = decayMood(excited, 30);
    const after180 = decayMood(excited, 180);

    // Input remains unmutated
    expect(excited.current.valence).toBe(0.95);

    // Monotonic approach toward baseline
    expect(after30.current.valence).toBeLessThan(excited.current.valence);
    expect(after30.current.valence).toBeGreaterThan(after180.current.valence);
    expect(after180.current.valence).toBeGreaterThan(DEFAULT_MOOD_BASELINE.valence);

    expect(after30.current.arousal).toBeLessThan(excited.current.arousal);
    expect(after180.current.arousal).toBeGreaterThan(DEFAULT_MOOD_BASELINE.arousal);
    expect(after30.updatedAt).toBe('2026-11-22T10:30:00.000Z');
  });

  it('preserves activeMoment before expiry and clears it once expired', () => {
    const withMoment: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.85, arousal: 0.9, affection: 0.8 },
      activeMoment: {
        type: 'milestone_celebration',
        triggeredAt: BASE_TIME,
        expiresAt: '2026-11-22T11:00:00.000Z',
        intensity: 0.9,
        reason: 'Shipped Task 1',
      },
      updatedAt: BASE_TIME,
    };

    const stillActive = decayMood(withMoment, 30);
    expect(stillActive.activeMoment?.type).toBe('milestone_celebration');

    const expired = decayMood(withMoment, 60);
    expect(expired.activeMoment).toBeNull();
  });

  it('handles zero or negative elapsedMinutes safely', () => {
    const state = createInitialEmotionState(BASE_TIME);
    const same = decayMood(state, 0);
    const neg = decayMood(state, -15);
    expect(same.current).toEqual(state.current);
    expect(neg.updatedAt).toBe(BASE_TIME);
  });
});

describe('evaluateEmotionMoment', () => {
  it('triggers late_night_coding only during late hours with >= 60 min coding', () => {
    const initial = createInitialEmotionState(BASE_TIME);

    // Daytime should NOT trigger
    const daytime = evaluateEmotionMoment(initial, {
      kind: 'late_night_coding',
      localHour: 14,
      codingDurationMinutes: 120,
      nowIso: '2026-11-22T10:05:00.000Z',
    });
    expect(daytime.activeMoment).toBeNull();

    // Late night but too short should NOT trigger
    const tooShort = evaluateEmotionMoment(initial, {
      kind: 'late_night_coding',
      localHour: 2,
      codingDurationMinutes: 30,
      nowIso: '2026-11-22T18:00:00.000Z',
    });
    expect(tooShort.activeMoment).toBeNull();

    // Late night + >= 60 min triggers
    const triggered = evaluateEmotionMoment(initial, {
      kind: 'late_night_coding',
      localHour: 2,
      codingDurationMinutes: 95,
      nowIso: '2026-11-22T18:00:00.000Z',
    });
    expect(triggered.activeMoment?.type).toBe('late_night_coding');
    expect(triggered.current.affection).toBeGreaterThan(initial.current.affection);
    expect(triggered.current.arousal).toBeLessThan(initial.current.arousal);
    expect(triggered.current.arousal).toBeLessThanOrEqual(0.4);
  });

  it('triggers long_time_no_see when hoursSinceLastContact >= 48', () => {
    const initial = createInitialEmotionState(BASE_TIME);

    const recent = evaluateEmotionMoment(initial, {
      kind: 'long_time_no_see',
      hoursSinceLastContact: 12,
      nowIso: '2026-11-22T22:00:00.000Z',
    });
    expect(recent.activeMoment).toBeNull();

    const sulk = evaluateEmotionMoment(initial, {
      kind: 'long_time_no_see',
      hoursSinceLastContact: 72,
      nowIso: '2026-11-25T10:00:00.000Z',
    });
    expect(sulk.activeMoment?.type).toBe('long_time_no_see');
    expect(sulk.current.valence).toBeLessThan(initial.current.valence);
    expect(sulk.current.affection).toBeGreaterThan(initial.current.affection);
  });

  it('triggers milestone_celebration when significance >= 0.6', () => {
    const initial = createInitialEmotionState(BASE_TIME);

    const minor = evaluateEmotionMoment(initial, {
      kind: 'milestone_celebration',
      milestoneTitle: 'Fixed a typo',
      significance: 0.2,
      nowIso: '2026-11-22T10:10:00.000Z',
    });
    expect(minor.activeMoment).toBeNull();

    const major = evaluateEmotionMoment(initial, {
      kind: 'milestone_celebration',
      milestoneTitle: 'Neeko Phase 1 Genesis Complete',
      significance: 0.9,
      nowIso: '2026-11-22T10:15:00.000Z',
    });
    expect(major.activeMoment?.type).toBe('milestone_celebration');
    expect(major.current.valence).toBeGreaterThan(initial.current.valence);
    expect(major.current.valence).toBeLessThan(1);
    expect(major.current.arousal).toBeGreaterThan(initial.current.arousal);
    expect(major.current.arousal).toBeLessThan(1);
  });

  it('triggers caught_bluffing when severity >= 0.3', () => {
    const initial = createInitialEmotionState(BASE_TIME);

    const mild = evaluateEmotionMoment(initial, {
      kind: 'caught_bluffing',
      severity: 0.1,
      nowIso: '2026-11-22T10:10:00.000Z',
    });
    expect(mild.activeMoment).toBeNull();

    const busted = evaluateEmotionMoment(initial, {
      kind: 'caught_bluffing',
      severity: 0.7,
      context: 'Guessed the wrong HTTP status code',
      nowIso: '2026-11-22T10:15:00.000Z',
    });
    expect(busted.activeMoment?.type).toBe('caught_bluffing');
    expect(busted.current.valence).toBeLessThan(initial.current.valence);
    expect(busted.current.arousal).toBeGreaterThan(initial.current.arousal);
  });
});

describe('emotionToAvatarHint', () => {
  it('maps each of the 4 active Moments to distinct schema-valid AvatarCommands', () => {
    const base = createInitialEmotionState(BASE_TIME);

    const lateNight = evaluateEmotionMoment(base, {
      kind: 'late_night_coding',
      localHour: 1,
      codingDurationMinutes: 90,
      nowIso: BASE_TIME,
    });
    const lateNightCmd = emotionToAvatarHint(lateNight);
    expect(AvatarCommandSchema.parse(lateNightCmd)).toEqual(lateNightCmd);
    expect(lateNightCmd.roomLighting.preset).toBe('late_night_desk');
    expect(lateNightCmd.gesture).toBe('nod');

    const longTime = evaluateEmotionMoment(base, {
      kind: 'long_time_no_see',
      hoursSinceLastContact: 60,
      nowIso: BASE_TIME,
    });
    const longTimeCmd = emotionToAvatarHint(longTime);
    expect(AvatarCommandSchema.parse(longTimeCmd)).toEqual(longTimeCmd);
    expect(longTimeCmd.roomLighting.preset).toBe('dim_sulk');
    expect(longTimeCmd.gazeTarget.mode).toBe('avoid');
    expect(longTimeCmd.expressions.pout).toBeGreaterThan(0.4);

    const milestone = evaluateEmotionMoment(base, {
      kind: 'milestone_celebration',
      milestoneTitle: 'First 3D Render',
      significance: 0.85,
      nowIso: BASE_TIME,
    });
    const milestoneCmd = emotionToAvatarHint(milestone);
    expect(AvatarCommandSchema.parse(milestoneCmd)).toEqual(milestoneCmd);
    expect(milestoneCmd.roomLighting.preset).toBe('neon_celebration');
    expect(milestoneCmd.gesture).toBe('cheer');
    expect(milestoneCmd.expressions.happy).toBeGreaterThan(0.9);

    const bluff = evaluateEmotionMoment(base, {
      kind: 'caught_bluffing',
      severity: 0.8,
      nowIso: BASE_TIME,
    });
    const bluffCmd = emotionToAvatarHint(bluff);
    expect(AvatarCommandSchema.parse(bluffCmd)).toEqual(bluffCmd);
    expect(bluffCmd.gesture).toBe('flustered');
    expect(bluffCmd.gazeTarget.mode).toBe('avoid');
    expect(bluffCmd.expressions.blush).toBeGreaterThan(0.5);
  });

  it('maps continuous MoodVector smoothly when no Moment is active', () => {
    const cozyState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.7, arousal: 0.8, affection: 0.85 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    const cozyCmd = emotionToAvatarHint(cozyState);
    expect(AvatarCommandSchema.parse(cozyCmd)).toEqual(cozyCmd);
    expect(cozyCmd.roomLighting.preset).toBe('cozy_warm');
    expect(cozyCmd.gesture).toBe('wave');
    expect(cozyCmd.expressions.happy).toBe(0.7);
    expect(cozyCmd.expressions.blush).toBe(0.25);

    const lowState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: -0.5, arousal: 0.3, affection: 0.5 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    const lowCmd = emotionToAvatarHint(lowState);
    expect(AvatarCommandSchema.parse(lowCmd)).toEqual(lowCmd);
    expect(lowCmd.roomLighting.preset).toBe('dim_sulk');
    expect(lowCmd.gazeTarget.mode).toBe('wander');
    expect(lowCmd.expressions.sad).toBeGreaterThan(0.3);
  });

  it('selects bounce_happy / bow_grateful / think / idle from the continuous mood vector', () => {
    const bounceState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.7, arousal: 0.6, affection: 0.6 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    expect(emotionToAvatarHint(bounceState).gesture).toBe('bounce_happy');

    const bowState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.5, arousal: 0.3, affection: 0.85 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    expect(emotionToAvatarHint(bowState).gesture).toBe('bow_grateful');

    const thinkState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: -0.5, arousal: 0.3, affection: 0.5 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    expect(emotionToAvatarHint(thinkState).gesture).toBe('think');

    const idleState: EmotionState = {
      baseline: { ...DEFAULT_MOOD_BASELINE },
      current: { valence: 0.1, arousal: 0.2, affection: 0.2 },
      activeMoment: null,
      updatedAt: BASE_TIME,
    };
    expect(emotionToAvatarHint(idleState).gesture).toBe('idle');
  });
});
