import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collectVoiceRuntimeEnv,
  listRuntimeEnvKeys,
  loadDeployEnvFile,
  mergePreservedRuntimeEnv,
  renderAllInOneRuntimeEnvFile,
  renderAllInOneSystemdUnits,
  renderBrainSystemdUnit,
  renderRuntimeEnvFile,
  renderVoiceEnvInstallCommand,
  renderVoiceRuntimeEnvFile,
  runDeployCli,
  shouldIncludeInAllInOneBundle,
  shouldIncludeInBrainBundle,
  validateAllInOneEnv,
  verifyBrainHealthEnvReady,
  VOICE_RUNTIME_ENV_KEYS,
} from '../deploy-instabox.js';

describe('Step 4 T6 — InstaBox deploy bundle, systemd Org Secrets wrapper & envReady verification', () => {
  it('lists runtime.env key names only, so dry runs never echo secrets', () => {
    const content = [
      '# comment',
      'NEEKO_MCP_HOST_URL=https://mcp.box.simular.ai/mcp',
      'NEEKO_MCP_AUTH_TOKEN=cb_deadbeef',
      '',
    ].join('\n');
    const keys = listRuntimeEnvKeys(content);
    expect(keys).toEqual(['NEEKO_MCP_HOST_URL', 'NEEKO_MCP_AUTH_TOKEN']);
    expect(keys.join(',')).not.toContain('cb_deadbeef');
  });

  it('a brain-only deploy keeps keys owned by the gateway on the shared runtime.env', () => {
    const rendered = 'NODE_ENV=production\nNEEKO_BRAIN_PORT=4101\nNEEKO_MCP_HOST_URL=https://mcp.box.simular.ai/mcp\n';
    const existing = [
      '# managed by an earlier deploy',
      'NODE_ENV=production',
      'NEEKO_BRAIN_PORT=4000',
      'NEEKO_INTERNAL_TOKEN=internal-secret',
      'FEISHU_APP_ID=cli_test',
      'FEISHU_APP_SECRET=feishu-secret',
      'NEEKO_OWNER_TOKEN=owner-secret',
      '',
    ].join('\n');

    const merged = mergePreservedRuntimeEnv(rendered, existing);
    const keys = listRuntimeEnvKeys(merged.content);

    expect(merged.preservedKeys).toEqual([
      'NEEKO_INTERNAL_TOKEN',
      'FEISHU_APP_ID',
      'FEISHU_APP_SECRET',
      'NEEKO_OWNER_TOKEN',
    ]);
    expect(keys.filter((key) => key === 'NEEKO_BRAIN_PORT')).toEqual(['NEEKO_BRAIN_PORT']);
    expect(merged.content).toContain('NEEKO_BRAIN_PORT=4101');
    expect(merged.content).not.toContain('NEEKO_BRAIN_PORT=4000');
    expect(merged.content).toContain('FEISHU_APP_SECRET=feishu-secret');
  });

  it('a brain-only deploy with no prior runtime.env is unchanged', () => {
    const rendered = 'NODE_ENV=production\n';
    const merged = mergePreservedRuntimeEnv(rendered, '');
    expect(merged.preservedKeys).toEqual([]);
    expect(merged.content).toBe(rendered);
  });

  it('loads repository .env for deploy without overriding existing process env', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-deploy-env-'));
    const envPath = path.join(dir, '.env');
    const fileKey = 'NEEKO_TEST_DEPLOY_ENV_FILE';
    const existingKey = 'NEEKO_TEST_DEPLOY_ENV_EXISTING';
    try {
      fs.writeFileSync(
        envPath,
        '# comment\n' +
          `${fileKey}=from-file\n` +
          `${existingKey}=from-file\n` +
          'QUOTED_TEST_VALUE="hello world"\n',
      );
      delete process.env[fileKey];
      delete process.env.QUOTED_TEST_VALUE;
      process.env[existingKey] = 'from-process';

      expect(loadDeployEnvFile(dir)).toBe(2);
      expect(process.env[fileKey]).toBe('from-file');
      expect(process.env[existingKey]).toBe('from-process');
      expect(process.env.QUOTED_TEST_VALUE).toBe('hello world');
    } finally {
      delete process.env[fileKey];
      delete process.env[existingKey];
      delete process.env.QUOTED_TEST_VALUE;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('filters brain bundle paths strictly to runtime essentials and excludes secrets, client, gateway, and sqlite', () => {
    expect(shouldIncludeInBrainBundle('package.json')).toBe(true);
    expect(shouldIncludeInBrainBundle('pnpm-lock.yaml')).toBe(true);
    expect(shouldIncludeInBrainBundle('pnpm-workspace.yaml')).toBe(true);
    expect(shouldIncludeInBrainBundle('tsconfig.base.json')).toBe(true);
    expect(shouldIncludeInBrainBundle('packages/protocol/src/always-on.ts')).toBe(true);
    expect(shouldIncludeInBrainBundle('packages/memory/package.json')).toBe(true);
    expect(shouldIncludeInBrainBundle('apps/brain/src/main.ts')).toBe(true);
    expect(shouldIncludeInBrainBundle('soul\\SOUL.md')).toBe(true);

    expect(shouldIncludeInBrainBundle('apps/client/src/App.tsx')).toBe(false);
    expect(shouldIncludeInBrainBundle('apps/gateway/src/main.ts')).toBe(false);
    expect(shouldIncludeInBrainBundle('node_modules/ws/index.js')).toBe(false);
    expect(shouldIncludeInBrainBundle('.git/config')).toBe(false);
    expect(shouldIncludeInBrainBundle('.env')).toBe(false);
    expect(shouldIncludeInBrainBundle('.env.local')).toBe(false);
    expect(shouldIncludeInBrainBundle('docs/SPEC.md')).toBe(false);
    expect(shouldIncludeInBrainBundle('devlog/001.md')).toBe(false);
    expect(shouldIncludeInBrainBundle('.ryugi/plan.md')).toBe(false);
    expect(shouldIncludeInBrainBundle('apps/brain/data/brain.sqlite')).toBe(false);
  });

  it('renders non-secret runtime.env (chmod 600) and systemd ExecStart via /bin/bash -lc to inherit Org Secrets placeholders', () => {
    const envFile = renderRuntimeEnvFile({
      brainPort: 4101,
      brainHost: '0.0.0.0',
      dataDir: '/data/neeko',
      cloudSleepMode: true,
      llmBaseUrl: 'https://api.deepseek.com/v1',
      llmModel: 'deepseek-chat',
      llmDailyTokenBudget: 123456,
      llmPersonaBaseUrl: 'https://api.persona.example/v1',
      llmPersonaModel: 'persona-model',
      githubAllowedRepos: 'cs1lion/Neeko',
      // Secret keys accidentally passed must be rejected / stripped
      NEEKO_LLM_API_KEY: 'sk-should-never-appear',
      NEEKO_GITHUB_TOKEN: 'ghp_should_never_appear',
    } as unknown as Parameters<typeof renderRuntimeEnvFile>[0]);

    expect(envFile).toContain('NEEKO_DATA_DIR=/data/neeko');
    expect(envFile).toContain('NEEKO_CLOUD_SLEEP_MODE=true');
    expect(envFile).toContain('NEEKO_LLM_BASE_URL=https://api.deepseek.com/v1');
    expect(envFile).toContain('NEEKO_DAILY_TOKEN_BUDGET=123456');
    expect(envFile).toContain('NEEKO_PERSONA_BASE_URL=https://api.persona.example/v1');
    expect(envFile).toContain('NEEKO_PERSONA_MODEL=persona-model');
    expect(envFile).not.toContain('NEEKO_LLM_PERSONA_BASE_URL');
    expect(envFile).not.toContain('NEEKO_LLM_DAILY_TOKEN_BUDGET');
    expect(envFile).not.toContain('sk-should-never-appear');
    expect(envFile).not.toContain('ghp_should_never_appear');

    const unit = renderBrainSystemdUnit({
      appDir: '/opt/neeko-brain',
      runtimeEnvPath: '/data/neeko/runtime.env',
    });
    expect(unit).toContain('chmod 600 /data/neeko/runtime.env');
    expect(unit).toContain("ExecStart=/bin/bash -lc 'set -a && source /data/neeko/runtime.env && set +a && exec");
    expect(unit).toContain('Restart=always');
  });

  it('validates /internal/health envReady flags strictly as booleans without printing secret values', () => {
    const okCheck = verifyBrainHealthEnvReady({
      ok: true,
      service: 'neeko-brain',
      dataDirWritable: true,
      providerId: 'openai-compatible',
      dailyTokenUsage: 0,
      dailyTokenBudget: 200000,
      budgetExhausted: false,
      envReady: {
        llmKeyPresent: true,
        githubTokenPresent: true,
        soulLoaded: true,
      },
    });
    expect(okCheck).toEqual({ ok: true, missing: [] });

    const missingCheck = verifyBrainHealthEnvReady({
      ok: true,
      service: 'neeko-brain',
      dataDirWritable: false,
      providerId: 'openai-compatible',
      dailyTokenUsage: 0,
      dailyTokenBudget: 200000,
      budgetExhausted: false,
      envReady: {
        llmKeyPresent: false,
        githubTokenPresent: true,
        soulLoaded: false,
      },
    });
    expect(missingCheck.ok).toBe(false);
    expect(missingCheck.missing).toEqual([
      'dataDirWritable',
      'envReady.llmKeyPresent',
      'envReady.soulLoaded',
    ]);
  });

  it('runs --dry-run cleanly without calling external instabox CLI or touching network', { timeout: 90_000 }, async () => {
    const logs: string[] = [];
    const exitCode = await runDeployCli(['--dry-run', '--box', 'neeko-brain'], {
      log: (line) => logs.push(line),
    });
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('DRY RUN');
    expect(logs.join('\n')).toContain('/data/neeko/runtime.env');
  });

  it('filters all-in-one bundles to brain + gateway + built client dist, never source/secrets/tests', () => {
    expect(shouldIncludeInAllInOneBundle('package.json')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('packages/protocol/src/always-on.ts')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('packages/telemetry/package.json')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/brain/src/main.ts')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/gateway/src/main.ts')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/client/package.json')).toBe(false);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/index.html')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/assets/index-abc.js')).toBe(true);

    expect(shouldIncludeInAllInOneBundle('apps/client/src/App.tsx')).toBe(false);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/../../.env')).toBe(false);
    expect(shouldIncludeInAllInOneBundle('apps/gateway/src/__tests__/x.test.ts')).toBe(false);
    expect(shouldIncludeInAllInOneBundle('.env.production')).toBe(false);
    expect(shouldIncludeInAllInOneBundle('data/neeko.sqlite')).toBe(false);
  });

  it('renders a single-box runtime.env with only non-443 credentials and both systemd units', () => {
    const config = {
      publicOrigin: 'https://neeko.example.com',
      internalToken: 'internal-token',
      ownerToken: 'owner-token-at-least-24-characters',
      feishuAppId: 'cli_xxx',
      feishuAppSecret: 'feishu-secret',
      feishuAllowedOpenId: 'ou_owner',
      feishuVerificationToken: 'verify-token',
      llmBaseUrl: 'https://api.deepseek.com/v1',
      llmModel: 'deepseek-chat',
      llmDailyTokenBudget: 200000,
      llmPersonaBaseUrl: 'https://api.persona.example/v1',
      llmPersonaModel: 'persona-model',
      providerMode: 'auto',
      llmJsonMode: 'json_object',
      llmTimeoutMs: 30000,
      maxToolTurns: 4,
      dreamingTimeoutMs: 25000,
      watchUrls: 'https://example.com/health',
      cityName: 'Miami',
      latitude: 25.7617,
      longitude: -80.1918,
      soulPath: '/data/neeko/soul/SOUL.md',
      githubAllowedRepos: 'cs1lion/Neeko',
      mcpAllowedHosts: 'mcp.internal,localhost',
      mcpCallbackUrl: '/api/webhooks/mcp_host',
      mcpCallbackSecret: 'mcp-callback-secret',
      trustProxy: 'true',
      memoryEnv: {
        NEEKO_MEMORY_MODEL: 'memory-model',
        NEEKO_MEMORY_MAX_FACTS: '64',
      },
    };
    const envFile = renderAllInOneRuntimeEnvFile(config);
    expect(envFile).toContain('NEEKO_SINGLE_BOX_MODE=true');
    expect(envFile).toContain('NEEKO_GATEWAY_HOST=0.0.0.0');
    expect(envFile).toContain('NEEKO_BRAIN_HOST=127.0.0.1');
    expect(envFile).toContain('NEEKO_BRAIN_URL=http://127.0.0.1:4101');
    expect(envFile).toContain('NEEKO_GATEWAY_URL=http://127.0.0.1:4100');
    expect(envFile).toContain('NEEKO_CLIENT_DIST_DIR=/opt/neeko/apps/client/dist');
    expect(envFile).toContain('NEEKO_DAILY_TOKEN_BUDGET=200000');
    expect(envFile).toContain('NEEKO_PERSONA_BASE_URL=https://api.persona.example/v1');
    expect(envFile).toContain('NEEKO_PERSONA_MODEL=persona-model');
    expect(envFile).toContain('NEEKO_PROVIDER_MODE=auto');
    expect(envFile).toContain('NEEKO_LLM_JSON_MODE=json_object');
    expect(envFile).toContain('NEEKO_LLM_TIMEOUT_MS=30000');
    expect(envFile).toContain('NEEKO_MAX_TOOL_TURNS=4');
    expect(envFile).toContain('NEEKO_DREAMING_TIMEOUT_MS=25000');
    expect(envFile).toContain('NEEKO_WATCH_URLS=https://example.com/health');
    expect(envFile).toContain('NEEKO_CITY_NAME=Miami');
    expect(envFile).toContain('NEEKO_LAT=25.7617');
    expect(envFile).toContain('NEEKO_LON=-80.1918');
    expect(envFile).toContain('NEEKO_SOUL_PATH=/data/neeko/soul/SOUL.md');
    expect(envFile).toContain('NEEKO_GITHUB_ALLOWED_REPOS=cs1lion/Neeko');
    expect(envFile).toContain('NEEKO_MCP_ALLOWED_HOSTS=mcp.internal,localhost');
    expect(envFile).toContain('NEEKO_MCP_CALLBACK_URL=/api/webhooks/mcp_host');
    expect(envFile).toContain('NEEKO_MCP_CALLBACK_SECRET=mcp-callback-secret');
    expect(envFile).toContain('NEEKO_TRUST_PROXY=true');
    expect(envFile).toContain('NEEKO_MEMORY_MODEL=memory-model');
    expect(envFile).toContain('NEEKO_MEMORY_MAX_FACTS=64');
    expect(envFile).not.toContain('NEEKO_LLM_PERSONA_BASE_URL');
    expect(envFile).not.toContain('NEEKO_LLM_DAILY_TOKEN_BUDGET');
    expect(envFile).toContain('FEISHU_CONNECTION_MODE=webhook');
    expect(envFile).toContain('NEEKO_INTERNAL_TOKEN=internal-token');
    expect(envFile).toContain('NEEKO_OWNER_TOKEN=owner-token-at-least-24-characters');
    expect(envFile).not.toContain('NEEKO_LLM_API_KEY');
    expect(envFile).not.toContain('NEEKO_GITHUB_TOKEN');

    const units = renderAllInOneSystemdUnits();
    expect(units.gateway).toContain('Description=Neeko Gateway Public Edge Service');
    expect(units.gateway).toContain('WorkingDirectory=/opt/neeko');
    expect(units.gateway).toContain('Environment=NEEKO_BRAIN_URL=http://127.0.0.1:4101');
    expect(units.gateway).toContain('Environment=NEEKO_GATEWAY_URL=http://127.0.0.1:4100');
    expect(units.gateway).toContain('Environment=FEISHU_CONNECTION_MODE=webhook');
    expect(units.gateway).toContain('Environment=NEEKO_SINGLE_BOX_MODE=true');
    expect(units.gateway).toContain('EnvironmentFile=-/data/neeko/runtime.voice.env');
    expect(units.gateway).toContain(
      "ExecStart=/bin/bash -lc 'set -a; . /data/neeko/runtime.env; if [ -f /data/neeko/runtime.voice.env ]; then . /data/neeko/runtime.voice.env; fi; set +a; exec",
    );
    expect(units.brain).toContain('Description=Neeko Always-On Brain Service');
    expect(units.brain).toContain('StartLimitIntervalSec=0');
    expect(units.gateway).toContain('After=network-online.target neeko-brain.service');
    expect(units.brain).toContain('WorkingDirectory=/opt/neeko');
  });

  it('keeps voice keys out of runtime.env and layers runtime.voice.env via an optional EnvironmentFile', () => {
    const config = {
      publicOrigin: 'https://neeko.example.com',
      internalToken: 'internal-token',
      ownerToken: 'owner-token-at-least-24-characters',
      feishuAppId: 'cli_xxx',
      feishuAppSecret: 'feishu-secret',
      feishuAllowedOpenId: 'ou_owner',
      feishuVerificationToken: 'verify-token',
      // Voice keys must be ignored even if someone passes them in the main config.
      voiceEnabled: true,
      asrApiKey: 'sk-voice-should-never-land-here',
      visionModel: 'glm-4v-flash',
    } as unknown as Parameters<typeof renderAllInOneRuntimeEnvFile>[0];
    const envFile = renderAllInOneRuntimeEnvFile(config);
    for (const key of VOICE_RUNTIME_ENV_KEYS) {
      expect(envFile).not.toContain(`${key}=`);
    }
    expect(envFile).not.toContain('sk-voice-should-never-land-here');

    const units = renderAllInOneSystemdUnits();
    expect(units.gateway).toContain('EnvironmentFile=-/data/neeko/runtime.voice.env');
    // Voice env is sourced AFTER runtime.env so voice keys win on any future overlap.
    expect(units.gateway.indexOf('. /data/neeko/runtime.env')).toBeLessThan(
      units.gateway.indexOf('. /data/neeko/runtime.voice.env'),
    );
    expect(units.brain).not.toContain('runtime.voice.env');
  });

  it('renders runtime.voice.env from a strict whitelist and never lets deploy delete it', () => {
    const voiceEnv = renderVoiceRuntimeEnvFile({
      NEEKO_VOICE_ENABLED: 'true',
      NEEKO_ASR_MODEL: 'paraformer-realtime-v2',
      NEEKO_TTS_PROVIDER: 'fish',
      NEEKO_FISH_MODEL: 's2.1-pro-free',
      NEEKO_FISH_SPEED: '1.15',
      NEEKO_TTS_VOICE_ID: 'voice-id-123',
      NEEKO_VOICE_VISION_MODEL: 'glm-4v-flash',
      NEEKO_VOICE_USAGE_PATH: '/data/neeko/voice-usage.json',
      NEEKO_ASR_API_KEY: 'placeholder-asr-secret',
      // Unknown / non-voice keys are dropped by the whitelist.
      NEEKO_LLM_API_KEY: 'sk-must-not-be-here',
      NEEKO_OPS_NOISE: 'noise',
    } as Parameters<typeof renderVoiceRuntimeEnvFile>[0]);

    expect(voiceEnv).toContain('NEEKO_VOICE_ENABLED=true');
    expect(voiceEnv).toContain('NEEKO_VOICE_VISION_MODEL=glm-4v-flash');
    expect(voiceEnv).toContain('NEEKO_VOICE_USAGE_PATH=/data/neeko/voice-usage.json');
    expect(voiceEnv).toContain('NEEKO_FISH_SPEED=1.15');
    expect(voiceEnv).toContain('NEEKO_ASR_API_KEY=placeholder-asr-secret');
    expect(voiceEnv).not.toContain('sk-must-not-be-here');
    expect(voiceEnv).not.toContain('NEEKO_OPS_NOISE');
    expect(voiceEnv.startsWith('#')).toBe(true);

    const collected = collectVoiceRuntimeEnv({
      NEEKO_VOICE_ENABLED: 'true',
      NEEKO_ASR_API_KEY: 'asr',
      NEEKO_LLM_API_KEY: 'llm',
    } as Record<string, string | undefined>);
    expect(collected).toEqual({ NEEKO_VOICE_ENABLED: 'true', NEEKO_ASR_API_KEY: 'asr' });

    const install = renderVoiceEnvInstallCommand();
    expect(install).toContain('if [ -f /data/neeko/runtime.voice.env ]');
    expect(install).toContain('sudo install -m 600 -o root -g root');
    expect(install).not.toMatch(/rm\s+(-\w+\s+)?\/data\/neeko\/runtime\.voice\.env/);
  });

  it('reports voice env as preserved (not seeded) when --seed-voice-env is absent', { timeout: 90_000 }, async () => {
    const logs: string[] = [];
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const exitCode = await runDeployCli(
      ['--mode', 'allinone', '--dry-run', '--box', 'neeko-cloud'],
      {
        log: (line) => logs.push(line),
        execCmd: (file, args) => {
          calls.push({ file, args });
          return '';
        },
      },
    );
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('preserved as-is');
    expect(calls).toHaveLength(0);
  });

  it('logs the guarded seed mode when --seed-voice-env is requested (never overwrites an existing file)', { timeout: 90_000 }, async () => {
    const logs: string[] = [];
    const exitCode = await runDeployCli(
      ['--mode', 'allinone', '--dry-run', '--seed-voice-env', '--box', 'neeko-cloud'],
      {
        log: (line) => logs.push(line),
        execCmd: () => {
          throw new Error('dry run must not shell out');
        },
      },
    );
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('seeded only when absent');
    expect(logs.join('\n')).toContain('EnvironmentFile=-/data/neeko/runtime.voice.env');
  });

  it('validates all-in-one required env without printing values', () => {
    const missing = validateAllInOneEnv({});
    expect(missing.ok).toBe(false);
    expect(missing.missing).toContain('NEEKO_INTERNAL_TOKEN');
    expect(missing.missing).toContain('NEEKO_OWNER_TOKEN(>=24 chars)');
    expect(missing.missing).toContain('FEISHU_VERIFICATION_TOKEN');

    const valid = validateAllInOneEnv({
      publicOrigin: 'https://neeko.example.com',
      internalToken: 'internal-token',
      ownerToken: 'owner-token-at-least-24-characters',
      feishuAppId: 'cli_xxx',
      feishuAppSecret: 'feishu-secret',
      feishuAllowedOpenId: 'ou_owner',
      feishuVerificationToken: 'verify-token',
    });
    expect(valid).toEqual({ ok: true, missing: [] });
  });

  it('supports --mode allinone --dry-run without building or calling instabox', { timeout: 90_000 }, async () => {
    const logs: string[] = [];
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    const exitCode = await runDeployCli(
      ['--mode', 'allinone', '--dry-run', '--box', 'neeko-cloud'],
      {
        log: (line) => logs.push(line),
        execCmd: (file, args) => {
          calls.push({ file, args });
          return '';
        },
      },
    );
    expect(exitCode).toBe(0);
    const joined = logs.join('\n');
    expect(joined).toContain('[deploy:cloud] DRY RUN');
    expect(joined).toContain('mode=allinone');
    expect(joined).toContain('/opt/neeko');
    expect(joined).toContain('neeko-gateway.service');
    expect(joined).toContain('neeko-brain.service');
    expect(joined).toContain('secret values redacted');
    expect(calls).toHaveLength(0);
  });

  it('rejects unknown --mode without side effects', async () => {
    const logs: string[] = [];
    const exitCode = await runDeployCli(['--mode', 'edge', '--dry-run'], {
      log: (line) => logs.push(line),
    });
    expect(exitCode).toBe(1);
    expect(logs.join('\n')).toContain('Unknown --mode');
  });

  it('preserves client dist .vrm/.vrma/.glb assets in allinone bundle and deploys gracefully when default VRM is absent', { timeout: 90_000 }, async () => {
    expect(shouldIncludeInBrainBundle('packages/telemetry/src/index.ts')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('packages/telemetry/src/index.ts')).toBe(true);
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_FAST_DECISION_PROVIDER');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_VOICE_INSTANT_COMMANDS');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_VOICE_PARTIAL_PREWARM');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_VOICE_EARLY_TOOL_DISPATCH');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_VOICE_ADAPTIVE_ENDPOINT');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_MINIMAX_SEGMENT_PROSODY');
    expect(VOICE_RUNTIME_ENV_KEYS).toContain('NEEKO_VOICE_LLM_ROUTE');
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/models/neeko_v3.vrm')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/models/neeko_g4_v2.vrm')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/animations/idle.vrma')).toBe(true);
    expect(shouldIncludeInAllInOneBundle('apps/client/dist/props/decor.glb')).toBe(true);

    const logs: string[] = [];
    const exitCode = await runDeployCli(
      ['--mode', 'allinone', '--dry-run', '--box', 'neeko-cloud'],
      {
        log: (line) => logs.push(line),
      },
    );
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toMatch(/neeko(?:_v3|_g4_v[12])?\.vrm|fallback|placeholder/i);
  });

  it('emits non-secret Agnes dual-region URLs, video quota, USD budget, and user_im deadline without leaking API keys', () => {
    const brainEnv = renderRuntimeEnvFile({
      dailyUsdBudgetMicros: 5_000_000,
      agnesBaseUrlIntl: 'https://apihub.agnes-ai.com',
      agnesBaseUrlCn: 'https://api.agnes-ai.cn',
      videoDailySeconds: 60,
      videoRequireApproval: true,
      userImDeadlineMs: 45_000,
    });
    expect(brainEnv).toContain('NEEKO_DAILY_USD_BUDGET_MICROS=5000000');
    expect(brainEnv).toContain('NEEKO_AGNES_BASE_URL_INTL=https://apihub.agnes-ai.com');
    expect(brainEnv).toContain('NEEKO_AGNES_BASE_URL_CN=https://api.agnes-ai.cn');
    expect(brainEnv).toContain('NEEKO_VIDEO_DAILY_SECONDS=60');
    expect(brainEnv).toContain('NEEKO_VIDEO_REQUIRE_APPROVAL=true');
    expect(brainEnv).toContain('NEEKO_USER_IM_DEADLINE_MS=45000');
    expect(brainEnv).not.toContain('NEEKO_AGNES_API_KEY');

    const allInOneEnv = renderAllInOneRuntimeEnvFile({
      dailyUsdBudgetMicros: 5_000_000,
      agnesBaseUrlIntl: 'https://apihub.agnes-ai.com',
      agnesBaseUrlCn: 'https://api.agnes-ai.cn',
      videoDailySeconds: 30,
      videoRequireApproval: false,
      userImDeadlineMs: 30_000,
    });
    expect(allInOneEnv).toContain('NEEKO_DAILY_USD_BUDGET_MICROS=5000000');
    expect(allInOneEnv).toContain('NEEKO_VIDEO_DAILY_SECONDS=30');
    expect(allInOneEnv).toContain('NEEKO_VIDEO_REQUIRE_APPROVAL=false');
    expect(allInOneEnv).toContain('NEEKO_USER_IM_DEADLINE_MS=30000');
    expect(allInOneEnv).not.toContain('NEEKO_AGNES_API_KEY');
  });

  it('includes the model-gateway app source in the all-in-one bundle but never its tests', () => {
    expect(shouldIncludeInAllInOneBundle('apps/model-gateway/src/main.ts')).toBe(true);
    expect(
      shouldIncludeInAllInOneBundle('apps/model-gateway/src/__tests__/model-gateway.test.ts'),
    ).toBe(false);
    expect(shouldIncludeInBrainBundle('apps/model-gateway/src/main.ts')).toBe(false);
  });

  it('renders a dedicated model-gateway systemd unit and wires brain ordering in all-in-one', () => {
    const units = renderAllInOneSystemdUnits();
    expect(units.modelGateway).toContain('Description=Neeko Central Model Quota Gateway Service');
    expect(units.modelGateway).toContain('apps/model-gateway/src/main.ts');
    expect(units.modelGateway).toContain('After=network-online.target tailscaled.service');
    expect(units.modelGateway).toContain('Restart=always');
    expect(units.brain).toContain('After=network-online.target neeko-model-gateway.service');
    expect(units.brain).toContain('Wants=network-online.target neeko-model-gateway.service');
    // Brain-only mode must not depend on the model-gateway unit.
    const brainOnly = renderBrainSystemdUnit({ appDir: '/opt/neeko-brain' });
    expect(brainOnly).not.toContain('neeko-model-gateway.service');
  });

  it('emits model-gateway runtime keys and drops any 443 vendor key smuggled via memoryEnv', () => {
    const envFile = renderAllInOneRuntimeEnvFile({
      modelGatewayHost: '127.0.0.1',
      modelGatewayPort: 4102,
      modelGatewayExtraHosts: 'mg.internal,localhost',
      modelProxyToken: 'proxy-token-value',
      memoryEnv: {
        NEEKO_MEMORY_MODEL: 'memory-model',
        NEEKO_LLM_API_KEY: 'sk-leak-llm',
        NEEKO_GOOGLE_KEY_PRIMARY: 'leak-google',
        NEEKO_AGNES_API_KEY: 'leak-agnes',
        NEEKO_OPENROUTER_API_KEY: 'leak-openrouter',
        NEEKO_GITHUB_TOKEN: 'ghp-leak',
        TINYFISH_API_KEY: 'leak-tinyfish',
      },
    });
    expect(envFile).toContain('NEEKO_MODEL_GATEWAY_HOST=127.0.0.1');
    expect(envFile).toContain('NEEKO_MODEL_GATEWAY_PORT=4102');
    expect(envFile).toContain('NEEKO_MODEL_GATEWAY_URL=http://127.0.0.1:4102');
    expect(envFile).toContain('NEEKO_MODEL_GATEWAY_EXTRA_HOSTS=mg.internal,localhost');
    expect(envFile).toContain('NEEKO_MODEL_PROXY_TOKEN=proxy-token-value');
    expect(envFile).toContain('NEEKO_MEMORY_MODEL=memory-model');
    for (const leaked of [
      'sk-leak-llm',
      'leak-google',
      'leak-agnes',
      'leak-openrouter',
      'ghp-leak',
      'leak-tinyfish',
    ]) {
      expect(envFile).not.toContain(leaked);
    }

    const minimal = renderAllInOneRuntimeEnvFile({});
    expect(minimal).toContain('NEEKO_MODEL_GATEWAY_HOST=127.0.0.1');
    expect(minimal).toContain('NEEKO_MODEL_GATEWAY_PORT=4102');
    expect(minimal).toContain('NEEKO_MODEL_GATEWAY_URL=http://127.0.0.1:4102');
    expect(minimal).not.toContain('NEEKO_MODEL_GATEWAY_EXTRA_HOSTS');
    expect(minimal).not.toContain('NEEKO_MODEL_PROXY_TOKEN');
  });

  it('defaults the brain host to 127.0.0.1 in the brain-only runtime env render', () => {
    const envFile = renderRuntimeEnvFile({});
    expect(envFile).toContain('NEEKO_BRAIN_HOST=127.0.0.1');
  });

  it('wires the six previously unwired env vars through a brain-only dry run', async () => {
    const saved: Record<string, string | undefined> = {};
    const keys = [
      'NEEKO_DAILY_USD_BUDGET_MICROS',
      'NEEKO_AGNES_BASE_URL_INTL',
      'NEEKO_AGNES_BASE_URL_CN',
      'NEEKO_VIDEO_DAILY_SECONDS',
      'NEEKO_VIDEO_REQUIRE_APPROVAL',
      'NEEKO_USER_IM_DEADLINE_MS',
    ];
    const logs: string[] = [];
    try {
      for (const key of keys) {
        saved[key] = process.env[key];
      }
      process.env.NEEKO_DAILY_USD_BUDGET_MICROS = '5000000';
      process.env.NEEKO_AGNES_BASE_URL_INTL = 'https://apihub.agnes-ai.com';
      process.env.NEEKO_AGNES_BASE_URL_CN = 'https://api.agnes-ai.cn';
      process.env.NEEKO_VIDEO_DAILY_SECONDS = '30';
      process.env.NEEKO_VIDEO_REQUIRE_APPROVAL = 'false';
      process.env.NEEKO_USER_IM_DEADLINE_MS = '30000';

      const exitCode = await runDeployCli(['--mode', 'brain', '--dry-run', '--box', 'neeko-brain'], {
        log: (line) => logs.push(line),
      });
      expect(exitCode).toBe(0);
      const joined = logs.join('\n');
      expect(joined).toContain('NEEKO_DAILY_USD_BUDGET_MICROS');
      expect(joined).toContain('NEEKO_AGNES_BASE_URL_INTL');
      expect(joined).toContain('NEEKO_AGNES_BASE_URL_CN');
      expect(joined).toContain('NEEKO_VIDEO_DAILY_SECONDS');
      expect(joined).toContain('NEEKO_VIDEO_REQUIRE_APPROVAL');
      expect(joined).toContain('NEEKO_USER_IM_DEADLINE_MS');

      const allInOneLogs: string[] = [];
      const allInOneExit = await runDeployCli(
        ['--mode', 'allinone', '--dry-run', '--box', 'neeko-cloud'],
        { log: (line) => allInOneLogs.push(line) },
      );
      expect(allInOneExit).toBe(0);
      const allInOneJoined = allInOneLogs.join('\n');
      expect(allInOneJoined).toContain('neeko-gateway.service');
      expect(allInOneJoined).toContain('neeko-brain.service');
      expect(allInOneJoined).toContain('neeko-model-gateway.service');
      expect(allInOneJoined).toContain('NEEKO_DAILY_USD_BUDGET_MICROS');
      expect(allInOneJoined).toContain('NEEKO_AGNES_BASE_URL_INTL');
      expect(allInOneJoined).toContain('NEEKO_AGNES_BASE_URL_CN');
      expect(allInOneJoined).toContain('NEEKO_VIDEO_DAILY_SECONDS');
      expect(allInOneJoined).toContain('NEEKO_VIDEO_REQUIRE_APPROVAL');
      expect(allInOneJoined).toContain('NEEKO_USER_IM_DEADLINE_MS');
    } finally {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });

  it('deploys the model-gateway unit, preserves manual runtime.env keys, and checks :4102 before :4101', {
    timeout: 90_000,
  }, async () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-mg-deploy-'));
    fs.mkdirSync(path.join(repoRoot, 'apps', 'client', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, 'apps', 'client', 'dist', 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(repoRoot, 'package.json'), '{}');

    const requiredKeys = [
      'NEEKO_INTERNAL_TOKEN',
      'NEEKO_OWNER_TOKEN',
      'NEEKO_PUBLIC_ORIGIN',
      'FEISHU_APP_ID',
      'FEISHU_APP_SECRET',
      'FEISHU_ALLOWED_OPEN_ID',
      'FEISHU_VERIFICATION_TOKEN',
    ];
    const wiredKeys = [
      'NEEKO_DAILY_USD_BUDGET_MICROS',
      'NEEKO_AGNES_BASE_URL_INTL',
      'NEEKO_AGNES_BASE_URL_CN',
      'NEEKO_VIDEO_DAILY_SECONDS',
      'NEEKO_VIDEO_REQUIRE_APPROVAL',
      'NEEKO_USER_IM_DEADLINE_MS',
    ];
    const saved: Record<string, string | undefined> = {};
    const logs: string[] = [];
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    let uploadedRuntimeEnv: string | null = null;
    let uploadedRuntimeEnvPath: string | null = null;
    const existingRuntimeEnv = [
      'NEEKO_MCP_HOSTS_JSON={"hosts":["mcp.internal"]}',
      'NEEKO_MCP_CALLBACK_SECRETS_JSON={"secrets":["cb_secret_value"]}',
      'NEEKO_AUTO_RESUME_AFTER_APPROVAL=true',
    ].join('\n');

    try {
      for (const key of [...requiredKeys, ...wiredKeys]) {
        saved[key] = process.env[key];
      }
      process.env.NEEKO_INTERNAL_TOKEN = 'internal-token';
      process.env.NEEKO_OWNER_TOKEN = 'owner-token-at-least-24-characters';
      process.env.NEEKO_PUBLIC_ORIGIN = 'https://neeko.example.com';
      process.env.FEISHU_APP_ID = 'cli_xxx';
      process.env.FEISHU_APP_SECRET = 'feishu-secret';
      process.env.FEISHU_ALLOWED_OPEN_ID = 'ou_owner';
      process.env.FEISHU_VERIFICATION_TOKEN = 'verify-token';
      process.env.NEEKO_DAILY_USD_BUDGET_MICROS = '1234567';
      process.env.NEEKO_AGNES_BASE_URL_INTL = 'https://apihub.agnes-ai.com';
      process.env.NEEKO_AGNES_BASE_URL_CN = 'https://api.agnes-ai.cn';
      process.env.NEEKO_VIDEO_DAILY_SECONDS = '30';
      process.env.NEEKO_VIDEO_REQUIRE_APPROVAL = 'false';
      process.env.NEEKO_USER_IM_DEADLINE_MS = '30000';

      const exitCode = await runDeployCli(
        ['--mode', 'allinone', '--skip-client-build', '--box', 'neeko-cloud'],
        {
          repoRoot,
          log: (line) => logs.push(line),
          execCmd: (file, args) => {
            calls.push({ file, args });
            const joined = args.join(' ');
            if (file === 'instabox' && args[0] === 'cp' && args[2]?.endsWith(':/tmp/neeko-runtime.env')) {
              uploadedRuntimeEnvPath = args[1] ?? null;
              uploadedRuntimeEnv =
                uploadedRuntimeEnvPath !== null
                  ? fs.readFileSync(uploadedRuntimeEnvPath, 'utf8')
                  : null;
            }
            if (joined.includes('cat /data/neeko/runtime.env')) return existingRuntimeEnv;
            if (joined.includes(':4102/health')) {
              return JSON.stringify({ ok: true, service: 'neeko-model-gateway' });
            }
            if (joined.includes('4101')) {
              return JSON.stringify({
                ok: true,
                service: 'neeko-brain',
                dataDirWritable: true,
                envReady: { llmKeyPresent: true, githubTokenPresent: true, soulLoaded: true },
              });
            }
            if (joined.includes('4100')) return JSON.stringify({ ok: true });
            if (joined.includes('runtime.voice.env')) return 'absent';
            return '';
          },
        },
      );
      expect(exitCode).toBe(0);

      const joined = calls.map((call) => call.args.join(' ')).join('\n');
      expect(joined).toContain(
        '/tmp/neeko-model-gateway.service /etc/systemd/system/neeko-model-gateway.service',
      );
      expect(joined).toContain(
        'enable --now neeko-model-gateway.service neeko-brain.service neeko-gateway.service',
      );
      expect(joined).toContain(
        'restart neeko-model-gateway.service neeko-brain.service neeko-gateway.service',
      );
      expect(joined).toContain('--filter @neeko/model-gateway...');

      const mgIdx = joined.indexOf(':4102/health');
      const brainIdx = joined.indexOf('127.0.0.1:4101');
      expect(mgIdx).toBeGreaterThan(-1);
      expect(brainIdx).toBeGreaterThan(-1);
      expect(mgIdx).toBeLessThan(brainIdx);

      const logJoined = logs.join('\n');
      expect(logJoined).toContain('NEEKO_MCP_HOSTS_JSON');
      expect(logJoined).toContain('NEEKO_MCP_CALLBACK_SECRETS_JSON');
      // Values must never be logged; only preserved key names.
      expect(logJoined).not.toContain('{"hosts":["mcp.internal"]}');
      expect(logJoined).not.toContain('cb_secret_value');
      expect(logJoined).toContain('model-gateway /health check ok=true');

      // The uploaded runtime.env artifact must carry both preserved manual keys
      // and the six previously unwired env values.
      expect(uploadedRuntimeEnv).not.toBeNull();
      const uploaded = uploadedRuntimeEnv ?? '';
      expect(uploaded).toContain('NEEKO_MCP_HOSTS_JSON={"hosts":["mcp.internal"]}');
      expect(uploaded).toContain('NEEKO_MCP_CALLBACK_SECRETS_JSON={"secrets":["cb_secret_value"]}');
      expect(uploaded).toContain('NEEKO_AUTO_RESUME_AFTER_APPROVAL=true');
      expect(uploaded).toContain('NEEKO_DAILY_USD_BUDGET_MICROS=1234567');
      expect(uploaded).toContain('NEEKO_AGNES_BASE_URL_INTL=https://apihub.agnes-ai.com');
      expect(uploaded).toContain('NEEKO_AGNES_BASE_URL_CN=https://api.agnes-ai.cn');
      expect(uploaded).toContain('NEEKO_VIDEO_DAILY_SECONDS=30');
      expect(uploaded).toContain('NEEKO_VIDEO_REQUIRE_APPROVAL=false');
      expect(uploaded).toContain('NEEKO_USER_IM_DEADLINE_MS=30000');
      expect(uploaded).not.toContain('NEEKO_LLM_API_KEY');
      expect(uploaded).not.toContain('NEEKO_GOOGLE_KEY_');
      expect(uploaded).not.toContain('NEEKO_AGNES_API_KEY');
      expect(uploaded).not.toContain('NEEKO_OPENROUTER_API_KEY');
      expect(uploaded).not.toContain('NEEKO_GITHUB_TOKEN');
      expect(uploaded).not.toContain('TINYFISH_API_KEY');
    } finally {
      if (uploadedRuntimeEnvPath) {
        fs.rmSync(uploadedRuntimeEnvPath, { force: true });
      }
      for (const key of [...requiredKeys, ...wiredKeys]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});
