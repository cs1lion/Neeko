import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ATTR,
  SPAN_NAMES,
  initTelemetry,
  type JsonlSpanRecord,
} from '@neeko/telemetry';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpFastDecisionProvider } from '../voice/fast-decision-provider.js';
import { OpenAiFastVoiceLlmClient } from '../voice/fast-voice-llm.js';

function readRecords(traceDir: string): JsonlSpanRecord[] {
  const records: JsonlSpanRecord[] = [];
  for (const name of readdirSync(traceDir).filter((n) => n.endsWith('.jsonl'))) {
    for (const line of readFileSync(path.join(traceDir, name), 'utf8').trim().split('\n')) {
      if (line.length > 0) records.push(JSON.parse(line) as JsonlSpanRecord);
    }
  }
  return records;
}

function sseResponse(chunks: string[]): Response {
  return new Response(chunks.join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('Gateway voice dark-zone telemetry (#77)', () => {
  const tempDirs: string[] = [];
  const shutdowns: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (shutdowns.length > 0) {
      const fn = shutdowns.pop();
      if (fn) await fn();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTelemetry() {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-gw-tel-'));
    tempDirs.push(traceDir);
    const telemetry = initTelemetry({
      serviceName: 'neeko-gateway-test',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    shutdowns.push(() => telemetry.shutdown());
    return { telemetry, traceDir };
  }

  it('asks for stream usage, records tokens on gen_ai.chat, and degrades when usage is absent', async () => {
    const { telemetry, traceDir } = createTelemetry();
    const bodies: Array<Record<string, unknown>> = [];

    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'voice-model',
      tracer: telemetry.tracer,
      fetchFn: (async (_url: string, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"你好呀。"}}]}\n\n',
          'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":42,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":7}}}\n\n',
          'data: [DONE]\n\n',
        ]);
      }) as unknown as typeof fetch,
    });

    const controller = new AbortController();
    const result = await client.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '你好',
      signal: controller.signal,
      onTextDelta: () => {},
    });
    expect(result.fullText.length).toBeGreaterThan(0);
    expect(bodies[0]?.stream_options).toEqual({ include_usage: true });

    await telemetry.forceFlush();
    const turnSpans = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(turnSpans).toHaveLength(1);
    expect(turnSpans[0]?.attributes[ATTR.GEN_AI_REQUEST_MODEL]).toBe('voice-model');
    expect(turnSpans[0]?.attributes[ATTR.GEN_AI_USAGE_INPUT_TOKENS]).toBe(42);
    expect(turnSpans[0]?.attributes[ATTR.GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(9);
    expect(turnSpans[0]?.attributes[ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(7);
    expect(turnSpans[0]?.status.code).toBe('UNSET');

    // --- upstream that ignores stream_options: must not error ---------------
    const noUsageClient = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'voice-model',
      tracer: telemetry.tracer,
      fetchFn: (async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"嗯。"}}]}\n\n',
          'data: [DONE]\n\n',
        ])) as unknown as typeof fetch,
    });
    const noUsage = await noUsageClient.streamTurn({
      systemPrompt: 'sys',
      history: [],
      userText: '嗯',
      signal: new AbortController().signal,
      onTextDelta: () => {},
    });
    expect(noUsage.fullText.length).toBeGreaterThan(0);

    await telemetry.forceFlush();
    const all = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(all).toHaveLength(2);
    expect(all[1]?.attributes[ATTR.GEN_AI_USAGE_INPUT_TOKENS]).toBeUndefined();
    expect(all[1]?.status.code).toBe('UNSET');
  });

  it('records the exception on the gen_ai.chat span when the stream request fails', async () => {
    const { telemetry, traceDir } = createTelemetry();
    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'voice-model',
      tracer: telemetry.tracer,
      fetchFn: (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch,
    });

    await expect(
      client.streamTurn({
        systemPrompt: 'sys',
        history: [],
        userText: '你好',
        signal: new AbortController().signal,
        onTextDelta: () => {},
      }),
    ).rejects.toThrow();

    await telemetry.forceFlush();
    const spans = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.status.code).toBe('ERROR');
    expect(spans[0]?.events.map((e) => e.name)).toContain('exception');
  });

  it('wraps the call summary LLM call in gen_ai.chat with usage', async () => {
    const { telemetry, traceDir } = createTelemetry();
    const client = new OpenAiFastVoiceLlmClient({
      textBaseUrl: 'https://llm.test/v1',
      textApiKey: 'k',
      textModel: 'voice-model',
      tracer: telemetry.tracer,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '{"summaryText":"聊了两句。","todos":[]}',
                },
              },
            ],
            usage: { prompt_tokens: 15, completion_tokens: 4 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });

    const summary = await client.summarizeCall({
      transcriptHighlights: ['User: 你好'],
      validTurnCount: 1,
      endReason: 'client_close',
      durationSec: 12,
    });
    expect(summary.summaryText).toContain('聊了两句');

    await telemetry.forceFlush();
    const spans = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes['neeko.voice.llm.call']).toBe('summary');
    expect(spans[0]?.attributes[ATTR.GEN_AI_USAGE_INPUT_TOKENS]).toBe(15);
    expect(spans[0]?.attributes[ATTR.GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(4);
  });

  it('emits gen_ai.chat for FastDecision, records usage, and marks the failure on fallback', async () => {
    const { telemetry, traceDir } = createTelemetry();
    const provider = new HttpFastDecisionProvider({
      endpointUrl: 'https://decision.test/v1/chat/completions',
      apiKey: 'k',
      model: 'jev-test',
      mode: 'openai_compat',
      tracer: telemetry.tracer,
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '{"turnAction":"yield_and_listen","escalateToSlowBrain":true,"confidence":0.9}',
                },
              },
            ],
            usage: { prompt_tokens: 21, completion_tokens: 3 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    });

    const decision = await provider.decide({
      sessionId: 'vs_1',
      inputTurnId: 1,
      activeOutputTurnId: 0,
      transcript: '你好',
      isFinal: true,
      assistantBusy: false,
      playedMs: 0,
    });
    expect(decision.turnAction).toBe('yield_and_listen');
    expect(decision.source).toBe('remote');

    await telemetry.forceFlush();
    const spans = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes[ATTR.GEN_AI_REQUEST_MODEL]).toBe('jev-test');
    expect(spans[0]?.attributes[ATTR.GEN_AI_USAGE_INPUT_TOKENS]).toBe(21);
    expect(spans[0]?.attributes[ATTR.GEN_AI_USAGE_OUTPUT_TOKENS]).toBe(3);

    // --- transport failure: fallback still returns, span records the error ---
    const failing = new HttpFastDecisionProvider({
      endpointUrl: 'https://decision.test/v1/chat/completions',
      apiKey: 'k',
      model: 'jev-test',
      mode: 'openai_compat',
      tracer: telemetry.tracer,
      fetchFn: (async () => {
        throw new Error('decision upstream down');
      }) as unknown as typeof fetch,
    });
    const fallbackDecision = await failing.decide({
      sessionId: 'vs_1',
      inputTurnId: 2,
      activeOutputTurnId: 0,
      transcript: '你好',
      isFinal: true,
      assistantBusy: false,
      playedMs: 0,
    });
    expect(fallbackDecision.source).toBe('fallback');

    await telemetry.forceFlush();
    const all = readRecords(traceDir).filter((r) => r.name === SPAN_NAMES.GEN_AI_CHAT);
    expect(all).toHaveLength(2);
    expect(all[1]?.status.code).toBe('ERROR');
    expect(all[1]?.events.map((e) => e.name)).toContain('exception');
  });
});
