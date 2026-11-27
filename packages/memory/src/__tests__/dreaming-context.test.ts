import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FileMemoryStore,
  removeTreeRobust,
  runNightlyDreaming,
  StubReasoningProvider,
} from '../index.js';

describe('@neeko/memory Step 4 Dreaming context upgrade', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-dreaming-ctx-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('forwards optional soulExcerpt and existingNoteSummaries without breaking stub parsing or idempotency', async () => {
    const clock = createFixedClock('2026-11-23T04:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const captured: ReasoningStructuredRequest<unknown>[] = [];
    const stub = new StubReasoningProvider();
    const spyProvider: ReasoningModelProvider = {
      providerId: 'spy-reasoning',
      async generateStructured<TOutput>(
        request: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        captured.push(request);
        return stub.generateStructured(request);
      },
      async generateWithTools(request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        return stub.generateWithTools(request);
      },
    };

    const events = [
      {
        id: 'evt_1',
        source: 'github' as const,
        summary: 'CI fixed on feat/step4',
        timestamp: '2026-11-23T01:00:00.000Z',
        tags: ['ci'],
      },
    ];

    const first = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: spyProvider,
      events,
      clock,
      soulExcerpt: '嘴硬心软，喜欢吐槽主人熬夜写代码。',
      existingNoteSummaries: [
        {
          slug: 'ci-patterns',
          title: 'CI 与构建观察记录',
          tags: ['ci', 'github'],
        },
      ],
    });

    expect(first.executed).toBe(true);
    expect(first.digestedCount).toBe(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.systemPrompt).toContain('嘴硬心软');
    const userPrompt = captured[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userPrompt).toContain('ci-patterns');
    expect(userPrompt).toContain('CI fixed on feat/step4');

    // StubReasoningProvider should only treat real `- ` event lines as highlights (not note index lines)
    const diary = await store.readDiary('2026-11-23');
    expect(diary).toContain('CI fixed on feat/step4');
    expect(diary).not.toContain('- [ci-patterns]');

    // Strict same-day idempotency remains intact
    const second = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: spyProvider,
      events,
      clock,
      soulExcerpt: '嘴硬心软，喜欢吐槽主人熬夜写代码。',
      existingNoteSummaries: [
        {
          slug: 'ci-patterns',
          title: 'CI 与构建观察记录',
          tags: ['ci', 'github'],
        },
      ],
    });
    expect(second.executed).toBe(false);
    expect(second.skipped).toBe(true);
    expect(captured).toHaveLength(1);
  });
});
