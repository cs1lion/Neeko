import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type ServerToClientMessage,
  type SessionSnapshot,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import {
  LiveConnectionMachine,
  type SocketLike,
  type TimerSchedulerLike,
} from '../connection-machine.js';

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
  public readyState = 0; // CONNECTING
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

    // Initial connect fails -> silent offline (not an error state)
    sockets[0]!.simulateErrorAndClose();
    expect(machine.getState().mode).toBe('offline');
    expect(timers.pendingDelays).toEqual([1_000]);

    // Advance failures up to 30s cap
    const expectedDelays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i++) {
      timers.flushNext();
      sockets.at(-1)!.simulateErrorAndClose();
      expect(timers.pendingDelays).toEqual([expectedDelays[i]]);
    }

    // Backgrounding cancels pending reconnect timer; foregrounding triggers immediate reconnect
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

    // Submitting approval locks into submittingApprovalIds
    machine.submitApprovalDecision('appr_1', 'approved', 'req_1');
    expect(machine.getState().submittingApprovalIds.has('appr_1')).toBe(true);

    // Seq gap (seq=4 when lastSeq=1) triggers snapshot.request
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

    // Disconnect mid-submitting MUST clear submittingApprovalIds immediately
    s1.simulateErrorAndClose();
    expect(machine.getState().mode).toBe('reconnecting');
    expect(machine.getState().submittingApprovalIds.size).toBe(0);

    // Reconnect and receive snapshot with new serverEpoch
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
});
