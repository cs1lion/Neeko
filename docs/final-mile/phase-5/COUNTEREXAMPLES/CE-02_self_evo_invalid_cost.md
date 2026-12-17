# Counterexample CE-02 — SelfEvoOrchestrator Invalid / NaN Cost Accounting Bypass

- **Linked Invariant**: `INV-03`
- **Discovered On**: `main@a2605da` (`apps/brain/src/self-evo-orchestrator.ts`)
- **Severity**: **High** (per-run & daily USD budget fuse silently bypassed by malformed telemetry)
- **Status**: **FIXED & REGRESSION-LOCKED**

## 1. Trigger Sequence & Minimal Reproduction
1. Initial state: A valid `DEV_RUNNING` self-evo run (`perRunMaxUsdMicros = 500_000`).
2. Call `orchestrator.openPullRequest(runId, { ..., costUsdMicros: Number.NaN })` (or `-1`, `-999_999`).
3. **Pre-fix observation on `a2605da`**:
   - Promise **resolved** with `state: "PR_OPEN"`, `prNumber: 1`, `costUsdMicros: 0` instead of rejecting and aborting.

## 2. Root Cause
Lines 347–374 of `self-evo-orchestrator.ts` coerced non-finite or negative `costUsdMicros` to `0`:
```ts
const costDelta = Number.isFinite(outcome.costUsdMicros) ? Math.max(0, Math.floor(outcome.costUsdMicros)) : 0;
```
And then compared `outcome.costUsdMicros > this.fuseConfig.perRunMaxUsdMicros`, which evaluates to `false` for `NaN` and negative numbers — silently allowing an unbudgeted/corrupted run to open a PR.

## 3. Root-Cause Fix
Added a fail-closed guard at the top of `openPullRequest()` BEFORE any cost accounting or PR port invocation:
```ts
if (!Number.isFinite(outcome.costUsdMicros) || outcome.costUsdMicros < 0) {
  abortAndThrow('invalid_cost_usd_micros');
}
```

## 4. Verification
- Live Vitest regression: `tests/regression/system-invariants.test.ts` (`INV-03 (CE-02)` — tests `NaN`, `-1`, `-999_999`, `+Infinity`, `-Infinity`; all 5 abort cleanly and `prOpened === 0`).
