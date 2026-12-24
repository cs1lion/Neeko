import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ActiveCallInviteSchema,
  AgentSessionRecordSchema,
  ApprovalStatusSchema,
  DeferredApprovalSchema,
  EpisodeRecordSchema,
  InboxEventSchema,
  MENTAL_SLOT_CATALOG,
  MentalStateSlotRecordSchema,
  OutboxMessageSchema,
  RemoteTaskSchema,
  RoomAmbientStateSchema,
  TimerSchema,
  canTransitionRemoteTaskStatus,
  isTerminalAgentSessionStatus,
  isTerminalRemoteTaskStatus,
  systemClock,
  type ActiveCallInvite,
  type AgentSessionMode,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type ApprovalStatus,
  type Clock,
  type DeferredApproval,
  type EpistemicKind,
  type EpisodeModality,
  type EpisodeOrigin,
  type EpisodeRecord,
  type EpisodeRole,
  type ExecutionGitReceipt,
  type ExecutionVerificationReceipt,
  type InboxEvent,
  type MemoryModeAffinity,
  type MentalSlotFamily,
  type MentalSlotFormat,
  type MentalSlotItem,
  type MentalStateSlotRecord,
  type MentalStateSnapshot,
  type OutboxChannel,
  type OutboxMessage,
  type OutboxPriority,
  type RemoteTask,
  type RemoteTaskArtifactRef,
  type RemoteTaskStatus,
  type RemoteTaskUsage,
  type RoomAmbientState,
  type Timer,
} from '@neeko/protocol';
import {
  buildFtsMatchQuery,
  openDatabaseSync,
  tokenizeForFtsIndex,
  type NodeSqlite,
} from '@neeko/memory';
import { computeNextCronFireAt, getLocalDateParts } from './cron.js';
import { SELF_EVO_START_APPROVAL_ACTION_TYPE } from './self-evo-guard.js';

export class LeaseLostError extends Error {
  constructor(message = 'Worker lease lost or superseded') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

export type StoredInboxStatus = 'pending' | 'processing' | 'completed' | 'dead_letter';

export interface StoredInboxEvent extends InboxEvent {
  readonly status: StoredInboxStatus;
  readonly leaseId: string | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly availableAt: string;
  readonly tainted?: boolean;
}

export type RemoteTaskSubmitIntentStatus =
  | 'prepared'
  | 'ambiguous'
  | 'accepted'
  | 'definitely_not_accepted';

export interface RemoteTaskSubmitIntentRecord {
  readonly requestId: string;
  readonly hostId: string;
  readonly attempt: number;
  readonly status: RemoteTaskSubmitIntentStatus;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly arguments: Record<string, unknown>;
  readonly ttlMs: number | null;
  readonly callbackUrl: string | null;
  readonly traceparent: string | null;
  readonly jobId: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateRemoteTaskSubmitIntentInput {
  readonly requestId: string;
  readonly hostId: string;
  readonly attempt: number;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly arguments: Record<string, unknown>;
  readonly ttlMs?: number | null;
  readonly callbackUrl?: string | null;
  readonly traceparent?: string | null;
}

export interface AppendEpisodeInput {
  readonly id?: string;
  readonly modality: EpisodeModality;
  readonly source: string;
  readonly role: EpisodeRole;
  readonly channel: string;
  readonly summary: string;
  readonly content: string;
  readonly origin: EpisodeOrigin;
  readonly tainted?: boolean;
  readonly modeAffinity?: MemoryModeAffinity;
  readonly characterId?: string;
  readonly visibilityScope?: string;
  readonly sourceEventId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: string;
}

export interface EpisodeQueryOptions {
  readonly limit?: number;
  readonly excludeTainted?: boolean;
  readonly excludeExternalUntrusted?: boolean;
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
  /** Optional ISO-8601 causal cutoff (`created_at <= asOfIso`) for replay/evaluation. */
  readonly asOfIso?: string;
}

export interface UserNoteFtsHit {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: string[];
}

export interface UpsertMentalStateSlotInput {
  readonly slotKey: string;
  readonly family?: MentalSlotFamily;
  readonly format?: MentalSlotFormat;
  readonly summaryText: string;
  readonly items?: readonly MentalSlotItem[];
  readonly epistemicKind?: EpistemicKind;
  readonly confidence?: number;
  readonly evidenceSessionCount?: number;
  readonly modeAffinity?: MemoryModeAffinity;
  readonly characterId?: string;
  readonly visibilityScope?: string;
  readonly triggerCues?: readonly string[];
  readonly provenanceEpisodeIds?: readonly string[];
  readonly updatedAt?: string;
}

export interface StoredApprovalRecord extends DeferredApproval {
  readonly actionInvocation: {
    readonly actionName: string;
    readonly arguments: Record<string, unknown>;
  };
  readonly taskProgressId: string | null;
  readonly sourceEventId: string | null;
}

export interface FiredTimerResult {
  readonly timer: Timer;
  readonly inboxEvent: InboxEvent;
}

export interface SqlitePragmaInfo {
  readonly journalMode: string;
  readonly foreignKeys: number;
  readonly busyTimeout: number;
  readonly synchronous: number;
  readonly userVersion: number;
}

export interface ConversationTurn {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly channel: string;
  readonly content: string;
  readonly createdAt: string;
}

export interface AgentSessionFastPathPatch {
  readonly status?: AgentSessionStatus;
  readonly summary?: string;
  readonly worktreePath?: string | null;
  readonly approvalId?: string | null;
  readonly costUsdMicros?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly artifactRefs?: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string | null;
  readonly endedAt?: string | null;
  readonly updatedAt?: string;
}

export interface DailyUsdUsage {
  readonly dateStr: string;
  readonly costUsdMicros: number;
  readonly requests: number;
}

export type ExternalAsyncJobPhase =
  | 'creating'
  | 'polling'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface StoredExternalAsyncJob {
  readonly jobId: string;
  readonly driverId: string;
  readonly phase: ExternalAsyncJobPhase;
  readonly providerTaskId: string | null;
  readonly region: string | null;
  readonly payloadJson: string;
  readonly resultJson: string | null;
  readonly attempts: number;
  readonly nextPollAtMs: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DailyMediaUsage {
  readonly dateStr: string;
  readonly mediaKind: string;
  readonly seconds: number;
  readonly count: number;
  readonly costUsdMicros: number;
}

export interface DailyTokenUsage {
  readonly dateStr: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly requests: number;
}

export interface RemoteTaskLeaseRecord {
  readonly jobId: string;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly heartbeatAt: string | null;
  readonly attempt: number;
  readonly fencingEpoch: number;
  readonly checkpointSeq: number;
  readonly checkpointJson: string | null;
}

export interface RemoteTaskWriteFence {
  /** Callback execution attempt; mismatches are rejected before any mutation. */
  readonly expectedAttempt?: number;
  /** Monotonic checkpoint sequence from host callbacks; older values are rejected. */
  readonly checkpointSeq?: number;
  /** Optional checkpoint payload persisted atomically with the transition. */
  readonly checkpoint?: unknown;
  readonly expectedFencingEpoch?: number;
  readonly expectedLeaseOwner?: string;
}

export interface BrainStore {
  init(): void;
  close(): void;
  acquireLease(ownerPid: string, ttlMs: number): string | null;
  renewLease(leaseId: string, ttlMs: number): boolean;
  releaseLease(leaseId: string): void;
  claimActiveRemoteTaskLeases?(ttlMs?: number): number;
  renewRemoteTaskLeases?(ttlMs?: number): number;
  enqueueEvent(event: InboxEvent, availableAtIso?: string): { inserted: boolean };
  claimPendingEvents(leaseId: string, limit: number): StoredInboxEvent[];
  completeEvent(eventId: string, leaseId: string): void;
  cancelPendingEvent?(eventId: string): boolean;
  requeueEventAfterLeaseLoss(eventId: string, leaseId: string, errorMessage: string): boolean;
  retryOrDeadLetterEvent(
    eventId: string,
    leaseId: string,
    errorMessage: string,
    maxAttempts: number,
    backoffMs: number,
  ): { deadLettered: boolean; attempts: number };
  reclaimExpiredProcessingEvents(): number;
  getEventStatus(eventId: string): StoredInboxStatus | null;
  listCompletedNonDreamingEvents(limit?: number): StoredInboxEvent[];
  upsertTimer(timer: Timer): void;
  getTimer(timerId: string): Timer | null;
  listTimers(): Timer[];
  fireDueTimers(): FiredTimerResult[];
  createApproval(record: StoredApprovalRecord): void;
  getApproval(approvalId: string): StoredApprovalRecord | null;
  listPendingApprovals(): StoredApprovalRecord[];
  listApprovalsByTaskProgressId(taskProgressId: string): StoredApprovalRecord[];
  listExecutingApprovals(): StoredApprovalRecord[];
  claimApprovalForExecution(approvalId: string, nowIso: string): boolean;
  rejectApprovalIfPending(approvalId: string, nowIso: string): boolean;
  finalizeApproval(
    approvalId: string,
    status: Exclude<ApprovalStatus, 'pending' | 'executing'>,
    resolvedAt: string,
    executionSummary?: string,
    executionError?: string,
  ): StoredApprovalRecord | null;
  expireOverdueApprovals(nowIso: string): StoredApprovalRecord[];
  enqueueOutbox(
    message: OutboxMessage,
    dedupKey: string | null,
    status: 'dispatched' | 'throttled',
  ): void;
  hasRecentOutboxDedup(dedupKey: string, sinceIso: string): boolean;
  listRecentOutbox(limit: number): OutboxMessage[];
  getSystemState<T>(key: string): T | null;
  setSystemState(key: string, value: unknown): void;
  deleteSystemState(key: string): void;
  getAmbientState(): RoomAmbientState | null;
  setAmbientState(state: RoomAmbientState): void;
  getActiveCallInvite(): ActiveCallInvite | null;
  setActiveCallInvite(invite: ActiveCallInvite | null): void;
  appendConversationTurn(turn: ConversationTurn, maxRows?: number): void;
  listRecentConversationTurns(limit: number): ConversationTurn[];
  getDailyTokenUsage(dateStr: string): DailyTokenUsage;
  addDailyTokenUsage(dateStr: string, inputTokens: number, outputTokens: number): DailyTokenUsage;
  markInboxEventTainted(eventId: string): void;
  appendEpisode(input: AppendEpisodeInput): EpisodeRecord;
  listEpisodesAfterSeq(afterSeq: number, options?: EpisodeQueryOptions): EpisodeRecord[];
  getEpisodesByIds(
    ids: readonly string[],
    options?: Pick<
      EpisodeQueryOptions,
      'excludeTainted' | 'excludeExternalUntrusted' | 'characterId' | 'allowedVisibilityScopes'
    >,
  ): EpisodeRecord[];
  searchEpisodesFts(
    query: string,
    limit?: number,
    options?: Omit<EpisodeQueryOptions, 'limit'>,
  ): EpisodeRecord[];
  syncUserNoteFts(note: {
    readonly slug: string;
    readonly title: string;
    readonly summary: string;
    readonly tags: readonly string[];
    readonly content: string;
    readonly updatedAt?: string;
  }): void;
  deleteUserNoteFts(slug: string): void;
  searchUserNotesFts(query: string, limit?: number): UserNoteFtsHit[];
  upsertMentalStateSlot(input: UpsertMentalStateSlotInput): MentalStateSlotRecord;
  listMentalStateSlots(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSlotRecord[];
  getMentalStateSlotById(slotId: number): MentalStateSlotRecord | null;
  getMentalStateSnapshot(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSnapshot;
  decayHypothesisConfidenceBySlot(slotId: number, nextConfidence?: number): MentalStateSlotRecord | null;
  getMentalSlotsRevision?(): number;
  upsertAgentSession(record: AgentSessionRecord): AgentSessionRecord;
  getAgentSession(sessionId: string): AgentSessionRecord | null;
  getAgentSessionByJobId(jobId: string): AgentSessionRecord | null;
  listAgentSessions(options?: {
    readonly statuses?: readonly AgentSessionStatus[];
    readonly limit?: number;
  }): AgentSessionRecord[];
  updateAgentSessionFastPath(
    sessionId: string,
    patch: AgentSessionFastPathPatch,
  ): AgentSessionRecord | null;
  getDailyUsdUsage(dateStr: string): DailyUsdUsage;
  addDailyUsdUsage(dateStr: string, deltaCostUsdMicros: number): DailyUsdUsage;
  getRemoteTask(jobId: string): RemoteTask | null;
}

export interface SqliteBrainStoreOptions {
  readonly timezone?: string;
  readonly dbPath: string;
  readonly clock?: Clock;
  /** Remote-task lease TTL; defaults to the TTL passed to acquireLease(). */
  readonly remoteTaskLeaseTtlMs?: number;
}

export class SqliteBrainStore implements BrainStore {
  private readonly dbPath: string;
  private readonly clock: Clock;
  private db: NodeSqlite.DatabaseSync | null = null;
  private readonly stmtCache = new Map<string, NodeSqlite.StatementSync>();
  private transactionDepth = 0;
  private mentalSlotsRevision = 0;
  private readonly timezone: string;
  private activeLeaseId: string | null = null;
  private lastLeaseTtlMs = 30_000;
  private readonly remoteTaskLeaseTtlMs: number | null;

  constructor(options: SqliteBrainStoreOptions) {
    this.timezone = options.timezone ?? 'UTC';
    this.dbPath = options.dbPath;
    this.clock = options.clock ?? systemClock;
    this.remoteTaskLeaseTtlMs = options.remoteTaskLeaseTtlMs ?? null;
  }

  private getDb(): NodeSqlite.DatabaseSync {
    if (!this.db) {
      throw new Error('SqliteBrainStore has not been initialized');
    }
    return this.db;
  }

  private prepareCached(sql: string): NodeSqlite.StatementSync {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.getDb().prepare(sql);
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  public getMentalSlotsRevision(): number {
    return this.mentalSlotsRevision;
  }

  public init(): void {
    if (this.db) return;

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(this.dbPath)), { recursive: true });
    }

    const db = openDatabaseSync(this.dbPath);
    this.db = db;

    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA synchronous = NORMAL;');

    this.migrate(db);
  }

  private migrate(db: NodeSqlite.DatabaseSync): void {
    const versionRow = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion < 1) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS worker_lease (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          lease_id TEXT NOT NULL,
          owner_pid TEXT NOT NULL,
          acquired_at TEXT NOT NULL,
          heartbeat_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS inbox_events (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          idempotency_key TEXT NOT NULL UNIQUE,
          timestamp TEXT NOT NULL,
          trust_level TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL,
          lease_id TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          available_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          processed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_inbox_status_available
          ON inbox_events(status, available_at);

        CREATE TABLE IF NOT EXISTS timers (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          label TEXT NOT NULL,
          status TEXT NOT NULL,
          fire_at TEXT,
          cron TEXT,
          timezone TEXT NOT NULL DEFAULT 'UTC',
          next_fire_at TEXT,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_timers_status_next_fire
          ON timers(status, next_fire_at);

        CREATE TABLE IF NOT EXISTS deferred_approvals (
          id TEXT PRIMARY KEY,
          action_type TEXT NOT NULL,
          target TEXT NOT NULL,
          summary TEXT NOT NULL,
          risk_level TEXT NOT NULL,
          status TEXT NOT NULL,
          action_invocation_json TEXT NOT NULL,
          task_progress_id TEXT,
          source_event_id TEXT,
          requested_at TEXT NOT NULL,
          expires_at TEXT,
          resolved_at TEXT,
          execution_summary TEXT,
          execution_error TEXT,
          payload_json TEXT
        );

        CREATE TABLE IF NOT EXISTS outbox_messages (
          id TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          priority TEXT NOT NULL,
          content TEXT NOT NULL,
          suggested_moment TEXT,
          metadata_json TEXT,
          status TEXT NOT NULL,
          dedup_key TEXT,
          created_at TEXT NOT NULL,
          dispatched_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_outbox_dedup_created
          ON outbox_messages(dedup_key, created_at);

        CREATE TABLE IF NOT EXISTS system_state (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        PRAGMA user_version = 1;
        COMMIT;
      `);
    }

    if (currentVersion < 2) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS conversation_turns (
          id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          channel TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_conversation_turns_created
          ON conversation_turns(created_at);

        PRAGMA user_version = 2;
        COMMIT;
      `);
    }

    if (currentVersion < 3) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS remote_tasks (
          job_id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL UNIQUE,
          host_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          domain TEXT NOT NULL,
          status TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          artifact_refs_json TEXT NOT NULL DEFAULT '[]',
          approval_id TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          expires_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_remote_tasks_status_updated
          ON remote_tasks(status, updated_at);

        CREATE INDEX IF NOT EXISTS idx_remote_tasks_status_expires
          ON remote_tasks(status, expires_at);

        PRAGMA user_version = 3;
        COMMIT;
      `);
    }

    if (currentVersion < 4) {
      db.exec(`
        BEGIN;

        ALTER TABLE inbox_events ADD COLUMN traceparent TEXT;
        ALTER TABLE remote_tasks ADD COLUMN traceparent TEXT;

        PRAGMA user_version = 4;
        COMMIT;
      `);
    }

    if (currentVersion < 5) {
      db.exec(`
        BEGIN;

        ALTER TABLE inbox_events ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;

        CREATE TABLE IF NOT EXISTS episodes (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          id TEXT NOT NULL UNIQUE,
          modality TEXT NOT NULL,
          source TEXT NOT NULL,
          role TEXT NOT NULL,
          channel TEXT NOT NULL,
          summary TEXT NOT NULL,
          content TEXT NOT NULL,
          origin TEXT NOT NULL,
          tainted INTEGER NOT NULL DEFAULT 0,
          mode_affinity TEXT NOT NULL DEFAULT 'companion',
          character_id TEXT NOT NULL DEFAULT 'neeko',
          visibility_scope TEXT NOT NULL DEFAULT 'private:neeko',
          source_event_id TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_episodes_created
          ON episodes(created_at);

        CREATE INDEX IF NOT EXISTS idx_episodes_tainted_seq
          ON episodes(tainted, origin, seq);

        CREATE INDEX IF NOT EXISTS idx_episodes_char_seq
          ON episodes(character_id, seq);

        CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
          episode_id UNINDEXED,
          search_tokens,
          tokenize = 'unicode61 remove_diacritics 0'
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS user_notes_fts USING fts5(
          slug UNINDEXED,
          title UNINDEXED,
          summary UNINDEXED,
          tags_json UNINDEXED,
          search_tokens,
          tokenize = 'unicode61 remove_diacritics 0'
        );

        PRAGMA user_version = 5;
        COMMIT;
      `);
    }

    if (currentVersion < 6) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS mental_state_slots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          slot_key TEXT NOT NULL,
          family TEXT NOT NULL,
          format TEXT NOT NULL,
          summary_text TEXT NOT NULL DEFAULT '',
          items_json TEXT NOT NULL DEFAULT '[]',
          epistemic_kind TEXT NOT NULL DEFAULT 'observation',
          confidence REAL NOT NULL DEFAULT 0.8,
          evidence_session_count INTEGER NOT NULL DEFAULT 1,
          mode_affinity TEXT NOT NULL DEFAULT 'companion',
          character_id TEXT NOT NULL DEFAULT 'neeko',
          visibility_scope TEXT NOT NULL DEFAULT 'private:neeko',
          provenance_episode_ids_json TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL,
          UNIQUE(character_id, slot_key)
        );

        CREATE INDEX IF NOT EXISTS idx_mental_slots_char_family
          ON mental_state_slots(character_id, family, slot_key);

        PRAGMA user_version = 6;
        COMMIT;
      `);
    }

    if (currentVersion < 7) {
      db.exec(`
        BEGIN;

        ALTER TABLE mental_state_slots ADD COLUMN trigger_cues_json TEXT NOT NULL DEFAULT '[]';

        CREATE INDEX IF NOT EXISTS idx_episodes_char_vis_seq
          ON episodes(character_id, visibility_scope, seq);

        PRAGMA user_version = 7;
        COMMIT;
      `);
    }

    if (currentVersion < 8) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS agent_sessions (
          session_id TEXT PRIMARY KEY,
          job_id TEXT,
          request_id TEXT NOT NULL UNIQUE,
          host_id TEXT NOT NULL,
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          worktree_path TEXT,
          approval_id TEXT,
          cost_usd_micros INTEGER NOT NULL DEFAULT 0,
          budget_usd_micros INTEGER,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          artifact_refs_json TEXT NOT NULL DEFAULT '[]',
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_agent_sessions_status_updated
          ON agent_sessions(status, updated_at);

        CREATE INDEX IF NOT EXISTS idx_agent_sessions_job_id
          ON agent_sessions(job_id);

        CREATE TABLE IF NOT EXISTS daily_usd_usage (
          date_str TEXT PRIMARY KEY,
          cost_usd_micros INTEGER NOT NULL DEFAULT 0,
          requests INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );

        PRAGMA user_version = 8;
        COMMIT;
      `);
    }

    if (currentVersion < 9) {
      db.exec(`
        BEGIN;

        ALTER TABLE remote_tasks ADD COLUMN git_receipt_json TEXT;

        PRAGMA user_version = 9;
        COMMIT;
      `);
    }

    if (currentVersion < 10) {
      db.exec(`
        BEGIN;

        ALTER TABLE remote_tasks ADD COLUMN verification_receipt_json TEXT;

        PRAGMA user_version = 10;
        COMMIT;
      `);
    }

    if (currentVersion < 11) {
      db.exec(`
        BEGIN;

        ALTER TABLE deferred_approvals ADD COLUMN takeover_url TEXT;

        PRAGMA user_version = 11;
        COMMIT;
      `);
    }

    if (currentVersion < 12) {
      db.exec(`
        BEGIN;

        CREATE TABLE IF NOT EXISTS external_async_jobs (
          job_id TEXT PRIMARY KEY,
          driver_id TEXT NOT NULL,
          phase TEXT NOT NULL,
          provider_task_id TEXT,
          region TEXT,
          payload_json TEXT NOT NULL,
          result_json TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_poll_at_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_external_async_jobs_driver_phase
          ON external_async_jobs(driver_id, phase);

        CREATE TABLE IF NOT EXISTS daily_media_usage (
          date_str TEXT NOT NULL,
          media_kind TEXT NOT NULL,
          seconds INTEGER NOT NULL DEFAULT 0,
          count INTEGER NOT NULL DEFAULT 0,
          cost_usd_micros INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (date_str, media_kind)
        );

        PRAGMA user_version = 12;
        COMMIT;
      `);
    }

    if (currentVersion < 13) {
      db.exec(`
        BEGIN;

        ALTER TABLE remote_tasks ADD COLUMN lease_owner TEXT;
        ALTER TABLE remote_tasks ADD COLUMN lease_expires_at TEXT;
        ALTER TABLE remote_tasks ADD COLUMN heartbeat_at TEXT;
        ALTER TABLE remote_tasks ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE remote_tasks ADD COLUMN fencing_epoch INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE remote_tasks ADD COLUMN checkpoint_seq INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE remote_tasks ADD COLUMN checkpoint_json TEXT;

        CREATE INDEX IF NOT EXISTS idx_remote_tasks_lease_expires
          ON remote_tasks(lease_owner, lease_expires_at);

        PRAGMA user_version = 13;
        COMMIT;
      `);
    }

    // T7 independent additive table: intentionally does NOT touch PRAGMA
    // user_version (T8 owns user_version = 13). CREATE TABLE IF NOT EXISTS keeps
    // v12 standalone DBs and T8-integrated v13 DBs safe in either merge order.
    db.exec(`
      CREATE TABLE IF NOT EXISTS remote_task_submit_intents (
        request_id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        domain TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        ttl_ms INTEGER,
        callback_url TEXT,
        traceparent TEXT,
        job_id TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_remote_task_submit_intents_status
        ON remote_task_submit_intents(status, updated_at);
    `);
  }

  public inspectPragmas(): SqlitePragmaInfo {
    const db = this.getDb();
    const journal = db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };
    const fk = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
    const busy = db.prepare('PRAGMA busy_timeout;').get() as { timeout?: number; busy_timeout?: number };
    const sync = db.prepare('PRAGMA synchronous;').get() as { synchronous: number };
    const ver = db.prepare('PRAGMA user_version;').get() as { user_version: number };

    return {
      journalMode: journal.journal_mode,
      foreignKeys: fk.foreign_keys,
      busyTimeout: busy.timeout ?? busy.busy_timeout ?? 0,
      synchronous: sync.synchronous,
      userVersion: ver.user_version,
    };
  }

  public close(): void {
    const leaseId = this.activeLeaseId;
    if (this.db && leaseId) {
      try {
        this.releaseLease(leaseId);
      } catch {
        // Best-effort release on close; crash paths rely on lease expiry.
      }
    }
    this.stmtCache.clear();
    this.activeLeaseId = null;
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private runInTransaction<T>(fn: (db: NodeSqlite.DatabaseSync) => T): T {
    const db = this.getDb();
    if (this.transactionDepth > 0) {
      const savepoint = `t07_sp_${this.transactionDepth}`;
      db.exec(`SAVEPOINT ${savepoint};`);
      this.transactionDepth += 1;
      try {
        const result = fn(db);
        db.exec(`RELEASE ${savepoint};`);
        return result;
      } catch (err) {
        try {
          db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint};`);
        } catch {
          // Ignore savepoint rollback failure if already rolled back
        }
        throw err;
      } finally {
        this.transactionDepth -= 1;
      }
    }
    db.exec('BEGIN IMMEDIATE;');
    this.transactionDepth = 1;
    try {
      const result = fn(db);
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure if already rolled back
      }
      throw err;
    } finally {
      this.transactionDepth = 0;
    }
  }

  // ---------------------------------------------------------------------------
  // Worker Lease (Single-Active + Fencing)
  // ---------------------------------------------------------------------------

  public acquireLease(ownerPid: string, ttlMs: number): string | null {
    const nowIso = this.clock.nowIso();
    const nowMs = this.clock.nowMs();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const leaseId = `lease_${crypto.randomUUID()}`;

    return this.runInTransaction((db) => {
      const existing = db
        .prepare('SELECT lease_id, expires_at FROM worker_lease WHERE id = 1')
        .get() as { lease_id: string; expires_at: string } | undefined;

      if (!existing) {
        db.prepare(
          `INSERT INTO worker_lease (id, lease_id, owner_pid, acquired_at, heartbeat_at, expires_at)
           VALUES (1, ?, ?, ?, ?, ?)`,
        ).run(leaseId, ownerPid, nowIso, nowIso, expiresAt);
        this.activeLeaseId = leaseId;
        this.lastLeaseTtlMs = ttlMs;
        return leaseId;
      }

      if (Date.parse(existing.expires_at) > nowMs) {
        if (existing.lease_id !== this.activeLeaseId) {
          this.activeLeaseId = null;
        }
        return null;
      }

      db.prepare(
        `UPDATE worker_lease
         SET lease_id = ?, owner_pid = ?, acquired_at = ?, heartbeat_at = ?, expires_at = ?
         WHERE id = 1`,
      ).run(leaseId, ownerPid, nowIso, nowIso, expiresAt);
      this.activeLeaseId = leaseId;
      this.lastLeaseTtlMs = ttlMs;
      return leaseId;
    });
  }

  public renewLease(leaseId: string, ttlMs: number): boolean {
    const db = this.getDb();
    const nowIso = this.clock.nowIso();
    const expiresAt = new Date(this.clock.nowMs() + ttlMs).toISOString();
    const res = db
      .prepare(
        `UPDATE worker_lease
         SET heartbeat_at = ?, expires_at = ?
         WHERE id = 1 AND lease_id = ? AND expires_at > ?`,
      )
      .run(nowIso, expiresAt, leaseId, nowIso);
    if (Number(res.changes) !== 1) {
      if (this.activeLeaseId === leaseId) this.activeLeaseId = null;
      return false;
    }
    this.activeLeaseId = leaseId;
    this.lastLeaseTtlMs = ttlMs;
    return true;
  }

  public releaseLease(leaseId: string): void {
    // F3: global lease release and remote-task lease detach must be atomic.
    // If detach fails, roll back so the worker lease is not half-released.
    this.runInTransaction((db) => {
      db.prepare('DELETE FROM worker_lease WHERE id = 1 AND lease_id = ?').run(leaseId);
      // A released Brain lease can no longer own remote-task leases. Detach them
      // so the next leaseholder can claim them via the normal CAS path.
      db.prepare(
        `UPDATE remote_tasks
         SET lease_owner = NULL, lease_expires_at = NULL
         WHERE lease_owner = ?
           AND status IN ('queued', 'running', 'waiting_approval')`,
      ).run(leaseId);
    });
    if (this.activeLeaseId === leaseId) this.activeLeaseId = null;
  }

  private assertLeaseActive(db: NodeSqlite.DatabaseSync, leaseId: string): void {
    const row = db
      .prepare('SELECT lease_id, expires_at FROM worker_lease WHERE id = 1')
      .get() as { lease_id: string; expires_at: string } | undefined;
    if (!row || row.lease_id !== leaseId || !(Date.parse(row.expires_at) > this.clock.nowMs())) {
      throw new LeaseLostError();
    }
  }

  /**
   * Runtime business-write fence: requires this store instance to hold the
   * current unexpired global worker lease. Any read of another owner/expired
   * row fails closed and clears local ownership.
   */
  private assertActiveLease(db: NodeSqlite.DatabaseSync): string {
    const leaseId = this.activeLeaseId;
    if (!leaseId) {
      throw new LeaseLostError();
    }
    const row = db
      .prepare('SELECT lease_id, expires_at FROM worker_lease WHERE id = 1')
      .get() as { lease_id: string; expires_at: string } | undefined;
    if (
      !row ||
      row.lease_id !== leaseId ||
      !(Date.parse(row.expires_at) > this.clock.nowMs())
    ) {
      this.activeLeaseId = null;
      throw new LeaseLostError();
    }
    return leaseId;
  }

  public assertWritableLease(): void {
    this.assertActiveLease(this.getDb());
  }

  public getHeldLeaseId(): string | null {
    return this.activeLeaseId;
  }

  // ---------------------------------------------------------------------------
  // Event Inbox
  // ---------------------------------------------------------------------------

  public enqueueEvent(event: InboxEvent, availableAtIso?: string): { inserted: boolean } {
    const validated = InboxEventSchema.parse(event);
    const db = this.getDb();
    const nowIso = this.clock.nowIso();
    const availableAt = availableAtIso ?? nowIso;

    const res = db
      .prepare(
        `INSERT INTO inbox_events (
          id, source, idempotency_key, timestamp, trust_level, payload_json,
          status, lease_id, attempts, last_error, available_at, created_at, processed_at,
          traceparent
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, 0, NULL, ?, ?, NULL, ?)
        ON CONFLICT(idempotency_key) DO NOTHING`,
      )
      .run(
        validated.id,
        validated.source,
        validated.idempotencyKey,
        validated.timestamp,
        validated.trustLevel,
        JSON.stringify(validated.payload),
        availableAt,
        nowIso,
        validated.traceparent ?? null,
      );

    return { inserted: Number(res.changes) === 1 };
  }

  public reclaimExpiredProcessingEvents(): number {
    const db = this.getDb();
    const activeLease = db
      .prepare('SELECT lease_id, expires_at FROM worker_lease WHERE id = 1')
      .get() as { lease_id: string; expires_at: string } | undefined;

    const nowMs = this.clock.nowMs();
    const validLeaseId =
      activeLease && Date.parse(activeLease.expires_at) > nowMs ? activeLease.lease_id : null;

    const res = validLeaseId
      ? db
          .prepare(
            `UPDATE inbox_events
             SET status = 'pending', lease_id = NULL
             WHERE status = 'processing' AND (lease_id IS NULL OR lease_id != ?)`,
          )
          .run(validLeaseId)
      : db
          .prepare(
            `UPDATE inbox_events
             SET status = 'pending', lease_id = NULL
             WHERE status = 'processing'`,
          )
          .run();

    return Number(res.changes);
  }

  public claimPendingEvents(leaseId: string, limit: number): StoredInboxEvent[] {
    const nowIso = this.clock.nowIso();

    return this.runInTransaction((db) => {
      this.assertLeaseActive(db, leaseId);

      const rows = db
        .prepare(
          `SELECT id, source, idempotency_key, timestamp, trust_level, payload_json,
                  status, lease_id, attempts, last_error, available_at, traceparent, tainted
           FROM inbox_events
           WHERE status = 'pending' AND available_at <= ?
           ORDER BY
             CASE
               WHEN source IN ('user_im', 'approval_decision', 'call_response') AND attempts = 0 THEN 0
               WHEN source IN ('user_im', 'approval_decision', 'call_response') THEN 1
               WHEN payload_json LIKE '%"kind":"nightly_dreaming"%' THEN 4
               WHEN source = 'timer' THEN 3
               ELSE 2
             END ASC,
             attempts ASC,
             created_at ASC,
             rowid ASC
           LIMIT ?`,
        )
        .all(nowIso, limit) as Array<{
        id: string;
        source: string;
        idempotency_key: string;
        timestamp: string;
        trust_level: string;
        payload_json: string;
        status: StoredInboxStatus;
        lease_id: string | null;
        attempts: number;
        last_error: string | null;
        available_at: string;
        traceparent: string | null;
        tainted: number;
      }>;

      const claimStmt = db.prepare(
        `UPDATE inbox_events
         SET status = 'processing', lease_id = ?
         WHERE id = ? AND status = 'pending'`,
      );

      const claimed: StoredInboxEvent[] = [];
      for (const row of rows) {
        const res = claimStmt.run(leaseId, row.id);
        if (Number(res.changes) === 1) {
          claimed.push({
            id: row.id,
            source: row.source as InboxEvent['source'],
            idempotencyKey: row.idempotency_key,
            timestamp: row.timestamp,
            trustLevel: row.trust_level as InboxEvent['trustLevel'],
            payload: JSON.parse(row.payload_json) as Record<string, unknown>,
            status: 'processing',
            leaseId,
            attempts: row.attempts,
            lastError: row.last_error,
            availableAt: row.available_at,
            traceparent: row.traceparent ?? undefined,
            tainted: row.tainted === 1,
          });
        }
      }

      return claimed;
    });
  }

  public completeEvent(eventId: string, leaseId: string): void {
    const nowIso = this.clock.nowIso();
    this.runInTransaction((db) => {
      this.assertLeaseActive(db, leaseId);
      const res = db
        .prepare(
          `UPDATE inbox_events
           SET status = 'completed', processed_at = ?
           WHERE id = ? AND status = 'processing' AND lease_id = ?`,
        )
        .run(nowIso, eventId, leaseId);

      if (Number(res.changes) !== 1) {
        throw new LeaseLostError(`Fencing check failed when completing event ${eventId}`);
      }
    });
  }

  /**
   * Release an event that this worker claimed but can no longer commit because its
   * lease expired mid-flight. Uses no fencing check on purpose: the event is still
   * `processing` under the given lease, so returning it to `pending` is safe and
   * prevents it from being stuck forever (which would silently drop its outbox).
   */
  public cancelPendingEvent(eventId: string): boolean {
    const db = this.getDb();
    const nowIso = this.clock.nowIso();
    const res = db
      .prepare(
        `UPDATE inbox_events
         SET status = 'completed', processed_at = ?, last_error = 'cancelled_by_caller'
         WHERE id = ? AND status = 'pending'`,
      )
      .run(nowIso, eventId);
    return Number(res.changes) === 1;
  }

  public requeueEventAfterLeaseLoss(
    eventId: string,
    leaseId: string,
    errorMessage: string,
  ): boolean {
    const db = this.getDb();
    const nowIso = this.clock.nowIso();
    const res = db
      .prepare(
        `UPDATE inbox_events
         SET status = 'pending', lease_id = NULL, last_error = ?, available_at = ?
         WHERE id = ? AND status = 'processing' AND lease_id = ?`,
      )
      .run(errorMessage.slice(0, 500), nowIso, eventId, leaseId);
    return Number(res.changes) === 1;
  }

  public retryOrDeadLetterEvent(
    eventId: string,
    leaseId: string,
    errorMessage: string,
    maxAttempts: number,
    backoffMs: number,
  ): { deadLettered: boolean; attempts: number } {
    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();

    return this.runInTransaction((db) => {
      this.assertLeaseActive(db, leaseId);
      const row = db
        .prepare('SELECT attempts FROM inbox_events WHERE id = ? AND status = ? AND lease_id = ?')
        .get(eventId, 'processing', leaseId) as { attempts: number } | undefined;

      if (!row) {
        throw new LeaseLostError(`Fencing check failed when retrying event ${eventId}`);
      }

      const nextAttempts = row.attempts + 1;
      const deadLettered = nextAttempts >= maxAttempts;
      const nextStatus: StoredInboxStatus = deadLettered ? 'dead_letter' : 'pending';
      const nextAvailable = deadLettered ? nowIso : new Date(nowMs + backoffMs).toISOString();

      const res = db
        .prepare(
          `UPDATE inbox_events
           SET status = ?, lease_id = NULL, attempts = ?, last_error = ?,
               available_at = ?, processed_at = ?
           WHERE id = ? AND status = 'processing' AND lease_id = ?`,
        )
        .run(
          nextStatus,
          nextAttempts,
          errorMessage.slice(0, 500),
          nextAvailable,
          deadLettered ? nowIso : null,
          eventId,
          leaseId,
        );

      if (Number(res.changes) !== 1) {
        throw new LeaseLostError(`Fencing check failed updating event ${eventId}`);
      }

      return { deadLettered, attempts: nextAttempts };
    });
  }

  public getEventStatus(eventId: string): StoredInboxStatus | null {
    const db = this.getDb();
    const row = db
      .prepare('SELECT status FROM inbox_events WHERE id = ?')
      .get(eventId) as { status: StoredInboxStatus } | undefined;
    return row?.status ?? null;
  }

  public listCompletedNonDreamingEvents(limit = 200): StoredInboxEvent[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT id, source, idempotency_key, timestamp, trust_level, payload_json,
                status, lease_id, attempts, last_error, available_at, traceparent, tainted
         FROM inbox_events
         WHERE status = 'completed' AND tainted = 0
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      source: string;
      idempotency_key: string;
      timestamp: string;
      trust_level: string;
      payload_json: string;
      status: StoredInboxStatus;
      lease_id: string | null;
      attempts: number;
      last_error: string | null;
      available_at: string;
      traceparent: string | null;
      tainted: number;
    }>;

    const filtered: StoredInboxEvent[] = [];
    for (const row of rows.reverse()) {
      const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
      if (payload.kind === 'nightly_dreaming' || payload.scenario === 'nightly_dreaming') {
        continue;
      }
      filtered.push({
        id: row.id,
        source: row.source as InboxEvent['source'],
        idempotencyKey: row.idempotency_key,
        timestamp: row.timestamp,
        trustLevel: row.trust_level as InboxEvent['trustLevel'],
        payload,
        status: row.status,
        leaseId: row.lease_id,
        attempts: row.attempts,
        lastError: row.last_error,
        availableAt: row.available_at,
        traceparent: row.traceparent ?? undefined,
        tainted: row.tainted === 1,
      });
    }
    return filtered;
  }

  // ---------------------------------------------------------------------------
  // Timers
  // ---------------------------------------------------------------------------

  public upsertTimer(timer: Timer): void {
    const validated = TimerSchema.parse(timer);
    const db = this.getDb();
    this.assertActiveLease(db);
    const nowIso = this.clock.nowIso();

    const nextFireAt =
      validated.kind === 'follow_up'
        ? validated.fireAt
        : validated.nextFireAt ??
          computeNextCronFireAt(validated.cron, validated.timezone, this.clock.now())?.toISOString() ??
          null;

    db.prepare(
      `INSERT INTO timers (
        id, kind, label, status, fire_at, cron, timezone, next_fire_at, payload_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        label = excluded.label,
        status = excluded.status,
        fire_at = excluded.fire_at,
        cron = excluded.cron,
        timezone = excluded.timezone,
        next_fire_at = excluded.next_fire_at,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at`,
    ).run(
      validated.id,
      validated.kind,
      validated.label,
      validated.status,
      validated.kind === 'follow_up' ? validated.fireAt : null,
      validated.kind === 'schedule' ? validated.cron : null,
      validated.kind === 'schedule' ? validated.timezone : 'UTC',
      nextFireAt,
      JSON.stringify(validated.payload ?? {}),
      validated.createdAt,
      nowIso,
    );
  }

  private mapTimerRow(row: {
    id: string;
    kind: string;
    label: string;
    status: string;
    fire_at: string | null;
    cron: string | null;
    timezone: string;
    next_fire_at: string | null;
    payload_json: string;
    created_at: string;
  }): Timer {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (row.kind === 'follow_up') {
      return TimerSchema.parse({
        id: row.id,
        kind: 'follow_up',
        label: row.label,
        status: row.status,
        createdAt: row.created_at,
        fireAt: row.fire_at ?? row.created_at,
        payload,
      });
    }
    return TimerSchema.parse({
      id: row.id,
      kind: 'schedule',
      label: row.label,
      status: row.status,
      createdAt: row.created_at,
      cron: row.cron ?? '0 4 * * *',
      timezone: row.timezone,
      nextFireAt: row.next_fire_at ?? undefined,
      payload,
    });
  }

  public getTimer(timerId: string): Timer | null {
    const db = this.getDb();
    const row = db
      .prepare(
        `SELECT id, kind, label, status, fire_at, cron, timezone, next_fire_at, payload_json, created_at
         FROM timers WHERE id = ?`,
      )
      .get(timerId) as Parameters<SqliteBrainStore['mapTimerRow']>[0] | undefined;
    return row ? this.mapTimerRow(row) : null;
  }

  public listTimers(): Timer[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT id, kind, label, status, fire_at, cron, timezone, next_fire_at, payload_json, created_at
         FROM timers ORDER BY created_at ASC, rowid ASC`,
      )
      .all() as Array<Parameters<SqliteBrainStore['mapTimerRow']>[0]>;
    return rows.map((row) => this.mapTimerRow(row));
  }

  public fireDueTimers(): FiredTimerResult[] {
    const nowDate = this.clock.now();
    const nowIso = nowDate.toISOString();

    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const dueRows = db
        .prepare(
          `SELECT id, kind, label, status, fire_at, cron, timezone, next_fire_at, payload_json, created_at
           FROM timers
           WHERE status = 'pending' AND next_fire_at IS NOT NULL AND next_fire_at <= ?
           ORDER BY next_fire_at ASC, rowid ASC`,
        )
        .all(nowIso) as Array<Parameters<SqliteBrainStore['mapTimerRow']>[0]>;

      const fired: FiredTimerResult[] = [];
      const insertInbox = db.prepare(
        `INSERT INTO inbox_events (
          id, source, idempotency_key, timestamp, trust_level, payload_json,
          status, lease_id, attempts, last_error, available_at, created_at, processed_at,
          traceparent
        ) VALUES (?, 'timer', ?, ?, 'trusted', ?, 'pending', NULL, 0, NULL, ?, ?, NULL, ?)
        ON CONFLICT(idempotency_key) DO NOTHING`,
      );

      for (const row of dueRows) {
        const timer = this.mapTimerRow(row);
        const fireStamp = row.next_fire_at ?? nowIso;
        const eventId = `evt_tmr_${crypto.randomUUID()}`;
        const idempotencyKey = `timer:${timer.id}:${fireStamp}`;
        const eventPayload: Record<string, unknown> = {
          ...timer.payload,
          timerId: timer.id,
          timerKind: timer.kind,
          label: timer.label,
          scheduledFor: fireStamp,
        };

        const inboxEvent: InboxEvent = {
          id: eventId,
          source: 'timer',
          idempotencyKey,
          timestamp: nowIso,
          trustLevel: 'trusted',
          payload: eventPayload,
        };

        insertInbox.run(
          inboxEvent.id,
          inboxEvent.idempotencyKey,
          inboxEvent.timestamp,
          JSON.stringify(inboxEvent.payload),
          nowIso,
          nowIso,
          inboxEvent.traceparent ?? null,
        );

        if (timer.kind === 'follow_up') {
          db.prepare(`UPDATE timers SET status = 'fired', updated_at = ? WHERE id = ?`).run(
            nowIso,
            timer.id,
          );
          fired.push({
            timer: { ...timer, status: 'fired' },
            inboxEvent,
          });
        } else {
          const nextDate = computeNextCronFireAt(timer.cron, timer.timezone, nowDate);
          const nextFireAt = nextDate ? nextDate.toISOString() : null;
          const nextStatus = nextFireAt ? 'pending' : 'cancelled';
          db.prepare(
            `UPDATE timers SET status = ?, next_fire_at = ?, updated_at = ? WHERE id = ?`,
          ).run(nextStatus, nextFireAt, nowIso, timer.id);
          fired.push({
            timer: {
              ...timer,
              status: nextStatus,
              nextFireAt: nextFireAt ?? undefined,
            },
            inboxEvent,
          });
        }
      }

      return fired;
    });
  }

  // ---------------------------------------------------------------------------
  // Deferred Approvals (CAS + Frozen Invocation)
  // ---------------------------------------------------------------------------

  public createApproval(record: StoredApprovalRecord): void {
    DeferredApprovalSchema.parse(record);
    const db = this.getDb();
    this.assertActiveLease(db);
    db.prepare(
      `INSERT INTO deferred_approvals (
        id, action_type, target, summary, risk_level, status,
        action_invocation_json, task_progress_id, source_event_id,
        requested_at, expires_at, resolved_at, execution_summary, execution_error,
        payload_json, takeover_url
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.id,
      record.actionType,
      record.target,
      record.summary,
      record.riskLevel,
      record.status,
      JSON.stringify(record.actionInvocation),
      record.taskProgressId,
      record.sourceEventId,
      record.requestedAt,
      record.expiresAt ?? null,
      record.resolvedAt ?? null,
      record.executionSummary ?? null,
      record.executionError ?? null,
      record.payload ? JSON.stringify(record.payload) : null,
      record.takeoverUrl ?? null,
    );
  }

  private mapApprovalRow(row: {
    id: string;
    action_type: string;
    target: string;
    summary: string;
    risk_level: string;
    status: string;
    action_invocation_json: string;
    task_progress_id: string | null;
    source_event_id: string | null;
    requested_at: string;
    expires_at: string | null;
    resolved_at: string | null;
    execution_summary: string | null;
    execution_error: string | null;
    payload_json: string | null;
    takeover_url?: string | null;
  }): StoredApprovalRecord {
    const base = DeferredApprovalSchema.parse({
      id: row.id,
      actionType: row.action_type,
      target: row.target,
      summary: row.summary,
      riskLevel: row.risk_level,
      status: ApprovalStatusSchema.parse(row.status),
      requestedAt: row.requested_at,
      expiresAt: row.expires_at ?? undefined,
      resolvedAt: row.resolved_at ?? undefined,
      executionSummary: row.execution_summary ?? undefined,
      executionError: row.execution_error ?? undefined,
      takeoverUrl: row.takeover_url ?? undefined,
      payload: row.payload_json ? (JSON.parse(row.payload_json) as Record<string, unknown>) : undefined,
    });
    return {
      ...base,
      actionInvocation: JSON.parse(row.action_invocation_json) as StoredApprovalRecord['actionInvocation'],
      taskProgressId: row.task_progress_id,
      sourceEventId: row.source_event_id,
    };
  }

  public getApproval(approvalId: string): StoredApprovalRecord | null {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM deferred_approvals WHERE id = ?')
      .get(approvalId) as Parameters<SqliteBrainStore['mapApprovalRow']>[0] | undefined;
    return row ? this.mapApprovalRow(row) : null;
  }

  public listPendingApprovals(): StoredApprovalRecord[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT * FROM deferred_approvals
         WHERE status IN ('pending', 'executing')
           AND action_type <> ?
         ORDER BY requested_at ASC, rowid ASC`,
      )
      .all(SELF_EVO_START_APPROVAL_ACTION_TYPE) as Array<
      Parameters<SqliteBrainStore['mapApprovalRow']>[0]
    >;
    return rows.map((row) => this.mapApprovalRow(row));
  }

  /**
   * AUD-26c: durable lookup used by reconcileActiveTasks() to retry owner
   * rejection forwarding for remote tasks still parked in waiting_approval.
   */
  public listApprovalsByTaskProgressId(taskProgressId: string): StoredApprovalRecord[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT * FROM deferred_approvals
         WHERE task_progress_id = ?
         ORDER BY requested_at DESC, rowid DESC`,
      )
      .all(taskProgressId) as Array<Parameters<SqliteBrainStore['mapApprovalRow']>[0]>;
    return rows.map((row) => this.mapApprovalRow(row));
  }

  public listExecutingApprovals(): StoredApprovalRecord[] {
    const db = this.getDb();
    const rows = db
      .prepare(`SELECT * FROM deferred_approvals WHERE status = 'executing'`)
      .all() as Array<Parameters<SqliteBrainStore['mapApprovalRow']>[0]>;
    return rows.map((row) => this.mapApprovalRow(row));
  }

  public claimApprovalForExecution(approvalId: string, nowIso: string): boolean {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE deferred_approvals
         SET status = 'executing', resolved_at = ?
         WHERE id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .run(nowIso, approvalId, nowIso);
    return Number(res.changes) === 1;
  }

  public rejectApprovalIfPending(approvalId: string, nowIso: string): boolean {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE deferred_approvals
         SET status = 'rejected', resolved_at = ?
         WHERE id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .run(nowIso, approvalId, nowIso);
    return Number(res.changes) === 1;
  }

  public finalizeApproval(
    approvalId: string,
    status: Exclude<ApprovalStatus, 'pending' | 'executing'>,
    resolvedAt: string,
    executionSummary?: string,
    executionError?: string,
  ): StoredApprovalRecord | null {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE deferred_approvals
         SET status = ?, resolved_at = ?, execution_summary = ?, execution_error = ?
         WHERE id = ? AND status IN ('pending', 'executing')`,
      )
      .run(status, resolvedAt, executionSummary ?? null, executionError ?? null, approvalId);
    if (Number(res.changes) !== 1) {
      return null;
    }
    return this.getApproval(approvalId);
  }

  public expireOverdueApprovals(nowIso: string): StoredApprovalRecord[] {
    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const overdue = db
        .prepare(
          `SELECT * FROM deferred_approvals
           WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?`,
        )
        .all(nowIso) as Array<Parameters<SqliteBrainStore['mapApprovalRow']>[0]>;

      const updateStmt = db.prepare(
        `UPDATE deferred_approvals
         SET status = 'expired', resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      );

      const expired: StoredApprovalRecord[] = [];
      for (const row of overdue) {
        const res = updateStmt.run(nowIso, row.id);
        if (Number(res.changes) === 1) {
          const updated = this.mapApprovalRow({
            ...row,
            status: 'expired',
            resolved_at: nowIso,
          });
          expired.push(updated);
        }
      }
      return expired;
    });
  }

  // ---------------------------------------------------------------------------
  // Remote Tasks (Phase 1 #26 — mcp-host async execution state model)
  // ---------------------------------------------------------------------------

  private defaultRemoteTaskLeaseTtlMs(): number {
    return this.remoteTaskLeaseTtlMs ?? this.lastLeaseTtlMs;
  }

  private mapRemoteTaskLeaseRow(row: {
    job_id: string;
    lease_owner: string | null;
    lease_expires_at: string | null;
    heartbeat_at: string | null;
    attempt: number;
    fencing_epoch: number;
    checkpoint_seq: number;
    checkpoint_json: string | null;
  }): RemoteTaskLeaseRecord {
    return {
      jobId: row.job_id,
      leaseOwner: row.lease_owner,
      leaseExpiresAt: row.lease_expires_at,
      heartbeatAt: row.heartbeat_at,
      attempt: row.attempt,
      fencingEpoch: row.fencing_epoch,
      checkpointSeq: row.checkpoint_seq,
      checkpointJson: row.checkpoint_json,
    };
  }

  private getRemoteTaskLeaseWithDb(
    db: NodeSqlite.DatabaseSync,
    jobId: string,
  ): RemoteTaskLeaseRecord | null {
    const row = db
      .prepare(
        `SELECT job_id, lease_owner, lease_expires_at, heartbeat_at, attempt,
                fencing_epoch, checkpoint_seq, checkpoint_json
         FROM remote_tasks WHERE job_id = ?`,
      )
      .get(jobId) as
      | {
          job_id: string;
          lease_owner: string | null;
          lease_expires_at: string | null;
          heartbeat_at: string | null;
          attempt: number;
          fencing_epoch: number;
          checkpoint_seq: number;
          checkpoint_json: string | null;
        }
      | undefined;
    return row ? this.mapRemoteTaskLeaseRow(row) : null;
  }

  public getRemoteTaskLease(jobId: string): RemoteTaskLeaseRecord | null {
    return this.getRemoteTaskLeaseWithDb(this.getDb(), jobId);
  }

  private assertRemoteTaskLeaseRowOwned(
    row: {
      job_id: string;
      lease_owner: string | null;
      lease_expires_at: string | null;
    },
    activeLeaseId: string,
  ): void {
    if (
      row.lease_owner !== activeLeaseId ||
      !row.lease_expires_at ||
      !(Date.parse(row.lease_expires_at) > this.clock.nowMs())
    ) {
      throw new LeaseLostError(
        `Remote task ${row.job_id} lease is not owned by the active Brain worker`,
      );
    }
  }

  private assertRemoteTaskLeaseIfExists(
    db: NodeSqlite.DatabaseSync,
    jobId: string,
    activeLeaseId: string,
  ): void {
    const row = db
      .prepare('SELECT job_id, status, lease_owner, lease_expires_at FROM remote_tasks WHERE job_id = ?')
      .get(jobId) as
      | {
          job_id: string;
          status: string;
          lease_owner: string | null;
          lease_expires_at: string | null;
        }
      | undefined;
    if (row && !isTerminalRemoteTaskStatus(row.status as RemoteTask['status'])) {
      this.assertRemoteTaskLeaseRowOwned(row, activeLeaseId);
    }
  }

  public claimRemoteTaskLease(
    jobId: string,
    ttlMs = this.defaultRemoteTaskLeaseTtlMs(),
  ): RemoteTaskLeaseRecord | null {
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const row = db
        .prepare(
          `SELECT job_id, status, lease_owner, lease_expires_at
           FROM remote_tasks WHERE job_id = ?`,
        )
        .get(jobId) as
        | {
            job_id: string;
            status: string;
            lease_owner: string | null;
            lease_expires_at: string | null;
          }
        | undefined;
      if (!row || isTerminalRemoteTaskStatus(row.status as RemoteTask['status'])) {
        return null;
      }
      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const currentExpiresMs = row.lease_expires_at ? Date.parse(row.lease_expires_at) : NaN;
      if (
        row.lease_owner === activeLeaseId &&
        Number.isFinite(currentExpiresMs) &&
        currentExpiresMs > nowMs
      ) {
        return this.getRemoteTaskLeaseWithDb(db, jobId);
      }
      if (
        row.lease_owner !== null &&
        Number.isFinite(currentExpiresMs) &&
        currentExpiresMs > nowMs
      ) {
        return null;
      }
      const expiresAt = new Date(nowMs + ttlMs).toISOString();
      const res = db
        .prepare(
          `UPDATE remote_tasks
           SET lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
               fencing_epoch = fencing_epoch + 1
           WHERE job_id = ?
             AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        )
        .run(activeLeaseId, expiresAt, nowIso, jobId, nowIso);
      if (Number(res.changes) !== 1) return null;
      return this.getRemoteTaskLeaseWithDb(db, jobId);
    });
  }

  public claimActiveRemoteTaskLeases(ttlMs = this.defaultRemoteTaskLeaseTtlMs()): number {
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const expiresAt = new Date(nowMs + ttlMs).toISOString();
      const candidates = db
        .prepare(
          `SELECT job_id FROM remote_tasks
           WHERE status IN ('queued', 'running', 'waiting_approval')
             AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
           ORDER BY updated_at ASC, rowid ASC`,
        )
        .all(nowIso) as Array<{ job_id: string }>;
      const claim = db.prepare(
        `UPDATE remote_tasks
         SET lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
             fencing_epoch = fencing_epoch + 1
         WHERE job_id = ?
           AND status IN ('queued', 'running', 'waiting_approval')
           AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
      );
      let claimed = 0;
      for (const candidate of candidates) {
        const res = claim.run(activeLeaseId, expiresAt, nowIso, candidate.job_id, nowIso);
        claimed += Number(res.changes);
      }
      return claimed;
    });
  }

  public renewRemoteTaskLeases(ttlMs = this.defaultRemoteTaskLeaseTtlMs()): number {
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const expiresAt = new Date(nowMs + ttlMs).toISOString();
      const res = db
        .prepare(
          `UPDATE remote_tasks
           SET lease_expires_at = ?, heartbeat_at = ?
           WHERE lease_owner = ?
             AND lease_expires_at IS NOT NULL
             AND lease_expires_at > ?
             AND status IN ('queued', 'running', 'waiting_approval')`,
        )
        .run(expiresAt, nowIso, activeLeaseId, nowIso);
      return Number(res.changes);
    });
  }

  /**
   * 按 requestId 幂等创建远程任务；若相同 requestId 已存在，直接返回既有记录。
   */
  public createRemoteTaskIdempotent(
    task: RemoteTask,
  ): { task: RemoteTask; created: boolean } {
    const validated = RemoteTaskSchema.parse(task);
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const existing = this.getRemoteTaskByRequestIdWithDb(db, validated.requestId);
      if (existing) {
        return { task: existing, created: false };
      }

      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const leaseExpiresAt = new Date(
        nowMs + this.defaultRemoteTaskLeaseTtlMs(),
      ).toISOString();
      db.prepare(
        `INSERT INTO remote_tasks (
          job_id, request_id, host_id, tool_name, domain, status, summary,
          artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
          traceparent, git_receipt_json, verification_receipt_json,
          lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
          checkpoint_seq, checkpoint_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        validated.jobId,
        validated.requestId,
        validated.hostId,
        validated.toolName,
        validated.domain,
        validated.status,
        validated.summary,
        JSON.stringify(validated.artifactRefs),
        validated.approvalId ?? null,
        validated.errorMessage ?? null,
        validated.createdAt,
        validated.updatedAt,
        validated.expiresAt ?? null,
        validated.traceparent ?? null,
        validated.gitReceipt ? JSON.stringify(validated.gitReceipt) : null,
        validated.verificationReceipt ? JSON.stringify(validated.verificationReceipt) : null,
        activeLeaseId,
        leaseExpiresAt,
        nowIso,
        validated.attempt ?? 1,
        1,
        validated.checkpointSeq ?? 0,
        null,
      );

      const persisted = this.getRemoteTaskWithDb(db, validated.jobId);
      return { task: persisted ?? validated, created: true };
    });
  }

  private getRemoteTaskWithDb(
    db: NodeSqlite.DatabaseSync,
    jobId: string,
  ): RemoteTask | null {
    const row = db
      .prepare(
        `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                traceparent, git_receipt_json, verification_receipt_json,
                lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                checkpoint_seq, checkpoint_json
         FROM remote_tasks WHERE job_id = ?`,
      )
      .get(jobId) as Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0] | undefined;
    return row ? this.mapRemoteTaskRow(row) : null;
  }

  public getRemoteTask(jobId: string): RemoteTask | null {
    return this.getRemoteTaskWithDb(this.getDb(), jobId);
  }

  public usageDate(): string {
    const { year, month, day } = getLocalDateParts(this.clock.now(), this.timezone);
    return [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  }

  public recordSessionUsage(
    jobId: string,
    usage: Partial<RemoteTaskUsage>,
    dateStr = this.usageDate(),
  ): void {
    this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      this.assertRemoteTaskLeaseIfExists(db, jobId, activeLeaseId);
      this.applySessionUsage(db, jobId, usage, dateStr);
    });
  }

  // Both callbacks and polling report cumulative counters. Charge only the
  // delta, atomically with the counters. Leave lifecycle changes to projection.
  private applySessionUsage(
    db: NodeSqlite.DatabaseSync,
    jobId: string,
    usage: Partial<RemoteTaskUsage>,
    dateStr?: string,
  ): void {
    if (
      usage.costUsdMicros === undefined &&
      usage.inputTokens === undefined &&
      usage.outputTokens === undefined
    ) {
      return;
    }
    const session = this.getAgentSessionByJobIdWithDb(db, jobId);
    if (!session) return;
    const cost = Math.max(session.costUsdMicros, usage.costUsdMicros ?? 0);
    const input = Math.max(session.inputTokens, usage.inputTokens ?? 0);
    const output = Math.max(session.outputTokens, usage.outputTokens ?? 0);
    if (
      cost === session.costUsdMicros &&
      input === session.inputTokens &&
      output === session.outputTokens
    ) {
      return;
    }
    db.prepare(
      'UPDATE agent_sessions SET cost_usd_micros = ?, input_tokens = ?, output_tokens = ? WHERE session_id = ?',
    ).run(cost, input, output, session.sessionId);
    if (cost > session.costUsdMicros && session.mode !== 'self_dev') {
      this.incrementDailyUsd(dateStr ?? this.usageDate(), cost - session.costUsdMicros);
    }
  }

  public getRemoteTaskByRequestId(requestId: string): RemoteTask | null {
    return this.getRemoteTaskByRequestIdWithDb(this.getDb(), requestId);
  }

  /**
   * 带状态机校验的更新：若任务不存在或试图覆盖终态（如乱序 progress 到达），返回 applied: false。
   */
  public transitionRemoteTaskStatus(
    jobId: string,
    nextStatus: RemoteTaskStatus,
    patch: {
      summary?: string;
      artifactRefs?: RemoteTaskArtifactRef[];
      costUsdMicros?: number;
      inputTokens?: number;
      outputTokens?: number;
      approvalId?: string | null;
      errorMessage?: string | null;
      expiresAt?: string | null;
      gitReceipt?: ExecutionGitReceipt | null;
      verificationReceipt?: ExecutionVerificationReceipt | null;
    } = {},
    fence: RemoteTaskWriteFence = {},
  ): {
    applied: boolean;
    task: RemoteTask | null;
    session?: AgentSessionRecord | null;
    sessionReconciled?: boolean;
  } {
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const row = db
        .prepare(
          `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                  artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                  traceparent, git_receipt_json, verification_receipt_json,
                  lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                  checkpoint_seq, checkpoint_json
           FROM remote_tasks WHERE job_id = ?`,
        )
        .get(jobId) as Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0] | undefined;

      if (!row) {
        return { applied: false, task: null };
      }

      const current = this.mapRemoteTaskRow(row);
      if (isTerminalRemoteTaskStatus(current.status)) {
        return { applied: false, task: current };
      }
      this.assertRemoteTaskLeaseRowOwned(row, activeLeaseId);
      if (
        fence.expectedLeaseOwner !== undefined &&
        row.lease_owner !== fence.expectedLeaseOwner
      ) {
        throw new LeaseLostError('Remote task lease owner mismatch');
      }
      if (
        fence.expectedFencingEpoch !== undefined &&
        row.fencing_epoch !== fence.expectedFencingEpoch
      ) {
        throw new LeaseLostError('Remote task fencing epoch mismatch');
      }
      if (fence.expectedAttempt !== undefined && row.attempt !== fence.expectedAttempt) {
        return { applied: false, task: current };
      }
      if (fence.checkpointSeq !== undefined && fence.checkpointSeq < row.checkpoint_seq) {
        return { applied: false, task: current };
      }
      if (!canTransitionRemoteTaskStatus(current.status, nextStatus)) {
        return { applied: false, task: current };
      }

      const nowIso = this.clock.nowIso();
      const nextCheckpointSeq =
        fence.checkpointSeq !== undefined ? fence.checkpointSeq : row.checkpoint_seq;
      const nextGitReceipt =
        patch.gitReceipt !== undefined ? patch.gitReceipt : current.gitReceipt;
      const nextVerificationReceipt =
        patch.verificationReceipt !== undefined
          ? patch.verificationReceipt
          : current.verificationReceipt;
      const updated = RemoteTaskSchema.parse({
        ...current,
        status: nextStatus,
        summary: patch.summary !== undefined ? patch.summary : current.summary,
        artifactRefs: patch.artifactRefs !== undefined ? patch.artifactRefs : current.artifactRefs,
        approvalId: patch.approvalId !== undefined ? patch.approvalId : current.approvalId,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : current.expiresAt,
        ...(nextGitReceipt !== undefined ? { gitReceipt: nextGitReceipt } : {}),
        ...(nextVerificationReceipt !== undefined
          ? { verificationReceipt: nextVerificationReceipt }
          : {}),
        checkpointSeq: nextCheckpointSeq,
        updatedAt: nowIso,
      });
      const nextCheckpointJson =
        fence.checkpointSeq !== undefined
          ? JSON.stringify(
              fence.checkpoint !== undefined
                ? fence.checkpoint
                : {
                    seq: nextCheckpointSeq,
                    status: updated.status,
                    summary: updated.summary,
                    artifactRefs: updated.artifactRefs,
                    updatedAt: updated.updatedAt,
                  },
            )
          : row.checkpoint_json;

      this.applySessionUsage(db, jobId, patch);
      const res = db
        .prepare(
          `UPDATE remote_tasks
           SET status = ?, summary = ?, artifact_refs_json = ?, approval_id = ?,
               error_message = ?, updated_at = ?, expires_at = ?, git_receipt_json = ?,
               verification_receipt_json = ?, checkpoint_seq = ?, checkpoint_json = ?
           WHERE job_id = ? AND lease_owner = ? AND fencing_epoch = ? AND status = ?`,
        )
        .run(
          updated.status,
          updated.summary,
          JSON.stringify(updated.artifactRefs),
          updated.approvalId ?? null,
          updated.errorMessage ?? null,
          updated.updatedAt,
          updated.expiresAt ?? null,
          updated.gitReceipt ? JSON.stringify(updated.gitReceipt) : null,
          updated.verificationReceipt ? JSON.stringify(updated.verificationReceipt) : null,
          nextCheckpointSeq,
          nextCheckpointJson,
          updated.jobId,
          activeLeaseId,
          row.fencing_epoch,
          row.status,
        );
      if (Number(res.changes) !== 1) {
        throw new LeaseLostError('Remote task fencing CAS failed');
      }

      // AUD-18 / R2-NEW-04: any terminal transition closes a still-pending
      // approval in the same transaction so no open approval outlives the task.
      if (
        (nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'cancelled') &&
        updated.approvalId
      ) {
        db.prepare(
          `UPDATE deferred_approvals
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).run(nowIso, updated.approvalId);
      }

      // AUD-18: mirror failed/cancelled transitions onto the linked session
      // inside the same transaction; a crash between the two writes must not
      // leave a session running while the task is terminal. The `completed`
      // lifecycle projection stays with GovernedBrain/monitor by design.
      let session: AgentSessionRecord | null | undefined;
      let sessionReconciled = false;
      if (nextStatus === 'failed' || nextStatus === 'cancelled') {
        const linked = this.reconcileLinkedSessionToTerminal(db, updated, nowIso);
        session = linked.session;
        sessionReconciled = linked.reconciled;
      }

      const persisted = this.getRemoteTaskWithDb(db, updated.jobId) ?? updated;
      return { applied: true, task: persisted, session, sessionReconciled };
    });
  }

  /**
   * 原子写入 `remote_tasks`（按 requestId 幂等）与 1:1 `agent_sessions` 记录，
   * 避免提交任务后半途崩溃留下无 session 的孤儿远程任务。
   */
  public createRemoteTaskWithSession(
    task: RemoteTask,
    buildSession: (persisted: RemoteTask, existingSession: AgentSessionRecord | null) => AgentSessionRecord,
  ): { task: RemoteTask; session: AgentSessionRecord; created: boolean; sessionCreated: boolean } {
    const validated = RemoteTaskSchema.parse(task);
    return this.runInTransaction((db) =>
      this.createRemoteTaskWithSessionWithDb(db, validated, buildSession),
    );
  }

  private createRemoteTaskWithSessionWithDb(
    db: NodeSqlite.DatabaseSync,
    validated: RemoteTask,
    buildSession: (persisted: RemoteTask, existingSession: AgentSessionRecord | null) => AgentSessionRecord,
  ): { task: RemoteTask; session: AgentSessionRecord; created: boolean; sessionCreated: boolean } {
    const activeLeaseId = this.assertActiveLease(db);
    const existingTask = this.getRemoteTaskByRequestIdWithDb(db, validated.requestId);
    let persisted: RemoteTask;
    let created: boolean;

    if (existingTask) {
      this.assertRemoteTaskLeaseIfExists(db, existingTask.jobId, activeLeaseId);
      persisted = existingTask;
      created = false;
    } else {
      const nowMs = this.clock.nowMs();
      const nowIso = this.clock.nowIso();
      const leaseExpiresAt = new Date(
        nowMs + this.defaultRemoteTaskLeaseTtlMs(),
      ).toISOString();
      db.prepare(
        `INSERT INTO remote_tasks (
          job_id, request_id, host_id, tool_name, domain, status, summary,
          artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
          traceparent, git_receipt_json, verification_receipt_json,
          lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
          checkpoint_seq, checkpoint_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        validated.jobId,
        validated.requestId,
        validated.hostId,
        validated.toolName,
        validated.domain,
        validated.status,
        validated.summary,
        JSON.stringify(validated.artifactRefs),
        validated.approvalId ?? null,
        validated.errorMessage ?? null,
        validated.createdAt,
        validated.updatedAt,
        validated.expiresAt ?? null,
        validated.traceparent ?? null,
        validated.gitReceipt ? JSON.stringify(validated.gitReceipt) : null,
        validated.verificationReceipt ? JSON.stringify(validated.verificationReceipt) : null,
        activeLeaseId,
        leaseExpiresAt,
        nowIso,
        validated.attempt ?? 1,
        1,
        validated.checkpointSeq ?? 0,
        null,
      );
      persisted = this.getRemoteTaskWithDb(db, validated.jobId) ?? validated;
      created = true;
    }

    let existingSession: AgentSessionRecord | null = null;
    if (!created) {
      const sessionRow = db
        .prepare(
          'SELECT * FROM agent_sessions WHERE job_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1',
        )
        .get(persisted.jobId) as Parameters<SqliteBrainStore['mapAgentSessionRow']>[0] | undefined;
      existingSession = sessionRow ? this.mapAgentSessionRow(sessionRow) : null;
    }

    if (existingSession && !created) {
      return { task: persisted, session: existingSession, created: false, sessionCreated: false };
    }

    const session = AgentSessionRecordSchema.parse(buildSession(persisted, existingSession));
    db.prepare(
      `INSERT INTO agent_sessions (
        session_id, job_id, request_id, host_id, mode, status,
        title, summary, worktree_path, approval_id,
        cost_usd_micros, budget_usd_micros, input_tokens, output_tokens,
        artifact_refs_json, error_message, created_at, updated_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        job_id = excluded.job_id,
        request_id = excluded.request_id,
        host_id = excluded.host_id,
        mode = excluded.mode,
        status = excluded.status,
        title = excluded.title,
        summary = excluded.summary,
        worktree_path = excluded.worktree_path,
        approval_id = excluded.approval_id,
        cost_usd_micros = excluded.cost_usd_micros,
        budget_usd_micros = excluded.budget_usd_micros,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        artifact_refs_json = excluded.artifact_refs_json,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at,
        ended_at = excluded.ended_at`,
    ).run(
      session.sessionId,
      session.jobId,
      session.requestId,
      session.hostId,
      session.mode,
      session.status,
      session.title,
      session.summary,
      session.worktreePath,
      session.approvalId,
      session.costUsdMicros,
      session.budgetUsdMicros,
      session.inputTokens,
      session.outputTokens,
      JSON.stringify(session.artifactRefs),
      session.errorMessage,
      session.createdAt,
      session.updatedAt,
      session.endedAt,
    );

    return { task: persisted, session, created, sessionCreated: true };
  }

  private mapSubmitIntentRow(row: {
    request_id: string;
    host_id: string;
    attempt: number;
    status: string;
    tool_name: string;
    domain: string;
    arguments_json: string;
    ttl_ms: number | null;
    callback_url: string | null;
    traceparent: string | null;
    job_id: string | null;
    last_error: string | null;
    created_at: string;
    updated_at: string;
  }): RemoteTaskSubmitIntentRecord {
    return {
      requestId: row.request_id,
      hostId: row.host_id,
      attempt: row.attempt,
      status: row.status as RemoteTaskSubmitIntentStatus,
      toolName: row.tool_name,
      domain: row.domain as RemoteTask['domain'],
      arguments: JSON.parse(row.arguments_json) as Record<string, unknown>,
      ttlMs: row.ttl_ms,
      callbackUrl: row.callback_url,
      traceparent: row.traceparent,
      jobId: row.job_id,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getSubmitIntentWithDb(
    db: NodeSqlite.DatabaseSync,
    requestId: string,
  ): RemoteTaskSubmitIntentRecord | null {
    const row = db
      .prepare(
        `SELECT request_id, host_id, attempt, status, tool_name, domain, arguments_json,
                ttl_ms, callback_url, traceparent, job_id, last_error, created_at, updated_at
         FROM remote_task_submit_intents WHERE request_id = ?`,
      )
      .get(requestId) as Parameters<SqliteBrainStore['mapSubmitIntentRow']>[0] | undefined;
    return row ? this.mapSubmitIntentRow(row) : null;
  }

  public getSubmitIntent(requestId: string): RemoteTaskSubmitIntentRecord | null {
    return this.getSubmitIntentWithDb(this.getDb(), requestId);
  }

  public createSubmitIntent(input: CreateRemoteTaskSubmitIntentInput): {
    intent: RemoteTaskSubmitIntentRecord;
    created: boolean;
  } {
    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const existing = this.getSubmitIntentWithDb(db, input.requestId);
      if (existing) {
        return { intent: existing, created: false };
      }
      const nowIso = this.clock.nowIso();
      db.prepare(
        `INSERT INTO remote_task_submit_intents (
          request_id, host_id, attempt, status, tool_name, domain, arguments_json,
          ttl_ms, callback_url, traceparent, job_id, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, 'prepared', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      ).run(
        input.requestId,
        input.hostId,
        input.attempt,
        input.toolName,
        input.domain,
        JSON.stringify(input.arguments ?? {}),
        input.ttlMs ?? null,
        input.callbackUrl ?? null,
        input.traceparent ?? null,
        nowIso,
        nowIso,
      );
      const inserted = this.getSubmitIntentWithDb(db, input.requestId);
      if (!inserted) {
        throw new Error(`Failed to persist submit intent for requestId ${input.requestId}`);
      }
      return { intent: inserted, created: true };
    });
  }

  public markSubmitIntentAmbiguous(
    requestId: string,
    hostId: string,
    attempt: number,
    errorMessage: string,
  ): boolean {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE remote_task_submit_intents
         SET status = 'ambiguous', last_error = ?, updated_at = ?
         WHERE request_id = ? AND host_id = ? AND attempt = ?
           AND status IN ('prepared', 'ambiguous')`,
      )
      .run(errorMessage.slice(0, 500), this.clock.nowIso(), requestId, hostId, attempt);
    return Number(res.changes) === 1;
  }

  public markSubmitIntentDefinitelyNotAccepted(
    requestId: string,
    hostId: string,
    attempt: number,
    errorMessage: string,
  ): boolean {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE remote_task_submit_intents
         SET status = 'definitely_not_accepted', last_error = ?, updated_at = ?
         WHERE request_id = ? AND host_id = ? AND attempt = ?
           AND status IN ('prepared', 'ambiguous')`,
      )
      .run(errorMessage.slice(0, 500), this.clock.nowIso(), requestId, hostId, attempt);
    return Number(res.changes) === 1;
  }

  public prepareSubmitIntentNextAttempt(
    requestId: string,
    nextHostId: string,
    nextAttempt: number,
    expectedAttempt: number,
    errorMessage: string,
  ): boolean {
    const db = this.getDb();
    this.assertActiveLease(db);
    const res = db
      .prepare(
        `UPDATE remote_task_submit_intents
         SET host_id = ?, attempt = ?, status = 'prepared', job_id = NULL,
             last_error = ?, updated_at = ?
         WHERE request_id = ? AND attempt = ? AND status = 'definitely_not_accepted'`,
      )
      .run(
        nextHostId,
        nextAttempt,
        errorMessage.slice(0, 500),
        this.clock.nowIso(),
        requestId,
        expectedAttempt,
      );
    return Number(res.changes) === 1;
  }

  public listPendingSubmitIntents(): RemoteTaskSubmitIntentRecord[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT request_id, host_id, attempt, status, tool_name, domain, arguments_json,
                ttl_ms, callback_url, traceparent, job_id, last_error, created_at, updated_at
         FROM remote_task_submit_intents
         WHERE status IN ('prepared', 'ambiguous')
         ORDER BY updated_at ASC, rowid ASC`,
      )
      .all() as Array<Parameters<SqliteBrainStore['mapSubmitIntentRow']>[0]>;
    return rows.map((row) => this.mapSubmitIntentRow(row));
  }

  /**
   * Atomically accept a submit intent and materialize its 1:1 remote task/session
   * using the same idempotent-by-requestId path as createRemoteTaskWithSession().
   */
  public acceptRemoteTaskSubmitIntent(params: {
    requestId: string;
    hostId: string;
    attempt: number;
    task: RemoteTask;
    buildSession: (
      persisted: RemoteTask,
      existingSession: AgentSessionRecord | null,
    ) => AgentSessionRecord;
  }): {
    task: RemoteTask;
    session: AgentSessionRecord;
    created: boolean;
    sessionCreated: boolean;
    intent: RemoteTaskSubmitIntentRecord;
  } {
    const validated = RemoteTaskSchema.parse(params.task);
    if (validated.requestId !== params.requestId) {
      throw new Error(
        `Submitting task requestId ${validated.requestId} does not match intent ${params.requestId}`,
      );
    }
    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const existingIntent = this.getSubmitIntentWithDb(db, params.requestId);
      if (!existingIntent) {
        throw new Error(`Submit intent not found for requestId ${params.requestId}`);
      }
      if (existingIntent.status === 'accepted') {
        const sameJob = existingIntent.jobId === validated.jobId;
        const sameRouting =
          existingIntent.hostId === params.hostId &&
          existingIntent.attempt === params.attempt;
        if (sameJob && sameRouting) {
          const task = this.getRemoteTaskByRequestIdWithDb(db, params.requestId);
          const session = task ? this.getAgentSessionByJobIdWithDb(db, task.jobId) : null;
          if (!task || !session) {
            throw new Error(
              `Accepted submit intent ${params.requestId} is missing its persisted task/session`,
            );
          }
          return { task, session, created: false, sessionCreated: false, intent: existingIntent };
        }
        throw new Error(
          `Submit intent ${params.requestId} was already accepted with jobId=${existingIntent.jobId ?? 'none'} hostId=${existingIntent.hostId} attempt=${existingIntent.attempt}; conflicting acceptance for jobId=${validated.jobId} hostId=${params.hostId} attempt=${params.attempt}`,
        );
      }
      if (existingIntent.status !== 'prepared' && existingIntent.status !== 'ambiguous') {
        throw new Error(
          `Submit intent ${params.requestId} is in non-acceptable state "${existingIntent.status}"`,
        );
      }
      if (
        existingIntent.hostId !== params.hostId ||
        existingIntent.attempt !== params.attempt
      ) {
        throw new Error(
          `Submit intent ${params.requestId} host/attempt mismatch: expected hostId=${existingIntent.hostId} attempt=${existingIntent.attempt}, got hostId=${params.hostId} attempt=${params.attempt}`,
        );
      }

      const persisted = this.createRemoteTaskWithSession(validated, params.buildSession);
      const res = db.prepare(
        `UPDATE remote_task_submit_intents
         SET status = 'accepted', host_id = ?, attempt = ?, job_id = ?, updated_at = ?
         WHERE request_id = ? AND host_id = ? AND attempt = ?
           AND status IN ('prepared', 'ambiguous')`,
      ).run(
        params.hostId,
        params.attempt,
        persisted.task.jobId,
        this.clock.nowIso(),
        params.requestId,
        params.hostId,
        params.attempt,
      );
      if (Number(res.changes) !== 1) {
        throw new Error(
          `Failed to accept submit intent ${params.requestId}: guarded UPDATE changed ${Number(res.changes)} row(s)`,
        );
      }
      const intent = this.getSubmitIntentWithDb(db, params.requestId);
      if (!intent) {
        throw new Error(`Submit intent not found for requestId ${params.requestId}`);
      }
      return { ...persisted, intent };
    });
  }

  /**
   * 单事务原子完成 need_approval：状态机校验 -> 插入 deferred_approvals ->
   * 更新 remote_tasks 为 waiting_approval 并绑定 approval_id，避免三步写入半途崩溃。
   */
  public transitionRemoteTaskToWaitingApproval(
    jobId: string,
    summary: string,
    approval: StoredApprovalRecord,
    fence: RemoteTaskWriteFence = {},
  ): { applied: boolean; task: RemoteTask | null } {
    DeferredApprovalSchema.parse(approval);
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const row = db
        .prepare(
          `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                  artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                  traceparent, git_receipt_json, verification_receipt_json,
                  lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                  checkpoint_seq, checkpoint_json
           FROM remote_tasks WHERE job_id = ?`,
        )
        .get(jobId) as Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0] | undefined;

      if (!row) {
        return { applied: false, task: null };
      }

      const current = this.mapRemoteTaskRow(row);
      if (isTerminalRemoteTaskStatus(current.status)) {
        return { applied: false, task: current };
      }
      this.assertRemoteTaskLeaseRowOwned(row, activeLeaseId);
      if (
        fence.expectedLeaseOwner !== undefined &&
        row.lease_owner !== fence.expectedLeaseOwner
      ) {
        throw new LeaseLostError('Remote task lease owner mismatch');
      }
      if (
        fence.expectedFencingEpoch !== undefined &&
        row.fencing_epoch !== fence.expectedFencingEpoch
      ) {
        throw new LeaseLostError('Remote task fencing epoch mismatch');
      }
      if (fence.expectedAttempt !== undefined && row.attempt !== fence.expectedAttempt) {
        return { applied: false, task: current };
      }
      if (fence.checkpointSeq !== undefined && fence.checkpointSeq < row.checkpoint_seq) {
        return { applied: false, task: current };
      }
      if (current.status === 'waiting_approval' || !canTransitionRemoteTaskStatus(current.status, 'waiting_approval')) {
        return { applied: false, task: current };
      }

      db.prepare(
        `INSERT INTO deferred_approvals (
          id, action_type, target, summary, risk_level, status,
          action_invocation_json, task_progress_id, source_event_id,
          requested_at, expires_at, resolved_at, execution_summary, execution_error, payload_json,
          takeover_url
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        approval.id,
        approval.actionType,
        approval.target,
        approval.summary,
        approval.riskLevel,
        approval.status,
        JSON.stringify(approval.actionInvocation),
        approval.taskProgressId,
        approval.sourceEventId,
        approval.requestedAt,
        approval.expiresAt ?? null,
        approval.resolvedAt ?? null,
        approval.executionSummary ?? null,
        approval.executionError ?? null,
        approval.payload ? JSON.stringify(approval.payload) : null,
        approval.takeoverUrl ?? null,
      );

      const nowIso = this.clock.nowIso();
      const nextCheckpointSeq =
        fence.checkpointSeq !== undefined ? fence.checkpointSeq : row.checkpoint_seq;
      const updated = RemoteTaskSchema.parse({
        ...current,
        status: 'waiting_approval',
        summary,
        approvalId: approval.id,
        checkpointSeq: nextCheckpointSeq,
        updatedAt: nowIso,
      });
      const nextCheckpointJson =
        fence.checkpointSeq !== undefined
          ? JSON.stringify(
              fence.checkpoint !== undefined
                ? fence.checkpoint
                : {
                    seq: nextCheckpointSeq,
                    status: updated.status,
                    summary: updated.summary,
                    artifactRefs: updated.artifactRefs,
                    approvalId: approval.id,
                    updatedAt: updated.updatedAt,
                  },
            )
          : row.checkpoint_json;

      const res = db.prepare(
        `UPDATE remote_tasks
         SET status = ?, summary = ?, artifact_refs_json = ?, approval_id = ?,
             error_message = ?, updated_at = ?, expires_at = ?, checkpoint_seq = ?, checkpoint_json = ?
         WHERE job_id = ? AND lease_owner = ? AND fencing_epoch = ? AND status = ?`,
      ).run(
        updated.status,
        updated.summary,
        JSON.stringify(updated.artifactRefs),
        updated.approvalId ?? null,
        updated.errorMessage ?? null,
        updated.updatedAt,
        updated.expiresAt ?? null,
        nextCheckpointSeq,
        nextCheckpointJson,
        updated.jobId,
        activeLeaseId,
        row.fencing_epoch,
        row.status,
      );
      if (Number(res.changes) !== 1) {
        throw new LeaseLostError('Remote task fencing CAS failed');
      }

      const persisted = this.getRemoteTaskWithDb(db, updated.jobId) ?? updated;
      return { applied: true, task: persisted };
    });
  }

  /**
   * 查询所有未进入终态的活跃远程任务，供 Timers 兜底巡检。
   */
  public listActiveRemoteTasks(): RemoteTask[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                traceparent, git_receipt_json, verification_receipt_json,
                lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                checkpoint_seq, checkpoint_json
         FROM remote_tasks
         WHERE status IN ('queued', 'running', 'waiting_approval')
         ORDER BY updated_at ASC, rowid ASC`,
      )
      .all() as Array<Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0]>;
    return rows.map((row) => this.mapRemoteTaskRow(row));
  }

  /**
   * 将已超过 expiresAt 的非终态任务标记为 failed，防止断联僵尸任务。
   */
  public expireStaleRemoteTasks(
    reason = 'Remote task expired without completion',
  ): RemoteTask[] {
    const nowIso = this.clock.nowIso();
    const nowMs = this.clock.nowMs();
    return this.runInTransaction((db) => {
      const activeLeaseId = this.assertActiveLease(db);
      const rows = db
        .prepare(
          `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                  artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                  traceparent, git_receipt_json, verification_receipt_json,
                  lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                  checkpoint_seq, checkpoint_json
           FROM remote_tasks
           WHERE status IN ('queued', 'running', 'waiting_approval')
             AND expires_at IS NOT NULL
             AND expires_at <= ?`,
        )
        .all(nowIso) as Array<Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0]>;

      const expired: RemoteTask[] = [];
      for (const row of rows) {
        // F4: an expired task row whose lease is orphaned/expired/owned by
        // another worker must not roll back the whole sweep. Skip it with a
        // warning; only rows currently fenced to this active lease are mutated.
        const leaseExpiresAtMs = row.lease_expires_at ? Date.parse(row.lease_expires_at) : NaN;
        if (
          row.lease_owner !== activeLeaseId ||
          !Number.isFinite(leaseExpiresAtMs) ||
          leaseExpiresAtMs <= nowMs
        ) {
          console.warn(
            `[brain-store] expireStaleRemoteTasks skipped ${row.job_id}: remote task lease is not owned by the active worker or is expired`,
          );
          continue;
        }
        const current = this.mapRemoteTaskRow(row);
        const updated = RemoteTaskSchema.parse({
          ...current,
          status: 'failed',
          errorMessage: reason,
          updatedAt: nowIso,
        });
        const res = db.prepare(
          `UPDATE remote_tasks
           SET status = ?, error_message = ?, updated_at = ?
           WHERE job_id = ? AND lease_owner = ? AND fencing_epoch = ? AND status = ?`,
        ).run(
          updated.status,
          updated.errorMessage ?? null,
          updated.updatedAt,
          updated.jobId,
          activeLeaseId,
          row.fencing_epoch,
          row.status,
        );
        if (Number(res.changes) !== 1) {
          console.warn(
            `[brain-store] expireStaleRemoteTasks skipped ${row.job_id}: fencing CAS changed concurrently`,
          );
          continue;
        }

        // AUD-18: converge the linked session and any still-pending approval in
        // the same transaction so an expired task cannot leave a running
        // session / open approval behind.
        if (current.approvalId) {
          db.prepare(
            `UPDATE deferred_approvals
             SET status = 'expired', resolved_at = ?
             WHERE id = ? AND status = 'pending'`,
          ).run(nowIso, current.approvalId);
        }
        this.reconcileLinkedSessionToTerminal(db, updated, nowIso);
        expired.push(updated);
      }
      return expired;
    });
  }

  private getRemoteTaskByRequestIdWithDb(
    db: NodeSqlite.DatabaseSync,
    requestId: string,
  ): RemoteTask | null {
    const row = db
      .prepare(
        `SELECT job_id, request_id, host_id, tool_name, domain, status, summary,
                artifact_refs_json, approval_id, error_message, created_at, updated_at, expires_at,
                traceparent, git_receipt_json, verification_receipt_json,
                lease_owner, lease_expires_at, heartbeat_at, attempt, fencing_epoch,
                checkpoint_seq, checkpoint_json
         FROM remote_tasks WHERE request_id = ?`,
      )
      .get(requestId) as Parameters<SqliteBrainStore['mapRemoteTaskRow']>[0] | undefined;
    return row ? this.mapRemoteTaskRow(row) : null;
  }

  private getAgentSessionByJobIdWithDb(
    db: NodeSqlite.DatabaseSync,
    jobId: string,
  ): AgentSessionRecord | null {
    const row = db
      .prepare(
        'SELECT * FROM agent_sessions WHERE job_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1',
      )
      .get(jobId) as Parameters<SqliteBrainStore['mapAgentSessionRow']>[0] | undefined;
    return row ? this.mapAgentSessionRow(row) : null;
  }

  /**
   * AUD-18: mirror a terminal remote-task status onto the linked session inside
   * the caller's transaction. No-op when the session is missing or already
   * terminal; the guarded WHERE clause keeps a racing terminal write intact.
   */
  private reconcileLinkedSessionToTerminal(
    db: NodeSqlite.DatabaseSync,
    task: RemoteTask,
    nowIso: string,
  ): { session: AgentSessionRecord | null; reconciled: boolean } {
    const session = this.getAgentSessionByJobIdWithDb(db, task.jobId);
    if (!session) return { session: null, reconciled: false };
    if (isTerminalAgentSessionStatus(session.status)) {
      return { session, reconciled: false };
    }
    const sessionStatus: AgentSessionStatus =
      task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled'
        ? task.status
        : 'failed';
    db.prepare(
      `UPDATE agent_sessions
       SET status = ?, summary = ?, artifact_refs_json = ?, approval_id = ?,
           error_message = ?, updated_at = ?, ended_at = ?
       WHERE session_id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
    ).run(
      sessionStatus,
      task.summary,
      JSON.stringify(task.artifactRefs),
      task.approvalId ?? null,
      task.errorMessage ?? null,
      nowIso,
      session.endedAt ?? nowIso,
      session.sessionId,
    );
    const updated = this.getAgentSessionByJobIdWithDb(db, task.jobId);
    return { session: updated ?? session, reconciled: true };
  }

  private mapRemoteTaskRow(row: {
    job_id: string;
    request_id: string;
    host_id: string;
    tool_name: string;
    domain: string;
    status: string;
    summary: string;
    artifact_refs_json: string;
    approval_id: string | null;
    error_message: string | null;
    created_at: string;
    updated_at: string;
    expires_at: string | null;
    traceparent: string | null;
    git_receipt_json: string | null;
    verification_receipt_json: string | null;
    lease_owner: string | null;
    lease_expires_at: string | null;
    heartbeat_at: string | null;
    attempt: number;
    fencing_epoch: number;
    checkpoint_seq: number;
    checkpoint_json: string | null;
  }): RemoteTask {
    return RemoteTaskSchema.parse({
      jobId: row.job_id,
      requestId: row.request_id,
      hostId: row.host_id,
      toolName: row.tool_name,
      domain: row.domain,
      status: row.status,
      summary: row.summary,
      artifactRefs: JSON.parse(row.artifact_refs_json) as unknown[],
      approvalId: row.approval_id,
      errorMessage: row.error_message,
      ...(row.git_receipt_json
        ? { gitReceipt: JSON.parse(row.git_receipt_json) as unknown }
        : {}),
      ...(row.verification_receipt_json
        ? { verificationReceipt: JSON.parse(row.verification_receipt_json) as unknown }
        : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
      attempt: row.attempt,
      checkpointSeq: row.checkpoint_seq,
      traceparent: row.traceparent ?? undefined,
    });
  }

  // ---------------------------------------------------------------------------
  // Outbox & System State
  // ---------------------------------------------------------------------------

  public enqueueOutbox(
    message: OutboxMessage,
    dedupKey: string | null,
    status: 'dispatched' | 'throttled',
  ): void {
    const validated = OutboxMessageSchema.parse(message);
    const db = this.getDb();
    this.assertActiveLease(db);
    db.prepare(
      `INSERT INTO outbox_messages (
        id, channel, priority, content, suggested_moment, metadata_json, status, dedup_key, created_at, dispatched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      validated.id,
      validated.channel,
      validated.priority,
      validated.content,
      validated.suggestedMoment ?? null,
      validated.metadata ? JSON.stringify(validated.metadata) : null,
      status,
      dedupKey,
      validated.createdAt,
      status === 'dispatched' ? validated.createdAt : null,
    );
  }

  public hasRecentOutboxDedup(dedupKey: string, sinceIso: string): boolean {
    const db = this.getDb();
    const row = db
      .prepare(
        `SELECT 1 AS hit FROM outbox_messages
         WHERE dedup_key = ? AND status = 'dispatched' AND created_at >= ?
         LIMIT 1`,
      )
      .get(dedupKey, sinceIso) as { hit: number } | undefined;
    return row !== undefined;
  }

  public listRecentOutbox(limit: number): OutboxMessage[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT id, channel, priority, content, suggested_moment, metadata_json, created_at
         FROM outbox_messages
         WHERE status = 'dispatched'
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      channel: string;
      priority: string;
      content: string;
      suggested_moment: string | null;
      metadata_json: string | null;
      created_at: string;
    }>;

    return rows
      .map((r) =>
        OutboxMessageSchema.parse({
          id: r.id,
          channel: r.channel as OutboxChannel,
          priority: r.priority as OutboxPriority,
          content: r.content,
          suggestedMoment: r.suggested_moment ?? null,
          metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as Record<string, unknown>) : undefined,
          createdAt: r.created_at,
        }),
      )
      .reverse();
  }

  public getSystemState<T>(key: string): T | null {
    const db = this.getDb();
    const row = db
      .prepare('SELECT value_json FROM system_state WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }

  public hasSystemState(key: string): boolean {
    const db = this.getDb();
    const row = db.prepare('SELECT 1 AS ok FROM system_state WHERE key = ?').get(key);
    return Boolean(row);
  }

  public setSystemState(key: string, value: unknown): void {
    const db = this.getDb();
    this.assertActiveLease(db);
    const nowIso = this.clock.nowIso();
    db.prepare(
      `INSERT INTO system_state (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(value), nowIso);
  }

  public deleteSystemState(key: string): void {
    const db = this.getDb();
    this.assertActiveLease(db);
    db.prepare('DELETE FROM system_state WHERE key = ?').run(key);
  }

  public getAmbientState(): RoomAmbientState | null {
    const raw = this.getSystemState<unknown>('ambient_state');
    if (!raw) return null;
    return RoomAmbientStateSchema.parse(raw);
  }

  public setAmbientState(state: RoomAmbientState): void {
    const validated = RoomAmbientStateSchema.parse(state);
    this.setSystemState('ambient_state', validated);
  }

  public getActiveCallInvite(): ActiveCallInvite | null {
    const raw = this.getSystemState<unknown>('active_call_invite');
    if (!raw) return null;
    return ActiveCallInviteSchema.parse(raw);
  }

  public setActiveCallInvite(invite: ActiveCallInvite | null): void {
    if (invite === null) {
      this.deleteSystemState('active_call_invite');
      return;
    }
    const validated = ActiveCallInviteSchema.parse(invite);
    this.setSystemState('active_call_invite', validated);
  }

  // ---------------------------------------------------------------------------
  // Conversation Turns & Daily Token Budget (Step 4)
  // ---------------------------------------------------------------------------

  public appendConversationTurn(turn: ConversationTurn, maxRows = 100): void {
    this.runInTransaction((db) => {
      this.assertActiveLease(db);
      db.prepare(
        `INSERT OR REPLACE INTO conversation_turns (id, role, channel, content, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(turn.id, turn.role, turn.channel, turn.content, turn.createdAt);

      if (maxRows > 0) {
        db.prepare(
          `DELETE FROM conversation_turns
           WHERE rowid NOT IN (
             SELECT rowid FROM conversation_turns
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?
           )`,
        ).run(maxRows);
      }
    });
  }

  public listRecentConversationTurns(limit: number): ConversationTurn[] {
    if (limit <= 0) return [];
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT id, role, channel, content, created_at
         FROM conversation_turns
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      role: 'user' | 'assistant';
      channel: string;
      content: string;
      created_at: string;
    }>;

    return rows
      .map((r) => ({
        id: r.id,
        role: r.role,
        channel: r.channel,
        content: r.content,
        createdAt: r.created_at,
      }))
      .reverse();
  }

  public getDailyTokenUsage(dateStr: string): DailyTokenUsage {
    const raw = this.getSystemState<DailyTokenUsage>('daily_token_budget');
    if (!raw || raw.dateStr !== dateStr) {
      return {
        dateStr,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        requests: 0,
      };
    }
    return raw;
  }

  public addDailyTokenUsage(
    dateStr: string,
    inputTokens: number,
    outputTokens: number,
  ): DailyTokenUsage {
    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const row = db
        .prepare('SELECT value_json FROM system_state WHERE key = ?')
        .get('daily_token_budget') as { value_json: string } | undefined;

      const prev = row ? (JSON.parse(row.value_json) as DailyTokenUsage) : null;
      const base: DailyTokenUsage =
        prev && prev.dateStr === dateStr
          ? prev
          : { dateStr, inputTokens: 0, outputTokens: 0, totalTokens: 0, requests: 0 };

      const addIn = Math.max(0, Math.floor(inputTokens));
      const addOut = Math.max(0, Math.floor(outputTokens));
      const next: DailyTokenUsage = {
        dateStr,
        inputTokens: base.inputTokens + addIn,
        outputTokens: base.outputTokens + addOut,
        totalTokens: base.inputTokens + base.outputTokens + addIn + addOut,
        requests: base.requests + 1,
      };

      const nowIso = this.clock.nowIso();
      db.prepare(
        `INSERT INTO system_state (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run('daily_token_budget', JSON.stringify(next), nowIso);

      return next;
    });
  }

  // ---------------------------------------------------------------------------
  // Multimodal Episodes & Native CJK 2-gram FTS5 (#66)
  // ---------------------------------------------------------------------------

  public markInboxEventTainted(eventId: string): void {
    const db = this.getDb();
    this.assertActiveLease(db);
    db.prepare('UPDATE inbox_events SET tainted = 1 WHERE id = ?').run(eventId);
  }

  private mapEpisodeRow(row: {
    seq: number;
    id: string;
    modality: string;
    source: string;
    role: string;
    channel: string;
    summary: string;
    content: string;
    origin: string;
    tainted: number;
    mode_affinity: string;
    character_id: string;
    visibility_scope: string;
    source_event_id: string | null;
    metadata_json: string;
    created_at: string;
  }): EpisodeRecord {
    return EpisodeRecordSchema.parse({
      seq: row.seq,
      id: row.id,
      modality: row.modality,
      source: row.source,
      role: row.role,
      channel: row.channel,
      summary: row.summary,
      content: row.content,
      origin: row.origin,
      tainted: row.tainted === 1,
      modeAffinity: row.mode_affinity,
      characterId: row.character_id,
      visibilityScope: row.visibility_scope,
      sourceEventId: row.source_event_id,
      metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
      createdAt: row.created_at,
    });
  }

  public appendEpisode(input: AppendEpisodeInput): EpisodeRecord {
    const id = input.id ?? `ep_${crypto.randomUUID()}`;
    const createdAt = input.createdAt ?? this.clock.nowIso();
    const taintedInt = input.tainted ? 1 : 0;
    const modeAffinity = input.modeAffinity ?? 'companion';
    const characterId = input.characterId ?? 'neeko';
    const visibilityScope = input.visibilityScope ?? `private:${characterId}`;
    const metadataJson = JSON.stringify(input.metadata ?? {});
    const searchTokens = tokenizeForFtsIndex(`${input.summary}\n${input.content}\n${createdAt}`);

    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const existing = db
        .prepare('SELECT * FROM episodes WHERE id = ?')
        .get(id) as Parameters<SqliteBrainStore['mapEpisodeRow']>[0] | undefined;
      if (existing) {
        return this.mapEpisodeRow(existing);
      }

      db.prepare(
        `INSERT INTO episodes (
          id, modality, source, role, channel, summary, content,
          origin, tainted, mode_affinity, character_id, visibility_scope,
          source_event_id, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.modality,
        input.source,
        input.role,
        input.channel,
        input.summary,
        input.content,
        input.origin,
        taintedInt,
        modeAffinity,
        characterId,
        visibilityScope,
        input.sourceEventId ?? null,
        metadataJson,
        createdAt,
      );

      db.prepare(
        `INSERT INTO episodes_fts (episode_id, search_tokens) VALUES (?, ?)`,
      ).run(id, searchTokens);

      const inserted = db
        .prepare('SELECT * FROM episodes WHERE id = ?')
        .get(id) as Parameters<SqliteBrainStore['mapEpisodeRow']>[0];
      return this.mapEpisodeRow(inserted);
    });
  }

  public listEpisodesAfterSeq(
    afterSeq: number,
    options: EpisodeQueryOptions = {},
  ): EpisodeRecord[] {
    const clauses: string[] = ['seq > ?'];
    const params: Array<string | number> = [Math.max(0, afterSeq)];

    if (options.excludeTainted) {
      clauses.push('tainted = 0');
    }
    if (options.excludeExternalUntrusted) {
      clauses.push("origin != 'external_untrusted'");
    }
    if (options.characterId) {
      clauses.push('character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      if (options.allowedVisibilityScopes.length === 0) return [];
      clauses.push('visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('created_at <= ?');
      params.push(options.asOfIso);
    }

    const limit = Math.max(1, options.limit ?? 100);
    params.push(limit);

    const rows = this.prepareCached(
      `SELECT * FROM episodes
       WHERE ${clauses.join(' AND ')}
       ORDER BY seq ASC
       LIMIT ?`,
    ).all(...params) as Array<Parameters<SqliteBrainStore['mapEpisodeRow']>[0]>;

    return rows.map((row) => this.mapEpisodeRow(row));
  }

  public getEpisodesByIds(
    ids: readonly string[],
    options: Pick<
      EpisodeQueryOptions,
      | 'excludeTainted'
      | 'excludeExternalUntrusted'
      | 'characterId'
      | 'allowedVisibilityScopes'
      | 'asOfIso'
    > = {},
  ): EpisodeRecord[] {
    if (ids.length === 0) return [];
    if (options.allowedVisibilityScopes && options.allowedVisibilityScopes.length === 0) {
      return [];
    }
    const clauses: string[] = ['id IN (SELECT value FROM json_each(?))'];
    const params: Array<string | number> = [JSON.stringify(ids)];
    if (options.excludeTainted) {
      clauses.push('tainted = 0');
    }
    if (options.excludeExternalUntrusted) {
      clauses.push("origin != 'external_untrusted'");
    }
    if (options.characterId) {
      clauses.push('character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      clauses.push('visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('created_at <= ?');
      params.push(options.asOfIso);
    }
    const rows = this.prepareCached(
      `SELECT * FROM episodes WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`,
    ).all(...params) as Array<Parameters<SqliteBrainStore['mapEpisodeRow']>[0]>;
    return rows.map((row) => this.mapEpisodeRow(row));
  }

  public searchEpisodesFts(
    query: string,
    limit = 10,
    options: Omit<EpisodeQueryOptions, 'limit'> = {},
  ): EpisodeRecord[] {
    if (limit <= 0) return [];
    if (options.allowedVisibilityScopes && options.allowedVisibilityScopes.length === 0) {
      return [];
    }
    const matchExpr = buildFtsMatchQuery(query);
    if (!matchExpr) return [];

    const clauses: string[] = ['episodes_fts MATCH ?'];
    const params: Array<string | number> = [matchExpr];

    if (options.excludeTainted) {
      clauses.push('e.tainted = 0');
    }
    if (options.excludeExternalUntrusted) {
      clauses.push("e.origin != 'external_untrusted'");
    }
    if (options.characterId) {
      clauses.push('e.character_id = ?');
      params.push(options.characterId);
    }
    if (options.allowedVisibilityScopes) {
      clauses.push('e.visibility_scope IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(options.allowedVisibilityScopes));
    }
    if (options.asOfIso) {
      clauses.push('e.created_at <= ?');
      params.push(options.asOfIso);
    }
    params.push(limit);

    const rows = this.prepareCached(
      `SELECT e.*
       FROM episodes_fts
       JOIN episodes e ON e.id = episodes_fts.episode_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY bm25(episodes_fts) ASC, e.seq DESC
       LIMIT ?`,
    ).all(...params) as Array<Parameters<SqliteBrainStore['mapEpisodeRow']>[0]>;

    return rows.map((row) => this.mapEpisodeRow(row));
  }

  public syncUserNoteFts(note: {
    readonly slug: string;
    readonly title: string;
    readonly summary: string;
    readonly tags: readonly string[];
    readonly content: string;
    readonly updatedAt?: string;
  }): void {
    const tokens = tokenizeForFtsIndex(
      `${note.title}\n${note.summary}\n${note.tags.join(' ')}\n${note.content}`,
    );
    this.runInTransaction((db) => {
      this.assertActiveLease(db);
      db.prepare('DELETE FROM user_notes_fts WHERE slug = ?').run(note.slug);
      db.prepare(
        `INSERT INTO user_notes_fts (slug, title, summary, tags_json, search_tokens)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(note.slug, note.title, note.summary, JSON.stringify(note.tags), tokens);

      if (note.updatedAt) {
        const row = db
          .prepare('SELECT value_json FROM system_state WHERE key = ?')
          .get('user_notes_fts_versions') as { value_json: string } | undefined;
        const versions = row ? (JSON.parse(row.value_json) as Record<string, string>) : {};
        versions[note.slug] = note.updatedAt;
        db.prepare(
          `INSERT INTO system_state (key, value_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        ).run('user_notes_fts_versions', JSON.stringify(versions), this.clock.nowIso());
      }
    });
  }

  public deleteUserNoteFts(slug: string): void {
    this.runInTransaction((db) => {
      this.assertActiveLease(db);
      db.prepare('DELETE FROM user_notes_fts WHERE slug = ?').run(slug);
      const row = db
        .prepare('SELECT value_json FROM system_state WHERE key = ?')
        .get('user_notes_fts_versions') as { value_json: string } | undefined;
      if (row) {
        const versions = JSON.parse(row.value_json) as Record<string, string>;
        if (slug in versions) {
          delete versions[slug];
          db.prepare(
            `INSERT INTO system_state (key, value_json, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
          ).run('user_notes_fts_versions', JSON.stringify(versions), this.clock.nowIso());
        }
      }
    });
  }

  public searchUserNotesFts(query: string, limit = 5): UserNoteFtsHit[] {
    if (limit <= 0) return [];
    const trimmed = query.trim();
    if (!trimmed) {
      const rows = this.prepareCached(
        'SELECT slug, title, summary, tags_json FROM user_notes_fts LIMIT ?',
      ).all(limit) as Array<{
        slug: string;
        title: string;
        summary: string;
        tags_json: string;
      }>;
      return rows.map((r) => ({
        slug: r.slug,
        title: r.title,
        summary: r.summary,
        tags: JSON.parse(r.tags_json) as string[],
      }));
    }

    const matchExpr = buildFtsMatchQuery(trimmed);
    if (!matchExpr) return [];

    const rows = this.prepareCached(
      `SELECT slug, title, summary, tags_json
       FROM user_notes_fts
       WHERE user_notes_fts MATCH ?
       ORDER BY bm25(user_notes_fts) ASC
       LIMIT ?`,
    ).all(matchExpr, limit) as Array<{
      slug: string;
      title: string;
      summary: string;
      tags_json: string;
    }>;

    return rows.map((r) => ({
      slug: r.slug,
      title: r.title,
      summary: r.summary,
      tags: JSON.parse(r.tags_json) as string[],
    }));
  }

  // ---------------------------------------------------------------------------
  // MindMem Mental State Slots (#67)
  // ---------------------------------------------------------------------------

  private mapMentalSlotRow(row: {
    id: number;
    slot_key: string;
    family: string;
    format: string;
    summary_text: string;
    items_json: string;
    epistemic_kind: string;
    confidence: number;
    evidence_session_count: number;
    mode_affinity: string;
    character_id: string;
    visibility_scope: string;
    trigger_cues_json?: string;
    provenance_episode_ids_json: string;
    updated_at: string;
  }): MentalStateSlotRecord {
    return MentalStateSlotRecordSchema.parse({
      id: row.id,
      slotKey: row.slot_key,
      family: row.family,
      format: row.format,
      summaryText: row.summary_text,
      items: JSON.parse(row.items_json) as MentalSlotItem[],
      epistemicKind: row.epistemic_kind,
      confidence: row.confidence,
      evidenceSessionCount: row.evidence_session_count,
      modeAffinity: row.mode_affinity,
      characterId: row.character_id,
      visibilityScope: row.visibility_scope,
      triggerCues: row.trigger_cues_json
        ? (JSON.parse(row.trigger_cues_json) as string[])
        : [],
      provenanceEpisodeIds: JSON.parse(row.provenance_episode_ids_json) as string[],
      updatedAt: row.updated_at,
    });
  }

  public upsertMentalStateSlot(input: UpsertMentalStateSlotInput): MentalStateSlotRecord {
    const catalogMeta = MENTAL_SLOT_CATALOG.find((c) => c.slotKey === input.slotKey);
    const family: MentalSlotFamily =
      input.family ??
      catalogMeta?.family ??
      (input.slotKey.startsWith('role.')
        ? 'role'
        : input.slotKey.startsWith('relationship.')
          ? 'relationship'
          : input.slotKey.startsWith('shared.')
            ? 'shared'
            : 'user');
    const format: MentalSlotFormat = input.format ?? catalogMeta?.format ?? 'text';
    const modeAffinity: MemoryModeAffinity =
      input.modeAffinity ?? catalogMeta?.defaultModeAffinity ?? 'companion';
    const characterId = input.characterId ?? 'neeko';
    const epistemicKind: EpistemicKind = input.epistemicKind ?? 'observation';
    const confidence = Math.max(0, Math.min(1, input.confidence ?? 0.85));
    const updatedAt = input.updatedAt ?? this.clock.nowIso();

    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const existingRow = this.prepareCached(
        'SELECT * FROM mental_state_slots WHERE character_id = ? AND slot_key = ?',
      ).get(characterId, input.slotKey) as
        | Parameters<SqliteBrainStore['mapMentalSlotRow']>[0]
        | undefined;
      // Preserve existing visibility scope when an update omits it; only a new
      // slot falls back to private:<characterId>.
      const visibilityScope =
        input.visibilityScope ??
        (existingRow ? existingRow.visibility_scope : `private:${characterId}`);

      // Honour explicit real evidenceSessionCount updates (fixes MAX() deadlock on
      // recomputed/downgraded session counts, R06).
      const evidenceSessionCount =
        input.evidenceSessionCount !== undefined
          ? Math.max(0, Math.floor(input.evidenceSessionCount))
          : existingRow
            ? existingRow.evidence_session_count
            : 1;

      const existingProvenance = existingRow
        ? (JSON.parse(existingRow.provenance_episode_ids_json) as string[])
        : [];
      // Preserve chronological append order for provenance audit trail;
      // resolveSlotEvidenceEpisodeIds reads newest-first when selecting excerpts.
      const mergedProvenance = Array.from(
        new Set([...existingProvenance, ...(input.provenanceEpisodeIds ?? [])]),
      );

      const existingTriggerCues = existingRow?.trigger_cues_json
        ? (JSON.parse(existingRow.trigger_cues_json) as string[])
        : [];
      // Explicit triggerCues replace stale cues (W02 supersede); omitted preserves existing.
      const mergedTriggerCues = Array.from(
        new Set(
          (input.triggerCues !== undefined ? input.triggerCues : existingTriggerCues)
            .map((c) => c.trim())
            .filter((c) => c.length > 0),
        ),
      ).slice(0, 24);

      const items = input.items
        ? [...input.items]
        : existingRow
          ? (JSON.parse(existingRow.items_json) as MentalSlotItem[])
          : [];

      this.prepareCached(
        `INSERT INTO mental_state_slots (
          slot_key, family, format, summary_text, items_json,
          epistemic_kind, confidence, evidence_session_count,
          mode_affinity, character_id, visibility_scope, trigger_cues_json,
          provenance_episode_ids_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(character_id, slot_key) DO UPDATE SET
          family = excluded.family,
          format = excluded.format,
          summary_text = excluded.summary_text,
          items_json = excluded.items_json,
          epistemic_kind = excluded.epistemic_kind,
          confidence = excluded.confidence,
          evidence_session_count = excluded.evidence_session_count,
          mode_affinity = excluded.mode_affinity,
          visibility_scope = excluded.visibility_scope,
          trigger_cues_json = excluded.trigger_cues_json,
          provenance_episode_ids_json = excluded.provenance_episode_ids_json,
          updated_at = excluded.updated_at`,
      ).run(
        input.slotKey,
        family,
        format,
        input.summaryText,
        JSON.stringify(items),
        epistemicKind,
        confidence,
        evidenceSessionCount,
        modeAffinity,
        characterId,
        visibilityScope,
        JSON.stringify(mergedTriggerCues),
        JSON.stringify(mergedProvenance),
        updatedAt,
      );

      this.mentalSlotsRevision += 1;

      const saved = this.prepareCached(
        'SELECT * FROM mental_state_slots WHERE character_id = ? AND slot_key = ?',
      ).get(characterId, input.slotKey) as Parameters<SqliteBrainStore['mapMentalSlotRow']>[0];
      return this.mapMentalSlotRow(saved);
    });
  }

  public listMentalStateSlots(
    characterId = 'neeko',
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSlotRecord[] {
    if (options?.allowedVisibilityScopes) {
      if (options.allowedVisibilityScopes.length === 0) return [];
      const rows = this.prepareCached(
        `SELECT * FROM mental_state_slots
         WHERE character_id = ?
           AND visibility_scope IN (SELECT value FROM json_each(?))
         ORDER BY family ASC, slot_key ASC, id ASC`,
      ).all(characterId, JSON.stringify(options.allowedVisibilityScopes)) as Array<
        Parameters<SqliteBrainStore['mapMentalSlotRow']>[0]
      >;
      return rows.map((row) => this.mapMentalSlotRow(row));
    }

    const rows = this.prepareCached(
      `SELECT * FROM mental_state_slots
       WHERE character_id = ?
       ORDER BY family ASC, slot_key ASC, id ASC`,
    ).all(characterId) as Array<Parameters<SqliteBrainStore['mapMentalSlotRow']>[0]>;
    return rows.map((row) => this.mapMentalSlotRow(row));
  }

  public getMentalStateSlotById(slotId: number): MentalStateSlotRecord | null {
    const row = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(
      slotId,
    ) as Parameters<SqliteBrainStore['mapMentalSlotRow']>[0] | undefined;
    return row ? this.mapMentalSlotRow(row) : null;
  }

  public getMentalStateSnapshot(
    characterId = 'neeko',
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSnapshot {
    return {
      characterId,
      alreadyInjectedKernel: ['CORE.md', 'user_rules.md'],
      transientMoodDecoupled: true,
      slots: this.listMentalStateSlots(characterId, options),
      generatedAt: this.clock.nowIso(),
    };
  }

  public decayHypothesisConfidenceBySlot(
    slotId: number,
    nextConfidence = 0.2,
  ): MentalStateSlotRecord | null {
    const nowIso = this.clock.nowIso();
    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      const row = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(
        slotId,
      ) as Parameters<SqliteBrainStore['mapMentalSlotRow']>[0] | undefined;
      if (!row) return null;

      const clamped = Math.max(0.05, Math.min(1, nextConfidence));
      const existingItems = JSON.parse(row.items_json) as MentalSlotItem[];
      const decayedItems = existingItems.map((item) =>
        item.epistemicKind === 'hypothesis'
          ? { ...item, confidence: Math.min(item.confidence, clamped), updatedAt: nowIso }
          : item,
      );

      db.prepare(
        `UPDATE mental_state_slots
         SET confidence = ?, items_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        row.epistemic_kind === 'hypothesis' ? Math.min(row.confidence, clamped) : row.confidence,
        JSON.stringify(decayedItems),
        nowIso,
        slotId,
      );

      this.mentalSlotsRevision += 1;

      const updated = this.prepareCached('SELECT * FROM mental_state_slots WHERE id = ?').get(
        slotId,
      ) as Parameters<SqliteBrainStore['mapMentalSlotRow']>[0];
      return this.mapMentalSlotRow(updated);
    });
  }

  // ---------------------------------------------------------------------------
  // Agent Sessions & Daily USD Usage (v8 Fast-Path CRUD)
  // ---------------------------------------------------------------------------

  private mapAgentSessionRow(row: {
    session_id: string;
    job_id: string | null;
    request_id: string;
    host_id: string;
    mode: string;
    status: string;
    title: string;
    summary: string;
    worktree_path: string | null;
    approval_id: string | null;
    cost_usd_micros: number;
    budget_usd_micros: number | null;
    input_tokens: number;
    output_tokens: number;
    artifact_refs_json: string;
    error_message: string | null;
    created_at: string;
    updated_at: string;
    ended_at: string | null;
  }): AgentSessionRecord {
    const artifactRefs = row.artifact_refs_json
      ? (JSON.parse(row.artifact_refs_json) as RemoteTaskArtifactRef[])
      : [];
    return {
      sessionId: row.session_id,
      jobId: row.job_id,
      requestId: row.request_id,
      hostId: row.host_id,
      mode: row.mode as AgentSessionMode,
      status: row.status as AgentSessionStatus,
      title: row.title,
      summary: row.summary,
      worktreePath: row.worktree_path,
      approvalId: row.approval_id,
      costUsdMicros: row.cost_usd_micros,
      budgetUsdMicros: row.budget_usd_micros,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      artifactRefs,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      endedAt: row.ended_at,
    };
  }

  public upsertAgentSession(record: AgentSessionRecord): AgentSessionRecord {
    const validated = AgentSessionRecordSchema.parse(record);
    const db = this.getDb();
    const activeLeaseId = this.assertActiveLease(db);
    if (validated.jobId) {
      this.assertRemoteTaskLeaseIfExists(db, validated.jobId, activeLeaseId);
    }
    this.prepareCached(
      `INSERT INTO agent_sessions (
        session_id, job_id, request_id, host_id, mode, status,
        title, summary, worktree_path, approval_id,
        cost_usd_micros, budget_usd_micros, input_tokens, output_tokens,
        artifact_refs_json, error_message, created_at, updated_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        job_id = excluded.job_id,
        request_id = excluded.request_id,
        host_id = excluded.host_id,
        mode = excluded.mode,
        status = excluded.status,
        title = excluded.title,
        summary = excluded.summary,
        worktree_path = excluded.worktree_path,
        approval_id = excluded.approval_id,
        cost_usd_micros = excluded.cost_usd_micros,
        budget_usd_micros = excluded.budget_usd_micros,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        artifact_refs_json = excluded.artifact_refs_json,
        error_message = excluded.error_message,
        updated_at = excluded.updated_at,
        ended_at = excluded.ended_at`,
    ).run(
      validated.sessionId,
      validated.jobId,
      validated.requestId,
      validated.hostId,
      validated.mode,
      validated.status,
      validated.title,
      validated.summary,
      validated.worktreePath,
      validated.approvalId,
      validated.costUsdMicros,
      validated.budgetUsdMicros,
      validated.inputTokens,
      validated.outputTokens,
      JSON.stringify(validated.artifactRefs),
      validated.errorMessage,
      validated.createdAt,
      validated.updatedAt,
      validated.endedAt,
    );

    // INSERT ... ON CONFLICT writes every column from `validated`, so returning
    // it directly avoids a redundant round-trip SELECT on the <2ms submit path.
    return validated;
  }

  public getAgentSession(sessionId: string): AgentSessionRecord | null {
    const row = this.prepareCached('SELECT * FROM agent_sessions WHERE session_id = ?').get(
      sessionId,
    ) as Parameters<SqliteBrainStore['mapAgentSessionRow']>[0] | undefined;
    return row ? this.mapAgentSessionRow(row) : null;
  }

  public getAgentSessionByJobId(jobId: string): AgentSessionRecord | null {
    const row = this.prepareCached(
      'SELECT * FROM agent_sessions WHERE job_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1',
    ).get(jobId) as Parameters<SqliteBrainStore['mapAgentSessionRow']>[0] | undefined;
    return row ? this.mapAgentSessionRow(row) : null;
  }

  public listAgentSessions(options?: {
    readonly statuses?: readonly AgentSessionStatus[];
    readonly limit?: number;
  }): AgentSessionRecord[] {
    const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
    if (options?.statuses) {
      if (options.statuses.length === 0) return [];
      const rows = this.prepareCached(
        `SELECT * FROM agent_sessions
         WHERE status IN (SELECT value FROM json_each(?))
         ORDER BY updated_at DESC, rowid DESC
         LIMIT ?`,
      ).all(JSON.stringify(options.statuses), limit) as Array<
        Parameters<SqliteBrainStore['mapAgentSessionRow']>[0]
      >;
      return rows.map((row) => this.mapAgentSessionRow(row));
    }

    const rows = this.prepareCached(
      `SELECT * FROM agent_sessions
       ORDER BY updated_at DESC, rowid DESC
       LIMIT ?`,
    ).all(limit) as Array<Parameters<SqliteBrainStore['mapAgentSessionRow']>[0]>;
    return rows.map((row) => this.mapAgentSessionRow(row));
  }

  public updateAgentSessionFastPath(
    sessionId: string,
    patch: AgentSessionFastPathPatch,
  ): AgentSessionRecord | null {
    const db = this.getDb();
    const activeLeaseId = this.assertActiveLease(db);
    const row = this.prepareCached('SELECT * FROM agent_sessions WHERE session_id = ?').get(
      sessionId,
    ) as Parameters<SqliteBrainStore['mapAgentSessionRow']>[0] | undefined;
    if (!row) return null;

    const existing = this.mapAgentSessionRow(row);
    if (existing.jobId) {
      this.assertRemoteTaskLeaseIfExists(db, existing.jobId, activeLeaseId);
    }
    if (isTerminalAgentSessionStatus(existing.status)) {
      return existing;
    }

    const nextStatus = patch.status ?? existing.status;
    const nextUpdatedAt = patch.updatedAt ?? this.clock.nowIso();
    const nextSummary = patch.summary !== undefined ? patch.summary : existing.summary;
    const nextWorktreePath =
      patch.worktreePath !== undefined ? patch.worktreePath : existing.worktreePath;
    const nextApprovalId = patch.approvalId !== undefined ? patch.approvalId : existing.approvalId;
    const nextCostUsdMicros =
      patch.costUsdMicros !== undefined
        ? Number.isFinite(patch.costUsdMicros)
          ? Math.max(0, Math.floor(patch.costUsdMicros))
          : 0
        : existing.costUsdMicros;
    const nextInputTokens =
      patch.inputTokens !== undefined
        ? Number.isFinite(patch.inputTokens)
          ? Math.max(0, Math.floor(patch.inputTokens))
          : 0
        : existing.inputTokens;
    const nextOutputTokens =
      patch.outputTokens !== undefined
        ? Number.isFinite(patch.outputTokens)
          ? Math.max(0, Math.floor(patch.outputTokens))
          : 0
        : existing.outputTokens;
    const nextArtifactRefs =
      patch.artifactRefs !== undefined ? [...patch.artifactRefs] : existing.artifactRefs;
    const nextArtifactRefsJson =
      patch.artifactRefs !== undefined ? JSON.stringify(nextArtifactRefs) : row.artifact_refs_json;
    const nextErrorMessage =
      patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage;
    const nextEndedAt =
      patch.endedAt !== undefined
        ? patch.endedAt
        : isTerminalAgentSessionStatus(nextStatus)
          ? (existing.endedAt ?? nextUpdatedAt)
          : existing.endedAt;

    this.prepareCached(
      `UPDATE agent_sessions
       SET status = ?,
           summary = ?,
           worktree_path = ?,
           approval_id = ?,
           cost_usd_micros = ?,
           input_tokens = ?,
           output_tokens = ?,
           artifact_refs_json = ?,
           error_message = ?,
           updated_at = ?,
           ended_at = ?
       WHERE session_id = ?`,
    ).run(
      nextStatus,
      nextSummary,
      nextWorktreePath,
      nextApprovalId,
      nextCostUsdMicros,
      nextInputTokens,
      nextOutputTokens,
      nextArtifactRefsJson,
      nextErrorMessage,
      nextUpdatedAt,
      nextEndedAt,
      sessionId,
    );

    return {
      ...existing,
      status: nextStatus,
      summary: nextSummary,
      worktreePath: nextWorktreePath,
      approvalId: nextApprovalId,
      costUsdMicros: nextCostUsdMicros,
      inputTokens: nextInputTokens,
      outputTokens: nextOutputTokens,
      artifactRefs: nextArtifactRefs,
      errorMessage: nextErrorMessage,
      updatedAt: nextUpdatedAt,
      endedAt: nextEndedAt,
    };
  }

  public getDailyUsdUsage(dateStr: string): DailyUsdUsage {
    const row = this.prepareCached(
      'SELECT date_str, cost_usd_micros, requests FROM daily_usd_usage WHERE date_str = ?',
    ).get(dateStr) as
      | { date_str: string; cost_usd_micros: number; requests: number }
      | undefined;

    if (!row) {
      return {
        dateStr,
        costUsdMicros: 0,
        requests: 0,
      };
    }

    return {
      dateStr: row.date_str,
      costUsdMicros: row.cost_usd_micros,
      requests: row.requests,
    };
  }

  private incrementDailyUsd(dateStr: string, delta: number): void {
    this.prepareCached(
      `INSERT INTO daily_usd_usage (date_str, cost_usd_micros, requests, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(date_str) DO UPDATE SET
         cost_usd_micros = daily_usd_usage.cost_usd_micros + excluded.cost_usd_micros,
         requests = daily_usd_usage.requests + 1,
         updated_at = excluded.updated_at`,
    ).run(dateStr, delta, this.clock.nowIso());
  }

  public addDailyUsdUsage(dateStr: string, deltaCostUsdMicros: number): DailyUsdUsage {
    const delta = Number.isFinite(deltaCostUsdMicros)
      ? Math.max(0, Math.floor(deltaCostUsdMicros))
      : 0;

    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      this.incrementDailyUsd(dateStr, delta);

      const row = this.prepareCached(
        'SELECT date_str, cost_usd_micros, requests FROM daily_usd_usage WHERE date_str = ?',
      ).get(dateStr) as { date_str: string; cost_usd_micros: number; requests: number };

      return {
        dateStr: row.date_str,
        costUsdMicros: row.cost_usd_micros,
        requests: row.requests,
      };
    });
  }

  public upsertExternalAsyncJob(record: StoredExternalAsyncJob): void {
    this.assertActiveLease(this.getDb());
    this.prepareCached(
      `INSERT INTO external_async_jobs (
         job_id, driver_id, phase, provider_task_id, region,
         payload_json, result_json, attempts, next_poll_at_ms,
         created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         driver_id = excluded.driver_id,
         phase = excluded.phase,
         provider_task_id = excluded.provider_task_id,
         region = excluded.region,
         payload_json = excluded.payload_json,
         result_json = excluded.result_json,
         attempts = excluded.attempts,
         next_poll_at_ms = excluded.next_poll_at_ms,
         updated_at = excluded.updated_at`,
    ).run(
      record.jobId,
      record.driverId,
      record.phase,
      record.providerTaskId,
      record.region,
      record.payloadJson,
      record.resultJson,
      record.attempts,
      record.nextPollAtMs,
      record.createdAt,
      record.updatedAt,
    );
  }

  public getExternalAsyncJob(jobId: string): StoredExternalAsyncJob | null {
    const row = this.prepareCached(
      `SELECT job_id, driver_id, phase, provider_task_id, region,
              payload_json, result_json, attempts, next_poll_at_ms,
              created_at, updated_at
       FROM external_async_jobs
       WHERE job_id = ?`,
    ).get(jobId) as
      | {
          job_id: string;
          driver_id: string;
          phase: ExternalAsyncJobPhase;
          provider_task_id: string | null;
          region: string | null;
          payload_json: string;
          result_json: string | null;
          attempts: number;
          next_poll_at_ms: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      jobId: row.job_id,
      driverId: row.driver_id,
      phase: row.phase,
      providerTaskId: row.provider_task_id,
      region: row.region,
      payloadJson: row.payload_json,
      resultJson: row.result_json,
      attempts: row.attempts,
      nextPollAtMs: row.next_poll_at_ms,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public listActiveExternalAsyncJobs(driverId: string): StoredExternalAsyncJob[] {
    const rows = this.prepareCached(
      `SELECT job_id, driver_id, phase, provider_task_id, region,
              payload_json, result_json, attempts, next_poll_at_ms,
              created_at, updated_at
       FROM external_async_jobs
       WHERE driver_id = ? AND phase IN ('creating', 'polling')
       ORDER BY created_at ASC, rowid ASC`,
    ).all(driverId) as Array<{
      job_id: string;
      driver_id: string;
      phase: ExternalAsyncJobPhase;
      provider_task_id: string | null;
      region: string | null;
      payload_json: string;
      result_json: string | null;
      attempts: number;
      next_poll_at_ms: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      jobId: row.job_id,
      driverId: row.driver_id,
      phase: row.phase,
      providerTaskId: row.provider_task_id,
      region: row.region,
      payloadJson: row.payload_json,
      resultJson: row.result_json,
      attempts: row.attempts,
      nextPollAtMs: row.next_poll_at_ms,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  public getDailyMediaUsage(dateStr: string, mediaKind: string): DailyMediaUsage {
    const row = this.prepareCached(
      `SELECT date_str, media_kind, seconds, count, cost_usd_micros
       FROM daily_media_usage
       WHERE date_str = ? AND media_kind = ?`,
    ).get(dateStr, mediaKind) as
      | {
          date_str: string;
          media_kind: string;
          seconds: number;
          count: number;
          cost_usd_micros: number;
        }
      | undefined;
    if (!row) {
      return {
        dateStr,
        mediaKind,
        seconds: 0,
        count: 0,
        costUsdMicros: 0,
      };
    }
    return {
      dateStr: row.date_str,
      mediaKind: row.media_kind,
      seconds: row.seconds,
      count: row.count,
      costUsdMicros: row.cost_usd_micros,
    };
  }

  public addDailyMediaUsage(
    dateStr: string,
    mediaKind: string,
    delta: { readonly seconds: number; readonly count: number; readonly costUsdMicros?: number },
  ): DailyMediaUsage {
    const addSeconds = Number.isFinite(delta.seconds) ? Math.max(0, Math.floor(delta.seconds)) : 0;
    const addCount = Number.isFinite(delta.count) ? Math.max(0, Math.floor(delta.count)) : 0;
    const addCost =
      delta.costUsdMicros !== undefined && Number.isFinite(delta.costUsdMicros)
        ? Math.max(0, Math.floor(delta.costUsdMicros))
        : 0;
    const nowIso = this.clock.nowIso();

    return this.runInTransaction((db) => {
      this.assertActiveLease(db);
      this.prepareCached(
        `INSERT INTO daily_media_usage (
           date_str, media_kind, seconds, count, cost_usd_micros, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(date_str, media_kind) DO UPDATE SET
           seconds = daily_media_usage.seconds + excluded.seconds,
           count = daily_media_usage.count + excluded.count,
           cost_usd_micros = daily_media_usage.cost_usd_micros + excluded.cost_usd_micros,
           updated_at = excluded.updated_at`,
      ).run(dateStr, mediaKind, addSeconds, addCount, addCost, nowIso);
      if (addCost > 0) {
        this.incrementDailyUsd(dateStr, addCost);
      }
      return this.getDailyMediaUsage(dateStr, mediaKind);
    });
  }
}
