import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { PROTOCOL_VERSION, type VoiceServerMessage } from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { PlaybackQueuePlayer } from '../audio-dsp.js';
import { VoiceSessionController } from '../voice-session-controller.js';
import { VoiceWsClient, type BinarySocketLike } from '../../live/voice-ws-client.js';

describe('Step 5A Review Fix Pass — Client Worklet, Turn State & Reconnect Regressions', () => {
  it('real voice-playback-processor.js buffers >12s without overwriting and stops posting progress when silent', async () => {
    const workletPath = path.resolve(
      __dirname,
      '../../../public/worklets/voice-playback-processor.js',
    );
    const code = await fs.readFile(workletPath, 'utf8');

    let registeredClass: {
      new (): {
        port: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
        process(inputs: unknown[], outputs: Float32Array[][]): boolean;
      };
    } | null = null;
    const posted: Array<{ type: string; playing?: boolean; playedMs?: number }> = [];

    class FakeAudioWorkletProcessor {
      public port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: (msg: unknown) => {
          posted.push(msg as { type: string; playing?: boolean; playedMs?: number });
        },
      };
    }

    const ctx = vm.createContext({
      sampleRate: 48_000,
      AudioWorkletProcessor: FakeAudioWorkletProcessor,
      registerProcessor: (_name: string, cls: typeof registeredClass) => {
        registeredClass = cls;
      },
      Float32Array,
      Int16Array,
      Math,
    });
    vm.runInContext(code, ctx);
    expect(registeredClass).not.toBeNull();

    const proc = new registeredClass!();
    // Push 12 seconds @ 24kHz (288,000 samples) -> must NOT overflow a 6s buffer!
    const pcm12s = new Int16Array(24_000 * 12);
    pcm12s.fill(10_000);
    proc.port.onmessage?.({
      data: { type: 'enqueue', turnId: 1, pcm24Buffer: pcm12s.buffer },
    });

    // Consume 10 seconds @ 48kHz (128 samples per block = 3750 blocks) -> sample 10s must still be non-zero!
    const outBlock = new Float32Array(128);
    for (let i = 0; i < 3750; i += 1) {
      proc.process([], [[outBlock]]);
    }
    expect(outBlock[0]!).toBeGreaterThan(0.2);

    // Drain remaining ~2s + 2 more silent seconds -> progress MUST NOT spam while silent!
    for (let i = 0; i < 1500; i += 1) {
      proc.process([], [[outBlock]]);
    }
    const countAfterDrain = posted.length;
    for (let i = 0; i < 1000; i += 1) {
      proc.process([], [[outBlock]]);
    }
    expect(posted.length).toBe(countAfterDrain);

    // Pure-TS PlaybackQueuePlayer default capacity also holds 12s without overflow
    const mirror = new PlaybackQueuePlayer({ outputSampleRateHz: 48_000 });
    mirror.enqueuePcm16(1, pcm12s);
    const probe = new Float32Array(48_000 * 10);
    expect(mirror.readOutputBlock(probe)).toBe(probe.length);
  });

  it('VoiceWsClient notifies onReconnectExhausted when retries finish', () => {
    vi.useFakeTimers();
    try {
      const created: BinarySocketLike[] = [];
      let exhaustedCalls = 0;
      const client = new VoiceWsClient({
        wsUrl: 'wss://neeko.example.com/ws/voice',
        maxReconnectAttempts: 1,
        createSocket: () => {
          const sock: BinarySocketLike = {
            readyState: 1,
            onopen: null,
            onmessage: null,
            onclose: null,
            onerror: null,
            send: vi.fn(),
            close: vi.fn(),
          };
          created.push(sock);
          return sock;
        },
        onReconnectExhausted: () => {
          exhaustedCalls += 1;
        },
      });

      client.connect({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });
      created[0]!.onclose?.({ code: 1006, reason: '' });
      vi.advanceTimersByTime(1500);
      created[1]!.onclose?.({ code: 1006, reason: '' });
      expect(exhaustedCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('VoiceSessionController keeps speaking until playback drains after turn_end, resets assistantTurnId on voice.ready, and exits thinking on empty ASR', () => {
    const controller = new VoiceSessionController({ wsUrl: 'wss://neeko.example.com/ws/voice' });
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleWorkletPlaybackProgress: (turnId: number, playedMs: number, playing: boolean) => void;
      assistantTurnId: number;
    };

    // Simulate turn 5 previously played, then reconnect sends voice.ready with activeTurnId: 0
    internal.assistantTurnId = 5;
    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_new',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 40,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });
    expect(internal.assistantTurnId).toBe(0);

    // Simulate playing turn 1 -> turn_end arrives BEFORE worklet finishes draining -> stay speaking!
    internal.handleWorkletPlaybackProgress(1, 200, true);
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '还在播音中',
    });
    internal.handleServerMessage({
      type: 'voice.assistant.turn_end',
      turnId: 1,
      fullPlayedText: '还在播音中',
      truncated: false,
    });
    expect(controller.getState().status).toBe('speaking');

    // Now worklet reports playing: false -> transitions cleanly to listening!
    internal.handleWorkletPlaybackProgress(1, 900, false);
    expect(controller.getState().status).toBe('listening');

    // Empty ASR transcript transitions out of thinking -> listening
    (controller as unknown as { updateState: (p: { status: 'thinking' }) => void }).updateState({
      status: 'thinking',
    });
    internal.handleServerMessage({
      type: 'voice.asr.transcript',
      turnId: 2,
      text: '',
      isFinal: true,
    });
    expect(controller.getState().status).toBe('listening');
  });
});
