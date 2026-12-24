import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteTaskArtifactRef } from '@neeko/protocol';
import {
  POSIX_OPEN_GUARDS_AVAILABLE,
  readDelivery,
  writeDelivery,
} from '../coding-artifacts.js';

const JOB_ID = 'job_1_abcdef12';
const PATCH = Buffer.from('diff --git a/a.txt b/a.txt\n+a.txt\n');
const EVIDENCE = { jobId: JOB_ID, changedFiles: ['a.txt'], checks: [{ exitCode: 0 }] };
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

/**
 * A ref whose digest matches PATCH on purpose: security tests must reject
 * symlinks/FIFOs/directories/junctions by file type/identity, not merely
 * because a stale `#sha256=0000` digest happens not to match.
 */
function validPatchRefs(): RemoteTaskArtifactRef[] {
  const digest = crypto.createHash('sha256').update(PATCH).digest('hex');
  return [
    {
      label: 'changes.patch',
      kind: 'diff',
      uri: `/artifacts/${JOB_ID}/changes.patch#sha256=${digest}`,
    },
  ];
}

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'aud-26-delivery-'));
  tempRoots.push(root);
  return root;
}

async function listDeliveryDir(root: string): Promise<string[]> {
  const dir = path.join(root, JOB_ID, 'delivery');
  return (await fs.readdir(dir)).sort();
}

describe('coding-artifacts atomic writeDelivery', () => {
  it('writes both artifacts atomically and leaves no .tmp residue', async () => {
    const root = await makeRoot();
    const refs = await writeDelivery(root, JOB_ID, PATCH, EVIDENCE);

    expect(refs).toHaveLength(2);
    expect(refs.map((r) => r.label)).toEqual(['changes.patch', 'verification.json']);
    // No temp files left behind; only the two final artifacts exist.
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch', 'verification.json']);

    const patchBack = await readDelivery(root, JOB_ID, 'changes.patch', refs);
    expect(patchBack?.equals(PATCH)).toBe(true);
    const evidenceBack = await readDelivery(root, JOB_ID, 'verification.json', refs);
    expect(JSON.parse(evidenceBack!.toString('utf8'))).toMatchObject(EVIDENCE);

    // A ref whose digest does not match the on-disk bytes must be rejected.
    const staleRefs: RemoteTaskArtifactRef[] = [
      { label: 'changes.patch', kind: 'diff', uri: '/artifacts/job_1_abcdef12/changes.patch#sha256=0000' },
    ];
    expect(await readDelivery(root, JOB_ID, 'changes.patch', staleRefs)).toBeNull();
  });

  it('keeps an existing identical artifact on retry (idempotent, no overwrite)', async () => {
    const root = await makeRoot();
    const first = await writeDelivery(root, JOB_ID, PATCH, EVIDENCE);
    const target = path.join(root, JOB_ID, 'delivery', 'changes.patch');
    const before = await fs.readFile(target);

    const second = await writeDelivery(root, JOB_ID, PATCH, EVIDENCE);
    const after = await fs.readFile(target);

    expect(after.equals(before)).toBe(true);
    expect(second).toEqual(first);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch', 'verification.json']);
  });

  it('rejects an existing artifact with different content and preserves the original', async () => {
    const root = await makeRoot();
    await writeDelivery(root, JOB_ID, PATCH, EVIDENCE);
    const target = path.join(root, JOB_ID, 'delivery', 'changes.patch');
    const before = await fs.readFile(target);

    const different = Buffer.from('different patch content');
    await expect(writeDelivery(root, JOB_ID, different, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });

    // Original bytes are untouched and no temp residue remains.
    expect((await fs.readFile(target)).equals(before)).toBe(true);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch', 'verification.json']);
  });

  it('does not leave a partial final file when the atomic link fails', async () => {
    const root = await makeRoot();
    const linkSpy = vi
      .spyOn(fs, 'link')
      .mockRejectedValueOnce(new Error('simulated crash before link'));

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toThrow(
      'simulated crash before link',
    );

    const target = path.join(root, JOB_ID, 'delivery', 'changes.patch');
    await expect(fs.access(target)).rejects.toThrow();
    await expect(listDeliveryDir(root)).resolves.toEqual([]);
    linkSpy.mockRestore();
  });

  it('handles concurrent identical writers without overwriting or temp residue', async () => {
    const root = await makeRoot();
    const [a, b] = await Promise.all([
      writeDelivery(root, JOB_ID, PATCH, EVIDENCE),
      writeDelivery(root, JOB_ID, PATCH, EVIDENCE),
    ]);
    expect(a).toEqual(b);
    expect(await fs.readFile(path.join(root, JOB_ID, 'delivery', 'changes.patch'))).toEqual(PATCH);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch', 'verification.json']);
  });

  it('lets exactly one concurrent writer win when contents differ, preserving the winner', async () => {
    const root = await makeRoot();
    const other = Buffer.from('diff --git a/b.txt b/b.txt\n+b.txt\n');
    const results = await Promise.allSettled([
      writeDelivery(root, JOB_ID, PATCH, EVIDENCE),
      writeDelivery(root, JOB_ID, other, EVIDENCE),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: 'EEXIST' });

    const finalBytes = await fs.readFile(path.join(root, JOB_ID, 'delivery', 'changes.patch'));
    expect(finalBytes.equals(PATCH) || finalBytes.equals(other)).toBe(true);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch', 'verification.json']);
  });

  it('rejects an existing multi-link artifact without touching it or leaving temp residue', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    const outside = path.join(root, 'outside.txt');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target, PATCH);
    await fs.link(target, outside);

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await fs.readFile(target)).toEqual(PATCH);
    expect(await fs.readFile(outside)).toEqual(PATCH);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch']);
  });

  it('rejects an existing oversized artifact without reading or replacing it', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target, Buffer.alloc(2 * 1024 * 1024 + 1, 0x61));

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch']);
  });

  it('rejects a symlink planted at the artifact path without following it', async (ctx) => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    const outside = path.join(root, 'outside.txt');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(outside, PATCH);
    try {
      await fs.symlink(outside, target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
        ctx.skip(); // Windows without symlink privilege: explicitly skipped (covered on POSIX)
        return;
      }
      throw err;
    }

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await fs.readlink(target)).toBe(outside);
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch']);
    // Same bytes/digest as the expected ref, so null proves symlink rejection.
    expect(await readDelivery(root, JOB_ID, 'changes.patch', validPatchRefs())).toBeNull();
  });

  it('rejects a POSIX FIFO planted at the artifact path without blocking', async (ctx) => {
    if (process.platform === 'win32') {
      ctx.skip(); // POSIX FIFO is not applicable on Windows
      return;
    }
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    try {
      execFileSync('mkfifo', [target]);
    } catch (err) {
      // Only "mkfifo binary not installed" may skip; any other failure must fail the test.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        ctx.skip('mkfifo binary is unavailable on this host');
        return;
      }
      throw err;
    }

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readDelivery(root, JOB_ID, 'changes.patch', validPatchRefs())).toBeNull();
    await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch']);
  }, 5_000);

  it('rejects a directory or Windows junction collision without writing into it', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    const outsideDir = path.join(root, 'outside-dir');
    await fs.mkdir(dir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    if (process.platform === 'win32') {
      await fs.symlink(outsideDir, target, 'junction');
    } else {
      await fs.mkdir(target);
    }

    await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readDelivery(root, JOB_ID, 'changes.patch', validPatchRefs())).toBeNull();
    await expect(fs.readdir(outsideDir)).resolves.toEqual([]);
  });

  it('preserves underlying non-ENOENT error codes from lstat/open/realpath/link and keeps ELOOP/EISDIR causes', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target, Buffer.from('different content'));

    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    const lstatSpy = vi.spyOn(fs, 'lstat').mockRejectedValueOnce(eacces);
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EACCES',
      });
    } finally {
      lstatSpy.mockRestore();
    }

    const realOpen = fs.open.bind(fs);
    for (const code of ['EACCES', 'EIO'] as const) {
      const err = Object.assign(new Error(`simulated open ${code}`), { code });
      const openSpy = vi.spyOn(fs, 'open');
      openSpy.mockImplementationOnce((...args) => realOpen(...args)); // temp file 'wx' open
      openSpy.mockRejectedValueOnce(err); // guarded existing artifact open
      try {
        await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
          code,
        });
        expect(openSpy).toHaveBeenCalledTimes(2);
        expect(String(openSpy.mock.calls[1]?.[0])).toBe(target);
      } finally {
        openSpy.mockRestore();
      }
    }

    for (const code of ['ELOOP', 'EISDIR'] as const) {
      const err = Object.assign(new Error(`simulated open ${code}`), { code });
      const openSpy = vi.spyOn(fs, 'open');
      openSpy.mockImplementationOnce((...args) => realOpen(...args));
      openSpy.mockRejectedValueOnce(err);
      try {
        await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
          code: 'EEXIST',
          cause: expect.objectContaining({ code }),
        });
      } finally {
        openSpy.mockRestore();
      }
    }

    // Post-open realpath failures preserve their underlying error code too.
    const realpathSpy = vi.spyOn(fs, 'realpath').mockRejectedValueOnce(
      Object.assign(new Error('realpath denied'), { code: 'EACCES' }),
    );
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EACCES',
      });
    } finally {
      realpathSpy.mockRestore();
    }

    // Non-EEXIST link failures are not misclassified as collisions.
    const linkSpy = vi.spyOn(fs, 'link').mockRejectedValueOnce(
      Object.assign(new Error('simulated link EPERM'), { code: 'EPERM' }),
    );
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EPERM',
      });
      await expect(listDeliveryDir(root)).resolves.toEqual(['changes.patch']);
    } finally {
      linkSpy.mockRestore();
    }
  });

  it('fails closed when inode identity is not verifiable (ino === 0n)', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target, PATCH);
    const refs = validPatchRefs();

    const realLstat = fs.lstat.bind(fs);
    const writeLstatSpy = vi.spyOn(fs, 'lstat').mockImplementationOnce(async (p, opts) => {
      const st = await realLstat(p, opts as { bigint: true });
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: 0n });
    });
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EEXIST',
        message: expect.stringContaining('no verifiable file identity'),
      });
    } finally {
      writeLstatSpy.mockRestore();
    }

    const readLstatSpy = vi.spyOn(fs, 'lstat').mockImplementationOnce(async (p, opts) => {
      const st = await realLstat(p, opts as { bigint: true });
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: 0n });
    });
    try {
      await expect(readDelivery(root, JOB_ID, 'changes.patch', refs)).resolves.toBeNull();
    } finally {
      readLstatSpy.mockRestore();
    }
  });

  it('reports POSIX open-guard availability truthfully for the platform boundary', () => {
    expect(POSIX_OPEN_GUARDS_AVAILABLE).toBe(process.platform !== 'win32');
  });

  it('readDelivery returns null instead of throwing on raced unsafe filesystem errors', async () => {
    const root = await makeRoot();
    const refs = await writeDelivery(root, JOB_ID, PATCH, EVIDENCE);

    for (const code of ['ENOENT', 'ELOOP', 'EISDIR', 'ENOTDIR', 'EACCES', 'EPERM'] as const) {
      const err = Object.assign(new Error(`simulated open ${code}`), { code });
      const openSpy = vi.spyOn(fs, 'open').mockRejectedValueOnce(err);
      try {
        await expect(readDelivery(root, JOB_ID, 'changes.patch', refs)).resolves.toBeNull();
      } finally {
        openSpy.mockRestore();
      }
    }

    const lstatSpy = vi.spyOn(fs, 'lstat').mockRejectedValueOnce(
      Object.assign(new Error('lstat denied'), { code: 'EACCES' }),
    );
    try {
      await expect(readDelivery(root, JOB_ID, 'changes.patch', refs)).resolves.toBeNull();
    } finally {
      lstatSpy.mockRestore();
    }

    const realpathSpy = vi.spyOn(fs, 'realpath').mockRejectedValueOnce(
      Object.assign(new Error('realpath loop'), { code: 'ELOOP' }),
    );
    try {
      await expect(readDelivery(root, JOB_ID, 'changes.patch', refs)).resolves.toBeNull();
    } finally {
      realpathSpy.mockRestore();
    }

    // A genuine internal I/O error is surfaced instead of being hidden as "missing".
    const openSpy = vi.spyOn(fs, 'open').mockRejectedValueOnce(
      Object.assign(new Error('disk io error'), { code: 'EIO' }),
    );
    try {
      await expect(readDelivery(root, JOB_ID, 'changes.patch', refs)).rejects.toMatchObject({
        code: 'EIO',
      });
    } finally {
      openSpy.mockRestore();
    }
  });

  it('readDelivery rejects malformed artifact coordinates without touching the filesystem', async () => {
    const root = await makeRoot();
    await expect(readDelivery(root, '../escape', 'changes.patch', validPatchRefs())).resolves.toBeNull();
    await expect(readDelivery(root, JOB_ID, '../changes.patch', validPatchRefs())).resolves.toBeNull();
  });

  it('accepts an artifact exactly at MAX_ARTIFACT_BYTES and rejects one byte over', async () => {
    const root = await makeRoot();
    const exact = Buffer.alloc(MAX_ARTIFACT_BYTES, 0x43);
    const refs = await writeDelivery(root, JOB_ID, exact, EVIDENCE);
    const back = await readDelivery(root, JOB_ID, 'changes.patch', refs);
    expect(back?.length).toBe(MAX_ARTIFACT_BYTES);
    expect(back?.equals(exact)).toBe(true);

    const overRoot = await makeRoot();
    await expect(
      writeDelivery(overRoot, JOB_ID, Buffer.alloc(MAX_ARTIFACT_BYTES + 1, 0x43), EVIDENCE),
    ).rejects.toThrow('invalid_artifact_size');
  });

  it('rejects an existing artifact when dev/ino changes between lstat and open', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(target, PATCH);

    const realLstat = fs.lstat.bind(fs);
    const lstatSpy = vi.spyOn(fs, 'lstat').mockImplementationOnce(async (p, opts) => {
      const st = await realLstat(p, opts as { bigint: true });
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: st.ino + 1n });
    });
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EEXIST',
        message: expect.stringContaining('changed between lstat and open'),
      });
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('stops reading at MAX_ARTIFACT_BYTES + 1 and never reads unboundedly if an artifact grows after stat', async () => {
    const root = await makeRoot();
    const dir = path.join(root, JOB_ID, 'delivery');
    const target = path.join(dir, 'changes.patch');
    await fs.mkdir(dir, { recursive: true });
    // Actual file exceeds 2 MiB; fake lstat/stat claiming 16 bytes simulates concurrent growth.
    await fs.writeFile(target, Buffer.alloc(MAX_ARTIFACT_BYTES + 4096, 0x42));

    const readLengths: number[] = [];
    let totalBytesRead = 0;
    const realLstat = fs.lstat.bind(fs);
    const lstatSpy = vi.spyOn(fs, 'lstat').mockImplementationOnce(async (p, opts) => {
      const st = await realLstat(p, opts as { bigint: true });
      return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size: 16n });
    });
    const realOpen = fs.open.bind(fs);
    const openSpy = vi.spyOn(fs, 'open');
    openSpy.mockImplementationOnce((...args) => realOpen(...args)); // temp file open
    openSpy.mockImplementationOnce(async (...args) => {
      const handle = await realOpen(...args);
      const realStat = handle.stat.bind(handle);
      vi.spyOn(handle, 'stat').mockImplementationOnce(async (opts) => {
        const st = await realStat(opts as { bigint: true });
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { size: 16n });
      });
      const realRead = handle.read.bind(handle);
      vi.spyOn(handle, 'read').mockImplementation(((buffer: Buffer, offset: number, length: number, position: number | null) => {
        readLengths.push(length);
        return realRead(buffer, offset, length, position).then((result) => {
          totalBytesRead += result.bytesRead;
          return result;
        });
      }) as typeof handle.read);
      return handle;
    });
    try {
      await expect(writeDelivery(root, JOB_ID, PATCH, EVIDENCE)).rejects.toMatchObject({
        code: 'EEXIST',
        message: expect.stringContaining('exceeded size limit during read'),
      });
      // Hard upper bound: readBounded never asks for or consumes more than MAX + 1 bytes.
      expect(totalBytesRead).toBe(MAX_ARTIFACT_BYTES + 1);
      expect(readLengths.reduce((sum, n) => sum + n, 0)).toBe(MAX_ARTIFACT_BYTES + 1);
      expect(readLengths).toHaveLength(33); // 32 x 64 KiB chunks + 1 byte probe
      expect(Math.max(...readLengths)).toBeLessThanOrEqual(64 * 1024);
      expect(readLengths.at(-1)).toBe(1);
    } finally {
      lstatSpy.mockRestore();
      openSpy.mockRestore();
    }
  });

  it('rejects a job id that escapes the artifact namespace', async () => {
    const root = await makeRoot();
    await expect(writeDelivery(root, '../escape', PATCH, EVIDENCE)).rejects.toThrow(
      'invalid_artifact_job_id',
    );
  });
});
