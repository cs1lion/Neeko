# T08 — Brain Lease Fencing & Remote Task Lease (Design / Implementation Plan)

- Task: T8 (AUD-06 + D-09 + Stage A Re-Gate §8 condition 2 remote-task lease minimum loop)
- Baseline: `e4ef09689aa5eea228088040aac416e0cc9525a7`
- Branch: `fix/t08-lease-fencing`
- Scope: Brain global `worker_lease` fencing; single-machine persisted remote-task lease in `brain.sqlite` (`user_version = 13`); additive `attempt` / `checkpointSeq` protocol echo and mcp-host persistence. No distributed lock, no `persistSnapshot()` behavior change, no submit-intent/failover behavior change (T7).

## 1. Affected Brain Business Write Points

All listed writes fail closed with `LeaseLostError` unless the Brain worker holds a live, unexpired `worker_lease` owned by the current store instance. Remote-task writes additionally require a live task lease owned by that worker and use `job_id + lease_owner + fencing_epoch` CAS inside the same transaction.

| Table | Methods requiring global lease | Additional remote-task lease / CAS |
|---|---|---|
| `timers` | `upsertTimer`, `fireDueTimers` | — |
| `deferred_approvals` | `createApproval`, `claimApprovalForExecution`, `rejectApprovalIfPending`, `finalizeApproval`, `expireOverdueApprovals` | — |
| `remote_tasks` | `createRemoteTaskIdempotent`, `transitionRemoteTaskStatus`, `createRemoteTaskWithSession`, `transitionRemoteTaskToWaitingApproval`, `expireStaleRemoteTasks` | Require `lease_owner = current worker AND lease_expires_at > now`; CAS on `fencing_epoch`; monotonic `checkpoint_seq`; reject stale `attempt`. `expires_at` remains task execution TTL only. |
| `agent_sessions` | `upsertAgentSession`, `updateAgentSessionFastPath` | Job-linked rows also require the linked remote-task lease; task/session terminal reconciliation happens in the same fenced transaction. |
| `outbox_messages` | `enqueueOutbox` | — |
| `system_state` | `setSystemState`, `deleteSystemState` (therefore `setAmbientState`, `setActiveCallInvite`) | — |
| `conversation_turns` | `appendConversationTurn` | — |
| `daily_token_usage` / `system_state(daily_token_budget)` | `addDailyTokenUsage` | — |
| `inbox_events` metadata | `markInboxEventTainted` | — |
| `episodes` / `episodes_fts` | `appendEpisode` | — |
| `user_notes_fts` | `syncUserNoteFts`, `deleteUserNoteFts` | — |
| `mental_state_slots` | `upsertMentalStateSlot`, `decayHypothesisConfidenceBySlot` | — |
| `daily_usd_usage` | `addDailyUsdUsage` | — |
| `external_async_jobs` | `upsertExternalAsyncJob` | — |
| `daily_media_usage` | `addDailyMediaUsage` | — |
| `brain.sqlite` global lease | `renewLease`, `releaseLease`, `assertActiveLeaseForOutbox` | `renewLease` only updates a still-unexpired matching lease; null lease fails closed in `assertActiveLeaseForOutbox`. |

`SplitBrainStore` delegates the memory-table writes above to `memory.sqlite`; it performs the same core lease assertion before delegation so the split store cannot bypass the core lease.

Remote-task lease primitives added to `SqliteBrainStore` / `SplitBrainStore`:

- `claimRemoteTaskLease(jobId, ttlMs?)`: claim an unowned/expired task lease with CAS and increment `fencing_epoch`.
- `claimActiveRemoteTaskLeases(ttlMs?)`: startup/recovery batch claim of active tasks whose lease is null/expired.
- `renewRemoteTaskLeases(ttlMs?)`: Brain heartbeat batch renew; updates only `lease_owner = current worker AND lease_expires_at > now`; never called from host progress callbacks.
- `getRemoteTaskLease(jobId)`: read lease metadata (owner, expiry, heartbeat, attempt, fencing epoch, checkpoint).
- `releaseLease(leaseId)`: wraps `worker_lease` delete and active `remote_tasks` lease detach in the same SQLite transaction; release failure rolls back so the global lease is not half-released. When the global Brain lease is gracefully released (including store close), active `remote_tasks` leases owned by that lease are detached (`lease_owner/lease_expires_at = NULL`) so the next Brain leaseholder can claim them through the same CAS path; terminal rows keep their historical lease metadata.
- Periodic heartbeat (`renewLeaseAndRemoteTasks`) runs `claimActiveRemoteTaskLeases()` before `renewRemoteTaskLeases()` so orphaned/expired active task leases are reclaimed without a worker restart.
- `expireStaleRemoteTasks()` requires the global Brain lease, but skips (with a warning) any expired candidate row whose task lease is orphaned, expired, or owned by another worker instead of rolling back the whole sweep; rows fenced to the active worker still expire via CAS in the same transaction.
- `transitionRemoteTaskStatus` / `transitionRemoteTaskToWaitingApproval` / `recordSessionUsage` carry optional callback fences (`expectedAttempt`, `checkpointSeq`, `checkpoint`) and reject stale attempt/older checkpoint without mutating state. Terminal rows return `applied: false` before lease ownership checks (immutable duplicate callbacks never mutate state).

## 2. Legitimate No-Lease Paths and Boundaries

The following paths intentionally do not require a Brain business-write lease. They either do not mutate business state, or they are explicit recovery/control primitives that must run before/after lease loss. None weakens runtime `assertActiveLeaseForOutbox` or the fail-closed write checks above.

1. **Schema / startup initialization**: `SqliteBrainStore.init()` schema creation and `SplitBrainStore.init()` legacy migration run before `acquireLease` in `AlwaysOnBrain.start()`. They only create/migrate schema; they do not call credential/business write methods.
2. **Lease lifecycle and queue recovery**: `acquireLease`, `renewLease`, `releaseLease`; `requeueEventAfterLeaseLoss` must work after lease loss to return a claimed event to `pending`; `reclaimExpiredProcessingEvents` is a startup queue recovery primitive called immediately after a new worker acquires the lease.
3. **Inbox ingress / cancellation control**: `enqueueEvent` and `cancelPendingEvent` accept/cancel queue work without producing outbox, approval, remote-task, memory, session or budget side effects. Gateway input remains accepted during a worker handover; only an active lease owner can execute the work.
4. **Read-only paths**: all `get*` / `list*` / `search*` / `has*` / `inspect*` queries, `usageDate`, `getMentalSlotsRevision`, `getTimer`, `listTimers`, `listActiveRemoteTasks`, `getRemoteTaskLease`, `getAgentSession*`, etc. No writes.
5. **Pure offline / unit-test setup**: standalone stores used by pure store/unit tests or offline benchmarks may be driven directly only when a test explicitly supplies/acquires its own lease in setup; production paths never disable the guard. `memreal-bench-kit` and tests that need direct writes are adapted by acquiring an explicit test-scoped lease, not by adding a production bypass switch.
6. **Explicit-lease offline CLI / eval scripts**: `scripts/import-chat-history.ts stage`, `scripts/seed-mindmem-dev.ts`, `scripts/eval-memory-l2.ts`, and `scripts/eval-memory-l3.ts` acquire an explicit lease through `SqliteBrainStore.acquireLease(...)` before any store write (and release it in `finally` where the store is file-backed). If a live online Brain already holds `worker_lease`, the CLI prints `在线 Brain 正在运行，请停机后重试` and exits non-zero before initializing `FileMemoryStore` or writing task progress/approvals. These paths use the same single-lease rule as production: explicit lease or exit; there is no global bypass switch.
7. **Standalone `@neeko/memory` CLI/eval tools**: direct `SqliteMemoryRepository` usage outside the Brain worker has no Brain `worker_lease`; this does not pass through `SqliteBrainStore`/`SplitBrainStore` runtime writes and is not a Brain worker business write.
8. **Explicitly out of T8**: `persistSnapshot()` failure semantics belong to T7; `submitTask()` pre-persist intent and ambiguous-timeout host failover belong to T7; mcp-host receives no lease or distributed lock. **F6 boundary**: `reconcileOnStartup` relies on `>=` same-seq convergence for monotonic `checkpointSeq`; T8 intentionally does not modify `apps/mcp-host/src/job-manager.ts` for this boundary (owned by T7 / later integration).

## 3. Event-Loop Block Beyond Lease TTL — Recovery Without Duplicate Outbox

1. A worker claims an inbox event with `lease_id = L` and enters `handleEvent`.
2. The event loop blocks synchronously/awaits longer than the lease TTL. The heartbeat interval callback cannot run, so `worker_lease.expires_at <= now` becomes true naturally in SQLite.
3. When execution resumes, any guarded write first checks `worker_lease` inside the transaction (`lease_id = L` and `expires_at > now`) and fails with `LeaseLostError`. `assertActiveLeaseForOutbox` also fails closed if the local lease id has been cleared. No outbox row is written by the stale worker after expiry.
4. If the heartbeat callback runs after expiry, `renewLease` returns `false` because of `expires_at > now`; `AlwaysOnBrain` immediately clears `leaseId`, stops the lease guard, and no later writes can pass. The post-handler commit fencing also fails.
5. The failure path calls `retryOrDeadLetterEvent` (fenced, fails for stale lease), then `requeueEventAfterLeaseLoss(eventId, L, ...)` which returns the event to `pending` and clears `lease_id`. The stale worker stops processing (`leaseId = null`).
6. A new worker (or a restarted worker after acquiring a new lease) claims the pending event. Outbox dispatch uses persistent dedup / deterministic event message ids (`outbox_messages.id` / dedup key); a retry either writes exactly one message or observes the existing row as duplicate and does not send twice.
7. Tests cover: expired lease cannot renew; heartbeat failure stops writes; null lease `assertActiveLeaseForOutbox` fails; synchronous event-loop block longer than TTL requeues the event and a second worker processes it to exactly one outbox message; stale-owner/second-worker fencing rejects old writes.