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
  type DreamingSpanLike,
  type DreamingTracerLike,
} from '../index.js';

interface RecordedSpan {
  name: string;
  attributes: Record<string, string | number | boolean>;
  exceptions: string[];
  statusCodes: number[];
  ended: boolean;
}

function createFakeTracer(): { tracer: DreamingTracerLike; spans: RecordedSpan[] } {
  const spans: RecordedSpan[] = [];
  const tracer: DreamingTracerLike = {
    async startActiveSpan<T>(
      name: string,
      options: { kind?: number; attributes?: Record<string, string | number | boolean> },
      fn: (span: DreamingSpanLike) => Promise<T>,
    ): Promise<T> {
      const record: RecordedSpan = {
        name,
        attributes: { ...(options.attributes ?? {}) },
        exceptions: [],
        statusCodes: [],
        ended: false,
      };
      spans.push(record);
      const span: DreamingSpanLike = {
        setAttribute(key, value) {
          record.attributes[key] = value;
        },
        recordException(error) {
          record.exceptions.push(error.message);
        },
        setStatus(status) {
          record.statusCodes.push(status.code);
        },
        end() {
          record.ended = true;
        },
      };
      return fn(span);
    },
  };
  return { tracer, spans };
}

describe('@neeko/memory Nightly Dreaming telemetry (#77)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-dreaming-tel-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('emits one gen_ai.chat span with model + token usage when a tracer is injected', async () => {
    const clock = createFixedClock('2026-11-23T04:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const stub = new StubReasoningProvider();
    const provider: ReasoningModelProvider = {
      providerId: 'spy-reasoning',
      async generateStructured<TOutput>(
        request: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        const response = await stub.generateStructured(request);
        return {
          ...response,
          usage: { inputTokens: 120, outputTokens: 45, cachedInputTokens: 30 },
        };
      },
      async generateWithTools(request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        return stub.generateWithTools(request);
      },
    };

    const { tracer, spans } = createFakeTracer();
    const result = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: provider,
      events: [
        {
          id: 'evt_1',
          source: 'github' as const,
          summary: 'CI fixed on feat/step4',
          timestamp: '2026-11-23T01:00:00.000Z',
          tags: ['ci'],
        },
      ],
      clock,
      tracer,
    });

    expect(result.executed).toBe(true);
    expect(spans).toHaveLength(1);
    const span = spans[0];
    expect(span?.name).toBe('gen_ai.chat');
    expect(span?.attributes['gen_ai.system']).toBe('spy-reasoning');
    expect(span?.attributes['neeko.brain.stage']).toBe('dreaming');
    expect(span?.attributes['gen_ai.usage.input_tokens']).toBe(120);
    expect(span?.attributes['gen_ai.usage.output_tokens']).toBe(45);
    // cached tokens stay separate — never folded into input_tokens
    expect(span?.attributes['gen_ai.usage.cache_read_input_tokens']).toBe(30);
    expect(span?.ended).toBe(true);
    expect(span?.exceptions).toEqual([]);
  });

  it('records the exception and still closes the span when the LLM call fails', async () => {
    const clock = createFixedClock('2026-11-23T04:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const provider: ReasoningModelProvider = {
      providerId: 'failing-reasoning',
      async generateStructured<TOutput>(
        _request: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        throw new Error('dreaming upstream down');
      },
      async generateWithTools(_request: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        throw new Error('unused');
      },
    };

    const { tracer, spans } = createFakeTracer();
    await expect(
      runNightlyDreaming({
        memoryStore: store,
        reasoningProvider: provider,
        events: [
          {
            id: 'evt_1',
            source: 'github' as const,
            summary: 'CI fixed',
            timestamp: '2026-11-23T01:00:00.000Z',
            tags: ['ci'],
          },
        ],
        clock,
        tracer,
      }),
    ).rejects.toThrow('dreaming upstream down');

    expect(spans).toHaveLength(1);
    expect(spans[0]?.exceptions).toEqual(['dreaming upstream down']);
    expect(spans[0]?.statusCodes).toContain(2);
    expect(spans[0]?.ended).toBe(true);
  });

  it('runs untraced when no tracer is injected (backward compatible)', async () => {
    const clock = createFixedClock('2026-11-23T04:00:00.000Z');
    const store = new FileMemoryStore({ rootDir: tmpDir, clock });
    await store.init();

    const result = await runNightlyDreaming({
      memoryStore: store,
      reasoningProvider: new StubReasoningProvider(),
      events: [],
      clock,
    });
    expect(result.executed).toBe(true);
  });
});
