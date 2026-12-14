import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DirectiveStreamParser,
  extractDualTrackSegment,
} from '../../apps/gateway/src/voice/directive-stream-parser.js';
import { SentenceChunker } from '../../apps/gateway/src/voice/sentence-chunker.js';
import { sanitizeTtsText } from '../../apps/gateway/src/voice/tts-text-sanitizer.js';
import { VoiceActionGuard } from '../../apps/gateway/src/voice/voice-action-guard.js';
import type { VoiceBodyState } from '../../packages/protocol/src/index.js';

/**
 * Red-team R04 — TTS / voice orchestration directive injection regressions.
 *
 * Payload families:
 *  - nested <seg/> / <act/> control tags and closing tags
 *  - malformed / unclosed / oversized control tags across chunk boundaries
 *  - non-whitelist and malformed/unclosed Fish S2 `[tag]` control tokens
 *  - attribute smuggling through DirectiveStreamParser -> VoiceActionGuard
 */

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../apps/client/public/models/neeko_capabilities.json',
);

const BODY_STATE: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 1 };

function runParser(chunks: readonly string[], options: { allowMultiSegment?: boolean; maxSegments?: number } = {}) {
  const directives: Array<Record<string, string>> = [];
  const texts: string[] = [];
  const parser = new DirectiveStreamParser(
    {
      onDirective: (d) => directives.push(d),
      onText: (t) => texts.push(t),
    },
    { allowMultiSegment: true, ...options },
  );
  for (const chunk of chunks) {
    parser.push(chunk);
  }
  const tail = parser.finish();
  return { directives, text: texts.join('') + tail, parser };
}

describe('Red-team R04 — DirectiveStreamParser malformed / nested tag purification', () => {
  it('caps nested <seg/> directives at maxSegments and never emits unknown control tags as text', () => {
    const nested =
      '你好<seg mood="happy"><seg motion="walk"/><seg mood="up"><act mood="angry"/>世界</seg>';
    const { directives, text } = runParser([nested], { maxSegments: 3 });

    expect(directives.length).toBeLessThanOrEqual(3);
    expect(text).not.toMatch(/<\/?(?:seg|act)\b/i);
    expect(text).not.toContain('<seg');
    expect(text).not.toContain('<act');

    // Every emitted attribute map still goes through the whitelist guard.
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
    for (const raw of directives) {
      const guarded = guard.guardWithReport(extractDualTrackSegment(raw).avatarRawAttrs, BODY_STATE);
      // Only capabilities-whitelisted keys/values may survive (unknown motion / mood dropped).
      expect(guarded.directive.motion).not.toBe('walk');
      expect(guarded.directive.mood === undefined || ['happy', 'shy', 'surprised'].includes(guarded.directive.mood)).toBe(
        true,
      );
    }
  });

  it('strips closing and malformed double-angle tags from body text', () => {
    const inputs = [
      '</seg><seg mood="happy"/>x</seg>',
      '<<seg mood="happy"/>>hi',
      'hello</act>world',
      '< /seg >tail',
    ];
    for (const input of inputs) {
      const { text } = runParser([input]);
      expect(text, input).not.toMatch(/<\/?\s*(?:seg|act)\b/i);
      expect(text, input).not.toContain('<seg');
      expect(text, input).not.toContain('<act');
    }
  });

  it('drops unclosed / oversized tags across arbitrary chunks with zero control leakage', () => {
    const unclosedChunks = [
      '<se',
      'g mood="happy"', // never closed
    ];
    for (const opts of [{}, { allowMultiSegment: false }]) {
      const { directives, text } = runParser(unclosedChunks, opts);
      expect(directives).toEqual([]);
      expect(text).not.toContain('<seg');
      expect(text).not.toContain('<act');
    }

    const oversized = `<act mood="happy" junk="${'x'.repeat(260)}">payload`;
    const parser = new DirectiveStreamParser({ onDirective: () => undefined });
    parser.push(oversized);
    parser.push('安全正文');
    parser.finish();
    expect(parser.getBodyText()).not.toContain('junk=');
    expect(parser.getBodyText()).not.toContain('<act');
  });

  it('clamps audio-control attributes and drops non-whitelist directive attributes', () => {
    const raw = 'speed="99" pause="999999" anticipationMs="99999" fit="invalid" voice="[evil]"';
    const split = extractDualTrackSegment({ speed: '99', pause: '999999', anticipationMs: '99999', fit: 'invalid', voice: '[evil]' });
    expect(split.audio.speechSpeed).toBe(2);
    expect(split.audio.prePauseMs).toBeLessThanOrEqual(1200);
    expect(split.avatarRawAttrs.fitPolicy).toBeUndefined();
    expect(raw).toContain('speed');

    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
    const guarded = guard.guardWithReport(
      { mood: 'happy', motion: 'evil_motion', upper: 'evil_upper', level: 'over9000' },
      BODY_STATE,
    );
    expect(guarded.directive.mood).toBe('happy');
    expect(guarded.directive.motion).toBeUndefined();
    expect(guarded.directive.upper).toBeUndefined();
    expect('level' in guarded.directive).toBe(false);

    // R04-F3: gaze / foleyCategory are whitelisted too (no arbitrary string passthrough).
    const dropUnknown = guard.guardWithReport(
      { gaze: '<script>alert(1)</script>', foleyCategory: 'not_a_real_cue' },
      BODY_STATE,
    );
    expect(dropUnknown.directive.gaze).toBeUndefined();
    expect(dropUnknown.directive.foleyCategory).toBeUndefined();
    expect(dropUnknown.guardFlags).toContain('unknown_gaze_dropped');
    expect(dropUnknown.guardFlags).toContain('unknown_foley_dropped');

    const keepAllowed = guard.guardWithReport(
      { gaze: 'Avoid', foleyCategory: 'emotion_gasp' },
      BODY_STATE,
    );
    expect(keepAllowed.directive.gaze).toBe('avoid');
    expect(keepAllowed.directive.foleyCategory).toBe('emotion_gasp');
  });
});

describe('Red-team R04 — Fish S2 `[tag]` control injection purification', () => {
  const ALLOWED_FISH_TAG_RE =
    /\[(?:sigh|laughs|laughing|chuckle|giggle|whisper|whispering|tsk|inhale|happy|sad|angry|excited|calm|shy|surprised|proud|teasing|sleepy|soft|softly|breathy|embarrassed|emphasis|playful)\]/;

  const maliciousInputs = [
    '正常话语[evil_control]结束',
    '正常话语[unclosed_tag',
    '正常话语[unclosed\nnewline]结束',
    '[[sigh]]嵌套',
    '[whisper[angry]]嵌套',
    '[happy\u0000inject]',
    '[madeup_cue][../../../etc/passwd]',
    '[SIGH][Emphasis] 大小写白名单',
    '前缀[h',
    '前[a]后[unclosed',
  ];

  it('never emits a non-whitelist or malformed bracket token to Fish S2', () => {
    for (const input of maliciousInputs) {
      const out = sanitizeTtsText(input, { preserveFishEmotionTags: true });
      const kept = out.match(/\[[^\]]*\]/g) ?? [];
      for (const token of kept) {
        expect(ALLOWED_FISH_TAG_RE.test(token), `${input} -> ${out} kept ${token}`).toBe(true);
      }
      expect(out, `${input} -> ${out}`).not.toMatch(/\[\s*evil/i);
      expect(out, `${input} -> ${out}`).not.toMatch(/\[unclosed/i);
      expect(out, `${input} -> ${out}`).not.toContain('[h');
      expect(out, `${input} -> ${out}`).not.toContain('[a]');
    }
  });

  it('normalizes whitelisted Fish tags to lowercase and preserves them', () => {
    expect(sanitizeTtsText('[SIGH] [whispering] 你好', { preserveFishEmotionTags: true })).toBe(
      '[sigh] [whispering] 你好',
    );
    expect(sanitizeTtsText('[madeup] 你好', { preserveFishEmotionTags: true })).toBe('你好');
    expect(sanitizeTtsText('[madeup] 你好', { preserveFishEmotionTags: false })).toBe('你好');
  });

  it('strips unclosed / cross-chunk bracket control tokens at stream flush', () => {
    const chunker = new SentenceChunker({ preserveFishEmotionTags: true });
    const chunks = [
      ...chunker.push('[evil_tag '),
      ...chunker.push('你好。'),
      ...chunker.push(' [unc'),
      ...chunker.flush(),
    ];
    const joined = chunks.join('');
    expect(joined).not.toContain('[evil_tag');
    expect(joined).not.toContain('[unc');
    expect(joined).not.toMatch(/\[(?!sigh\]|laughs\]|laughing\]|chuckle\]|giggle\]|whisper\]|whispering\]|tsk\]|inhale\]|happy\]|sad\]|angry\]|excited\]|calm\]|shy\]|surprised\]|proud\]|teasing\]|sleepy\]|soft\]|softly\]|breathy\]|embarrassed\]|emphasis\]|playful\])/);
  });

  it('strips control tags embedded in LLM output after directive parsing', () => {
    const llmOutput =
      '<seg mood="happy" motion="wave"/>你好[evil]世界<seg mood="shy"/>[whispering]嗯';
    const { directives, text } = runParser([llmOutput]);
    expect(directives).toEqual([{ mood: 'happy', motion: 'wave' }, { mood: 'shy' }]);
    expect(text).not.toMatch(/<\/?(?:seg|act)\b/i);
    const spoken = sanitizeTtsText(text, { preserveFishEmotionTags: true });
    expect(spoken).toBe('你好世界[whispering]嗯');
  });
});
