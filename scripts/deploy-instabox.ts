import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Load the repository-root `.env` for the deploy CLI. Existing environment wins;
 * values are never logged. This file is intentionally read for deployment too,
 * because `pnpm deploy:cloud` is normally run from the developer checkout.
 */
export function loadDeployEnvFile(repoRoot: string): number {
  const envPath = path.join(repoRoot, '.env');
  if (!existsSync(envPath)) return 0;

  let applied = 0;
  try {
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!ENV_KEY_PATTERN.test(key) || process.env[key] !== undefined) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
      applied += 1;
    }
  } catch {
    return 0;
  }
  return applied;
}

const ROOT_ALLOWED_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
]);

const BRAIN_ALLOWED_DIR_PREFIXES = [
  'packages/protocol/',
  'packages/memory/',
  'packages/model-pool/',
  'packages/telemetry/',
  'apps/brain/',
  'soul/',
] as const;

const ALL_IN_ONE_ALLOWED_DIR_PREFIXES = [
  'packages/protocol/',
  'packages/memory/',
  'packages/model-pool/',
  'packages/telemetry/',
  'apps/brain/',
  'apps/gateway/',
  'apps/model-gateway/',
  'apps/client/dist/',
  'soul/',
] as const;

export function shouldIncludeInBrainBundle(rawRelPath: string): boolean {
  const normalized = rawRelPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized) return false;
  if (isForbiddenBundlePath(normalized)) return false;
  if (ROOT_ALLOWED_FILES.has(normalized)) return true;
  if (normalized.includes('/dist/')) return false;
  return BRAIN_ALLOWED_DIR_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * All-in-one bundle includes Gateway and the prebuilt Client `dist` directory,
 * while still refusing secrets, tests, SQLite, unneeded client package manifests,
 * and tooling output.
 */
export function shouldIncludeInAllInOneBundle(rawRelPath: string): boolean {
  const normalized = rawRelPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized) return false;
  if (isForbiddenBundlePath(normalized)) return false;
  if (ROOT_ALLOWED_FILES.has(normalized)) {
    return true;
  }
  return ALL_IN_ONE_ALLOWED_DIR_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function collectMemoryRuntimeEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(env).sort()) {
    if (!key.startsWith('NEEKO_MEMORY_') || !ENV_KEY_PATTERN.test(key)) continue;
    const raw = env[key];
    if (typeof raw === 'string' && raw.trim() !== '') {
      out[key] = raw.trim();
    }
  }
  return out;
}

function optionalNumber(raw: string | undefined): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

function optionalBoolean(raw: string | undefined): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function isForbiddenBundlePath(normalized: string): boolean {
  const base = path.posix.basename(normalized);
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.sqlite') ||
    base.endsWith('.sqlite-wal') ||
    base.endsWith('.sqlite-shm') ||
    base.endsWith('.db') ||
    base.endsWith('.test.ts')
  ) {
    return true;
  }
  return (
    normalized.includes('/node_modules/') ||
    normalized.startsWith('node_modules/') ||
    normalized.includes('/.git/') ||
    normalized.startsWith('.git/') ||
    normalized.includes('/.ryugi/') ||
    normalized.startsWith('.ryugi/') ||
    normalized.includes('/__tests__/')
  );
}

export interface BrainRuntimeEnvConfig {
  readonly brainPort?: number;
  readonly brainHost?: string;
  readonly dataDir?: string;
  readonly cloudSleepMode?: boolean;
  readonly llmBaseUrl?: string;
  readonly llmModel?: string;
  readonly llmPersonaBaseUrl?: string;
  readonly llmPersonaModel?: string;
  readonly llmDailyTokenBudget?: number;
  readonly providerMode?: string;
  readonly llmJsonMode?: string;
  readonly llmTimeoutMs?: number;
  readonly maxToolTurns?: number;
  readonly dreamingTimeoutMs?: number;
  readonly watchUrls?: string;
  readonly cityName?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly soulPath?: string;
  readonly githubAllowedRepos?: string;
  readonly gatewayBaseUrl?: string;
  readonly timezone?: string;
  readonly mcpHostUrl?: string;
  readonly mcpHostId?: string;
  readonly mcpAuthToken?: string;
  readonly mcpAllowedHosts?: string;
  readonly mcpCallbackUrl?: string;
  readonly mcpCallbackSecret?: string;
  readonly mcpTimeoutMs?: number;
  readonly mcpMaxOutputChars?: number;
  readonly dailyUsdBudgetMicros?: number;
  readonly agnesBaseUrlIntl?: string;
  readonly agnesBaseUrlCn?: string;
  readonly videoDailySeconds?: number;
  readonly videoRequireApproval?: boolean;
  readonly userImDeadlineMs?: number;
  readonly memoryEnv?: Record<string, string>;
}

export function renderRuntimeEnvFile(config: BrainRuntimeEnvConfig): string {
  // Strictly emit non-secret runtime parameters only; secret values live exclusively in InstaBox Org Secrets
  const entries: Array<[string, string | undefined]> = [
    ['NODE_ENV', 'production'],
    ['NEEKO_BRAIN_HOST', config.brainHost ?? '127.0.0.1'],
    ['NEEKO_BRAIN_PORT', String(config.brainPort ?? 4101)],
    ['NEEKO_DATA_DIR', config.dataDir ?? '/data/neeko'],
    ['NEEKO_CLOUD_SLEEP_MODE', String(config.cloudSleepMode ?? true)],
    ['NEEKO_LLM_BASE_URL', config.llmBaseUrl],
    ['NEEKO_LLM_MODEL', config.llmModel],
    ['NEEKO_PERSONA_BASE_URL', config.llmPersonaBaseUrl],
    ['NEEKO_PERSONA_MODEL', config.llmPersonaModel],
    [
      'NEEKO_DAILY_TOKEN_BUDGET',
      config.llmDailyTokenBudget !== undefined
        ? String(config.llmDailyTokenBudget)
        : undefined,
    ],
    ['NEEKO_PROVIDER_MODE', config.providerMode],
    ['NEEKO_LLM_JSON_MODE', config.llmJsonMode],
    [
      'NEEKO_LLM_TIMEOUT_MS',
      config.llmTimeoutMs !== undefined ? String(config.llmTimeoutMs) : undefined,
    ],
    [
      'NEEKO_MAX_TOOL_TURNS',
      config.maxToolTurns !== undefined ? String(config.maxToolTurns) : undefined,
    ],
    [
      'NEEKO_DREAMING_TIMEOUT_MS',
      config.dreamingTimeoutMs !== undefined
        ? String(config.dreamingTimeoutMs)
        : undefined,
    ],
    ['NEEKO_WATCH_URLS', config.watchUrls],
    ['NEEKO_CITY_NAME', config.cityName],
    [
      'NEEKO_LAT',
      config.latitude !== undefined ? String(config.latitude) : undefined,
    ],
    [
      'NEEKO_LON',
      config.longitude !== undefined ? String(config.longitude) : undefined,
    ],
    ['NEEKO_SOUL_PATH', config.soulPath],
    ['NEEKO_GITHUB_ALLOWED_REPOS', config.githubAllowedRepos],
    ['NEEKO_GATEWAY_URL', config.gatewayBaseUrl],
    ['NEEKO_TIMEZONE', config.timezone ?? 'Asia/Shanghai'],
    // Remote MCP host (public or self-hosted). The AUTH token is an operator-
    // supplied header credential; runtime.env stays 0600 root-only.
    ['NEEKO_MCP_HOST_URL', config.mcpHostUrl],
    ['NEEKO_MCP_HOST_ID', config.mcpHostId],
    ['NEEKO_MCP_AUTH_TOKEN', config.mcpAuthToken],
    ['NEEKO_MCP_ALLOWED_HOSTS', config.mcpAllowedHosts],
    ['NEEKO_MCP_CALLBACK_URL', config.mcpCallbackUrl],
    ['NEEKO_MCP_CALLBACK_SECRET', config.mcpCallbackSecret],
    [
      'NEEKO_MCP_TIMEOUT_MS',
      config.mcpTimeoutMs !== undefined ? String(config.mcpTimeoutMs) : undefined,
    ],
    [
      'NEEKO_MCP_MAX_OUTPUT_CHARS',
      config.mcpMaxOutputChars !== undefined ? String(config.mcpMaxOutputChars) : undefined,
    ],
    [
      'NEEKO_DAILY_USD_BUDGET_MICROS',
      config.dailyUsdBudgetMicros !== undefined
        ? String(config.dailyUsdBudgetMicros)
        : undefined,
    ],
    ['NEEKO_AGNES_BASE_URL_INTL', config.agnesBaseUrlIntl],
    ['NEEKO_AGNES_BASE_URL_CN', config.agnesBaseUrlCn],
    [
      'NEEKO_VIDEO_DAILY_SECONDS',
      config.videoDailySeconds !== undefined ? String(config.videoDailySeconds) : undefined,
    ],
    [
      'NEEKO_VIDEO_REQUIRE_APPROVAL',
      config.videoRequireApproval !== undefined ? String(config.videoRequireApproval) : undefined,
    ],
    [
      'NEEKO_USER_IM_DEADLINE_MS',
      config.userImDeadlineMs !== undefined ? String(config.userImDeadlineMs) : undefined,
    ],
    ...allowedMemoryEnvEntries(config.memoryEnv),
  ];

  const lines = [
    '# Non-secret Neeko Brain runtime configuration (/data/neeko/runtime.env, chmod 600)',
    '# LLM/GitHub 443 keys stay in InstaBox Org Secrets; NEEKO_MCP_AUTH_TOKEN is the',
    '# operator-supplied header token for a public MCP host (no proxy available).',
  ];

  for (const [key, val] of entries) {
    if (val !== undefined && val !== '') {
      lines.push(`${key}=${escapeRuntimeEnvValue(String(val))}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export interface AllInOneRuntimeEnvConfig {
  readonly brainPort?: number;
  readonly gatewayPort?: number;
  readonly dataDir?: string;
  readonly appDir?: string;
  readonly publicOrigin?: string;
  readonly timezone?: string;
  readonly internalToken?: string;
  readonly ownerToken?: string;
  readonly feishuAppId?: string;
  readonly feishuAppSecret?: string;
  readonly feishuAllowedOpenId?: string;
  readonly feishuVerificationToken?: string;
  readonly feishuEncryptKey?: string;
  readonly feishuDomain?: string;
  readonly llmBaseUrl?: string;
  readonly llmModel?: string;
  readonly llmPersonaBaseUrl?: string;
  readonly llmPersonaModel?: string;
  readonly llmDailyTokenBudget?: number;
  readonly providerMode?: string;
  readonly llmJsonMode?: string;
  readonly llmTimeoutMs?: number;
  readonly maxToolTurns?: number;
  readonly dreamingTimeoutMs?: number;
  readonly watchUrls?: string;
  readonly cityName?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly soulPath?: string;
  readonly githubAllowedRepos?: string;
  readonly enableDebugRoutes?: boolean;
  readonly trustProxy?: string;
  readonly mcpHostUrl?: string;
  readonly mcpHostId?: string;
  readonly mcpAuthToken?: string;
  readonly mcpAllowedHosts?: string;
  readonly mcpCallbackUrl?: string;
  readonly mcpCallbackSecret?: string;
  readonly mcpTimeoutMs?: number;
  readonly mcpMaxOutputChars?: number;
  readonly dailyUsdBudgetMicros?: number;
  readonly agnesBaseUrlIntl?: string;
  readonly agnesBaseUrlCn?: string;
  readonly videoDailySeconds?: number;
  readonly videoRequireApproval?: boolean;
  readonly userImDeadlineMs?: number;
  readonly modelGatewayUrl?: string;
  readonly modelGatewayHost?: string;
  readonly modelGatewayExtraHosts?: string;
  readonly modelGatewayPort?: number;
  readonly modelProxyToken?: string;
  readonly memoryEnv?: Record<string, string>;
}

export function listRuntimeEnvKeys(content: string): string[] {
  return content
    .split('\n')
    .filter((line) => !line.startsWith('#') && line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')));
}

/**
 * A brain-only deploy still owns the shared `/data/neeko/runtime.env` that the
 * gateway unit sources. Keep keys the brain render does not emit (Feishu
 * credentials, owner/internal tokens, gateway ports) so a later gateway
 * restart does not lose its configuration.
 */
export function mergePreservedRuntimeEnv(
  rendered: string,
  existing: string,
): { content: string; preservedKeys: string[] } {
  const renderedKeys = new Set(listRuntimeEnvKeys(rendered));
  const preservedKeys: string[] = [];
  const preservedLines: string[] = [];
  for (const raw of existing.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const key = line.slice(0, line.indexOf('='));
    if (!key || renderedKeys.has(key)) continue;
    preservedLines.push(line);
    preservedKeys.push(key);
  }
  if (preservedLines.length === 0) return { content: rendered, preservedKeys };
  const suffix = [
    '# Preserved from the previous runtime.env (owned by other services on this box).',
    ...preservedLines,
    '',
  ].join('\n');
  return { content: `${rendered.replace(/\n*$/, '\n')}${suffix}`, preservedKeys };
}

function allowedMemoryEnvEntries(
  memoryEnv: Record<string, string> | undefined,
): Array<[string, string]> {
  return Object.entries(memoryEnv ?? {})
    .filter(([key, value]) => key.startsWith('NEEKO_MEMORY_') && ENV_KEY_PATTERN.test(key) && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
}

function escapeRuntimeEnvValue(value: string): string {
  const sanitized = value.replace(/[\r\n]/g, ' ');
  if (/^[A-Za-z0-9_./:@%+=,-]*$/.test(sanitized)) return sanitized;
  // runtime.env is consumed via `source`, so quote shell metacharacters.
  return `'${sanitized.replace(/'/g, `'\\''`)}'`;
}

/**
 * All-in-one runtime env intentionally contains only non-443 credentials
 * (owner/internal/Feishu). LLM and GitHub 443-proxy secrets stay in Org Secrets.
 * The file is written with mode 0600 outside the repository workspace.
 */
export function renderAllInOneRuntimeEnvFile(config: AllInOneRuntimeEnvConfig): string {
  const appDir = (config.appDir ?? '/opt/neeko').replace(/\/+$/, '');
  const modelGatewayPort = config.modelGatewayPort ?? 4102;
  const modelGatewayHost = config.modelGatewayHost ?? '127.0.0.1';
  const entries: Array<[string, string | undefined]> = [
    ['NODE_ENV', 'production'],
    ['NEEKO_SINGLE_BOX_MODE', 'true'],
    ['NEEKO_BRAIN_HOST', '127.0.0.1'],
    ['NEEKO_BRAIN_PORT', String(config.brainPort ?? 4101)],
    ['NEEKO_GATEWAY_HOST', '0.0.0.0'],
    ['NEEKO_GATEWAY_PORT', String(config.gatewayPort ?? 4100)],
    ['NEEKO_BRAIN_URL', `http://127.0.0.1:${config.brainPort ?? 4101}`],
    ['NEEKO_GATEWAY_URL', `http://127.0.0.1:${config.gatewayPort ?? 4100}`],
    ['NEEKO_MODEL_GATEWAY_HOST', modelGatewayHost],
    ['NEEKO_MODEL_GATEWAY_PORT', String(modelGatewayPort)],
    [
      'NEEKO_MODEL_GATEWAY_URL',
      config.modelGatewayUrl ?? `http://127.0.0.1:${modelGatewayPort}`,
    ],
    ['NEEKO_MODEL_GATEWAY_EXTRA_HOSTS', config.modelGatewayExtraHosts],
    ['NEEKO_MODEL_PROXY_TOKEN', config.modelProxyToken],
    ['NEEKO_CLIENT_DIST_DIR', `${appDir}/apps/client/dist`],
    ['NEEKO_DATA_DIR', config.dataDir ?? '/data/neeko'],
    ['NEEKO_CLOUD_SLEEP_MODE', 'true'],
    ['NEEKO_WAKE_MODE', 'local'],
    ['NEEKO_PATROL_ENABLED', 'false'],
    ['NEEKO_TIMEZONE', config.timezone ?? 'Asia/Shanghai'],
    ['NEEKO_PUBLIC_ORIGIN', config.publicOrigin],
    ['NEEKO_INTERNAL_TOKEN', config.internalToken],
    ['NEEKO_OWNER_TOKEN', config.ownerToken],
    ['FEISHU_CONNECTION_MODE', 'webhook'],
    ['FEISHU_DOMAIN', config.feishuDomain],
    ['FEISHU_APP_ID', config.feishuAppId],
    ['FEISHU_APP_SECRET', config.feishuAppSecret],
    ['FEISHU_ALLOWED_OPEN_ID', config.feishuAllowedOpenId],
    ['FEISHU_VERIFICATION_TOKEN', config.feishuVerificationToken],
    ['FEISHU_ENCRYPT_KEY', config.feishuEncryptKey],
    ['NEEKO_LLM_BASE_URL', config.llmBaseUrl],
    ['NEEKO_LLM_MODEL', config.llmModel],
    ['NEEKO_PERSONA_BASE_URL', config.llmPersonaBaseUrl],
    ['NEEKO_PERSONA_MODEL', config.llmPersonaModel],
    [
      'NEEKO_DAILY_TOKEN_BUDGET',
      config.llmDailyTokenBudget !== undefined
        ? String(config.llmDailyTokenBudget)
        : undefined,
    ],
    ['NEEKO_PROVIDER_MODE', config.providerMode],
    ['NEEKO_LLM_JSON_MODE', config.llmJsonMode],
    [
      'NEEKO_LLM_TIMEOUT_MS',
      config.llmTimeoutMs !== undefined ? String(config.llmTimeoutMs) : undefined,
    ],
    [
      'NEEKO_MAX_TOOL_TURNS',
      config.maxToolTurns !== undefined ? String(config.maxToolTurns) : undefined,
    ],
    [
      'NEEKO_DREAMING_TIMEOUT_MS',
      config.dreamingTimeoutMs !== undefined
        ? String(config.dreamingTimeoutMs)
        : undefined,
    ],
    ['NEEKO_WATCH_URLS', config.watchUrls],
    ['NEEKO_CITY_NAME', config.cityName],
    [
      'NEEKO_LAT',
      config.latitude !== undefined ? String(config.latitude) : undefined,
    ],
    [
      'NEEKO_LON',
      config.longitude !== undefined ? String(config.longitude) : undefined,
    ],
    ['NEEKO_SOUL_PATH', config.soulPath],
    ['NEEKO_GITHUB_ALLOWED_REPOS', config.githubAllowedRepos],
    [
      'NEEKO_ENABLE_DEBUG_ROUTES',
      config.enableDebugRoutes === true ? 'true' : undefined,
    ],
    ['NEEKO_TRUST_PROXY', config.trustProxy],
    // Remote MCP host (public or self-hosted). The AUTH token is an operator-
    // supplied header credential; runtime.env stays 0600 root-only.
    ['NEEKO_MCP_HOST_URL', config.mcpHostUrl],
    ['NEEKO_MCP_HOST_ID', config.mcpHostId],
    ['NEEKO_MCP_AUTH_TOKEN', config.mcpAuthToken],
    ['NEEKO_MCP_ALLOWED_HOSTS', config.mcpAllowedHosts],
    ['NEEKO_MCP_CALLBACK_URL', config.mcpCallbackUrl],
    ['NEEKO_MCP_CALLBACK_SECRET', config.mcpCallbackSecret],
    [
      'NEEKO_MCP_TIMEOUT_MS',
      config.mcpTimeoutMs !== undefined ? String(config.mcpTimeoutMs) : undefined,
    ],
    [
      'NEEKO_MCP_MAX_OUTPUT_CHARS',
      config.mcpMaxOutputChars !== undefined ? String(config.mcpMaxOutputChars) : undefined,
    ],
    [
      'NEEKO_DAILY_USD_BUDGET_MICROS',
      config.dailyUsdBudgetMicros !== undefined
        ? String(config.dailyUsdBudgetMicros)
        : undefined,
    ],
    ['NEEKO_AGNES_BASE_URL_INTL', config.agnesBaseUrlIntl],
    ['NEEKO_AGNES_BASE_URL_CN', config.agnesBaseUrlCn],
    [
      'NEEKO_VIDEO_DAILY_SECONDS',
      config.videoDailySeconds !== undefined ? String(config.videoDailySeconds) : undefined,
    ],
    [
      'NEEKO_VIDEO_REQUIRE_APPROVAL',
      config.videoRequireApproval !== undefined ? String(config.videoRequireApproval) : undefined,
    ],
    [
      'NEEKO_USER_IM_DEADLINE_MS',
      config.userImDeadlineMs !== undefined ? String(config.userImDeadlineMs) : undefined,
    ],
    ...allowedMemoryEnvEntries(config.memoryEnv),
  ];

  const lines = [
    '# Neeko all-in-one runtime configuration (/data/neeko/runtime.env, chmod 600)',
    '# LLM/GitHub 443 proxy secrets MUST stay in InstaBox Org Secrets; the remote-MCP',
    '# header token is operator-supplied because that host is not proxied.',
    '# Voice pipeline configuration lives in /data/neeko/runtime.voice.env and is NEVER rewritten here.',
    '# Generated by deploy-instabox --mode allinone. Do not commit or copy this file into the repo.',
  ];
  for (const [key, val] of entries) {
    if (val !== undefined && val !== '') {
      lines.push(`${key}=${escapeRuntimeEnvValue(String(val))}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Voice pipeline keys are kept in a SEPARATE file (`/data/neeko/runtime.voice.env`)
 * so `deploy:cloud` can freely rewrite `runtime.env` without ever dropping ASR/TTS/
 * vision credentials. Deployment only *seeds* this file when it does not exist yet.
 */
export const VOICE_RUNTIME_ENV_KEYS = [
  'NEEKO_VOICE_ENABLED',
  'NEEKO_ASR_PROVIDER',
  'NEEKO_ASR_MODEL',
  'NEEKO_ASR_WS_URL',
  'NEEKO_ASR_API_KEY',
  'NEEKO_TTS_PROVIDER',
  'NEEKO_TTS_TRANSPORT',
  'NEEKO_TTS_MODEL',
  'NEEKO_FISH_MODEL',
  'NEEKO_FISH_SPEED',
  'NEEKO_TTS_VOICE_ID',
  'NEEKO_TTS_WS_URL',
  'NEEKO_TTS_HTTP_URL',
  'NEEKO_TTS_API_KEY',
  'NEEKO_VOICE_LLM_BASE_URL',
  'NEEKO_VOICE_LLM_MODEL',
  'NEEKO_VOICE_LLM_API_KEY',
  'NEEKO_VOICE_LLM_DISABLE_THINKING',
  'NEEKO_VOICE_LLM_ROUTE',
  'NEEKO_VOICE_VISION_BASE_URL',
  'NEEKO_VOICE_VISION_MODEL',
  'NEEKO_VOICE_VISION_API_KEY',
  'NEEKO_VOICE_VISION_DISABLE_THINKING',
  'NEEKO_VOICE_MONTHLY_BUDGET_CNY',
  'NEEKO_VOICE_USAGE_PATH',
  'NEEKO_VOICE_MAX_REPLY_CHARS',
  'NEEKO_VOICE_IDLE_TIMEOUT_MS',
  'NEEKO_FAST_DECISION_PROVIDER',
  'NEEKO_FAST_DECISION_URL',
  'NEEKO_FAST_DECISION_API_KEY',
  'NEEKO_FAST_DECISION_MODEL',
  'NEEKO_FAST_DECISION_TIMEOUT_MS',
  'NEEKO_FAST_DECISION_MODE',
  'NEEKO_FAST_DECISION_JSON_MODE',
  'NEEKO_FAST_DECISION_REQUIRE_ADDRESSED',
  'NEEKO_JEV_ENDPOINT_URL',
  'NEEKO_VOICE_INSTANT_COMMANDS',
  'NEEKO_VOICE_PARTIAL_PREWARM',
  'NEEKO_VOICE_EARLY_TOOL_DISPATCH',
  'NEEKO_VOICE_ADAPTIVE_ENDPOINT',
  'NEEKO_MINIMAX_SEGMENT_PROSODY',
] as const;

export type VoiceRuntimeEnvKey = (typeof VOICE_RUNTIME_ENV_KEYS)[number];

export type VoiceRuntimeEnvConfig = Partial<Record<VoiceRuntimeEnvKey, string>>;

export function renderVoiceRuntimeEnvFile(config: VoiceRuntimeEnvConfig): string {
  const lines = [
    '# Neeko voice pipeline runtime configuration (/data/neeko/runtime.voice.env, chmod 600)',
    '# Owned by the operator: deploy:cloud NEVER overwrites, truncates or deletes this file.',
    '# Loaded by neeko-gateway AFTER /data/neeko/runtime.env (voice keys win on conflict).',
    '# Keep out of the repository; contains ASR/TTS/vision API keys.',
  ];
  for (const key of VOICE_RUNTIME_ENV_KEYS) {
    const val = config[key];
    if (val !== undefined && String(val).trim() !== '') {
      lines.push(`${key}=${escapeRuntimeEnvValue(String(val).trim())}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function collectVoiceRuntimeEnv(
  env: Record<string, string | undefined> = process.env,
): VoiceRuntimeEnvConfig {
  const collected: VoiceRuntimeEnvConfig = {};
  for (const key of VOICE_RUNTIME_ENV_KEYS) {
    const raw = env[key];
    if (typeof raw === 'string' && raw.trim() !== '') {
      collected[key] = raw.trim();
    }
  }
  return collected;
}

/**
 * Installs the voice env file only when it is missing. Used verbatim as a remote shell
 * snippet so the guard can be asserted in unit tests.
 */
export function renderVoiceEnvInstallCommand(
  voiceEnvPath = '/data/neeko/runtime.voice.env',
  stagedPath = '/tmp/neeko-runtime.voice.env',
): string {
  return (
    `if [ -f ${voiceEnvPath} ]; then echo 'runtime.voice.env preserved'; ` +
    `else sudo install -m 600 -o root -g root ${stagedPath} ${voiceEnvPath} && echo 'runtime.voice.env seeded'; fi; ` +
    `rm -f ${stagedPath}`
  );
}

export interface AllInOneEnvValidation {
  readonly ok: boolean;
  readonly missing: string[];
}

export function validateAllInOneEnv(
  config: AllInOneRuntimeEnvConfig,
): AllInOneEnvValidation {
  const missing: string[] = [];
  if (!config.internalToken) missing.push('NEEKO_INTERNAL_TOKEN');
  if (!config.ownerToken || config.ownerToken.trim().length < 24) {
    missing.push('NEEKO_OWNER_TOKEN(>=24 chars)');
  }
  if (!config.publicOrigin?.startsWith('https://')) {
    missing.push('NEEKO_PUBLIC_ORIGIN(https)');
  }
  if (!config.feishuAppId) missing.push('FEISHU_APP_ID');
  if (!config.feishuAppSecret) missing.push('FEISHU_APP_SECRET');
  if (!config.feishuAllowedOpenId) missing.push('FEISHU_ALLOWED_OPEN_ID');
  if (!config.feishuVerificationToken) missing.push('FEISHU_VERIFICATION_TOKEN');
  return { ok: missing.length === 0, missing };
}

export interface BrainSystemdUnitOptions {
  readonly appDir?: string;
  readonly runtimeEnvPath?: string;
  readonly serviceUser?: string;
  readonly afterServices?: readonly string[];
}

export function renderBrainSystemdUnit(options: BrainSystemdUnitOptions = {}): string {
  const appDir = (options.appDir ?? '/opt/neeko-brain').replace(/\/+$/, '');
  const runtimeEnvPath = options.runtimeEnvPath ?? '/data/neeko/runtime.env';
  const serviceUser = options.serviceUser ?? 'root';
  const afterTargets = ['network-online.target', ...(options.afterServices ?? [])];

  return [
    `# Setup note: ensure runtime env has strict permissions before starting:`,
    `#   chmod 600 ${runtimeEnvPath}`,
    `[Unit]`,
    `Description=Neeko Always-On Brain Service`,
    `After=${afterTargets.join(' ')}`,
    `Wants=${afterTargets.join(' ')}`,
    `StartLimitIntervalSec=0`,
    ``,
    `[Service]`,
    `Type=simple`,
    `User=${serviceUser}`,
    `WorkingDirectory=${appDir}`,
    `ExecStart=/bin/bash -lc 'set -a && source ${runtimeEnvPath} && set +a && exec node ${appDir}/node_modules/tsx/dist/cli.mjs ${appDir}/apps/brain/src/main.ts'`,
    `Restart=always`,
    `RestartSec=5`,
    `TimeoutStopSec=30`,
    `KillSignal=SIGTERM`,
    `StandardOutput=journal`,
    `StandardError=journal`,
    ``,
    `[Install]`,
    `WantedBy=multi-user.target`,
    ``,
  ].join('\n');
}

export interface GatewaySystemdUnitOptions {
  readonly appDir?: string;
  readonly runtimeEnvPath?: string;
  readonly runtimeVoiceEnvPath?: string;
  readonly serviceUser?: string;
}

export function renderGatewaySystemdUnit(
  options: GatewaySystemdUnitOptions = {},
): string {
  const appDir = (options.appDir ?? '/opt/neeko').replace(/\/+$/, '');
  const runtimeEnvPath = options.runtimeEnvPath ?? '/data/neeko/runtime.env';
  const runtimeVoiceEnvPath =
    options.runtimeVoiceEnvPath ?? '/data/neeko/runtime.voice.env';
  const serviceUser = options.serviceUser ?? 'root';

  return [
    `# Setup note: ensure runtime envs have strict permissions before starting:`,
    `#   chmod 600 ${runtimeEnvPath} ${runtimeVoiceEnvPath}`,
    `[Unit]`,
    `Description=Neeko Gateway Public Edge Service`,
    `After=network-online.target`,
    `Wants=network-online.target`,
    `StartLimitIntervalSec=0`,
    ``,
    `[Service]`,
    `Type=simple`,
    `User=${serviceUser}`,
    `WorkingDirectory=${appDir}`,
    `EnvironmentFile=-${runtimeVoiceEnvPath}`,
    `Environment=NEEKO_BRAIN_URL=http://127.0.0.1:4101`,
    `Environment=NEEKO_GATEWAY_URL=http://127.0.0.1:4100`,
    `Environment=NEEKO_GATEWAY_HOST=0.0.0.0`,
    `Environment=NEEKO_GATEWAY_PORT=4100`,
    `Environment=FEISHU_CONNECTION_MODE=webhook`,
    `Environment=NEEKO_SINGLE_BOX_MODE=true`,
    `Environment=NEEKO_CLIENT_DIST_DIR=${appDir}/apps/client/dist`,
    `ExecStart=/bin/bash -lc 'set -a; . ${runtimeEnvPath}; if [ -f ${runtimeVoiceEnvPath} ]; then . ${runtimeVoiceEnvPath}; fi; set +a; exec node ${appDir}/node_modules/tsx/dist/cli.mjs ${appDir}/apps/gateway/src/main.ts'`,
    `Restart=always`,
    `RestartSec=5`,
    `TimeoutStopSec=30`,
    `KillSignal=SIGTERM`,
    `StandardOutput=journal`,
    `StandardError=journal`,
    ``,
    `[Install]`,
    `WantedBy=multi-user.target`,
    ``,
  ].join('\n');
}

export interface ModelGatewaySystemdUnitOptions {
  readonly appDir?: string;
  readonly runtimeEnvPath?: string;
  readonly serviceUser?: string;
}

export function renderModelGatewaySystemdUnit(
  options: ModelGatewaySystemdUnitOptions = {},
): string {
  const appDir = (options.appDir ?? '/opt/neeko').replace(/\/+$/, '');
  const runtimeEnvPath = options.runtimeEnvPath ?? '/data/neeko/runtime.env';
  const serviceUser = options.serviceUser ?? 'root';

  return [
    `[Unit]`,
    `Description=Neeko Central Model Quota Gateway Service`,
    `After=network-online.target tailscaled.service`,
    `Wants=network-online.target`,
    `StartLimitIntervalSec=0`,
    ``,
    `[Service]`,
    `Type=simple`,
    `User=${serviceUser}`,
    `WorkingDirectory=${appDir}`,
    `ExecStart=/bin/bash -lc 'set -a && source ${runtimeEnvPath} && set +a && exec node ${appDir}/node_modules/tsx/dist/cli.mjs ${appDir}/apps/model-gateway/src/main.ts'`,
    `Restart=always`,
    `RestartSec=5`,
    `TimeoutStopSec=30`,
    `KillSignal=SIGTERM`,
    `StandardOutput=journal`,
    `StandardError=journal`,
    ``,
    `[Install]`,
    `WantedBy=multi-user.target`,
    ``,
  ].join('\n');
}

export function renderAllInOneSystemdUnits(options: {
  readonly appDir?: string;
  readonly runtimeEnvPath?: string;
  readonly runtimeVoiceEnvPath?: string;
  readonly serviceUser?: string;
} = {}): {
  readonly gateway: string;
  readonly brain: string;
  readonly modelGateway: string;
} {
  const appDir = options.appDir ?? '/opt/neeko';
  const runtimeEnvPath = options.runtimeEnvPath ?? '/data/neeko/runtime.env';
  const runtimeVoiceEnvPath =
    options.runtimeVoiceEnvPath ?? '/data/neeko/runtime.voice.env';
  const serviceUser = options.serviceUser ?? 'root';
  const brain = renderBrainSystemdUnit({
    appDir,
    runtimeEnvPath,
    serviceUser,
    afterServices: ['neeko-model-gateway.service'],
  });
  const gatewayLines = renderGatewaySystemdUnit({
    appDir,
    runtimeEnvPath,
    runtimeVoiceEnvPath,
    serviceUser,
  }).split('\n');
  const gateway = gatewayLines
    .map((line) =>
      line === 'After=network-online.target'
        ? 'After=network-online.target neeko-brain.service'
        : line === 'Wants=network-online.target'
          ? 'Wants=network-online.target neeko-brain.service'
          : line,
    )
    .join('\n');
  const modelGateway = renderModelGatewaySystemdUnit({
    appDir,
    runtimeEnvPath,
    serviceUser,
  });
  return { gateway, brain, modelGateway };
}

export function verifyBrainHealthEnvReady(payload: unknown): {
  readonly ok: boolean;
  readonly missing: string[];
} {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, missing: ['invalidHealthSchema'] };
  }
  const h = payload as Record<string, unknown>;
  const envReady =
    typeof h.envReady === 'object' && h.envReady !== null && !Array.isArray(h.envReady)
      ? (h.envReady as Record<string, unknown>)
      : null;

  if (
    h.service !== 'neeko-brain' ||
    typeof h.ok !== 'boolean' ||
    typeof h.dataDirWritable !== 'boolean' ||
    !envReady ||
    typeof envReady.llmKeyPresent !== 'boolean' ||
    typeof envReady.githubTokenPresent !== 'boolean' ||
    typeof envReady.soulLoaded !== 'boolean'
  ) {
    return { ok: false, missing: ['invalidHealthSchema'] };
  }

  const missing: string[] = [];
  if (!h.ok) missing.push('ok');
  if (!h.dataDirWritable) missing.push('dataDirWritable');
  if (!envReady.llmKeyPresent) missing.push('envReady.llmKeyPresent');
  if (!envReady.githubTokenPresent) missing.push('envReady.githubTokenPresent');
  if (!envReady.soulLoaded) missing.push('envReady.soulLoaded');
  return {
    ok: missing.length === 0,
    missing,
  };
}

async function collectBundleFiles(
  repoRoot: string,
  mode: 'brain' | 'allinone',
): Promise<string[]> {
  const includeFile =
    mode === 'allinone' ? shouldIncludeInAllInOneBundle : shouldIncludeInBrainBundle;
  const files: string[] = [];
  async function walk(relDir: string): Promise<void> {
    const absDir = path.join(repoRoot, relDir);
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const clean = `${rel.replace(/\\/g, '/')}/`;
        if (
          clean === 'node_modules/' ||
          clean.includes('/node_modules/') ||
          clean === '.git/' ||
          clean.includes('/.git/') ||
          clean === '.ryugi/' ||
          clean.includes('/.ryugi/') ||
          clean === 'docs/' ||
          clean === 'devlog/'
        ) {
          continue;
        }
        if (mode === 'brain' && (clean === 'apps/client/' || clean === 'apps/gateway/')) {
          continue;
        }
        if (
          mode === 'allinone' &&
          clean.startsWith('apps/client/') &&
          clean !== 'apps/client/' &&
          !clean.startsWith('apps/client/dist/')
        ) {
          continue;
        }
        await walk(rel);
      } else if (entry.isFile() && includeFile(rel)) {
        files.push(rel.replace(/\\/g, '/'));
      }
    }
  }
  await walk('');
  files.sort();
  return files;
}

export type ExecCmd = (file: string, args: readonly string[]) => string;

export interface DeployCliDeps {
  readonly repoRoot?: string;
  readonly log?: (line: string) => void;
  readonly execCmd?: ExecCmd;
}

const DEFAULT_DEPLOY_EXEC_TIMEOUT_MS = 600_000;
const REMOTE_DATA_DIR = '/data/neeko';

/**
 * Local execFileSync timeout. Overridable via NEEKO_DEPLOY_EXEC_TIMEOUT_MS;
 * non-positive / non-integer values fall back to the 10-minute default so a
 * hung remote command cannot stall the deploy indefinitely.
 */
export function resolveDeployExecTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.NEEKO_DEPLOY_EXEC_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_DEPLOY_EXEC_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_DEPLOY_EXEC_TIMEOUT_MS;
}

function formatUtcTimestamp(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

interface DeployLayout {
  readonly appDir: string;
  readonly stagedDir: string;
  readonly oldDir: string;
  readonly failedDir: string;
  readonly unitNames: readonly string[];
  readonly stagedChecks: readonly string[];
  readonly installFilters: readonly string[];
}

function allInOneLayout(): DeployLayout {
  return {
    appDir: '/opt/neeko',
    stagedDir: '/opt/neeko.new',
    oldDir: '/opt/neeko.old',
    failedDir: '/opt/neeko.failed',
    unitNames: ['neeko-model-gateway', 'neeko-brain', 'neeko-gateway'],
    stagedChecks: [
      'apps/brain/src/main.ts',
      'apps/gateway/src/main.ts',
      'apps/model-gateway/src/main.ts',
      'apps/client/dist/index.html',
      'node_modules/tsx/dist/cli.mjs',
    ],
    installFilters: [
      '@neeko/brain...',
      '@neeko/gateway...',
      '@neeko/model-gateway...',
      'neeko-monorepo',
    ],
  };
}

function brainLayout(): DeployLayout {
  return {
    appDir: '/opt/neeko-brain',
    stagedDir: '/opt/neeko-brain.new',
    oldDir: '/opt/neeko-brain.old',
    failedDir: '/opt/neeko-brain.failed',
    unitNames: ['neeko-brain'],
    stagedChecks: ['apps/brain/src/main.ts', 'node_modules/tsx/dist/cli.mjs'],
    installFilters: ['@neeko/brain...', 'neeko-monorepo'],
  };
}

/**
 * Python stdlib backup script (written to a remote temp file, then executed) so
 * shell quoting cannot corrupt paths. It uses the sqlite3 online backup API
 * (safe against WAL), preserves relative paths, and chmods copies to 0600.
 * Any sqlite failure exits non-zero; zero sqlite files is non-fatal.
 */
export const BACKUP_PYTHON_SCRIPT = [
  'import glob',
  'import os',
  'import shutil',
  'import sqlite3',
  'import sys',
  '',
  'data_dir = sys.argv[1]',
  'backup_dir = sys.argv[2]',
  '',
  'os.umask(0o077)',
  '',
  'os.makedirs(backup_dir, exist_ok=True, mode=0o700)',
  '',
  'sqlite_count = 0',
  'env_count = 0',
  'unit_count = 0',
  'errors = []',
  '',
  'for root, dirs, files in os.walk(data_dir):',
  "    rel_root = os.path.relpath(root, data_dir)",
  "    if rel_root == 'backups' or rel_root.startswith('backups' + os.sep):",
  '        dirs[:] = []',
  '        continue',
  '    for name in files:',
  "        if not name.endswith('.sqlite'):",
  '            continue',
  '        src = os.path.join(root, name)',
  '        rel = os.path.relpath(src, data_dir)',
  '        dst = os.path.join(backup_dir, rel)',
  '        os.makedirs(os.path.dirname(dst), exist_ok=True, mode=0o700)',
  '        try:',
  '            src_conn = sqlite3.connect(src)',
  '            dst_conn = sqlite3.connect(dst)',
  '            src_conn.backup(dst_conn)',
  '            dst_conn.close()',
  '            src_conn.close()',
  '            os.chmod(dst, 0o600)',
  '            sqlite_count += 1',
  '        except Exception as exc:',
  "            errors.append(src + ': ' + str(exc))",
  '',
  "for rel in ('runtime.env', 'runtime.voice.env'):",
  '    src = os.path.join(data_dir, rel)',
  '    if os.path.isfile(src):',
  '        dst = os.path.join(backup_dir, rel)',
  '        shutil.copy2(src, dst)',
  '        os.chmod(dst, 0o600)',
  '        env_count += 1',
  '',
  "for unit in glob.glob('/etc/systemd/system/neeko-*.service'):",
  '    dst = os.path.join(backup_dir, os.path.basename(unit))',
  '    shutil.copy2(unit, dst)',
  '    os.chmod(dst, 0o600)',
  '    unit_count += 1',
  '',
  'if errors:',
  "    sys.stderr.write('\\n'.join(errors) + '\\n')",
  '    sys.exit(1)',
  '',
  "print('sqlite=%d env=%d units=%d' % (sqlite_count, env_count, unit_count))",
  '',
].join('\n');

interface BackupSummary {
  readonly sqliteCount: number;
  readonly envCount: number;
  readonly unitCount: number;
}

function parseBackupSummary(output: string): BackupSummary {
  const match = /sqlite=(\d+)\s+env=(\d+)\s+units=(\d+)/.exec(output.trim());
  if (!match) return { sqliteCount: 0, envCount: 0, unitCount: 0 };
  return {
    sqliteCount: Number(match[1]),
    envCount: Number(match[2]),
    unitCount: Number(match[3]),
  };
}

interface BackupResult extends BackupSummary {
  readonly backupDir: string;
}

async function runPreDeployBackup(
  boxName: string,
  deployTs: string,
  execCmd: ExecCmd,
): Promise<BackupResult> {
  const backupDir = `${REMOTE_DATA_DIR}/backups/pre-deploy-${deployTs}`;
  execCmd('instabox', [
    'exec',
    boxName,
    '--',
    'sh',
    '-c',
    `sudo mkdir -p ${backupDir} && sudo chmod 700 ${backupDir}`,
  ]);

  const localScript = path.join(os.tmpdir(), `neeko-backup-${deployTs}.py`);
  const remoteScript = `/tmp/neeko-backup-${deployTs}.py`;
  try {
    await fs.writeFile(localScript, BACKUP_PYTHON_SCRIPT, 'utf8');
    execCmd('instabox', ['cp', localScript, `${boxName}:${remoteScript}`]);
    const output = execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sudo',
      'python3',
      remoteScript,
      REMOTE_DATA_DIR,
      backupDir,
    ]);
    execCmd('instabox', ['exec', boxName, '--', 'sudo', 'rm', '-f', remoteScript]);
    return { backupDir, ...parseBackupSummary(output) };
  } finally {
    await fs.rm(localScript, { force: true }).catch(() => {});
  }
}

function resolveCommitSha(repoRoot: string, execCmd: ExecCmd, allowShell: boolean): string {
  if (allowShell) {
    try {
      const sha = execCmd('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).trim();
      if (sha) return sha;
    } catch {
      // fall back to CI env or unknown
    }
  }
  return process.env.GITHUB_SHA?.trim() || 'unknown';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function execCommandSync(timeoutMs: number): ExecCmd {
  return (file, args) => {
    const run = (
      target: string,
      spawnArgs: readonly string[],
      opts: { shell?: boolean } = {},
    ): string => {
      try {
        return execFileSync(target, [...spawnArgs], {
          encoding: 'utf8',
          stdio: 'pipe',
          timeout: timeoutMs,
          ...(opts.shell ? { shell: true } : {}),
        });
      } catch (err) {
        throw new Error(`exec "${target} ${spawnArgs.join(' ')}" failed: ${errorMessage(err)}`);
      }
    };

    if (
      process.platform !== 'win32' ||
      path.isAbsolute(file) ||
      file.includes('/') ||
      file.includes('\\')
    ) {
      return run(file, args);
    }

    const pathDirs = (process.env.PATH ?? '')
      .split(';')
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);

    for (const dir of pathDirs) {
      const exeCandidate = path.join(dir, `${file}.exe`);
      if (existsSync(exeCandidate)) {
        return run(exeCandidate, args);
      }
      const cmdCandidate = path.join(dir, `${file}.cmd`);
      if (existsSync(cmdCandidate)) {
        // Unwrap npm-generated .cmd shims to invoke node directly without cmd.exe
        // so shell metacharacters (&&, $, quotes) in remote args are never mangled.
        const cmdContent = readFileSync(cmdCandidate, 'utf8');
        const jsMatch = cmdContent.match(/%dp0%\\+([^\s"]+\.(?:c|m)?js)/i);
        if (jsMatch?.[1]) {
          const scriptPath = path.join(dir, jsMatch[1]);
          if (existsSync(scriptPath)) {
            try {
              return execFileSync(process.execPath, [scriptPath, ...args], {
                encoding: 'utf8',
                stdio: 'pipe',
                timeout: timeoutMs,
              });
            } catch (err) {
              throw new Error(`exec node ${scriptPath} failed: ${errorMessage(err)}`);
            }
          }
        }
        return run(cmdCandidate, args, { shell: true });
      }
    }

    return run(file, args);
  };
}

async function rollbackDeploy(opts: {
  boxName: string;
  layout: DeployLayout;
  backupDir: string;
  execCmd: ExecCmd;
  log: (line: string) => void;
  prefix: string;
}): Promise<void> {
  const { boxName, layout, backupDir, execCmd, log, prefix } = opts;
  const notes: string[] = [];
  const run = (shell: string): string => {
    try {
      return execCmd('instabox', ['exec', boxName, '--', 'sh', '-c', shell]);
    } catch (err) {
      notes.push(errorMessage(err));
      return '';
    }
  };

  const probe = (dir: string): boolean =>
    run(`test -d ${dir} && echo yes || echo no`).trim() === 'yes';

  const oldExists = probe(layout.oldDir);
  const appExists = probe(layout.appDir);
  const stagedExists = probe(layout.stagedDir);

  if (!oldExists) {
    // No previous tree to restore to: do NOT move whatever currently occupies
    // the live path (it may be the untouched live tree or the newly installed
    // one); retain the scene for manual recovery.
    log(
      `${prefix} ROLLBACK: previous tree missing at ${layout.oldDir}; current/staged scene ` +
        `retained for manual recovery. Backup: ${backupDir}`,
    );
    return;
  }

  // A previous tree is available. Isolate whatever currently occupies the live
  // path before restoring it. If the staged tree survived a half-finished swap,
  // keep it as the failed scene instead of touching an untouched healthy tree.
  if (appExists) {
    run(`sudo rm -rf ${layout.failedDir}; sudo mv ${layout.appDir} ${layout.failedDir}`);
  } else if (stagedExists) {
    run(`sudo rm -rf ${layout.failedDir}; sudo mv ${layout.stagedDir} ${layout.failedDir}`);
  }

  run(`sudo mv ${layout.oldDir} ${layout.appDir}`);

  const unitRestore = layout.unitNames
    .map(
      (unit) =>
        `if [ -f ${backupDir}/${unit}.service ]; then sudo install -m 644 -o root -g root ` +
        `${backupDir}/${unit}.service /etc/systemd/system/${unit}.service; fi`,
    )
    .join(' && ');

  run(
    `if [ -f ${backupDir}/runtime.env ]; then sudo install -m 600 -o root -g root ` +
      `${backupDir}/runtime.env ${REMOTE_DATA_DIR}/runtime.env; fi; ` +
      `if [ -f ${backupDir}/runtime.voice.env ]; then sudo install -m 600 -o root -g root ` +
      `${backupDir}/runtime.voice.env ${REMOTE_DATA_DIR}/runtime.voice.env; else sudo rm -f ` +
      `${REMOTE_DATA_DIR}/runtime.voice.env; fi; ` +
      unitRestore +
      `; sudo systemctl daemon-reload && sudo systemctl restart ` +
      `${layout.unitNames.map((u) => `${u}.service`).join(' ')}`,
  );

  if (notes.length > 0) {
    log(`${prefix} ROLLBACK completed with warnings: ${notes.join(' | ')}`);
    log(`${prefix} ROLLBACK scene: failed tree at ${layout.failedDir}; backup at ${backupDir}`);
  } else {
    log(
      `${prefix} ROLLBACK restored previous tree from ${backupDir}; failed tree retained at ${layout.failedDir}`,
    );
  }
}

export async function runDeployCli(
  argv: readonly string[],
  deps: DeployCliDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const repoRoot = deps.repoRoot ?? process.cwd();
  const dryRun = argv.includes('--dry-run');
  const withSnapshot = argv.includes('--snapshot');
  const skipPreSnapshot = argv.includes('--no-pre-snapshot');
  const skipClientBuild = argv.includes('--skip-client-build');
  const modeIdx = argv.indexOf('--mode');
  const mode = modeIdx >= 0 ? argv[modeIdx + 1] : 'brain';
  if (mode !== 'brain' && mode !== 'allinone') {
    log(`[deploy] Unknown --mode "${String(mode)}"; expected brain or allinone`);
    return 1;
  }
  const allInOne = mode === 'allinone';
  const prefix = allInOne ? '[deploy:cloud]' : '[deploy:brain]';
  const layout = allInOne ? allInOneLayout() : brainLayout();

  const boxIdx = argv.indexOf('--box');
  const boxName =
    boxIdx >= 0 && argv[boxIdx + 1]
      ? argv[boxIdx + 1]!
      : process.env.INSTABOX_BOX_NAME ?? 'neeko-brain';

  const allInOneConfig: AllInOneRuntimeEnvConfig = {
    brainPort: Number(process.env.NEEKO_BRAIN_PORT ?? 4101),
    gatewayPort: Number(process.env.NEEKO_GATEWAY_PORT ?? 4100),
    dataDir: '/data/neeko',
    appDir: '/opt/neeko',
    publicOrigin: process.env.NEEKO_PUBLIC_ORIGIN?.trim(),
    timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
    internalToken: process.env.NEEKO_INTERNAL_TOKEN?.trim(),
    ownerToken:
      process.env.NEEKO_OWNER_TOKEN?.trim() ||
      process.env.NEEKO_OWNER_ACCESS_TOKEN?.trim(),
    feishuAppId: process.env.FEISHU_APP_ID?.trim(),
    feishuAppSecret: process.env.FEISHU_APP_SECRET?.trim(),
    feishuAllowedOpenId: process.env.FEISHU_ALLOWED_OPEN_ID?.trim(),
    feishuVerificationToken: process.env.FEISHU_VERIFICATION_TOKEN?.trim(),
    feishuEncryptKey: process.env.FEISHU_ENCRYPT_KEY?.trim(),
    feishuDomain: process.env.FEISHU_DOMAIN?.trim(),
    llmBaseUrl: process.env.NEEKO_LLM_BASE_URL,
    llmModel: process.env.NEEKO_LLM_MODEL,
    llmPersonaBaseUrl:
      process.env.NEEKO_PERSONA_BASE_URL?.trim() ||
      process.env.NEEKO_LLM_PERSONA_BASE_URL?.trim(),
    llmPersonaModel:
      process.env.NEEKO_PERSONA_MODEL?.trim() ||
      process.env.NEEKO_LLM_PERSONA_MODEL?.trim(),
    llmDailyTokenBudget: Number(
      process.env.NEEKO_DAILY_TOKEN_BUDGET?.trim() ||
        process.env.NEEKO_LLM_DAILY_TOKEN_BUDGET?.trim() ||
        2_000_000,
    ),
    providerMode:
      process.env.NEEKO_PROVIDER_MODE?.trim() ||
      process.env.NEEKO_LLM_PROVIDER?.trim(),
    llmJsonMode: process.env.NEEKO_LLM_JSON_MODE?.trim(),
    llmTimeoutMs: process.env.NEEKO_LLM_TIMEOUT_MS
      ? Number(process.env.NEEKO_LLM_TIMEOUT_MS)
      : undefined,
    maxToolTurns: process.env.NEEKO_MAX_TOOL_TURNS
      ? Number(process.env.NEEKO_MAX_TOOL_TURNS)
      : undefined,
    dreamingTimeoutMs: process.env.NEEKO_DREAMING_TIMEOUT_MS
      ? Number(process.env.NEEKO_DREAMING_TIMEOUT_MS)
      : undefined,
    watchUrls: process.env.NEEKO_WATCH_URLS,
    cityName: process.env.NEEKO_CITY_NAME,
    latitude: process.env.NEEKO_LAT ? Number(process.env.NEEKO_LAT) : undefined,
    longitude: process.env.NEEKO_LON ? Number(process.env.NEEKO_LON) : undefined,
    soulPath: process.env.NEEKO_SOUL_PATH,
    enableDebugRoutes: process.env.NEEKO_ENABLE_DEBUG_ROUTES === 'true',
    trustProxy: process.env.NEEKO_TRUST_PROXY?.trim(),
    githubAllowedRepos: process.env.NEEKO_GITHUB_ALLOWED_REPOS,
    mcpHostUrl: process.env.NEEKO_MCP_HOST_URL?.trim(),
    mcpHostId: process.env.NEEKO_MCP_HOST_ID?.trim(),
    mcpAuthToken: process.env.NEEKO_MCP_AUTH_TOKEN?.trim(),
    mcpAllowedHosts: process.env.NEEKO_MCP_ALLOWED_HOSTS?.trim(),
    mcpCallbackUrl: process.env.NEEKO_MCP_CALLBACK_URL?.trim(),
    mcpCallbackSecret: process.env.NEEKO_MCP_CALLBACK_SECRET?.trim(),
    mcpTimeoutMs: process.env.NEEKO_MCP_TIMEOUT_MS
      ? Number(process.env.NEEKO_MCP_TIMEOUT_MS)
      : undefined,
    mcpMaxOutputChars: process.env.NEEKO_MCP_MAX_OUTPUT_CHARS
      ? Number(process.env.NEEKO_MCP_MAX_OUTPUT_CHARS)
      : undefined,
    dailyUsdBudgetMicros: optionalNumber(process.env.NEEKO_DAILY_USD_BUDGET_MICROS),
    agnesBaseUrlIntl: process.env.NEEKO_AGNES_BASE_URL_INTL?.trim() || undefined,
    agnesBaseUrlCn: process.env.NEEKO_AGNES_BASE_URL_CN?.trim() || undefined,
    videoDailySeconds: optionalNumber(process.env.NEEKO_VIDEO_DAILY_SECONDS),
    videoRequireApproval: optionalBoolean(process.env.NEEKO_VIDEO_REQUIRE_APPROVAL),
    userImDeadlineMs: optionalNumber(process.env.NEEKO_USER_IM_DEADLINE_MS),
    modelGatewayUrl: process.env.NEEKO_MODEL_GATEWAY_URL?.trim() || undefined,
    modelGatewayHost: process.env.NEEKO_MODEL_GATEWAY_HOST?.trim() || undefined,
    modelGatewayExtraHosts:
      process.env.NEEKO_MODEL_GATEWAY_EXTRA_HOSTS?.trim() || undefined,
    modelGatewayPort: optionalNumber(process.env.NEEKO_MODEL_GATEWAY_PORT),
    modelProxyToken: process.env.NEEKO_MODEL_PROXY_TOKEN?.trim() || undefined,
    memoryEnv: collectMemoryRuntimeEnv(),
  };
  const validation = allInOne
    ? validateAllInOneEnv(allInOneConfig)
    : { ok: true, missing: [] as string[] };

  if (!dryRun && !validation.ok) {
    log(`${prefix} Missing required env: ${validation.missing.join(', ')}`);
    return 1;
  }

  const execCmd = deps.execCmd ?? execCommandSync(resolveDeployExecTimeoutMs());

  const seedVoiceEnv =
    argv.includes('--seed-voice-env') || process.env.NEEKO_VOICE_ENV_SEED === 'true';
  const voiceEnvPath = '/data/neeko/runtime.voice.env';
  const voiceEnvContent =
    allInOne && seedVoiceEnv ? renderVoiceRuntimeEnvFile(collectVoiceRuntimeEnv()) : null;
  if (allInOne && seedVoiceEnv) {
    const missingVoiceKeys = ['NEEKO_ASR_API_KEY', 'NEEKO_TTS_API_KEY', 'NEEKO_VOICE_VISION_API_KEY']
      .filter((key) => !process.env[key]?.trim());
    if (missingVoiceKeys.length > 0) {
      log(
        `${prefix} --seed-voice-env requested but missing ${missingVoiceKeys.join(', ')}; ` +
          `seeding will create an incomplete runtime.voice.env`,
      );
    }
  }

  if (allInOne && !dryRun && !skipClientBuild) {
    log(`${prefix} Building @neeko/client production bundle...`);
    const npmExecPath = process.env.npm_execpath;
    if (npmExecPath && /pnpm/i.test(npmExecPath) && /\.(c|m)?js$/i.test(npmExecPath)) {
      // When invoked through `pnpm deploy:cloud`, run the same pnpm entrypoint
      // through Node so Windows/corepack shims are found even without pnpm on PATH.
      execCmd(process.execPath, [
        npmExecPath,
        '--filter',
        '@neeko/client',
        'build',
      ]);
    } else {
      execCmd('pnpm', ['--filter', '@neeko/client', 'build']);
    }
  }

  if (allInOne && !dryRun) {
    try {
      await fs.access(path.join(repoRoot, 'apps', 'client', 'dist', 'index.html'));
    } catch {
      log(`${prefix} apps/client/dist/index.html is missing; build was skipped or failed`);
      return 1;
    }
  }

  const bundleFiles = await collectBundleFiles(repoRoot, allInOne ? 'allinone' : 'brain');
  const modelsDir = path.join(repoRoot, 'apps', 'client', 'public', 'models');
  const defaultVrmName = ['neeko_v3.vrm', 'neeko_g4_v2.vrm', 'neeko_g4_v1.vrm', 'neeko.vrm'].find((name) =>
    existsSync(path.join(modelsDir, name)),
  );
  if (allInOne) {
    log(
      defaultVrmName
        ? `${prefix} Found apps/client/public/models/${defaultVrmName} (included via client/dist).`
        : `${prefix} No local default VRM (neeko_v3.vrm / neeko_g4_v2.vrm / neeko.vrm) found; client will gracefully render built-in stylized placeholder avatar.`,
    );
  }
  const runtimeEnv = allInOne
    ? renderAllInOneRuntimeEnvFile(allInOneConfig)
    : renderRuntimeEnvFile({
        brainPort: Number(process.env.NEEKO_BRAIN_PORT ?? 4101),
        brainHost: process.env.NEEKO_BRAIN_HOST?.trim() || '127.0.0.1',
        dataDir: '/data/neeko',
        cloudSleepMode: true,
        llmBaseUrl: process.env.NEEKO_LLM_BASE_URL,
        llmModel: process.env.NEEKO_LLM_MODEL,
        llmPersonaBaseUrl:
          process.env.NEEKO_PERSONA_BASE_URL?.trim() ||
          process.env.NEEKO_LLM_PERSONA_BASE_URL?.trim(),
        llmPersonaModel:
          process.env.NEEKO_PERSONA_MODEL?.trim() ||
          process.env.NEEKO_LLM_PERSONA_MODEL?.trim(),
        llmDailyTokenBudget: Number(
          process.env.NEEKO_DAILY_TOKEN_BUDGET?.trim() ||
            process.env.NEEKO_LLM_DAILY_TOKEN_BUDGET?.trim() ||
            2_000_000,
        ),
        providerMode:
          process.env.NEEKO_PROVIDER_MODE?.trim() ||
          process.env.NEEKO_LLM_PROVIDER?.trim(),
        llmJsonMode: process.env.NEEKO_LLM_JSON_MODE?.trim(),
        llmTimeoutMs: process.env.NEEKO_LLM_TIMEOUT_MS
          ? Number(process.env.NEEKO_LLM_TIMEOUT_MS)
          : undefined,
        maxToolTurns: process.env.NEEKO_MAX_TOOL_TURNS
          ? Number(process.env.NEEKO_MAX_TOOL_TURNS)
          : undefined,
        dreamingTimeoutMs: process.env.NEEKO_DREAMING_TIMEOUT_MS
          ? Number(process.env.NEEKO_DREAMING_TIMEOUT_MS)
          : undefined,
        watchUrls: process.env.NEEKO_WATCH_URLS,
        cityName: process.env.NEEKO_CITY_NAME,
        latitude: process.env.NEEKO_LAT ? Number(process.env.NEEKO_LAT) : undefined,
        longitude: process.env.NEEKO_LON ? Number(process.env.NEEKO_LON) : undefined,
        soulPath: process.env.NEEKO_SOUL_PATH,
        githubAllowedRepos: process.env.NEEKO_GITHUB_ALLOWED_REPOS,
        gatewayBaseUrl: process.env.NEEKO_GATEWAY_URL,
        timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
        mcpHostUrl: process.env.NEEKO_MCP_HOST_URL?.trim(),
        mcpHostId: process.env.NEEKO_MCP_HOST_ID?.trim(),
        mcpAuthToken: process.env.NEEKO_MCP_AUTH_TOKEN?.trim(),
        mcpAllowedHosts: process.env.NEEKO_MCP_ALLOWED_HOSTS?.trim(),
        mcpCallbackUrl: process.env.NEEKO_MCP_CALLBACK_URL?.trim(),
        mcpCallbackSecret: process.env.NEEKO_MCP_CALLBACK_SECRET?.trim(),
        mcpTimeoutMs: process.env.NEEKO_MCP_TIMEOUT_MS
          ? Number(process.env.NEEKO_MCP_TIMEOUT_MS)
          : undefined,
        mcpMaxOutputChars: process.env.NEEKO_MCP_MAX_OUTPUT_CHARS
          ? Number(process.env.NEEKO_MCP_MAX_OUTPUT_CHARS)
          : undefined,
        dailyUsdBudgetMicros: optionalNumber(process.env.NEEKO_DAILY_USD_BUDGET_MICROS),
        agnesBaseUrlIntl: process.env.NEEKO_AGNES_BASE_URL_INTL?.trim() || undefined,
        agnesBaseUrlCn: process.env.NEEKO_AGNES_BASE_URL_CN?.trim() || undefined,
        videoDailySeconds: optionalNumber(process.env.NEEKO_VIDEO_DAILY_SECONDS),
        videoRequireApproval: optionalBoolean(process.env.NEEKO_VIDEO_REQUIRE_APPROVAL),
        userImDeadlineMs: optionalNumber(process.env.NEEKO_USER_IM_DEADLINE_MS),
        memoryEnv: collectMemoryRuntimeEnv(),
      });
  const systemdUnits = allInOne
    ? renderAllInOneSystemdUnits({
        appDir: '/opt/neeko',
        runtimeEnvPath: '/data/neeko/runtime.env',
        runtimeVoiceEnvPath: voiceEnvPath,
      })
    : {
        gateway: null,
        brain: renderBrainSystemdUnit({
          appDir: '/opt/neeko-brain',
          runtimeEnvPath: '/data/neeko/runtime.env',
        }),
        modelGateway: null,
      };

  const deployTs = formatUtcTimestamp();
  const commit = resolveCommitSha(repoRoot, execCmd, !dryRun);

  if (dryRun) {
    log(`${prefix} DRY RUN target box: ${boxName} (mode=${mode})`);
    log(
      `${prefix} Pre-deploy backup would be created at ${REMOTE_DATA_DIR}/backups/pre-deploy-${deployTs} ` +
        `(sqlite databases, runtime.env, runtime.voice.env, neeko-*.service; copies 0600)`,
    );
    if (skipPreSnapshot) {
      log(`${prefix} Pre-deploy snapshot skipped (--no-pre-snapshot)`);
    } else {
      log(
        `${prefix} Pre-deploy snapshot would run: instabox snapshot save ${boxName} --name pre-deploy-${deployTs}`,
      );
    }
    log(`${prefix} Deploy commit: ${commit} (mode=${mode})`);
    if (allInOne) {
      log(
        `${prefix} Bundle includes ${bundleFiles.length} files (brain + gateway + model-gateway + client/dist; excludes .env/sqlite/tests/node_modules).`,
      );
      if (!validation.ok) {
        log(`${prefix} Runtime env missing: ${validation.missing.join(', ')}`);
      }
      log(
        `${prefix} /data/neeko/runtime.env key names (secret values redacted): ` +
          listRuntimeEnvKeys(runtimeEnv).join(', '),
      );
      log(
        `${prefix} ${voiceEnvPath} is ${voiceEnvContent ? 'seeded only when absent' : 'preserved as-is'} ` +
          `(voice keys never written into runtime.env)`,
      );
      log(`${prefix} Target /etc/systemd/system/neeko-gateway.service:\n${systemdUnits.gateway}`);
      log(`${prefix} Target /etc/systemd/system/neeko-brain.service:\n${systemdUnits.brain}`);
      log(
        `${prefix} Target /etc/systemd/system/neeko-model-gateway.service:\n${systemdUnits.modelGateway}`,
      );
    } else {
      log(
        `${prefix} Bundle includes ${bundleFiles.length} runtime files (excludes client/gateway/.env/sqlite).`,
      );
      log(
        `${prefix} Target /data/neeko/runtime.env (chmod 600) key names: ` +
          listRuntimeEnvKeys(runtimeEnv).join(', '),
      );
      log(`${prefix} Target /etc/systemd/system/neeko-brain.service:\n${systemdUnits.brain}`);
    }
    if (withSnapshot) {
      log(`${prefix} Snapshot step (--snapshot): instabox snapshot save ${boxName}`);
    }
    return 0;
  }

  // 1) Pre-deploy backup BEFORE any remote write. A backup failure aborts the
  //    deploy and leaves the live box untouched.
  let backup: BackupResult;
  try {
    backup = await runPreDeployBackup(boxName, deployTs, execCmd);
  } catch (err) {
    log(
      `${prefix} Pre-deploy backup failed; deployment aborted without touching the live box: ` +
        errorMessage(err),
    );
    return 1;
  }
  log(
    `${prefix} Pre-deploy backup: ${backup.backupDir} (sqlite=${backup.sqliteCount}, ` +
      `env=${backup.envCount}, units=${backup.unitCount})`,
  );

  // 2) Best-effort pre-deploy snapshot; the file-level backup is the safety net.
  if (!skipPreSnapshot) {
    try {
      execCmd('instabox', ['snapshot', 'save', boxName, '--name', `pre-deploy-${deployTs}`]);
      log(`${prefix} Pre-deploy snapshot saved: pre-deploy-${deployTs}`);
    } catch (err) {
      log(
        `${prefix} WARNING: pre-deploy snapshot failed; file-level backup retained: ${errorMessage(err)}`,
      );
    }
  }

  // Read the current runtime.env (read-only probe) so keys owned by other services survive.
  const existingRuntimeEnv = execCmd('instabox', [
    'exec',
    boxName,
    '--',
    'sh',
    '-c',
    `sudo cat ${REMOTE_DATA_DIR}/runtime.env 2>/dev/null || true`,
  ]);
  const merged = mergePreservedRuntimeEnv(runtimeEnv, existingRuntimeEnv);
  const runtimeEnvContent = merged.content;
  log(
    `${prefix} Preserved ${merged.preservedKeys.length} key(s) owned by other services: ` +
      `${merged.preservedKeys.join(', ') || '(none)'}`,
  );

  const tempRuntimeEnvPath = allInOne
    ? path.join(os.tmpdir(), `neeko-runtime-${crypto.randomUUID()}.env`)
    : null;
  const tempVoiceEnvPath =
    allInOne && voiceEnvContent
      ? path.join(os.tmpdir(), `neeko-runtime-voice-${crypto.randomUUID()}.env`)
      : null;

  const stagingDir = path.join(
    os.tmpdir(),
    `${allInOne ? 'neeko-cloud-bundle' : 'neeko-brain-bundle'}-${crypto.randomUUID()}`,
  );
  await fs.rm(stagingDir, { recursive: true, force: true });
  await fs.mkdir(stagingDir, { recursive: true });

  let swapped = false;
  let swapPhaseA = false;
  let deployedHealthy = false;
  try {
    for (const rel of bundleFiles) {
      const src = path.join(repoRoot, rel);
      const dst = path.join(stagingDir, rel);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
    }

    // Version fingerprint (no secrets) shipped inside the bundle root.
    const deployMeta: { commit: string; deployedAt: string; mode: 'allinone' | 'brain' } = {
      commit,
      deployedAt: new Date().toISOString(),
      mode,
    };
    await fs.writeFile(
      path.join(stagingDir, '.deploy-meta.json'),
      JSON.stringify(deployMeta, null, 2) + '\n',
      'utf8',
    );
    log(`${prefix} Deploy commit: ${commit} (mode=${mode}, deployedAt=${deployMeta.deployedAt})`);

    log(`${prefix} Uploading runtime bundle (${bundleFiles.length} files) to box "${boxName}"...`);
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `rm -rf /tmp/neeko-bundle && mkdir -p ${REMOTE_DATA_DIR}/memory ${REMOTE_DATA_DIR}/workspace ${REMOTE_DATA_DIR}/brain`,
    ]);
    execCmd('instabox', ['cp', '-r', stagingDir, `${boxName}:/tmp/neeko-bundle`]);

    // Stage into .new without touching the live tree yet.
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `sudo rm -rf ${layout.stagedDir} && sudo mv /tmp/neeko-bundle ${layout.stagedDir} && sudo chown -R "$(id -un):$(id -gn)" ${layout.stagedDir}`,
    ]);

    const filterArgs = layout.installFilters.flatMap((f) => ['--filter', f]);
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `cd ${layout.stagedDir} && pnpm install --frozen-lockfile ${filterArgs.join(' ')}`,
    ]);

    // Verify staged critical files before the atomic swap; the live tree stays intact.
    const stagedCheckList = layout.stagedChecks.join(' ');
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `for f in ${stagedCheckList}; do test -f ${layout.stagedDir}/"$f" || { echo "missing staged file: $f"; exit 1; }; done`,
    ]);

    // Render units + env into local staging, then upload to remote tmp.
    const unitLocal = path.join(stagingDir, 'neeko-brain.service');
    await fs.writeFile(unitLocal, systemdUnits.brain, 'utf8');
    if (systemdUnits.gateway) {
      const gatewayUnitLocal = path.join(stagingDir, 'neeko-gateway.service');
      await fs.writeFile(gatewayUnitLocal, systemdUnits.gateway, 'utf8');
      execCmd('instabox', ['cp', gatewayUnitLocal, `${boxName}:/tmp/neeko-gateway.service`]);
    }
    if (systemdUnits.modelGateway) {
      const modelGatewayUnitLocal = path.join(stagingDir, 'neeko-model-gateway.service');
      await fs.writeFile(modelGatewayUnitLocal, systemdUnits.modelGateway, 'utf8');
      execCmd(
        'instabox',
        ['cp', modelGatewayUnitLocal, `${boxName}:/tmp/neeko-model-gateway.service`],
      );
    }
    execCmd('instabox', ['cp', unitLocal, `${boxName}:/tmp/neeko-brain.service`]);

    if (tempRuntimeEnvPath) {
      await fs.writeFile(tempRuntimeEnvPath, runtimeEnvContent, {
        encoding: 'utf8',
        mode: 0o600,
      });
      execCmd('instabox', ['cp', tempRuntimeEnvPath, `${boxName}:/tmp/neeko-runtime.env`]);
    } else {
      const runtimeEnvLocal = path.join(stagingDir, 'runtime.env');
      await fs.writeFile(runtimeEnvLocal, runtimeEnvContent, 'utf8');
      execCmd('instabox', ['cp', runtimeEnvLocal, `${boxName}:/tmp/neeko-runtime.env`]);
    }

    if (allInOne && tempVoiceEnvPath && voiceEnvContent) {
      await fs.writeFile(tempVoiceEnvPath, voiceEnvContent, {
        encoding: 'utf8',
        mode: 0o600,
      });
      execCmd('instabox', ['cp', tempVoiceEnvPath, `${boxName}:/tmp/neeko-runtime.voice.env`]);
      const voiceInstallOutput = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sh',
        '-c',
        renderVoiceEnvInstallCommand(voiceEnvPath),
      ]).trim();
      log(`${prefix} ${voiceInstallOutput || 'runtime.voice.env preserved'}`);
    }

    // Swap phase A: move the current live tree aside to .old (still fully
    // recoverable at this point).
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `sudo rm -rf ${layout.oldDir}; if [ -d ${layout.appDir} ]; then sudo mv ${layout.appDir} ${layout.oldDir}; fi`,
    ]);
    swapPhaseA = true;
    // Swap phase B: promote the staged tree into the live path. If this fails,
    // the previous tree sits in .old and rollback restores it.
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `if [ -d ${layout.stagedDir} ]; then sudo mv ${layout.stagedDir} ${layout.appDir}; ` +
        `else echo "staged tree missing after swap phase A"; exit 1; fi`,
    ]);
    swapped = true;

    // Install env + units onto the live tree.
    if (allInOne) {
      execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sh',
        '-c',
        `sudo install -m 600 -o root -g root /tmp/neeko-runtime.env ${REMOTE_DATA_DIR}/runtime.env && rm -f /tmp/neeko-runtime.env && ` +
          `sudo install -m 644 -o root -g root /tmp/neeko-gateway.service /etc/systemd/system/neeko-gateway.service && ` +
          `sudo install -m 644 -o root -g root /tmp/neeko-brain.service /etc/systemd/system/neeko-brain.service && ` +
          `sudo install -m 644 -o root -g root /tmp/neeko-model-gateway.service /etc/systemd/system/neeko-model-gateway.service && ` +
          `rm -f /tmp/neeko-gateway.service /tmp/neeko-brain.service /tmp/neeko-model-gateway.service`,
      ]);
    } else {
      execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sh',
        '-c',
        `sudo install -m 600 -o root -g root /tmp/neeko-runtime.env ${REMOTE_DATA_DIR}/runtime.env && rm -f /tmp/neeko-runtime.env && ` +
          `sudo install -m 644 -o root -g root /tmp/neeko-brain.service /etc/systemd/system/neeko-brain.service && ` +
          `rm -f /tmp/neeko-brain.service`,
      ]);
    }

    const unitUnitNames = layout.unitNames.map((u) => `${u}.service`).join(' ');
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'sh',
      '-c',
      `sudo systemctl daemon-reload && sudo systemctl enable --now ${unitUnitNames} && sudo systemctl restart ${unitUnitNames}`,
    ]);

    // Health checks (throwing on failure so the catch block rolls back).
    if (allInOne) {
      const modelGatewayPort = allInOneConfig.modelGatewayPort ?? 4102;
      const modelGatewayHealthRaw = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'curl',
        '-fsS',
        '--retry',
        '10',
        '--retry-delay',
        '1',
        '--retry-connrefused',
        `http://127.0.0.1:${modelGatewayPort}/health`,
      ]);
      const modelGatewayHealth = JSON.parse(modelGatewayHealthRaw) as unknown;
      if (
        typeof modelGatewayHealth !== 'object' ||
        modelGatewayHealth === null ||
        (modelGatewayHealth as Record<string, unknown>).ok !== true ||
        (modelGatewayHealth as Record<string, unknown>).service !== 'neeko-model-gateway'
      ) {
        throw new Error('model-gateway /health check failed');
      }
      log(`${prefix} model-gateway /health check ok=true`);

      const brainHealthRaw = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sudo',
        'sh',
        '-c',
        `. ${REMOTE_DATA_DIR}/runtime.env && curl -fsS --retry 10 --retry-delay 1 --retry-connrefused -H "x-neeko-internal-token: $NEEKO_INTERNAL_TOKEN" http://127.0.0.1:4101/internal/health`,
      ]);
      const healthJson = JSON.parse(brainHealthRaw) as unknown;
      const check = verifyBrainHealthEnvReady(healthJson);
      log(`${prefix} brain envReady check ok=${check.ok} missing=${JSON.stringify(check.missing)}`);
      if (!check.ok) throw new Error(`brain envReady check failed: ${check.missing.join(', ')}`);

      const gatewayHealthRaw = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'curl',
        '-fsS',
        '--retry',
        '10',
        '--retry-delay',
        '1',
        '--retry-connrefused',
        'http://127.0.0.1:4100/api/health',
      ]);
      const gatewayHealth = JSON.parse(gatewayHealthRaw) as unknown;
      if (
        typeof gatewayHealth !== 'object' ||
        gatewayHealth === null ||
        (gatewayHealth as Record<string, unknown>).ok !== true
      ) {
        throw new Error('gateway /api/health check failed');
      }
      log(`${prefix} gateway /api/health check ok=true`);

      const voiceEnvPresence = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sh',
        '-c',
        `test -f ${voiceEnvPath} && echo present || echo absent`,
      ]).trim();
      log(`${prefix} ${voiceEnvPath}: ${voiceEnvPresence || 'unknown'}`);
      if (voiceEnvPresence === 'present') {
        const authMeRaw = execCmd('instabox', [
          'exec',
          boxName,
          '--',
          'curl',
          '-fsS',
          '--retry',
          '5',
          '--retry-delay',
          '1',
          'http://127.0.0.1:4100/api/auth/me',
        ]);
        let voiceFlag: unknown = null;
        try {
          voiceFlag = (JSON.parse(authMeRaw) as Record<string, unknown>).voiceEnabled;
        } catch {
          voiceFlag = null;
        }
        if (voiceFlag !== true) {
          throw new Error(`/api/auth/me voiceEnabled=${JSON.stringify(voiceFlag)} after redeploy`);
        }
        log(`${prefix} /api/auth/me voiceEnabled=true (runtime.voice.env preserved across deploy)`);
      }
    } else {
      const healthRaw = execCmd('instabox', [
        'exec',
        boxName,
        '--',
        'sh',
        '-c',
        `sudo bash -lc '. ${REMOTE_DATA_DIR}/runtime.env; curl -fsS --retry 10 --retry-delay 1 --retry-connrefused -H "x-neeko-internal-token: $NEEKO_INTERNAL_TOKEN" http://127.0.0.1:4101/internal/health'`,
      ]);
      const healthJson = JSON.parse(healthRaw) as unknown;
      const check = verifyBrainHealthEnvReady(healthJson);
      log(`${prefix} envReady check ok=${check.ok} missing=${JSON.stringify(check.missing)}`);
      if (!check.ok) throw new Error(`brain envReady check failed: ${check.missing.join(', ')}`);
    }

    // Health green: the deploy is healthy. Retiring the old tree and the
    // post-deploy snapshot are best-effort and must never roll back a healthy box.
    deployedHealthy = true;
    try {
      execCmd('instabox', ['exec', boxName, '--', 'sh', '-c', `sudo rm -rf ${layout.oldDir}`]);
    } catch (err) {
      log(
        `${prefix} WARNING: old tree at ${layout.oldDir} could not be retired; healthy deployment ` +
          `retained: ${errorMessage(err)}`,
      );
    }

    if (withSnapshot) {
      try {
        const snapName = `neeko-${allInOne ? 'cloud' : 'brain'}-${new Date()
          .toISOString()
          .replace(/[:.]/g, '-')}`;
        execCmd('instabox', ['snapshot', 'save', boxName, '--name', snapName]);
        log(`${prefix} Snapshot saved: ${snapName}`);
      } catch (err) {
        log(
          `${prefix} WARNING: post-deploy snapshot failed; healthy deployment retained: ` +
            `${errorMessage(err)}`,
        );
      }
    }

    return 0;
  } catch (err) {
    if ((swapped || swapPhaseA) && !deployedHealthy) {
      await rollbackDeploy({
        boxName,
        layout,
        backupDir: backup.backupDir,
        execCmd,
        log,
        prefix,
      });
    }
    log(`${prefix} Deployment failed: ${errorMessage(err)}`);
    return 1;
  } finally {
    if (tempRuntimeEnvPath) {
      await fs.rm(tempRuntimeEnvPath, { force: true }).catch(() => {});
    }
    if (tempVoiceEnvPath) {
      await fs.rm(tempVoiceEnvPath, { force: true }).catch(() => {});
    }
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

const entrypointArg = process.argv[1];
const isEntrypoint =
  typeof entrypointArg === 'string' &&
  entrypointArg.length > 0 &&
  pathToFileURL(path.resolve(entrypointArg)).href === import.meta.url;

if (isEntrypoint) {
  const applied = loadDeployEnvFile(process.cwd());
  if (applied > 0) {
    console.log(
      `[deploy] loaded ${path.join(process.cwd(), '.env')} (${applied} new vars; existing environment preserved)`,
    );
  }
  void runDeployCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
