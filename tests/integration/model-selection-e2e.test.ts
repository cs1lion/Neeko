import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelPool } from '../../packages/model-pool/src/index.js';
import { LlmModelSelectionStateSchema } from '../../packages/protocol/src/index.js';
import { BrainHttpServer, type GovernedBrain } from '../../apps/brain/src/index.js';
import {
  loadPreferredModel,
  savePreferredModel,
} from '../../apps/brain/src/model-preference-store.js';
import { PooledReasoningModelProvider } from '../../apps/brain/src/pooled-provider.js';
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
});
