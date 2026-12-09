import path from 'node:path';
import { StructuredVoiceDirectivePayloadSchema, type VoiceBodyState } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { DirectiveStreamParser, parseActAttributes } from '../voice/directive-stream-parser.js';
import { VoiceActionGuard } from '../voice/voice-action-guard.js';

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../../client/public/models/neeko_capabilities.json',
);

describe('Phase 2 Structured Multi-Channel Tag DSL — DirectiveStreamParser & VoiceActionGuard', () => {
  it('parses structured multi-channel <act .../> tags across arbitrary chunk boundaries up to 240 chars', () => {
    const seen: Array<Record<string, string>> = [];
    const texts: string[] = [];
    const parser = new DirectiveStreamParser({
      onDirective: (d) => seen.push(d),
      onText: (t) => texts.push(t),
    });

    const tag =
      '<act mood="smirk" upper="thinking_chin" leftArm="typing_desk" rightArm="adjust_glasses" lower="sit_idle" ear="smug" beat="subtle" outfit="work"/>哼，这个 bug 我早就看穿了！';
    expect(tag.indexOf('/>') + 2).toBeLessThan(240);

    for (let i = 0; i < tag.length; i += 3) {
      parser.push(tag.slice(i, i + 3));
    }
    parser.finish();

    expect(seen).toEqual([
      {
        mood: 'smirk',
        upper: 'thinking_chin',
        leftArm: 'typing_desk',
        rightArm: 'adjust_glasses',
        lower: 'sit_idle',
        ear: 'smug',
        beat: 'subtle',
        outfit: 'work',
      },
    ]);
    expect(texts.join('')).toBe('哼，这个 bug 我早就看穿了！');

    // Canonicalizes snake_case aliases
    const aliasAttrs = parseActAttributes('<act left_arm="typing_desk" right_arm="wave"/>');
    expect(aliasAttrs).toEqual({ leftArm: 'typing_desk', rightArm: 'wave' });

    // Oversized (>240) unclosed broken tag is safely discarded
    const brokenDirs: Array<Record<string, string>> = [];
    const brokenParser = new DirectiveStreamParser({ onDirective: (d) => brokenDirs.push(d) });
    brokenParser.push(`<act mood="happy" junk="${'x'.repeat(250)} trailing`);
    brokenParser.push('安全文字');
    brokenParser.finish();
    expect(brokenDirs).toHaveLength(0);
    expect(brokenParser.getBodyText()).toBe('安全文字');
  });

  it('validates structured attrs with strict whitelists, posture/outfit mutexes, and prompt enums', () => {
    const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
    const sitWork: VoiceBodyState = { posture: 'sit', outfit: 'work', lastInteractionSec: 2 };
    const standWork: VoiceBodyState = { posture: 'stand', outfit: 'work', lastInteractionSec: 2 };
    const sitOffDuty: VoiceBodyState = { posture: 'sit', outfit: 'off_duty', lastInteractionSec: 2 };

    // 1. Valid seated multi-channel combo: typing leftArm + adjust_glasses rightArm + sit_idle lower
    const validSit = guard.guardWithReport(
      {
        mood: 'smirk',
        leftArm: 'typing_desk',
        rightArm: 'adjust_glasses',
        lower: 'sit_idle',
        ear: 'smug',
        beat: 'subtle',
      },
      sitWork,
    );
    expect(validSit.directive.leftArm).toBe('typing_desk');
    expect(validSit.directive.rightArm).toBe('adjust_glasses');
    expect(validSit.directive.lower).toBe('sit_idle');
    expect(validSit.directive.ear).toBe('smug');
    expect(validSit.directive.beat).toBe('subtle');
    expect(StructuredVoiceDirectivePayloadSchema.safeParse(validSit.directive).success).toBe(true);

    // 2. Seated posture mutex blocks standing walk/cheer_jump/trip_recover across channel attrs
    const badSit = guard.guardWithReport(
      {
        lower: 'walk',
        upper: 'cheer_jump',
        rightArm: 'trip_recover',
        ear: 'unknown_ear',
        beat: 'turbo_invalid',
      },
      sitWork,
    );
    expect(badSit.directive.lower).toBeUndefined();
    expect(badSit.directive.upper).toBeUndefined();
    expect(badSit.directive.rightArm).toBeUndefined();
    expect(badSit.directive.ear).toBeUndefined();
    expect(badSit.directive.beat).toBeUndefined();
    expect(badSit.guardFlags).toContain('sit_posture_mutex');
    expect(badSit.guardFlags).toContain('unknown_ear_dropped');
    expect(badSit.guardFlags).toContain('unknown_beat_dropped');

    // 3. Standing posture degrades sit_only channels cleanly
    const badStand = guard.guardWithReport(
      {
        lower: 'typing_desk',
        leftArm: 'typing_desk',
        ear: 'happy',
        beat: 'high',
      },
      standWork,
    );
    expect(badStand.directive.lower).toBe('idle');
    expect(badStand.directive.leftArm).toBeUndefined();
    expect(badStand.directive.ear).toBe('happy_flick');
    expect(badStand.directive.beat).toBe('emphatic');
    expect(badStand.guardFlags).toContain('stand_posture_mutex');

    // 4. Off-duty outfit mutex blocks work-only trip_recover & adjust_glasses (no glasses worn off-duty) while preserving shy_fidget
    const badOffDuty = guard.guardWithReport(
      {
        upper: 'trip_recover',
        rightArm: 'adjust_glasses',
        leftArm: 'shy_fidget',
      },
      sitOffDuty,
    );
    expect(badOffDuty.directive.upper).toBeUndefined();
    expect(badOffDuty.directive.rightArm).toBeUndefined();
    expect(badOffDuty.directive.leftArm).toBe('shy_fidget');
    expect(badOffDuty.guardFlags).toContain('off_duty_outfit_mutex');

    // 5. Capabilities prompt exposes structured multi-channel enums
    const prompt = guard.buildCapabilitiesPromptBlock(sitWork);
    expect(prompt).toContain('upper[');
    expect(prompt).toContain('leftArm[');
    expect(prompt).toContain('rightArm[');
    expect(prompt).toContain('lower[');
    expect(prompt).toContain('ear[');
    expect(prompt).toContain('beat[off|subtle|auto|emphatic]');
  });
});
