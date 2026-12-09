import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface RepoEnvLoadResult {
  readonly envPath: string;
  readonly found: boolean;
  readonly appliedKeys: number;
}

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Minimal `.env` loader for local runs: repository-root `.env` only.
 * - Never overrides variables already present in `process.env`.
 * - Never logs or returns secret values (callers only get a key count).
 * - Skipped in production: the InstaBox unit relies on Org Secrets / platform env.
 * Keep in sync with apps/gateway/src/env-file.ts.
 */
export function loadRepoEnvFile(repoRoot: string): RepoEnvLoadResult {
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) {
    return { envPath, found: false, appliedKeys: 0 };
  }

  let appliedKeys = 0;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!ENV_KEY_PATTERN.test(key)) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] !== undefined) continue;
      process.env[key] = value;
      appliedKeys += 1;
    }
  } catch {
    return { envPath, found: true, appliedKeys: 0 };
  }

  return { envPath, found: true, appliedKeys };
}

/** Repository root for a module living at `apps/<app>/src/...`. */
export function repoRootFromModule(moduleUrl: string): string {
  return path.resolve(path.dirname(fileURLToPath(moduleUrl)), '../../..');
}

/**
 * Resolves `NEEKO_DATA_DIR` relative to the monorepo root so Brain and Gateway
 * always share one unified SQLite/memory/traces folder regardless of child `cwd`.
 */
export function resolveRepoDataDir(raw: string | undefined, repoRoot: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return path.join(repoRoot, 'data');
  }
  return path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(repoRoot, trimmed);
}

/**
 * Load the repo `.env` unless running in production, logging only the path and
 * the number of newly applied keys (never values).
 */
export function loadRepoEnvFileForLocalRun(
  moduleUrl: string,
  log: (line: string) => void,
): RepoEnvLoadResult | null {
  if (process.env.NODE_ENV === 'production') return null;
  const result = loadRepoEnvFile(repoRootFromModule(moduleUrl));
  if (result.found) {
    log(
      `loaded ${result.envPath} (${result.appliedKeys} new vars; existing environment preserved)`,
    );
  }
  return result;
}
