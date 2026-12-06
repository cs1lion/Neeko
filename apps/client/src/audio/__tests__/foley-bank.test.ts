import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodePcm24LeToFloat32, FoleySoundBank, type FoleyManifestEntry } from '../foley-bank.js';
import { VoiceSessionController } from '../voice-session-controller.js';

const SAMPLE_MANIFEST: FoleyManifestEntry[] = [
  {
    id: 'giggle_soft_01',
    category: 'emotion_giggle',
    text: '嘿嘿~',
    durationMs: 700,
    mood: 'happy',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/giggle_soft_01.pcm?v=11111111',
    byteLength: 8,
  },
  {
    id: 'giggle_soft_02',
    category: 'emotion_giggle',
    text: '噗嗤…',
    durationMs: 800,
    mood: 'happy',
    gainDb: 0,
    outfitFilter: null,
    audioUrl: '/audio/foley/giggle_soft_02.pcm?v=22222222',
    byteLength: 8,
  },
  {
    id: 'whisper_hum_01',
    category: 'off_duty_whisper',
    text: '嗯~我在呢……',
    durationMs: 900,
    mood: 'shy',
    gainDb: -7,
    outfitFilter: 'off_duty',
    audioUrl: '/audio/foley/whisper_hum_01.pcm?v=33333333',
    byteLength: 8,
  },
];

describe('FoleySoundBank', () => {
  it('decodes 24kHz signed 16-bit PCM bytes accurately to Float32 [-1, 1]', () => {
    const buf = new ArrayBuffer(4);
    const view = new DataView(buf);
    view.setInt16(0, 16_384, true);
    view.setInt16(2, -32_768, true);

    const out = decodePcm24LeToFloat32(new Uint8Array(buf));
    expect(out.length).toBe(2);
    expect(out[0]).toBeCloseTo(0.5, 4);
    expect(out[1]).toBeCloseTo(-1.0, 5);
  });

  it('rotates variants per category, enforces cooldowns, and filters outfitFilter cleanly', async () => {
    let clock = 1_000;
    const pcmBytes = new Uint8Array([0, 0, 0x00, 0x40, 0, 0, 0, 0]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(pcmBytes, { status: 200 });
    });

    const bank = new FoleySoundBank({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => clock,
      cooldownMs: 2_000,
    });
    await bank.prefetchManifest();

    const first = bank.pickNextEntry('emotion_giggle', 'work');
    expect(first?.id).toBe('giggle_soft_01');

    // Cooldown suppresses immediate repeat
    expect(bank.pickNextEntry('emotion_giggle', 'work')).toBeNull();

    // Advance past cooldown -> rotates to variant _02
    clock += 2_100;
    const second = bank.pickNextEntry('emotion_giggle', 'work');
    expect(second?.id).toBe('giggle_soft_02');

    // off_duty whisper is blocked in work outfit and allowed in off_duty
    expect(bank.pickNextEntry('off_duty_whisper', 'work')).toBeNull();
    expect(bank.pickNextEntry('off_duty_whisper', 'off_duty')?.id).toBe('whisper_hum_01');
  });

  it('plays cached PCM via Web AudioContext when running and safely no-ops when suspended/absent', async () => {
    const clock = 5_000;
    const pcmBytes = new Uint8Array([0x00, 0x20, 0x00, 0x40]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      return new Response(pcmBytes, { status: 200 });
    });

    const bank = new FoleySoundBank({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => clock,
      cooldownMs: 1_000,
    });

    expect(await bank.playCategory('emotion_giggle', null)).toBe(false);

    const startSpy = vi.fn();
    const connectSpy = vi.fn();
    const channelData = new Float32Array(2);
    const fakeCtx = {
      state: 'running',
      destination: {},
      createBuffer: () => ({ getChannelData: () => channelData }),
      createBufferSource: () => ({
        buffer: null,
        connect: connectSpy,
        start: startSpy,
      }),
    } as unknown as AudioContext;

    expect(await bank.playCategory('emotion_giggle', fakeCtx, 'work')).toBe(true);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(channelData[0]).toBeCloseTo(0.25, 3);

    // Override cooldown shorter than constructor default allows immediate replay
    expect(await bank.playCategory('emotion_giggle', fakeCtx, 'work', 0)).toBe(true);
    expect(startSpy).toHaveBeenCalledTimes(2);
  });

  it('connects GainNode with 25-30ms fade-out on interrupt/stop and records cooldown ONLY after playback starts', async () => {
    let clock = 10_000;
    let shouldFailAudioFetch = true;
    const pcmBytes = new Uint8Array([0x00, 0x20, 0x00, 0x40, 0x00, 0x10, 0x00, 0x30]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/manifest.json')) {
        return new Response(JSON.stringify(SAMPLE_MANIFEST), { status: 200 });
      }
      if (shouldFailAudioFetch) {
        return new Response(null, { status: 404 });
      }
      return new Response(pcmBytes, { status: 200 });
    });

    const bank = new FoleySoundBank({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowMs: () => clock,
      cooldownMs: 3_000,
    });

    const linearRampSpy = vi.fn();
    const setValueSpy = vi.fn();
    const cancelSpy = vi.fn();
    const sourceStopSpy = vi.fn();
    const sourceStartSpy = vi.fn();
    const gainNode = {
      gain: {
        value: 1,
        setValueAtTime: setValueSpy,
        cancelScheduledValues: cancelSpy,
        linearRampToValueAtTime: linearRampSpy,
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const fakeCtx = {
      state: 'running',
      currentTime: 2.5,
      destination: {},
      createGain: () => gainNode,
      createBuffer: () => ({ getChannelData: () => new Float32Array(4) }),
      createBufferSource: () => ({
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: sourceStartSpy,
        stop: sourceStopSpy,
        onended: null as (() => void) | null,
      }),
    } as unknown as AudioContext;

    // 1. Failed fetch must NOT burn category cooldown
    expect(await bank.playCategory('emotion_giggle', fakeCtx, 'work')).toBe(false);
    expect(bank.getLastPlayedAtMs('emotion_giggle')).toBeUndefined();

    // 2. Immediate retry after fetch recovers MUST succeed at the exact same timestamp
    shouldFailAudioFetch = false;
    expect(await bank.playCategory('emotion_giggle', fakeCtx, 'work')).toBe(true);
    expect(sourceStartSpy).toHaveBeenCalledTimes(1);
    expect(bank.getLastPlayedAtMs('emotion_giggle')).toBe(10_000);
    expect(bank.isPlaying()).toBe(true);

    // 3. Interrupt / stop triggers 25-30ms smooth GainNode fade-out
    bank.stop(28);
    expect(cancelSpy).toHaveBeenCalledWith(2.5);
    expect(setValueSpy).toHaveBeenCalled();
    expect(linearRampSpy).toHaveBeenCalledWith(0, 2.528);
    expect(sourceStopSpy).toHaveBeenCalledWith(2.53);
    expect(bank.isPlaying()).toBe(false);

    // 4. Subsequent trigger within cooldown still respects recorded cooldown
    clock += 1_000;
    expect(await bank.playCategory('emotion_giggle', fakeCtx, 'work')).toBe(false);
  });
});

describe('VoiceSessionController Foley triggers across all 6 scenario groups', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createControllerWithSpy(outfit: 'work' | 'off_duty' = 'work', lastInteractionSec = 0) {
    let bodyState: { posture: 'stand' | 'sit'; outfit: 'work' | 'off_duty'; lastInteractionSec: number } = {
      posture: 'stand',
      outfit,
      lastInteractionSec,
    };
    const played: string[] = [];
    const controller = new VoiceSessionController({
      getBodyState: () => bodyState,
      fetchFn: (async () => new Response('[]', { status: 200 })) as unknown as typeof fetch,
    });
    vi.spyOn(controller, 'playFoley').mockImplementation(async (cat) => {
      played.push(cat);
      return true;
    });
    return {
      controller,
      played,
      setBody: (next: typeof bodyState) => {
        bodyState = next;
      },
      dispatchServer: (msg: Record<string, unknown>) =>
        (controller as unknown as { handleServerMessage: (m: Record<string, unknown>) => void }).handleServerMessage(msg),
      dispatchProgress: (turnId: number, playedMs: number, playing: boolean) =>
        (
          controller as unknown as {
            handleWorkletPlaybackProgress: (t: number, p: number, pl: boolean) => void;
          }
        ).handleWorkletPlaybackProgress(turnId, playedMs, playing),
    };
  }

  it('triggers Group 1/3/4/5 Foley on thinking latency, tool queue/result, directives, long-turn exhale, and barge-in', () => {
    vi.useFakeTimers();
    const { controller, played, dispatchServer, dispatchProgress } = createControllerWithSpy('work', 0);

    dispatchServer({ type: 'voice.ready', activeTurnId: 1, budgetRemainingCny: 10, vadProfile: 'headset' });

    // Thinking latency triggers breath_inhale (220ms) then thinking_hum (1100ms)
    dispatchServer({ type: 'voice.asr.transcript', turnId: 1, text: '帮我查个东西', isFinal: true });
    vi.advanceTimersByTime(250);
    expect(played).toEqual(['breath_inhale']);
    vi.advanceTimersByTime(900);
    expect(played).toEqual(['breath_inhale', 'thinking_hum']);

    // Tool queued triggers work_mutter, later async directive with vfx_bulb triggers aha_found
    dispatchServer({ type: 'voice.tool.queued', turnId: 1, toolName: 'gh_check', label: '查仓库' });
    expect(played).toContain('work_mutter');
    dispatchServer({
      type: 'voice.assistant.directive',
      turnId: 2,
      source: 'llm',
      priority: 2,
      directive: { mood: 'happy', vfx: 'vfx_bulb' },
    });
    expect(played).toContain('aha_found');

    // Emotional directives trigger emotion_pout / emotion_gasp when idle
    dispatchServer({
      type: 'voice.assistant.directive',
      turnId: 3,
      source: 'llm',
      priority: 2,
      directive: { mood: 'pout' },
    });
    dispatchServer({
      type: 'voice.assistant.directive',
      turnId: 4,
      source: 'llm',
      priority: 2,
      directive: { mood: 'surprised' },
    });
    expect(played).toContain('emotion_pout');
    expect(played).toContain('emotion_gasp');

    // Long spoken turn (>= 4.5s) drain triggers breath_exhale
    dispatchProgress(4, 4_800, true);
    dispatchServer({ type: 'voice.assistant.turn_end', turnId: 4, fullPlayedText: '一段长回复', truncated: false });
    dispatchProgress(4, 5_000, false);
    expect(played).toContain('breath_exhale');

    // Barge-in during active speech (>= 300ms) schedules interrupted_oh after 240ms
    dispatchProgress(5, 600, true);
    controller.triggerBargeIn();
    vi.advanceTimersByTime(260);
    expect(played).toContain('interrupted_oh');

    controller.dispose();
  });

  it('alternates off_duty yawn and whisper only in off_duty outfit with >= 25s idle', () => {
    vi.useFakeTimers();
    const { controller, played, setBody, dispatchServer } = createControllerWithSpy('work', 40);
    dispatchServer({ type: 'voice.ready', activeTurnId: 1, budgetRemainingCny: 10, vadProfile: 'headset' });

    vi.advanceTimersByTime(15_000);
    expect(played).toEqual([]);

    setBody({ posture: 'sit', outfit: 'off_duty', lastInteractionSec: 30 });
    vi.advanceTimersByTime(15_000);
    expect(played).toEqual(['off_duty_yawn']);
    vi.advanceTimersByTime(15_000);
    expect(played).toEqual(['off_duty_yawn', 'off_duty_whisper']);

    controller.dispose();
  });
});
