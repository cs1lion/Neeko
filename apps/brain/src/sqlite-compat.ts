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

export function openDatabaseSync(dbPath: string): NodeSqlite.DatabaseSync {
  installSqliteWarningFilter();
  const sqliteModule = require('node:sqlite') as typeof NodeSqlite;
  return new sqliteModule.DatabaseSync(dbPath);
}

export type { NodeSqlite };
