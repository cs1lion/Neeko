import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import {
  encodeVoiceAudioDownFrame,
  encodeVoiceVisionUpFrame,
  MAX_VOICE_VISION_BYTES,
  PROTOCOL_VERSION,
  VOICE_CLOSE_CODE_REPLACED,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { VoiceWsClient, type BinarySocketLike } from '../../live/voice-ws-client.js';
import {
  VISION_CAPTURE_JPEG_QUALITY,
  VISION_CAPTURE_MAX_EDGE_PX,
  VISION_CAPTURE_TARGET_BYTES,
  computeVisionScaledSize,
  describeCameraError,
  describeVisionFailure,
  isCameraConstraintFailure,
} from '../vision-capture.js';
import { AdaptiveVadEngine } from '../voice-vad.js';

interface WorkletProgressMsg {
  type: string;
  turnId: number;
  epoch: number;
  playedMs: number;
  playing: boolean;
}

async function instantiatePlaybackWorklet(sampleRate: number) {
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
  const posted: WorkletProgressMsg[] = [];

  class FakeAudioWorkletProcessor {
    public port = {
      onmessage: null as ((ev: { data: unknown }) => void) | null,
      postMessage: (msg: unknown) => {
        posted.push(msg as WorkletProgressMsg);
      },
    };
  }

  const ctx = vm.createContext({
    sampleRate,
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
  return { proc: new registeredClass!(), posted };
}

function domError(name: string, message = ''): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe('Voice Playback Worklet (44.1kHz / 48kHz Resampling, Fade-In, Buffering & Epoch)', () => {
  it.each([
    [48_000],
    [44_100],
  ])('upsamples 1000ms @24kHz cleanly at %iHz with 150ms fade-in, accurate playedMs, and clear reset', async (rate) => {
    const { proc, posted } = await instantiatePlaybackWorklet(rate);

    const pcm1s = new Int16Array(24_000);
    pcm1s.fill(12_000);
    proc.port.onmessage?.({
      data: { type: 'enqueue', turnId: 1, epoch: 3, pcm24Buffer: pcm1s.buffer },
    });

    // First 128-sample block is well inside 150ms fade-in: starts at 0 and ramps up gently
    const firstBlock = new Float32Array(128);
    proc.process([], [[firstBlock]]);
    expect(Math.abs(firstBlock[0]!)).toBeLessThan(0.01);
    expect(firstBlock[127]!).toBeGreaterThan(firstBlock[0]!);
    expect(firstBlock[127]!).toBeLessThan(0.05);

    // Drain remaining blocks of 1000ms @ `rate` Hz (plus 1 trailing block)
    const block = new Float32Array(128);
    const totalBlocks = Math.ceil(rate / 128);
    let maxSteadySample = 0;
    for (let i = 1; i <= totalBlocks; i += 1) {
      proc.process([], [[block]]);
      if (i === totalBlocks - 2) {
        maxSteadySample = Math.max(maxSteadySample, Math.abs(block[0]!));
      }
    }
    expect(maxSteadySample).toBeGreaterThan(0.3);

    const drainedMsg = [...posted].reverse().find((m) => m.type === 'progress' && m.playing === false);
    expect(drainedMsg).toBeDefined();
    expect(drainedMsg!.turnId).toBe(1);
    expect(drainedMsg!.epoch).toBe(3);
    expect(Math.abs(drainedMsg!.playedMs - 1_000)).toBeLessThanOrEqual(2);

    // Clear resets queue and outputs pure silence
    proc.port.onmessage?.({ data: { type: 'clear', turnId: 2, epoch: 4 } });
    const silentBlock = new Float32Array(128);
    proc.process([], [[silentBlock]]);
    expect(silentBlock.every((v) => v === 0)).toBe(true);
  });

  it('buffers >12s without overwriting and stops posting progress when silent', async () => {
    const { proc, posted } = await instantiatePlaybackWorklet(48_000);

    const pcm12s = new Int16Array(24_000 * 12);
    pcm12s.fill(10_000);
    proc.port.onmessage?.({
      data: { type: 'enqueue', turnId: 1, pcm24Buffer: pcm12s.buffer },
    });

    const outBlock = new Float32Array(128);
    for (let i = 0; i < 3750; i += 1) {
      proc.process([], [[outBlock]]);
    }
    expect(outBlock[0]!).toBeGreaterThan(0.2);

    for (let i = 0; i < 1500; i += 1) {
      proc.process([], [[outBlock]]);
    }
    const countAfterDrain = posted.length;
    for (let i = 0; i < 1000; i += 1) {
      proc.process([], [[outBlock]]);
    }
    expect(posted.length).toBe(countAfterDrain);
  });
});

describe('Adaptive VAD & VoiceWsClient Transport', () => {
  it('uses sensitive headset VAD vs conservative speaker VAD while playing', () => {
    const vad = new AdaptiveVadEngine({ profile: 'headset' });
    let triggers = 0;
    for (let i = 0; i < 10; i += 1) {
      const ev = vad.step(0.035, 20, { assistantPlaying: true });
      if (ev === 'speech_start') triggers += 1;
    }
    expect(triggers).toBe(1);

    const speakerVad = new AdaptiveVadEngine({ profile: 'speaker' });
    let speakerTriggers = 0;
    for (let i = 0; i < 10; i += 1) {
      const ev = speakerVad.step(0.035, 20, { assistantPlaying: true });
      if (ev === 'speech_start') speakerTriggers += 1;
    }
    expect(speakerTriggers).toBe(0);

    let strongTriggers = 0;
    for (let i = 0; i < 17; i += 1) {
      const ev = speakerVad.step(0.095, 20, { assistantPlaying: true });
      if (ev === 'speech_start') strongTriggers += 1;
    }
    expect(strongTriggers).toBe(1);
  });

  it('supports configurable hangoverMs on AdaptiveVadEngine while defaulting to 550ms', () => {
    const defaultVad = new AdaptiveVadEngine({ profile: 'headset' });
    for (let i = 0; i < 10; i += 1) {
      defaultVad.step(0.04, 20, { assistantPlaying: false });
    }
    expect(defaultVad.isSpeaking()).toBe(true);
    // 540ms of silence should still hold speaking=true under default 550ms hangover
    for (let i = 0; i < 27; i += 1) {
      expect(defaultVad.step(0.001, 20, { assistantPlaying: false })).toBeNull();
    }
    expect(defaultVad.isSpeaking()).toBe(true);
    expect(defaultVad.step(0.001, 20, { assistantPlaying: false })).toBe('speech_end');
    expect(defaultVad.isSpeaking()).toBe(false);

    const customVad = new AdaptiveVadEngine({ profile: 'headset', hangoverMs: 200 });
    for (let i = 0; i < 10; i += 1) {
      customVad.step(0.04, 20, { assistantPlaying: false });
    }
    expect(customVad.isSpeaking()).toBe(true);
    for (let i = 0; i < 9; i += 1) {
      expect(customVad.step(0.001, 20, { assistantPlaying: false })).toBeNull();
    }
    expect(customVad.step(0.001, 20, { assistantPlaying: false })).toBe('speech_end');
    expect(customVad.isSpeaking()).toBe(false);
  });

  it('VoiceWsClient forwards binary frames, notifies onReconnectExhausted, and never auto-reconnects on 4009', () => {
    vi.useFakeTimers();
    try {
      const sockets: BinarySocketLike[] = [];
      const created: Array<{
        sock: BinarySocketLike;
        triggerClose: (code: number) => void;
        triggerBinary: (buf: Uint8Array) => void;
      }> = [];

      const createSocket = (): BinarySocketLike => {
        const sock: BinarySocketLike = {
          readyState: 1,
          binaryType: 'arraybuffer',
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: vi.fn(),
          close: vi.fn(),
        };
        sockets.push(sock);
        created.push({
          sock,
          triggerClose: (code) => sock.onclose?.({ code, reason: '' }),
          triggerBinary: (buf) => sock.onmessage?.({ data: buf.slice().buffer }),
        });
        return sock;
      };

      const downFrames: Array<{ turnId: number; bytes: number }> = [];
      const closedCodes: number[] = [];

      const client = new VoiceWsClient({
        wsUrl: 'wss://neeko.example.com/ws/voice',
        createSocket,
        onAudioDown: (turnId, _seq, pcm) => downFrames.push({ turnId, bytes: pcm.byteLength }),
        onClose: (code) => closedCodes.push(code),
      });

      client.connect({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });
      expect(sockets).toHaveLength(1);
      created[0]!.sock.onopen?.();
      created[0]!.triggerBinary(encodeVoiceAudioDownFrame(2, 0, new Uint8Array([1, 2, 3, 4])));
      expect(downFrames).toEqual([{ turnId: 2, bytes: 4 }]);

      created[0]!.triggerClose(1006);
      vi.advanceTimersByTime(2_000);
      expect(sockets).toHaveLength(2);
      created[1]!.sock.onopen?.();

      created[1]!.triggerClose(VOICE_CLOSE_CODE_REPLACED);
      vi.advanceTimersByTime(60_000);
      expect(sockets).toHaveLength(2);
      expect(closedCodes).toEqual([1006, 4009]);

      // Separate client verifies onReconnectExhausted after maxReconnectAttempts=1
      let exhaustedCalls = 0;
      const retrySockets: BinarySocketLike[] = [];
      const retryClient = new VoiceWsClient({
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
          retrySockets.push(sock);
          return sock;
        },
        onReconnectExhausted: () => {
          exhaustedCalls += 1;
        },
      });
      retryClient.connect({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });
      retrySockets[0]!.onclose?.({ code: 1006, reason: '' });
      vi.advanceTimersByTime(1500);
      retrySockets[1]!.onclose?.({ code: 1006, reason: '' });
      expect(exhaustedCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Vision Capture — Payload Limits & iPhone-Facing Error Messaging', () => {
  it('keeps the long edge at 512px and encodes q=0.72 under the 120KB WS cap', () => {
    expect(VISION_CAPTURE_MAX_EDGE_PX).toBe(512);
    expect(VISION_CAPTURE_JPEG_QUALITY).toBeCloseTo(0.72, 5);
    expect(VISION_CAPTURE_TARGET_BYTES).toBeLessThan(MAX_VOICE_VISION_BYTES);

    expect(computeVisionScaledSize(4032, 3024)).toEqual({ width: 512, height: 384 });
    expect(computeVisionScaledSize(1080, 1920)).toEqual({ width: 288, height: 512 });
    expect(computeVisionScaledSize(640, 480)).toEqual({ width: 512, height: 384 });
    expect(computeVisionScaledSize(320, 240)).toEqual({ width: 320, height: 240 });
    expect(computeVisionScaledSize(4032, 3024, 768)).toEqual({ width: 768, height: 576 });
  });

  it('rejects frames above the protocol limit at encode time', () => {
    expect(() =>
      encodeVoiceVisionUpFrame(1, 1, new Uint8Array(MAX_VOICE_VISION_BYTES + 1)),
    ).toThrow(/exceeds/i);
    expect(() =>
      encodeVoiceVisionUpFrame(1, 1, new Uint8Array(MAX_VOICE_VISION_BYTES)),
    ).not.toThrow();
  });

  it('maps camera and capture failures to actionable Chinese hints instead of silent drops', () => {
    expect(describeCameraError(domError('NotAllowedError'))).toMatch(/设置 > Safari > 相机/);
    expect(describeCameraError(domError('NotFoundError'))).toBe('未找到可用摄像头');
    expect(describeCameraError(new Error('video_not_ready'))).toMatch(/启动超时/);
    expect(isCameraConstraintFailure(domError('OverconstrainedError'))).toBe(true);
    expect(isCameraConstraintFailure(domError('NotAllowedError'))).toBe(false);

    expect(describeVisionFailure('video_not_ready')).toMatch(/尚未就绪/);
    expect(describeVisionFailure('payload_too_large')).toMatch(/120KB/);
    expect(describeVisionFailure('encode_failed')).toMatch(/编码失败/);
  });
});
