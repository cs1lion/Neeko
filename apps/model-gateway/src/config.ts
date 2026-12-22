import fs from 'node:fs';
import path from 'node:path';
import {
  buildModelPoolConfigFromEnv,
  type CredentialProvider,
  type ModelCapability,
  type ModelPoolConfig,
  type ModelTransport,
  type PoolCredentialConfig,
  type PoolProfileEntry,
} from '@neeko/model-pool';

export const DEFAULT_MODEL_GATEWAY_HOST = '127.0.0.1';
export const DEFAULT_MODEL_GATEWAY_PORT = 4102;
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;
export const DEFAULT_CHAT_TOTAL_DEADLINE_MS = 45_000;
export const DEFAULT_CHAT_MAX_ATTEMPTS = 6;
export const DEFAULT_RPM_WAIT_BUDGET_MS = 1_500;
export const DEFAULT_DECISION_DEADLINE_MS = 220;
export const DEFAULT_DECISION_MAX_ATTEMPTS = 2;
export const DEFAULT_PROXY_ALLOWED_PROFILES: readonly string[] = ['coding'];

export const DEV_DEFAULT_INTERNAL_TOKEN = 'neeko-local-dev-internal-token';

export interface ModelGatewayConfig {
  readonly host: string;
  readonly extraHosts: readonly string[];
  readonly port: number;
  readonly internalToken: string;
  readonly proxyToken: string;
  readonly proxyAllowedProfiles: ReadonlySet<string>;
  readonly dbPath: string;
  readonly maxBodyBytes: number;
  readonly chatTimeoutMs: number;
  readonly chatTotalDeadlineMs: number;
  readonly chatMaxAttempts: number;
  readonly rpmWaitBudgetMs: number;
  readonly decisionDeadlineMs: number;
  readonly decisionMaxAttempts: number;
  readonly poolConfig: ModelPoolConfig;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface LoadModelGatewayConfigOptions {
  /** Default directory for `model-pool.sqlite` when `NEEKO_MODEL_POOL_DB_PATH` is unset. */
  readonly defaultDataDir?: string;
  /**
   * When true (CLI/main entrypoint), falls back to a dev-only internal token
   * outside `NODE_ENV=production`. Library callers default to fail-closed (`false`).
   */
  readonly allowDevDefaultInternalToken?: boolean;
}

const VALID_CAPABILITIES = new Set<ModelCapability>([
  'text.reason',
  'audio.transcribe',
  'tts',
  'embedding',
  'live.voice',
  'live.translate',
  'live.transcribe',
  'decision',
  'aqa',
  'vision',
  'robotics',
]);

const VALID_TRANSPORTS = new Set<ModelTransport>([
  'google-openai-compat',
  'google-decisions',
  'google-tts',
  'google-embedding',
  'google-live',
  'google-aqa',
  'openai-compat',
]);

const VALID_PROVIDERS = new Set<CredentialProvider>(['google', 'openai-compatible']);

const PROFILE_ALIAS_TO_LOGICAL: Readonly<Record<string, string>> = {
  coding: 'coding',
  'neeko/coding': 'coding',
  'neeko-coding': 'coding',
  'text.reason': 'text.reason',
  'neeko/text.reason': 'text.reason',
  'neeko/default': 'text.reason',
  default: 'text.reason',
  auto: 'text.reason',
  mind: 'mind',
  'neeko/mind': 'mind',
  dreaming: 'dreaming',
  'neeko/dreaming': 'dreaming',
  vision: 'vision',
  'neeko/vision': 'vision',
  decision: 'decision',
  'neeko/decision': 'decision',
  'audio.transcribe': 'audio.transcribe',
  'neeko/audio.transcribe': 'audio.transcribe',
  robotics: 'robotics',
  'neeko/robotics': 'robotics',
};

const LOGICAL_PROFILE_TO_CAPABILITY: Readonly<Record<string, ModelCapability>> = {
  coding: 'text.reason',
  mind: 'text.reason',
  dreaming: 'text.reason',
  'text.reason': 'text.reason',
  vision: 'vision',
  decision: 'decision',
  'audio.transcribe': 'audio.transcribe',
  robotics: 'robotics',
};

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Splits a comma-separated host list, trims entries, drops empties, and
 * de-duplicates while preserving first-seen order.
 */
export function parseHostList(raw: string | undefined): readonly string[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function parseProxyAllowedProfiles(raw: string | undefined): ReadonlySet<string> {
  if (!raw || !raw.trim()) {
    return new Set(DEFAULT_PROXY_ALLOWED_PROFILES);
  }
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry !== 'decision');
  return new Set(parsed);
}

/**
 * Resolves the logical profile name (used for proxy allowlist authorization)
 * and the underlying `ModelPool` capability from the `x-neeko-profile` header
 * or a profile alias in the JSON `model` field.
 */
export function resolveChatProfile(
  profileHeader: string | undefined,
  requestedModel: string | undefined,
): {
  readonly logicalProfile: string;
  readonly poolCapability: ModelCapability | null;
  readonly isModelAlias: boolean;
} {
  const headerTrimmed = profileHeader?.trim().toLowerCase() ?? '';
  if (headerTrimmed.length > 0) {
    const logical = PROFILE_ALIAS_TO_LOGICAL[headerTrimmed] ?? headerTrimmed;
    const modelTrimmed = requestedModel?.trim().toLowerCase() ?? '';
    return {
      logicalProfile: logical,
      poolCapability: LOGICAL_PROFILE_TO_CAPABILITY[logical] ?? null,
      isModelAlias: modelTrimmed.length === 0 || Object.hasOwn(PROFILE_ALIAS_TO_LOGICAL, modelTrimmed),
    };
  }

  const modelTrimmed = requestedModel?.trim().toLowerCase() ?? '';
  if (modelTrimmed.length > 0 && Object.hasOwn(PROFILE_ALIAS_TO_LOGICAL, modelTrimmed)) {
    const logical = PROFILE_ALIAS_TO_LOGICAL[modelTrimmed]!;
    return {
      logicalProfile: logical,
      poolCapability: LOGICAL_PROFILE_TO_CAPABILITY[logical] ?? null,
      isModelAlias: true,
    };
  }

  return {
    logicalProfile: 'text.reason',
    poolCapability: 'text.reason',
    isModelAlias: modelTrimmed.length === 0,
  };
}

/**
 * Validates and loads an optional secret-free JSON `ModelPoolConfig` file
 * (references env var names only, never literal API key values).
 */
export function loadModelPoolConfigFile(filePath: string): ModelPoolConfig {
  const rawText = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Model pool config JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  const rawCreds = obj.credentials;
  const rawProfiles = obj.profiles;
  if (!rawCreds || typeof rawCreds !== 'object' || Array.isArray(rawCreds)) {
    throw new Error('Model pool config JSON missing "credentials" object');
  }
  if (!rawProfiles || typeof rawProfiles !== 'object' || Array.isArray(rawProfiles)) {
    throw new Error('Model pool config JSON missing "profiles" object');
  }

  const credentials: Record<string, PoolCredentialConfig> = {};
  for (const [id, entry] of Object.entries(rawCreds as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid credential entry "${id}"`);
    }
    const rec = entry as Record<string, unknown>;
    const provider = rec.provider;
    const apiKeyEnv = rec.apiKeyEnv;
    const baseUrl = rec.baseUrl;
    if (typeof provider !== 'string' || !VALID_PROVIDERS.has(provider as CredentialProvider)) {
      throw new Error(`Invalid provider for credential "${id}"`);
    }
    if (typeof apiKeyEnv !== 'string' || !/^[A-Z][A-Z0-9_]{0,127}$/.test(apiKeyEnv.trim())) {
      throw new Error(`Credential "${id}" apiKeyEnv must be an uppercase env var name`);
    }
    if (baseUrl !== undefined && (typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl.trim()))) {
      throw new Error(`Credential "${id}" baseUrl must be an http(s) URL`);
    }
    credentials[id] = {
      id,
      provider: provider as CredentialProvider,
      apiKeyEnv: apiKeyEnv.trim(),
      ...(typeof baseUrl === 'string' ? { baseUrl: baseUrl.trim() } : {}),
    };
  }

  const profiles: Partial<Record<ModelCapability, PoolProfileEntry[]>> = {};
  for (const [capKey, list] of Object.entries(rawProfiles as Record<string, unknown>)) {
    if (!VALID_CAPABILITIES.has(capKey as ModelCapability)) {
      throw new Error(`Unknown model-pool capability "${capKey}"`);
    }
    if (!Array.isArray(list)) {
      throw new Error(`Profile "${capKey}" must be an array`);
    }
    const validated: PoolProfileEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`Invalid profile entry in "${capKey}"`);
      }
      const rec = item as Record<string, unknown>;
      if (typeof rec.model !== 'string' || !rec.model.trim()) {
        throw new Error(`Profile entry in "${capKey}" missing model`);
      }
      if (
        typeof rec.transport !== 'string' ||
        !VALID_TRANSPORTS.has(rec.transport as ModelTransport)
      ) {
        throw new Error(`Profile entry "${rec.model}" in "${capKey}" has invalid transport`);
      }
      if (
        !Array.isArray(rec.credentials) ||
        rec.credentials.some((c) => typeof c !== 'string' || !c.trim())
      ) {
        throw new Error(`Profile entry "${rec.model}" in "${capKey}" has invalid credentials`);
      }
      const entryBaseUrl =
        typeof rec.baseUrl === 'string' && /^https?:\/\//i.test(rec.baseUrl.trim())
          ? rec.baseUrl.trim()
          : undefined;
      validated.push({
        model: rec.model.trim(),
        transport: rec.transport as ModelTransport,
        credentials: (rec.credentials as string[]).map((c) => c.trim()),
        ...(entryBaseUrl ? { baseUrl: entryBaseUrl } : {}),
        ...(typeof rec.supportsTools === 'boolean' ? { supportsTools: rec.supportsTools } : {}),
        ...(typeof rec.supportsJson === 'boolean' ? { supportsJson: rec.supportsJson } : {}),
        ...(typeof rec.supportsVision === 'boolean' ? { supportsVision: rec.supportsVision } : {}),
        ...(typeof rec.crossModelCompatible === 'boolean'
          ? { crossModelCompatible: rec.crossModelCompatible }
          : {}),
      });
    }
    profiles[capKey as ModelCapability] = validated;
  }

  return { credentials, profiles };
}

export function loadModelGatewayConfig(
  env: Readonly<Record<string, string | undefined>>,
  options: LoadModelGatewayConfigOptions = {},
): ModelGatewayConfig {
  const hostTokens = parseHostList(
    env.NEEKO_MODEL_GATEWAY_HOST?.trim() || env.NEEKO_MODEL_PROXY_BIND?.trim(),
  );
  const host = hostTokens[0] ?? DEFAULT_MODEL_GATEWAY_HOST;
  const sourceExtras = hostTokens.slice(1);
  const extraEnvTokens = parseHostList(env.NEEKO_MODEL_GATEWAY_EXTRA_HOSTS);
  const extraSeen = new Set<string>([host]);
  const extraHosts: string[] = [];
  for (const candidate of [...sourceExtras, ...extraEnvTokens]) {
    if (extraSeen.has(candidate)) continue;
    extraSeen.add(candidate);
    extraHosts.push(candidate);
  }
  const port = parseNonNegativeInt(
    env.NEEKO_MODEL_GATEWAY_PORT ?? env.NEEKO_MODEL_PROXY_PORT,
    DEFAULT_MODEL_GATEWAY_PORT,
    65_535,
  );

  const nodeEnv = (env.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  let internalToken = env.NEEKO_INTERNAL_TOKEN?.trim() ?? '';
  if (!internalToken && options.allowDevDefaultInternalToken) {
    if (nodeEnv === 'production') {
      throw new Error('NEEKO_INTERNAL_TOKEN must be set in production');
    }
    internalToken = DEV_DEFAULT_INTERNAL_TOKEN;
  }

  const proxyToken = env.NEEKO_MODEL_PROXY_TOKEN?.trim() ?? '';
  if (internalToken && proxyToken && internalToken === proxyToken) {
    throw new Error(
      'NEEKO_MODEL_PROXY_TOKEN must be distinct from NEEKO_INTERNAL_TOKEN',
    );
  }

  const proxyAllowedProfiles = parseProxyAllowedProfiles(env.NEEKO_MODEL_PROXY_ALLOWED_PROFILES);

  const dataDir =
    env.NEEKO_DATA_DIR?.trim() || options.defaultDataDir || path.resolve(process.cwd(), 'data');
  const dbPath =
    env.NEEKO_MODEL_POOL_DB_PATH?.trim() || path.join(dataDir, 'model-pool.sqlite');

  const configPath = env.NEEKO_MODEL_POOL_CONFIG_PATH?.trim() || '';
  const poolConfig = configPath
    ? loadModelPoolConfigFile(configPath)
    : buildModelPoolConfigFromEnv(env);

  return {
    host,
    extraHosts,
    port,
    internalToken,
    proxyToken,
    proxyAllowedProfiles,
    dbPath,
    maxBodyBytes: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_MAX_BODY_BYTES,
      DEFAULT_MAX_BODY_BYTES,
      1024,
      32 * 1024 * 1024,
    ),
    chatTimeoutMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_TIMEOUT_MS,
      DEFAULT_CHAT_TIMEOUT_MS,
      100,
      300_000,
    ),
    chatTotalDeadlineMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_TOTAL_DEADLINE_MS,
      DEFAULT_CHAT_TOTAL_DEADLINE_MS,
      1_000,
      300_000,
    ),
    chatMaxAttempts: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_CHAT_MAX_ATTEMPTS,
      DEFAULT_CHAT_MAX_ATTEMPTS,
      1,
      20,
    ),
    rpmWaitBudgetMs: parseNonNegativeInt(
      env.NEEKO_MODEL_GATEWAY_RPM_WAIT_BUDGET_MS,
      DEFAULT_RPM_WAIT_BUDGET_MS,
      10_000,
    ),
    decisionDeadlineMs: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_DECISION_DEADLINE_MS,
      DEFAULT_DECISION_DEADLINE_MS,
      20,
      5_000,
    ),
    decisionMaxAttempts: parsePositiveInt(
      env.NEEKO_MODEL_GATEWAY_DECISION_MAX_ATTEMPTS,
      DEFAULT_DECISION_MAX_ATTEMPTS,
      1,
      4,
    ),
    poolConfig,
    env,
  };
}
