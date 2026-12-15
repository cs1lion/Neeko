import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChoreographyEngine, createInitialChoreographyFrameOutput } from '../../engine/choreography-engine.js';
import { createSceneBridge } from '../../scene/scene-bridge.js';
import { FoleySoundBank, type FoleyManifestEntry } from '../foley-bank.js';
import { FoleyDirector, resolveSomaticFoleyCategory } from '../foley-director.js';
import { VoiceSessionController } from '../voice-session-controller.js';
import type { VoiceServerEnvelope } from '../../live/voice-ws-client.js';

const FOLEY_MANIFEST: FoleyManifestEntry[] = [
  {
    id: 'sigh_pout_01',
    category: 'sigh_pout',
    text: '唔…',
    durationMs: 400,
    mood: 'pout',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/sigh_pout_01.pcm',
    byteLength: 8,
  },
  {
    id: 'emotion_giggle_01',
    category: 'emotion_giggle',
    text: '噗哈哈',
    durationMs: 420,
    mood: 'happy',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/emotion_giggle_01.pcm',
    byteLength: 8,
  },
  {
    id: 'sigh_warm_01',
    category: 'sigh_warm',
    text: '唉…',
    durationMs: 450,
    mood: 'relaxed',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/sigh_warm_01.pcm',
    byteLength: 8,
  },
  {
    id: 'emotion_shy_01',
    category: 'emotion_shy',
    text: '欸…别突然这样啦',
    durationMs: 450,
    mood: 'blush',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/emotion_shy_01.pcm',
    byteLength: 8,
  },
  {
    id: 'emotion_pout_01',
    category: 'emotion_pout',
    text: '哼！',
    durationMs: 400,
    mood: 'pout',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/emotion_pout_01.pcm',
    byteLength: 8,
  },
  {
    id: 'breath_inhale_01',
    category: 'breath_inhale',
    text: '',
    durationMs: 280,
    mood: 'neutral',
    gainDb: -4,
    outfitFilter: null,
    audioUrl: '/audio/foley/breath_inhale_01.pcm',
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
    sampleRate: 48_000,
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

describe('Slice 1 AV Closure (AV-1, AV-2, AV-4, AV-5, AV-7 client)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('AV-1/AV-2: maps canonical & legacy somatic priming hints and applies composite expressions + curious head tilt', async () => {
    expect(resolveSomaticFoleyCategory('soft_tsk')).toBe('sigh_pout');
    expect(resolveSomaticFoleyCategory('light_chuckle')).toBe('emotion_giggle');
    expect(resolveSomaticFoleyCategory('gentle_sigh')).toBe('sigh_warm');
    expect(resolveSomaticFoleyCategory('sigh_pout')).toBe('sigh_pout');

    const pcm = new Uint8Array([0x00, 0x20, 0x00, 0x40, 0x00, 0x10, 0x00, 0x30]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(FOLEY_MANIFEST), { status: 200 });
      }
      return new Response(pcm, { status: 200 });
    });
    let clock = 10_000;
    const bank = new FoleySoundBank({ fetchFn: fetchMock as unknown as typeof fetch, nowMs: () => clock });
    const { ctx, startSpy } = makeFakeAudioContext('running');
    const director = new FoleyDirector({
      bank,
      nowMs: () => clock,
      getAudioContext: () => ctx,
      getOutfit: () => 'work',
    });

    expect(
      await director.applySomaticPriming({
        generatedAt: '2026-12-06T12:00:00.000Z',
        emotionalResidue: '想念主人',
        topOpenLoop: null,
        openingPostureHint: 'pout_avoid',
        openingExpressionHint: 'pout_blush',
        foleyCueHint: 'soft_tsk',
      }),
    ).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(1);

    clock += 3_000;
    expect(
      await director.applySomaticPriming({
        generatedAt: '2026-12-06T12:00:00.000Z',
        emotionalResidue: '心情很好',
        topOpenLoop: null,
        openingPostureHint: 'warm_lean',
        openingExpressionHint: 'happy_bright',
        foleyCueHint: 'emotion_giggle',
      }),
    ).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(2);

    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    engine.applySomaticPriming(
      {
        generatedAt: '2026-12-06T12:00:00.000Z',
        emotionalResidue: '有点委屈',
        topOpenLoop: null,
        openingPostureHint: 'pout_avoid',
        openingExpressionHint: 'pout_blush',
        foleyCueHint: 'sigh_pout',
      },
      bodyState,
      1,
    );
    engine.step(0.016, 1, 'stand', 'work', out);
    expect(out.expressionOverrides.pout).toBeGreaterThan(0.8);
    expect(out.expressionOverrides.blush).toBeGreaterThan(0.8);

    engine.applySomaticPriming(
      {
        generatedAt: '2026-12-06T12:00:00.000Z',
        emotionalResidue: '关心待办',
        topOpenLoop: '周报',
        openingPostureHint: 'attentive',
        openingExpressionHint: 'gentle_curious',
        foleyCueHint: 'sigh_warm',
      },
      bodyState,
      2,
    );
    engine.step(0.016, 2, 'stand', 'work', out);
    expect(out.expressionOverrides.relaxed).toBeCloseTo(0.45, 2);
    expect(out.expressionOverrides.surprised).toBeCloseTo(0.22, 2);
    expect(out.headRollRad).toBeCloseTo(0.11, 2);
    expect(out.headPitchOffsetRad).toBeCloseTo(-0.04, 2);
  });

  it('AV-4: AvatarRuntime produces non-zero gestureDeltas on poke & ChoreographyEngine triggers VRMA poke clip; FoleyBank retries failed manifest', async () => {
    const bridge = createSceneBridge(
      {
        expressions: { happy: 0, angry: 0, sad: 0, relaxed: 0, surprised: 0, neutral: 0.5 },
        gazeTarget: { mode: 'camera', x: 0, y: 0, z: 1 },
        gesture: 'idle',
        roomLighting: { preset: 'cozy_warm', colorHex: '#ffd7aa', intensity: 0.8 },
        transitionMs: 300,
      },
      0.35,
    );
    const runtime = bridge.runtime;
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    // Idle delta starts at ~0
    const idleFrame = runtime.step(0.016, bridge.inputs);
    expect(Math.abs(idleFrame.gestureDeltas.head.z)).toBeLessThan(1e-4);

    // Trigger head poke -> gestureDeltas move head & choreography locks head_pat_happy
    runtime.triggerPoke('head');
    runtime.choreography.triggerPokeReaction('head', bodyState);
    let pokedFrame = runtime.step(0.03, bridge.inputs);
    for (let i = 0; i < 4; i += 1) {
      pokedFrame = runtime.step(0.03, bridge.inputs);
    }
    expect(Math.abs(pokedFrame.gestureDeltas.head.z)).toBeGreaterThan(0.005);
    expect(pokedFrame.choreography.motionSlot).toBe('head_pat_happy');
    expect(runtime.choreography.getEmbodimentFrame().channels.headGaze.isExplicitLock).toBe(true);

    // Body poke switches to cheek_poke_shy AND updates expression even when head poke override was active
    runtime.choreography.triggerPokeReaction('body', bodyState);
    expect(runtime.choreography.getEmbodimentFrame().channels.rightArm.clip).toBe('cheek_poke_shy');
    const pokeFrame = runtime.step(0.016, bridge.inputs);
    expect(pokeFrame.choreography.expressionOverrides.surprised).toBeCloseTo(0.35, 2);
    expect(pokeFrame.choreography.expressionOverrides.blush).toBeCloseTo(0.72, 2);

    // Poke after somatic priming (priority=1) also overrides expression cleanly
    runtime.choreography.applySomaticPriming(
      {
        generatedAt: '2026-12-06T12:00:00.000Z',
        emotionalResidue: '想念主人',
        topOpenLoop: null,
        openingPostureHint: 'pout_avoid',
        openingExpressionHint: 'pout_blush',
        foleyCueHint: 'sigh_pout',
      },
      bodyState,
      5,
    );
    runtime.choreography.triggerPokeReaction('head', bodyState);
    const postPrimingPoke = runtime.step(0.016, bridge.inputs);
    expect(postPrimingPoke.choreography.expressionOverrides.happy).toBeCloseTo(0.62, 2);
    expect(postPrimingPoke.choreography.expressionOverrides.pout).toBe(0);

    // FoleyBank manifest failure should NOT permanently lock manifestLoaded=true
    let attempt = 0;
    const retryFetch = vi.fn(async (input: RequestInfo | URL) => {
      attempt += 1;
      if (attempt === 1) {
        return new Response('server error', { status: 500 });
      }
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(FOLEY_MANIFEST), { status: 200 });
      }
      return new Response(new Uint8Array(8), { status: 200 });
    });
    const bank = new FoleySoundBank({ fetchFn: retryFetch as unknown as typeof fetch });
    expect(await bank.prefetchManifest()).toEqual([]);
    const secondEntries = await bank.prefetchManifest();
    expect(secondEntries.length).toBe(FOLEY_MANIFEST.length);
  });

  it('AV-5: aligns segment-scoped directive foley to stitcher onSegmentStart and permits playback during TTS', async () => {
    const pcm = new Uint8Array([0x00, 0x20, 0x00, 0x40, 0x00, 0x10, 0x00, 0x30]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(FOLEY_MANIFEST), { status: 200 });
      }
      return new Response(pcm, { status: 200 });
    });
    const { ctx, startSpy } = makeFakeAudioContext('running');
    let now = 5_000;
    vi.stubGlobal('window', {
      location: { protocol: 'http:', host: '127.0.0.1:5173' },
      AudioContext: function MockAudioCtx() {
        return ctx;
      },
    });

    const controller = new VoiceSessionController({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => now,
      getBodyState: () => ({ posture: 'stand', outfit: 'work', lastInteractionSec: 0 }),
    });
    const playSpy = vi.spyOn(controller, 'playFoley');
    controller.unlockAudioContextOnGesture();

    const priv = controller as unknown as {
      assistantPlaying: boolean;
      handleServerMessage: (msg: VoiceServerEnvelope) => void;
      handleSegmentStartFoley: (turnId: number, segmentId: number) => void;
    };

    // Segment 0 directive arrives via WS: must NOT fire immediately before audio starts
    priv.handleServerMessage({
      type: 'voice.assistant.directive',
      turnId: 1,
      segmentId: 0,
      source: 'llm',
      priority: 2,
      directive: { mood: 'pout' },
    });
    expect(playSpy).not.toHaveBeenCalled();

    // Segment 0 arrives before TTS starts: plays cleanly at onSegmentStart (idle oral channel)
    priv.handleSegmentStartFoley(1, 0);
    await vi.waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    expect(playSpy).toHaveBeenCalledWith(
      'emotion_pout',
      'work',
      expect.objectContaining({ cooldownMs: 6_000 }),
    );

    // Once assistant TTS is actively speaking, voiced_foley (emotion_shy) is queued/blocked by OralAudioArbiter (M8.3)
    priv.assistantPlaying = true;
    priv.handleServerMessage({
      type: 'voice.assistant.directive',
      turnId: 1,
      segmentId: 1,
      source: 'llm',
      priority: 2,
      directive: { blush: true },
    });
    expect(playSpy).toHaveBeenCalledTimes(1);

    now += 3_000;
    priv.handleSegmentStartFoley(1, 1);
    expect(playSpy).toHaveBeenCalledWith(
      'emotion_shy',
      'work',
      expect.objectContaining({ cooldownMs: 6_000 }),
    );
    // Still only 1 audio buffer started because voiced_foley is muted during active TTS
    expect(startSpy).toHaveBeenCalledTimes(1);

    // Multi-sentence segment >= 2 with no explicit foley triggers gentle non_verbal_micro breath_inhale
    now += 3_000;
    priv.handleSegmentStartFoley(1, 2);
    expect(playSpy).toHaveBeenCalledWith(
      'breath_inhale',
      'work',
      expect.objectContaining({ allowDuringTts: true }),
    );
  });

  it('AV-7 client: blocks adjust_glasses in off_duty outfit inside ChoreographyEngine & EmbodimentArbiter', () => {
    const engine = new ChoreographyEngine();
    const res = engine.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { motion: 'adjust_glasses', rightArm: 'adjust_glasses' },
      bodyState: { posture: 'stand', outfit: 'off_duty', lastInteractionSec: 0 },
    });
    expect(res.clientGuardFlags).toContain('client_off_duty_mutex');
    expect(res.clientGuardFlags).toContain('arbiter_off_duty_mutex');
    expect(engine.getEmbodimentFrame().channels.rightArm.isExplicitLock).toBe(false);
  });
});
