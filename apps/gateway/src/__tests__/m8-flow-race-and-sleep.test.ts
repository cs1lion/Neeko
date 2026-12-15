import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type AsrStreamSession,
  type BrainDeltaEvent,
  type InboxEvent,
  type SessionSnapshot,
  type TtsStreamProvider,
  type TtsStreamSession,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import type { FastVoiceLlmClient, VoiceTurnStreamResult } from '../voice/fast-voice-llm.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender, VoiceWsSessionFactory } from '../voice/voice-ws-server.js';

function makeSnapshot(summary = 'initial', nowIso = '2026-12-15T12:00:00.000Z'): SessionSnapshot {
  const emotionState = createInitialEmotionState(nowIso);
  return {
    emotionState,
    avatarCommand: emotionToAvatarHint(emotionState),
    ambientState: createIdleAmbientState(nowIso),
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
    activeAgentSessions: [
      {
        sessionId: 'sess_snap',
        jobId: 'job_snap',
        requestId: 'req_snap',
        hostId: 'local',
        mode: 'coding',
        status: 'running',
        title: summary,
        summary,
        worktreePath: null,
        approvalId: null,
        costUsdMicros: 0,
        budgetUsdMicros: null,
        inputTokens: 0,
        outputTokens: 0,
        artifactRefs: [],
        errorMessage: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        endedAt: null,
      },
    ],
  };
}

function createFakeSender() {
  const jsonMessages: VoiceServerMessage[] = [];
  const binaryFrames: Uint8Array[] = [];
  let open = true;
  const sender: VoiceSocketSender = {
    sendJson: (m) => jsonMessages.push(m),
    sendBinary: (f) => binaryFrames.push(f),
    close: () => {
      open = false;
    },
    isOpen: () => open,
  };
  return { sender, jsonMessages, binaryFrames };
}

function createNoopAsr(): AsrStreamProvider {
  return {
    providerId: 'noop-asr',
    async startUtterance(turnId): Promise<AsrStreamSession> {
      return {
        turnId,
        async pushPcm() {},
        async finishUtterance() {
          return '';
        },
        async abort() {},
        onPartial: () => () => {},
        onFinal: () => () => {},
        onError: () => () => {},
      };
    },
  };
}

function createStubBrainTransport(
  overrides: Partial<BrainTransport> = {},
): BrainTransport & { readonly enqueued: InboxEvent[] } {
  const enqueued: InboxEvent[] = [];
  return {
    enqueued,
    async healthCheck() {
      return true;
    },
    async getSnapshot() {
      return makeSnapshot();
    },
    async enqueueEvent(event) {
      enqueued.push(event);
      return { inserted: true };
    },
    async simulate() {
      return { eventId: 'evt_sim', inserted: true };
    },
    async debugEmotion() {
      return {};
    },
    async debugDreaming() {
      return {};
    },
    ...overrides,
  };
}

const tempDirs: string[] = [];

async function makeTempBudgetTracker(): Promise<VoiceBudgetTracker> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m81-'));
  tempDirs.push(dir);
  const tracker = new VoiceBudgetTracker({
    usageFilePath: path.join(dir, 'usage.json'),
    monthlyBudgetCny: 50,
    timezone: 'Asia/Shanghai',
  });
  await tracker.init();
  return tracker;
}

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('M8.1 flow-race, sleep & voice concurrency regression suite', () => {
  it('P0-1: GatewayServer closes idle /ws socket after wsIdleTimeoutMs even if ping/pong continues', async () => {
    const transport = createStubBrainTransport();
    const server = new GatewayServer({
      brainTransport: transport,
      internalToken: 'tok-m81',
      port: 0,
      heartbeatIntervalMs: 40,
      wsIdleTimeoutMs: 120,
    });
    const { wsUrl } = await server.start();
    try {
      const ws = new WebSocket(`${wsUrl}/ws`);
      const closed = new Promise<{ code: number; reason: string }>((resolve) => {
        ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      // Sending protocol `ping` must NOT refresh business idle activity
      ws.send(
        JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          type: 'ping',
          clientTimeMs: Date.now(),
        }),
      );

      const closeInfo = await closed;
      expect(closeInfo.code).toBe(1000);
      expect(closeInfo.reason).toBe('Idle timeout');
    } finally {
      await server.stop();
    }
  });

  it('P0-4: GatewayServer anchors snapshot seq before await and replays concurrent deltas strictly after snapshot', async () => {
    let resolveSnapshot!: (snap: SessionSnapshot) => void;
    let snapshotCalls = 0;
    const transport = createStubBrainTransport({
      getSnapshot: () => {
        snapshotCalls += 1;
        return new Promise<SessionSnapshot>((resolve) => {
          resolveSnapshot = resolve;
        });
      },
    });
    const server = new GatewayServer({
      brainTransport: transport,
      internalToken: 'tok-m81',
      port: 0,
    });
    const { url, wsUrl } = await server.start();
    try {
      const received: Array<{ type: string; seq: number; summary?: string }> = [];
      const ws = new WebSocket(`${wsUrl}/ws`);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as {
          type: string;
          seq: number;
          snapshot?: SessionSnapshot;
          projection?: { summary: string };
        };
        received.push({
          type: msg.type,
          seq: msg.seq,
          summary: msg.projection?.summary ?? msg.snapshot?.activeAgentSessions?.[0]?.summary,
        });
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      // Wait until Gateway enters getSnapshot()
      await vi.waitFor(() => expect(snapshotCalls).toBe(1));

      // Push a delta while getSnapshot() is still in flight
      const deltaEvent: BrainDeltaEvent = {
        kind: 'session.projected',
        timestamp: '2026-12-15T12:00:01.000Z',
        projection: {
          seq: 1,
          sessionId: 'sess_snap',
          kind: 'session.progress',
          mode: 'coding',
          status: 'running',
          summary: 'after-delta',
          costUsdMicros: 100,
          timestamp: '2026-12-15T12:00:01.000Z',
        },
      };
      const pushRes = await fetch(`${url}/internal/brain-events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-neeko-internal-token': 'tok-m81',
        },
        body: JSON.stringify({ events: [deltaEvent] }),
      });
      expect(pushRes.status).toBe(200);

      // Delta must be buffered (not delivered ahead of the in-flight snapshot)
      expect(received).toHaveLength(0);

      // Resolve the older snapshot now
      resolveSnapshot(makeSnapshot('before-delta'));

      await vi.waitFor(() => expect(received).toHaveLength(2));
      expect(received[0]).toEqual({
        type: 'session.snapshot',
        seq: 0,
        summary: 'before-delta',
      });
      expect(received[1]).toEqual({
        type: 'session.projected',
        seq: 1,
        summary: 'after-delta',
      });
      ws.close();
    } finally {
      await server.stop();
    }
  });

  it('P0-5: VoiceWsServer serializes per-socket messages FIFO while answering voice.ping immediately', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    let firstEntered!: () => void;
    const firstEnteredPromise = new Promise<void>((r) => {
      firstEntered = r;
    });

    const factory: VoiceWsSessionFactory = {
      onConnect() {
        return {
          async onClientMessage(msg) {
            order.push(`start:${msg.type}`);
            if (msg.type === 'voice.barge_in') {
              firstEntered();
              await new Promise<void>((r) => {
                releaseFirst = r;
              });
            }
            order.push(`end:${msg.type}`);
          },
        };
      },
    };

    const server = new GatewayServer({
      brainTransport: createStubBrainTransport(),
      internalToken: 'tok-m81',
      port: 0,
      voiceHandler: factory,
    });
    const { wsUrl } = await server.start();
    try {
      const ws = new WebSocket(`${wsUrl}/ws/voice`);
      const pongs: number[] = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; clientTimeMs?: number };
        if (msg.type === 'voice.pong' && typeof msg.clientTimeMs === 'number') {
          pongs.push(msg.clientTimeMs);
        }
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      ws.send(JSON.stringify({ type: 'voice.barge_in', interruptedTurnId: 1, playedMs: 0 }));
      ws.send(JSON.stringify({ type: 'voice.bye', reason: 'user_hangup' }));
      ws.send(JSON.stringify({ type: 'voice.ping', clientTimeMs: 4242 }));

      await firstEnteredPromise;
      // voice.ping must be answered immediately even while voice.barge_in is awaiting
      await vi.waitFor(() => expect(pongs).toEqual([4242]));
      // voice.bye must NOT have entered before voice.barge_in finishes
      expect(order).toEqual(['start:voice.barge_in']);

      releaseFirst();
      await vi.waitFor(() =>
        expect(order).toEqual([
          'start:voice.barge_in',
          'end:voice.barge_in',
          'start:voice.bye',
          'end:voice.bye',
        ]),
      );
      ws.close();
    } finally {
      await server.stop();
    }
  });

  it('P0-3: VoiceSessionCoordinator 0x02 vision frames do not reset idleTimer (IDLE_TIMEOUT fires)', async () => {
    vi.useFakeTimers();
    const clock = createFixedClock('2026-12-15T12:00:00.000Z');
    const budgetTracker = await makeTempBudgetTracker();
    const ttsProvider: TtsStreamProvider = {
      providerId: 'noop-tts',
      async connect(turnId): Promise<TtsStreamSession> {
        return {
          turnId,
          async pushTextDelta() {},
          async finishText() {},
          async abort() {},
          onPcmChunk: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const llmClient: FastVoiceLlmClient = {
      async streamTurn(): Promise<VoiceTurnStreamResult> {
        return { fullText: 'ok', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: createStubBrainTransport(),
      asrProvider: createNoopAsr,
      ttsProvider,
      llmClient,
      budgetTracker,
      clock,
      idleTimeoutMs: 10_000,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_p03',
      replacedPrior: false,
      socket: sender,
    });

    // Send 0x02 vision frames every 3s for 12s -> must NOT keep idle timer alive
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(3_000);
      await handle.onBinaryFrame?.({
        frameType: 0x02,
        turnId: 1,
        timestampMs: clock.nowMs(),
        jpegBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      });
    }

    expect(
      jsonMessages.some((m) => m.type === 'voice.error' && m.code === 'IDLE_TIMEOUT'),
    ).toBe(true);
    await handle.onClose?.('client_close');
  });

  it('P0-6 & P1-1: barge-in during background task does not re-launch queued tasks; duplicate task_completed is deduplicated with stable IM fallback key', async () => {
    const clock = createFixedClock('2026-12-15T12:00:00.000Z');
    const budgetTracker = await makeTempBudgetTracker();
    const transport = createStubBrainTransport();

    let llmCalls = 0;
    let releaseTtsAbort!: () => void;
    let abortEntered!: () => void;
    const abortEnteredPromise = new Promise<void>((r) => {
      abortEntered = r;
    });
    let llmStarted!: () => void;
    const llmStartedPromise = new Promise<void>((r) => {
      llmStarted = r;
    });

    const ttsProvider: TtsStreamProvider = {
      providerId: 'blocking-abort-tts',
      async connect(turnId): Promise<TtsStreamSession> {
        return {
          turnId,
          async pushTextDelta() {},
          async finishText() {},
          async abort() {
            abortEntered();
            await new Promise<void>((r) => {
              releaseTtsAbort = r;
            });
          },
          onPcmChunk: () => () => {},
          onError: () => () => {},
        };
      },
    };

    const llmClient: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta, signal }): Promise<VoiceTurnStreamResult> {
        llmCalls += 1;
        if (llmCalls === 1) {
          llmStarted();
          onTextDelta('后台任务已经');
          // Wait until aborted by barge-in
          await new Promise<void>((_resolve, reject) => {
            if (signal.aborted) {
              reject(new Error('aborted'));
              return;
            }
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        return { fullText: 'ok', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: transport,
      asrProvider: createNoopAsr,
      ttsProvider,
      llmClient,
      budgetTracker,
      clock,
    });

    const { sender, jsonMessages } = createFakeSender();
    const handle = coordinator.onConnect({
      sessionId: 'vs_p06',
      replacedPrior: false,
      socket: sender,
    });

    const taskDelta = (taskId: string): BrainDeltaEvent => ({
      kind: 'voice.task_completed',
      timestamp: clock.nowIso(),
      voiceSessionId: 'vs_p06',
      taskId,
      fact: {
        factId: `fact_${taskId}`,
        source: 'system',
        category: 'task',
        summary: `done ${taskId}`,
        severity: 'info',
        details: {},
        untrusted: false,
        injectionSuspected: false,
        timestamp: clock.nowIso(),
      },
      suggestedUtterance: `done ${taskId}`,
    });

    // Deliver task_1 twice (P1-1 dedup) + task_2 queued behind it
    await coordinator.handleBrainDeltaEvents([taskDelta('task_1'), taskDelta('task_1'), taskDelta('task_2')]);
    await llmStartedPromise;
    expect(llmCalls).toBe(1);

    // Trigger barge-in while TTS abort is blocked: must NOT launch task_1 or task_2
    const bargeInPromise = handle.onClientMessage?.({
      type: 'voice.barge_in',
      interruptedTurnId: 1,
      playedMs: 0,
    });
    await abortEnteredPromise;
    // Yield microtasks so aborted turn's catch/finally runs while handleBargeIn awaits TTS abort
    await new Promise((r) => setTimeout(r, 20));
    expect(llmCalls).toBe(1);

    releaseTtsAbort();
    await bargeInPromise;
    await new Promise((r) => setTimeout(r, 20));
    expect(llmCalls).toBe(1);
    expect(jsonMessages.filter((m) => m.type === 'voice.turn_aborted')).toHaveLength(1);

    // Close session: remaining unspoken tasks fall back to IM with deterministic taskId keys
    await handle.onClose?.('client_close');
    const keysAfterClose = transport.enqueued.map((e) => e.idempotencyKey);
    expect(keysAfterClose).toEqual([
      'voice_fallback:vs_p06:task_1',
      'voice_fallback:vs_p06:task_2',
    ]);

    // Redelivering task_3 twice while offline -> only 1 fallback event with stable key
    await coordinator.handleBrainDeltaEvents([taskDelta('task_3'), taskDelta('task_3')]);
    expect(transport.enqueued.filter((e) => e.idempotencyKey === 'voice_fallback:vs_p06:task_3')).toHaveLength(1);
  });
});
