/**
 * Parses a strictly positive finite numeric environment variable.
 * Returns `fallback` when `raw` is undefined, blank, non-numeric, non-finite, or `<= 0`.
 * When `min` is provided, positive parsed values below `min` are clamped up to `min`.
 */
export function parsePositiveNumberEnv(
  raw: string | undefined,
  fallback: number,
  min?: number,
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  if (min !== undefined && Number.isFinite(min) && parsed < min) {
    return min;
  }
  return parsed;
}
