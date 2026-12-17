import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock, createInitialEmotionState } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmAdapter, MemoryRepository } from '../contracts/ports.js';
import { runChunkedDreamingV2 } from '../engine/dreaming-v2.js';
import { removeTreeRobust } from '../atomic-fs.js';
import { FileMemoryStore } from '../memory-store.js';

describe('Omitted Memory Closure Regressions (N-11, N-22)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-omitted-mem-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('N-11: concurrent hot-state mutation during exportHotStateSnapshots is not lost on close()', async () => {
    const clock = createFixedClock('2026-12-17T14:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const m1 = { ...createInitialEmotionState(clock.nowIso()), valence: 0.25 };
    const m2 = { ...createInitialEmotionState(clock.nowIso()), valence: 0.77 };

    await store.saveMoodState(m1, 'evt_m1');
    await store.recordPastMessage({
      id: 'pm_1',
      channel: 'im',
      topicKey: 't1',
      content: 'first message',
    });

    // Trigger export V1 and concurrently write V2 before V1 atomicWriteJson settles.
    const exportV1 = store.exportHotStateSnapshots();
    await store.saveMoodState(m2, 'evt_m2');
    await store.recordPastMessage({
      id: 'pm_2',
      channel: 'im',
      topicKey: 't2',
      content: 'second message',
    });
    await exportV1;

    // Graceful close MUST still detect writeVersion > exportedVersion and flush V2 to JSON.
    await store.close();

    const moodJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'mood_state.json'), 'utf8')) as {
      state: { valence: number };
    };
    const pastJson = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'past_messages.json'), 'utf8'),
    ) as { messages: Array<{ id: string }> };

    expect(moodJson.state.valence).toBe(0.77);
    expect(pastJson.messages.some((m) => m.id === 'pm_2')).toBe(true);
  });

  it('N-22: runChunkedDreamingV2 skips historical 20k episode scan when legacyCompletedEvents is empty', async () => {
    const clock = createFixedClock('2026-12-17T23:30:00.000Z');
    const listCalls: Array<{ afterSeq: number; limit?: number }> = [];
    const meta = new Map<string, unknown>([
      [
        'dreaming_state',
        {
          lastDigestedEventId: null,
          lastDigestedAt: '2026-12-17T23:00:00.000Z',
          lastDiaryDate: '2026-12-17',
          lastMoodDecayAt: null,
          digestedEventIds: [],
          lastDigestedEpisodeSeq: 500,
        },
      ],
    ]);

    const repo = {
      listEpisodesAfterSeq(afterSeq: number, opts?: { limit?: number }) {
        listCalls.push({ afterSeq, limit: opts?.limit });
        return [];
      },
      getSystemState<T>(key: string): T | undefined {
        return meta.get(key) as T | undefined;
      },
      setSystemState(key: string, value: unknown): void {
        meta.set(key, value);
      },
    } as unknown as MemoryRepository;

    const llm = {
      providerId: 'noop-llm',
      async generateJson() {
        throw new Error('should not invoke llm when skipped');
      },
    } as unknown as LlmAdapter;

    const res = await runChunkedDreamingV2({
      repository: repo,
      llmAdapter: llm,
      clock,
      diaryDate: '2026-12-17',
    });

    expect(res.skipped).toBe(true);
    // Must only query after cursorSeq=500; zero full scans from afterSeq=0!
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0]?.afterSeq).toBe(500);
  });
});
