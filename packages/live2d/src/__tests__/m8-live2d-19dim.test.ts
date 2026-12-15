import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIVE2D_EXPRESSION_CHANNELS,
  Live2DBodyRealizer,
  NeekoLive2DRuntime,
  NeekoMeshDeformer,
  createDefaultSettings,
  createDefaultSignal,
  createZeroLive2DExpressionWeights,
  mapPerformanceCueToLive2DExpression,
  solveMouthPose,
  type CompiledPartMesh,
  type ExpressionId,
  type GestureId,
  type LipSyncSample,
  type Live2DBodyTarget,
  type Live2DEarPoseMode,
  type Live2DExpressionSetOptions,
  type Live2DExpressionWeights,
  type Live2DEyeVfxMode,
  type MicroLifeFrame,
  type PartManifestEntry,
  type RigManifest,
  type RigParameters,
  type StudioMeshBundle,
} from '../index.js';

function makePart(
  id: string,
  pivot: [number, number],
  bbox: [number, number, number, number],
  parentBone = 'Head',
): PartManifestEntry {
  return {
    id,
    file: `${id}.png`,
    group: 'Head',
    source_plate: 'base',
    bbox,
    width: bbox[2] - bbox[0],
    height: bbox[3] - bbox[1],
    opaque_pixels: 100,
    pivot,
    visible: true,
    clipping: false,
    clip_base: null,
    blend_mode: 'normal',
    opacity: 255,
    parent_bone: parentBone,
    physics_group: null,
    role: 'part',
    z_index: 1,
  };
}

function makeQuadMesh(
  id: string,
  points: ReadonlyArray<readonly [number, number]>,
  chainT: readonly number[],
  lateral: readonly number[],
): CompiledPartMesh {
  const flatPos: number[] = [];
  const flatUv: number[] = [];
  for (const [x, y] of points) {
    flatPos.push(x, y);
    flatUv.push(0.5, 0.5);
  }
  return {
    id,
    vertexCount: points.length,
    triangleCount: Math.max(1, points.length - 2),
    basePos: new Float32Array(flatPos),
    uv: new Float32Array(flatUv),
    chainT: new Float32Array(chainT),
    lateral: new Float32Array(lateral),
    indices: new Uint16Array([0, 1, 2, 0, 2, Math.min(3, points.length - 1)]),
  };
}

function buildMinimalRigFixture(): {
  manifest: RigManifest;
  meshes: Map<string, CompiledPartMesh>;
  bundle: StudioMeshBundle;
} {
  const parts: PartManifestEntry[] = [
    makePart('Head_Face', [876, 824], [620, 320, 1132, 860]),
    makePart('Ear_Cat_R', [700, 360], [620, 220, 740, 380]),
    makePart('Ear_Cat_L', [1052, 360], [1012, 220, 1132, 380]),
    makePart('Eyebrow_R', [754, 540], [700, 520, 810, 560]),
    makePart('Eyebrow_L', [999, 540], [944, 520, 1054, 560]),
    makePart('Eye_Sclera_R', [754, 618], [710, 588, 798, 648]),
    makePart('Eye_Sclera_L', [999, 618], [955, 588, 1043, 648]),
    makePart('Eye_Iris_R', [754, 618], [730, 594, 778, 642]),
    makePart('Eye_Iris_L', [999, 618], [975, 594, 1023, 642]),
    makePart('Expr_Eye_Star_R', [754, 618], [730, 594, 778, 642]),
    makePart('Expr_Eye_Star_L', [999, 618], [975, 594, 1023, 642]),
    makePart('Eye_Highlight_Main_R', [762, 608], [752, 598, 772, 618]),
    makePart('Eye_Highlight_Main_L', [1007, 608], [997, 598, 1017, 618]),
    makePart('Mouth_Closed_Smile', [876, 755], [836, 748, 916, 766]),
    makePart('Mouth_Cavity', [876, 765], [840, 742, 912, 792]),
  ];

  const q = (id: string, pts: ReadonlyArray<readonly [number, number]>, t = [0, 0, 1, 1], lat = [-1, 1, 1, -1]) =>
    [id, makeQuadMesh(id, pts, t, lat)] as const;

  const meshes = new Map<string, CompiledPartMesh>([
    q('Head_Face', [[700, 420], [1052, 420], [1020, 820], [732, 820]]),
    q('Ear_Cat_R', [[700, 360], [660, 290], [635, 225], [725, 310]], [0, 0.5, 1, 0.35], [0, -0.5, -1, 0.5]),
    q('Ear_Cat_L', [[1052, 360], [1092, 290], [1117, 225], [1027, 310]], [0, 0.5, 1, 0.35], [0, 0.5, 1, -0.5]),
    q('Eyebrow_R', [[710, 540], [754, 535], [800, 540], [754, 548]], [0, 0.5, 1, 0.5], [-1, 0, 1, 0]),
    q('Eyebrow_L', [[954, 540], [999, 535], [1044, 540], [999, 548]], [0, 0.5, 1, 0.5], [-1, 0, 1, 0]),
    q('Eye_Sclera_R', [[720, 600], [788, 600], [788, 636], [720, 636]]),
    q('Eye_Sclera_L', [[965, 600], [1033, 600], [1033, 636], [965, 636]]),
    q('Eye_Iris_R', [[738, 602], [770, 602], [770, 634], [738, 634]]),
    q('Eye_Iris_L', [[983, 602], [1015, 602], [1015, 634], [983, 634]]),
    q('Expr_Eye_Star_R', [[740, 604], [768, 604], [768, 632], [740, 632]]),
    q('Expr_Eye_Star_L', [[985, 604], [1013, 604], [1013, 632], [985, 632]]),
    q('Eye_Highlight_Main_R', [[756, 602], [768, 602], [768, 614], [756, 614]]),
    q('Eye_Highlight_Main_L', [[1001, 602], [1013, 602], [1013, 614], [1001, 614]]),
    q('Mouth_Closed_Smile', [[840, 755], [876, 755], [912, 755], [894, 758]], [0, 0.5, 1, 0.75], [-1, 0, 1, 0.5]),
    q('Mouth_Cavity', [[846, 750], [906, 750], [906, 782], [846, 782]]),
  ]);

  const manifest: RigManifest = {
    schema_version: '1.0',
    character: 'neeko-test',
    canvas: { width: 1752, height: 2400, mid_x: 876 },
    face_crop: { x0: 500, y0: 200, x1: 1252, y1: 952, crop_w: 752, crop_h: 752, base_w: 1752, base_h: 2400 },
    groups_bottom_to_top: ['Head'],
    part_count: parts.length,
    parts,
  };

  const bundleMeshes: StudioMeshBundle['meshes'] = {};
  for (const [id, m] of meshes.entries()) {
    bundleMeshes[id] = {
      vertex_count: m.vertexCount,
      triangle_count: m.triangleCount,
      coverage: 1,
      pos: Array.from(m.basePos),
      uv: Array.from(m.uv),
      t: Array.from(m.chainT),
      side: Array.from(m.lateral),
      indices: Array.from(m.indices),
    };
  }

  return {
    manifest,
    meshes,
    bundle: {
      schema_version: '1.0',
      character: 'neeko-test',
      canvas: { width: 1752, height: 2400, mid_x: 876 },
      part_count: parts.length,
      total_vertices: parts.length * 4,
      total_triangles: parts.length * 2,
      min_alpha_coverage: 1,
      meshes: bundleMeshes,
    },
  };
}

function createNeutralRigParams(): RigParameters {
  return {
    angleX: 0, angleY: 0, angleZ: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    eyeBallX: 0, eyeBallY: 0, eyeOpenR: 1, eyeOpenL: 1, eyeSmile: 0, browY: 0,
    mouthOpenY: 0, mouthForm: 0, breath: 0.5, tailWag: 0,
    armLiftR: 0, armLiftL: 0, handWaveR: 0, handWaveL: 0,
    armPoseWaveL: 0, armPosePeaceL: 0, armPoseKissR: 0,
  };
}

const ZERO_MICRO: MicroLifeFrame = {
  breath: 0.5, blinkOpenR: 1, blinkOpenL: 1, saccadeX: 0, saccadeY: 0,
  idleAngleX: 0, idleAngleY: 0, idleAngleZ: 0, idleBodyX: 0, idleBodyY: 0, idleBodyZ: 0,
  earTwitchR: 0, earTwitchL: 0, idleTailWag: 0,
};

function maxVertexDelta(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const diff = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (diff > max) max = diff;
  }
  return max;
}

class RecordingLive2DTarget implements Live2DBodyTarget {
  public readonly expressions: ExpressionId[] = [];
  public readonly weightCalls: Array<{
    weights: Partial<Live2DExpressionWeights> | null;
    options?: Live2DExpressionSetOptions;
  }> = [];
  public readonly eyeVfxCalls: Live2DEyeVfxMode[] = [];
  public readonly earModeCalls: Live2DEarPoseMode[] = [];
  public readonly gestures: GestureId[] = [];
  public readonly lipSamples: LipSyncSample[] = [];
  public lipStopCount = 0;

  public setExpression(expr: ExpressionId): void { this.expressions.push(expr); }
  public setExpressionWeights(weights: Partial<Live2DExpressionWeights> | null, options?: Live2DExpressionSetOptions): void {
    this.weightCalls.push({ weights, options });
  }
  public setEyeVfx(vfx: Live2DEyeVfxMode): void { this.eyeVfxCalls.push(vfx); }
  public setEarMode(earMode: Live2DEarPoseMode): void { this.earModeCalls.push(earMode); }
  public triggerGesture(gesture: GestureId): void { this.gestures.push(gesture); }
  public setParamOverride<K extends keyof RigParameters>(_key: K, _value: RigParameters[K] | undefined): void {}
  public pushLipSync(sample: LipSyncSample): void { this.lipSamples.push(sample); }
  public readonly lipSync = { stop: () => { this.lipStopCount += 1; } };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('M8.5 @neeko/live2d 19-dim channels, eye VFX exclusivity, cat-ear 5 modes & deformer', () => {
  it('maps all 19 continuous expression channels and clamps weights to [0, 1]', () => {
    expect(LIVE2D_EXPRESSION_CHANNELS).toHaveLength(19);
    for (const ch of ['CatSmile', 'WinkTongue', 'TongueOut', 'pout', 'smirk', 'EyeDilate', 'EyeShrink', 'EyeSquint', 'EyeCross'] as const) {
      expect(LIVE2D_EXPRESSION_CHANNELS).toContain(ch);
    }

    const catSmile = mapPerformanceCueToLive2DExpression({ mood: 'CatSmile' });
    expect(catSmile.weights.CatSmile).toBeGreaterThanOrEqual(0.9);
    expect(catSmile.fallbackPreset).toBe('happy');

    const winkTongue = mapPerformanceCueToLive2DExpression({ mood: 'wink_tongue' });
    expect(winkTongue.weights.WinkTongue).toBeGreaterThanOrEqual(0.9);
    expect(winkTongue.weights.blinkLeft).toBeGreaterThanOrEqual(0.9);
    expect(winkTongue.weights.TongueOut).toBeGreaterThanOrEqual(0.8);

    expect(mapPerformanceCueToLive2DExpression({ mood: 'TongueOut' }).weights.TongueOut).toBeGreaterThanOrEqual(0.9);
    expect(mapPerformanceCueToLive2DExpression({ mood: 'pout' }).weights.pout).toBeGreaterThanOrEqual(0.9);
    expect(mapPerformanceCueToLive2DExpression({ mood: 'smirk' }).weights.smirk).toBeGreaterThanOrEqual(0.9);
    expect(mapPerformanceCueToLive2DExpression({ eye: 'EyeDilate' }).weights.EyeDilate).toBeGreaterThan(0.8);
    expect(mapPerformanceCueToLive2DExpression({ eye: 'eye_shrink' }).weights.EyeShrink).toBeGreaterThan(0.8);
    expect(mapPerformanceCueToLive2DExpression({ eye: 'EyeSquint' }).weights.EyeSquint).toBeGreaterThan(0.8);
    expect(mapPerformanceCueToLive2DExpression({ eye: 'eye_cross' }).weights.EyeCross).toBeGreaterThan(0.8);

    const { manifest, bundle } = buildMinimalRigFixture();
    const runtime = new NeekoLive2DRuntime(manifest, bundle, { autoIdle: false, autoBlink: false });
    const signal = createDefaultSignal();
    signal.expressionTargets = {
      happy: 2.5, angry: -1.4, sad: Number.NaN, pout: 3.0, smirk: -0.5,
      CatSmile: 99, WinkTongue: -10, TongueOut: 1.5,
      EyeDilate: 5, EyeShrink: -2, EyeSquint: 1.2, EyeCross: Number.POSITIVE_INFINITY,
    };

    let snap = runtime.step(0.1, signal);
    for (let i = 0; i < 20; i++) snap = runtime.step(0.1, signal);
    for (const ch of LIVE2D_EXPRESSION_CHANNELS) {
      const v = snap.expressionChannels[ch];
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(snap.expressionChannels.CatSmile).toBeCloseTo(1, 2);
    expect(snap.expressionChannels.angry).toBe(0);
    expect(snap.expressionChannels.sad).toBe(0);
    expect(snap.expressionChannels.EyeCross).toBe(0);
  });

  it('keeps eye VFX modes (star_eyes, dark_eyes, spiral_eyes, none) mutually exclusive per frame with zero residue', () => {
    const { manifest, meshes } = buildMinimalRigFixture();
    const deformer = new NeekoMeshDeformer(manifest, meshes);
    const params = createNeutralRigParams();
    const settings = createDefaultSettings();
    const channels = createZeroLive2DExpressionWeights();
    channels.neutral = 1;
    const exprWeights: Record<ExpressionId, number> = { neutral: 1, happy: 0, surprised: 0, shy: 0 };
    const mouth = solveMouthPose(0, 0, { a: 0, e: 0, i: 0, u: 0, o: 0 }, exprWeights, false, channels);

    const runEyeVfx = (eyeVfx: Live2DEyeVfxMode, timeSec = 0.25) => {
      const parts = deformer.deformAll(params, {}, mouth, exprWeights, ZERO_MICRO, settings, timeSec, channels, eyeVfx, 'neutral');
      const byId = new Map(parts.map((p) => [p.id, p]));
      return {
        starR: byId.get('Expr_Eye_Star_R')!,
        highlightR: byId.get('Eye_Highlight_Main_R')!,
        irisR: new Float32Array(byId.get('Eye_Iris_R')!.deformedPos),
      };
    };

    const noneBefore = runEyeVfx('none');
    expect(noneBefore.starR.visible).toBe(false);
    expect(noneBefore.highlightR.opacity).toBeCloseTo(1, 4);

    const star = runEyeVfx('star_eyes');
    expect(star.starR.visible).toBe(true);
    expect(star.starR.opacity).toBeCloseTo(1, 4);
    expect(star.highlightR.opacity).toBeCloseTo(0.15, 4);

    const dark = runEyeVfx('dark_eyes');
    expect(dark.starR.visible).toBe(false);
    expect(dark.starR.opacity).toBe(0);
    expect(dark.highlightR.opacity).toBeCloseTo(0.06, 4);
    expect(maxVertexDelta(dark.irisR, noneBefore.irisR)).toBeGreaterThan(0.5);

    const spiral = runEyeVfx('spiral_eyes', 0.25);
    expect(spiral.starR.visible).toBe(false);
    expect(spiral.starR.opacity).toBe(0);
    expect(spiral.highlightR.opacity).toBeCloseTo(1, 4);
    expect(maxVertexDelta(spiral.irisR, noneBefore.irisR)).toBeGreaterThan(1.0);

    const noneAfter = runEyeVfx('none');
    expect(noneAfter.starR.visible).toBe(false);
    expect(noneAfter.highlightR.opacity).toBeCloseTo(1, 4);
    expect(maxVertexDelta(noneAfter.irisR, noneBefore.irisR)).toBeCloseTo(0, 5);
  });

  it('produces measurable mesh vertex differences across all 5 cat-ear modes and pout/smirk/CatSmile weights', () => {
    const { manifest, meshes } = buildMinimalRigFixture();
    const deformer = new NeekoMeshDeformer(manifest, meshes);
    const params = createNeutralRigParams();
    const settings = createDefaultSettings();
    const neutralChannels = createZeroLive2DExpressionWeights();
    neutralChannels.neutral = 1;
    const exprWeights: Record<ExpressionId, number> = { neutral: 1, happy: 0, surprised: 0, shy: 0 };

    const earModes: readonly Live2DEarPoseMode[] = ['neutral', 'perk', 'droop', 'flat', 'flick'];
    const neutralMouth = solveMouthPose(0, 0, { a: 0, e: 0, i: 0, u: 0, o: 0 }, exprWeights, false, neutralChannels);
    const earSnapshots = new Map<Live2DEarPoseMode, Float32Array>();
    for (const mode of earModes) {
      const parts = deformer.deformAll(params, {}, neutralMouth, exprWeights, ZERO_MICRO, settings, 0.11, neutralChannels, 'none', mode);
      const earR = parts.find((p) => p.id === 'Ear_Cat_R');
      expect(earR).toBeDefined();
      earSnapshots.set(mode, new Float32Array(earR!.deformedPos));
    }

    const neutralEar = earSnapshots.get('neutral')!;
    const perkEar = earSnapshots.get('perk')!;
    const droopEar = earSnapshots.get('droop')!;
    const flatEar = earSnapshots.get('flat')!;
    const flickEar = earSnapshots.get('flick')!;

    expect(maxVertexDelta(perkEar, neutralEar)).toBeGreaterThan(5);
    expect(maxVertexDelta(droopEar, neutralEar)).toBeGreaterThan(8);
    expect(maxVertexDelta(flatEar, neutralEar)).toBeGreaterThan(maxVertexDelta(droopEar, neutralEar));
    expect(maxVertexDelta(flickEar, neutralEar)).toBeGreaterThan(5);
    expect((perkEar[4]! - neutralEar[4]!) * (droopEar[4]! - neutralEar[4]!)).toBeLessThan(0);

    const deformForChannels = (overrides: Partial<Live2DExpressionWeights>) => {
      const ch: Live2DExpressionWeights = { ...createZeroLive2DExpressionWeights(), ...overrides };
      const mouth = solveMouthPose(0, 0, { a: 0, e: 0, i: 0, u: 0, o: 0 }, exprWeights, false, ch);
      const parts = deformer.deformAll(params, {}, mouth, exprWeights, ZERO_MICRO, settings, 0, ch, 'none', 'neutral');
      return {
        mouth: new Float32Array(parts.find((p) => p.id === 'Mouth_Closed_Smile')!.deformedPos),
        browL: new Float32Array(parts.find((p) => p.id === 'Eyebrow_L')!.deformedPos),
      };
    };

    const baseFace = deformForChannels({ neutral: 1 });
    const poutFace = deformForChannels({ pout: 1 });
    const smirkFace = deformForChannels({ smirk: 1 });
    const catSmileFace = deformForChannels({ CatSmile: 1 });

    expect(maxVertexDelta(poutFace.mouth, baseFace.mouth)).toBeGreaterThan(2);
    expect(maxVertexDelta(smirkFace.mouth, baseFace.mouth)).toBeGreaterThan(2);
    expect(maxVertexDelta(catSmileFace.mouth, baseFace.mouth)).toBeGreaterThan(2);
    expect(maxVertexDelta(poutFace.mouth, catSmileFace.mouth)).toBeGreaterThan(3);
    expect(maxVertexDelta(smirkFace.mouth, catSmileFace.mouth)).toBeGreaterThan(2);
    expect(maxVertexDelta(smirkFace.browL, baseFace.browL)).toBeGreaterThan(3);
  });

  it('preserves 4-dim setExpression compatibility, dispatches 19-dim weights, and toggles moment lip-sync burst state', () => {
    vi.useFakeTimers();

    const legacyExpressions: ExpressionId[] = [];
    const legacyTarget: Live2DBodyTarget = {
      setExpression: (expr) => legacyExpressions.push(expr),
      triggerGesture: () => {},
      setParamOverride: () => {},
      pushLipSync: () => {},
    };
    const legacyRealizer = new Live2DBodyRealizer({ target: legacyTarget });
    legacyRealizer.applyPerformanceCue({ source: 'im_stage_b', mood: 'CatSmile' });
    expect(legacyExpressions).toEqual(['happy']);
    legacyRealizer.dispose();

    const target = new RecordingLive2DTarget();
    const realizer = new Live2DBodyRealizer({ target });
    realizer.applyPerformanceCue({ source: 'im_stage_b', mood: 'pout', eye: 'star_eyes', ear: 'airplane' });

    expect(target.expressions).toEqual(['shy']);
    expect(target.weightCalls).toHaveLength(1);
    const call = target.weightCalls[0]!;
    expect(call.weights?.pout).toBeGreaterThanOrEqual(0.9);
    expect(call.options?.fallbackPreset).toBe('shy');
    expect(call.options?.eyeVfx).toBe('star_eyes');
    expect(call.options?.earMode).toBe('flat');

    expect(realizer.isMomentLipSyncBurstActive()).toBe(false);
    realizer.triggerMomentLipSyncBurst(0.3);
    expect(realizer.isMomentLipSyncBurstActive()).toBe(true);
    expect(target.lipSamples.length).toBeGreaterThanOrEqual(1);
    expect(target.lipSamples[0]?.speaking).toBe(true);

    vi.advanceTimersByTime(360);
    expect(realizer.isMomentLipSyncBurstActive()).toBe(false);
    expect(target.lipStopCount).toBeGreaterThanOrEqual(1);

    realizer.triggerMomentLipSyncBurst(2.0);
    expect(realizer.isMomentLipSyncBurstActive()).toBe(true);
    realizer.clearMomentLipSyncBurst();
    expect(realizer.isMomentLipSyncBurstActive()).toBe(false);

    realizer.dispose();
  });
});
