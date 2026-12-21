import { describe, expect, it } from 'vitest';
import { VoiceServerMessageSchema } from '../voice.js';

describe('voice.assistant.word_timeline protocol', () => {
  it('parses a word timeline with optional segmentId', () => {
    const message = {
      type: 'voice.assistant.word_timeline',
      turnId: 7,
      segmentId: 2,
      words: [
        { word: '你', beginMs: 120, endMs: 240, charBegin: 0, charEnd: 1 },
        { word: '好', beginMs: 240, endMs: 360, charBegin: 1, charEnd: 2 },
      ],
    };
    const parsed = VoiceServerMessageSchema.parse(message);
    expect(parsed.type).toBe('voice.assistant.word_timeline');
    if (parsed.type === 'voice.assistant.word_timeline') {
      expect(parsed.turnId).toBe(7);
      expect(parsed.segmentId).toBe(2);
      expect(parsed.words).toHaveLength(2);
      expect(parsed.words[0]!.word).toBe('你');
    }
  });

  it('accepts the message without segmentId and with an empty word array', () => {
    const parsed = VoiceServerMessageSchema.parse({
      type: 'voice.assistant.word_timeline',
      turnId: 3,
      words: [],
    });
    expect(parsed.type).toBe('voice.assistant.word_timeline');
  });

  it('rejects negative begin/end offsets', () => {
    expect(() =>
      VoiceServerMessageSchema.parse({
        type: 'voice.assistant.word_timeline',
        turnId: 3,
        words: [{ word: '好', beginMs: -1, endMs: 100, charBegin: 0, charEnd: 1 }],
      }),
    ).toThrow();
  });

  it('keeps parsing pre-existing server messages (backward compatibility)', () => {
    const segmentTiming = VoiceServerMessageSchema.parse({
      type: 'voice.assistant.segment_timing',
      turnId: 5,
      segmentId: 1,
      startByte: 120,
      byteLength: 480,
      actualStartMs: 200,
      actualDurationMs: 900,
    });
    expect(segmentTiming.type).toBe('voice.assistant.segment_timing');
  });
});
