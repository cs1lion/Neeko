import { describe, expect, it, vi } from 'vitest';
import { FoleySoundBank, type FoleyManifestEntry } from '../foley-bank.js';
import { classifyFoleyOralTrack, FoleyDirector } from '../foley-director.js';
import { computeAdaptiveImLipSyncDurationSec } from '../../session/client-session-orchestrator.js';

const TEST_MANIFEST: FoleyManifestEntry[] = [
  {
    id: 'breath_inhale_01',
    category: 'breath_inhale',
    text: '吸气',
    durationMs: 240,
    mood: 'neutral',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/breath_inhale_01.pcm',
    byteLength: 8,
  },
  {
    id: 'sigh_warm_01',
    category: 'sigh_warm',
    text: '唔……',
    durationMs: 1400,
    mood: 'relaxed',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/sigh_warm_01.pcm',
    byteLength: 8,
  },
];

function makeAudioHarness() {
  const destination = { name: 'destination' };
  const analyser = { name: 'playbackAnalyser', connect: vi.fn(), disconnect: vi.fn() };
  const connectedTargets: unknown[] = [];
  const ctx = {
    state: 'running',
    currentTime: 1,
    destination,
    createGain: () => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn((target: unknown) => connectedTargets.push(target)),
      disconnect: vi.fn(),
    }),
    createBuffer: () => ({ getChannelData: () => new Float32Array(4) }),
    createBufferSource: () => ({
      buffer: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    }),
  } as unknown as AudioContext;
  return { ctx, destination, analyser: analyser as unknown as AudioNode, connectedTargets };
}

describe('M8.3 OralAudioArbiter, shared AnalyserNode routing & adaptive IM lip-sync', () => {
  it('classifies breath_* as non_verbal_micro and voiced categories as voiced_foley', () => {
    expect(classifyFoleyOralTrack('breath_inhale')).toBe('non_verbal_micro');
    expect(classifyFoleyOralTrack('breath_exhale')).toBe('non_verbal_micro');
    expect(classifyFoleyOralTrack('sigh_warm')).toBe('voiced_foley');
    expect(classifyFoleyOralTrack('emotion_giggle')).toBe('voiced_foley');
    expect(classifyFoleyOralTrack('interrupted_oh')).toBe('voiced_foley');
  });

  it('blocks voiced_foley during active TTS with oral_channel_busy even if allowDuringTts=true, suppresses on Fish inline tags, and routes Foley to shared playbackAnalyser', async () => {
    const pcm = new Uint8Array([0, 32, 0, 64, 0, 16, 0, 48]);
    const fetchFn = (async (url: string) => {
      if (url.endsWith('.json')) {
        return new Response(JSON.stringify(TEST_MANIFEST), { status: 200 });
      }
      return new Response(pcm, { status: 200 });
    }) as unknown as typeof fetch;

    const { ctx, analyser, connectedTargets } = makeAudioHarness();
    let ttsSpeaking = true;
    let now = 5_000;

    const bank = new FoleySoundBank({
      fetchFn,
      nowMs: () => now,
      getOutputNode: () => analyser,
    });
    const director = new FoleyDirector({
      bank,
      nowMs: () => now,
      isTtsSpeaking: () => ttsSpeaking,
      getAudioContext: () => ctx,
    });

    // 1. Active TTS blocks voiced_foley even if caller passes allowDuringTts: true
    const blocked = await director.triggerWithOutcome('sigh_warm', { allowDuringTts: true });
    expect(blocked).toEqual({
      played: false,
      reason: 'oral_channel_busy',
      track: 'voiced_foley',
    });

    // 2. Active TTS still allows non_verbal_micro anticipation breath when opted in
    const breath = await director.triggerWithOutcome('breath_inhale', { allowDuringTts: true });
    expect(breath).toEqual({
      played: true,
      reason: 'played',
      track: 'non_verbal_micro',
    });
    expect(connectedTargets).toEqual([analyser]);

    // 3. Fish inline tag suppresses voiced_foley cleanly
    ttsSpeaking = false;
    now += 3_000;
    const fishSuppressed = await director.triggerWithOutcome('sigh_warm', {
      hasFishInlineTag: true,
    });
    expect(fishSuppressed).toEqual({
      played: false,
      reason: 'fish_inline_tag_active',
      track: 'voiced_foley',
    });

    // 4. Silence gap allows voiced_foley and feeds shared AnalyserNode
    const played = await director.triggerWithOutcome('sigh_warm');
    expect(played).toEqual({
      played: true,
      reason: 'played',
      track: 'voiced_foley',
    });
    expect(connectedTargets).toEqual([analyser, analyser]);
  });

  it('computes text-adaptive IM lip-sync burst duration clamped to [0.8, 4.5] and skips punctuation-only text', () => {
    expect(computeAdaptiveImLipSyncDurationSec('...？！  ')).toBe(0);
    expect(computeAdaptiveImLipSyncDurationSec('在呢。')).toBe(0.8);
    expect(computeAdaptiveImLipSyncDurationSec('我刚刚已经帮你把那条流水线排查完了。')).toBeGreaterThan(2.5);
    expect(computeAdaptiveImLipSyncDurationSec('在'.repeat(120))).toBe(4.5);
  });
});
