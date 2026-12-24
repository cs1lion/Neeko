import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteBrainStore } from '../apps/brain/src/brain-store.js';
import {
  loadRepoEnvFile,
  resolveRepoDataDir,
} from '../apps/brain/src/env-file.js';
import { seedDefaultMindMemSlotsIfEmpty } from '../apps/brain/src/mindmem-seed.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.NODE_ENV !== 'production') {
  const envResult = loadRepoEnvFile(repoRoot);
  if (envResult.found) {
    console.log(
      `[seed-mindmem] loaded ${envResult.envPath} (${envResult.appliedKeys} new vars; existing environment preserved)`,
    );
  }
}

const dataRoot = resolveRepoDataDir(process.env.NEEKO_DATA_DIR, repoRoot);
const dbPath = path.join(dataRoot, 'brain', 'brain.sqlite');

const store = new SqliteBrainStore({ dbPath });
store.init();
const leaseId = store.acquireLease('seed-mindmem-dev', 60_000);
if (!leaseId) {
  store.close();
  console.error('[seed-mindmem] 在线 Brain 正在运行，请停机后重试');
  process.exit(1);
}
let result: ReturnType<typeof seedDefaultMindMemSlotsIfEmpty>;
try {
  result = seedDefaultMindMemSlotsIfEmpty(store);
} finally {
  store.releaseLease(leaseId);
  store.close();
}

console.log(
  `[seed-mindmem] db=${dbPath} seeded=${result.seeded} slots=${result.slotCount}`,
);
