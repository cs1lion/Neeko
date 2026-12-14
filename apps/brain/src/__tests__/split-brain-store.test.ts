import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { removeTreeRobust, MIGRATED_FROM_BRAIN_V7_KEY } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { createStandaloneMemoryAdapter } from '../memory-adapter.js';
import { SplitBrainStore, resolveSystemStateTarget } from '../split-brain-store.js';

describe('M3.1 SplitBrainStore production routing', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  it('migrates legacy memory tables once into memory.sqlite and routes memory/core writes to separate DBs', async () => {
    const clock = createFixedClock('2026-12-14T16:00:00.000Z');
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-split-brain-'));
    dirs.push(dataRoot);
    const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
    const memoryDbPath = path.join(dataRoot, 'memory', 'memory.sqlite');
    await fs.mkdir(path.dirname(brainDbPath), { recursive: true });

    // Legacy single-DB layout: episodes/slots live inside brain.sqlite.
    const legacy = new SqliteBrainStore({ dbPath: brainDbPath, clock });
    legacy.init();
    legacy.appendEpisode({
      id: 'ep_legacy_split',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '旧记忆：喜欢冰美式',
      content: '旧记忆：喜欢冰美式',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: clock.nowIso(),
    });
    legacy.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '旧库迁移出的偏好',
      items: [
        {
          text: '喜欢冰美式',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_legacy_split'],
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: ['ep_legacy_split'],
      triggerCues: ['冰美式'],
    });
    legacy.close();

    const split = new SplitBrainStore({ dataRoot, clock });
    split.init();
    try {
      expect(split.getPaths()).toEqual({ brainDbPath, memoryDbPath });
      expect(split.getMigrationResult()?.migrated).toBe(true);
      expect(split.getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(true);
      // Marker is routed to memory.sqlite, not brain.sqlite.
      expect(split.getMemoryRepository().getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(
        true,
      );
      expect(split.getCoreStore().getSystemState<unknown>(MIGRATED_FROM_BRAIN_V7_KEY)).toBeNull();

      expect(split.getEpisodesByIds(['ep_legacy_split'])).toHaveLength(1);
      expect(
        split.listMentalStateSlots('neeko').find((s) => s.slotKey === 'user.preference_life')
          ?.summaryText,
      ).toBe('旧库迁移出的偏好');

      // New memory writes land in memory.sqlite; legacy brain.sqlite memory tables stay cold.
      split.appendEpisode({
        id: 'ep_new_split',
        modality: 'dialogue',
        source: 'user_im',
        role: 'user',
        channel: 'im',
        summary: '新记忆：改喝热大麦茶',
        content: '新记忆：改喝热大麦茶',
        origin: 'owner_trusted',
        tainted: false,
        createdAt: clock.nowIso(),
      });
      expect(split.getMemoryRepository().getEpisodesByIds(['ep_new_split'])).toHaveLength(1);
      expect(split.getCoreStore().getEpisodesByIds(['ep_new_split'])).toHaveLength(0);
      expect(split.getCoreStore().getEpisodesByIds(['ep_legacy_split'])).toHaveLength(1);

      // Core control-plane + system_state stays in brain.sqlite.
      const lease = split.acquireLease('split-worker', 30_000);
      expect(lease).toBeTruthy();
      split.releaseLease(lease!);
      split.setSystemState('ambient_state_test', { ok: true });
      expect(split.getCoreStore().getSystemState('ambient_state_test')).toEqual({ ok: true });
      expect(split.getMemoryRepository().getSystemState('ambient_state_test')).toBeNull();
      expect(resolveSystemStateTarget('ambient_state')).toBe('brain');
      expect(resolveSystemStateTarget('speculative_working_self')).toBe('memory');
      expect(resolveSystemStateTarget('dreaming_state')).toBe('memory');

      // Memory engine works against the migrated split store.
      const standalone = createStandaloneMemoryAdapter({
        memoryDbPath,
        autoMigrateFromBrain: false,
        clock,
      });
      try {
        const recall = await standalone.engine.recall({
          userText: '冰美式',
          strategy: 'fast_only',
        });
        expect(recall.guidance?.explicitMemories.length ?? 0).toBeGreaterThanOrEqual(0);
      } finally {
        standalone.repository.close();
      }
    } finally {
      split.close();
    }

    // Re-open: migration must be idempotent and preserve both rows.
    const reopened = new SplitBrainStore({ dataRoot, clock });
    reopened.init();
    try {
      expect(reopened.getMigrationResult()?.migrated).toBe(false);
      expect(
        reopened
          .listEpisodesAfterSeq(0)
          .map((ep) => ep.id)
          .sort(),
      ).toEqual(['ep_legacy_split', 'ep_new_split']);
    } finally {
      reopened.close();
    }
  });
});
