import { z } from 'zod';
import { ApprovalRiskLevelSchema } from './always-on.js';
import { TraceparentSchema } from './traceparent.js';

/**
 * Phase 1 (#26) — Remote task protocol between Neeko's always-on Brain and the
 * physically isolated `apps/mcp-host` execution machine.
 *
 * Keeps `packages/protocol` pure: schemas + deterministic state machine only,
 * zero network I/O and zero AI vendor SDK imports.
 */

export const RemoteTaskDomainSchema = z.enum(['coding', 'browser', 'general']);
export type RemoteTaskDomain = z.infer<typeof RemoteTaskDomainSchema>;

/**
 * Structured browser steps accepted by Brain and mcp-host. The action list is
 * transport/schema only; mcp-host's BrowserActionPolicy remains the authority
 * for tier classification, approval and blocking.
 */
export const BROWSER_STEP_ACTIONS = [
  // Tier 0 (read-only)
  'navigate',
  'extract_text',
  'snapshot',
  'screenshot',
  'scroll',
  'read_feed',
  // Tier 1 (outward social change — always need_approval)
  'post',
  'reply',
  'comment',
  'like',
  'follow',
  'send_dm',
  'submit_form',
  'upload_file',
  'click_mutating',
  // Tier 2 (hard-blocked even with an approval)
  'export_cookies',
  'change_account_security',
] as const;

export const BrowserStepActionSchema = z.enum(BROWSER_STEP_ACTIONS);
export type BrowserStepAction = z.infer<typeof BrowserStepActionSchema>;

export const BrowserStepSchema = z.object({
  action: BrowserStepActionSchema,
  url: z.string().optional(),
  selector: z.string().optional(),
  text: z.string().optional(),
  targetLabel: z.string().optional(),
});
export type BrowserStep = z.infer<typeof BrowserStepSchema>;

export const BrowserTaskInputSchema = z.object({
  steps: z.array(BrowserStepSchema).min(1).max(40),
  allowedDomains: z.array(z.string().min(1)).max(50).optional(),
});
export type BrowserTaskInput = z.infer<typeof BrowserTaskInputSchema>;

export const RemoteTaskStatusSchema = z.enum([
  'queued',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type RemoteTaskStatus = z.infer<typeof RemoteTaskStatusSchema>;

export const TERMINAL_REMOTE_TASK_STATUSES: ReadonlySet<RemoteTaskStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

const ALLOWED_TRANSITIONS: Record<RemoteTaskStatus, ReadonlySet<RemoteTaskStatus>> = {
  queued: new Set(['queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled']),
  running: new Set(['running', 'waiting_approval', 'completed', 'failed', 'cancelled']),
  waiting_approval: new Set(['waiting_approval', 'running', 'completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export function isTerminalRemoteTaskStatus(status: RemoteTaskStatus): boolean {
  return TERMINAL_REMOTE_TASK_STATUSES.has(status);
}

/**
 * 判断状态迁移是否合法：
 * - 终态（completed / failed / cancelled）不可被任何后续或乱序事件回退或覆盖。
 * - 非终态允许同态幂等更新（如 running -> running 更新进度摘要）。
 */
export function canTransitionRemoteTaskStatus(
  from: RemoteTaskStatus,
  to: RemoteTaskStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from].has(to);
}

export const RemoteTaskArtifactRefSchema = z.object({
  kind: z.enum(['pr', 'diff', 'log', 'screenshot', 'file', 'url']),
  label: z.string().min(1),
  uri: z.string().min(1),
});
export type RemoteTaskArtifactRef = z.infer<typeof RemoteTaskArtifactRefSchema>;

const GIT_COMMIT_SHA_REGEX = /^[0-9a-f]{40}$/i;

/**
 * Execution-domain Git receipt (P0-B4a).
 *
 * Collected directly by the execution domain holding the isolated git worktree
 * (never synthesized by Brain or trusted from HTTP callers). Bound to jobId,
 * requestId, workspaceDir, and branchName; optional on wire payloads so older
 * hosts stay schema-compatible while Self-Evo fails closed when missing.
 */
export const ExecutionGitReceiptSchema = z.object({
  jobId: z.string().min(1),
  requestId: z.string().min(1).optional(),
  workspaceDir: z.string().min(1),
  branchName: z.string().min(1),
  baseCommit: z.string().regex(GIT_COMMIT_SHA_REGEX, 'baseCommit must be a 40-char hex git SHA'),
  headCommit: z.string().regex(GIT_COMMIT_SHA_REGEX, 'headCommit must be a 40-char hex git SHA'),
  worktreeClean: z.boolean(),
  dirtyPaths: z.array(z.string().min(1)).default([]),
  changedPaths: z.array(z.string().min(1)).default([]),
  symlinkPaths: z.array(z.string().min(1)).default([]),
  collectedAt: z.string().datetime(),
});
export type ExecutionGitReceipt = z.infer<typeof ExecutionGitReceiptSchema>;

export const RemoteTaskSchema = z.object({
  jobId: z.string().min(1),
  requestId: z.string().min(1),
  hostId: z.string().min(1),
  toolName: z.string().min(1),
  domain: RemoteTaskDomainSchema,
  status: RemoteTaskStatusSchema,
  summary: z.string().default(''),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema).default([]),
  approvalId: z.string().min(1).nullable().optional(),
  errorMessage: z.string().nullable().optional(),
  gitReceipt: ExecutionGitReceiptSchema.nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable().optional(),
  /** W3C trace context of the originating Brain turn (async correlation). */
  traceparent: TraceparentSchema.optional(),
});
export type RemoteTask = z.infer<typeof RemoteTaskSchema>;

export const RemoteTaskEventKindSchema = z.enum([
  'progress',
  'need_approval',
  'completed',
  'failed',
  'cancelled',
]);
export type RemoteTaskEventKind = z.infer<typeof RemoteTaskEventKindSchema>;

const BaseRemoteTaskEventFields = {
  eventId: z.string().min(1),
  jobId: z.string().min(1),
  requestId: z.string().min(1),
  hostId: z.string().min(1),
  timestamp: z.string().datetime(),
  /** Echoed from the originating remote_task so callbacks can Span Link back. */
  traceparent: TraceparentSchema.optional(),
};

export const RemoteTaskProgressEventSchema = z.object({
  ...BaseRemoteTaskEventFields,
  kind: z.literal('progress'),
  summary: z.string().min(1),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema).default([]),
});
export type RemoteTaskProgressEvent = z.infer<typeof RemoteTaskProgressEventSchema>;

export const RemoteTaskNeedApprovalEventSchema = z.object({
  ...BaseRemoteTaskEventFields,
  kind: z.literal('need_approval'),
  /**
   * Host-side approval id (`appr_…` minted by the JobManager). It MUST round-trip
   * verbatim: `tasks.approve` only accepts the id the host is actually waiting on.
   * Optional for rolling upgrades (host and Brain ship as separate containers); a
   * Brain without it can still reconstruct the id from `tasks.status`.
   */
  approvalId: z.string().min(1).optional(),
  actionType: z.string().min(1),
  target: z.string().min(1),
  summary: z.string().min(1),
  riskLevel: ApprovalRiskLevelSchema,
  expiresAt: z.string().datetime().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export type RemoteTaskNeedApprovalEvent = z.infer<typeof RemoteTaskNeedApprovalEventSchema>;

export const RemoteTaskCompletedEventSchema = z.object({
  ...BaseRemoteTaskEventFields,
  kind: z.literal('completed'),
  summary: z.string().min(1),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema).default([]),
  gitReceipt: ExecutionGitReceiptSchema.optional(),
});
export type RemoteTaskCompletedEvent = z.infer<typeof RemoteTaskCompletedEventSchema>;

export const RemoteTaskFailedEventSchema = z.object({
  ...BaseRemoteTaskEventFields,
  kind: z.literal('failed'),
  errorMessage: z.string().min(1),
  summary: z.string().default(''),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema).default([]),
});
export type RemoteTaskFailedEvent = z.infer<typeof RemoteTaskFailedEventSchema>;

export const RemoteTaskCancelledEventSchema = z.object({
  ...BaseRemoteTaskEventFields,
  kind: z.literal('cancelled'),
  reason: z.string().default(''),
});
export type RemoteTaskCancelledEvent = z.infer<typeof RemoteTaskCancelledEventSchema>;

export const RemoteTaskEventSchema = z.discriminatedUnion('kind', [
  RemoteTaskProgressEventSchema,
  RemoteTaskNeedApprovalEventSchema,
  RemoteTaskCompletedEventSchema,
  RemoteTaskFailedEventSchema,
  RemoteTaskCancelledEventSchema,
]);
export type RemoteTaskEvent = z.infer<typeof RemoteTaskEventSchema>;

export function remoteTaskEventKindToStatus(kind: RemoteTaskEventKind): RemoteTaskStatus {
  switch (kind) {
    case 'progress':
      return 'running';
    case 'need_approval':
      return 'waiting_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }
}

// ---- RemoteTaskControl（submit / status / cancel / steer / approve） ----

export const RemoteTaskSubmitInputSchema = z.object({
  requestId: z.string().min(1),
  toolName: z.string().min(1),
  domain: RemoteTaskDomainSchema,
  arguments: z.record(z.string(), z.unknown()).default({}),
  callbackUrl: z.string().url().optional(),
  ttlMs: z.number().int().positive().optional(),
  /** W3C trace context of the Brain turn that submitted this task. */
  traceparent: TraceparentSchema.optional(),
});
export type RemoteTaskSubmitInput = z.infer<typeof RemoteTaskSubmitInputSchema>;

export const RemoteTaskSubmitOutputSchema = z.object({
  jobId: z.string().min(1),
  requestId: z.string().min(1),
  status: RemoteTaskStatusSchema,
  acceptedAt: z.string().datetime(),
});
export type RemoteTaskSubmitOutput = z.infer<typeof RemoteTaskSubmitOutputSchema>;

export const RemoteTaskStatusInputSchema = z.object({
  jobId: z.string().min(1),
});
export type RemoteTaskStatusInput = z.infer<typeof RemoteTaskStatusInputSchema>;

export const RemoteTaskStatusOutputSchema = z.object({
  jobId: z.string().min(1),
  status: RemoteTaskStatusSchema,
  summary: z.string().default(''),
  artifactRefs: z.array(RemoteTaskArtifactRefSchema).default([]),
  errorMessage: z.string().nullable().optional(),
  /** Present while `status === 'waiting_approval'`; lets a lost callback recover. */
  approvalId: z.string().min(1).optional(),
  /** Host-local workspace path for durable sessions (isolation receipt). */
  workspaceDir: z.string().min(1).optional(),
  /** Actual git branch created for `git_worktree` durable sessions. */
  worktreeBranch: z.string().min(1).optional(),
  /** Execution-domain Git receipt captured on terminal completion of worktree sessions. */
  gitReceipt: ExecutionGitReceiptSchema.optional(),
  updatedAt: z.string().datetime(),
});
export type RemoteTaskStatusOutput = z.infer<typeof RemoteTaskStatusOutputSchema>;

export const RemoteTaskCancelInputSchema = z.object({
  jobId: z.string().min(1),
  reason: z.string().optional(),
});
export type RemoteTaskCancelInput = z.infer<typeof RemoteTaskCancelInputSchema>;

export const RemoteTaskSteerInputSchema = z.object({
  jobId: z.string().min(1),
  instruction: z.string().min(1),
});
export type RemoteTaskSteerInput = z.infer<typeof RemoteTaskSteerInputSchema>;

export const RemoteTaskApproveInputSchema = z.object({
  jobId: z.string().min(1),
  approvalId: z.string().min(1),
  decision: z.enum(['approved', 'rejected']),
  note: z.string().optional(),
});
export type RemoteTaskApproveInput = z.infer<typeof RemoteTaskApproveInputSchema>;

export const RemoteTaskControlAckSchema = z.object({
  jobId: z.string().min(1),
  accepted: z.boolean(),
  status: RemoteTaskStatusSchema,
  message: z.string().optional(),
});
export type RemoteTaskControlAck = z.infer<typeof RemoteTaskControlAckSchema>;

/**
 * Sentinel `errorMessage` returned by `tasks.status` when the host has no record
 * of the jobId. It is explicitly NOT a terminal signal: a host restart can lose
 * its snapshot while the work is still alive, so only the local TTL may settle it.
 */
export const REMOTE_TASK_JOB_NOT_FOUND = 'job_not_found_on_host' as const;
