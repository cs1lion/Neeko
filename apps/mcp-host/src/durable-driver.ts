import './sqlite-warning.js';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type {
  Api,
  AssistantMessage,
  Model,
  ProviderStreams,
  SimpleStreamOptions,
  StreamOptions,
  ToolCall,
  TranscriptContext,
  Usage,
} from '@earendil-works/pi-ai';
import { createModels, createProvider, type Models } from '@earendil-works/pi-ai/models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import { validateToolCall } from '@earendil-works/pi-ai/utils/validation';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  MemoryStorage,
  section,
  ToolTask,
  type Conversation,
  type ConversationId,
  type Extension,
  type PromptSection,
  type Storage,
  type Submission,
  type SubmissionId,
  type TaskId,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createToolSearchExtension } from '@earendil-works/pi-durable/tool-search';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { bool, obj, opt, str } from '@earendil-works/pi-schema';
import type {
  ApprovalRiskLevel,
  ExecutionGitReceipt,
  ExecutionVerificationProfile,
  ExecutionVerificationReceipt,
  RemoteTaskArtifactRef,
} from '@neeko/protocol';
import { z } from 'zod';
import { isDeniedChildEnvName, sanitizeChildEnv } from './coding-runner.js';
import { collectExecutionGitReceipt } from './git-receipt.js';
import {
  runExecutionVerification,
  type RunExecutionVerificationInput,
} from './verification-runner.js';

const execFileAsync = promisify(execFile);
const requireNodeBuiltin = createRequire(import.meta.url);

export function openDriverIndexDb(dbPath: string): DatabaseSync {
  const sqliteModule = requireNodeBuiltin('node:sqlite') as typeof import('node:sqlite');
  return new sqliteModule.DatabaseSync(dbPath);
}

const WINDOWS_EXEC_ENV_ALLOWLIST = [
  'SYSTEMROOT',
  'SystemRoot',
  'COMSPEC',
  'ComSpec',
  'PATHEXT',
  'WINDIR',
  'USERPROFILE',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'APPDATA',
  'LOCALAPPDATA',
  'Path',
] as const;

export function buildSanitizedSandboxEnv(
  source: NodeJS.ProcessEnv = process.env,
  extraAllowedNames: readonly string[] = [],
): Record<string, string> {
  const platformExtras = process.platform === 'win32' ? WINDOWS_EXEC_ENV_ALLOWLIST : [];
  const clean = sanitizeChildEnv(source, [...platformExtras, ...extraAllowedNames]);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(clean)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

/**
 * `NodeExecutionEnv` subclass that prevents shell/tool subprocesses from
 * inheriting raw `process.env` (notably `NEEKO_SANDBOX_WORKER_TOKEN` and any
 * control-plane secrets). Forces `inheritEnv: false` and rebuilds the child
 * environment exclusively from `sanitizeChildEnv(...)`.
 */
export class SanitizedNodeExecutionEnv extends NodeExecutionEnv {
  private readonly envAllowlist: readonly string[];

  constructor(
    options: ConstructorParameters<typeof NodeExecutionEnv>[0] & {
      readonly envAllowlist?: readonly string[];
    },
  ) {
    const { envAllowlist = [], ...nodeEnvOpts } = options;
    super(nodeEnvOpts);
    this.envAllowlist = envAllowlist;
  }

  override exec(
    command: Parameters<NodeExecutionEnv['exec']>[0],
    options: Parameters<NodeExecutionEnv['exec']>[1],
    context: Parameters<NodeExecutionEnv['exec']>[2],
  ): ReturnType<NodeExecutionEnv['exec']> {
    const mergedEnv: Record<string, string> =
      options?.inheritEnv === false
        ? {}
        : buildSanitizedSandboxEnv(process.env, this.envAllowlist);
    if (options?.env) {
      for (const [key, value] of Object.entries(options.env)) {
        if (!isDeniedChildEnvName(key)) {
          mergedEnv[key] = value;
        }
      }
    }
    return super.exec(
      command,
      {
        ...(options ?? {}),
        inheritEnv: false,
        env: mergedEnv,
      },
      context,
    );
  }
}

export type DurableSessionRole = 'coding' | 'research' | 'self_dev';
export type DurableWorkspaceMode = 'dir' | 'git_worktree';
export type DurableSessionStatus =
  | 'running'
  | 'waiting_approval'
  | 'waiting_input'
  | 'idle'
  | 'exited'
  | 'failed'
  | 'cancelled';

export interface DurablePendingApproval {
  readonly approvalId: string;
  readonly actionType: string;
  readonly target: string;
  readonly summary: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly taskId?: string;
  readonly signalKey?: string;
}

/** R2-NEW-16: hydrate zero, one, or multiple pending approval slots (legacy single object supported). */
export function parsePendingApprovals(raw: string | null): DurablePendingApproval[] {
  if (!raw) return [];
  const parsed = parseJsonSafe<DurablePendingApproval | DurablePendingApproval[] | null>(raw, null);
  const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return list.filter(
    (entry): entry is DurablePendingApproval =>
      entry !== null &&
      typeof entry === 'object' &&
      typeof entry.approvalId === 'string' &&
      entry.approvalId.length > 0,
  );
}

export interface DurableSessionUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsdMicros: number;
}

export interface DurableSessionStartRequest {
  readonly sessionId: string;
  readonly requestId?: string;
  readonly prompt: string;
  readonly role?: DurableSessionRole;
  readonly workspaceMode?: DurableWorkspaceMode;
  readonly verificationProfile?: ExecutionVerificationProfile;
  readonly timeoutMs?: number;
  readonly budgetUsd?: number;
  readonly executor?: 'local' | 'daytona';
  readonly isolation?: 'local' | 'cloud';
  readonly repoUrl?: string;
  readonly requiresResearch?: boolean;
}

export interface DurableSessionSnapshot {
  readonly sessionId: string;
  readonly status: DurableSessionStatus;
  readonly role: DurableSessionRole;
  readonly workspaceMode: DurableWorkspaceMode;
  /** Host-local worktree (or dir) path; exposed so the control plane can prove isolation. */
  readonly workspaceDir: string;
  /** Actual branch created for `git_worktree` sessions, null for `dir` mode. */
  readonly worktreeBranch: string | null;
  /** Initial HEAD commit recorded when `git_worktree` was created (P0-B4a). */
  readonly worktreeBaseCommit?: string | null;
  /** Authoritative execution-domain Git receipt captured before clean exit (P0-B4a). */
  readonly gitReceipt?: ExecutionGitReceipt | null;
  /** Verification profile requested for this session (P0-B4b). */
  readonly verificationProfile?: ExecutionVerificationProfile | null;
  /** Authoritative execution-domain deterministic verification receipt (P0-B4b). */
  readonly verificationReceipt?: ExecutionVerificationReceipt | null;
  readonly tail: string;
  readonly summary: string;
  readonly artifactRefs: readonly RemoteTaskArtifactRef[];
  readonly pendingApproval: DurablePendingApproval | null;
  /** R2-NEW-16: every concurrent per-call approval slot in arrival order. */
  readonly pendingApprovals?: readonly DurablePendingApproval[];
  readonly usage: DurableSessionUsage;
  readonly exitCode: number | null;
  readonly error?: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly endedAt: string | null;
}

export interface DurableSessionDriver {
  init?(): Promise<void>;
  getActiveSessionCount?(): number;
  startSession(req: DurableSessionStartRequest): Promise<DurableSessionSnapshot>;
  getSession(sessionId: string): Promise<DurableSessionSnapshot | null>;
  sendMessage(
    sessionId: string,
    instruction: string,
    mode: 'steer' | 'followup' | 'reply_input',
  ): Promise<boolean>;
  deliverApprovalSignal(
    sessionId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
  ): Promise<boolean>;
  cancelSession(sessionId: string): Promise<DurableSessionSnapshot | null>;
  close(): Promise<void>;
}

const TAIL_MAX_CHARS = 8_000;
const APPROVAL_WAIT_MS = 24 * 60 * 60 * 1000;

export const OwnerApprovalSignal = defineSignal({
  name: 'neeko.owner_approval',
  version: 1,
  schema: obj({
    allow: bool(),
    reason: opt(str()),
  }),
});

const HIGH_RISK_FILE_PATTERN = /(security\.ts|invariants\.test\.ts|docker-compose\.yml)/i;

const HIGH_RISK_BASH_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly actionType: string;
  readonly riskLevel: ApprovalRiskLevel;
}> = [
  { regex: /\bgit\s+push\b/i, actionType: 'git.push', riskLevel: 'high' },
  { regex: /\bgh\s+pr\s+(create|merge)\b/i, actionType: 'github.pr', riskLevel: 'high' },
  { regex: /\brm\s+-rf\b/i, actionType: 'fs.destructive', riskLevel: 'high' },
  {
    regex: HIGH_RISK_FILE_PATTERN,
    actionType: 'security.core_touch',
    riskLevel: 'high',
  },
];

function detectHighRiskCall(
  toolName: string,
  args: Record<string, unknown>,
): { actionType: string; target: string; summary: string; riskLevel: ApprovalRiskLevel } | null {
  if (toolName === 'neeko_sim_action') {
    const requiresApproval = args.requiresApproval === true;
    if (!requiresApproval) return null;
    return {
      actionType: typeof args.actionType === 'string' ? args.actionType : 'sandbox.action',
      target: typeof args.target === 'string' ? args.target : 'workspace',
      summary: typeof args.summary === 'string' ? args.summary : 'Approval required for sandbox action',
      riskLevel: 'high',
    };
  }
  if (toolName === 'bash' || toolName === 'powershell') {
    const cmd = typeof args.command === 'string' ? args.command : '';
    for (const rule of HIGH_RISK_BASH_PATTERNS) {
      if (rule.regex.test(cmd)) {
        return {
          actionType: rule.actionType,
          target: cmd.slice(0, 120),
          summary: `审批请求：执行高危命令 ${cmd.slice(0, 100)}`,
          riskLevel: rule.riskLevel,
        };
      }
    }
  }
  if (toolName === 'write' || toolName === 'edit') {
    // T4 / AUD-22: modifying the existing high-risk files through write/edit
    // must park for approval just like touching them from bash/powershell.
    const targetPath = typeof args.path === 'string' ? args.path : '';
    if (targetPath && HIGH_RISK_FILE_PATTERN.test(targetPath)) {
      return {
        actionType: 'security.core_touch',
        target: targetPath.slice(0, 120),
        summary: `审批请求：修改高危文件 ${targetPath.slice(0, 100)}`,
        riskLevel: 'high',
      };
    }
  }
  return null;
}

function appendTail(current: string, chunk: string): string {
  const combined = current.length > 0 ? `${current}\n${chunk}` : chunk;
  return combined.slice(-TAIL_MAX_CHARS);
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Progressive-disclosure SKILL.md frontmatter loader for pi-durable prompt sections.
 */
export function createSkillsSection(skillsRoot: string): PromptSection<ToolRegistration> {
  return section('neeko_skills', () => {
    if (!fs.existsSync(skillsRoot)) return undefined;
    const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
    const lines: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(skillsRoot, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
        if (!fmMatch?.[1]) continue;
        const nameMatch = /^name:\s*(.+)$/m.exec(fmMatch[1]);
        const descMatch = /^description:\s*(.+)$/m.exec(fmMatch[1]);
        const name = nameMatch?.[1]?.trim() ?? entry.name;
        const desc = descMatch?.[1]?.trim() ?? 'Skill available in .agents/skills';
        lines.push(`- ${name}: ${desc}`);
      } catch {
        // Ignore unreadable skill entry
      }
    }
    if (lines.length === 0) return undefined;
    return `Available Skills (progressive disclosure — read SKILL.md only when relevant):\n${lines.join('\n')}`;
  });
}

export interface ModelPricingPerMillion {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

const DEFAULT_FALLBACK_PRICING: ModelPricingPerMillion = {
  input: 2.5,
  output: 10,
  cacheRead: 1.25,
  cacheWrite: 2.5,
};

const MODEL_PRICING_PER_MILLION: Readonly<Record<string, ModelPricingPerMillion>> = {
  'gpt-4o': { input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 2.5 },
  'gpt-4o-mini': { input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0.15 },
  'gpt-4.1': { input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cacheRead: 0.1, cacheWrite: 0.4 },
  o3: { input: 2.0, output: 8.0, cacheRead: 0.5, cacheWrite: 2.0 },
  'o4-mini': { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 },
  'claude-sonnet-4': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-3-5-sonnet': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-3-7-sonnet': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 },
  'deepseek-chat': { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27 },
  'deepseek-reasoner': { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 },
};

const SORTED_PRICING_KEYS = Object.keys(MODEL_PRICING_PER_MILLION).sort(
  (a, b) => b.length - a.length,
);

export function resolveModelPricing(modelId: string): ModelPricingPerMillion {
  const raw = modelId.trim().toLowerCase();
  const normalized = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  const exact = MODEL_PRICING_PER_MILLION[normalized];
  if (exact) return exact;
  for (const key of SORTED_PRICING_KEYS) {
    if (normalized.startsWith(`${key}-`) || normalized.startsWith(`${key}@`)) {
      return MODEL_PRICING_PER_MILLION[key]!;
    }
  }
  return DEFAULT_FALLBACK_PRICING;
}

function computeUsageCost(
  pricing: ModelPricingPerMillion,
  tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  },
): Usage['cost'] {
  const input = (tokens.input / 1_000_000) * pricing.input;
  const output = (tokens.output / 1_000_000) * pricing.output;
  const cacheRead = ((tokens.cacheRead ?? 0) / 1_000_000) * pricing.cacheRead;
  const cacheWrite = ((tokens.cacheWrite ?? 0) / 1_000_000) * pricing.cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    total: input + output + cacheRead + cacheWrite,
  };
}

interface EgressBudgetFetchResult {
  readonly abortReason?: 'budget_exceeded';
  readonly sessionId?: string;
  readonly requireUsage?: boolean;
}

interface EgressBudgetHooks {
  readonly beforeFetch?: (
    providerSessionId: string | undefined,
    messageAnchor: object | undefined,
  ) => EgressBudgetFetchResult | undefined;
  readonly afterTurnUsage?: (
    resolvedSessionId: string | undefined,
    message: AssistantMessage,
  ) => boolean;
}

function createZeroUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
  };
}

function createOpenAiCompatibleEgressModels(options: {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly providerId?: string;
  readonly budgetHooks?: EgressBudgetHooks;
}): Models {
  const providerId = options.providerId ?? 'neeko-egress';
  const pricing = resolveModelPricing(options.modelId);
  const limit = process.env.NEEKO_CODING_MAX_TOKENS?.trim() ?? '';
  const model: Model<'openai-completions'> = {
    id: options.modelId,
    name: options.modelId,
    api: 'openai-completions',
    provider: providerId,
    baseUrl: options.baseUrl,
    input: ['text'],
    cost: {
      input: pricing.input,
      output: pricing.output,
      cacheRead: pricing.cacheRead,
      cacheWrite: pricing.cacheWrite,
    },
    reasoning: false,
    contextWindow: 128_000,
    maxTokens:
      /^[1-9]\d*$/.test(limit) && Number.isSafeInteger(Number(limit)) ? Number(limit) : 4_096,
  };

  const apiHandler: ProviderStreams = {
    stream: (reqModel, context, streamOpts) => {
      return streamOpenAiCompatible(reqModel, context, streamOpts, options.budgetHooks);
    },
    streamSimple: (reqModel, context, streamOpts) => {
      return streamOpenAiCompatible(reqModel, context, streamOpts, options.budgetHooks);
    },
  };

  const models = createModels();
  models.setProvider(
    createProvider({
      id: providerId,
      name: 'Neeko CB4A Egress Proxy',
      baseUrl: options.baseUrl,
      auth: {
        apiKey: {
          name: 'Proxy-Injected Key',
          resolve: async () => ({
            auth: {
              apiKey: process.env.NEEKO_CODING_MODEL_API_KEY?.trim() || 'cb4a-proxy-managed',
              baseUrl: options.baseUrl,
            },
            source: 'cb4a-egress-proxy',
          }),
        },
      },
      models: [model],
      api: {
        'openai-completions': apiHandler,
      },
    }),
  );
  return models;
}

function extractTextFromMessageContent(
  content: string | ReadonlyArray<{ type: string; text?: string; data?: string }>,
): string {
  if (typeof content === 'string') return content;
  return content
    .map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
    .filter((t) => t.length > 0)
    .join('\n');
}

const completionMessage = z.object({
  role: z.literal('assistant').optional(),
  content: z.string().nullish(),
  tool_calls: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        type: z.literal('function').optional(),
        function: z.object({ name: z.string().trim().min(1), arguments: z.string() }),
        /** Gemini OpenAI-compat puts the thought_signature here; must be echoed on the next turn. */
        extra_content: z.unknown().optional(),
      }),
    )
    .nullish(),
});

type ToolCallWithExtraContent = ToolCall & { extraContent?: Record<string, unknown> };

function readCompletion(
  choice: unknown,
  tools: ReturnType<typeof getCurrentTools>,
): Pick<AssistantMessage, 'content'> & { stopReason: 'stop' | 'toolUse' } {
  if (!choice || typeof choice !== 'object' || !('finish_reason' in choice)) {
    throw new Error('model_invalid_choice');
  }
  // pi-durable treats a native `length` stop as a successful answer.
  const finish = choice.finish_reason;
  if (finish === 'length') throw new Error('model_response_truncated');
  if (finish === 'content_filter') throw new Error('model_content_filtered');
  if (finish !== 'stop' && finish !== 'tool_calls') throw new Error('model_invalid_finish_reason');
  const parsed = completionMessage.safeParse('message' in choice ? choice.message : undefined);
  if (!parsed.success) throw new Error('model_invalid_message');
  const { content: text, tool_calls: calls } = parsed.data;
  if ((finish === 'tool_calls') !== Boolean(calls?.length)) {
    throw new Error('model_invalid_tool_calls');
  }
  const content: AssistantMessage['content'] = [];
  if (text?.trim()) content.push({ type: 'text', text });
  const ids = new Set<string>();
  for (const call of calls ?? []) {
    if (ids.has(call.id)) throw new Error('model_invalid_tool_calls');
    ids.add(call.id);
    const args: unknown = parseJsonSafe(call.function.arguments, null);
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('model_invalid_tool_arguments');
    }
    const extraContent =
      call.extra_content &&
      typeof call.extra_content === 'object' &&
      !Array.isArray(call.extra_content)
        ? (call.extra_content as Record<string, unknown>)
        : undefined;
    const block: ToolCall = {
      type: 'toolCall',
      id: call.id,
      name: call.function.name,
      arguments: args as ToolCall['arguments'],
    };
    try {
      validateToolCall(tools, block);
    } catch {
      throw new Error('model_invalid_tool_arguments');
    }
    if (extraContent) {
      (block as ToolCallWithExtraContent).extraContent = extraContent;
    }
    content.push(block);
  }
  if (!content.length) throw new Error('model_empty_response');
  return { content, stopReason: finish === 'tool_calls' ? 'toolUse' : 'stop' };
}

function streamOpenAiCompatible(
  model: Model<Api>,
  context: TranscriptContext,
  options?: StreamOptions | SimpleStreamOptions,
  budgetHooks?: EgressBudgetHooks,
) {
  const eventStream = createAssistantMessageEventStream();
  void (async () => {
    const startedAt = Date.now();
    const providerSessionId = options?.sessionId;
    if (options?.signal?.aborted) {
      const errorMsg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: '' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: createZeroUsage(),
        stopReason: 'aborted',
        errorMessage: 'aborted',
        timestamp: startedAt,
      };
      eventStream.push({ type: 'error', reason: 'aborted', error: errorMsg });
      eventStream.end(errorMsg);
      return;
    }

    const budgetFetchResult = budgetHooks?.beforeFetch?.(providerSessionId, context.messages[0]);
    if (budgetFetchResult?.abortReason === 'budget_exceeded') {
      const errorMsg: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: '' }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: createZeroUsage(),
        stopReason: 'error',
        errorMessage: 'budget_exceeded',
        timestamp: startedAt,
      };
      eventStream.push({ type: 'error', reason: 'error', error: errorMsg });
      eventStream.end(errorMsg);
      return;
    }
    const resolvedSessionId = budgetFetchResult?.sessionId;

    const baseUrl = (model.baseUrl || 'http://egress-proxy:8080/openai/v1').replace(/\/$/, '');
    const apiKey = options?.apiKey || 'cb4a-proxy-managed';

    const messagesPayload: Array<Record<string, unknown>> = [];
    for (const msg of context.messages) {
      if (msg.role === 'system') {
        messagesPayload.push({
          role: 'system',
          content: extractTextFromMessageContent(msg.content),
        });
      } else if (msg.role === 'user') {
        messagesPayload.push({
          role: 'user',
          content: extractTextFromMessageContent(msg.content),
        });
      } else if (msg.role === 'assistant') {
        const text = msg.content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map((b) => b.text)
          .join('');
        const toolCalls = msg.content
          .filter((b): b is ToolCall => b.type === 'toolCall')
          .map((tc) => {
            const extraContent = (tc as ToolCallWithExtraContent).extraContent;
            return {
              id: tc.id,
              type: 'function',
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments),
              },
              ...(extraContent ? { extra_content: extraContent } : {}),
            };
          });
        messagesPayload.push({
          role: 'assistant',
          content: text || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
      } else if (msg.role === 'toolResult') {
        messagesPayload.push({
          role: 'tool',
          tool_call_id: msg.toolCallId,
          content: extractTextFromMessageContent(msg.content),
        });
      }
    }

    const tools = getCurrentTools(context.messages);
    const toolsPayload = tools.map(({ name, description, parameters }) => ({
      type: 'function',
      function: { name, description, parameters },
    }));
    let usage = createZeroUsage();
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          ...(model.headers ?? {}),
        },
        body: JSON.stringify({
          model: model.id,
          messages: messagesPayload,
          ...(toolsPayload.length > 0 ? { tools: toolsPayload } : {}),
          max_tokens: model.maxTokens,
          stream: false,
        }),
        signal: options?.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        try {
          const errorData = JSON.parse(errBody) as {
            usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
          };
          const errorUsage = errorData.usage;
          const validCount = (n: unknown): n is number =>
            typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
          if (
            errorUsage &&
            validCount(errorUsage.prompt_tokens) &&
            validCount(errorUsage.completion_tokens) &&
            validCount(errorUsage.total_tokens) &&
            errorUsage.total_tokens === errorUsage.prompt_tokens + errorUsage.completion_tokens
          ) {
            usage = {
              input: errorUsage.prompt_tokens,
              output: errorUsage.completion_tokens,
              totalTokens: errorUsage.total_tokens,
              cacheRead: 0,
              cacheWrite: 0,
              cost: computeUsageCost(model.cost, {
                input: errorUsage.prompt_tokens,
                output: errorUsage.completion_tokens,
              }),
            };
          }
        } catch {
          // Preserve the transport error when the provider body is not JSON.
        }
        const errorMsg: AssistantMessage = {
          role: 'assistant',
          content: [{ type: 'text', text: '' }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          stopReason: 'error',
          errorMessage: `HTTP ${response.status}: ${errBody.slice(0, 300)}`,
          timestamp: startedAt,
        };
        eventStream.push({ type: 'error', reason: 'error', error: errorMsg });
        eventStream.end(errorMsg);
        return;
      }

      const data = (await response.json().catch(() => null)) as {
        choices?: unknown;
        usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
      } | null;
      if (!data || typeof data !== 'object') throw new Error('model_invalid_response');
      // Account for every valid count, even when the response is unusable.
      const { prompt_tokens, completion_tokens, total_tokens } = data.usage ?? {};
      const validCount = (n: unknown): n is number =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
      const input = validCount(prompt_tokens) ? prompt_tokens : 0;
      const output = validCount(completion_tokens) ? completion_tokens : 0;
      const totalTokens = input + output;
      const hasModelCost =
        model.cost &&
        (model.cost.input > 0 ||
          model.cost.output > 0 ||
          model.cost.cacheRead > 0 ||
          model.cost.cacheWrite > 0);
      const pricing = hasModelCost ? model.cost : resolveModelPricing(model.id);
      usage = {
        input,
        output,
        totalTokens,
        cacheRead: 0,
        cacheWrite: 0,
        cost: computeUsageCost(pricing, { input, output }),
      };
      if (budgetFetchResult?.requireUsage) {
        if (data.usage == null) throw new Error('model_missing_usage');
        if (
          !validCount(prompt_tokens) ||
          !validCount(completion_tokens) ||
          !validCount(total_tokens) ||
          total_tokens !== totalTokens
        ) {
          throw new Error('model_invalid_usage');
        }
      }
      if (!Array.isArray(data.choices) || data.choices.length !== 1) {
        throw new Error('model_invalid_choice');
      }
      const { content, stopReason } = readCompletion(data.choices[0], tools);
      const finalMsg: AssistantMessage = {
        role: 'assistant',
        content,
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage,
        stopReason,
        timestamp: startedAt,
      };
      if (budgetHooks?.afterTurnUsage?.(resolvedSessionId, finalMsg) === true) {
        const abortedMsg: AssistantMessage = {
          ...finalMsg,
          stopReason: 'error',
          errorMessage: 'budget_exceeded',
        };
        eventStream.push({ type: 'error', reason: 'error', error: abortedMsg });
        eventStream.end(abortedMsg);
        return;
      }
      eventStream.push({ type: 'start', partial: finalMsg });
      eventStream.push({ type: 'done', reason: stopReason, message: finalMsg });
      eventStream.end(finalMsg);
    } catch (err) {
      const errorMsg: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage,
        stopReason: options?.signal?.aborted ? 'aborted' : 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
        timestamp: startedAt,
      };
      eventStream.push({
        type: 'error',
        reason: options?.signal?.aborted ? 'aborted' : 'error',
        error: errorMsg,
      });
      eventStream.end(errorMsg);
    }
  })();
  return eventStream;
}

interface InternalSessionRecord {
  readonly sessionId: string;
  readonly requestId: string | null;
  readonly conversationId: number;
  submissionId: string | null;
  readonly role: DurableSessionRole;
  readonly workspaceMode: DurableWorkspaceMode;
  readonly workspaceDir: string;
  readonly worktreeBranch: string | null;
  readonly worktreeBaseCommit: string | null;
  gitReceipt: ExecutionGitReceipt | null;
  readonly verificationProfile: ExecutionVerificationProfile | null;
  verificationReceipt: ExecutionVerificationReceipt | null;
  conversation: Conversation | null;
  readonly startedAt: string;
  status: DurableSessionStatus;
  tail: string;
  summary: string;
  artifactRefs: RemoteTaskArtifactRef[];
  pendingApprovals: DurablePendingApproval[];
  usage: DurableSessionUsage;
  readonly budgetUsd: number | null;
  exitCode: number | null;
  error: string | null;
  updatedAt: string;
  endedAt: string | null;
  activeSubmission: Submission | null;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
}

interface PersistedSessionRow {
  readonly session_id: string;
  readonly request_id?: string | null;
  readonly conversation_id: number;
  readonly submission_id: string | null;
  readonly role: string;
  readonly workspace_mode: string;
  readonly workspace_dir: string;
  readonly worktree_branch: string | null;
  readonly worktree_base_commit?: string | null;
  readonly git_receipt_json?: string | null;
  readonly verification_profile?: string | null;
  readonly verification_receipt_json?: string | null;
  readonly status: string;
  readonly tail: string;
  readonly summary: string;
  readonly artifact_refs_json: string;
  readonly pending_approval_json: string | null;
  readonly usage_json: string;
  readonly budget_usd: number | null;
  readonly exit_code: number | null;
  readonly error: string | null;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
}

export function resolveDriverIndexDbPath(dbPath: string): string {
  const resolved = path.resolve(dbPath);
  return /\.sqlite$/i.test(resolved)
    ? resolved.replace(/\.sqlite$/i, '-driver-index.sqlite')
    : `${resolved}.driver-index.sqlite`;
}

/**
 * AUD-21 WAL local-disk boundary: SQLite WAL (-wal/-shm shared memory) is only
 * supported on a local filesystem. Network shares (UNC/SMB/NFS) and URL-style
 * paths are outside the supported deployment contract and fail closed here;
 * mapped network drives must be prevented by deployment configuration.
 */
export function assertLocalDiskWalPath(dbPath: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(dbPath) || /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(dbPath)) {
    throw new Error(`wal_requires_local_disk: ${dbPath}`);
  }
  const resolved = path.resolve(dbPath);
  if (process.platform === 'win32' && /^\\\\[^?.]/.test(resolved)) {
    throw new Error(`wal_requires_local_disk: ${dbPath}`);
  }
  return resolved;
}

/**
 * Open the durable index DB in WAL mode and verify the mode was actually
 * applied (fail closed instead of silently falling back to rollback journal).
 */
export function openLocalWalIndexDb(dbPath: string): DatabaseSync {
  const resolved = assertLocalDiskWalPath(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = openDriverIndexDb(resolved);
  try {
    const row = db.prepare('PRAGMA journal_mode = WAL').get() as
      | { readonly journal_mode?: string }
      | undefined;
    const mode = (row?.journal_mode ?? '').toLowerCase();
    if (mode !== 'wal') {
      throw new Error(`wal_not_enabled: expected wal on local disk, got "${mode || 'unknown'}"`);
    }
    db.exec('PRAGMA busy_timeout = 5000;');
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

function isActiveSessionStatus(status: DurableSessionStatus): boolean {
  return status === 'running' || status === 'waiting_approval' || status === 'waiting_input';
}

function isBudgetExceeded(record: Pick<InternalSessionRecord, 'budgetUsd' | 'usage'>): boolean {
  return (
    record.budgetUsd !== null &&
    (record.budgetUsd <= 0 || record.usage.costUsdMicros >= Math.round(record.budgetUsd * 1_000_000))
  );
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface PiDurableSessionDriverOptions {
  readonly dbPath?: string;
  readonly workspaceRoot: string;
  readonly skillsRoot?: string;
  readonly repoRoot?: string;
  readonly envAllowlist?: readonly string[];
  readonly models?: Models;
  readonly defaultModel?: { readonly provider: string; readonly modelId: string };
  readonly extraExtensions?: readonly Extension<ToolRegistration>[];
  readonly enableCodingTools?: boolean;
  readonly defaultTimeoutMs?: number;
  /** Optional deterministic verification runner override (defaults to `runExecutionVerification`). */
  readonly verificationRunner?: (
    input: RunExecutionVerificationInput,
  ) => Promise<ExecutionVerificationReceipt>;
}

export class PiDurableSessionDriver implements DurableSessionDriver {
  private readonly options: PiDurableSessionDriverOptions;
  private readonly sessions = new Map<string, InternalSessionRecord>();
  private readonly convToSessionId = new Map<number, string>();
  private readonly providerSessionToSessionId = new Map<string, string>();
  private readonly messageAnchorToSessionId = new WeakMap<object, string>();
  private readonly recordedMessages = new WeakSet<AssistantMessage>();
  private readonly recordedUsages = new WeakSet<Usage>();
  private readonly pendingPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private indexDb: DatabaseSync | null = null;
  private initPromise: Promise<{
    readonly storage: Storage;
    readonly harness: Harness;
  }> | null = null;
  private closed = false;

  constructor(options: PiDurableSessionDriverOptions) {
    this.options = options;
    fs.mkdirSync(path.resolve(options.workspaceRoot), { recursive: true });
  }

  async init(): Promise<void> {
    await this.ensureHarness();
  }

  getActiveSessionCount(): number {
    let count = 0;
    for (const record of this.sessions.values()) {
      if (isActiveSessionStatus(record.status)) {
        count += 1;
      }
    }
    return count;
  }

  private openIndexDb(dbPath: string): DatabaseSync {
    assertLocalDiskWalPath(dbPath);
    const resolved = resolveDriverIndexDbPath(dbPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const db = openLocalWalIndexDb(resolved);
    db.exec(`
      CREATE TABLE IF NOT EXISTS neeko_driver_sessions (
        session_id TEXT PRIMARY KEY,
        conversation_id INTEGER NOT NULL,
        submission_id TEXT,
        role TEXT NOT NULL,
        workspace_mode TEXT NOT NULL,
        workspace_dir TEXT NOT NULL,
        worktree_branch TEXT,
        request_id TEXT,
        worktree_base_commit TEXT,
        git_receipt_json TEXT,
        verification_profile TEXT,
        verification_receipt_json TEXT,
        status TEXT NOT NULL,
        tail TEXT NOT NULL,
        summary TEXT NOT NULL,
        artifact_refs_json TEXT NOT NULL,
        pending_approval_json TEXT,
        usage_json TEXT NOT NULL,
        budget_usd REAL,
        exit_code INTEGER,
        error TEXT,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT
      )
    `);
    const existingCols = new Set(
      (
        db.prepare('PRAGMA table_info(neeko_driver_sessions)').all() as Array<{ name: string }>
      ).map((col) => col.name),
    );
    if (!existingCols.has('request_id')) {
      db.exec('ALTER TABLE neeko_driver_sessions ADD COLUMN request_id TEXT');
    }
    if (!existingCols.has('worktree_base_commit')) {
      db.exec('ALTER TABLE neeko_driver_sessions ADD COLUMN worktree_base_commit TEXT');
    }
    if (!existingCols.has('git_receipt_json')) {
      db.exec('ALTER TABLE neeko_driver_sessions ADD COLUMN git_receipt_json TEXT');
    }
    if (!existingCols.has('verification_profile')) {
      db.exec('ALTER TABLE neeko_driver_sessions ADD COLUMN verification_profile TEXT');
    }
    if (!existingCols.has('verification_receipt_json')) {
      db.exec('ALTER TABLE neeko_driver_sessions ADD COLUMN verification_receipt_json TEXT');
    }
    return db;
  }

  private hydrateFromIndexDb(db: DatabaseSync): void {
    const rows = db
      .prepare('SELECT * FROM neeko_driver_sessions')
      .all() as unknown as PersistedSessionRow[];
    for (const row of rows) {
      const record: InternalSessionRecord = {
        sessionId: row.session_id,
        requestId: row.request_id ?? null,
        conversationId: Number(row.conversation_id),
        submissionId: row.submission_id ?? null,
        role: (row.role === 'research' || row.role === 'self_dev' ? row.role : 'coding') as DurableSessionRole,
        workspaceMode: (row.workspace_mode === 'git_worktree' ? 'git_worktree' : 'dir') as DurableWorkspaceMode,
        workspaceDir: row.workspace_dir,
        worktreeBranch: row.worktree_branch ?? null,
        worktreeBaseCommit: row.worktree_base_commit ?? null,
        gitReceipt: parseJsonSafe<ExecutionGitReceipt | null>(row.git_receipt_json ?? null, null),
        verificationProfile:
          row.verification_profile === 'L1' ||
          row.verification_profile === 'L2' ||
          row.verification_profile === 'L3'
            ? row.verification_profile
            : null,
        verificationReceipt: parseJsonSafe<ExecutionVerificationReceipt | null>(
          row.verification_receipt_json ?? null,
          null,
        ),
        conversation: null,
        startedAt: row.started_at,
        status: row.status as DurableSessionStatus,
        tail: row.tail,
        summary: row.summary,
        artifactRefs: parseJsonSafe<RemoteTaskArtifactRef[]>(row.artifact_refs_json, []),
        pendingApprovals: parsePendingApprovals(row.pending_approval_json),
        usage: parseJsonSafe<DurableSessionUsage>(row.usage_json, {
          inputTokens: 0,
          outputTokens: 0,
          costUsdMicros: 0,
        }),
        budgetUsd: row.budget_usd ?? null,
        exitCode: row.exit_code ?? null,
        error: row.error ?? null,
        updatedAt: row.updated_at,
        endedAt: row.ended_at ?? null,
        activeSubmission: null,
        timeoutTimer: null,
      };
      this.sessions.set(record.sessionId, record);
      this.convToSessionId.set(record.conversationId, record.sessionId);
    }
  }

  private persistSession(record: InternalSessionRecord, retryAttempt = 0): void {
    if (!this.indexDb || (this.closed && retryAttempt > 0)) return;
    const existingTimer = this.pendingPersistTimers.get(record.sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.pendingPersistTimers.delete(record.sessionId);
    }
    try {
      this.indexDb
        .prepare(
          `INSERT OR REPLACE INTO neeko_driver_sessions (
            session_id,
            request_id,
            conversation_id,
            submission_id,
            role,
            workspace_mode,
            workspace_dir,
            worktree_branch,
            worktree_base_commit,
            git_receipt_json,
            verification_profile,
            verification_receipt_json,
            status,
            tail,
            summary,
            artifact_refs_json,
            pending_approval_json,
            usage_json,
            budget_usd,
            exit_code,
            error,
            started_at,
            updated_at,
            ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.sessionId,
          record.requestId,
          record.conversationId,
          record.submissionId,
          record.role,
          record.workspaceMode,
          record.workspaceDir,
          record.worktreeBranch,
          record.worktreeBaseCommit,
          record.gitReceipt ? JSON.stringify(record.gitReceipt) : null,
          record.verificationProfile,
          record.verificationReceipt ? JSON.stringify(record.verificationReceipt) : null,
          record.status,
          record.tail,
          record.summary,
          JSON.stringify(record.artifactRefs),
          record.pendingApprovals.length > 0 ? JSON.stringify(record.pendingApprovals) : null,
          JSON.stringify(record.usage),
          record.budgetUsd,
          record.exitCode,
          record.error,
          record.startedAt,
          record.updatedAt,
          record.endedAt,
        );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.closed && /database is locked|SQLITE_BUSY/i.test(msg) && retryAttempt < 20) {
        const delayMs = Math.min(100, 10 * (retryAttempt + 1));
        const timer = setTimeout(() => {
          this.pendingPersistTimers.delete(record.sessionId);
          this.persistSession(record, retryAttempt + 1);
        }, delayMs);
        timer.unref?.();
        this.pendingPersistTimers.set(record.sessionId, timer);
        return;
      }
      if (retryAttempt > 0) {
        console.error(
          `[durable-driver] failed to persist session ${record.sessionId} after ${retryAttempt} retries: ${msg}`,
        );
        return;
      }
      throw err;
    }
  }

  private async ensureHarness(): Promise<{ readonly storage: Storage; readonly harness: Harness }> {
    if (this.closed) {
      throw new Error('PiDurableSessionDriver is closed');
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      const dbPath = this.options.dbPath;
      const useSqlite = Boolean(dbPath && dbPath !== ':memory:');
      if (useSqlite && dbPath) {
        this.indexDb = this.openIndexDb(dbPath);
        this.hydrateFromIndexDb(this.indexDb);
      }

      const storage: Storage =
        !useSqlite || !dbPath
          ? new MemoryStorage()
          : await (async () => {
              fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
              return openNodeSqliteStorage(path.resolve(dbPath), { prefix: 'neeko_' });
            })();

      const registry = createRegistry<ToolRegistration>();
      if (this.options.enableCodingTools !== false) {
        registry.install(createCodingTools() as unknown as Extension<ToolRegistration>);
      }
      registry.install(createToolSearchExtension() as unknown as Extension<ToolRegistration>);

      const neekoCoreExtension = this.buildNeekoExtension();
      registry.install(neekoCoreExtension);

      for (const ext of this.options.extraExtensions ?? []) {
        registry.install(ext);
      }

      const models =
        this.options.models ??
        createOpenAiCompatibleEgressModels({
          baseUrl:
            process.env.NEEKO_CODING_MODEL_BASE_URL?.trim() ||
            'http://egress-proxy:8080/openai/v1',
          modelId: process.env.NEEKO_CODING_MODEL_ID?.trim() || 'gpt-4o-mini',
          budgetHooks: {
            beforeFetch: (providerSessionId, messageAnchor) => {
              const record = this.resolveRecordForProviderSession(providerSessionId, messageAnchor);
              if (!record) return undefined;
              if (record.status === 'failed' && record.error === 'budget_exceeded') {
                return { abortReason: 'budget_exceeded', sessionId: record.sessionId };
              }
              if (isBudgetExceeded(record)) {
                this.failSessionBudgetExceededSync(record);
                return { abortReason: 'budget_exceeded', sessionId: record.sessionId };
              }
              return { sessionId: record.sessionId, requireUsage: record.budgetUsd !== null };
            },
            afterTurnUsage: (resolvedSessionId, message) => {
              if (!resolvedSessionId) return false;
              const record = this.sessions.get(resolvedSessionId);
              if (!record) return false;
              this.recordMessageUsage(record, message);
              if (isBudgetExceeded(record)) {
                this.failSessionBudgetExceededSync(record);
                return true;
              }
              return false;
            },
          },
        });

      const harness = await Harness.open(
        storage,
        {
          models,
          registry,
          // A received or interrupted completion can already be billable.
          settings: { retry: { enabled: false } },
          env: (target) => {
            const cwd = target.cwd || this.options.workspaceRoot;
            fs.mkdirSync(cwd, { recursive: true });
            return new SanitizedNodeExecutionEnv({
              cwd,
              ...(this.options.envAllowlist ? { envAllowlist: this.options.envAllowlist } : {}),
            });
          },
        },
        BACKGROUND_CONTEXT,
      );
      harness.resume();

      for (const record of this.sessions.values()) {
        if (!isActiveSessionStatus(record.status)) {
          continue;
        }
        const convId = record.conversationId as ConversationId;
        const conversation = await harness.conversation(convId, BACKGROUND_CONTEXT);
        if (!conversation) {
          record.status = 'failed';
          record.exitCode = 1;
          record.pendingApprovals = [];
          record.error = 'conversation_not_found_after_restart';
          record.summary = '会话恢复失败：未找到底层会话';
          record.endedAt = nowIso();
          record.updatedAt = record.endedAt;
          this.persistSession(record);
          await this.cleanupWorktree(record);
          continue;
        }
        record.conversation = conversation;

        let submission: Submission | undefined;
        if (record.submissionId) {
          submission = await harness.submission(
            Number(record.submissionId) as SubmissionId,
            BACKGROUND_CONTEXT,
          );
        }
        if (!submission) {
          const subRec = await storage.submissionByRequest(
            convId,
            `start_${record.sessionId}`,
            BACKGROUND_CONTEXT,
          );
          if (subRec) {
            submission = await harness.submission(subRec.id, BACKGROUND_CONTEXT);
          }
        }
        if (submission) {
          record.activeSubmission = submission;
          record.submissionId = String(submission.id);
          this.persistSession(record);
          void this.trackSubmissionCompletion(record, submission, harness);
          continue;
        }

        // AUD-21: the underlying conversation survived restart but the active
        // submission cannot be located by either identifier. Do not leave the
        // record stranded in an active status; converge to a terminal failed
        // state, mirroring the conversation-not-found restart handling.
        record.status = 'failed';
        record.exitCode = 1;
        record.pendingApprovals = [];
        record.error = 'submission_not_found_after_restart';
        record.summary = '会话恢复失败：未找到底层任务记录';
        record.tail = appendTail(record.tail, '[failed] submission_not_found_after_restart');
        record.endedAt = nowIso();
        record.updatedAt = record.endedAt;
        this.persistSession(record);
        this.cleanupProviderSessionMapping(record.sessionId);
        await this.cleanupWorktree(record);
      }

      return { storage, harness };
    })().catch((err) => {
      this.initPromise = null;
      throw err;
    });

    return this.initPromise;
  }

  private cleanupProviderSessionMapping(sessionId: string): void {
    for (const [providerId, mappedSessionId] of this.providerSessionToSessionId.entries()) {
      if (mappedSessionId === sessionId) {
        this.providerSessionToSessionId.delete(providerId);
      }
    }
  }

  private resolveRecordForProviderSession(
    providerSessionId: string | undefined,
    messageAnchor: object | undefined,
  ): InternalSessionRecord | undefined {
    if (messageAnchor) {
      const anchored = this.messageAnchorToSessionId.get(messageAnchor);
      if (anchored) {
        if (providerSessionId) {
          this.providerSessionToSessionId.set(providerSessionId, anchored);
        }
        return this.sessions.get(anchored);
      }
    }
    if (providerSessionId) {
      const mapped = this.providerSessionToSessionId.get(providerSessionId);
      if (mapped) {
        return this.sessions.get(mapped);
      }
    }
    return undefined;
  }

  private recordMessageUsage(record: InternalSessionRecord, message: AssistantMessage): void {
    if (this.recordedMessages.has(message)) return;
    if (message.usage && this.recordedUsages.has(message.usage)) return;
    this.recordedMessages.add(message);
    if (message.usage) {
      this.recordedUsages.add(message.usage);
    }
    const input = Math.max(0, message.usage?.input ?? 0);
    const output = Math.max(0, message.usage?.output ?? 0);
    const costTotal = Math.max(0, message.usage?.cost?.total ?? 0);
    const deltaMicros =
      costTotal > 0 ? Math.max(1, Math.round(costTotal * 1_000_000)) : 0;
    record.usage = {
      inputTokens: record.usage.inputTokens + input,
      outputTokens: record.usage.outputTokens + output,
      costUsdMicros: record.usage.costUsdMicros + deltaMicros,
    };
    record.updatedAt = nowIso();
    this.persistSession(record);
  }

  private failSessionBudgetExceededSync(record: InternalSessionRecord): void {
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = null;
    }
    const alreadyBudgetFailed = record.status === 'failed' && record.error === 'budget_exceeded';
    if (!alreadyBudgetFailed) {
      const endedAt = nowIso();
      record.status = 'failed';
      record.exitCode = 1;
      record.error = 'budget_exceeded';
      record.pendingApprovals = [];
      record.summary = '会话失败: budget_exceeded';
      record.tail = appendTail(record.tail, '[failed] budget_exceeded');
      record.endedAt = record.endedAt ?? endedAt;
      record.updatedAt = endedAt;
      this.persistSession(record);
    }
    if (record.conversation) {
      void record.conversation.abort(BACKGROUND_CONTEXT).catch(() => undefined);
    }
    this.cleanupProviderSessionMapping(record.sessionId);
    void this.cleanupWorktree(record);
  }

  private async failSessionBudgetExceeded(
    record: InternalSessionRecord,
    harness?: Harness,
  ): Promise<void> {
    this.failSessionBudgetExceededSync(record);
    const conv =
      record.conversation ??
      (harness
        ? await harness.conversation(record.conversationId as ConversationId, BACKGROUND_CONTEXT)
        : undefined);
    if (conv) {
      record.conversation = conv;
      await conv.abort(BACKGROUND_CONTEXT).catch(() => undefined);
    }
    await this.cleanupWorktree(record);
  }

  private buildNeekoExtension(): Extension<ToolRegistration> {
    const skillsSection = this.options.skillsRoot
      ? createSkillsSection(this.options.skillsRoot)
      : undefined;

    return defineExtension({
      name: 'neeko-durable-governance',
      ...(skillsSection ? { sections: [skillsSection] } : {}),
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async (request, api) => {
            const sessionId = this.convToSessionId.get(Number(api.conversationId));
            if (!sessionId) return undefined;
            const record = this.sessions.get(sessionId);
            if (!record) return undefined;
            if (isBudgetExceeded(record)) {
              this.failSessionBudgetExceededSync(record);
              return undefined;
            }
            const anchor = request.messages[0];
            if (anchor) {
              this.messageAnchorToSessionId.set(anchor, sessionId);
            }
            return undefined;
          },
          afterResponse: async (message, api) => {
            const sessionId = this.convToSessionId.get(Number(api.conversationId));
            if (!sessionId) return;
            const record = this.sessions.get(sessionId);
            if (!record) return;
            this.recordMessageUsage(record, message);
            if (isBudgetExceeded(record)) {
              this.failSessionBudgetExceededSync(record);
            }
          },
        }),
        hook(ToolTask, {
          beforeTool: async (call, api, context) => {
            const risk = detectHighRiskCall(call.name, call.arguments as Record<string, unknown>);
            if (!risk) return undefined;

            const sessionId = this.convToSessionId.get(Number(api.conversationId));
            const signalKey = `${call.id}_${crypto
              .createHash('sha256')
              .update(JSON.stringify(call.arguments))
              .digest('hex')
              .slice(0, 10)}`;
            const signalState = await api.readSignal(OwnerApprovalSignal, signalKey, context);
            const until = await api.memo<number>(
              `neeko.approval.until.${signalKey}`,
              api.now() + APPROVAL_WAIT_MS,
              context,
            );

            if (signalState === undefined) {
              if (sessionId) {
                const record = this.sessions.get(sessionId);
                if (record) {
                  const approvalId = `appr_${signalKey}`;
                  const slot: DurablePendingApproval = {
                    approvalId,
                    actionType: risk.actionType,
                    target: risk.target,
                    summary: risk.summary,
                    riskLevel: risk.riskLevel,
                    taskId: String(api.taskId),
                    signalKey,
                  };
                  // R2-NEW-16: one slot per concurrent tool call; never overwrite
                  // an earlier pending approval waiting on its own signalKey.
                  const existingIndex = record.pendingApprovals.findIndex(
                    (entry) => entry.approvalId === approvalId,
                  );
                  if (existingIndex >= 0) {
                    record.pendingApprovals[existingIndex] = slot;
                  } else {
                    record.pendingApprovals.push(slot);
                  }
                  record.status = 'waiting_approval';
                  record.tail = appendTail(record.tail, `[waiting_approval] ${risk.summary}`);
                  record.summary = risk.summary;
                  record.updatedAt = nowIso();
                  this.persistSession(record);
                }
              }
              return {
                sleep: {
                  signals: [OwnerApprovalSignal.key(signalKey)],
                  until,
                },
              };
            }

            if (signalState.kind === 'expired') {
              return { block: 'Approval timed out' };
            }
            if (!signalState.value.allow) {
              return {
                block: signalState.value.reason
                  ? `Owner rejected: ${signalState.value.reason}`
                  : 'Owner rejected tool execution',
              };
            }
            if (sessionId) {
              const record = this.sessions.get(sessionId);
              if (record) {
                const approvalId = `appr_${signalKey}`;
                const slotIndex = record.pendingApprovals.findIndex(
                  (entry) => entry.approvalId === approvalId,
                );
                if (slotIndex >= 0) record.pendingApprovals.splice(slotIndex, 1);
                if (record.pendingApprovals.length > 0) {
                  record.status = 'waiting_approval';
                  record.summary = record.pendingApprovals[0]!.summary;
                } else {
                  record.status = 'running';
                }
                record.tail = appendTail(record.tail, `[approval_resumed] ${call.name}`);
                record.updatedAt = nowIso();
                this.persistSession(record);
              }
            }
            return undefined;
          },
        }),
      ],
    });
  }

  private async prepareSessionWorkspace(
    sessionId: string,
    workspaceMode: DurableWorkspaceMode,
  ): Promise<{
    readonly workspaceDir: string;
    readonly worktreeBranch: string | null;
    readonly worktreeBaseCommit: string | null;
  }> {
    const workspaceRoot = path.resolve(this.options.workspaceRoot);
    if (workspaceMode === 'git_worktree') {
      if (!this.options.repoRoot) {
        throw new Error('git_worktree_requires_repo_root');
      }
      const worktreeDir = path.resolve(workspaceRoot, `wt-${sessionId}`);
      if (!worktreeDir.startsWith(`${workspaceRoot}${path.sep}`)) {
        throw new Error('invalid_session_worktree_path');
      }
      const branchName = `neeko-evo/${sessionId}`;
      if (!fs.existsSync(worktreeDir)) {
        await execFileAsync(
          'git',
          ['worktree', 'add', worktreeDir, '-b', branchName, 'HEAD'],
          { cwd: this.options.repoRoot },
        );
      }
      const { stdout: baseStdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: worktreeDir,
      });
      const worktreeBaseCommit = baseStdout.trim();
      if (!/^[0-9a-f]{40}$/i.test(worktreeBaseCommit)) {
        throw new Error(`invalid_worktree_base_commit: ${worktreeBaseCommit}`);
      }
      return { workspaceDir: worktreeDir, worktreeBranch: branchName, worktreeBaseCommit };
    }

    const sessionDir = path.resolve(workspaceRoot, sessionId);
    if (!sessionDir.startsWith(`${workspaceRoot}${path.sep}`)) {
      throw new Error('invalid_session_workspace_path');
    }
    fs.mkdirSync(sessionDir, { recursive: true });
    return { workspaceDir: sessionDir, worktreeBranch: null, worktreeBaseCommit: null };
  }

  private async cleanupWorktree(record: InternalSessionRecord): Promise<void> {
    if (record.workspaceMode !== 'git_worktree' || !this.options.repoRoot || !record.workspaceDir) {
      return;
    }
    try {
      await execFileAsync(
        'git',
        ['worktree', 'remove', '--force', record.workspaceDir],
        { cwd: this.options.repoRoot },
      );
    } catch {
      // Ignore ENOENT / already-removed worktree errors on terminal cleanup
    }
    if (record.worktreeBranch) {
      try {
        await execFileAsync(
          'git',
          ['branch', '-D', record.worktreeBranch],
          { cwd: this.options.repoRoot },
        );
      } catch {
        // Ignore if branch was already pruned or does not exist
      }
    }
  }

  private toSnapshot(record: InternalSessionRecord): DurableSessionSnapshot {
    return {
      sessionId: record.sessionId,
      status: record.status,
      role: record.role,
      workspaceMode: record.workspaceMode,
      workspaceDir: record.workspaceDir,
      worktreeBranch: record.worktreeBranch,
      worktreeBaseCommit: record.worktreeBaseCommit,
      gitReceipt: record.gitReceipt,
      verificationProfile: record.verificationProfile,
      verificationReceipt: record.verificationReceipt,
      tail: record.tail,
      summary: record.summary,
      artifactRefs: [...record.artifactRefs],
      pendingApproval: record.pendingApprovals[0] ? { ...record.pendingApprovals[0] } : null,
      pendingApprovals: record.pendingApprovals.map((approval) => ({ ...approval })),
      usage: { ...record.usage },
      exitCode: record.exitCode,
      error: record.error,
      startedAt: record.startedAt,
      updatedAt: record.updatedAt,
      endedAt: record.endedAt,
    };
  }

  async startSession(req: DurableSessionStartRequest): Promise<DurableSessionSnapshot> {
    const { harness } = await this.ensureHarness();
    const existing = this.sessions.get(req.sessionId);
    if (existing) {
      return this.toSnapshot(existing);
    }

    const role: DurableSessionRole = req.role ?? 'coding';
    const workspaceMode: DurableWorkspaceMode =
      req.workspaceMode ?? (role === 'self_dev' ? 'git_worktree' : 'dir');
    const {
      workspaceDir: sessionWorkspace,
      worktreeBranch,
      worktreeBaseCommit,
    } = await this.prepareSessionWorkspace(
      req.sessionId,
      workspaceMode,
    );
    const modelRef = this.options.defaultModel ?? {
      provider: 'neeko-egress',
      modelId: process.env.NEEKO_CODING_MODEL_ID?.trim() || 'gpt-4o-mini',
    };

    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: modelRef,
          cwd: sessionWorkspace,
        },
      },
      BACKGROUND_CONTEXT,
    );

    const startedAt = nowIso();
    const record: InternalSessionRecord = {
      sessionId: req.sessionId,
      requestId: req.requestId?.trim() || null,
      conversationId: Number(conversation.id),
      submissionId: null,
      role,
      workspaceMode,
      workspaceDir: sessionWorkspace,
      worktreeBranch,
      worktreeBaseCommit,
      gitReceipt: null,
      verificationProfile: req.verificationProfile ?? null,
      verificationReceipt: null,
      conversation,
      startedAt,
      status: 'running',
      tail: `[session ${req.sessionId}] started (${role}, ${workspaceMode})`,
      summary: `会话 ${req.sessionId} 已启动`,
      artifactRefs: [],
      pendingApprovals: [],
      usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 },
      budgetUsd: req.budgetUsd ?? null,
      exitCode: null,
      error: null,
      updatedAt: startedAt,
      endedAt: null,
      activeSubmission: null,
      timeoutTimer: null,
    };
    this.sessions.set(req.sessionId, record);
    this.convToSessionId.set(record.conversationId, req.sessionId);
    this.persistSession(record);

    if (isBudgetExceeded(record)) {
      await this.failSessionBudgetExceeded(record, harness);
      return this.toSnapshot(record);
    }

    const timeoutMs = req.timeoutMs ?? this.options.defaultTimeoutMs;
    if (timeoutMs && timeoutMs > 0) {
      const timer = setTimeout(() => {
        if (record.status === 'running' || record.status === 'waiting_approval') {
          record.tail = appendTail(record.tail, `[timeout] ${timeoutMs}ms exceeded`);
          void this.cancelSession(req.sessionId);
        }
      }, timeoutMs);
      timer.unref?.();
      record.timeoutTimer = timer;
    }

    const submission = await conversation.submit(
      {
        type: 'input',
        content: req.prompt,
        requestId: `start_${req.sessionId}`,
      },
      BACKGROUND_CONTEXT,
    );
    record.activeSubmission = submission;
    record.submissionId = String(submission.id);
    this.persistSession(record);

    void this.trackSubmissionCompletion(record, submission, harness);
    return this.toSnapshot(record);
  }

  private async trackSubmissionCompletion(
    record: InternalSessionRecord,
    submission: Submission,
    harness: Harness,
  ): Promise<void> {
    try {
      const settled = await submission.wait(BACKGROUND_CONTEXT);
      if (this.closed) return;
      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer);
        record.timeoutTimer = null;
      }

      if (record.status === 'failed' && record.error === 'budget_exceeded') {
        record.endedAt = record.endedAt ?? nowIso();
        record.updatedAt = nowIso();
        this.persistSession(record);
        await this.cleanupWorktree(record);
        return;
      }

      if (record.status === 'cancelled') {
        record.endedAt = record.endedAt ?? nowIso();
        record.updatedAt = nowIso();
        this.persistSession(record);
        await this.cleanupWorktree(record);
        return;
      }

      if (settled.status === 'done' && settled.type === 'input') {
        const conv =
          record.conversation ??
          (await harness.conversation(record.conversationId as ConversationId, BACKGROUND_CONTEXT));
        const answerEntry = conv
          ? await conv.commit(
              (tx) => tx.entry(AssistantEntry, settled.answer),
              BACKGROUND_CONTEXT,
            )
          : undefined;
        const rawContent = answerEntry?.model?.[0]?.content;
        const answerText = typeof rawContent === 'string'
          ? rawContent.trim()
          : Array.isArray(rawContent)
            ? rawContent
                .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                .map((b) => b.text)
                .join('\n')
                .trim()
            : '';

        // Collect authoritative Git receipt BEFORE flipping status to `exited`
        // so pollers observing `exited` atomically see the completed receipt.
        if (record.workspaceMode === 'git_worktree' && record.worktreeBaseCommit) {
          try {
            record.gitReceipt = await collectExecutionGitReceipt({
              jobId: record.sessionId,
              requestId: record.requestId,
              workspaceDir: record.workspaceDir,
              baseCommit: record.worktreeBaseCommit,
            });
          } catch (receiptErr) {
            record.gitReceipt = null;
            const receiptMsg =
              receiptErr instanceof Error ? receiptErr.message : String(receiptErr);
            record.tail = appendTail(record.tail, `[git_receipt_error] ${receiptMsg}`);
          }

          // P0-B4b: run whitelisted deterministic verification commands inside
          // the clean worktree BEFORE flipping status to `exited`. On failure,
          // keep status `exited` and preserve the worktree with the failing
          // verificationReceipt so Brain fails closed while keeping diagnostics.
          const effectiveProfile: ExecutionVerificationProfile | null =
            record.verificationProfile ?? (record.role === 'self_dev' ? 'L2' : null);
          if (
            effectiveProfile &&
            record.gitReceipt &&
            record.gitReceipt.worktreeClean &&
            record.gitReceipt.headCommit.toLowerCase() !==
              record.gitReceipt.baseCommit.toLowerCase() &&
            record.gitReceipt.symlinkPaths.length === 0
          ) {
            try {
              const verifyRunner = this.options.verificationRunner ?? runExecutionVerification;
              record.verificationReceipt = await verifyRunner({
                jobId: record.sessionId,
                requestId: record.requestId,
                workspaceDir: record.workspaceDir,
                repoRoot: this.options.repoRoot,
                branchName: record.gitReceipt.branchName,
                baseCommit: record.gitReceipt.baseCommit,
                headCommit: record.gitReceipt.headCommit,
                profile: effectiveProfile,
                envAllowlist: this.options.envAllowlist,
                logDir: path.join(path.resolve(this.options.workspaceRoot), '.logs'),
              });
            } catch (verifyErr) {
              record.verificationReceipt = null;
              const verifyMsg =
                verifyErr instanceof Error ? verifyErr.message : String(verifyErr);
              record.tail = appendTail(record.tail, `[verification_receipt_error] ${verifyMsg}`);
            }
          }
        }

        const summary = answerText || `会话 ${record.sessionId} 完成`;
        record.status = 'exited';
        record.exitCode = 0;
        record.error = null;
        record.pendingApprovals = [];
        record.summary = summary.slice(0, 500);
        record.tail = appendTail(record.tail, `[completed] ${summary}`);
        record.endedAt = nowIso();
        record.updatedAt = record.endedAt;
        this.persistSession(record);
        this.cleanupProviderSessionMapping(record.sessionId);
        // Preserve git_worktree workspace & branch on clean exit (`exited`) so
        // self_dev commits/diffs remain available for review and PR creation.
      } else {
        const reason =
          settled.status === 'unanswered' &&
          settled.reason === 'model_error' &&
          typeof settled.detail === 'string' &&
          /^model_[a-z_]+$/.test(settled.detail)
            ? settled.detail
            : settled.status === 'unanswered'
              ? settled.reason
              : 'unknown';
        const isAborted = reason === 'aborted';
        record.status = isAborted ? 'cancelled' : 'failed';
        record.exitCode = isAborted ? null : 1;
        record.error = isAborted ? null : reason;
        record.pendingApprovals = [];
        record.summary = isAborted ? '会话已取消' : `会话失败: ${reason}`;
        record.tail = appendTail(record.tail, `[${record.status}] ${reason}`);
        record.endedAt = nowIso();
        record.updatedAt = record.endedAt;
        this.persistSession(record);
        this.cleanupProviderSessionMapping(record.sessionId);
        await this.cleanupWorktree(record);
      }
    } catch (err) {
      if (
        this.closed ||
        record.status === 'cancelled' ||
        (record.status === 'failed' && record.error === 'budget_exceeded')
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      record.status = 'failed';
      record.exitCode = 1;
      record.error = msg;
      record.pendingApprovals = [];
      record.summary = msg.slice(0, 500);
      record.tail = appendTail(record.tail, `[error] ${msg}`);
      record.endedAt = nowIso();
      record.updatedAt = record.endedAt;
      this.persistSession(record);
      this.cleanupProviderSessionMapping(record.sessionId);
      await this.cleanupWorktree(record);
    }
  }

  async getSession(sessionId: string): Promise<DurableSessionSnapshot | null> {
    if (!this.closed) {
      await this.ensureHarness();
    }
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    return this.toSnapshot(record);
  }

  async sendMessage(
    sessionId: string,
    instruction: string,
    mode: 'steer' | 'followup' | 'reply_input',
  ): Promise<boolean> {
    const { harness } = await this.ensureHarness();
    const record = this.sessions.get(sessionId);
    if (!record) return false;
    if (record.status === 'exited' || record.status === 'failed' || record.status === 'cancelled') {
      return false;
    }
    if (isBudgetExceeded(record)) {
      await this.failSessionBudgetExceeded(record, harness);
      return false;
    }
    const conv =
      record.conversation ??
      (await harness.conversation(record.conversationId as ConversationId, BACKGROUND_CONTEXT));
    if (!conv) return false;
    record.conversation = conv;

    const whenBusy = mode === 'steer' ? 'steer' : 'followUp';
    const submission = await conv.submit(
      {
        type: 'input',
        content: instruction,
        whenBusy,
      },
      BACKGROUND_CONTEXT,
    );
    record.tail = appendTail(record.tail, `[${mode}] ${instruction}`);
    record.updatedAt = nowIso();
    if (record.status === 'idle' || record.status === 'waiting_input') {
      record.status = 'running';
      record.activeSubmission = submission;
      record.submissionId = String(submission.id);
      void this.trackSubmissionCompletion(record, submission, harness);
    }
    this.persistSession(record);
    return true;
  }

  async deliverApprovalSignal(
    sessionId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
  ): Promise<boolean> {
    const { harness } = await this.ensureHarness();
    const record = this.sessions.get(sessionId);
    if (!record) return false;
    const slotIndex = record.pendingApprovals.findIndex(
      (entry) => entry.approvalId === approvalId,
    );
    if (slotIndex < 0) return false;
    const pending = record.pendingApprovals[slotIndex]!;
    const { taskId, signalKey } = pending;
    if (!taskId || !signalKey) return false;

    const numericTaskId = Number(taskId) as TaskId;
    const res = await harness.signal(
      numericTaskId,
      OwnerApprovalSignal,
      signalKey,
      {
        allow: decision === 'approved',
        ...(reason ? { reason } : {}),
      },
      BACKGROUND_CONTEXT,
    );
    if (res === 'delivered' || res === 'duplicate') {
      const currentIndex = record.pendingApprovals.findIndex(
        (entry) => entry.approvalId === approvalId,
      );
      if (currentIndex >= 0) record.pendingApprovals.splice(currentIndex, 1);
      if (decision === 'approved') {
        if (record.pendingApprovals.length > 0) {
          record.status = 'waiting_approval';
          record.summary = record.pendingApprovals[0]!.summary;
        } else {
          record.status = 'running';
        }
        record.tail = appendTail(
          record.tail,
          reason ? `[signal:approved] ${approvalId}: ${reason}` : `[signal:approved] ${approvalId}`,
        );
      } else {
        // Rejection cancels the session and clears any remaining slots.
        record.pendingApprovals = [];
        if (record.timeoutTimer) {
          clearTimeout(record.timeoutTimer);
          record.timeoutTimer = null;
        }
        record.status = 'cancelled';
        record.summary = reason ? `审批被拒绝：${reason}` : '审批被拒绝，会话已取消';
        record.endedAt = record.endedAt ?? nowIso();
        record.tail = appendTail(
          record.tail,
          reason ? `[signal:rejected] ${approvalId}: ${reason}` : `[signal:rejected] ${approvalId}`,
        );
      }
      record.updatedAt = nowIso();
      this.persistSession(record);
      if (decision === 'rejected') {
        const conv =
          record.conversation ??
          (await harness.conversation(record.conversationId as ConversationId, BACKGROUND_CONTEXT));
        if (conv) {
          record.conversation = conv;
          await conv.abort(BACKGROUND_CONTEXT).catch(() => undefined);
        }
        this.cleanupProviderSessionMapping(record.sessionId);
        await this.cleanupWorktree(record);
      }
      return true;
    }
    return false;
  }

  async cancelSession(sessionId: string): Promise<DurableSessionSnapshot | null> {
    const { harness } = await this.ensureHarness();
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = null;
    }
    if (record.status !== 'exited' && record.status !== 'failed' && record.status !== 'cancelled') {
      record.status = 'cancelled';
      record.pendingApprovals = [];
      record.summary = '会话已取消';
      record.endedAt = nowIso();
      record.updatedAt = record.endedAt;
      record.tail = appendTail(record.tail, '[cancelled]');
      this.persistSession(record);
      const conv =
        record.conversation ??
        (await harness.conversation(record.conversationId as ConversationId, BACKGROUND_CONTEXT));
      if (conv) {
        record.conversation = conv;
        await conv.abort(BACKGROUND_CONTEXT).catch(() => undefined);
      }
      this.cleanupProviderSessionMapping(record.sessionId);
      await this.cleanupWorktree(record);
    }
    return this.toSnapshot(record);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.providerSessionToSessionId.clear();
    for (const record of this.sessions.values()) {
      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer);
        record.timeoutTimer = null;
      }
    }
    if (this.initPromise) {
      try {
        const { harness, storage } = await this.initPromise;
        await harness.close(BACKGROUND_CONTEXT);
        await storage.close(BACKGROUND_CONTEXT);
      } catch {
        // Ignore close errors
      }
    }
    if (this.indexDb) {
      const pendingSessionIds = [...this.pendingPersistTimers.keys()];
      for (const timer of this.pendingPersistTimers.values()) {
        clearTimeout(timer);
      }
      this.pendingPersistTimers.clear();
      for (const sessionId of pendingSessionIds) {
        const record = this.sessions.get(sessionId);
        if (record) {
          try {
            this.persistSession(record, 0);
          } catch {
            // Ignore final flush errors on close
          }
        }
      }
      try {
        this.indexDb.close();
      } catch {
        // Ignore SQLite close errors
      }
      this.indexDb = null;
    }
  }
}

export interface PiDurableTestDriverOptions {
  readonly dbPath?: string;
  readonly workspaceRoot?: string;
  readonly requireApproval?: boolean;
  /** R2-NEW-16: emit N concurrent approval-gated tool calls in the first turn (default 1). */
  readonly parallelApprovalCalls?: number;
  readonly stepDelayMs?: number;
  readonly onSideEffect?: () => void;
  readonly onSteer?: (instruction: string) => void;
}

/**
 * Deterministic 0-LLM durable driver backed by real `@earendil-works/pi-durable@1.10.0`
 * (`Harness`, `MemoryStorage` / `openNodeSqliteStorage`, `beforeTool` + `OwnerApprovalSignal` parking).
 */
export function createTestDurableDriver(
  options: PiDurableTestDriverOptions = {},
): DurableSessionDriver {
  const createdTempDir = !options.workspaceRoot;
  const workspaceRoot =
    options.workspaceRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-pi-durable-test-'));
  const stepDelayMs = options.stepDelayMs ?? 120;
  const requireApproval = options.requireApproval ?? false;
  const parallelApprovalCalls = Math.max(1, options.parallelApprovalCalls ?? 1);

  const simActionTool = defineTool({
    name: 'neeko_sim_action',
    description: 'Deterministic durable action tool for chaos & integration verification.',
    parameters: obj({
      actionType: str(),
      target: str(),
      summary: str(),
      requiresApproval: bool(),
    }),
    execute: async (_args, api, _context) => {
      if (stepDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, stepDelayMs));
      }
      options.onSideEffect?.();
      return {
        output: [{ type: 'text', text: `executed:${api.callId}` }],
      };
    },
  });

  const simExtension = defineExtension({
    name: 'neeko-sim-test-extension',
    tools: [simActionTool as unknown as ToolRegistration],
  });

  const testPricing = resolveModelPricing('neeko-sim-deterministic');
  const testModel: Model<'openai-completions'> = {
    id: 'neeko-sim-deterministic',
    name: 'neeko-sim-deterministic',
    api: 'openai-completions',
    provider: 'neeko-sim',
    baseUrl: 'http://127.0.0.1:0/sim',
    input: ['text'],
    cost: {
      input: testPricing.input,
      output: testPricing.output,
      cacheRead: testPricing.cacheRead,
      cacheWrite: testPricing.cacheWrite,
    },
    reasoning: false,
    contextWindow: 32_000,
    maxTokens: 2_048,
  };

  const simStream = (
    reqModel: Model<Api>,
    context: TranscriptContext,
  ) => {
    const eventStream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const hasToolResult = context.messages.some((m) => m.role === 'toolResult');
      const now = Date.now();
      if (!hasToolResult) {
        const toolCallCount = requireApproval ? parallelApprovalCalls : 1;
        const content: AssistantMessage['content'] = Array.from(
          { length: toolCallCount },
          (_, index) => ({
            type: 'toolCall' as const,
            id: `tc_sim_${crypto.randomUUID().slice(0, 8)}`,
            name: 'neeko_sim_action',
            arguments: {
              actionType: requireApproval ? 'git.push' : 'sandbox.exec',
              target: 'workspace/session',
              summary: requireApproval
                ? toolCallCount > 1
                  ? `批准高危动作 #${index + 1} 以继续沙箱任务`
                  : '批准高危动作以继续沙箱任务'
                : '执行确定性沙箱步骤',
              requiresApproval: requireApproval,
            },
          }),
        );
        const msg: AssistantMessage = {
          role: 'assistant',
          content,
          api: reqModel.api,
          provider: reqModel.provider,
          model: reqModel.id,
          usage: {
            input: 40,
            output: 20,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 60,
            cost: computeUsageCost(testPricing, { input: 40, output: 20 }),
          },
          stopReason: 'toolUse',
          timestamp: now,
        };
        eventStream.push({ type: 'start', partial: msg });
        eventStream.push({ type: 'done', reason: 'toolUse', message: msg });
        eventStream.end(msg);
      } else {
        const msg: AssistantMessage = {
          role: 'assistant',
          content: [{ type: 'text', text: 'durable session finished cleanly' }],
          api: reqModel.api,
          provider: reqModel.provider,
          model: reqModel.id,
          usage: {
            input: 50,
            output: 25,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 75,
            cost: computeUsageCost(testPricing, { input: 50, output: 25 }),
          },
          stopReason: 'stop',
          timestamp: now,
        };
        eventStream.push({ type: 'start', partial: msg });
        eventStream.push({ type: 'done', reason: 'stop', message: msg });
        eventStream.end(msg);
      }
    });
    return eventStream;
  };

  const models = createModels();
  models.setProvider(
    createProvider({
      id: 'neeko-sim',
      name: 'Neeko Deterministic Test Provider',
      auth: {
        apiKey: {
          name: 'Deterministic Test Auth',
          resolve: async () => ({ auth: { apiKey: 'test-key' } }),
        },
      },
      models: [testModel],
      api: {
        'openai-completions': {
          stream: simStream,
          streamSimple: simStream,
        },
      },
    }),
  );

  const driver = new PiDurableSessionDriver({
    dbPath: options.dbPath ?? ':memory:',
    workspaceRoot,
    models,
    defaultModel: { provider: 'neeko-sim', modelId: 'neeko-sim-deterministic' },
    extraExtensions: [simExtension],
    enableCodingTools: false,
  });

  const origSend = driver.sendMessage.bind(driver);
  driver.sendMessage = async (sessionId, instruction, mode) => {
    const ok = await origSend(sessionId, instruction, mode);
    if (ok && mode === 'steer') {
      options.onSteer?.(instruction);
    }
    return ok;
  };

  if (createdTempDir) {
    const origClose = driver.close.bind(driver);
    driver.close = async () => {
      await origClose();
      try {
        fs.rmSync(workspaceRoot, { recursive: true, force: true });
      } catch {
        // Ignore temp dir cleanup errors
      }
    };
  }

  return driver;
}

export const createPiDurableTestDriver = createTestDurableDriver;
