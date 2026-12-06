import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VoiceServerEnvelope } from '../../live/voice-ws-client.js';
import { FoleySoundBank, type FoleyManifestEntry } from '../foley-bank.js';
import { FoleyDirector, GLOBAL_FOLEY_COOLDOWN_MS } from '../foley-director.js';
import { VoiceSessionController } from '../voice-session-controller.js';

const FOLEY_MANIFEST: FoleyManifestEntry[] = [
  {
    id: 'gasp_01',
    category: 'emotion_gasp',
    text: '欸？！',
    durationMs: 600,
    mood: 'surprised',
    gainDb: -2,
    outfitFilter: null,
    audioUrl: '/audio/foley/gasp_01.pcm?v=11111111',
    byteLength: 8,
  },
  {
    id: 'interrupted_oh_01',
    category: 'interrupted_oh',
    text: '啊——',
    durationMs: 500,
    mood: 'surprised',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/interrupted_oh_01.pcm?v=22222222',
    byteLength: 8,
  },
  {
    id: 'sigh_pout_01',
    category: 'sigh_pout',
    text: '唔…',
    durationMs: 550,
    mood: 'pout',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/sigh_pout_01.pcm?v=33333333',
    byteLength: 8,
  },
];

function makeFakeAudioContext(initialState: AudioContextState = 'running') {
  const startSpy = vi.fn();
  const stopSpy = vi.fn();
  const rampSpy = vi.fn();
  const resumeSpy = vi.fn(async () => {
    ctx.state = 'running';
  });
  const ctx = {
    state: initialState,
    currentTime: 1.0,
    destination: {},
    resume: resumeSpy,
    close: vi.fn(async () => {
      ctx.state = 'closed';
    }),
    createGain: () => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        linearRampToValueAtTime: rampSpy,
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createBuffer: () => ({ getChannelData: () => new Float32Array(4) }),
    createBufferSource: () => ({
      buffer: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: startSpy,
      stop: stopSpy,
      onended: null as (() => void) | null,
    }),
    createAnalyser: () => ({
      fftSize: 256,
      smoothingTimeConstant: 0.65,
      frequencyBinCount: 128,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
    audioWorklet: { addModule: vi.fn(async () => {}) },
  };
  return { ctx: ctx as unknown as AudioContext, startSpy, stopSpy, rampSpy, resumeSpy };
}

describe('FoleyDirector — Global Cooldown, VAD Guard, TTS Exclusion & FastReaction', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('enforces global 1.8s cooldown (only after playback starts), foleyGuardUntilMs VAD guard, and TTS mutual exclusion', async () => {
    let clock = 5_000;
    let ttsSpeaking = false;
    let audioOk = false;
    const pcm = new Uint8Array([0x00, 0x20, 0x00, 0x40, 0x00, 0x10, 0x00, 0x30]);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(FOLEY_MANIFEST), { status: 200 });
      }
      return new Response(pcm, { status: 200 });
    });

    const bank = new FoleySoundBank({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => clock,
      cooldownMs: 500,
    });
    const { ctx, startSpy, rampSpy } = makeFakeAudioContext('running');

    const director = new FoleyDirector({
      bank,
      nowMs: () => clock,
      isTtsSpeaking: () => ttsSpeaking,
      getAudioContext: () => (audioOk ? ctx : null),
      getOutfit: () => 'work',
    });

    // Failed trigger (null AudioContext) must NOT burn global 1.8s cooldown
    expect(await director.trigger('emotion_gasp')).toBe(false);
    expect(director.getLastPlayedAtMs()).toBeNull();
    expect(director.isVadGuardActive()).toBe(false);

    // Enable AudioContext -> playback starts at t=5000, sets 1.8s cooldown & foleyGuardUntilMs
    audioOk = true;
    expect(await director.handleFastReaction({ foleyCategory: 'emotion_gasp' })).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(director.getLastPlayedAtMs()).toBe(5_000);
    // durationMs=600 + margin=250 -> guarded until 5850ms
    expect(director.getFoleyGuardUntilMs()).toBe(5_850);
    expect(director.shouldSuppressVad('speaker', false)).toBe(true);
    expect(director.shouldSuppressVad('speaker', true)).toBe(false);

    // Advance 900ms (past guard window 5850ms, still within 1.8s global cooldown)
    clock += 900;
    expect(director.isVadGuardActive()).toBe(false);
    expect(await director.trigger('interrupted_oh')).toBe(false);

    // Advance past global 1.8s cooldown (t=6900 >= 5000+1800)
    clock += GLOBAL_FOLEY_COOLDOWN_MS - 900 + 100;
    expect(await director.trigger('interrupted_oh')).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(2);

    // Mutual exclusion: TTS starts speaking -> fades out active foley & blocks new triggers
    director.onTtsSpeechStart();
    expect(rampSpy).toHaveBeenCalled();
    expect(bank.isPlaying()).toBe(false);

    ttsSpeaking = true;
    clock += 3_000;
    expect(await director.trigger('sigh_pout')).toBe(false);
  });

  it('handles voice.turn_aborted (barge_in) -> interrupted_oh, voice.ready somaticPriming, lazy unlock, and playbackAnalyser.fftSize=512', async () => {
    vi.useFakeTimers();
    const { ctx, resumeSpy } = makeFakeAudioContext('suspended');
    const createdAnalysers: AnalyserNode[] = [];

    class FakeAudioCtx {
      public state = ctx.state;
      public sampleRate = 48_000;
      public destination = {};
      public audioWorklet = { addModule: vi.fn(async () => {}) };
      public resume = resumeSpy;
      public close = vi.fn(async () => {
        this.state = 'closed';
      });
      public createGain = ctx.createGain;
      public createBuffer = ctx.createBuffer;
      public createBufferSource = ctx.createBufferSource;
      public createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      public createAnalyser() {
        const analyser = {
          fftSize: 256,
          smoothingTimeConstant: 0.65,
          frequencyBinCount: 128,
          connect: vi.fn(),
          disconnect: vi.fn(),
        } as unknown as AnalyserNode;
        createdAnalysers.push(analyser);
        return analyser;
      }
    }

    vi.stubGlobal('window', {
      isSecureContext: true,
      AudioContext: FakeAudioCtx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
      },
    });
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        public port = { onmessage: null, postMessage: vi.fn() };
        public connect = vi.fn();
        public disconnect = vi.fn();
      },
    );

    const primings: unknown[] = [];
    const sentControls: unknown[] = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      fetchFn: (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch,
      onSomaticPriming: (p) => primings.push(p),
      createVoiceSocket: () =>
        ({
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: (d: string) => sentControls.push(d),
          close: vi.fn(),
        }) as unknown as import('../../live/voice-ws-client.js').BinarySocketLike,
    });

    // 1. Lazy non-call AudioContext unlock on tap/click
    const unlocked = controller.unlockAudioContextOnGesture();
    expect(unlocked).not.toBeNull();
    expect(resumeSpy).toHaveBeenCalledTimes(1);

    const playSpy = vi.spyOn(controller, 'playFoley').mockResolvedValue(true);
    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerEnvelope) => void;
      handleCapturedChunk: (pcm: Uint8Array, rms: number, durationMs: number) => void;
    };

    // 2. voice.ready with somaticPriming forwards hint
    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_foley',
      activeTurnId: 1,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 20,
      vadProfile: 'speaker',
      contextStatus: 'loaded',
      somaticPriming: {
        emotionalResidue: 'soft',
        topOpenLoop: null,
        openingPostureHint: 'pout_avoid',
        openingExpressionHint: 'pout',
        foleyCueHint: 'sigh_pout',
        generatedAt: '2026-12-06T00:00:00.000Z',
      },
    });
    expect(primings).toHaveLength(1);

    // 3. FastReaction.foleyCategory on directive triggers foley
    internal.handleServerMessage({
      type: 'voice.assistant.directive',
      turnId: 2,
      source: 'filler',
      priority: 1,
      directive: { mood: 'happy' },
      fastReaction: { foleyCategory: 'emotion_gasp' },
    });
    expect(playSpy).toHaveBeenCalledWith('emotion_gasp', 'work');

    // 4. voice.turn_aborted (barge_in) schedules interrupted_oh
    internal.handleServerMessage({
      type: 'voice.turn_aborted',
      turnId: 2,
      reason: 'barge_in',
    });
    vi.advanceTimersByTime(260);
    expect(playSpy).toHaveBeenCalledWith('interrupted_oh', undefined, { cooldownMs: 7_000 });

    // 5. startCall on a fresh idle controller configures playbackAnalyser.fftSize === 512
    controller.stopCall({ skipBye: true });
    const callPromise = controller.startCall();
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_fft',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 20,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });
    const callRes = await callPromise;
    expect(callRes.ok).toBe(true);
    expect(createdAnalysers[0]?.fftSize).toBe(512);

    // 6. When foleyGuardUntilMs is active, speaker mic RMS does NOT self-trigger VAD speech_start
    playSpy.mockRestore();
    const pcmBytes = new Uint8Array([0x00, 0x20, 0x00, 0x40, 0x00, 0x10, 0x00, 0x30]);
    const guardController = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      nowMs: () => 1_000,
      fetchFn: (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/manifest.json')) {
          return new Response(JSON.stringify(FOLEY_MANIFEST), { status: 200 });
        }
        return new Response(pcmBytes, { status: 200 });
      }) as unknown as typeof fetch,
    });
    guardController.unlockAudioContextOnGesture();
    const guardInternal = guardController as unknown as {
      audioContext: { state: string } | null;
      wsClient: {
        isConnected: () => boolean;
        sendControl: (m: unknown) => void;
        sendAudioUp: () => void;
        disconnect: () => void;
      } | null;
      handleCapturedChunk: (pcm: Uint8Array, rms: number, durationMs: number) => void;
    };
    if (guardInternal.audioContext) {
      guardInternal.audioContext.state = 'running';
    }
    const vadSent: Array<{ type?: string }> = [];
    guardInternal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => vadSent.push(m as { type?: string }),
      sendAudioUp: vi.fn(),
      disconnect: vi.fn(),
    };
    expect(await guardController.playFoley('emotion_gasp', 'work')).toBe(true);
    expect(guardController.foleyDirector.isVadGuardActive(1_100)).toBe(true);
    for (let i = 0; i < 15; i += 1) {
      guardInternal.handleCapturedChunk(new Uint8Array(640), 0.12, 20);
    }
    expect(vadSent.some((m) => m.type === 'voice.utterance.start')).toBe(false);

    guardController.dispose();
    controller.dispose();
  });
});
