import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInitialEmotionState } from '@neeko/protocol';
import {
  ATTR,
  SPAN_NAMES,
  initTelemetry,
  type JsonlSpanRecord,
} from '@neeko/telemetry';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { OpenAICompatibleProvider } from '../openai-compatible-provider.js';

async function startFakeOpenAiServer(
  handler: (res: http.ServerResponse) => void,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => handler(res));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    close: async () => {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function readRecords(traceDir: string): JsonlSpanRecord[] {
  const records: JsonlSpanRecord[] = [];
  for (const name of readdirSync(traceDir).filter((n) => n.endsWith('.jsonl'))) {
    for (const line of readFileSync(path.join(traceDir, name), 'utf8').trim().split('\n')) {
      if (line.length > 0) records.push(JSON.parse(line) as JsonlSpanRecord);
    }
  }
  return records;
}

describe('Brain dark-zone telemetry (#77)', () => {
  const tempDirs: string[] = [];
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('emits exactly one gen_ai.chat span with usage for Stage B persona and never double-nests the main loop', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-brain-tel-'));
    tempDirs.push(traceDir);

    const srv = await startFakeOpenAiServer((res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content:
                  '{"utterance":"仓库列表我看过啦。","channel":"im","priority":"normal","suggestedMoment":null}',
              },
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 35,
            prompt_tokens_details: { cached_tokens: 30 },
          },
        }),
      );
    });
    closers.push(srv.close);

    const telemetry = initTelemetry({
      serviceName: 'neeko-brain-test',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    closers.push(() => telemetry.shutdown());

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'tool-brain-model',
      personaModel: 'persona-brain-model',
      jsonMode: 'prompt_only',
      tracer: telemetry.tracer,
    });

    const nowIso = '2026-11-23T12:00:00.000Z';

    // --- Stage B (previously a dark zone: usage was callback-only) ----------
    const personaOut = await provider.express({
      facts: [],
      soulExcerpt: 'SOUL',
      emotionState: createInitialEmotionState(nowIso),
      recentMessages: [],
      nowIso,
    });
    expect(personaOut.utterance).toContain('仓库列表');

    await telemetry.forceFlush();
    const stageB = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(stageB).toHaveLength(1);
    expect(stageB[0]?.attributes[ATTR.GEN_AI_REQUEST_MODEL]).toBe('persona-brain-model');
    expect(stageB[0]?.attributes['neeko.brain.stage']).toBe('persona');
    expect(stageB[0]?.attributes[ATTR.GEN_AI_USAGE_INPUT_TOKENS]).toBe(120);
    expect(stageB[0]?.attributes[ATTR.GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(35);
    // cached tokens stay separate; input_tokens is NOT inflated by them
    expect(stageB[0]?.attributes[ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(30);

    // --- Main loop: governed-brain already wraps gen_ai.chat ----------------
    const before = readRecords(traceDir).length;
    await telemetry.tracer.startActiveSpan(SPAN_NAMES.GEN_AI_CHAT, async (span) => {
      try {
        await provider.generateWithTools({
          systemPrompt: 'tools',
          messages: [{ role: 'user', content: 'check repos' }],
          tools: [],
        });
      } finally {
        span.end();
      }
    });
    await telemetry.forceFlush();

    const all = readRecords(traceDir);
    const mainLoopSpans = all
      .slice(before)
      .filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(mainLoopSpans).toHaveLength(1); // exactly the outer governed-brain span
    expect(mainLoopSpans[0]?.parent_span_id).toBeNull();

    // --- Structured path still returns usage to callers ---------------------
    const structured = await provider.generateStructured({
      systemPrompt: 'Respond JSON',
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: z.object({ utterance: z.string() }),
    });
    expect(structured.usage?.inputTokens).toBe(120);
    expect(structured.usage?.cachedInputTokens).toBe(30);
  });
});
