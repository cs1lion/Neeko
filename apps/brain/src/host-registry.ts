import type { Tracer } from '@opentelemetry/api';
import {
  systemClock,
  type ActionDescriptor,
  type ActionPlugin,
  type Clock,
  type RemoteTask,
  type RemoteTaskDomain,
} from '@neeko/protocol';
import { z } from 'zod';
import {
  StreamableHttpMcpClient,
  createEnvBearerHeaderProvider,
  createFileBackedBearerHeaderProvider,
  type McpHeadersProvider,
  type McpRpcClient,
} from './tools/mcp-client.js';
import {
  McpActionPlugin,
  type McpControlPlaneTool,
  type McpControlToolResult,
} from './tools/mcp-plugin.js';

/**
 * Slice M-1 & M-3: Multi-Host Control Plane Registry.
 *
 * Manages heterogeneous execution hosts behind one deterministic registry:
 * - `mcp_task_host`: Neeko `apps/mcp-host` workers (e.g. InstaBox `worker-a` /
 *   `worker-b`, local PC) exposing the `tasks.*` async control plane.
 * - `native_mcp_computer`: Hosted MCP computer servers (e.g. Simular Box at
 *   `https://mcp.box.simular.ai/mcp`) exposing native tools only with NO
 *   `tasks.*` control plane and `trustRemoteReadOnlyHints: false`.
 *
 * Security & correctness invariants:
 * - INV-01 (Sticky host routing): existing tasks/artifacts ALWAYS route by
 *   `task.hostId` and fail closed if unknown.
 * - INV-02 (Single-writer `self_dev`): at most ONE enabled host may advertise
 *   `self_dev`, and it MUST use driver `mcp_task_host`.
 * - Secret hygiene: `authTokenEnv` / `oauthTokenFile` indirection keeps raw
 *   bearer keys out of `NEEKO_MCP_HOSTS_JSON` and logs.
 */

export const RemoteHostDriverSchema = z.enum(['mcp_task_host', 'native_mcp_computer']);
export type RemoteHostDriver = z.infer<typeof RemoteHostDriverSchema>;

export const RemoteHostCapabilitySchema = z.enum([
  'coding',
  'self_dev',
  'research',
  'browser',
  'browser_social',
  'gui_desktop',
  'media',
]);
export type RemoteHostCapability = z.infer<typeof RemoteHostCapabilitySchema>;

export const RemoteHostBoxTypeSchema = z.enum(['instabox', 'simular_box', 'local', 'custom']);
export type RemoteHostBoxType = z.infer<typeof RemoteHostBoxTypeSchema>;

const HOST_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export const RemoteHostConfigSchema = z
  .object({
    hostId: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(HOST_ID_REGEX, 'hostId must contain only [a-zA-Z0-9._-]'),
    endpointUrl: z.string().trim().url(),
    driver: RemoteHostDriverSchema.default('mcp_task_host'),
    boxType: RemoteHostBoxTypeSchema.optional(),
    capabilities: z.array(RemoteHostCapabilitySchema).min(1),
    /** Preferred: env var name holding the bearer token so secrets stay out of JSON. */
    authTokenEnv: z.string().trim().min(1).optional(),
    /** Optional inline bearer token (avoid in production; prefer authTokenEnv or oauthTokenFile). */
    authToken: z.string().trim().min(1).optional(),
    /** Optional 0600 file-backed refreshable token path (e.g. Simular Box OAuth). */
    oauthTokenFile: z.string().trim().min(1).optional(),
    /** Exact-host SSRF allowlist (Tailscale/LAN/localhost IPs or hostnames). */
    allowedHosts: z.array(z.string().trim().min(1)).default([]),
    /** Optional remote tool allowlist exposed to the Reasoning Brain. */
    allowedTools: z.array(z.string().trim().min(1)).optional(),
    /** Optional remote tool names exempted from DeferredApproval. */
    autoApproveTools: z.array(z.string().trim().min(1)).optional(),
    /** Lower value = higher selection priority (default 100). */
    priority: z.number().int().min(0).max(10_000).default(100),
    timeoutMs: z.number().int().min(1_000).max(300_000).default(15_000),
    maxOutputChars: z.number().int().min(256).max(200_000).default(8_000),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.driver === 'native_mcp_computer' && cfg.capabilities.includes('self_dev')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['capabilities'],
        message: 'native_mcp_computer host cannot advertise self_dev capability',
      });
    }
  });
export type RemoteHostConfig = z.infer<typeof RemoteHostConfigSchema>;

export const RemoteHostConfigListSchema = z
  .array(RemoteHostConfigSchema)
  .superRefine((hosts, ctx) => {
    const seen = new Set<string>();
    let selfDevCount = 0;
    for (let i = 0; i < hosts.length; i += 1) {
      const host = hosts[i]!;
      if (seen.has(host.hostId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'hostId'],
          message: `Duplicate hostId "${host.hostId}" in NEEKO_MCP_HOSTS_JSON`,
        });
      }
      seen.add(host.hostId);
      if (host.enabled && host.capabilities.includes('self_dev')) {
        selfDevCount += 1;
      }
    }
    if (selfDevCount > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `INV-02 single-writer violation: at most one enabled host may advertise "self_dev" (found ${selfDevCount})`,
      });
    }
  });

export interface RemoteHostControlHandle {
  invokeControlTool(
    toolName: McpControlPlaneTool,
    args: Record<string, unknown>,
    options?: { readonly timeoutMs?: number; readonly traceparent?: string },
  ): Promise<McpControlToolResult>;
  hasTool?(name: string): boolean;
  readonly isInitialized?: boolean;
  initialize?(): Promise<readonly ActionDescriptor[]>;
  close?(): Promise<void>;
}

export interface RemoteArtifactDownloader {
  downloadCompletedArtifact(
    task: RemoteTask | null,
    hostId: string,
    file: string,
  ): Promise<Buffer | null>;
}

export interface RegisteredRemoteHost {
  readonly hostId: string;
  readonly config: RemoteHostConfig;
  readonly driver: RemoteHostDriver;
  readonly boxType: RemoteHostBoxType;
  readonly capabilities: ReadonlySet<RemoteHostCapability>;
  readonly plugin: RemoteHostControlHandle;
  /** Present when this host also exposes model-facing ActionPlugin descriptors. */
  readonly actionPlugin?: ActionPlugin;
  readonly client?: RemoteArtifactDownloader & Partial<McpRpcClient>;
  /**
   * Optional pre-submit wake hook (e.g. InstaBox wake API). May return elapsed
   * wake milliseconds; otherwise elapsed wall time is measured automatically.
   */
  readonly ensureAwake?: () => Promise<number | void>;
}

export interface SelectTaskHostsParams {
  readonly domain: RemoteTaskDomain;
  readonly preferredHostId?: string;
  readonly requireSelfDev?: boolean;
  readonly nowMs?: number;
}

export interface HostRegistryOptions {
  readonly hosts?: readonly RegisteredRemoteHost[];
  readonly clock?: Clock;
  /** Default cooldown duration when `markCooldown` omits `durationMs` (default 60s). */
  readonly defaultCooldownMs?: number;
}

export interface HostInitSummary {
  readonly hostId: string;
  readonly connected: boolean;
  readonly toolCount: number;
  readonly error?: string;
}

export interface HostHealthState {
  readonly hostId: string;
  readonly connected: boolean;
  readonly toolCount: number;
  readonly lastAttemptAtMs: number;
  readonly lastConnectedAtMs?: number;
  readonly lastError?: string;
}

export interface CreateHostRegistryFromEnvOptions {
  readonly tracer?: Tracer;
  readonly clock?: Clock;
  readonly defaultCooldownMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly onLog?: (line: string) => void;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw?.trim() ?? '');
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function resolveRemoteHostBoxType(config: RemoteHostConfig): RemoteHostBoxType {
  if (config.boxType) return config.boxType;
  if (config.driver === 'native_mcp_computer') return 'simular_box';
  try {
    const hostname = new URL(config.endpointUrl).hostname.toLowerCase();
    if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') {
      return 'local';
    }
    if (hostname.endsWith('simular.ai')) {
      return 'simular_box';
    }
  } catch {
    // Fallback below.
  }
  return 'instabox';
}

/**
 * Parse remote host configs from `NEEKO_MCP_HOSTS_JSON`, falling back cleanly
 * to the legacy single-host `NEEKO_MCP_HOST_URL` env vars when unset.
 */
export function loadRemoteHostConfigsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): RemoteHostConfig[] {
  const rawJson = env.NEEKO_MCP_HOSTS_JSON?.trim() ?? '';
  if (rawJson.length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      throw new Error('Invalid NEEKO_MCP_HOSTS_JSON: must be a valid JSON array');
    }
    const validated = RemoteHostConfigListSchema.parse(parsedJson);
    return validated.filter((host) => host.enabled);
  }

  const legacyUrl = env.NEEKO_MCP_HOST_URL?.trim() ?? '';
  if (legacyUrl.length === 0) {
    return [];
  }

  const legacyHostId = env.NEEKO_MCP_HOST_ID?.trim() || 'neeko-pc';
  const legacyTokenPresent = (env.NEEKO_MCP_AUTH_TOKEN?.trim() ?? '').length > 0;
  const allowedHosts = parseCsvList(env.NEEKO_MCP_ALLOWED_HOSTS);
  const allowedTools = parseCsvList(env.NEEKO_MCP_ALLOWED_TOOLS);
  const autoApproveTools = parseCsvList(env.NEEKO_MCP_AUTO_APPROVE_TOOLS);

  return [
    RemoteHostConfigSchema.parse({
      hostId: legacyHostId,
      endpointUrl: legacyUrl,
      driver: 'mcp_task_host',
      capabilities: ['coding', 'self_dev', 'research', 'browser'],
      ...(legacyTokenPresent ? { authTokenEnv: 'NEEKO_MCP_AUTH_TOKEN' } : {}),
      allowedHosts,
      ...(allowedTools.length > 0 ? { allowedTools } : {}),
      ...(autoApproveTools.length > 0 ? { autoApproveTools } : {}),
      priority: 100,
      timeoutMs: parsePositiveInt(env.NEEKO_MCP_TIMEOUT_MS, 15_000),
      maxOutputChars: parsePositiveInt(env.NEEKO_MCP_MAX_OUTPUT_CHARS, 8_000),
      enabled: true,
    }),
  ];
}

function hostSupportsDomain(
  host: RegisteredRemoteHost,
  domain: RemoteTaskDomain,
  requireSelfDev: boolean,
): boolean {
  if (requireSelfDev) {
    return host.capabilities.has('self_dev');
  }
  switch (domain) {
    case 'coding':
      return host.capabilities.has('coding');
    case 'browser':
      return host.capabilities.has('browser') || host.capabilities.has('browser_social');
    case 'general':
      return host.capabilities.has('research');
    case 'media':
      return host.capabilities.has('media');
  }
}

function isEligibleTaskHost(
  host: RegisteredRemoteHost,
  health?: HostHealthState,
): boolean {
  if (host.driver !== 'mcp_task_host') {
    return false;
  }
  // If startup or reconnect explicitly recorded this host as offline, do not
  // keep routing tasks to it (fixes the `isInitialized === false` blind spot).
  if (health?.connected === false) {
    return false;
  }
  // If the host connected and returned its live tool table WITHOUT `tasks.submit`
  // (e.g. a legacy NEEKO_MCP_HOST_URL pointing at a native-only MCP server),
  // refuse to route `tasks.*` control plane calls to it.
  if (host.plugin.isInitialized === true && host.plugin.hasTool && !host.plugin.hasTool('tasks.submit')) {
    return false;
  }
  return true;
}

export class HostRegistry {
  private readonly hosts = new Map<string, RegisteredRemoteHost>();
  private readonly cooldowns = new Map<string, { readonly untilMs: number; readonly reason?: string }>();
  private readonly health = new Map<string, HostHealthState>();
  private readonly clock: Clock;
  private readonly defaultCooldownMs: number;

  constructor(options: HostRegistryOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.defaultCooldownMs = Math.max(1_000, Math.floor(options.defaultCooldownMs ?? 60_000));
    if (options.hosts) {
      for (const host of options.hosts) {
        this.register(host);
      }
    }
  }

  public get size(): number {
    return this.hosts.size;
  }

  public register(host: RegisteredRemoteHost): void {
    if (this.hosts.has(host.hostId)) {
      throw new Error(`Duplicate remote hostId "${host.hostId}"`);
    }
    if (host.capabilities.has('self_dev')) {
      if (host.driver !== 'mcp_task_host') {
        throw new Error(
          `INV-02 violation: host "${host.hostId}" with driver "${host.driver}" cannot advertise self_dev`,
        );
      }
      for (const existing of this.hosts.values()) {
        if (existing.capabilities.has('self_dev')) {
          throw new Error(
            `INV-02 single-writer violation: cannot register second self_dev host "${host.hostId}" (already owned by "${existing.hostId}")`,
          );
        }
      }
    }
    this.hosts.set(host.hostId, host);
  }

  public getHost(hostId: string): RegisteredRemoteHost | null {
    return this.hosts.get(hostId) ?? null;
  }

  public listHosts(): readonly RegisteredRemoteHost[] {
    return [...this.hosts.values()].sort(
      (a, b) => a.config.priority - b.config.priority || a.hostId.localeCompare(b.hostId),
    );
  }

  public listActionPlugins(): readonly ActionPlugin[] {
    const out: ActionPlugin[] = [];
    for (const host of this.listHosts()) {
      if (host.actionPlugin) {
        out.push(host.actionPlugin);
      }
    }
    return out;
  }

  public listTaskHosts(): readonly RegisteredRemoteHost[] {
    return this.listHosts().filter((host) =>
      isEligibleTaskHost(host, this.health.get(host.hostId)),
    );
  }

  public getHealthSnapshot(): readonly HostHealthState[] {
    return [...this.health.values()].sort((a, b) => a.hostId.localeCompare(b.hostId));
  }

  public hasAnyTaskHost(): boolean {
    return this.listTaskHosts().length > 0;
  }

  /**
   * A configured `mcp_task_host` exists regardless of current online state:
   * offline / uninitialized hosts still count, so the Brain can wire up the
   * `remote_task.*` façade and reconnect on demand. Only a host that already
   * connected and advertised a tool table WITHOUT `tasks.submit` is excluded.
   */
  public hasConfiguredTaskHost(): boolean {
    return this.listHosts().some((host) => {
      if (host.driver !== 'mcp_task_host') {
        return false;
      }
      if (host.plugin.isInitialized === true && host.plugin.hasTool && !host.plugin.hasTool('tasks.submit')) {
        return false;
      }
      return true;
    });
  }

  /** True when at least one registered host has a recorded offline health state. */
  public hasDisconnectedHosts(): boolean {
    return this.listHosts().some((host) => this.health.get(host.hostId)?.connected === false);
  }

  /**
   * Strict single-writer lookup for Self-Dev (`INV-02`).
   * Throws if >1 host ever advertises `self_dev` (defense in depth).
   *
   * With `includeDisconnected: true` the startup-assembled offline self_dev
   * host is still returned (the connected-but-missing-`tasks.submit` case is
   * still fail-closed); default behavior matches online eligibility exactly.
   */
  public getSelfDevHost(options?: { readonly includeDisconnected?: boolean }): RegisteredRemoteHost | null {
    const matches: RegisteredRemoteHost[] = [];
    for (const host of this.hosts.values()) {
      if (host.capabilities.has('self_dev')) {
        matches.push(host);
      }
    }
    if (matches.length > 1) {
      throw new Error(
        `INV-02 single-writer violation: multiple self_dev hosts registered (${matches.map((h) => h.hostId).join(', ')})`,
      );
    }
    const chosen = matches[0] ?? null;
    if (!chosen) {
      return null;
    }
    if (chosen.plugin.isInitialized === true && chosen.plugin.hasTool && !chosen.plugin.hasTool('tasks.submit')) {
      return null;
    }
    const state = this.health.get(chosen.hostId);
    if (state?.connected === false && options?.includeDisconnected !== true) {
      return null;
    }
    return chosen;
  }

  public markCooldown(
    hostId: string,
    durationMs?: number,
    reason?: string,
    nowMs?: number,
  ): number {
    const now = nowMs ?? this.clock.nowMs();
    const effectiveDuration =
      durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
        ? Math.floor(durationMs)
        : this.defaultCooldownMs;
    const untilMs = now + effectiveDuration;
    this.cooldowns.set(hostId, { untilMs, ...(reason ? { reason } : {}) });
    return untilMs;
  }

  public clearCooldown(hostId: string): void {
    this.cooldowns.delete(hostId);
  }

  public getCooldownUntilMs(hostId: string, nowMs?: number): number | null {
    const entry = this.cooldowns.get(hostId);
    if (!entry) return null;
    const now = nowMs ?? this.clock.nowMs();
    if (now >= entry.untilMs) {
      this.cooldowns.delete(hostId);
      return null;
    }
    return entry.untilMs;
  }

  public isInCooldown(hostId: string, nowMs?: number): boolean {
    return this.getCooldownUntilMs(hostId, nowMs) !== null;
  }

  /**
   * Select healthy, eligible `mcp_task_host` candidates for a new task submission.
   *
   * - Never returns `native_mcp_computer` hosts (Simular Box has no `tasks.*`).
   * - When `preferredHostId` is set, returns AT MOST that single host (never
   *   substituting another host if unknown, ineligible, or in cooldown).
   * - When `requireSelfDev` is true, returns AT MOST the single `self_dev` host.
   * - Otherwise returns all healthy eligible hosts ordered by `(priority ASC, hostId ASC)`.
   */
  public selectTaskHosts(params: SelectTaskHostsParams): RegisteredRemoteHost[] {
    const now = params.nowMs ?? this.clock.nowMs();
    const requireSelfDev = params.requireSelfDev === true;

    if (params.preferredHostId !== undefined) {
      const pinned = this.hosts.get(params.preferredHostId);
      if (!pinned) return [];
      if (!isEligibleTaskHost(pinned, this.health.get(pinned.hostId))) return [];
      if (!hostSupportsDomain(pinned, params.domain, requireSelfDev)) return [];
      if (this.isInCooldown(pinned.hostId, now)) return [];
      return [pinned];
    }

    if (requireSelfDev) {
      const selfDev = this.getSelfDevHost();
      if (!selfDev || this.isInCooldown(selfDev.hostId, now)) {
        return [];
      }
      return [selfDev];
    }

    return this.listTaskHosts().filter(
      (host) =>
        hostSupportsDomain(host, params.domain, false) &&
        !this.isInCooldown(host.hostId, now),
    );
  }

  /**
   * Sticky artifact download (`INV-01`): routes strictly by `task.hostId`.
   * Returns `null` if the task is missing or its host is unknown/lacks a client;
   * NEVER falls back to another host.
   */
  public async downloadArtifact(task: RemoteTask | null, file: string): Promise<Buffer | null> {
    if (!task) return null;
    const host = this.hosts.get(task.hostId);
    if (!host || !host.client) {
      return null;
    }
    return host.client.downloadCompletedArtifact(task, host.hostId, file);
  }

  /**
   * Connect and discover tools across all registered hosts without blocking
   * Brain startup when one worker is offline or sleeping.
   */
  public async initializeAll(
    onLog?: (line: string) => void,
  ): Promise<readonly HostInitSummary[]> {
    const hosts = this.listHosts();
    const settled = await Promise.allSettled(
      hosts.map(async (host): Promise<HostInitSummary> => {
        if (!host.plugin.initialize) {
          return { hostId: host.hostId, connected: true, toolCount: 0 };
        }
        const discovered = await host.plugin.initialize();
        onLog?.(
          `MCP host "${host.hostId}" (${host.driver}/${host.boxType}) connected (${discovered.length} tools)`,
        );
        return { hostId: host.hostId, connected: true, toolCount: discovered.length };
      }),
    );

    const summaries: HostInitSummary[] = [];
    const nowMs = this.clock.nowMs();
    for (let i = 0; i < settled.length; i += 1) {
      const result = settled[i]!;
      const host = hosts[i]!;
      if (result.status === 'fulfilled') {
        this.health.set(host.hostId, {
          hostId: host.hostId,
          connected: true,
          toolCount: result.value.toolCount,
          lastAttemptAtMs: nowMs,
          lastConnectedAtMs: nowMs,
        });
        summaries.push(result.value);
      } else {
        const message =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        this.health.set(host.hostId, {
          hostId: host.hostId,
          connected: false,
          toolCount: 0,
          lastAttemptAtMs: nowMs,
          lastError: message,
        });
        onLog?.(
          `MCP host "${host.hostId}" (${host.driver}/${host.boxType}) unavailable at startup (continuing): ${message}`,
        );
        summaries.push({
          hostId: host.hostId,
          connected: false,
          toolCount: 0,
          error: message,
        });
      }
    }
    return summaries;
  }

  /**
   * Throttled reconnect probe for hosts that failed startup initialization.
   * Performs zero network calls when all hosts are connected or within `minRetryIntervalMs`.
   */
  public async reconnectDisconnectedHosts(options: {
    readonly minRetryIntervalMs?: number;
    readonly onLog?: (line: string) => void;
  } = {}): Promise<readonly HostInitSummary[]> {
    const minRetryIntervalMs = Math.max(0, Math.floor(options.minRetryIntervalMs ?? 60_000));
    const nowMs = this.clock.nowMs();
    const candidates = this.listHosts().filter((host) => {
      if (!host.plugin.initialize) return false;
      const state = this.health.get(host.hostId);
      if (!state || state.connected) return false;
      return nowMs - state.lastAttemptAtMs >= minRetryIntervalMs;
    });
    if (candidates.length === 0) {
      return [];
    }

    const settled = await Promise.allSettled(
      candidates.map(async (host) => {
        const discovered = await host.plugin.initialize!();
        return { hostId: host.hostId, connected: true, toolCount: discovered.length };
      }),
    );

    const summaries: HostInitSummary[] = [];
    for (let i = 0; i < settled.length; i += 1) {
      const result = settled[i]!;
      const host = candidates[i]!;
      const prev = this.health.get(host.hostId);
      if (result.status === 'fulfilled') {
        this.health.set(host.hostId, {
          hostId: host.hostId,
          connected: true,
          toolCount: result.value.toolCount,
          lastAttemptAtMs: nowMs,
          lastConnectedAtMs: nowMs,
        });
        this.clearCooldown(host.hostId);
        options.onLog?.(
          `MCP host "${host.hostId}" (${host.driver}/${host.boxType}) reconnected (${result.value.toolCount} tools)`,
        );
        summaries.push(result.value);
      } else {
        const message =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        this.health.set(host.hostId, {
          hostId: host.hostId,
          connected: false,
          toolCount: 0,
          lastAttemptAtMs: nowMs,
          ...(prev?.lastConnectedAtMs !== undefined
            ? { lastConnectedAtMs: prev.lastConnectedAtMs }
            : {}),
          lastError: message,
        });
        options.onLog?.(
          `MCP host "${host.hostId}" reconnect attempt failed: ${message}`,
        );
        summaries.push({
          hostId: host.hostId,
          connected: false,
          toolCount: 0,
          error: message,
        });
      }
    }
    return summaries;
  }

  public async closeAll(): Promise<void> {
    const hosts = this.listHosts();
    const settled = await Promise.allSettled(
      hosts.map(async (host) => {
        if (host.plugin.close) {
          await host.plugin.close();
        } else if (host.client?.close) {
          await host.client.close();
        }
      }),
    );
    // Swallow per-host shutdown errors while still inspecting all settled results.
    for (const item of settled) {
      if (item.status === 'rejected') {
        // Best-effort close during shutdown.
      }
    }
  }
}

function buildAuthHeaderProvider(
  config: RemoteHostConfig,
  env: Readonly<Record<string, string | undefined>>,
): McpHeadersProvider | undefined {
  if (config.oauthTokenFile) {
    return createFileBackedBearerHeaderProvider({
      filePath: config.oauthTokenFile,
    });
  }
  if (config.authTokenEnv) {
    return createEnvBearerHeaderProvider(env, config.authTokenEnv);
  }
  if (config.authToken) {
    const token = config.authToken;
    return () => ({ Authorization: `Bearer ${token}` });
  }
  return undefined;
}

/**
 * Build a live `HostRegistry` from `NEEKO_MCP_HOSTS_JSON` or legacy
 * `NEEKO_MCP_HOST_URL` env configuration.
 */
export function createHostRegistryFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: CreateHostRegistryFromEnvOptions = {},
): HostRegistry {
  const configs = loadRemoteHostConfigsFromEnv(env);
  const registry = new HostRegistry({
    clock: options.clock,
    defaultCooldownMs: options.defaultCooldownMs,
  });

  for (const config of configs) {
    const boxType = resolveRemoteHostBoxType(config);
    const getHeaders = buildAuthHeaderProvider(config, env);
    const client = new StreamableHttpMcpClient({
      endpointUrl: config.endpointUrl,
      ...(getHeaders ? { getHeaders } : {}),
      ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
      requestTimeoutMs: config.timeoutMs,
      guardOptions: {
        allowedHosts: config.allowedHosts.length > 0 ? new Set(config.allowedHosts) : undefined,
      },
    });
    const plugin = new McpActionPlugin({
      hostId: config.hostId,
      client,
      driver: config.driver,
      boxType,
      allowedTools: config.allowedTools ? new Set(config.allowedTools) : undefined,
      autoApproveTools: config.autoApproveTools ? new Set(config.autoApproveTools) : undefined,
      // Slice M-3 & fail-closed default: never trust remote readOnlyHint metadata.
      trustRemoteReadOnlyHints: false,
      maxOutputChars: config.maxOutputChars,
      clock: options.clock,
      tracer: options.tracer,
    });
    registry.register({
      hostId: config.hostId,
      config,
      driver: config.driver,
      boxType,
      capabilities: new Set(config.capabilities),
      plugin,
      actionPlugin: plugin,
      client,
    });
  }

  return registry;
}
