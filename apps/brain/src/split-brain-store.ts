import path from 'node:path';
import {
  DREAMING_PROVENANCE_AUDIT_META_KEY,
  MENTION_COOLDOWNS_META_KEY,
  MIGRATED_FROM_BRAIN_V7_KEY,
  SPECULATIVE_WORKING_SELF_STATE_KEY,
  USER_NOTES_FTS_VERSIONS_KEY,
  SqliteMemoryRepository,
  migrateFromBrainV7,
  type BrainMigrationResult,
} from '@neeko/memory';
import {
  systemClock,
  type ActiveCallInvite,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type ApprovalStatus,
  type Clock,
  type EpisodeRecord,
  type InboxEvent,
  type MentalStateSlotRecord,
  type MentalStateSnapshot,
  type OutboxMessage,
  type RemoteTask,
  type RoomAmbientState,
  type Timer,
} from '@neeko/protocol';
import {
  SqliteBrainStore,
  type AgentSessionFastPathPatch,
  type AppendEpisodeInput,
  type BrainStore,
  type ConversationTurn,
  type DailyMediaUsage,
  type DailyTokenUsage,
  type DailyUsdUsage,
  type StoredExternalAsyncJob,
  type EpisodeQueryOptions,
  type FiredTimerResult,
  type SqlitePragmaInfo,
  type StoredApprovalRecord,
  type StoredInboxEvent,
  type StoredInboxStatus,
  type UpsertMentalStateSlotInput,
  type UserNoteFtsHit,
} from './brain-store.js';

// -----------------------------------------------------------------------------
// system_state routing (M3.1)
//
// Memory-engine state lives in `<data>/memory/memory.sqlite` (`memory_meta`),
// while Brain control-plane state stays in `<data>/brain/brain.sqlite`
// (`system_state`). The default route is `brain` so any new core key is safe;
// only explicit memory-engine keys/prefixes are sent to the memory repository.
// Prefix matching mirrors `isMemoryCursorKey()` in
// `packages/memory/src/storage/migrate-from-brain.ts` so migrated cursors and
// subsequent reads/writes land in the same store.
// -----------------------------------------------------------------------------

export const MEMORY_SYSTEM_STATE_KEYS: ReadonlySet<string> = new Set([
  'dreaming_state',
  'dreaming_state_v2',
  'mindmem_cursor',
  'memory_cursor',
  'migrated_from_brain_at',
  DREAMING_PROVENANCE_AUDIT_META_KEY,
  MENTION_COOLDOWNS_META_KEY,
  MIGRATED_FROM_BRAIN_V7_KEY,
  SPECULATIVE_WORKING_SELF_STATE_KEY,
  USER_NOTES_FTS_VERSIONS_KEY,
]);

/**
 * Core/control-plane keys that MUST stay in `brain.sqlite`. Default routing
 * already sends them to brain.sqlite; keeping the list explicit documents the
 * split and lets tests assert no drift (including `self_evo:*` prefix keys).
 */
export const BRAIN_SYSTEM_STATE_KEYS: ReadonlySet<string> = new Set([
  'ambient_state',
  'active_call_invite',
  'daily_token_budget',
  'last_owner_interaction_at',
  'injection_lock_until_ms',
  'call_cooldown_until',
  'projection_room_ambient_owner',
  'milestone_narration_keys',
  'self_evo:runs',
  'self_evo:last_failure_at',
]);

const MEMORY_SYSTEM_STATE_KEY_PATTERN =
  /^(?:memory[.:_]|dreaming[.:_]|mindmem[.:_]|mind_|user_notes_fts)/i;

export type SystemStateStorage = 'brain' | 'memory';

export function isMemorySystemStateKey(key: string): boolean {
  return MEMORY_SYSTEM_STATE_KEYS.has(key) || MEMORY_SYSTEM_STATE_KEY_PATTERN.test(key);
}

export function resolveSystemStateTarget(key: string): SystemStateStorage {
  return isMemorySystemStateKey(key) ? 'memory' : 'brain';
}

// -----------------------------------------------------------------------------
// SplitBrainStore
// -----------------------------------------------------------------------------

export interface SplitBrainStoreOptions {
  readonly timezone?: string;
  /** Core/control-plane SQLite (`<dataRoot>/brain/brain.sqlite`). */
  readonly brainDbPath?: string;
  /** Independent memory SQLite (`<dataRoot>/memory/memory.sqlite`). */
  readonly memoryDbPath?: string;
  /** Convenience: derives the standard brain/ + memory/ paths under dataRoot. */
  readonly dataRoot?: string;
  readonly clock?: Clock;
  /**
   * First-start migration of legacy brain.sqlite memory tables into memory.sqlite.
   * Defaults to true. Runs only after the core brain.sqlite schema is initialized.
   */
  readonly autoMigrateFromBrain?: boolean;
}

export interface SplitBrainStorePaths {
  readonly brainDbPath: string;
  readonly memoryDbPath: string;
}

function resolveSplitPaths(options: SplitBrainStoreOptions): SplitBrainStorePaths {
  if (options.brainDbPath !== undefined || options.memoryDbPath !== undefined) {
    if (!options.brainDbPath || !options.memoryDbPath) {
      throw new Error(
        'SplitBrainStore requires both brainDbPath and memoryDbPath (or pass dataRoot)',
      );
    }
    return { brainDbPath: options.brainDbPath, memoryDbPath: options.memoryDbPath };
  }
  const dataRoot = options.dataRoot ?? path.resolve('data');
  return {
    brainDbPath: path.join(dataRoot, 'brain', 'brain.sqlite'),
    memoryDbPath: path.join(dataRoot, 'memory', 'memory.sqlite'),
  };
}

/**
 * M3.1 production store adapter: keeps core/control-plane tables in
 * `brain.sqlite` via SqliteBrainStore, while episodes, mental state slots,
 * user-notes FTS and memory-engine system_state keys live in the independent
 * `memory.sqlite` owned by `@neeko/memory` SqliteMemoryRepository.
 */
export class SplitBrainStore implements BrainStore {
  private readonly core: SqliteBrainStore;
  private readonly memory: SqliteMemoryRepository;
  private readonly brainDbPath: string;
  private readonly memoryDbPath: string;
  private readonly clock: Clock;
  private readonly autoMigrateFromBrain: boolean;
  private readonly paths: SplitBrainStorePaths;
  private initialized = false;
  private migrationResult: BrainMigrationResult | null = null;

  constructor(options: SplitBrainStoreOptions = {}) {
    this.paths = resolveSplitPaths(options);
    this.brainDbPath = this.paths.brainDbPath;
    this.memoryDbPath = this.paths.memoryDbPath;
    this.clock = options.clock ?? systemClock;
    this.autoMigrateFromBrain = options.autoMigrateFromBrain !== false;

    this.core = new SqliteBrainStore({
      dbPath: this.brainDbPath,
      timezone: options.timezone,
      clock: this.clock,
    });
    // Migration is invoked explicitly in init() after core init so the startup
    // layer can log the package's migration summary (repository.init() discards it).
    this.memory = new SqliteMemoryRepository({
      dbPath: this.memoryDbPath,
      brainDbPath: this.brainDbPath,
      autoMigrateFromBrain: false,
      clock: this.clock,
    });
  }

  // ---------------------------------------------------------------------------
  // Lifecycle & introspection
  // ---------------------------------------------------------------------------

  public init(): void {
    if (this.initialized) return;
    this.migrationResult = null;
    try {
      // Core schema/migrations first: legacy brain.sqlite tables exist before
      // memory migration reads them (cold backup stays read-only/untouched).
      this.core.init();
      this.memory.init();
      if (this.autoMigrateFromBrain) {
        this.migrationResult = migrateFromBrainV7({
          brainDbPath: this.brainDbPath,
          memoryDbPath: this.memoryDbPath,
          repository: this.memory,
          clock: this.clock,
        });
      }
    } catch (err) {
      try {
        this.memory.close();
      } catch {
        // ignore cleanup failure; preserve original error
      }
      try {
        this.core.close();
      } catch {
        // ignore cleanup failure; preserve original error
      }
      throw err;
    }
    this.initialized = true;
  }

  public close(): void {
    try {
      this.memory.close();
    } finally {
      this.core.close();
      this.initialized = false;
    }
  }

  public getCoreStore(): SqliteBrainStore {
    return this.core;
  }

  public getMemoryRepository(): SqliteMemoryRepository {
    return this.memory;
  }

  public getPaths(): SplitBrainStorePaths {
    return this.paths;
  }

  /** Summary produced by the most recent init(); null before init or if disabled. */
  public getMigrationResult(): BrainMigrationResult | null {
    return this.migrationResult;
  }

  public inspectPragmas(): SqlitePragmaInfo {
    return this.core.inspectPragmas();
  }

  // ---------------------------------------------------------------------------
  // Core / control-plane delegation (brain.sqlite)
  // ---------------------------------------------------------------------------

  public acquireLease(ownerPid: string, ttlMs: number): string | null {
    return this.core.acquireLease(ownerPid, ttlMs);
  }

  public renewLease(leaseId: string, ttlMs: number): boolean {
    return this.core.renewLease(leaseId, ttlMs);
  }

  public releaseLease(leaseId: string): void {
    this.core.releaseLease(leaseId);
  }

  public getRemoteTaskLease(
    ...args: Parameters<SqliteBrainStore['getRemoteTaskLease']>
  ): ReturnType<SqliteBrainStore['getRemoteTaskLease']> {
    return this.core.getRemoteTaskLease(...args);
  }

  public claimRemoteTaskLease(
    ...args: Parameters<SqliteBrainStore['claimRemoteTaskLease']>
  ): ReturnType<SqliteBrainStore['claimRemoteTaskLease']> {
    return this.core.claimRemoteTaskLease(...args);
  }

  public claimActiveRemoteTaskLeases(
    ...args: Parameters<SqliteBrainStore['claimActiveRemoteTaskLeases']>
  ): ReturnType<SqliteBrainStore['claimActiveRemoteTaskLeases']> {
    return this.core.claimActiveRemoteTaskLeases(...args);
  }

  public renewRemoteTaskLeases(
    ...args: Parameters<SqliteBrainStore['renewRemoteTaskLeases']>
  ): ReturnType<SqliteBrainStore['renewRemoteTaskLeases']> {
    return this.core.renewRemoteTaskLeases(...args);
  }

  public enqueueEvent(event: InboxEvent, availableAtIso?: string): { inserted: boolean } {
    return this.core.enqueueEvent(event, availableAtIso);
  }

  public claimPendingEvents(leaseId: string, limit: number): StoredInboxEvent[] {
    return this.core.claimPendingEvents(leaseId, limit);
  }

  public completeEvent(eventId: string, leaseId: string): void {
    this.core.completeEvent(eventId, leaseId);
  }

  public cancelPendingEvent(eventId: string): boolean {
    return this.core.cancelPendingEvent(eventId);
  }

  public requeueEventAfterLeaseLoss(
    eventId: string,
    leaseId: string,
    errorMessage: string,
  ): boolean {
    return this.core.requeueEventAfterLeaseLoss(eventId, leaseId, errorMessage);
  }

  public retryOrDeadLetterEvent(
    eventId: string,
    leaseId: string,
    errorMessage: string,
    maxAttempts: number,
    backoffMs: number,
  ): { deadLettered: boolean; attempts: number } {
    return this.core.retryOrDeadLetterEvent(
      eventId,
      leaseId,
      errorMessage,
      maxAttempts,
      backoffMs,
    );
  }

  public reclaimExpiredProcessingEvents(): number {
    return this.core.reclaimExpiredProcessingEvents();
  }

  public getEventStatus(eventId: string): StoredInboxStatus | null {
    return this.core.getEventStatus(eventId);
  }

  public listCompletedNonDreamingEvents(limit?: number): StoredInboxEvent[] {
    return this.core.listCompletedNonDreamingEvents(limit);
  }

  public markInboxEventTainted(eventId: string): void {
    this.core.markInboxEventTainted(eventId);
  }

  public upsertTimer(timer: Timer): void {
    this.core.upsertTimer(timer);
  }

  public getTimer(timerId: string): Timer | null {
    return this.core.getTimer(timerId);
  }

  public listTimers(): Timer[] {
    return this.core.listTimers();
  }

  public fireDueTimers(): FiredTimerResult[] {
    return this.core.fireDueTimers();
  }

  public createApproval(record: StoredApprovalRecord): void {
    this.core.createApproval(record);
  }

  public getApproval(approvalId: string): StoredApprovalRecord | null {
    return this.core.getApproval(approvalId);
  }

  public listPendingApprovals(): StoredApprovalRecord[] {
    return this.core.listPendingApprovals();
  }

  public listApprovalsByTaskProgressId(taskProgressId: string): StoredApprovalRecord[] {
    return this.core.listApprovalsByTaskProgressId(taskProgressId);
  }

  public listExecutingApprovals(): StoredApprovalRecord[] {
    return this.core.listExecutingApprovals();
  }

  public claimApprovalForExecution(approvalId: string, nowIso: string): boolean {
    return this.core.claimApprovalForExecution(approvalId, nowIso);
  }

  public rejectApprovalIfPending(approvalId: string, nowIso: string): boolean {
    return this.core.rejectApprovalIfPending(approvalId, nowIso);
  }

  public finalizeApproval(
    approvalId: string,
    status: Exclude<ApprovalStatus, 'pending' | 'executing'>,
    resolvedAt: string,
    executionSummary?: string,
    executionError?: string,
  ): StoredApprovalRecord | null {
    return this.core.finalizeApproval(
      approvalId,
      status,
      resolvedAt,
      executionSummary,
      executionError,
    );
  }

  public expireOverdueApprovals(nowIso: string): StoredApprovalRecord[] {
    return this.core.expireOverdueApprovals(nowIso);
  }

  public enqueueOutbox(
    message: OutboxMessage,
    dedupKey: string | null,
    status: 'dispatched' | 'throttled',
  ): void {
    this.core.enqueueOutbox(message, dedupKey, status);
  }

  public hasRecentOutboxDedup(dedupKey: string, sinceIso: string): boolean {
    return this.core.hasRecentOutboxDedup(dedupKey, sinceIso);
  }

  public listRecentOutbox(limit: number): OutboxMessage[] {
    return this.core.listRecentOutbox(limit);
  }

  public getAmbientState(): RoomAmbientState | null {
    return this.core.getAmbientState();
  }

  public setAmbientState(state: RoomAmbientState): void {
    this.core.setAmbientState(state);
  }

  public getActiveCallInvite(): ActiveCallInvite | null {
    return this.core.getActiveCallInvite();
  }

  public setActiveCallInvite(invite: ActiveCallInvite | null): void {
    this.core.setActiveCallInvite(invite);
  }

  public appendConversationTurn(turn: ConversationTurn, maxRows?: number): void {
    this.core.appendConversationTurn(turn, maxRows);
  }

  public listRecentConversationTurns(limit: number): ConversationTurn[] {
    return this.core.listRecentConversationTurns(limit);
  }

  public getDailyTokenUsage(dateStr: string): DailyTokenUsage {
    return this.core.getDailyTokenUsage(dateStr);
  }

  public addDailyTokenUsage(
    dateStr: string,
    inputTokens: number,
    outputTokens: number,
  ): DailyTokenUsage {
    return this.core.addDailyTokenUsage(dateStr, inputTokens, outputTokens);
  }

  public upsertAgentSession(record: AgentSessionRecord): AgentSessionRecord {
    return this.core.upsertAgentSession(record);
  }

  public getAgentSession(sessionId: string): AgentSessionRecord | null {
    return this.core.getAgentSession(sessionId);
  }

  public getAgentSessionByJobId(jobId: string): AgentSessionRecord | null {
    return this.core.getAgentSessionByJobId(jobId);
  }

  public listAgentSessions(options?: {
    readonly statuses?: readonly AgentSessionStatus[];
    readonly limit?: number;
  }): AgentSessionRecord[] {
    return this.core.listAgentSessions(options);
  }

  public updateAgentSessionFastPath(
    sessionId: string,
    patch: AgentSessionFastPathPatch,
  ): AgentSessionRecord | null {
    return this.core.updateAgentSessionFastPath(sessionId, patch);
  }

  public getDailyUsdUsage(dateStr: string): DailyUsdUsage {
    return this.core.getDailyUsdUsage(dateStr);
  }

  public usageDate(): string {
    return this.core.usageDate();
  }

  public recordSessionUsage(...args: Parameters<SqliteBrainStore['recordSessionUsage']>): void {
    this.core.recordSessionUsage(...args);
  }

  public addDailyUsdUsage(dateStr: string, deltaCostUsdMicros: number): DailyUsdUsage {
    return this.core.addDailyUsdUsage(dateStr, deltaCostUsdMicros);
  }

  public getRemoteTask(jobId: string): RemoteTask | null {
    return this.core.getRemoteTask(jobId);
  }

  // Extra concrete-store helpers used by RemoteTaskCoordinator / RemoteTaskActionPlugin.
  // They live on SqliteBrainStore beyond the BrainStore interface; delegate for parity.
  public createRemoteTaskIdempotent(
    task: RemoteTask,
  ): { task: RemoteTask; created: boolean } {
    return this.core.createRemoteTaskIdempotent(task);
  }

  public getRemoteTaskByRequestId(requestId: string): RemoteTask | null {
    return this.core.getRemoteTaskByRequestId(requestId);
  }

  public createRemoteTaskWithSession(
    ...args: Parameters<SqliteBrainStore['createRemoteTaskWithSession']>
  ): ReturnType<SqliteBrainStore['createRemoteTaskWithSession']> {
    return this.core.createRemoteTaskWithSession(...args);
  }

  public getSubmitIntent(
    ...args: Parameters<SqliteBrainStore['getSubmitIntent']>
  ): ReturnType<SqliteBrainStore['getSubmitIntent']> {
    return this.core.getSubmitIntent(...args);
  }

  public createSubmitIntent(
    ...args: Parameters<SqliteBrainStore['createSubmitIntent']>
  ): ReturnType<SqliteBrainStore['createSubmitIntent']> {
    return this.core.createSubmitIntent(...args);
  }

  public markSubmitIntentAmbiguous(
    ...args: Parameters<SqliteBrainStore['markSubmitIntentAmbiguous']>
  ): ReturnType<SqliteBrainStore['markSubmitIntentAmbiguous']> {
    return this.core.markSubmitIntentAmbiguous(...args);
  }

  public markSubmitIntentDefinitelyNotAccepted(
    ...args: Parameters<SqliteBrainStore['markSubmitIntentDefinitelyNotAccepted']>
  ): ReturnType<SqliteBrainStore['markSubmitIntentDefinitelyNotAccepted']> {
    return this.core.markSubmitIntentDefinitelyNotAccepted(...args);
  }

  public prepareSubmitIntentNextAttempt(
    ...args: Parameters<SqliteBrainStore['prepareSubmitIntentNextAttempt']>
  ): ReturnType<SqliteBrainStore['prepareSubmitIntentNextAttempt']> {
    return this.core.prepareSubmitIntentNextAttempt(...args);
  }

  public listPendingSubmitIntents(
    ...args: Parameters<SqliteBrainStore['listPendingSubmitIntents']>
  ): ReturnType<SqliteBrainStore['listPendingSubmitIntents']> {
    return this.core.listPendingSubmitIntents(...args);
  }

  public acceptRemoteTaskSubmitIntent(
    ...args: Parameters<SqliteBrainStore['acceptRemoteTaskSubmitIntent']>
  ): ReturnType<SqliteBrainStore['acceptRemoteTaskSubmitIntent']> {
    return this.core.acceptRemoteTaskSubmitIntent(...args);
  }

  public transitionRemoteTaskStatus(
    ...args: Parameters<SqliteBrainStore['transitionRemoteTaskStatus']>
  ): ReturnType<SqliteBrainStore['transitionRemoteTaskStatus']> {
    return this.core.transitionRemoteTaskStatus(...args);
  }

  public transitionRemoteTaskToWaitingApproval(
    ...args: Parameters<SqliteBrainStore['transitionRemoteTaskToWaitingApproval']>
  ): ReturnType<SqliteBrainStore['transitionRemoteTaskToWaitingApproval']> {
    return this.core.transitionRemoteTaskToWaitingApproval(...args);
  }

  public listActiveRemoteTasks(): RemoteTask[] {
    return this.core.listActiveRemoteTasks();
  }

  public expireStaleRemoteTasks(reason?: string): RemoteTask[] {
    return this.core.expireStaleRemoteTasks(reason);
  }

  public upsertExternalAsyncJob(record: StoredExternalAsyncJob): void {
    this.core.upsertExternalAsyncJob(record);
  }

  public getExternalAsyncJob(jobId: string): StoredExternalAsyncJob | null {
    return this.core.getExternalAsyncJob(jobId);
  }

  public listActiveExternalAsyncJobs(driverId: string): StoredExternalAsyncJob[] {
    return this.core.listActiveExternalAsyncJobs(driverId);
  }

  public getDailyMediaUsage(dateStr: string, mediaKind: string): DailyMediaUsage {
    return this.core.getDailyMediaUsage(dateStr, mediaKind);
  }

  public addDailyMediaUsage(
    dateStr: string,
    mediaKind: string,
    delta: { readonly seconds: number; readonly count: number; readonly costUsdMicros?: number },
  ): DailyMediaUsage {
    return this.core.addDailyMediaUsage(dateStr, mediaKind, delta);
  }

  // ---------------------------------------------------------------------------
  // Routed system_state
  // ---------------------------------------------------------------------------

  public getSystemState<T>(key: string): T | null {
    return resolveSystemStateTarget(key) === 'memory'
      ? this.memory.getSystemState<T>(key)
      : this.core.getSystemState<T>(key);
  }

  public hasSystemState(key: string): boolean {
    if (resolveSystemStateTarget(key) === 'memory') {
      throw new Error(`hasSystemState is not supported for memory system_state key: ${key}`);
    }
    return this.core.hasSystemState(key);
  }

  public setSystemState(key: string, value: unknown): void {
    this.core.assertWritableLease();
    if (resolveSystemStateTarget(key) === 'memory') {
      this.memory.setSystemState(key, value);
      return;
    }
    this.core.setSystemState(key, value);
  }

  public deleteSystemState(key: string): void {
    this.core.assertWritableLease();
    if (resolveSystemStateTarget(key) === 'memory') {
      this.memory.deleteSystemState(key);
      return;
    }
    this.core.deleteSystemState(key);
  }

  // ---------------------------------------------------------------------------
  // Memory delegation (memory.sqlite via @neeko/memory SqliteMemoryRepository)
  // ---------------------------------------------------------------------------

  public appendEpisode(input: AppendEpisodeInput): EpisodeRecord {
    this.core.assertWritableLease();
    return this.memory.appendEpisode(input);
  }

  public listEpisodesAfterSeq(
    afterSeq: number,
    options?: EpisodeQueryOptions,
  ): EpisodeRecord[] {
    return this.memory.listEpisodesAfterSeq(afterSeq, options);
  }

  public getEpisodesByIds(
    ids: readonly string[],
    options?: Pick<
      EpisodeQueryOptions,
      | 'excludeTainted'
      | 'excludeExternalUntrusted'
      | 'characterId'
      | 'allowedVisibilityScopes'
      | 'asOfIso'
    >,
  ): EpisodeRecord[] {
    return this.memory.getEpisodesByIds(ids, options);
  }

  public searchEpisodesFts(
    query: string,
    limit?: number,
    options?: Omit<EpisodeQueryOptions, 'limit'>,
  ): EpisodeRecord[] {
    return this.memory.searchEpisodesFts(query, limit, options);
  }

  public syncUserNoteFts(note: {
    readonly slug: string;
    readonly title: string;
    readonly summary: string;
    readonly tags: readonly string[];
    readonly content: string;
    readonly updatedAt?: string;
  }): void {
    this.core.assertWritableLease();
    this.memory.syncUserNoteFts(note);
  }

  public deleteUserNoteFts(slug: string): void {
    this.core.assertWritableLease();
    this.memory.deleteUserNoteFts(slug);
  }

  public searchUserNotesFts(query: string, limit?: number): UserNoteFtsHit[] {
    return this.memory.searchUserNotesFts(query, limit);
  }

  public upsertMentalStateSlot(input: UpsertMentalStateSlotInput): MentalStateSlotRecord {
    this.core.assertWritableLease();
    return this.memory.upsertMentalStateSlot(input);
  }

  public listMentalStateSlots(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSlotRecord[] {
    return this.memory.listMentalStateSlots(characterId, options);
  }

  public getMentalStateSlotById(slotId: number): MentalStateSlotRecord | null {
    return this.memory.getMentalStateSlotById(slotId);
  }

  public getMentalStateSnapshot(
    characterId?: string,
    options?: { readonly allowedVisibilityScopes?: readonly string[] },
  ): MentalStateSnapshot {
    return this.memory.getMentalStateSnapshot(characterId, options);
  }

  public decayHypothesisConfidenceBySlot(
    slotId: number,
    nextConfidence?: number,
  ): MentalStateSlotRecord | null {
    this.core.assertWritableLease();
    return this.memory.decayHypothesisConfidenceBySlot(slotId, nextConfidence);
  }

  public getMentalSlotsRevision(): number {
    return this.memory.getMentalSlotsRevision();
  }
}
