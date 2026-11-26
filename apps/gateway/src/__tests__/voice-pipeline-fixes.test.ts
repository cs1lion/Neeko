import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { FileMemoryStore } from '../../../../packages/memory/src/index.js';
import { GovernedBrain, SqliteBrainStore } from '../../../brain/src/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AliyunParaformerAsrAdapter } from '../voice/asr-paraformer.js';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { OpenAiFastVoiceLlmClient, type FastVoiceLlmClient } from '../voice/fast-voice-llm.js';
import { MiniMaxTtsStreamProvider } from '../voice/tts-minimax.js';
import { decodeMsgpack, encodeMsgpack } from '../voice/tts-fish.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../voice/voice-ws-server.js';
import { GatewayServer } from '../gateway-server.js';

describe('Step 5A Review Fix Pass — Gateway & Brain Regressions (RED->GREEN)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-voice-fix-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('Paraformer returns session synchronously, buffers pre-roll before task-started, accumulates multi-sentence utterances, and avoids unhandled rejections on mid-stream error', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    try {
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const sentBinary: Uint8Array[] = [];
      let taskIdSeen = '';

      const fakeSocket = {
        readyState: 1,
        addEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          arr.push(cb);
          listeners.set(type, arr);
        },
        removeEventListener(type: string, cb: (ev: unknown) => void) {
          const arr = listeners.get(type) ?? [];
          listeners.set(type, arr.filter((fn) => fn !== cb));
        },
        send(data: string | Uint8Array) {
          if (typeof data === 'string') {
            const parsed = JSON.parse(data) as { header?: { action?: string; task_id?: string } };
            if (parsed.header?.action === 'run-task') {
              taskIdSeen = parsed.header.task_id ?? '';
            } else if (parsed.header?.action === 'finish-task') {
              for (const cb of listeners.get('message') ?? []) {
                cb({
                  data: JSON.stringify({
                    header: { event: 'result-generated', task_id: taskIdSeen },
                    payload: { output: { sentence: { text: '第一句。', sentence_end: true } } },
                  }),
                });
                cb({
                  data: JSON.stringify({
                    header: { event: 'result-generated', task_id: taskIdSeen },
                    payload: { output: { sentence: { text: '第二句。', sentence_end: true } } },
                  }),
                });
                cb({
                  data: JSON.stringify({
                    header: { event: 'task-finished', task_id: taskIdSeen },
                  }),
                });
              }
            }
          } else {
            sentBinary.push(data);
          }
        },
        close() {},
      };

      const adapter = new AliyunParaformerAsrAdapter({
        apiKey: 'test-key',
        createSocket: () => {
          setTimeout(() => {
            for (const cb of listeners.get('open') ?? []) cb({});
          }, 15);
          return fakeSocket as unknown as ReturnType<
            typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
          >;
        },
      });

      // startUtterance MUST return before open/task-started so early pushPcm is buffered, not dropped!
      const session = await adapter.startUtterance(1);
      await session.pushPcm(new Uint8Array([1, 2, 3, 4]));
      expect(sentBinary).toHaveLength(0); // Still waiting on open + task-started

      // Wait for open + emit task-started
      await new Promise((r) => setTimeout(r, 30));
      for (const cb of listeners.get('message') ?? []) {
        cb({ data: JSON.stringify({ header: { event: 'task-started', task_id: taskIdSeen } }) });
      }
      await new Promise((r) => setTimeout(r, 10));
      expect(sentBinary).toHaveLength(1); // Flushed buffered pre-roll PCM!

      const finalText = await session.finishUtterance();
      expect(finalText).toBe('第一句。第二句。');

      // Now test mid-utterance WS error with empty ErrorEvent.message (undici quirk) -> no UnhandledRejection!
      listeners.clear();
      const s2 = await adapter.startUtterance(2);
      const errObserved: Error[] = [];
      s2.onError((e) => errObserved.push(e));
      await new Promise((r) => setTimeout(r, 25));
      for (const cb of listeners.get('error') ?? []) {
        cb({ message: '', error: new Error('ECONNREFUSED upstream') });
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(errObserved.length).toBeGreaterThanOrEqual(1);
      expect(errObserved[0]!.message).toContain('ECONNREFUSED');
      await expect(s2.finishUtterance()).rejects.toThrow();
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('MiniMax HTTPS serializes concurrent pushTextDelta calls, Fish decodes float32/int32 MsgPack, and LLM normalizes fireAtIso', async () => {
    const order: string[] = [];
    let activeFetches = 0;
    let maxConcurrent = 0;
    const provider = new MiniMaxTtsStreamProvider({
      apiKey: 'mm-key',
      transport: 'https',
      fetchFn: (async (_url, init) => {
        activeFetches += 1;
        maxConcurrent = Math.max(maxConcurrent, activeFetches);
        const body = JSON.parse(String(init?.body)) as { text: string };
        await new Promise((r) => setTimeout(r, body.text === '第一句。' ? 25 : 5));
        order.push(body.text);
        activeFetches -= 1;
        return new Response('data: {"data":{"audio":"0a0b"}}\n\n', { status: 200 });
      }) as typeof fetch,
    });

    const sess = await provider.connect(1, { voiceId: 'v1' });
    await Promise.all([sess.pushTextDelta('第一句。'), sess.pushTextDelta('第二句。')]);
    await sess.finishText();
    expect(maxConcurrent).toBe(1);
    expect(order).toEqual(['第一句。', '第二句。']);

    // Fish decodeMsgpack supports float32 (0xca) & int8 (0xd0)
    const floatBytes = new Uint8Array(5);
    floatBytes[0] = 0xca;
    new DataView(floatBytes.buffer).setFloat32(1, 1.5, false);
    expect(decodeMsgpack(floatBytes)).toBeCloseTo(1.5, 4);
    expect(decodeMsgpack(new Uint8Array([0xd0, 0xf6]))).toBe(-10);
    expect(encodeMsgpack({ ok: true })).toBeInstanceOf(Uint8Array);

    // summarizeCall normalizes +08:00 offset into valid UTC Z datetime
    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'm',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summaryText: '测试总结',
                    todos: [{ label: '提醒', fireAtIso: '2026-11-25T21:00:00+08:00' }],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    const sum = await llm.summarizeCall({
      transcriptHighlights: ['主人: hi'],
      validTurnCount: 1,
      endReason: 'user_hangup',
      durationSec: 10,
    });
    expect(sum.todos[0]?.fireAtIso).toBe('2026-11-25T13:00:00.000Z');
  });

  it('VoiceSessionCoordinator: silent progress does not defeat idle timeout, fallback uses direct IM (no fake user_im LLM loop), and Gateway closes /ws/voice with VOICE_DISABLED when unconfigured', async () => {
    vi.useFakeTimers();
    try {
      const clock = createFixedClock('2026-11-25T12:00:00.000Z');
      const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
      const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
      const brain = new GovernedBrain({ brainStore, memoryStore, clock });
      await brain.start();

      const emitted: unknown[] = [];
      brain.onDelta((batch) => {
        emitted.push(...batch);
      });

      const budget = new VoiceBudgetTracker({
        usageFilePath: path.join(tmpDir, 'u.json'),
        clock,
      });
      await budget.init();

      const asr: AsrStreamProvider = {
        providerId: 'fake',
        async startUtterance(turnId) {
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
      const tts: TtsStreamProvider = {
        providerId: 'fake',
        async connect(turnId) {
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
      const llm: FastVoiceLlmClient = {
        async streamTurn() {
          return { fullText: '', toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      };

      const coordinator = new VoiceSessionCoordinator({
        brainTransport: {
          healthCheck: async () => true,
          getSnapshot: () => brain.getSnapshot(),
          getVoiceContext: () => brain.getVoiceContext(),
          enqueueEvent: (ev) => brain.enqueueEvent(ev, { scheduleFlush: true }),
          simulate: async () => ({ eventId: 'x', inserted: true }),
          debugEmotion: async () => ({}),
          debugDreaming: async () => ({}),
        },
        asrProvider: asr,
        ttsProvider: tts,
        llmClient: llm,
        budgetTracker: budget,
        idleTimeoutMs: 1_000,
        clock,
      });

      const sentMsgs: VoiceServerMessage[] = [];
      let closedCode: number | undefined;
      const sender: VoiceSocketSender = {
        sendJson: (m) => sentMsgs.push(m),
        sendBinary: () => {},
        close: (code) => {
          closedCode = code;
        },
        isOpen: () => closedCode === undefined,
      };

      const handle = coordinator.onConnect({
        sessionId: 'vs_idle',
        replacedPrior: false,
        socket: sender,
      });
      await handle.onClientMessage?.({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });

      // Send playback.progress every 200ms -> MUST NOT defeat the 1000ms idle timeout!
      for (let i = 0; i < 6; i += 1) {
        await vi.advanceTimersByTimeAsync(200);
        await handle.onClientMessage?.({
          type: 'voice.playback.progress',
          turnId: 1,
          playedMs: i * 200,
        });
      }
      expect(sentMsgs.some((m) => m.type === 'voice.error' && m.code === 'IDLE_TIMEOUT')).toBe(true);

      // Voice task completed AFTER hangup -> falls back through Brain without polluting conversation_turns as user speech
      await coordinator.handleBrainDeltaEvents([
        {
          kind: 'voice.task_completed',
          voiceSessionId: 'vs_idle',
          taskId: 't_fb_1',
          fact: {
            factId: 'f1',
            source: 'github',
            category: 'ci_alert',
            summary: 'CI 全绿',
            severity: 'info',
            details: {},
            untrusted: true,
            injectionSuspected: false,
            timestamp: clock.nowIso(),
          },
          suggestedUtterance: '刚帮你确认了，CI 全绿。',
          timestamp: clock.nowIso(),
        },
      ]);
      await brain.flush();
      const userTurns = brainStore
        .listRecentConversationTurns(10)
        .filter((t) => t.role === 'user');
      expect(userTurns).toHaveLength(0);
      await brain.stop();
    } finally {
      vi.useRealTimers();
    }

    // Gateway /api/auth/me reports voiceEnabled=false when unconfigured
    const gw = new GatewayServer({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('x');
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: '1', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
      },
      internalToken: 'tok',
      port: 0,
    });
    const started = await gw.start();
    try {
      const authRes = await fetch(`${started.url}/api/auth/me`);
      const authJson = (await authRes.json()) as { voiceEnabled?: boolean };
      expect(authJson.voiceEnabled).toBe(false);

      // /ws/voice immediately sends VOICE_DISABLED and closes with 1008 when disabled
      const { WebSocket } = await import('ws');
      const wsResult = await new Promise<{ messages: unknown[]; code: number }>((resolve) => {
        const ws = new WebSocket(`${started.wsUrl}/ws/voice`);
        const messages: unknown[] = [];
        ws.on('message', (d) => messages.push(JSON.parse(d.toString())));
        ws.on('close', (code) => resolve({ messages, code }));
      });
      expect(wsResult.code).toBe(1008);
      expect(wsResult.messages[0]).toMatchObject({ type: 'voice.error', code: 'VOICE_DISABLED' });
    } finally {
      await gw.stop();
    }
  });

  it('PipelineRealtimeSessionProvider supports audio sendAudioChunk + commitAudio, and VoiceSessionCoordinator isolates per-session ASR + handles tts.onError cleanly', async () => {
    const { PipelineRealtimeSessionProvider } = await import('../voice/pipeline-provider.js');
    let startedAsrCount = 0;
    const makeAsr = (): AsrStreamProvider => ({
      providerId: 'fake',
      async startUtterance(turnId) {
        startedAsrCount += 1;
        return {
          turnId,
          async pushPcm() {},
          async finishUtterance() {
            return '早安 Neeko';
          },
          async abort() {},
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        };
      },
    });
    const fakeTts: TtsStreamProvider = {
      providerId: 'fake',
      async connect(turnId) {
        return {
          turnId,
          async pushTextDelta() {},
          async finishText() {},
          async abort() {},
          onPcmChunk: (cb) => {
            cb(new Uint8Array([1, 2]), 0);
            return () => {};
          },
          onError: () => () => {},
        };
      },
    };
    const fakeLlm: FastVoiceLlmClient = {
      async streamTurn({ onTextDelta }) {
        onTextDelta('早安呀。');
        return { fullText: '早安呀。', toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const rtProvider = new PipelineRealtimeSessionProvider({
      asrProvider: makeAsr(),
      ttsProvider: fakeTts,
      llmClient: fakeLlm,
    });
    const rtSession = await rtProvider.connect({
      sessionId: 'rt_1',
      systemInstructions: 'be nice',
    });
    const finals: string[] = [];
    rtSession.onTranscript((ev) => {
      if (ev.isFinal) finals.push(`${ev.role}:${ev.text}`);
    });
    await rtSession.sendAudioChunk({
      data: new Uint8Array(640),
      mimeType: 'audio/pcm',
      sampleRateHz: 16_000,
      timestampMs: 0,
    });
    const committed = await rtSession.commitAudio();
    expect(committed).toBe('早安 Neeko');
    expect(finals).toEqual(['user:早安 Neeko', 'assistant:早安呀。']);
    await rtSession.disconnect();

    // Coordinator isolates ASR provider per session and surfaces tts.onError cleanly
    let ttsErrorCb: ((err: Error) => void) | null = null;
    const coordinator = new VoiceSessionCoordinator({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('x');
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: '1', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
      },
      asrProvider: () => makeAsr(),
      ttsProvider: {
        providerId: 'err-tts',
        async connect(turnId) {
          return {
            turnId,
            async pushTextDelta() {
              ttsErrorCb?.(new Error('TTS upstream reset'));
            },
            async finishText() {},
            async abort() {},
            onPcmChunk: () => () => {},
            onError: (cb) => {
              ttsErrorCb = cb;
              return () => {};
            },
          };
        },
      },
      llmClient: fakeLlm,
      budgetTracker: new VoiceBudgetTracker({ usageFilePath: path.join(tmpDir, 'b2.json') }),
    });

    const msgs: VoiceServerMessage[] = [];
    const h = coordinator.onConnect({
      sessionId: 'vs_err',
      replacedPrior: false,
      socket: {
        sendJson: (m) => msgs.push(m),
        sendBinary: () => {},
        close: () => {},
        isOpen: () => true,
      },
    });
    await h.onClientMessage?.({
      type: 'voice.utterance.start',
      turnId: 1,
    });
    await h.onClientMessage?.({
      type: 'voice.utterance.end',
      turnId: 1,
    });
    expect(startedAsrCount).toBe(2);
    expect(msgs.some((m) => m.type === 'voice.error' && m.code === 'TTS_STREAM_ERROR')).toBe(true);
  });

  it('OpenAiFastVoiceLlmClient includes thinking.type=disabled only on vision turns when visionDisableThinking=true', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'text-k',
      textModel: 'qwen-turbo',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'vis-k',
      visionModel: 'glm-4.6v-flash',
      visionDisableThinking: true,
      fetchFn: (async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('data: {"choices":[{"delta":{"content":"看到啦。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });

    const ac = new AbortController();
    await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '纯文本测试',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看一眼桌面',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });

    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]?.model).toBe('qwen-turbo');
    expect(capturedBodies[0]?.thinking).toBeUndefined();
    expect(capturedBodies[1]?.model).toBe('glm-4.6v-flash');
    expect(capturedBodies[1]?.thinking).toEqual({ type: 'disabled' });
  });

  it('FishAudioTtsStreamProvider passes s2.1-pro-free, bills 0 CNY for free model vs UTF-8 bytes for s2.1-pro, and handles 429/402 cleanly without key leaks', async () => {
    const { FishAudioTtsStreamProvider } = await import('../voice/tts-fish.js');

    // 1) s2.1-pro-free passthrough & 429 jittered retry -> 2nd attempt succeeds
    const seenHeaders: Array<Record<string, string> | undefined> = [];
    let attempt = 0;
    const fish = new FishAudioTtsStreamProvider({
      apiKey: 'secret-fish-key',
      model: 's2.1-pro-free',
      createSocket: (_url, init) => {
        attempt += 1;
        seenHeaders.push(init?.headers);
        const listeners = new Map<string, Array<(ev: unknown) => void>>();
        const sock = {
          readyState: 1,
          binaryType: 'arraybuffer',
          addEventListener(type: string, cb: (ev: unknown) => void) {
            const arr = listeners.get(type) ?? [];
            arr.push(cb);
            listeners.set(type, arr);
          },
          removeEventListener(type: string, cb: (ev: unknown) => void) {
            listeners.set(
              type,
              (listeners.get(type) ?? []).filter((fn) => fn !== cb),
            );
          },
          send() {},
          close() {},
        };
        setTimeout(() => {
          if (attempt === 1) {
            for (const cb of listeners.get('error') ?? []) {
              cb({ message: 'Unexpected server response: 429 Bearer secret-fish-key' });
            }
          } else {
            for (const cb of listeners.get('open') ?? []) cb({});
          }
        }, 5);
        return sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    const session = await fish.connect(1, { voiceId: 'ref_1' });
    expect(attempt).toBe(2);
    expect(seenHeaders[0]?.model).toBe('s2.1-pro-free');
    await session.abort();

    // 2) 402 insufficient balance fails cleanly with sanitized diagnostic & no API key leak
    const fish402 = new FishAudioTtsStreamProvider({
      apiKey: 'secret-fish-key',
      model: 's2.1-pro',
      createSocket: () => {
        const listeners = new Map<string, Array<(ev: unknown) => void>>();
        const sock = {
          readyState: 1,
          addEventListener(type: string, cb: (ev: unknown) => void) {
            const arr = listeners.get(type) ?? [];
            arr.push(cb);
            listeners.set(type, arr);
          },
          removeEventListener(type: string, cb: (ev: unknown) => void) {
            listeners.set(
              type,
              (listeners.get(type) ?? []).filter((fn) => fn !== cb),
            );
          },
          send() {},
          close() {},
        };
        setTimeout(() => {
          for (const cb of listeners.get('error') ?? []) {
            cb({ message: 'HTTP 402 Payment Required Bearer secret-fish-key' });
          }
        }, 5);
        return sock as unknown as ReturnType<
          typeof import('../voice/ws-proxy.js').createProxyAwareWebSocket
        >;
      },
    });
    await expect(fish402.connect(2, { voiceId: 'ref_1' })).rejects.toThrow(
      /HTTP 402.*NEEKO_FISH_MODEL=s2\.1-pro/,
    );
    await fish402.connect(2, { voiceId: 'ref_1' }).catch((err: Error) => {
      expect(err.message).not.toContain('secret-fish-key');
    });

    // 3) Budget tracker bills s2.1-pro-free at 0 CNY and s2.1-pro at UTF-8 byte rate
    const tracker = new VoiceBudgetTracker({
      usageFilePath: path.join(tmpDir, 'fish-budget.json'),
      monthlyBudgetCny: 50,
    });
    await tracker.init();
    tracker.recordTtsText('你好世界', 'fish', 's2.1-pro-free'); // 12 UTF-8 bytes
    expect(tracker.getSnapshot().dailyTtsChars).toBe(12);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBe(0);

    tracker.recordTtsText('你好世界', 'fish', 's2.1-pro'); // 12 * (15 / 1_000_000) * 7.2 = 0.001296
    expect(tracker.getSnapshot().dailyTtsChars).toBe(24);
    expect(tracker.getSnapshot().monthlyEstimatedCny).toBeCloseTo(0.001296, 6);
  });

  it('GLM-4.6V-Flash auto-disables thinking, enforces single-flight, and degrades to text-only on 403/429 cooldown', async () => {
    const calls: Array<{ model: string; hasVision: boolean; thinking?: unknown }> = [];
    const logs: string[] = [];
    let releaseFirstVision!: () => void;
    const firstVisionGate = new Promise<void>((r) => {
      releaseFirstVision = r;
    });

    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      textApiKey: 'text-k',
      textModel: 'qwen-turbo',
      visionBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      visionApiKey: 'vis-k',
      visionModel: 'glm-4.6v-flash',
      // omit visionDisableThinking -> auto-true for glm-4.*v*
      visionCooldownMs: 30_000,
      onLog: (l) => logs.push(l),
      fetchFn: (async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          model: string;
          thinking?: unknown;
          messages: Array<{ content: unknown }>;
        };
        const hasVision = Array.isArray(body.messages.at(-1)?.content);
        calls.push({ model: body.model, hasVision, thinking: body.thinking });

        if (hasVision && calls.length === 1) {
          await firstVisionGate;
          return new Response('data: {"choices":[{"delta":{"content":"看到啦。"}}]}\n\ndata: [DONE]\n\n', {
            status: 200,
          });
        }
        if (hasVision) {
          return new Response('AllocationQuota.FreeTierOnly', { status: 403 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"纯文本兜底。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });

    const ac = new AbortController();
    // Start 1st vision call (in-flight), then fire 2nd vision call -> single-flight drops vision on 2nd!
    const p1 = llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第一帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    const p2 = llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第二帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    releaseFirstVision();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.fullText).toBe('看到啦。');
    expect(r2.fullText).toBe('纯文本兜底。');
    expect(calls[0]).toEqual({
      model: 'glm-4.6v-flash',
      hasVision: true,
      thinking: { type: 'disabled' },
    });
    expect(calls[1]).toEqual({ model: 'qwen-turbo', hasVision: false, thinking: undefined });

    // Next vision call returns HTTP 403 -> degrades transparently to text-only and enters cooldown!
    const r3 = await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第三帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(r3.fullText).toBe('纯文本兜底。');
    expect(logs.some((l) => l.includes('403') && l.includes('cooldown'))).toBe(true);

    // 4th vision call during cooldown skips vision directly without hitting vision endpoint
    const callsBefore4 = calls.length;
    const r4 = await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '看第四帧',
      visionJpegBase64: 'AQID',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(r4.fullText).toBe('纯文本兜底。');
    expect(calls.length).toBe(callsBefore4 + 1);
    expect(calls.at(-1)?.hasVision).toBe(false);

    // Spark text model auto-disables thinking so max_tokens=260 isn't burned on reasoning_content
    const sparkBodies: Array<Record<string, unknown>> = [];
    const sparkLlm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
      textApiKey: 'sk',
      textModel: 'spark-x2.6-4b',
      fetchFn: (async (_url, init) => {
        sparkBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response('data: {"choices":[{"delta":{"content":"收到。"}}]}\n\ndata: [DONE]\n\n', {
          status: 200,
        });
      }) as typeof fetch,
    });
    await sparkLlm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'hi',
      signal: ac.signal,
      onTextDelta: () => {},
    });
    expect(sparkBodies[0]?.thinking).toEqual({ type: 'disabled' });
  });
});
