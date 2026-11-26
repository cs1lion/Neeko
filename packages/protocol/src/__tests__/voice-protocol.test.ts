import { describe, expect, it } from 'vitest';
import {
  BrainDeltaEventSchema,
  decodeVoiceAudioDownFrame,
  decodeVoiceAudioUpFrame,
  decodeVoiceBinaryFrame,
  decodeVoiceVisionUpFrame,
  encodeVoiceAudioDownFrame,
  encodeVoiceAudioUpFrame,
  encodeVoiceVisionUpFrame,
  MAX_VOICE_VISION_BYTES,
  PROTOCOL_VERSION,
  VOICE_BINARY_FRAME_TYPES,
  VOICE_CLOSE_CODE_REPLACED,
  VoiceCallSummaryPayloadSchema,
  VoiceClientMessageSchema,
  VoiceContextSnapshotSchema,
  VoiceServerMessageSchema,
} from '../index.js';

describe('Step 5A Voice Protocol & Binary Framing', () => {
  it('defines close code 4009 for replaced voice session', () => {
    expect(VOICE_CLOSE_CODE_REPLACED).toBe(4009);
  });

  it('encodes and decodes 0x01 uplink audio frames in Big-Endian', () => {
    const pcm = new Uint8Array([0x10, 0x20, 0x30, 0x40]);
    const frame = encodeVoiceAudioUpFrame(7, pcm);

    // Hand-checked Big-Endian header: [0x01][uint32 BE turnId=7]
    expect(Array.from(frame.subarray(0, 5))).toEqual([0x01, 0x00, 0x00, 0x00, 0x07]);

    const decoded = decodeVoiceAudioUpFrame(frame);
    expect(decoded).toEqual({
      frameType: VOICE_BINARY_FRAME_TYPES.audioUp,
      turnId: 7,
      pcmBytes: pcm,
    });
  });

  it('encodes and decodes 0x02 uplink vision frames and enforces 120KB cap', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const timestampMs = 1_764_000_000_123;
    const frame = encodeVoiceVisionUpFrame(3, timestampMs, jpeg);

    // [0x02][turnId=3 BE][uint64 timestampMs BE] = 1 + 4 + 8 = 13 bytes header
    expect(frame.byteLength).toBe(13 + 4);
    expect(frame[0]).toBe(0x02);

    const decoded = decodeVoiceVisionUpFrame(frame);
    expect(decoded.turnId).toBe(3);
    expect(decoded.timestampMs).toBe(timestampMs);
    expect(Array.from(decoded.jpegBytes)).toEqual([0xff, 0xd8, 0xff, 0xd9]);

    const tooLarge = new Uint8Array(MAX_VOICE_VISION_BYTES + 1);
    expect(() => encodeVoiceVisionUpFrame(3, timestampMs, tooLarge)).toThrow();
  });

  it('encodes and decodes 0x11 downlink audio frames in Big-Endian', () => {
    const pcm24 = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
    const frame = encodeVoiceAudioDownFrame(2, 9, pcm24);

    // [0x11][turnId=2 BE][seq=9 BE]
    expect(Array.from(frame.subarray(0, 9))).toEqual([
      0x11, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x09,
    ]);

    const decoded = decodeVoiceAudioDownFrame(frame);
    expect(decoded).toEqual({
      frameType: VOICE_BINARY_FRAME_TYPES.audioDown,
      turnId: 2,
      seq: 9,
      pcmBytes: pcm24,
    });

    const dispatched = decodeVoiceBinaryFrame(frame);
    expect(dispatched.frameType).toBe(0x11);
  });

  it('rejects truncated or unknown-type binary frames', () => {
    expect(() => decodeVoiceAudioUpFrame(new Uint8Array([0x01, 0x00, 0x00]))).toThrow(/Truncated/i);
    expect(() => decodeVoiceAudioUpFrame(new Uint8Array([0x11, 0, 0, 0, 1]))).toThrow(
      /Unexpected voice binary frame type/i,
    );
    expect(() => decodeVoiceVisionUpFrame(new Uint8Array([0x02, 0, 0, 0, 1, 0, 0]))).toThrow(
      /Truncated/i,
    );
    expect(() => decodeVoiceAudioDownFrame(new Uint8Array([0x11, 0, 0, 0, 1, 0]))).toThrow(
      /Truncated/i,
    );
    expect(() => decodeVoiceBinaryFrame(new Uint8Array([0x99, 0, 0, 0, 1]))).toThrow(
      /Unknown voice binary frame type/i,
    );
  });

  it('validates VoiceClientMessageSchema and VoiceServerMessageSchema', () => {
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
    if (hello.type === 'voice.hello') {
      expect(hello.callId).toBe('call_123');
      expect(hello.vadProfile).toBe('speaker');
    }

    const barge = VoiceClientMessageSchema.parse({
      type: 'voice.barge_in',
      interruptedTurnId: 4,
      playedMs: 640,
    });
    expect(barge.type).toBe('voice.barge_in');

    const ready = VoiceServerMessageSchema.parse({
      type: 'voice.ready',
      sessionId: 'vs_1',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 48.5,
      vadProfile: 'headset',
      contextStatus: 'degraded',
    });
    expect(ready.type).toBe('voice.ready');

    const bodyUpdate = VoiceClientMessageSchema.parse({
      type: 'voice.body_state',
      turnId: 2,
      bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 12.5 },
    });
    expect(bodyUpdate.type).toBe('voice.body_state');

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
  });

  it('validates VoiceContextSnapshot, VoiceCallSummaryPayload, and voice.task_completed delta', () => {
    const ctx = VoiceContextSnapshotSchema.parse({
      soulExcerpt: '嘴硬心软的赛博阁楼生命体',
      emotionState: {
        baseline: { valence: 0.2, arousal: 0.4, affection: 0.6 },
        current: { valence: 0.3, arousal: 0.5, affection: 0.7 },
        activeMoment: null,
        updatedAt: '2026-11-25T10:00:00.000Z',
      },
      recentDiarySummary: '昨晚聊了 Step 5A 设计',
      recentTurnHighlights: ['主人: 明天提醒我测 wss'],
      pendingApprovalsSummary: [],
      availableTools: [
        {
          name: 'github.inspect_ci',
          description: 'Inspect CI status',
          requiresApproval: false,
        },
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
