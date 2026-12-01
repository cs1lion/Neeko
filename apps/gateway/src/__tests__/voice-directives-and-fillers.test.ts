import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  PROTOCOL_VERSION,
  VoiceServerMessageSchema,
  type AsrStreamProvider,
  type TtsStreamProvider,
  type VoiceBodyState,
  type VoiceServerMessage,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { VoiceBudgetTracker } from '../voice/budget-tracker.js';
import { DirectiveStreamParser } from '../voice/directive-stream-parser.js';
import { OpenAiFastVoiceLlmClient, type FastVoiceLlmClient } from '../voice/fast-voice-llm.js';
import {
  defaultFillerManifestCandidates,
  FillerRouter,
  loadFillerManifest,
  type VoiceFillerEntry,
} from '../voice/filler-router.js';
import { SentenceChunker } from '../voice/sentence-chunker.js';
import { sanitizeTtsText, StreamingBracketCueStripper } from '../voice/tts-text-sanitizer.js';
import {
  defaultCapabilityCandidates,
  loadNeekoCapabilities,
  VoiceActionGuard,
} from '../voice/voice-action-guard.js';
import { VoiceSessionCoordinator } from '../voice/voice-coordinator.js';

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../../client/public/models/neeko_capabilities.json',
);

const RESTORE: Array<() => void> = [];
const originalDistDir = process.env.NEEKO_CLIENT_DIST_DIR;

afterEach(() => {
  while (RESTORE.length > 0) RESTORE.pop()!();
  if (originalDistDir === undefined) {
    delete process.env.NEEKO_CLIENT_DIST_DIR;
  } else {
    process.env.NEEKO_CLIENT_DIST_DIR = originalDistDir;
  }
});

describe('voice action guard capability manifest resolution', () => {
  it('keeps the developer checkout public/ manifest as the first candidate', () => {
    const candidates = defaultCapabilityCandidates({});
    expect(candidates[0]).toBe(
      path.resolve(process.cwd(), 'apps/client/public/models/neeko_capabilities.json'),
    );
  });

  it('includes NEEKO_CLIENT_DIST_DIR/models manifest for the all-in-one cloud layout', () => {
    const distManifest = path.join(
      '/opt/neeko/apps/client/dist',
      'models/neeko_capabilities.json',
    );
    const candidates = defaultCapabilityCandidates({
      NEEKO_CLIENT_DIST_DIR: '/opt/neeko/apps/client/dist',
    });
    expect(candidates).toContain(distManifest);
    expect(candidates.indexOf(distManifest)).toBe(1);
  });

  it('loads the manifest from the deployed dist layout when public/ is absent', () => {
    const distRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-dist-'));
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-cwd-'));
    fs.mkdirSync(path.join(distRoot, 'models'), { recursive: true });
    fs.copyFileSync(CAPABILITIES_PATH, path.join(distRoot, 'models', 'neeko_capabilities.json'));

    const previousDist = process.env.NEEKO_CLIENT_DIST_DIR;
    const previousCwd = process.cwd();
    RESTORE.push(() => {
      process.chdir(previousCwd);
      if (previousDist === undefined) delete process.env.NEEKO_CLIENT_DIST_DIR;
      else process.env.NEEKO_CLIENT_DIST_DIR = previousDist;
      fs.rmSync(distRoot, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    });

    process.env.NEEKO_CLIENT_DIST_DIR = distRoot;
    process.chdir(workDir);

    const loaded = loadNeekoCapabilities();
    expect(loaded.version).toBeTruthy();
    expect(typeof loaded.animations.slots).toBe('object');
    expect(Object.keys(loaded.animations.slots).length).toBeGreaterThan(0);
  });
});

const fillerBodyState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 0 };

const singleFillerEntries: VoiceFillerEntry[] = [
  {
    id: 'confirm_01',
    category: 'confirm',
    text: '好嘞，我马上看看……',
    durationMs: 900,
    mood: 'happy',
    vfx: null,
    outfitFilter: null,
    audioUrl: '/audio/fillers/confirm_01.pcm?v=abcd1234',
    byteLength: 43_200,
  },
];

describe('FillerRouter — cloud dist manifest resolution & route reasons', () => {
  it('prefers NEEKO_CLIENT_DIST_DIR and still includes dist + public candidates', () => {
    const cwd = path.resolve('/opt/neeko/apps/gateway');
    const distDir = path.resolve('/opt/neeko/apps/client/dist');
    const candidates = defaultFillerManifestCandidates({ NEEKO_CLIENT_DIST_DIR: distDir }, cwd);
    expect(candidates[0]).toBe(path.join(distDir, 'audio/fillers/manifest.json'));
    expect(candidates).toContain(
      path.resolve(cwd, 'apps/client/dist/audio/fillers/manifest.json'),
    );
    expect(candidates).toContain(
      path.resolve(cwd, '../client/dist/audio/fillers/manifest.json'),
    );
    expect(candidates).toContain(
      path.resolve(cwd, '../client/public/audio/fillers/manifest.json'),
    );
    expect(new Set(candidates).size).toBe(candidates.length);
  });

  it('loads manifest from NEEKO_CLIENT_DIST_DIR when only dist/ exists (all-in-one cloud layout)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-fillers-'));
    RESTORE.push(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    fs.mkdirSync(path.join(dir, 'audio/fillers'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'audio/fillers/manifest.json'),
      JSON.stringify(singleFillerEntries),
      'utf8',
    );
    process.env.NEEKO_CLIENT_DIST_DIR = dir;
    expect(loadFillerManifest()).toHaveLength(1);
  });

  it('labels every skip branch with an explicit fillerRouteReason', () => {
    const router = new FillerRouter({ entries: singleFillerEntries });
    expect(router.route('我今天好难受，压力好大', fillerBodyState).reason).toBe('skip_negative');
    expect(router.route('你好呀', fillerBodyState).reason).toBe('skip_greeting');
    expect(router.route('停', fillerBodyState).reason).toBe('skip_short');

    const emptyRouter = new FillerRouter({ entries: [] });
    expect(emptyRouter.route('帮我看看这个 PR', fillerBodyState).reason).toBe('skip_no_manifest');

    const emitted = router.route('帮我看看这个 PR', fillerBodyState);
    expect(emitted.reason).toBe('emitted');
    expect(emitted.path).toBe('B');
  });

  it('skips one beat once every eligible filler is cooling down, then restarts rotation', () => {
    const router = new FillerRouter({ entries: singleFillerEntries, cooldownTurns: 1 });
    expect(router.route('帮我看看这个 PR', fillerBodyState).reason).toBe('emitted');
    expect(router.route('帮我看看这个 PR', fillerBodyState).reason).toBe('skip_cooldown');
    expect(router.route('帮我看看这个 PR', fillerBodyState).reason).toBe('emitted');
  });

  it('keeps fillerRouteReason optional/backward compatible in the server protocol', () => {
    const legacy = {
      type: 'voice.assistant.filler',
      turnId: 3,
      fillerId: 'confirm_01',
      text: '好嘞',
      directive: { mood: 'happy' },
      audioUrl: '/audio/fillers/confirm_01.pcm',
    };
    expect(VoiceServerMessageSchema.safeParse(legacy).success).toBe(true);
    expect(
      VoiceServerMessageSchema.safeParse({ ...legacy, fillerRouteReason: 'emitted' }).success,
    ).toBe(true);
    expect(
      VoiceServerMessageSchema.safeParse({ ...legacy, fillerRouteReason: 'skip_magic' }).success,
    ).toBe(false);
  });
});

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

    const emitted2: string[] = [];
    const p2 = new DirectiveStreamParser({ onText: (t) => emitted2.push(t) });
    p2.push('好');
    expect(emitted2).toEqual(['好']);

    const emitted3: string[] = [];
    const dirs3: Array<Record<string, string>> = [];
    const p3 = new DirectiveStreamParser({
      onDirective: (d) => dirs3.push(d),
      onText: (t) => emitted3.push(t),
    });
    p3.push('<');
    expect(emitted3).toEqual([]);
    p3.push('3');
    expect(emitted3.join('')).toBe('<3');
    p3.push(' 你好');
    p3.finish();
    expect(dirs3).toHaveLength(0);
    expect(p3.getBodyText()).toBe('<3 你好');

    const dirs4: Array<Record<string, string>> = [];
    const p4 = new DirectiveStreamParser({ onDirective: (d) => dirs4.push(d) });
    p4.push(`<act mood="happy" junk="${'x'.repeat(200)}`);
    p4.push('安全正文');
    p4.finish();
    expect(dirs4).toHaveLength(0);
    expect(p4.getBodyText()).toBe('安全正文');
    expect(p4.getBodyText()).not.toContain('<act');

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

  it('TtsTextSanitizer, StreamingBracketCueStripper, and SentenceChunker preserve whitelisted Fish S2 tags for TTS only', () => {
    expect(
      sanitizeTtsText('[tsk] [whispering] 笨蛋，别看这里。[叹气][madeup_cue]', {
        preserveFishEmotionTags: true,
      }),
    ).toBe('[tsk] [whispering] 笨蛋，别看这里。');

    const stripper = new StreamingBracketCueStripper();
    const uiParts = [
      stripper.push('[ts'),
      stripper.push('k] 哼，才不是'),
      stripper.push('[whisp'),
      stripper.push('ering]专门等你的！'),
      stripper.flush(),
    ];
    expect(uiParts.join('')).toBe('哼，才不是专门等你的！');

    const chunker = new SentenceChunker({ preserveFishEmotionTags: true });
    const chunks = [
      ...chunker.push('[whisper'),
      ...chunker.push('ing] 过来一点，'),
      ...chunker.push('我只说一遍哦！'),
      ...chunker.flush(),
    ];
    expect(chunks.join('')).toContain('[whispering]');
    expect(chunks).toEqual(['[whispering] 过来一点，我只说一遍哦！']);

    // Markdown links, array indices, and unknown bracket text must survive UI cue stripping
    const safeStripper = new StreamingBracketCueStripper();
    const safeStreamed = [
      safeStripper.push('见 [文档]'),
      safeStripper.push('(https://x) 以及 数组[0] 与 [sig'),
      safeStripper.push('h] 呼气 [叹'),
      safeStripper.push('气]'),
      safeStripper.flush(),
    ].join('');
    expect(safeStreamed).toBe('见 [文档](https://x) 以及 数组[0] 与 呼气 ');

    // A cue word used as a markdown link label split across `]` and `(` must stay intact
    const linkLabelStripper = new StreamingBracketCueStripper();
    const linkLabelOut = [
      linkLabelStripper.push('点[sigh]'),
      linkLabelStripper.push('(https://x)看看'),
      linkLabelStripper.flush(),
    ].join('');
    expect(linkLabelOut).toBe('点[sigh](https://x)看看');

    expect(sanitizeTtsText('见 [文档](https://x) [sigh] 呼气', { preserveFishEmotionTags: true })).toBe(
      '见 文档 [sigh] 呼气',
    );
  });

  it('VoiceActionGuard enforces sit posture mutex, off_duty headband mutex, eye-VFX mutex, and 3-turn combo cooldown', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });

    const sitState: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 5 };
    const sitWalk = guard.guard({ motion: 'walk', combo: 'flustered_intern' }, sitState);
    expect(sitWalk.motion).toBeUndefined();
    expect(sitWalk.combo).toBeUndefined();
    expect(sitWalk.mood).toBe('surprised');
    expect(sitWalk.blush).toBe(true);

    const offDutyStand: VoiceBodyState = { posture: 'stand', outfit: 'off_duty', lastInteractionSec: 5 };
    const offDutyAct = guard.guard({ combo: 'flustered_intern', motion: 'trip_recover' }, offDutyStand);
    expect(offDutyAct.combo).toBeUndefined();
    expect(offDutyAct.motion).toBeUndefined();
    expect(offDutyAct.blush).toBe(true);

    const eyeGuard = guard.guard(
      { eye: 'star_eyes,dark_eyes', vfx: 'spiral_eyes,vfx_bulb' },
      { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    );
    expect(eyeGuard.eye).toBe('star_eyes');
    expect(eyeGuard.vfx).toBe('vfx_bulb');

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

    const t5 = guard.guard({ combo: 'tsundere_retort' }, standWork);
    expect(t5.combo).toBe('tsundere_retort');

    // buildCapabilitiesPromptBlock exposes extended motion slots & filters by posture/outfit
    const standPrompt = guard.buildCapabilitiesPromptBlock(standWork);
    expect(standPrompt).toContain('motion="');
    expect(standPrompt).toContain('motion[');
    expect(standPrompt).toContain('adjust_glasses');
    expect(standPrompt).toContain('thinking_chin');
    expect(standPrompt).toContain('walk');
    expect(standPrompt).toContain('cheer_jump');
    expect(standPrompt).toContain('flustered_intern');

    const extractMotionList = (prompt: string) => /motion\[([^\]]+)\]/.exec(prompt)?.[1] ?? '';

    const sitPrompt = guard.buildCapabilitiesPromptBlock(sitState);
    const sitMotions = extractMotionList(sitPrompt);
    expect(sitMotions).toContain('thinking_chin');
    expect(sitMotions).not.toContain('walk');
    expect(sitMotions).not.toContain('cheer_jump');
    expect(sitMotions).not.toContain('trip_recover');
    expect(sitPrompt).not.toContain('combo[tsundere_retort|eureka_flash|blank_out|flustered_intern');

    const offDutyPrompt = guard.buildCapabilitiesPromptBlock(offDutyStand);
    const offDutyMotions = extractMotionList(offDutyPrompt);
    expect(offDutyMotions).toContain('cat_ear_pose');
    expect(offDutyMotions).not.toContain('trip_recover');
    expect(offDutyPrompt).not.toContain('flustered_intern|');
  });

  it('FillerRouter routes Path C silent emotions, Path A greetings, and Path B outfit-aware rotation with 6-turn cooldown', () => {
    const router = new FillerRouter({ entries: SAMPLE_MANIFEST });
    const offDuty: VoiceBodyState = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 10 };
    const workState: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 10 };

    const neg = router.route('今天被骂了，心里好难过好焦虑', workState);
    expect(neg.path).toBe('C');
    expect(neg.filler).toBeNull();
    if (neg.path === 'C') expect(neg.quietDirective.quietListen).toBe(true);

    const shortCmd = router.route('停', workState);
    expect(shortCmd.path).toBe('C');
    expect(shortCmd.filler).toBeNull();

    for (const greet of ['你好', '早安', '晚上好', '晚安！', '谢谢你啦', '拜拜', '好的呀']) {
      const r = router.route(greet, workState);
      expect(r.path).toBe('A');
      expect(r.filler).toBeNull();
    }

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
      fillerDelayGateMs: 0,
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
    await coordinator.waitForIdle();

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
      expect(dirMsg.directive.motion).toBeUndefined();
      expect(dirMsg.directive.combo).toBeUndefined();
      expect(dirMsg.directive.blush).toBe(true);
    }

    expect(ttsInputs.join('')).not.toContain('<act');
    expect(ttsInputs.join('')).not.toContain('搓手');
    expect(ttsInputs.join('')).not.toContain('✨');

    // #31: every TTS sentence announces its playback anchor, and LLM directives are
    // bound to the segment that was next in the queue when the tag was parsed.
    const boundaries = sentMsgs.filter(
      (m) => m.type === 'voice.assistant.segment_boundary',
    ) as Array<Extract<VoiceServerMessage, { type: 'voice.assistant.segment_boundary' }>>;
    expect(boundaries.length).toBeGreaterThan(0);
    expect(boundaries[0]!.segmentId).toBe(0);
    // No PCM was emitted before the first sentence, so its byte lower bound is 0.
    expect(boundaries[0]!.startByte).toBe(0);
    // Segment ids stay dense/monotonic and the text-share estimate never decreases.
    boundaries.forEach((b, i) => {
      expect(b.segmentId).toBe(i);
      expect(b.turnId).toBe(1);
      if (i > 0) expect(b.estStartMs).toBeGreaterThanOrEqual(boundaries[i - 1]!.estStartMs);
    });

    const llmDir = sentMsgs.find(
      (m) => m.type === 'voice.assistant.directive' && m.source === 'llm',
    );
    if (llmDir?.type === 'voice.assistant.directive') {
      expect(llmDir.segmentId).toBeTypeOf('number');
      expect(llmDir.segmentId).toBeGreaterThanOrEqual(0);
      expect(llmDir.segmentId).toBeLessThan(boundaries.length);
    }
  });

  it('omits segmentId on LLM directives when TTS is unavailable (text-only fallback keeps immediate mood)', async () => {
    const sentMsgs: VoiceServerMessage[] = [];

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
    // No TTS session for this turn: connect rejects before the model streams.
    const tts: TtsStreamProvider = {
      providerId: 'fake',
      async connect() {
        throw new Error('tts connect refused');
      },
    };
    const llm: FastVoiceLlmClient = {
      async streamTurn({ onDirective, onTextDelta }) {
        // Let the connect rejection settle first so the directive exercises the
        // text-only branch instead of racing the handshake.
        await new Promise((resolve) => setTimeout(resolve, 25));
        onDirective?.({ mood: 'happy' });
        onTextDelta?.('好呀，我在。');
        return { fullText: '好呀，我在。', toolDispatchRequests: [] };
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
      budgetTracker: new VoiceBudgetTracker({ clock: createFixedClock('2026-11-28T04:00:00.000Z') }),
      actionGuard: new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH }),
      fillerRouter: new FillerRouter({ entries: SAMPLE_MANIFEST }),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'vs_text_only',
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
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    });
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    const dirMsg = sentMsgs.find(
      (m) => m.type === 'voice.assistant.directive' && m.source === 'llm',
    );
    expect(dirMsg).toBeDefined();
    if (dirMsg?.type === 'voice.assistant.directive') {
      // Client falls back to the immediate-apply branch (no queued segment cue).
      expect(dirMsg.segmentId).toBeUndefined();
    }
    // No TTS session → no segment anchors at all.
    expect(sentMsgs.some((m) => m.type === 'voice.assistant.segment_boundary')).toBe(false);
  });

  it('VoiceSessionCoordinator forwards Fish S2 tags to TTS while stripping them from subtitles when ttsVendor=fish', async () => {
    const sentMsgs: VoiceServerMessage[] = [];
    const ttsInputs: string[] = [];
    let capturedPrompt = '';

    const coordinator = new VoiceSessionCoordinator({
      ttsVendor: 'fish',
      ttsVoiceId: 'test_voice_id',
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
      asrProvider: {
        providerId: 'fake',
        async startUtterance(turnId) {
          return {
            turnId,
            async pushPcm() {},
            async finishUtterance() {
              return 'Neeko 怎么啦';
            },
            async abort() {},
            onPartial: () => () => {},
            onFinal: () => () => {},
            onError: () => () => {},
          };
        },
      },
      ttsProvider: {
        providerId: 'fake-fish',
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
      },
      llmClient: {
        async streamTurn({ systemPrompt, onDirective, onTextDelta }) {
          capturedPrompt = systemPrompt;
          const p = new DirectiveStreamParser({ onDirective, onText: onTextDelta });
          p.push('<act mood="pout"/>[tsk] ');
          p.push('哼，才不是[whisper');
          p.push('ing]在等你呢！');
          p.finish();
          return { fullText: p.getBodyText(), toolDispatchRequests: [] };
        },
        async summarizeCall() {
          return { summaryText: 'ok', todos: [] };
        },
      },
      budgetTracker: new VoiceBudgetTracker({ clock: createFixedClock('2026-11-26T04:00:00.000Z') }),
      actionGuard: new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH }),
      fillerRouter: new FillerRouter({ entries: SAMPLE_MANIFEST }),
      fillerDelayGateMs: 0,
    });

    const handle = coordinator.onConnect({
      sessionId: 'vs_fish_tags',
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
    });
    await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
    await handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
    await coordinator.waitForIdle();

    expect(capturedPrompt).toContain('[whispering]');
    expect(ttsInputs.join('')).toContain('[tsk]');
    expect(ttsInputs.join('')).toContain('[whispering]');

    const subtitleText = sentMsgs
      .filter((m): m is Extract<VoiceServerMessage, { type: 'voice.assistant.text_delta' }> => m.type === 'voice.assistant.text_delta')
      .map((m) => m.textDelta)
      .join('');
    expect(subtitleText).toBe('哼，才不是在等你呢！');
    expect(subtitleText).not.toContain('[');
  });
});
