# State Machine Model M1 — RemoteTask Lifecycle FSM

- **Invariant**: `INV-01`
- **Source of Truth**: `packages/protocol/src/remote-task.ts` (`ALLOWED_TRANSITIONS`, `canTransitionRemoteTaskStatus`), enforced in `apps/brain/src/brain-store.ts` (`transitionRemoteTaskStatus`) and `apps/mcp-host/src/job-manager.ts` (`transition`).
- **Model Checker**: `docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` (`M1_RemoteTask_FSM`)

## States & Terminal Set
- Non-terminal: `queued`, `running`, `waiting_approval`
- Terminal (absorbing): `completed`, `failed`, `cancelled`

## Transition Matrix (6 × 6 = 36 pairs)

| From \ To | `queued` | `running` | `waiting_approval` | `completed` | `failed` | `cancelled` |
|---|---|---|---|---|---|---|
| `queued` | ALLOW (idempotent) | ALLOW | ALLOW | ALLOW | ALLOW | ALLOW |
| `running` | DENY | ALLOW (progress) | ALLOW | ALLOW | ALLOW | ALLOW |
| `waiting_approval` | DENY | ALLOW (approved) | ALLOW (idempotent) | ALLOW | ALLOW | ALLOW |
| `completed` | DENY | DENY | DENY | DENY | DENY | DENY |
| `failed` | DENY | DENY | DENY | DENY | DENY | DENY |
| `cancelled` | DENY | DENY | DENY | DENY | DENY | DENY |

## Verified Properties (BFS Exhaustive)
1. **Reachability**: All 6 states are reachable from `queued` (`6/6`).
2. **Terminal Absorption**: Out-degree of `completed`, `failed`, `cancelled` is strictly `0` (`18/18` transitions denied).
3. **No Queue Regression**: `running` and `waiting_approval` can never regress back to `queued`.

## Refinement & Proof Boundary
- Proven for the pure transition function and single-DB SQLite transaction (`SqliteBrainStore.transitionRemoteTaskStatus`).
- **Uncovered**: Distributed divergence between `apps/mcp-host` (`JobManager` in-memory + `jobs.json`) and `apps/brain` (`remote_tasks` SQLite table) during network partitions; eventual convergence relies on `RemoteTaskCoordinator.reconcileActiveTasks()` and TTL expiry (`expiresAt`).
