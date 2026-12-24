import crypto from 'node:crypto';
import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import { ATTR, SPAN_NAMES, getTracer } from '@neeko/telemetry';
import {
  BrainCooldownError,
  isTerminalRemoteTaskStatus,
  remoteTaskEventKindToStatus,
  REMOTE_TASK_JOB_NOT_FOUND,
  RemoteTaskApproveInputSchema,
  RemoteTaskCancelInputSchema,
  RemoteTaskControlAckSchema,
  RemoteTaskEventSchema,
  RemoteTaskSchema,
  RemoteTaskStatusOutputSchema,
  RemoteTaskSteerInputSchema,
  RemoteTaskSubmitInputSchema,
  RemoteTaskSubmitOutputSchema,
  RemoteTaskUsageSchema,
  systemClock,
  type AgentSessionMode,
  type AgentSessionRecord,
  type Clock,
  type RemoteTask,
  type RemoteTaskArtifactRef,
  type RemoteTaskControlAck,
  type RemoteTaskEvent,
  type RemoteTaskStatusOutput,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import {
  LeaseLostError,
  type RemoteTaskSubmitIntentRecord,
  type RemoteTaskWriteFence,
  type SqliteBrainStore,
  type StoredApprovalRecord,
} from './brain-store.js';
import {
  HostRegistry,
  RemoteHostConfigSchema,
  type RegisteredRemoteHost,
} from './host-registry.js';
import { parseControlPayload } from './http-utils.js';
import { emitSessionProjection } from './projection-bus.js';
import type { McpActionPlugin } from './tools/mcp-plugin.js';

/**
 * `RemoteTaskCoordinator` (Phase 3, issue #37): the async remote-task loop
 * between Neeko's Brain and the physically isolated `apps/mcp-host`.
 *
 * - Non-blocking dispatch: `submitTask()` returns within milliseconds so
 *   GovernedBrain can keep chatting (`tasks.submit` short-commit contract).
 * - Callback consumption: `handleTaskEvent()` applies protocol state-machine
 *   transitions, `need_approval` fans into the existing `DeferredApproval` CAS
 *   flow, terminal states emit a `ToolFact` + Outbox report.
 * - Reconciliation: `reconcileActiveTasks()` runs inside `GovernedBrain.tick()`
 *   — sweeps expired zombie tasks and polls `tasks.status` for active tasks
 *   whose callbacks went missing.
 */

/**
 * The complete storage surface used by the remote-task coordinator. Keeping it
 * as an explicit `Pick` makes the production SplitBrainStore delegation
 * contract compiler-checked instead of relying on a cast to SqliteBrainStore.
 */
export type RemoteTaskStore = Pick<
  SqliteBrainStore,
  | 'createRemoteTaskWithSession'
  | 'getSubmitIntent'
  | 'createSubmitIntent'
  | 'markSubmitIntentAmbiguous'
  | 'markSubmitIntentDefinitelyNotAccepted'
  | 'prepareSubmitIntentNextAttempt'
  | 'listPendingSubmitIntents'
  | 'acceptRemoteTaskSubmitIntent'
  | 'getAgentSessionByJobId'
  | 'upsertAgentSession'
  | 'transitionRemoteTaskStatus'
  | 'transitionRemoteTaskToWaitingApproval'
  | 'getRemoteTask'
  | 'getRemoteTaskByRequestId'
  | 'expireStaleRemoteTasks'
  | 'listActiveRemoteTasks'
  | 'listApprovalsByTaskProgressId'
  | 'getApproval'
  | 'getSystemState'
  | 'setSystemState'
> & {
  /** Optional read-only row existence check (SqliteBrainStore & SplitBrainStore brain route). */
  hasSystemState?(key: string): boolean;
};

export interface ExternalAsyncOutboxMedia {
  readonly kind: 'video';
  readonly jobId: string;
  readonly fileName: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly durationSec?: number;
}

export interface ExternalAsyncJobPollResult {
  readonly status: RemoteTask['status'];
  readonly summary: string;
  readonly artifactRefs?: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string;
  readonly costUsdMicros?: number;
  readonly outboxMedia?: ExternalAsyncOutboxMedia;
}

export interface ExternalAsyncJobDriver {
  readonly hostId: string;
  readonly domain: RemoteTask['domain'];
  pollJob(task: RemoteTask): Promise<ExternalAsyncJobPollResult>;
  cancelJob?(task: RemoteTask, reason?: string): Promise<void>;
}

export interface RegisterExternalTaskParams {
  readonly requestId?: string;
  readonly hostId: string;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly summary: string;
  readonly ttlMs?: number;
  readonly traceparent?: string;
}

export interface RemoteTaskCoordinatorOptions {
  readonly brainStore: RemoteTaskStore;
  /** Multi-host registry (Slice M-1). Takes precedence over legacy `mcpPlugin`/`hostId`. */
  readonly hostRegistry?: HostRegistry;
  /** External async HTTP API job drivers (e.g. Agnes Video) sharing the SQLite ledger. */
  readonly externalDrivers?: readonly ExternalAsyncJobDriver[];
  /** Legacy single-host control caller (kept for backward compatibility & unit tests). */
  readonly mcpPlugin?: McpActionCaller | null;
  readonly clock?: Clock;
  /** Legacy default hostId (optional when `hostRegistry` is provided). */
  readonly hostId?: string;
  readonly callbackUrl?: string;
  readonly defaultTtlMs?: number;
  readonly stalePollAfterMs?: number;
  /** Cooldown duration marked on a host after retryable submit failure (default 60s). */
  readonly failoverCooldownMs?: number;
  /** Progress notifications are throttled to at most one Outbox message per interval. */
  readonly progressNotifyIntervalMs?: number;
  /** AUD-26c: bounded attempts per approval-forward call before reconcile retries (default 2). */
  readonly approvalForwardMaxAttempts?: number;
  /** AUD-26c: delay between in-call approval-forward retries (default 150ms). */
  readonly approvalForwardRetryDelayMs?: number;
  /** PM-REM-03: max durable reconcile retry rounds for rejected approvals (default 6). */
  readonly approvalForwardReconcileMaxAttempts?: number;
  /** PM-REM-03: exponential backoff base ms after a reconcile retry fails (default 15s). */
  readonly approvalForwardBackoffBaseMs?: number;
  /** PM-REM-03: cap for reconcile rejection-forward backoff ms (default 300s). */
  readonly approvalForwardBackoffMaxMs?: number;
  /** Optional unified projection bus; `submitTask()` emits `session.started` into it. */
  readonly projectionBus?: UnifiedProjectionBusPort;
  /** Fired when an on-demand reconnect brings at least one offline host back online. */
  readonly onHostsReconnected?: () => void;
  /** Fired when submitTask leaves a prepared/ambiguous intent needing reconciliation. */
  readonly onPendingSubmitIntent?: () => void;
  /** REV-R2-02: fired only after manual `delivery_failed` -> `pending_delivery` re-arm is persisted. */
  readonly onApprovalForwardAlertRearmed?: () => void | Promise<void>;
  readonly tracer?: Tracer;
}

export interface SubmitRemoteTaskParams {
  readonly requestId?: string;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly arguments?: Record<string, unknown>;
  /** Optional target hostId; pinning disables automatic failover. */
  readonly preferredHostId?: string;
  readonly ttlMs?: number;
  readonly traceparent?: string;
}

export interface SubmitRemoteTaskResult {
  readonly jobId: string;
  readonly requestId: string;
  readonly hostId: string;
  readonly status: RemoteTask['status'];
  readonly summary: string;
  readonly created: boolean;
}

export type McpActionCaller = Pick<
  McpActionPlugin,
  'invokeControlTool'
>;

export type RemoteTaskNotifyKind =
  | 'progress'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * Structured milestone notification (no mechanical prose template). Hosts
 * personalize it via Deferred Stage B expressWithGuardrails().
 */
export interface RemoteTaskNotifyMessage {
  readonly kind: RemoteTaskNotifyKind;
  readonly jobId: string;
  readonly domain?: RemoteTask['domain'];
  readonly summary: string;
  readonly priority: 'low' | 'normal' | 'high';
  readonly approvalId?: string | null;
  readonly artifactRefs?: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string | null;
  readonly outboxMedia?: ExternalAsyncOutboxMedia;
}

export type RemoteTaskNotify = (message: RemoteTaskNotifyMessage) => void;

const APPROVAL_ACTION_TYPE = 'mcp_host.approve' as const;

const PRECONNECT_DEFINITE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_INVALID_VERIFY_RESPONSE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const DEFINITE_HOST_REJECTION_CODES = new Set([
  'machine_cooldown',
  'bad_request',
  'invalid_argument',
  'validation_error',
  'unprocessable_entity',
]);

interface SubmitFailureClassification {
  readonly outcome: 'definitely_not_accepted' | 'ambiguous';
  readonly reason: string;
}

/**
 * T7 ND-01 strict allowlist: only outcomes that PROVE no request bytes could
 * have created a host task may fail over. Every other error is ambiguous and
 * must stay on the same host/attempt for reconciliation.
 */
function classifySubmitFailure(err: unknown): SubmitFailureClassification {
  const record =
    err !== null && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const numericCandidates: number[] = [];
  for (const key of ['status', 'statusCode', 'code'] as const) {
    const value = record?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) numericCandidates.push(value);
  }
  const message = err instanceof Error ? err.message : String(err ?? '');

  // F5: HTTP 5xx always takes precedence over allowlist regex matching so a
  // 5xx body mentioning e.g. "invalid_argument" or "certificate" cannot trigger
  // host failover.
  for (const status of numericCandidates) {
    if (status >= 500 && status <= 599) {
      return { outcome: 'ambiguous', reason: `http_${status}` };
    }
  }
  if (
    /\bHTTP(?:\/\d(?:\.\d)?)?[\s/:-]*5\d\d\b/i.test(message) ||
    /\bstatus(?:Code)?\s*[:=]?\s*5\d\d\b/i.test(message)
  ) {
    return { outcome: 'ambiguous', reason: 'http_5xx' };
  }

  if (err instanceof BrainCooldownError) {
    return { outcome: 'definitely_not_accepted', reason: 'machine_cooldown' };
  }

  for (const status of numericCandidates) {
    if (status === 400 || status === 422) {
      return { outcome: 'definitely_not_accepted', reason: `http_${status}` };
    }
  }

  const code = typeof record?.['code'] === 'string' ? record['code'] : undefined;
  if (code && DEFINITE_HOST_REJECTION_CODES.has(code)) {
    return { outcome: 'definitely_not_accepted', reason: code };
  }
  if (code && PRECONNECT_DEFINITE_ERROR_CODES.has(code)) {
    return { outcome: 'definitely_not_accepted', reason: code };
  }

  if (/\bmachine_cooldown\b/i.test(message)) {
    return { outcome: 'definitely_not_accepted', reason: 'machine_cooldown' };
  }
  if (
    /\bHTTP[\s/:-]*(400|422)\b/i.test(message) ||
    /\bstatus(?:Code)?\s*[:=]?\s*(400|422)\b/i.test(message) ||
    /\b(?:400|422)\s*(?:bad request|unprocessable entity|validation(?:_error)?|invalid_argument)\b/i.test(
      message,
    ) ||
    /\b(?:bad_request|invalid_argument|validation_error|unprocessable_entity)\b/i.test(message)
  ) {
    return { outcome: 'definitely_not_accepted', reason: 'http_400_422' };
  }
  if (
    /\bECONNREFUSED\b/.test(message) ||
    /\b(?:ENOTFOUND|EAI_AGAIN)\b/.test(message) ||
    /\bgetaddrinfo\b/i.test(message) ||
    /\b(?:tls|ssl)[\s_-]*handshake\b/i.test(message) ||
    /\b(?:certificate|x509)\b/i.test(message)
  ) {
    return { outcome: 'definitely_not_accepted', reason: 'preconnect_failure' };
  }

  return { outcome: 'ambiguous', reason: 'ambiguous_transport_or_host_error' };
}

function submitErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'Unknown submit failure');
}

function buildLegacyHostRegistry(
  hostId: string,
  mcpPlugin: McpActionCaller,
  clock: Clock,
  defaultCooldownMs: number,
): HostRegistry {
  const config = RemoteHostConfigSchema.parse({
    hostId,
    endpointUrl: 'http://127.0.0.1:4102/mcp',
    driver: 'mcp_task_host',
    capabilities: ['coding', 'self_dev', 'research', 'browser'],
    priority: 100,
  });
  return new HostRegistry({
    clock,
    defaultCooldownMs,
    hosts: [
      {
        hostId,
        config,
        driver: 'mcp_task_host',
        boxType: 'instabox',
        capabilities: new Set(config.capabilities),
        plugin: mcpPlugin,
      },
    ],
  });
}

/** Legacy pre-v2 shape, read-only for one-way migration. */
interface ApprovalForwardRetryEntry {
  readonly approvalId: string;
  readonly jobId: string;
  readonly attempts: number;
  readonly nextRetryAtMs: number;
  readonly lastError: string;
  readonly exhausted: boolean;
  readonly alerted: boolean;
  readonly updatedAt: string;
}

type ApprovalForwardRetryState = Record<string, ApprovalForwardRetryEntry>;

const APPROVAL_FORWARD_STATE_KEY = 'remote_approval_forward_state';
const APPROVAL_FORWARD_LEDGER_V2_KEY = 'remote_approval_forward_state_v2';
const MAX_PERSISTED_FORWARD_ENTRIES = 200;

type ForwardRecordState = 'pending' | 'retrying' | 'exhausted' | 'resolved' | 'superseded';
export type AlertRecordState =
  | 'pending_delivery'
  | 'dispatching'
  | 'handed_off'
  | 'delivery_failed'
  | 'superseded'
  | 'legacy_unverified';

export const MAX_MANUAL_RETRY_HISTORY = 5;

export interface TrustedManualRetryAuthContext {
  readonly actorId: string;
  readonly authSource: 'x-neeko-internal-token' | 'internal_call';
}

export interface ApprovalAlertManualRetryHistoryEntry {
  readonly eventId: string;
  readonly approvalId: string;
  readonly jobId: string;
  readonly authenticatedActor: string;
  readonly authSource: string;
  readonly requestedReason: string | null;
  readonly reasonSource: 'requester_provided';
  readonly previousState: AlertRecordState;
  readonly nextState: AlertRecordState;
  readonly outcome: 'rearmed';
  readonly manualRetryCount: number;
  readonly timestamp: string;
}

export interface ApprovalForwardAlertView {
  readonly eventId: string;
  readonly approvalId: string;
  readonly jobId: string;
  readonly state: AlertRecordState;
  readonly attempts: number;
  readonly lastError: string;
  readonly updatedAt: string;
  readonly manualRetryCount: number;
  readonly lastManualRetryAt: string | null;
  readonly lastManualRetryBy: string | null;
  readonly lastManualRetryAuthSource: string | null;
  readonly lastManualRetryReason: string | null;
  readonly lastManualRetryReasonSource: 'requester_provided' | null;
  readonly taskStatus: RemoteTask['status'] | null;
  readonly retryable: boolean;
  readonly notRetryableReason: string | null;
}

export type ApprovalForwardAlertsListResult =
  | {
      readonly ledgerStatus: 'ok' | 'missing';
      readonly alerts: readonly ApprovalForwardAlertView[];
    }
  | {
      readonly ledgerStatus: 'corrupt_ledger' | 'storage_error';
      readonly errorCategory: ApprovalForwardLedgerErrorCategory;
    };

export type ManualAlertWakeStatus = 'triggered' | 'failed' | 'not_applicable';

export type RetryApprovalForwardAlertResult =
  | {
      readonly status: 'rearmed';
      readonly eventId: string;
      readonly approvalId: string;
      readonly jobId: string;
      readonly previousState: 'delivery_failed';
      readonly state: 'pending_delivery';
      readonly manualRetryCount: number;
      readonly authenticatedActor: string;
      readonly authSource: string;
      readonly requestedReason: string | null;
      readonly reasonSource: 'requester_provided';
      readonly timestamp: string;
      readonly wakeStatus: ManualAlertWakeStatus;
      readonly wakeError?: string;
    }
  | { readonly status: 'not_found'; readonly approvalId: string }
  | {
      readonly status: 'not_retryable';
      readonly approvalId: string;
      readonly currentState: AlertRecordState;
      readonly reason: string;
    }
  | {
      readonly status: 'conflict';
      readonly approvalId: string;
      readonly currentState: AlertRecordState;
      readonly reason: string;
    }
  | {
      readonly status: LedgerMutationFailureStatus;
      readonly approvalId: string;
      readonly errorCategory: ApprovalForwardLedgerErrorCategory;
      readonly error: string;
    };

function sanitizeControlText(raw: string, maxLen: number): string {
  return raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeRequestedReason(raw: string | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = sanitizeControlText(raw, 300);
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeWakeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const cleaned = sanitizeControlText(msg, 200);
  return cleaned.length > 0 ? cleaned : 'scheduler_wake_failed';
}

function isValidManualRetryHistoryEntry(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (typeof value['eventId'] !== 'string' || value['eventId'].length === 0) return false;
  if (typeof value['approvalId'] !== 'string' || value['approvalId'].length === 0) return false;
  if (typeof value['jobId'] !== 'string' || value['jobId'].length === 0) return false;
  if (typeof value['authenticatedActor'] !== 'string' || value['authenticatedActor'].length === 0) {
    return false;
  }
  if (typeof value['authSource'] !== 'string' || value['authSource'].length === 0) return false;
  if (value['requestedReason'] !== null && typeof value['requestedReason'] !== 'string') {
    return false;
  }
  if (value['reasonSource'] !== 'requester_provided') return false;
  if (typeof value['previousState'] !== 'string' || !ALL_ALERT_RECORD_STATES.has(value['previousState'])) {
    return false;
  }
  if (typeof value['nextState'] !== 'string' || !ALL_ALERT_RECORD_STATES.has(value['nextState'])) {
    return false;
  }
  if (value['outcome'] !== 'rearmed') return false;
  if (!isNonNegativeFiniteNumber(value['manualRetryCount'])) return false;
  if (typeof value['timestamp'] !== 'string' || value['timestamp'].length === 0) return false;
  return true;
}

const ACTIVE_FORWARD_STATES = new Set<ForwardRecordState>(['pending', 'retrying']);
const TERMINAL_FORWARD_STATES = new Set<ForwardRecordState>([
  'exhausted',
  'resolved',
  'superseded',
]);
const ACTIVE_ALERT_STATES = new Set<AlertRecordState>([
  'pending_delivery',
  'dispatching',
  'delivery_failed',
]);
const TERMINAL_ALERT_STATES = new Set<AlertRecordState>([
  'handed_off',
  'legacy_unverified',
  'superseded',
]);

const ALL_FORWARD_RECORD_STATES = new Set<string>([
  ...ACTIVE_FORWARD_STATES,
  ...TERMINAL_FORWARD_STATES,
]);
const ALL_ALERT_RECORD_STATES = new Set<string>([
  ...ACTIVE_ALERT_STATES,
  ...TERMINAL_ALERT_STATES,
]);
const TERMINAL_OUTCOMES = new Set<string>(['exhausted', 'resolved', 'superseded']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

interface ApprovalForwardRecord {
  readonly approvalId: string;
  readonly jobId: string;
  readonly attempts: number;
  readonly nextRetryAtMs: number;
  readonly lastError: string;
  readonly state: ForwardRecordState;
  readonly alertEventId?: string;
  readonly updatedAt: string;
}

interface ApprovalAlertRecord {
  readonly eventId: string;
  readonly approvalId: string;
  readonly jobId: string;
  readonly state: AlertRecordState;
  readonly attempts: number;
  readonly lastError: string;
  readonly updatedAt: string;
  readonly ackBoundary?: 'outbox_persisted';
  readonly manualRetryCount?: number;
  readonly lastManualRetryAt?: string;
  readonly lastManualRetryBy?: string;
  readonly lastManualRetryAuthSource?: string;
  readonly lastManualRetryReason?: string | null;
  readonly lastManualRetryReasonSource?: 'requester_provided';
  readonly manualRetryHistory?: ApprovalAlertManualRetryHistoryEntry[];
}

interface ApprovalTerminalRecord {
  readonly approvalId: string;
  readonly jobId: string;
  readonly outcome: 'exhausted' | 'resolved' | 'superseded';
  readonly updatedAt: string;
  readonly attempts?: number;
  readonly alertEventId?: string;
  readonly alertState?: AlertRecordState;
  readonly alertAttempts?: number;
  readonly alertLastError?: string;
  readonly ackBoundary?: 'outbox_persisted';
  readonly manualRetryCount?: number;
  readonly lastManualRetryAt?: string;
  readonly lastManualRetryBy?: string;
  readonly lastManualRetryAuthSource?: string;
  readonly lastManualRetryReason?: string | null;
  readonly lastManualRetryReasonSource?: 'requester_provided';
}

interface ApprovalForwardLedgerV2 {
  readonly version: 2;
  readonly forwards: Record<string, ApprovalForwardRecord>;
  readonly alerts: Record<string, ApprovalAlertRecord>;
  readonly terminals: Record<string, ApprovalTerminalRecord>;
  readonly migration?: {
    readonly fromLegacyKey: string;
    readonly migratedAt: string;
    readonly entries: Record<string, { alerted: boolean; exhausted: boolean; attempts: number }>;
  };
}

export type SystemStateExistence = 'exists' | 'missing' | 'unknown';

export type ApprovalForwardLedgerErrorCategory =
  | 'ledger_corrupt'
  | 'existence_check_unavailable'
  | 'existence_check_failed'
  | 'existence_check_invalid_return'
  | 'ledger_read_failed'
  | 'ledger_storage_error';

export type PendingApprovalForwardWorkInspection =
  | { readonly status: 'pending'; readonly source: 'v2' | 'legacy' }
  | { readonly status: 'none'; readonly source: 'v2' | 'legacy' | 'missing' }
  | {
      readonly status: 'corrupt';
      readonly key: 'v2' | 'legacy';
      readonly errorCategory: 'ledger_corrupt';
    }
  | {
      readonly status: 'unknown';
      readonly key: 'v2' | 'legacy';
      readonly errorCategory:
        | 'existence_check_unavailable'
        | 'existence_check_failed'
        | 'existence_check_invalid_return'
        | 'ledger_read_failed';
    };

type LedgerMutationFailureStatus = 'rejected_by_lease' | 'corrupt_ledger' | 'storage_error';
type LedgerMutationStatus = 'persisted' | 'skipped' | LedgerMutationFailureStatus;

interface LedgerMutationResult {
  readonly status: LedgerMutationStatus;
  readonly error?: string;
}

type LedgerLoadResult =
  | { readonly ok: true; readonly ledger: ApprovalForwardLedgerV2 }
  | {
      readonly ok: false;
      readonly status: LedgerMutationFailureStatus;
      readonly errorCategory: ApprovalForwardLedgerErrorCategory;
      readonly error: string;
    };

type SystemStateReadOutcome =
  | { readonly kind: 'missing' }
  | { readonly kind: 'present'; readonly value: unknown }
  | { readonly kind: 'corrupt'; readonly errorCategory: 'ledger_corrupt'; readonly error: string }
  | {
      readonly kind: 'unknown';
      readonly errorCategory:
        | 'existence_check_unavailable'
        | 'existence_check_failed'
        | 'existence_check_invalid_return'
        | 'ledger_read_failed';
      readonly error: string;
    };

type ApprovalForwardFailureRecordResult =
  | { readonly status: 'persisted'; readonly entry: ApprovalForwardRecord; readonly exhausted: boolean }
  | { readonly status: LedgerMutationFailureStatus; readonly error: string };

interface ApprovalForwardAlertPayload {
  readonly eventId: string;
  readonly jobId: string;
  readonly domain: string;
  readonly summary: string;
  readonly artifactRefs: RemoteTask['artifactRefs'];
  readonly errorMessage: string;
}

type ApprovalForwardAlertDelivery = (
  alert: ApprovalForwardAlertPayload,
) => { readonly ack: 'outbox_persisted' } | Promise<{ readonly ack: 'outbox_persisted' }>;

interface ForwardApprovalResult {
  forwarded: boolean;
  task: RemoteTask | null;
  session?: AgentSessionRecord | null;
  sessionReconciled?: boolean;
  taskTransitioned?: boolean;
  exhausted?: boolean;
  ledgerMutationFailure?: {
    readonly status: LedgerMutationFailureStatus;
    readonly error?: string;
  };
  error?: string;
}

export class RemoteTaskCoordinator {
  private readonly brainStore: RemoteTaskStore;
  private readonly hostRegistry: HostRegistry | null;
  private readonly clock: Clock;
  public readonly hostId: string;
  private readonly callbackUrl?: string;
  private readonly defaultTtlMs: number;
  private readonly stalePollAfterMs: number;
  private readonly failoverCooldownMs: number;
  private readonly progressNotifyIntervalMs: number;
  private readonly approvalForwardMaxAttempts: number;
  private readonly approvalForwardRetryDelayMs: number;
  private readonly approvalForwardReconcileMaxAttempts: number;
  private readonly approvalForwardBackoffBaseMs: number;
  private readonly approvalForwardBackoffMaxMs: number;
  private readonly projectionBus: UnifiedProjectionBusPort | null;
  private readonly onHostsReconnected?: () => void;
  private readonly onPendingSubmitIntent?: () => void;
  private readonly onApprovalForwardAlertRearmed?: () => void | Promise<void>;
  private readonly tracer?: Tracer;
  private readonly externalDrivers = new Map<string, ExternalAsyncJobDriver>();
  private readonly approvalForwardInFlight = new Map<string, Promise<ForwardApprovalResult>>();
  private readonly approvalAlertDispatchInFlight = new Set<string>();
  private approvalForwardAlertDelivery: ApprovalForwardAlertDelivery | null = null;
  private leaseCheck: (() => boolean) | null = null;
  private lastProgressNotifyAtMs = new Map<string, number>();
  private readonly lastThrottledLogAtMs = new Map<string, number>();

  private shouldEmitThrottledLog(key: string, intervalMs = 30_000): boolean {
    const nowMs = this.clock.nowMs();
    const last = this.lastThrottledLogAtMs.get(key);
    if (last !== undefined && nowMs - last < intervalMs) {
      return false;
    }
    this.lastThrottledLogAtMs.set(key, nowMs);
    return true;
  }

  private warnThrottled(key: string, message: string, intervalMs = 30_000): void {
    if (this.shouldEmitThrottledLog(`warn:${key}`, intervalMs)) {
      console.warn(message);
    }
  }

  private errorThrottled(key: string, message: string, intervalMs = 30_000): void {
    if (this.shouldEmitThrottledLog(`error:${key}`, intervalMs)) {
      console.error(message);
    }
  }

  private notifyPendingSubmitIntent(): void {
    try {
      this.onPendingSubmitIntent?.();
    } catch {
      // Non-fatal: waking the reconciler must not mask the submit error.
    }
  }

  constructor(options: RemoteTaskCoordinatorOptions) {
    this.brainStore = options.brainStore;
    this.clock = options.clock ?? systemClock;
    this.onHostsReconnected = options.onHostsReconnected;
    this.onPendingSubmitIntent = options.onPendingSubmitIntent;
    this.onApprovalForwardAlertRearmed = options.onApprovalForwardAlertRearmed;
    for (const driver of options.externalDrivers ?? []) {
      this.externalDrivers.set(driver.hostId, driver);
    }
    this.failoverCooldownMs = Math.max(1_000, Math.floor(options.failoverCooldownMs ?? 60_000));
    if (options.hostRegistry) {
      this.hostRegistry = options.hostRegistry;
      this.hostId =
        options.hostId ??
        options.hostRegistry.listTaskHosts()[0]?.hostId ??
        options.hostRegistry.listHosts()[0]?.hostId ??
        'multi-host';
    } else if (options.mcpPlugin) {
      const legacyHostId = options.hostId?.trim() || 'neeko-pc';
      this.hostId = legacyHostId;
      this.hostRegistry = buildLegacyHostRegistry(
        legacyHostId,
        options.mcpPlugin,
        this.clock,
        this.failoverCooldownMs,
      );
    } else {
      this.hostId = options.hostId?.trim() || 'neeko-pc';
      this.hostRegistry = null;
    }
    this.callbackUrl = options.callbackUrl;
    this.defaultTtlMs = options.defaultTtlMs ?? 30 * 60_000;
    this.stalePollAfterMs = options.stalePollAfterMs ?? 60_000;
    this.progressNotifyIntervalMs = options.progressNotifyIntervalMs ?? 120_000;
    this.approvalForwardMaxAttempts = Math.max(1, options.approvalForwardMaxAttempts ?? 2);
    this.approvalForwardRetryDelayMs = Math.max(0, options.approvalForwardRetryDelayMs ?? 150);
    this.approvalForwardReconcileMaxAttempts = Math.max(
      1,
      Math.floor(options.approvalForwardReconcileMaxAttempts ?? 6),
    );
    this.approvalForwardBackoffBaseMs = Math.max(
      0,
      Math.floor(options.approvalForwardBackoffBaseMs ?? 15_000),
    );
    this.approvalForwardBackoffMaxMs = Math.max(
      this.approvalForwardBackoffBaseMs,
      Math.floor(options.approvalForwardBackoffMaxMs ?? 300_000),
    );
    this.projectionBus = options.projectionBus ?? null;
    this.tracer = options.tracer;
  }

  // ---------------------------------------------------------------------------
  // Dispatch — non-blocking submit (with single-hop failover on stateless new tasks)
  // ---------------------------------------------------------------------------

  /**
   * Fire a remote task and persist it idempotently. Returns immediately with
   * the `jobId` so the caller can answer the user without waiting for the
   * long-running remote work.
   */
  public async submitTask(params: SubmitRemoteTaskParams): Promise<SubmitRemoteTaskResult> {
    const input = RemoteTaskSubmitInputSchema.parse({
      requestId: params.requestId ?? crypto.randomUUID(),
      toolName: params.toolName,
      domain: params.domain,
      arguments: params.arguments ?? {},
      ...(this.callbackUrl ? { callbackUrl: this.callbackUrl } : {}),
      ttlMs: params.ttlMs ?? this.defaultTtlMs,
      ...(params.traceparent ? { traceparent: params.traceparent } : {}),
    });

    if (!this.hostRegistry) {
      throw new Error('Remote MCP host is not configured (cannot submit tasks.submit)');
    }

    // T7 ND-01: idempotency/index lookup happens before touching any host.
    const existingIntent = this.brainStore.getSubmitIntent(input.requestId);
    if (existingIntent?.status === 'accepted') {
      const existingTask = this.brainStore.getRemoteTaskByRequestId(input.requestId);
      if (existingTask) {
        return {
          jobId: existingTask.jobId,
          requestId: existingTask.requestId,
          hostId: existingTask.hostId,
          status: existingTask.status,
          summary: existingTask.summary,
          created: false,
        };
      }
    }
    if (
      existingIntent &&
      (existingIntent.status === 'prepared' || existingIntent.status === 'ambiguous')
    ) {
      await this.reconcileSubmitIntents();
      const refreshed = this.brainStore.getSubmitIntent(input.requestId);
      const existingTask = this.brainStore.getRemoteTaskByRequestId(input.requestId);
      if (refreshed?.status === 'accepted' && existingTask) {
        return {
          jobId: existingTask.jobId,
          requestId: existingTask.requestId,
          hostId: existingTask.hostId,
          status: existingTask.status,
          summary: existingTask.summary,
          created: false,
        };
      }
      this.notifyPendingSubmitIntent();
      throw new Error(
        `Remote task submit for requestId "${input.requestId}" is still ${refreshed?.status ?? existingIntent.status}; reconcile on the same host is required`,
      );
    }

    const preferredHostId = params.preferredHostId?.trim() || undefined;
    const isSelfDev =
      input.domain === 'coding' &&
      (input.arguments['role'] === 'self_dev' || input.requestId.startsWith('self_dev:'));
    let nowMs = this.clock.nowMs();
    let candidates = this.hostRegistry.selectTaskHosts({
      domain: input.domain,
      preferredHostId,
      requireSelfDev: isSelfDev,
      nowMs,
    });

    // Sleep-friendly on-demand reconnect: if every registered task host failed
    // startup, probe the disconnected hosts once before failing the submit.
    if (candidates.length === 0 && this.hostRegistry.hasDisconnectedHosts()) {
      const summaries = await this.hostRegistry.reconnectDisconnectedHosts({
        minRetryIntervalMs: 15_000,
      });
      if (summaries.some((summary) => summary.connected)) {
        try {
          this.onHostsReconnected?.();
        } catch {
          // Non-fatal: a refresh hook failure must not block the submit path.
        }
        nowMs = this.clock.nowMs();
        candidates = this.hostRegistry.selectTaskHosts({
          domain: input.domain,
          preferredHostId,
          requireSelfDev: isSelfDev,
          nowMs,
        });
      }
    }

    if (candidates.length === 0) {
      if (preferredHostId) {
        const pinned = this.hostRegistry.getHost(preferredHostId);
        if (!pinned) {
          throw new Error(`Unknown remote host "${preferredHostId}"`);
        }
        if (pinned.driver !== 'mcp_task_host') {
          throw new Error(
            `Remote host "${preferredHostId}" uses driver "${pinned.driver}" and does not support tasks.submit`,
          );
        }
        const pinnedHealth = this.hostRegistry
          .getHealthSnapshot()
          .find((state) => state.hostId === preferredHostId);
        if (pinnedHealth && pinnedHealth.connected === false) {
          const detail = pinnedHealth.lastError ? `: ${pinnedHealth.lastError}` : '';
          throw new Error(`Remote host "${preferredHostId}" is offline${detail}`);
        }
        if (this.hostRegistry.isInCooldown(preferredHostId, nowMs)) {
          throw new Error(`Remote host "${preferredHostId}" is in cooldown`);
        }
        throw new Error(
          `Remote host "${preferredHostId}" does not support domain "${input.domain}"`,
        );
      }
      if (isSelfDev) {
        throw new Error('No healthy self_dev remote host is available');
      }
      throw new Error(`No healthy remote MCP host available for domain "${input.domain}"`);
    }

    const retryFromDefinite =
      existingIntent?.status === 'definitely_not_accepted' ? existingIntent : null;
    if (retryFromDefinite && candidates.length > 1) {
      const withoutRejectedHost = candidates.filter(
        (candidate) => candidate.hostId !== retryFromDefinite.hostId,
      );
      if (withoutRejectedHost.length > 0) candidates = withoutRejectedHost;
    }

    // T7 ND-01: only a strict-allowlist definite-not-accepted outcome may fail
    // over to the next healthy eligible host. Ambiguous outcomes never switch.
    // Pinned hostId and INV-02 single-writer self_dev runs never fail over.
    const maxAttempts =
      preferredHostId !== undefined || isSelfDev ? 1 : Math.min(candidates.length, 2);

    const tracer = this.tracer ?? getTracer('neeko-brain');
    return tracer.startActiveSpan(
      SPAN_NAMES.MCP_EXECUTE,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR.GEN_AI_TOOL_NAME]: input.toolName,
          'neeko.route_fallback_count': 0,
        },
      },
      async (span) => {
        let routeFallbackCount = 0;
        let currentIntent: RemoteTaskSubmitIntentRecord | null = retryFromDefinite;
        let nextAttempt = retryFromDefinite ? retryFromDefinite.attempt + 1 : 1;
        let intentPreparedForAttempt = retryFromDefinite === null;
        let previousErrorMessage = retryFromDefinite?.lastError ?? '';
        let lastError: unknown = null;

        const markHostCooldownIfNeeded = (
          hostId: string,
          result: SubmitFailureClassification,
        ): void => {
          if (
            result.reason === 'machine_cooldown' ||
            result.reason === 'preconnect_failure' ||
            PRECONNECT_DEFINITE_ERROR_CODES.has(result.reason)
          ) {
            this.hostRegistry!.markCooldown(
              hostId,
              this.failoverCooldownMs,
              result.reason,
              this.clock.nowMs(),
            );
          }
        };

        try {
          for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            const candidate = candidates[attempt]!;
            let attemptWakeMs = 0;
            span.setAttribute('neeko.host_id', candidate.hostId);
            span.setAttribute('neeko.box_type', candidate.boxType);

            // Persist intent BEFORE any host-side wake/submit side effect.
            if (!currentIntent) {
              const createdIntent = this.brainStore.createSubmitIntent({
                requestId: input.requestId,
                hostId: candidate.hostId,
                attempt: nextAttempt,
                toolName: input.toolName,
                domain: input.domain,
                arguments: input.arguments,
                ttlMs: input.ttlMs ?? null,
                callbackUrl: input.callbackUrl ?? null,
                traceparent: input.traceparent ?? null,
              });
              if (!createdIntent.created) {
                if (createdIntent.intent.status === 'accepted') {
                  const existingTask = this.brainStore.getRemoteTaskByRequestId(input.requestId);
                  if (existingTask) {
                    return {
                      jobId: existingTask.jobId,
                      requestId: existingTask.requestId,
                      hostId: existingTask.hostId,
                      status: existingTask.status,
                      summary: existingTask.summary,
                      created: false,
                    };
                  }
                }
                throw new Error(
                  `Submit intent for requestId "${input.requestId}" already exists in state ${createdIntent.intent.status}`,
                );
              }
              currentIntent = createdIntent.intent;
              intentPreparedForAttempt = true;
            } else if (!intentPreparedForAttempt) {
              const moved = this.brainStore.prepareSubmitIntentNextAttempt(
                input.requestId,
                candidate.hostId,
                nextAttempt,
                currentIntent.attempt,
                previousErrorMessage,
              );
              if (!moved) {
                throw new Error(
                  `Failed to prepare submit attempt ${nextAttempt} for requestId "${input.requestId}"`,
                );
              }
              const refreshedIntent = this.brainStore.getSubmitIntent(input.requestId);
              if (!refreshedIntent) {
                throw new Error(`Submit intent disappeared for requestId "${input.requestId}"`);
              }
              currentIntent = refreshedIntent;
              intentPreparedForAttempt = true;
            }

            try {
              if (candidate.ensureAwake) {
                const wakeStartMs = Date.now();
                const reportedWakeMs = await candidate.ensureAwake();
                attemptWakeMs =
                  typeof reportedWakeMs === 'number' &&
                  Number.isFinite(reportedWakeMs) &&
                  reportedWakeMs >= 0
                    ? Math.round(reportedWakeMs)
                    : Math.max(0, Date.now() - wakeStartMs);
              }
            } catch (err: unknown) {
              const message = submitErrorMessage(err);
              this.brainStore.markSubmitIntentDefinitelyNotAccepted(
                input.requestId,
                candidate.hostId,
                nextAttempt,
                message,
              );
              this.hostRegistry!.markCooldown(
                candidate.hostId,
                this.failoverCooldownMs,
                'ensure_awake_failed',
                this.clock.nowMs(),
              );
              lastError = err;
              if (attempt + 1 < maxAttempts) {
                routeFallbackCount += 1;
                nextAttempt += 1;
                previousErrorMessage = message;
                intentPreparedForAttempt = false;
                currentIntent = this.brainStore.getSubmitIntent(input.requestId) ?? currentIntent;
                continue;
              }
              throw err;
            }

            let res: Awaited<ReturnType<McpActionCaller['invokeControlTool']>>;
            try {
              res = await candidate.plugin.invokeControlTool(
                'tasks.submit',
                {
                  requestId: input.requestId,
                  toolName: input.toolName,
                  domain: input.domain,
                  arguments: input.arguments,
                  ttlMs: input.ttlMs,
                  ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
                  ...(input.traceparent ? { traceparent: input.traceparent } : {}),
                  attempt: nextAttempt,
                },
                {
                  ...(input.traceparent ? { traceparent: input.traceparent } : {}),
                },
              );
            } catch (err: unknown) {
              const classified = classifySubmitFailure(err);
              const message = submitErrorMessage(err);
              if (classified.outcome === 'ambiguous') {
                this.brainStore.markSubmitIntentAmbiguous(
                  input.requestId,
                  candidate.hostId,
                  nextAttempt,
                  message,
                );
                this.notifyPendingSubmitIntent();
                throw err;
              }
              this.brainStore.markSubmitIntentDefinitelyNotAccepted(
                input.requestId,
                candidate.hostId,
                nextAttempt,
                message,
              );
              markHostCooldownIfNeeded(candidate.hostId, classified);
              lastError = err;
              if (attempt + 1 < maxAttempts) {
                routeFallbackCount += 1;
                nextAttempt += 1;
                previousErrorMessage = message;
                intentPreparedForAttempt = false;
                currentIntent = this.brainStore.getSubmitIntent(input.requestId) ?? currentIntent;
                continue;
              }
              throw err;
            }

            if (res.isError) {
              const errText = res.text || 'Remote host rejected tasks.submit';
              const err = new Error(errText);
              const classified = classifySubmitFailure(err);
              if (classified.outcome === 'ambiguous') {
                this.brainStore.markSubmitIntentAmbiguous(
                  input.requestId,
                  candidate.hostId,
                  nextAttempt,
                  errText,
                );
                this.notifyPendingSubmitIntent();
                throw err;
              }
              this.brainStore.markSubmitIntentDefinitelyNotAccepted(
                input.requestId,
                candidate.hostId,
                nextAttempt,
                errText,
              );
              markHostCooldownIfNeeded(candidate.hostId, classified);
              lastError = err;
              if (attempt + 1 < maxAttempts) {
                routeFallbackCount += 1;
                nextAttempt += 1;
                previousErrorMessage = errText;
                intentPreparedForAttempt = false;
                currentIntent = this.brainStore.getSubmitIntent(input.requestId) ?? currentIntent;
                continue;
              }
              throw err;
            }

            span.setAttribute('neeko.host_id', candidate.hostId);
            span.setAttribute('neeko.box_type', candidate.boxType);
            span.setAttribute('neeko.wake_ms', attemptWakeMs);
            span.setAttribute('neeko.route_fallback_count', routeFallbackCount);

            // Control-plane payloads are small JSON objects: prefer structuredContent,
            // fall back to the JSON text block.
            const output = RemoteTaskSubmitOutputSchema.parse(parseControlPayload(res));
            span.setAttribute(ATTR.NEEKO_REMOTE_TASK_ID, output.jobId);
            const nowIso = this.clock.nowIso();
            const task = RemoteTaskSchema.parse({
              jobId: output.jobId,
              requestId: input.requestId,
              hostId: candidate.hostId,
              toolName: input.toolName,
              domain: input.domain,
              status: output.status,
              summary: '',
              artifactRefs: [],
              createdAt: nowIso,
              updatedAt: nowIso,
              expiresAt: new Date(
                this.clock.nowMs() + (input.ttlMs ?? this.defaultTtlMs),
              ).toISOString(),
              traceparent: input.traceparent,
              attempt: nextAttempt,
            });
            // Idempotency + atomicity: accept intent + persist `remote_tasks` and
            // its 1:1 `agent_sessions` row in one SQLite transaction.
            const accepted = this.brainStore.acceptRemoteTaskSubmitIntent({
              requestId: input.requestId,
              hostId: candidate.hostId,
              attempt: nextAttempt,
              task,
              buildSession: (savedTask, existingSession) =>
                this.buildAgentSessionRecord(savedTask, input.arguments, existingSession),
            });
            if (accepted.sessionCreated) {
              this.emitSessionStarted(accepted.session);
            }

            return {
              jobId: accepted.task.jobId,
              requestId: accepted.task.requestId,
              hostId: accepted.task.hostId,
              status: accepted.task.status,
              summary: accepted.task.summary,
              created: accepted.created,
            };
          }

          throw lastError instanceof Error
            ? lastError
            : new Error('Remote host rejected tasks.submit');
        } catch (err: unknown) {
          span.setAttribute('neeko.route_fallback_count', routeFallbackCount);
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  /**
   * Every persisted remote task gets a 1:1 `agent_sessions` row so callbacks,
   * SessionMonitor polling and HUD projection can resolve it by `jobId`.
   * Emits `session.started` synchronously (<2ms) so SessionMonitor can wake
   * on demand and the 3D desk reflects the running task.
   */
  private buildAgentSessionRecord(
    task: RemoteTask,
    args: Record<string, unknown>,
    existing: AgentSessionRecord | null,
  ): AgentSessionRecord {
    const nowIso = this.clock.nowIso();
    const sessionId = existing?.sessionId ?? `sess_${task.jobId}`;
    const rawBudget = args.budgetUsd;
    const budgetUsdMicros =
      typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget >= 0
        ? Math.floor(rawBudget * 1_000_000)
        : null;
    return {
      sessionId,
      jobId: task.jobId,
      requestId: task.requestId,
      hostId: task.hostId,
      mode: mapRemoteTaskToSessionMode(task, args),
      status: task.status,
      title: task.toolName,
      summary: task.summary,
      worktreePath: existing?.worktreePath ?? null,
      approvalId: task.approvalId ?? null,
      costUsdMicros: existing?.costUsdMicros ?? 0,
      budgetUsdMicros: existing?.budgetUsdMicros ?? budgetUsdMicros,
      inputTokens: existing?.inputTokens ?? 0,
      outputTokens: existing?.outputTokens ?? 0,
      artifactRefs: task.artifactRefs,
      errorMessage: task.errorMessage ?? null,
      createdAt: existing?.createdAt ?? task.createdAt,
      updatedAt: nowIso,
      endedAt: existing?.endedAt ?? null,
    };
  }

  private emitSessionStarted(session: AgentSessionRecord): void {
    this.projectionBus?.emit({
      kind: 'session.started',
      sessionId: session.sessionId,
      mode: session.mode,
      status: session.status,
      summary: session.summary.length > 0 ? session.summary : `${session.title} 已提交`,
      costUsdMicros: session.costUsdMicros,
      approvalId: session.approvalId,
      timestamp: session.updatedAt,
    });
  }

  private ensureAgentSession(
    task: RemoteTask,
    args: Record<string, unknown>,
    created: boolean,
  ): AgentSessionRecord {
    const existing = created ? null : this.brainStore.getAgentSessionByJobId(task.jobId);
    if (existing && !created) {
      return existing;
    }
    const session = this.brainStore.upsertAgentSession(
      this.buildAgentSessionRecord(task, args, existing),
    );
    this.emitSessionStarted(session);
    return session;
  }

  // ---------------------------------------------------------------------------
  // Callback consumption
  // ---------------------------------------------------------------------------

  /**
   * Entry point for `source: 'mcp_host'` inbox events (webhook payloads or
   * reconciliation snapshots — same code path, same terminal protection).
   */
  private buildCallbackFence(event: RemoteTaskEvent): RemoteTaskWriteFence {
    const fence: {
      expectedAttempt?: number;
      checkpointSeq?: number;
      checkpoint?: unknown;
    } = {};
    if (event.attempt !== undefined) fence.expectedAttempt = event.attempt;
    if (event.checkpointSeq !== undefined) {
      let summary = '';
      switch (event.kind) {
        case 'progress':
          summary = event.summary;
          break;
        case 'need_approval':
          summary = event.summary;
          break;
        case 'completed':
          summary = event.summary;
          break;
        case 'failed':
          summary = event.summary || event.errorMessage;
          break;
        case 'cancelled':
          summary = event.reason;
          break;
      }
      fence.checkpointSeq = event.checkpointSeq;
      fence.checkpoint = {
        seq: event.checkpointSeq,
        kind: event.kind,
        summary,
        artifactRefs: 'artifactRefs' in event ? event.artifactRefs : [],
        timestamp: event.timestamp,
        ...(event.attempt !== undefined ? { attempt: event.attempt } : {}),
      };
    }
    return fence;
  }

  private buildStatusFence(output: RemoteTaskStatusOutput): RemoteTaskWriteFence {
    const fence: {
      expectedAttempt?: number;
      checkpointSeq?: number;
      checkpoint?: unknown;
    } = {};
    if (output.attempt !== undefined) fence.expectedAttempt = output.attempt;
    if (output.checkpointSeq !== undefined) {
      fence.checkpointSeq = output.checkpointSeq;
      fence.checkpoint = {
        seq: output.checkpointSeq,
        status: output.status,
        summary: output.summary,
        artifactRefs: output.artifactRefs,
        updatedAt: output.updatedAt,
        ...(output.attempt !== undefined ? { attempt: output.attempt } : {}),
      };
    }
    return fence;
  }

  public async handleTaskEvent(
    rawEvent: unknown,
    notify?: RemoteTaskNotify,
  ): Promise<{
    applied: boolean;
    task: RemoteTask | null;
    session?: AgentSessionRecord | null;
    sessionReconciled?: boolean;
  }> {
    const event = RemoteTaskEventSchema.parse(rawEvent);
    const existingForHostCheck = this.brainStore.getRemoteTask(event.jobId);
    if (existingForHostCheck && existingForHostCheck.hostId !== event.hostId) {
      // INV-01 defense in depth: a callback carrying a different hostId must
      // never mutate a job owned by another execution host.
      return { applied: false, task: existingForHostCheck };
    }
    const nextStatus = remoteTaskEventKindToStatus(event.kind);
    const fence = this.buildCallbackFence(event);

    if (event.kind === 'need_approval') {
      return this.handleNeedApprovalEvent(event, notify, fence);
    }

    const patch: Parameters<RemoteTaskStore['transitionRemoteTaskStatus']>[2] = {};
    Object.assign(patch, RemoteTaskUsageSchema.partial().parse(event));
    if (event.kind === 'progress') {
      patch.summary = event.summary;
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
    } else if (event.kind === 'completed') {
      patch.summary = event.summary;
      patch.artifactRefs = event.artifactRefs;
      patch.errorMessage = null;
      if (event.gitReceipt) {
        const existingTask = this.brainStore.getRemoteTask(event.jobId);
        const receiptJobMatches = event.gitReceipt.jobId === event.jobId;
        const receiptReqMatches =
          event.gitReceipt.requestId === undefined ||
          (event.gitReceipt.requestId === event.requestId &&
            (!existingTask || event.gitReceipt.requestId === existingTask.requestId));
        if (receiptJobMatches && receiptReqMatches) {
          patch.gitReceipt = event.gitReceipt;
        }
      }
      if (event.verificationReceipt) {
        const existingTask = this.brainStore.getRemoteTask(event.jobId);
        const vJobMatches = event.verificationReceipt.jobId === event.jobId;
        const vReqMatches =
          event.verificationReceipt.requestId === undefined ||
          (event.verificationReceipt.requestId === event.requestId &&
            (!existingTask || event.verificationReceipt.requestId === existingTask.requestId));
        const boundGit = patch.gitReceipt ?? existingTask?.gitReceipt ?? null;
        const vCommitMatches =
          !boundGit ||
          event.verificationReceipt.headCommit.toLowerCase() ===
            boundGit.headCommit.toLowerCase();
        if (vJobMatches && vReqMatches && vCommitMatches) {
          patch.verificationReceipt = event.verificationReceipt;
        }
      }
    } else if (event.kind === 'failed') {
      patch.summary = event.summary.length > 0 ? event.summary : '远程任务失败';
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
      patch.errorMessage = event.errorMessage;
    } else {
      patch.summary = event.reason.length > 0 ? `已取消：${event.reason}` : '已取消';
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
    }

    const { applied, task, session, sessionReconciled } =
      this.brainStore.transitionRemoteTaskStatus(event.jobId, nextStatus, patch, fence);

    if (!applied) {
      // Out-of-order / duplicate callbacks must never overwrite terminal state
      // or re-notify the owner — silently acknowledge.
      return { applied: false, task };
    }

    if (event.kind === 'progress') {
      this.maybeNotifyProgress(event, notify);
    } else {
      const summary =
        event.kind === 'completed'
          ? event.summary
          : event.kind === 'failed'
            ? event.summary.length > 0
              ? event.summary
              : `远程任务失败：${event.errorMessage}`
            : `远程任务已取消${event.reason ? `：${event.reason}` : ''}`;
      notify?.({
        kind: event.kind,
        jobId: event.jobId,
        summary,
        priority: event.kind === 'failed' ? 'high' : 'normal',
        approvalId: null,
        artifactRefs:
          event.artifactRefs.length > 0 ? event.artifactRefs : (task?.artifactRefs ?? []),
        errorMessage: event.kind === 'failed' ? event.errorMessage : null,
      });
    }

    return { applied: true, task, session, sessionReconciled };
  }

  private handleNeedApprovalEvent(
    event: Extract<RemoteTaskEvent, { kind: 'need_approval' }>,
    notify?: RemoteTaskNotify,
    fence: RemoteTaskWriteFence = {},
  ): { applied: boolean; task: RemoteTask | null } {
    const nowIso = this.clock.nowIso();
    const approval: StoredApprovalRecord = {
      id: `appr_${crypto.randomUUID()}`,
      actionType: APPROVAL_ACTION_TYPE,
      target: event.target,
      summary: event.summary,
      riskLevel: event.riskLevel,
      status: 'pending',
      requestedAt: nowIso,
      expiresAt: event.expiresAt ?? new Date(this.clock.nowMs() + 24 * 60 * 60_000).toISOString(),
      ...(event.takeoverUrl ? { takeoverUrl: event.takeoverUrl } : {}),
      actionInvocation: {
        actionName: APPROVAL_ACTION_TYPE,
        arguments: {
          jobId: event.jobId,
          hostId: event.hostId,
          remoteActionType: event.actionType,
          // Host-side id wins over the locally minted `approval.id`: the host's
          // parked promise only accepts the id it generated.
          ...(event.approvalId ? { remoteApprovalId: event.approvalId } : {}),
        },
      },
      taskProgressId: event.jobId,
      sourceEventId: event.eventId,
    };

    // Atomic single-transaction transition: validate state -> insert approval -> bind approvalId.
    const result = this.brainStore.transitionRemoteTaskToWaitingApproval(
      event.jobId,
      event.summary,
      approval,
      fence,
    );
    if (!result.applied) {
      return result;
    }

    notify?.({
      kind: 'waiting_approval',
      jobId: event.jobId,
      summary: event.summary,
      priority: 'high',
      approvalId: approval.id,
      artifactRefs: [],
    });
    return result;
  }

  private maybeNotifyProgress(
    event: Extract<RemoteTaskEvent, { kind: 'progress' }>,
    notify?: RemoteTaskNotify,
  ): void {
    const nowMs = this.clock.nowMs();
    const last = this.lastProgressNotifyAtMs.get(event.jobId) ?? 0;
    if (nowMs - last < this.progressNotifyIntervalMs) {
      return;
    }
    this.lastProgressNotifyAtMs.set(event.jobId, nowMs);
    notify?.({
      kind: 'progress',
      jobId: event.jobId,
      summary: event.summary,
      priority: 'low',
    });
  }

  // ---------------------------------------------------------------------------
  // Approval round-trip
  // ---------------------------------------------------------------------------

  public setApprovalForwardAlertDelivery(delivery: ApprovalForwardAlertDelivery): void {
    this.approvalForwardAlertDelivery = delivery;
  }

  public setLeaseCheck(leaseCheck: () => boolean): void {
    this.leaseCheck = leaseCheck;
  }

  /** REV-R2-02: strictly read-only operator view for approval-forward alerts.
   * Never migrates, writes system_state, or calls leaseCheck. */
  public listApprovalForwardAlerts(filter?: {
    readonly state?: AlertRecordState;
  }): ApprovalForwardAlertsListResult {
    const read = this.readSystemStateOutcome(APPROVAL_FORWARD_LEDGER_V2_KEY, 'v2', {
      silent: true,
    });
    if (read.kind === 'missing') {
      return { ledgerStatus: 'missing', alerts: [] };
    }
    if (read.kind === 'unknown') {
      return { ledgerStatus: 'storage_error', errorCategory: read.errorCategory };
    }
    if (read.kind === 'corrupt' || !this.isValidLedger(read.value)) {
      return { ledgerStatus: 'corrupt_ledger', errorCategory: 'ledger_corrupt' };
    }
    const alerts: ApprovalForwardAlertView[] = [];
    for (const alert of Object.values(read.value.alerts)) {
      if (filter?.state && alert.state !== filter.state) continue;
      const retryable = alert.state === 'delivery_failed';
      alerts.push({
        eventId: alert.eventId,
        approvalId: alert.approvalId,
        jobId: alert.jobId,
        state: alert.state,
        attempts: alert.attempts,
        lastError: alert.lastError,
        updatedAt: alert.updatedAt,
        manualRetryCount: alert.manualRetryCount ?? 0,
        lastManualRetryAt: alert.lastManualRetryAt ?? null,
        lastManualRetryBy: alert.lastManualRetryBy ?? null,
        lastManualRetryAuthSource: alert.lastManualRetryAuthSource ?? null,
        lastManualRetryReason: alert.lastManualRetryReason ?? null,
        lastManualRetryReasonSource: alert.lastManualRetryReasonSource ?? null,
        taskStatus: this.safeGetRemoteTask(alert.jobId)?.status ?? null,
        retryable,
        notRetryableReason: retryable ? null : `state_${alert.state}`,
      });
    }
    alerts.sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.eventId.localeCompare(b.eventId),
    );
    return { ledgerStatus: 'ok', alerts };
  }

  private prepareManualAlertRetry(
    approvalId: string,
    options?: {
      readonly auth?: TrustedManualRetryAuthContext;
      readonly reason?: string;
    },
  ):
    | {
        readonly ok: false;
        readonly result: Exclude<RetryApprovalForwardAlertResult, { readonly status: 'rearmed' }>;
      }
    | {
        readonly ok: true;
        readonly persisted: Omit<
          Extract<RetryApprovalForwardAlertResult, { readonly status: 'rearmed' }>,
          'wakeStatus' | 'wakeError'
        >;
      } {
    const trimmedId = approvalId.trim();
    if (!trimmedId) {
      return { ok: false, result: { status: 'not_found', approvalId } };
    }
    const read = this.readSystemStateOutcome(APPROVAL_FORWARD_LEDGER_V2_KEY, 'v2');
    if (read.kind === 'missing') {
      return { ok: false, result: { status: 'not_found', approvalId: trimmedId } };
    }
    if (read.kind === 'unknown') {
      return {
        ok: false,
        result: {
          status: 'storage_error',
          approvalId: trimmedId,
          errorCategory: read.errorCategory,
          error: read.error,
        },
      };
    }
    if (read.kind === 'corrupt' || !this.isValidLedger(read.value)) {
      return {
        ok: false,
        result: {
          status: 'corrupt_ledger',
          approvalId: trimmedId,
          errorCategory: 'ledger_corrupt',
          error: read.kind === 'corrupt' ? read.error : 'approval forward ledger v2 has invalid shape',
        },
      };
    }
    const eventId = this.alertEventId(trimmedId);
    const preAlert = read.value.alerts[eventId];
    if (!preAlert) {
      return { ok: false, result: { status: 'not_found', approvalId: trimmedId } };
    }
    if (preAlert.state === 'dispatching') {
      return {
        ok: false,
        result: {
          status: 'conflict',
          approvalId: trimmedId,
          currentState: preAlert.state,
          reason: 'alert_dispatch_in_flight',
        },
      };
    }
    if (preAlert.state !== 'delivery_failed') {
      return {
        ok: false,
        result: {
          status: 'not_retryable',
          approvalId: trimmedId,
          currentState: preAlert.state,
          reason: `state_${preAlert.state}`,
        },
      };
    }

    const auth: TrustedManualRetryAuthContext = options?.auth ?? {
      actorId: 'internal_call',
      authSource: 'internal_call',
    };
    const requestedReason = sanitizeRequestedReason(options?.reason);
    const nowIso = this.clock.nowIso();

    type CasOutcome =
      | { readonly kind: 'rearmed'; readonly jobId: string; readonly manualRetryCount: number }
      | { readonly kind: 'not_found' }
      | { readonly kind: 'conflict'; readonly currentState: AlertRecordState }
      | { readonly kind: 'not_retryable'; readonly currentState: AlertRecordState };
    const casBox: { value: CasOutcome } = { value: { kind: 'not_found' } };

    const mutation = this.mutateLedger((draft) => {
      const alert = draft.alerts[eventId];
      if (!alert) {
        casBox.value = { kind: 'not_found' };
        return false;
      }
      if (alert.state === 'dispatching') {
        casBox.value = { kind: 'conflict', currentState: alert.state };
        return false;
      }
      if (alert.state !== 'delivery_failed') {
        casBox.value = { kind: 'not_retryable', currentState: alert.state };
        return false;
      }
      const nextCount = (alert.manualRetryCount ?? 0) + 1;
      const historyEntry: ApprovalAlertManualRetryHistoryEntry = {
        eventId,
        approvalId: alert.approvalId,
        jobId: alert.jobId,
        authenticatedActor: auth.actorId,
        authSource: auth.authSource,
        requestedReason,
        reasonSource: 'requester_provided',
        previousState: 'delivery_failed',
        nextState: 'pending_delivery',
        outcome: 'rearmed',
        manualRetryCount: nextCount,
        timestamp: nowIso,
      };
      const nextHistory = [...(alert.manualRetryHistory ?? []), historyEntry].slice(
        -MAX_MANUAL_RETRY_HISTORY,
      );
      const nextAlert: ApprovalAlertRecord = {
        ...alert,
        state: 'pending_delivery',
        attempts: 0,
        lastError: '',
        manualRetryCount: nextCount,
        lastManualRetryAt: nowIso,
        lastManualRetryBy: auth.actorId,
        lastManualRetryAuthSource: auth.authSource,
        lastManualRetryReason: requestedReason,
        lastManualRetryReasonSource: 'requester_provided',
        manualRetryHistory: nextHistory,
        updatedAt: nowIso,
      };
      draft.alerts[eventId] = nextAlert;
      this.syncTerminalAlertSummary(draft, nextAlert, nowIso);
      casBox.value = {
        kind: 'rearmed',
        jobId: alert.jobId,
        manualRetryCount: nextCount,
      };
    });

    if (mutation.status !== 'persisted' && mutation.status !== 'skipped') {
      const errorCategory: ApprovalForwardLedgerErrorCategory =
        mutation.status === 'corrupt_ledger' ? 'ledger_corrupt' : 'ledger_storage_error';
      return {
        ok: false,
        result: {
          status: mutation.status,
          approvalId: trimmedId,
          errorCategory,
          error: mutation.error ?? 'ledger_mutation_failed',
        },
      };
    }
    const casOutcome = casBox.value;
    if (mutation.status === 'skipped' && casOutcome.kind === 'rearmed') {
      return {
        ok: false,
        result: {
          status: 'storage_error',
          approvalId: trimmedId,
          errorCategory: 'ledger_storage_error',
          error: 'ledger_mutation_skipped',
        },
      };
    }
    if (casOutcome.kind === 'not_found') {
      return { ok: false, result: { status: 'not_found', approvalId: trimmedId } };
    }
    if (casOutcome.kind === 'conflict') {
      return {
        ok: false,
        result: {
          status: 'conflict',
          approvalId: trimmedId,
          currentState: casOutcome.currentState,
          reason: 'alert_dispatch_in_flight',
        },
      };
    }
    if (casOutcome.kind === 'not_retryable') {
      return {
        ok: false,
        result: {
          status: 'not_retryable',
          approvalId: trimmedId,
          currentState: casOutcome.currentState,
          reason: `state_${casOutcome.currentState}`,
        },
      };
    }
    return {
      ok: true,
      persisted: {
        status: 'rearmed',
        eventId,
        approvalId: trimmedId,
        jobId: casOutcome.jobId,
        previousState: 'delivery_failed',
        state: 'pending_delivery',
        manualRetryCount: casOutcome.manualRetryCount,
        authenticatedActor: auth.actorId,
        authSource: auth.authSource,
        requestedReason,
        reasonSource: 'requester_provided',
        timestamp: nowIso,
      },
    };
  }

  private logManualAlertRearmAudit(
    result: Extract<RetryApprovalForwardAlertResult, { readonly status: 'rearmed' }>,
  ): void {
    console.info(
      `[brain][audit] approval_forward_alert_rearmed eventId=${result.eventId} approvalId=${result.approvalId} jobId=${result.jobId} actor=${result.authenticatedActor} authSource=${result.authSource} reasonSource=${result.reasonSource} requestedReason=${JSON.stringify(result.requestedReason)} manualRetryCount=${result.manualRetryCount} wakeStatus=${result.wakeStatus}${result.wakeError ? ` wakeError=${JSON.stringify(result.wakeError)}` : ''} timestamp=${result.timestamp}`,
    );
  }

  /** F-R3F-02 / REV-R2-02: explicit operator entry to re-arm a terminal
   * `delivery_failed` alert with a fresh 3-attempt budget. Strictly validates
   * target state without writing on no-op and never collapses wake errors into
   * `storage_error`. */
  public retryApprovalForwardAlert(
    approvalId: string,
    options?: {
      readonly auth?: TrustedManualRetryAuthContext;
      readonly reason?: string;
    },
  ): RetryApprovalForwardAlertResult {
    const prep = this.prepareManualAlertRetry(approvalId, options);
    if (!prep.ok) return prep.result;
    let wakeStatus: ManualAlertWakeStatus = 'not_applicable';
    let wakeError: string | undefined;
    if (this.onApprovalForwardAlertRearmed) {
      try {
        const res = this.onApprovalForwardAlertRearmed();
        wakeStatus = 'triggered';
        if (res && typeof (res as Promise<unknown>).then === 'function') {
          void (res as Promise<unknown>).catch((err: unknown) => {
            const msg = sanitizeWakeError(err);
            console.error(
              `[brain] approval forward alert ${prep.persisted.eventId} persisted as pending_delivery but async scheduler wake failed (wakeError=${msg}); will recover on next start or bus event`,
            );
          });
        }
      } catch (err) {
        wakeStatus = 'failed';
        wakeError = sanitizeWakeError(err);
        console.error(
          `[brain] approval forward alert ${prep.persisted.eventId} persisted as pending_delivery but scheduler wake failed (wakeError=${wakeError}); will recover on next start or bus event`,
        );
      }
    }
    const finalResult: Extract<RetryApprovalForwardAlertResult, { readonly status: 'rearmed' }> = {
      ...prep.persisted,
      wakeStatus,
      ...(wakeError !== undefined ? { wakeError } : {}),
    };
    this.logManualAlertRearmAudit(finalResult);
    return finalResult;
  }

  /** Async variant used by the HTTP control plane so async rejections from
   * `onApprovalForwardAlertRearmed` are accurately reflected as `wakeStatus: 'failed'`
   * while preserving `status: 'rearmed'`. */
  public async retryApprovalForwardAlertAsync(
    approvalId: string,
    options?: {
      readonly auth?: TrustedManualRetryAuthContext;
      readonly reason?: string;
    },
  ): Promise<RetryApprovalForwardAlertResult> {
    const prep = this.prepareManualAlertRetry(approvalId, options);
    if (!prep.ok) return prep.result;
    let wakeStatus: ManualAlertWakeStatus = 'not_applicable';
    let wakeError: string | undefined;
    if (this.onApprovalForwardAlertRearmed) {
      try {
        await this.onApprovalForwardAlertRearmed();
        wakeStatus = 'triggered';
      } catch (err) {
        wakeStatus = 'failed';
        wakeError = sanitizeWakeError(err);
        console.error(
          `[brain] approval forward alert ${prep.persisted.eventId} persisted as pending_delivery but scheduler wake failed (wakeError=${wakeError}); will recover on next start or bus event`,
        );
      }
    }
    const finalResult: Extract<RetryApprovalForwardAlertResult, { readonly status: 'rearmed' }> = {
      ...prep.persisted,
      wakeStatus,
      ...(wakeError !== undefined ? { wakeError } : {}),
    };
    this.logManualAlertRearmAudit(finalResult);
    return finalResult;
  }

  private checkSystemStateExistence(
    key: string,
  ):
    | { readonly state: 'exists' }
    | { readonly state: 'missing' }
    | {
        readonly state: 'unknown';
        readonly errorCategory:
          | 'existence_check_unavailable'
          | 'existence_check_failed'
          | 'existence_check_invalid_return';
        readonly error: string;
      } {
    const fn = this.brainStore.hasSystemState;
    if (typeof fn !== 'function') {
      return {
        state: 'unknown',
        errorCategory: 'existence_check_unavailable',
        error: 'existence_check_unavailable',
      };
    }
    try {
      const result: unknown = fn.call(this.brainStore, key);
      if (typeof result !== 'boolean') {
        return {
          state: 'unknown',
          errorCategory: 'existence_check_invalid_return',
          error: 'existence_check_invalid_return',
        };
      }
      return result ? { state: 'exists' } : { state: 'missing' };
    } catch {
      return {
        state: 'unknown',
        errorCategory: 'existence_check_failed',
        error: 'existence_check_failed',
      };
    }
  }

  private readSystemStateOutcome(
    key: string,
    label: 'v2' | 'legacy',
    options?: { readonly silent?: boolean },
  ): SystemStateReadOutcome {
    const existence = this.checkSystemStateExistence(key);
    if (existence.state === 'missing') {
      return { kind: 'missing' };
    }
    if (existence.state === 'unknown') {
      if (!options?.silent) {
        this.warnThrottled(
          `ledger_existence_${label}_${existence.errorCategory}`,
          `[brain] approval forward ledger ${label} existence check unavailable (${existence.errorCategory}; fail-closed, not overwritten)`,
        );
      }
      return {
        kind: 'unknown',
        errorCategory: existence.errorCategory,
        error: existence.error,
      };
    }
    let raw: unknown;
    try {
      raw = this.brainStore.getSystemState<unknown>(key);
    } catch (err) {
      if (err instanceof SyntaxError) {
        if (!options?.silent) {
          this.warnThrottled(
            `ledger_syntax_${label}`,
            `[brain] approval forward ledger ${label} unreadable (fail-closed, not overwritten): invalid JSON syntax`,
          );
        }
        return {
          kind: 'corrupt',
          errorCategory: 'ledger_corrupt',
          error: 'ledger_corrupt: invalid_json',
        };
      }
      if (!options?.silent) {
        this.warnThrottled(
          `ledger_read_${label}`,
          `[brain] approval forward ledger ${label} unreadable (fail-closed, not overwritten): storage read error`,
        );
      }
      return {
        kind: 'unknown',
        errorCategory: 'ledger_read_failed',
        error: 'ledger_read_failed',
      };
    }
    if (raw === null || raw === undefined) {
      if (!options?.silent) {
        this.warnThrottled(
          `ledger_null_${label}`,
          `[brain] approval forward ledger ${label} unreadable (fail-closed, not overwritten): JSON null root`,
        );
      }
      return {
        kind: 'corrupt',
        errorCategory: 'ledger_corrupt',
        error: 'ledger_corrupt: null_root',
      };
    }
    return { kind: 'present', value: raw };
  }

  /** Four-state read-only inspection for main.ts scheduler and diagnostics.
   * Strictly read-only: never migrates, writes system_state, or calls leaseCheck. */
  public inspectPendingApprovalForwardWork(): PendingApprovalForwardWorkInspection {
    const v2 = this.readSystemStateOutcome(APPROVAL_FORWARD_LEDGER_V2_KEY, 'v2', {
      silent: true,
    });
    if (v2.kind === 'unknown') {
      return { status: 'unknown', key: 'v2', errorCategory: v2.errorCategory };
    }
    if (v2.kind === 'corrupt') {
      return { status: 'corrupt', key: 'v2', errorCategory: 'ledger_corrupt' };
    }
    if (v2.kind === 'present') {
      if (!this.isValidLedger(v2.value)) {
        return { status: 'corrupt', key: 'v2', errorCategory: 'ledger_corrupt' };
      }
      const activeForward = Object.values(v2.value.forwards).some(
        (f) => f.state === 'pending' || f.state === 'retrying',
      );
      const pendingAlert = Object.values(v2.value.alerts).some(
        (a) => a.state === 'pending_delivery' || a.state === 'dispatching',
      );
      return {
        status: activeForward || pendingAlert ? 'pending' : 'none',
        source: 'v2',
      };
    }
    const legacy = this.readSystemStateOutcome(APPROVAL_FORWARD_STATE_KEY, 'legacy', {
      silent: true,
    });
    if (legacy.kind === 'unknown') {
      return { status: 'unknown', key: 'legacy', errorCategory: legacy.errorCategory };
    }
    if (legacy.kind === 'corrupt') {
      return { status: 'corrupt', key: 'legacy', errorCategory: 'ledger_corrupt' };
    }
    if (legacy.kind === 'missing') {
      return { status: 'none', source: 'missing' };
    }
    if (!isPlainRecord(legacy.value)) {
      return { status: 'corrupt', key: 'legacy', errorCategory: 'ledger_corrupt' };
    }
    for (const [key, value] of Object.entries(legacy.value)) {
      if (!this.isValidLegacyEntry(key, value)) {
        return { status: 'corrupt', key: 'legacy', errorCategory: 'ledger_corrupt' };
      }
      if (!value.exhausted || !value.alerted) {
        return { status: 'pending', source: 'legacy' };
      }
    }
    return { status: 'none', source: 'legacy' };
  }

  /** Production predicate used by main.ts scheduler so zero-active-task alert
   * recovery still wakes the reconciler. Strictly read-only: never migrates,
   * writes system_state, or calls leaseCheck.
   *
   * REV-R2-03: `unknown` MUST NOT collapse to ordinary `false` so storage
   * failures or missing `hasSystemState` keep the reconciler probing. */
  public hasPendingApprovalForwardWork(): boolean {
    const inspection = this.inspectPendingApprovalForwardWork();
    if (inspection.status === 'pending') return true;
    if (inspection.status === 'none') return false;
    if (inspection.status === 'corrupt') {
      this.errorThrottled(
        `pending_corrupt_${inspection.key}`,
        `[brain] approval forward ledger ${inspection.key} is corrupt (${inspection.errorCategory}); scheduler will not spin`,
      );
      return false;
    }
    this.errorThrottled(
      `pending_unknown_${inspection.key}_${inspection.errorCategory}`,
      `[brain] approval forward ledger ${inspection.key} state is unknown (${inspection.errorCategory}); keeping reconciler active for reprobing`,
    );
    return true;
  }

  private isValidLegacyEntry(key: string, value: unknown): value is ApprovalForwardRetryEntry {
    if (!isPlainRecord(value)) return false;
    if (value['approvalId'] !== key || key.length === 0) return false;
    if (typeof value['jobId'] !== 'string' || value['jobId'].length === 0) return false;
    if (!isNonNegativeFiniteNumber(value['attempts'])) return false;
    if (!isNonNegativeFiniteNumber(value['nextRetryAtMs'])) return false;
    if (typeof value['lastError'] !== 'string') return false;
    if (typeof value['exhausted'] !== 'boolean') return false;
    if (typeof value['updatedAt'] !== 'string' || value['updatedAt'].length === 0) return false;
    if (value['alerted'] !== undefined && typeof value['alerted'] !== 'boolean') return false;
    return true;
  }

  private readLegacyApprovalForwardStateOutcome():
    | { readonly ok: true; readonly state: ApprovalForwardRetryState }
    | {
        readonly ok: false;
        readonly status: LedgerMutationFailureStatus;
        readonly errorCategory: ApprovalForwardLedgerErrorCategory;
        readonly error: string;
      } {
    const outcome = this.readSystemStateOutcome(APPROVAL_FORWARD_STATE_KEY, 'legacy');
    if (outcome.kind === 'missing') return { ok: true, state: {} };
    if (outcome.kind === 'unknown') {
      return {
        ok: false,
        status: 'storage_error',
        errorCategory: outcome.errorCategory,
        error: outcome.error,
      };
    }
    if (outcome.kind === 'corrupt') {
      return {
        ok: false,
        status: 'corrupt_ledger',
        errorCategory: 'ledger_corrupt',
        error: outcome.error,
      };
    }
    const raw = outcome.value;
    if (!isPlainRecord(raw)) {
      console.warn(
        '[brain] legacy approval forward state root is not an object (fail-closed, migration refused)',
      );
      return {
        ok: false,
        status: 'corrupt_ledger',
        errorCategory: 'ledger_corrupt',
        error: 'ledger_corrupt: legacy_root_not_object',
      };
    }
    const out: ApprovalForwardRetryState = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!this.isValidLegacyEntry(key, value)) {
        console.warn(
          `[brain] legacy approval forward state entry "${key}" is invalid (fail-closed, migration refused)`,
        );
        return {
          ok: false,
          status: 'corrupt_ledger',
          errorCategory: 'ledger_corrupt',
          error: 'ledger_corrupt: legacy_entry_invalid',
        };
      }
      out[key] = {
        approvalId: value.approvalId,
        jobId: value.jobId,
        attempts: value.attempts,
        nextRetryAtMs: value.nextRetryAtMs,
        lastError: value.lastError,
        exhausted: value.exhausted,
        alerted: value.alerted === true,
        updatedAt: value.updatedAt,
      };
    }
    return { ok: true, state: out };
  }

  private isValidLedger(raw: unknown): raw is ApprovalForwardLedgerV2 {
    if (!isPlainRecord(raw)) return false;
    if (raw['version'] !== 2) return false;
    const forwards = raw['forwards'];
    const alerts = raw['alerts'];
    const terminals = raw['terminals'];
    if (!isPlainRecord(forwards) || !isPlainRecord(alerts) || !isPlainRecord(terminals)) {
      return false;
    }
    for (const [approvalId, value] of Object.entries(forwards)) {
      if (!isPlainRecord(value)) return false;
      if (value['approvalId'] !== approvalId || approvalId.length === 0) return false;
      if (typeof value['jobId'] !== 'string' || value['jobId'].length === 0) return false;
      if (!isNonNegativeFiniteNumber(value['attempts'])) return false;
      if (!isNonNegativeFiniteNumber(value['nextRetryAtMs'])) return false;
      if (typeof value['lastError'] !== 'string') return false;
      if (typeof value['state'] !== 'string' || !ALL_FORWARD_RECORD_STATES.has(value['state'])) {
        return false;
      }
      if (typeof value['updatedAt'] !== 'string' || value['updatedAt'].length === 0) return false;
      if (
        value['alertEventId'] !== undefined &&
        value['alertEventId'] !== this.alertEventId(approvalId)
      ) {
        return false;
      }
    }
    for (const [eventId, value] of Object.entries(alerts)) {
      if (!isPlainRecord(value)) return false;
      if (value['eventId'] !== eventId) return false;
      if (typeof value['approvalId'] !== 'string' || value['approvalId'].length === 0) return false;
      if (eventId !== this.alertEventId(value['approvalId'])) return false;
      if (typeof value['jobId'] !== 'string' || value['jobId'].length === 0) return false;
      if (typeof value['state'] !== 'string' || !ALL_ALERT_RECORD_STATES.has(value['state'])) {
        return false;
      }
      if (!isNonNegativeFiniteNumber(value['attempts'])) return false;
      if (typeof value['lastError'] !== 'string') return false;
      if (typeof value['updatedAt'] !== 'string' || value['updatedAt'].length === 0) return false;
      if (value['ackBoundary'] !== undefined && value['ackBoundary'] !== 'outbox_persisted') {
        return false;
      }
      if (
        value['manualRetryCount'] !== undefined &&
        !isNonNegativeFiniteNumber(value['manualRetryCount'])
      ) {
        return false;
      }
      if (
        value['lastManualRetryAt'] !== undefined &&
        (typeof value['lastManualRetryAt'] !== 'string' || value['lastManualRetryAt'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryBy'] !== undefined &&
        (typeof value['lastManualRetryBy'] !== 'string' || value['lastManualRetryBy'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryAuthSource'] !== undefined &&
        (typeof value['lastManualRetryAuthSource'] !== 'string' ||
          value['lastManualRetryAuthSource'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryReason'] !== undefined &&
        value['lastManualRetryReason'] !== null &&
        typeof value['lastManualRetryReason'] !== 'string'
      ) {
        return false;
      }
      if (
        value['lastManualRetryReasonSource'] !== undefined &&
        value['lastManualRetryReasonSource'] !== 'requester_provided'
      ) {
        return false;
      }
      if (value['manualRetryHistory'] !== undefined) {
        if (!Array.isArray(value['manualRetryHistory'])) return false;
        for (const item of value['manualRetryHistory']) {
          if (!isValidManualRetryHistoryEntry(item)) return false;
        }
      }
    }
    for (const [approvalId, value] of Object.entries(terminals)) {
      if (!isPlainRecord(value)) return false;
      if (value['approvalId'] !== approvalId || approvalId.length === 0) return false;
      if (typeof value['jobId'] !== 'string' || value['jobId'].length === 0) return false;
      if (typeof value['outcome'] !== 'string' || !TERMINAL_OUTCOMES.has(value['outcome'])) {
        return false;
      }
      if (typeof value['updatedAt'] !== 'string' || value['updatedAt'].length === 0) return false;
      if (value['attempts'] !== undefined && !isNonNegativeFiniteNumber(value['attempts'])) {
        return false;
      }
      if (
        value['alertEventId'] !== undefined &&
        value['alertEventId'] !== this.alertEventId(approvalId)
      ) {
        return false;
      }
      if (
        value['alertState'] !== undefined &&
        (typeof value['alertState'] !== 'string' || !ALL_ALERT_RECORD_STATES.has(value['alertState']))
      ) {
        return false;
      }
      if (
        value['alertAttempts'] !== undefined &&
        !isNonNegativeFiniteNumber(value['alertAttempts'])
      ) {
        return false;
      }
      if (value['alertLastError'] !== undefined && typeof value['alertLastError'] !== 'string') {
        return false;
      }
      if (value['ackBoundary'] !== undefined && value['ackBoundary'] !== 'outbox_persisted') {
        return false;
      }
      if (
        value['manualRetryCount'] !== undefined &&
        !isNonNegativeFiniteNumber(value['manualRetryCount'])
      ) {
        return false;
      }
      if (
        value['lastManualRetryAt'] !== undefined &&
        (typeof value['lastManualRetryAt'] !== 'string' || value['lastManualRetryAt'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryBy'] !== undefined &&
        (typeof value['lastManualRetryBy'] !== 'string' || value['lastManualRetryBy'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryAuthSource'] !== undefined &&
        (typeof value['lastManualRetryAuthSource'] !== 'string' ||
          value['lastManualRetryAuthSource'].length === 0)
      ) {
        return false;
      }
      if (
        value['lastManualRetryReason'] !== undefined &&
        value['lastManualRetryReason'] !== null &&
        typeof value['lastManualRetryReason'] !== 'string'
      ) {
        return false;
      }
      if (
        value['lastManualRetryReasonSource'] !== undefined &&
        value['lastManualRetryReasonSource'] !== 'requester_provided'
      ) {
        return false;
      }
    }
    const migration = raw['migration'];
    if (migration !== undefined) {
      if (!isPlainRecord(migration)) return false;
      if (
        typeof migration['fromLegacyKey'] !== 'string' ||
        migration['fromLegacyKey'].length === 0 ||
        typeof migration['migratedAt'] !== 'string' ||
        migration['migratedAt'].length === 0 ||
        !isPlainRecord(migration['entries'])
      ) {
        return false;
      }
      for (const value of Object.values(migration['entries'])) {
        if (!isPlainRecord(value)) return false;
        if (typeof value['alerted'] !== 'boolean') return false;
        if (typeof value['exhausted'] !== 'boolean') return false;
        if (!isNonNegativeFiniteNumber(value['attempts'])) return false;
      }
    }
    return true;
  }

  private migrateLegacyLedger(): LedgerLoadResult {
    const legacyOutcome = this.readLegacyApprovalForwardStateOutcome();
    if (!legacyOutcome.ok) {
      return legacyOutcome;
    }
    const legacy = legacyOutcome.state;
    const forwards: Record<string, ApprovalForwardRecord> = {};
    const alerts: Record<string, ApprovalAlertRecord> = {};
    const terminals: Record<string, ApprovalTerminalRecord> = {};
    const provenance: Record<string, { alerted: boolean; exhausted: boolean; attempts: number }> = {};
    for (const [approvalId, entry] of Object.entries(legacy)) {
      provenance[approvalId] = {
        alerted: entry.alerted,
        exhausted: entry.exhausted,
        attempts: entry.attempts,
      };
      if (entry.exhausted && entry.alerted) {
        // Historical alert may or may not have reached the user; never claim
        // handed_off and never auto-resend unverifiable history.
        const eventId = this.alertEventId(approvalId);
        forwards[approvalId] = {
          ...entry,
          state: 'exhausted',
          alertEventId: eventId,
        };
        alerts[eventId] = {
          eventId,
          approvalId,
          jobId: entry.jobId,
          state: 'legacy_unverified',
          attempts: 0,
          lastError: entry.lastError,
          updatedAt: entry.updatedAt,
        };
        terminals[approvalId] = {
          approvalId,
          jobId: entry.jobId,
          outcome: 'exhausted',
          updatedAt: entry.updatedAt,
          attempts: entry.attempts,
          alertEventId: eventId,
          alertState: 'legacy_unverified',
          alertAttempts: 0,
          alertLastError: entry.lastError,
        };
      } else if (entry.exhausted) {
        const eventId = this.alertEventId(approvalId);
        forwards[approvalId] = {
          ...entry,
          state: 'exhausted',
          alertEventId: eventId,
        };
        alerts[eventId] = {
          eventId,
          approvalId,
          jobId: entry.jobId,
          state: 'pending_delivery',
          attempts: 0,
          lastError: entry.lastError,
          updatedAt: entry.updatedAt,
        };
        terminals[approvalId] = {
          approvalId,
          jobId: entry.jobId,
          outcome: 'exhausted',
          updatedAt: entry.updatedAt,
          attempts: entry.attempts,
          alertEventId: eventId,
          alertState: 'pending_delivery',
          alertAttempts: 0,
          alertLastError: entry.lastError,
        };
      } else {
        forwards[approvalId] = {
          ...entry,
          state: entry.attempts > 0 ? 'retrying' : 'pending',
        };
      }
    }
    const ledger: ApprovalForwardLedgerV2 = {
      version: 2,
      forwards,
      alerts,
      terminals,
      migration: {
        fromLegacyKey: APPROVAL_FORWARD_STATE_KEY,
        migratedAt: this.clock.nowIso(),
        entries: provenance,
      },
    };
    if (this.leaseCheck && !this.leaseCheck()) {
      console.warn('[brain] approval forward ledger migration skipped: lease not active');
      return {
        ok: false,
        status: 'rejected_by_lease',
        errorCategory: 'ledger_storage_error',
        error: 'lease not active',
      };
    }
    try {
      this.brainStore.setSystemState(APPROVAL_FORWARD_LEDGER_V2_KEY, ledger);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.warn(
        `[brain] approval forward ledger migration write failed (legacy preserved for retry): ${error}`,
      );
      return {
        ok: false,
        status: 'storage_error',
        errorCategory: 'ledger_storage_error',
        error,
      };
    }
    return { ok: true, ledger };
  }

  private loadLedgerOutcome(): LedgerLoadResult {
    const read = this.readSystemStateOutcome(APPROVAL_FORWARD_LEDGER_V2_KEY, 'v2');
    if (read.kind === 'missing') {
      return this.migrateLegacyLedger();
    }
    if (read.kind === 'unknown') {
      return {
        ok: false,
        status: 'storage_error',
        errorCategory: read.errorCategory,
        error: read.error,
      };
    }
    if (read.kind === 'corrupt') {
      return {
        ok: false,
        status: 'corrupt_ledger',
        errorCategory: 'ledger_corrupt',
        error: read.error,
      };
    }
    if (!this.isValidLedger(read.value)) {
      const error = 'approval forward ledger v2 has invalid shape';
      console.warn(`[brain] ${error} (fail-closed, not overwritten)`);
      return {
        ok: false,
        status: 'corrupt_ledger',
        errorCategory: 'ledger_corrupt',
        error,
      };
    }
    return { ok: true, ledger: read.value };
  }

  private safeGetRemoteTask(jobId: string): RemoteTask | null {
    try {
      return this.brainStore.getRemoteTask(jobId);
    } catch {
      return null;
    }
  }

  private loadLedger(): ApprovalForwardLedgerV2 | null {
    const outcome = this.loadLedgerOutcome();
    return outcome.ok ? outcome.ledger : null;
  }

  private mutateLedger(
    mutator: (draft: ApprovalForwardLedgerV2) => boolean | void,
  ): LedgerMutationResult {
    if (this.leaseCheck && !this.leaseCheck()) {
      console.warn('[brain] approval forward ledger mutation refused: lease not active');
      return { status: 'rejected_by_lease', error: 'lease not active' };
    }
    const loaded = this.loadLedgerOutcome();
    if (!loaded.ok) {
      return { status: loaded.status, error: loaded.error };
    }
    try {
      const draft = JSON.parse(JSON.stringify(loaded.ledger)) as ApprovalForwardLedgerV2 & {
        forwards: Record<string, ApprovalForwardRecord>;
        alerts: Record<string, ApprovalAlertRecord>;
        terminals: Record<string, ApprovalTerminalRecord>;
      };
      const outcome = mutator(draft);
      if (outcome === false) {
        return { status: 'skipped' };
      }
      this.pruneLedger(draft);
      this.brainStore.setSystemState(APPROVAL_FORWARD_LEDGER_V2_KEY, draft);
      return { status: 'persisted' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.warn(`[brain] approval forward ledger mutation failed: ${error}`);
      return { status: 'storage_error', error };
    }
  }

  private pruneLedger(draft: {
    forwards: Record<string, ApprovalForwardRecord>;
    alerts: Record<string, ApprovalAlertRecord>;
    terminals: Record<string, ApprovalTerminalRecord>;
  }): void {
    // R3F-04: active work, pending/manual alerts, waiting_approval tombstones,
    // and failed-task recovery state are pinned. Only terminal history whose
    // compact tombstone already carries dedup/provenance summary may be pruned.
    const cap = MAX_PERSISTED_FORWARD_ENTRIES;
    const activeAlertApprovalIds = new Set(
      Object.values(draft.alerts)
        .filter((a) => ACTIVE_ALERT_STATES.has(a.state))
        .map((a) => a.approvalId),
    );
    let pruneReadErrors = 0;
    let firstPruneReadError: string | null = null;
    const isTerminalTask = (jobId: string): boolean => {
      try {
        const task = this.brainStore.getRemoteTask(jobId);
        return (
          task !== null &&
          (task.status === 'completed' || task.status === 'cancelled' || task.status === 'failed')
        );
      } catch (err) {
        // REV-R2-04: conservative fail-safe — never prune a record whose task
        // terminality cannot be verified.
        pruneReadErrors += 1;
        if (firstPruneReadError === null) {
          firstPruneReadError = err instanceof Error ? err.message : String(err);
        }
        return false;
      }
    };

    let prunedAlerts = 0;
    const droppedApprovalIds = new Set<string>();

    const alertEntries = Object.entries(draft.alerts);
    const alertExcess = alertEntries.length - cap;
    if (alertExcess > 0) {
      const prunableAlerts = alertEntries
        .filter(([eventId, alert]) => {
          if (!TERMINAL_ALERT_STATES.has(alert.state)) return false;
          const terminal = draft.terminals[alert.approvalId];
          return terminal?.alertEventId === eventId && terminal.alertState === alert.state;
        })
        .sort(
          (a, b) =>
            a[1].updatedAt.localeCompare(b[1].updatedAt) || a[0].localeCompare(b[0]),
        );
      for (const [eventId, alert] of prunableAlerts.slice(0, alertExcess)) {
        delete draft.alerts[eventId];
        prunedAlerts += 1;
        droppedApprovalIds.add(alert.approvalId);
      }
    }

    let prunedForwards = 0;
    const forwardEntries = Object.entries(draft.forwards);
    const forwardExcess = forwardEntries.length - cap;
    if (forwardExcess > 0) {
      const prunableForwards = forwardEntries
        .filter(([approvalId, forward]) => {
          if (!TERMINAL_FORWARD_STATES.has(forward.state)) return false;
          if (activeAlertApprovalIds.has(approvalId)) return false;
          if (!draft.terminals[approvalId]) return false;
          return isTerminalTask(forward.jobId);
        })
        .sort(
          (a, b) =>
            a[1].updatedAt.localeCompare(b[1].updatedAt) || a[0].localeCompare(b[0]),
        );
      for (const [approvalId] of prunableForwards.slice(0, forwardExcess)) {
        delete draft.forwards[approvalId];
        prunedForwards += 1;
        droppedApprovalIds.add(approvalId);
      }
    }

    let prunedTerminals = 0;
    const terminalEntries = Object.entries(draft.terminals);
    const terminalExcess = terminalEntries.length - cap;
    if (terminalExcess > 0) {
      const prunableTerminals = terminalEntries
        .filter(([approvalId, terminal]) => {
          const forward = draft.forwards[approvalId];
          if (forward && ACTIVE_FORWARD_STATES.has(forward.state)) return false;
          if (activeAlertApprovalIds.has(approvalId)) return false;
          return isTerminalTask(terminal.jobId);
        })
        .sort(
          (a, b) =>
            a[1].updatedAt.localeCompare(b[1].updatedAt) || a[0].localeCompare(b[0]),
        );
      for (const [approvalId] of prunableTerminals.slice(0, terminalExcess)) {
        delete draft.terminals[approvalId];
        prunedTerminals += 1;
        droppedApprovalIds.add(approvalId);
      }
    }

    if (pruneReadErrors > 0) {
      this.warnThrottled(
        'prune_read_error',
        `[brain] approval forward ledger prune conservatively pinned ${pruneReadErrors} record(s) due to remote task read error: ${firstPruneReadError ?? 'unknown'}`,
      );
    }
    if (prunedTerminals + prunedForwards + prunedAlerts > 0) {
      console.warn(
        `[brain] approval forward ledger pruned ${prunedTerminals} terminal record(s), ${prunedForwards} forward record(s), ${prunedAlerts} alert record(s): cap=${cap} droppedApprovalIds=${[...droppedApprovalIds]
          .slice(0, 20)
          .join(',')}`,
      );
    }
    const liveCount =
      Object.values(draft.forwards).filter(
        (f) => f.state === 'pending' || f.state === 'retrying' || f.state === 'exhausted',
      ).length +
      Object.values(draft.alerts).filter((a) => ACTIVE_ALERT_STATES.has(a.state)).length;
    if (liveCount > cap) {
      console.warn(
        `[brain] approval forward ledger cap exceeded; retaining all live entries: live=${liveCount} cap=${cap}`,
      );
    }
    if (
      Object.keys(draft.forwards).length > cap ||
      Object.keys(draft.alerts).length > cap ||
      Object.keys(draft.terminals).length > cap
    ) {
      console.warn(
        `[brain] approval forward ledger cap exceeded; retaining pinned entries: forwards=${Object.keys(draft.forwards).length} alerts=${Object.keys(draft.alerts).length} terminals=${Object.keys(draft.terminals).length} cap=${cap}`,
      );
    }
  }

  private syncTerminalAlertSummary(
    draft: {
      forwards: Record<string, ApprovalForwardRecord>;
      alerts: Record<string, ApprovalAlertRecord>;
      terminals: Record<string, ApprovalTerminalRecord>;
    },
    alert: ApprovalAlertRecord,
    updatedAt = alert.updatedAt,
  ): void {
    const existing = draft.terminals[alert.approvalId];
    const forward = draft.forwards[alert.approvalId];
    const attempts = existing?.attempts ?? forward?.attempts;
    draft.terminals[alert.approvalId] = {
      approvalId: alert.approvalId,
      jobId: existing?.jobId ?? alert.jobId,
      outcome: existing?.outcome ?? 'exhausted',
      updatedAt,
      ...(attempts !== undefined ? { attempts } : {}),
      alertEventId: alert.eventId,
      alertState: alert.state,
      alertAttempts: alert.attempts,
      alertLastError:
        alert.lastError.length > 0 ? alert.lastError : (existing?.alertLastError ?? ''),
      ...(alert.manualRetryCount !== undefined
        ? { manualRetryCount: alert.manualRetryCount }
        : {}),
      ...(alert.lastManualRetryAt !== undefined
        ? { lastManualRetryAt: alert.lastManualRetryAt }
        : existing?.lastManualRetryAt !== undefined
          ? { lastManualRetryAt: existing.lastManualRetryAt }
          : {}),
      ...(alert.lastManualRetryBy !== undefined
        ? { lastManualRetryBy: alert.lastManualRetryBy }
        : existing?.lastManualRetryBy !== undefined
          ? { lastManualRetryBy: existing.lastManualRetryBy }
          : {}),
      ...(alert.lastManualRetryAuthSource !== undefined
        ? { lastManualRetryAuthSource: alert.lastManualRetryAuthSource }
        : existing?.lastManualRetryAuthSource !== undefined
          ? { lastManualRetryAuthSource: existing.lastManualRetryAuthSource }
          : {}),
      ...(alert.lastManualRetryReason !== undefined
        ? { lastManualRetryReason: alert.lastManualRetryReason }
        : existing?.lastManualRetryReason !== undefined
          ? { lastManualRetryReason: existing.lastManualRetryReason }
          : {}),
      ...(alert.lastManualRetryReasonSource !== undefined
        ? { lastManualRetryReasonSource: alert.lastManualRetryReasonSource }
        : existing?.lastManualRetryReasonSource !== undefined
          ? { lastManualRetryReasonSource: existing.lastManualRetryReasonSource }
          : {}),
      ...(alert.ackBoundary
        ? { ackBoundary: alert.ackBoundary }
        : existing?.ackBoundary
          ? { ackBoundary: existing.ackBoundary }
          : {}),
    };
  }

  private alertEventId(approvalId: string): string {
    return `approval_forward_exhausted:${approvalId}`;
  }

  private ensureExhaustedAlert(draft: ApprovalForwardLedgerV2 & {
    forwards: Record<string, ApprovalForwardRecord>;
    alerts: Record<string, ApprovalAlertRecord>;
    terminals: Record<string, ApprovalTerminalRecord>;
  }, approvalId: string, jobId: string, lastError: string, updatedAt: string): void {
    const eventId = this.alertEventId(approvalId);
    const existingForward = draft.forwards[approvalId];
    const existingTerminal = draft.terminals[approvalId];
    const existingAlert = draft.alerts[eventId];
    draft.forwards[approvalId] = {
      approvalId,
      jobId,
      attempts: existingForward?.attempts ?? 0,
      nextRetryAtMs: existingForward?.nextRetryAtMs ?? 0,
      lastError: existingForward?.lastError ?? lastError,
      state: 'exhausted',
      alertEventId: eventId,
      updatedAt,
    };
    const priorAlertAlreadyTerminal =
      existingTerminal?.alertEventId === eventId &&
      existingTerminal.alertState !== undefined &&
      TERMINAL_ALERT_STATES.has(existingTerminal.alertState);
    if (!existingAlert && !priorAlertAlreadyTerminal) {
      const nextAlert: ApprovalAlertRecord = {
        eventId,
        approvalId,
        jobId,
        state: 'pending_delivery',
        attempts: 0,
        lastError,
        updatedAt,
      };
      draft.alerts[eventId] = nextAlert;
      this.syncTerminalAlertSummary(draft, nextAlert, updatedAt);
    } else if (existingAlert) {
      this.syncTerminalAlertSummary(draft, existingAlert, updatedAt);
    } else if (existingTerminal) {
      draft.terminals[approvalId] = {
        ...existingTerminal,
        attempts: existingForward?.attempts ?? existingTerminal.attempts ?? 0,
        updatedAt,
      };
    } else {
      draft.terminals[approvalId] = {
        approvalId,
        jobId,
        outcome: 'exhausted',
        updatedAt,
        attempts: existingForward?.attempts ?? 0,
        alertEventId: eventId,
        alertState: 'pending_delivery',
        alertAttempts: 0,
        alertLastError: lastError,
      };
    }
  }

  private markApprovalForwardAlerted(approvalId: string): LedgerMutationResult {
    return this.mutateLedger((draft) => {
      const eventId = this.alertEventId(approvalId);
      const alert = draft.alerts[eventId];
      if (!alert || (alert.state !== 'pending_delivery' && alert.state !== 'dispatching')) {
        return false;
      }
      const nowIso = this.clock.nowIso();
      const nextAlert: ApprovalAlertRecord = {
        ...alert,
        state: 'handed_off',
        lastError: '',
        ackBoundary: 'outbox_persisted',
        updatedAt: nowIso,
      };
      draft.alerts[eventId] = nextAlert;
      this.syncTerminalAlertSummary(draft, nextAlert, nowIso);
    });
  }

  private clearApprovalForwardRetry(approvalId: string): LedgerMutationResult {
    const loaded = this.loadLedgerOutcome();
    if (!loaded.ok) {
      return { status: loaded.status, error: loaded.error };
    }
    const ledger = loaded.ledger;
    const current = ledger.forwards[approvalId];
    const pendingAlert = Object.values(ledger.alerts).some(
      (a) =>
        a.approvalId === approvalId &&
        (a.state === 'pending_delivery' || a.state === 'dispatching'),
    );
    if (!current && !pendingAlert) return { status: 'persisted' };
    return this.mutateLedger((draft) => {
      const nowIso = this.clock.nowIso();
      const existingForward = draft.forwards[approvalId];
      if (existingForward) {
        draft.forwards[approvalId] = {
          ...existingForward,
          state: 'resolved',
          updatedAt: nowIso,
        };
      }
      const eventId = this.alertEventId(approvalId);
      let alert = draft.alerts[eventId];
      if (alert && (alert.state === 'pending_delivery' || alert.state === 'dispatching')) {
        alert = {
          ...alert,
          state: 'superseded',
          updatedAt: nowIso,
        };
        draft.alerts[eventId] = alert;
      }
      if (alert) {
        this.syncTerminalAlertSummary(draft, alert, nowIso);
      }
      const terminal = draft.terminals[approvalId];
      draft.terminals[approvalId] = {
        approvalId,
        jobId:
          terminal?.jobId ??
          current?.jobId ??
          existingForward?.jobId ??
          '',
        outcome: 'resolved',
        updatedAt: nowIso,
        ...(terminal?.attempts !== undefined
          ? { attempts: terminal.attempts }
          : existingForward
            ? { attempts: existingForward.attempts }
            : {}),
        ...(terminal?.alertEventId
          ? {
              alertEventId: terminal.alertEventId,
              ...(terminal.alertState ? { alertState: terminal.alertState } : {}),
              ...(terminal.alertAttempts !== undefined
                ? { alertAttempts: terminal.alertAttempts }
                : {}),
              ...(terminal.alertLastError !== undefined
                ? { alertLastError: terminal.alertLastError }
                : {}),
              ...(terminal.ackBoundary ? { ackBoundary: terminal.ackBoundary } : {}),
            }
          : {}),
      };
    });
  }

  private recordApprovalForwardFailure(
    approvalId: string,
    jobId: string,
    error: string,
    options: { readonly fromReconcile: boolean; readonly forceExhausted?: boolean },
  ): ApprovalForwardFailureRecordResult {
    let result: ApprovalForwardRecord | undefined;
    const mutation = this.mutateLedger((draft) => {
      const prev = draft.forwards[approvalId];
      // R3-REM-04: only a brand-new approvalId starts at zero; a local task
      // status rollback never resets attempts for the same approvalId.
      const baseAttempts = prev?.attempts ?? 0;
      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const attempts = options.fromReconcile
        ? baseAttempts + 1
        : options.forceExhausted === true
          ? Math.max(1, baseAttempts)
          : baseAttempts;
      const wasExhausted = prev?.state === 'exhausted';
      const exhausted =
        wasExhausted ||
        options.forceExhausted === true ||
        attempts >= this.approvalForwardReconcileMaxAttempts;
      const backoffMs =
        options.fromReconcile && !exhausted
          ? Math.min(
              this.approvalForwardBackoffMaxMs,
              this.approvalForwardBackoffBaseMs * 2 ** Math.max(0, attempts - 1),
            )
          : 0;
      if (exhausted) {
        this.ensureExhaustedAlert(draft, approvalId, jobId, error.slice(0, 300), nowIso);
        const f = draft.forwards[approvalId]!;
        const next: ApprovalForwardRecord = {
          ...f,
          attempts,
          nextRetryAtMs: options.fromReconcile ? nowMs + backoffMs : nowMs,
          lastError: error.slice(0, 300),
          updatedAt: nowIso,
        };
        result = next;
        draft.forwards[approvalId] = next;
        const terminal = draft.terminals[approvalId];
        if (terminal) {
          draft.terminals[approvalId] = {
            ...terminal,
            attempts: next.attempts,
            updatedAt: nowIso,
          };
        }
      } else {
        const next: ApprovalForwardRecord = {
          approvalId,
          jobId,
          attempts,
          nextRetryAtMs: options.fromReconcile ? nowMs + backoffMs : nowMs,
          lastError: error.slice(0, 300),
          state: attempts > 0 ? 'retrying' : 'pending',
          updatedAt: nowIso,
        };
        result = next;
        draft.forwards[approvalId] = next;
      }
    });
    if (mutation.status === 'skipped') {
      const mutationError = 'approval forward ledger mutation skipped';
      console.warn(
        `[brain] approval forward failure mutation skipped for approval=${approvalId} job=${jobId}; retry/alert state was not advanced`,
      );
      return { status: 'storage_error', error: mutationError };
    }
    if (mutation.status !== 'persisted') {
      const mutationError = mutation.error ?? 'approval forward ledger mutation failed';
      console.warn(
        `[brain] approval forward failure mutation failed for approval=${approvalId} job=${jobId}: status=${mutation.status} error=${mutationError}; retry/alert state was not advanced`,
      );
      return { status: mutation.status, error: mutationError };
    }
    if (!result) {
      const mutationError = 'approval forward ledger mutator produced no entry';
      console.warn(
        `[brain] approval forward failure mutation returned no entry for approval=${approvalId} job=${jobId}`,
      );
      return { status: 'storage_error', error: mutationError };
    }
    return { status: 'persisted', entry: result, exhausted: result.state === 'exhausted' };
  }

  /**
   * Forward an owner decision on a `mcp_host.approve` DeferredApproval back to
   * the remote host, then sync the local state machine from the ack.
   */
  public async forwardApprovalDecision(
    approval: StoredApprovalRecord,
    decision: 'approved' | 'rejected',
    note?: string,
  ): Promise<ForwardApprovalResult> {
    return this.runForwardApprovalDecision(approval, decision, note, false);
  }

  private async runForwardApprovalDecision(
    approval: StoredApprovalRecord,
    decision: 'approved' | 'rejected',
    note: string | undefined,
    fromReconcile: boolean,
  ): Promise<ForwardApprovalResult> {
    if (approval.actionType !== APPROVAL_ACTION_TYPE) {
      return { forwarded: false, task: null, error: 'not_mcp_host_approval' };
    }
    const jobId = approval.taskProgressId;
    if (!jobId) {
      return { forwarded: false, task: null, error: 'missing_task_progress_id' };
    }
    // PM-REM-03: per-job in-flight mutex prevents concurrent in-call and
    // reconcileActiveTasks() forwarding from firing duplicate tasks.approve RPCs.
    if (this.approvalForwardInFlight.has(jobId)) {
      return {
        forwarded: false,
        task: this.brainStore.getRemoteTask(jobId),
        error: 'approval_forward_in_flight',
      };
    }

    const work = this.executeForwardApprovalDecision(approval, jobId, decision, note, fromReconcile);
    this.approvalForwardInFlight.set(jobId, work);
    try {
      return await work;
    } finally {
      if (this.approvalForwardInFlight.get(jobId) === work) {
        this.approvalForwardInFlight.delete(jobId);
      }
    }
  }

  private async executeForwardApprovalDecision(
    approval: StoredApprovalRecord,
    jobId: string,
    decision: 'approved' | 'rejected',
    note: string | undefined,
    fromReconcile: boolean,
  ): Promise<ForwardApprovalResult> {
    const input = RemoteTaskApproveInputSchema.parse({
      jobId,
      approvalId: this.resolveRemoteApprovalId(approval),
      decision,
      note,
    });
    // REV-R2-03: fail-closed BEFORE firing tasks.approve RPC when the ledger is
    // corrupt, unreadable, missing hasSystemState capability, or lease-rejected.
    if (decision === 'rejected') {
      const preflight = this.loadLedgerOutcome();
      if (!preflight.ok) {
        this.warnThrottled(
          `forward_preflight_${preflight.status}_${preflight.errorCategory}`,
          `[brain] tasks.approve rejected forward skipped for ${jobId}: ledger unavailable (status=${preflight.status}: ${preflight.errorCategory}); no RPC or alert sent`,
        );
        return {
          forwarded: false,
          task: this.safeGetRemoteTask(jobId),
          ledgerMutationFailure: { status: preflight.status, error: preflight.error },
          error: `approval_forward_skipped: ledger_mutation_failed: ${preflight.status}`,
        };
      }
    }
    let ack: RemoteTaskControlAck | null = null;
    let lastError = 'tasks.approve_forward_failed';
    for (let attempt = 1; attempt <= this.approvalForwardMaxAttempts; attempt += 1) {
      try {
        ack = await this.approveTask(input);
        lastError = '';
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < this.approvalForwardMaxAttempts) {
          if (this.approvalForwardRetryDelayMs > 0) {
            await new Promise((resolve) =>
              setTimeout(resolve, this.approvalForwardRetryDelayMs * attempt),
            );
          }
          continue;
        }
      }
    }
    if (!ack) {
      // AUD-26c / PM-REM-02 / PM-REM-03: persist failed rejection forwards in
      // system_state with bounded exponential backoff so reconcileActiveTasks()
      // can retry durably even after local TTL expiry.
      let exhausted: boolean | undefined;
      let ledgerMutationFailure: ForwardApprovalResult['ledgerMutationFailure'];
      if (decision === 'rejected') {
        const recorded = this.recordApprovalForwardFailure(approval.id, jobId, lastError, {
          fromReconcile,
        });
        if (recorded.status !== 'persisted') {
          ledgerMutationFailure = { status: recorded.status, error: recorded.error };
          console.warn(
            `[brain] tasks.approve ${decision} forward failed for ${jobId} after ${this.approvalForwardMaxAttempts} attempt(s): ${lastError}; persistent retry state was NOT advanced (ledgerMutation=${recorded.status}: ${recorded.error})`,
          );
        } else {
          exhausted = recorded.exhausted;
          console.warn(
            `[brain] tasks.approve ${decision} forward failed for ${jobId} after ${this.approvalForwardMaxAttempts} attempt(s): ${lastError} (reconcileAttempts=${recorded.entry.attempts}/${this.approvalForwardReconcileMaxAttempts}, exhausted=${recorded.exhausted})`,
          );
        }
      } else {
        console.warn(
          `[brain] tasks.approve ${decision} forward failed for ${jobId} after ${this.approvalForwardMaxAttempts} attempt(s): ${lastError}; will retry via reconcileActiveTasks`,
        );
      }
      return {
        forwarded: false,
        task: this.brainStore.getRemoteTask(jobId),
        ...(exhausted !== undefined ? { exhausted } : {}),
        ...(ledgerMutationFailure ? { ledgerMutationFailure } : {}),
        error: ledgerMutationFailure
          ? `approval_forward_failed: ${lastError}; ledger_mutation_failed: ${ledgerMutationFailure.status}`
          : `approval_forward_failed: ${lastError}`,
      };
    }
    if (!ack.accepted) {
      // D2 reconciliation protection: the host answers a duplicate rejection
      // after it already settled with `{accepted:false, status:'cancelled'}` and
      // guarantees no side effects. Reconcile locally instead of treating it
      // as an exhausted forward failure (no false alert, no extra RPC).
      if (decision === 'rejected' && ack.status === 'cancelled') {
        // R3F-06: write the authoritative local cancellation first. A crash or
        // storage failure before ledger cleanup leaves the task cancelled and
        // the forward retryable; reconcile then clears the stale ledger entry
        // without firing another approval RPC.
        let transitioned: ReturnType<RemoteTaskStore['transitionRemoteTaskStatus']>;
        try {
          transitioned = this.brainStore.transitionRemoteTaskStatus(jobId, 'cancelled', {
            summary: '远端任务已取消（拒绝已生效，重复确认无副作用）',
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(
            `[brain] approval forward cancel transition failed for ${jobId}; preserving ledger state for retry: ${message}`,
          );
          return {
            forwarded: false,
            task: this.brainStore.getRemoteTask(jobId),
            error: `approval_forward_cancel_transition_failed: ${message}`,
          };
        }
        const task = transitioned.task;
        const canClearLedger =
          task === null ||
          task.status === 'cancelled' ||
          task.status === 'completed' ||
          task.status === 'failed';
        if (task && !canClearLedger) {
          console.warn(
            `[brain] approval forward cancel ack did not settle local task ${jobId} (status=${task.status}); preserving ledger state for retry`,
          );
          return {
            forwarded: false,
            task,
            session: transitioned.session,
            sessionReconciled: transitioned.sessionReconciled ?? false,
            taskTransitioned: transitioned.applied,
            error: `approval_forward_cancel_transition_pending: status=${task.status}`,
          };
        }
        const cleared = this.clearApprovalForwardRetry(approval.id);
        if (cleared.status !== 'persisted') {
          console.warn(
            `[brain] approval forward ledger cleanup failed after cancelled ack for ${approval.id}: status=${cleared.status} error=${cleared.error ?? 'unknown'}; task already cancelled, next reconcile will clean without RPC`,
          );
        }
        return {
          forwarded: true,
          task,
          session: transitioned.session,
          sessionReconciled: transitioned.sessionReconciled ?? false,
          taskTransitioned: transitioned.applied,
          ...(cleared.status !== 'persisted' && cleared.status !== 'skipped'
            ? { ledgerMutationFailure: { status: cleared.status, error: cleared.error } }
            : {}),
        };
      }
      // Remote did not take the decision (e.g. task already terminal there).
      // Persist exhaustion (monotonic) without emitting the alert here;
      // reconcileActiveTasks() hands it to the durable outbox with the stable
      // eventId, including after restart.
      let exhausted: boolean | undefined;
      let ledgerMutationFailure: ForwardApprovalResult['ledgerMutationFailure'];
      if (decision === 'rejected') {
        const recorded = this.recordApprovalForwardFailure(
          approval.id,
          jobId,
          `not_accepted: status=${ack.status}`,
          { fromReconcile, forceExhausted: true },
        );
        if (recorded.status !== 'persisted') {
          ledgerMutationFailure = { status: recorded.status, error: recorded.error };
          console.warn(
            `[brain] tasks.approve ${decision} not accepted for ${jobId} (status=${ack.status}); exhausted state was NOT persisted (ledgerMutation=${recorded.status}: ${recorded.error})`,
          );
        } else {
          exhausted = recorded.exhausted;
          console.warn(
            `[brain] tasks.approve ${decision} not accepted by remote for ${jobId} (status=${ack.status}); task remains observable via reconcile (exhausted alert pending reconcile)`,
          );
        }
      } else {
        console.warn(
          `[brain] tasks.approve ${decision} not accepted by remote for ${jobId} (status=${ack.status}); task remains observable via reconcile`,
        );
      }
      return {
        forwarded: false,
        task: this.brainStore.getRemoteTask(jobId),
        ...(exhausted !== undefined ? { exhausted } : {}),
        ...(ledgerMutationFailure ? { ledgerMutationFailure } : {}),
        error: ledgerMutationFailure
          ? `approval_forward_not_accepted: status=${ack.status}; ledger_mutation_failed: ${ledgerMutationFailure.status}`
          : `approval_forward_not_accepted: status=${ack.status}`,
      };
    }

    let task: RemoteTask | null;
    let session: AgentSessionRecord | null | undefined;
    let sessionReconciled = false;
    let taskTransitioned = false;
    let ledgerMutationFailure: ForwardApprovalResult['ledgerMutationFailure'];
    if (decision === 'approved') {
      const transitioned = this.brainStore.transitionRemoteTaskStatus(jobId, 'running', {
        approvalId: null,
        summary: '审批通过，远程任务继续执行',
      });
      task = transitioned.task;
      taskTransitioned = transitioned.applied;
    } else {
      // Rejection settles into whatever terminal the host acked; a non-terminal
      // ack (host still winding down) is coerced to 'cancelled'.
      const settled =
        ack.status === 'completed' || ack.status === 'failed' ? ack.status : 'cancelled';
      let transitioned: ReturnType<RemoteTaskStore['transitionRemoteTaskStatus']>;
      try {
        transitioned = this.brainStore.transitionRemoteTaskStatus(jobId, settled, {
          summary: settled === 'cancelled' ? '主人拒绝了审批，任务已取消' : `主人拒绝了审批（远端状态：${ack.status}）`,
          errorMessage: settled === 'failed' ? 'remote_reported_failed_on_reject' : undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[brain] accepted rejection task transition failed for ${jobId}; preserving forward ledger for retry: ${message}`,
        );
        return {
          forwarded: false,
          task: this.brainStore.getRemoteTask(jobId),
          error: `approval_forward_task_transition_failed: ${message}`,
        };
      }
      task = transitioned.task;
      session = transitioned.session;
      sessionReconciled = transitioned.sessionReconciled ?? false;
      taskTransitioned = transitioned.applied;
      const canClearLedger =
        task === null ||
        task.status === 'cancelled' ||
        task.status === 'completed' ||
        task.status === 'failed';
      if (task && !canClearLedger) {
        console.warn(
          `[brain] accepted rejection did not settle local task ${jobId} (status=${task.status}); preserving forward ledger for retry`,
        );
        return {
          forwarded: false,
          task,
          session,
          sessionReconciled,
          taskTransitioned,
          error: `approval_forward_task_transition_pending: status=${task.status}`,
        };
      }
      // R3F-06: only clear the forward ledger after the authoritative task
      // terminal transition has been persisted.
      const cleared = this.clearApprovalForwardRetry(approval.id);
      if (cleared.status !== 'persisted') {
        if (cleared.status !== 'skipped') {
          ledgerMutationFailure = { status: cleared.status, error: cleared.error };
        }
        console.warn(
          `[brain] approval forward ledger cleanup failed after accepted rejection for ${approval.id}: status=${cleared.status} error=${cleared.error ?? 'unknown'}; task already terminal, next reconcile will clean without RPC`,
        );
      }
    }
    return {
      forwarded: true,
      task,
      session,
      sessionReconciled,
      taskTransitioned,
      ...(ledgerMutationFailure ? { ledgerMutationFailure } : {}),
    };
  }

  public static isMcpHostApproval(approval: StoredApprovalRecord): boolean {
    return approval.actionType === APPROVAL_ACTION_TYPE;
  }

  /**
   * The id the remote host is actually waiting on. `need_approval` carries it
   * (and `tasks.status` can recover it after a lost callback); older hosts that
   * never send it keep working through the local `approval.id` fallback.
   */
  private resolveRemoteApprovalId(approval: StoredApprovalRecord): string {
    const remoteId = approval.actionInvocation.arguments['remoteApprovalId'];
    return typeof remoteId === 'string' && remoteId.length > 0 ? remoteId : approval.id;
  }

  // ---------------------------------------------------------------------------
  // Sticky existing-job control (INV-01: strictly routes to task.hostId)
  // ---------------------------------------------------------------------------

  public hasActiveExternalTasks(): boolean {
    if (this.externalDrivers.size === 0) return false;
    return this.brainStore
      .listActiveRemoteTasks()
      .some((task) => this.externalDrivers.has(task.hostId));
  }

  /**
   * Registers an external async HTTP API job (e.g. video generation) on the
   * same durable `remote_tasks` + `agent_sessions` ledger as MCP tasks.
   * Deduplicates strictly by `requestId`.
   */
  public registerExternalTask(params: RegisterExternalTaskParams): SubmitRemoteTaskResult {
    if (!this.externalDrivers.has(params.hostId)) {
      throw new Error(`Unknown external async job driver "${params.hostId}"`);
    }
    const requestId = params.requestId?.trim() || crypto.randomUUID();
    const existing = this.brainStore.getRemoteTaskByRequestId(requestId);
    if (existing) {
      return {
        jobId: existing.jobId,
        requestId: existing.requestId,
        hostId: existing.hostId,
        status: existing.status,
        summary: existing.summary,
        created: false,
      };
    }

    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const ttlMs = params.ttlMs ?? this.defaultTtlMs;
    const task: RemoteTask = RemoteTaskSchema.parse({
      jobId: `job_${nowMs}_${crypto.randomBytes(4).toString('hex')}`,
      requestId,
      hostId: params.hostId,
      toolName: params.toolName,
      domain: params.domain,
      status: 'queued',
      summary: params.summary,
      artifactRefs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      ...(params.traceparent ? { traceparent: params.traceparent } : {}),
    });

    const { task: persisted, session, created } = this.brainStore.createRemoteTaskWithSession(
      task,
      (committed) => this.buildAgentSessionRecord(committed, {}, null),
    );
    if (created) {
      this.emitSessionStarted(session);
    }
    return {
      jobId: persisted.jobId,
      requestId: persisted.requestId,
      hostId: persisted.hostId,
      status: persisted.status,
      summary: persisted.summary,
      created,
    };
  }

  public failExternalTask(
    jobId: string,
    summary: string,
    errorMessage: string,
  ): RemoteTask | null {
    const localTask = this.brainStore.getRemoteTask(jobId);
    if (!localTask || !this.externalDrivers.has(localTask.hostId)) {
      return localTask;
    }
    // AUD-18: terminal transition and linked-session reconciliation run in one
    // store transaction; the session row mirrors the failed task there.
    const { task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'failed', {
      summary,
      errorMessage,
    });
    return task;
  }

  public async getStatus(jobId: string): Promise<RemoteTaskStatusOutput> {
    const localTask = this.brainStore.getRemoteTask(jobId);
    if (localTask && this.externalDrivers.has(localTask.hostId)) {
      return RemoteTaskStatusOutputSchema.parse({
        jobId: localTask.jobId,
        status: localTask.status,
        summary: localTask.summary,
        artifactRefs: localTask.artifactRefs,
        ...(localTask.errorMessage ? { errorMessage: localTask.errorMessage } : {}),
        updatedAt: localTask.updatedAt,
      });
    }
    const { host } = this.resolveStickyHostForJob(jobId, 'tasks.status');
    const { raw } = await this.callControlActionRawOnHost(host, 'tasks.status', { jobId });
    return RemoteTaskStatusOutputSchema.parse(raw);
  }

  public async approveTask(params: {
    readonly jobId: string;
    readonly approvalId: string;
    readonly decision: 'approved' | 'rejected';
    readonly note?: string;
  }): Promise<RemoteTaskControlAck> {
    const input = RemoteTaskApproveInputSchema.parse(params);
    const { host } = this.resolveStickyHostForJob(input.jobId, 'tasks.approve');
    return this.callControlActionOnHost(host, 'tasks.approve', input);
  }

  public async downloadArtifact(jobId: string, file: string): Promise<Buffer | null> {
    if (!this.hostRegistry) {
      return null;
    }
    const task = this.brainStore.getRemoteTask(jobId);
    return this.hostRegistry.downloadArtifact(task, file);
  }

  public async cancelTask(jobId: string, reason?: string): Promise<{ cancelled: boolean; task: RemoteTask | null }> {
    const input = RemoteTaskCancelInputSchema.parse({ jobId, reason });
    const localTask = this.brainStore.getRemoteTask(input.jobId);
    if (localTask && this.externalDrivers.has(localTask.hostId)) {
      if (localTask.status === 'completed' || localTask.status === 'failed' || localTask.status === 'cancelled') {
        return { cancelled: false, task: localTask };
      }
      const driver = this.externalDrivers.get(localTask.hostId)!;
      await driver.cancelJob?.(localTask, reason);
      const { applied, task } = this.brainStore.transitionRemoteTaskStatus(input.jobId, 'cancelled', {
        summary: reason ? `主人取消了任务：${reason}` : '主人取消了任务',
      });
      // AUD-18: the linked session is reconciled to cancelled inside the store
      // transaction; no separate two-step session write here.
      return { cancelled: applied, task };
    }
    const { host } = this.resolveStickyHostForJob(input.jobId, 'tasks.cancel');
    const ack = await this.callControlActionOnHost(host, 'tasks.cancel', input);
    if (!ack.accepted || (ack.status !== 'cancelled' && ack.status !== 'failed')) {
      // Host kept the task alive (or is still winding down); later callbacks
      // or the tick reconciliation will settle it. Don't fake a terminal here.
      return { cancelled: false, task: this.brainStore.getRemoteTask(jobId) };
    }
    if (ack.status === 'failed') {
      const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'failed', {
        ...RemoteTaskUsageSchema.partial().parse(ack),
        errorMessage: reason ?? 'cancel_reported_failure',
        summary: '取消时远端报告任务已失败',
      });
      return { cancelled: applied, task };
    }
    const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'cancelled', {
      ...RemoteTaskUsageSchema.partial().parse(ack),
      summary: reason ? `主人取消了任务：${reason}` : '主人取消了任务',
    });
    return { cancelled: applied, task };
  }

  public async steerTask(jobId: string, instruction: string): Promise<{ steered: boolean; task: RemoteTask | null }> {
    const input = RemoteTaskSteerInputSchema.parse({ jobId, instruction });
    const { host } = this.resolveStickyHostForJob(input.jobId, 'tasks.steer');
    const ack = await this.callControlActionOnHost(host, 'tasks.steer', input);
    if (!ack.accepted) {
      return { steered: false, task: this.brainStore.getRemoteTask(jobId) };
    }
    const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'running', {
      summary: `已纠偏：${instruction}`,
    });
    return { steered: applied, task };
  }

  // ---------------------------------------------------------------------------
  // Reconciliation (Timers / tick() sweep)
  // ---------------------------------------------------------------------------

  public async reconcileStaleTasks(
    notify?: RemoteTaskNotify,
  ): Promise<{ expired: RemoteTask[]; reconciled: number }> {
    return this.reconcileActiveTasks(notify);
  }

  private async recoverApprovalForwardAlerts(): Promise<void> {
    const loaded = this.loadLedgerOutcome();
    if (!loaded.ok) {
      this.warnThrottled(
        `recover_ledger_${loaded.status}`,
        `[brain] approval forward alert recovery skipped: ledger unavailable (status=${loaded.status}: ${loaded.error})`,
      );
      return;
    }
    const ledger = loaded.ledger;
    const nowIso = this.clock.nowIso();
    for (const alert of Object.values(ledger.alerts)) {
      if (alert.state !== 'pending_delivery' && alert.state !== 'dispatching') continue;
      if (this.approvalAlertDispatchInFlight.has(alert.eventId)) continue;
      let markedInFlight = false;
      try {
        const task = this.brainStore.getRemoteTask(alert.jobId);
        const approval = this.brainStore.getApproval(alert.approvalId);
        const stillRelevant =
          task !== null &&
          !this.externalDrivers.has(task.hostId) &&
          (task.status === 'waiting_approval' || task.status === 'failed') &&
          approval !== null &&
          approval.actionType === APPROVAL_ACTION_TYPE &&
          approval.status === 'rejected';
        if (!stillRelevant) {
          const cleared = this.clearApprovalForwardRetry(alert.approvalId);
          if (cleared.status !== 'persisted') {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} cleanup failed (status=${cleared.status}: ${cleared.error ?? 'unknown'}); retaining state for retry`,
            );
          }
          continue;
        }
        if (!this.approvalForwardAlertDelivery) {
          console.warn(
            `[brain] approval forward alert ${alert.eventId} remains pending_delivery (no delivery port)`,
          );
          continue;
        }
        this.approvalAlertDispatchInFlight.add(alert.eventId);
        markedInFlight = true;
        let claimed = false;
        const marked = this.mutateLedger((draft) => {
          const current = draft.alerts[alert.eventId];
          if (!current) return false;
          if (current.state !== 'pending_delivery' && current.state !== 'dispatching') {
            return false;
          }
          const nextAlert: ApprovalAlertRecord = {
            ...current,
            state: 'dispatching',
            updatedAt: nowIso,
          };
          draft.alerts[alert.eventId] = nextAlert;
          this.syncTerminalAlertSummary(draft, nextAlert, nowIso);
          claimed = true;
        });
        if (marked.status === 'skipped') {
          console.warn(
            `[brain] approval forward alert ${alert.eventId} claim skipped (status=skipped: state changed before dispatch); skipping delivery`,
          );
          continue;
        }
        if (marked.status !== 'persisted') {
          console.warn(
            `[brain] approval forward alert ${alert.eventId} claim failed (status=${marked.status}: ${marked.error ?? 'unknown'}); skipping delivery`,
          );
          continue;
        }
        if (!claimed) {
          console.warn(
            `[brain] approval forward alert ${alert.eventId} claim did not mutate ledger (status=${marked.status}, claimed=false); skipping delivery`,
          );
          continue;
        }
        const forward = ledger.forwards[alert.approvalId];
        try {
          await this.approvalForwardAlertDelivery({
            eventId: alert.eventId,
            jobId: alert.jobId,
            domain: task.domain,
            summary: `远程审批拒绝转发已达重试上限（${forward?.attempts ?? alert.attempts}次），请人工确认远端任务 ${alert.jobId} 是否已停止`,
            artifactRefs: task.artifactRefs,
            errorMessage: 'approval_forward_retries_exhausted',
          });
          const handedOff = this.markApprovalForwardAlerted(alert.approvalId);
          if (handedOff.status === 'persisted') {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} handed_off to durable outbox (ackBoundary=outbox_persisted; user visibility not confirmed)`,
            );
          } else if (handedOff.status === 'skipped') {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} delivery returned outbox_persisted but ledger handoff skipped (status=skipped: state no longer pending_delivery/dispatching)`,
            );
          } else {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} delivery returned outbox_persisted but ledger handoff failed (status=${handedOff.status}: ${handedOff.error ?? 'unknown'}); alert remains dispatching for idempotent recheck`,
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          let failurePersisted = false;
          let failedAttempts = 0;
          let enteredDeliveryFailed = false;
          const failed = this.mutateLedger((draft) => {
            const current = draft.alerts[alert.eventId];
            if (!current || current.state !== 'dispatching') return false;
            const attempts = current.attempts + 1;
            const nextState: AlertRecordState =
              attempts >= 3 ? 'delivery_failed' : 'pending_delivery';
            const nextAlert: ApprovalAlertRecord = {
              ...current,
              attempts,
              state: nextState,
              lastError: message.slice(0, 300),
              updatedAt: this.clock.nowIso(),
            };
            draft.alerts[alert.eventId] = nextAlert;
            this.syncTerminalAlertSummary(draft, nextAlert, nextAlert.updatedAt);
            failurePersisted = true;
            failedAttempts = attempts;
            enteredDeliveryFailed = nextState === 'delivery_failed';
          });
          if (failed.status === 'skipped') {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} delivery failed (${message}) but state was no longer dispatching; failure not recorded`,
            );
          } else if (failed.status !== 'persisted') {
            console.error(
              `[brain] approval forward alert ${alert.eventId} delivery failed (${message}) and failure state could not be persisted (status=${failed.status}: ${failed.error ?? 'unknown'}); alert remains dispatching`,
            );
          } else if (failurePersisted && enteredDeliveryFailed) {
            console.error(
              `[brain] approval forward alert ${alert.eventId} entered delivery_failed after ${failedAttempts} attempt(s): eventId=${alert.eventId} jobId=${alert.jobId} approvalId=${alert.approvalId} attempts=${failedAttempts} lastError=${message.slice(0, 300)}; automatic retries stopped, manual retry required via POST /internal/approval-forward-alerts/${alert.approvalId}/retry (retryApprovalForwardAlert)`,
            );
          } else if (failurePersisted) {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} delivery failed (${message}); will retry while below cap`,
            );
          } else {
            console.warn(
              `[brain] approval forward alert ${alert.eventId} delivery failed (${message}) but state was no longer dispatching; failure not recorded`,
            );
          }
        }
      } catch (err) {
        this.warnThrottled(
          `recover_alert_${alert.eventId}`,
          `[brain] approval forward alert ${alert.eventId} recovery skipped due to read/storage error (retaining state): ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (markedInFlight) {
          this.approvalAlertDispatchInFlight.delete(alert.eventId);
        }
      }
    }
  }

  /**
   * T7 ND-01 crash/ambiguous submit reconciliation. Replays each pending
   * `prepared` / `ambiguous` intent against the SAME host_id with the SAME
   * requestId + attempt, then accepts it via BrainStore's idempotent
   * createRemoteTaskWithSession path. Never switches host, never increments
   * attempt, and never marks failover cooldown.
   */
  public async reconcileSubmitIntents(): Promise<{ reconciled: number; accepted: number }> {
    if (!this.hostRegistry) {
      return { reconciled: 0, accepted: 0 };
    }
    const pending = this.brainStore.listPendingSubmitIntents();
    let reconciled = 0;
    let accepted = 0;

    for (const intent of pending) {
      reconciled += 1;
      const host = this.hostRegistry.getHost(intent.hostId);
      if (!host) {
        this.brainStore.markSubmitIntentAmbiguous(
          intent.requestId,
          intent.hostId,
          intent.attempt,
          'Recorded host not found during submit reconciliation',
        );
        continue;
      }

      let res: Awaited<ReturnType<McpActionCaller['invokeControlTool']>>;
      try {
        res = await host.plugin.invokeControlTool(
          'tasks.submit',
          {
            requestId: intent.requestId,
            toolName: intent.toolName,
            domain: intent.domain,
            arguments: intent.arguments,
            ...(intent.ttlMs !== null ? { ttlMs: intent.ttlMs } : {}),
            ...(intent.callbackUrl ? { callbackUrl: intent.callbackUrl } : {}),
            ...(intent.traceparent ? { traceparent: intent.traceparent } : {}),
            attempt: intent.attempt,
          },
          {
            ...(intent.traceparent ? { traceparent: intent.traceparent } : {}),
          },
        );
      } catch (err: unknown) {
        if (err instanceof LeaseLostError) {
          throw err;
        }
        // A replay failure cannot prove the ORIGINAL attempt was not accepted
        // (e.g. original was accepted, host is temporarily unreachable now).
        this.brainStore.markSubmitIntentAmbiguous(
          intent.requestId,
          intent.hostId,
          intent.attempt,
          submitErrorMessage(err),
        );
        continue;
      }

      if (res.isError) {
        this.brainStore.markSubmitIntentAmbiguous(
          intent.requestId,
          intent.hostId,
          intent.attempt,
          res.text || 'Remote host rejected reconciliation tasks.submit',
        );
        continue;
      }

      try {
        const output = RemoteTaskSubmitOutputSchema.parse(parseControlPayload(res));
        const nowIso = this.clock.nowIso();
        const task = RemoteTaskSchema.parse({
          jobId: output.jobId,
          requestId: intent.requestId,
          hostId: intent.hostId,
          toolName: intent.toolName,
          domain: intent.domain,
          status: output.status,
          summary: '',
          artifactRefs: [],
          createdAt: nowIso,
          updatedAt: nowIso,
          expiresAt: new Date(
            this.clock.nowMs() + (intent.ttlMs ?? this.defaultTtlMs),
          ).toISOString(),
          ...(intent.traceparent ? { traceparent: intent.traceparent } : {}),
          attempt: intent.attempt,
        });
        const result = this.brainStore.acceptRemoteTaskSubmitIntent({
          requestId: intent.requestId,
          hostId: intent.hostId,
          attempt: intent.attempt,
          task,
          buildSession: (savedTask, existingSession) =>
            this.buildAgentSessionRecord(savedTask, intent.arguments, existingSession),
        });
        if (result.sessionCreated && !isTerminalRemoteTaskStatus(result.task.status)) {
          this.emitSessionStarted(result.session);
        }
        accepted += 1;
      } catch (err: unknown) {
        if (err instanceof LeaseLostError) {
          throw err;
        }
        this.brainStore.markSubmitIntentAmbiguous(
          intent.requestId,
          intent.hostId,
          intent.attempt,
          submitErrorMessage(err),
        );
      }
    }

    return { reconciled, accepted };
  }

  /**
   * Zombie sweep + connectivity catch-up. Runs inside `GovernedBrain.tick()`;
   * without a configured host registry it is a cheap no-op.
   */
  public async reconcileActiveTasks(
    notify?: RemoteTaskNotify,
  ): Promise<{ expired: RemoteTask[]; reconciled: number }> {
    // R3-REM-01: durable alert recovery runs before any host/active-task guard
    // so exhausted alerts are handed to the outbox even with zero active tasks or
    // an unavailable MCP host.
    await this.recoverApprovalForwardAlerts();

    const hasMcpHosts = this.hostRegistry !== null && this.hostRegistry.size > 0;
    if (!hasMcpHosts && this.externalDrivers.size === 0) {
      return { expired: [], reconciled: 0 };
    }

    if (hasMcpHosts) {
      await this.reconcileSubmitIntents();
    }

    const activeTasks = this.brainStore.listActiveRemoteTasks();
    for (const task of activeTasks) {
      if (!this.brainStore.getAgentSessionByJobId(task.jobId)) {
        this.ensureAgentSession(task, {}, false);
      }
    }

    let reconciled = 0;

    // 0. AUD-26c / PM-REM-01 / PM-REM-02 / PM-REM-03 / R3-REM-01: retry
    // owner-rejection forwarding durably for waiting_approval tasks AND tasks
    // that have locally expired to 'failed' while a rejected forward is still
    // pending, guarded by per-job in-flight mutex, backoff, and retry cap.
    if (hasMcpHosts) {
      const forwardNowMs = this.clock.nowMs();
      const ledgerOutcome = this.loadLedgerOutcome();
      if (!ledgerOutcome.ok) {
        console.warn(
          `[brain] approval forward reconciliation skipped: ledger unavailable (status=${ledgerOutcome.status}: ${ledgerOutcome.error}); no RPC or alert state advanced`,
        );
      } else {
        const pendingByApprovalId = new Map<
          string,
          { approval: StoredApprovalRecord; task: RemoteTask | null }
        >();
        const retryState = ledgerOutcome.ledger.forwards;

        for (const task of activeTasks) {
          if (task.status !== 'waiting_approval' || this.externalDrivers.has(task.hostId)) {
            continue;
          }
          let rejectedApproval: StoredApprovalRecord | undefined;
          try {
            rejectedApproval = this.brainStore
              .listApprovalsByTaskProgressId(task.jobId)
              .find(
                (approval) =>
                  approval.actionType === APPROVAL_ACTION_TYPE && approval.status === 'rejected',
              );
          } catch (err) {
            this.warnThrottled(
              `reconcile_approvals_${task.jobId}`,
              `[brain] approval lookup failed for ${task.jobId}; skipping this round: ${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
          if (!rejectedApproval) continue;
          const entry = retryState[rejectedApproval.id];
          if (entry && TERMINAL_FORWARD_STATES.has(entry.state)) continue;
          const terminal = ledgerOutcome.ledger.terminals[rejectedApproval.id];
          if (!entry && terminal) continue;
          if (entry && entry.nextRetryAtMs > forwardNowMs) continue;
          pendingByApprovalId.set(rejectedApproval.id, {
            approval: rejectedApproval,
            task,
          });
        }

        for (const entry of Object.values(retryState)) {
          if (
            entry.state === 'exhausted' ||
            entry.state === 'resolved' ||
            entry.state === 'superseded' ||
            pendingByApprovalId.has(entry.approvalId)
          )
            continue;
          let task: RemoteTask | null;
          let approval: StoredApprovalRecord | null;
          try {
            task = this.brainStore.getRemoteTask(entry.jobId);
            if (
              !task ||
              this.externalDrivers.has(task.hostId) ||
              (task.status !== 'waiting_approval' && task.status !== 'failed')
            ) {
              const cleared = this.clearApprovalForwardRetry(entry.approvalId);
              if (cleared.status !== 'persisted') {
                console.warn(
                  `[brain] approval forward ledger cleanup failed for terminal task ${entry.jobId} (approval=${entry.approvalId}, status=${cleared.status}: ${cleared.error ?? 'unknown'}); will retry without RPC`,
                );
              }
              continue;
            }
            approval = this.brainStore.getApproval(entry.approvalId);
          } catch (err) {
            this.warnThrottled(
              `reconcile_retry_read_${entry.approvalId}`,
              `[brain] approval forward retry entry ${entry.approvalId} skipped due to read error (retaining state): ${err instanceof Error ? err.message : String(err)}`,
            );
            continue;
          }
          if (!approval || approval.actionType !== APPROVAL_ACTION_TYPE || approval.status !== 'rejected') {
            const cleared = this.clearApprovalForwardRetry(entry.approvalId);
            if (cleared.status !== 'persisted') {
              console.warn(
                `[brain] approval forward ledger cleanup failed for non-rejected approval ${entry.approvalId} (status=${cleared.status}: ${cleared.error ?? 'unknown'}); will retry without RPC`,
              );
            }
            continue;
          }
          if (entry.nextRetryAtMs > forwardNowMs) continue;
          pendingByApprovalId.set(approval.id, {
            approval,
            task,
          });
        }

        let newlyExhausted = false;
        for (const { approval: rejectedApproval, task } of pendingByApprovalId.values()) {
          const jobId = rejectedApproval.taskProgressId ?? task?.jobId;
          if (!jobId) continue;
          try {
            const forwarded = await this.runForwardApprovalDecision(
              rejectedApproval,
              'rejected',
              undefined,
              true,
            );
            if (forwarded.error === 'approval_forward_in_flight') {
              continue;
            }
            if (forwarded.exhausted) newlyExhausted = true;
            if (forwarded.forwarded && forwarded.task) {
              reconciled += 1;
              // PM-REM-01: emit the terminal session projection reconciled inside
              // brainStore.transitionRemoteTaskStatus so subscribers stay in sync.
              if (forwarded.session && forwarded.sessionReconciled) {
                emitSessionProjection(this.projectionBus, forwarded.session, {
                  timestamp: this.clock.nowIso(),
                });
              }
              if (forwarded.taskTransitioned !== false) {
                notify?.({
                  kind: forwarded.task.status === 'failed' ? 'failed' : 'cancelled',
                  jobId: forwarded.task.jobId,
                  domain: forwarded.task.domain,
                  summary: forwarded.task.summary,
                  priority: forwarded.task.status === 'failed' ? 'high' : 'normal',
                  artifactRefs: forwarded.task.artifactRefs,
                  errorMessage: forwarded.task.errorMessage ?? null,
                });
              } else {
                console.info(
                  `[brain] deferred rejected approval ${rejectedApproval.id} delivered to remote for already-terminal task ${forwarded.task.jobId} (status=${forwarded.task.status})`,
                );
              }
            } else if (forwarded.ledgerMutationFailure) {
              console.warn(
                `[brain] rejected approval ${rejectedApproval.id} for ${jobId} ledger mutation failed (status=${forwarded.ledgerMutationFailure.status}: ${forwarded.ledgerMutationFailure.error ?? 'unknown'}); retry/alert state was not advanced`,
              );
            } else if (!forwarded.exhausted) {
              console.warn(
                `[brain] rejected approval ${rejectedApproval.id} for ${jobId} still pending forward: ${forwarded.error ?? 'not forwarded'}`,
              );
            }
            // Exhausted entries are routed through the single alert pass below.
          } catch (err) {
            console.warn(
              `[brain] rejected approval ${rejectedApproval.id} reconcile retry failed for ${jobId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        // Hand alerts that JUST became exhausted during this reconcile. Pre-existing
        // pending_delivery/dispatching alerts were already attempted at the top;
        // delivery_failed is a manual terminal state and is not auto-attempted.
        // A transient failure must wait for the next scheduler tick, not retry twice
        // inside one round.
        if (newlyExhausted) {
          await this.recoverApprovalForwardAlerts();
        }
      }
    }

    const nowMs = this.clock.nowMs();
    const externalActive = activeTasks.filter((task) => this.externalDrivers.has(task.hostId));
    const mcpStale = hasMcpHosts
      ? activeTasks.filter((task) => {
          if (this.externalDrivers.has(task.hostId)) return false;
          try {
            // Skip tasks settled by the rejection retry pre-pass above.
            if (this.brainStore.getRemoteTask(task.jobId)?.status !== task.status) return false;
          } catch (err) {
            this.warnThrottled(
              `reconcile_stale_read_${task.jobId}`,
              `[brain] remote task ${task.jobId} read failed during stale filter; skipping this round: ${err instanceof Error ? err.message : String(err)}`,
            );
            return false;
          }
          return (
            (task.expiresAt && Date.parse(task.expiresAt) <= nowMs) ||
            nowMs - Date.parse(task.updatedAt) >= this.stalePollAfterMs
          );
        })
      : [];

    // 1. External async HTTP API drivers (e.g. Agnes Video): driver gates backoff via nextPollAtMs.
    for (const task of externalActive) {
      const driver = this.externalDrivers.get(task.hostId)!;
      try {
        const result = await driver.pollJob(task);
        if (result.status === task.status) {
          if (result.summary !== task.summary) {
            this.brainStore.transitionRemoteTaskStatus(task.jobId, task.status, {
              summary: result.summary,
              ...(result.costUsdMicros !== undefined ? { costUsdMicros: result.costUsdMicros } : {}),
            });
          }
          continue;
        }
        const { applied, task: updated } = this.brainStore.transitionRemoteTaskStatus(
          task.jobId,
          result.status,
          {
            summary: result.summary,
            ...(result.artifactRefs ? { artifactRefs: [...result.artifactRefs] } : {}),
            errorMessage: result.status === 'completed' ? null : (result.errorMessage ?? task.errorMessage ?? null),
            ...(result.costUsdMicros !== undefined ? { costUsdMicros: result.costUsdMicros } : {}),
          },
        );
        if (!applied || !updated) continue;
        const rawKind = statusToEventKind(updated.status);
        const notifyKind: RemoteTaskNotifyKind =
          rawKind === 'need_approval' ? 'waiting_approval' : rawKind;
        notify?.({
          kind: notifyKind,
          jobId: updated.jobId,
          domain: updated.domain,
          summary: updated.summary,
          priority: updated.status === 'failed' ? 'high' : 'normal',
          artifactRefs: updated.artifactRefs,
          errorMessage: updated.errorMessage ?? null,
          ...(result.outboxMedia ? { outboxMedia: result.outboxMedia } : {}),
        });
        reconciled += 1;
      } catch (err) {
        console.warn(
          `[brain] external async job reconcile failed for ${task.jobId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 2. MCP remote task hosts (existing sticky tasks.status catch-up).
    for (const task of mcpStale) {
      try {
        const host = this.hostRegistry!.getHost(task.hostId);
        if (!host || host.driver !== 'mcp_task_host') {
          console.warn(
            `[brain] remote task ${task.jobId} targets unknown/non-task host ${task.hostId}; skipping reconcile (fail-closed)`,
          );
          continue;
        }
        const ack = await this.callControlActionRawOnHost(host, 'tasks.status', {
          jobId: task.jobId,
        });
        const output = RemoteTaskStatusOutputSchema.parse(ack.raw);
        if (output.errorMessage === REMOTE_TASK_JOB_NOT_FOUND) {
          // Host restarted or lost its jobs.json snapshot. A missing snapshot is
          // NOT proof the work failed: leave the local row active and let
          // `expiresAt` (TTL) settle it instead of killing a live task.
          console.warn(
            `[brain] remote task ${task.jobId} is unknown on host ${task.hostId}; keeping it active until TTL`,
          );
          continue;
        }
        if (output.jobId !== task.jobId) {
          throw new Error('status_job_mismatch');
        }
        if (output.status === task.status) {
          // Still in the same state; refresh updatedAt so the next poll waits
          // a full stalePollAfterMs window instead of hammering the host.
          this.brainStore.transitionRemoteTaskStatus(
            task.jobId,
            task.status,
            {
              summary: output.summary.length > 0 ? output.summary : task.summary,
              ...RemoteTaskUsageSchema.partial().parse(output),
            },
            this.buildStatusFence(output),
          );
          continue;
        }
        // Synthesize the callback event so terminal protection and notifications
        // flow through the exact same path as webhook deliveries. A lost
        // need_approval webhook has no action detail in tasks.status; rebuild a
        // conservative fallback (high risk, owner must see it before approval).
        await this.handleTaskEvent(
          output.status === 'waiting_approval'
            ? {
                eventId: `reconcile_${crypto.randomUUID()}`,
                jobId: task.jobId,
                requestId: task.requestId,
                hostId: task.hostId,
                timestamp: this.clock.nowIso(),
                kind: 'need_approval',
                ...(output.attempt !== undefined ? { attempt: output.attempt } : {}),
                ...(output.checkpointSeq !== undefined
                  ? { checkpointSeq: output.checkpointSeq }
                  : {}),
                ...(output.approvalId ? { approvalId: output.approvalId } : {}),
                actionType: 'mcp_host.unknown_action',
                target: task.toolName,
                summary:
                  output.summary.length > 0
                    ? output.summary
                    : `远程任务 ${task.jobId} 等待审批（回调丢失，由巡检补建）`,
                riskLevel: 'high',
              }
            : {
                eventId: `reconcile_${crypto.randomUUID()}`,
                jobId: task.jobId,
                requestId: task.requestId,
                hostId: task.hostId,
                timestamp: this.clock.nowIso(),
                kind: statusToEventKind(output.status),
                ...(output.attempt !== undefined ? { attempt: output.attempt } : {}),
                ...(output.checkpointSeq !== undefined
                  ? { checkpointSeq: output.checkpointSeq }
                  : {}),
                summary: output.summary.length > 0 ? output.summary : '状态由 tasks.status 巡检追平',
                artifactRefs: output.artifactRefs,
                ...RemoteTaskUsageSchema.partial().parse(output),
                ...(output.status === 'completed' && output.gitReceipt
                  ? { gitReceipt: output.gitReceipt }
                  : {}),
                ...(output.status === 'completed' && output.verificationReceipt
                  ? { verificationReceipt: output.verificationReceipt }
                  : {}),
                errorMessage: output.errorMessage ?? '远程任务在断联期间失败',
              },
          notify,
        );
        reconciled += 1;
      } catch (err) {
        // Single-host flakiness must not break the rest of the sweep.
        console.warn(
          `[brain] remote task reconcile failed for ${task.jobId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Recover completions during Brain sleep before expiring local rows.
    const expired = this.brainStore.expireStaleRemoteTasks();
    for (const task of expired) {
      notify?.({
        kind: 'failed',
        jobId: task.jobId,
        summary: `远程任务 ${task.jobId} 超时未完成（${task.toolName}）`,
        priority: 'high',
        artifactRefs: task.artifactRefs,
        errorMessage: 'expired',
      });
    }

    return { expired, reconciled };
  }

  // ---------------------------------------------------------------------------
  // Remote action plumbing
  // ---------------------------------------------------------------------------

  private resolveStickyHostForJob(
    jobId: string,
    action: 'tasks.approve' | 'tasks.cancel' | 'tasks.steer' | 'tasks.status',
  ): { readonly task: RemoteTask; readonly host: RegisteredRemoteHost } {
    if (!this.hostRegistry) {
      throw new Error(`Remote MCP host is not configured (cannot call ${action})`);
    }
    const task = this.brainStore.getRemoteTask(jobId);
    if (!task) {
      throw new Error(`Unknown remote task "${jobId}" (cannot call ${action})`);
    }
    const host = this.hostRegistry.getHost(task.hostId);
    if (!host) {
      throw new Error(
        `Unknown remote host "${task.hostId}" for job "${jobId}" (cannot call ${action})`,
      );
    }
    if (host.driver !== 'mcp_task_host') {
      throw new Error(
        `Remote host "${task.hostId}" uses driver "${host.driver}" and does not support ${action}`,
      );
    }
    return { task, host };
  }

  private async callControlActionOnHost(
    host: RegisteredRemoteHost,
    action: 'tasks.approve' | 'tasks.cancel' | 'tasks.steer',
    args: Record<string, unknown>,
  ): Promise<RemoteTaskControlAck> {
    const { ack } = await this.callControlActionRawOnHost(host, action, args);
    return ack;
  }

  private async callControlActionRawOnHost(
    host: RegisteredRemoteHost,
    action: 'tasks.approve' | 'tasks.cancel' | 'tasks.steer' | 'tasks.status',
    args: Record<string, unknown>,
  ): Promise<{
    ack: RemoteTaskControlAck;
    raw: Record<string, unknown>;
  }> {
    const exec = await host.plugin.invokeControlTool(action, args);
    if (exec.isError) {
      throw new Error(exec.text || `Remote host ${host.hostId} call ${action} failed`);
    }
    const raw = parseControlPayload(exec);
    const ack = RemoteTaskControlAckSchema.parse({
      jobId: String(raw.jobId ?? ''),
      accepted: raw.accepted === undefined ? true : raw.accepted,
      status: raw.status,
      ...RemoteTaskUsageSchema.partial().parse(raw),
      ...(raw.message !== undefined ? { message: raw.message } : {}),
    });
    return { ack, raw };
  }
}


function mapRemoteTaskToSessionMode(
  task: Pick<RemoteTask, 'domain' | 'requestId'>,
  args: Record<string, unknown>,
): AgentSessionMode {
  // Crash recovery has no submit arguments. The durable requestId is the only
  // recovery signal for Self-Dev; the model-facing plugin reserves this prefix.
  // It affects presentation only, never task status, approval or permissions.
  if (
    task.domain === 'coding' &&
    (args['role'] === 'self_dev' || task.requestId.startsWith('self_dev:'))
  ) {
    return 'self_dev';
  }
  switch (task.domain) {
    case 'coding':
      return 'coding';
    case 'browser':
      return 'browser';
    case 'general':
      return 'research';
    case 'media':
      return 'media';
  }
}

function statusToEventKind(
  status: RemoteTask['status'],
): 'progress' | 'need_approval' | 'completed' | 'failed' | 'cancelled' {
  switch (status) {
    case 'queued':
    case 'running':
      return 'progress';
    case 'waiting_approval':
      return 'need_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }
}

export interface RemoteTaskReconcileSchedulerOptions {
  readonly hasActiveTasks: () => boolean;
  readonly reconcile: () => Promise<unknown>;
  readonly intervalMs: number;
  /** Optional dynamic interval hook (e.g. faster polling when external video jobs are active). */
  readonly getIntervalMs?: () => number;
  readonly projectionBus?: UnifiedProjectionBusPort;
  readonly onError?: (err: unknown) => void;
}

/**
 * On-demand remote-task reconcile timer (InstaBox 30-min idle sleep safe).
 * Runs an interval ONLY while at least one non-terminal remote task exists,
 * and stops immediately once all tasks drain so idle Brain performs zero
 * periodic SQLite wakeups.
 */
export class RemoteTaskReconcileScheduler {
  private readonly hasActiveTasks: () => boolean;
  private readonly reconcile: () => Promise<unknown>;
  private readonly intervalMs: number;
  private readonly getIntervalMs?: () => number;
  private readonly onError?: (err: unknown) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private activeIntervalMs: number | null = null;
  private runningTick = false;
  private disposed = false;
  private unsubscribeBus: (() => void) | null = null;

  constructor(options: RemoteTaskReconcileSchedulerOptions) {
    this.hasActiveTasks = options.hasActiveTasks;
    this.reconcile = options.reconcile;
    this.intervalMs = Math.max(50, Math.floor(options.intervalMs));
    this.getIntervalMs = options.getIntervalMs;
    this.onError = options.onError;
    if (options.projectionBus) {
      this.unsubscribeBus = options.projectionBus.subscribe(() => {
        this.syncRunningState();
      });
    }
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  private resolveTargetIntervalMs(): number {
    const raw = this.getIntervalMs ? this.getIntervalMs() : this.intervalMs;
    return Math.max(50, Math.floor(raw));
  }

  public syncRunningState(): boolean {
    if (this.disposed) {
      this.stop();
      return false;
    }
    if (this.hasActiveTasks()) {
      const targetMs = this.resolveTargetIntervalMs();
      if (this.timer !== null && this.activeIntervalMs !== targetMs) {
        this.stop();
      }
      this.start(targetMs);
    } else {
      this.stop();
    }
    return this.timer !== null;
  }

  private start(intervalMs: number): void {
    if (this.timer !== null || this.disposed) return;
    this.activeIntervalMs = intervalMs;
    this.timer = setInterval(() => {
      void this.tickOnce();
    }, intervalMs);
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.activeIntervalMs = null;
  }

  public async tickOnce(): Promise<void> {
    if (this.disposed || this.runningTick) return;
    if (!this.hasActiveTasks()) {
      this.stop();
      return;
    }
    this.runningTick = true;
    try {
      await this.reconcile();
    } catch (err) {
      this.onError?.(err);
    } finally {
      this.runningTick = false;
      this.syncRunningState();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stop();
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }
}
