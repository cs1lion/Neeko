import { describe, expect, it } from 'vitest';
import {
  ActiveMomentSchema,
  AvatarCommandSchema,
  DeferredApprovalSchema,
  EmotionMomentTypeSchema,
  EmotionStateSchema,
  InboxEventSchema,
  MoodVectorSchema,
  OutboxMessageSchema,
  TimerSchema,
} from '../index.js';

describe('Emotion schemas', () => {
  it('validates MoodVector boundaries', () => {
    expect(MoodVectorSchema.parse({ valence: -1, arousal: 0, affection: 0 })).toEqual({
      valence: -1,
      arousal: 0,
      affection: 0,
    });
    expect(MoodVectorSchema.parse({ valence: 1, arousal: 1, affection: 1 })).toEqual({
      valence: 1,
      arousal: 1,
      affection: 1,
    });

    expect(() => MoodVectorSchema.parse({ valence: -1.01, arousal: 0.5, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 1.01, arousal: 0.5, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 0, arousal: -0.1, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 0, arousal: 0.5, affection: 1.2 })).toThrow();
  });

  it('validates EmotionMomentType and ActiveMoment expiration ordering', () => {
    for (const type of [
      'late_night_coding',
      'long_time_no_see',
      'milestone_celebration',
      'caught_bluffing',
    ] as const) {
      expect(EmotionMomentTypeSchema.parse(type)).toBe(type);
    }
    expect(() => EmotionMomentTypeSchema.parse('unknown_moment')).toThrow();

    const validMoment = ActiveMomentSchema.parse({
      type: 'late_night_coding',
      triggeredAt: '2026-11-22T15:00:00.000Z',
      expiresAt: '2026-11-22T15:45:00.000Z',
      intensity: 0.8,
      reason: 'Coding past midnight',
    });
    expect(validMoment.type).toBe('late_night_coding');

    // expiresAt <= triggeredAt should fail
    expect(() =>
      ActiveMomentSchema.parse({
        type: 'late_night_coding',
        triggeredAt: '2026-11-22T15:00:00.000Z',
        expiresAt: '2026-11-22T15:00:00.000Z',
        intensity: 0.8,
        reason: 'Invalid expiry',
      }),
    ).toThrow();
  });

  it('validates EmotionState with nullable activeMoment', () => {
    const parsed = EmotionStateSchema.parse({
      baseline: { valence: 0.25, arousal: 0.45, affection: 0.65 },
      current: { valence: 0.3, arousal: 0.5, affection: 0.7 },
      activeMoment: null,
      updatedAt: '2026-11-22T10:00:00.000Z',
    });
    expect(parsed.activeMoment).toBeNull();
  });
});

describe('AvatarCommandSchema', () => {
  it('accepts a valid AvatarCommand and applies defaults', () => {
    const cmd = AvatarCommandSchema.parse({
      expressions: { happy: 0.8, smirk: 0.3 },
      gazeTarget: { mode: 'camera', x: 0, y: 0.1 },
      gesture: 'wave',
      roomLighting: { preset: 'cozy_warm', colorHex: '#ffd1a9', intensity: 0.75 },
      speechLipSync: { active: true, viseme: 'aa', amplitude: 0.6 },
    });

    expect(cmd.expressions.angry).toBe(0);
    expect(cmd.gazeTarget.z).toBe(1);
    expect(cmd.transitionMs).toBe(300);
    expect(cmd.speechLipSync?.viseme).toBe('aa');
  });

  it('rejects invalid expression weights, hex colors, and gaze coordinates', () => {
    expect(() =>
      AvatarCommandSchema.parse({
        expressions: { happy: 1.5 },
        gazeTarget: { mode: 'camera', x: 0, y: 0 },
        gesture: 'idle',
        roomLighting: { preset: 'daylight', colorHex: '#ffffff', intensity: 0.8 },
      }),
    ).toThrow();

    expect(() =>
      AvatarCommandSchema.parse({
        expressions: { happy: 0.5 },
        gazeTarget: { mode: 'camera', x: 0, y: 0 },
        gesture: 'idle',
        roomLighting: { preset: 'daylight', colorHex: 'not-a-hex', intensity: 0.8 },
      }),
    ).toThrow();

    expect(() =>
      AvatarCommandSchema.parse({
        expressions: { happy: 0.5 },
        gazeTarget: { mode: 'camera', x: 2, y: 0 },
        gesture: 'idle',
        roomLighting: { preset: 'daylight', colorHex: '#ffffff', intensity: 0.8 },
      }),
    ).toThrow();
  });
});

describe('Always-On primitive schemas', () => {
  it('validates InboxEventSchema for trusted and untrusted sources', () => {
    const event = InboxEventSchema.parse({
      id: 'evt_001',
      source: 'github',
      idempotencyKey: 'gh:pr:42:opened',
      timestamp: '2026-11-22T10:00:00.000Z',
      trustLevel: 'untrusted',
      payload: { repo: 'neeko', prNumber: 42 },
    });
    expect(event.trustLevel).toBe('untrusted');

    expect(() =>
      InboxEventSchema.parse({
        id: 'evt_002',
        source: 'unknown_source',
        idempotencyKey: 'k',
        timestamp: '2026-11-22T10:00:00.000Z',
        trustLevel: 'trusted',
        payload: {},
      }),
    ).toThrow();

    expect(() =>
      InboxEventSchema.parse({
        id: 'evt_003',
        source: 'user_im',
        idempotencyKey: '',
        timestamp: '2026-11-22T10:00:00.000Z',
        trustLevel: 'trusted',
        payload: {},
      }),
    ).toThrow();
  });

  it('validates TimerSchema discriminated union (follow_up vs schedule)', () => {
    const followUp = TimerSchema.parse({
      id: 'tmr_1',
      kind: 'follow_up',
      label: 'Check if owner went to sleep',
      status: 'pending',
      createdAt: '2026-11-22T15:00:00.000Z',
      fireAt: '2026-11-22T15:30:00.000Z',
    });
    expect(followUp.kind).toBe('follow_up');

    const schedule = TimerSchema.parse({
      id: 'tmr_2',
      kind: 'schedule',
      label: 'Nightly dreaming job',
      status: 'pending',
      createdAt: '2026-11-22T15:00:00.000Z',
      cron: '0 4 * * *',
      timezone: 'Asia/Shanghai',
    });
    expect(schedule.kind).toBe('schedule');

    // follow_up missing fireAt should fail
    expect(() =>
      TimerSchema.parse({
        id: 'tmr_bad',
        kind: 'follow_up',
        label: 'Missing fireAt',
        status: 'pending',
        createdAt: '2026-11-22T15:00:00.000Z',
      }),
    ).toThrow();
  });

  it('validates OutboxMessageSchema', () => {
    const msg = OutboxMessageSchema.parse({
      id: 'out_1',
      channel: 'call_invite',
      priority: 'high',
      content: '都凌晨两点了，还不睡觉？',
      suggestedMoment: 'late_night_coding',
      createdAt: '2026-11-22T18:00:00.000Z',
    });
    expect(msg.channel).toBe('call_invite');
    expect(msg.suggestedMoment).toBe('late_night_coding');

    expect(() =>
      OutboxMessageSchema.parse({
        id: 'out_2',
        channel: 'sms',
        priority: 'normal',
        content: 'Unsupported channel',
        createdAt: '2026-11-22T18:00:00.000Z',
      }),
    ).toThrow();
  });

  it('validates DeferredApprovalSchema', () => {
    const approval = DeferredApprovalSchema.parse({
      id: 'appr_1',
      actionType: 'github.merge_pr',
      target: 'owner/neeko#12',
      summary: 'Merge PR #12 into main',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-11-22T10:00:00.000Z',
      expiresAt: '2026-11-22T12:00:00.000Z',
    });
    expect(approval.status).toBe('pending');

    expect(() =>
      DeferredApprovalSchema.parse({
        id: 'appr_2',
        actionType: 'email.send',
        target: 'someone@example.com',
        summary: 'Send email',
        riskLevel: 'extreme',
        status: 'pending',
        requestedAt: '2026-11-22T10:00:00.000Z',
      }),
    ).toThrow();
  });
});
