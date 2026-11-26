import { createInitialEmotionState, emotionToAvatarHint } from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { VoiceSessionController } from '../audio/voice-session-controller.js';
import { LiveConnectionMachine, type SocketLike } from '../live/connection-machine.js';
import { createSceneBridge, syncVoiceLipSyncInputs } from '../scene/scene-bridge.js';

describe('Task 6 — Voice UI wiring, lip-sync bridge & CallInvite graceful fallback', () => {
  it('syncVoiceLipSyncInputs feeds active voice playback into AvatarRuntime lip-sync', () => {
    const emotion = createInitialEmotionState('2026-11-25T12:00:00.000Z');
    const bridge = createSceneBridge(emotionToAvatarHint(emotion), emotion.current.arousal);

    const fakeVoiceController = {
      isPlaybackLipSyncActive: () => true,
      samplePlaybackLipSyncInto: (out: { amplitude: number; viseme: string }) => {
        out.amplitude = 0.78;
        out.viseme = 'oh';
      },
    } as unknown as VoiceSessionController;

    bridge.voiceController = fakeVoiceController;
    syncVoiceLipSyncInputs(bridge);

    expect(bridge.inputs.micActive).toBe(true);
    expect(bridge.inputs.micAmplitude).toBeCloseTo(0.78, 2);
    expect(bridge.inputs.micViseme).toBe('oh');

    bridge.runtime.step(1 / 60, bridge.inputs);
    expect(bridge.runtime.frame.activeLipSyncSource).toBe('mic');
    expect(bridge.runtime.frame.visemes.oh).toBeGreaterThan(0);
  });

  it('VoiceSessionController falls back cleanly without sticking in connecting when mic/context is unavailable', async () => {
    const toasts: string[] = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onErrorToast: (msg) => toasts.push(msg),
    });

    const result = await controller.startCall({
      callId: 'call_1',
      inviteReason: 'CI 告警',
    });

    expect(result.ok).toBe(false);
    expect(controller.getState().status).toBe('error');
    expect(toasts.length).toBe(1);
  });

  it('LiveConnectionMachine.sendCallResponse forwards voiceTakeover flag when requested', () => {
    const sent: string[] = [];
    const sock: SocketLike = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send: (d) => sent.push(d),
      close: vi.fn(),
    };
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://127.0.0.1:4100/ws',
      createSocket: () => sock,
    });
    machine.start();
    sock.onopen?.();
    // Simulate receiving initial snapshot so machine enters online mode
    sock.onmessage?.({
      data: JSON.stringify({
        protocolVersion: 1,
        serverEpoch: 'ep_1',
        seq: 1,
        timestamp: '2026-11-25T12:00:00.000Z',
        type: 'session.snapshot',
        snapshot: {
          emotionState: createInitialEmotionState('2026-11-25T12:00:00.000Z'),
          avatarCommand: emotionToAvatarHint(createInitialEmotionState('2026-11-25T12:00:00.000Z')),
          ambientState: {
            monitorMode: 'idle',
            accentHex: '#6366f1',
            pulse: 'steady',
            label: '待机',
            updatedAt: '2026-11-25T12:00:00.000Z',
          },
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

    const ok = machine.sendCallResponse('call_99', 'accepted', { voiceTakeover: true });
    expect(ok).toBe(true);
    const parsed = JSON.parse(sent.at(-1)!) as { voiceTakeover?: boolean; callId: string };
    expect(parsed.callId).toBe('call_99');
    expect(parsed.voiceTakeover).toBe(true);
  });
});
