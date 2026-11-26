import {
  encodeVoiceAudioDownFrame,
  PROTOCOL_VERSION,
  VOICE_CLOSE_CODE_REPLACED,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  downsampleLinearInt16,
  PcmRingBuffer,
  PlaybackQueuePlayer,
} from '../audio-dsp.js';
import { AdaptiveVadEngine } from '../voice-vad.js';
import { VoiceWsClient, type BinarySocketLike } from '../../live/voice-ws-client.js';

describe('Task 5 — Audio DSP, RingBuffer Fade-In & Consumed playedMs, Adaptive VAD, VoiceWsClient', () => {
  it('downsamples 48kHz Float32 to 16kHz Int16 PCM cleanly', () => {
    // 480 samples @ 48kHz = 10ms -> 160 samples @ 16kHz
    const input = new Float32Array(480);
    for (let i = 0; i < input.length; i += 1) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000) * 0.5;
    }
    const out = downsampleLinearInt16(input, 48_000, 16_000);
    expect(out.length).toBe(160);
    // Peak amplitude around 0.5 * 32767 = ~16383
    let maxAbs = 0;
    for (let i = 0; i < out.length; i += 1) {
      maxAbs = Math.max(maxAbs, Math.abs(out[i]!));
    }
    expect(maxAbs).toBeGreaterThan(14_000);
    expect(maxAbs).toBeLessThan(17_500);
  });

  it('tracks consumed-sample playedMs, applies 150ms fade-in, and resets cleanly on clear()', () => {
    const queue = new PlaybackQueuePlayer({
      sourceSampleRateHz: 24_000,
      outputSampleRateHz: 48_000,
      fadeInMs: 150,
      capacitySeconds: 2,
    });

    // Push 24000 samples (1000ms @ 24kHz) for turn 1
    const pcm = new Int16Array(24_000);
    pcm.fill(16_384); // ~0.5 full scale
    queue.enqueuePcm16(1, pcm);

    // Consume first 128 samples @ 48kHz (~2.67ms, well inside 150ms fade-in)
    const firstBlock = new Float32Array(128);
    queue.readOutputBlock(firstBlock);
    // Fade-in starts near 0 and ramps up gently
    expect(Math.abs(firstBlock[0]!)).toBeLessThan(0.01);
    expect(firstBlock[127]!).toBeGreaterThan(firstBlock[0]!);
    expect(firstBlock[127]!).toBeLessThan(0.05);

    // Consume 48000 * 0.2 = 9600 samples (~200ms total -> past 150ms fade-in)
    const block = new Float32Array(9_600);
    queue.readOutputBlock(block);
    // At end of 200ms, fade-in gain is 1.0 (~0.5 amplitude)
    expect(block[9_599]!).toBeGreaterThan(0.48);
    // Consumed ~9728 / 48000 = ~202ms
    expect(queue.getPlayedMs()).toBeGreaterThanOrEqual(200);
    expect(queue.getPlayedMs()).toBeLessThanOrEqual(210);

    // Clear resets ring and playedMs
    queue.clear(2);
    expect(queue.getPlayedMs()).toBe(0);
    const silent = new Float32Array(64);
    queue.readOutputBlock(silent);
    expect(silent.every((v) => v === 0)).toBe(true);

    // Ring buffer standalone wrap test
    const ring = new PcmRingBuffer(8);
    ring.push(new Float32Array([1, 2, 3, 4, 5]));
    const pop1 = new Float32Array(3);
    expect(ring.popInto(pop1)).toBe(3);
    expect(Array.from(pop1)).toEqual([1, 2, 3]);
    ring.push(new Float32Array([6, 7, 8, 9]));
    const pop2 = new Float32Array(6);
    expect(ring.popInto(pop2)).toBe(6);
    expect(Array.from(pop2)).toEqual([4, 5, 6, 7, 8, 9]);
  });

  it('uses sensitive headset VAD vs conservative speaker VAD while playing', () => {
    const vad = new AdaptiveVadEngine({ profile: 'headset' });
    // Moderate conversational voice RMS 0.035 for 200ms (10 frames * 20ms)
    let triggers = 0;
    for (let i = 0; i < 10; i += 1) {
      const ev = vad.step(0.035, 20, { assistantPlaying: true });
      if (ev === 'speech_start') triggers += 1;
    }
    expect(triggers).toBe(1); // ~180ms triggers cleanly in headset mode

    // Switch to speaker mode while assistant is playing -> 0.035 RMS over 200ms MUST NOT false-trigger!
    const speakerVad = new AdaptiveVadEngine({ profile: 'speaker' });
    let speakerTriggers = 0;
    for (let i = 0; i < 10; i += 1) {
      const ev = speakerVad.step(0.035, 20, { assistantPlaying: true });
      if (ev === 'speech_start') speakerTriggers += 1;
    }
    expect(speakerTriggers).toBe(0);

    // Stronger near-field speaker barge-in RMS 0.095 for 340ms (17 frames * 20ms) DOES trigger
    let strongTriggers = 0;
    for (let i = 0; i < 17; i += 1) {
      const ev = speakerVad.step(0.095, 20, { assistantPlaying: true });
      if (ev === 'speech_start') strongTriggers += 1;
    }
    expect(strongTriggers).toBe(1);
  });

  it('VoiceWsClient never auto-reconnects when closed with 4009 and forwards binary frames', () => {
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

      // Abnormal close (1006) -> schedules reconnect
      created[0]!.triggerClose(1006);
      vi.advanceTimersByTime(2_000);
      expect(sockets).toHaveLength(2);
      created[1]!.sock.onopen?.();

      // Replaced close (4009) -> MUST NOT auto-reconnect!
      created[1]!.triggerClose(VOICE_CLOSE_CODE_REPLACED);
      vi.advanceTimersByTime(60_000);
      expect(sockets).toHaveLength(2);
      expect(closedCodes).toEqual([1006, 4009]);
    } finally {
      vi.useRealTimers();
    }
  });
});
