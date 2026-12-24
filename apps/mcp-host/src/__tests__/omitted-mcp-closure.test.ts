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

  it('T4: control-plane secret names are denied case-insensitively', () => {
    const variants = [
      'neeko_owner_token',
      'Neeko_Owner_Token',
      'NEEKO_owner_TOKEN',
      'neeko_internal_token',
      'Neeko_Mcp_Host_Token',
      'neeko_llm_api_key',
      'neeko_sandbox_worker_token',
      'Feishu_App_Secret',
      'neeko_github_token',
      'Daytona_Api_Key',
    ];
    for (const name of variants) {
      expect(isDeniedChildEnvName(name), name).toBe(true);
    }
    expect(isDeniedChildEnvName('OPENAI_API_KEY')).toBe(false);
    expect(isDeniedChildEnvName('neeko_coding_model_api_key')).toBe(false);

    const source: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      neeko_owner_token: 'leaked-owner-token',
      Neeko_Mcp_Auth_Token: 'leaked-internal-token',
    };
    const sanitized = sanitizeChildEnv(source, [
      'PATH',
      'neeko_owner_token',
      'Neeko_Mcp_Auth_Token',
      'neeko_coding_model_api_key',
    ]);
    expect(sanitized.neeko_owner_token).toBeUndefined();
    expect(sanitized.Neeko_Mcp_Auth_Token).toBeUndefined();
    expect(sanitized.PATH).toBe('/usr/bin');
  });

  it('T9 F-T9-01: NEEKO_CODING_VERIFIER_TOKEN is denied and stripped from child env', () => {
    expect(isDeniedChildEnvName('NEEKO_CODING_VERIFIER_TOKEN')).toBe(true);
    expect(isDeniedChildEnvName('NEEKO_CODING_VERIFIER_EXTRA')).toBe(true);

    const sanitized = sanitizeChildEnv(
      {
        PATH: '/usr/bin',
        NEEKO_CODING_VERIFIER_TOKEN: 'secret-1234567890',
        NEEKO_CODING_MODEL_API_KEY: 'k',
        OPENAI_API_KEY: 'o',
      },
      ['NEEKO_CODING_VERIFIER_TOKEN', 'NEEKO_CODING_MODEL_API_KEY', 'OPENAI_API_KEY'],
    );
    expect(sanitized.PATH).toBe('/usr/bin');
    expect(sanitized.NEEKO_CODING_VERIFIER_TOKEN).toBeUndefined();
    expect(sanitized.NEEKO_CODING_MODEL_API_KEY).toBe('k');
    expect(sanitized.OPENAI_API_KEY).toBe('o');
  });

  it('T4 × T9: verifier token case variants are denied and stripped while coding model keys pass', () => {
    expect(isDeniedChildEnvName('neeko_coding_verifier_token')).toBe(true);
    expect(isDeniedChildEnvName('Neeko_Coding_Verifier_Extra')).toBe(true);
    expect(isDeniedChildEnvName('NEEKO_CODING_MODEL_API_KEY')).toBe(false);
    expect(isDeniedChildEnvName('OPENAI_API_KEY')).toBe(false);

    const sanitized = sanitizeChildEnv(
      {
        PATH: '/usr/bin',
        neeko_coding_verifier_token: 'lower-secret',
        Neeko_Coding_Verifier_Extra: 'mixed-secret',
        NEEKO_CODING_MODEL_API_KEY: 'model-key',
        OPENAI_API_KEY: 'openai-key',
      },
      [
        'PATH',
        'neeko_coding_verifier_token',
        'Neeko_Coding_Verifier_Extra',
        'NEEKO_CODING_MODEL_API_KEY',
        'OPENAI_API_KEY',
      ],
    );
    expect(sanitized.PATH).toBe('/usr/bin');
    expect(sanitized.neeko_coding_verifier_token).toBeUndefined();
    expect(sanitized.Neeko_Coding_Verifier_Extra).toBeUndefined();
    expect(sanitized.NEEKO_CODING_MODEL_API_KEY).toBe('model-key');
    expect(sanitized.OPENAI_API_KEY).toBe('openai-key');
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
