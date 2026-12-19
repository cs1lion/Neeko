import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { RemoteTaskArtifactRef } from '@neeko/protocol';

export const DOWNLOAD_PATH = /^\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)$/;

function ref(jobId: string, file: string, bytes: Buffer): RemoteTaskArtifactRef {
  const digest = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    kind: file === 'changes.patch' ? 'diff' : 'file',
    label: file,
    uri: `/artifacts/${jobId}/${file}#sha256=${digest}`,
  };
}

export async function writeDelivery(root: string, jobId: string, patch: Buffer, evidence: object) {
  const dir = path.join(root, jobId, 'delivery');
  await fs.mkdir(dir, { recursive: true, mode: 0o750 });
  const refs: RemoteTaskArtifactRef[] = [];
  for (const [file, bytes] of [
    ['changes.patch', patch],
    ['verification.json', Buffer.from(JSON.stringify(evidence, null, 2))],
  ] as const) {
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error('invalid_artifact_size');
    await fs.writeFile(path.join(dir, file), bytes, { flag: 'wx', mode: 0o640 });
    refs.push(ref(jobId, file, bytes));
  }
  return refs;
}

// The workspace is writable by a different service. Only serve bytes whose digest
// matches the completed job's record, never a caller-supplied filesystem path.
export async function readDelivery(root: string, jobId: string, file: string, refs: readonly RemoteTaskArtifactRef[]) {
  if (!DOWNLOAD_PATH.test(`/artifacts/${jobId}/${file}`)) return null;
  const target = path.join(await fs.realpath(root), jobId, 'delivery', file);
  if (await fs.realpath(target) !== target) return null;
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) return null;
    const bytes = await handle.readFile();
    const expected = ref(jobId, file, bytes);
    return refs.some(r => r.uri === expected.uri && r.kind === expected.kind) ? bytes : null;
  } finally {
    await handle.close();
  }
}
