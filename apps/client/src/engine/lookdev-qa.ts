export {
  clampAnimationTimeScale,
  computeFovCompensatedDistance,
  computeTurntableLightPosition,
  computeTurntableLightPositionInto,
  createDefaultLookDevQaState,
  DEFAULT_LOOKDEV_QA_STATE,
  LOOKDEV_LIGHTING_MATRIX,
  PORTRAIT_BASE_FOV_DEG,
  TONE_MAPPING_EXPOSURE,
  type LookDevFovPreset,
  type LookDevLightingConfig,
  type LookDevLightingPreset,
  type LookDevToneMappingMode,
  type LookDevViewMode,
  type MutableVec3Like,
} from '@neeko/rendering-core';

export type RoomLook = 'original' | 'cream' | 'neon' | 'sunset';
export type LookDevQaState = import('@neeko/rendering-core').LookDevQaState & {
  roomLook?: RoomLook;
};
