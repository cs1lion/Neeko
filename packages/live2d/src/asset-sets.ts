/**
 * Bundled 2D Live2D character asset sets. `apps/client/public/neeko-assets/sets.json`
 * mirrors this catalog for scripts/onboarding; a unit test keeps the two in sync.
 */
export type Live2DAssetSetId = 'v3' | 'classic-v2';

export interface Live2DAssetSet {
  readonly id: Live2DAssetSetId;
  readonly label: string;
  readonly assetBaseUrl: string;
  readonly character: string;
}

export const LIVE2D_ASSET_SETS: readonly Live2DAssetSet[] = [
  {
    id: 'v3',
    label: 'Neeko v3',
    assetBaseUrl: '/neeko-assets/v3',
    character: 'Neeko v3 (Cream Celestial Cat-Girl)',
  },
  {
    id: 'classic-v2',
    label: '经典 v2',
    assetBaseUrl: '/neeko-assets/classic-v2',
    character: 'Neeko',
  },
];

export const DEFAULT_LIVE2D_SET_ID: Live2DAssetSetId = 'v3';

export function normalizeLive2DSetId(raw: string | null | undefined): Live2DAssetSetId | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'v3' || normalized === 'new' || normalized === 'latest') return 'v3';
  if (
    normalized === 'classic-v2' ||
    normalized === 'classic' ||
    normalized === 'v2' ||
    normalized === 'old'
  ) {
    return 'classic-v2';
  }
  return null;
}

export function resolveLive2DSet(id?: string | null): Live2DAssetSet {
  const normalized = normalizeLive2DSetId(id) ?? DEFAULT_LIVE2D_SET_ID;
  return LIVE2D_ASSET_SETS.find((set) => set.id === normalized) ?? LIVE2D_ASSET_SETS[0]!;
}