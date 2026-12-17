# System Invariant Catalog (Phase 5)

**Campaign**: Neeko Final Mile — Phase 5  
**Scope**: Core runtime subsystems (`packages/protocol`, `packages/memory`, `apps/brain`, `apps/gateway`, `apps/mcp-host`)  
**Total Formalized Invariants**: 12 (`INV-01`..`INV-12`)  
**Counterexamples Discovered & Fixed**: 5 (`CE-01`..`CE-05`)

---

## 1. Summary Table

| ID | Subsystem | Invariant Statement (Informal) | Formal Property Class | Proof Status | Counterexample Found? |
| --- | --- | --- | --- | --- | --- |
| `INV-01` | `packages/protocol` (`remote-task.ts`) | RemoteTask FSM transitions form a strict DAG into absorbing terminal states `{completed, failed, cancelled}` with no self-loops or resurrections. | Safety (FSM) | `MODEL_CHECKED` | No |
| `INV-02` | `apps/brain` (`self-evo-orchestrator.ts`) | Concurrent `startDev` / `propose` calls cannot double-dispatch the same run ID or bypass daily/open-PR fuse limits across async `await` boundaries. | Safety (Concurrency / Atomicity) | `MODEL_CHECKED` | **Yes (`CE-01`)** — Fixed |
| `INV-03` | `apps/brain` (`self-evo-orchestrator.ts`) | Non-finite (`NaN`, `±Infinity`) or negative `costUsdMicros` must fail closed before cost accounting or opening a pull request. | Safety (Numerical Integrity) | `PROPERTY_TESTED` | **Yes (`CE-02`)** — Fixed |
| `INV-04` | `apps/brain` (`brain-store.ts`) | DeferredApproval terminal states (`executed`, `rejected`, `expired`, `failed`) are strictly immutable; `finalizeApproval` cannot overwrite an already-terminal approval. | Safety (CAS / Monotonicity) | `MODEL_CHECKED` | **Yes (`CE-03`)** — Fixed |
| `INV-05` | `apps/brain` (`outbox.ts`) | Outbox idempotency keys deduplicate duplicate enqueues and guarantee at-most-once terminal delivery state per unique key. | Safety (Idempotency) | `PROPERTY_TESTED` | No |
| `INV-06` | `apps/brain` (`brain-store.ts`) | Worker lease fencing prevents two workers from both committing (`completeEvent`) the same inbox/outbox event even under TTL expiry and lease takeover. | Safety (Fencing) | `MODEL_CHECKED` | No (boundary documented) |
| `INV-07` | `apps/brain` (`security.ts`) | SSRF / private-network URL guard blocks loopback, RFC1918, link-local, IPv6 ULA/mapped, and non-HTTP(S) schemes across encoded/obfuscated forms. | Security (Boundary) | `PROPERTY_TESTED` | No |
| `INV-08` | `apps/gateway` (`webhook-verify.ts`) | All webhook signature/secret verifiers fail closed (`false`) whenever the configured secret is empty/whitespace or the signature/timestamp is malformed. | Security (Fail-Closed) | `PROVEN` | **Yes (`CE-04`)** — Fixed |
| `INV-09` | `packages/memory` (`context-budget.ts`) | Prompt context budgeter never exceeds the configured token budget and preserves system/pinned priority invariants under extreme or adversarial input sizes. | Safety (Resource Bound) | `PROPERTY_TESTED` | No |
| `INV-10` | `packages/memory` (`memory-store.ts`) | After an ungraceful shutdown (WAL committed without JSON snapshot export), the next clean lifecycle (`init()` -> `close({ exportSnapshots: true })`) reconciles `hot_state.sqlite` WAL state back into `mood_state.json` / `past_messages.json`. | Durability / Crash Recovery | `TESTED_BUT_NOT_PROVEN` | **Yes (`CE-05`)** — Fixed |
| `INV-11` | `packages/protocol` (`emotion.ts`) | PAD emotion vector clamping and decay always keep `(pleasure, arousal, dominance)` finite and strictly inside `[-1, 1]` without `NaN` propagation. | Safety (Numeric Invariant) | `TESTED_BUT_NOT_PROVEN` | No |
| `INV-12` | `apps/mcp-host` (`job-manager.ts`, `auth.ts`) | MCP job manager enforces bounded concurrency, valid terminal transitions, and fail-closed bearer token validation. | Safety / Security | `TESTED_BUT_NOT_PROVEN` | No |

---

## 2. Detailed Formal Specifications

### `INV-01` — RemoteTask Monotonic Absorbing FSM
- **Location**: `packages/protocol/src/remote-task.ts` (`REMOTE_TASK_TRANSITIONS`, `canTransitionRemoteTask`)
- **Formal Predicate**:
  - Let $T = \{\text{completed}, \text{failed}, \text{cancelled}\}$.
  - $\forall s \in T, \forall s' \in S: \neg \text{canTransition}(s, s')$.
  - The directed graph $(S, E)$ induced by `canTransition` is acyclic (no path of length $\ge 1$ from any $s$ back to $s$).
- **Verification**: Exhaustive 6-state / 36-pair check in `M1_RemoteTask_FSM` + `tests/regression/system-invariants.test.ts`.

### `INV-02` — Self-Evo Concurrency & Fuse Reservation Atomicity
- **Location**: `apps/brain/src/self-evo-orchestrator.ts`
- **Formal Predicate**:
  - For any run $r$, at most one `startDev(r)` execution may invoke `devPort.startDev` concurrently (`activeStarts(r) <= 1`).
  - Across all concurrent calls, `persistedDailyStarts + inFlightStartDevCount <= maxDailyStarts` and `persistedOpenPrs + inFlightOpenPrCount <= maxOpenPrs`.
- **Pre-Fix Violation (`CE-01`)**: Async `await` before persisting state allowed two concurrent `startDev(r1)` calls to both pass guard checks and invoke `devPort.startDev` twice (`startDevCalls === 2`).
- **Fix**: Synchronous pre-`await` reservations (`inFlightRunIds`, `inFlightStartDevCount`, `inFlightOpenPrCount`) released in `finally`, factored into `checkProposeFuses()` and `checkStartDevFuses()`.

### `INV-03` — Self-Evo Cost Accounting Fail-Closed Guard
- **Location**: `apps/brain/src/self-evo-orchestrator.ts`
- **Formal Predicate**:
  - Before updating cumulative cost or calling `prPort.openPullRequest`, `Number.isFinite(costUsdMicros) && costUsdMicros >= 0` must hold; otherwise abort with `invalid_cost_usd_micros` and never open a PR.
- **Pre-Fix Violation (`CE-02`)**: `costUsdMicros: NaN` bypassed `costUsdMicros > budget` (`NaN > x === false`), coerced to `0`, and opened a PR (`state: "PR_OPEN"`).
- **Fix**: Explicit fail-closed guard `!Number.isFinite(outcome.costUsdMicros) || outcome.costUsdMicros < 0 -> abortAndThrow('invalid_cost_usd_micros')`.

### `INV-04` — DeferredApproval Terminal State Immutability
- **Location**: `apps/brain/src/brain-store.ts` (`finalizeApproval`)
- **Formal Predicate**:
  - Let $T_{\text{appr}} = \{\text{executed}, \text{rejected}, \text{expired}, \text{failed}\}$.
  - $\forall a, s \in T_{\text{appr}}$: if $\text{status}(a) = s$, no subsequent `finalizeApproval(a, s', ...)` may modify `status(a)` or overwrite `executionSummary`; it must return `null`.
- **Pre-Fix Violation (`CE-03`)**: `UPDATE deferred_approvals ... WHERE id = ?` lacked a non-terminal status guard, allowing `finalizeApproval(..., 'failed')` to overwrite an `executed` record and wipe `executionSummary`.
- **Fix**: Added `AND status IN ('pending', 'executing')` to `finalizeApproval` SQL and return `null` when `Number(res.changes) !== 1`.

### `INV-05` — Outbox Idempotency & Deduplication
- **Location**: `apps/brain/src/outbox.ts`
- **Formal Predicate**: Repeated enqueues with identical `idempotencyKey` map to a single logical record; duplicate delivery attempts cannot create duplicate terminal rows.

### `INV-06` — Worker Lease Fencing (No Double-Commit)
- **Location**: `apps/brain/src/brain-store.ts` (`acquireLease`, `renewLease`, `completeEvent`)
- **Formal Predicate**: For any event $e$ and two distinct workers $A \neq B$ holding lease tokens $L_A \neq L_B$, at most one worker can succeed in `completeEvent(e, L)`.
- **Verified Nuance**: `renewLease` allows single-worker fake-clock refresh if no other worker took over; safety is strictly preserved by `completeEvent`'s `WHERE status = 'processing' AND lease_id = ?`.

### `INV-07` — SSRF / Private-Network Boundary Guard
- **Location**: `apps/brain/src/security.ts`
- **Formal Predicate**: All private IPv4/IPv6 ranges, loopback, link-local metadata endpoints, and non-HTTP(S) schemes are rejected.

### `INV-08` — Webhook Verification Fail-Closed on Empty/Malformed Secrets
- **Location**: `apps/gateway/src/webhook-verify.ts`
- **Formal Predicate**: $\forall \text{secret}$ with `secret.trim().length === 0`, all three webhook verifiers return `false` regardless of headers/signatures.
- **Pre-Fix Violation (`CE-04`)**: `verifyGitHubSignature256(body, forgedHmacWithEmptyKey, '')` returned `true`.
- **Fix**: Added `if (!secret || secret.trim().length === 0) return false;` to `verifyGitHubSignature256`, `verifyEmailWebhookSecret`, and `verifyMcpHostSignature`.

### `INV-09` — Context Budget Upper-Bound Conservation
- **Location**: `packages/memory/src/engine/context-budget.ts`
- **Formal Predicate**: Allocated tokens across all sections never exceed `maxTokens` and never produce negative allocations under adversarial/empty/oversized inputs.

### `INV-10` — Hot-State WAL Crash-Recovery Checkpoint Reconciliation
- **Location**: `packages/memory/src/memory-store.ts` (`FileMemoryStore.init`)
- **Formal Predicate**: If process $P_1$ commits hot-state updates to `hot_state.sqlite` WAL and crashes before exporting JSON snapshots (`close({ exportSnapshots: false })`), a subsequent clean lifecycle $P_2$ (`init()` -> `close({ exportSnapshots: true })`) must reconcile the WAL state into `mood_state.json` and `past_messages.json` even if $P_2$ performs zero new writes.
- **Pre-Fix Violation (`CE-05`)**: `init()` loaded WAL rows into memory without marking `moodStateDirty` / `pastMessagesDirty`, so `P_2.close({ exportSnapshots: true })` skipped snapshot export and left `mood_state.json` stale (`0.25` instead of `0.42`).
- **Fix**: Set `this.pastMessagesDirty = true` when `walPast !== null` and `this.moodStateDirty = true` when `walMood !== null` during `FileMemoryStore.init()`.

### `INV-11` — Emotion PAD Vector Boundedness & Finiteness
- **Location**: `packages/protocol/src/emotion.ts`
- **Formal Predicate**: All PAD coordinates remain finite and within `[-1, 1]` across arbitrary delta sequences and decay steps.

### `INV-12` — MCP Host Job Lifecycle & Auth Fail-Closed
- **Location**: `apps/mcp-host/src/job-manager.ts`, `apps/mcp-host/src/auth.ts`
- **Formal Predicate**: Bearer auth rejects empty/mismatched tokens; job manager enforces terminal state immutability and concurrency caps.
