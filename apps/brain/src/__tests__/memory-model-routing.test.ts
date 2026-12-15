import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust, SqliteMemoryRepository, createMemoryEngine } from '@neeko/memory';
import {
  BrainHealthStatusSchema,
  createFixedClock,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningModelProvider,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import {
  isLoopbackBaseUrl,
  resolveExplicitMemoryTimeoutMs,
  resolveMemoryModelRoute,
  toPublicMemoryModelRoute,
  type BaseReasoningEndpoint,
} from '../memory-model-routing.js';
import {
  createConfiguredProvidersFromEnv,
  resolveThinkingDisableStyle,
} from '../openai-compatible-provider.js';

const BASE_ENDPOINT: BaseReasoningEndpoint = {
  providerId: 'openai-compatible',
  baseUrl: 'https://base.example/v1',
  apiKey: 'base-secret-key',
  model: 'base-model',
  jsonMode: 'auto',
  timeoutMs: 30_000,
  live: true,
};

async function startFakeOpenAiServer(): Promise<{
  baseUrl: string;
  requests: Array<{
    model: string;
    auth: string | undefined;
    path: string;
    body: Record<string, unknown>;
  }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{
    model: string;
    auth: string | undefined;
    path: string;
    body: Record<string, unknown>;
  }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      requests.push({
        model: String(body.model ?? ''),
        auth: req.headers.authorization,
        path: req.url ?? '/',
        body,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"ok":true}' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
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

describe('Flexible memory model routing', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  it('inherits base endpoint by default and supports per-role model/endpoint overrides', () => {
    const inherited = resolveMemoryModelRoute('mind', {}, BASE_ENDPOINT);
    expect(inherited).toMatchObject({
      mode: 'inherit',
      providerId: 'openai-compatible',
      model: 'base-model',
      reason: 'no_override',
      hasApiKey: true,
    });
    expect(inherited.endpoint).toBeUndefined();

    const mindModel = resolveMemoryModelRoute(
      'mind',
      { NEEKO_MEMORY_MIND_MODEL: 'mind-small' },
      BASE_ENDPOINT,
    );
    expect(mindModel).toMatchObject({
      mode: 'override',
      model: 'mind-small',
      reason: 'model_override',
      hasApiKey: true,
    });
    expect(mindModel.endpoint).toMatchObject({
      baseUrl: 'https://base.example/v1',
      apiKey: 'base-secret-key',
      model: 'mind-small',
      timeoutMs: 30_000,
    });

    const dreamShared = resolveMemoryModelRoute(
      'dreaming',
      { NEEKO_MEMORY_MODEL: 'shared-memory-model' },
      BASE_ENDPOINT,
    );
    expect(dreamShared).toMatchObject({
      mode: 'override',
      model: 'shared-memory-model',
      reason: 'model_override',
    });

    const roleBeatsShared = resolveMemoryModelRoute(
      'mind',
      {
        NEEKO_MEMORY_MODEL: 'shared-memory-model',
        NEEKO_MEMORY_MIND_MODEL: 'mind-specific',
      },
      BASE_ENDPOINT,
    );
    expect(roleBeatsShared.model).toBe('mind-specific');
  });

  it('enforces origin-bound credential inheritance and never forwards the base key cross-origin', () => {
    const mismatched = resolveMemoryModelRoute(
      'mind',
      {
        NEEKO_MEMORY_MIND_BASE_URL: 'https://evil.example/v1',
        NEEKO_MEMORY_MIND_MODEL: 'mind-small',
      },
      BASE_ENDPOINT,
    );
    expect(mismatched.mode).toBe('inherit');
    expect(mismatched.reason).toBe('api_key_origin_mismatch');
    expect(mismatched.endpoint).toBeUndefined();
    expect(JSON.stringify(mismatched)).not.toContain('base-secret-key');

    const explicitKey = resolveMemoryModelRoute(
      'mind',
      {
        NEEKO_MEMORY_MIND_BASE_URL: 'https://other.example/v1',
        NEEKO_MEMORY_MIND_MODEL: 'mind-small',
        NEEKO_MEMORY_MIND_API_KEY: 'mind-specific-key',
      },
      BASE_ENDPOINT,
    );
    expect(explicitKey.mode).toBe('override');
    expect(explicitKey.endpoint).toMatchObject({
      baseUrl: 'https://other.example/v1',
      apiKey: 'mind-specific-key',
      model: 'mind-small',
    });
    // Public route metadata is secret-free even when an explicit key is resolved.
    expect(JSON.stringify(toPublicMemoryModelRoute(explicitKey))).not.toContain(
      'mind-specific-key',
    );

    const sharedKey = resolveMemoryModelRoute(
      'dreaming',
      {
        NEEKO_MEMORY_BASE_URL: 'https://memory.example/v1',
        NEEKO_MEMORY_MODEL: 'dream-model',
        NEEKO_MEMORY_API_KEY: 'memory-shared-key',
      },
      BASE_ENDPOINT,
    );
    expect(sharedKey.mode).toBe('override');
    expect(sharedKey.endpoint?.apiKey).toBe('memory-shared-key');
    expect(sharedKey.endpoint?.baseUrl).toBe('https://memory.example/v1');
  });

  it('honors inherit/stub modes, global stub kill switch, and ignores invalid fields', () => {
    const globalStub = resolveMemoryModelRoute(
      'mind',
      {
        NEEKO_PROVIDER_MODE: 'stub',
        NEEKO_MEMORY_MIND_MODEL: 'mind-small',
        NEEKO_MEMORY_MIND_BASE_URL: 'https://other.example/v1',
        NEEKO_MEMORY_MIND_API_KEY: 'k',
      },
      BASE_ENDPOINT,
    );
    expect(globalStub.mode).toBe('stub');
    expect(globalStub.reason).toBe('global_stub');

    const sharedStub = resolveMemoryModelRoute(
      'mind',
      { NEEKO_MEMORY_MODE: 'stub' },
      BASE_ENDPOINT,
    );
    expect(sharedStub.mode).toBe('stub');

    const roleInherit = resolveMemoryModelRoute(
      'mind',
      { NEEKO_MEMORY_MODE: 'stub', NEEKO_MEMORY_MIND_MODE: 'inherit' },
      BASE_ENDPOINT,
    );
    expect(roleInherit.mode).toBe('inherit');
    expect(roleInherit.reason).toBe('explicit_inherit');

    const invalidOnly = resolveMemoryModelRoute(
      'dreaming',
      {
        NEEKO_MEMORY_DREAMING_JSON_MODE: 'bogus',
        NEEKO_MEMORY_DREAMING_TIMEOUT_MS: 'not-a-number',
      },
      BASE_ENDPOINT,
    );
    expect(invalidOnly.mode).toBe('inherit');
    expect(invalidOnly.reason).toBe('no_override');

    // Short legacy-looking NEEKO_MIND_* keys are not consumed (avoids NEEKO_MIND_STRATEGY collision).
    const shortAlias = resolveMemoryModelRoute(
      'mind',
      { NEEKO_MIND_MODEL: 'should-not-route' },
      BASE_ENDPOINT,
    );
    expect(shortAlias.mode).toBe('inherit');
  });

  it('creates independent providers per role and wires shared usage callbacks/tracing options', async () => {
    const server = await startFakeOpenAiServer();
    const usages: Array<{ inputTokens: number; outputTokens: number }> = [];
    try {
      const configured = createConfiguredProvidersFromEnv(
        {
          NEEKO_PROVIDER_MODE: 'auto',
          NEEKO_LLM_BASE_URL: server.baseUrl,
          NEEKO_LLM_MODEL: 'base-model',
          NEEKO_LLM_API_KEY: 'base-key',
          NEEKO_MEMORY_MIND_MODEL: 'mind-model',
          NEEKO_MEMORY_DREAMING_MODEL: 'dream-model',
        },
        { onStructuredUsage: (usage) => usages.push(usage) },
      );

      expect(configured.memoryModelRoutes.mind).toMatchObject({
        mode: 'override',
        model: 'mind-model',
        reason: 'model_override',
      });
      expect(configured.memoryModelRoutes.dreaming).toMatchObject({
        mode: 'override',
        model: 'dream-model',
      });
      expect(configured.memoryProviders.mind).not.toBe(configured.reasoningProvider);
      expect(configured.memoryProviders.dreaming).not.toBe(configured.memoryProviders.mind);

      const schema = z.object({ ok: z.boolean() });
      await configured.memoryProviders.mind.generateStructured({
        systemPrompt: 'mind',
        messages: [{ role: 'user', content: 'a' }],
        outputSchema: schema,
      });
      await configured.memoryProviders.dreaming.generateStructured({
        systemPrompt: 'dream',
        messages: [{ role: 'user', content: 'b' }],
        outputSchema: schema,
      });
      await configured.reasoningProvider.generateStructured({
        systemPrompt: 'base',
        messages: [{ role: 'user', content: 'c' }],
        outputSchema: schema,
      });

      expect(server.requests.map((r) => r.model)).toEqual([
        'mind-model',
        'dream-model',
        'base-model',
      ]);
      expect(server.requests.every((r) => r.auth === 'Bearer base-key')).toBe(true);
      expect(usages).toHaveLength(3);
    } finally {
      await server.close();
    }
  });

  it('supports injected custom per-role providers without any env endpoint', () => {
    const custom: ReasoningModelProvider = {
      providerId: 'custom-mind-provider',
      async generateWithTools() {
        return { text: '', toolCalls: [] };
      },
      async generateStructured<T>(
        req: ReasoningStructuredRequest<T>,
      ): Promise<ReasoningStructuredResponse<T>> {
        return { data: req.outputSchema.parse({}) };
      },
    };
    const configured = createConfiguredProvidersFromEnv(
      {},
      { memoryProviders: { mind: custom } },
    );
    expect(configured.memoryProviders.mind).toBe(custom);
    expect(configured.memoryModelRoutes.mind).toMatchObject({
      mode: 'custom',
      providerId: 'custom-mind-provider',
      reason: 'injected_provider',
    });
    expect(configured.memoryProviders.dreaming.providerId).toBe(
      'stub-deterministic-reasoning',
    );
  });

  it('MemoryEngine routes recall to mind adapter and consolidate to dreaming adapter', async () => {
    const clock = createFixedClock('2026-12-14T12:00:00.000Z');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-role-adapters-'));
    dirs.push(dir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'mem'), clock });
    await memoryStore.init();
    const repo = new SqliteMemoryRepository({ dbPath: ':memory:', clock });
    repo.init();
    const calls: string[] = [];
    const makeAdapter = (id: string): ReasoningModelProvider => ({
      providerId: id,
      async generateWithTools() {
        return { text: '', toolCalls: [] };
      },
      async generateStructured<T>(
        req: ReasoningStructuredRequest<T>,
      ): Promise<ReasoningStructuredResponse<T>> {
        calls.push(id);
        const isDreamPrompt = req.systemPrompt.includes('Distill clean owner-trusted episodes');
        const data = isDreamPrompt
          ? {
              diaryTitle: '测试日记',
              diaryHighlights: ['完成了路由验证'],
              reflection: '保持清晰边界。',
              noteUpdates: [],
              slotUpdates: [],
            }
          : {
              thinking: '需要回忆测试事实。',
              tentativeIntent: '核对测试事实。',
              interactionMode: 'companion',
              selectedSlots: [
                { id: slotId, discretion: 'explicit_mention' },
              ],
              selectedEpisodeIds: [],
            };
        return { data: req.outputSchema.parse(data) };
      },
    });
    const base = makeAdapter('base-adapter');
    const mind = makeAdapter('mind-adapter');
    const dreaming = makeAdapter('dreaming-adapter');
    const slot = repo.upsertMentalStateSlot({
      slotKey: 'user.reality_context',
      summaryText: '正在验证记忆模型路由',
      triggerCues: ['验证', '路由'],
      provenanceEpisodeIds: ['ep_role_1'],
      updatedAt: clock.nowIso(),
    });
    const slotId = slot.id;
    repo.appendEpisode({
      id: 'ep_role_1',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '验证记忆模型路由',
      content: '主人正在验证记忆模型路由。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-14T10:00:00.000Z',
    });
    const engine = createMemoryEngine({
      repository: repo,
      memoryStore,
      clock,
      llmAdapter: base,
      mindLlmAdapter: mind,
      dreamingLlmAdapter: dreaming,
    });
    try {
      await engine.recall({
        userText: '帮我回忆一下验证记忆模型路由',
        strategy: 'llm_preferred',
        recentTurns: [],
      });
      await engine.consolidate({ diaryDate: '2026-12-14' });
      expect(calls).toContain('mind-adapter');
      expect(calls).toContain('dreaming-adapter');
      expect(calls).not.toContain('base-adapter');
    } finally {
      repo.close();
    }
  });

  it('M7.1: supports keyless loopback endpoints, DISABLE_THINKING body fields, explicit timeout passthrough, and /internal/health route metadata', async () => {
    expect(isLoopbackBaseUrl('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLoopbackBaseUrl('http://localhost:8000/v1')).toBe(true);
    expect(isLoopbackBaseUrl('http://[::1]:8080/v1')).toBe(true);
    expect(isLoopbackBaseUrl('https://remote.example/v1')).toBe(false);

    expect(resolveThinkingDisableStyle('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen3-8b', 'auto')).toBe(
      'enable_thinking_false',
    );
    expect(resolveThinkingDisableStyle('http://127.0.0.1:11434/v1', 'glm-4-flash', 'auto')).toBe(
      'thinking_object',
    );
    expect(resolveThinkingDisableStyle('http://127.0.0.1:11434/v1', 'qwen3-8b', false)).toBe('none');

    const localServer = await startFakeOpenAiServer();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m71-health-'));
    dirs.push(dir);
    const clock = createFixedClock('2026-12-15T10:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(dir, 'mem'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const usageEvents: Array<{ model?: string; total: number }> = [];

    try {
      const env: Record<string, string | undefined> = {
        NEEKO_LLM_BASE_URL: 'https://base.example/v1',
        NEEKO_LLM_API_KEY: 'top-secret-base-key',
        NEEKO_LLM_MODEL: 'base-model',
        NEEKO_MEMORY_MIND_BASE_URL: localServer.baseUrl,
        NEEKO_MEMORY_MIND_MODEL: 'qwen3-4b-local',
        NEEKO_MEMORY_MIND_TIMEOUT_MS: '6500',
        NEEKO_MEMORY_DREAMING_TIMEOUT_MS: '42000',
      };
      expect(resolveExplicitMemoryTimeoutMs('mind', env)).toBe(6500);
      expect(resolveExplicitMemoryTimeoutMs('dreaming', env)).toBe(42000);

      const configured = createConfiguredProvidersFromEnv(env, {
        onStructuredUsage: (usage, meta) => {
          usageEvents.push({
            model: meta?.model,
            total: usage.inputTokens + usage.outputTokens,
          });
        },
      });
      expect(configured.memoryModelRoutes.mind).toMatchObject({
        mode: 'override',
        model: 'qwen3-4b-local',
        reason: 'loopback_keyless_override',
        hasApiKey: false,
        timeoutMs: 6500,
        disableThinking: 'auto',
      });
      expect(configured.memoryProviders.mind.modelId).toBe('qwen3-4b-local');

      await configured.memoryProviders.mind.generateStructured({
        systemPrompt: 'return json',
        messages: [{ role: 'user', content: 'hi' }],
        outputSchema: z.object({ ok: z.boolean() }),
      });

      expect(localServer.requests).toHaveLength(1);
      expect(localServer.requests[0]?.auth).toBeUndefined();
      expect(localServer.requests[0]?.model).toBe('qwen3-4b-local');
      expect(localServer.requests[0]?.body.enable_thinking).toBe(false);
      expect(usageEvents).toEqual([{ model: 'qwen3-4b-local', total: 5 }]);

      const brain = new GovernedBrain({
        brainStore,
        memoryStore,
        clock,
        reasoningProvider: configured.reasoningProvider,
        memoryMindProvider: configured.memoryProviders.mind,
        memoryDreamingProvider: configured.memoryProviders.dreaming,
        memoryModelRoutes: configured.memoryModelRoutes,
        mindTimeoutMs: resolveExplicitMemoryTimeoutMs('mind', env),
        soulLoader: async () => ({ loaded: true, content: 'soul', path: 'soul/CORE.md' }),
      });
      await brain.start();
      try {
        const health = BrainHealthStatusSchema.parse(await brain.getHealthStatus());
        expect(health.memoryModelRoutes?.mind.model).toBe('qwen3-4b-local');
        expect(health.memoryModelRoutes?.mind.hasApiKey).toBe(false);
        expect(health.memoryModelRoutes?.mind.timeoutMs).toBe(6500);
        expect(JSON.stringify(health)).not.toContain('top-secret-base-key');
      } finally {
        await brain.stop();
      }
    } finally {
      brainStore.close();
      await localServer.close();
    }
  });
});
