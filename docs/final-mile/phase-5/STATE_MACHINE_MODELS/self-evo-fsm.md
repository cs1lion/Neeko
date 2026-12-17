# State Machine Model M2 — Self-Evolution Governance & Concurrency Model

- **Invariants**: `INV-02`, `INV-03`
- **Source of Truth**: `packages/protocol/src/self-evo.ts` (`SELF_EVO_ALLOWED_TRANSITIONS`) + `apps/brain/src/self-evo-orchestrator.ts` (`SelfEvoOrchestrator`)
- **Model Checker**: `docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` (`M2_SelfEvo_Concurrent_PREFIX_CE01`, `M2_SelfEvo_Concurrent_FIXED`)

## Single-Run Lifecycle DAG (7 States)
```
DETECTED ──► PROPOSED ──► DEV_RUNNING ──► PR_OPEN ──► MERGED ──► DEPLOYED_VERIFIED (terminal)
   │            │              │            │           │
   └────────────┴──────────────┴────────────┴───────────┴──────► ABORTED (terminal)
```
- **Strict Acyclicity**: Zero self-loops (`canTransitionSelfEvoState(s, s) === false` for all 7 states); terminal states (`DEPLOYED_VERIFIED`, `ABORTED`) have out-degree 0.

## Concurrent 2-Run Model (`maxConcurrentSelfDev = 1`)
Because `startDevRun()` and `openPullRequest()` perform async I/O (`await executionPort.startSelfDev`, `await prPort.openPullRequest`), each run passes through an intermediate in-flight state `STARTING_DEV` (`S`) between reading `PROPOSED` and persisting `DEV_RUNNING`.

- **Pre-Fix Model (`M2_SelfEvo_Concurrent_PREFIX_CE01`)**: Explored 10 states and **FOUND COUNTEREXAMPLE (`CE-01`)**:
  - `["begin_startDev(r1)", "concurrent_reenter_startDev(r1)"]` -> `r1Starts = 2` (duplicate execution for same run).
  - Cross-run race: `["begin_startDev(r1)", "begin_startDev(r2)", "complete_startDev(r1)->DEV_RUNNING", "complete_startDev(r2)->DEV_RUNNING"]` -> `activeDevCount = 2 > maxConcurrentSelfDev (1)`.
- **Fixed Model (`M2_SelfEvo_Concurrent_FIXED`)**: Adds synchronous `inFlightRunIds` lock + `inFlightStartDevCount` / `inFlightOpenPrCount` reservation before the first `await` (released in `finally`).
  - Explored **21/21** reachable states: **0 violations** (`activeDevCount <= maxConcurrentSelfDev` and `startsPerRun <= 1` hold in every reachable state).

## Refinement & Proof Boundary
- Verified for single-process `SelfEvoOrchestrator` concurrency (Node.js single event loop, arbitrary `Promise` interleavings across `await` suspension points).
- **Uncovered**: Multi-process concurrent `SelfEvoOrchestrator` instances sharing the same SQLite DB without an external worker lease (mitigated in production by `AlwaysOnBrain`'s single-active `worker_lease`, not by `SelfEvoOrchestrator` alone).
