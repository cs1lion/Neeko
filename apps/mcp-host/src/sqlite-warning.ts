/**
 * Side-effect module: install a narrow `process.emitWarning` filter for Node
 * 22's `node:sqlite` ExperimentalWarning **before** any static import (notably
 * `@earendil-works/pi-durable/storage/sqlite/node`) can load the module.
 *
 * Import this module first in entrypoints that transitively import
 * `durable-driver.ts`. Other warning types are forwarded untouched.
 */

let installed = false;

export function installSqliteWarningFilter(): void {
  if (installed) return;
  installed = true;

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

installSqliteWarningFilter();