# T07 — Submit Intent Idempotency & Failover Fencing (Short Plan, ND-01 Scheme A)

- Task: T7 (AUD-04 + ND-01 Scheme A)
- Baseline: `e4ef09689aa5eea228088040aac416e0cc9525a7` (independent branch `fix/t07-submit-idempotency`)
- Status: **short plan only — no production code in this commit; waiting for owner approval**
- Integration precondition: T8 (`fix/t08-lease-fencing`, `user_version = 13`) lands first; T7 keeps all T8 global/task lease fencing intact.

## 1. Goal & Acceptance

1. Persist a submit intent **before** any host-side `tasks.submit` RPC.
2. Host 1 accepts the task but the response times out/lost: **never switch to Host 2**, never increment `attempt` for that ambiguous outcome.
3. Only when the host definitively did **not** accept the task, mark the intent retryable, switch host, and increment `attempt` before calling the next host. The next host receives the new `attempt` (T8 additive echo).
4. Crash after sending submit (before response/persistence): on restart, reconcile the intent against the **same host only** by replaying `tasks.submit` with the same `requestId`. mcp-host's persisted `requestId` idempotency (confirmed across restart through `jobs.json`) returns the original job instead of launching a second task. `RemoteTaskSubmitOutputSchema` / `tasks.submit` do **not** return a `created` field; reconcile does not branch on `created` and instead calls Brain-side `createRemoteTaskWithSession` (atomically creates once or returns the existing task) plus the intent-accepted update.
5. `apps/mcp-host/src/job-manager.ts` `persistSnapshot()` is fail-closed for submit: if `jobs.json` cannot be durably written, `submit()` rolls back in-memory `jobs`, `jobsByRequestId`, and queued job IDs, rejects the submission, and never starts the runner (`pumpQueue()` is not called).
6. No mcp-host distributed lock/lease renewal, no `apps/gateway`/`ChannelHub` changes, no Stage B orchestrator changes.

## 2. Storage & Migration Integration with T8 (`user_version = 13`)

Use an **independent additive table**, not new columns on `remote_tasks`:

```sql
CREATE TABLE IF NOT EXISTS remote_task_submit_intents (
  request_id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,            -- prepared | ambiguous | accepted | definitely_not_accepted
  tool_name TEXT NOT NULL,
  domain TEXT NOT NULL,
  arguments_json TEXT NOT NULL,
  ttl_ms INTEGER,
  callback_url TEXT,
  traceparent TEXT,
  job_id TEXT,                     -- filled atomically on acceptance
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_remote_task_submit_intents_status
  ON remote_task_submit_intents(status, updated_at);
```

**Versioning decision (to avoid v12/v13/v14 collision):**
- T8 remains the owner of `PRAGMA user_version = 13`; T7 **does not bump `user_version`**.
- The table is created idempotently with `CREATE TABLE IF NOT EXISTS` during `SqliteBrainStore.init()` on both v12 (standalone T7 test DB) and v13 (T8-integrated DB), so merge order never skips T8's v13 columns and no version number is overwritten.
- If review later prefers a versioned migration, it can be added as `user_version = 14` **only after T8 is integrated**, as a separate additive block; no T8 column or v13 data is touched.

## 3. Submit Flow (Brain `RemoteTaskCoordinator`)

1. Validate input; select candidate hosts (existing HostRegistry logic).
2. If `requestId` already has an intent:
   - `accepted`: return the persisted task (idempotent, no host RPC).
   - `prepared`/`ambiguous`: return/reconcile uncertainty; do not choose a different host.
   - `definitely_not_accepted`: allow next attempt only through the failover path below (increment `attempt`, persist new host in the same lease-fenced transaction before RPC).
3. In one BrainStore transaction, insert `prepared` intent (`host_id = candidate`, `attempt` current) for the chosen host. If this write fails, reject submit and do not call the host.
4. Call `ensureAwake`/`tasks.submit` with `requestId`, **`attempt`**, tool/domain/arguments/ttl/callback/traceparent.
5. Classify outcome conservatively:
   - **Accepted** (valid `tasks.submit` response): atomically in one BrainStore transaction update intent to `accepted` with host `jobId` and create/reuse `remote_tasks` + 1:1 `agent_sessions` via the same idempotent-by-`requestId` path as `createRemoteTaskWithSession` (passing `attempt` so T8 integration persists it). Emit `session.started` after commit. No `created` field from the host response is used.
   - **Definitely not accepted (strict allowlist only)**: mark `definitely_not_accepted` with error, then if another candidate remains, transactionally update intent `host_id` + `attempt + 1` (status back to `prepared` for the new host/attempt), persist, and submit to next host. If no candidate remains, return failure. The **only** allowed cases are:
     - failure before sending request bytes: `ensureAwake` failure, pre-connect `ECONNREFUSED`, DNS resolution failure, TLS handshake failure;
     - deterministic host rejection before task creation: `machine_cooldown`, HTTP `400` / `422` parameter/validation rejection.
   - **Ambiguous (everything else)**: mark `ambiguous` with error; **do not change host, do not increment attempt, do not mark host failover cooldown**; return error with intent retained for same-host reconciliation. This explicitly includes HTTP `5xx`, timeout, abort, socket hangup, empty/truncated response, unknown transport errors, and unclassifiable host errors.
   - `attempt` is incremented **only** on the definite-not-accepted failover transition, never on ambiguous outcomes.
6. Host progress callbacks continue through existing T8 fencing (`attempt`/`checkpointSeq`) after integration; `attempt` from intent is what the host echoes.

## 4. Crash Recovery / Reconciliation

- Add `RemoteTaskCoordinator.reconcileSubmitIntents()` (wired into existing coordinator reconcile path used by Brain start/periodic reconcile): load `prepared`/`ambiguous` intents; for each, replay `tasks.submit` with the **same stored `requestId`** and stored `attempt` to the **same `host_id`** only.
- Reconcile does **not** inspect any `created` field from the host response. After a valid response it calls Brain-side `acceptRemoteTaskSubmitIntent` which uses the same idempotent-by-`requestId` logic as `createRemoteTaskWithSession` (returns existing task/session or atomically creates exactly one task + session), and marks the intent `accepted` with the returned `jobId` in the same transaction.
- Host-side replay is idempotent because mcp-host `jobs.json` persists `jobsByRequestId` across restart and returns the original job without `pumpQueue()`. If replay remains ambiguous, keep intent `ambiguous`; never switch host, never increment `attempt`, and never mark failover cooldown from reconcile.
- If the recorded host rejects the replay with a strict-allowlist definitely-not-accepted outcome, mark `definitely_not_accepted`; reconcile itself does not pick another host (only an explicit submit/failover call may select the next candidate with `attempt + 1`).

### Known retention boundary (must disclose)

- mcp-host `jobs.json` keeps **all non-terminal jobs plus the most recent 500 terminal jobs** (`selectSnapshotJobs()` / `jobsByRequestId` rebuilt from them).
- If a very old terminal task was evicted from that snapshot before a crash-recovery reconciliation replays its `requestId`, the host will no longer hit its persisted `requestId` dedup and could accept it as a new request. Normal recovery windows preserve all non-terminal tasks, so an accepted-but-unfinished task is never evicted by the 500-terminal cap; this residual edge applies only to very old terminal intents retained across long delays.

## 5. mcp-host `persistSnapshot()` Fail-Closed (Submit Path)

- Change the submit persistence path to a strict variant (e.g. `persistSnapshotOrThrow()` / checked result): on write/rename/fsync failure, throw after cleaning temp file.
- In `JobManager.submit()`: after inserting job into `jobs`/`jobsByRequestId`/queue, call strict persistence **before** `pumpQueue()`. On failure: remove the new job from `jobs`, remove `jobsByRequestId` entry, remove queued id (rollback to pre-submit state), do not call `pumpQueue()`, and rethrow so MCP returns an error (no accepted job / no runner started).
- Existing idempotent retries (`existingId` path) remain read-only and unchanged; no snapshot write required.
- Other post-accept `persistSnapshot()` call sites are audited separately; they remain best-effort with explicit logs unless owner requests process-wide fail-closed (not part of submit acceptance).

## 6. Planned Files (T7 Implementation, Not Written Yet)

- `apps/brain/src/brain-store.ts`: intent table creation + lease-fenced intent CRUD/atomic accept transaction. (Overlaps T2 and T8.)
- `apps/brain/src/remote-task-coordinator.ts`: persist-before-submit, conservative outcome classification, same-host reconcile, attempt increment only on definite-not-accepted failover. (Overlaps T8; T8's submit code is untouched until T7.)
- `apps/brain/src/main.ts` (wired during T7 review remediation): `RemoteTaskReconcileScheduler.hasActiveTasks()` includes pending submit intents (`brainStore.listPendingSubmitIntents().length > 0`); after startup `remoteReconciler.syncRunningState()`, pending intents immediately trigger one `void remoteReconciler.tickOnce()` so crash recovery does not wait for the 60s–300s interval; `RemoteTaskCoordinator`'s optional `onPendingSubmitIntent` callback calls `remoteReconciler?.syncRunningState()` so a runtime `ambiguous` submit from an idle (0 active tasks) scheduler wakes reconciliation. `brain-core.ts` / `governed-brain.ts` are not changed; `main.ts` overlaps T2/T6 but only touches coordinator/scheduler wiring sections outside their edited line ranges.
- `apps/mcp-host/src/job-manager.ts`: strict submit snapshot persistence + rollback. (Also touched by T8 for additive `attempt`/`checkpointSeq`; T7 rebase will preserve T8 fields.)
- Tests (written negative-first on baseline): `apps/brain/src/__tests__/remote-task-submit-idempotency.test.ts`, `apps/mcp-host/src/__tests__/job-manager-submit-persist-fail-closed.test.ts`, plus targeted integration coverage.

## 7. Test Matrix (Acceptance)

1. Host 1 accepts but response times out / returns HTTP 5xx: intent `ambiguous`, Host 2 `tasks.submit` call count = 0, no failover cooldown, `attempt` unchanged; `reconcileSubmitIntents()` replays same `requestId` to Host 1 only, uses `createRemoteTaskWithSession` idempotently (no `created` field assumption), leaves exactly 1 `remote_tasks` + 1 `agent_sessions`, Host 1 executes once.
2. Host 1 definitively not accepted (`machine_cooldown` / HTTP `400` / `ECONNREFUSED`): intent records `definitely_not_accepted`, switches to Host 2 with `attempt = 2` in both call and persisted intent/local task integration (T8 merge preserves task `attempt`).
3. Crash after send / restart reconcile: `prepared`/`ambiguous` intent survives Brain SQLite reopen; simulated `jobs.json` reload keeps `requestId` dedup; restart reconcile calls Host 1 only with same `requestId`, does not launch a second runner, and creates exactly one local task/session.
4. `JobManager.submit()` persistence failure fail-closed: submit rejects; `jobs`, `jobsByRequestId`, and queue are rolled back; runner `started === 0`; after storage recovery the same `requestId` submits successfully.
5. Migration compatibility: standalone v12 DB gets `remote_task_submit_intents` table idempotently with `PRAGMA user_version` still `12`; simulated v13 DB containing T8 columns keeps `user_version = 13` and existing lease data.

## 8. Explicitly Out of T7

- No mcp-host distributed lock or lease renewal (T8 boundary).
- No distribution of new state to gateway/ChannelHub/Stage B.
- No change to T8 lease columns, fencing CAS, or `assertActiveLeaseForOutbox`.
- No `job-manager` failover when mcp-host itself crashes mid-run (existing recovery semantics unchanged).