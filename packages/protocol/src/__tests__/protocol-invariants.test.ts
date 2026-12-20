import { describe, expect, it } from 'vitest';
import {
  ActiveMomentSchema,
  ApprovalDecisionSchema,
  ApprovalStatusSchema,
  AvatarCommandSchema,
  BrainCooldownError,
  BrainDeltaEventSchema,
  BrainEnvReadySchema,
  BrainEventPushBatchSchema,
  BrainWakeStatusSchema,
  ClientToServerMessageSchema,
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT,
  DeferredApprovalSchema,
  DeskBriefResponseSchema,
  EmailMessageDetailSchema,
  EmailProxySendRequestSchema,
  emotionToAvatarHint,
  InboxEventSchema,
  InboxEventSourceSchema,
  mapWmoCodeToWeatherCondition,
  MoodVectorSchema,
  OutboxMessageSchema,
  PROTOCOL_VERSION,
  RoomAmbientStateSchema,
  RoomBlueprintSchema,
  RoomWeatherStateSchema,
  ServerToClientMessageSchema,
  SessionSnapshotSchema,
  TimerSchema,
  ToolActivityStateSchema,
  VoiceCallSummaryPayloadSchema,
  VoiceClientMessageSchema,
  VoiceContextSnapshotSchema,
  VoiceServerMessageSchema,
  type BrainWakeController,
  type ChannelAdapter,
} from '../index.js';

describe('Protocol Custom Refinements & Core Invariants', () => {
  it('enforces MoodVector bounds and ActiveMoment expiresAt > triggeredAt ordering', () => {
    expect(MoodVectorSchema.parse({ valence: -1, arousal: 0, affection: 1 })).toEqual({
      valence: -1,
      arousal: 0,
      affection: 1,
    });
    expect(() => MoodVectorSchema.parse({ valence: -1.01, arousal: 0.5, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 1.01, arousal: 0.5, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 0, arousal: -0.1, affection: 0.5 })).toThrow();
    expect(() => MoodVectorSchema.parse({ valence: 0, arousal: 0.5, affection: 1.2 })).toThrow();

    const validMoment = ActiveMomentSchema.parse({
      type: 'late_night_coding',
      triggeredAt: '2026-11-22T15:00:00.000Z',
      expiresAt: '2026-11-22T15:45:00.000Z',
      intensity: 0.8,
      reason: 'Coding past midnight',
    });
    expect(validMoment.type).toBe('late_night_coding');

    // expiresAt <= triggeredAt refinement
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

  it('applies AvatarCommand defaults and rejects invalid expression weights, hex colors, and gaze coords', () => {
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

  it('enforces TimerSchema discriminated union (follow_up requires fireAt) and InboxEvent/Outbox invariants', () => {
    expect(
      TimerSchema.parse({
        id: 'tmr_1',
        kind: 'follow_up',
        label: 'Check if owner went to sleep',
        status: 'pending',
        createdAt: '2026-11-22T15:00:00.000Z',
        fireAt: '2026-11-22T15:30:00.000Z',
      }).kind,
    ).toBe('follow_up');

    expect(() =>
      TimerSchema.parse({
        id: 'tmr_bad',
        kind: 'follow_up',
        label: 'Missing fireAt',
        status: 'pending',
        createdAt: '2026-11-22T15:00:00.000Z',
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

  it('splits ApprovalDecision from 6-state ApprovalStatus and restricts ClientToServer call.response', () => {
    expect(ApprovalDecisionSchema.parse('approved')).toBe('approved');
    expect(() => ApprovalDecisionSchema.parse('executing')).toThrow();
    for (const status of [
      'pending',
      'executing',
      'executed',
      'rejected',
      'expired',
      'failed',
    ] as const) {
      expect(ApprovalStatusSchema.parse(status)).toBe(status);
    }

    const failed = DeferredApprovalSchema.parse({
      id: 'appr_fail_1',
      actionType: 'email.send',
      target: 'boss@example.com',
      summary: 'Send update',
      riskLevel: 'medium',
      status: 'failed',
      requestedAt: '2026-11-22T10:00:00.000Z',
      resolvedAt: '2026-11-22T10:02:00.000Z',
      executionError: 'interrupted_during_execution',
    });
    expect(failed.executionError).toBe('interrupted_during_execution');

    // Slice M-3: takeoverUrl strict allowlist (https://box.simular.ai/... ONLY)
    const withTakeover = DeferredApprovalSchema.parse({
      id: 'appr_simular_2fa',
      actionType: 'mcp_host.approve',
      target: 'kling.kuaishou.com',
      summary: 'Scan QR in Simular Box Live View',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-12-20T10:00:00.000Z',
      takeoverUrl: 'https://box.simular.ai/sessions/abc-123/live?view=qr',
    });
    expect(withTakeover.takeoverUrl).toBe('https://box.simular.ai/sessions/abc-123/live?view=qr');

    for (const badUrl of [
      'http://box.simular.ai/sessions/abc',
      'https://evil.com/box.simular.ai/live',
      'https://box.simular.ai.evil.com/live',
      'https://mcp.box.simular.ai/mcp',
      'https://simular.ai/live',
      'https://box.simular.ai:8443/live',
      'https://user:pass@box.simular.ai/live',
      'https://box.simular.ai\\@evil.com/live',
      'javascript:alert(1)',
      'data:text/html,<h1>phish</h1>',
      ' https://box.simular.ai/live',
    ]) {
      expect(() =>
        DeferredApprovalSchema.parse({
          id: 'appr_bad_takeover',
          actionType: 'mcp_host.approve',
          target: 'kling.kuaishou.com',
          summary: 'Bad takeover url',
          riskLevel: 'high',
          status: 'pending',
          requestedAt: '2026-12-20T10:00:00.000Z',
          takeoverUrl: badUrl,
        }),
      ).toThrow();
    }

    expect(() =>
      ClientToServerMessageSchema.parse({
        type: 'call.response',
        protocolVersion: PROTOCOL_VERSION,
        callId: 'call_1',
        outcome: 'missed',
      }),
    ).toThrow();

    const batch = BrainEventPushBatchSchema.parse({
      events: [
        {
          kind: 'call.resolved',
          callId: 'call_1',
          outcome: 'missed',
          timestamp: '2026-11-22T18:00:30.000Z',
        },
      ],
    });
    expect(batch.events).toHaveLength(1);

    const clock = createFixedClock('2026-11-22T02:00:00.000Z');
    clock.advanceMs(30_000);
    expect(clock.nowIso()).toBe('2026-11-22T02:00:30.000Z');
  });
});

describe('Strict Security & Proxy Schemas', () => {
  it('enforces boolean-only strict BrainEnvReadySchema (never leaks raw secret strings)', () => {
    const envReady = BrainEnvReadySchema.parse({
      llmKeyPresent: true,
      githubTokenPresent: true,
      soulLoaded: true,
    });
    expect(envReady.llmKeyPresent).toBe(true);

    expect(() =>
      BrainEnvReadySchema.parse({
        llmKeyPresent: 'ibsec_should_not_leak',
        githubTokenPresent: true,
        soulLoaded: true,
      }),
    ).toThrow();

    expect(() =>
      BrainEnvReadySchema.parse({
        llmKeyPresent: true,
        githubTokenPresent: true,
        soulLoaded: true,
        rawSecret: 'nope',
      }),
    ).toThrow();
  });

  it('enforces EmailProxySendRequest approvalId, 1..3 recipients, strict no-attachments, and 8192-char detail limit', () => {
    const summary = {
      uid: 101,
      messageId: '<msg-101@example.com>',
      from: 'vip@example.com',
      to: ['owner@example.com'],
      subject: 'Release check',
      date: '2026-11-23T10:00:00.000Z',
      snippet: 'Please review the release notes.',
      unread: true,
      isVip: true,
    };
    expect(() =>
      EmailMessageDetailSchema.parse({
        ...summary,
        textBody: 'x'.repeat(8193),
      }),
    ).toThrow();

    const validSend = EmailProxySendRequestSchema.parse({
      approvalId: 'appr_email_1',
      to: ['a@example.com', 'b@example.com'],
      subject: 'Re: Release check',
      body: 'Approved and scheduled.',
      inReplyTo: '<msg-101@example.com>',
    });
    expect(validSend.to).toHaveLength(2);

    // Reject missing approvalId
    expect(() =>
      EmailProxySendRequestSchema.parse({
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'Test',
      }),
    ).toThrow();

    // Reject > 3 recipients
    expect(() =>
      EmailProxySendRequestSchema.parse({
        approvalId: 'appr_email_2',
        to: ['1@example.com', '2@example.com', '3@example.com', '4@example.com'],
        subject: 'Hi',
        body: 'Test',
      }),
    ).toThrow();

    // Reject attachments field via strict()
    expect(() =>
      EmailProxySendRequestSchema.parse({
        approvalId: 'appr_email_3',
        to: ['a@example.com'],
        subject: 'Hi',
        body: 'Test',
        attachments: [{ filename: 'secret.txt' }],
      }),
    ).toThrow();
  });

  it('validates BrainCooldownError, BrainWakeStatus, and adapter interfaces', async () => {
    const status = BrainWakeStatusSchema.parse({
      state: 'cooldown',
      cooldownUntil: '2026-11-23T12:20:00.000Z',
      retryAfterSeconds: 900,
      message: 'Machine in max-run cooldown',
    });
    expect(status.state).toBe('cooldown');

    const err = new BrainCooldownError('Cooling down', {
      cooldownUntil: '2026-11-23T12:20:00.000Z',
      retryAfterSeconds: 900,
    });
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(409);
    expect(err.retryAfterSeconds).toBe(900);

    const dummyChannel: Pick<ChannelAdapter, 'channelId' | 'updateApprovalCard'> = {
      channelId: 'feishu',
      async updateApprovalCard() {
        return { delivered: true };
      },
    };
    const dummyWake: BrainWakeController = {
      controllerId: 'instabox',
      async ensureAwake() {},
      async getStatus() {
        return { state: 'awake' };
      },
    };
    expect(dummyChannel.channelId).toBe('feishu');
    expect(dummyWake.controllerId).toBe('instabox');
  });
});

describe('Loft Blueprint, Weather Mapping, Room Interaction & Voice JSON Schemas', () => {
  it('validates DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT with 4 zones, connected waypoints, 5 props & 4 themes', () => {
    const bp = RoomBlueprintSchema.parse(DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT);
    expect(bp.zones.map((z) => z.id).sort()).toEqual(['desk', 'sofa', 'stage', 'window']);
    expect(bp.props.length).toBeGreaterThanOrEqual(5);
    expect(bp.neonThemes).toEqual(['cream_daily', 'sakura_glow', 'ice_focus', 'party_pulse']);

    const wpIds = new Set(bp.waypoints.map((w) => w.id));
    for (const edge of bp.edges) {
      expect(wpIds.has(edge.from)).toBe(true);
      expect(wpIds.has(edge.to)).toBe(true);
    }
  });

  it('maps WMO weather codes deterministically into RoomWeatherCondition', () => {
    expect(mapWmoCodeToWeatherCondition(0)).toBe('clear');
    expect(mapWmoCodeToWeatherCondition(1)).toBe('clear');
    expect(mapWmoCodeToWeatherCondition(2)).toBe('cloudy');
    expect(mapWmoCodeToWeatherCondition(45)).toBe('cloudy');
    expect(mapWmoCodeToWeatherCondition(61)).toBe('rain');
    expect(mapWmoCodeToWeatherCondition(80)).toBe('rain');
    expect(mapWmoCodeToWeatherCondition(73)).toBe('snow');
    expect(mapWmoCodeToWeatherCondition(85)).toBe('snow');
    expect(mapWmoCodeToWeatherCondition(95)).toBe('storm');
    expect(mapWmoCodeToWeatherCondition(null)).toBe('clear');
  });

  it('validates room_interaction deliveryMode default, weather.updated, SessionSnapshot, and DeskBriefResponse', () => {
    const now = '2026-11-24T12:00:00.000Z';
    expect(InboxEventSourceSchema.parse('room_interaction')).toBe('room_interaction');

    const c2s = ClientToServerMessageSchema.parse({
      protocolVersion: 1,
      type: 'room.interaction',
      interaction: {
        clientEventId: 'ri_1',
        interactionKind: 'prop_toggle',
        zone: 'desk',
        propId: 'desk_lamp',
        escalationLevel: 1,
        summary: '主人按灭了桌上的暖光台灯',
      },
    });
    if (c2s.type === 'room.interaction') {
      expect(c2s.interaction.deliveryMode).toBe('silent_remember');
    }

    const weather = RoomWeatherStateSchema.parse({
      city: 'Shanghai',
      condition: 'rain',
      temperatureC: 16.5,
      weatherCode: 61,
      updatedAt: now,
    });
    const ambient = RoomAmbientStateSchema.parse({
      ...createIdleAmbientState(now),
      activeTool: ToolActivityStateSchema.parse({
        toolName: 'env.get_weather_time',
        category: 'weather',
        label: '正在查上海实时天气',
        status: 'running',
        startedAt: now,
      }),
    });
    expect(ambient.activeTool?.toolName).toBe('env.get_weather_time');

    const emotion = createInitialEmotionState(now);
    const snapshot = SessionSnapshotSchema.parse({
      emotionState: emotion,
      avatarCommand: emotionToAvatarHint(emotion),
      ambientState: ambient,
      weatherState: weather,
      pendingApprovals: [],
      activeCallInvite: null,
      recentOutbox: [],
      memorySummary: {
        diaryCount: 1,
        noteCount: 1,
        pendingApprovalCount: 0,
        lastDreamingDate: null,
        lastDigestedAt: null,
      },
    });
    expect(snapshot.weatherState?.condition).toBe('rain');

    const s2c = ServerToClientMessageSchema.parse({
      protocolVersion: 1,
      serverEpoch: 'ep_1',
      seq: 1,
      timestamp: now,
      type: 'weather.updated',
      weatherState: weather,
    });
    expect(s2c.type).toBe('weather.updated');

    const brief = DeskBriefResponseSchema.parse({
      diaries: [{ date: '2026-11-24', title: 'Neeko 日记', excerpt: '今天主人关了我三次台灯。' }],
      notes: [
        {
          slug: 'room-habits',
          title: '房间互动习惯',
          tags: ['room_interaction'],
          summary: '主人爱逗台灯开关',
          updatedAt: now,
        },
      ],
      pendingApprovalCount: 0,
      ambientState: createIdleAmbientState(now),
      weatherState: weather,
      generatedAt: now,
    });
    expect(brief.diaries).toHaveLength(1);
  });

  it('validates Voice JSON messages, VoiceContextSnapshot, VoiceCallSummaryPayload & voice.task_completed', () => {
    const hello = VoiceClientMessageSchema.parse({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'speaker',
      mode: 'vad',
      callId: 'call_123',
      inviteReason: '主人，CI 刚挂了我打电话跟你说一下',
    });
    expect(hello.type).toBe('voice.hello');

    const filler = VoiceServerMessageSchema.parse({
      type: 'voice.assistant.filler',
      turnId: 2,
      fillerId: 'curious_01',
      text: '诶？让我想想哦……',
      directive: { mood: 'neutral', vfx: 'vfx_question' },
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    expect(filler.type).toBe('voice.assistant.filler');

    const directive = VoiceServerMessageSchema.parse({
      type: 'voice.assistant.directive',
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { mood: 'pout', vfx: 'vfx_anger', combo: 'tsundere_retort', blush: true },
    });
    expect(directive.type).toBe('voice.assistant.directive');

    const ctx = VoiceContextSnapshotSchema.parse({
      soulExcerpt: '嘴硬心软的赛博阁楼生命体',
      emotionState: createInitialEmotionState('2026-11-25T10:00:00.000Z'),
      recentDiarySummary: '昨晚聊了 Step 5A 设计',
      recentTurnHighlights: ['主人: 明天提醒我测 wss'],
      pendingApprovalsSummary: [],
      availableTools: [
        { name: 'github.inspect_ci', description: 'Inspect CI status', requiresApproval: false },
      ],
    });
    expect(ctx.availableTools).toHaveLength(1);

    const summary = VoiceCallSummaryPayloadSchema.parse({
      callSessionId: 'vs_abc',
      startedAt: '2026-11-25T10:00:00.000Z',
      endedAt: '2026-11-25T10:05:00.000Z',
      endReason: 'ws_disconnect',
      durationSec: 300,
      validTurnCount: 4,
      transcriptHighlights: ['主人: 查一下 PR', 'Neeko: 我先让后台翻一下'],
      summaryText: '聊了 Step 5A，并安排查 PR。',
      todos: [{ label: '30分钟后提醒测真机', fireAtIso: '2026-11-25T10:35:00.000Z' }],
      visionObserved: true,
    });
    expect(summary.todos).toHaveLength(1);

    const delta = BrainDeltaEventSchema.parse({
      kind: 'voice.task_completed',
      voiceSessionId: 'vs_abc',
      taskId: 'task_9',
      fact: {
        factId: 'fact_9',
        source: 'github',
        category: 'ci_alert',
        summary: 'PR #42 CI 全绿',
        severity: 'info',
        details: {},
        untrusted: true,
        injectionSuspected: false,
        timestamp: '2026-11-25T10:02:00.000Z',
      },
      suggestedUtterance: 'PR #42 的 CI 刚刚全绿啦。',
      timestamp: '2026-11-25T10:02:00.000Z',
    });
    expect(delta.kind).toBe('voice.task_completed');
  });
});
