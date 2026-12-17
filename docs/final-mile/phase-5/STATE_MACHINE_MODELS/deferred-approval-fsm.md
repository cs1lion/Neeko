# State Machine Model M3 — DeferredApproval CAS & Crash-Recovery FSM

- **Invariant**: `INV-04`
- **Source of Truth**: `apps/brain/src/brain-store.ts` (`claimApprovalForExecution`, `rejectApprovalIfPending`, `finalizeApproval`, `expireOverdueApprovals`), `apps/brain/src/governed-brain.ts` (`onStartupRecovery`)
- **Model Checker**: `docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` (`M3_DeferredApproval_CAS_PREFIX_CE03`, `M3_DeferredApproval_CAS_FIXED`)

## States & Guarded Transitions
- Non-terminal: `pending`, `executing`
- Terminal (absorbing): `executed`, `rejected`, `expired`, `failed`

| Operation | SQL Guard (`WHERE`) | Transition |
|---|---|---|
| `claimApprovalForExecution` | `status = 'pending' AND (expires_at IS NULL OR expires_at > now)` | `pending -> executing` (CAS, at most 1 winner) |
| `rejectApprovalIfPending` | `status = 'pending' AND (expires_at IS NULL OR expires_at > now)` | `pending -> rejected` |
| `expireOverdueApprovals` | `status = 'pending' AND expires_at IS NOT NULL AND expires_at <= now` | `pending -> expired` |
| `finalizeApproval` (Fixed) | `status IN ('pending', 'executing')` | `pending/executing -> executed/failed/rejected/expired` |
| `onStartupRecovery` | `status = 'executing'` (calls `finalizeApproval(..., 'failed')`) | `executing -> failed` (never replays side effect) |

## Model Check Results
- **Pre-Fix Model (`M3_DeferredApproval_CAS_PREFIX_CE03`)**: Explored 34 states and **FOUND COUNTEREXAMPLE (`CE-03`)**:
  - Trace: `["rejectApprovalIfPending", "finalizeApproval(executed)"]` -> terminal state `rejected` overwritten to `executed` because `finalizeApproval` had only `WHERE id = ?`.
- **Fixed Model (`M3_DeferredApproval_CAS_FIXED`)**: Explored **10/10** reachable states -> **0 violations** (`claims <= 1` and `terminalOverwritten === false` in every reachable state).

## Refinement & Proof Boundary
- Proves SQLite-level single-claim CAS and terminal immutability.
- **Uncovered**: External tool idempotency if the process crashes *after* an external HTTP write succeeds on the remote side but *before* `finalizeApproval('executed')` commits locally (`onStartupRecovery` marks it `failed` with `interrupted_during_execution`, prioritizing no-duplicate-write over at-least-once).
