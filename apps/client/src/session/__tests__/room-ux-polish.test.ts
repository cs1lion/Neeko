import {
  ClientToServerMessageSchema,
  PROTOCOL_VERSION,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type OutboxMessage,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { getCreatorDrawerCapabilities } from '../../components/CreatorDrawer.js';
import { buildRoomChatEntries } from '../../components/RoomChatCapsule.js';
import { LiveConnectionMachine, type SocketLike } from '../../live/connection-machine.js';
import {
  ClientSessionOrchestrator,
  type SessionScenePort,
} from '../client-session-orchestrator.js';

function createFakeSocket(): SocketLike & {
  sent: string[];
  open: () => void;
  deliverSnapshot: () => void;
} {
  const sent: string[] = [];
  let readyState = 0;
  const sock: SocketLike & { sent: string[]; open: () => void; deliverSnapshot: () => void } = {
    get readyState() {
      return readyState;
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    sent,
    send(data: string) {
      sent.push(data);
    },
    close() {
      readyState = 3;
    },
    open() {
      readyState = 1;
      sock.onopen?.();
    },
    deliverSnapshot() {
      const emotion = createInitialEmotionState('2026-12-17T12:00:00.000Z');
      sock.onmessage?.({
        data: JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          serverEpoch: 'ep_chat',
          seq: 1,
          timestamp: '2026-12-17T12:00:00.000Z',
          type: 'session.snapshot',
          snapshot: {
            emotionState: emotion,
            avatarCommand: emotionToAvatarHint(emotion),
            ambientState: createIdleAmbientState('2026-12-17T12:00:00.000Z'),
            pendingApprovals: [],
            activeCallInvite: null,
            recentOutbox: [],
            memorySummary: {
              diaryCount: 0,
              noteCount: 0,
              pendingApprovalCount: 0,
              lastDreamingDate: null,
              lastDigestedAt: null,
            },
          },
        }),
      });
    },
  };
  return sock;
}

function createStubScenePort(markActivity: () => void): SessionScenePort {
  return {
    getBodyState: () => ({ outfit: 'work', posture: 'stand', lastInteractionSec: 0 }),
    applyVoiceDirective: () => ({ accepted: true, clientGuardFlags: [] }),
    applySegmentAnticipation: () => null,
    onSegmentStart: () => null,
    onSegmentTimingUpdate: () => {},
    onSegmentEnd: () => null,
    setWaitingForTts: () => {},
    applySomaticPriming: () => {},
    attachTurnBus: () => () => {},
    attachVoiceController: () => {},
    markActivity,
    triggerMomentLipSyncBurst: () => {},
    clearMomentLipSyncBurst: () => {},
    applySomaticBias: () => {},
  };
}

describe('PR-6 Room UX Polish — Room Chat, Orchestrator & 2D/3D Drawer Separation', () => {
  it('validates room.chat protocol schema and rejects empty or oversized messages', () => {
    const valid = ClientToServerMessageSchema.parse({
      protocolVersion: PROTOCOL_VERSION,
      type: 'room.chat',
      text: '  你好 Neeko  ',
      clientMessageId: 'rchat_1',
    });
    expect(valid.type).toBe('room.chat');
    if (valid.type === 'room.chat') {
      expect(valid.text).toBe('你好 Neeko');
    }

    expect(() =>
      ClientToServerMessageSchema.parse({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.chat',
        text: '   ',
        clientMessageId: 'rchat_empty',
      }),
    ).toThrow();

    expect(() =>
      ClientToServerMessageSchema.parse({
        protocolVersion: PROTOCOL_VERSION,
        type: 'room.chat',
        text: 'x'.repeat(2001),
        clientMessageId: 'rchat_long',
      }),
    ).toThrow();
  });

  it('merges room user messages and outbox replies chronologically while skipping silent_log', () => {
    const outbox: OutboxMessage[] = [
      {
        id: 'out_silent',
        channel: 'silent_log',
        priority: 'low',
        content: '内部静默日志不应显示',
        createdAt: '2026-12-17T12:00:01.000Z',
      },
      {
        id: 'out_reply_1',
        channel: 'im',
        priority: 'normal',
        content: '哼，当然可以啦',
        createdAt: '2026-12-17T12:00:03.000Z',
        metadata: { roomOnly: true },
      },
      {
        id: 'out_greet',
        channel: 'im',
        priority: 'normal',
        content: '欢迎回到小房间',
        createdAt: '2026-12-17T12:00:00.000Z',
      },
    ];

    const entries = buildRoomChatEntries(
      [
        {
          id: 'rchat_u1',
          text: '今天陪我写代码吗？',
          createdAt: '2026-12-17T12:00:02.000Z',
        },
      ],
      outbox,
    );

    expect(entries.map((e) => `${e.role}:${e.id}`)).toEqual([
      'assistant:out_greet',
      'user:rchat_u1',
      'assistant:out_reply_1',
    ]);
  });

  it('gates LiveConnectionMachine.sendRoomChat by online mode & length and forwards via orchestrator', async () => {
    const sock = createFakeSocket();
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://127.0.0.1:4100/ws',
      createSocket: () => sock,
    });

    // Offline -> rejected
    expect(machine.sendRoomChat('离线消息').sent).toBe(false);

    machine.start();
    sock.open();
    sock.deliverSnapshot();

    // Blank / too long -> rejected
    expect(machine.sendRoomChat('   ').sent).toBe(false);
    expect(machine.sendRoomChat('a'.repeat(2001)).sent).toBe(false);

    // Valid online message -> sent with traceparent
    const res = machine.sendRoomChat('早安 Neeko', 'rchat_test_1');
    expect(res).toEqual({ sent: true, clientMessageId: 'rchat_test_1' });
    const frame = JSON.parse(sock.sent.at(-1)!) as {
      type: string;
      text: string;
      clientMessageId: string;
      traceparent?: string;
    };
    expect(frame.type).toBe('room.chat');
    expect(frame.text).toBe('早安 Neeko');
    expect(frame.clientMessageId).toBe('rchat_test_1');
    expect(typeof frame.traceparent).toBe('string');
    machine.stop();

    // Orchestrator wrapper marks scene activity on successful send
    const orchSock = createFakeSocket();
    const markActivity = vi.fn();
    const orchestrator = new ClientSessionOrchestrator({
      wsUrl: 'ws://127.0.0.1:4100/ws',
      voiceWsUrl: 'ws://127.0.0.1:4100/ws/voice',
      createSocket: () => orchSock,
      fetchAuthStatus: async () => ({
        authenticated: true,
        authRequired: false,
        debugRoutesEnabled: false,
        voiceEnabled: true,
      }),
      scene: createStubScenePort(markActivity),
    });

    await orchestrator.start();
    orchSock.open();
    orchSock.deliverSnapshot();

    const orchRes = orchestrator.sendRoomChat('测试房间文字输入', 'rchat_orch_1');
    expect(orchRes).toEqual({ sent: true, clientMessageId: 'rchat_orch_1' });
    expect(markActivity).toHaveBeenCalled();
    orchestrator.dispose();
  });

  it('separates 2D Live2D and 3D VRM controls cleanly in CreatorDrawer capabilities', () => {
    const caps2d = getCreatorDrawerCapabilities('live2d');
    expect(caps2d.is2D).toBe(true);
    expect(caps2d.show2DLive2DControls).toBe(true);
    expect(caps2d.showSharedCharacterSet).toBe(true);
    expect(caps2d.showSharedEyeVfx).toBe(true);
    expect(caps2d.show3DCameraDirector).toBe(false);
    expect(caps2d.show3DLookSliders).toBe(false);
    expect(caps2d.show3DOutfitAndMotion).toBe(false);
    expect(caps2d.show3DEnvironmentControls).toBe(false);
    expect(caps2d.show3DLookDevQa).toBe(false);
    expect(caps2d.show3DVrmUpload).toBe(false);
    expect(caps2d.show3DQualityAndFps).toBe(false);

    const caps3d = getCreatorDrawerCapabilities('vrm3d');
    expect(caps3d.is2D).toBe(false);
    expect(caps3d.show2DLive2DControls).toBe(false);
    expect(caps3d.show3DCameraDirector).toBe(true);
    expect(caps3d.show3DLookSliders).toBe(true);
    expect(caps3d.show3DOutfitAndMotion).toBe(true);
    expect(caps3d.show3DEnvironmentControls).toBe(true);
    expect(caps3d.show3DLookDevQa).toBe(true);
    expect(caps3d.show3DVrmUpload).toBe(true);
    expect(caps3d.show3DQualityAndFps).toBe(true);
  });
});
