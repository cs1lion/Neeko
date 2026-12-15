import { describe, expect, it } from 'vitest';
import {
  buildMaterialInspectorRows,
  diffRenderingProfiles,
  formatOutlineWidthMm,
  normalizeMaterialBaseName,
  type MaterialInspectorSourceRow,
} from '../material-inspector.js';

const baseRow: MaterialInspectorSourceRow = {
  name: 'Neeko_Jacket_Upper',
  kind: 'mtoon',
  isOutline: false,
  alphaMode: 'OPAQUE',
  doubleSided: true,
  hasNormalMap: true,
  hasMatcap: false,
  textureSlots: ['map', 'normalMap', 'shadeMultiplyTexture'],
  outlineWidthMode: 'worldCoordinates',
  outlineWidthFactor: 0.0011,
  shadingShiftFactor: -0.02,
  shadingToonyFactor: 0.85,
  giEqualizationFactor: 0.74,
};

const outlineRow: MaterialInspectorSourceRow = {
  ...baseRow,
  name: 'Neeko_Jacket_Upper (Outline)',
  isOutline: true,
  textureSlots: ['map', 'normalMap'],
  outlineWidthFactor: 0.0011,
};

describe('material inspector helpers', () => {
  it('normalizes base material names and converts outline width to mm', () => {
    expect(normalizeMaterialBaseName('Neeko_Jacket_Upper (Outline)')).toBe('Neeko_Jacket_Upper');
    expect(normalizeMaterialBaseName('Mat_Sclera')).toBe('Mat_Sclera');
    expect(formatOutlineWidthMm('worldCoordinates', 0.0011)).toBe(1.1);
    expect(formatOutlineWidthMm('worldCoordinates', 0.00078)).toBe(0.78);
    expect(formatOutlineWidthMm('none', 0.001)).toBeNull();
    expect(formatOutlineWidthMm('screenCoordinates', 0.5)).toBeNull();
    expect(formatOutlineWidthMm('worldCoordinates', 0)).toBeNull();
  });

  it('deduplicates base + outline slots into one row while keeping merged facts', () => {
    const solidRow: MaterialInspectorSourceRow = {
      name: 'Mat_Pupil',
      kind: 'mtoon',
      isOutline: false,
      alphaMode: 'OPAQUE',
      doubleSided: true,
      hasNormalMap: false,
      hasMatcap: false,
      textureSlots: [],
      outlineWidthMode: 'none',
      outlineWidthFactor: 0,
      shadingShiftFactor: 0,
      shadingToonyFactor: 0.98,
      giEqualizationFactor: 0.88,
    };
    const rows = buildMaterialInspectorRows([baseRow, outlineRow, solidRow]);
    expect(rows).toHaveLength(2);

    const jacket = rows.find((r) => r.baseName === 'Neeko_Jacket_Upper')!;
    expect(jacket.variantCount).toBe(2);
    expect(jacket.hasOutline).toBe(true);
    expect(jacket.outlineWidthMm).toBe(1.1);
    expect(jacket.outlineSummary).toBe('1.10 mm');
    expect(jacket.textureSlots).toEqual(['map', 'normalMap', 'shadeMultiplyTexture']);
    expect(jacket.featureBadges).toEqual(['2S', 'NRM', 'OL']);
    expect(jacket.mtoonSummary).toBe('s-0.02 t0.85 g0.74');
    expect(jacket.shadingShiftFactor).toBeCloseTo(-0.02, 6);
    expect(jacket.tooltip).toContain('槽位变体: 2');

    const pupil = rows.find((r) => r.baseName === 'Mat_Pupil')!;
    expect(pupil.variantCount).toBe(1);
    expect(pupil.hasOutline).toBe(false);
    expect(pupil.outlineSummary).toBe('—');
    expect(pupil.featureBadges).toEqual(['2S']);
    expect(pupil.tooltip).toContain('(纯色无贴图)');
  });

  it('handles outline-only lists and unnamed rows without dropping data', () => {
    const rows = buildMaterialInspectorRows([
      { ...outlineRow, name: '' },
      { ...outlineRow, name: 'Lonely (Outline)' },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.baseName).toBe('(unnamed)');
    expect(rows[1]!.baseName).toBe('Lonely');
    expect(rows[1]!.hasOutline).toBe(true);
  });

  it('diffs nested profiles deterministically at leaf level', () => {
    const before = {
      name: 'a',
      lighting: { keyLight: { azimuthDeg: 36, intensity: 1.15 }, ibl: { enabled: true } },
      tags: ['x', 'y'],
    };
    const after = {
      name: 'a',
      lighting: { keyLight: { azimuthDeg: -60, intensity: 1.15 }, ibl: { enabled: false } },
      tags: ['x', 'z'],
      extra: 1,
    };
    const diffs = diffRenderingProfiles(before, after);
    expect(diffs.map((d) => d.path)).toEqual([
      'extra',
      'lighting.ibl.enabled',
      'lighting.keyLight.azimuthDeg',
      'tags[1]',
    ]);
    expect(diffs[0]).toEqual({ path: 'extra', before: '—', after: '1' });
    expect(diffRenderingProfiles(before, before)).toEqual([]);
  });
});
