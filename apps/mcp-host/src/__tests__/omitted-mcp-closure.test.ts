import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertBrowserUrlSafe, assertBrowserUrlSafeWithDns } from '../browser-policy.js';
import { isDeniedChildEnvName, sanitizeChildEnv } from '../coding-runner.js';
import { startSandboxWorker } from '../sandbox-worker.js';

describe('Omitted MCP-Host Closure Regressions (N-10, N-21)', () => {
  let tmpDir: string;
  const cleanups: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-omitted-mcp-'));
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it('N-10: blocks single-label internal hosts, local suffixes, and DNS-resolved private IPs', async () => {
    expect(() => assertBrowserUrlSafe('http://mcp-host:4200/health')).toThrow(
      /single-label internal host/i,
    );
    expect(() => assertBrowserUrlSafe('http://redis:6379/')).toThrow(
      /single-label internal host/i,
    );
    expect(() => assertBrowserUrlSafe('http://host.docker.internal:4200/')).toThrow(/local host/i);
    expect(() => assertBrowserUrlSafe('http://printer.local/')).toThrow(/local host/i);
    expect(() => assertBrowserUrlSafe('http://sub.localhost/')).toThrow(/local host/i);

    // DNS check rejects public-looking domain resolving to loopback/private IP
    await expect(
      assertBrowserUrlSafeWithDns('https://127.0.0.1.nip.io/admin', {
        lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toThrow(/private\/non-public IP/i);

    await expect(
      assertBrowserUrlSafeWithDns('https://rebind.example.com/', {
        lookupAll: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.5', family: 4 },
        ],
      }),
    ).rejects.toThrow(/private\/non-public IP/i);

    // Public DNS result passes
    const safe = await assertBrowserUrlSafeWithDns('https://example.com/feed', {
      lookupAll: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(safe.hostname).toBe('example.com');
  });

  it('N-21: strips all extended control-plane DENIED_ENV_PREFIXES in sanitizeChildEnv', () => {
    const blockedVars = [
      'NEEKO_VOICE_SECRET',
      'NEEKO_ASR_API_KEY',
      'NEEKO_TTS_API_KEY',
      'NEEKO_PERSONA_API_KEY',
      'NEEKO_SELF_EVO_TOKEN',
      'NEEKO_FAST_DECISION_KEY',
      'FEISHU_APP_SECRET',
      'TELEGRAM_BOT_TOKEN',
      'INSTABOX_API_KEY',
      'BARK_KEY',
      'NEEKO_DAYTONA_API_KEY',
      'NEEKO_DAYTONA_MODEL_API_KEY',
      'DAYTONA_API_KEY',
    ];
    const source: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      OPENAI_API_KEY: 'allowed-when-listed',
    };
    for (const key of blockedVars) {
      source[key] = 'secret-val';
      expect(isDeniedChildEnvName(key)).toBe(true);
    }

    const sanitized = sanitizeChildEnv(source, [...blockedVars, 'OPENAI_API_KEY']);
    expect(sanitized.OPENAI_API_KEY).toBe('allowed-when-listed');
    for (const key of blockedVars) {
      expect(sanitized[key]).toBeUndefined();
    }
  });

  it('N-21: sandbox-worker returns 400 (not 500) on malformed percent-encoding in /jobs/:id', async () => {
    const worker = await startSandboxWorker({
      port: 0,
      host: '127.0.0.1',
      token: 'sandbox-test-token-1234',
      workspaceRoot: tmpDir,
      bin: process.execPath,
    });
    cleanups.push(() => worker.close());

    const res = await fetch(`${worker.url}/jobs/%ZZ`, {
      headers: { Authorization: 'Bearer sandbox-test-token-1234' },
    });
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({ error: 'invalid_path_encoding' });
  });
});
