import fs from 'node:fs';
import path from 'node:path';

interface PersistedModelPreferenceFile {
  readonly preferredModel: string | null;
  readonly updatedAt: string;
}

/**
 * Loads the owner's persisted primary LLM preference (`null` = auto selection).
 * Missing or malformed files safely fall back to `null`.
 */
export function loadPreferredModel(filePath: string): string | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const value = (parsed as { preferredModel?: unknown }).preferredModel;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Atomically persists the owner's primary LLM preference with owner-only perms (0600).
 * Stores only the logical model ID (or `null`), never any credentials or keys.
 */
export function savePreferredModel(filePath: string, preferredModel: string | null): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const payload: PersistedModelPreferenceFile = {
    preferredModel,
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}
