import { describe, expect, it } from 'vitest';
import type { Live2DSetCatalogEntry, LocalVrmEntry, VrmCatalogEntry } from '../../catalog/asset-catalog.js';
import {
  resolveActiveModelDisplay,
  stripDefaultSuffix,
} from '../ModelSwitcherPopover.js';

const VRM_CATALOG: readonly VrmCatalogEntry[] = [
  {
    id: 'v3',
    label: 'Neeko v3 (Cream Celestial Cat-Girl)',
    shortLabel: 'Neeko v3（默认）',
    filename: 'neeko_v3.vrm',
    url: '/models/neeko_v3.vrm',
    sizeMb: 23.4,
    source: 'manifest',
  },
  {
    id: 'g7',
    label: 'G7 经典 (Neeko_Devil_Catgirl)',
    shortLabel: 'G7 经典',
    filename: 'neeko_g4_v2.vrm',
    url: '/models/neeko_g4_v2.vrm',
    sizeMb: 23.4,
    source: 'manifest',
  },
];

const LIVE2D_SETS: readonly Live2DSetCatalogEntry[] = [
  {
    id: 'v3',
    label: 'Neeko v3 立绘',
    shortCode: 'v3',
    assetBaseUrl: '/neeko-assets/v3',
    character: 'neeko',
  },
  {
    id: 'classic-v2',
    label: '经典 v2 立绘',
    shortCode: 'classic-v2',
    assetBaseUrl: '/neeko-assets/classic-v2',
    character: 'neeko',
  },
];

const LOCAL_ENTRIES: readonly LocalVrmEntry[] = [
  {
    id: 'local-1',
    label: 'MyCustom.vrm',
    file: new File(['vrm'], 'MyCustom.vrm'),
    sizeMb: 12.3,
  },
];

describe('ModelSwitcherPopover helpers', () => {
  it('strips default suffix cleanly', () => {
    expect(stripDefaultSuffix('Neeko v3（默认）')).toBe('Neeko v3');
    expect(stripDefaultSuffix('G7 经典')).toBe('G7 经典');
    expect(stripDefaultSuffix('VRM (默认)')).toBe('VRM');
  });

  it('resolves catalog VRM entry in 3D mode', () => {
    const res = resolveActiveModelDisplay({
      bodyMode: 'vrm3d',
      activeModelPreset: 'neeko',
      activeVrmModelId: 'v3',
      activeLocalVrmId: null,
      vrmCatalog: VRM_CATALOG,
      localVrmEntries: LOCAL_ENTRIES,
      live2dSets: LIVE2D_SETS,
      activeLive2DSetId: 'v3',
    });
    expect(res.shortLabel).toBe('Neeko v3');
    expect(res.fullLabel).toBe('Neeko v3 (Cream Celestial Cat-Girl)');
    expect(res.modeLabel).toBe('3D 角色');
  });

  it('prioritizes active local VRM entry in 3D mode', () => {
    const res = resolveActiveModelDisplay({
      bodyMode: 'vrm3d',
      activeModelPreset: 'neeko',
      activeVrmModelId: 'v3',
      activeLocalVrmId: 'local-1',
      vrmCatalog: VRM_CATALOG,
      localVrmEntries: LOCAL_ENTRIES,
      live2dSets: LIVE2D_SETS,
      activeLive2DSetId: 'v3',
    });
    expect(res.shortLabel).toBe('MyCustom.vrm');
    expect(res.modeLabel).toBe('3D 本地');
  });

  it('resolves built-in sample preset in 3D mode', () => {
    const res = resolveActiveModelDisplay({
      bodyMode: 'vrm3d',
      activeModelPreset: 'sample',
      activeVrmModelId: 'v3',
      activeLocalVrmId: null,
      vrmCatalog: VRM_CATALOG,
      localVrmEntries: [],
      live2dSets: LIVE2D_SETS,
      activeLive2DSetId: 'v3',
    });
    expect(res.shortLabel).toBe('标准样模');
    expect(res.modeLabel).toBe('3D 样模');
  });

  it('resolves active Live2D set in 2D mode', () => {
    const res = resolveActiveModelDisplay({
      bodyMode: 'live2d',
      activeModelPreset: 'neeko',
      activeVrmModelId: 'v3',
      activeLocalVrmId: null,
      vrmCatalog: VRM_CATALOG,
      localVrmEntries: [],
      live2dSets: LIVE2D_SETS,
      activeLive2DSetId: 'classic-v2',
    });
    expect(res.shortLabel).toBe('经典 v2 立绘');
    expect(res.modeLabel).toBe('2D 立绘');
  });
});
