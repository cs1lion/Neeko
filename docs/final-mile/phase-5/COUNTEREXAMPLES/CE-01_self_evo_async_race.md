# Counterexample CE-01 — SelfEvoOrchestrator Async TOCTOU Concurrency Race

- **Linked Invariant**: `INV-02`
- **Discovered On**: `main@a2605da` (`apps/brain/src/self-evo-orchestrator.ts`)
- **Severity**: **High** (duplicate external dev sessions, concurrency fuse bypass, duplicate PR creation, double USD budget charge)
- **Status**: **FIXED & REGRESSION-LOCKED**

## 1. Trigger Sequence & Minimal Reproduction
1. Initial state: `SelfEvoOrchestrator` configured with `maxConcurrentSelfDev: 1`, two `PROPOSED` runs (`runA`, `runB`), async `executionPort.startSelfDev` / `prPort.openPullRequest` with non-zero latency.
2. **Subcase A (Same-Run Double Execution)**: Invoke `Promise.allSettled([orch.startDevRun(runA), orch.startDevRun(runA)])`.
   - Pre-fix observation on `a2605da`: Both promises resolved (`fulfilled = 2`, `startDevCalls = 2`), launching two dev sessions for one `runId`.
3. **Subcase B (Concurrency Fuse Bypass)**: Invoke `Promise.allSettled([orch.startDevRun(runB), orch.startDevRun(runC)])` with `maxConcurrentSelfDev = 1`.
   - Pre-fix observation: Both read `activeDevCount = 0`, both awaited `startSelfDev`, and both persisted `DEV_RUNNING` (`activeDevCount = 2 > 1`).
4. **Subcase C (Duplicate PR & Double Cost Charge)**: Invoke `Promise.allSettled([orch.openPullRequest(activeRun, outcome), orch.openPullRequest(activeRun, outcome)])`.
   - Pre-fix observation: Both charged `costUsdMicros` to `daily_usd` and called `prPort.openPullRequest`.

## 2. Root Cause
`startDevRun()` and `openPullRequest()` performed state-machine and fuse checks before an `await` (`executionPort.startSelfDev` / `prPort.openPullRequest`) and only persisted the new state (`DEV_RUNNING` / `PR_OPEN`) after the `await` completed, leaving a classic async TOCTOU window.

## 3. Root-Cause Fix
- Added synchronous in-flight locks (`inFlightRunIds: Set<string>`) and reservation counters (`inFlightStartDevCount`, `inFlightOpenPrCount`) acquired **before** the first `await` and released in `finally`.
- Updated `checkProposeFuses()` and `checkStartDevFuses()` to include in-flight reservations (`activeDevCount + inFlightStartDevCount >= maxConcurrentSelfDev`).

## 4. Verification
- Formal BFS model check (`M2_SelfEvo_Concurrent_FIXED`): 21/21 reachable states verified, 0 violations (vs. `M2_SelfEvo_Concurrent_PREFIX_CE01` catching the 2-step trace).
- Live Vitest regression: `tests/regression/system-invariants.test.ts` (`INV-02 (CE-01)` — PASS).
