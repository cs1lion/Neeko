import { describe, expect, it } from 'vitest';
import type { TtsWordTimestamp } from '@neeko/protocol';
import type { LipSyncSampleMutable } from '../audio-lipsync.js';
import {
  buildWordTimeline,
  pinyinToVowel,
  TimelineLipsyncPlayer,
} from '../word-timeline-lipsync.js';

function timestamp(
  word: string,
  beginMs: number,
  endMs: number,
): TtsWordTimestamp {
  return { word, beginMs, endMs, charBegin: -1, charEnd: -1 };
}

function scratch(): LipSyncSampleMutable {
  return { amplitude: 0, viseme: 'aa', weights: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 } };
}

describe('pinyinToVowel', () => {
  it('maps Mandarin finals onto the five runtime visemes', () => {
    expect(pinyinToVowel('a')).toBe('aa');
    expect(pinyinToVowel('bai')).toBe('aa');
    expect(pinyinToVowel('ni')).toBe('ih');
    expect(pinyinToVowel('wu')).toBe('ou');
    expect(pinyinToVowel('e')).toBe('ee');
    expect(pinyinToVowel('xie')).toBe('ee');
    expect(pinyinToVowel('o')).toBe('oh');
    expect(pinyinToVowel('guo')).toBe('oh');
  });

  it('falls back to aa for an empty or unknown syllable', () => {
    expect(pinyinToVowel('')).toBe('aa');
    expect(pinyinToVowel('zzzz')).toBe('aa');
  });
});

describe('buildWordTimeline', () => {
  it('maps known characters and drops words without a dictionary entry', () => {
    const entries = buildWordTimeline([
      timestamp('你', 0, 120),
      timestamp('鿿', 120, 240), // unknown char
      timestamp('好', 240, 360),
    ]);
    expect(entries.map((e) => e.word)).toEqual(['你', '好']);
    expect(entries[0]!.vowel).toBe('ih');
    expect(entries[1]!.vowel).toBe('aa');
  });

  it('flags bilabial onsets (b / p / m)', () => {
    const entries = buildWordTimeline([timestamp('妈', 0, 300)]);
    expect(entries[0]!.bilabial).toBe(true);
    expect(entries[0]!.vowel).toBe('aa');
  });
});

describe('TimelineLipsyncPlayer', () => {
  it('reports inactive outside every entry and inside gaps', () => {
    const player = new TimelineLipsyncPlayer(
      buildWordTimeline([timestamp('你', 100, 300), timestamp('好', 400, 600)]),
    );
    expect(player.isActiveAt(50)).toBe(false);
    expect(player.isActiveAt(200)).toBe(true);
    expect(player.isActiveAt(350)).toBe(false);
    expect(player.isActiveAt(500)).toBe(true);
  });

  it('draws a sine arch over the word with lower amplitude at the edges', () => {
    const player = new TimelineLipsyncPlayer(buildWordTimeline([timestamp('你', 100, 500)]));
    const edge = scratch();
    const middle = scratch();
    player.sample(110, edge);
    player.sample(300, middle);
    expect(middle.amplitude).toBeGreaterThan(edge.amplitude);
    expect(middle.amplitude).toBeGreaterThan(0.5);
    expect(middle.viseme).toBe('ih');
  });

  it('holds a near-closed mouth during the bilabial lead-in, then opens the vowel', () => {
    const player = new TimelineLipsyncPlayer(buildWordTimeline([timestamp('妈', 100, 500)]));
    const closure = scratch();
    const open = scratch();
    player.sample(115, closure);
    player.sample(300, open);
    expect(closure.amplitude).toBeLessThanOrEqual(0.15);
    expect(open.amplitude).toBeGreaterThan(closure.amplitude);
    expect(open.viseme).toBe('aa');
  });

  it('zeroes weights when the clock is outside the timeline', () => {
    const player = new TimelineLipsyncPlayer(buildWordTimeline([timestamp('你', 100, 300)]));
    const out = scratch();
    player.sample(50, out);
    expect(out.amplitude).toBe(0);
    expect(out.weights!.aa).toBe(0);
    expect(out.weights!.ih).toBe(0);
  });

  it('emits a one-hot weight scaled by amplitude on the active vowel', () => {
    const player = new TimelineLipsyncPlayer(buildWordTimeline([timestamp('你', 100, 500)]));
    const out = scratch();
    player.sample(300, out);
    expect(out.weights!.ih).toBeCloseTo(out.amplitude, 5);
    expect(out.weights!.aa).toBe(0);
    expect(out.weights!.ou).toBe(0);
  });
});
