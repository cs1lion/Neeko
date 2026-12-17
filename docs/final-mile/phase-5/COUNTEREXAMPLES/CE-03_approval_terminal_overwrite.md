# Counterexample CE-03 — DeferredApproval Terminal State Overwrite in `finalizeApproval`

- **Linked Invariant**: `INV-04`
- **Discovered On**: `main@a2605da` (`apps/brain/src/brain-store.ts`)
- **Severity**: **High** (audit-log corruption & violation of terminal state immutability on write approvals)
- **Status**: **FIXED & REGRESSION-LOCKED**

## 1. Trigger Sequence & Minimal Reproduction
1. Initial state: `appr_cas_1` created as `pending`, claimed via `claimApprovalForExecution` (`executing`), and finalized as `executed` (`executionSummary = 'merged'`).
2. A late/retried call executes `store.finalizeApproval('appr_cas_1', 'failed', nowIso, undefined, 'late_timeout')` (or `finalizeApproval('appr_cas_2', 'executed', ...)` on an already `rejected` or `expired` approval).
3. **Pre-fix observation on `a2605da`**:
   - Returned the mutated record with `status: "failed"`, `executionError: "late_timeout"`, wiping `executionSummary` to `undefined`.

## 2. Root Cause
`SqliteBrainStore.finalizeApproval` ran an unguarded SQL `UPDATE deferred_approvals SET ... WHERE id = ?` with no check that the row was still in a non-terminal state (`pending` or `executing`).

## 3. Root-Cause Fix
Added a state guard in `SqliteBrainStore.finalizeApproval`:
```sql
UPDATE deferred_approvals
SET status = ?, resolved_at = ?, execution_summary = ?, execution_error = ?
WHERE id = ? AND status IN ('pending', 'executing')
```
Returns `null` when `changes !== 1`, so already-terminal records are never mutated and callers (`governed-brain.ts`) emit zero spurious `approval.updated` deltas.

## 4. Verification
- Formal BFS model check (`M3_DeferredApproval_CAS_FIXED`): 10/10 states verified, 0 violations (vs. `M3_DeferredApproval_CAS_PREFIX_CE03` catching `["rejectApprovalIfPending", "finalizeApproval(executed)"]`).
- Live Vitest regression: `tests/regression/system-invariants.test.ts` (`INV-04 (CE-03)` — PASS across `executed`, `rejected`, and `expired` terminals).
