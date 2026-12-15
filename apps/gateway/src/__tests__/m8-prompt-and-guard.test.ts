import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DirectiveStreamParser,
  extractDualTrackSegment,
} from '../voice/directive-stream-parser.js';
import { DEFAULT_VOICE_STYLE_CONSTRAINTS } from '../voice/fast-voice-llm.js';
import { VoiceActionGuard } from '../voice/voice-action-guard.js';

const CAPABILITIES_PATH = path.resolve(
  process.cwd(),
  'apps/client/public/models/neeko_capabilities.json',
);

describe('M8.2 slimmed prompt, clean capability example & 7 new expressions guard', () => {
  it('keeps DEFAULT_VOICE_STYLE_CONSTRAINTS <= 480 chars without contradictory rules', () => {
    const codePoints = Array.from(DEFAULT_VOICE_STYLE_CONSTRAINTS).length;
    expect(DEFAULT_VOICE_STYLE_CONSTRAINTS.length).toBeLessThanOrEqual(480);
    expect(codePoints).toBeLessThanOrEqual(480);
    expect(DEFAULT_VOICE_STYLE_CONSTRAINTS).toContain('CatSmile');
    expect(DEFAULT_VOICE_STYLE_CONSTRAINTS).toContain('EyeDilate');
    expect(DEFAULT_VOICE_STYLE_CONSTRAINTS).toContain('auto');
    expect(DEFAULT_VOICE_STYLE_CONSTRAINTS).not.toContain('upper 只用');
  });

  it('buildCapabilitiesPromptBlock emits a valid example with zero guard flags', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    const block = guard.buildCapabilitiesPromptBlock(bodyState);

    expect(block).toContain('fit[auto|fit_audio|hold|oneshot]');
    expect(block).not.toContain('upper="nod"');
    expect(block).not.toContain('fit="fit_audio" motion="wave"');

    const exampleStart = block.indexOf('例：<seg');
    expect(exampleStart).toBeGreaterThan(-1);
    const exampleSnippet = block.slice(exampleStart + 2);

    const directives: Array<Record<string, string>> = [];
    const parser = new DirectiveStreamParser(
      {
        onDirective: (attrs) => directives.push(attrs),
      },
      { allowMultiSegment: true },
    );
    parser.push(exampleSnippet);
    parser.finish();

    expect(directives).toHaveLength(2);
    for (const rawAttrs of directives) {
      const split = extractDualTrackSegment(rawAttrs);
      const report = guard.guardWithReport(split.avatarRawAttrs, bodyState);
      expect(report.guardFlags).toEqual([]);
    }
  });

  it('accepts all 7 v2.4.0 expressions and fit="auto" with zero guard flags', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };

    const cases: Array<Record<string, string>> = [
      { mood: 'CatSmile', eye: 'EyeDilate', fit: 'auto' },
      { mood: 'WinkTongue', fit: 'auto' },
      { mood: 'TongueOut', eye: 'EyeCross', fit: 'auto' },
      { mood: 'relaxed', eye: 'EyeSquint', fit: 'auto' },
      { mood: 'surprised', eye: 'EyeShrink', fit: 'auto' },
    ];

    for (const raw of cases) {
      const split = extractDualTrackSegment(raw);
      expect(split.avatarRawAttrs.fitPolicy).toBe('auto');
      const report = guard.guardWithReport(split.avatarRawAttrs, bodyState);
      expect(report.guardFlags).toEqual([]);
      expect(report.directive.fitPolicy).toBe('auto');
    }
  });
});
