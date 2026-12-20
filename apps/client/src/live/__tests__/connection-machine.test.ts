import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type ServerToClientMessage,
  type SessionSnapshot,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { extractCallIdFromSearch, resolveInitialAuthGate } from '../auth-state.js';
import {
  LiveConnectionMachine,
  type SocketLike,
  type TimerSchedulerLike,
} from '../connection-machine.js';
import {
  fetchAuthStatus,
  postDebugEmotion,
  postOwnerLogin,
  postSimulateEvent,
} from '../gateway-client.js';
import {
  INTERACTION_AGGREGATE_WINDOW_MS,
  ROOM_IDLE_SILENCE_MS,
  RoomInteractionAggregator,
} from '../room-interaction-aggregator.js';

class FakeTimerScheduler implements TimerSchedulerLike {
  private nextId = 1;
  private readonly tasks = new Map<number, { delayMs: number; fn: () => void }>();

  public setTimeout(fn: () => void, delayMs: number): number {
    const id = this.nextId++;
    this.tasks.set(id, { delayMs, fn });
    return id;
  }

  public clearTimeout(id: number): void {
    this.tasks.delete(id);
  }

  public get pendingDelays(): number[] {
    return [...this.tasks.values()].map((t) => t.delayMs);
  }

  public flushNext(): boolean {
    const first = this.tasks.entries().next();
    if (first.done) return false;
    const [id, task] = first.value;
    this.tasks.delete(id);
    task.fn();
    return true;
  }
}

class FakeSocket implements SocketLike {
  public readyState = 0;
  public sent: string[] = [];
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public closed = false;

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  public simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public simulateErrorAndClose(): void {
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }

  public simulateMessage(msg: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeSnapshot(nowIso = '2026-11-22T12:00:00.000Z'): SessionSnapshot {
  const emotionState = createInitialEmotionState(nowIso);
  return {
    emotionState,
    avatarCommand: emotionToAvatarHint(emotionState),
    ambientState: createIdleAmbientState(nowIso),
    pendingApprovals: [
      {
        id: 'appr_1',
        actionType: 'github.merge_pr',
        target: 'cs1lion/Neeko#42',
        summary: 'Merge PR #42',
        riskLevel: 'high',
        status: 'pending',
        requestedAt: nowIso,
      },
    ],
    activeCallInvite: null,
    recentOutbox: [],
    memorySummary: {
      diaryCount: 0,
      noteCount: 0,
      pendingApprovalCount: 1,
      lastDreamingDate: null,
      lastDigestedAt: null,
    },
  };
}

describe('LiveConnectionMachine (headless dual-mode)', () => {
  it('silently degrades to offline on initial failure, caps backoff at 30s, and pauses in background', () => {
    const timers = new FakeTimerScheduler();
    const sockets: FakeSocket[] = [];

    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      timers,
    });

    machine.start();
    expect(machine.getState().mode).toBe('connecting');

    sockets[0]!.simulateErrorAndClose();
    expect(machine.getState().mode).toBe('offline');
    expect(timers.pendingDelays).toEqual([1_000]);

    const expectedDelays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i++) {
      timers.flushNext();
      sockets.at(-1)!.simulateErrorAndClose();
      expect(timers.pendingDelays).toEqual([expectedDelays[i]]);
    }

    machine.setHidden(true);
    expect(timers.pendingDelays).toEqual([]);
    const beforeCount = sockets.length;
    machine.setHidden(false);
    expect(sockets.length).toBe(beforeCount + 1);

    machine.stop();
  });

  it('clears offline state before online takeover, requests snapshot on epoch/seq gap, and unlocks submitting on disconnect', () => {
    const timers = new FakeTimerScheduler();
    const sockets: FakeSocket[] = [];
    let cleanupCalls = 0;

    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      timers,
      onBeforeOnlineTakeover: () => {
        cleanupCalls += 1;
      },
    });

    machine.start();
    const s1 = sockets[0]!;
    s1.simulateOpen();

    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-1',
      seq: 1,
      timestamp: '2026-11-22T12:00:00.000Z',
      snapshot: makeSnapshot(),
    });

    expect(machine.getState().mode).toBe('online');
    expect(cleanupCalls).toBe(1);
    expect(machine.getState().pendingApprovals).toHaveLength(1);

    machine.submitApprovalDecision('appr_1', 'approved', 'req_1');
    expect(machine.getState().submittingApprovalIds.has('appr_1')).toBe(true);

    const wireMessages = (): Array<{ type?: string; traceparent?: string }> =>
      s1.sent.map((raw) => JSON.parse(raw) as { type?: string; traceparent?: string });
    const traceparentPattern = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
    expect(wireMessages().find((msg) => msg.type === 'approval.decide')?.traceparent).toMatch(
      traceparentPattern,
    );

    machine.sendCallResponse('call_1', 'accepted');
    expect(wireMessages().find((msg) => msg.type === 'call.response')?.traceparent).toMatch(
      traceparentPattern,
    );

    machine.sendRoomInteraction({
      clientEventId: 'evt_room_trace',
      interactionKind: 'poke',
      zone: 'desk',
      escalationLevel: 0,
      count: 1,
      deliveryMode: 'silent_remember',
      summary: 'tap',
    });
    expect(wireMessages().find((msg) => msg.type === 'room.interaction')?.traceparent).toMatch(
      traceparentPattern,
    );

    s1.simulateMessage({
      type: 'ambient.updated',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-1',
      seq: 4,
      timestamp: '2026-11-22T12:00:01.000Z',
      ambientState: {
        monitorMode: 'ci_alert',
        accentHex: '#ff4d6d',
        pulse: 'alert_blink',
        label: 'CI Alert',
        updatedAt: '2026-11-22T12:00:01.000Z',
      },
    });
    expect(s1.sent.some((raw) => raw.includes('"snapshot.request"'))).toBe(true);

    s1.simulateErrorAndClose();
    expect(machine.getState().mode).toBe('reconnecting');
    expect(machine.getState().submittingApprovalIds.size).toBe(0);

    timers.flushNext();
    const s2 = sockets[1]!;
    s2.simulateOpen();
    s2.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-2',
      seq: 1,
      timestamp: '2026-11-22T12:00:05.000Z',
      snapshot: makeSnapshot(),
    });
    expect(machine.getState().mode).toBe('online');
    expect(machine.getState().serverEpoch).toBe('epoch-2');
    expect(cleanupCalls).toBe(2);

    machine.stop();
  });

  it('stores the self_awareness.updated signal so an open drawer can refresh', () => {
    const timers = new FakeTimerScheduler();
    const sockets: FakeSocket[] = [];
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      timers,
    });

    machine.start();
    const s1 = sockets[0]!;
    s1.simulateOpen();
    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-1',
      seq: 1,
      timestamp: '2026-11-22T12:00:00.000Z',
      snapshot: makeSnapshot(),
    });
    s1.simulateMessage({
      type: 'self_awareness.updated',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'epoch-1',
      seq: 2,
      timestamp: '2026-11-22T12:00:02.000Z',
      profileRevision: 3,
      generatedAt: '2026-11-22T12:00:02.000Z',
      ideaCount: 2,
      gateAllowed: true,
    });

    expect(machine.getState().selfAwarenessSignal).toEqual({
      profileRevision: 3,
      generatedAt: '2026-11-22T12:00:02.000Z',
      ideaCount: 2,
      gateAllowed: true,
    });

    machine.stop();
  });
});

describe('Gateway Client Auth Gate, CSRF Header & ?callId= Deep-Link', () => {
  it('attaches X-Neeko-Client: 1 and credentials: same-origin on Gateway API writes', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ok: true, authenticated: true, authRequired: true, debugRoutesEnabled: false }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      await postSimulateEvent({ scenario: 'proactive_call', bypassCooldown: true });
      await postDebugEmotion({ action: 'reset' });
      const loginRes = await postOwnerLogin('super-secret-owner-token-24chars');

      expect(loginRes.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      for (const [, init] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
        expect(init.credentials).toBe('same-origin');
        const headers = init.headers as Record<string, string>;
        expect(headers['x-neeko-client']).toBe('1');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('silently returns null when /api/auth/me is unreachable so offline mode stays intact', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    const status = await fetchAuthStatus(fetchMock as unknown as typeof fetch);
    expect(status).toBeNull();
    expect(resolveInitialAuthGate(null)).toEqual({
      gateLocked: false,
      authRequired: false,
    });
    expect(
      resolveInitialAuthGate({
        authenticated: false,
        authRequired: true,
        debugRoutesEnabled: false,
      }),
    ).toEqual({
      gateLocked: true,
      authRequired: true,
    });
    expect(
      resolveInitialAuthGate({
        authenticated: true,
        authRequired: true,
        debugRoutesEnabled: false,
      }),
    ).toEqual({
      gateLocked: false,
      authRequired: true,
    });
  });

  it('extracts callId cleanly from URL search without requiring secrets in URL', () => {
    expect(extractCallIdFromSearch('?callId=call_abc_123')).toBe('call_abc_123');
    expect(extractCallIdFromSearch('?foo=bar')).toBeNull();
    expect(extractCallIdFromSearch('')).toBeNull();
  });
});

describe('RoomInteractionAggregator (3-min window & 5-min idle silence)', () => {
  it('merges same-kind interactions within 3 minutes and flushes one compact silent_remember payload', () => {
    expect(INTERACTION_AGGREGATE_WINDOW_MS).toBe(180_000);
    expect(ROOM_IDLE_SILENCE_MS).toBe(300_000);

    let nowMs = 10_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });

    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'desk',
      propId: 'desk_lamp',
      escalationLevel: 1,
      summary: '主人关了第 1 次台灯',
      deliveryMode: 'silent_remember',
    });

    nowMs += 30_000;
    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'desk',
      propId: 'desk_lamp',
      escalationLevel: 2,
      summary: '主人 60 秒内第 2 次关了台灯',
      deliveryMode: 'silent_remember',
    });

    expect(agg.drainReady(nowMs)).toEqual([]);

    nowMs = 10_000 + INTERACTION_AGGREGATE_WINDOW_MS + 100;
    agg.recordActivity(nowMs);
    const flushed = agg.drainReady(nowMs);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.count).toBe(2);
    expect(flushed[0]!.escalationLevel).toBe(2);
    expect(flushed[0]!.deliveryMode).toBe('silent_remember');
    expect(flushed[0]!.summary).toContain('第 2 次关了台灯');
  });

  it('silences all outbound reporting when user is inactive for >= 5 minutes (protects InstaBox idle sleep)', () => {
    let nowMs = 50_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });

    agg.recordActivity(nowMs);
    agg.enqueue({
      interactionKind: 'camera_reflex',
      zone: 'stage',
      escalationLevel: 0,
      summary: '主人一直在盯镜头看',
      deliveryMode: 'silent_remember',
    });

    nowMs += ROOM_IDLE_SILENCE_MS + 1_000;
    expect(agg.isUserIdleSilent(nowMs)).toBe(true);
    expect(agg.drainReady(nowMs)).toEqual([]);

    nowMs += 5_000;
    agg.recordActivity(nowMs);
    expect(agg.isUserIdleSilent(nowMs)).toBe(false);
    expect(agg.drainReady(nowMs)).toHaveLength(1);
  });

  it('flushes reply_in_room high-peak triggers immediately while active and preserves room-only upgrade', () => {
    const nowMs = 100_000;
    const agg = new RoomInteractionAggregator({ nowMs: () => nowMs });
    agg.recordActivity(nowMs);

    agg.enqueue({
      interactionKind: 'prop_toggle',
      zone: 'sofa',
      propId: 'desk_lamp',
      escalationLevel: 3,
      summary: '主人连续关掉台灯 3 次，Neeko 去沙发装死了',
      deliveryMode: 'reply_in_room',
    });

    const immediate = agg.drainReady(nowMs);
    expect(immediate).toHaveLength(1);
    expect(immediate[0]!.deliveryMode).toBe('reply_in_room');
    expect(immediate[0]!.escalationLevel).toBe(3);
  });
});
