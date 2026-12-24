import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobManager } from '../job-manager.js';
import { isDirectExecution, loadEnv, parseUseDurableSessions, startMcpHost } from '../main.js';
import { RemoteSandboxCodingRunner } from '../sandbox-runner.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');
const DEPLOY_DIR = path.join(REPO_ROOT, 'deploy/mcp-host');
const DUMMY_SANDBOX_CRED = 'dummy-sandbox-credential-value';
const DUMMY_HOST_CRED = 'dummy-host-credential-value';

describe('deploy wiring & production contracts (P0-2 / P0-3 / P0-4)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('P0-2: mcp-host main.ts env & startup reconciliation', () => {
    it('parseUseDurableSessions defaults to true unless explicitly false', () => {
      expect(parseUseDurableSessions(undefined)).toBe(true);
      expect(parseUseDurableSessions('')).toBe(true);
      expect(parseUseDurableSessions('true')).toBe(true);
      expect(parseUseDurableSessions('1')).toBe(true);
      expect(parseUseDurableSessions('false')).toBe(false);
      expect(parseUseDurableSessions(' FALSE ')).toBe(false);
    });

    it('defaults useDurableSessions to true when NEEKO_MCP_SANDBOX_URL is set', () => {
      const env = loadEnv({
        NEEKO_MCP_SANDBOX_URL: 'http://coding-sandbox:4210',
        NEEKO_SANDBOX_WORKER_TOKEN: DUMMY_SANDBOX_CRED,
      });

      expect(env.useDurableSessions).toBe(true);
      expect(env.runner).toBeInstanceOf(RemoteSandboxCodingRunner);
      expect(env.runner.supportsDurableReconnect).toBe(true);
    });

    it('disables useDurableSessions when NEEKO_MCP_USE_DURABLE_SESSIONS is false', () => {
      const env = loadEnv({
        NEEKO_MCP_SANDBOX_URL: 'http://coding-sandbox:4210',
        NEEKO_SANDBOX_WORKER_TOKEN: DUMMY_SANDBOX_CRED,
        NEEKO_MCP_USE_DURABLE_SESSIONS: 'false',
      });

      expect(env.useDurableSessions).toBe(false);
      expect(env.runner).toBeInstanceOf(RemoteSandboxCodingRunner);
      expect(env.runner.supportsDurableReconnect).toBe(false);
    });

    it('invokes jobManager.reconcileOnStartup() before startHostHttpServer()', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-deploy-wiring-'));
      tmpDirs.push(tmpDir);

      const callOrder: string[] = [];
      const reconcileMock = vi.fn(async () => {
        callOrder.push('reconcileOnStartup');
        return { reconnected: 1, failed: 0 };
      });
      const fakeJobManager = {
        reconcileOnStartup: reconcileMock,
        abortAll: vi.fn(),
      } as unknown as JobManager;

      const startServerMock = vi.fn(async () => {
        callOrder.push('startHostHttpServer');
        return {
          url: 'http://127.0.0.1:4200/mcp',
          port: 4200,
          close: vi.fn(async () => undefined),
        };
      });

      const result = await startMcpHost({
        env: {
          NEEKO_MCP_HOST_AUTH_TOKEN: DUMMY_HOST_CRED,
          NEEKO_MCP_SANDBOX_URL: 'http://coding-sandbox:4210',
          NEEKO_SANDBOX_WORKER_TOKEN: DUMMY_SANDBOX_CRED,
          NEEKO_MCP_STATE_DIR: path.join(tmpDir, 'state'),
          NEEKO_MCP_WORKSPACE_DIR: path.join(tmpDir, 'workspace'),
        },
        initTelemetryImpl: (() => ({
          mode: 'noop',
          traceDir: tmpDir,
          tracer: undefined,
          shutdown: async () => undefined,
        })) as never,
        createJobManager: () => fakeJobManager,
        startServer: startServerMock as never,
        registerSignalHandlers: false,
      });

      expect(reconcileMock).toHaveBeenCalledTimes(1);
      expect(startServerMock).toHaveBeenCalledTimes(1);
      expect(callOrder).toEqual(['reconcileOnStartup', 'startHostHttpServer']);
      expect(result.reconciled).toEqual({ reconnected: 1, failed: 0 });
    });

    it('guards direct execution so importing main.ts does not bind ports', () => {
      expect(isDirectExecution(undefined, 'file:///app/apps/mcp-host/src/main.ts')).toBe(false);
      expect(isDirectExecution('/other/script.ts', 'file:///app/apps/mcp-host/src/main.ts')).toBe(false);
    });

    it('gracefully shuts down server -> jobManager.close() -> telemetry.shutdown() once', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-deploy-shutdown-'));
      tmpDirs.push(tmpDir);

      const callOrder: string[] = [];
      const closeJobManagerMock = vi.fn(async () => {
        callOrder.push('jobManager.close');
      });
      const abortAllMock = vi.fn(() => {
        callOrder.push('jobManager.abortAll');
      });
      const fakeJobManager = {
        reconcileOnStartup: vi.fn(async () => ({ reconnected: 0, failed: 0 })),
        close: closeJobManagerMock,
        abortAll: abortAllMock,
      } as unknown as JobManager;

      const serverCloseMock = vi.fn(async () => {
        callOrder.push('server.close');
      });
      const telemetryShutdownMock = vi.fn(async () => {
        callOrder.push('telemetry.shutdown');
      });

      const host = await startMcpHost({
        env: {
          NEEKO_MCP_HOST_AUTH_TOKEN: DUMMY_HOST_CRED,
          NEEKO_MCP_SANDBOX_URL: 'http://coding-sandbox:4210',
          NEEKO_SANDBOX_WORKER_TOKEN: DUMMY_SANDBOX_CRED,
          NEEKO_MCP_STATE_DIR: path.join(tmpDir, 'state'),
          NEEKO_MCP_WORKSPACE_DIR: path.join(tmpDir, 'workspace'),
        },
        initTelemetryImpl: (() => ({
          mode: 'noop',
          traceDir: tmpDir,
          tracer: undefined,
          shutdown: telemetryShutdownMock,
        })) as never,
        createJobManager: () => fakeJobManager,
        startServer: (async () => ({
          url: 'http://127.0.0.1:4200/mcp',
          port: 4200,
          close: serverCloseMock,
        })) as never,
        registerSignalHandlers: false,
      });

      await host.shutdown('SIGTERM');
      await host.shutdown('SIGINT');

      expect(callOrder).toEqual(['server.close', 'jobManager.close', 'telemetry.shutdown']);
      expect(abortAllMock).not.toHaveBeenCalled();
      expect(closeJobManagerMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('P0-3: agentgateway.yaml schema & docker-compose route alignment', () => {
    it('uses v1.8.1 gateways + routes (/neeko, /github, /daytona), urlRewrite prefix /, and backendAuth without deprecated/v2 fields', () => {
      const yaml = fs.readFileSync(path.join(DEPLOY_DIR, 'agentgateway.yaml'), 'utf8');

      expect(yaml).toMatch(/^gateways:/m);
      expect(yaml).toMatch(/^routes:/m);
      expect(yaml).not.toMatch(/^binds:/m);
      expect(yaml).not.toContain('ReplacePrefixMatch');
      expect(yaml).not.toContain('replacePrefixMatch');
      expect(yaml).not.toContain('prefixMode');
      expect(yaml).not.toContain('mcpAuthorization');

      for (const routeName of ['neeko', 'github', 'daytona']) {
        expect(yaml).toContain(`- name: ${routeName}`);
        expect(yaml).toContain(`pathPrefix: /${routeName}`);
      }
      expect(yaml).toContain('host: "$NEEKO_MODEL_PROXY_URL"');
      expect(yaml).toContain('value: "$NEEKO_MODEL_PROXY_TOKEN"');
      expect(yaml).toContain('host: api.github.com:443');
      expect(yaml).toContain('host: app.daytona.io:443');
      expect(yaml).toContain('value: "$NEEKO_DAYTONA_API_KEY"');

      const prefixMatches = yaml.match(/^\s+prefix:\s+\/\s*$/gm) ?? [];
      expect(prefixMatches.length).toBe(3);

      const backendAuthMatches = yaml.match(/^\s+backendAuth:\s*$/gm) ?? [];
      expect(backendAuthMatches.length).toBe(3);
    });

    it('aligns docker-compose durable flag, /neeko central model-gateway route, and zero vendor keys in sandbox/egress-proxy', () => {
      const compose = fs.readFileSync(path.join(DEPLOY_DIR, 'docker-compose.yml'), 'utf8');
      const yaml = fs.readFileSync(path.join(DEPLOY_DIR, 'agentgateway.yaml'), 'utf8');

      expect(compose).toContain(
        'NEEKO_MCP_USE_DURABLE_SESSIONS: ${NEEKO_MCP_USE_DURABLE_SESSIONS:-true}',
      );
      expect(compose).toContain(
        'NEEKO_CODING_MODEL_BASE_URL: ${NEEKO_CODING_MODEL_BASE_URL:-http://egress-proxy:8080/neeko/v1}',
      );
      expect(compose).not.toMatch(/NEEKO_CODING_MODEL_BASE_URL:\s*http:\/\/egress-proxy:8080\/v1\s*$/m);
      expect(yaml).toContain('pathPrefix: /neeko');

      const egressMatch = compose.match(
        /^  egress-proxy:\r?\n[\s\S]*?(?=^  [a-z][a-z0-9-]*:\r?\n|^networks:)/m,
      );
      expect(egressMatch).not.toBeNull();
      const egressBlock = egressMatch?.[0] ?? '';
      expect(egressBlock).toContain('NEEKO_MODEL_PROXY_URL:');
      expect(egressBlock).toContain('NEEKO_MODEL_PROXY_TOKEN:');
      expect(egressBlock).toContain('NEEKO_GITHUB_EVO_TOKEN:');
      expect(egressBlock).toContain('NEEKO_DAYTONA_API_KEY:');
      expect(egressBlock).not.toContain('OPENAI_API_KEY');
      expect(egressBlock).not.toContain('ANTHROPIC_API_KEY');
      expect(egressBlock).not.toContain('DEEPSEEK_API_KEY');

      const sandboxMatch = compose.match(
        /^  coding-sandbox:\r?\n[\s\S]*?(?=^  [a-z][a-z0-9-]*:\r?\n|^networks:)/m,
      );
      expect(sandboxMatch).not.toBeNull();
      const sandboxBlock = sandboxMatch?.[0] ?? '';
      expect(sandboxBlock).not.toContain('NEEKO_MODEL_PROXY_TOKEN');
      expect(sandboxBlock).not.toContain('OPENAI_API_KEY:');
      expect(sandboxBlock).not.toContain('ANTHROPIC_API_KEY:');
      expect(sandboxBlock).not.toContain('DEEPSEEK_API_KEY:');
    });
  });

  describe('P0-4: coding-sandbox.Dockerfile runtime pnpm & package.json', () => {
    it('activates pnpm@11.21.0 in the runtime stage and copies apps/mcp-host/package.json', () => {
      const dockerfile = fs.readFileSync(path.join(DEPLOY_DIR, 'coding-sandbox.Dockerfile'), 'utf8');
      const runtimeSplit = dockerfile.split(/^FROM node:22\.22-slim\s*$/m);
      expect(runtimeSplit.length).toBe(2);

      const runtimeStage = runtimeSplit[1] ?? '';
      expect(runtimeStage).toContain('corepack enable && corepack prepare pnpm@11.21.0 --activate');
      expect(runtimeStage).toContain(
        'COPY --from=builder /app/apps/mcp-host/package.json /app/apps/mcp-host/package.json',
      );
      expect(runtimeStage).toContain('apps/mcp-host/src/git-receipt.ts');
      expect(runtimeStage).toContain('apps/mcp-host/src/verification-runner.ts');
      expect(dockerfile).toContain('AS verify-deps');
      expect(dockerfile).toContain('PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1');
      expect(dockerfile).toContain('COPY apps/brain/package.json ./apps/brain/package.json');
      expect(dockerfile).toContain('COPY packages/memory/package.json ./packages/memory/package.json');
      expect(runtimeStage).toContain(
        'COPY --from=verify-deps /opt/neeko-verify-deps /opt/neeko-verify-deps',
      );
      expect(runtimeStage).toContain('ENV NEEKO_VERIFY_DEPS_ROOT=/opt/neeko-verify-deps');
      const compose = fs.readFileSync(path.join(DEPLOY_DIR, 'docker-compose.yml'), 'utf8');
      expect(compose).toContain('NEEKO_VERIFY_DEPS_ROOT');
      expect(compose).toContain('NEEKO_PNPM_STORE_DIR');
    });
  });

  describe('PR-B / PR-C: pi_coding verifier & research profiles, network isolation & zero OpenCode leakage', () => {
    it('adds AS verifier and AS research while preserving AS verify-deps and excluding OpenCode', () => {
      const sandboxDf = fs.readFileSync(path.join(DEPLOY_DIR, 'coding-sandbox.Dockerfile'), 'utf8');
      expect(sandboxDf).toContain('AS verify-deps');
      expect(sandboxDf).toContain('AS verifier');
      const verifierStageMatch = sandboxDf.match(
        /^FROM node:22\.22-slim AS verifier\b[\s\S]*?(?=^FROM )/m,
      );
      expect(verifierStageMatch).not.toBeNull();
      const verifierStage = verifierStageMatch?.[0] ?? '';
      expect(verifierStage).toContain('groupadd --gid 10000 neeko-shared');
      expect(verifierStage).toContain('usermod -aG neeko-shared node');
      expect(verifierStage).toMatch(
        /groupadd --gid 10000 neeko-shared[\s\S]*?usermod -aG neeko-shared node[\s\S]*?^USER node\s*$/m,
      );
      expect(sandboxDf).toContain('apps/mcp-host/src/pi-coding-client.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/pi-coding-driver.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-executor.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/daytona-coding-executor.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-artifacts.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-meter.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-project.ts');
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-verifier.ts');
      expect(sandboxDf).toContain('scripts/prepare-coding-store.mjs');
      expect(sandboxDf).toContain('AS research');
      const researchStageMatch = sandboxDf.match(
        /^FROM node:22\.22-slim AS research\b[\s\S]*?(?=^FROM )/m,
      );
      expect(researchStageMatch).not.toBeNull();
      const researchStage = researchStageMatch?.[0] ?? '';
      expect(researchStage).toContain('apps/mcp-host/src/research-service.ts');
      expect(researchStage).toContain('apps/mcp-host/src/research-worker.ts');
      expect(researchStage).toContain('apps/mcp-host/src/auth.ts');
      expect(researchStage).toMatch(/^USER node\s*$/m);
      expect(sandboxDf).toContain('apps/mcp-host/src/coding-research.ts');
      expect(sandboxDf).not.toContain('@opencode/cli');
      expect(sandboxDf).not.toContain('neeko-opencode');

      const hostDf = fs.readFileSync(path.join(REPO_ROOT, 'apps/mcp-host/Dockerfile'), 'utf8');
      expect(hostDf).toContain('apps/mcp-host/node_modules');
      expect(hostDf).toContain('packages/protocol/node_modules');
      expect(hostDf).toContain('packages/telemetry/node_modules');
      expect(hostDf).toContain('/app/data');

      const storeDf = fs.readFileSync(path.join(DEPLOY_DIR, 'prepare-store.Dockerfile'), 'utf8');
      expect(storeDf).toContain('FROM node:22.22-slim');
      expect(storeDf).toContain('pnpm@11.21.0');

      const compose = fs.readFileSync(path.join(DEPLOY_DIR, 'docker-compose.yml'), 'utf8');
      expect(compose).toContain('NEEKO_SANDBOX_ENGINE: ${NEEKO_SANDBOX_ENGINE:-pi_durable}');
      expect(compose).toContain('NEEKO_CODING_EXECUTOR: ${NEEKO_CODING_EXECUTOR:-local}');
      expect(compose).toContain('coding-verifier:');
      expect(compose).toContain('profiles: ["verifier"]');
      const verifierServiceMatch = compose.match(
        /^  coding-verifier:\r?\n[\s\S]*?(?=^  [a-z][a-z0-9-]*:\r?\n|^networks:)/m,
      );
      expect(verifierServiceMatch).not.toBeNull();
      const verifierService = verifierServiceMatch?.[0] ?? '';
      expect(verifierService).toMatch(
        /^\s{4}deploy:\r?\n\s{6}resources:\r?\n\s{8}limits:[\s\S]*?^\s{10}cpus:\s*"4\.0"[\s\S]*?^\s{10}memory:\s*6G\s*$/m,
      );
      expect(compose).toContain('verifier_net:');
      expect(compose).toContain('coding_store:');
      // T9 / D-03: coding-verifier HTTP server requires a shared bearer token.
      expect(verifierService).toContain('NEEKO_CODING_VERIFIER_TOKEN: ${NEEKO_CODING_VERIFIER_TOKEN:-}');
      expect(compose).toContain('coding-research:');
      expect(compose).toContain('profiles: ["research"]');
      const researchServiceMatch = compose.match(
        /^  coding-research:\r?\n[\s\S]*?(?=^  [a-z][a-z0-9-]*:\r?\n|^networks:)/m,
      );
      expect(researchServiceMatch).not.toBeNull();
      const researchService = researchServiceMatch?.[0] ?? '';
      expect(researchService).toContain('target: research');
      expect(researchService).toContain('read_only: true');
      expect(researchService).toContain(':/run/neeko-research:ro');
      expect(researchService).toContain(':/run/secrets:ro');
      expect(researchService).toContain('- coding_net');
      expect(researchService).toContain('- egress_net');
      expect(researchService).not.toContain('browser_net');
      expect(researchService).not.toContain('NEEKO_MCP_HOST_AUTH_TOKEN');
      expect(researchService).not.toContain('NEEKO_MCP_CALLBACK_SECRET');
      expect(researchService).toMatch(
        /^\s{4}deploy:\r?\n\s{6}resources:\r?\n\s{8}limits:[\s\S]*?^\s{10}cpus:\s*"1\.0"[\s\S]*?^\s{10}memory:\s*512M\s*$/m,
      );
      const sandboxServiceMatch = compose.match(
        /^  coding-sandbox:\r?\n[\s\S]*?(?=^  [a-z][a-z0-9-]*:\r?\n|^networks:)/m,
      );
      expect(sandboxServiceMatch).not.toBeNull();
      const sandboxService = sandboxServiceMatch?.[0] ?? '';
      expect(sandboxService).not.toContain('/run/neeko-research');
      expect(sandboxService).not.toContain('/run/secrets');
      expect(sandboxService).toContain('NEEKO_CODING_VERIFIER_TOKEN: ${NEEKO_CODING_VERIFIER_TOKEN:-}');
      expect(compose).not.toContain('@opencode/cli');

      const envExample = fs.readFileSync(path.join(DEPLOY_DIR, '.env.example'), 'utf8');
      expect(envExample).toContain('NEEKO_SANDBOX_ENGINE=pi_durable');
      expect(envExample).toContain('NEEKO_CODING_EXECUTOR=local');
      expect(envExample).toContain('NEEKO_DAYTONA_MODEL_SECRET_NAME=');
      expect(envExample).toContain('NEEKO_DAYTONA_MODEL_BASE_URL=');
      expect(envExample).toContain('NEEKO_CODING_BUDGET_USD=');
      expect(envExample).toContain('NEEKO_CODING_INPUT_PRICE=');
      expect(envExample).toContain('NEEKO_CODING_OUTPUT_PRICE=');
      expect(envExample).toContain('NEEKO_RESEARCH_TOKEN=');
      expect(envExample).toContain('NEEKO_CODING_VERIFIER_TOKEN=');
      expect(envExample).toContain('NEEKO_RESEARCH_URL=http://coding-research:8787/research');
      expect(envExample).toContain('NEEKO_RESEARCH_DOCS_PATH=./research-docs');
      expect(envExample).toContain('NEEKO_RESEARCH_SECRETS_PATH=./research-secrets');
      expect(envExample).not.toContain('@opencode/cli');

      const dockerignore = fs.readFileSync(path.join(REPO_ROOT, '.dockerignore'), 'utf8');
      expect(dockerignore).toContain('deploy/mcp-host/research-docs');
      expect(dockerignore).toContain('deploy/mcp-host/research-secrets');

      const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
      expect(gitignore).toContain('/deploy/mcp-host/research-docs/');
      expect(gitignore).toContain('/deploy/mcp-host/research-secrets/');
    });
  });
});
