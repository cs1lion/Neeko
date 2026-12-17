# Phase 5 Report: System Invariants & Deep Counterexample Hunting

**Campaign**: Neeko Final Mile — Phase 5  
**Base Commit**: `main@a2605da`  
**Status**: COMPLETE — All 5 discovered counterexamples fixed at root cause, locked into regression tests, and verified across all gates.

---

## 1. Executive Summary

Phase 5 audited Neeko's core runtime subsystems (`packages/protocol`, `packages/memory`, `apps/brain`, `apps/gateway`, `apps/mcp-host`), formalized **12 system invariants (`INV-01`..`INV-12`)**, built an executable explicit-state BFS model checker (`run-model-checks.mjs`), and hunted for deep concurrency, numeric, CAS, security, and crash-recovery counterexamples on unmodified `main@a2605da`.

We discovered and reproduced **5 real, high-signal counterexamples (`CE-01`..`CE-05`)** against the live codebase before writing any fixes:

| ID | Subsystem | Root Cause Found on `a2605da` | Impact | Fix & Regression Lock |
| --- | --- | --- | --- | --- |
| `CE-01` | `apps/brain/src/self-evo-orchestrator.ts` | Async `await` before state persistence allowed concurrent `startDev` / `propose` calls to race past guards (`startDevCalls === 2` on same run). | Duplicate dev runs & daily/open-PR fuse bypass. | Added synchronous pre-`await` reservations (`inFlightRunIds`, `inFlightStartDevCount`, `inFlightOpenPrCount`) released in `finally` (`INV-02`, `M2`). |
| `CE-02` | `apps/brain/src/self-evo-orchestrator.ts` | `costUsdMicros: NaN` bypassed `>` budget check (`NaN > x === false`), coerced to `0`, and opened a PR (`state: "PR_OPEN"`). | Silent budget fuse bypass on malformed worker telemetry. | Added fail-closed guard `!Number.isFinite(costUsdMicros) || costUsdMicros < 0 -> abortAndThrow('invalid_cost_usd_micros')` (`INV-03`). |
| `CE-03` | `apps/brain/src/brain-store.ts` | `finalizeApproval` SQL lacked a non-terminal status guard, allowing `failed` to overwrite an `executed` approval and wipe `executionSummary`. | Corrupted governance audit trail & terminal state violation. | Added `AND status IN ('pending', 'executing')` CAS guard, returning `null` when `changes !== 1` (`INV-04`, `M3`). |
| `CE-04` | `apps/gateway/src/webhook-verify.ts` | Empty secret `""` was accepted as a valid HMAC key (`verifyGitHubSignature256(body, forged, '') === true`). | Forged webhooks accepted if secret env var is unset/blank. | Added fail-closed `if (!secret || secret.trim().length === 0) return false;` to all 3 verifiers (`INV-08`). |
| `CE-05` | `packages/memory/src/memory-store.ts` | `FileMemoryStore.init()` loaded WAL rows without marking dirty flags, so a post-crash clean `close({ exportSnapshots: true })` skipped snapshot export (`mood_state.json` stayed `0.25` instead of `0.42`). | Silent JSON checkpoint drift after crash recovery. | Marked `pastMessagesDirty` / `moodStateDirty` true when booting from existing WAL rows (`INV-10`). |

---

## 2. Proof Status Breakdown

We strictly distinguish exhaustive proofs, finite-state model checks, property tests, and targeted tests:
- **`PROVEN` (1)**: `INV-08` (100/100 finite-domain exhaustion across empty-secret and malformed-signature domains directly on production verifiers).
- **`MODEL_CHECKED` (4)**: `INV-01` (`M1`: 6 states, 36 pairs), `INV-02` (`M2`: 21 states fixed; 10 states pre-fix catches `CE-01`), `INV-04` (`M3`: 10 states fixed; 34 states pre-fix catches `CE-03`), `INV-06` (`M4`: 21 states, 2-worker fencing).
- **`PROPERTY_TESTED` (4)**: `INV-03`, `INV-05`, `INV-07`, `INV-09`.
- **`TESTED_BUT_NOT_PROVEN` (3)**: `INV-10`, `INV-11`, `INV-12`.

---

## 3. Verification Gate Results (Post-Fix)

| Gate | Command | Result | Key Metrics |
| --- | --- | --- | --- |
| Explicit-State Model Checker | `node docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` | **PASS** | 4/4 fixed models PASS; 2/2 pre-fix models catch `CE-01` & `CE-03` |
| System Invariant Suite | `vitest run tests/regression/system-invariants.test.ts` | **PASS** | 12/12 PASS in `423 ms` |
| Targeted 7-Suite Vitest | `vitest run` (invariants, PBT, arch, self-evo, governance, mcp-callback, memory) | **PASS** | 7/7 files, 72/72 tests PASS in `9.74 s` |
| Typecheck | `node scripts/ci/run-typecheck.mjs` | **PASS** | 14/14 targets PASS in `28.79 s` |
| Five-Pillar Verification | `node --disable-warning=ExperimentalWarning --import tsx scripts/verify.ts --pillar=all` | **PASS** | 5/5 pillars, 75/75 cases, 58/58 gates PASS (`chaos p99 = 7.98 ms <= 50 ms`, `l2_recall_at_k = 0.9571`, `fast_recall_p95_ms = 1.5475 ms`, `taint_firewall_block_rate = 1`) |

---

## 4. Artifact Inventory (`docs/final-mile/phase-5/`)

- `INVARIANT_CATALOG.md` — 12 formalized system invariants with proof statuses and pre/post-fix deltas.
- `INVARIANT_TEST_MAPPING.md` — 1-to-1 traceability from invariants to source code, formal models, tests, and counterexamples.
- `STATE_MACHINE_MODELS/` — `remote-task-fsm.md`, `self-evo-fsm.md`, `deferred-approval-fsm.md`, `worker-lease-fencing-fsm.md`.
- `PROOF_ARTIFACTS/` — `run-model-checks.mjs`, `model-check-results.json`, `EXHAUSTIVE_PROOFS.md`.
- `COUNTEREXAMPLES/` — `CE-01_self_evo_async_race.md`, `CE-02_self_evo_invalid_cost.md`, `CE-03_approval_terminal_overwrite.md`, `CE-04_webhook_empty_secret.md`, `CE-05_hot_state_crash_checkpoint_drift.md`.
- `USER_EXECUTION_TASKS.md` — Optional CI integration and operational follow-ups.
- `PHASE_5_REPORT.md` — This summary report.
