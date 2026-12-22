import { describe, expect, it } from 'vitest';
import { InMemoryModelPoolStore, ModelPool } from '@neeko/model-pool';
import { createConfiguredProvidersFromEnv } from '../openai-compatible-provider.js';
import { PooledReasoningModelProvider } from '../pooled-provider.js';

function okJsonResponse(content: string, promptTokens = 10, completionTokens = 5): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

describe('PooledReasoningModelProvider & createConfiguredProvidersFromEnv', () => {
  it('fails over key A (PerDay) -> key B (PerDay) -> older model -> fallback provider', async () => {
    const calls: Array<{ url: string; model: string; auth: string }> = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      calls.push({ url, model: body.model ?? '', auth });

      if (body.model === 'gemini-4-hydrogen' && auth === 'Bearer ibsec_google_a') {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              status: 'RESOURCE_EXHAUSTED',
              message: 'GenerateRequestsPerDay exceeded',
              details: [{ violations: [{ quotaId: 'GenerateRequestsPerDay' }] }],
            },
          }),
          { status: 429 },
        );
      }
      if (body.model === 'gemini-4-hydrogen' && auth === 'Bearer ibsec_google_b') {
        return new Response(
          JSON.stringify({
            error: {
              code: 429,
              status: 'RESOURCE_EXHAUSTED',
              message: 'GenerateRequestsPerDay exceeded',
              details: [{ violations: [{ quotaId: 'GenerateRequestsPerDay' }] }],
            },
          }),
          { status: 429 },
        );
      }
      if (body.model === 'gemini-3.8-flash') {
        return new Response('model not found', { status: 404 });
      }
      return okJsonResponse(JSON.stringify({ ok: true }));
    }) as typeof fetch;

    const pool = new ModelPool({
      config: {
        credentials: {
          'google-a': { id: 'google-a', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_A' },
          'google-b': { id: 'google-b', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_B' },
          fallback: {
            id: 'fallback',
            provider: 'openai-compatible',
            apiKeyEnv: 'NEEKO_LLM_API_KEY',
            baseUrl: 'https://fallback.example/v1',
          },
        },
        profiles: {
          'text.reason': [
            { model: 'gemini-4-hydrogen', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'] },
            { model: 'gemini-3.8-flash', transport: 'google-openai-compat', credentials: ['google-a'] },
            { model: 'spark-x2.6-4b', transport: 'openai-compat', credentials: ['fallback'] },
          ],
        },
      },
      store: new InMemoryModelPoolStore(),
    });

    const provider = new PooledReasoningModelProvider({
      pool,
      env: {
        NEEKO_GOOGLE_KEY_A: 'ibsec_google_a',
        NEEKO_GOOGLE_KEY_B: 'ibsec_google_b',
        NEEKO_LLM_API_KEY: 'ibsec_fallback',
      },
      fetchFn: mockFetch,
    });

    const res = await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });
    expect(res.text).toContain('"ok":true');
    expect(calls.map((c) => `${c.model}:${c.auth}`)).toEqual([
      'gemini-4-hydrogen:Bearer ibsec_google_a',
      'gemini-4-hydrogen:Bearer ibsec_google_b',
      'gemini-3.8-flash:Bearer ibsec_google_a',
      'spark-x2.6-4b:Bearer ibsec_fallback',
    ]);
  });

  it('never fails over on 400 / safety errors and redacts keys from thrown errors', async () => {
    const secret = 'sk-super-secret-google-key';
    let calls = 0;
    const mockFetch = (async () => {
      calls += 1;
      return new Response(`Invalid argument SAFETY for key ${secret}`, { status: 400 });
    }) as typeof fetch;

    const pool = new ModelPool({
      config: {
        credentials: {
          'google-a': { id: 'google-a', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_A' },
          'google-b': { id: 'google-b', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_B' },
        },
        profiles: {
          'text.reason': [
            { model: 'gemini-4-hydrogen', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'] },
          ],
        },
      },
      store: new InMemoryModelPoolStore(),
    });

    const provider = new PooledReasoningModelProvider({
      pool,
      env: {
        NEEKO_GOOGLE_KEY_A: secret,
        NEEKO_GOOGLE_KEY_B: 'other-key',
      },
      fetchFn: mockFetch,
    });

    await expect(
      provider.generateWithTools({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    ).rejects.toThrow(/\[REDACTED\]/);
    expect(calls).toBe(1);
    // Lane must stay healthy after a 400 bad_request.
    expect(pool.getSnapshot().profiles['text.reason']![0]!.state).toBe('ready');
  });

  it('auto-activates ModelPool in createConfiguredProvidersFromEnv when NEEKO_GOOGLE_KEY_A is set', () => {
    const configured = createConfiguredProvidersFromEnv(
      {
        NEEKO_GOOGLE_KEY_A: 'ibsec_a',
        NEEKO_GOOGLE_KEY_B: 'ibsec_b',
        NEEKO_LLM_BASE_URL: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
        NEEKO_LLM_MODEL: 'spark-x2.6-4b',
        NEEKO_LLM_API_KEY: 'ibsec_xunfei',
      },
      { modelPoolDbPath: ':memory:' },
    );

    expect(configured.providerId).toBe('model-pool');
    expect(configured.llmKeyPresent).toBe(true);
    expect(configured.modelPool).toBeDefined();
    const snap = configured.modelPool!.getSnapshot();
    expect(snap.credentials.map((c) => c.id)).toEqual(['google-a', 'google-b', 'primary-llm']);
    expect(snap.profiles['text.reason']![0]!.model).toBe('gemini-4-helium');
    expect(snap.profiles['text.reason']!.at(-1)!.model).toBe('spark-x2.6-4b');
    configured.modelPool!.close();
  });

  it('respects totalDeadlineMs and aborts immediately without retrying other lanes when signal aborts', async () => {
    let calls = 0;
    const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    }) as typeof fetch;

    const pool = new ModelPool({
      config: {
        credentials: {
          'google-a': { id: 'google-a', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_A' },
          'google-b': { id: 'google-b', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_B' },
        },
        profiles: {
          'text.reason': [
            { model: 'gemini-4-hydrogen', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'] },
          ],
        },
      },
      store: new InMemoryModelPoolStore(),
    });

    const provider = new PooledReasoningModelProvider({
      pool,
      env: {
        NEEKO_GOOGLE_KEY_A: 'ibsec_a',
        NEEKO_GOOGLE_KEY_B: 'ibsec_b',
      },
      timeoutMs: 5_000,
      totalDeadlineMs: 120,
      fetchFn: mockFetch,
    });

    const t0 = Date.now();
    await expect(
      provider.generateWithTools({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    ).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(calls).toBe(1);

    // Caller abort must not penalize the healthy lane or fail over to google-b.
    const pool2 = new ModelPool({
      config: {
        credentials: {
          'google-a': { id: 'google-a', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_A' },
          'google-b': { id: 'google-b', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_B' },
        },
        profiles: {
          'text.reason': [
            { model: 'gemini-4-hydrogen', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'] },
          ],
        },
      },
      store: new InMemoryModelPoolStore(),
    });
    let calls2 = 0;
    const provider2 = new PooledReasoningModelProvider({
      pool: pool2,
      env: { NEEKO_GOOGLE_KEY_A: 'ibsec_a', NEEKO_GOOGLE_KEY_B: 'ibsec_b' },
      timeoutMs: 5_000,
      totalDeadlineMs: 5_000,
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        calls2 += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      }) as typeof fetch,
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Caller cancel', 'AbortError')), 20);
    await expect(
      provider2.generateWithTools({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(calls2).toBe(1);
    expect(pool2.getSnapshot().profiles['text.reason']![0]!.state).toBe('ready');
    expect(pool2.getSnapshot().profiles['text.reason']![0]!.consecutiveFailures).toBe(0);
  });
});
