import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { GovernedBrain } from '../governed-brain.js';
import { SqliteBrainStore } from '../brain-store.js';

describe('M3.3 white-day live-delta wiring in GovernedBrain', () => {
  const dirs: string[] = [];
  const brains: GovernedBrain[] = [];

  afterEach(async () => {
    for (const brain of brains.splice(0)) await brain.stop().catch(() => undefined);
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  it('supersedes observation preferences immediately, resolves timer-less open loops, and emits somaticBias snapshot', async () => {
    const clock = createFixedClock('2026-12-14T15:00:00.000Z');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-live-delta-'));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'memory'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'live-delta-wiring',
      soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
      toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
    });
    await brain.start();
    brains.push(brain);

    const oldEp = brainStore.appendEpisode({
      id: 'ep_pref_old',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人喜欢冰美式',
      content: '主人说每天早上都要来一杯冰美式',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-01T08:00:00.000Z',
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '喜欢喝冰美式咖啡',
      items: [
        {
          text: '喜欢冰美式咖啡',
          epistemicKind: 'observation',
          confidence: 0.92,
          episodeIds: [oldEp.id],
          resolved: false,
          updatedAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [oldEp.id],
      triggerCues: ['咖啡', '冰美式'],
      evidenceSessionCount: 2,
    });
    const loopEp = brainStore.appendEpisode({
      id: 'ep_loop_old',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人说周末要修自行车刹车',
      content: '主人说周末要把自行车刹车修一下',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-10T10:00:00.000Z',
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '提醒主人修自行车刹车',
      items: [
        {
          text: '修自行车刹车',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [loopEp.id],
          resolved: false,
          updatedAt: '2026-12-10T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [loopEp.id],
      triggerCues: ['自行车刹车'],
    });

    await brain.enqueueEvent({
      id: 'evt_pref_reversal',
      source: 'user_im',
      idempotencyKey: 'pref:reversal:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: {
        text: '最近胃不舒服，戒了冰美式，以后改喝热大麦茶了',
        channelId: 'im_main',
      },
    });
    await brain.flush();

    const prefSlot = brainStore
      .listMentalStateSlots('neeko')
      .find((slot) => slot.slotKey === 'user.preference_life');
    expect(prefSlot).toBeDefined();
    expect(prefSlot!.items.some((item) => item.superseded === true)).toBe(true);
    expect(
      prefSlot!.items.some(
        (item) => item.superseded !== true && item.text.includes('大麦茶'),
      ),
    ).toBe(true);
    expect(prefSlot!.triggerCues?.some((cue) => cue.includes('大麦茶'))).toBe(true);

    await brain.enqueueEvent({
      id: 'evt_loop_resolve',
      source: 'user_im',
      idempotencyKey: 'loop:resolve:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '今天终于把自行车刹车修好了', channelId: 'im_main' },
    });
    await brain.flush();

    const loopSlot = brainStore
      .listMentalStateSlots('neeko')
      .find((slot) => slot.slotKey === 'relationship.open_loop');
    expect(loopSlot).toBeDefined();
    expect(loopSlot!.items.find((item) => item.text.includes('自行车刹车'))?.resolved).toBe(
      true,
    );

    const snapshot = await brain.getSnapshot();
    expect(snapshot.somaticBias).toBeDefined();
    for (const value of Object.values(snapshot.somaticBias!)) {
      expect(value).toBeGreaterThanOrEqual(-1);
      expect(value).toBeLessThanOrEqual(1);
    }
  });
});
