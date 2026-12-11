export type ExpressionId = "neutral" | "happy" | "surprised" | "shy";

export type GestureId = "blink" | "nod" | "shake" | "earTwitch" | "tailSwish";

export interface VowelWeights {
  a: number;
  e: number;
  i: number;
  u: number;
  o: number;
}

export interface PartManifestEntry {
  id: string;
  file: string;
  group: string;
  source_plate: string;
  bbox: [number, number, number, number];
  width: number;
  height: number;
  opaque_pixels: number;
  pivot: [number, number];
  visible: boolean;
  clipping: boolean;
  clip_base: string | null;
  blend_mode: "normal" | "multiply" | "screen" | "overlay";
  opacity: number;
  parent_bone: string;
  physics_group: string | null;
  role: string;
  z_index: number;
}

export interface RigManifest {
  schema_version: string;
  character: string;
  canvas: {
    width: number;
    height: number;
    mid_x: number;
  };
  face_crop: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    crop_w: number;
    crop_h: number;
    base_w: number;
    base_h: number;
  };
  refinements?: {
    closed_eyes_calibration?: {
      enabled: boolean;
      preset: string;
      dy_main: number;
      squish_y: number;
      outer_lift_main: number;
      inner_lift_main: number;
      happy_expr_brow_dy: number;
      happy_expr_blush_dy: number;
      closed_eye_y_span: [number, number];
      closed_eye_centroid_y: number;
    };
  };
  groups_bottom_to_top: string[];
  part_count: number;
  parts: PartManifestEntry[];
}

export interface PartMeshRaw {
  vertex_count: number;
  triangle_count: number;
  coverage: number;
  pos: number[];
  uv: number[];
  t: number[];
  side: number[];
  indices: number[];
}

export interface StudioMeshBundle {
  schema_version: string;
  character: string;
  canvas: {
    width: number;
    height: number;
    mid_x: number;
  };
  part_count: number;
  total_vertices: number;
  total_triangles: number;
  min_alpha_coverage: number;
  meshes: Record<string, PartMeshRaw>;
}

export interface CompiledPartMesh {
  id: string;
  vertexCount: number;
  triangleCount: number;
  basePos: Float32Array;
  uv: Float32Array;
  chainT: Float32Array;
  lateral: Float32Array;
  indices: Uint16Array;
}

export interface LiveSignalFrame {
  /** Head gaze/pointer target in [-1, 1] */
  pointerX: number;
  pointerY: number;
  pointerActive: boolean;
  /** Audio lip-sync state */
  speaking: boolean;
  mouthOpenY: number;
  mouthForm: number;
  vowels: VowelWeights;
  /** Target expression */
  expression: ExpressionId;
  /** Optional turn interruption fence for voice agents */
  turnId: number;
  /** Manual parameter overrides (undefined keys use autonomous + pointer values) */
  overrides: Partial<RigParameters>;
  /** Transient physical impulse (e.g., poke / wind gust) */
  impulseX: number;
  impulseY: number;
}

export interface RigParameters {
  angleX: number; // -30..+30 deg
  angleY: number; // -30..+30 deg
  angleZ: number; // -30..+30 deg
  bodyX: number; // -10..+10
  bodyY: number; // -10..+10
  bodyZ: number; // -10..+10
  eyeBallX: number; // -1..+1
  eyeBallY: number; // -1..+1
  eyeOpenR: number; // 0..1
  eyeOpenL: number; // 0..1
  eyeSmile: number; // 0..1
  browY: number; // -1..+1
  mouthOpenY: number; // 0..1
  mouthForm: number; // -1..+1
  breath: number; // 0..1
  tailWag: number; // -1..+1
  armLiftR: number; // 0..1
  armLiftL: number; // 0..1
  handWaveR: number; // -1..+1
  handWaveL: number; // -1..+1
  armPoseWaveL: number; // 0..1 swap blend for raised waving left arm
  armPosePeaceL: number; // 0..1 swap blend for raised cheek-side V-sign left arm
  armPoseKissR: number; // 0..1 swap blend for raised lip-side blow-kiss right arm
}

export interface EngineSettings {
  autoIdle: boolean;
  autoBlink: boolean;
  gazeFollow: boolean;
  physicsStrength: number; // 0..2
  physicsHairScale: number; // 0..2
  physicsClothScale: number; // 0..2
  physicsAccScale: number; // 0..2
  holoEnabled: boolean;
  holoStrength: number; // 0..1.5
  depthShadingEnabled: boolean;
  depthShadingStrength: number; // 0..1.5
  bangShadowEnabled: boolean;
  bangShadowOpacity: number; // 0..1
  lipSyncGain: number; // 0.4..1.8
  hiddenPartIds: string[];
}

export interface PartFrameState {
  id: string;
  visible: boolean;
  opacity: number;
  clipping: boolean;
  clipBase: string | null;
  blendMode: "normal" | "multiply" | "screen" | "overlay";
  role: string;
  deformedPos: Float32Array;
}

export interface FrameSnapshot {
  timeSec: number;
  turnId: number;
  params: RigParameters;
  expressionWeights: Record<ExpressionId, number>;
  vowels: VowelWeights;
  parts: PartFrameState[];
  holoUniforms: {
    enabled: boolean;
    strength: number;
    viewAngleX: number;
    viewAngleY: number;
    skirtPhase: number;
    timeSec: number;
  };
  shadingUniforms: {
    enabled: boolean;
    strength: number;
    yaw: number;
    pitch: number;
  };
}
