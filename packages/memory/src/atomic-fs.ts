import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const MAX_KNOWN_DIRS = 256;
const knownDirs = new Set<string>();

interface RegisteredTreeHandle {
  readonly rootDir: string;
  readonly closeSync: () => void;
}

const registeredTreeHandles = new Set<RegisteredTreeHandle>();

/**
 * Registers a synchronous handle-closing hook (e.g. SQLite WAL handle) under `rootDir`
 * so `removeTreeRobust` can release Windows file locks before deleting a temp directory.
 */
export function registerTreeCleanupHandle(rootDir: string, closeSync: () => void): () => void {
  const entry: RegisteredTreeHandle = {
    rootDir: path.resolve(rootDir),
    closeSync,
  };
  registeredTreeHandles.add(entry);
  return () => {
    registeredTreeHandles.delete(entry);
  };
}

function releaseHandlesUnderDir(dirPath: string): void {
  const resolvedDir = path.resolve(dirPath);
  for (const entry of Array.from(registeredTreeHandles)) {
    const rel = path.relative(resolvedDir, entry.rootDir);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      try {
        entry.closeSync();
      } catch {
        // Best-effort cleanup before recursive removal.
      }
      registeredTreeHandles.delete(entry);
    }
  }
}

function rememberDir(dir: string): void {
  if (knownDirs.size >= MAX_KNOWN_DIRS) {
    knownDirs.clear();
  }
  knownDirs.add(dir);
}

function isErrnoWithCode(err: unknown): err is NodeJS.ErrnoException {
  return typeof err === 'object' && err !== null && 'code' in err;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openTempFile(dir: string, tmpPath: string): Promise<fs.FileHandle> {
  try {
    return await fs.open(tmpPath, 'w', 0o600);
  } catch (err) {
    if (isErrnoWithCode(err) && err.code === 'ENOENT') {
      knownDirs.delete(dir);
      await fs.mkdir(dir, { recursive: true });
      rememberDir(dir);
      return await fs.open(tmpPath, 'w', 0o600);
    }
    throw err;
  }
}

/**
 * Atomically writes UTF-8 text using a same-directory temp file, explicit `fsync`,
 * and `rename` with short exponential backoff retries for Windows file locks.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  if (!knownDirs.has(dir)) {
    await fs.mkdir(dir, { recursive: true });
    rememberDir(dir);
  }

  const tmpName = `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  let handle: fs.FileHandle | null = null;
  let renamed = false;
  try {
    handle = await openTempFile(dir, tmpPath);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
        renamed = true;
        return;
      } catch (err) {
        const retryable = isErrnoWithCode(err) && err.code !== undefined && RETRYABLE_RENAME_CODES.has(err.code);
        if (!retryable || attempt === maxAttempts - 1) {
          throw err;
        }
        await sleepMs(15 * Math.pow(2, attempt));
      }
    }
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
    if (!renamed) {
      await fs.unlink(tmpPath).catch(() => {});
    }
  }
}

export async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export interface RemoveTreeOptions {
  /** Total removal passes, including the first one. Defaults to 5. */
  readonly attempts?: number;
  /** Delay before the next pass. Defaults to 100ms. */
  readonly retryDelayMs?: number;
}

const RETRYABLE_REMOVE_CODES = new Set([
  'ENOTEMPTY',
  'EBUSY',
  'EPERM',
  'EACCES',
  'ENFILE',
  'EMFILE',
]);

const DEFAULT_REMOVE_ATTEMPTS = 5;
const DEFAULT_REMOVE_RETRY_DELAY_MS = 100;

/**
 * Recursively removes `dirPath`, retrying the whole pass on transient
 * "still in use / not empty" errors.
 *
 * WHY THIS EXISTS: `fs.rm`'s own `maxRetries`/`retryDelay` options only retry
 * EBUSY/EMFILE/ENFILE/EPERM — they skip ENOTEMPTY. On Linux a producer that is
 * still writing into the tree while teardown runs therefore makes `fs.rm`
 * fail hard with `ENOTEMPTY: directory not empty, rmdir '<dir>'` (the mkdtemp
 * teardown race behind the red CI job), and passing `maxRetries` is a no-op
 * there. Re-running the whole removal is what actually recovers: by the next
 * pass the racing write has landed and is visible to the walker.
 *
 * A tree that is already gone (ENOENT), or whose path can no longer be
 * traversed (ENOTDIR, e.g. an ancestor was removed by a concurrent teardown),
 * counts as success, so callers can use this in `afterEach`/`afterAll` hooks
 * without guarding existence first.
 */
export async function removeTreeRobust(
  dirPath: string,
  options: RemoveTreeOptions = {},
): Promise<void> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_REMOVE_ATTEMPTS);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_REMOVE_RETRY_DELAY_MS);
  releaseHandlesUnderDir(dirPath);
  knownDirs.clear();

  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (!isErrnoWithCode(err) || err.code === undefined) {
        throw err;
      }
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        return;
      }

      lastError = err;
      if (!RETRYABLE_REMOVE_CODES.has(err.code) || attempt === attempts - 1) {
        throw err;
      }
      await sleepMs(retryDelayMs);
    }
  }

  throw lastError ?? new Error(`removeTreeRobust: failed to remove ${dirPath}`);
}
