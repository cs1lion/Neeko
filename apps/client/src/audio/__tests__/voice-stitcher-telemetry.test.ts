import { describe, expect, it } from 'vitest';
import { VoiceAudioStitcher, type WarmupProgress } from '../voice-audio-stitcher.js';

const manifest = [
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

function pcmBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = i % 251;
  return bytes;
}

function createFetch(gate?: { promise: Promise<void>; abortSeen: () => boolean }) {
  const requested: string[] = [];
  const fetchFn = (async (input: unknown) => {
    const url = String(input);
    requested.push(url);
    if (url.includes('manifest.json')) {
      return new Response(JSON.stringify(manifest), {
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

function createStitcher(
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

describe('VoiceAudioStitcher — warmup telemetry & filler playback reasons', () => {
  it('reports warmup progress as `已预热 N/M · state` and ends complete', async () => {
    const { fetchFn } = createFetch();
    const progress: WarmupProgress[] = [];
    const stitcher = createStitcher(fetchFn, { limit: 2, onProgress: (p) => progress.push(p) });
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
    const { fetchFn } = createFetch();
    const stitcher = createStitcher(fetchFn, { limit: 2 });
    await stitcher.prefetchManifest();
    stitcher.startIdleWarmup('work', () => false);
    expect(stitcher.getWarmupProgress().state).toBe('paused_for_turn');
    stitcher.stopWarmup();
  });

  it('distinguishes played_cache_hit from played_network', async () => {
    const { fetchFn } = createFetch();
    const stitcher = createStitcher(fetchFn, { limit: 1 });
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
    const { fetchFn } = createFetch({ promise: gate, abortSeen: () => false });
    const stitcher = createStitcher(fetchFn);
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
    const { fetchFn } = createFetch({ promise: gate, abortSeen: () => false });
    const stitcher = createStitcher(fetchFn);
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
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const stitcher = createStitcher(fetchFn);
    await stitcher.prefetchManifest();

    const result = await stitcher.handleFiller({
      turnId: 1,
      fillerId: 'confirm_01',
      audioUrl: '/audio/fillers/confirm_01.pcm?v=aaaaaaaa',
    });
    expect(result).toMatchObject({ accepted: false, reason: 'fetch_failed' });
  });
});
