import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  type AsrStreamProvider,
  type TtsStreamProvider,
  type VoiceBodyState,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { DirectiveStreamParser } from '../voice/directive-stream-parser.js';
import { OpenAiFastVoiceLlmClient, type FastVoiceLlmClient } from '../voice/fast-voice-llm.js';
import { FillerRouter, type VoiceFillerEntry } from '../voice/filler-router.js';
import { sanitizeTtsText } from '../voice/tts-text-sanitizer.js';
import { VoiceActionGuard } from '../voice/voice-action-guard.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../../client/public/models/neeko_capabilities.json',
);

const SAMPLE_MANIFEST: VoiceFillerEntry[] = [
  { id: 'curious_01', category: 'curious', text: '诶？让我想想哦……', durationMs: 1100, mood: 'neutral', vfx: 'vfx_question', outfitFilter: null, audioUrl: '/audio/fillers/curious_01.pcm', byteLength: 52800 },
  { id: 'curious_02', category: 'curious', text: '唔，这个问题嘛……', durationMs: 1000, mood: 'neutral', vfx: null, outfitFilter: null, audioUrl: '/audio/fillers/curious_02.pcm', byteLength: 48000 },
  { id: 'playful_01', category: 'playful', text: '诶——你这么说的话……', durationMs: 1200, mood: 'smirk', vfx: null, outfitFilter: null, audioUrl: '/audio/fillers/playful_01.pcm', byteLength: 57600 },
  { id: 'playful_04', category: 'playful', text: '唔，让实习生认真想想……', durationMs: 1300, mood: 'neutral', vfx: null, outfitFilter: 'work', audioUrl: '/audio/fillers/playful_04.pcm', byteLength: 62400 },
  { id: 'confirm_01', category: 'confirm', text: '好嘞，我马上看看……', durationMs: 1050, mood: 'happy', vfx: null, outfitFilter: null, audioUrl: '/audio/fillers/confirm_01.pcm', byteLength: 50400 },
  { id: 'chill_01', category: 'off_duty_chill', text: '嗯……我想想啊……', durationMs: 950, mood: 'neutral', vfx: null, outfitFilter: 'off_duty', audioUrl: '/audio/fillers/chill_01.pcm', byteLength: 45600 },
  { id: 'chill_02', category: 'off_duty_chill', text: '哈啊，等我缓一秒……', durationMs: 1100, mood: 'neutral', vfx: null, outfitFilter: 'off_duty', audioUrl: '/audio/fillers/chill_02.pcm', byteLength: 52800 },
  { id: 'chill_03', category: 'off_duty_chill', text: '哦对，说到这个……', durationMs: 1000, mood: 'happy', vfx: null, outfitFilter: 'off_duty', audioUrl: '/audio/fillers/chill_03.pcm', byteLength: 48000 },
  { id: 'chill_04', category: 'off_duty_chill', text: '唔，我觉得嘛……', durationMs: 900, mood: 'neutral', vfx: null, outfitFilter: 'off_duty', audioUrl: '/audio/fillers/chill_04.pcm', byteLength: 43200 },
  { id: 'chill_05', category: 'off_duty_chill', text: '让我想想怎么跟你说……', durationMs: 1200, mood: 'neutral', vfx: null, outfitFilter: 'off_duty', audioUrl: '/audio/fillers/chill_05.pcm', byteLength: 57600 },
];

describe('Step 5A Phase 1 — DirectiveStreamParser, TtsTextSanitizer, VoiceActionGuard & FillerRouter', () => {
  it('DirectiveStreamParser parses char-by-char <act .../>, passes plain text or <3 immediately, drops >180 unclosed tags, and excludes <act> from MAX_REPLY_CHARS', async () => {
    // 1) Char-by-char fragmented header + body
    const directives: Array<Record<string, string>> = [];
    const textChunks: string[] = [];
    const p1 = new DirectiveStreamParser({
      onDirective: (d) => directives.push(d),
      onText: (t) => textChunks.push(t),
    });
    const full = '  <act mood="pout" vfx="vfx_anger" combo="tsundere_retort"/>哼，我可没有在偷懒！';
    for (const ch of full) {
      p1.push(ch);
    }
    p1.finish();
    expect(directives).toEqual([{ mood: 'pout', vfx: 'vfx_anger', combo: 'tsundere_retort' }]);
    expect(textChunks.join('')).toBe('哼，我可没有在偷懒！');

    // 2) Non-'<' zero-buffer passthrough
    const emitted2: string[] = [];
    const p2 = new DirectiveStreamParser({ onText: (t) => emitted2.push(t) });
    p2.push('好');
    expect(emitted2).toEqual(['好']);

    // 3) `<3` and `<a>` fast 5-char check flushes immediately without waiting 180 chars!
    const emitted3: string[] = [];
    const dirs3: Array<Record<string, string>> = [];
    const p3 = new DirectiveStreamParser({
      onDirective: (d) => dirs3.push(d),
      onText: (t) => emitted3.push(t),
    });
    p3.push('<');
    expect(emitted3).toEqual([]);
    p3.push('3'); // 2nd char breaks '<act' -> flushes `<3` immediately!
    expect(emitted3.join('')).toBe('<3');
    p3.push(' 你好');
    p3.finish();
    expect(dirs3).toHaveLength(0);
    expect(p3.getBodyText()).toBe('<3 你好');

    // 4) Unclosed `<act ...` > 180 chars is safely dropped without leaking `<act` or attributes
    const dirs4: Array<Record<string, string>> = [];
    const p4 = new DirectiveStreamParser({ onDirective: (d) => dirs4.push(d) });
    p4.push(`<act mood="happy" junk="${'x'.repeat(200)}`);
    p4.push('安全正文');
    p4.finish();
    expect(dirs4).toHaveLength(0);
    expect(p4.getBodyText()).toBe('安全正文');
    expect(p4.getBodyText()).not.toContain('<act');

    // 5) MAX_REPLY_CHARS counts ONLY pure body characters, NOT `<act .../>`
    const llm = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'deepseek-chat',
      maxReplyChars: 10,
      fetchFn: (async () => {
        const sse = [
          'data: {"choices":[{"delta":{"content":"<act mood=\\"pout\\" combo=\\"tsundere_retort\\"/>"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"一二三四五六七八九十十一十二"}}]}\n\n',
          'data: [DONE]\n\n',
        ].join('');
        return new Response(sse, { status: 200 });
      }) as typeof fetch,
    });
    const seenDirs: Array<Record<string, string>> = [];
    const ac = new AbortController();
    const res = await llm.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: 'hi',
      signal: ac.signal,
      onDirective: (d) => seenDirs.push(d),
      onTextDelta: () => {},
    });
    expect(seenDirs).toEqual([{ mood: 'pout', combo: 'tsundere_retort' }]);
    expect(res.fullText).toBe('一二三四五六七八九十');
    expect(res.fullText.length).toBe(10);
  });

  it('TtsTextSanitizer strips <act>, *stage actions*, (parentheticals), [cues], Markdown, and Emoji; returns empty for punctuation-only', () => {
    expect(
      sanitizeTtsText(
        '<act mood="happy"/>**哼！** *挠头*（笑）[叹气] - 今天代码`零报错`✨🔥！</act>',
      ),
    ).toBe('哼！ 今天代码零报错！');
    expect(sanitizeTtsText('<act mood="neutral"/>*微笑*（点头）✨……！？')).toBe('');
  });

  it('VoiceActionGuard enforces sit posture mutex, off_duty headband mutex, eye-VFX mutex, and 3-turn combo cooldown', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });

    // Sit posture blocks walk / trip_recover / flustered_intern -> degrades safely
    const sitState: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 5 };
    const sitWalk = guard.guard({ motion: 'walk', combo: 'flustered_intern' }, sitState);
    expect(sitWalk.motion).toBeUndefined();
    expect(sitWalk.combo).toBeUndefined();
    expect(sitWalk.mood).toBe('surprised');
    expect(sitWalk.blush).toBe(true);

    // Off-duty outfit blocks headband/apron motions (trip_recover / flustered_intern) even when standing
    const offDutyStand: VoiceBodyState = { posture: 'stand', outfit: 'off_duty', lastInteractionSec: 5 };
    const offDutyAct = guard.guard({ combo: 'flustered_intern', motion: 'trip_recover' }, offDutyStand);
    expect(offDutyAct.combo).toBeUndefined();
    expect(offDutyAct.motion).toBeUndefined();
    expect(offDutyAct.blush).toBe(true);

    // Eye VFX mutual exclusion keeps only first valid eye VFX
    const eyeGuard = guard.guard(
      { eye: 'star_eyes,dark_eyes', vfx: 'spiral_eyes,vfx_bulb' },
      { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    );
    expect(eyeGuard.eye).toBe('star_eyes');
    expect(eyeGuard.vfx).toBe('vfx_bulb');

    // 3-turn combo cooldown: 1st triggers combo, next 2 degrade to mood, 4th turn resets window
    guard.resetCooldowns();
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 1 };
    const t1 = guard.guard({ combo: 'tsundere_retort' }, standWork);
    expect(t1.combo).toBe('tsundere_retort');

    const t2 = guard.guard({ combo: 'tsundere_retort' }, standWork);
    expect(t2.combo).toBeUndefined();
    expect(t2.mood).toBe('pout');

    const t3 = guard.guard({ mood: 'happy' }, standWork);
    expect(t3.mood).toBe('happy');
    const t4 = guard.guard({ mood: 'relaxed' }, standWork);
    expect(t4.mood).toBe('relaxed');

    // Window had [tsundere_retort, null, null] -> t4 pushed [null, null, null] -> now t5 can trigger again!
    const t5 = guard.guard({ combo: 'tsundere_retort' }, standWork);
    expect(t5.combo).toBe('tsundere_retort');
  });

  it('FillerRouter routes Path C silent emotions, Path A greetings, and Path B outfit-aware rotation with 6-turn cooldown', () => {
    const router = new FillerRouter({ entries: SAMPLE_MANIFEST });
    const offDuty: VoiceBodyState = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 10 };
    const workState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 10 };

    // Path C: negative emotion keywords or short <=3 cmds -> 100% silent
    const neg = router.route('今天被骂了，心里好难过好焦虑', workState);
    expect(neg.path).toBe('C');
    expect(neg.filler).toBeNull();
    if (neg.path === 'C') expect(neg.quietDirective.quietListen).toBe(true);

    const shortCmd = router.route('停', workState);
    expect(shortCmd.path).toBe('C');
    expect(shortCmd.filler).toBeNull();

    // Path A: greetings/thanks skip filler
    for (const greet of ['你好', '早安', '晚上好', '晚安！', '谢谢你啦', '拜拜', '好的呀']) {
      const r = router.route(greet, workState);
      expect(r.path).toBe('A');
      expect(r.filler).toBeNull();
    }

    // Path B in off_duty never selects `work`-only `playful_04` and rotates across 6-turn cooldown
    const seenOffDutyIds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = router.route('哈哈你真搞笑，跟我聊聊最近咋样', offDuty);
      expect(res.path).toBe('B');
      if (res.path === 'B') {
        expect(res.filler.id).not.toBe('playful_04');
        expect(res.filler.outfitFilter === 'off_duty' || res.filler.outfitFilter === null).toBe(true);
        seenOffDutyIds.push(res.filler.id);
      }
    }
    expect(new Set(seenOffDutyIds).size).toBe(6);
  });

  it('VoiceSessionCoordinator emits filler, guarded LLM directive, and TTS-sanitized audio without leaking <act>', async () => {
    const sentMsgs: VoiceServerMessage[] = [];
    const ttsInputs: string[] = [];
    let capturedPrompt = '';

    const asr: AsrStreamProvider = {
      providerId: 'fake',
      async startUtterance(turnId) {
        return {
          turnId,
          async pushPcm() {},
          async finishUtterance() {
            return '帮我查一下那个仓库的状态';
          },
          async abort() {},
          onPartial: () => () => {},
          onFinal: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const tts: TtsStreamProvider = {
      providerId: 'fake',
      async connect(turnId) {
        return {
          turnId,
          async pushTextDelta(text) {
            ttsInputs.push(text);
          },
          async finishText() {},
          async abort() {},
          onPcmChunk: () => () => {},
          onError: () => () => {},
        };
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn({ systemPrompt, onDirective, onTextDelta }) {
        capturedPrompt = systemPrompt;
        const p = new DirectiveStreamParser({ onDirective, onText: onTextDelta });
        p.push('<act mood="happy" motion="walk" combo="flustered_intern"/>');
        p.push('*搓手* 好嘞，正在帮你看✨！');
        p.finish();
        return { fullText: p.getBodyText(), toolDispatchRequests: [] };
      },
      async summarizeCall() {
        return { summaryText: 'ok', todos: [] };
      },
    };

    const coordinator = new VoiceSessionCoordinator({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('x');
        },
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: '1', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
      },
      asrProvider: asr,
      ttsProvider: tts,
      llmClient: llm,
      budgetTracker: new VoiceBudgetTracker({ clock: createFixedClock('2026-11-26T04:00:00.000Z') }),
      actionGuard: new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH }),
      fillerRouter: new FillerRouter({ entries: SAMPLE_MANIFEST }),
    });

    const handle = coordinator.onConnect({
      sessionId: 'vs_phase1',
      replacedPrior: false,
      socket: {
        sendJson: (m) => sentMsgs.push(m),
        sendBinary: () => {},
        close: () => {},
        isOpen: () => true,
      },
    });

    await handle.onClientMessage?.({
      type: 'voice.hello',
      protocolVersion: PROTOCOL_VERSION,
      clientSampleRateHz: 48_000,
      vadProfile: 'headset',
      mode: 'vad',
      bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 3 },
    });
    await handle.onClientMessage?.({
      type: 'voice.body_state',
      turnId: 1,
      bodyState: { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 5 },
    });
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });

    expect(capturedPrompt).toContain('posture=sit, outfit=off_duty');
    expect(capturedPrompt).toContain('好嘞，我马上看看……');

    const fillerMsg = sentMsgs.find((m) => m.type === 'voice.assistant.filler');
    expect(fillerMsg).toBeDefined();
    if (fillerMsg?.type === 'voice.assistant.filler') {
      expect(fillerMsg.fillerId).toBe('confirm_01');
    }

    const dirMsg = sentMsgs.find(
      (m) => m.type === 'voice.assistant.directive' && m.source === 'llm',
    );
    expect(dirMsg).toBeDefined();
    if (dirMsg?.type === 'voice.assistant.directive') {
      expect(dirMsg.priority).toBe(2);
      expect(dirMsg.directive.motion).toBeUndefined(); // blocked in sit
      expect(dirMsg.directive.combo).toBeUndefined(); // blocked in sit & off_duty
      expect(dirMsg.directive.blush).toBe(true);
    }

    expect(ttsInputs.join('')).not.toContain('<act');
    expect(ttsInputs.join('')).not.toContain('搓手');
    expect(ttsInputs.join('')).not.toContain('✨');
  });
});
