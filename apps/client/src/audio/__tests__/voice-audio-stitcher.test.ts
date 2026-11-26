import {
  PROTOCOL_VERSION,
  type VoiceBodyState,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createSilencePcm24, VoiceAudioStitcher } from '../voice-audio-stitcher.js';
import { VoiceSessionController } from '../voice-session-controller.js';

const SAMPLE_MANIFEST = [
  {
    id: 'curious_01',
    category: 'curious',
    text: '诶？让我想想哦……',
    durationMs: 1995,
    mood: 'neutral',
    vfx: 'vfx_question',
    outfitFilter: null,
    audioUrl: '/audio/fillers/curious_01.pcm',
    byteLength: 4800,
  },
  {
    id: 'playful_04',
    category: 'playful',
    text: '唔，让实习生认真想想……',
    durationMs: 2489,
    mood: 'neutral',
    vfx: null,
    outfitFilter: 'work',
    audioUrl: '/audio/fillers/playful_04.pcm',
    byteLength: 4800,
  },
  {
    id: 'playful_01',
    category: 'playful',
    text: '诶——你这么说的话……',
    durationMs: 1799,
    mood: 'smirk',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/playful_01.pcm',
    byteLength: 4800,
  },
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞，我马上看看……',
    durationMs: 1902,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm',
    byteLength: 4800,
  },
  {
    id: 'chill_01',
    category: 'off_duty_chill',
    text: '嗯……我想想啊……',
    durationMs: 1621,
    mood: 'neutral',
    vfx: null,
    outfitFilter: 'off_duty',
    audioUrl: '/audio/fillers/chill_01.pcm',
    byteLength: 4800,
  },
];

function makeFakePcm(fillValue: number, sampleCount = 240): Uint8Array {
  const arr = new Int16Array(sampleCount);
  arr.fill(fillValue);
  return new Uint8Array(arr.buffer);
}

describe('Phase 2 — VoiceAudioStitcher, Dynamic Breath Stitching & Unified Caption/Turn Control', () => {
  it('prefetches only manifest.json on connect, caches on-demand hits without refetching, and stagger-warms <=4 outfit fillers every ~1000ms', async () => {
    vi.useFakeTimers();
    try {
      const requestedUrls: string[] = [];
      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.endsWith('manifest.json')) {
          return new Response(JSON.stringify(SAMPLE_MANIFEST), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(makeFakePcm(1234, 480).slice().buffer, { status: 200 });
      }) as typeof fetch;

      const enqueued: Array<{ turnId: number; bytes: number }> = [];
      const stitcher = new VoiceAudioStitcher({
        fetchFn: fakeFetch,
        warmupIntervalMs: 1_000,
        warmupLimit: 4,
        enqueuePcm24: (turnId, pcm) => enqueued.push({ turnId, bytes: pcm.byteLength }),
        clearPlayback: () => {},
      });

      // Connect: ONLY manifest.json fetched, zero .pcm requests!
      await stitcher.prefetchManifest();
      expect(requestedUrls).toEqual(['/audio/fillers/manifest.json']);
      expect(stitcher.getCachedCount()).toBe(0);

      // Hit curious_01 twice across turns -> fetched ONLY once!
      const r1 = await stitcher.handleFiller({
        turnId: 1,
        fillerId: 'curious_01',
        audioUrl: '/audio/fillers/curious_01.pcm',
      });
      expect(r1).toEqual({ accepted: true, cacheHit: false, reason: 'played_network' });
      expect(requestedUrls).toEqual([
        '/audio/fillers/manifest.json',
        '/audio/fillers/curious_01.pcm',
      ]);

      stitcher.completeTurn(1);
      const r2 = await stitcher.handleFiller({
        turnId: 2,
        fillerId: 'curious_01',
        audioUrl: '/audio/fillers/curious_01.pcm',
      });
      expect(r2).toEqual({ accepted: true, cacheHit: true, reason: 'played_cache_hit' });
      expect(requestedUrls).toHaveLength(2);
      stitcher.completeTurn(2);

      // Idle staggered warmup for off_duty: 1 request per 1000ms, never fetches work-only playful_04
      stitcher.startIdleWarmup('off_duty', () => true);
      expect(requestedUrls).toHaveLength(2); // 0 eager fetches at t=0

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(3);
      expect(requestedUrls[2]).toBe('/audio/fillers/chill_01.pcm');

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(4);
      expect(requestedUrls[3]).toBe('/audio/fillers/confirm_01.pcm');

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(5);
      expect(requestedUrls[4]).toBe('/audio/fillers/playful_01.pcm');

      // All 4 off_duty warmup slots (`chill_01`, `confirm_01`, `curious_01` already cached, `playful_01`) are done -> no further fetches
      await vi.advanceTimersByTimeAsync(5_000);
      expect(requestedUrls).toHaveLength(5);
      expect(requestedUrls).not.toContain('/audio/fillers/playful_04.pcm');

      stitcher.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('inserts ~180ms breath pause when real-time TTS first chunk arrives before filler finishes playing', async () => {
    const fakeFetch = (async () =>
      new Response(makeFakePcm(2000, 1200).slice().buffer, { status: 200 })) as typeof fetch;

    const enqueued: Array<{ turnId: number; pcm: Uint8Array }> = [];
    const stitcher = new VoiceAudioStitcher({
      fetchFn: fakeFetch,
      breathPauseMs: 180,
      enqueuePcm24: (turnId, pcm) => enqueued.push({ turnId, pcm: new Uint8Array(pcm) }),
      clearPlayback: () => {},
    });

    await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });

    const ttsFirst = makeFakePcm(5000, 480);
    const res = stitcher.handleDownlinkTtsPcm(1, ttsFirst);
    expect(res).toEqual({ accepted: true, insertedPauseMs: 180 });

    // Order: [filler, 180ms silence (24000 * 0.18 * 2 = 8640 bytes), ttsFirst]
    expect(enqueued).toHaveLength(3);
    expect(enqueued[0]!.pcm.byteLength).toBe(2400);
    expect(enqueued[1]!.pcm.byteLength).toBe(createSilencePcm24(180).byteLength);
    expect(enqueued[1]!.pcm.every((b) => b === 0)).toBe(true);
    expect(enqueued[2]!.pcm.byteLength).toBe(ttsFirst.byteLength);
  });

  it('enters silent thinking after filler drains, inserts partial pause when <180ms elapsed, and 0ms immediate playback after 300ms delay', async () => {
    let clockMs = 1_000;
    const fakeFetch = (async () =>
      new Response(makeFakePcm(1500, 600).slice().buffer, { status: 200 })) as typeof fetch;

    const enqueued: Array<{ turnId: number; pcm: Uint8Array }> = [];
    const waitingHistory: boolean[] = [];

    const stitcher = new VoiceAudioStitcher({
      fetchFn: fakeFetch,
      nowMs: () => clockMs,
      breathPauseMs: 180,
      enqueuePcm24: (turnId, pcm) => enqueued.push({ turnId, pcm: new Uint8Array(pcm) }),
      clearPlayback: () => {},
      onWaitingTtsChange: (waiting) => waitingHistory.push(waiting),
    });

    // Turn 1: filler drains at t=2800 -> enters silent thinking -> TTS arrives 100ms later -> 80ms pause
    await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    clockMs = 2_800;
    expect(stitcher.notifyPlaybackDrained(1)).toBe(true);
    expect(stitcher.isWaitingForTtsAfterFiller()).toBe(true);
    expect(waitingHistory).toEqual([true]);

    // Ensure no second filler is ever triggered while waiting
    expect(enqueued).toHaveLength(1);

    clockMs = 2_900; // 100ms elapsed since fillerEndedAt -> remaining = 80ms
    const res1 = stitcher.handleDownlinkTtsPcm(1, makeFakePcm(4000, 240));
    expect(res1).toEqual({ accepted: true, insertedPauseMs: 80 });
    expect(stitcher.isWaitingForTtsAfterFiller()).toBe(false);
    expect(waitingHistory).toEqual([true, false]);
    expect(enqueued).toHaveLength(3);
    expect(enqueued[1]!.pcm.byteLength).toBe(createSilencePcm24(80).byteLength);

    // Turn 2: filler drains at t=6800 -> network delay 300ms -> 0ms immediate playback, zero silence!
    enqueued.length = 0;
    clockMs = 5_000;
    await stitcher.handleFiller({
      turnId: 2,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    clockMs = 6_800;
    expect(stitcher.notifyPlaybackDrained(2)).toBe(true);

    clockMs = 7_100; // 300ms elapsed (>= 180ms)
    const res2 = stitcher.handleDownlinkTtsPcm(2, makeFakePcm(4000, 240));
    expect(res2).toEqual({ accepted: true, insertedPauseMs: 0 });
    expect(enqueued).toHaveLength(2); // ONLY [filler, ttsFirst], NO silence packet!
    expect(enqueued[1]!.pcm.byteLength).toBe(480);
  });

  it('drops stale turnId packets and clears stitch queue immediately on bargeIn', async () => {
    const fakeFetch = (async () =>
      new Response(makeFakePcm(1000, 300).slice().buffer, { status: 200 })) as typeof fetch;

    const enqueued: Array<{ turnId: number; pcm: Uint8Array }> = [];
    const cleared: number[] = [];

    const stitcher = new VoiceAudioStitcher({
      fetchFn: fakeFetch,
      enqueuePcm24: (turnId, pcm) => enqueued.push({ turnId, pcm: new Uint8Array(pcm) }),
      clearPlayback: (nextTurnId) => cleared.push(nextTurnId),
    });

    await stitcher.handleFiller({
      turnId: 2,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    expect(enqueued).toHaveLength(1);

    const nextTurn = stitcher.bargeIn(3);
    expect(nextTurn).toBe(3);
    expect(cleared).toEqual([3]);
    expect(stitcher.isWaitingForTtsAfterFiller()).toBe(false);

    // Stale turnId=2 audio & filler must be dropped silently
    const staleAudio = stitcher.handleDownlinkTtsPcm(2, makeFakePcm(3000, 240));
    expect(staleAudio.accepted).toBe(false);
    const staleFiller = await stitcher.handleFiller({
      turnId: 2,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    expect(staleFiller.accepted).toBe(false);
    expect(enqueued).toHaveLength(1);
  });

  it('idle warmup covers EVERY outfit-eligible filler serially (~400ms) and never touches other-outfit entries', async () => {
    vi.useFakeTimers();
    try {
      const manifest = [
        { id: 'chill_01', category: 'off_duty_chill', outfitFilter: 'off_duty' },
        { id: 'chill_02', category: 'off_duty_chill', outfitFilter: 'off_duty' },
        { id: 'confirm_01', category: 'confirm', outfitFilter: null },
        { id: 'confirm_02', category: 'confirm', outfitFilter: null },
        { id: 'curious_01', category: 'curious', outfitFilter: null },
        { id: 'playful_01', category: 'playful', outfitFilter: null },
        { id: 'work_01', category: 'playful', outfitFilter: 'work' },
      ].map((item) => ({
        ...item,
        text: 'x',
        durationMs: 1600,
        mood: 'neutral',
        vfx: null,
        audioUrl: `/audio/fillers/${item.id}.pcm`,
        byteLength: 4800,
      }));

      const requested: string[] = [];
      let inFlight = 0;
      let maxInFlight = 0;
      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith('manifest.json')) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return new Response(makeFakePcm(1234, 320).slice().buffer, { status: 200 });
      }) as typeof fetch;

      const stitcher = new VoiceAudioStitcher({
        fetchFn: fakeFetch,
        enqueuePcm24: () => {},
        clearPlayback: () => {},
      });
      await stitcher.prefetchManifest();
      stitcher.startIdleWarmup('off_duty', () => true);

      // 6 off_duty-eligible entries -> exactly 6 staggered fetches at 400ms cadence.
      for (let i = 0; i < 6; i += 1) {
        await vi.advanceTimersByTimeAsync(400);
      }
      const pcmOrder = requested.filter((u) => u.endsWith('.pcm'));
      expect(pcmOrder).toHaveLength(6);
      // Outfit-specific first, then generic by category priority.
      expect(pcmOrder[0]).toContain('chill_0');
      expect(pcmOrder[1]).toContain('chill_0');
      expect(pcmOrder.slice(2).every((u) => !u.includes('work_01'))).toBe(true);
      expect(maxInFlight).toBe(1);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(requested.filter((u) => u.endsWith('.pcm'))).toHaveLength(6);
      expect(requested.join('')).not.toContain('work_01');
      stitcher.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses idle warmup while a live turn is active and resumes after completeTurn', async () => {
    vi.useFakeTimers();
    try {
      const requested: string[] = [];
      const fakeFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith('manifest.json')) {
          return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
        }
        return new Response(makeFakePcm(1234, 320).slice().buffer, { status: 200 });
      }) as typeof fetch;

      let idle = false;
      const stitcher = new VoiceAudioStitcher({
        fetchFn: fakeFetch,
        warmupIntervalMs: 400,
        enqueuePcm24: () => {},
        clearPlayback: () => {},
      });
      await stitcher.prefetchManifest();
      stitcher.startIdleWarmup('work', () => idle);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(requested.filter((u) => u.endsWith('.pcm'))).toHaveLength(0);

      idle = true;
      await vi.advanceTimersByTimeAsync(400);
      expect(requested.filter((u) => u.endsWith('.pcm'))).toHaveLength(1);

      // Live turn: warmup must yield (no further prefetch) until the turn completes.
      idle = false;
      await stitcher.handleFiller({
        turnId: 1,
        fillerId: 'confirm_01',
        audioUrl: '/audio/fillers/confirm_01.pcm',
      });
      const beforeTurn = requested.filter((u) => u.endsWith('.pcm')).length;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(requested.filter((u) => u.endsWith('.pcm'))).toHaveLength(beforeTurn);

      idle = true;
      stitcher.completeTurn(1);
      await vi.advanceTimersByTimeAsync(400);
      expect(requested.filter((u) => u.endsWith('.pcm')).length).toBeGreaterThan(beforeTurn);

      stitcher.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a cache-miss filler that lands after the real-time TTS first packet (no filler, no silence)', async () => {
    const ttsChunk = makeFakePcm(7000, 480);
    const gate: { release?: () => void } = {};

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      await new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      return new Response(makeFakePcm(1234, 960).slice().buffer, { status: 200 });
    }) as typeof fetch;

    const enqueued: Array<{ turnId: number; pcm: Uint8Array }> = [];
    const stitcher = new VoiceAudioStitcher({
      fetchFn: fakeFetch,
      breathPauseMs: 180,
      enqueuePcm24: (turnId, pcm) => enqueued.push({ turnId, pcm: new Uint8Array(pcm) }),
      clearPlayback: () => {},
    });
    await stitcher.prefetchManifest();

    const fillerPromise = stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm',
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(stitcher.getTurnPhase()).toBe('filler_fetching');

    // Real Fish TTS first packet arrives while the filler is still fetching.
    const ttsRes = stitcher.handleDownlinkTtsPcm(1, ttsChunk);
    expect(ttsRes).toEqual({ accepted: true, insertedPauseMs: 180, buffered: true });

    gate.release?.();
    const fillerRes = await fillerPromise;
    expect(fillerRes).toEqual({
      accepted: false,
      cacheHit: false,
      reason: 'aborted_by_tts_first_chunk',
    });

    // Only the real TTS audio is queued: late filler dropped, zero breath silence.
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.pcm.byteLength).toBe(ttsChunk.byteLength);
    expect(enqueued[0]!.pcm.every((b) => b === 0)).toBe(false);
    expect(stitcher.getTurnPhase()).toBe('tts_playing');
    expect(stitcher.isCached('confirm_01')).toBe(false);
  });

  it('VoiceSessionController stitches filler + text_delta in one bubble, tracks telemetry, and syncs bodyState', async () => {
    let bodyState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 4 };
    const sentControls: VoiceClientMessage[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(makeFakePcm(1200, 400).slice().buffer, { status: 200 });
    }) as typeof fetch;

    const postedWorklet: unknown[] = [];
    const controller = new VoiceSessionController({
      wsUrl: 'wss://neeko.example.com/ws/voice',
      fetchFn: fakeFetch,
      getBodyState: () => bodyState,
    });

    const internal = controller as unknown as {
      handleServerMessage: (m: VoiceServerMessage) => void;
      handleDownlinkAudio: (turnId: number, pcm: Uint8Array) => void;
      handleWorkletPlaybackProgress: (turnId: number, playedMs: number, playing: boolean) => void;
      playbackNode: { port: { postMessage: (msg: unknown) => void } } | null;
      wsClient: { isConnected: () => boolean; sendControl: (m: VoiceClientMessage) => void } | null;
    };

    internal.playbackNode = {
      port: { postMessage: (msg) => postedWorklet.push(msg) },
    };
    internal.wsClient = {
      isConnected: () => true,
      sendControl: (m) => sentControls.push(m),
    };

    internal.handleServerMessage({
      type: 'voice.ready',
      sessionId: 'vs_1',
      activeTurnId: 0,
      ttsSampleRateHz: 24_000,
      budgetRemainingCny: 48,
      vadProfile: 'headset',
      contextStatus: 'loaded',
    });

    // Updating posture triggers voice.body_state
    bodyState = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 2 };
    controller.updateBodyState({ posture: 'sit', outfit: 'off_duty' });
    expect(sentControls.some((m) => m.type === 'voice.body_state' && m.bodyState.posture === 'sit')).toBe(
      true,
    );

    internal.handleServerMessage({
      type: 'voice.asr.transcript',
      turnId: 1,
      text: '帮我看看这个报错',
      isFinal: true,
    });
    internal.handleServerMessage({
      type: 'voice.assistant.filler',
      turnId: 1,
      fillerId: 'confirm_01',
      text: '好嘞，我马上看看……',
      directive: { mood: 'happy' },
      audioUrl: '/audio/fillers/confirm_01.pcm',
    });

    // Wait microtask for mocked filler fetch to enqueue into playbackNode
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……');
    expect(controller.getState().telemetry.fillerTriggered).toBe(true);
    expect(controller.getState().telemetry.fillerId).toBe('confirm_01');

    // Text delta & turn_end continue seamlessly in the SAME bubble
    internal.handleServerMessage({
      type: 'voice.assistant.directive',
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { mood: 'smirk', blush: true },
      guardFlags: ['sit_posture_mutex'],
    });
    internal.handleServerMessage({
      type: 'voice.assistant.text_delta',
      turnId: 1,
      seq: 0,
      textDelta: '这里少了个分号呀！',
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……这里少了个分号呀！');
    expect(controller.getState().telemetry.guardFlags).toEqual(['sit_posture_mutex']);

    internal.handleDownlinkAudio(1, makeFakePcm(3000, 480));
    expect(controller.getState().telemetry.ttsFirstPacketMs).not.toBeNull();

    internal.handleServerMessage({
      type: 'voice.assistant.turn_end',
      turnId: 1,
      fullPlayedText: '这里少了个分号呀！',
      truncated: false,
    });
    expect(controller.getState().lastCaption).toBe('Neeko: 好嘞，我马上看看……这里少了个分号呀！');

    // Barge-in clears playback and increments turn
    controller.triggerBargeIn();
    expect(controller.getState().status).toBe('listening');
    expect(postedWorklet.some((m) => (m as { type?: string }).type === 'clear')).toBe(true);
    expect(sentControls.some((m) => m.type === 'voice.barge_in')).toBe(true);
    controller.stitcher.dispose();
  });
});
