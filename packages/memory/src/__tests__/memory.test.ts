import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock, createInitialEmotionState } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FileMemoryStore,
  parseFrontmatterDocument,
  runNightlyDreaming,
  serializeFrontmatterDocument,
  StubReasoningProvider,
} from '../index.js';

describe('@neeko/memory', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-memory-test-'));
  });

  afterEach(async () => {
    // Windows may still hold handles during teardown; retry instead of failing the run.
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  });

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
});
