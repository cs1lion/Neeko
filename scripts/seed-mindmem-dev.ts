import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteBrainStore } from '../apps/brain/src/brain-store.js';
import {
  loadRepoEnvFileForLocalRun,
  resolveRepoDataDir,
} from '../apps/brain/src/env-file.js';
import { seedDefaultMindMemSlotsIfEmpty } from '../apps/brain/src/mindmem-seed.js';

loadRepoEnvFileForLocalRun(import.meta.url, (line) => console.log(`[seed-mindmem] ${line}`));

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = resolveRepoDataDir(process.env.NEEKO_DATA_DIR, repoRoot);
const dbPath = path.join(dataRoot, 'brain', 'brain.sqlite');

const store = new SqliteBrainStore({ dbPath });
store.init();
const result = seedDefaultMindMemSlotsIfEmpty(store);
store.close();

console.log(
  `[seed-mindmem] db=${dbPath} seeded=${result.seeded} slots=${result.slotCount}`,
);
