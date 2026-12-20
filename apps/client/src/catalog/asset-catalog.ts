import { LIVE2D_ASSET_SETS, type Live2DAssetSet } from '@neeko/live2d';
import {
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  NEEKO_G4_ANIME_PROFILE,
  NEEKO_G7_ANIME_PROFILE,
  type RenderingProfile,
} from '@neeko/rendering-core';
import type { BaseMotionSlot } from '../engine/types.js';
import type { ClientRenderingProfileId } from '../scene/scene-bridge.js';
import type { LoadedVrmaLibrary, VrmaManifest } from '../scene/vrma-loader.js';

export type AssetAvailability = 'unknown' | 'available' | 'missing';

export interface VrmCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly url: string;
  readonly filename: string;
  readonly sizeMb: number | null;
  readonly downloadCommand?: string;
  readonly source: 'manifest' | 'sample' | 'local';
}

export interface LocalVrmEntry {
  readonly id: string;
  readonly label: string;
  readonly file: File;
  readonly sizeMb: number;
}

export interface Live2DSetCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly shortCode: string;
  readonly assetBaseUrl: string;
  readonly character: string;
}

export interface DynamicSwitchOption {
  readonly id: string;
  readonly label: string;
  readonly isCustom?: boolean;
}

export interface RenderingProfileCatalogItem {
  readonly id: ClientRenderingProfileId;
  readonly label: string;
  readonly toastText: string;
  readonly profile: RenderingProfile;
}

export const RENDERING_PROFILE_CATALOG: readonly RenderingProfileCatalogItem[] = [
  {
    id: 'g7_anime',
    label: 'G7 顶配 (ACES)',
    toastText: '已启用 G7 顶配二游材质与眉睫透视 (ACES)',
    profile: NEEKO_G7_ANIME_PROFILE,
  },
  {
    id: 'g4_anime',
    label: 'G4 终版 (ACES)',
    toastText: '已启用 G4 终版材质与眼面着色 (ACES)',
    profile: NEEKO_G4_ANIME_PROFILE,
  },
  {
    id: 'anime_v1_aces',
    label: 'Anime v1 (ACES)',
    toastText: '已启用 Anime v1 冠军材质光照 (ACES)',
    profile: NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  },
  {
    id: 'anime_v1_agx',
    label: 'Anime v1 (AgX)',
    toastText: '已启用 Anime v1 兼容材质光照 (AgX)',
    profile: NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  },
  {
    id: 'baseline',
    label: '基线 (AgX)',
    toastText: '已切回基线渲染管线 (AgX)',
    profile: NEEKO_BASELINE_PROFILE,
  },
];

export function resolveRenderingProfileCatalogItem(
  id: ClientRenderingProfileId,
): RenderingProfileCatalogItem {
  return (
    RENDERING_PROFILE_CATALOG.find((item) => item.id === id) ??
    RENDERING_PROFILE_CATALOG[0]!
  );
}

export const FALLBACK_VRM_CATALOG: readonly VrmCatalogEntry[] = [
  {
    id: 'v3',
    label: 'Neeko v3 (Cream Celestial Cat-Girl)',
    shortLabel: 'Neeko v3（默认）',
    filename: 'neeko_v3.vrm',
    url: '/models/neeko_v3.vrm',
    sizeMb: 23.4,
    downloadCommand: 'pnpm assets:vrm',
    source: 'manifest',
  },
  {
    id: 'g7',
    label: 'G7 经典 (Neeko_Devil_Catgirl)',
    shortLabel: 'G7 经典',
    filename: 'neeko_g4_v2.vrm',
    url: '/models/neeko_g4_v2.vrm',
    sizeMb: 23.4,
    downloadCommand: 'pnpm assets:vrm --set g7',
    source: 'manifest',
  },
];

export const SAMPLE_VRM_ENTRY: VrmCatalogEntry = {
  id: 'sample',
  label: '标准二次元样模 (sample_anime.vrm)',
  shortLabel: '标准样模',
  filename: 'sample_anime.vrm',
  url: '/models/sample_anime.vrm',
  sizeMb: null,
  source: 'sample',
};

export function deriveShortCode(id: string, label: string): string {
  const lower = id.trim().toLowerCase();
  if (lower === 'v3') return 'v3';
  if (lower === 'classic-v2' || lower === 'v2') return 'v2';
  const versionMatch = lower.match(/v\d+(?:\.\d+)?/);
  if (versionMatch) return versionMatch[0];
  const compact = label.trim().slice(0, 3);
  return compact || id.slice(0, 3);
}

function toLive2DCatalogEntry(raw: {
  id: string;
  label: string;
  assetBaseUrl: string;
  character: string;
}): Live2DSetCatalogEntry {
  return {
    id: raw.id,
    label: raw.label,
    shortCode: deriveShortCode(raw.id, raw.label),
    assetBaseUrl: raw.assetBaseUrl,
    character: raw.character,
  };
}

export const FALLBACK_LIVE2D_SETS: readonly Live2DSetCatalogEntry[] =
  LIVE2D_ASSET_SETS.map((item: Live2DAssetSet) => toLive2DCatalogEntry(item));

/**
 * Pure parser for `/models/vrm-manifest.json`.
 * Keeps valid entries in manifest order, deduplicates by id, and appends the built-in
 * sample model entry when not already listed so every local 3D model is discoverable.
 */
export function parseVrmManifest(raw: unknown): {
  readonly defaultId: string;
  readonly entries: readonly VrmCatalogEntry[];
} {
  const seen = new Set<string>();
  const entries: VrmCatalogEntry[] = [];
  let defaultId = 'v3';

  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.default === 'string' && obj.default.trim().length > 0) {
      defaultId = obj.default.trim();
    }
    if (Array.isArray(obj.models)) {
      for (const item of obj.models) {
        if (typeof item !== 'object' || item === null) continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        const url = typeof rec.url === 'string' ? rec.url.trim() : '';
        if (!id || !url || seen.has(id)) continue;
        seen.add(id);
        const filename =
          typeof rec.filename === 'string' && rec.filename.trim().length > 0
            ? rec.filename.trim()
            : url.split('/').pop() ?? `${id}.vrm`;
        const label =
          typeof rec.label === 'string' && rec.label.trim().length > 0
            ? rec.label.trim()
            : id;
        const shortLabel =
          typeof rec.shortLabel === 'string' && rec.shortLabel.trim().length > 0
            ? rec.shortLabel.trim()
            : label;
        const sizeMb =
          typeof rec.sizeMb === 'number' && Number.isFinite(rec.sizeMb) && rec.sizeMb > 0
            ? rec.sizeMb
            : typeof rec.bytes === 'number' && Number.isFinite(rec.bytes) && rec.bytes > 0
              ? Math.round((rec.bytes / (1024 * 1024)) * 10) / 10
              : null;
        const downloadCommand =
          typeof rec.downloadCommand === 'string' && rec.downloadCommand.trim().length > 0
            ? rec.downloadCommand.trim()
            : undefined;
        entries.push({
          id,
          label,
          shortLabel,
          url,
          filename,
          sizeMb,
          downloadCommand,
          source: 'manifest',
        });
      }
    }
  }

  const baseEntries = entries.length > 0 ? entries : [...FALLBACK_VRM_CATALOG];
  if (!baseEntries.some((item) => item.id === SAMPLE_VRM_ENTRY.id)) {
    baseEntries.push(SAMPLE_VRM_ENTRY);
  }
  const resolvedDefault = baseEntries.some((item) => item.id === defaultId)
    ? defaultId
    : baseEntries[0]!.id;

  return {
    defaultId: resolvedDefault,
    entries: baseEntries,
  };
}

/**
 * Pure parser for `/neeko-assets/sets.json`.
 * Discovers any newly added Live2D character set automatically while falling back
 * cleanly to bundled sets when offline or malformed.
 */
export function parseLive2DSetManifest(raw: unknown): {
  readonly defaultId: string;
  readonly sets: readonly Live2DSetCatalogEntry[];
} {
  const seen = new Set<string>();
  const sets: Live2DSetCatalogEntry[] = [];
  let defaultId = 'v3';

  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.default === 'string' && obj.default.trim().length > 0) {
      defaultId = obj.default.trim();
    }
    if (Array.isArray(obj.sets)) {
      for (const item of obj.sets) {
        if (typeof item !== 'object' || item === null) continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        const assetBaseUrl =
          typeof rec.assetBaseUrl === 'string' ? rec.assetBaseUrl.trim() : '';
        if (!id || !assetBaseUrl || seen.has(id)) continue;
        seen.add(id);
        const label =
          typeof rec.label === 'string' && rec.label.trim().length > 0
            ? rec.label.trim()
            : id;
        const character =
          typeof rec.character === 'string' && rec.character.trim().length > 0
            ? rec.character.trim()
            : label;
        sets.push(toLive2DCatalogEntry({ id, label, assetBaseUrl, character }));
      }
    }
  }

  const resolvedSets = sets.length > 0 ? sets : FALLBACK_LIVE2D_SETS;
  const resolvedDefault = resolvedSets.some((item) => item.id === defaultId)
    ? defaultId
    : resolvedSets[0]!.id;

  return {
    defaultId: resolvedDefault,
    sets: resolvedSets,
  };
}

export async function loadVrmCatalog(
  manifestUrl = '/models/vrm-manifest.json',
): Promise<{ readonly defaultId: string; readonly entries: readonly VrmCatalogEntry[] }> {
  try {
    const res = await fetch(manifestUrl, { cache: 'no-cache' });
    if (!res.ok) return parseVrmManifest(null);
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!ct.includes('json')) return parseVrmManifest(null);
    return parseVrmManifest(await res.json());
  } catch {
    return parseVrmManifest(null);
  }
}

export async function loadLive2DSetCatalog(
  manifestUrl = '/neeko-assets/sets.json',
): Promise<{ readonly defaultId: string; readonly sets: readonly Live2DSetCatalogEntry[] }> {
  try {
    const res = await fetch(manifestUrl, { cache: 'no-cache' });
    if (!res.ok) return parseLive2DSetManifest(null);
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!ct.includes('json')) return parseLive2DSetManifest(null);
    return parseLive2DSetManifest(await res.json());
  } catch {
    return parseLive2DSetManifest(null);
  }
}

export async function probeBinaryAssetAvailability(url: string): Promise<AssetAvailability> {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
    if (!res.ok) return 'missing';
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    return contentType.includes('text/html') ? 'missing' : 'available';
  } catch {
    return 'missing';
  }
}

const KNOWN_DANCE_LABELS: Readonly<Record<string, string>> = {
  dance_gokuraku: '极乐净土',
  dance_wavefile: 'WAVEFILE',
};

const KNOWN_MOTION_LABELS: Readonly<Record<BaseMotionSlot, string>> = {
  idle: '自动待机',
  walk: '散步走动',
  sit_idle: '工位坐姿',
  wave: '招手',
  stretch: '伸懒腰',
  hands_on_hips: '叉腰',
  trip_recover: '绊倒扶箍',
  peek: '探头偷看',
  thinking_chin: '托腮思考',
  typing_desk: '工位敲码',
  adjust_glasses: '推眼镜',
  shy_fidget: '害羞晃肩',
  cheer_jump: '欢呼雀跃',
  sleepy_nod: '犯困点头',
  head_pat_happy: '摸头开心',
  cheek_poke_shy: '戳脸害羞',
  eureka_point: '灵光一闪',
  cat_ear_pose: '猫耳招牌',
  look_away_shy: '害羞撇眼',
  arms_cross_pout: '抱胸嘟嘴',
  facepalm_sigh: '扶额叹气',
  lean_forward_curious: '好奇前倾',
  nod_fast_twice: '连点两头',
  shoulder_shrug: '耸肩无奈',
  cover_mouth_laugh: '掩嘴轻笑',
  rub_eye_sleepy: '揉眼犯困',
  head_tilt_confused: '歪头疑惑',
  small_fist_pump: '小拳打气',
  wave_dismissive: '摆手婉拒',
  hand_on_chest: '轻抚胸口',
  idle_relaxed_shift: '放松换重心',
  sit_chin_rest: '坐姿托腮',
  hair_tuck_shy: '轻挽碎发',
  stretch_desk: '工位伸展',
  drink_sip: '抿一口水',
  sigh_relax: '轻叹放松',
  listen_head_tilt: '侧耳倾听',
  read_note_nod: '看纸条点头',
  tilt_head_curious: '好奇歪头',
  stage_perform: '舞台演出',
};

const BUILTIN_MOTION_SLOT_SET = new Set<string>(Object.keys(KNOWN_MOTION_LABELS));

export function formatClipDisplayLabel(clipId: string): string {
  const known = KNOWN_DANCE_LABELS[clipId];
  if (known) return known;
  return clipId
    .replace(/^dance_/i, '')
    .replace(/[_-]+/g, ' ')
    .trim() || clipId;
}

/**
 * Dynamically builds the Stage Dance / custom VRMA list from both `/animations/manifest.json`
 * (`stagePerformances`) AND any loaded / user-dropped `.vrma` clips in `vrmaLibrary`.
 */
export function buildDynamicStageDanceOptions(
  vrmaLibrary: LoadedVrmaLibrary | null,
  manifestStagePerformances: readonly string[] = [],
): readonly DynamicSwitchOption[] {
  if (!vrmaLibrary || vrmaLibrary.animations.size === 0) return [];
  const manifestSet = new Set(
    manifestStagePerformances.map((name) => name.replace(/\.vrma$/i, '')),
  );
  const options: DynamicSwitchOption[] = [];
  const seen = new Set<string>();

  for (const key of vrmaLibrary.animations.keys()) {
    if (seen.has(key)) continue;
    const isManifestDance = manifestSet.has(key) || key.startsWith('dance_');
    const isCustomClip = !BUILTIN_MOTION_SLOT_SET.has(key) && !isManifestDance;
    if (!isManifestDance && !isCustomClip) continue;
    seen.add(key);
    options.push({
      id: key,
      label: formatClipDisplayLabel(key),
      isCustom: isCustomClip,
    });
  }

  return options;
}

const DEFAULT_PREVIEW_SLOTS: readonly BaseMotionSlot[] = [
  'idle',
  'wave',
  'stretch',
  'hands_on_hips',
  'trip_recover',
  'peek',
  'thinking_chin',
  'typing_desk',
  'adjust_glasses',
  'shy_fidget',
  'cheer_jump',
  'sleepy_nod',
];

/**
 * Dynamically builds the 3D motion preview list by combining core preview slots with
 * every additional slot loaded from `/animations/manifest.json`.
 */
export function buildDynamicMotionSlotOptions(
  vrmaLibrary: LoadedVrmaLibrary | null,
  manifest: VrmaManifest | null = null,
): ReadonlyArray<{ readonly id: BaseMotionSlot; readonly label: string; readonly loaded: boolean }> {
  const ordered: BaseMotionSlot[] = [...DEFAULT_PREVIEW_SLOTS];
  const seen = new Set<BaseMotionSlot>(ordered);

  const addIfSlot = (key: string) => {
    if (key === 'stage_perform') return;
    if (BUILTIN_MOTION_SLOT_SET.has(key)) {
      const slot = key as BaseMotionSlot;
      if (!seen.has(slot)) {
        seen.add(slot);
        ordered.push(slot);
      }
    }
  };

  if (manifest) {
    for (const key of Object.keys(manifest.slots)) {
      addIfSlot(key);
    }
  }
  if (vrmaLibrary) {
    for (const key of vrmaLibrary.animations.keys()) {
      addIfSlot(key);
    }
  }

  return ordered.map((slot) => ({
    id: slot,
    label: KNOWN_MOTION_LABELS[slot] ?? slot,
    loaded: slot === 'idle' || Boolean(vrmaLibrary?.animations.has(slot)),
  }));
}
