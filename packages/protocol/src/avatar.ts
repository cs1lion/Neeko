import { z } from 'zod';

const UnitWeight = z.number().min(0).max(1);
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected 6-digit hex color (e.g. #ffaa88)');

/**
 * VRM 1.0 preset expressions + optional ARKit/stylized blendshape weights.
 */
export const ExpressionWeightsSchema = z.object({
  happy: UnitWeight.default(0),
  angry: UnitWeight.default(0),
  sad: UnitWeight.default(0),
  relaxed: UnitWeight.default(0),
  surprised: UnitWeight.default(0),
  neutral: UnitWeight.default(0),
  blink: UnitWeight.optional(),
  winkLeft: UnitWeight.optional(),
  winkRight: UnitWeight.optional(),
  smirk: UnitWeight.optional(),
  blush: UnitWeight.optional(),
  pout: UnitWeight.optional(),
  /** Data-driven custom expression channel weights keyed by capability name (e.g. CatSmile, EyeDilate). */
  custom: z.record(z.string().min(1), UnitWeight).optional(),
});
export type ExpressionWeights = z.infer<typeof ExpressionWeightsSchema>;

export const GazeModeSchema = z.enum(['camera', 'point', 'wander', 'avoid']);
export type GazeMode = z.infer<typeof GazeModeSchema>;

export const GazeTargetSchema = z.object({
  mode: GazeModeSchema,
  x: z.number().min(-1).max(1),
  y: z.number().min(-1).max(1),
  z: z.number().min(0).max(10).default(1),
});
export type GazeTarget = z.infer<typeof GazeTargetSchema>;

export const AvatarGestureSchema = z.enum([
  'idle',
  'wave',
  'nod',
  'shake_head',
  'shrug',
  'cheer',
  'peek',
  'think',
  'flustered',
  'bow_grateful',
  'bounce_happy',
]);
export type AvatarGesture = z.infer<typeof AvatarGestureSchema>;

export const RoomLightingPresetSchema = z.enum([
  'daylight',
  'sunset',
  'late_night_desk',
  'cozy_warm',
  'neon_celebration',
  'dim_sulk',
]);
export type RoomLightingPreset = z.infer<typeof RoomLightingPresetSchema>;

export const RoomLightingSchema = z.object({
  preset: RoomLightingPresetSchema,
  colorHex: HexColor,
  intensity: UnitWeight,
  ambientColorHex: HexColor.optional(),
});
export type RoomLighting = z.infer<typeof RoomLightingSchema>;

export const VisemeSchema = z.enum(['sil', 'aa', 'ih', 'ou', 'ee', 'oh']);
export type Viseme = z.infer<typeof VisemeSchema>;

/**
 * Placeholder lip-sync payload for Phase 2 offline playback & Phase 3 realtime audio.
 */
export const SpeechLipSyncSchema = z.object({
  active: z.boolean(),
  viseme: VisemeSchema.default('sil'),
  amplitude: UnitWeight.default(0),
  timestampMs: z.number().int().nonnegative().optional(),
});
export type SpeechLipSync = z.infer<typeof SpeechLipSyncSchema>;

export const AvatarCommandSchema = z.object({
  expressions: ExpressionWeightsSchema,
  gazeTarget: GazeTargetSchema,
  gesture: AvatarGestureSchema,
  roomLighting: RoomLightingSchema,
  speechLipSync: SpeechLipSyncSchema.optional(),
  transitionMs: z.number().int().min(0).max(5000).default(300),
});
export type AvatarCommand = z.infer<typeof AvatarCommandSchema>;

export const RoomMonitorModeSchema = z.enum([
  'idle',
  'ci_alert',
  'email_urgent',
  'approval_pending',
  'dreaming',
]);
export type RoomMonitorMode = z.infer<typeof RoomMonitorModeSchema>;

export const RoomMonitorPulseSchema = z.enum(['steady', 'breathe', 'alert_blink']);
export type RoomMonitorPulse = z.infer<typeof RoomMonitorPulseSchema>;

export const ToolActivityCategorySchema = z.enum([
  'weather',
  'search',
  'github',
  'email',
  'notes',
  'media',
  'custom',
]);
export type ToolActivityCategory = z.infer<typeof ToolActivityCategorySchema>;

export const ToolActivityStatusSchema = z.enum(['running', 'completed', 'failed']);
export type ToolActivityStatus = z.infer<typeof ToolActivityStatusSchema>;

/**
 * Embodied generic tool indicator shown on Neeko's retro workstation monitor
 * whenever any ActionPlugin runs (weather, search, GitHub, email, notes, etc.).
 */
export const ToolActivityStateSchema = z.object({
  toolName: z.string().min(1).max(80),
  category: ToolActivityCategorySchema,
  label: z.string().min(1).max(80),
  status: ToolActivityStatusSchema,
  startedAt: z.string().datetime(),
});
export type ToolActivityState = z.infer<typeof ToolActivityStateSchema>;

/**
 * Independent ambient storytelling state for the cozy room's retro monitor prop,
 * decoupled from AvatarCommand.roomLighting so background alerts never overwrite mood lighting.
 */
export const RoomAmbientStateSchema = z.object({
  monitorMode: RoomMonitorModeSchema,
  accentHex: HexColor,
  pulse: RoomMonitorPulseSchema,
  label: z.string().min(1),
  activeTool: ToolActivityStateSchema.nullable().optional(),
  updatedAt: z.string().datetime(),
});
export type RoomAmbientState = z.infer<typeof RoomAmbientStateSchema>;

export function createIdleAmbientState(nowIso: string): RoomAmbientState {
  return {
    monitorMode: 'idle',
    accentHex: '#7cc6fe',
    pulse: 'steady',
    label: '待机巡检中',
    updatedAt: nowIso,
  };
}
