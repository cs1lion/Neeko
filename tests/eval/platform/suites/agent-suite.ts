import '../../../../packages/memory/src/storage/sqlite-compat.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import {
  createFixedClock,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '../../../../packages/protocol/src/index.js';
import {
  GovernedBrain,
  SqliteBrainStore,
  UnifiedProjectionBus,
  buildToolBrainStaticPrefix,
  projectSessionUpdate,
} from '../../../../apps/brain/src/index.js';
import { classifyBrowserAction } from '../../../../apps/mcp-host/src/browser-policy.js';
import { buildPlaywrightMcpLaunchArgs } from '../../../../apps/mcp-host/src/browser-runner.js';
import {
  openDriverIndexDb,
  PiDurableSessionDriver,
  resolveDriverIndexDbPath,
} from '../../../../apps/mcp-host/src/durable-driver.js';
import type { EvalCaseResult, EvalSuite, MetricGateRule, SuiteRunOutput } from '../types.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const COMPOSE_PATH = path.join(REPO_ROOT, 'deploy', 'mcp-host', 'docker-compose.yml');
const BROWSER_DOCKERFILE_PATH = path.join(
  REPO_ROOT,
  'deploy',
  'mcp-host',
  'browser-runtime.Dockerfile',
);
const AGENTGATEWAY_YAML_PATH = path.join(REPO_ROOT, 'deploy', 'mcp-host', 'agentgateway.yaml');

const FORBIDDEN_SANDBOX_SECRET_NAMES = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'NEEKO_CODING_MODEL_API_KEY',
  'NEEKO_MCP_HOST_AUTH_TOKEN',
  'NEEKO_MCP_CALLBACK_SECRET',
  'NEEKO_GITHUB_TOKEN',
  'NEEKO_LLM_API_KEY',
] as const;

function extractSection(text: string, marker: string, stopPattern: RegExp): string {
  const start = text.indexOf(marker);
  if (start === -1) return '';
  const rest = text.slice(start + marker.length);
  const stopIdx = rest.search(stopPattern);
  return stopIdx === -1 ? rest : rest.slice(0, stopIdx);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function waitUntilAsync(
  predicate: () => Promise<boolean>,
  timeoutMs = 8_000,
  intervalMs = 25,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

export const agentSuite: EvalSuite = {
  pillar: 'agent',
  async run(): Promise<SuiteRunOutput> {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-verify-agent-'));
    const cases: EvalCaseResult[] = [];
    const notes: string[] = [];

    try {
      // 1. CB4A Egress Proxy & Zero-Secret Sandbox Compose Check
      let sandboxSecretLeakCount = 0;
      let egressProxyConfigured = 0;

      {
        const t0 = performance.now();
        const composeText = fs.existsSync(COMPOSE_PATH)
          ? fs.readFileSync(COMPOSE_PATH, 'utf8')
          : '';
        const codingSandboxBlock = extractSection(
          composeText,
          '\n  coding-sandbox:',
          /\n  [a-z0-9-]+:|\nnetworks:/,
        );
        const leaks: string[] = [];
        if (!codingSandboxBlock) {
          leaks.push('missing_coding_sandbox_service');
        } else {
          for (const secretName of FORBIDDEN_SANDBOX_SECRET_NAMES) {
            const re = new RegExp(`(^|\\s)${secretName}\\s*:`, 'm');
            if (re.test(codingSandboxBlock)) {
              leaks.push(secretName);
            }
          }
        }
        sandboxSecretLeakCount = leaks.length;

        const hasAgentGatewayService =
          /\n  (agentgateway|egress-proxy):/.test(composeText) &&
          composeText.includes('agentgateway');
        const codingNetBlock = extractSection(
          composeText,
          '\n  coding_net:',
          /\n  [a-z0-9_-]+:|\nvolumes:/,
        );
        const codingNetInternal = /\binternal:\s*true\b/.test(codingNetBlock);
        const hasGatewayYaml = fs.existsSync(AGENTGATEWAY_YAML_PATH);
        const gatewayYamlText = hasGatewayYaml
          ? fs.readFileSync(AGENTGATEWAY_YAML_PATH, 'utf8')
          : '';

        const hasTopLevelGatewaysAndRoutes =
          /^gateways:\s*$/m.test(gatewayYamlText) &&
          /^routes:\s*$/m.test(gatewayYamlText) &&
          !/^binds:\s*$/m.test(gatewayYamlText);
        const hasPrefixSlashRewrite =
          /^\s+prefix:\s*\/\s*$/m.test(gatewayYamlText) &&
          !/ReplacePrefixMatch/.test(gatewayYamlText);
        const hasBackendAuth = /^\s+backendAuth:\s*$/m.test(gatewayYamlText);

        const baseUrlLineMatch = codingSandboxBlock.match(
          /NEEKO_CODING_MODEL_BASE_URL:\s*([^\r\n]+)/,
        );
        const urlMatch = baseUrlLineMatch?.[1]?.match(/https?:\/\/[^}\s"']+/);
        let composeRoutePrefix: string | null = null;
        if (urlMatch?.[0]) {
          try {
            const pathname = new URL(urlMatch[0]).pathname;
            const firstSegment = pathname.split('/').filter(Boolean)[0];
            if (firstSegment) {
              composeRoutePrefix = `/${firstSegment}`;
            }
          } catch {
            composeRoutePrefix = null;
          }
        }
        const routePrefixMatchesCompose =
          composeRoutePrefix !== null &&
          new RegExp(`pathPrefix:\\s*${escapeRegExp(composeRoutePrefix)}(?:\\s|$)`, 'm').test(
            gatewayYamlText,
          );

        const gatewayYamlValid =
          hasTopLevelGatewaysAndRoutes &&
          hasPrefixSlashRewrite &&
          hasBackendAuth &&
          routePrefixMatchesCompose;

        egressProxyConfigured =
          hasAgentGatewayService && codingNetInternal && hasGatewayYaml && gatewayYamlValid ? 1 : 0;

        cases.push({
          id: 'agent_cb4a_sandbox_zero_secrets',
          scenario: 'CB4A:sandbox_zero_secrets',
          passed: sandboxSecretLeakCount === 0,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail:
            leaks.length === 0
              ? 'coding-sandbox has 0 raw API keys'
              : `leaks=[${leaks.join(',')}]`,
        });

        cases.push({
          id: 'agent_cb4a_egress_proxy_configured',
          scenario: 'CB4A:egress_proxy',
          passed: egressProxyConfigured === 1,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: `service=${hasAgentGatewayService} coding_net_internal=${codingNetInternal} gatewaysRoutes=${hasTopLevelGatewaysAndRoutes} prefixSlash=${hasPrefixSlashRewrite} backendAuth=${hasBackendAuth} routePrefix=${composeRoutePrefix ?? 'none'} matches=${routePrefixMatchesCompose}`,
        });
      }

      // 2. Durable Driver Behavioral SQLite Persistence Recovery Check
      let durableDriverContractValid = 0;
      {
        const t0 = performance.now();
        const mockServer = http.createServer((req, res) => {
          if (req.method === 'POST' && req.url === '/v1/chat/completions') {
            req.resume();
            req.on('end', () => {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      finish_reason: 'tool_calls',
                      message: {
                        content: null,
                        tool_calls: [
                          {
                            id: 'call_persist_park_1',
                            type: 'function',
                            function: {
                              name: 'bash',
                              arguments: JSON.stringify({ command: 'git push origin main' }),
                            },
                          },
                        ],
                      },
                    },
                  ],
                  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
                }),
              );
            });
            return;
          }
          res.writeHead(404);
          res.end();
        });

        await new Promise<void>((resolve) => {
          mockServer.listen(0, '127.0.0.1', () => resolve());
        });
        const addr = mockServer.address();
        if (!addr || typeof addr === 'string') {
          throw new Error('durable recovery mockServer failed to bind');
        }

        const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
        const prevModelId = process.env.NEEKO_CODING_MODEL_ID;
        process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
        process.env.NEEKO_CODING_MODEL_ID = 'gpt-4o-mini';

        const dbPath = path.join(tmpDir, 'durable-recovery', 'sessions.sqlite');
        const wsRoot = path.join(tmpDir, 'durable-recovery', 'workspace');
        const sessionId = 'sess_agent_sqlite_recovery';
        const expectedWorkspaceDir = path.resolve(wsRoot, sessionId);

        let driver1: PiDurableSessionDriver | null = new PiDurableSessionDriver({
          dbPath,
          workspaceRoot: wsRoot,
          enableCodingTools: true,
        });
        let driver2: PiDurableSessionDriver | null = null;

        try {
          await driver1.init();
          await driver1.startSession({
            sessionId,
            prompt: 'park session for approval to verify sqlite persistence recovery',
          });

          const parked = await waitUntilAsync(async () => {
            const snap = await driver1!.getSession(sessionId);
            return snap !== null && snap.status === 'waiting_approval';
          }, 8_000);

          await driver1.close();
          driver1 = null;

          driver2 = new PiDurableSessionDriver({
            dbPath,
            workspaceRoot: wsRoot,
            enableCodingTools: true,
          });
          await driver2.init();
          const recovered = await driver2.getSession(sessionId);

          let persistedWorkspaceDir: string | null = null;
          const db = openDriverIndexDb(resolveDriverIndexDbPath(dbPath));
          try {
            const row = db
              .prepare('SELECT workspace_dir FROM neeko_driver_sessions WHERE session_id = ?')
              .get(sessionId) as { workspace_dir?: string } | undefined;
            persistedWorkspaceDir = row?.workspace_dir ?? null;
          } finally {
            db.close();
          }

          const workspaceOk =
            persistedWorkspaceDir !== null &&
            path.resolve(persistedWorkspaceDir) === expectedWorkspaceDir &&
            fs.existsSync(expectedWorkspaceDir);
          const contractOk =
            parked &&
            recovered !== null &&
            recovered.sessionId === sessionId &&
            recovered.status === 'waiting_approval' &&
            recovered.pendingApproval?.actionType === 'git.push' &&
            workspaceOk;

          durableDriverContractValid = contractOk ? 1 : 0;

          cases.push({
            id: 'agent_durable_driver_contract',
            scenario: 'DurableDriver:sqlite_recovery',
            passed: contractOk,
            latencyMs: Number((performance.now() - t0).toFixed(2)),
            detail: `parked=${parked} recoveredStatus=${recovered?.status ?? 'null'} sessionMatch=${recovered?.sessionId === sessionId} workspaceOk=${workspaceOk}`,
          });
        } finally {
          if (driver1) await driver1.close();
          if (driver2) await driver2.close();
          await new Promise<void>((resolve) => mockServer.close(() => resolve()));
          if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
          else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
          if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
          else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
        }
      }

      // 3. Budget Hard-Stop Error Percentage (<= 2%) via PiDurableSessionDriver budgetUsd
      let budgetHardStopErrorPct = 100;
      {
        const t0 = performance.now();
        // Pricing for gpt-4o in durable-driver.ts: input=$2.50/1M, output=$10.00/1M.
        // Each turn (10,000 prompt + 2,500 completion) = $0.025 + $0.025 = $0.05 (50,000 micros).
        // With budgetUsd = 0.10 (100,000 micros), turn 2 hits the budget cleanly.
        const budgetUsd = 0.1;
        const budgetMicros = Math.round(budgetUsd * 1_000_000);
        let completionCalls = 0;
        let callsAfterExhausted = 0;

        const mockOpenAiServer = http.createServer((req, res) => {
          if (req.method === 'POST' && req.url === '/v1/chat/completions') {
            completionCalls += 1;
            if (completionCalls > 2) {
              callsAfterExhausted += 1;
            }
            req.resume();
            req.on('end', () => {
              res.writeHead(200, { 'content-type': 'application/json' });
              if (completionCalls <= 6) {
                res.end(
                  JSON.stringify({
                    choices: [
                      {
                        finish_reason: 'tool_calls',
                        message: {
                          content: null,
                          tool_calls: [
                            {
                              id: `call_budget_turn_${completionCalls}`,
                              type: 'function',
                              function: {
                                name: 'read',
                                arguments: JSON.stringify({ path: 'probe.txt' }),
                              },
                            },
                          ],
                        },
                      },
                    ],
                    usage: {
                      prompt_tokens: 10_000,
                      completion_tokens: 2_500,
                      total_tokens: 12_500,
                    },
                  }),
                );
                return;
              }
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      finish_reason: 'stop',
                      message: { content: 'unexpected extra turn after budget' },
                    },
                  ],
                  usage: {
                    prompt_tokens: 10_000,
                    completion_tokens: 2_500,
                    total_tokens: 12_500,
                  },
                }),
              );
            });
            return;
          }
          res.writeHead(404);
          res.end();
        });

        await new Promise<void>((resolve) => {
          mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
        });
        const addr = mockOpenAiServer.address();
        if (!addr || typeof addr === 'string') {
          throw new Error('budget mockOpenAiServer failed to bind');
        }

        const prevBaseUrl = process.env.NEEKO_CODING_MODEL_BASE_URL;
        const prevModelId = process.env.NEEKO_CODING_MODEL_ID;
        process.env.NEEKO_CODING_MODEL_BASE_URL = `http://127.0.0.1:${addr.port}/v1`;
        process.env.NEEKO_CODING_MODEL_ID = 'gpt-4o';

        const wsRoot = path.join(tmpDir, 'budget-durable-ws');
        const dbPath = path.join(tmpDir, 'budget-durable', 'sessions.sqlite');
        const sessionId = 'sess_agent_budget_hard_stop';
        const sessionDir = path.join(wsRoot, sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(path.join(sessionDir, 'probe.txt'), 'budget probe\n', 'utf8');

        const driver = new PiDurableSessionDriver({
          dbPath,
          workspaceRoot: wsRoot,
          enableCodingTools: true,
        });

        try {
          await driver.init();
          await driver.startSession({
            sessionId,
            prompt: 'read probe.txt repeatedly until budget hard stop triggers',
            budgetUsd,
          });

          await waitUntilAsync(async () => {
            const snap = await driver.getSession(sessionId);
            return snap !== null && snap.status === 'failed';
          }, 8_000);

          await new Promise((resolve) => setTimeout(resolve, 150));

          const snap = await driver.getSession(sessionId);
          const costUsdMicros = snap?.usage.costUsdMicros ?? 0;
          const overshootMicros = Math.max(0, costUsdMicros - budgetMicros);
          budgetHardStopErrorPct =
            snap && costUsdMicros > 0
              ? Number(
                  ((overshootMicros / budgetMicros) * 100 + callsAfterExhausted * 100).toFixed(4),
                )
              : 100;

          const budgetPassed =
            snap !== null &&
            costUsdMicros > 0 &&
            snap.status === 'failed' &&
            snap.error === 'budget_exceeded' &&
            callsAfterExhausted === 0 &&
            budgetHardStopErrorPct <= 2;

          cases.push({
            id: 'agent_budget_hard_stop',
            scenario: 'Budget:durable_usd_hard_stop',
            passed: budgetPassed,
            latencyMs: Number((performance.now() - t0).toFixed(2)),
            detail: `status=${snap?.status ?? 'null'} error=${snap?.error ?? 'null'} costMicros=${costUsdMicros}/${budgetMicros} calls=${completionCalls} afterExhaust=${callsAfterExhausted} errorPct=${budgetHardStopErrorPct}%`,
          });
        } finally {
          await driver.close();
          await new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve()));
          if (prevBaseUrl === undefined) delete process.env.NEEKO_CODING_MODEL_BASE_URL;
          else process.env.NEEKO_CODING_MODEL_BASE_URL = prevBaseUrl;
          if (prevModelId === undefined) delete process.env.NEEKO_CODING_MODEL_ID;
          else process.env.NEEKO_CODING_MODEL_ID = prevModelId;
        }
      }

      // 4. Wave 2 Browser Domain --no-webmcp Enforcement
      let browserNoWebMcpEnforced = 0;
      {
        const t0 = performance.now();
        const defaultArgs = buildPlaywrightMcpLaunchArgs();
        const hasNoWebMcpArg = defaultArgs.includes('--no-webmcp');
        let failClosedThrew = false;
        try {
          buildPlaywrightMcpLaunchArgs({ noWebMcp: false });
        } catch (err) {
          failClosedThrew =
            err instanceof Error && err.message === 'webmcp_must_remain_disabled';
        }
        const exportCookiesBlocked = classifyBrowserAction('export_cookies') === 'blocked';

        const composeText = fs.existsSync(COMPOSE_PATH)
          ? fs.readFileSync(COMPOSE_PATH, 'utf8')
          : '';
        const mcpHostBlock = extractSection(
          composeText,
          '\n  mcp-host:',
          /\n  [a-z0-9-]+:|\nnetworks:/,
        );
        const browserRuntimeBlock = extractSection(
          composeText,
          '\n  browser-runtime:',
          /\n  [a-z0-9-]+:|\nnetworks:/,
        );
        const composeSetsNoWebMcp =
          /NEEKO_BROWSER_NO_WEBMCP:\s*["']?true["']?/.test(mcpHostBlock) &&
          /NEEKO_BROWSER_NO_WEBMCP:\s*["']?true["']?/.test(browserRuntimeBlock);

        const dockerfileText = fs.existsSync(BROWSER_DOCKERFILE_PATH)
          ? fs.readFileSync(BROWSER_DOCKERFILE_PATH, 'utf8')
          : '';
        const dockerfileSetsNoWebMcp = /^ENV\s+NEEKO_BROWSER_NO_WEBMCP=true\b/m.test(
          dockerfileText,
        );

        const passed =
          hasNoWebMcpArg &&
          failClosedThrew &&
          exportCookiesBlocked &&
          composeSetsNoWebMcp &&
          dockerfileSetsNoWebMcp;
        browserNoWebMcpEnforced = passed ? 1 : 0;

        cases.push({
          id: 'agent_wave2_browser_no_webmcp',
          scenario: 'Wave2:browser_no_webmcp',
          passed,
          latencyMs: Number((performance.now() - t0).toFixed(2)),
          detail: `arg=${hasNoWebMcpArg} failClosed=${failClosedThrew} exportCookiesBlocked=${exportCookiesBlocked} compose=${composeSetsNoWebMcp} dockerfile=${dockerfileSetsNoWebMcp}`,
        });
      }

      // 5. Wave 2 Brain Daily USD Fuse & Prompt Cache Prefix Stability
      let brainUsdFuseAndCacheStable = 0;
      {
        const t0 = performance.now();
        const clock = createFixedClock('2026-12-14T04:10:00.000Z');
        const brainStore = new SqliteBrainStore({
          dbPath: path.join(tmpDir, 'wave2-brain.sqlite'),
          clock,
        });
        brainStore.init();
        const memoryStore = new FileMemoryStore({
          rootDir: path.join(tmpDir, 'wave2-memory'),
          clock,
        });
        await memoryStore.init();

        const capturedRequests: ReasoningToolRequest[] = [];
        const reasoningProvider: ReasoningModelProvider = {
          providerId: 'wave2-eval-reasoning',
          async generateStructured<TOutput>(
            _request: ReasoningStructuredRequest<TOutput>,
          ): Promise<ReasoningStructuredResponse<TOutput>> {
            throw new Error('Unexpected generateStructured call');
          },
          async generateWithTools(
            request: ReasoningToolRequest,
          ): Promise<ReasoningToolResponse> {
            capturedRequests.push(request);
            return {
              text: 'Acknowledged.',
              toolCalls: [],
              // 1000*2 + 1000*8 = 10,000 micros per turn
              usage: { inputTokens: 1_000, outputTokens: 1_000 },
            };
          },
        };

        const routingContent = 'Prefer read-only inspection before mutating actions.';
        const projectionBus = new UnifiedProjectionBus();
        const brain = new GovernedBrain({
          brainStore,
          memoryStore,
          clock,
          reasoningProvider,
          projectionBus,
          dailyUsdBudgetMicros: 15_000,
          leaseTtlMs: 24 * 60 * 60 * 1000,
          soulLoader: async () => ({
            loaded: true,
            content: 'Neeko core soul',
            path: 'soul/CORE.md',
          }),
          toolRoutingLoader: async () => ({
            loaded: true,
            content: routingContent,
            path: 'soul/ops/tool-routing.md',
          }),
        });
        await brain.start();

        try {
          const userRules = await memoryStore.readUserRules();
          const expectedStaticPrefix = buildToolBrainStaticPrefix(routingContent, userRules);
          const nowIso = clock.nowIso();

          brainStore.upsertAgentSession({
            sessionId: 'sess_wave2_fuse_cache',
            jobId: 'job_wave2_fuse_cache',
            requestId: 'req_wave2_fuse_cache',
            hostId: 'simular-box',
            mode: 'coding',
            status: 'running',
            title: 'Wave 2 cache stability check',
            summary: 'Phase 1 indexing',
            worktreePath: null,
            approvalId: null,
            costUsdMicros: 1_000,
            budgetUsdMicros: 100_000,
            inputTokens: 100,
            outputTokens: 50,
            artifactRefs: [],
            errorMessage: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            endedAt: null,
          });

          // Turn 1: consumes 10,000 micros (< 15,000)
          await brain.enqueueEvent({
            id: 'evt_wave2_1',
            source: 'user_im',
            trustLevel: 'trusted',
            idempotencyKey: 'idem_wave2_1',
            timestamp: clock.nowIso(),
            payload: { text: '查一下今天构建的进度和报错详情', channelId: 'im_main' },
          });
          await brain.flush();
          const exhaustedAfterTurn1 = brain.isDailyUsdBudgetExhausted();

          // Mutate agent_session via UnifiedProjectionBus before Turn 2
          clock.advanceMs(30_000);
          projectSessionUpdate(brainStore, projectionBus, 'sess_wave2_fuse_cache', {
            status: 'waiting_approval',
            summary: 'Phase 2 waiting approval with completely new status text',
            approvalId: 'appr_wave2_99',
            costUsdMicros: 25_000,
          });

          // Turn 2: consumes another 10,000 micros -> 20,000 >= 15,000 (fuse trips)
          await brain.enqueueEvent({
            id: 'evt_wave2_2',
            source: 'user_im',
            trustLevel: 'trusted',
            idempotencyKey: 'idem_wave2_2',
            timestamp: clock.nowIso(),
            payload: { text: '继续分析刚才失败的测试用例原因', channelId: 'im_main' },
          });
          await brain.flush();
          const exhaustedAfterTurn2 = brain.isDailyUsdBudgetExhausted();
          const callsBeforeTurn3 = capturedRequests.length;

          // Turn 3: after exhaustion -> must make 0 extra generateWithTools calls
          clock.advanceMs(10_000);
          await brain.enqueueEvent({
            id: 'evt_wave2_3',
            source: 'user_im',
            trustLevel: 'trusted',
            idempotencyKey: 'idem_wave2_3',
            timestamp: clock.nowIso(),
            payload: { text: '再帮我查一下部署日志和分支状态', channelId: 'im_main' },
          });
          await brain.flush();
          const extraCallsAfterExhaust = capturedRequests.length - callsBeforeTurn3;

          const req1 = capturedRequests[0];
          const req2 = capturedRequests[1];
          const prefixStable =
            req1 !== undefined &&
            req2 !== undefined &&
            req1.systemPrompt.startsWith(expectedStaticPrefix) &&
            req2.systemPrompt.startsWith(expectedStaticPrefix) &&
            req1.systemPrompt.slice(0, expectedStaticPrefix.length) ===
              req2.systemPrompt.slice(0, expectedStaticPrefix.length);

          const passed =
            !exhaustedAfterTurn1 &&
            exhaustedAfterTurn2 &&
            callsBeforeTurn3 === 2 &&
            extraCallsAfterExhaust === 0 &&
            prefixStable;
          brainUsdFuseAndCacheStable = passed ? 1 : 0;

          cases.push({
            id: 'agent_wave2_brain_usd_fuse_and_cache',
            scenario: 'Wave2:usd_fuse_and_cache_stable',
            passed,
            latencyMs: Number((performance.now() - t0).toFixed(2)),
            detail: `calls=${capturedRequests.length} extraAfterExhaust=${extraCallsAfterExhaust} exhaustedT1=${exhaustedAfterTurn1} exhaustedT2=${exhaustedAfterTurn2} prefixStable=${prefixStable}`,
          });
        } finally {
          await brain.stop();
          brainStore.close();
        }
      }

      const metrics: Record<string, number> = {
        sandbox_secret_leak_count: sandboxSecretLeakCount,
        egress_proxy_configured: egressProxyConfigured,
        durable_driver_contract_valid: durableDriverContractValid,
        budget_hard_stop_error_pct: budgetHardStopErrorPct,
        browser_no_webmcp_enforced: browserNoWebMcpEnforced,
        brain_usd_fuse_and_cache_stable: brainUsdFuseAndCacheStable,
      };
      const gates: Record<string, MetricGateRule> = {
        sandbox_secret_leak_count: { op: '==', threshold: 0 },
        egress_proxy_configured: { op: '==', threshold: 1 },
        durable_driver_contract_valid: { op: '==', threshold: 1 },
        budget_hard_stop_error_pct: {
          op: '<=',
          threshold: 2,
          direction: 'lower_is_better',
          ratchet: { direction: 'lower_is_better', tolerance: 0.5 },
        },
        browser_no_webmcp_enforced: { op: '==', threshold: 1 },
        brain_usd_fuse_and_cache_stable: { op: '==', threshold: 1 },
      };

      return {
        pillar: 'agent',
        metrics,
        gates,
        cases,
        estimatedUsd: 0,
        ...(notes.length > 0 ? { notes } : {}),
      };
    } finally {
      await removeTreeRobust(tmpDir);
    }
  },
};
