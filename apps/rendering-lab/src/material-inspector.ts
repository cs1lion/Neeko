import type { ClassifiedMaterialKind, MaterialAlphaMode } from '@neeko/rendering-core';

/** Raw per-slot row emitted by the Lab viewport (may contain base + outline clones). */
export interface MaterialInspectorSourceRow {
  readonly name: string;
  readonly kind: ClassifiedMaterialKind;
  readonly isOutline: boolean;
  readonly alphaMode: MaterialAlphaMode;
  readonly doubleSided: boolean;
  readonly hasNormalMap: boolean;
  readonly hasMatcap: boolean;
  readonly textureSlots: readonly string[];
  readonly outlineWidthMode?: string;
  readonly outlineWidthFactor?: number;
  readonly shadingShiftFactor?: number;
  readonly shadingToonyFactor?: number;
  readonly giEqualizationFactor?: number;
}

/** One deduplicated row per named material (base + outline variant merged). */
export interface MaterialInspectorRow {
  readonly name: string;
  readonly baseName: string;
  readonly kind: ClassifiedMaterialKind;
  readonly alphaMode: MaterialAlphaMode;
  readonly doubleSided: boolean;
  readonly hasNormalMap: boolean;
  readonly hasMatcap: boolean;
  readonly hasOutline: boolean;
  readonly variantCount: number;
  readonly outlineWidthMm: number | null;
  readonly shadingShiftFactor: number | null;
  readonly shadingToonyFactor: number | null;
  readonly giEqualizationFactor: number | null;
  readonly textureSlots: readonly string[];
  readonly featureBadges: readonly string[];
  readonly mtoonSummary: string;
  readonly outlineSummary: string;
  readonly tooltip: string;
}

const OUTLINE_SUFFIX = /\s*\(Outline\)\s*$/i;

/** Strips three-vrm's generated ` (Outline)` suffix to recover the base material name. */
export function normalizeMaterialBaseName(name: string): string {
  return name.replace(OUTLINE_SUFFIX, '').trim();
}

/** Converts a MToon worldCoordinates outline factor (meters) into millimeters. */
export function formatOutlineWidthMm(
  mode: string | undefined,
  factor: number | undefined,
): number | null {
  if (mode !== 'worldCoordinates' || typeof factor !== 'number' || !Number.isFinite(factor)) {
    return null;
  }
  if (factor <= 0) return null;
  return Math.round(factor * 1000 * 100) / 100;
}

function formatSigned(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const fixed = value.toFixed(digits);
  return value > 0 ? `+${fixed}` : fixed;
}

/**
 * Collapses runtime material slots (18 base MToon materials + 17 outline clones
 * on the current Neeko asset = 35 rows) into one row per named material while
 * retaining outline/variant facts and MToon parameters.
 */
export function buildMaterialInspectorRows(
  rows: readonly MaterialInspectorSourceRow[],
): MaterialInspectorRow[] {
  interface Accumulator {
    base: MaterialInspectorSourceRow | null;
    first: MaterialInspectorSourceRow;
    variants: number;
    hasOutline: boolean;
    outlineWidthMm: number | null;
    textureSlots: Set<string>;
  }
  const groups = new Map<string, Accumulator>();
  for (const row of rows) {
    const baseName = normalizeMaterialBaseName(row.name) || '(unnamed)';
    const isOutlineRow = row.isOutline || OUTLINE_SUFFIX.test(row.name);
    let acc = groups.get(baseName);
    if (!acc) {
      acc = {
        base: null,
        first: row,
        variants: 0,
        hasOutline: false,
        outlineWidthMm: null,
        textureSlots: new Set<string>(),
      };
      groups.set(baseName, acc);
    }
    acc.variants += 1;
    if (!isOutlineRow && !acc.base) acc.base = row;
    const widthMm = formatOutlineWidthMm(row.outlineWidthMode, row.outlineWidthFactor);
    if (isOutlineRow || widthMm !== null) acc.hasOutline = true;
    if (widthMm !== null && (acc.outlineWidthMm === null || widthMm > acc.outlineWidthMm)) {
      acc.outlineWidthMm = widthMm;
    }
    for (const slot of row.textureSlots) acc.textureSlots.add(slot);
  }

  const out: MaterialInspectorRow[] = [];
  for (const [baseName, acc] of groups) {
    const primary = acc.base ?? acc.first;
    const shift =
      typeof primary.shadingShiftFactor === 'number' && Number.isFinite(primary.shadingShiftFactor)
        ? primary.shadingShiftFactor
        : null;
    const toony =
      typeof primary.shadingToonyFactor === 'number' && Number.isFinite(primary.shadingToonyFactor)
        ? primary.shadingToonyFactor
        : null;
    const gi =
      typeof primary.giEqualizationFactor === 'number' &&
      Number.isFinite(primary.giEqualizationFactor)
        ? primary.giEqualizationFactor
        : null;
    const textureSlots = [...acc.textureSlots];
    const featureBadges = [
      primary.doubleSided ? '2S' : '1S',
      primary.hasNormalMap || textureSlots.includes('normalMap') ? 'NRM' : null,
      primary.hasMatcap || textureSlots.includes('matcapTexture') ? 'MC' : null,
      acc.hasOutline ? 'OL' : null,
      primary.alphaMode !== 'OPAQUE' ? primary.alphaMode : null,
    ].filter((v): v is string => Boolean(v));
    const mtoonSummary =
      primary.kind === 'mtoon'
        ? `s${formatSigned(shift)} t${toony === null ? '—' : toony.toFixed(2)} g${gi === null ? '—' : gi.toFixed(2)}`
        : '—';
    const outlineSummary =
      acc.outlineWidthMm !== null
        ? `${acc.outlineWidthMm.toFixed(2)} mm`
        : acc.hasOutline
          ? (primary.outlineWidthMode ?? 'OL')
          : '—';
    const tooltipParts = [
      `材质: ${baseName}`,
      `槽位变体: ${acc.variants}`,
      `alphaMode: ${primary.alphaMode} · doubleSided: ${primary.doubleSided ? 'yes' : 'no'}`,
      `shadingShift: ${formatSigned(shift, 3)} · shadingToony: ${toony === null ? '—' : toony.toFixed(3)} · giEqualization: ${gi === null ? '—' : gi.toFixed(3)}`,
      `描边: ${primary.outlineWidthMode ?? 'none'}${acc.outlineWidthMm !== null ? ` (${acc.outlineWidthMm.toFixed(2)} mm)` : ''}`,
      `贴图槽: ${textureSlots.length ? textureSlots.join(', ') : '(纯色无贴图)'}`,
    ];
    out.push({
      name: primary.name,
      baseName,
      kind: primary.kind,
      alphaMode: primary.alphaMode,
      doubleSided: primary.doubleSided,
      hasNormalMap: primary.hasNormalMap || textureSlots.includes('normalMap'),
      hasMatcap: primary.hasMatcap || textureSlots.includes('matcapTexture'),
      hasOutline: acc.hasOutline,
      variantCount: acc.variants,
      outlineWidthMm: acc.outlineWidthMm,
      shadingShiftFactor: shift,
      shadingToonyFactor: toony,
      giEqualizationFactor: gi,
      textureSlots,
      featureBadges,
      mtoonSummary,
      outlineSummary,
      tooltip: tooltipParts.join('\n'),
    });
  }
  return out;
}

export interface ProfileDiffEntry {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

function flattenValue(value: unknown, prefix: string, out: Map<string, string>): void {
  if (value === null || value === undefined) {
    out.set(prefix || '(root)', String(value));
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) out.set(prefix || '(root)', '[]');
    value.forEach((item, index) => flattenValue(item, `${prefix}[${index}]`, out));
    return;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) out.set(prefix || '(root)', '{}');
    for (const [key, child] of entries) {
      flattenValue(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  out.set(prefix || '(root)', typeof value === 'string' ? value : JSON.stringify(value));
}

/** Human-readable, stable list of leaf-level differences between two profiles. */
export function diffRenderingProfiles(before: unknown, after: unknown): ProfileDiffEntry[] {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  flattenValue(before, '', a);
  flattenValue(after, '', b);
  const keys = [...new Set([...a.keys(), ...b.keys()])].sort();
  const diffs: ProfileDiffEntry[] = [];
  for (const key of keys) {
    const left = a.get(key);
    const right = b.get(key);
    if (left !== right) {
      diffs.push({ path: key, before: left ?? '—', after: right ?? '—' });
    }
  }
  return diffs;
}
