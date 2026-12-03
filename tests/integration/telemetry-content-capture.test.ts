import { readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  systemClock,
  type ReasoningModelProvider,
} from '../../packages/protocol/src/index.js';
import { FileMemoryStore, removeTreeRobust } from '../../packages/memory/src/index.js';
import {
  ATTR,
  SPAN_NAMES,
  initTelemetry,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '../../packages/telemetry/src/index.js';
import { GovernedBrain, SqliteBrainStore } from '../../apps/brain/src/index.js';

function readBrainSpans(traceDir: string): JsonlSpanRecord[] {
  return readdirSync(traceDir)
    .filter((file) => file.endsWith('-neeko-brain.jsonl'))
    .flatMap((file) =>
      readFileSync(path.join(traceDir, file), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JsonlSpanRecord),
    );
}

describe('NEEKO_TRACE_CAPTURE_CONTENT gate (real GovernedBrain turn)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it(
    'records prompt hash by default and raw prompt/completion only when enabled',
    async () => {
      const previous = process.env.NEEKO_TRACE_CAPTURE_CONTENT;
      delete process.env.NEEKO_TRACE_CAPTURE_CONTENT;
      cleanups.push(async () => {
        if (previous === undefined) delete process.env.NEEKO_TRACE_CAPTURE_CONTENT;
        else process.env.NEEKO_TRACE_CAPTURE_CONTENT = previous;
      });

      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-it-capture-'));
      cleanups.push(() => removeTreeRobust(tmpDir));
      const traceDir = path.join(tmpDir, 'traces');
      const telemetry: TelemetryHandle = initTelemetry({
        serviceName: 'neeko-brain',
        traceDir,
        env: {},
        registerGlobal: false,
      });
      cleanups.push(async () => {
        await telemetry.forceFlush();
        await telemetry.shutdown();
      });

      const clock = systemClock;
      const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
      const brainStore = new SqliteBrainStore({
        dbPath: path.join(tmpDir, 'brain.sqlite'),
        clock,
      });
      brainStore.init();
      cleanups.push(async () => brainStore.close());

      const brain = new GovernedBrain({
        brainStore,
        memoryStore,
        clock,
        workerId: 'it-capture',
        maxToolTurns: 1,
        tracer: telemetry.tracer,
        modelId: 'it-capture-model',
        reasoningProvider: {
          providerId: 'it-capture-provider',
          async generateStructured() {
            throw new Error('generateStructured is not used in this test');
          },
          async generateWithTools() {
            return {
              text: 'capture reply',
              toolCalls: [],
              usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 3 },
            };
          },
        } as ReasoningModelProvider,
      });
      await brain.start();
      cleanups.push(async () => brain.stop());

      const enqueue = async (id: string): Promise<void> => {
        await brain.enqueueEvent({
          id,
          source: 'user_im',
          idempotencyKey: `capture:${id}`,
          timestamp: new Date().toISOString(),
          trustLevel: 'trusted',
          payload: { text: 'hello capture', channelId: 'feishu' },
        });
      };

      await enqueue('evt_capture_off');
      await brain.flush();
      await telemetry.forceFlush();
      const offSpans = readBrainSpans(traceDir);
      const offChat = offSpans.find((span) => span.name === SPAN_NAMES.GEN_AI_CHAT);
      expect(offChat).toBeDefined();
      expect(offChat?.attributes[ATTR.NEEKO_PROMPT_HASH]).toMatch(/^[0-9a-f]{12}$/);
      expect(offChat?.attributes[ATTR.NEEKO_SOUL_HASH]).toMatch(/^[0-9a-f]{12}$/);
      expect(offChat?.attributes[ATTR.GEN_AI_REQUEST_MODEL]).toBe('it-capture-model');
      expect(offChat?.attributes[ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(3);
      expect(offChat?.attributes[ATTR.NEEKO_PROMPT_CONTENT]).toBeUndefined();
      expect(offChat?.attributes[ATTR.NEEKO_COMPLETION_CONTENT]).toBeUndefined();

      process.env.NEEKO_TRACE_CAPTURE_CONTENT = '1';
      await enqueue('evt_capture_on');
      await brain.flush();
      await telemetry.forceFlush();
      const onSpans = readBrainSpans(traceDir);
      const onChat = onSpans.find(
        (span) =>
          span.name === SPAN_NAMES.GEN_AI_CHAT &&
          String(span.attributes[ATTR.NEEKO_TURN_ID]) === 'evt_capture_on',
      );
      expect(onChat).toBeDefined();
      expect(onChat?.attributes[ATTR.NEEKO_PROMPT_CONTENT]).toContain('hello capture');
      expect(typeof onChat?.attributes[ATTR.NEEKO_COMPLETION_CONTENT]).toBe('string');

      if (previous === undefined) delete process.env.NEEKO_TRACE_CAPTURE_CONTENT;
      else process.env.NEEKO_TRACE_CAPTURE_CONTENT = previous;
    },
    30_000,
  );
});
