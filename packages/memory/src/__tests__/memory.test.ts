import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PathLike, RmOptions } from 'node:fs';
import { createFixedClock, createInitialEmotionState } from '@neeko/protocol';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileMemoryStore,
  parseFrontmatterDocument,
  removeTreeRobust,
  runNightlyDreaming,
  serializeFrontmatterDocument,
  StubReasoningProvider,
} from '../index.js';

function isErrnoCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === code;
}

describe('@neeko/memory', () => {
  let tmpDir: string;
  const createdDirs: string[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-memory-test-'));
    createdDirs.push(tmpDir);
  });

  afterEach(async () => {
    // Teardown races with producers that are still writing inside the tree:
    // fs.rm's own maxRetries does not cover ENOTEMPTY, so retry the whole pass.
    await removeTreeRobust(tmpDir);
  });

  it('parses and serializes CRLF frontmatter strictly from line 1 without corrupting body horizontal rules', () => {
    const raw =
      '---\r\ntitle: "Late Night Note"\r\ntags: ["coding", "care"]\r\ncount: 3\r\nactive: true\r\nempty: null\r\n---\r\nFirst paragraph.\r\n\r\n---\r\n\r\nSecond paragraph after HR.\r\n';
    const parsed = parseFrontmatterDocument(raw);
    expect(parsed.frontmatter).toEqual({
      title: 'Late Night Note',
      tags: ['coding', 'care'],
      count: 3,
      active: true,
      empty: null,
    });
    expect(parsed.body).toContain('Second paragraph after HR.');
    expect(parsed.body).toContain('\n---\n');

    // A document without line-1 frontmatter must NOT treat a body --- block as frontmatter
    const noHeader = 'Hello world\r\n---\r\nkey: value\r\n---\r\nEnd';
    const parsedNoHeader = parseFrontmatterDocument(noHeader);
    expect(parsedNoHeader.frontmatter).toEqual({});
    expect(parsedNoHeader.body).toBe(noHeader);

    const roundTrip = parseFrontmatterDocument(
      serializeFrontmatterDocument(parsed.frontmatter, parsed.body),
    );
    expect(roundTrip.frontmatter).toEqual(parsed.frontmatter);
    expect(roundTrip.body.trim()).toBe(parsed.body.trim());
  });

  it('initializes user_rules.md and rejects updates from untrusted inputs', async () => {
    const clock = createFixedClock('2026-11-22T10:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const rules = await store.readUserRules();
    expect(rules).toContain('untrusted');

    await expect(
      store.updateUserRules('# Hacked rules', 'untrusted'),
    ).rejects.toThrow(/untrusted/i);

    await store.updateUserRules('---\ntitle: "Custom Rules"\n---\nAlways protect secrets.', 'trusted');
    const updated = await store.readUserRules();
    expect(updated).toContain('Always protect secrets.');
  });

  it('indexes user_notes, loads bodies on demand, and blocks path traversal slugs', async () => {
    const clock = createFixedClock('2026-11-22T10:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const note = await store.upsertUserNote({
      slug: '../evil/../../secret',
      title: 'Owner Preferences',
      tags: ['tea', 'night'],
      summary: 'Prefers warm oolong tea at night.',
      content: 'Body line 1\n---\nBody line 2',
    });

    // Slug sanitized safely inside user_notes/
    expect(note.slug).not.toContain('..');
    expect(note.slug).not.toContain('/');
    const resolved = path.resolve(tmpDir, 'user_notes', `${note.slug}.md`);
    const exists = await fs.stat(resolved);
    expect(exists.isFile()).toBe(true);

    const index = await store.listUserNoteIndex();
    expect(index).toHaveLength(1);
    expect(index[0]?.title).toBe('Owner Preferences');

    const hits = await store.searchUserNotes('oolong', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.content).toContain('Body line 2');
  });

  it('bounds past_messages to 100 entries / 48h and bounds mood/dreaming event sets to maxAppliedEventIds', async () => {
    const clock = createFixedClock('2026-11-22T10:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock, maxAppliedEventIds: 10 });
    await store.init();

    // 1. Sliding past_messages window (48h + 100 max)
    await store.recordPastMessage({
      id: 'm_old',
      channel: 'im',
      topicKey: 'ci:main',
      content: 'CI failed on main',
    });
    expect(await store.hasRecentDuplicateMessage('ci:main', 'CI failed on main', 60)).toBe(true);

    clock.advanceMs(49 * 60 * 60_000);
    await store.recordPastMessage({
      id: 'm_new',
      channel: 'im',
      topicKey: 'greeting',
      content: 'Good morning!',
    });
    const list = await store.listPastMessages();
    expect(list.map((m) => m.id)).toEqual(['m_new']);

    // 2. Bounded lastAppliedEventIds (maxAppliedEventIds: 10) + mood replay idempotency
    let mood = createInitialEmotionState(clock.nowIso());
    for (let i = 0; i < 12; i++) {
      mood = {
        ...mood,
        current: { ...mood.current, valence: Math.min(1, 0.25 + i * 0.01) },
        updatedAt: clock.nowIso(),
      };
      await store.saveMoodState(mood, `evt_${i}`);
    }
    const loadedMood = await store.loadMoodState();
    expect(loadedMood.lastAppliedEventIds.length).toBeLessThanOrEqual(10);
    expect(loadedMood.lastAppliedEventIds.includes('evt_11')).toBe(true);
    expect(loadedMood.lastAppliedEventIds.includes('evt_0')).toBe(false);

    // Replaying evt_11 must be ignored idempotently
    const downgraded = {
      ...loadedMood.state,
      current: { ...loadedMood.state.current, valence: -0.9 },
    };
    const didSave = await store.saveMoodState(downgraded, 'evt_11');
    expect(didSave).toBe(false);
    const afterReplay = await store.loadMoodState();
    expect(afterReplay.state.current.valence).toBeCloseTo(loadedMood.state.current.valence, 4);
  }, 15_000); // ~15 sequential atomic fs writes; exceeds default 5s under full-suite load on Windows

  it('persists task_progress and executes nightly Dreaming idempotently on repeat runs', async () => {
    const clock = createFixedClock('2026-11-22T18:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    await store.saveTaskProgress({
      taskId: 'task_1',
      title: 'Fix CI workflow',
      status: 'waiting_approval',
      approvalId: 'appr_1',
      steps: ['inspected ci', 'prepared PR'],
      context: { pr: 12 },
      createdAt: clock.nowIso(),
      updatedAt: clock.nowIso(),
    });
    const foundByApproval = await store.findTaskProgressByApprovalId('appr_1');
    expect(foundByApproval?.taskId).toBe('task_1');

    // Seed excited mood before dreaming
    const excited = createInitialEmotionState(clock.nowIso());
    excited.current.valence = 0.9;
    excited.current.arousal = 0.9;
    await store.saveMoodState(excited);

    // Advance 4 hours to dreaming run (2026-11-22T22:00:00Z -> 2026-11-23 06:00 Asia/Shanghai or UTC 2026-11-22)
    clock.advanceMs(4 * 60 * 60_000);
    const reasoning = new StubReasoningProvider();
    const events = [
      {
        id: 'evt_a',
        source: 'github' as const,
        summary: 'CI failed on feat/audio and owner fixed it',
        timestamp: '2026-11-22T19:00:00.000Z',
        tags: ['ci', 'coding'],
      },
    ];

    const first = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: reasoning,
      events,
      clock,
    });
    expect(first.executed).toBe(true);
    expect(first.digestedCount).toBe(1);

    const moodAfterFirst = await store.loadMoodState();
    expect(moodAfterFirst.state.current.valence).toBeLessThan(0.9);

    const diaryFirst = await store.readDiary(first.diaryDate);
    expect(diaryFirst).toContain('CI failed on feat/audio');

    // Repeat Dreaming on the same day with the same events -> strict no-op
    clock.advanceMs(60 * 60_000);
    const second = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: reasoning,
      events,
      clock,
    });
    expect(second.executed).toBe(false);
    expect(second.skipped).toBe(true);

    const moodAfterSecond = await store.loadMoodState();
    expect(moodAfterSecond.state.current.valence).toBe(moodAfterFirst.state.current.valence);
    const diarySecond = await store.readDiary(first.diaryDate);
    expect(diarySecond).toBe(diaryFirst);

    const summary = await store.getMemorySummary(1);
    expect(summary.diaryCount).toBe(1);
    expect(summary.noteCount).toBeGreaterThanOrEqual(1);
    expect(summary.pendingApprovalCount).toBe(1);
  });

  it('persists hot mood_state & past_messages to SQLite WAL across restart and exports JSON snapshots on close', async () => {
    const clock = createFixedClock('2026-12-17T08:00:00.000Z');
    const store1 = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store1.init();

    await store1.recordPastMessage({
      id: 'm_wal_1',
      channel: 'im',
      topicKey: 'wal:test',
      content: 'Hot WAL message',
    });
    const mood = createInitialEmotionState(clock.nowIso());
    mood.current.valence = 0.77;
    await store1.saveMoodState(mood, 'evt_wal_1');

    // Simulate ungraceful restart (without calling store1.close()): a fresh store reads WAL state
    const store2 = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store2.init();
    const recoveredMessages = await store2.listPastMessages();
    expect(recoveredMessages.map((m) => m.id)).toEqual(['m_wal_1']);
    const recoveredMood = await store2.loadMoodState();
    expect(recoveredMood.state.current.valence).toBeCloseTo(0.77, 4);
    expect(recoveredMood.lastAppliedEventIds).toContain('evt_wal_1');

    // Graceful close exports human-readable JSON snapshots
    await store1.close();
    await store2.close();
    const pastJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'past_messages.json'), 'utf8'));
    const moodJson = JSON.parse(await fs.readFile(path.join(tmpDir, 'mood_state.json'), 'utf8'));
    expect(pastJson.messages.map((m: { id: string }) => m.id)).toEqual(['m_wal_1']);
    expect(moodJson.state.current.valence).toBeCloseTo(0.77, 4);
  });

  describe('removeTreeRobust', () => {
    async function makePopulatedTree(root: string): Promise<void> {
      const nested = path.join(root, 'voice-fix', 'chunks', 'deeper');
      await fs.mkdir(nested, { recursive: true });
      await fs.writeFile(path.join(root, 'top.txt'), 'top-level payload', 'utf8');
      await fs.writeFile(path.join(root, 'voice-fix', 'state.json'), '{"ok":true}\n', 'utf8');
      await fs.writeFile(path.join(nested, 'chunk-0.bin'), Buffer.from([0, 1, 2, 3]));
    }

    it('removes a populated nested tree completely', async () => {
      const target = path.join(tmpDir, 'remove-me-nested');
      await makePopulatedTree(target);

      await removeTreeRobust(target);

      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      // The parent tmpDir must survive so afterEach and sibling asserts still work.
      const parent = await fs.stat(tmpDir);
      expect(parent.isDirectory()).toBe(true);
    });

    it('resolves silently when the tree never existed (no throw)', async () => {
      const missing = path.join(tmpDir, 'never-created', 'deeply', 'nested');
      await expect(removeTreeRobust(missing)).resolves.toBeUndefined();

      // ENOTDIR: removing *through* a file must also count as already-gone.
      const blocker = path.join(tmpDir, 'blocker-file');
      await fs.writeFile(blocker, 'not a dir', 'utf8');
      await expect(removeTreeRobust(path.join(blocker, 'underneath'))).resolves.toBeUndefined();
    });

    it('wins the teardown race when a producer repopulates the tree mid-removal', async () => {
      const target = path.join(tmpDir, 'race-target');
      await makePopulatedTree(target);

      // Deterministic race: the first removal pass really deletes the tree, but
      // a producer lands a write inside it before that pass can finish rmdir'ing
      // the root, so it fails with ENOTEMPTY — exactly the CI failure mode that
      // fs.rm's maxRetries does NOT retry. The producer stops after one write,
      // so a later pass must succeed.
      let passes = 0;
      const realRm = fs.rm.bind(fs); // captured before spying; the mock must not call itself
      const rmSpy = vi
        .spyOn(fs, 'rm')
        .mockImplementation(async (rmPath: PathLike, rmOptions?: RmOptions) => {
          passes += 1;
          if (passes === 1) {
            await realRm(rmPath, { ...rmOptions, force: true }); // deletes what exists now...
            const producerDir = path.join(target, 'late-writes');
            await fs.mkdir(producerDir, { recursive: true });
            await fs.writeFile(
              path.join(producerDir, 'in-flight.bin'),
              'producer still here',
              'utf8',
            );
            // ...so the recursive rmdir of the root now finds it non-empty.
            throw Object.assign(
              new Error(`ENOTEMPTY: directory not empty, rmdir '${String(rmPath)}'`),
              { code: 'ENOTEMPTY', syscall: 'rmdir', path: String(rmPath) },
            );
          }
          await realRm(rmPath, { ...rmOptions, force: true });
        });

      try {
        await removeTreeRobust(target, { attempts: 5, retryDelayMs: 10 });
      } finally {
        rmSpy.mockRestore();
      }

      expect(passes).toBe(2); // one raced failure + one winning retry
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('throws the last error after exhausting attempts when removal keeps failing', async () => {
      const target = path.join(tmpDir, 'forever-locked');
      const nested = path.join(target, 'locked');
      await fs.mkdir(nested, { recursive: true });

      let removalPasses = 0;
      const realRm = fs.rm.bind(fs);
      const rmSpy = vi
        .spyOn(fs, 'rm')
        .mockImplementation(async (rmPath: PathLike, rmOptions?: RmOptions) => {
          removalPasses += 1;
          if (rmPath === target) {
            throw Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${String(rmPath)}'`), {
              code: 'ENOTEMPTY',
              errno: -39,
              syscall: 'rmdir',
              path: String(rmPath),
            });
          }
          return realRm(rmPath, rmOptions);
        });

      try {
        await expect(
          removeTreeRobust(target, { attempts: 3, retryDelayMs: 5 }),
        ).rejects.toMatchObject({ code: 'ENOTEMPTY' });
      } finally {
        rmSpy.mockRestore();
      }

      expect(removalPasses).toBe(3); // exactly `attempts` passes, no more
    });

    it('clears a populated tree while a real concurrent writer is still producing inside it', async () => {
      const target = path.join(tmpDir, 'live-producer');
      await makePopulatedTree(target);

      // Real race, no mocks: the producer keeps writing into the tree while
      // teardown runs, and exits as soon as its parent directory is gone.
      // Non-recursive mkdir means it can never resurrect the removed root, so
      // "gone" stays gone once a pass finally wins. This is the CI shape: an
      // early pass can hit ENOTEMPTY, and only retrying the whole removal ends it.
      let producerExited = false;
      let writes = 0;
      const writer = (async () => {
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          writes += 1;
          const dir = path.join(target, `chunk-${writes % 4}`);
          try {
            await fs.mkdir(dir);
            await fs.writeFile(path.join(dir, `frame-${writes}.bin`), Buffer.alloc(64, writes));
          } catch (err) {
            if (isErrnoCode(err, 'ENOENT') || isErrnoCode(err, 'ENOTDIR')) {
              break; // teardown won this round
            }
            // EEXIST: the chunk dir from an earlier pass is still there; keep going.
          }
          await new Promise((resolve) => setTimeout(resolve, 2));
        }
        producerExited = true;
      })();

      await removeTreeRobust(target, { attempts: 200, retryDelayMs: 10 });
      await writer;

      expect(producerExited).toBe(true);
      expect(writes).toBeGreaterThan(0);
      await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  afterAll(async () => {
    // Safety net: never leave neeko-memory-test-* temp dirs behind, even if a
    // test failed mid-way. The helper is ENOENT-safe, so dirs already removed
    // by afterEach are a no-op here.
    await Promise.all(createdDirs.splice(0).map((dir) => removeTreeRobust(dir)));
  });
});
