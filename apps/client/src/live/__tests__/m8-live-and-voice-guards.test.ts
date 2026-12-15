import {
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type ServerToClientMessage,
  type SessionSnapshot,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LiveConnectionMachine,
  type SocketCloseEventLike,
  type SocketLike,
  type TimerSchedulerLike,
} from '../connection-machine.js';
import { VoiceWsClient, type BinarySocketLike } from '../voice-ws-client.js';

class FakeTimers implements TimerSchedulerLike {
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

class FakeLiveSocket implements SocketLike {
  public readyState = 0;
  public sent: string[] = [];
  public closed = false;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: ((ev?: SocketCloseEventLike) => void) | null = null;
  public onerror: (() => void) | null = null;

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: '' });
  }

  public simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public simulateServerClose(code: number, reason: string): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  public simulateMessage(msg: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeSnapshot(diaryCount: number, nowIso = '2026-12-15T12:00:00.000Z'): SessionSnapshot {
  const emotionState = createInitialEmotionState(nowIso);
  return {
    emotionState,
    avatarCommand: emotionToAvatarHint(emotionState),
    ambientState: createIdleAmbientState(nowIso),
    pendingApprovals: [],
    activeCallInvite: null,
    recentOutbox: [],
    memorySummary: {
      diaryCount,
      noteCount: 0,
      pendingApprovalCount: 0,
      lastDreamingDate: null,
      lastDigestedAt: null,
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('M8.1 client /ws & /ws/voice guards (P0-1, P0-4, P1-7)', () => {
  it('P0-1: disconnects /ws after hiddenDisconnectMs in background and reconnects on foreground', () => {
    const timers = new FakeTimers();
    const sockets: FakeLiveSocket[] = [];
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeLiveSocket();
        sockets.push(s);
        return s;
      },
      timers,
      hiddenDisconnectMs: 30_000,
    });

    machine.start();
    const s1 = sockets[0]!;
    s1.simulateOpen();
    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'ep_1',
      seq: 1,
      timestamp: '2026-12-15T12:00:00.000Z',
      snapshot: makeSnapshot(1),
    });
    expect(machine.getState().mode).toBe('online');

    // Background schedules gentle 30s disconnect
    machine.setHidden(true);
    expect(timers.pendingDelays).toEqual([30_000]);
    expect(s1.closed).toBe(false);

    timers.flushNext();
    expect(s1.closed).toBe(true);
    expect(machine.getState().mode).toBe('offline');
    // Must not schedule auto-reconnect while hidden
    expect(timers.pendingDelays).toEqual([]);

    // Returning to foreground immediately reconnects
    machine.setHidden(false);
    expect(sockets).toHaveLength(2);
    machine.stop();
  });

  it('P0-1: does not auto-reconnect when server closes /ws with Idle timeout', () => {
    const timers = new FakeTimers();
    const sockets: FakeLiveSocket[] = [];
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeLiveSocket();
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
      serverEpoch: 'ep_1',
      seq: 1,
      timestamp: '2026-12-15T12:00:00.000Z',
      snapshot: makeSnapshot(1),
    });

    s1.simulateServerClose(1000, 'Idle timeout');
    expect(machine.getState().mode).toBe('offline');
    expect(timers.pendingDelays).toEqual([]);
    machine.stop();
  });

  it('P0-4: rejects stale session.snapshot with seq < lastSeq in the same serverEpoch', () => {
    const sockets: FakeLiveSocket[] = [];
    const machine = new LiveConnectionMachine({
      wsUrl: 'ws://localhost/ws',
      createSocket: () => {
        const s = new FakeLiveSocket();
        sockets.push(s);
        return s;
      },
    });

    machine.start();
    const s1 = sockets[0]!;
    s1.simulateOpen();
    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'ep_1',
      seq: 5,
      timestamp: '2026-12-15T12:00:00.000Z',
      snapshot: makeSnapshot(5),
    });
    expect(machine.getState().lastSeq).toBe(5);
    expect(machine.getState().memorySummary?.diaryCount).toBe(5);

    // Stale snapshot (seq=3 < 5, same epoch) must be ignored
    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'ep_1',
      seq: 3,
      timestamp: '2026-12-15T12:00:01.000Z',
      snapshot: makeSnapshot(3),
    });
    expect(machine.getState().lastSeq).toBe(5);
    expect(machine.getState().memorySummary?.diaryCount).toBe(5);

    // New epoch resets sequence cleanly
    s1.simulateMessage({
      type: 'session.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: 'ep_2',
      seq: 1,
      timestamp: '2026-12-15T12:00:02.000Z',
      snapshot: makeSnapshot(9),
    });
    expect(machine.getState().serverEpoch).toBe('ep_2');
    expect(machine.getState().lastSeq).toBe(1);
    expect(machine.getState().memorySummary?.diaryCount).toBe(9);
    machine.stop();
  });

  it('P1-7: VoiceWsClient detaches superseded socket and ignores stale onclose events', () => {
    vi.useFakeTimers();
    const sockets: Array<BinarySocketLike & { closeCalls: number; rawOnClose: BinarySocketLike['onclose'] }> = [];
    const onClose = vi.fn();

    const client = new VoiceWsClient({
      wsUrl: 'ws://localhost/ws/voice',
      createSocket: () => {
        let state = 1;
        const sock: BinarySocketLike & { closeCalls: number; rawOnClose: BinarySocketLike['onclose'] } = {
          get readyState() {
            return state;
          },
          binaryType: 'arraybuffer',
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          closeCalls: 0,
          rawOnClose: null,
          send() {},
          close() {
            this.closeCalls += 1;
            state = 3;
          },
        };
        sockets.push(sock);
        return sock;
      },
      onClose,
    });

    client.connect();
    const sock1 = sockets[0]!;
    const capturedSock1Close = sock1.onclose;
    expect(capturedSock1Close).not.toBeNull();

    // Second connect detaches & closes sock1 before opening sock2
    client.connect();
    expect(sockets).toHaveLength(2);
    expect(sock1.closeCalls).toBe(1);
    expect(sock1.onclose).toBeNull();

    // Even if an already-queued close callback fires for sock1, it must be ignored
    capturedSock1Close?.({ code: 1006, reason: 'stale drop' });
    expect(onClose).not.toHaveBeenCalled();

    // No third reconnect socket should be created
    vi.advanceTimersByTime(10_000);
    expect(sockets).toHaveLength(2);
    client.disconnect(true);
  });
});
