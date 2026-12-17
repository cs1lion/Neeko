# State Machine Model M4 — Worker Lease & Fencing Token Interleaving Model

- **Invariant**: `INV-06`
- **Source of Truth**: `apps/brain/src/brain-store.ts` (`acquireLease`, `renewLease`, `releaseLease`, `assertLeaseActive`, `reclaimExpiredProcessingEvents`, `claimPendingEvents`, `completeEvent`)
- **Model Checker**: `docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` (`M4_WorkerLease_Fencing_2Worker`)

## Abstract State Space
- `worker_lease (id = 1)`: `leaseHolder ∈ {none, A, B}`, `leaseExpired ∈ {false, true}`
- Single `inbox_events` row: `evtStatus ∈ {pending, processing, completed}`, `evtOwner ∈ {none, A, B}`, `commits ∈ N`
- Actions: `acquireLease(W)`, `ttlExpire(W)`, `renewLease(W)`, `reclaimExpiredProcessingEvents()`, `claimPendingEvents(W)`, `completeEvent(W)`

## Verified Properties (BFS Exhaustive)
- **States Explored**: 21 reachable interleaved states.
- **No Double-Commit**: `commits <= 1` in all 21 reachable states (`doubleCommitViolation: null`).
- **Superseded Lease Permanently Fenced**: Once Worker B executes `acquireLease(B)` after `ttlExpire(A)`, `worker_lease.lease_id` changes to `B`, so all subsequent calls by `A` (`renewLease(A)`, `claimPendingEvents(A)`, `completeEvent(A)`) fail deterministically (`false` or `LeaseLostError`).

## Transparent Boundary Witness (Non-Violation Design Trade-off)
The model checker explicitly surfaced witness trace `["acquireLease(A)", "ttlExpire(A)", "renewLease(A)"]`:
- `renewLease(leaseId, ttlMs)` checks `WHERE id = 1 AND lease_id = ?` without checking `expires_at > nowIso`.
- **Why intentional**: Single-worker deterministic tests with `FakeClock` advance time past `leaseTtlMs` and call `brain.tick()` / `brain.flush()` expecting the sole worker to refresh its lease if no other worker took over.
- **Why still safe against double-commit**: Even if `reclaimExpiredProcessingEvents()` runs during the expired window (resetting `status = 'pending', lease_id = NULL`) and `A` subsequently resurrects its lease via `renewLease(A)`, `completeEvent(evt, A)` requires `WHERE status = 'processing' AND lease_id = ?`, which fails with `LeaseLostError`.
- **Uncovered**: Real-time clock skew across multiple OS hosts sharing a network filesystem (SQLite WAL assumes single-host local filesystem and monotonic system clock).
