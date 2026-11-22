import { describe, expect, it } from 'vitest';
import {
  createSynthesizedVrmWeights,
  createZeroExpressionStateMap,
  resolveVrmExpressionBindings,
  synthesizeVrmWeightsInPlace,
} from '../expression-mapper.js';

describe('resolveVrmExpressionBindings', () => {
  it('matches VRM 1.0 standard presets and visemes', () => {
    const bindings = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'surprised',
      'neutral',
      'blink',
      'blinkLeft',
      'blinkRight',
      'aa',
      'ih',
      'ou',
      'ee',
      'oh',
    ]);

    expect(bindings.channels.happy).toBe('happy');
    expect(bindings.channels.relaxed).toBe('relaxed');
    expect(bindings.visemes.aa).toBe('aa');
    expect(bindings.hasNativeBlush).toBe(false);
    expect(bindings.hasNativePout).toBe(false);
    expect(bindings.hasNativeSmirk).toBe(false);
  });

  it('matches VRM 0.x legacy expression names', () => {
    const bindings = resolveVrmExpressionBindings([
      'joy',
      'sorrow',
      'fun',
      'angry',
      'blink',
      'blink_l',
      'blink_r',
      'a',
      'i',
      'u',
      'e',
      'o',
    ]);

    expect(bindings.channels.happy).toBe('joy');
    expect(bindings.channels.sad).toBe('sorrow');
    expect(bindings.channels.relaxed).toBe('fun');
    expect(bindings.channels.blinkLeft).toBe('blink_l');
    expect(bindings.channels.blinkRight).toBe('blink_r');
    expect(bindings.visemes.aa).toBe('a');
    expect(bindings.visemes.ou).toBe('u');
  });

  it('matches common non-standard blush aliases including Japanese names before falling back', () => {
    expect(resolveVrmExpressionBindings(['happy', 'Tere']).channels.blush).toBe('Tere');
    expect(resolveVrmExpressionBindings(['happy', '赤面']).channels.blush).toBe('赤面');
    expect(resolveVrmExpressionBindings(['happy', '照れ顔']).channels.blush).toBe('照れ顔');
    expect(resolveVrmExpressionBindings(['happy', 'Face_Cheek']).channels.blush).toBe('Face_Cheek');
    expect(resolveVrmExpressionBindings(['happy', 'shy']).hasNativeBlush).toBe(true);
  });
});

describe('synthesizeVrmWeightsInPlace', () => {
  it('synthesizes fallback expressions when pout, blush, and smirk are absent on a VRM', () => {
    const bindings = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'blinkLeft',
      'ou',
    ]);
    const logical = createZeroExpressionStateMap();
    logical.pout = 0.8;
    logical.blush = 0.7;
    logical.smirk = 0.5;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logical,
      { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      0,
      bindings,
      out,
    );

    expect(out.channels.sad).toBeGreaterThan(0.2);
    expect(out.channels.angry).toBeGreaterThan(0.15);
    expect(out.visemes.ou).toBeGreaterThan(0.15);
    expect(out.channels.happy).toBeGreaterThan(0.2);
    expect(out.channels.blinkLeft).toBeGreaterThan(0.05);
    expect(out.shyPostureFallbackBoost).toBeCloseTo(0.7, 5);
  });

  it('preserves native blush/pout/smirk directly when present and avoids pucker clash while talking', () => {
    const bindings = resolveVrmExpressionBindings([
      'happy',
      'angry',
      'sad',
      'relaxed',
      'ou',
      '赤面',
      'pout',
      'smirk',
    ]);
    expect(bindings.hasNativeBlush).toBe(true);
    expect(bindings.hasNativePout).toBe(true);
    expect(bindings.hasNativeSmirk).toBe(true);

    const logical = createZeroExpressionStateMap();
    logical.blush = 0.65;
    logical.pout = 0.75;
    logical.smirk = 0.4;

    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logical,
      { aa: 0.8, ih: 0, ou: 0, ee: 0, oh: 0 },
      0.8,
      bindings,
      out,
    );

    expect(out.channels.blush).toBeCloseTo(0.65, 5);
    expect(out.channels.pout).toBeCloseTo(0.75, 5);
    expect(out.channels.smirk).toBeCloseTo(0.4, 5);
    expect(out.shyPostureFallbackBoost).toBe(0);
    expect(out.visemes.ou).toBe(0);
  });
});
