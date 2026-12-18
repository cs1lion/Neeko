// Entry exports for @neeko/client (Phase 2: mobile-first iOS 3D VRM PWA room)
export const CLIENT_APP_VERSION = '0.2.0' as const;
export * from './engine/index.js';
export { NeekoCanvas } from './scene/NeekoCanvas.js';
export { NEEKO_G7_ANIME_PROFILE } from '@neeko/rendering-core';
export {
  createSceneBridge,
  syncVoiceLipSyncInputs,
  type SceneBridge,
  type TelemetrySnapshot,
} from './scene/scene-bridge.js';
export {
  tryLoadDefaultVrm,
  disposeLoadedVrm,
  type LoadedVrmAsset,
} from './scene/vrm-loader.js';
export {
  loadVrmaLibrary,
  type LoadedVrmaLibrary,
} from './scene/vrma-loader.js';
export { MfccLipSyncAnalyzer } from './audio/mfcc-lipsync.js';
export { FoleySoundBank, type FoleyCategory } from './audio/foley-bank.js';
export { FoleyDirector } from './audio/foley-director.js';
export * from './session/body-realizer.js';
export * from './session/vrm-body-realizer.js';
export * from './session/scene-bridge-port.js';
