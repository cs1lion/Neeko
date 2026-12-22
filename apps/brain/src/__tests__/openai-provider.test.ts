import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInitialEmotionState } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildPersonaPromptMessages,
  createConfiguredProvidersFromEnv,
  formatMoodCue,
  OpenAICompatibleProvider,
} from '../openai-compatible-provider.js';

interface RecordedRequest {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

async function startFakeOpenAiServer(
  handler: (req: RecordedRequest, res: http.ServerResponse, index: number) => void,
): Promise<{
  baseUrl: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  let idx = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const rec: RecordedRequest = { path: req.url ?? '/', body };
      requests.push(rec);
      const currentIdx = idx;
      idx += 1;
      handler(rec, res, currentIdx);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    requests,
    close: async () => {
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface GatewayModelSeed {
  readonly model: string;
  readonly provider?: string;
  readonly state?: string;
}

function buildQuotaSnapshot(models: readonly GatewayModelSeed[]): Record<string, unknown> {
  return {
    ok: true,
    updatedAt: '2026-12-22T00:00:00.000Z',
    dateKey: '2026-12-22',
    activeLaneByProfile: {},
    credentials: [
      {
        id: 'google_a',
        provider: 'google',
        apiKeyEnv: 'SECRET_KEY_A',
        disabled: false,
        laneCount: models.length,
      },
    ],
    profiles: {
      'text.reason': models.map((seed, index) => ({
        laneId: `lane-${index}`,
        profile: 'text.reason',
        priority: index,
        model: seed.model,
        transport: 'google-openai-compat',
        credentialId: 'google_a',
        provider: seed.provider ?? 'google',
        apiKeyEnv: 'SECRET_KEY_A',
        baseUrl: 'https://example.invalid/v1',
        supportsTools: true,
        supportsJson: true,
        supportsVision: false,
        crossModelCompatible: true,
        state: seed.state ?? 'ready',
      })),
    },
  };
}

function createGatewayMock(options: {
  readonly quotaStatus?: number;
  readonly models: readonly GatewayModelSeed[];
}): { fetch: typeof fetch; chatModels: string[]; quotaAuth: string[] } {
  const chatModels: string[] = [];
  const quotaAuth: string[] = [];
  const mockFetch: typeof fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.endsWith('/health/quota')) {
      quotaAuth.push(headers.get('authorization') ?? '');
      if (options.quotaStatus !== undefined && options.quotaStatus !== 200) {
        return new Response(JSON.stringify({ error: 'quota unavailable' }), {
          status: options.quotaStatus,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(buildQuotaSnapshot(options.models)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
    chatModels.push(body.model ?? '');
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'gateway-ok' } }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetch: mockFetch, chatModels, quotaAuth };
}

function gatewayEnv(): Record<string, string | undefined> {
  return {
    NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
    NEEKO_INTERNAL_TOKEN: 'gw-internal-tok',
    NEEKO_MODEL_GATEWAY_PROFILE: 'text.reason',
  };
}

describe('OpenAICompatibleProvider (Step 4 T2)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn();
    }
  });

  it('extracts JSON from markdown fences, auto-downgrades 400 response_format, and tracks usage', async () => {
    const srv = await startFakeOpenAiServer((req, res, index) => {
      if (index === 0 && req.body.response_format) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format json_object is not supported' } }));
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content:
                  'Sure, here is the JSON:\n```json\n{"answer": "hello neeko", "score": 9}\n```\nDone!',
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 35 },
        }),
      );
    });
    closers.push(srv.close);

    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'test-model',
      jsonMode: 'auto',
      onUsage: (u) => usages.push(u),
    });

    const OutSchema = z.object({ answer: z.string(), score: z.number() });
    const first = await provider.generateStructured({
      systemPrompt: 'Respond JSON',
      messages: [{ role: 'user', content: 'hi' }],
      outputSchema: OutSchema,
    });

    expect(first.data).toEqual({ answer: 'hello neeko', score: 9 });
    expect(first.usage).toEqual({ inputTokens: 120, outputTokens: 35 });
    expect(usages).toEqual([{ inputTokens: 120, outputTokens: 35 }]);
    expect(srv.requests).toHaveLength(2);
    expect(srv.requests[0]?.body.response_format).toEqual({ type: 'json_object' });
    expect(srv.requests[1]?.body.response_format).toBeUndefined();

    // Subsequent call remembers json_object is unsupported and skips directly
    await provider.generateStructured({
      systemPrompt: 'Respond JSON',
      messages: [{ role: 'user', content: 'again' }],
      outputSchema: OutSchema,
    });
    expect(srv.requests).toHaveLength(3);
    expect(srv.requests[2]?.body.response_format).toBeUndefined();
  });

  it('extracts prompt-cache hit tokens from both OpenAI-compatible usage shapes', async () => {
    const usages: Array<{ inputTokens: number; outputTokens: number; cachedInputTokens?: number }> =
      [];
    const srv = await startFakeOpenAiServer((_req, res, index) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"answer":"ok"}' } }],
          usage:
            index === 0
              ? {
                  prompt_tokens: 100,
                  completion_tokens: 10,
                  prompt_tokens_details: { cached_tokens: 64 },
                }
              : {
                  prompt_tokens: 100,
                  completion_tokens: 10,
                  prompt_cache_hit_tokens: 32,
                },
        }),
      );
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'test-model',
      jsonMode: 'prompt_only',
      onUsage: (u) => usages.push(u),
    });
    const Schema = z.object({ answer: z.string() });

    const first = await provider.generateStructured({
      systemPrompt: 'JSON',
      messages: [{ role: 'user', content: 'first' }],
      outputSchema: Schema,
    });
    const second = await provider.generateStructured({
      systemPrompt: 'JSON',
      messages: [{ role: 'user', content: 'second' }],
      outputSchema: Schema,
    });

    expect(first.usage).toEqual({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 64 });
    expect(second.usage).toEqual({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 32 });
    expect(usages).toEqual([
      { inputTokens: 100, outputTokens: 10, cachedInputTokens: 64 },
      { inputTokens: 100, outputTokens: 10, cachedInputTokens: 32 },
    ]);
  });

  it('retries exactly once on Zod/JSON failure and throws cleanly if the repair attempt also fails', async () => {
    const srv = await startFakeOpenAiServer((_req, res, index) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (index === 0) {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '{"answer": 123}' } }],
            usage: { prompt_tokens: 50, completion_tokens: 10 },
          }),
        );
        return;
      }
      if (index === 1) {
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '{"answer": "fixed"}' } }],
            usage: { prompt_tokens: 70, completion_tokens: 12 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'not valid json at all' } }],
          usage: { prompt_tokens: 40, completion_tokens: 5 },
        }),
      );
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'test-model',
      jsonMode: 'prompt_only',
    });

    const Schema = z.object({ answer: z.string() });
    const repaired = await provider.generateStructured({
      systemPrompt: 'JSON',
      messages: [{ role: 'user', content: 'test' }],
      outputSchema: Schema,
    });
    expect(repaired.data).toEqual({ answer: 'fixed' });
    expect(srv.requests).toHaveLength(2);

    // Double failure stops after 1 retry (requests 2 & 3 -> total 4)
    await expect(
      provider.generateStructured({
        systemPrompt: 'JSON',
        messages: [{ role: 'user', content: 'fail twice' }],
        outputSchema: Schema,
      }),
    ).rejects.toThrow();
    expect(srv.requests).toHaveLength(4);
  });

  it('aborts hung upstream requests after timeoutMs and supports tool calls + persona model override', async () => {
    const srv = await startFakeOpenAiServer((req, res) => {
      if (req.body.model === 'hung-model') {
        // Never respond; let client abort cleanly
        setTimeout(() => {
          if (!res.writableEnded) res.end();
        }, 500);
        return;
      }

      if (Array.isArray(req.body.tools) && req.body.tools.length > 0) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'github.list_repos',
                        arguments: '{"limit": 3}',
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 80, completion_tokens: 20 },
          }),
        );
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  utterance: '笨蛋，我刚帮你扫了一眼仓库列表。',
                  channel: 'im',
                  priority: 'normal',
                  suggestedMoment: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 25 },
        }),
      );
    });
    closers.push(srv.close);

    const hungProvider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_k',
      model: 'hung-model',
      timeoutMs: 80,
    });
    await expect(
      hungProvider.generateWithTools({
        systemPrompt: 'tools',
        messages: [{ role: 'user', content: 'check' }],
        tools: [],
      }),
    ).rejects.toThrow();

    const dualProvider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_k',
      model: 'tool-brain-model',
      personaModel: 'persona-brain-model',
      jsonMode: 'prompt_only',
    });

    const toolRes = await dualProvider.generateWithTools({
      systemPrompt: 'tools',
      messages: [{ role: 'user', content: 'check repos' }],
      tools: [
        {
          name: 'github.list_repos',
          description: 'List repos',
          inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
        },
      ],
    });
    expect(toolRes.toolCalls).toEqual([
      { id: 'call_1', name: 'github.list_repos', arguments: { limit: 3 } },
    ]);
    expect(srv.requests.at(-1)?.body.model).toBe('tool-brain-model');

    const personaRes = await dualProvider.express({
      facts: [],
      soulExcerpt: 'SOUL',
      emotionState: createInitialEmotionState('2026-11-23T12:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-11-23T12:00:00.000Z',
    });
    expect(personaRes.utterance).toContain('仓库列表');
    expect(srv.requests.at(-1)?.body.model).toBe('persona-brain-model');
  });

  it('falls back cleanly to deterministic stubs when stub mode or key is absent', () => {
    const stubbed = createConfiguredProvidersFromEnv({});
    expect(stubbed.llmKeyPresent).toBe(false);
    expect(stubbed.providerId).toBe('stub-deterministic-reasoning');

    const explicitStub = createConfiguredProvidersFromEnv({
      NEEKO_PROVIDER_MODE: 'stub',
      NEEKO_LLM_API_KEY: 'ibsec_x',
      NEEKO_LLM_BASE_URL: 'https://api.deepseek.com/v1',
      NEEKO_LLM_MODEL: 'deepseek-chat',
    });
    expect(explicitStub.llmKeyPresent).toBe(true);
    expect(explicitStub.providerId).toBe('stub-deterministic-reasoning');

    const legacyStub = createConfiguredProvidersFromEnv({
      NEEKO_LLM_PROVIDER: 'stub',
      NEEKO_LLM_API_KEY: 'ibsec_x',
      NEEKO_LLM_BASE_URL: 'https://api.deepseek.com/v1',
      NEEKO_LLM_MODEL: 'deepseek-chat',
    });
    expect(legacyStub.llmKeyPresent).toBe(true);
    expect(legacyStub.providerId).toBe('stub-deterministic-reasoning');

    const blankCanonicalLegacyStub = createConfiguredProvidersFromEnv({
      NEEKO_PROVIDER_MODE: '',
      NEEKO_LLM_PROVIDER: 'stub',
      NEEKO_LLM_API_KEY: 'ibsec_x',
      NEEKO_LLM_BASE_URL: 'https://api.deepseek.com/v1',
      NEEKO_LLM_MODEL: 'deepseek-chat',
    });
    expect(blankCanonicalLegacyStub.llmKeyPresent).toBe(true);
    expect(blankCanonicalLegacyStub.providerId).toBe('stub-deterministic-reasoning');

    const live = createConfiguredProvidersFromEnv({
      NEEKO_LLM_API_KEY: 'ibsec_x',
      NEEKO_LLM_BASE_URL: 'https://api.deepseek.com/v1',
      NEEKO_LLM_MODEL: 'deepseek-chat',
    });
    expect(live.llmKeyPresent).toBe(true);
    expect(live.providerId).toBe('openai-compatible');
  });

  it('serializes assistant tool_calls before role=tool in multi-turn generateWithTools', async () => {
    const srv = await startFakeOpenAiServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'done' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'test-model',
    });

    await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [
        { role: 'user', content: 'check status' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_1', name: 'github.list_repos', arguments: { limit: 5 } }],
        },
        { role: 'tool', toolCallId: 'call_1', content: '{"count":1}' },
      ],
      tools: [],
    });

    const sentMessages = srv.requests[0]?.body.messages as Array<Record<string, unknown>>;
    expect(sentMessages[1]?.role).toBe('user');
    expect(sentMessages[2]).toMatchObject({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'github.list_repos', arguments: '{"limit":5}' },
        },
      ],
    });
    expect(sentMessages[3]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '{"count":1}',
    });
  });

  it('round-trips Gemini extra_content (thought_signature) on tool_calls across generateWithTools turns', async () => {
    const srv = await startFakeOpenAiServer((_req, res, index) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (index === 0) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_sig_1',
                      type: 'function',
                      function: { name: 'notes.read', arguments: '{"path":"a.md"}' },
                      extra_content: { google: { thought_signature: 'sig-abc-123' } },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'final answer' } }],
          usage: { prompt_tokens: 12, completion_tokens: 6 },
        }),
      );
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'gemini-4-helium',
    });

    const first = await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'read the note' }],
      tools: [],
    });
    expect(first.toolCalls).toHaveLength(1);
    expect(first.toolCalls[0]?.extraContent).toEqual({
      google: { thought_signature: 'sig-abc-123' },
    });

    await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [
        { role: 'user', content: 'read the note' },
        { role: 'assistant', content: '', toolCalls: first.toolCalls },
        { role: 'tool', toolCallId: 'call_sig_1', content: '{"text":"hi"}' },
      ],
      tools: [],
    });

    const secondMessages = srv.requests[1]?.body.messages as Array<Record<string, unknown>>;
    const assistantTurn = secondMessages[2] as { tool_calls: Array<Record<string, unknown>> };
    expect(assistantTurn.tool_calls[0]).toMatchObject({
      id: 'call_sig_1',
      function: { name: 'notes.read', arguments: '{"path":"a.md"}' },
      extra_content: { google: { thought_signature: 'sig-abc-123' } },
    });
  });

  it('sends multi-turn user/assistant messages, plain-language Chinese mood cue, and distilled objective facts in express()', async () => {
    const srv = await startFakeOpenAiServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  utterance: '日志我看完啦，lint 缺了个分号，顺手修一下就好。',
                  channel: 'im',
                  priority: 'normal',
                  suggestedMoment: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 80, completion_tokens: 20 },
        }),
      );
    });
    closers.push(srv.close);

    const provider = new OpenAICompatibleProvider({
      baseUrl: srv.baseUrl,
      apiKey: 'ibsec_placeholder',
      model: 'test-model',
      jsonMode: 'prompt_only',
    });

    const lowMood = createInitialEmotionState('2026-12-06T20:00:00.000Z');
    lowMood.current.valence = -0.45;
    lowMood.current.arousal = 0.3;
    lowMood.current.affection = 0.85;

    const cue = formatMoodCue(lowMood);
    expect(cue).toContain('有点低落、不太想多说');
    expect(cue).not.toMatch(/valence|arousal|affection|-0\.45/);

    await provider.express({
      facts: [
        {
          factId: 'fact_ci',
          source: 'github',
          category: 'github.inspect_ci',
          summary: 'PR #42 failed at lint step',
          severity: 'warning',
          details: {},
          untrusted: true,
          injectionSuspected: false,
          timestamp: '2026-12-06T20:00:00.000Z',
        },
        {
          factId: 'fact_obs',
          source: 'user_im',
          category: 'tool_brain_observation',
          summary: '好的，我明白了。为您查询到 PR #42 的 lint 失败原因是缺少分号。请问还有什么可以帮您？',
          severity: 'info',
          details: {
            userMessage: '帮我看下 CI 怎么挂了',
            toolObservation:
              '好的，我明白了。为您查询到 PR #42 的 lint 失败原因是缺少分号。请问还有什么可以帮您？',
          },
          untrusted: true,
          injectionSuspected: false,
          timestamp: '2026-12-06T20:00:00.000Z',
        },
      ],
      soulExcerpt: 'CORE_PERSONA_MARKER',
      emotionState: lowMood,
      recentMessages: [
        '主人: 今晚打算把 PR #42 合掉',
        'Neeko: 行呀，先跑一遍 CI 看看稳不稳',
        '主人: 帮我看下 CI 怎么挂了',
      ],
      nowIso: '2026-12-06T20:00:00.000Z',
    });

    const sentMessages = srv.requests[0]?.body.messages as Array<{ role: string; content: string }>;
    expect(sentMessages).toHaveLength(4);
    expect(sentMessages[0]?.role).toBe('system');
    expect(sentMessages[0]?.content).toContain('CORE_PERSONA_MARKER');
    expect(sentMessages[1]).toEqual({ role: 'user', content: '今晚打算把 PR #42 合掉' });
    expect(sentMessages[2]).toEqual({ role: 'assistant', content: '行呀，先跑一遍 CI 看看稳不稳' });

    const finalUser = sentMessages[3]!;
    expect(finalUser.role).toBe('user');
    // No single JSON blob dump of emotionState/recentMessages/facts
    expect(finalUser.content).not.toContain('"emotionState"');
    expect(finalUser.content).not.toMatch(/valence=|arousal=|affection=/);
    expect(finalUser.content).toContain('有点低落、不太想多说');
    expect(finalUser.content).toContain('主人本轮输入：帮我看下 CI 怎么挂了');
    expect(finalUser.content).toContain('- [github.inspect_ci · 外部数据] PR #42 failed at lint step');
    expect(finalUser.content).toContain('- [后台查证结论] PR #42 的 lint 失败原因是缺少分号。');
    expect(finalUser.content).not.toContain('好的，我明白了');
    expect(finalUser.content).not.toContain('为您查询到');
    expect(finalUser.content).not.toContain('请问还有什么可以帮您');

    // Pure helper check for non-duplicated recentMessages
    const built = buildPersonaPromptMessages({
      facts: [],
      soulExcerpt: 'CORE',
      emotionState: lowMood,
      recentMessages: ['主人: A', 'Neeko: B'],
      nowIso: '2026-12-06T20:00:00.000Z',
    });
    expect(built.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('routes through central model-gateway when NEEKO_MODEL_GATEWAY_URL is set while preserving direct env fallback', async () => {
    const captured: Array<{
      url: string;
      auth: string;
      profile: string;
      model: string;
    }> = [];
    const usages: Array<{ inputTokens: number; outputTokens: number; model?: string }> = [];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      captured.push({
        url: String(input),
        auth: headers.get('authorization') ?? '',
        profile: headers.get('x-neeko-profile') ?? '',
        model: body.model ?? '',
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'gateway-ok' } }],
          usage: { prompt_tokens: 40, completion_tokens: 12 },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-neeko-model': 'gemini-4-helium',
            'x-neeko-lane-id': 'text.reason::gemini-4-helium::google-a',
            'x-neeko-attempt': '1',
          },
        },
      );
    }) as typeof fetch;

    const configured = createConfiguredProvidersFromEnv(
      {
        NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
        NEEKO_INTERNAL_TOKEN: 'gw-internal-tok',
      },
      {
        fetchFn: mockFetch,
        onUsage: (u, meta) => usages.push({ ...u, model: meta?.model }),
      },
    );

    expect(configured.providerId).toBe('model-gateway');
    expect(configured.llmKeyPresent).toBe(true);
    expect(configured.modelPool).toBeUndefined();
    expect(configured.memoryProviders.mind).toBe(configured.reasoningProvider);

    const out = await configured.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hello gateway' }],
      tools: [],
    });
    expect(out.text).toBe('gateway-ok');
    expect(captured).toEqual([
      {
        url: 'http://127.0.0.1:4102/v1/chat/completions',
        auth: 'Bearer gw-internal-tok',
        profile: 'text.reason',
        model: 'text.reason',
      },
    ]);
    expect(usages).toEqual([{ inputTokens: 40, outputTokens: 12, model: 'gemini-4-helium' }]);
  });

  it('sends the gateway profile alias even when NEEKO_LLM_MODEL is set, and still honors an explicit NEEKO_MODEL_GATEWAY_MODEL pin', async () => {
    const captured: Array<{ profile: string; model: string }> = [];
    const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      captured.push({ profile: headers.get('x-neeko-profile') ?? '', model: body.model ?? '' });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'gateway-ok' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const legacyModelEnv = {
      NEEKO_MODEL_GATEWAY_URL: 'http://127.0.0.1:4102',
      NEEKO_INTERNAL_TOKEN: 'gw-internal-tok',
      NEEKO_LLM_BASE_URL: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
      NEEKO_LLM_MODEL: 'spark-x2.6-4b',
      NEEKO_LLM_API_KEY: 'legacy-direct-key',
    };
    const withoutGatewayModel = createConfiguredProvidersFromEnv(legacyModelEnv, {
      fetchFn: mockFetch,
    });
    await withoutGatewayModel.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });

    const withGatewayModel = createConfiguredProvidersFromEnv(
      { ...legacyModelEnv, NEEKO_MODEL_GATEWAY_MODEL: 'gemini-4-helium' },
      { fetchFn: mockFetch },
    );
    await withGatewayModel.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });

    expect(captured).toEqual([
      { profile: 'text.reason', model: 'text.reason' },
      { profile: 'text.reason', model: 'gemini-4-helium' },
    ]);
  });

  it('uses the persisted initialPreferredModel as the first gateway request model', async () => {
    const mock = createGatewayMock({
      models: [{ model: 'gemini-4-helium' }, { model: 'agnes-3.0-flash' }],
    });
    const configured = createConfiguredProvidersFromEnv(gatewayEnv(), {
      fetchFn: mock.fetch,
      initialPreferredModel: 'agnes-3.0-flash',
    });

    expect(configured.modelGatewayControl).toBeDefined();
    await configured.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });

    expect(mock.chatModels).toEqual(['agnes-3.0-flash']);
  });

  it('switches the active model via setPreferredModel, sends internal Bearer auth, and persists the choice', async () => {
    const persisted: Array<string | null> = [];
    const mock = createGatewayMock({
      models: [{ model: 'gemini-4-helium' }, { model: 'agnes-3.0-flash' }],
    });
    const configured = createConfiguredProvidersFromEnv(gatewayEnv(), {
      fetchFn: mock.fetch,
      onPreferredModelChange: (next) => persisted.push(next),
    });
    const control = configured.modelGatewayControl!;

    await control.setPreferredModel('agnes-3.0-flash');
    expect(mock.quotaAuth[0]).toBe('Bearer gw-internal-tok');
    expect(persisted).toEqual(['agnes-3.0-flash']);

    await configured.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });
    expect(mock.chatModels.at(-1)).toBe('agnes-3.0-flash');
    expect(configured.reasoningProvider.modelId).toBe('agnes-3.0-flash');
  });

  it('restores the default gateway alias after setPreferredModel(null)', async () => {
    const mock = createGatewayMock({
      models: [{ model: 'gemini-4-helium' }, { model: 'agnes-3.0-flash' }],
    });
    const configured = createConfiguredProvidersFromEnv(gatewayEnv(), {
      fetchFn: mock.fetch,
      initialPreferredModel: 'agnes-3.0-flash',
    });
    const control = configured.modelGatewayControl!;

    await control.setPreferredModel(null);
    expect(configured.reasoningProvider.modelId).toBe('text.reason');

    await configured.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });
    expect(mock.chatModels.at(-1)).toBe('text.reason');
  });

  it('rejects unknown model ids against the healthy gateway quota', async () => {
    const mock = createGatewayMock({
      models: [{ model: 'gemini-4-helium' }, { model: 'agnes-3.0-flash' }],
    });
    const configured = createConfiguredProvidersFromEnv(gatewayEnv(), {
      fetchFn: mock.fetch,
    });
    const control = configured.modelGatewayControl!;

    await expect(control.setPreferredModel('unknown-x')).rejects.toThrow(/Unknown model id/);
  });

  it('reports poolEnabled:false and rejects setter when the quota endpoint is unavailable', async () => {
    const mock = createGatewayMock({ quotaStatus: 500, models: [] });
    const configured = createConfiguredProvidersFromEnv(gatewayEnv(), {
      fetchFn: mock.fetch,
    });
    const control = configured.modelGatewayControl!;

    const selection = await control.getModelSelection();
    expect(selection.poolEnabled).toBe(false);
    expect(selection.models).toEqual([]);

    await expect(control.setPreferredModel('agnes-3.0-flash')).rejects.toThrow(
      'Model gateway quota unavailable',
    );
  });
});
