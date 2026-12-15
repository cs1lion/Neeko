import {
  parseRenderingProfile,
  type LookDevLightingPreset,
  type RenderingProfile,
} from '@neeko/rendering-core';

export const LIGHTING_PRESETS_STORAGE_KEY = 'neeko.rendering-lab.lighting-presets.v1';
export const PROFILE_SLOTS_STORAGE_KEY = 'neeko.rendering-lab.profile-slots.v1';
export const MAX_SAVED_ITEMS = 8;

export interface SavedLightingPreset {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly lightingPreset: LookDevLightingPreset;
  readonly lighting: RenderingProfile['lighting'];
  readonly faceReceiveShadow: boolean;
}

export interface SavedProfileSlot {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly profile: RenderingProfile;
}

export function createLocalId(prefix: string): string {
  const cryptoObj = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (cryptoObj?.randomUUID) return `${prefix}_${cryptoObj.randomUUID().slice(0, 8)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidLighting(value: unknown): value is RenderingProfile['lighting'] {
  if (!value || typeof value !== 'object') return false;
  const lighting = value as Record<string, unknown>;
  const key = lighting.keyLight as Record<string, unknown> | undefined;
  const rim = lighting.rimLight as Record<string, unknown> | undefined;
  const ambient = lighting.ambient as Record<string, unknown> | undefined;
  const ibl = lighting.ibl as Record<string, unknown> | undefined;
  return Boolean(
    key &&
      isFiniteNumber(key.azimuthDeg) &&
      isFiniteNumber(key.elevationDeg) &&
      isFiniteNumber(key.intensity) &&
      typeof key.colorHex === 'string' &&
      rim &&
      isFiniteNumber(rim.intensity) &&
      typeof rim.colorHex === 'string' &&
      ambient &&
      isFiniteNumber(ambient.intensity) &&
      typeof ambient.colorHex === 'string' &&
      ibl &&
      typeof ibl.enabled === 'boolean' &&
      isFiniteNumber(ibl.intensity),
  );
}

const LIGHTING_PRESET_IDS: readonly LookDevLightingPreset[] = [
  'default',
  'studio',
  'sunset_room',
  'night_lamp',
];

function normalizeLightingPreset(value: unknown): LookDevLightingPreset {
  return typeof value === 'string' && (LIGHTING_PRESET_IDS as readonly string[]).includes(value)
    ? (value as LookDevLightingPreset)
    : 'default';
}

export function createSavedLightingPreset(
  name: string,
  lighting: RenderingProfile['lighting'],
  faceReceiveShadow: boolean,
  options: { id?: string; savedAt?: string; lightingPreset?: LookDevLightingPreset } = {},
): SavedLightingPreset {
  return {
    id: options.id ?? createLocalId('light'),
    name: name.trim() || '未命名灯光',
    savedAt: options.savedAt ?? new Date().toISOString(),
    lightingPreset: normalizeLightingPreset(options.lightingPreset),
    lighting: JSON.parse(JSON.stringify(lighting)) as RenderingProfile['lighting'],
    faceReceiveShadow,
  };
}

/** Parses persisted lighting presets defensively; malformed entries are dropped. */
export function parseLightingPresetList(raw: string | null | undefined): SavedLightingPreset[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: SavedLightingPreset[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.id !== 'string' ||
      !rec.id ||
      typeof rec.name !== 'string' ||
      typeof rec.savedAt !== 'string' ||
      !isValidLighting(rec.lighting)
    ) {
      continue;
    }
    const lighting = JSON.parse(JSON.stringify(rec.lighting)) as RenderingProfile['lighting'];
    out.push({
      id: rec.id,
      name: rec.name,
      savedAt: rec.savedAt,
      lightingPreset: normalizeLightingPreset(rec.lightingPreset),
      lighting,
      faceReceiveShadow: rec.faceReceiveShadow !== false,
    });
  }
  return out.slice(-MAX_SAVED_ITEMS);
}

export function serializeLightingPresetList(list: readonly SavedLightingPreset[]): string {
  return JSON.stringify(list.slice(-MAX_SAVED_ITEMS));
}

export function appendLightingPreset(
  list: readonly SavedLightingPreset[],
  preset: SavedLightingPreset,
): SavedLightingPreset[] {
  return [...list.filter((item) => item.id !== preset.id), preset].slice(-MAX_SAVED_ITEMS);
}

export function createSavedProfileSlot(
  profile: RenderingProfile,
  options: { id?: string; name?: string; savedAt?: string } = {},
): SavedProfileSlot {
  const validated = parseRenderingProfile(profile);
  return {
    id: options.id ?? createLocalId('profile'),
    name: (options.name ?? validated.name ?? 'profile').trim() || 'profile',
    savedAt: options.savedAt ?? new Date().toISOString(),
    profile: validated,
  };
}

/** Parses persisted profile slots; each profile is re-validated through the v1.0 schema. */
export function parseProfileSlotList(raw: string | null | undefined): SavedProfileSlot[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: SavedProfileSlot[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id || typeof rec.name !== 'string') continue;
    try {
      const profile = parseRenderingProfile(rec.profile);
      out.push({
        id: rec.id,
        name: rec.name,
        savedAt: typeof rec.savedAt === 'string' ? rec.savedAt : '',
        profile,
      });
    } catch {
      // Drop invalid profile slots instead of breaking the whole list.
    }
  }
  return out.slice(-MAX_SAVED_ITEMS);
}

export function serializeProfileSlotList(list: readonly SavedProfileSlot[]): string {
  return JSON.stringify(list.slice(-MAX_SAVED_ITEMS));
}

export function appendProfileSlot(
  list: readonly SavedProfileSlot[],
  slot: SavedProfileSlot,
): SavedProfileSlot[] {
  return [...list.filter((item) => item.id !== slot.id), slot].slice(-MAX_SAVED_ITEMS);
}

export function readStorageItem(key: string): string | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageItem(key: string, value: string): boolean {
  try {
    if (typeof globalThis.localStorage === 'undefined') return false;
    globalThis.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
