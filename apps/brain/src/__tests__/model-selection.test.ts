import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelPool, type ModelPoolConfig } from '@neeko/model-pool';
import { LlmModelSelectionStateSchema } from '@neeko/protocol';
import {
  aggregateLlmModelSelection,
  PooledReasoningModelProvider,
} from '../pooled-provider.js';
import { loadPreferredModel, savePreferredModel } from '../model-preference-store.js';

function makeTestPoolConfig(): ModelPoolConfig {
  return {
    credentials: {
      google_a: { id: 'google_a', provider: 'google', apiKeyEnv: 'KEY_A' },
      google_b: { id: 'google_b', provider: 'google', apiKeyEnv: 'KEY_B' },
      agnes: {
        id: 'agnes',
        provider: 'openai-compatible',
        apiKeyEnv: 'KEY_AGNES',
        baseUrl: 'https://agnes.invalid/v1',
      },
    },
    profiles: {
      'text.reason': [
        {
          model: 'gemini-4-helium',
          transport: 'google-openai-compat',
          credentials: ['google_a', 'google_b'],
          supportsTools: true,
          supportsJson: true,
        },
        {
          model: 'agnes-3.0-flash',
          transport: 'openai-compat',
          credentials: ['agnes'],
          supportsTools: true,
          supportsJson: true,
        },
      ],
    },
  };
}

function makeOkFetch(usedModels: string[]): typeof fetch {
  return vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
    usedModels.push(body.model ?? 'unknown');
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '{"ok":true}',
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;
}

describe('LLM model selection & persistence', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  it('aggregates multi-key lanes into unique models without leaking credentials', () => {
    const pool = new ModelPool({ config: makeTestPoolConfig() });
    const state = aggregateLlmModelSelection(pool.getSnapshot(), 'text.reason', null);
    const parsed = LlmModelSelectionStateSchema.parse(state);

    expect(parsed.poolEnabled).toBe(true);
    expect(parsed.selectedModel).toBeNull();
    expect(parsed.activeModel).toBe('gemini-4-helium');
    expect(parsed.fallbackActive).toBe(false);
    expect(parsed.models.map((m) => m.id)).toEqual([
      'gemini-4-helium',
      'agnes-3.0-flash',
    ]);

    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('google_a');
    expect(serialized).not.toContain('KEY_A');
    expect(serialized).not.toContain('apiKeyEnv');
  });

  it('persists and reloads preferred model atomically', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-model-pref-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'brain', 'model-preference.json');

    expect(loadPreferredModel(filePath)).toBeNull();
    savePreferredModel(filePath, 'agnes-3.0-flash');
    expect(loadPreferredModel(filePath)).toBe('agnes-3.0-flash');
    savePreferredModel(filePath, null);
    expect(loadPreferredModel(filePath)).toBeNull();
  });

  it('prefers the selected model and rejects unknown model ids', async () => {
    const usedModels: string[] = [];
    const pool = new ModelPool({ config: makeTestPoolConfig() });
    const persisted: Array<string | null> = [];
    const provider = new PooledReasoningModelProvider({
      pool,
      env: { KEY_A: 'a', KEY_B: 'b', KEY_AGNES: 'c' },
      fetchFn: makeOkFetch(usedModels),
      onPreferredModelChange: (m) => persisted.push(m),
    });

    const updated = provider.setPreferredModel('agnes-3.0-flash');
    expect(updated.selectedModel).toBe('agnes-3.0-flash');
    expect(updated.activeModel).toBe('agnes-3.0-flash');
    expect(updated.fallbackActive).toBe(false);
    expect(persisted).toEqual(['agnes-3.0-flash']);

    await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
    });
    expect(usedModels).toEqual(['agnes-3.0-flash']);

    expect(() => provider.setPreferredModel('nonexistent-model')).toThrow(/Unknown model/);

    provider.setPreferredModel(null);
    expect(persisted).toEqual(['agnes-3.0-flash', null]);
  });

  it('automatically falls back to healthy pool when preferred model is exhausted', async () => {
    const usedModels: string[] = [];
    const pool = new ModelPool({ config: makeTestPoolConfig() });
    // Exhaust the sole agnes lane
    const agnesLease = pool.acquire({ profile: 'text.reason', modelFilter: 'agnes-3.0-flash' });
    agnesLease.release({
      ok: false,
      error: { errorClass: 'daily_exhausted', reason: 'daily_limit' },
    });

    const provider = new PooledReasoningModelProvider({
      pool,
      env: { KEY_A: 'a', KEY_B: 'b', KEY_AGNES: 'c' },
      initialPreferredModel: 'agnes-3.0-flash',
      fetchFn: makeOkFetch(usedModels),
    });

    const state = provider.getModelSelectionState();
    expect(state.selectedModel).toBe('agnes-3.0-flash');
    expect(state.activeModel).toBe('gemini-4-helium');
    expect(state.fallbackActive).toBe(true);

    await provider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'fallback test' }],
      tools: [],
    });
    expect(usedModels).toEqual(['gemini-4-helium']);
  });
});
