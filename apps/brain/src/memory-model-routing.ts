import type { ReasoningModelProvider } from '@neeko/protocol';

export const MEMORY_MODEL_ROLES = ['mind', 'dreaming'] as const;
export type MemoryModelRole = (typeof MEMORY_MODEL_ROLES)[number];

export type MemoryModelJsonMode = 'auto' | 'json_object' | 'prompt_only';
export type MemoryModelMode = 'auto' | 'inherit' | 'stub' | 'openai-compatible';
export type MemoryModelDisableThinking = 'auto' | boolean;

export interface BaseReasoningEndpoint {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly jsonMode: MemoryModelJsonMode;
  readonly timeoutMs: number;
  readonly live: boolean;
}

export interface MemoryModelEndpoint {
  readonly role: MemoryModelRole;
  readonly providerId: 'openai-compatible';
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly jsonMode: MemoryModelJsonMode;
  readonly timeoutMs: number;
  readonly disableThinking: MemoryModelDisableThinking;
  readonly reason: string;
}

/** Secret-free route metadata suitable for logs, health, and telemetry. */
export interface MemoryModelRouteInfo {
  readonly role: MemoryModelRole;
  readonly mode: 'inherit' | 'stub' | 'override' | 'custom';
  readonly providerId: string;
  readonly model: string | null;
  readonly reason: string;
  readonly hasApiKey: boolean;
  readonly timeoutMs: number | null;
  readonly disableThinking?: MemoryModelDisableThinking;
}

export interface ResolvedMemoryModelRoute extends MemoryModelRouteInfo {
  /** Present only when an independent OpenAI-compatible endpoint was resolved. */
  readonly endpoint?: MemoryModelEndpoint;
}

const ROLE_ENV_PREFIXES: Readonly<Record<MemoryModelRole, string>> = {
  mind: 'NEEKO_MEMORY_MIND_',
  dreaming: 'NEEKO_MEMORY_DREAMING_',
};

const SHARED_ENV_PREFIX = 'NEEKO_MEMORY_';

export function isGlobalStubMode(env: Record<string, string | undefined>): boolean {
  const raw = (
    env.NEEKO_PROVIDER_MODE?.trim() ||
    env.NEEKO_LLM_PROVIDER?.trim() ||
    ''
  ).toLowerCase();
  return raw === 'stub';
}

function readEnv(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const value = env[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRoleEnv(
  env: Record<string, string | undefined>,
  role: MemoryModelRole,
  suffix: string,
): string | undefined {
  return readEnv(env, `${ROLE_ENV_PREFIXES[role]}${suffix}`);
}

function readSharedEnv(
  env: Record<string, string | undefined>,
  suffix: string,
): string | undefined {
  return readEnv(env, `${SHARED_ENV_PREFIX}${suffix}`);
}

function readRoleOrShared(
  env: Record<string, string | undefined>,
  role: MemoryModelRole,
  suffix: string,
): string | undefined {
  return readRoleEnv(env, role, suffix) ?? readSharedEnv(env, suffix);
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function urlOrigin(raw: string): string | null {
  try {
    const parsed = new URL(normalizeBaseUrl(raw));
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function isLoopbackBaseUrl(raw: string): boolean {
  try {
    const parsed = new URL(normalizeBaseUrl(raw));
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function resolveDisableThinking(
  raw: string | undefined,
): MemoryModelDisableThinking | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'auto') return 'auto';
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  return undefined;
}

export function resolveExplicitMemoryTimeoutMs(
  role: MemoryModelRole,
  env: Record<string, string | undefined>,
): number | undefined {
  return resolveTimeoutMs(readRoleOrShared(env, role, 'TIMEOUT_MS'));
}

export function normalizeMemoryModelMode(raw: string | undefined): MemoryModelMode {
  const lower = (raw ?? '').trim().toLowerCase();
  if (lower === 'inherit') return 'inherit';
  if (lower === 'stub') return 'stub';
  if (lower === 'openai-compatible' || lower === 'openai_compatible') {
    return 'openai-compatible';
  }
  return 'auto';
}

function readMode(
  env: Record<string, string | undefined>,
  role: MemoryModelRole,
): MemoryModelMode {
  // Canonical `_MODE` wins; `_PROVIDER` is accepted as a same-level alias.
  return normalizeMemoryModelMode(
    readRoleEnv(env, role, 'MODE') ??
      readRoleEnv(env, role, 'PROVIDER') ??
      readSharedEnv(env, 'MODE') ??
      readSharedEnv(env, 'PROVIDER'),
  );
}

function resolveJsonMode(
  raw: string | undefined,
): MemoryModelJsonMode | undefined {
  if (raw === 'auto' || raw === 'json_object' || raw === 'prompt_only') {
    return raw;
  }
  return undefined;
}

function resolveTimeoutMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 100 || parsed > 120_000) return undefined;
  return Math.floor(parsed);
}

/**
 * Resolves the model route for one memory sub-task (`mind` or `dreaming`).
 *
 * Precedence:
 *   1. Global `NEEKO_PROVIDER_MODE=stub` (hard offline switch) or role/shared `_MODE=stub`.
 *   2. Role/shared `_MODE=inherit` (or `_PROVIDER=inherit`).
 *   3. Role-specific fields (`NEEKO_MEMORY_MIND_*` / `NEEKO_MEMORY_DREAMING_*`)
 *      over shared memory fields (`NEEKO_MEMORY_*`) over the base Brain endpoint.
 *   4. Model-only override on a live base endpoint reuses base URL/key.
 *   5. Complete endpoint override creates an independent provider; an incomplete
 *      override falls back to the base provider with a diagnostic reason.
 *
 * Security: the base API key is never inherited when the effective base URL has
 * a different origin from the base endpoint. Role/shared memory keys are explicit
 * memory-scoped credentials and may be used with their configured endpoint.
 */
export function resolveMemoryModelRoute(
  role: MemoryModelRole,
  env: Record<string, string | undefined>,
  base: BaseReasoningEndpoint,
): ResolvedMemoryModelRoute {
  const mode = readMode(env, role);
  const inherited = (reason: string): ResolvedMemoryModelRoute => ({
    role,
    mode: 'inherit',
    providerId: base.providerId,
    model: base.live ? base.model : null,
    reason,
    hasApiKey: base.apiKey.length > 0,
    timeoutMs: base.live ? base.timeoutMs : null,
  });
  const stubbed = (reason: string): ResolvedMemoryModelRoute => ({
    role,
    mode: 'stub',
    providerId: 'stub-deterministic-reasoning',
    model: null,
    reason,
    hasApiKey: false,
    timeoutMs: null,
  });

  if (isGlobalStubMode(env)) {
    return stubbed('global_stub');
  }
  if (mode === 'stub') {
    return stubbed('explicit_stub');
  }
  if (mode === 'inherit') {
    return inherited('explicit_inherit');
  }

  const baseUrlOverride = readRoleOrShared(env, role, 'BASE_URL');
  const apiKeyOverride = readRoleOrShared(env, role, 'API_KEY');
  const modelOverride = readRoleOrShared(env, role, 'MODEL');
  const jsonModeOverride = resolveJsonMode(readRoleOrShared(env, role, 'JSON_MODE'));
  const timeoutOverride = resolveTimeoutMs(readRoleOrShared(env, role, 'TIMEOUT_MS'));
  const disableThinkingOverride = resolveDisableThinking(
    readRoleOrShared(env, role, 'DISABLE_THINKING'),
  );
  const validOverridePresent =
    baseUrlOverride !== undefined ||
    apiKeyOverride !== undefined ||
    modelOverride !== undefined ||
    jsonModeOverride !== undefined ||
    timeoutOverride !== undefined ||
    disableThinkingOverride !== undefined;

  if (mode === 'auto' && !validOverridePresent) {
    return inherited('no_override');
  }

  const effectiveBaseUrl = baseUrlOverride ?? base.baseUrl;
  const effectiveModel = modelOverride ?? base.model;
  const effectiveJsonMode = jsonModeOverride ?? base.jsonMode;
  const effectiveTimeoutMs = timeoutOverride ?? base.timeoutMs;
  const defaultDisableThinking: MemoryModelDisableThinking = role === 'mind' ? 'auto' : false;
  const effectiveDisableThinking = disableThinkingOverride ?? defaultDisableThinking;
  const loopbackEndpoint = effectiveBaseUrl.length > 0 && isLoopbackBaseUrl(effectiveBaseUrl);

  // Credential choice is origin-bound: base key only travels to the base origin.
  // Local loopback endpoints (Ollama / vLLM / llama.cpp) are allowed keyless when
  // no explicit role/shared API key is provided.
  const roleApiKey = readRoleEnv(env, role, 'API_KEY');
  const sharedApiKey = readSharedEnv(env, 'API_KEY');
  let effectiveApiKey = '';
  let apiKeySource: 'role' | 'shared' | 'base' | 'loopback_keyless' | 'none' = 'none';
  if (roleApiKey !== undefined) {
    effectiveApiKey = roleApiKey;
    apiKeySource = 'role';
  } else if (sharedApiKey !== undefined) {
    effectiveApiKey = sharedApiKey;
    apiKeySource = 'shared';
  } else if (base.apiKey.length > 0 && urlOrigin(effectiveBaseUrl) === urlOrigin(base.baseUrl)) {
    effectiveApiKey = base.apiKey;
    apiKeySource = 'base';
  } else if (loopbackEndpoint) {
    effectiveApiKey = '';
    apiKeySource = 'loopback_keyless';
  } else if (base.apiKey.length > 0) {
    return inherited('api_key_origin_mismatch');
  }
  if (apiKeyOverride !== undefined && apiKeySource === 'none') {
    // Defensive fallback; normally covered by role/shared API_KEY reads above.
    effectiveApiKey = apiKeyOverride;
    apiKeySource = 'role';
  }

  if (!effectiveBaseUrl || !effectiveModel || (!effectiveApiKey && !loopbackEndpoint)) {
    return inherited('incomplete_endpoint_fallback_inherit');
  }

  const sameAsBase =
    base.live &&
    apiKeySource === 'base' &&
    normalizeBaseUrl(effectiveBaseUrl) === normalizeBaseUrl(base.baseUrl) &&
    effectiveApiKey === base.apiKey &&
    effectiveModel === base.model &&
    effectiveJsonMode === base.jsonMode &&
    effectiveTimeoutMs === base.timeoutMs &&
    disableThinkingOverride === undefined;
  if (sameAsBase) {
    return inherited('same_as_base');
  }

  const reason =
    apiKeySource === 'loopback_keyless'
      ? 'loopback_keyless_override'
      : modelOverride !== undefined &&
          baseUrlOverride === undefined &&
          roleApiKey === undefined &&
          sharedApiKey === undefined
        ? 'model_override'
        : 'endpoint_override';
  const endpoint: MemoryModelEndpoint = {
    role,
    providerId: 'openai-compatible',
    baseUrl: normalizeBaseUrl(effectiveBaseUrl),
    apiKey: effectiveApiKey,
    model: effectiveModel,
    jsonMode: effectiveJsonMode,
    timeoutMs: effectiveTimeoutMs,
    disableThinking: effectiveDisableThinking,
    reason,
  };
  return {
    role,
    mode: 'override',
    providerId: endpoint.providerId,
    model: endpoint.model,
    reason,
    hasApiKey: endpoint.apiKey.length > 0,
    timeoutMs: endpoint.timeoutMs,
    disableThinking: endpoint.disableThinking,
    endpoint,
  };
}

export function resolveMemoryModelRoutes(
  env: Record<string, string | undefined>,
  base: BaseReasoningEndpoint,
): Readonly<Record<MemoryModelRole, ResolvedMemoryModelRoute>> {
  return {
    mind: resolveMemoryModelRoute('mind', env, base),
    dreaming: resolveMemoryModelRoute('dreaming', env, base),
  };
}

export type MemoryProviderFactory = (
  endpoint: MemoryModelEndpoint,
) => ReasoningModelProvider;

export function toPublicMemoryModelRoute(
  route: MemoryModelRouteInfo,
): MemoryModelRouteInfo {
  return {
    role: route.role,
    mode: route.mode,
    providerId: route.providerId,
    model: route.model,
    reason: route.reason,
    hasApiKey: route.hasApiKey,
    timeoutMs: route.timeoutMs,
    ...(route.disableThinking !== undefined ? { disableThinking: route.disableThinking } : {}),
  };
}
