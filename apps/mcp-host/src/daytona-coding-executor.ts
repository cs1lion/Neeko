import { BlockList, isIP } from 'node:net';
import type { CreateSandboxFromSnapshotParams } from '@daytonaio/sdk';
import type {
  CodingExecutor,
  CodingExecutorMode,
  CodingExecutorRequest,
  CodingExecutorResult,
} from './coding-executor.js';
import {
  MAX_CODING_PATCH_BYTES,
  assertSafeUnifiedPatch,
} from './coding-project.js';
import { isDeniedChildEnvName } from './coding-runner.js';
import type { DurableSessionUsage } from './durable-driver.js';

const DEFAULT_TTL_MINUTES = 15;
const MAX_TTL_MINUTES = 60;
const MIN_TTL_MINUTES = 1;
const DEFAULT_MODEL_SECRET_ENV = 'OPENAI_API_KEY';
const DEFAULT_CREATE_TIMEOUT_SEC = 90;
const DEFAULT_DELETE_TIMEOUT_SEC = 60;
const MAX_RESULT_JSON_BYTES = 256 * 1024;
const MAX_SUMMARY_CHARS = 4_000;
const REMOTE_WORK_DIR = '/tmp/neeko-work';
const REMOTE_REPO_DIR = `${REMOTE_WORK_DIR}/repo`;
const REMOTE_HOOKS_DIR = `${REMOTE_WORK_DIR}/empty-hooks`;
const REMOTE_PROMPT_PATH = `${REMOTE_WORK_DIR}/prompt.txt`;
const REMOTE_AGENT_PATH = `${REMOTE_WORK_DIR}/neeko-cloud-agent.mjs`;
const REMOTE_RESULT_PATH = `${REMOTE_WORK_DIR}/result.json`;
const REMOTE_PATCH_PATH = `${REMOTE_WORK_DIR}/changes.patch`;

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const DOMAIN_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const LOCAL_TLD_RE = /\.(?:local|localhost|internal|lan|home\.arpa)$/i;
const QUOTA_ERROR_RE =
  /\b(?:429|rate[_ -]?limit(?:ed)?|too many requests|quota(?:[_ -]?(?:exceeded|exhausted|limit))?|credits?\s*(?:exhausted|exceeded|insufficient)|insufficient[_ ]?(?:credits?|balance|funds)|payment[_ ]?required|billing[_ ]?limit)\b/i;

const BLOCKED_IP_RANGES = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10', // Tailscale / CGNAT
  '127.0.0.0/8',
  '169.254.0.0/16', // link-local / cloud metadata
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [ip, bits] = cidr.split('/') as [string, string];
  BLOCKED_IP_RANGES.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

export interface DaytonaSandboxCreateParams {
  readonly language?: string;
  readonly snapshot?: string;
  readonly target?: string;
  readonly ephemeral: true;
  readonly ttlMinutes: number;
  readonly autoStopInterval?: number;
  readonly envVars?: Record<string, string>;
  readonly labels?: Record<string, string>;
  readonly secrets?: Record<string, string>;
  /**
   * Opt-in ONLY for Daytona Tier 3+. NEVER passed by default because Tier 1 & 2
   * reject `domainAllowList` with HTTP 400 DaytonaValidationError.
   */
  readonly domainAllowList?: string;
}

export interface DaytonaCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export interface DaytonaSandboxHandle {
  readonly id: string;
  executeCommand(
    command: string,
    options?: {
      readonly cwd?: string;
      readonly env?: Record<string, string>;
      readonly timeoutSec?: number;
    },
  ): Promise<DaytonaCommandResult>;
  uploadFile(content: Buffer, remotePath: string, timeoutSec?: number): Promise<void>;
  downloadFile(remotePath: string, timeoutSec?: number): Promise<Buffer>;
  getFileSize?(remotePath: string): Promise<number>;
}

export interface DaytonaClientAdapter {
  create(
    params: DaytonaSandboxCreateParams,
    options?: { readonly timeoutSec?: number },
  ): Promise<DaytonaSandboxHandle>;
  get(sandboxId: string): Promise<DaytonaSandboxHandle>;
  delete(
    sandbox: DaytonaSandboxHandle,
    options?: { readonly timeoutSec?: number; readonly wait?: boolean },
  ): Promise<void>;
  list?(): Promise<readonly { readonly id: string }[]>;
}

export interface DaytonaExecutorConfig {
  /** Daytona API key (optional when custom `client` is injected). NEVER enters sandbox env. */
  readonly apiKey?: string;
  readonly apiUrl?: string;
  readonly target?: string;
  readonly snapshot?: string;
  readonly language?: string;
  /** Bounded sandbox TTL in minutes (default 15, clamped 1..60). */
  readonly ttlMinutes?: number;
  /** Maximum concurrent Daytona cloud sandboxes in hybrid mode (default 4). */
  readonly maxConcurrent?: number;
  /** Default remote HTTPS repository URL cloned inside Daytona. */
  readonly repoUrl?: string;
  /** Configurable OpenAI-compatible model endpoint URL (e.g. Neeko central gateway or upstream). */
  readonly modelBaseUrl?: string;
  /** Model ID used inside Daytona (falls back to PiCodingConfig.modelId). */
  readonly modelId?: string;
  /**
   * Preferred model auth: Daytona Org Secret name mounted via `secrets` param
   * so real API keys NEVER enter sandbox `envVars` directly.
   */
  readonly modelSecretName?: string;
  /** Sandbox env var receiving the Org Secret placeholder (default `OPENAI_API_KEY`). */
  readonly modelSecretEnv?: string;
  /**
   * Optional explicitly configured capped sub-key fallback ONLY when
   * `modelSecretName` is unset. NEVER logged.
   */
  readonly modelApiKey?: string;
  /**
   * Opt-in ONLY for Daytona Tier 3+. NEVER populated by default because Tier 1 & 2
   * reject `domainAllowList` with HTTP 400 DaytonaValidationError.
   */
  readonly domainAllowList?: string;
  /** Optional custom command to execute inside `/tmp/neeko-work/repo` (e.g. prebaked snapshot agent). */
  readonly agentCommand?: string;
  /** Injectable SDK adapter so unit tests stay 100% offline. */
  readonly client?: DaytonaClientAdapter;
  /** Optional custom client factory (primarily for testing lazy init/recovery). */
  readonly createClient?: (options: {
    readonly apiKey: string;
    readonly apiUrl?: string;
    readonly target?: string;
  }) => Promise<DaytonaClientAdapter>;
  /** Programmatic test-only seam allowing local/non-HTTPS URLs. NEVER populated from env. */
  readonly allowUnsafeRepoUrlForTest?: boolean;
  /** Token pricing (USD per 1M tokens) and per-turn maxTokens. */
  readonly pricing?: { readonly input: number; readonly output: number };
  readonly maxTokens?: number;
  readonly onLog?: (line: string) => void;
}

export function isDaytonaConfigured(config?: DaytonaExecutorConfig): boolean {
  if (!config) return false;
  return Boolean(config.client) || Boolean(config.apiKey?.trim());
}

export function clampDaytonaTtlMinutes(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_TTL_MINUTES;
  return Math.max(MIN_TTL_MINUTES, Math.min(MAX_TTL_MINUTES, Math.floor(raw)));
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function isBlockedIp(host: string): boolean {
  const family = isIP(host);
  if (family === 4) return BLOCKED_IP_RANGES.check(host, 'ipv4');
  if (family === 6) {
    // Only global unicast (2000::/3) outside reserved subnets is public;
    // blocks ::, ::1, fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96, 64:ff9b::/96, and scoped IPs.
    return !/^[23][\da-f]{3}:/i.test(host) || host.includes('%') || BLOCKED_IP_RANGES.check(host, 'ipv6');
  }
  return false;
}

/**
 * Validate a remote Git repository URL before handing it to Daytona.
 * Enforces HTTPS-only public hostnames (rejects `file://`, `http://`,
 * embedded credentials, localhost, private/link-local/loopback/Tailscale IPs,
 * and non-443 ports) unless explicitly overridden via programmatic test seam.
 */
export function validateRemoteRepoUrl(
  raw: string,
  options?: { readonly allowUnsafeForTest?: boolean },
): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new Error('invalid_remote_repo_url: empty or contains control characters');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('invalid_remote_repo_url: malformed URL');
  }

  if (options?.allowUnsafeForTest === true) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'file:') {
      throw new Error('invalid_remote_repo_url: unsupported protocol');
    }
    return url.href;
  }

  if (url.protocol !== 'https:') {
    throw new Error('invalid_remote_repo_url: only https:// repositories are allowed');
  }
  if (url.username || url.password) {
    throw new Error('invalid_remote_repo_url: embedded credentials are not allowed');
  }
  if (url.search || url.hash) {
    throw new Error('invalid_remote_repo_url: query or hash is not allowed');
  }
  if (url.port && url.port !== '443') {
    throw new Error('invalid_remote_repo_url: non-443 port is not allowed');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    LOCAL_TLD_RE.test(host) ||
    isIP(host) !== 0 ||
    isBlockedIp(host) ||
    !DOMAIN_HOSTNAME_RE.test(host)
  ) {
    throw new Error('invalid_remote_repo_url: private, loopback, Tailscale, or IP host is not allowed');
  }
  if (
    url.pathname.length <= 1 ||
    /(?:^|\/)\.\.(?:\/|$)/i.test(trimmed) ||
    /%2e%2e/i.test(trimmed) ||
    url.pathname.includes('..')
  ) {
    throw new Error('invalid_remote_repo_url: missing or unsafe repository path');
  }
  return url.href;
}

export function validateDaytonaModelBaseUrl(
  raw: string,
  options?: { readonly allowUnsafeForTest?: boolean },
): string {
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new Error('invalid_daytona_model_base_url');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('invalid_daytona_model_base_url');
  }
  const allowedProtocols = options?.allowUnsafeForTest === true ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('invalid_daytona_model_base_url');
  }
  if (!options?.allowUnsafeForTest) {
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const ipFamily = isIP(host);
    const isPublicIp = ipFamily !== 0 && !isBlockedIp(host);
    const isPublicDomain = ipFamily === 0 && DOMAIN_HOSTNAME_RE.test(host) && !LOCAL_TLD_RE.test(host);
    if (!host || host === 'localhost' || (!isPublicDomain && !isPublicIp)) {
      throw new Error('invalid_daytona_model_base_url');
    }
  }
  return url.href.replace(/\/+$/, '');
}

export function redactDaytonaText(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.replaceAll(secret, '[redacted]');
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value &&
      value.length >= 4 &&
      (isDeniedChildEnvName(key) || /token|secret|password|auth|key|credential/i.test(key))
    ) {
      out = out.replaceAll(value, '[redacted]');
    }
  }
  return out
    .replace(/\b(?:bearer\s+|[\w.-]*(?:token|secret|password|api[_-]?key)\s*[:=]\s*)\S+/gi, '[redacted]')
    .replace(/\b(?:dtn_|sk-|gh[pousr]_|github_pat_)[\w-]+/g, '[redacted]');
}

export function buildDaytonaSandboxEnvAndSecrets(
  config: DaytonaExecutorConfig,
  req: {
    readonly budgetUsd: number;
    readonly pricing: { readonly input: number; readonly output: number };
    readonly maxTokens: number;
    readonly modelId: string;
  },
): {
  readonly envVars: Record<string, string>;
  readonly secrets?: Record<string, string>;
} {
  const secretEnv = (config.modelSecretEnv?.trim() || DEFAULT_MODEL_SECRET_ENV).toUpperCase();
  if (!ENV_NAME_RE.test(secretEnv) || isDeniedChildEnvName(secretEnv)) {
    throw new Error(`invalid_daytona_secret_env: ${secretEnv}`);
  }

  const envVars: Record<string, string> = {
    MODEL_ID: req.modelId,
    MODEL_API_KEY_ENV: secretEnv,
    MODEL_MAX_TOKENS: String(req.maxTokens),
    MODEL_BUDGET_USD: String(req.budgetUsd),
    MODEL_INPUT_PRICE: String(req.pricing.input),
    MODEL_OUTPUT_PRICE: String(req.pricing.output),
  };

  if (config.modelBaseUrl?.trim()) {
    envVars.MODEL_BASE_URL = validateDaytonaModelBaseUrl(config.modelBaseUrl, {
      allowUnsafeForTest: config.allowUnsafeRepoUrlForTest,
    });
  }

  let secrets: Record<string, string> | undefined;
  const secretName = config.modelSecretName?.trim();
  if (secretName) {
    if (!SECRET_NAME_RE.test(secretName)) {
      throw new Error('invalid_daytona_secret_name');
    }
    // Transparent Daytona Org Secret injection: real key never enters envVars.
    secrets = { [secretEnv]: secretName };
  } else if (config.modelApiKey?.trim()) {
    // Explicit capped sub-key fallback only when Org Secret is not configured.
    envVars[secretEnv] = config.modelApiKey.trim();
  }

  // Defense in depth: guarantee zero control-plane or Daytona credentials in sandbox payload.
  for (const key of Object.keys(envVars)) {
    if (isDeniedChildEnvName(key)) {
      throw new Error(`denied_daytona_env_var: ${key}`);
    }
  }
  if (secrets) {
    for (const key of Object.keys(secrets)) {
      if (isDeniedChildEnvName(key)) {
        throw new Error(`denied_daytona_secret_var: ${key}`);
      }
    }
  }

  return secrets ? { envVars, secrets } : { envVars };
}

function getErrorField(err: unknown, key: string): unknown {
  if (typeof err !== 'object' || err === null) return undefined;
  return (err as Record<string, unknown>)[key];
}

export function extractDaytonaTimeoutSandboxId(err: unknown): string | undefined {
  const raw = getErrorField(err, 'sandboxId');
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

function isNotFoundError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : '';
  const statusCode = getErrorField(err, 'statusCode');
  const message = err instanceof Error ? err.message : String(err);
  return (
    name === 'DaytonaNotFoundError' ||
    name === 'DaytonaGoneError' ||
    statusCode === 404 ||
    statusCode === 410 ||
    /\b404\b|not\s+found|already\s+(?:deleted|destroyed)/i.test(message)
  );
}

const PRESERVED_ERROR_PREFIXES = [
  'budget_exceeded',
  'empty_coding_patch',
  'coding_patch_too_large',
  'invalid_remote_repo_url',
  'invalid_daytona_',
  'denied_daytona_',
  'daytona_not_configured',
  'daytona_repo_url_required',
  'daytona_model_base_url_required',
  'cloud_research_not_supported',
  'cloud_capacity_exhausted',
  'cloud_quota_exhausted',
  'cloud_executor_timeout',
  'cloud_executor_failed',
  'local_capacity_exhausted',
  'local_executor_disabled',
  'conflicting_executor_options',
] as const;

export function classifyDaytonaError(
  err: unknown,
  signal: AbortSignal,
  extraSecrets: readonly string[] = [],
): Error {
  if (signal.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? 'aborted');
    return new Error(redactDaytonaText(reason, extraSecrets));
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const cleanMessage = redactDaytonaText(rawMessage, extraSecrets).slice(0, 600);
  const name = err instanceof Error ? err.name : '';
  const statusCode = getErrorField(err, 'statusCode');
  const code = String(getErrorField(err, 'code') ?? '');

  for (const prefix of PRESERVED_ERROR_PREFIXES) {
    if (cleanMessage.startsWith(prefix)) {
      return new Error(cleanMessage);
    }
  }

  if (
    name === 'DaytonaRateLimitError' ||
    statusCode === 429 ||
    statusCode === 402 ||
    QUOTA_ERROR_RE.test(cleanMessage) ||
    QUOTA_ERROR_RE.test(code)
  ) {
    return new Error(`cloud_quota_exhausted: ${cleanMessage || 'rate limit or credit quota exceeded'}`);
  }

  if (
    name === 'DaytonaTimeoutError' ||
    name === 'DaytonaConnectionTimeoutError' ||
    name === 'DaytonaQueueTimeoutError' ||
    name === 'DaytonaProcessExecutionTimeoutError' ||
    name === 'TimeoutError' ||
    statusCode === 408 ||
    statusCode === 504 ||
    code === 'PROCESS_EXECUTION_TIMEOUT'
  ) {
    return new Error(`cloud_executor_timeout: ${cleanMessage || 'daytona operation timed out'}`);
  }

  return new Error(`cloud_executor_failed: ${cleanMessage || 'unknown daytona error'}`);
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'aborted');
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      promise.catch(() => undefined);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Self-contained Node ESM coding agent uploaded into the ephemeral Daytona
 * sandbox when no custom `NEEKO_DAYTONA_AGENT_CMD` is configured.
 *
 * Enforces workspace path jailing inside `/tmp/neeko-work/repo`, exposes only
 * safe read/edit/write/grep/find/ls tools (NO bash), tracks usage & budget,
 * and rejects length/content_filter/error turns.
 */
export const CLOUD_CODING_AGENT_SCRIPT = `'use strict';
import fs from 'node:fs';
import path from 'node:path';

const REPO_DIR = fs.realpathSync(process.env.NEEKO_CLOUD_REPO_DIR || ${JSON.stringify(REMOTE_REPO_DIR)});
const PROMPT_PATH = process.env.NEEKO_CLOUD_PROMPT_PATH || ${JSON.stringify(REMOTE_PROMPT_PATH)};
const RESULT_PATH = process.env.NEEKO_CLOUD_RESULT_PATH || ${JSON.stringify(REMOTE_RESULT_PATH)};

const baseUrl = (process.env.MODEL_BASE_URL || '').trim().replace(/\\/+$/, '');
const modelId = (process.env.MODEL_ID || '').trim();
const apiKeyEnv = (process.env.MODEL_API_KEY_ENV || 'OPENAI_API_KEY').trim();
const apiKey = (process.env[apiKeyEnv] || '').trim();
const maxTokens = Math.max(1, Number.parseInt(process.env.MODEL_MAX_TOKENS || '4096', 10) || 4096);
const budgetUsd = Number(process.env.MODEL_BUDGET_USD || '1');
const inputPrice = Number(process.env.MODEL_INPUT_PRICE || '1');
const outputPrice = Number(process.env.MODEL_OUTPUT_PRICE || '2');
const budgetUsdMicros = Math.floor(budgetUsd * 1e6);
const maxTurns = Math.max(1, Math.min(48, Number.parseInt(process.env.MODEL_MAX_TURNS || '24', 10) || 24));

function writeResult(obj) {
  fs.writeFileSync(RESULT_PATH, JSON.stringify(obj, null, 2), 'utf8');
}

function jailPath(relInput, { allowMissing = false } = {}) {
  const rel = typeof relInput === 'string' && relInput.trim().length > 0 ? relInput.trim() : '.';
  if (path.isAbsolute(rel) || rel.includes('\\0')) {
    throw new Error('path must be relative to repository root');
  }
  const candidate = path.resolve(REPO_DIR, rel);
  const relative = path.relative(REPO_DIR, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('path escapes repository root');
  }
  const parts = relative.split(path.sep).filter(Boolean);
  if (parts.some((part) => part === '.git')) {
    throw new Error('access to .git is forbidden');
  }
  let cursor = REPO_DIR;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (!fs.existsSync(cursor)) {
      if (!allowMissing) throw new Error('path not found: ' + rel);
      break;
    }
    const st = fs.lstatSync(cursor);
    if (st.isSymbolicLink()) throw new Error('symlinks are forbidden');
    const real = fs.realpathSync(cursor);
    if (real !== REPO_DIR && !real.startsWith(REPO_DIR + path.sep)) {
      throw new Error('resolved path escapes repository root');
    }
  }
  return candidate;
}

function walkFiles(dir, out, limit = 500) {
  if (out.length >= limit) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= limit) return;
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out, limit);
    else if (entry.isFile()) out.push(path.relative(REPO_DIR, full));
  }
}

const TOOLS = [
  { type: 'function', function: { name: 'ls', description: 'List directory entries inside repo', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
  { type: 'function', function: { name: 'find', description: 'Find files by substring inside repo', parameters: { type: 'object', properties: { path: { type: 'string' }, pattern: { type: 'string' } } } } },
  { type: 'function', function: { name: 'grep', description: 'Search text pattern in files inside repo', parameters: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' } }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'read', description: 'Read UTF-8 text file inside repo', parameters: { type: 'object', properties: { path: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write', description: 'Create or overwrite UTF-8 text file inside repo', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'edit', description: 'Replace exact oldText with newText in a repo file', parameters: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['path', 'oldText', 'newText'] } } },
];

function runTool(name, args) {
  if (name === 'ls') {
    const dir = jailPath(args.path || '.');
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && !e.isSymbolicLink())
      .map((e) => e.name + (e.isDirectory() ? '/' : ''))
      .slice(0, 200)
      .join('\\n') || '(empty)';
  }
  if (name === 'find') {
    const base = jailPath(args.path || '.');
    const files = [];
    walkFiles(base, files, 500);
    const pat = typeof args.pattern === 'string' ? args.pattern.trim() : '';
    const matched = pat ? files.filter((f) => f.includes(pat)) : files;
    return matched.slice(0, 200).join('\\n') || '(no matches)';
  }
  if (name === 'grep') {
    const pat = typeof args.pattern === 'string' ? args.pattern : '';
    if (!pat) throw new Error('pattern is required');
    const base = jailPath(args.path || '.');
    const files = fs.statSync(base).isFile() ? [path.relative(REPO_DIR, base)] : [];
    if (!files.length) walkFiles(base, files, 400);
    const hits = [];
    for (const rel of files) {
      if (hits.length >= 100) break;
      const full = path.join(REPO_DIR, rel);
      const stat = fs.statSync(full);
      if (stat.size > 512 * 1024) continue;
      const content = fs.readFileSync(full, 'utf8');
      if (content.includes('\\0')) continue;
      const lines = content.split(/\\r?\\n/);
      for (let i = 0; i < lines.length && hits.length < 100; i += 1) {
        if (lines[i].includes(pat)) hits.push(rel + ':' + (i + 1) + ': ' + lines[i].slice(0, 200));
      }
    }
    return hits.join('\\n') || '(no matches)';
  }
  if (name === 'read') {
    const file = jailPath(args.path);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (stat.size > 512 * 1024) throw new Error('file exceeds 512 KiB read limit');
    const lines = fs.readFileSync(file, 'utf8').split('\\n');
    const start = Math.max(1, Number(args.startLine || 1));
    const end = Math.min(lines.length, Number(args.endLine || lines.length));
    return lines.slice(start - 1, end).join('\\n').slice(0, 64 * 1024);
  }
  if (name === 'write') {
    if (typeof args.content !== 'string') throw new Error('content must be a string');
    const file = jailPath(args.path, { allowMissing: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, args.content, 'utf8');
    return 'wrote ' + args.path;
  }
  if (name === 'edit') {
    if (typeof args.oldText !== 'string' || typeof args.newText !== 'string') {
      throw new Error('oldText and newText must be strings');
    }
    const file = jailPath(args.path);
    const raw = fs.readFileSync(file, 'utf8');
    const idx = raw.indexOf(args.oldText);
    if (idx === -1) throw new Error('oldText not found in file');
    const updated = raw.slice(0, idx) + args.newText + raw.slice(idx + args.oldText.length);
    fs.writeFileSync(file, updated, 'utf8');
    return 'edited ' + args.path;
  }
  throw new Error('unsupported tool: ' + name);
}

let inputTokens = 0;
let outputTokens = 0;
let costUsdMicros = 0;

async function main() {
  if (!baseUrl || !modelId) {
    writeResult({ ok: false, error: 'daytona_model_base_url_required', usage: { inputTokens, outputTokens, costUsdMicros } });
    process.exit(1);
  }
  const prompt = fs.readFileSync(PROMPT_PATH, 'utf8');
  const messages = [
    {
      role: 'system',
      content: 'You are an isolated coding agent editing a repository copy. Use only the provided file tools. When finished, reply with a concise summary of your edits.',
    },
    { role: 'user', content: prompt },
  ];

  for (let turn = 0; turn < maxTurns; turn += 1) {
    if (costUsdMicros >= budgetUsdMicros) {
      writeResult({ ok: false, error: 'budget_exceeded', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const response = await fetch(baseUrl + '/chat/completions', {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify({
        model: modelId,
        messages,
        tools: TOOLS,
        max_tokens: maxTokens,
        stream: false,
      }),
    });
    if (!response.ok) {
      const errCode = response.status === 402 ? 'budget_exceeded' : response.status === 429 ? 'cloud_quota_exhausted' : 'cloud_executor_failed';
      writeResult({ ok: false, error: errCode + ': model HTTP ' + response.status, statusCode: response.status, usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    const data = await response.json();
    const u = data && typeof data === 'object' ? data.usage : null;
    if (!u || !Number.isSafeInteger(u.prompt_tokens) || u.prompt_tokens <= 0 || !Number.isSafeInteger(u.completion_tokens) || u.completion_tokens < 0) {
      writeResult({ ok: false, error: 'cloud_executor_failed: meter_missing_usage', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    inputTokens += u.prompt_tokens;
    outputTokens += u.completion_tokens;
    costUsdMicros = Math.max(1, Math.round(inputTokens * inputPrice + outputTokens * outputPrice));
    if (costUsdMicros >= budgetUsdMicros) {
      writeResult({ ok: false, error: 'budget_exceeded', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    const choice = Array.isArray(data.choices) && data.choices.length === 1 ? data.choices[0] : null;
    if (!choice || !choice.message) {
      writeResult({ ok: false, error: 'cloud_executor_failed: model_invalid_choice', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    const finish = choice.finish_reason;
    if (finish === 'length') {
      writeResult({ ok: false, error: 'cloud_executor_failed: model_response_truncated', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    if (finish === 'content_filter') {
      writeResult({ ok: false, error: 'cloud_executor_failed: model_content_filtered', usage: { inputTokens, outputTokens, costUsdMicros } });
      process.exit(2);
    }
    const msg = choice.message;
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    messages.push({
      role: 'assistant',
      content: typeof msg.content === 'string' ? msg.content : null,
      ...(calls.length > 0 ? { tool_calls: calls } : {}),
    });
    if (finish === 'tool_calls' && calls.length > 0) {
      for (const call of calls) {
        let output;
        try {
          const parsedArgs = JSON.parse(call.function.arguments || '{}');
          output = runTool(call.function.name, parsedArgs);
        } catch (err) {
          output = 'ERROR: ' + (err instanceof Error ? err.message : String(err));
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(output) });
      }
      continue;
    }
    if (finish === 'stop') {
      const summary = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!summary) {
        writeResult({ ok: false, error: 'cloud_executor_failed: missing_summary', usage: { inputTokens, outputTokens, costUsdMicros } });
        process.exit(2);
      }
      writeResult({ ok: true, summary: summary.slice(-4000), usage: { inputTokens, outputTokens, costUsdMicros } });
      return;
    }
    writeResult({ ok: false, error: 'cloud_executor_failed: unexpected_finish_' + String(finish), usage: { inputTokens, outputTokens, costUsdMicros } });
    process.exit(2);
  }
  writeResult({ ok: false, error: 'cloud_executor_failed: max_turns_exceeded', usage: { inputTokens, outputTokens, costUsdMicros } });
  process.exit(2);
}

main().catch((err) => {
  writeResult({ ok: false, error: 'cloud_executor_failed: ' + (err instanceof Error ? err.message : String(err)), usage: { inputTokens, outputTokens, costUsdMicros } });
  process.exit(1);
});
`;

interface ParsedRemoteResult {
  readonly ok?: boolean;
  readonly error?: string;
  readonly statusCode?: number;
  readonly summary?: string;
  readonly usage?: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly costUsdMicros?: number;
  };
}

function parseRemoteResult(raw: Buffer): ParsedRemoteResult | null {
  if (raw.length === 0 || raw.length > MAX_RESULT_JSON_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as ParsedRemoteResult;
  } catch {
    return null;
  }
}

function normalizeUsage(
  raw: ParsedRemoteResult['usage'] | undefined,
  pricing: { readonly input: number; readonly output: number },
): DurableSessionUsage {
  const inputTokens =
    typeof raw?.inputTokens === 'number' && Number.isSafeInteger(raw.inputTokens) && raw.inputTokens >= 0
      ? raw.inputTokens
      : 0;
  const outputTokens =
    typeof raw?.outputTokens === 'number' && Number.isSafeInteger(raw.outputTokens) && raw.outputTokens >= 0
      ? raw.outputTokens
      : 0;
  const computedCost =
    inputTokens > 0 || outputTokens > 0
      ? Math.max(1, Math.round(inputTokens * pricing.input + outputTokens * pricing.output))
      : 0;
  const reportedCost =
    typeof raw?.costUsdMicros === 'number' &&
    Number.isSafeInteger(raw.costUsdMicros) &&
    raw.costUsdMicros >= 0
      ? raw.costUsdMicros
      : 0;
  return {
    inputTokens,
    outputTokens,
    costUsdMicros: Math.max(computedCost, reportedCost),
  };
}

/**
 * Create a live `DaytonaClientAdapter` backed by `@daytonaio/sdk@0.242.0`.
 * Lazy-loaded so `NEEKO_CODING_EXECUTOR=local` never loads Daytona SDK or its
 * transitive dependencies into memory.
 */
export async function createRealDaytonaClient(options: {
  readonly apiKey: string;
  readonly apiUrl?: string;
  readonly target?: string;
}): Promise<DaytonaClientAdapter> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    throw new Error('daytona_not_configured');
  }
  const sdk = await import('@daytonaio/sdk');
  const daytona = new sdk.Daytona({
    apiKey,
    ...(options.apiUrl?.trim() ? { apiUrl: options.apiUrl.trim() } : {}),
    ...(options.target?.trim() ? { target: options.target.trim() } : {}),
    otelEnabled: false,
  });

  type RawSandbox = Awaited<ReturnType<typeof daytona.create>>;
  const rawHandles = new WeakMap<DaytonaSandboxHandle, RawSandbox>();

  const wrapSandbox = (sandbox: RawSandbox): DaytonaSandboxHandle => {
    const handle: DaytonaSandboxHandle = {
      id: sandbox.id,
      async executeCommand(command, opts) {
        const res = await sandbox.process.executeCommand(
          command,
          opts?.cwd,
          opts?.env,
          opts?.timeoutSec,
        );
        return {
          exitCode: res.exitCode,
          stdout: res.artifacts?.stdout ?? res.result ?? '',
        };
      },
      async uploadFile(content, remotePath, timeoutSec) {
        await sandbox.fs.uploadFile(content, remotePath, timeoutSec);
      },
      async downloadFile(remotePath, timeoutSec) {
        return sandbox.fs.downloadFile(remotePath, timeoutSec);
      },
      async getFileSize(remotePath) {
        const info = await sandbox.fs.getFileDetails(remotePath);
        return info.size;
      },
    };
    rawHandles.set(handle, sandbox);
    return handle;
  };

  return {
    async create(params, opts) {
      // CRITICAL (Daytona Tier 1/2): NEVER pass domainAllowList / networkAllowList /
      // networkBlockAll unless explicitly opted in for Tier 3+.
      const sdkParams: CreateSandboxFromSnapshotParams = {
        ephemeral: true,
        ttlMinutes: params.ttlMinutes,
        ...(params.autoStopInterval !== undefined
          ? { autoStopInterval: params.autoStopInterval }
          : {}),
        ...(params.language ? { language: params.language } : {}),
        ...(params.snapshot ? { snapshot: params.snapshot } : {}),
        ...(params.target ? { target: params.target } : {}),
        ...(params.envVars && Object.keys(params.envVars).length > 0
          ? { envVars: params.envVars }
          : {}),
        ...(params.labels && Object.keys(params.labels).length > 0
          ? { labels: params.labels }
          : {}),
        ...(params.secrets && Object.keys(params.secrets).length > 0
          ? { secrets: params.secrets }
          : {}),
        ...(params.domainAllowList?.trim()
          ? { domainAllowList: params.domainAllowList.trim() }
          : {}),
      };
      const sandbox = await daytona.create(sdkParams, {
        ...(opts?.timeoutSec !== undefined ? { timeout: opts.timeoutSec } : {}),
      });
      return wrapSandbox(sandbox);
    },
    async get(sandboxId) {
      const sandbox = await daytona.get(sandboxId);
      return wrapSandbox(sandbox);
    },
    async delete(handle, opts) {
      const raw = rawHandles.get(handle) ?? (await daytona.get(handle.id));
      await daytona.delete(
        raw,
        opts?.timeoutSec ?? DEFAULT_DELETE_TIMEOUT_SEC,
        opts?.wait ?? true,
      );
    },
    async list() {
      const items: Array<{ readonly id: string }> = [];
      for await (const item of daytona.list()) {
        items.push({ id: item.id });
      }
      return items;
    },
  };
}

/**
 * Ephemeral Daytona Cloud coding executor.
 *
 * Security & lifecycle invariants:
 * - Always creates ephemeral sandboxes (`ephemeral: true`, bounded `ttlMinutes`).
 * - Never sends `domainAllowList` by default (avoids Tier 1/2 HTTP 400).
 * - Never leaks control-plane secrets, `NEEKO_RESEARCH_TOKEN`, or local private dirs.
 * - Supports Daytona Org Secrets transparent injection + configurable model gateway URL.
 * - Verifies exact `baseSha` checkout inside sandbox before editing.
 * - Rejects empty or `> 2 MiB` diffs before downloading.
 * - ALWAYS destroys sandbox in `finally` (including `DaytonaTimeoutError.sandboxId`
 *   and late-resolving `create()` after abort) BEFORE returning control for local
 *   air-gapped `coding-verifier` verification or `DeferredApproval`.
 * - Strictly NO silent fallback to `local` on runtime failure.
 */
export class DaytonaCodingExecutor implements CodingExecutor {
  public readonly kind: CodingExecutorMode = 'daytona';
  private readonly config: DaytonaExecutorConfig;
  private clientPromise?: Promise<DaytonaClientAdapter>;

  constructor(config: DaytonaExecutorConfig) {
    this.config = config;
  }

  private getSecretsToScrub(): string[] {
    const out: string[] = [];
    if (this.config.apiKey?.trim()) out.push(this.config.apiKey.trim());
    if (this.config.modelApiKey?.trim()) out.push(this.config.modelApiKey.trim());
    return out;
  }

  private async getClient(): Promise<DaytonaClientAdapter> {
    if (this.config.client) return this.config.client;
    if (!this.config.apiKey?.trim()) {
      throw new Error('daytona_not_configured');
    }
    if (!this.clientPromise) {
      const factory = this.config.createClient ?? createRealDaytonaClient;
      const pending: Promise<DaytonaClientAdapter> = factory({
        apiKey: this.config.apiKey.trim(),
        apiUrl: this.config.apiUrl,
        target: this.config.target,
      }).catch((err: unknown) => {
        if (this.clientPromise === pending) {
          this.clientPromise = undefined;
        }
        throw err;
      });
      this.clientPromise = pending;
    }
    return this.clientPromise;
  }

  private async safeDeleteHandle(
    client: DaytonaClientAdapter,
    handle: DaytonaSandboxHandle,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await client.delete(handle, { timeoutSec: DEFAULT_DELETE_TIMEOUT_SEC, wait: true });
        return;
      } catch (err) {
        if (isNotFoundError(err)) return;
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          continue;
        }
        const detail = redactDaytonaText(
          err instanceof Error ? err.message : String(err),
          this.getSecretsToScrub(),
        );
        this.config.onLog?.(
          `[daytona-executor] warning: failed to delete sandbox ${handle.id}: ${detail}`,
        );
      }
    }
  }

  private async safeDeleteById(client: DaytonaClientAdapter, sandboxId: string): Promise<void> {
    try {
      const handle = await client.get(sandboxId);
      await this.safeDeleteHandle(client, handle);
    } catch (err) {
      if (isNotFoundError(err)) return;
      const detail = redactDaytonaText(
        err instanceof Error ? err.message : String(err),
        this.getSecretsToScrub(),
      );
      this.config.onLog?.(
        `[daytona-executor] warning: failed to lookup/delete sandbox ${sandboxId}: ${detail}`,
      );
    }
  }

  public async execute(req: CodingExecutorRequest): Promise<CodingExecutorResult> {
    const scrubSecrets = this.getSecretsToScrub();
    if (req.executionOptions?.requiresResearch === true) {
      throw new Error('cloud_research_not_supported');
    }
    if (req.executionOptions?.executor === 'local' || req.executionOptions?.isolation === 'local') {
      throw new Error('local_executor_disabled');
    }
    if (!SHA_RE.test(req.baseSha)) {
      throw new Error('cloud_executor_failed: invalid baseSha');
    }

    const rawRepoUrl = req.executionOptions?.repoUrl?.trim() || this.config.repoUrl?.trim() || '';
    if (!rawRepoUrl) {
      throw new Error('daytona_repo_url_required');
    }
    const repoUrl = validateRemoteRepoUrl(rawRepoUrl, {
      allowUnsafeForTest: this.config.allowUnsafeRepoUrlForTest,
    });

    const hasCustomAgentCmd = Boolean(this.config.agentCommand?.trim());
    if (!hasCustomAgentCmd && !this.config.modelBaseUrl?.trim()) {
      throw new Error('daytona_model_base_url_required');
    }

    const pricing = this.config.pricing ?? { input: 1, output: 2 };
    const maxTokens = this.config.maxTokens ?? 4_096;
    const modelId = this.config.modelId?.trim() || 'gpt-4o-mini';

    const { envVars, secrets } = buildDaytonaSandboxEnvAndSecrets(this.config, {
      budgetUsd: req.budgetUsd,
      pricing,
      maxTokens,
      modelId,
    });

    const ttlMinutes = clampDaytonaTtlMinutes(this.config.ttlMinutes);
    const domainAllowList = this.config.domainAllowList?.trim() || undefined;
    const createParams: DaytonaSandboxCreateParams = {
      language: this.config.language?.trim() || 'typescript',
      ...(this.config.snapshot?.trim() ? { snapshot: this.config.snapshot.trim() } : {}),
      ...(this.config.target?.trim() ? { target: this.config.target.trim() } : {}),
      ephemeral: true,
      ttlMinutes,
      autoStopInterval: Math.min(ttlMinutes, DEFAULT_TTL_MINUTES),
      envVars,
      labels: {
        'neeko.managed': 'true',
        'neeko.job_id': req.jobId,
      },
      ...(secrets ? { secrets } : {}),
      ...(domainAllowList ? { domainAllowList } : {}),
    };

    const execTimeoutSec = Math.max(10, Math.min(ttlMinutes * 60, Math.ceil(req.timeoutMs / 1000)));
    const createTimeoutSec = Math.min(DEFAULT_CREATE_TIMEOUT_SEC, execTimeoutSec);

    let client: DaytonaClientAdapter | undefined;
    let sandbox: DaytonaSandboxHandle | undefined;
    let timedOutSandboxId: string | undefined;
    let abortedDuringCreate = req.signal.aborted;
    let cleanedUp = false;
    const onAbortDuringCreate = (): void => {
      if (!sandbox) abortedDuringCreate = true;
    };
    req.signal.addEventListener('abort', onAbortDuringCreate, { once: true });

    const cleanupOnce = async (): Promise<void> => {
      if (cleanedUp || !client) return;
      cleanedUp = true;
      if (sandbox) {
        await this.safeDeleteHandle(client, sandbox);
      } else if (timedOutSandboxId) {
        await this.safeDeleteById(client, timedOutSandboxId);
      }
    };

    try {
      req.signal.throwIfAborted();
      client = await this.getClient();
      const activeClient = client;
      req.signal.throwIfAborted();
      req.onProgress('正在创建 Daytona 临时云端沙箱');

      const createPromise = activeClient.create(createParams, { timeoutSec: createTimeoutSec });
      const guardedCreate = createPromise.then(
        (created) => {
          if (abortedDuringCreate) {
            void this.safeDeleteHandle(activeClient, created);
          }
          return created;
        },
        (err: unknown) => {
          const maybeId = extractDaytonaTimeoutSandboxId(err);
          if (maybeId) {
            timedOutSandboxId = maybeId;
            if (abortedDuringCreate) {
              void this.safeDeleteById(activeClient, maybeId);
            }
          }
          throw err;
        },
      );
      try {
        sandbox = await raceAbort(guardedCreate, req.signal);
      } catch (err) {
        if (req.signal.aborted && !sandbox) {
          abortedDuringCreate = true;
        }
        throw err;
      } finally {
        req.signal.removeEventListener('abort', onAbortDuringCreate);
      }

      req.signal.throwIfAborted();
      req.onProgress('Daytona 沙箱已就绪，正在拉取基线提交');

      // Clone remote repo, pin exact baseSha, verify HEAD, and strip origin remote.
      const cloneCmd = [
        `rm -rf ${shellQuote(REMOTE_WORK_DIR)} && mkdir -p ${shellQuote(REMOTE_HOOKS_DIR)}`,
        `GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null ` +
          `git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} clone --no-recurse-submodules --no-tags -- ${shellQuote(repoUrl)} ${shellQuote(REMOTE_REPO_DIR)}`,
        `cd ${shellQuote(REMOTE_REPO_DIR)}`,
        `(GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} checkout --no-recurse-submodules --detach ${shellQuote(req.baseSha)} ` +
          `|| (GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} fetch --depth=1 --no-tags origin ${shellQuote(req.baseSha)} ` +
          `&& GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} checkout --no-recurse-submodules --detach ${shellQuote(req.baseSha)}))`,
        `HEAD_SHA=$(GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git rev-parse --verify 'HEAD^{commit}')`,
        `if [ "$HEAD_SHA" != ${shellQuote(req.baseSha)} ]; then echo "base_sha_mismatch:$HEAD_SHA" >&2; exit 2; fi`,
        `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git remote remove origin`,
        `printf '%s' "$HEAD_SHA"`,
      ].join(' && ');

      const cloneRes = await raceAbort(
        sandbox.executeCommand(cloneCmd, { timeoutSec: Math.min(180, execTimeoutSec) }),
        req.signal,
      );
      if (cloneRes.exitCode !== 0) {
        throw new Error(
          `cloud_executor_failed: git clone/baseSha checkout failed (exit ${cloneRes.exitCode}): ${cloneRes.stdout.slice(-400)}`,
        );
      }
      const checkedOutSha = cloneRes.stdout.trim().split(/\s+/).at(-1) ?? '';
      if (checkedOutSha !== req.baseSha) {
        throw new Error(`cloud_executor_failed: baseSha verification mismatch (${checkedOutSha})`);
      }

      req.signal.throwIfAborted();
      await raceAbort(
        sandbox.uploadFile(Buffer.from(req.prompt, 'utf8'), REMOTE_PROMPT_PATH, 30),
        req.signal,
      );

      let agentCmd: string;
      if (hasCustomAgentCmd) {
        agentCmd = this.config.agentCommand!.trim();
      } else {
        await raceAbort(
          sandbox.uploadFile(Buffer.from(CLOUD_CODING_AGENT_SCRIPT, 'utf8'), REMOTE_AGENT_PATH, 30),
          req.signal,
        );
        agentCmd = `node ${shellQuote(REMOTE_AGENT_PATH)}`;
      }

      req.onProgress('Daytona 云端沙箱正在编辑代码');
      const agentRes = await raceAbort(
        sandbox.executeCommand(agentCmd, {
          cwd: REMOTE_REPO_DIR,
          timeoutSec: execTimeoutSec,
        }),
        req.signal,
      );

      req.signal.throwIfAborted();
      let remoteResult: ParsedRemoteResult | null = null;
      try {
        const rawResult = await raceAbort(
          sandbox.downloadFile(REMOTE_RESULT_PATH, 30),
          req.signal,
        );
        remoteResult = parseRemoteResult(rawResult);
      } catch {
        // Custom agent commands may omit result.json and rely on stdout summary.
      }

      const usage = normalizeUsage(remoteResult?.usage, pricing);
      if (usage.inputTokens > 0 || usage.outputTokens > 0 || usage.costUsdMicros > 0) {
        req.onUsage(usage);
      }

      const budgetUsdMicros = Math.floor(req.budgetUsd * 1e6);
      if (usage.costUsdMicros >= budgetUsdMicros) {
        throw new Error('budget_exceeded');
      }

      if (remoteResult && remoteResult.ok === false) {
        const remoteErr = remoteResult.error || 'cloud_executor_failed';
        const statusErr = new Error(remoteErr) as Error & { statusCode?: number };
        if (typeof remoteResult.statusCode === 'number') {
          statusErr.statusCode = remoteResult.statusCode;
        }
        throw statusErr;
      }

      if (agentRes.exitCode !== 0) {
        throw new Error(
          `cloud_executor_failed: agent exited with code ${agentRes.exitCode}: ${agentRes.stdout.slice(-400)}`,
        );
      }

      if (!hasCustomAgentCmd) {
        if (!remoteResult || remoteResult.ok !== true || usage.inputTokens <= 0) {
          throw new Error('cloud_executor_failed: meter_missing_usage');
        }
      }

      req.signal.throwIfAborted();
      req.onProgress('正在导出 Daytona 补丁并校验体积');

      const diffCmd = [
        `cd ${shellQuote(REMOTE_REPO_DIR)}`,
        `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} add -A`,
        `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=${shellQuote(REMOTE_HOOKS_DIR)} diff --cached --no-renames --no-ext-diff --no-textconv --binary --full-index ${shellQuote(req.baseSha)} -- > ${shellQuote(REMOTE_PATCH_PATH)}`,
        `wc -c < ${shellQuote(REMOTE_PATCH_PATH)}`,
      ].join(' && ');

      const diffRes = await raceAbort(
        sandbox.executeCommand(diffCmd, { timeoutSec: Math.min(120, execTimeoutSec) }),
        req.signal,
      );
      if (diffRes.exitCode !== 0) {
        throw new Error(
          `cloud_executor_failed: git diff export failed (exit ${diffRes.exitCode}): ${diffRes.stdout.slice(-400)}`,
        );
      }

      const sizeToken = diffRes.stdout.trim().split(/\s+/).at(-1) ?? '';
      let remotePatchSize = /^\d+$/.test(sizeToken) ? Number.parseInt(sizeToken, 10) : Number.NaN;
      if (!Number.isFinite(remotePatchSize) && sandbox.getFileSize) {
        remotePatchSize = await raceAbort(sandbox.getFileSize(REMOTE_PATCH_PATH), req.signal);
      }
      if (Number.isFinite(remotePatchSize)) {
        if (remotePatchSize === 0) {
          throw new Error('empty_coding_patch');
        }
        if (remotePatchSize > MAX_CODING_PATCH_BYTES) {
          throw new Error('coding_patch_too_large');
        }
      }

      const patch = await raceAbort(sandbox.downloadFile(REMOTE_PATCH_PATH, 60), req.signal);
      if (patch.length === 0) {
        throw new Error('empty_coding_patch');
      }
      if (patch.length > MAX_CODING_PATCH_BYTES) {
        throw new Error('coding_patch_too_large');
      }
      assertSafeUnifiedPatch(patch);

      const rawSummary = (remoteResult?.summary ?? agentRes.stdout ?? '').trim();
      const summary = redactDaytonaText(
        rawSummary || 'Daytona 云端补丁已生成',
        scrubSecrets,
      ).slice(-MAX_SUMMARY_CHARS);

      return {
        summary,
        usage,
        sources: [],
        executor: 'daytona',
        routeReason: 'daytona_mode',
        patch,
      };
    } catch (err) {
      throw classifyDaytonaError(err, req.signal, scrubSecrets);
    } finally {
      req.signal.removeEventListener('abort', onAbortDuringCreate);
      // CRITICAL: ALWAYS destroy remote Daytona sandbox BEFORE returning control
      // for local air-gapped coding-verifier verification or DeferredApproval!
      await cleanupOnce();
    }
  }
}
