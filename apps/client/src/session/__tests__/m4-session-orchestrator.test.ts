import {
  PROTOCOL_VERSION,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type AuthStatus,
  type OutboxMessage,
  type PerformanceCue,
  type PreVerbalSomaticPriming,
  type ServerToClientMessage,
  type SessionSnapshot,
  type SomaticBiasProfile,
  type VoiceBodyState,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { VoiceSessionController } from '../../audio/voice-session-controller.js';
import type { VoiceDirectiveEvent } from '../../audio/voice-session-controller.js';
import type { SocketLike, TimerSchedulerLike } from '../../live/connection-machine.js';
import {
  INTERACTION_AGGREGATE_WINDOW_MS,
  ROOM_IDLE_SILENCE_MS,
} from '../../live/room-interaction-aggregator.js';
import { createSceneBridge } from '../../scene/scene-bridge.js';
import {
  ClientSessionOrchestrator,
  ROOM_INTERACTION_FLUSH_INTERVAL_MS,
  type SessionAlignmentSnapshot,
  type SessionAnticipationOutcome,
  type SessionDirectiveOutcome,
  type SessionScenePort,
  type SessionSegmentTiming,
} from '../client-session-orchestrator.js';
import { createSceneBridgeSessionPort } from '../scene-bridge-port.js';

class FakeSocket implements SocketLike {
  public readyState = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public readonly sent: string[] = [];

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.readyState = 3;
  }

  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public deliver(message: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  public simulateServerClose(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

class FakeScenePort implements SessionScenePort {
  public readonly body: VoiceBodyState = {
    posture: 'stand',
    outfit: 'work',
    lastInteractionSec: 0,
  };
  public readonly primings: PreVerbalSomaticPriming[] = [];
  public readonly somaticBiases: Array<SomaticBiasProfile | null> = [];
  public readonly cues: PerformanceCue[] = [];
  public readonly momentBursts: number[] = [];
  public readonly directives: VoiceDirectiveEvent[] = [];
  public activityCount = 0;
  public attachedController: VoiceSessionController | null | undefined = undefined;

  public getBodyState(): VoiceBodyState {
    return this.body;
  }

  public applyVoiceDirective(event: VoiceDirectiveEvent): SessionDirectiveOutcome {
    this.directives.push(event);
    return { accepted: true, clientGuardFlags: [] };
  }

  public applySegmentAnticipation(): SessionAnticipationOutcome | null {
    return null;
  }

  public onSegmentStart(
    _turnId: number,
    _segmentId: number,
    _timing: SessionSegmentTiming,
  ): SessionDirectiveOutcome | null {
    return { accepted: true, clientGuardFlags: [] };
  }

  public onSegmentTimingUpdate(): void {}

  public onSegmentEnd(): SessionAlignmentSnapshot | null {
    return null;
  }

  public setWaitingForTts(): void {}

  public applySomaticPriming(priming: PreVerbalSomaticPriming): void {
    this.primings.push(priming);
  }

  public attachTurnBus(): () => void {
    return () => {};
  }

  public attachVoiceController(controller: VoiceSessionController | null): void {
    this.attachedController = controller;
  }

  public markActivity(): void {
    this.activityCount += 1;
  }

  public triggerMomentLipSyncBurst(durationSec: number): void {
    this.momentBursts.push(durationSec);
  }

  public clearMomentLipSyncBurst(): void {}

  public applySomaticBias(bias: SomaticBiasProfile | null): void {
    this.somaticBiases.push(bias);
  }

  public applyImPerformanceCue(cue: PerformanceCue): SessionDirectiveOutcome {
    this.cues.push(cue);
    return { accepted: true, clientGuardFlags: [] };
  }
}

function makeSnapshot(
  priming: PreVerbalSomaticPriming,
  bias: SomaticBiasProfile,
): SessionSnapshot {
  const now = '2026-12-14T12:00:00.000Z';
  const emotion = createInitialEmotionState(now);
  return {
    emotionState: emotion,
    avatarCommand: emotionToAvatarHint(emotion, Date.parse(now)),
    ambientState: createIdleAmbientState(now),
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
    somaticBias: bias,
  };
}

describe('M4.3 headless ClientSessionOrchestrator', () => {
  it('owns separate /ws and /ws/voice URLs, applies snapshot priming/bias, and routes guarded IM cues', async () => {
    const scene = new FakeScenePort();
    const sockets: FakeSocket[] = [];
    const socketUrls: string[] = [];
    let capturedVoiceUrl: string | undefined;
    const outboxSeen: OutboxMessage[] = [];
    const authStatus: AuthStatus = {
      authenticated: true,
      authRequired: false,
      debugRoutesEnabled: false,
      voiceEnabled: true,
    };
    const priming: PreVerbalSomaticPriming = {
      emotionalResidue: '刚被摸头后有点害羞',
      topOpenLoop: null,
      openingPostureHint: 'pout_avoid',
      openingExpressionHint: 'pout_blush',
      foleyCueHint: 'soft_tsk',
      generatedAt: '2026-12-14T12:00:00.000Z',
    };
    const bias: SomaticBiasProfile = {
      gazeDwellBias: 0.4,
      closenessBias: -0.3,
      blushSensitivity: 0.6,
      smileBaseline: 0.2,
      gestureTempoBias: -0.1,
      voiceSoftnessBias: 0.5,
    };

    const controller = new ClientSessionOrchestrator({
      scene,
      wsUrl: 'ws://orchestrator.local/ws',
      voiceWsUrl: 'ws://orchestrator.local/ws/voice',
      createSocket: (url) => {
        socketUrls.push(url);
        const sock = new FakeSocket();
        sockets.push(sock);
        return sock;
      },
      createVoiceController: (options) => {
        capturedVoiceUrl = options.wsUrl;
        return new VoiceSessionController(options);
      },
      fetchAuthStatus: async () => authStatus,
      onOutboxMessage: (message) => outboxSeen.push(message),
    });

    await controller.start();
    expect(socketUrls).toEqual(['ws://orchestrator.local/ws']);
    expect(capturedVoiceUrl).toBe('ws://orchestrator.local/ws/voice');
    expect(scene.attachedController).toBe(controller.getVoiceController());

    const sock = sockets[0]!;
    sock.open();
    const now = '2026-12-14T12:00:00.000Z';
    sock.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'orchestrator-epoch',
      seq: 1,
      timestamp: now,
      type: 'session.snapshot',
      snapshot: makeSnapshot(priming, bias),
    });

    expect(controller.isOnline()).toBe(true);
    expect(scene.primings).toEqual([priming]);
    expect(scene.somaticBiases).toContainEqual(bias);
    expect(scene.activityCount).toBeGreaterThan(0);

    // Duplicate snapshot with the same generatedAt must not replay room-entry priming.
    sock.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'orchestrator-epoch',
      seq: 2,
      timestamp: now,
      type: 'session.snapshot',
      snapshot: makeSnapshot(priming, bias),
    });
    expect(scene.primings).toHaveLength(1);

    // IM outbox metadata performanceCue: guard normalizes aliases and drives scene orchestration.
    const validOutbox: OutboxMessage = {
      id: 'out_perf_valid',
      channel: 'im',
      priority: 'normal',
      content: '好啦，这就来～',
      createdAt: now,
      metadata: {
        performanceCue: {
          source: 'im_stage_b',
          mood: 'cheerful',
          gaze: 'avoid',
          gesture: 'wave',
          foleyCategory: 'emotion_giggle',
          fitPolicy: 'fit_audio',
        },
      },
    };
    sock.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'orchestrator-epoch',
      seq: 3,
      timestamp: now,
      type: 'outbox.message',
      message: validOutbox,
    });
    expect(outboxSeen).toHaveLength(1);
    // M8.3 adaptive IM lip-sync burst: '好啦，这就来～' -> 5 clean chars / 4.8 = 1.04s
    expect(scene.momentBursts).toEqual([1.04]);
    expect(scene.cues).toHaveLength(1);
    expect(scene.cues[0]).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      gaze: 'avoid',
      gesture: 'wave',
      foleyCategory: 'emotion_giggle',
      fitPolicy: 'fit_audio',
    });

    // Unknown-only cue is dropped by the guard and never reaches the scene port.
    const invalidOutbox: OutboxMessage = {
      id: 'out_perf_invalid',
      channel: 'im',
      priority: 'normal',
      content: '嗯？',
      createdAt: now,
      metadata: { performanceCue: { mood: 'mystery', foleyCategory: 'evil_sound' } },
    };
    sock.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'orchestrator-epoch',
      seq: 4,
      timestamp: now,
      type: 'outbox.message',
      message: invalidOutbox,
    });
    expect(outboxSeen).toHaveLength(2);
    expect(scene.cues).toHaveLength(1);

    // Disconnect clears online somatic bias.
    sock.simulateServerClose();
    expect(scene.somaticBiases.at(-1)).toBeNull();
    controller.dispose();
  });

  it('drops invalid-only cues and respects guard capabilities for motion tokens', () => {
    const scene = new FakeScenePort();
    const controller = new ClientSessionOrchestrator({
      scene,
      wsUrl: 'ws://orchestrator.local/ws',
      voiceWsUrl: 'ws://orchestrator.local/ws/voice',
      createSocket: () => new FakeSocket(),
      getPerformanceGuardCapabilities: () => ({
        expressions: { presets: ['neutral', 'happy'], custom: {} },
        animations: { slots: { wave: {} } },
        choreographies: {},
      }),
      fetchAuthStatus: async () => null,
    });

    const accepted = controller.applyImPerformanceCue({
      mood: 'happy',
      motion: 'moonwalk',
      foleyCategory: 'emotion_giggle',
    });
    expect(accepted?.accepted).toBe(true);
    expect(scene.cues).toHaveLength(1);
    expect(scene.cues[0]).toMatchObject({
      source: 'im_stage_b',
      mood: 'happy',
      foleyCategory: 'emotion_giggle',
    });
    expect(scene.cues[0]).not.toHaveProperty('motion');

    const dropped = controller.applyImPerformanceCue({ mood: 'unknown', foleyCategory: 'bad' });
    expect(dropped).toBeNull();
    expect(scene.cues).toHaveLength(1);
    controller.dispose();
  });

  it('auto-schedules room interaction flushes on enqueue, flushes reply_in_room on connect, and respects visibility/idle/dispose', async () => {
    let now = 1_000_000;
    let hidden = false;
    let nextTimerId = 1;
    const pendingTimers = new Map<number, { fn: () => void; fireAt: number }>();
    const timers: TimerSchedulerLike = {
      setTimeout: (fn, delayMs) => {
        const id = nextTimerId++;
        pendingTimers.set(id, { fn, fireAt: now + delayMs });
        return id;
      },
      clearTimeout: (id) => {
        pendingTimers.delete(id);
      },
    };
    const advanceBy = (ms: number) => {
      const target = now + ms;
      while (true) {
        let earliestId: number | null = null;
        let earliestAt = Infinity;
        for (const [id, entry] of pendingTimers.entries()) {
          if (entry.fireAt <= target && entry.fireAt < earliestAt) {
            earliestAt = entry.fireAt;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = pendingTimers.get(earliestId)!;
        pendingTimers.delete(earliestId);
        now = entry.fireAt;
        entry.fn();
      }
      now = target;
    };

    const scene = new FakeScenePort();
    const sockets: FakeSocket[] = [];
    const authStatus: AuthStatus = {
      authenticated: true,
      authRequired: false,
      debugRoutesEnabled: false,
      voiceEnabled: true,
    };
    const priming: PreVerbalSomaticPriming = {
      emotionalResidue: '开心',
      topOpenLoop: null,
      openingPostureHint: 'relaxed',
      openingExpressionHint: 'neutral',
      generatedAt: '2026-12-17T12:00:00.000Z',
    };
    const bias: SomaticBiasProfile = {
      gazeDwellBias: 0,
      closenessBias: 0,
      blushSensitivity: 0,
      smileBaseline: 0,
      gestureTempoBias: 0,
      voiceSoftnessBias: 0,
    };

    const controller = new ClientSessionOrchestrator({
      scene,
      wsUrl: 'ws://orchestrator.local/ws',
      voiceWsUrl: 'ws://orchestrator.local/ws/voice',
      createSocket: () => {
        const sock = new FakeSocket();
        sockets.push(sock);
        return sock;
      },
      fetchAuthStatus: async () => authStatus,
      timers,
      nowMs: () => now,
      isDocumentHidden: () => hidden,
    });

    const getSentRoomInteractions = (sock: FakeSocket) =>
      sock.sent
        .map((raw) => JSON.parse(raw) as { type: string; interaction?: { interactionKind: string } })
        .filter((msg) => msg.type === 'room.interaction');

    // 1. Enqueue visit_reunion (reply_in_room) BEFORE online: should flush immediately upon online transition.
    controller.enqueueRoomInteraction({
      interactionKind: 'visit_reunion',
      zone: 'stage',
      escalationLevel: 1,
      summary: '主人隔了 12 小时重新走进小房间',
      deliveryMode: 'reply_in_room',
    });
    expect(controller.hasPendingRoomInteractions()).toBe(true);

    await controller.start();
    const sock = sockets[0]!;
    sock.open();
    sock.deliver({
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-room-flush',
      seq: 1,
      timestamp: '2026-12-17T12:00:00.000Z',
      type: 'session.snapshot',
      snapshot: makeSnapshot(priming, bias),
    });

    expect(getSentRoomInteractions(sock)).toHaveLength(1);
    expect(getSentRoomInteractions(sock)[0]!.interaction?.interactionKind).toBe('visit_reunion');
    expect(controller.hasPendingRoomInteractions()).toBe(false);
    expect(pendingTimers.size).toBe(0);

    // 2. Enqueue silent_remember (camera_reflex): auto-arms 15s timer, flushes at 3-min window, then stops timer.
    controller.enqueueRoomInteraction({
      interactionKind: 'camera_reflex',
      zone: 'desk',
      escalationLevel: 0,
      summary: 'Neeko 触发镜头感知',
      deliveryMode: 'silent_remember',
    });
    expect(pendingTimers.size).toBe(1);
    advanceBy(INTERACTION_AGGREGATE_WINDOW_MS - ROOM_INTERACTION_FLUSH_INTERVAL_MS);
    expect(getSentRoomInteractions(sock)).toHaveLength(1);
    advanceBy(ROOM_INTERACTION_FLUSH_INTERVAL_MS);
    expect(getSentRoomInteractions(sock)).toHaveLength(2);
    expect(getSentRoomInteractions(sock)[1]!.interaction?.interactionKind).toBe('camera_reflex');
    expect(controller.hasPendingRoomInteractions()).toBe(false);
    expect(pendingTimers.size).toBe(0);

    // 3. Returning to foreground (setHidden(false)) immediately flushes matured pending interactions.
    hidden = true;
    controller.enqueueRoomInteraction({
      interactionKind: 'poke',
      zone: 'stage',
      escalationLevel: 0,
      summary: '主人轻轻摸了摸 Neeko 的头',
      deliveryMode: 'silent_remember',
    });
    now += INTERACTION_AGGREGATE_WINDOW_MS;
    expect(getSentRoomInteractions(sock)).toHaveLength(2);
    hidden = false;
    controller.setHidden(false);
    expect(getSentRoomInteractions(sock)).toHaveLength(3);
    expect(getSentRoomInteractions(sock)[2]!.interaction?.interactionKind).toBe('poke');
    expect(pendingTimers.size).toBe(0);

    // 4. Idle silence stops the timer; recordActivity() re-arms and allows flushing.
    hidden = true;
    controller.enqueueRoomInteraction({
      interactionKind: 'prop_toggle',
      zone: 'desk',
      propId: 'desk_lamp',
      escalationLevel: 0,
      summary: '开关了台灯',
      deliveryMode: 'silent_remember',
    });
    advanceBy(ROOM_IDLE_SILENCE_MS);
    // Timer should have stopped once user became idle-silent.
    expect(pendingTimers.size).toBe(0);
    hidden = false;
    controller.recordActivity();
    expect(pendingTimers.size).toBe(1);
    advanceBy(ROOM_INTERACTION_FLUSH_INTERVAL_MS);
    expect(getSentRoomInteractions(sock)).toHaveLength(4);
    expect(pendingTimers.size).toBe(0);

    // 5. dispose() clears any pending room flush timer.
    controller.enqueueRoomInteraction({
      interactionKind: 'poke',
      zone: 'stage',
      escalationLevel: 0,
      summary: '临走前戳了一下',
      deliveryMode: 'silent_remember',
    });
    expect(pendingTimers.size).toBe(1);
    controller.dispose();
    expect(pendingTimers.size).toBe(0);
  });
});

describe('M4.3 SceneBridge session port delegates IM cues to BodyRealizer', () => {
  it('applies guarded IM cue to AvatarRuntime choreography, command gesture, Foley and clamped somatic bias', () => {
    const now = '2026-12-14T12:00:00.000Z';
    const emotion = createInitialEmotionState(now);
    const bridge = createSceneBridge(emotionToAvatarHint(emotion, Date.parse(now)), 0.25);
    const foleyCalls: string[] = [];
    bridge.voiceController = {
      turnBus: { getCurrentTurnId: () => 1 },
      playFoley: async (category: string) => {
        foleyCalls.push(category);
        return true;
      },
    } as unknown as VoiceSessionController;

    const port = createSceneBridgeSessionPort(bridge);
    expect(port.applyImPerformanceCue).toBeDefined();
    const outcome = port.applyImPerformanceCue!(
      guardCue({
        source: 'im_stage_b',
        mood: 'happy',
        gaze: 'camera',
        gesture: 'nod',
        motion: 'wave',
        foleyCategory: 'emotion_giggle',
        fitPolicy: 'fit_audio',
      }),
    );
    expect(outcome).toEqual({ accepted: true, clientGuardFlags: [] });
    expect(foleyCalls).toEqual(['emotion_giggle']);
    expect(bridge.inputs.command.gesture).toBe('nod');
    expect(bridge.runtime.choreography.getActiveTurnId()).toBe(1);

    port.applySomaticBias?.({
      gazeDwellBias: 3,
      closenessBias: -3,
      blushSensitivity: 0.5,
      smileBaseline: -0.5,
      gestureTempoBias: 0,
      voiceSoftnessBias: 2,
    });
    expect(bridge.inputs.somaticBias).toEqual({
      gazeDwellBias: 1,
      closenessBias: -1,
      blushSensitivity: 0.5,
      smileBaseline: -0.5,
      gestureTempoBias: 0,
      voiceSoftnessBias: 1,
    });
    port.applySomaticBias?.(null);
    expect(bridge.inputs.somaticBias).toBeNull();
  });
});

function guardCue(raw: unknown): PerformanceCue {
  // Local helper keeps the test fixture explicit without re-importing guard in every case.
  return raw as PerformanceCue;
}

