import { describe, expect, it } from 'vitest';
import {
  COMBO_EXPRESSIONS,
  MOTION_CLIPS,
  Live2DBodyRealizer,
  NeekoLive2DRuntime,
  NeekoMeshDeformer,
  collectMotionEvents,
  createDefaultSettings,
  createDefaultSignal,
  createZeroLive2DExpressionWeights,
  getComboExpression,
  getMotionClip,
  motionSampleToSignal,
  sampleMotionAt,
  solveMouthPose,
  type CompiledPartMesh,
  type ExpressionId,
  type GestureId,
  type Live2DBodyTarget,
  type MicroLifeFrame,
  type PartManifestEntry,
  type RigManifest,
  type RigParameters,
  type StudioMeshBundle,
} from '../index.js';

function makeQuadPart(
  id: string,
  corners: [[number, number], [number, number], [number, number], [number, number]],
  opts: Partial<PartManifestEntry> = {},
): { part: PartManifestEntry; mesh: CompiledPartMesh } {
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);

  return {
    part: {
      id,
      file: `assets/parts/${id}.png`,
      group: opts.group ?? 'Pose',
      source_plate: 'v3_nb3',
      bbox: [x0, y0, x1, y1],
      width: Math.max(1, x1 - x0),
      height: Math.max(1, y1 - y0),
      opaque_pixels: 1000,
      pivot: opts.pivot ?? [(x0 + x1) * 0.5, (y0 + y1) * 0.5],
      visible: opts.visible ?? true,
      clipping: false,
      clip_base: null,
      blend_mode: 'normal',
      opacity: 255,
      parent_bone: opts.parent_bone ?? 'Body',
      physics_group: opts.physics_group ?? null,
      role: opts.role ?? 'default',
      z_index: opts.z_index ?? 1,
    },
    mesh: {
      id,
      vertexCount: 4,
      triangleCount: 2,
      basePos: new Float32Array(corners.flat()),
      uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      chainT: new Float32Array([0, 0.25, 0.75, 1]),
      lateral: new Float32Array([-1, 1, 1, -1]),
      indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    },
  };
}

function buildV3Fixture(withNB3MouthPlates: boolean) {
  const entries = [
    makeQuadPart('Torso_Upper', [[580, 960], [1172, 960], [1172, 1700], [580, 1700]], {
      group: 'Body_Skirt',
      parent_bone: 'Body',
      pivot: [876, 1250],
    }),
    makeQuadPart('Arm_Forearm_L', [[1120, 1144], [1560, 1144], [1560, 2028], [1120, 2028]], {
      group: 'Arms',
      parent_bone: 'Arm_L',
      pivot: [1166, 1168],
    }),
    makeQuadPart('Hand_L', [[1414, 2010], [1713, 2010], [1713, 2249], [1414, 2249]], {
      group: 'Arms',
      parent_bone: 'Wrist_L',
      pivot: [1563.5, 2022],
    }),
    makeQuadPart('Arm_Forearm_R', [[194, 1144], [637, 1144], [637, 2028], [194, 2028]], {
      group: 'Arms',
      parent_bone: 'Arm_R',
      pivot: [592, 1168],
    }),
    makeQuadPart('Hand_R', [[47, 2010], [342, 2010], [342, 2253], [47, 2253]], {
      group: 'Arms',
      parent_bone: 'Wrist_R',
      pivot: [194.5, 2022],
    }),
    makeQuadPart('Pose_Heart_Hands', [[345, 946], [1407, 946], [1407, 1665], [345, 1665]], {
      group: 'Pose',
      parent_bone: 'Body',
      role: 'pose',
      visible: false,
      pivot: [876, 1185],
    }),
    makeQuadPart('Pose_Wave_Hand_L', [[1114, 456], [1676, 456], [1676, 1388], [1114, 1388]], {
      group: 'Pose',
      parent_bone: 'Body',
      role: 'pose',
      visible: false,
      pivot: [1150, 1340],
    }),
    makeQuadPart('Pose_Peace_Hand_L', [[1026, 586], [1628, 586], [1628, 1366], [1026, 1366]], {
      group: 'Pose',
      parent_bone: 'Body',
      role: 'pose',
      visible: false,
      pivot: [1062, 1318],
    }),
    makeQuadPart('Pose_Kiss_Hand_R', [[420, 762], [1044, 762], [1044, 1608], [420, 1608]], {
      group: 'Pose',
      parent_bone: 'Body',
      role: 'pose',
      visible: false,
      pivot: [1008, 1560],
    }),
    makeQuadPart('Head_Face', [[680, 420], [1072, 420], [1072, 840], [680, 840]], {
      group: 'Head_Base',
      parent_bone: 'Head',
      pivot: [876, 824],
    }),
    makeQuadPart('Mouth_Closed_Smile', [[839, 736], [914, 736], [914, 749], [839, 749]], {
      group: 'Mouth',
      parent_bone: 'Head',
      role: 'mouth_default',
    }),
  ];

  if (withNB3MouthPlates) {
    entries.push(
      makeQuadPart('Expr_Mouth_Cat_W', [[841, 737], [912, 737], [912, 748], [841, 748]], {
        group: 'Mouth',
        parent_bone: 'Head',
        role: 'expression',
        visible: false,
      }),
      makeQuadPart('Expr_Mouth_Pout', [[850, 740], [902, 740], [902, 755], [850, 755]], {
        group: 'Mouth',
        parent_bone: 'Head',
        role: 'expression',
        visible: false,
      }),
    );
  }

  const parts = entries.map((e) => e.part);
  const meshes = new Map(entries.map((e) => [e.mesh.id, e.mesh]));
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

  const manifest: RigManifest = {
    schema_version: '1.0',
    character: withNB3MouthPlates ? 'neeko-v3.7' : 'neeko-classic-v2',
    canvas: { width: 1752, height: 2336, mid_x: 876 },
    face_crop: { x0: 556, y0: 277, x1: 1196, y1: 917, crop_w: 640, crop_h: 640, base_w: 1752, base_h: 2336 },
    groups_bottom_to_top: ['Body_Skirt', 'Arms', 'Pose', 'Head_Base', 'Mouth'],
    part_count: parts.length,
    parts,
  };

  const bundle: StudioMeshBundle = {
    schema_version: '1.0.0',
    character: manifest.character,
    canvas: manifest.canvas,
    part_count: parts.length,
    total_vertices: parts.length * 4,
    total_triangles: parts.length * 2,
    min_alpha_coverage: 1,
    meshes: bundleMeshes,
  };

  return { manifest, meshes, bundle };
}

const ZERO_MICRO: MicroLifeFrame = {
  breath: 0.5,
  blinkOpenR: 1,
  blinkOpenL: 1,
  saccadeX: 0,
  saccadeY: 0,
  idleAngleX: 0,
  idleAngleY: 0,
  idleAngleZ: 0,
  idleBodyX: 0,
  idleBodyY: 0,
  idleBodyZ: 0,
  earTwitchR: 0,
  earTwitchL: 0,
  idleTailWag: 0,
};

function neutralParams(): RigParameters {
  return {
    angleX: 0, angleY: 0, angleZ: 0,
    bodyX: 0, bodyY: 0, bodyZ: 0,
    eyeBallX: 0, eyeBallY: 0, eyeOpenR: 1, eyeOpenL: 1, eyeSmile: 0, browY: 0,
    mouthOpenY: 0, mouthForm: 0.2, breath: 0.5, tailWag: 0,
    armLiftR: 0, armLiftL: 0, handWaveR: 0, handWaveL: 0,
    armPoseWaveL: 0, armPosePeaceL: 0, armPoseKissR: 0,
    blush: 0, browTilt: 0, earDroop: 0, bodyLift: 0, squash: 0, armPoseHeart: 0,
  };
}

describe('v3.7 NB3 combo expressions, acting clips, pose crossfades, and mouth plates', () => {
  it('exposes all 29 combo expressions and acting motion clips cleanly', () => {
    expect(COMBO_EXPRESSIONS.length).toBeGreaterThanOrEqual(29);
    expect(getComboExpression('shy_happy')?.blush).toBeGreaterThan(0.8);
    expect(getComboExpression('missing_id')).toBeNull();

    expect(MOTION_CLIPS.length).toBeGreaterThanOrEqual(17);
    const cheer = getMotionClip('jump_cheer');
    expect(cheer).not.toBeNull();
    const peak = sampleMotionAt('jump_cheer', 0.58);
    expect(peak).not.toBeNull();
    expect(peak!.pose.bodyLift).toBeGreaterThan(20);

    const events = collectMotionEvents('jump_cheer', 0.3, 0.9);
    expect(events.some((e) => e.type === 'gust')).toBe(true);

    const sig = motionSampleToSignal(peak!, 7);
    expect(sig.turnId).toBe(7);
    expect(sig.overrides.bodyLift).toBeGreaterThan(20);
  });

  it('blends combo expressions and jump bodyLift cleanly in NeekoLive2DRuntime', () => {
    const { manifest, bundle } = buildV3Fixture(true);
    const runtime = new NeekoLive2DRuntime(manifest, bundle, { autoIdle: false, autoBlink: false });

    const sig = createDefaultSignal();
    sig.comboExpression = 'shy_happy';
    let snap = runtime.step(0.05, sig);
    for (let i = 0; i < 12; i++) {
      snap = runtime.step(0.05, sig);
    }

    expect(snap.params.blush).toBeGreaterThan(0.75);
    expect(snap.params.browTilt).toBeLessThan(-0.3);
    expect(snap.params.earDroop).toBeGreaterThan(0.15);

    const cheerSample = sampleMotionAt('jump_cheer', 0.58)!;
    const cheerSig = motionSampleToSignal(cheerSample, 1);
    const baseTorso = snap.parts.find((p) => p.id === 'Torso_Upper')!.deformedPos[1]!;
    let liftedSnap = runtime.step(0.05, cheerSig);
    for (let i = 0; i < 6; i++) {
      liftedSnap = runtime.step(0.05, cheerSig);
    }
    const liftedTorso = liftedSnap.parts.find((p) => p.id === 'Torso_Upper')!.deformedPos[1]!;
    expect(liftedTorso).toBeLessThan(baseTorso - 20);
  });

  it('crossfades Pose_* shoulder-connected plates while hiding resting arms and supports classic-v2 mouth fallback', () => {
    const v3 = buildV3Fixture(true);
    const deformerV3 = new NeekoMeshDeformer(v3.manifest, v3.meshes);
    const exprWeights: Record<ExpressionId, number> = { neutral: 1, happy: 0, surprised: 0, shy: 0 };
    const chCat = { ...createZeroLive2DExpressionWeights(), CatSmile: 1 };
    const mouthCat = solveMouthPose(0, 0.4, { a: 0, e: 0, i: 0, u: 0, o: 0 }, exprWeights, false, chCat);

    const paramsWave = { ...neutralParams(), armPoseWaveL: 1, handWaveL: 0.9 };
    const partsWave = deformerV3.deformAll(paramsWave, {}, mouthCat, exprWeights, ZERO_MICRO, createDefaultSettings(), 0.2, chCat);
    const byId = new Map(partsWave.map((p) => [p.id, p]));

    expect(byId.get('Pose_Wave_Hand_L')!.visible).toBe(true);
    expect(byId.get('Pose_Wave_Hand_L')!.opacity).toBeCloseTo(1, 3);
    expect(byId.get('Arm_Forearm_L')!.visible).toBe(false);
    expect(byId.get('Hand_L')!.visible).toBe(false);
    expect(byId.get('Arm_Forearm_R')!.visible).toBe(true);

    // Shoulder vertex of Pose_Wave_Hand_L stays near its pivot [1150, 1340] when waving
    const waveVerts = byId.get('Pose_Wave_Hand_L')!.deformedPos;
    expect(Math.hypot((waveVerts[6]! - 1114), (waveVerts[7]! - 1388))).toBeLessThan(2);

    // Cat_W NB3 plate shows on v3 & suppresses Mouth_Closed_Smile
    expect(byId.get('Expr_Mouth_Cat_W')!.visible).toBe(true);
    expect(byId.get('Mouth_Closed_Smile')!.visible).toBe(false);

    // Classic-v2 without Expr_Mouth_Cat_W falls back to procedural Mouth_Closed_Smile
    const v2 = buildV3Fixture(false);
    const deformerV2 = new NeekoMeshDeformer(v2.manifest, v2.meshes);
    const partsV2 = deformerV2.deformAll(neutralParams(), {}, mouthCat, exprWeights, ZERO_MICRO, createDefaultSettings(), 0.2, chCat);
    const mouthV2 = partsV2.find((p) => p.id === 'Mouth_Closed_Smile')!;
    expect(mouthV2.visible).toBe(true);
    expect(mouthV2.opacity).toBeCloseTo(1, 3);
  });

  it('routes performance motion cues to playMotion when target supports it', () => {
    const motionsPlayed: Array<{ id: string; loop?: boolean }> = [];
    const gestures: GestureId[] = [];
    const target: Live2DBodyTarget = {
      setExpression: () => {},
      triggerGesture: (g) => gestures.push(g),
      playMotion: (id, loop) => {
        motionsPlayed.push({ id, loop });
        return true;
      },
      setParamOverride: () => {},
      pushLipSync: () => {},
    };
    const realizer = new Live2DBodyRealizer({ target });
    realizer.applyPerformanceCue({ source: 'im_stage_b', motion: 'wave', gesture: 'wave' });
    realizer.applyPerformanceCue({ source: 'im_stage_b', motion: 'cheer_jump' });
    expect(motionsPlayed.map((m) => m.id)).toEqual(['wave_hello', 'jump_cheer']);
    expect(gestures).toEqual(['tailSwish', 'tailSwish']);
    realizer.dispose();
  });
});
