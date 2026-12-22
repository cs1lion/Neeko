import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ModelPool,
  type ModelPoolConfig,
} from '../../packages/model-pool/src/index.js';
import { LlmModelSelectionStateSchema } from '../../packages/protocol/src/index.js';
import { BrainHttpServer, type GovernedBrain } from '../../apps/brain/src/index.js';
import {
  createConfiguredProvidersFromEnv,
} from '../../apps/brain/src/openai-compatible-provider.js';
import {
  loadPreferredModel,
  savePreferredModel,
} from '../../apps/brain/src/model-preference-store.js';
import { PooledReasoningModelProvider } from '../../apps/brain/src/pooled-provider.js';
import {
  type ModelGatewayConfig,
} from '../../apps/model-gateway/src/config.js';
import { startModelGatewayServer } from '../../apps/model-gateway/src/server.js';
import { HttpBrainTransport } from '../../apps/gateway/src/brain-transport.js';
import { GatewayServer } from '../../apps/gateway/src/gateway-server.js';
import { OwnerAuthManager } from '../../apps/gateway/src/owner-auth.js';

describe('LLM model selection end-to-end (Gateway -> Brain)', () => {
  const tempDirs: string[] = [];
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('serves secret-free models, enforces owner auth/CSRF, persists preference, and resets to auto', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-model-e2e-'));
    tempDirs.push(dir);
    const prefPath = path.join(dir, 'model-preference.json');
    const internalToken = 'test-internal-token-123456';
    const ownerToken = 'test-owner-token-987654-e2e-check';

    const pool = new ModelPool({
      config: {
        credentials: {
          google_a: { id: 'google_a', provider: 'google', apiKeyEnv: 'SECRET_KEY_A' },
          google_b: { id: 'google_b', provider: 'google', apiKeyEnv: 'SECRET_KEY_B' },
          agnes: {
            id: 'agnes',
            provider: 'openai-compatible',
            apiKeyEnv: 'SECRET_AGNES',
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
      },
    });

    const provider = new PooledReasoningModelProvider({
      pool,
      env: {},
      initialPreferredModel: loadPreferredModel(prefPath),
      onPreferredModelChange: (next) => savePreferredModel(prefPath, next),
    });

    const brainServer = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken,
      host: '127.0.0.1',
      port: 0,
      getModelSelection: () => provider.getModelSelectionState(),
      setPreferredModel: (model) => provider.setPreferredModel(model),
    });
    const brainAddr = await brainServer.start();
    closers.push(() => brainServer.stop());

    const transport = new HttpBrainTransport({
      brainBaseUrl: brainAddr.url,
      internalToken,
    });
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: ownerToken,
      enableDebugRoutes: false,
    });
    const gatewayServer = new GatewayServer({
      brainTransport: transport,
      internalToken,
      ownerAuth,
      host: '127.0.0.1',
      port: 0,
    });
    const gwAddr = await gatewayServer.start();
    closers.push(() => gatewayServer.stop());

    // 1. Unauthenticated access rejected
    const unauth = await fetch(`${gwAddr.url}/api/models`);
    expect(unauth.status).toBe(401);

    // 2. Owner login -> get session cookie
    const loginRes = await fetch(`${gwAddr.url}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-client': '1',
      },
      body: JSON.stringify({ token: ownerToken }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie.length).toBeGreaterThan(0);

    // 3. GET /api/models returns secret-free aggregated model list
    const getRes = await fetch(`${gwAddr.url}/api/models`, {
      headers: { cookie },
    });
    expect(getRes.status).toBe(200);
    const rawText = await getRes.text();
    expect(rawText).not.toContain('SECRET_KEY_A');
    expect(rawText).not.toContain('google_a');
    expect(rawText).not.toContain('apiKeyEnv');
    const initial = LlmModelSelectionStateSchema.parse(JSON.parse(rawText));
    expect(initial.poolEnabled).toBe(true);
    expect(initial.selectedModel).toBeNull();
    expect(initial.activeModel).toBe('gemini-4-helium');
    expect(initial.models.map((m) => m.id)).toEqual([
      'gemini-4-helium',
      'agnes-3.0-flash',
    ]);

    // 4. CSRF header required for cookie-authenticated POST
    const noCsrf = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'agnes-3.0-flash' }),
    });
    expect(noCsrf.status).toBe(403);

    // 5. POST /api/models persists preference
    const setRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        'x-neeko-client': '1',
      },
      body: JSON.stringify({ model: 'agnes-3.0-flash' }),
    });
    expect(setRes.status).toBe(200);
    const updated = LlmModelSelectionStateSchema.parse(await setRes.json());
    expect(updated.selectedModel).toBe('agnes-3.0-flash');
    expect(updated.activeModel).toBe('agnes-3.0-flash');
    expect(loadPreferredModel(prefPath)).toBe('agnes-3.0-flash');

    // 6. Reset back to auto (null)
    const resetRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        'x-neeko-client': '1',
      },
      body: JSON.stringify({ model: null }),
    });
    expect(resetRes.status).toBe(200);
    const resetState = LlmModelSelectionStateSchema.parse(await resetRes.json());
    expect(resetState.selectedModel).toBeNull();
    expect(resetState.activeModel).toBe('gemini-4-helium');
    expect(loadPreferredModel(prefPath)).toBeNull();
  });

  it('three-hop loopback Gateway -> Brain -> :4102 model gateway: secret-free list, persist choice, and reset to alias', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-model-gw-e2e-'));
    tempDirs.push(dir);
    const prefPath = path.join(dir, 'model-preference.json');
    const internalToken = 'test-internal-token-gw-4102';
    const ownerToken = 'test-owner-token-gw-4102-e2e';

    // Local OpenAI-compatible upstream loopback that records the requested model.
    const upstreamCalls: Array<{ model: string; authorization: string }> = [];
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          model?: string;
        };
        upstreamCalls.push({
          model: body.model ?? '',
          authorization: String(req.headers.authorization ?? ''),
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'gateway-loopback-ok' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject);
      upstream.listen(0, '127.0.0.1', () => resolve());
    });
    const upstreamPort = (upstream.address() as AddressInfo).port;
    const upstreamBase = `http://127.0.0.1:${upstreamPort}`;
    closers.push(() => {
      upstream.closeIdleConnections?.();
      upstream.closeAllConnections?.();
      return new Promise<void>((resolve) => upstream.close(() => resolve()));
    });

    const poolConfig: ModelPoolConfig = {
      credentials: {
        helium: {
          id: 'helium',
          provider: 'openai-compatible',
          apiKeyEnv: 'SECRET_HELIUM',
          baseUrl: `${upstreamBase}/v1`,
        },
        agnes: {
          id: 'agnes',
          provider: 'openai-compatible',
          apiKeyEnv: 'SECRET_AGNES',
          baseUrl: `${upstreamBase}/v1`,
        },
      },
      profiles: {
        'text.reason': [
          {
            model: 'gemini-4-helium',
            transport: 'openai-compat',
            credentials: ['helium'],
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

    const gatewayConfig: ModelGatewayConfig = {
      host: '127.0.0.1',
      extraHosts: [],
      port: 0,
      internalToken,
      proxyToken: 'proxy-token-gw-e2e-only',
      proxyAllowedProfiles: new Set(['coding']),
      dbPath: ':memory:',
      maxBodyBytes: 256 * 1024,
      chatTimeoutMs: 5_000,
      chatTotalDeadlineMs: 45_000,
      chatMaxAttempts: 6,
      rpmWaitBudgetMs: 250,
      decisionDeadlineMs: 220,
      decisionMaxAttempts: 2,
      poolConfig,
      env: {
        SECRET_HELIUM: 'dummy-helium-key',
        SECRET_AGNES: 'dummy-agnes-key',
      },
    };
    const modelGateway = await startModelGatewayServer({ config: gatewayConfig });
    closers.push(() => modelGateway.close());

    const brainProviders = createConfiguredProvidersFromEnv(
      {
        NEEKO_MODEL_GATEWAY_URL: modelGateway.baseUrl,
        NEEKO_INTERNAL_TOKEN: internalToken,
        NEEKO_MODEL_GATEWAY_PROFILE: 'text.reason',
      },
      {
        initialPreferredModel: loadPreferredModel(prefPath),
        onPreferredModelChange: (next) => savePreferredModel(prefPath, next),
      },
    );

    const brainServer = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken,
      host: '127.0.0.1',
      port: 0,
      getQuotaSnapshot: () => brainProviders.modelGatewayControl?.getQuotaSnapshot() ?? null,
      getModelSelection: () => brainProviders.modelGatewayControl!.getModelSelection(),
      setPreferredModel: (model) => brainProviders.modelGatewayControl!.setPreferredModel(model),
    });
    const brainAddr = await brainServer.start();
    closers.push(() => brainServer.stop());

    const transport = new HttpBrainTransport({
      brainBaseUrl: brainAddr.url,
      internalToken,
    });
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: ownerToken,
      enableDebugRoutes: false,
    });
    const gatewayServer = new GatewayServer({
      brainTransport: transport,
      internalToken,
      ownerAuth,
      host: '127.0.0.1',
      port: 0,
    });
    const gwAddr = await gatewayServer.start();
    closers.push(() => gatewayServer.stop());

    // Login + CSRF session (same flow as the in-memory pool case).
    const loginRes = await fetch(`${gwAddr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: JSON.stringify({ token: ownerToken }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(cookie.length).toBeGreaterThan(0);

    // 1. Secret-free aggregated model list, no credential IDs / env names / key literals.
    const getRes = await fetch(`${gwAddr.url}/api/models`, { headers: { cookie } });
    expect(getRes.status).toBe(200);
    const rawText = await getRes.text();
    expect(rawText).not.toContain('SECRET_AGNES');
    expect(rawText).not.toContain('SECRET_KEY_A');
    expect(rawText).not.toContain('apiKeyEnv');
    expect(rawText).not.toContain('dummy-agnes-key');
    const selection = LlmModelSelectionStateSchema.parse(JSON.parse(rawText));
    expect(selection.poolEnabled).toBe(true);
    expect(selection.selectedModel).toBeNull();
    expect(selection.models.map((m) => m.id)).toEqual([
      'gemini-4-helium',
      'agnes-3.0-flash',
    ]);

    // 2. Persist agnes-3.0-flash; a real reasoning call reaches the upstream loopback on it.
    const setRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: JSON.stringify({ model: 'agnes-3.0-flash' }),
    });
    expect(setRes.status).toBe(200);
    const updated = LlmModelSelectionStateSchema.parse(await setRes.json());
    expect(updated.selectedModel).toBe('agnes-3.0-flash');
    expect(loadPreferredModel(prefPath)).toBe('agnes-3.0-flash');

    await brainProviders.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hello through gateway' }],
      tools: [],
    });
    expect(upstreamCalls.at(-1)?.model).toBe('agnes-3.0-flash');

    // 3. Reset to auto: preference persisted null, active provider returns to the profile alias.
    const resetRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: JSON.stringify({ model: null }),
    });
    expect(resetRes.status).toBe(200);
    const resetState = LlmModelSelectionStateSchema.parse(await resetRes.json());
    expect(resetState.selectedModel).toBeNull();
    expect(loadPreferredModel(prefPath)).toBeNull();
    expect(brainProviders.reasoningProvider.modelId).toBe('text.reason');

    // 4. Unknown preferred model is surfaced as a Brain 400 through the real
    //    Gateway hop (not collapsed to a 502 Bad Gateway), with the Brain's
    //    clean validation message preserved.
    const unknownRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: JSON.stringify({ model: 'definitely-unknown-model' }),
    });
    expect(unknownRes.status).toBe(400);
    expect(unknownRes.status).not.toBe(502);
    const unknownBody = (await unknownRes.json()) as { error?: unknown };
    expect(typeof unknownBody.error).toBe('string');
    expect(String(unknownBody.error)).toContain('Unknown model id');

    // 5. Malformed JSON body still maps to the existing gateway 400 path.
    const badJsonRes = await fetch(`${gwAddr.url}/api/models`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-neeko-client': '1' },
      body: '{not-valid-json',
    });
    expect(badJsonRes.status).toBe(400);

    await brainProviders.reasoningProvider.generateWithTools({
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'auto again' }],
      tools: [],
    });
    const upstreamAfterReset = upstreamCalls.at(-1)?.model;
    expect(['gemini-4-helium', 'agnes-3.0-flash']).toContain(upstreamAfterReset);
    expect(upstreamAfterReset).not.toBe('agnes-3.0-flash');
  });
});
