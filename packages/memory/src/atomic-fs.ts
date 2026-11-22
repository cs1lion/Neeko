import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isErrnoWithCode(err: unknown): err is NodeJS.ErrnoException {
  return typeof err === 'object' && err !== null && 'code' in err;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Atomically writes UTF-8 text using a same-directory temp file, explicit `fsync`,
 * and `rename` with short exponential backoff retries for Windows file locks.
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  await fs.mkdir(dir, { recursive: true });

  const tmpName = `.${base}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tmpPath, 'w', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        await fs.rename(tmpPath, filePath);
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
    await fs.unlink(tmpPath).catch(() => {});
  }
}

export async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}
