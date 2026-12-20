import type { ClientRenderingProfileId } from '../scene/scene-bridge.js';

export interface StudioPreferences {
  /** Whether Neeko autonomously wanders between loft zones in 3D mode. */
  readonly autonomousRoam: boolean;
  /** Global speaker mute (applies to both TTS voice and room foley audio). */
  readonly audioMuted: boolean;
  /** Global speaker volume in [0, 1]. */
  readonly audioVolume: number;
  /** Selected 3D rendering profile id. */
  readonly renderingProfileId: ClientRenderingProfileId;
  /** Custom or built-in Live2D asset set id (supports dynamic manifest entries). */
  readonly live2dSetId: string | null;
  /** Selected 3D VRM catalog model id (supports dynamic manifest entries). */
  readonly activeVrmModelId: string | null;
}

export const DEFAULT_STUDIO_PREFERENCES: StudioPreferences = {
  autonomousRoam: true,
  audioMuted: false,
  audioVolume: 1,
  renderingProfileId: 'g7_anime',
  live2dSetId: null,
  activeVrmModelId: null,
};

const STORAGE_KEY = 'neeko.client.studioPrefs.v1';

const VALID_RENDERING_PROFILES: ReadonlySet<string> = new Set([
  'baseline',
  'anime_v1_aces',
  'anime_v1_agx',
  'g4_anime',
  'g7_anime',
]);

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sanitizeOptionalId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}

function sanitizeVolume(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_STUDIO_PREFERENCES.audioVolume;
  }
  return Math.round(clamp(raw, 0, 1) * 100) / 100;
}

function sanitizeRenderingProfileId(raw: unknown): ClientRenderingProfileId {
  if (typeof raw === 'string' && VALID_RENDERING_PROFILES.has(raw)) {
    return raw as ClientRenderingProfileId;
  }
  return DEFAULT_STUDIO_PREFERENCES.renderingProfileId;
}

export function sanitizeStudioPreferences(raw: unknown): StudioPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_STUDIO_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  return {
    autonomousRoam:
      typeof obj.autonomousRoam === 'boolean'
        ? obj.autonomousRoam
        : DEFAULT_STUDIO_PREFERENCES.autonomousRoam,
    audioMuted:
      typeof obj.audioMuted === 'boolean'
        ? obj.audioMuted
        : DEFAULT_STUDIO_PREFERENCES.audioMuted,
    audioVolume: sanitizeVolume(obj.audioVolume),
    renderingProfileId: sanitizeRenderingProfileId(obj.renderingProfileId),
    live2dSetId: sanitizeOptionalId(obj.live2dSetId),
    activeVrmModelId: sanitizeOptionalId(obj.activeVrmModelId),
  };
}

export function loadStudioPreferences(storage?: Pick<Storage, 'getItem'> | null): StudioPreferences {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    const raw = store?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STUDIO_PREFERENCES };
    return sanitizeStudioPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_STUDIO_PREFERENCES };
  }
}

export function saveStudioPreferences(
  prefs: StudioPreferences,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!store) return;
    store.setItem(STORAGE_KEY, JSON.stringify(sanitizeStudioPreferences(prefs)));
  } catch {
    // Ignore storage quota or Safari private-mode restrictions
  }
}

export function resolveEffectiveOutputGain(muted: boolean, volume: number): number {
  if (muted) return 0;
  return sanitizeVolume(volume);
}
