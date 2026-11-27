import { describe, expect, it, vi } from 'vitest';
import {
  createSilencePcm24,
  VoiceAudioStitcher,
  type WarmupProgress,
} from '../voice-audio-stitcher.js';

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

const TELEMETRY_MANIFEST = [
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞',
    durationMs: 800,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    byteLength: 38_400,
  },
  {
    id: 'curious_01',
    category: 'curious',
    text: '唔',
    durationMs: 900,
    mood: 'neutral',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/curious_01.pcm?v=bbbbbbbb',
    byteLength: 43_200,
  },
  {
    id: 'playful_01',
    category: 'playful',
    text: '嘿嘿',
    durationMs: 1_000,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/playful_01.pcm?v=cccccccc',
    byteLength: 48_000,
  },
];

function makeFakePcm(fillValue: number, sampleCount = 240): Uint8Array {
  const arr = new Int16Array(sampleCount);
  arr.fill(fillValue);
  return new Uint8Array(arr.buffer);
}

function pcmBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = i % 251;
  return bytes;
}

function createTelemetryFetch(gate?: { promise: Promise<void> }) {
  const requested: string[] = [];
  const fetchFn = (async (input: unknown) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('manifest.json')) {
      return new Response(JSON.stringify(TELEMETRY_MANIFEST), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (gate) await gate.promise;
    return new Response(pcmBytes(38_400) as unknown as BodyInit, { status: 200 });
  }) as typeof fetch;
  return { fetchFn, requested };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('waitFor timed out');
}

function createTelemetryStitcher(
  fetchFn: typeof fetch,
  options: { limit?: number; onProgress?: (p: WarmupProgress) => void } = {},
): VoiceAudioStitcher {
  return new VoiceAudioStitcher({
    fetchFn,
    warmupIntervalMs: 0,
    warmupLimit: options.limit ?? Number.POSITIVE_INFINITY,
    logger: () => {},
    onWarmupProgress: options.onProgress,
    enqueuePcm24: () => {},
    clearPlayback: () => {},
  });
}

describe('VoiceAudioStitcher — Dynamic Breath Stitching, Warmup & Race Control', () => {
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

      await stitcher.prefetchManifest();
      expect(requestedUrls).toEqual(['/audio/fillers/manifest.json']);
      expect(stitcher.getCachedCount()).toBe(0);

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

      stitcher.startIdleWarmup('off_duty', () => true);
      expect(requestedUrls).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(3);
      expect(requestedUrls[2]).toBe('/audio/fillers/chill_01.pcm');

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(4);
      expect(requestedUrls[3]).toBe('/audio/fillers/confirm_01.pcm');

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requestedUrls).toHaveLength(5);
      expect(requestedUrls[4]).toBe('/audio/fillers/playful_01.pcm');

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

    await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    clockMs = 2_800;
    expect(stitcher.notifyPlaybackDrained(1)).toBe(true);
    expect(stitcher.isWaitingForTtsAfterFiller()).toBe(true);
    expect(waitingHistory).toEqual([true]);
    expect(enqueued).toHaveLength(1);

    clockMs = 2_900;
    const res1 = stitcher.handleDownlinkTtsPcm(1, makeFakePcm(4000, 240));
    expect(res1).toEqual({ accepted: true, insertedPauseMs: 80 });
    expect(stitcher.isWaitingForTtsAfterFiller()).toBe(false);
    expect(waitingHistory).toEqual([true, false]);
    expect(enqueued).toHaveLength(3);
    expect(enqueued[1]!.pcm.byteLength).toBe(createSilencePcm24(80).byteLength);

    enqueued.length = 0;
    clockMs = 5_000;
    await stitcher.handleFiller({
      turnId: 2,
      fillerId: 'curious_01',
      audioUrl: '/audio/fillers/curious_01.pcm',
    });
    clockMs = 6_800;
    expect(stitcher.notifyPlaybackDrained(2)).toBe(true);

    clockMs = 7_100;
    const res2 = stitcher.handleDownlinkTtsPcm(2, makeFakePcm(4000, 240));
    expect(res2).toEqual({ accepted: true, insertedPauseMs: 0 });
    expect(enqueued).toHaveLength(2);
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

      for (let i = 0; i < 6; i += 1) {
        await vi.advanceTimersByTimeAsync(400);
      }
      const pcmOrder = requested.filter((u) => u.endsWith('.pcm'));
      expect(pcmOrder).toHaveLength(6);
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

    const ttsRes = stitcher.handleDownlinkTtsPcm(1, ttsChunk);
    expect(ttsRes).toEqual({ accepted: true, insertedPauseMs: 180, buffered: true });

    gate.release?.();
    const fillerRes = await fillerPromise;
    expect(fillerRes).toEqual({
      accepted: false,
      cacheHit: false,
      reason: 'aborted_by_tts_first_chunk',
    });

    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.pcm.byteLength).toBe(ttsChunk.byteLength);
    expect(enqueued[0]!.pcm.every((b) => b === 0)).toBe(false);
    expect(stitcher.getTurnPhase()).toBe('tts_playing');
    expect(stitcher.isCached('confirm_01')).toBe(false);
  });
});

describe('VoiceAudioStitcher — Warmup Telemetry & Filler Playback Reasons', () => {
  it('reports warmup progress as `已预热 N/M · state` and ends complete', async () => {
    const { fetchFn } = createTelemetryFetch();
    const progress: WarmupProgress[] = [];
    const stitcher = createTelemetryStitcher(fetchFn, {
      limit: 2,
      onProgress: (p) => progress.push(p),
    });
    await stitcher.prefetchManifest();

    stitcher.startIdleWarmup('work', () => true);
    await waitFor(() => stitcher.getWarmupProgress().cached === 2);

    const final = stitcher.getWarmupProgress();
    expect(final).toMatchObject({ cached: 2, total: 2, state: 'complete' });
    expect(progress.some((p) => p.state === 'warming')).toBe(true);
    expect(progress.some((p) => p.cached === 1)).toBe(true);
    expect(final.lastFillerId).not.toBeNull();
  });

  it('reports paused_for_turn when a live turn owns the radio', async () => {
    const { fetchFn } = createTelemetryFetch();
    const stitcher = createTelemetryStitcher(fetchFn, { limit: 2 });
    await stitcher.prefetchManifest();
    stitcher.startIdleWarmup('work', () => false);
    expect(stitcher.getWarmupProgress().state).toBe('paused_for_turn');
    stitcher.stopWarmup();
  });

  it('distinguishes played_cache_hit from played_network', async () => {
    const { fetchFn } = createTelemetryFetch();
    const stitcher = createTelemetryStitcher(fetchFn, { limit: 1 });
    await stitcher.prefetchManifest();
    stitcher.startIdleWarmup('work', () => true);
    await waitFor(() => stitcher.getWarmupProgress().cached === 1);
    stitcher.stopWarmup();

    const cached = await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    });
    expect(cached).toMatchObject({ accepted: true, cacheHit: true, reason: 'played_cache_hit' });

    const fetched = await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'playful_01',
      audioUrl: '/audio/fillers/playful_01.pcm?v=cccccccc',
    });
    expect(fetched).toMatchObject({ accepted: true, cacheHit: false, reason: 'played_network' });
  });

  it('reports aborted_by_tts_first_chunk when real TTS wins the race', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetchFn } = createTelemetryFetch({ promise: gate });
    const stitcher = createTelemetryStitcher(fetchFn);
    await stitcher.prefetchManifest();

    const fillerPromise = stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    });
    stitcher.handleDownlinkTtsPcm(1, pcmBytes(480));
    release();
    const result = await fillerPromise;
    expect(result).toMatchObject({ accepted: false, reason: 'aborted_by_tts_first_chunk' });
  });

  it('reports aborted_by_barge_in when the user interrupts mid-fetch', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetchFn } = createTelemetryFetch({ promise: gate });
    const stitcher = createTelemetryStitcher(fetchFn);
    await stitcher.prefetchManifest();

    const fillerPromise = stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    });
    stitcher.bargeIn(2);
    release();
    const result = await fillerPromise;
    expect(result).toMatchObject({ accepted: false, reason: 'aborted_by_barge_in' });
  });

  it('reports fetch_failed when the PCM request 404s', async () => {
    const fetchFn = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('manifest.json')) {
        return new Response(JSON.stringify(TELEMETRY_MANIFEST), { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const stitcher = createTelemetryStitcher(fetchFn);
    await stitcher.prefetchManifest();

    const result = await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    });
    expect(result).toMatchObject({ accepted: false, reason: 'fetch_failed' });
  });
});
