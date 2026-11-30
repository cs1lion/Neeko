import { z } from 'zod';
import { RoomAmbientStateSchema } from './avatar.js';

export const RoomZoneIdSchema = z.enum(['desk', 'sofa', 'window', 'stage']);
export type RoomZoneId = z.infer<typeof RoomZoneIdSchema>;

export const RoomNeonThemeSchema = z.enum([
  'cream_daily',
  'sakura_glow',
  'ice_focus',
  'party_pulse',
]);
export type RoomNeonTheme = z.infer<typeof RoomNeonThemeSchema>;

export const RoomQualityTierSchema = z.enum(['eco', 'standard', 'ultra']);
export type RoomQualityTier = z.infer<typeof RoomQualityTierSchema>;

export const CameraDirectorModeSchema = z.enum([
  'auto',
  'wide',
  'desk',
  'follow',
  'free_orbit',
]);
export type CameraDirectorMode = z.infer<typeof CameraDirectorModeSchema>;

export const RoomWeatherConditionSchema = z.enum([
  'clear',
  'cloudy',
  'rain',
  'snow',
  'storm',
]);
export type RoomWeatherCondition = z.infer<typeof RoomWeatherConditionSchema>;

export const RoomWeatherStateSchema = z.object({
  city: z.string().min(1),
  condition: RoomWeatherConditionSchema,
  temperatureC: z.number().nullable(),
  weatherCode: z.number().int().nullable(),
  updatedAt: z.string().datetime(),
});
export type RoomWeatherState = z.infer<typeof RoomWeatherStateSchema>;

/**
 * Maps Open-Meteo WMO weather interpretation codes to compact 3D room weather states.
 */
export function mapWmoCodeToWeatherCondition(
  weatherCode: number | null | undefined,
): RoomWeatherCondition {
  if (weatherCode === null || weatherCode === undefined || !Number.isFinite(weatherCode)) {
    return 'clear';
  }
  if (weatherCode >= 95) return 'storm';
  if ((weatherCode >= 71 && weatherCode <= 77) || weatherCode === 85 || weatherCode === 86) {
    return 'snow';
  }
  if (
    (weatherCode >= 51 && weatherCode <= 67) ||
    (weatherCode >= 80 && weatherCode <= 82)
  ) {
    return 'rain';
  }
  if (weatherCode >= 2 && weatherCode <= 48) return 'cloudy';
  return 'clear';
}

export const RoomPropIdSchema = z.enum([
  'desk_lamp',
  'retro_monitor',
  'neon_switch',
  'window_sill',
  'sofa_cushion',
  'projection_wall',
]);
export type RoomPropId = z.infer<typeof RoomPropIdSchema>;

export const Vec3TupleSchema = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3Tuple = z.infer<typeof Vec3TupleSchema>;

export const RoomObstacleBoxSchema = z.object({
  id: z.string().min(1),
  minX: z.number(),
  maxX: z.number(),
  minZ: z.number(),
  maxZ: z.number(),
});
export type RoomObstacleBox = z.infer<typeof RoomObstacleBoxSchema>;

export const RoomWaypointSchema = z.object({
  id: z.string().min(1),
  zone: RoomZoneIdSchema,
  position: Vec3TupleSchema,
  facingYawRad: z.number(),
  seatHeightY: z.number().min(0).max(1.2).optional(),
  posture: z.enum(['stand', 'sit']).default('stand'),
});
export type RoomWaypoint = z.infer<typeof RoomWaypointSchema>;

export const RoomWaypointEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  speedScale: z.number().positive().max(2).default(1),
});
export type RoomWaypointEdge = z.infer<typeof RoomWaypointEdgeSchema>;

export const RoomZoneDefinitionSchema = z.object({
  id: RoomZoneIdSchema,
  label: z.string().min(1),
  anchorWaypointId: z.string().min(1),
  cameraAnchor: Vec3TupleSchema,
  cameraTarget: Vec3TupleSchema,
});
export type RoomZoneDefinition = z.infer<typeof RoomZoneDefinitionSchema>;

export const RoomPropDefinitionSchema = z.object({
  id: RoomPropIdSchema,
  label: z.string().min(1),
  zone: RoomZoneIdSchema,
  position: Vec3TupleSchema,
  interactionRadiusM: z.number().positive(),
  standWaypointId: z.string().min(1),
});
export type RoomPropDefinition = z.infer<typeof RoomPropDefinitionSchema>;

export const RoomBlueprintSchema = z.object({
  version: z.literal(1),
  roomId: z.string().min(1),
  bounds: z.object({
    minX: z.number(),
    maxX: z.number(),
    minZ: z.number(),
    maxZ: z.number(),
    ceilingY: z.number().positive(),
  }),
  zones: z.array(RoomZoneDefinitionSchema).min(4),
  waypoints: z.array(RoomWaypointSchema).min(4),
  edges: z.array(RoomWaypointEdgeSchema).min(3),
  obstacles: z.array(RoomObstacleBoxSchema),
  props: z.array(RoomPropDefinitionSchema).min(5),
  neonThemes: z.array(RoomNeonThemeSchema).min(4),
  projectionSlot: z.object({
    position: Vec3TupleSchema,
    width: z.number().positive(),
    height: z.number().positive(),
    facingYawRad: z.number(),
  }),
  decorativePropSlotPaths: z.array(z.string().min(1)).default([]),
});
export type RoomBlueprint = z.infer<typeof RoomBlueprintSchema>;

/**
 * Single source of truth for the Cyber-Cream Loft spatial layout, collision boxes,
 * waypoint graph, interactive prop hit-proxies, and future watch-party/stage hooks.
 */
export const DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT: RoomBlueprint = {
  version: 1,
  roomId: 'cyber-cream-loft-v1',
  bounds: {
    minX: -2.4,
    maxX: 2.4,
    minZ: -1.9,
    maxZ: 1.9,
    ceilingY: 3.22,
  },
  zones: [
    {
      id: 'stage',
      label: '星象中央舞台',
      anchorWaypointId: 'wp_stage_center',
      cameraAnchor: [0.04, 1.32, 2.05],
      cameraTarget: [0, 1.15, 0],
    },
    {
      id: 'desk',
      label: '星穹玻璃工位',
      anchorWaypointId: 'wp_desk_seat',
      cameraAnchor: [0.72, 1.28, 0.45],
      cameraTarget: [0.28, 1.04, -1.18],
    },
    {
      id: 'sofa',
      label: '猫耳沙发与爬架角',
      anchorWaypointId: 'wp_sofa_seat',
      cameraAnchor: [0.42, 1.24, 0.96],
      cameraTarget: [-1.18, 0.86, 0.34],
    },
    {
      id: 'window',
      label: '极光斜顶落地窗',
      anchorWaypointId: 'wp_window_stand',
      cameraAnchor: [-0.24, 1.34, 0.62],
      cameraTarget: [-1.32, 1.38, -1.52],
    },
  ],
  waypoints: [
    {
      id: 'wp_stage_center',
      zone: 'stage',
      position: [0, 0, 0.08],
      facingYawRad: 0,
      posture: 'stand',
    },
    {
      id: 'wp_desk_front',
      zone: 'desk',
      position: [0.28, 0, -0.68],
      facingYawRad: Math.PI,
      posture: 'stand',
    },
    {
      id: 'wp_desk_seat',
      zone: 'desk',
      position: [0.28, 0, -0.84],
      facingYawRad: Math.PI,
      seatHeightY: 0.46,
      posture: 'sit',
    },
    {
      id: 'wp_sofa_front',
      zone: 'sofa',
      position: [-0.74, 0, 0.34],
      facingYawRad: -Math.PI / 2,
      posture: 'stand',
    },
    {
      id: 'wp_sofa_seat',
      zone: 'sofa',
      position: [-1.18, 0, 0.34],
      facingYawRad: Math.PI / 2,
      seatHeightY: 0.42,
      posture: 'sit',
    },
    {
      id: 'wp_window_stand',
      zone: 'window',
      position: [-1.14, 0, -1.12],
      facingYawRad: Math.PI,
      posture: 'stand',
    },
  ],
  edges: [
    { from: 'wp_stage_center', to: 'wp_desk_front', speedScale: 1 },
    { from: 'wp_desk_front', to: 'wp_desk_seat', speedScale: 0.7 },
    { from: 'wp_stage_center', to: 'wp_sofa_front', speedScale: 1 },
    { from: 'wp_sofa_front', to: 'wp_sofa_seat', speedScale: 0.7 },
    { from: 'wp_stage_center', to: 'wp_window_stand', speedScale: 1 },
    { from: 'wp_desk_front', to: 'wp_window_stand', speedScale: 1 },
  ],
  obstacles: [
    { id: 'obs_desk', minX: -0.62, maxX: 1.18, minZ: -1.68, maxZ: -0.94 },
    { id: 'obs_sofa', minX: -1.78, maxX: -0.86, minZ: -0.32, maxZ: 1.04 },
    { id: 'obs_cat_tower', minX: -2.36, maxX: -1.66, minZ: -1.32, maxZ: -0.44 },
  ],
  props: [
    {
      id: 'desk_lamp',
      label: '星芒玻璃台灯',
      zone: 'desk',
      position: [-0.36, 0.9, -1.3],
      interactionRadiusM: 0.24,
      standWaypointId: 'wp_desk_front',
    },
    {
      id: 'retro_monitor',
      label: '三联屏与像素猫全息',
      zone: 'desk',
      position: [0.24, 1.06, -1.44],
      interactionRadiusM: 0.36,
      standWaypointId: 'wp_desk_front',
    },
    {
      id: 'neon_switch',
      label: '门禁霓虹开关',
      zone: 'desk',
      position: [2.32, 1.18, -0.34],
      interactionRadiusM: 0.24,
      standWaypointId: 'wp_desk_front',
    },
    {
      id: 'window_sill',
      label: '极光斜顶落地窗',
      zone: 'window',
      position: [-1.26, 1.54, -1.78],
      interactionRadiusM: 0.62,
      standWaypointId: 'wp_window_stand',
    },
    {
      id: 'sofa_cushion',
      label: '猫耳丝绒沙发',
      zone: 'sofa',
      position: [-1.24, 0.56, 0.34],
      interactionRadiusM: 0.56,
      standWaypointId: 'wp_sofa_seat',
    },
    {
      id: 'projection_wall',
      label: '门侧全息音律屏',
      zone: 'sofa',
      position: [2.32, 1.48, 0.56],
      interactionRadiusM: 0.68,
      standWaypointId: 'wp_sofa_seat',
    },
  ],
  neonThemes: ['cream_daily', 'sakura_glow', 'ice_focus', 'party_pulse'],
  projectionSlot: {
    position: [2.32, 1.48, 0.56],
    width: 1.36,
    height: 0.78,
    facingYawRad: -Math.PI / 2,
  },
  decorativePropSlotPaths: [],
};

export const RoomInteractionKindSchema = z.enum([
  'camera_reflex',
  'prop_toggle',
  'poke',
  'stage_easter_egg',
  'visit_reunion',
]);
export type RoomInteractionKind = z.infer<typeof RoomInteractionKindSchema>;

export const RoomInteractionDeliveryModeSchema = z.enum([
  'silent_remember',
  'reply_in_room',
]);
export type RoomInteractionDeliveryMode = z.infer<typeof RoomInteractionDeliveryModeSchema>;

export const RoomInteractionPayloadSchema = z.object({
  clientEventId: z.string().min(1).max(120),
  interactionKind: RoomInteractionKindSchema,
  zone: RoomZoneIdSchema,
  propId: RoomPropIdSchema.optional(),
  escalationLevel: z.number().int().min(0).max(5).default(0),
  count: z.number().int().min(1).max(100).default(1),
  deliveryMode: RoomInteractionDeliveryModeSchema.default('silent_remember'),
  summary: z.string().min(1).max(320),
});
export type RoomInteractionPayload = z.infer<typeof RoomInteractionPayloadSchema>;

export const StageActivitySchema = z.object({
  active: z.boolean(),
  clipName: z.string().min(1).optional(),
  audioTimeSec: z.number().nonnegative().optional(),
  beatPulse: z.number().min(0).max(1).default(0),
});
export type StageActivity = z.infer<typeof StageActivitySchema>;

export const DeskBriefDiaryEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  title: z.string().min(1).max(120),
  excerpt: z.string().max(400),
});
export type DeskBriefDiaryEntry = z.infer<typeof DeskBriefDiaryEntrySchema>;

export const DeskBriefNoteEntrySchema = z.object({
  slug: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  tags: z.array(z.string().max(40)).max(10),
  summary: z.string().max(240),
  updatedAt: z.string().datetime(),
});
export type DeskBriefNoteEntry = z.infer<typeof DeskBriefNoteEntrySchema>;

export const DeskBriefResponseSchema = z.object({
  diaries: z.array(DeskBriefDiaryEntrySchema).max(3),
  notes: z.array(DeskBriefNoteEntrySchema).max(5),
  pendingApprovalCount: z.number().int().nonnegative(),
  ambientState: RoomAmbientStateSchema,
  weatherState: RoomWeatherStateSchema.nullable().optional(),
  generatedAt: z.string().datetime(),
});
export type DeskBriefResponse = z.infer<typeof DeskBriefResponseSchema>;
