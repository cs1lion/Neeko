# Invariant-to-Test & Model Mapping

**Campaign**: Neeko Final Mile — Phase 5  
**Regression Test Suite**: `tests/regression/system-invariants.test.ts` (12/12 PASS in `423 ms`)  
**Model Checker**: `docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` (4/4 fixed models PASS; 2/2 pre-fix models catch `CE-01` & `CE-03`)

---

## 1. Traceability Matrix

| Invariant | Production Source | Formal Model | Executable Test (`tests/regression/system-invariants.test.ts`) | Counterexample Dossier | Proof Status |
| --- | --- | --- | --- | --- | --- |
| `INV-01` | `packages/protocol/src/remote-task.ts` | `STATE_MACHINE_MODELS/remote-task-fsm.md` (`M1_RemoteTask_FSM`) | `INV-01: RemoteTask FSM is an acyclic DAG with absorbing terminal states` | — | `MODEL_CHECKED` |
| `INV-02` | `apps/brain/src/self-evo-orchestrator.ts` | `STATE_MACHINE_MODELS/self-evo-fsm.md` (`M2_SelfEvo_Concurrent_FIXED`) | `INV-02: SelfEvoOrchestrator prevents concurrent startDev/propose races and fuse bypass (CE-01)` | `COUNTEREXAMPLES/CE-01_self_evo_async_race.md` | `MODEL_CHECKED` |
| `INV-03` | `apps/brain/src/self-evo-orchestrator.ts` | — | `INV-03: SelfEvoOrchestrator fails closed on NaN, Infinity, or negative costUsdMicros (CE-02)` | `COUNTEREXAMPLES/CE-02_self_evo_invalid_cost.md` | `PROPERTY_TESTED` |
| `INV-04` | `apps/brain/src/brain-store.ts` | `STATE_MACHINE_MODELS/deferred-approval-fsm.md` (`M3_DeferredApproval_CAS_FIXED`) | `INV-04: SqliteBrainStore.finalizeApproval never overwrites terminal approvals (CE-03)` | `COUNTEREXAMPLES/CE-03_approval_terminal_overwrite.md` | `MODEL_CHECKED` |
| `INV-05` | `apps/brain/src/outbox.ts` | — | `INV-05: Outbox idempotency keys deduplicate repeated enqueues` | — | `PROPERTY_TESTED` |
| `INV-06` | `apps/brain/src/brain-store.ts` | `STATE_MACHINE_MODELS/worker-lease-fencing-fsm.md` (`M4_WorkerLease_Fencing_2Worker`) | `INV-06: Worker lease fencing prevents double-commit after TTL takeover` | — | `MODEL_CHECKED` |
| `INV-07` | `apps/brain/src/security.ts` | — | `INV-07: SSRF guard blocks loopback, private ranges, metadata, and non-HTTP schemes` | — | `PROPERTY_TESTED` |
| `INV-08` | `apps/gateway/src/webhook-verify.ts` | — | `INV-08: Webhook verifiers fail closed across 100 empty-secret and malformed-signature cases (CE-04)` | `COUNTEREXAMPLES/CE-04_webhook_empty_secret.md` | `PROVEN` |
| `INV-09` | `packages/memory/src/engine/context-budget.ts` | — | `INV-09: Context budgeter never exceeds token cap under adversarial inputs` | — | `PROPERTY_TESTED` |
| `INV-10` | `packages/memory/src/memory-store.ts` | — | `INV-10: FileMemoryStore reconciles WAL hot state to JSON snapshots after crash recovery (CE-05)` | `COUNTEREXAMPLES/CE-05_hot_state_crash_checkpoint_drift.md` | `TESTED_BUT_NOT_PROVEN` |
| `INV-11` | `packages/protocol/src/emotion.ts` | — | `INV-11: Emotion PAD vector clamping and decay stay finite within [-1, 1]` | — | `TESTED_BUT_NOT_PROVEN` |
| `INV-12` | `apps/mcp-host/src/job-manager.ts`, `apps/mcp-host/src/auth.ts` | — | `INV-12: MCP host auth fails closed and job manager preserves terminal states` | — | `TESTED_BUT_NOT_PROVEN` |

---

## 2. How to Re-Run Locally

1. **Formal Model Checker**:
   ```powershell
   node docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs
   ```
2. **System Invariant Regression Suite**:
   ```powershell
   node ./node_modules/vitest/vitest.mjs run tests/regression/system-invariants.test.ts
   ```
   *(If local `.env` permissions trigger `EPERM`, pass `--config` pointing to a temp config with `envDir: process.env.TEMP`.)*
3. **Full Five-Pillar Verification**:
   ```powershell
   node --disable-warning=ExperimentalWarning --import tsx scripts/verify.ts --pillar=all
   ```
4. **Typecheck (14/14 targets including `tsconfig.tests.json`)**:
   ```powershell
   node scripts/ci/run-typecheck.mjs
   ```
