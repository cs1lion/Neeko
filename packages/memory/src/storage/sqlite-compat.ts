import { createRequire } from 'node:module';
import type * as NodeSqlite from 'node:sqlite';

let warningFilterInstalled = false;

/**
 * Installs a narrow `process.emitWarning` filter for Node 22's SQLite `ExperimentalWarning`
 * before loading `node:sqlite`, keeping test and runtime logs clean without hiding other warnings.
 */
export function installSqliteWarningFilter(): void {
  if (warningFilterInstalled) return;
  warningFilterInstalled = true;

  const originalEmitWarning = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
    const message = typeof warning === 'string' ? warning : warning?.message ?? '';
    const typeArg =
      typeof args[0] === 'string'
        ? args[0]
        : typeof warning === 'object' && warning !== null
          ? warning.name
          : '';

    if (typeArg === 'ExperimentalWarning' && /sqlite/i.test(message)) {
      return;
    }

    return (originalEmitWarning as (...a: unknown[]) => void)(warning, ...args);
  }) as typeof process.emitWarning;
}

const require = createRequire(import.meta.url);

// Install on module load so a side-effect import can pre-empt static
// `node:sqlite` imports in third-party packages (notably pi-durable).
installSqliteWarningFilter();

export function openDatabaseSync(
  dbPath: string,
  options?: { readonly readOnly?: boolean },
): NodeSqlite.DatabaseSync {
  installSqliteWarningFilter();
  const sqliteModule = require('node:sqlite') as typeof NodeSqlite;
  if (options?.readOnly) {
    try {
      const Ctor = sqliteModule.DatabaseSync as unknown as new (
        path: string,
        opts?: { readOnly?: boolean },
      ) => NodeSqlite.DatabaseSync;
      return new Ctor(dbPath, { readOnly: true });
    } catch {
      // Older Node 22 builds do not support readOnly; fall back to a plain
      // handle that this package only ever issues SELECTs against.
      return new sqliteModule.DatabaseSync(dbPath);
    }
  }
  return new sqliteModule.DatabaseSync(dbPath);
}

export type { NodeSqlite };
