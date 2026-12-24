import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { RemoteTaskArtifactRef } from '@neeko/protocol';

export const DOWNLOAD_PATH = /^\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)$/;

const JOB_ID_RE = /^job_\d+_[a-f0-9]{8}$/;
/** Safe artifact mode: owner read/write, group read. */
const ARTIFACT_MODE = 0o640;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
/**
 * Platform boundary (R3-REM-02):
 * - POSIX exposes `O_NOFOLLOW` + `O_NONBLOCK`, so `open()` turns a symlink swap
 *   into `ELOOP` and never blocks on a FIFO.
 * - Windows lacks both constants. The guarded path there relies on
 *   `lstat` + post-open `handle.stat` identity (`dev`/`ino`/`nlink`/`size`) +
 *   post-open path validation, and fails closed whenever inode identity is not
 *   verifiable (`ino === 0n`). This is deliberately weaker than kernel-level
 *   `O_NOFOLLOW`; it must not be treated as POSIX-equivalent against a
 *   privileged filesystem racer.
 */
const O_NOFOLLOW_FLAG = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
const O_NONBLOCK_FLAG = typeof constants.O_NONBLOCK === 'number' ? constants.O_NONBLOCK : 0;
/** Exposed for platform-boundary diagnostics/tests (true on POSIX, false on win32). */
export const POSIX_OPEN_GUARDS_AVAILABLE = O_NOFOLLOW_FLAG !== 0 && O_NONBLOCK_FLAG !== 0;
const GUARDED_READONLY_FLAGS = constants.O_RDONLY | O_NOFOLLOW_FLAG | O_NONBLOCK_FLAG;

/** Unsafe/racing reads map to `readDelivery(...) === null` instead of throwing. */
const SAFE_READ_REJECTION_CODES = new Set([
  'ENOENT',
  'ELOOP',
  'EISDIR',
  'ENOTDIR',
  'EACCES',
  'EPERM',
]);

function errnoCode(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

function ref(jobId: string, file: string, bytes: Buffer): RemoteTaskArtifactRef {
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    kind: file === 'changes.patch' ? 'diff' : 'file',
    label: file,
    uri: `/artifacts/${jobId}/${file}#sha256=${digest}`,
  };
}

/** Best-effort directory fsync so the rename itself persists. Unsupported on platforms where it fails. */
async function fsyncDir(dir: string): Promise<void> {
  let dirHandle: fs.FileHandle | undefined;
  try {
    dirHandle = await fs.open(dir, constants.O_RDONLY);
    await dirHandle.sync();
  } finally {
    await dirHandle?.close().catch(() => undefined);
  }
}

function artifactExistsError(
  target: string,
  detail: string,
  cause?: unknown,
): NodeJS.ErrnoException {
  const e = new Error(
    `EEXIST: artifact already exists (${detail}): ${target}`,
    cause !== undefined ? { cause } : undefined,
  ) as NodeJS.ErrnoException;
  e.code = 'EEXIST';
  return e;
}

async function readBounded(
  handle: fs.FileHandle,
  maxBytes: number,
): Promise<Buffer | 'too_large'> {
  const chunks: Buffer[] = [];
  let total = 0;
  const chunkSize = Math.min(64 * 1024, maxBytes + 1);
  while (true) {
    const remaining = maxBytes + 1 - total;
    const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
    const { bytesRead } = await handle.read(buf, 0, buf.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) return 'too_large';
    chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
}

/**
 * Post-open identity + path verification shared by both read paths. On
 * platforms without `O_NOFOLLOW` (Windows) this is the main defense against a
 * symlink/junction swap between `lstat` and `open` after the descriptor is held.
 */
async function verifyOpenedPathStillMatches(
  target: string,
  opened: import('node:fs').BigIntStats,
): Promise<'ok' | 'missing' | 'unsafe'> {
  let current: import('node:fs').BigIntStats;
  try {
    current = await fs.lstat(target, { bigint: true });
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT') return 'missing';
    if (code === 'ELOOP' || code === 'ENOTDIR') return 'unsafe';
    throw err;
  }
  if (
    current.isSymbolicLink() ||
    !current.isFile() ||
    current.nlink !== 1n ||
    current.ino === 0n ||
    current.dev !== opened.dev ||
    current.ino !== opened.ino
  ) {
    return 'unsafe';
  }
  try {
    const expectedReal = path.join(await fs.realpath(path.dirname(target)), path.basename(target));
    const actualReal = await fs.realpath(target);
    return actualReal === expectedReal ? 'ok' : 'unsafe';
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT') return 'missing';
    if (code === 'ELOOP' || code === 'ENOTDIR') return 'unsafe';
    throw err;
  }
}

/**
 * Read an existing artifact only through a guarded descriptor: reject symlinks,
 * non-regular files, multi-link files, unverifiable identities, and oversized
 * payloads. Also verify `dev`/`ino`, canonical path, and bounded descriptor
 * reads across `lstat`/`open`.
 */
async function readSafeExistingArtifact(target: string): Promise<Buffer | 'missing' | 'retry'> {
  let lst: import('node:fs').BigIntStats;
  try {
    lst = await fs.lstat(target, { bigint: true });
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return 'missing';
    throw err;
  }
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size > BigInt(MAX_ARTIFACT_BYTES)) {
    throw artifactExistsError(target, 'existing path is not a safe regular file');
  }
  if (lst.ino === 0n) {
    throw artifactExistsError(target, 'existing path has no verifiable file identity');
  }
  if (lst.nlink > 1n) return 'retry'; // transient link(tmp, target) window or planted hardlink
  if (lst.nlink !== 1n) {
    throw artifactExistsError(target, 'existing path is not a safe single-link regular file');
  }

  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(target, GUARDED_READONLY_FLAGS);
  } catch (err) {
    const code = errnoCode(err);
    if (code === 'ENOENT') return 'missing';
    if (code === 'ELOOP' || code === 'EISDIR' || code === 'ENOTDIR') {
      throw artifactExistsError(target, 'existing path is not a safe regular file', err);
    }
    throw err;
  }
  try {
    const st = await handle.stat({ bigint: true });
    if (!st.isFile() || st.size > BigInt(MAX_ARTIFACT_BYTES) || st.ino === 0n) {
      throw artifactExistsError(target, 'existing path is not a safe regular file');
    }
    if (st.dev !== lst.dev || st.ino !== lst.ino) {
      throw artifactExistsError(target, 'existing path changed between lstat and open');
    }
    if (st.nlink > 1n) return 'retry';
    if (st.nlink !== 1n) {
      throw artifactExistsError(target, 'existing path is not a safe single-link regular file');
    }
    const pathCheck = await verifyOpenedPathStillMatches(target, st);
    if (pathCheck === 'missing') return 'missing';
    if (pathCheck === 'unsafe') {
      throw artifactExistsError(target, 'existing path resolved outside expected location');
    }
    const bytes = await readBounded(handle, MAX_ARTIFACT_BYTES);
    if (bytes === 'too_large') {
      throw artifactExistsError(target, 'existing path exceeded size limit during read');
    }
    const after = await handle.stat({ bigint: true });
    if (after.nlink > 1n) return 'retry';
    if (
      after.dev !== st.dev ||
      after.ino !== st.ino ||
      after.ino === 0n ||
      after.nlink !== 1n ||
      after.size !== st.size ||
      BigInt(bytes.length) !== after.size
    ) {
      throw artifactExistsError(target, 'existing path changed while being read');
    }
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Persist `bytes` at `target` atomically:
 * unique temp file in the same dir -> write -> fsync -> atomic no-overwrite
 * `link(tmp, target)` -> best-effort directory fsync -> unlink temp.
 *
 * `link()` fails with EEXIST rather than replacing a racing final path. On
 * collision the existing path is validated through a guarded descriptor
 * (single-link regular file, size bound, no symlink/FIFO), then compared by
 * digest: identical bytes are an idempotent success; different or unsafe
 * existing paths reject with EEXIST while preserving the original. The temp
 * file is removed on every failure path.
 */
async function atomicWriteArtifact(target: string, bytes: Buffer): Promise<void> {
  const dir = path.dirname(target);
  const base = path.basename(target);
  const tmp = path.join(dir, `.${base}.${crypto.randomUUID()}.tmp`);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(tmp, 'wx', ARTIFACT_MODE);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;

    const newDigest = crypto.createHash('sha256').update(bytes).digest();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await fs.link(tmp, target);
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        await fsyncDir(dir).catch(() => undefined);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const existing = await readSafeExistingArtifact(target);
        if (existing === 'missing') continue; // target disappeared; retry atomic link
        if (existing === 'retry') {
          // A just-linked winner's temp hardlink (nlink=2) or a planted
          // hardlink. Give the winner a bounded window to unlink its temp;
          // a persistent multi-link target will still fail after the retries.
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          continue;
        }
        const existingDigest = crypto.createHash('sha256').update(existing).digest();
        if (!existingDigest.equals(newDigest)) {
          throw artifactExistsError(target, 'different content');
        }
        // Identical digest: keep the existing file, drop the temp copy.
        return;
      }
    }
    throw artifactExistsError(target, 'could not establish target after repeated collisions');
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

export async function writeDelivery(root: string, jobId: string, patch: Buffer, evidence: object) {
  if (!JOB_ID_RE.test(jobId)) throw new Error('invalid_artifact_job_id');
  const dir = path.join(root, jobId, 'delivery');
  await fs.mkdir(dir, { recursive: true, mode: 0o750 });
  const refs: RemoteTaskArtifactRef[] = [];
  const payload: Array<[string, Buffer]> = [
    ['changes.patch', patch],
    ['verification.json', Buffer.from(JSON.stringify(evidence, null, 2))],
  ];
  for (const [file, bytes] of payload) {
    if (!bytes.length || bytes.length > MAX_ARTIFACT_BYTES) throw new Error('invalid_artifact_size');
    const target = path.join(dir, file);
    // Defense in depth: fixed whitelisted basenames must never escape the dir.
    if (path.basename(target) !== file) throw new Error('invalid_artifact_path');
    await atomicWriteArtifact(target, bytes);
    refs.push(ref(jobId, file, bytes));
  }
  return refs;
}

// The workspace is writable by a different service. Only serve bytes whose digest
// matches the completed job's record, never a caller-supplied filesystem path.
export async function readDelivery(
  root: string,
  jobId: string,
  file: string,
  refs: readonly RemoteTaskArtifactRef[],
): Promise<Buffer | null> {
  if (!DOWNLOAD_PATH.test(`/artifacts/${jobId}/${file}`)) return null;
  let handle: fs.FileHandle | undefined;
  try {
    const target = path.join(await fs.realpath(root), jobId, 'delivery', file);
    const lst = await fs.lstat(target, { bigint: true });
    if (
      lst.isSymbolicLink() ||
      !lst.isFile() ||
      lst.nlink !== 1n ||
      lst.size > BigInt(MAX_ARTIFACT_BYTES) ||
      lst.ino === 0n
    ) {
      return null;
    }
    // Reject a planted symlink/junction at the target or any parent before open.
    if ((await fs.realpath(target)) !== target) return null;
    handle = await fs.open(target, GUARDED_READONLY_FLAGS);
    const stat = await handle.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      stat.size > BigInt(MAX_ARTIFACT_BYTES) ||
      stat.ino === 0n ||
      stat.dev !== lst.dev ||
      stat.ino !== lst.ino
    ) {
      return null;
    }
    // Platform boundary: on win32 there is no O_NOFOLLOW, so re-validate path
    // identity after open and before trusting bytes (and again via `after`).
    const pathCheck = await verifyOpenedPathStillMatches(target, stat);
    if (pathCheck !== 'ok') return null;
    const bytes = await readBounded(handle, MAX_ARTIFACT_BYTES);
    if (bytes === 'too_large') return null;
    const after = await handle.stat({ bigint: true });
    if (
      after.dev !== stat.dev ||
      after.ino !== stat.ino ||
      after.ino === 0n ||
      after.nlink !== 1n ||
      after.size !== stat.size ||
      BigInt(bytes.length) !== after.size
    ) {
      return null;
    }
    const expected = ref(jobId, file, bytes);
    return refs.some((r) => r.uri === expected.uri && r.kind === expected.kind) ? bytes : null;
  } catch (err) {
    if (SAFE_READ_REJECTION_CODES.has(errnoCode(err) ?? '')) return null;
    throw err;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
