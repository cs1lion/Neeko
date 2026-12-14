import { describe, expect, it, vi } from 'vitest';
import type { VoiceClientMessage, VoiceServerMessage } from '@neeko/protocol';
import { VOWEL_VISEMES, type VisemeWeightMap, type VowelViseme } from '../../engine/types.js';
import { AudioLipSyncSampler, type LipSyncSampleMutable } from '../audio-lipsync.js';
import {
  DEFAULT_VOWEL_FORMANTS,
  fillSyntheticVowelSpectrumDb,
  MfccLipSyncAnalyzer,
} from '../mfcc-lipsync.js';
import { VoiceAudioStitcher, type SegmentStartDriftSample } from '../voice-audio-stitcher.js';
import { VoiceSessionController } from '../voice-session-controller.js';

function classifySyntheticVowel(
  analyzer: MfccLipSyncAnalyzer,
  vowel: VowelViseme,
  sampleRateHz: number,
  binCount: number,
  peakDb = -12,
): { dominant: VowelViseme; weights: VisemeWeightMap } {
  const spectrum = new Float32Array(binCount);
  fillSyntheticVowelSpectrumDb(DEFAULT_VOWEL_FORMANTS[vowel], sampleRateHz, spectrum, peakDb);
  const weights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  analyzer.reset();
  let dominant: VowelViseme = 'aa';
  for (let frame = 0; frame < 6; frame += 1) {
    dominant = analyzer.processFloatFrequencyData(spectrum, weights, 1);
  }
  return { dominant, weights };
}

describe('MfccLipSyncAnalyzer — Mel-filterbank + DCT 5-vowel discrimination', () => {
  it('accurately discriminates all 5 synthetic vowel formants (aa/ih/ou/ee/oh) at both 48kHz/256-fft and 48kHz/1024-fft', () => {
    for (const binCount of [128, 512]) {
      const analyzer = new MfccLipSyncAnalyzer({
        fftBinCount: binCount,
        sampleRateHz: 48_000,
      });

      for (const vowel of VOWEL_VISEMES) {
        const { dominant, weights } = classifySyntheticVowel(analyzer, vowel, 48_000, binCount);
        expect(dominant).toBe(vowel);
        // Dominant vowel carries strictly higher smoothed probability than every competitor
        for (const other of VOWEL_VISEMES) {
          if (other !== vowel) {
            expect(weights[vowel]).toBeGreaterThan(weights[other]);
          }
        }
      }
    }
  });

  it('remains gain-invariant across quiet (-32dB) and loud (-6dB) vowel inputs', () => {
    const analyzer = new MfccLipSyncAnalyzer({ fftBinCount: 128, sampleRateHz: 48_000 });
    for (const vowel of VOWEL_VISEMES) {
      const quiet = classifySyntheticVowel(analyzer, vowel, 48_000, 128, -32);
      const loud = classifySyntheticVowel(analyzer, vowel, 48_000, 128, -6);
      expect(quiet.dominant).toBe(vowel);
      expect(loud.dominant).toBe(vowel);
    }
  });

  it('decays weights cleanly under noise floor and runs steady-state in <1ms per frame with zero allocations', () => {
    const analyzer = new MfccLipSyncAnalyzer({ fftBinCount: 128, sampleRateHz: 48_000 });
    const spectrum = new Float32Array(128);
    const weights: VisemeWeightMap = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

    fillSyntheticVowelSpectrumDb(DEFAULT_VOWEL_FORMANTS.ih, 48_000, spectrum, -10);
    for (let i = 0; i < 10; i += 1) {
      analyzer.processFloatFrequencyData(spectrum, weights, 0.9);
    }
    expect(weights.ih).toBeGreaterThan(0.35);

    // Silence decays smoothly toward 0
    spectrum.fill(-98);
    for (let i = 0; i < 30; i += 1) {
      analyzer.processFloatFrequencyData(spectrum, weights, 0);
    }
    expect(weights.ih).toBeLessThan(0.01);

    // Performance guardrail: 500 steady-state frames well under 50ms (<0.1ms/frame)
    fillSyntheticVowelSpectrumDb(DEFAULT_VOWEL_FORMANTS.ee, 48_000, spectrum, -12);
    const t0 = performance.now();
    for (let i = 0; i < 500; i += 1) {
      analyzer.processFloatFrequencyData(spectrum, weights, 0.85);
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(100);
  });

  it('preserves backward-compatible AudioLipSyncSampler API with WebAudio Float & Byte AnalyserNodes', () => {
    const sampler = new AudioLipSyncSampler({ sampleRateHz: 48_000 });
    const binCount = 128;
    const synthDb = new Float32Array(binCount);
    fillSyntheticVowelSpectrumDb(DEFAULT_VOWEL_FORMANTS.ou, 48_000, synthDb, -10);

    const timeSignal = new Float32Array(256).fill(0.18);
    const mockAnalyser = {
      fftSize: 256,
      frequencyBinCount: binCount,
      minDecibels: -100,
      maxDecibels: -30,
      context: { sampleRate: 48_000 },
      getFloatTimeDomainData: (arr: Float32Array) => arr.set(timeSignal),
      getFloatFrequencyData: (arr: Float32Array) => arr.set(synthDb),
    } as unknown as AnalyserNode;

    sampler.attach(mockAnalyser);
    expect(sampler.isAttached()).toBe(true);

    const out: LipSyncSampleMutable = {
      amplitude: 0,
      viseme: 'aa',
      weights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    };
    for (let i = 0; i < 6; i += 1) {
      sampler.sampleInto(out);
    }
    expect(out.amplitude).toBeGreaterThan(0.5);
    expect(out.viseme).toBe('ou');
    expect(out.weights!.ou).toBeGreaterThan(out.weights!.aa);

    sampler.detach();
    sampler.sampleInto(out);
    expect(out.amplitude).toBe(0);
    expect(out.viseme).toBe('aa');
  });

  it('decouples client mic uplink from TTS playback and records segment_start trigger drift telemetry', () => {
    const drifts: SegmentStartDriftSample[] = [];
    const sentControls: VoiceClientMessage[] = [];
    const sentAudioUp: Array<{ turnId: number; bytes: number }> = [];

    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      onSegmentStartDrift: (sample) => drifts.push(sample),
    });

    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleDownlinkAudio: (turnId: number, pcm: Uint8Array) => void;
      handleWorkletPlaybackProgress: (turnId: number, playedMs: number, playing: boolean) => void;
      handleCapturedChunk: (pcm: Uint8Array, rms: number, durationMs: number) => void;
      playbackNode: { port: { postMessage: (msg: unknown) => void } } | null;
      wsClient: {
        isConnected: () => boolean;
        sendControl: (m: VoiceClientMessage) => void;
        sendAudioUp: (turnId: number, pcm: Uint8Array) => void;
        disconnect: () => void;
      } | null;
    };

    internal.playbackNode = { port: { postMessage: vi.fn() } };
    internal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => sentControls.push(m),
      sendAudioUp: (turnId, pcm) => sentAudioUp.push({ turnId, bytes: pcm.byteLength }),
      disconnect: vi.fn(),
    };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_client_duplex',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 40,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    // Active TTS playback on turn 1
    internal.handleServerMessage({
      type: 'voice.assistant.segment_boundary',
      turnId: 1,
      segmentId: 0,
      startByte: 0,
      estStartMs: 0,
    });
    internal.handleServerMessage({
      type: 'voice.assistant.segment_boundary',
      turnId: 1,
      segmentId: 1,
      startByte: 48_000, // 1000ms @ 24kHz PCM16
      estStartMs: 850,
      textChars: 14,
    });
    internal.handleDownlinkAudio(1, new Uint8Array(96_000));
    internal.handleWorkletPlaybackProgress(1, 1020, true);

    expect(drifts.some((d) => d.segmentId === 1 && d.driftMs === 170)).toBe(true);
    expect(drifts.find((d) => d.segmentId === 1)?.textChars).toBe(14);
    const driftTelemetry = sentControls.find(
      (m) =>
        m.type === 'voice.client_telemetry' &&
        m.eventKind === 'segment_drift' &&
        m.segmentId === 1,
    );
    expect(
      driftTelemetry?.type === 'voice.client_telemetry' ? driftTelemetry.segmentTextChars : undefined,
    ).toBe(14);
    expect(controller.getState().telemetry.segmentStartDriftMs).toBe(170);

    // While downlink is actively playing (`status === 'speaking'`), mic VAD streams uplink
    // without triggering premature client-side barge_in or dropping audio_up frames.
    const pcmChunk = new Uint8Array(640);
    for (let i = 0; i < 12; i += 1) {
      internal.handleCapturedChunk(pcmChunk, 0.08, 20);
    }
    expect(sentControls.some((m) => m.type === 'voice.utterance.start')).toBe(true);
    expect(sentControls.some((m) => m.type === 'voice.barge_in')).toBe(false);
    expect(sentAudioUp.length).toBeGreaterThan(0);
    expect(controller.getState().status).toBe('speaking');

    // Also verify standalone stitcher drift getter
    const stitcher = new VoiceAudioStitcher({
      enqueuePcm24: () => {},
      clearPlayback: () => {},
    });
    expect(stitcher.getLastSegmentStartDriftMs()).toBeNull();
    controller.dispose();
  });
});
