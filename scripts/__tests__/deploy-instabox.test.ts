import { describe, expect, it } from 'vitest';
import {
  renderBrainSystemdUnit,
  renderRuntimeEnvFile,
  runDeployCli,
  shouldIncludeInBrainBundle,
  verifyBrainHealthEnvReady,
} from '../deploy-instabox.js';

describe('Step 4 T6 — InstaBox deploy bundle, systemd Org Secrets wrapper & envReady verification', () => {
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
      githubAllowedRepos: 'cs1lion/Neeko',
      // Secret keys accidentally passed must be rejected / stripped
      NEEKO_LLM_API_KEY: 'sk-should-never-appear',
      NEEKO_GITHUB_TOKEN: 'ghp_should_never_appear',
    } as unknown as Parameters<typeof renderRuntimeEnvFile>[0]);

    expect(envFile).toContain('NEEKO_DATA_DIR=/data/neeko');
    expect(envFile).toContain('NEEKO_CLOUD_SLEEP_MODE=true');
    expect(envFile).toContain('NEEKO_LLM_BASE_URL=https://api.deepseek.com/v1');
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

  it('runs --dry-run cleanly without calling external instabox CLI or touching network', async () => {
    const logs: string[] = [];
    const exitCode = await runDeployCli(['--dry-run', '--box', 'neeko-brain'], {
      log: (line) => logs.push(line),
    });
    expect(exitCode).toBe(0);
    expect(logs.join('\n')).toContain('DRY RUN');
    expect(logs.join('\n')).toContain('/data/neeko/runtime.env');
  });
});
