import { describe, expect, it } from 'vitest';
import {
  BrainDeltaEventSchema,
  ClientToServerMessageSchema,
  DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT,
  DeskBriefResponseSchema,
  InboxEventSourceSchema,
  RoomAmbientStateSchema,
  RoomBlueprintSchema,
  RoomQualityTierSchema,
  RoomWeatherStateSchema,
  ServerToClientMessageSchema,
  SessionSnapshotSchema,
  StageActivitySchema,
  ToolActivityStateSchema,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  mapWmoCodeToWeatherCondition,
} from '../index.js';

describe('Step 5B / T1 — RoomBlueprint, ToolActivity, Weather & RoomInteraction contracts', () => {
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

  it('validates ToolActivityState attached optionally on RoomAmbientState', () => {
    const now = '2026-11-24T12:00:00.000Z';
    const tool = ToolActivityStateSchema.parse({
      toolName: 'env.get_weather_time',
      category: 'weather',
      label: '正在查上海实时天气',
      status: 'running',
      startedAt: now,
    });
    const ambient = RoomAmbientStateSchema.parse({
      ...createIdleAmbientState(now),
      activeTool: tool,
    });
    expect(ambient.activeTool?.toolName).toBe('env.get_weather_time');
  });

  it('supports room_interaction inbox source, room.interaction WS message, weather.updated & DeskBriefResponse', () => {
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
    expect(c2s.type).toBe('room.interaction');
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

    const delta = BrainDeltaEventSchema.parse({
      kind: 'weather.updated',
      weatherState: weather,
      timestamp: now,
    });
    expect(delta.kind).toBe('weather.updated');

    const s2c = ServerToClientMessageSchema.parse({
      protocolVersion: 1,
      serverEpoch: 'ep_1',
      seq: 1,
      timestamp: now,
      type: 'weather.updated',
      weatherState: weather,
    });
    expect(s2c.type).toBe('weather.updated');

    const emotion = createInitialEmotionState(now);
    const snapshot = SessionSnapshotSchema.parse({
      emotionState: emotion,
      avatarCommand: emotionToAvatarHint(emotion),
      ambientState: createIdleAmbientState(now),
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

    const stage = StageActivitySchema.parse({
      active: true,
      clipName: 'dance_sample',
      audioTimeSec: 4.25,
      beatPulse: 0.8,
    });
    expect(stage.beatPulse).toBe(0.8);
    expect(RoomQualityTierSchema.parse('standard')).toBe('standard');

    const brief = DeskBriefResponseSchema.parse({
      diaries: [
        {
          date: '2026-11-24',
          title: 'Neeko 的夜间观察日记',
          excerpt: '今天主人关了我三次台灯。',
        },
      ],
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
});
