import {
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type PreVerbalSomaticPriming,
  type SessionSnapshot,
  type VoiceBodyState,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  LiveConnectionMachine,
  type SocketLike,
} from '../connection-machine.js';
import { applyRoomEntrySomaticPriming } from '../room-entry-priming.js';

class FakeSocket implements SocketLike {
  public readyState = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;

  public send(): void {}
  public close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  public deliver(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

describe('M2.2 room-entry somaticPriming', () => {
  it('applies /ws session.snapshot somaticPriming synchronously once for silent room entry', () => {
    const clock = createFixedClock('2026-12-14T12:00:00.000Z');
    const priming: PreVerbalSomaticPriming = {
      emotionalResidue: '昨晚聊完后氛围温暖',
      topOpenLoop: '提醒练习写作',
      openingPostureHint: 'attentive',
      openingExpressionHint: 'gentle_curious',
      foleyCueHint: 'sigh_warm',
      generatedAt: clock.nowIso(),
    };
    const nowIso = clock.nowIso();
    const emotionState = createInitialEmotionState(nowIso);
    const snapshot: SessionSnapshot = {
      emotionState,
      avatarCommand: emotionToAvatarHint(emotionState, clock.nowMs()),
      ambientState: createIdleAmbientState(nowIso),
      weatherState: null,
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
      activeAgentSessions: [],
      somaticPriming: priming,
    };

    let socket: FakeSocket | null = null;
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://room-entry.local/ws',
      createSocket: () => {
        socket = new FakeSocket();
        return socket;
      },
    });
    machine.start();
    const fake = socket as FakeSocket | null;
    expect(fake).not.toBeNull();
    fake!.open();
    fake!.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'room-epoch',
      seq: 1,
      timestamp: nowIso,
      type: 'session.snapshot',
      snapshot,
    });

    const state = machine.getState();
    expect(state.mode).toBe('online');
    expect(state.somaticPriming).toEqual(priming);

    const calls: Array<{ priming: PreVerbalSomaticPriming; body: VoiceBodyState }> = [];
    const choreography = {
      applySomaticPriming(nextPriming: PreVerbalSomaticPriming, bodyState: VoiceBodyState) {
        calls.push({ priming: nextPriming, body: bodyState });
        return null;
      },
    };
    const body: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

    const first = applyRoomEntrySomaticPriming({
      priming: state.somaticPriming,
      lastAppliedGeneratedAt: null,
      choreography,
      bodyState: body,
    });
    expect(first).toBe(priming.generatedAt);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.priming.openingPostureHint).toBe('attentive');
    expect(calls[0]?.body).toEqual(body);

    const second = applyRoomEntrySomaticPriming({
      priming: state.somaticPriming,
      lastAppliedGeneratedAt: first,
      choreography,
      bodyState: body,
    });
    expect(second).toBe(first);
    expect(calls).toHaveLength(1);

    // M7.2 (B2): live memory.updated delta refreshes online 3D somaticPriming & somaticBias
    const nextIso = '2026-12-14T12:15:00.000Z';
    const refreshedPriming: PreVerbalSomaticPriming = {
      emotionalResidue: '刚完成 PR 合并心情轻快',
      topOpenLoop: null,
      openingPostureHint: 'warm_lean',
      openingExpressionHint: 'happy_bright',
      generatedAt: nextIso,
    };
    const refreshedBias = {
      gazeDwellBias: 0.08,
      closenessBias: 0.24,
      blushSensitivity: 0.12,
      smileBaseline: 0.18,
      gestureTempoBias: 0.04,
      voiceSoftnessBias: 0.15,
    };
    fake!.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'room-epoch',
      seq: 2,
      timestamp: nextIso,
      type: 'memory.updated',
      memorySummary: {
        diaryCount: 1,
        noteCount: 1,
        pendingApprovalCount: 0,
        lastDreamingDate: '2026-12-14',
        lastDigestedAt: nextIso,
      },
      somaticPriming: refreshedPriming,
      somaticBias: refreshedBias,
    });
    const updatedState = machine.getState();
    expect(updatedState.somaticPriming).toEqual(refreshedPriming);
    expect(updatedState.somaticBias).toEqual(refreshedBias);

    machine.stop();
  });
});
