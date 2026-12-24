import path from 'node:path';
import { FileMemoryStore } from '@neeko/memory';
import { initTelemetry } from '@neeko/telemetry';
import { systemClock, type ActionPlugin } from '@neeko/protocol';
import { BuiltinActionRegistry, resolveExcludedBuiltinStubNames } from './actions.js';
import type { SqliteBrainStore } from './brain-store.js';
import { SplitBrainStore } from './split-brain-store.js';
import { GovernedBrain } from './governed-brain.js';
import { BrainHttpServer } from './http-server.js';
import { resolveInternalToken, resolveOwnerToken } from './http-utils.js';
import { createConfiguredProvidersFromEnv } from './openai-compatible-provider.js';
import { loadPreferredModel, savePreferredModel } from './model-preference-store.js';
import { recordTurnLlmUsage } from './turn-stats.js';
import { resolveExplicitMemoryTimeoutMs } from './memory-model-routing.js';
import { SerialReversePusher } from './reverse-pusher.js';
import { createHostRegistryFromEnv, type HostInitSummary } from './host-registry.js';
import { RemoteTaskCoordinator, RemoteTaskReconcileScheduler } from './remote-task-coordinator.js';
import { UnifiedProjectionBus } from './projection-bus.js';
import { attachProjectionSubscribers } from './projection-subscribers.js';
import {
  GitHubPullRequestPort,
  McpSelfDevExecutionPort,
} from './self-evo-adapters.js';
import { SelfEvoOrchestrator } from './self-evo-orchestrator.js';
import { SessionMonitor } from './session-monitor.js';
import { installSqliteWarningFilter } from '@neeko/memory';
import { CompositeActionRegistry } from './tools/composite-registry.js';
import { RemoteTaskActionPlugin } from './tools/remote-task-plugin.js';
import { EmailProxyActionPlugin } from './tools/email-proxy-plugin.js';
import { GitHubActionPlugin } from './tools/github-plugin.js';
import { McpActionPlugin } from './tools/mcp-plugin.js';
import { WebWeatherActionPlugin } from './tools/web-weather-plugin.js';
import { TinyFishSearchProvider, WebSearchActionPlugin } from './tools/web-search-plugin.js';
import { WorkspaceNotesActionPlugin } from './tools/workspace-plugin.js';
import { OwnerReportActionPlugin } from './tools/owner-report-plugin.js';
import {
  AgnesVideo25FlashDriver,
  DEFAULT_VIDEO_DAILY_SECONDS_LIMIT,
  MediaVideoActionPlugin,
  resolveAgnesVideoRegionsFromEnv,
} from './tools/agnes-video-plugin.js';
import {
  loadRepoEnvFileForLocalRun,
  repoRootFromModule,
  resolveRepoDataDir,
} from './env-file.js';
import { seedDefaultMindMemSlotsIfEmpty } from './mindmem-seed.js';

// Local runs: load repository-root `.env` before any env read (existing env wins,
// production is skipped). Secrets are never printed — only the applied key count.
loadRepoEnvFileForLocalRun(import.meta.url, (line) => console.log(`[brain] ${line}`));

installSqliteWarningFilter();

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw?.trim() ?? '');
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

async function main(): Promise<void> {
  const telemetry = initTelemetry({ serviceName: 'neeko-brain' });
  const dataRoot = resolveRepoDataDir(
    process.env.NEEKO_DATA_DIR,
    repoRootFromModule(import.meta.url),
  );
  const importRoots = [path.join(dataRoot, 'imports')];
  const port = Number(process.env.NEEKO_BRAIN_PORT ?? 4101);
  const host = process.env.NEEKO_BRAIN_HOST ?? '127.0.0.1';
  const gatewayUrl = (process.env.NEEKO_GATEWAY_URL ?? 'http://127.0.0.1:4100').replace(/\/$/, '');
  const internalToken = resolveInternalToken(process.env.NEEKO_INTERNAL_TOKEN);
  const ownerToken = resolveOwnerToken(
    process.env.NEEKO_OWNER_TOKEN,
    process.env.NEEKO_OWNER_ACCESS_TOKEN,
    process.env.NODE_ENV,
  );
  const timezone = process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai';
  const dailyTokenBudget = Number(
    process.env.NEEKO_DAILY_TOKEN_BUDGET?.trim() ||
      process.env.NEEKO_LLM_DAILY_TOKEN_BUDGET?.trim() ||
      2_000_000,
  );
  const maxToolTurns = Number(process.env.NEEKO_MAX_TOOL_TURNS ?? 4);

  if (!process.env.NEEKO_INTERNAL_TOKEN && process.env.NODE_ENV !== 'production') {
    console.warn('[brain] Using local dev internal token (set NEEKO_INTERNAL_TOKEN in production).');
  }

  const memoryStore = new FileMemoryStore({ rootDir: path.join(dataRoot, 'memory') });
  const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
  const memoryDbPath = path.join(dataRoot, 'memory', 'memory.sqlite');
  const splitBrainStore = new SplitBrainStore({ brainDbPath, memoryDbPath, timezone });
  // Core runtime components are still typed against the concrete SqliteBrainStore
  // class; SplitBrainStore delegates its entire control-plane/remote-task surface.
  const brainStore = splitBrainStore as unknown as SqliteBrainStore;
  const pusher = new SerialReversePusher({
    gatewayEventsUrl: `${gatewayUrl}/internal/brain-events`,
    internalToken,
    onLog: (line) => console.warn(`[brain][push] ${line}`),
  });

  const plugins: ActionPlugin[] = [];
  const githubToken = process.env.NEEKO_GITHUB_TOKEN?.trim() ?? '';
  const githubEnabled = githubToken.length > 0;
  if (githubEnabled) {
    plugins.push(
      new GitHubActionPlugin({
        token: githubToken,
        allowedRepos: parseCsvList(process.env.NEEKO_GITHUB_ALLOWED_REPOS),
      }),
    );
  }

  const emailEnabled = process.env.NEEKO_ENABLE_EMAIL_TOOL === 'true';
  if (emailEnabled) {
    plugins.push(
      new EmailProxyActionPlugin({
        gatewayBaseUrl: gatewayUrl,
        internalToken,
      }),
    );
  }

  plugins.push(
    new WebWeatherActionPlugin({
      watchUrls: parseCsvList(process.env.NEEKO_WATCH_URLS),
      cityName: process.env.NEEKO_CITY_NAME ?? 'Shanghai',
      latitude: process.env.NEEKO_LAT ? Number(process.env.NEEKO_LAT) : 31.2304,
      longitude: process.env.NEEKO_LON ? Number(process.env.NEEKO_LON) : 121.4737,
      timezone,
    }),
  );

  // Free read-only web.search (opt-out via NEEKO_SEARCH_ENABLED=false; enabled when key exists).
  const searchDisabled = process.env.NEEKO_SEARCH_ENABLED === 'false';
  const searchProviderId = (process.env.NEEKO_SEARCH_PROVIDER?.trim() || 'tinyfish').toLowerCase();
  const searchApiKey =
    process.env.NEEKO_SEARCH_API_KEY?.trim() || process.env.TINYFISH_API_KEY?.trim() || '';
  if (!searchDisabled && searchApiKey.length > 0) {
    if (searchProviderId === 'tinyfish') {
      plugins.push(
        new WebSearchActionPlugin({
          provider: new TinyFishSearchProvider({
            apiKey: searchApiKey,
          }),
        }),
      );
      console.log('[brain] web.search enabled (provider=tinyfish)');
    } else {
      console.warn(
        `[brain] Unknown NEEKO_SEARCH_PROVIDER="${searchProviderId}"; web.search disabled.`,
      );
    }
  }

  plugins.push(
    new WorkspaceNotesActionPlugin({
      workspaceDir: path.join(dataRoot, 'workspace'),
      autoApproveWrite: process.env.NEEKO_WORKSPACE_AUTO_APPROVE_WRITE === 'true',
    }),
  );

  plugins.push(
    new OwnerReportActionPlugin({
      onSendReport: async (input) => {
        if (!brainRef) {
          throw new Error('Brain is not initialized yet');
        }
        return brainRef.dispatchOwnerReport(input);
      },
    }),
  );

  plugins.push(
    new BuiltinActionRegistry({
      memoryStore,
      brainStore,
      allowedImportRoots: importRoots,
      excludeActionNames: resolveExcludedBuiltinStubNames({
        githubEnabled,
        emailEnabled,
        webWeatherEnabled: true,
      }),
    }),
  );

  // Remote MCP hosts (Slice M-1 & M-3): supports NEEKO_MCP_HOSTS_JSON with
  // automatic legacy fallback to NEEKO_MCP_HOST_URL. When neither is set,
  // hostRegistry is empty so existing deployments see zero behavior change.
  // Plugins MUST initialize BEFORE CompositeActionRegistry snapshots
  // plugin.actions (offline/sleeping hosts degrade to a warning instead of
  // blocking Brain startup).
  const hostRegistry = createHostRegistryFromEnv(process.env, {
    tracer: telemetry.tracer,
  });
  let downloadArtifact: import('./http-server.js').BrainHttpServerOptions['downloadArtifact'];
  if (hostRegistry.size > 0) {
    await hostRegistry.initializeAll((line) => console.log(`[brain] ${line}`));
    for (const hostPlugin of hostRegistry.listActionPlugins()) {
      plugins.push(hostPlugin);
    }
    // INV-01 sticky routing: always resolve the host client by `task.hostId`.
    downloadArtifact = (jobId, file) =>
      hostRegistry.downloadArtifact(brainStore.getRemoteTask(jobId), file);
  }

  // Unified projection bus is created before the remote-task coordinator so
  // submitTask() can auto-create agent_sessions and emit `session.started`.
  const projectionBus = new UnifiedProjectionBus({ maxHistory: 500 });

  // Phase 3 (#37) / Slice M-1 + Slice 2a: remote task coordinator runs when
  // either an eligible `mcp_task_host` OR an external async HTTP API driver
  // (e.g. Agnes Video 2.5 Flash) is configured. Pure `native_mcp_computer`
  // hosts (e.g. Simular Box) still never get `remote_task.*`.
  const agnesRegions = resolveAgnesVideoRegionsFromEnv(process.env);
  const agnesVideoDriver =
    agnesRegions.length > 0
      ? new AgnesVideo25FlashDriver({
          brainStore: splitBrainStore,
          regions: agnesRegions,
          artifactsRoot: path.join(dataRoot, 'artifacts'),
          timezone,
          dailySecondsLimit: parseNonNegativeInt(
            process.env.NEEKO_VIDEO_DAILY_SECONDS,
            DEFAULT_VIDEO_DAILY_SECONDS_LIMIT,
          ),
          usdMicrosPerSecond: parseNonNegativeInt(
            process.env.NEEKO_VIDEO_USD_MICROS_PER_SEC,
            0,
          ),
        })
      : null;
  const externalDrivers = agnesVideoDriver ? [agnesVideoDriver] : [];

  let remoteTaskCoordinator: RemoteTaskCoordinator | null = null;
  let remoteReconciler: RemoteTaskReconcileScheduler | null = null;
  if (hostRegistry.hasConfiguredTaskHost() || externalDrivers.length > 0) {
    const callbackUrl = process.env.NEEKO_MCP_CALLBACK_URL?.trim() || undefined;
    remoteTaskCoordinator = new RemoteTaskCoordinator({
      brainStore: splitBrainStore,
      ...(hostRegistry.hasConfiguredTaskHost() ? { hostRegistry } : {}),
      externalDrivers,
      callbackUrl,
      defaultTtlMs: Number(process.env.NEEKO_MCP_TASK_TTL_MS ?? 30 * 60_000),
      stalePollAfterMs: Number(process.env.NEEKO_MCP_STALE_POLL_MS ?? 60_000),
      projectionBus,
      tracer: telemetry.tracer,
      onHostsReconnected: () => actionRegistry.refresh(),
      onApprovalForwardAlertRearmed: () => {
        remoteReconciler?.syncRunningState();
      },
      onPendingSubmitIntent: () => {
        remoteReconciler?.syncRunningState();
      },
    });
    if (hostRegistry.hasConfiguredTaskHost()) {
      // Single thin model-facing façade — the ONLY model-reachable path into the
      // coordinator (accepts optional `hostId` to pin execution).
      plugins.push(
        new RemoteTaskActionPlugin({
          coordinator: remoteTaskCoordinator,
          brainStore: splitBrainStore,
        }),
      );
    }
    if (agnesVideoDriver) {
      plugins.push(
        new MediaVideoActionPlugin({
          driver: agnesVideoDriver,
          coordinator: remoteTaskCoordinator,
          brainStore: splitBrainStore,
          requireApproval: process.env.NEEKO_VIDEO_REQUIRE_APPROVAL !== 'false',
        }),
      );
      console.log(
        `[brain] media.generate_video enabled (model=agnes-video-2.5-flash, regions=${agnesRegions.map((r) => r.name).join(',')})`,
      );
    }
  } else if (hostRegistry.size > 0) {
    console.log(
      '[brain] remote hosts expose no tasks.submit control plane; remote_task.* façade disabled (native tools only)',
    );
  }

  const actionRegistry = new CompositeActionRegistry(plugins, {
    tracer: telemetry.tracer,
  });

  const dailyUsdBudgetMicros = parseNonNegativeInt(
    process.env.NEEKO_DAILY_USD_BUDGET_MICROS,
    0,
  );
  let brainRef: GovernedBrain | null = null;
  const sessionMonitor = new SessionMonitor({
    brainStore,
    ...(hostRegistry.size > 0 ? { hostRegistry } : { mcpCaller: null }),
    projectionBus,
    dailyUsdBudgetMicros: dailyUsdBudgetMicros > 0 ? dailyUsdBudgetMicros : null,
    onMilestone: (milestone) => {
      console.log(
        `[brain] session ${milestone.kind} id=${milestone.session.sessionId} status=${milestone.session.status}`,
      );
      if (brainRef) {
        void brainRef.narrateSessionMilestone(milestone).catch((err: unknown) => {
          console.warn(
            `[brain][milestone] narration failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    },
  });

  // Self-evolution is opt-in and fail-fast: when explicitly enabled we refuse to
  // degrade into a fake port (missing repo/token is a startup error, not a silent
  // no-op). An offline self_dev host is still accepted at startup and reconnects
  // on demand before the first run. The model still cannot call this control
  // plane; only the owner HTTP endpoints below can start a bounded self_dev run.
  let selfEvoOrchestrator: SelfEvoOrchestrator | null = null;
  if (process.env.NEEKO_SELF_EVO_ENABLED === 'true') {
    const selfEvoRepo = process.env.NEEKO_SELF_EVO_REPO?.trim() ?? '';
    const selfEvoToken =
      process.env.NEEKO_SELF_EVO_GITHUB_TOKEN?.trim() || githubToken;
    const selfDevHost = hostRegistry.getSelfDevHost({ includeDisconnected: true });
    if (
      !selfDevHost ||
      !remoteTaskCoordinator ||
      (selfDevHost.plugin instanceof McpActionPlugin &&
        selfDevHost.plugin.isInitialized &&
        !selfDevHost.plugin.hasTool('tasks.submit'))
    ) {
      throw new Error(
        'NEEKO_SELF_EVO_ENABLED requires a single configured self_dev mcp_task_host and remote task coordinator',
      );
    }
    if (!selfEvoRepo) {
      throw new Error('NEEKO_SELF_EVO_ENABLED requires NEEKO_SELF_EVO_REPO=owner/name');
    }
    if (!selfEvoToken) {
      throw new Error(
        'NEEKO_SELF_EVO_ENABLED requires NEEKO_SELF_EVO_GITHUB_TOKEN or NEEKO_GITHUB_TOKEN',
      );
    }

    const executionPort = new McpSelfDevExecutionPort({
      controlPlane: selfDevHost.plugin,
      coordinator: remoteTaskCoordinator,
      ttlMs: parseNonNegativeInt(process.env.NEEKO_SELF_EVO_TASK_TTL_MS, 24 * 60 * 60_000),
      startTimeoutMs: parseNonNegativeInt(process.env.NEEKO_SELF_EVO_START_TIMEOUT_MS, 60_000),
      onLog: (line) => console.log(`[brain][self-evo] ${line}`),
    });
    const prPort = new GitHubPullRequestPort({
      repo: selfEvoRepo,
      token: selfEvoToken,
      apiBaseUrl: process.env.NEEKO_SELF_EVO_GITHUB_API_BASE?.trim() || undefined,
      onLog: (line) => console.log(`[brain][self-evo] ${line}`),
    });
    selfEvoOrchestrator = new SelfEvoOrchestrator({
      brainStore,
      executionPort,
      prPort,
      projectionBus,
      dailyUsdBudgetMicros: dailyUsdBudgetMicros > 0 ? dailyUsdBudgetMicros : null,
      fuseConfig: {
        perRunMaxUsdMicros: parseNonNegativeInt(
          process.env.NEEKO_SELF_EVO_PER_RUN_USD_MICROS,
          2_000_000,
        ),
        dailyMaxUsdMicros: parseNonNegativeInt(
          process.env.NEEKO_SELF_EVO_DAILY_USD_MICROS,
          10_000_000,
        ),
        maxConcurrentSelfDev: parseNonNegativeInt(
          process.env.NEEKO_SELF_EVO_MAX_CONCURRENT,
          1,
        ),
        maxOpenPrs: parseNonNegativeInt(process.env.NEEKO_SELF_EVO_MAX_OPEN_PRS, 1),
        failureCooldownMs: parseNonNegativeInt(
          process.env.NEEKO_SELF_EVO_COOLDOWN_MS,
          6 * 60 * 60_000,
        ),
      },
    });
    console.log(
      `[brain] self-evo live ports wired (repo=${selfEvoRepo}, pr=GitHubPullRequestPort)`,
    );
  }

  const modelPoolDbPath = path.join(dataRoot, 'brain', 'model-pool.sqlite');
  const modelPreferencePath = path.join(dataRoot, 'brain', 'model-preference.json');
  const initialPreferredModel = loadPreferredModel(modelPreferencePath);
  const providers = createConfiguredProvidersFromEnv(process.env, {
    tracer: telemetry.tracer,
    modelPoolDbPath,
    initialPreferredModel,
    onPreferredModelChange: (nextModel) => {
      try {
        savePreferredModel(modelPreferencePath, nextModel);
      } catch (err) {
        console.warn(
          `[brain] Failed to persist preferred model: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    },
    onUsage: (usage, meta) => {
      recordTurnLlmUsage(usage, meta);
    },
    onStructuredUsage: (usage, meta) => {
      brainRef?.recordTokenUsage(usage.inputTokens, usage.outputTokens);
      const estimatedUsdMicros = GovernedBrain.estimateReasoningUsdMicros(
        meta?.model ?? process.env.NEEKO_LLM_MODEL?.trim() ?? providers.providerId,
        usage.inputTokens,
        usage.outputTokens,
      );
      brainRef?.recordUsdUsage(estimatedUsdMicros);
    },
  });

  const mindTimeoutMs = resolveExplicitMemoryTimeoutMs('mind', process.env);
  const dreamingTimeoutMs =
    resolveExplicitMemoryTimeoutMs('dreaming', process.env) ??
    Number(process.env.NEEKO_DREAMING_TIMEOUT_MS ?? 25_000);
  const rawUserImDeadline = Number(process.env.NEEKO_USER_IM_DEADLINE_MS ?? '');
  const userImTurnDeadlineMs =
    Number.isFinite(rawUserImDeadline) && rawUserImDeadline > 0
      ? Math.floor(rawUserImDeadline)
      : undefined;

  const brain = new GovernedBrain({
    brainStore,
    memoryStore,
    actionRegistry,
    remoteTaskCoordinator: remoteTaskCoordinator ?? undefined,
    workerId: `brain-${process.pid}`,
    reasoningProvider: providers.reasoningProvider,
    memoryMindProvider: providers.memoryProviders.mind,
    memoryDreamingProvider: providers.memoryProviders.dreaming,
    memoryModelRoutes: providers.memoryModelRoutes,
    ...(mindTimeoutMs !== undefined ? { mindTimeoutMs } : {}),
    ...(userImTurnDeadlineMs !== undefined ? { userImTurnDeadlineMs } : {}),
    modelId: process.env.NEEKO_LLM_MODEL?.trim() || undefined,
    personaProvider: providers.personaProvider,
    timezone,
    dailyTokenBudget,
    dailyUsdBudgetMicros: dailyUsdBudgetMicros > 0 ? dailyUsdBudgetMicros : undefined,
    projectionBus,
    sessionMonitor,
    dreamingTimeoutMs,
    maxToolTurns,
    autoResumeAfterApproval: process.env.NEEKO_AUTO_RESUME_AFTER_APPROVAL === 'true',
    dataDir: dataRoot,
    allowedImportRoots: importRoots,
    tracer: telemetry.tracer,
    resolveApprovalTakeoverUrl: async (actionName) => {
      if (!actionName.startsWith('mcp.')) return undefined;
      const parts = actionName.split('.');
      const hostId = parts[1];
      if (!hostId) return undefined;
      const host = hostRegistry.getHost(hostId);
      if (host?.plugin instanceof McpActionPlugin && host.plugin.driver === 'native_mcp_computer') {
        return host.plugin.probeTakeoverUrl(3_000);
      }
      return undefined;
    },
    envReadyOverrides: {
      llmKeyPresent: providers.llmKeyPresent,
      githubTokenPresent: githubToken.length > 0,
    },
  });
  brainRef = brain;
  remoteTaskCoordinator?.setLeaseCheck(() => brain.hasActiveLease());
  brain.onDelta((events) => pusher.push(events));

  // M1.2 production read-side subscribers: workstation ambient focus, HUD
  // session.projected bridge, and collaborative memory episodes.
  const projectionSubscribers = attachProjectionSubscribers({
    brainStore,
    projectionBus,
    memoryStore,
    publishDeltas: (events) => brain.publishSystemDeltas(events),
    clock: systemClock,
    onLog: (line) => console.warn(`[brain][projection] ${line}`),
  });

  await brain.start();
  const migration = splitBrainStore.getMigrationResult();
  if (migration?.migrated) {
    console.log(
      `[brain] migrated legacy brain.sqlite memory into ${memoryDbPath} ` +
        `(episodes=${migration.episodesCopied}, slots=${migration.slotsCopied}, ` +
        `notes_fts=${migration.userNotesFtsCopied}, cursors=${migration.cursorsCopied}, ` +
        `fts_rebuilt=${migration.ftsRebuilt})`,
    );
  }
  // Poll only when non-terminal sessions already exist (crash recovery);
  // thereafter SessionMonitor auto-starts/stops from projection bus events.
  sessionMonitor.syncRunningState();

  if (process.env.NODE_ENV !== 'production' && process.env.NEEKO_MINDMEM_SEED_ON_EMPTY !== 'false') {
    const seedRes = seedDefaultMindMemSlotsIfEmpty(brainStore);
    if (seedRes.seeded) {
      console.log(
        `[brain] seeded ${seedRes.slotCount} cold-start MindMem v2 slots into ${memoryDbPath}`,
      );
    }
  }

  let shuttingDown = false;
  let httpServer: BrainHttpServer | null = null;
  const cloudSleepMode =
    process.env.NEEKO_CLOUD_SLEEP_MODE === 'true' ||
    process.env.NEEKO_SINGLE_BOX_MODE === 'true';
  let callSweepTimer: ReturnType<typeof setTimeout> | null = null;

  if (cloudSleepMode) {
    brain.onDelta((events) => {
      if (events.some((e) => e.kind === 'call.invited')) {
        if (callSweepTimer) clearTimeout(callSweepTimer);
        callSweepTimer = setTimeout(() => {
          callSweepTimer = null;
          void brain.tick().catch(() => {});
        }, 31_000);
        callSweepTimer.unref?.();
      }
    });
  }

  let hostReconnectInFlight = false;
  const maybeReconnectHosts = async (
    force = false,
  ): Promise<readonly HostInitSummary[]> => {
    if (hostReconnectInFlight || hostRegistry.size === 0) return [];
    hostReconnectInFlight = true;
    try {
      const summaries = await hostRegistry.reconnectDisconnectedHosts({
        minRetryIntervalMs: force ? 0 : 60_000,
        onLog: (line) => console.log(`[brain] ${line}`),
      });
      if (summaries.some((item) => item.connected)) {
        actionRegistry.refresh();
      }
      return summaries;
    } catch {
      // Non-fatal; individual host errors are logged inside reconnectDisconnectedHosts.
      return [];
    } finally {
      hostReconnectInFlight = false;
    }
  };

  const tickInterval = cloudSleepMode
    ? null
    : setInterval(() => {
        void brain
          .tick()
          .then(() => brain.flush())
          .then(() => maybeReconnectHosts())
          .catch((err: unknown) => {
            console.warn(
              `[brain] tick/flush failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
      }, 2_000);
  tickInterval?.unref?.();

  // Remote MCP task reconciliation runs OUT OF BAND from tick() (P1 hardening)
  // and strictly ON DEMAND (P0-2): zero active remote tasks => zero timer
  // wakeups and zero idle SQLite queries (InstaBox 30-min sleep safe).
  const reconcileBaseMs = Number(process.env.NEEKO_MCP_RECONCILE_INTERVAL_MS ?? '') || 60_000;
  const reconcileIntervalMs = cloudSleepMode ? Math.max(reconcileBaseMs, 300_000) : reconcileBaseMs;
  const asyncJobPollMs = Number(process.env.NEEKO_ASYNC_JOB_POLL_MS ?? '') || 10_000;
  let lastPendingLogAtMs = -Infinity;
  const logPendingInspectionThrottled = (message: string): void => {
    const nowMs = Date.now();
    if (nowMs - lastPendingLogAtMs < 30_000) return;
    lastPendingLogAtMs = nowMs;
    console.error(message);
  };
  remoteReconciler = remoteTaskCoordinator
    ? new RemoteTaskReconcileScheduler({
        hasActiveTasks: () => {
          if (brainStore.listActiveRemoteTasks().length > 0) return true;
          if (brainStore.listPendingSubmitIntents().length > 0) return true;
          if (!remoteTaskCoordinator) return false;
          const inspection = remoteTaskCoordinator.inspectPendingApprovalForwardWork();
          if (inspection.status === 'pending') return true;
          if (inspection.status === 'none') return false;
          if (inspection.status === 'corrupt') {
            logPendingInspectionThrottled(
              `[brain] approval forward ledger ${inspection.key} is corrupt (${inspection.errorCategory}); scheduler will not spin`,
            );
            return false;
          }
          logPendingInspectionThrottled(
            `[brain] approval forward ledger ${inspection.key} state is unknown (${inspection.errorCategory}); keeping reconciler active for reprobing`,
          );
          return true;
        },
        reconcile: async () => {
          await maybeReconnectHosts();
          await brain.reconcileRemoteTasks();
        },
        intervalMs: reconcileIntervalMs,
        getIntervalMs: () =>
          remoteTaskCoordinator?.hasActiveExternalTasks()
            ? Math.min(asyncJobPollMs, reconcileIntervalMs)
            : reconcileIntervalMs,
        projectionBus,
        onError: (err: unknown) => {
          console.warn(
            `[brain] remote task reconcile failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      })
    : null;
  if (remoteReconciler) {
    remoteReconciler.syncRunningState();
    if (brainStore.listPendingSubmitIntents().length > 0) {
      void remoteReconciler.tickOnce();
    }
    brain.onDelta((events) => {
      if (
        events.some(
          (e) =>
            e.kind === 'session.projected' ||
            e.kind === 'ambient.updated' ||
            e.kind === 'approval.updated',
        )
      ) {
        remoteReconciler.syncRunningState();
      }
    });
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[brain] Received ${signal}, releasing worker lease...`);
    if (tickInterval) clearInterval(tickInterval);
    remoteReconciler?.dispose();
    if (callSweepTimer) clearTimeout(callSweepTimer);
    projectionSubscribers.dispose();
    sessionMonitor.dispose();
    await httpServer?.stop();
    await brain.flushMilestoneNarrations().catch(() => undefined);
    try {
      await brain.stop();
    } finally {
      providers.modelPool?.close();
      splitBrainStore.close();
    }
    await pusher.drain();
    await hostRegistry.closeAll().catch(() => undefined);
    await telemetry.shutdown().catch(() => undefined);
    process.exit(0);
  };

  const approvalAlertCoordinator = remoteTaskCoordinator;
  const approvalAlertHttpHandlers = approvalAlertCoordinator
    ? {
        listApprovalForwardAlerts: (filter?: { readonly state?: import('./remote-task-coordinator.js').AlertRecordState }) =>
          approvalAlertCoordinator.listApprovalForwardAlerts(filter),
        retryApprovalForwardAlert: (
          approvalId: string,
          options: {
            readonly auth: import('./remote-task-coordinator.js').TrustedManualRetryAuthContext;
            readonly reason?: string;
          },
        ) => approvalAlertCoordinator.retryApprovalForwardAlertAsync(approvalId, options),
      }
    : {};
  httpServer = new BrainHttpServer({
    brain,
    internalToken,
    ...(ownerToken !== undefined ? { ownerToken } : {}),
    host,
    port,
    selfEvo: selfEvoOrchestrator,
    downloadArtifact,
    mediaArtifactsRoot: path.join(dataRoot, 'artifacts', 'media'),
    getQuotaSnapshot: () => {
      if (providers.modelPool) {
        return providers.modelPool.getSnapshot();
      }
      return providers.modelGatewayControl?.getQuotaSnapshot() ?? null;
    },
    getModelSelection: () => {
      if (providers.pooledProvider) {
        return providers.pooledProvider.getModelSelectionState();
      }
      if (providers.modelGatewayControl) {
        return providers.modelGatewayControl.getModelSelection();
      }
      const staticModel = process.env.NEEKO_LLM_MODEL?.trim() || null;
      return {
        poolEnabled: false,
        selectedModel: null,
        activeModel: staticModel,
        fallbackActive: false,
        models: staticModel
          ? [
              {
                id: staticModel,
                provider: providers.providerId,
                status: 'healthy' as const,
                available: true,
                priority: 0,
              },
            ]
          : [],
      };
    },
    ...(providers.pooledProvider || providers.modelGatewayControl
      ? {
          setPreferredModel: (model: string | null) =>
            providers.pooledProvider
              ? providers.pooledProvider.setPreferredModel(model)
              : providers.modelGatewayControl!.setPreferredModel(model),
        }
      : {}),
    onReconnectHosts: (force) => maybeReconnectHosts(force),
    ...approvalAlertHttpHandlers,
    onShutdown: () => shutdown('HTTP_SHUTDOWN'),
  });
  const addr = await httpServer.start();
  console.log(
    `[brain] Listening on ${addr.url} (data=${dataRoot}, provider=${providers.providerId})`,
  );
  if (providers.modelPool) {
    const snap = providers.modelPool.getSnapshot();
    const textLanes = snap.profiles['text.reason']?.length ?? 0;
    console.log(
      `[brain] Model pool enabled (credentials=${snap.credentials.map((c) => c.id).join(',')}, textLanes=${textLanes})`,
    );
  }
  const routeSummary = (['mind', 'dreaming'] as const)
    .map((role) => {
      const route = providers.memoryModelRoutes[role];
      return `${role}=${route.mode}:${route.providerId}/${route.model ?? 'inherited'}`;
    })
    .join(' ');
  console.log(`[brain] Memory model routes: ${routeSummary}`);

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((err) => {
  console.error('[brain] Fatal startup error:', err);
  process.exit(1);
});
