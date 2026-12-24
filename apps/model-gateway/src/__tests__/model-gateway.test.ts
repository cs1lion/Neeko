import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Span, SpanOptions, Tracer } from '@opentelemetry/api';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SqliteModelPoolStore,
  type ModelPoolConfig,
  type ModelPoolStore,
  type PoolClock,
} from '@neeko/model-pool';
import {
  assertBoundAddressMatches,
  DEFAULT_MODEL_GATEWAY_HOST,
  DEFAULT_MODEL_GATEWAY_PORT,
  loadModelGatewayConfig,
  type ModelGatewayConfig,
} from '../config.js';
import { startModelGatewayServer, type ModelGatewayServerHandle } from '../server.js';

const SECRET_GOOGLE_A = 'AIzaSyTestFakeGoogleKeyAlpha1234567890';
const SECRET_GOOGLE_B = 'AIzaSyTestFakeGoogleKeyBravo9876543210';
const SECRET_BACKUP = 'sk-test-fake-backup-provider-key-0001';
const INTERNAL_TOKEN = 'internal-secret-token-for-test-only';
const PROXY_TOKEN = 'scoped-proxy-token-for-worker-box-only';

function buildTestPoolConfig(): ModelPoolConfig {
  return {
    credentials: {
      'google-a': {
        id: 'google-a',
        provider: 'google',
        apiKeyEnv: 'NEEKO_GOOGLE_KEY_A',
        baseUrl: 'https://fake-google.example/v1beta/openai',
      },
      'google-b': {
        id: 'google-b',
        provider: 'google',
        apiKeyEnv: 'NEEKO_GOOGLE_KEY_B',
        baseUrl: 'https://fake-google.example/v1beta/openai',
      },
      backup: {
        id: 'backup',
        provider: 'openai-compatible',
        apiKeyEnv: 'NEEKO_LLM_API_KEY',
        baseUrl: 'https://fake-backup.example/v1',
      },
    },
    profiles: {
      'text.reason': [
        {
          model: 'gemini-4-helium',
          transport: 'google-openai-compat',
          credentials: ['google-a', 'google-b'],
          baseUrl: 'https://fake-google.example/v1beta/openai',
          supportsTools: true,
          supportsJson: true,
        },
        {
          model: 'gemini-3.8-flash',
          transport: 'google-openai-compat',
          credentials: ['google-a', 'google-b'],
          baseUrl: 'https://fake-google.example/v1beta/openai',
          supportsTools: true,
          supportsJson: true,
        },
        {
          model: 'backup-chat',
          transport: 'openai-compat',
          credentials: ['backup'],
          baseUrl: 'https://fake-backup.example/v1',
          supportsTools: true,
          supportsJson: true,
        },
      ],
      vision: [
        {
          model: 'gemini-3.8-flash',
          transport: 'google-openai-compat',
          credentials: ['google-a'],
          baseUrl: 'https://fake-google.example/v1beta/openai',
          supportsVision: true,
          supportsJson: true,
        },
      ],
      decision: [
        {
          model: 'gemini-decision-2',
          transport: 'google-decisions',
          credentials: ['google-a', 'google-b'],
          baseUrl: 'https://fake-google.example',
        },
        {
          model: 'gemini-decision-1',
          transport: 'google-decisions',
          credentials: ['google-a', 'google-b'],
          baseUrl: 'https://fake-google.example',
        },
      ],
    },
  };
}

function createTestConfig(overrides: Partial<ModelGatewayConfig> = {}): ModelGatewayConfig {
  const env: Record<string, string | undefined> = {
    NEEKO_GOOGLE_KEY_A: SECRET_GOOGLE_A,
    NEEKO_GOOGLE_KEY_B: SECRET_GOOGLE_B,
    NEEKO_LLM_API_KEY: SECRET_BACKUP,
    NEEKO_INTERNAL_TOKEN: INTERNAL_TOKEN,
    NEEKO_MODEL_PROXY_TOKEN: PROXY_TOKEN,
  };
  return {
    host: '127.0.0.1',
    extraHosts: [],
    port: 0,
    internalToken: INTERNAL_TOKEN,
    proxyToken: PROXY_TOKEN,
    proxyAllowedProfiles: new Set(['coding']),
    dbPath: ':memory:',
    maxBodyBytes: 256 * 1024,
    chatTimeoutMs: 5_000,
    chatTotalDeadlineMs: 45_000,
    chatMaxAttempts: 6,
    rpmWaitBudgetMs: 250,
    decisionDeadlineMs: 220,
    decisionMaxAttempts: 2,
    poolConfig: buildTestPoolConfig(),
    env,
    ...overrides,
  };
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', () => resolve()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

async function assertConnectionRefused(host: string, port: number): Promise<void> {
  const socket = new net.Socket();
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.connect(port, host, () => resolve());
    });
    throw new Error(`expected connection refused on ${host}:${port}`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    expect(['ECONNREFUSED', 'EADDRNOTAVAIL', 'ENOTFOUND']).toContain(code);
  } finally {
    socket.destroy();
  }
}

function makePerDay429Response(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota exceeded for quota metric GenerateRequestsPerDay',
        details: [
          {
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel' }],
          },
        ],
      },
    }),
    { status: 429, headers: { 'content-type': 'application/json' } },
  );
}

function makeRpm429Response(retryDelay = '0.02s'): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        message: 'Quota exceeded for quota metric GenerateRequestsPerMinute',
        details: [
          { retryDelay },
          { violations: [{ quotaId: 'GenerateRequestsPerMinute' }] },
        ],
      },
    }),
    { status: 429, headers: { 'content-type': 'application/json' } },
  );
}

function makeChatOkResponse(model: string, content: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl_test',
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 45 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function createRecordingTracer() {
  const recorded: Array<{
    name: string;
    attributes: Record<string, string | number | boolean>;
  }> = [];

  const tracer = {
    startSpan(name: string, options?: SpanOptions): Span {
      const attrs: Record<string, string | number | boolean> = {};
      if (options?.attributes) {
        for (const [k, v] of Object.entries(options.attributes)) {
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            attrs[k] = v;
          }
        }
      }
      recorded.push({ name, attributes: attrs });
      const fakeSpan = {
        setAttribute(key: string, value: string | number | boolean) {
          attrs[key] = value;
          return fakeSpan;
        },
        setAttributes(map: Record<string, string | number | boolean>) {
          Object.assign(attrs, map);
          return fakeSpan;
        },
        setStatus() {
          return fakeSpan;
        },
        recordException() {},
        end() {},
        spanContext: () => ({
          traceId: '1'.repeat(32),
          spanId: '2'.repeat(16),
          traceFlags: 1,
        }),
      } as unknown as Span;
      return fakeSpan;
    },
  } as unknown as Tracer;

  return { tracer, recorded };
}

describe('@neeko/model-gateway central quota proxy (:4102)', () => {
  const handles: ModelGatewayServerHandle[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      await handles.pop()?.close();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults host to 127.0.0.1 and port to 4102 (never 0.0.0.0 unless explicitly set)', () => {
    const cfg = loadModelGatewayConfig({});
    expect(cfg.host).toBe(DEFAULT_MODEL_GATEWAY_HOST);
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(DEFAULT_MODEL_GATEWAY_PORT);
    expect(cfg.port).toBe(4102);
    expect(cfg.extraHosts).toEqual([]);
    expect([...cfg.proxyAllowedProfiles]).toEqual(['coding']);
  });

  it('parses extra hosts from NEEKO_MODEL_GATEWAY_EXTRA_HOSTS, de-duplicating and excluding the main host', () => {
    const cfg = loadModelGatewayConfig({
      NEEKO_MODEL_GATEWAY_HOST: '127.0.0.1',
      NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '100.64.0.1,127.0.0.1,100.64.0.1',
    });
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.extraHosts).toEqual(['100.64.0.1']);
  });

  it('parses a comma-separated host list: first token is the main host, the rest become extras', () => {
    const cfg = loadModelGatewayConfig({
      NEEKO_MODEL_GATEWAY_HOST: '127.0.0.1,100.64.0.1,::1',
    });
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.extraHosts).toEqual(['100.64.0.1', '::1']);
  });

  it('merges extras from the host list and EXTRA_HOSTS, de-duplicating while preserving order', () => {
    const cfg = loadModelGatewayConfig({
      NEEKO_MODEL_GATEWAY_HOST: '127.0.0.1,100.64.0.1',
      NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '::1,100.64.0.1,127.0.0.1',
    });
    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.extraHosts).toEqual(['100.64.0.1', '::1']);
  });

  describe('EXTRA_HOSTS bind-address validation (AUD-27)', () => {
    it('defaults extra hosts to an empty list when the env is unset', () => {
      const cfg = loadModelGatewayConfig({});
      expect(cfg.extraHosts).toEqual([]);
    });

    it('rejects wildcard IPv4 0.0.0.0 in EXTRA_HOSTS', () => {
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '0.0.0.0',
        }),
      ).toThrow(/wildcard IPv4/i);
    });

    it('rejects wildcard IPv6 :: in EXTRA_HOSTS', () => {
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '::',
        }),
      ).toThrow(/wildcard ::/i);
    });

    it('rejects public/global unicast IPs (8.8.8.8, 203.0.113.1)', () => {
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '8.8.8.8',
        }),
      ).toThrow(/public\/global/i);
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '203.0.113.1',
        }),
      ).toThrow(/public\/global/i);
    });

    it('accepts loopback, Tailscale CGNAT, RFC1918 LAN, IPv6 loopback/ULA/link-local', () => {
      const cfg = loadModelGatewayConfig({
        NEEKO_MODEL_GATEWAY_HOST: '127.0.0.1',
        NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: [
          '127.0.0.2',
          '100.64.0.1',
          '100.104.222.121',
          '10.0.0.5',
          '172.16.0.2',
          '192.168.1.1',
          '::1',
          'fd00::1',
          'fe80::1',
        ].join(','),
      });
      expect(cfg.extraHosts).toEqual([
        '127.0.0.2',
        '100.64.0.1',
        '100.104.222.121',
        '10.0.0.5',
        '172.16.0.2',
        '192.168.1.1',
        '::1',
        'fd00::1',
        'fe80::1',
      ]);
    });

    it('rejects the primary host when it is a wildcard or public IP', () => {
      expect(() =>
        loadModelGatewayConfig({ NEEKO_MODEL_GATEWAY_HOST: '0.0.0.0' }),
      ).toThrow(/wildcard IPv4/i);
      expect(() =>
        loadModelGatewayConfig({ NEEKO_MODEL_GATEWAY_HOST: '203.0.113.1' }),
      ).toThrow(/public\/global/i);
    });

    it('rejects non-canonical IPv4 spellings, hostnames/domains, and IPv6 zone IDs', () => {
      const bypasses = [
        '0',
        '0x0',
        '0.0',
        '127.1',
        '2130706433',
        '0177.0.0.1',
        '134744072',
        'evil.com',
        'localhost',
        'box.local',
        '127.0.0.1.',
        '127.0.0.01',
        '::1%eth0',
      ];
      for (const host of bypasses) {
        expect(() =>
          loadModelGatewayConfig({
            NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: host,
          }),
        ).toThrow(/only canonical IP literals/i);
      }
    });

    it('accepts canonical IPv6 only, rejecting expanded/uppercase/non-canonical forms and deprecated site-local', () => {
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '0:0:0:0:0:0:0:1',
        }),
      ).toThrow(/only canonical IP literals/i);
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: 'FD00::1',
        }),
      ).toThrow(/only canonical IP literals/i);
      expect(() =>
        loadModelGatewayConfig({
          NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: 'fec0::1',
        }),
      ).toThrow(/global\/public IPv6/i);
      const cfg = loadModelGatewayConfig({
        NEEKO_MODEL_GATEWAY_HOST: '127.0.0.1',
        NEEKO_MODEL_GATEWAY_EXTRA_HOSTS: '::1,fd00::1,fe80::1,::ffff:7f00:1',
      });
      expect(cfg.extraHosts).toEqual(['::1', 'fd00::1', 'fe80::1', '::ffff:7f00:1']);
    });

    it('rejects a socket whose actual bound address differs from the requested literal', () => {
      expect(() =>
        assertBoundAddressMatches(
          { address: '0.0.0.0', family: 'IPv4' },
          '127.0.0.1',
          'test',
        ),
      ).toThrow(/socket bound 0\.0\.0\.0/);
      expect(() =>
        assertBoundAddressMatches(undefined, '127.0.0.1', 'test'),
      ).toThrow(/no address/);
      expect(() =>
        assertBoundAddressMatches(
          { address: '127.0.0.1', family: 'IPv4' },
          '127.0.0.1',
          'test',
        ),
      ).not.toThrow();
      // Windows/Node reports IPv4-mapped bind addresses in dotted form; this is
      // semantically identical to the canonical WHATWG literal accepted above.
      expect(() =>
        assertBoundAddressMatches(
          { address: '::ffff:127.0.0.1', family: 'IPv6' },
          '::ffff:7f00:1',
          'test',
        ),
      ).not.toThrow();
      expect(() =>
        assertBoundAddressMatches(
          { address: '::ffff:127.0.0.2', family: 'IPv6' },
          '::ffff:7f00:1',
          'test',
        ),
      ).toThrow(/socket bound ::ffff:127\.0\.0\.2/);
    });
  });

  it('accepts a real IPv4-mapped bind whose server.address() is reported in dotted form', async () => {
      let handle: ModelGatewayServerHandle | null = null;
      try {
        handle = await startModelGatewayServer({
          config: createTestConfig({ host: '::ffff:7f00:1', extraHosts: [] }),
        });
        expect(handle).not.toBeNull();
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if (code === 'EADDRNOTAVAIL' || code === 'EINVAL' || code === 'EPROTONOSUPPORT') return;
        throw err;
      } finally {
        if (handle) await handle.close();
      }
    });

    it('listens on the main address plus an extra address and answers GET /health on both', async () => {
    const candidates = ['::1', '127.0.0.2'];
    let handle: ModelGatewayServerHandle | null = null;
    let chosenExtra: string | null = null;
    let lastErr: unknown = null;
    for (const candidate of candidates) {
      try {
        handle = await startModelGatewayServer({
          config: createTestConfig({ host: '127.0.0.1', extraHosts: [candidate] }),
        });
        chosenExtra = candidate;
        break;
      } catch (err) {
        lastErr = err;
        handle = null;
      }
    }
    expect(handle).not.toBeNull();
    if (!handle) throw lastErr;
    handles.push(handle);

    expect(handle.extraBaseUrls).toHaveLength(1);
    expect(handle.extraBaseUrls[0]).toContain(chosenExtra ?? '');

    for (const baseUrl of [handle.baseUrl, handle.extraBaseUrls[0]]) {
      const res = await fetch(`${baseUrl}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; service: string };
      expect(body).toEqual({ ok: true, service: 'neeko-model-gateway' });
    }

    await handle.close();
    handles.pop();

    await assertConnectionRefused('127.0.0.1', handle.port);
    const extraHost = chosenExtra ?? '::1';
    await assertConnectionRefused(extraHost, handle.port);
  });

  it('rolls back every listener and releases the pool/store when an extra address fails to bind', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-mgw-rollback-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'model-pool.sqlite');

    const realStore = new SqliteModelPoolStore(dbPath);
    let storeClosed = 0;
    const spyStore: ModelPoolStore = {
      loadStates: () => realStore.loadStates(),
      saveState: (record) => realStore.saveState(record),
      loadUsage: (dateKey) => realStore.loadUsage(dateKey),
      saveUsage: (record) => realStore.saveUsage(record),
      close: () => {
        storeClosed += 1;
        realStore.close();
      },
    };

    const port = await freePort();
    const config = createTestConfig({
      host: '127.0.0.1',
      port,
      dbPath,
      extraHosts: ['203.0.113.1'],
    });

    await expect(startModelGatewayServer({ config, store: spyStore })).rejects.toThrow();

    // Rollback closed the main server: no listener remains on that port.
    await assertConnectionRefused('127.0.0.1', port);
    // Pool/store released exactly once.
    expect(storeClosed).toBe(1);
    // SQLite file is no longer locked.
    fs.rmSync(dbPath, { force: true });
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('releases the pool/store when the primary address fails to bind', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-mgw-primary-rollback-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'model-pool.sqlite');

    const realStore = new SqliteModelPoolStore(dbPath);
    let storeClosed = 0;
    const spyStore: ModelPoolStore = {
      loadStates: () => realStore.loadStates(),
      saveState: (record) => realStore.saveState(record),
      loadUsage: (dateKey) => realStore.loadUsage(dateKey),
      saveUsage: (record) => realStore.saveUsage(record),
      close: () => {
        storeClosed += 1;
        realStore.close();
      },
    };

    const config = createTestConfig({
      host: '203.0.113.1',
      port: 0,
      dbPath,
      extraHosts: [],
    });

    await expect(startModelGatewayServer({ config, store: spyStore })).rejects.toThrow();
    expect(storeClosed).toBe(1);
    fs.rmSync(dbPath, { force: true });
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('fails over Key A PerDay 429 -> Key B same model -> older model fallback and persists quota state to SQLite', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-mgw-sqlite-'));
    tmpDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'model-pool.sqlite');

    const calls: Array<{ url: string; model: string; auth: string }> = [];
    const { tracer, recorded } = createRecordingTracer();

    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization') ?? '';
      calls.push({ url, model: body.model ?? '', auth });

      // Key A PerDay exhausted on gemini-4-helium
      if (body.model === 'gemini-4-helium' && auth === `Bearer ${SECRET_GOOGLE_A}`) {
        return makePerDay429Response();
      }
      // Key B succeeds first time on gemini-4-helium, then hits PerDay exhausted on second request
      if (body.model === 'gemini-4-helium' && auth === `Bearer ${SECRET_GOOGLE_B}`) {
        const keyBCount = calls.filter(
          (c) => c.model === 'gemini-4-helium' && c.auth === `Bearer ${SECRET_GOOGLE_B}`,
        ).length;
        if (keyBCount === 1) {
          return makeChatOkResponse('gemini-4-helium', 'answered by key B same model');
        }
        return makePerDay429Response();
      }
      // Older model gemini-3.8-flash succeeds on Key A
      if (body.model === 'gemini-3.8-flash') {
        return makeChatOkResponse('gemini-3.8-flash', 'answered by older model fallback');
      }
      return makeChatOkResponse(body.model ?? 'unknown', 'fallback');
    }) as typeof fetch;

    const gw = await startModelGatewayServer({
      config: createTestConfig({ dbPath }),
      fetchFn: fakeFetch,
      tracer,
    });
    handles.push(gw);

    // Request 1: Key A PerDay 429 -> Key B same model (gemini-4-helium)
    const r1 = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
        'x-neeko-profile': 'text.reason',
      },
      body: JSON.stringify({
        model: 'text.reason',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    expect(r1.status).toBe(200);
    expect(r1.headers.get('x-neeko-model')).toBe('gemini-4-helium');
    expect(r1.headers.get('x-neeko-lane-id')).toBe('text.reason::gemini-4-helium::google-b');
    expect(r1.headers.get('x-neeko-attempt')).toBe('2');
    const j1 = (await r1.json()) as { choices: Array<{ message: { content: string } }> };
    expect(j1.choices[0]?.message.content).toBe('answered by key B same model');

    // Verify OTel span attributes (#8)
    expect(recorded[0]?.attributes['neeko.quota.lane_id']).toBe(
      'text.reason::gemini-4-helium::google-b',
    );
    expect(recorded[0]?.attributes['neeko.quota.attempt']).toBe(2);

    // Request 2: Key B PerDay 429 -> falls back to older model gemini-3.8-flash
    const r2 = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text.reason',
        messages: [{ role: 'user', content: 'second' }],
      }),
    });
    expect(r2.status).toBe(200);
    expect(r2.headers.get('x-neeko-model')).toBe('gemini-3.8-flash');
    const j2 = (await r2.json()) as { choices: Array<{ message: { content: string } }> };
    expect(j2.choices[0]?.message.content).toBe('answered by older model fallback');

    expect(calls.map((c) => `${c.model}:${c.auth}`)).toEqual([
      `gemini-4-helium:Bearer ${SECRET_GOOGLE_A}`,
      `gemini-4-helium:Bearer ${SECRET_GOOGLE_B}`,
      `gemini-4-helium:Bearer ${SECRET_GOOGLE_B}`,
      `gemini-3.8-flash:Bearer ${SECRET_GOOGLE_A}`,
    ]);

    // Health/quota endpoint reflects exhausted lanes, recovery timestamps, usage, and ZERO keys
    const healthRes = await fetch(`${gw.baseUrl}/health/quota`, {
      headers: { authorization: `Bearer ${INTERNAL_TOKEN}` },
    });
    expect(healthRes.status).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain(SECRET_GOOGLE_A);
    expect(healthText).not.toContain(SECRET_GOOGLE_B);
    expect(healthText).not.toContain(INTERNAL_TOKEN);
    expect(healthText).not.toContain(PROXY_TOKEN);

    const healthJson = JSON.parse(healthText) as {
      activeLaneByProfile: Record<string, { laneId: string; model: string } | null>;
      profiles: Record<
        string,
        Array<{ laneId: string; state: string; untilIso: string | null; requestsToday: number }>
      >;
    };
    expect(healthJson.activeLaneByProfile['text.reason']?.model).toBe('gemini-3.8-flash');
    const heliumA = healthJson.profiles['text.reason']?.find(
      (l) => l.laneId === 'text.reason::gemini-4-helium::google-a',
    );
    expect(heliumA?.state).toBe('exhausted');
    expect(heliumA?.untilIso).not.toBeNull();

    // Restart with the same SQLite ledger -> remembers exhausted lanes and goes straight to gemini-3.8-flash
    await gw.close();
    handles.pop();

    const restartCalls: string[] = [];
    const gw2 = await startModelGatewayServer({
      config: createTestConfig({ dbPath }),
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        restartCalls.push(body.model ?? '');
        return makeChatOkResponse(body.model ?? '', 'post-restart');
      }) as typeof fetch,
    });
    handles.push(gw2);

    const r3 = await fetch(`${gw2.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'text.reason', messages: [{ role: 'user', content: 'after restart' }] }),
    });
    expect(r3.status).toBe(200);
    expect(restartCalls).toEqual(['gemini-3.8-flash']);
  });

  it('keeps prompt-cache affinity via brief bounded wait on transient RPM 429 when no sibling key is available', async () => {
    let now = Date.UTC(2026, 11, 20, 12, 0, 0);
    const clock: PoolClock = { nowMs: () => now };
    const sleptMs: number[] = [];
    const modelsHit: string[] = [];

    const singleKeyConfig = createTestConfig({
      rpmWaitBudgetMs: 100,
      poolConfig: {
        credentials: {
          'google-a': {
            id: 'google-a',
            provider: 'google',
            apiKeyEnv: 'NEEKO_GOOGLE_KEY_A',
            baseUrl: 'https://fake-google.example/v1beta/openai',
          },
        },
        profiles: {
          'text.reason': [
            {
              model: 'gemini-4-helium',
              transport: 'google-openai-compat',
              credentials: ['google-a'],
            },
            {
              model: 'gemini-3.8-flash',
              transport: 'google-openai-compat',
              credentials: ['google-a'],
            },
          ],
        },
      },
    });

    const gw = await startModelGatewayServer({
      config: singleKeyConfig,
      clock,
      sleepFn: async (ms) => {
        sleptMs.push(ms);
        now += ms;
      },
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        modelsHit.push(body.model ?? '');
        if (modelsHit.length === 1) {
          return makeRpm429Response('0.03s');
        }
        return makeChatOkResponse(body.model ?? '', 'cached model recovered');
      }) as typeof fetch,
    });
    handles.push(gw);

    const res = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'text.reason', messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(200);
    expect(sleptMs).toEqual([30]);
    // Stayed on gemini-4-helium instead of downgrading to gemini-3.8-flash!
    expect(modelsHit).toEqual(['gemini-4-helium', 'gemini-4-helium']);
  });

  it('NEVER fails over on 400 / safety errors and redacts raw API keys from responses and logs', async () => {
    let upstreamCalls = 0;
    const logs: string[] = [];

    const gw = await startModelGatewayServer({
      config: createTestConfig(),
      onLog: (line) => logs.push(line),
      fetchFn: (async () => {
        upstreamCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: `SAFETY block for caller key ${SECRET_GOOGLE_A} and Bearer ${SECRET_GOOGLE_B}`,
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    handles.push(gw);

    const res = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'text.reason', messages: [{ role: 'user', content: 'bad' }] }),
    });
    expect(res.status).toBe(400);
    expect(upstreamCalls).toBe(1);

    const errText = await res.text();
    expect(errText).toContain('[REDACTED]');
    expect(errText).not.toContain(SECRET_GOOGLE_A);
    expect(errText).not.toContain(SECRET_GOOGLE_B);
    expect(logs.join('\n')).not.toContain(SECRET_GOOGLE_A);
    expect(logs.join('\n')).not.toContain(SECRET_GOOGLE_B);

    // Lane remains ready (not punished by 400/safety)
    const snap = gw.pool.getSnapshot();
    expect(snap.profiles['text.reason']?.[0]?.state).toBe('ready');
  });

  it('supports SSE streaming, fails over before first chunk, and NEVER retries after first chunk is sent', async () => {
    // Case 1: Failover before first chunk (Key A returns 429 PerDay -> Key B streams SSE)
    const streamCalls1: string[] = [];
    const gw1 = await startModelGatewayServer({
      config: createTestConfig(),
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        streamCalls1.push(auth);
        if (auth === `Bearer ${SECRET_GOOGLE_A}`) {
          return makePerDay429Response();
        }
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode('data: {"choices":[{"delta":{"content":"hello "}}]}\n\n'),
            );
            controller.enqueue(
              enc.encode(
                'data: {"choices":[{"delta":{"content":"world"}}],"usage":{"prompt_tokens":15,"completion_tokens":7}}\n\n',
              ),
            );
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }) as typeof fetch,
    });
    handles.push(gw1);

    const sseRes1 = await fetch(`${gw1.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text.reason',
        stream: true,
        messages: [{ role: 'user', content: 'stream hi' }],
      }),
    });
    expect(sseRes1.status).toBe(200);
    expect(sseRes1.headers.get('content-type')).toContain('text/event-stream');
    expect(sseRes1.headers.get('x-neeko-lane-id')).toBe(
      'text.reason::gemini-4-helium::google-b',
    );
    const sseBody1 = await sseRes1.text();
    expect(sseBody1).toContain('hello ');
    expect(sseBody1).toContain('world');
    expect(sseBody1).toContain('[DONE]');
    expect(streamCalls1).toHaveLength(2);

    // Case 2: Stream error AFTER first chunk -> ZERO retry / ZERO failover
    let streamCalls2 = 0;
    const gw2 = await startModelGatewayServer({
      config: createTestConfig(),
      fetchFn: (async () => {
        streamCalls2 += 1;
        const enc = new TextEncoder();
        let sentFirst = false;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sentFirst) {
              sentFirst = true;
              controller.enqueue(
                enc.encode('data: {"choices":[{"delta":{"content":"first-chunk"}}]}\n\n'),
              );
              return;
            }
            controller.error(new Error('upstream connection reset mid-stream'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }) as typeof fetch,
    });
    handles.push(gw2);

    const sseRes2 = await fetch(`${gw2.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text.reason',
        stream: true,
        messages: [{ role: 'user', content: 'drop after chunk 1' }],
      }),
    });
    expect(sseRes2.status).toBe(200);
    const partialBody = await sseRes2.text();
    expect(partialBody).toContain('first-chunk');
    // Strictly 1 upstream call — NEVER retried after first chunk was sent!
    expect(streamCalls2).toBe(1);
    // In-flight lease was cleanly released (no leak).
    const snap2 = gw2.pool.getSnapshot();
    expect(snap2.profiles['text.reason']?.every((l) => l.inFlight === 0)).toBe(true);
  });

  it('enforces dual-token fail-closed auth: proxy token allowed ONLY on whitelisted /v1 profiles and blocked 403 on /internal/* and /health/quota', async () => {
    const capturedUpstreamHeaders: Array<Record<string, string>> = [];
    const gw = await startModelGatewayServer({
      config: createTestConfig(),
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        const h: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          h[k] = v;
        });
        capturedUpstreamHeaders.push(h);
        return makeChatOkResponse('gemini-4-helium', 'ok');
      }) as typeof fetch,
    });
    handles.push(gw);

    // Unauthenticated -> 401 across all protected routes
    for (const [method, urlPath] of [
      ['POST', '/v1/chat/completions'],
      ['POST', '/internal/decision'],
      ['GET', '/health/quota'],
    ] as const) {
      const r = await fetch(`${gw.baseUrl}${urlPath}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ messages: [] }) } : {}),
      });
      expect(r.status).toBe(401);
    }

    // Proxy token on /internal/decision -> 403
    const proxyDecision = await fetch(`${gw.baseUrl}/internal/decision`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${PROXY_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ input: [], decisions: [] }),
    });
    expect(proxyDecision.status).toBe(403);

    // Proxy token on /health/quota -> 403
    const proxyHealth = await fetch(`${gw.baseUrl}/health/quota`, {
      headers: { authorization: `Bearer ${PROXY_TOKEN}` },
    });
    expect(proxyHealth.status).toBe(403);

    // Proxy token on /v1/chat/completions with non-whitelisted profile (text.reason / decision / vision) -> 403
    for (const forbiddenProfile of ['text.reason', 'decision', 'vision']) {
      const r = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${PROXY_TOKEN}`,
          'content-type': 'application/json',
          'x-neeko-profile': forbiddenProfile,
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(403);
    }

    // Proxy token on /v1/chat/completions with whitelisted `coding` profile -> 200
    // Also verify inbound spoofed api keys are STRIPPED and never sent upstream!
    const proxyCoding = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${PROXY_TOKEN}`,
        'x-api-key': 'spoofed-inbound-api-key',
        'x-goog-api-key': 'spoofed-inbound-goog-key',
        'content-type': 'application/json',
        'x-neeko-profile': 'coding',
      },
      body: JSON.stringify({ model: 'coding', messages: [{ role: 'user', content: 'fix bug' }] }),
    });
    expect(proxyCoding.status).toBe(200);
    expect(capturedUpstreamHeaders).toHaveLength(1);
    expect(capturedUpstreamHeaders[0]?.authorization).toBe(`Bearer ${SECRET_GOOGLE_A}`);
    expect(capturedUpstreamHeaders[0]?.['x-api-key']).toBeUndefined();
    expect(capturedUpstreamHeaders[0]?.['x-goog-api-key']).toBeUndefined();
  });

  it('enforces explicit max request body size guard (413 Payload Too Large)', async () => {
    const gw = await startModelGatewayServer({
      config: createTestConfig({ maxBodyBytes: 1024 }),
      fetchFn: (async () => makeChatOkResponse('gemini-4-helium', 'ok')) as typeof fetch,
    });
    handles.push(gw);

    const oversized = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text.reason',
        messages: [{ role: 'user', content: 'x'.repeat(2048) }],
      }),
    });
    expect(oversized.status).toBe(413);
  });

  it('enforces POST /internal/decision 220ms deadline bulkhead and max 2 attempts', async () => {
    // Subcase A: Attempt 1 fails quickly with 503 -> fails over to Attempt 2 (Key B) within 220ms -> 200
    const decisionCalls: Array<{ url: string; model: string; googKey: string }> = [];
    const gwFast = await startModelGatewayServer({
      config: createTestConfig({ decisionDeadlineMs: 220, decisionMaxAttempts: 2 }),
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        const googKey = new Headers(init?.headers).get('x-goog-api-key') ?? '';
        decisionCalls.push({ url, model: body.model ?? '', googKey });
        if (decisionCalls.length === 1) {
          return new Response('busy', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            results: [{ id: 'turn_action', choice: 'backchannel_only', probability: 0.92 }],
            usageMetadata: { promptTokenCount: 180 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    handles.push(gwFast);

    const okDec = await fetch(`${gwFast.baseUrl}/internal/decision`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gemini-decision-1',
        input: [{ type: 'text', text: '嗯嗯' }],
        decisions: [{ id: 'turn_action', type: 'choice', choices: ['backchannel_only'] }],
      }),
    });
    expect(okDec.status).toBe(200);
    expect(okDec.headers.get('x-neeko-model')).toBe('gemini-decision-2');
    expect(okDec.headers.get('x-neeko-attempt')).toBe('2');
    expect(decisionCalls).toHaveLength(2);
    expect(decisionCalls[0]?.url).toBe('https://fake-google.example/v1beta/decisions');
    expect(decisionCalls[0]?.googKey).toBe(SECRET_GOOGLE_A);
    expect(decisionCalls[1]?.googKey).toBe(SECRET_GOOGLE_B);

    // Subcase B: Hung upstream aborts strictly at ~220ms deadline (504) with zero 2nd attempt
    let hungAttempts = 0;
    const gwHung = await startModelGatewayServer({
      config: createTestConfig({ decisionDeadlineMs: 80, decisionMaxAttempts: 2 }),
      fetchFn: ((_input: string | URL | Request, init?: RequestInit) => {
        hungAttempts += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('TimeoutError', 'TimeoutError')),
            { once: true },
          );
        });
      }) as typeof fetch,
    });
    handles.push(gwHung);

    const t0 = Date.now();
    const timeoutRes = await fetch(`${gwHung.baseUrl}/internal/decision`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ input: [], decisions: [] }),
    });
    const elapsedMs = Date.now() - t0;
    expect(timeoutRes.status).toBe(504);
    expect(hungAttempts).toBe(1);
    expect(elapsedMs).toBeLessThan(250);

    // Subcase C: Fast errors are still capped at max 2 attempts (never attempts 3+)
    let errAttempts = 0;
    const gwCap = await startModelGatewayServer({
      config: createTestConfig({ decisionDeadlineMs: 220, decisionMaxAttempts: 2 }),
      fetchFn: (async () => {
        errAttempts += 1;
        return makePerDay429Response();
      }) as typeof fetch,
    });
    handles.push(gwCap);

    const capRes = await fetch(`${gwCap.baseUrl}/internal/decision`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ input: [], decisions: [] }),
    });
    expect(capRes.status).toBe(503);
    expect(errAttempts).toBe(2);
  });

  it('caps chat failover attempts within chatTotalDeadlineMs when upstreams stall', async () => {
    let hungAttempts = 0;
    const gw = await startModelGatewayServer({
      config: createTestConfig({
        chatTimeoutMs: 5_000,
        chatTotalDeadlineMs: 1_000,
        chatMaxAttempts: 6,
      }),
      fetchFn: (async (_input: string | URL | Request, init?: RequestInit) => {
        hungAttempts += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('TimeoutError', 'TimeoutError')),
            { once: true },
          );
        });
      }) as typeof fetch,
    });
    handles.push(gw);

    const t0 = Date.now();
    const res = await fetch(`${gw.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${INTERNAL_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model: 'text.reason', messages: [{ role: 'user', content: 'hi' }] }),
    });
    const elapsedMs = Date.now() - t0;
    expect(res.status).toBe(503);
    expect(hungAttempts).toBe(1);
    expect(elapsedMs).toBeLessThan(3_000);
  });
});
