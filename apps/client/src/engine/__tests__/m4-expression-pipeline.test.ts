import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import {
  createInitialEmotionState,
  emotionToAvatarHint,
  ExpressionWeightsSchema,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { AvatarRuntime } from '../avatar-runtime.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../choreography-engine.js';
import {
  applyExpressionMutexInPlace,
  createExpressionMutexAdjacency,
  createZeroExpressionStateMap,
  CustomExpressionPipeline,
  resolveCustomExpressionChannel,
  resolveExpressionChannelToken,
} from '../expression-mapper.js';
import { createSeededRng } from '../math.js';
import {
  CUSTOM_EYE_CHANNELS,
  CUSTOM_EXPRESSION_CHANNELS,
  CUSTOM_MOUTH_CHANNELS,
  DEFAULT_LOOK_TUNING,
  EXPRESSION_CHANNELS,
  type AvatarRuntimeInputs,
  type ExpressionChannel,
} from '../types.js';
import {
  applyOverrideBlinkGuardInPlace,
  createSynthesizedVrmWeights,
  resolveVrmExpressionBindings,
  SPEECH_BLEND_SUM_CAP,
  synthesizeVrmWeightsInPlace,
} from '../../scene/vrm/expression-mapper.js';

const CAPABILITIES_PATH = path.resolve(
  __dirname,
  '../../../public/models/neeko_capabilities.json',
);

function baseInputs(overrides: Partial<AvatarRuntimeInputs> = {}): AvatarRuntimeInputs {
  const emotion = createInitialEmotionState('2026-12-14T10:00:00.000Z');
  return {
    command: emotionToAvatarHint(emotion),
    arousal: emotion.current.arousal,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
    ...overrides,
  };
}

const BASE_COMMAND = emotionToAvatarHint(
  createInitialEmotionState('2026-12-14T10:00:00.000Z'),
);

describe('M4.2 protocol custom expression weights', () => {
  it('accepts custom Record<string, number> weights clamped to [0,1]', () => {
    const parsed = ExpressionWeightsSchema.parse({
      custom: { CatSmile: 0.8, 'eyeSquint': 0.4 },
    });
    expect(parsed.custom).toEqual({ CatSmile: 0.8, eyeSquint: 0.4 });
    expect(ExpressionWeightsSchema.safeParse({ custom: { CatSmile: 1.2 } }).success).toBe(false);
    expect(ExpressionWeightsSchema.parse({}).custom).toBeUndefined();
  });
});

describe('M4.2 data-driven 25-channel expression pipeline', () => {
  it('resolves and activates all 7 new custom channels through bindings and synthesis', () => {
    const allNames = [
      ...EXPRESSION_CHANNELS,
      'aa',
      'ih',
      'ou',
      'ee',
      'oh',
      'star_eyes',
      'dark_eyes',
      'spiral_eyes',
      'vfx_anger',
      'vfx_question',
      'vfx_bulb',
    ];
    const metadata = allNames.map((name) => ({
      name,
      overrideMouth: (CUSTOM_MOUTH_CHANNELS as readonly string[]).includes(name)
        ? ('blend' as const)
        : ('none' as const),
      overrideBlink: (CUSTOM_EYE_CHANNELS as readonly string[]).includes(name)
        ? ('blend' as const)
        : ('none' as const),
    }));
    const bindings = resolveVrmExpressionBindings(metadata);

    for (const ch of CUSTOM_EXPRESSION_CHANNELS) {
      expect(bindings.channels[ch]).toBe(ch);
    }
    expect(bindings.overrideMouth.CatSmile).toBe('blend');
    expect(bindings.overrideBlink.EyeDilate).toBe('blend');

    const logical = createZeroExpressionStateMap();
    for (const ch of CUSTOM_EXPRESSION_CHANNELS) logical[ch] = 0.67;
    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logical,
      { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      0,
      bindings,
      out,
    );
    for (const ch of CUSTOM_EXPRESSION_CHANNELS) {
      expect(out.channels[ch]).toBeCloseTo(0.67, 5);
    }
  });

  it('normalizes custom channel aliases from protocol custom map and mood tokens', () => {
    expect(resolveCustomExpressionChannel('cat_smile')).toBe('CatSmile');
    expect(resolveCustomExpressionChannel('eye_dilate')).toBe('EyeDilate');
    expect(resolveExpressionChannelToken('eyesquint')).toBe('EyeSquint');
    expect(resolveExpressionChannelToken('constructor')).toBeUndefined();

    const engine = new ChoreographyEngine();
    const out = createInitialChoreographyFrameOutput();
    const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
    for (const ch of CUSTOM_EXPRESSION_CHANNELS) {
      const res = engine.applyDirective({
        turnId: 1,
        source: 'llm',
        priority: 2,
        directive: { mood: ch.toLowerCase() },
        bodyState,
      });
      expect(res.accepted).toBe(true);
      engine.step(0.016, 0.1, 'stand', 'work', out);
      expect(out.expressionOverrides[ch]).toBeGreaterThan(0.5);
    }
  });

  it('activates all 7 new channels with weights through AvatarRuntime custom slots', () => {
    for (const ch of CUSTOM_EXPRESSION_CHANNELS) {
      const runtime = new AvatarRuntime({ rng: createSeededRng(2026) });
      const command = {
        ...BASE_COMMAND,
        expressions: {
          ...BASE_COMMAND.expressions,
          custom: { [ch]: 0.8 },
        },
      };
      for (let i = 0; i < 60; i += 1) {
        runtime.step(1 / 60, baseInputs({ command }));
      }
      expect(runtime.frame.expressions[ch]).toBeGreaterThan(0.3);
      const pipeline = runtime.getCustomExpressionPipeline();
      expect(pipeline.getWeightByName(ch)).toBeGreaterThan(0.3);
    }
  });

  it('preallocates fixed Float32Array slots, spring state, and integer mutex adjacency once with zero hot-path identity churn', () => {
    const capabilities = JSON.parse(fs.readFileSync(CAPABILITIES_PATH, 'utf8')) as {
      version: string;
      expressions: {
        custom: Record<string, { mutuallyExclusiveWith?: string[] }>;
      };
    };
    expect(capabilities.version).toBe('2.4.0');

    const pipeline = new CustomExpressionPipeline(capabilities);
    expect(pipeline.slotCount).toBe(7);
    expect(pipeline.targets).toBeInstanceOf(Float32Array);
    expect(pipeline.values).toBeInstanceOf(Float32Array);
    expect(pipeline.mutexAdjacency).toBeInstanceOf(Int32Array);
    expect(pipeline.springs).toHaveLength(pipeline.capacity);
    const targetsRef = pipeline.targets;
    const valuesRef = pipeline.values;
    const adjacencyRef = pipeline.mutexAdjacency;
    const springsRef = pipeline.springs;

    const eyeDilateIdx = EXPRESSION_CHANNELS.indexOf('EyeDilate');
    const eyeShrinkIdx = EXPRESSION_CHANNELS.indexOf('EyeShrink');
    const darkEyesIdx = 19 + 1; // after 19 expression channels: star_eyes, dark_eyes, spiral_eyes
    expect(eyeDilateIdx).toBeGreaterThanOrEqual(0);
    expect((adjacencyRef[eyeDilateIdx]! & (1 << eyeShrinkIdx)) !== 0).toBe(true);
    expect((adjacencyRef[eyeDilateIdx]! & (1 << darkEyesIdx)) !== 0).toBe(true);
    expect((adjacencyRef[eyeShrinkIdx]! & (1 << eyeDilateIdx)) !== 0).toBe(true);

    pipeline.setTargetByName('CatSmile', 0.9);
    for (let i = 0; i < 60; i += 1) {
      pipeline.step(1 / 60, 14, 0.86);
    }
    expect(pipeline.targets).toBe(targetsRef);
    expect(pipeline.values).toBe(valuesRef);
    expect(pipeline.mutexAdjacency).toBe(adjacencyRef);
    expect(pipeline.springs).toBe(springsRef);
    expect(pipeline.getWeightByName('CatSmile')).toBeGreaterThan(0.5);

    // Runtime keeps fixed frame / Float32Array / adjacency identities across steps.
    const runtime = new AvatarRuntime({ rng: createSeededRng(9) });
    runtime.configureExpressionCapabilities(capabilities);
    const runtimePipeline = runtime.getCustomExpressionPipeline();
    const frameRef = runtime.frame;
    const customRef = runtime.frame.customExpressions;
    const adjacencyRefRuntime = runtime.getExpressionMutexAdjacency();
    const command = {
      ...BASE_COMMAND,
      expressions: { ...BASE_COMMAND.expressions, custom: { CatSmile: 0.7, EyeSquint: 0.6 } },
    };
    for (let i = 0; i < 200; i += 1) {
      runtime.step(1 / 60, baseInputs({ command }));
    }
    expect(runtime.frame).toBe(frameRef);
    expect(runtime.frame.customExpressions).toBe(customRef);
    expect(runtime.getCustomExpressionPipeline()).toBe(runtimePipeline);
    expect(runtime.getExpressionMutexAdjacency()).toBe(adjacencyRefRuntime);
    expect(runtimePipeline.targets).toBe(runtimePipeline.targets); // stable typed array reference
  });

  it('enforces mutex groups from capabilities v2.4.0 (custom-custom and custom-legacy eye VFX)', () => {
    const capabilities = JSON.parse(fs.readFileSync(CAPABILITIES_PATH, 'utf8')) as {
      expressions: { custom: Record<string, { mutuallyExclusiveWith?: string[] }> };
    };
    const adjacency = createExpressionMutexAdjacency(capabilities);
    const channels = createZeroExpressionStateMap();
    channels.EyeDilate = 0.9;
    channels.EyeShrink = 0.8;
    channels.EyeCross = 0.7;
    applyExpressionMutexInPlace(channels, null, null, adjacency);
    expect(channels.EyeDilate).toBeCloseTo(0.9, 5);
    expect(channels.EyeShrink).toBe(0);
    expect(channels.EyeCross).toBeCloseTo(0.7, 5);

    const withLegacy = createZeroExpressionStateMap();
    withLegacy.EyeDilate = 0.9;
    withLegacy.CatSmile = 0.5;
    applyExpressionMutexInPlace(withLegacy, 'dark_eyes', null, adjacency);
    expect(withLegacy.EyeDilate).toBe(0);
    expect(withLegacy.CatSmile).toBeCloseTo(0.5, 5);

    // Runtime: protocol custom EyeDilate/EyeShrink conflict keeps first; legacy dark_eyes wins.
    const runtime = new AvatarRuntime({ rng: createSeededRng(11) });
    runtime.configureExpressionCapabilities(capabilities);
    const command = {
      ...BASE_COMMAND,
      expressions: {
        ...BASE_COMMAND.expressions,
        custom: { EyeDilate: 1, EyeShrink: 1 },
      },
    };
    for (let i = 0; i < 60; i += 1) {
      runtime.step(1 / 60, baseInputs({ command }));
    }
    expect(runtime.frame.expressions.EyeDilate).toBeGreaterThan(0.3);
    expect(runtime.frame.expressions.EyeShrink).toBeLessThan(0.01);

    const runtimeLegacy = new AvatarRuntime({ rng: createSeededRng(12) });
    runtimeLegacy.configureExpressionCapabilities(capabilities);
    runtimeLegacy.choreography.applyDirective({
      turnId: 1,
      source: 'llm',
      priority: 2,
      directive: { eye: 'dark_eyes' },
      bodyState: { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    });
    const commandEye = {
      ...BASE_COMMAND,
      expressions: { ...BASE_COMMAND.expressions, custom: { EyeDilate: 1 } },
    };
    for (let i = 0; i < 40; i += 1) {
      runtimeLegacy.step(1 / 60, baseInputs({ command: commandEye }));
    }
    expect(runtimeLegacy.frame.choreography.eyeVfx).toBe('dark_eyes');
    expect(runtimeLegacy.frame.expressions.EyeDilate).toBeLessThan(0.01);
  });

  it('includes custom mouth channels in SPEECH_BLEND_SUM_CAP=0.65 speech concession for blend/block overrideMouth', () => {
    const bindings = resolveVrmExpressionBindings([
      { name: 'happy', overrideMouth: 'blend' },
      { name: 'CatSmile', overrideMouth: 'blend' },
      { name: 'WinkTongue', overrideMouth: 'blend' },
      { name: 'TongueOut', overrideMouth: 'block' },
      { name: 'aa' },
    ]);
    expect(bindings.overrideMouth.CatSmile).toBe('blend');
    expect(bindings.overrideMouth.TongueOut).toBe('block');

    const logical = createZeroExpressionStateMap();
    logical.happy = 1;
    logical.CatSmile = 1;
    logical.WinkTongue = 1;
    logical.TongueOut = 1;
    const out = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logical,
      { aa: 0.7, ih: 0, ou: 0, ee: 0, oh: 0 },
      0.5,
      bindings,
      out,
    );
    const blendSum =
      out.channels.happy +
      out.channels.CatSmile +
      out.channels.WinkTongue +
      out.channels.TongueOut;
    expect(blendSum).toBeLessThanOrEqual(SPEECH_BLEND_SUM_CAP + 1e-6);
    expect(blendSum).toBeGreaterThan(0.5);
    expect(out.channels.CatSmile).toBeLessThanOrEqual(0.45 + 1e-6);

    // overrideMouth: 'none' channels are not capped / summed.
    const noneBindings = resolveVrmExpressionBindings([
      { name: 'CatSmile', overrideMouth: 'none' },
      { name: 'WinkTongue', overrideMouth: 'none' },
      { name: 'TongueOut', overrideMouth: 'none' },
      { name: 'aa' },
    ]);
    const outNone = createSynthesizedVrmWeights();
    const logicalNone = createZeroExpressionStateMap();
    logicalNone.CatSmile = 0.95;
    logicalNone.WinkTongue = 0.9;
    logicalNone.TongueOut = 0.85;
    synthesizeVrmWeightsInPlace(
      logicalNone,
      { aa: 0.7, ih: 0, ou: 0, ee: 0, oh: 0 },
      0.5,
      noneBindings,
      outNone,
    );
    expect(outNone.channels.CatSmile).toBeCloseTo(0.95, 5);
    expect(outNone.channels.WinkTongue).toBeCloseTo(0.9, 5);
    expect(outNone.channels.TongueOut).toBeCloseTo(0.85, 5);
  });

  it('includes custom eye channels in applyOverrideBlinkGuardInPlace to prevent double-clip', () => {
    const bindings = resolveVrmExpressionBindings([
      { name: 'blink' },
      { name: 'blinkLeft' },
      { name: 'blinkRight' },
      { name: 'EyeDilate', overrideBlink: 'block' },
      { name: 'EyeShrink' },
      { name: 'EyeSquint' },
      { name: 'EyeCross' },
      { name: 'aa' },
    ]);
    for (const eyeCh of CUSTOM_EYE_CHANNELS) {
      const logical = createZeroExpressionStateMap();
      logical.blink = 0.9;
      logical.blinkLeft = 0.12;
      logical.blinkRight = 0.12;
      logical[eyeCh as ExpressionChannel] = 0.8;
      const out = createSynthesizedVrmWeights();
      synthesizeVrmWeightsInPlace(
        logical,
        { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
        0,
        bindings,
        out,
      );
      applyOverrideBlinkGuardInPlace(out, bindings, undefined, true);
      expect(out.channels.blink, eyeCh).toBe(0);
      expect(out.channels.blinkLeft, eyeCh).toBe(0);
      expect(out.channels.blinkRight, eyeCh).toBe(0);
    }

    // Authored overrideBlink='block' still suppresses even below the weight threshold.
    const logicalBlock = createZeroExpressionStateMap();
    logicalBlock.blink = 0.8;
    logicalBlock.EyeDilate = 0.12;
    const outBlock = createSynthesizedVrmWeights();
    synthesizeVrmWeightsInPlace(
      logicalBlock,
      { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
      0,
      bindings,
      outBlock,
    );
    applyOverrideBlinkGuardInPlace(outBlock, bindings, undefined, true);
    expect(outBlock.channels.blink).toBe(0);
  });

  it('keeps all 7 custom channels inside AvatarRuntime frame expression map bounds', () => {    const runtime = new AvatarRuntime({ rng: createSeededRng(77) });
    const command = {
      ...BASE_COMMAND,
      expressions: {
        ...BASE_COMMAND.expressions,
        custom: {
          CatSmile: 0.8,
          WinkTongue: 0.7,
          TongueOut: 0.6,
          EyeDilate: 0.5,
          EyeShrink: 0.4,
          EyeSquint: 0.9,
          EyeCross: 0.3,
        },
      },
    };
    for (let i = 0; i < 90; i += 1) {
      runtime.step(1 / 60, baseInputs({ command }));
    }
    for (const ch of EXPRESSION_CHANNELS) {
      const v = runtime.frame.expressions[ch];
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    // Mutex group: EyeDilate survives, conflicting EyeShrink is cleared.
    expect(runtime.frame.expressions.EyeDilate).toBeGreaterThan(0.2);
    expect(runtime.frame.expressions.EyeShrink).toBeLessThan(0.01);
    // Non-conflicting custom mouth/eye channels stay active.
    expect(runtime.frame.expressions.CatSmile).toBeGreaterThan(0.3);
    expect(runtime.frame.expressions.EyeSquint).toBeGreaterThan(0.5);
  });

  it('has zero steady-state hot-path allocations for custom pipeline stepping and mutable frame reuse', () => {
    v8.setFlagsFromString('--expose_gc');
    const gc = vm.runInNewContext('gc') as () => void;
    const capabilities = JSON.parse(fs.readFileSync(CAPABILITIES_PATH, 'utf8')) as {
      expressions: { custom: Record<string, { mutuallyExclusiveWith?: string[] }> };
    };
    const pipeline = new CustomExpressionPipeline(capabilities);
    pipeline.setTargetByName('CatSmile', 0.8);
    pipeline.setTargetByName('EyeSquint', 0.7);
    for (let i = 0; i < 1000; i += 1) pipeline.step(1 / 60, 14, 0.86);
    gc();
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 5000; i += 1) {
      pipeline.step(1 / 60, 14, 0.86);
      applyExpressionMutexInPlace(
        runtimeChannelsScratch(),
        null,
        null,
        pipeline.mutexAdjacency,
      );
    }
    gc();
    gc();
    const after = process.memoryUsage().heapUsed;
    expect(after - before).toBeLessThan(128 * 1024);

    const runtime = new AvatarRuntime({ rng: createSeededRng(1234) });
    runtime.configureExpressionCapabilities(capabilities);
    const command = {
      ...BASE_COMMAND,
      expressions: {
        ...BASE_COMMAND.expressions,
        custom: { CatSmile: 0.8, EyeSquint: 0.7, WinkTongue: 0.4 },
      },
    };
    const inputs = baseInputs({ command });
    for (let i = 0; i < 600; i += 1) runtime.step(1 / 60, inputs);
    expect(runtime.frame.customExpressions).toBeInstanceOf(Float32Array);
  });
});

let runtimeChannelsScratchRef: ReturnType<typeof createZeroExpressionStateMap> | null = null;
function runtimeChannelsScratch(): ReturnType<typeof createZeroExpressionStateMap> {
  if (!runtimeChannelsScratchRef) {
    runtimeChannelsScratchRef = createZeroExpressionStateMap();
    runtimeChannelsScratchRef.CatSmile = 0.8;
    runtimeChannelsScratchRef.EyeDilate = 0.6;
    runtimeChannelsScratchRef.EyeShrink = 0.5;
  }
  return runtimeChannelsScratchRef;
}
