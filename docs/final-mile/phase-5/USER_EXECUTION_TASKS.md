# User Execution Tasks (Phase 5)

**Status**: All automated Phase 5 verification gates (model checker, 12/12 invariant regressions, 72/72 targeted Vitest suites, 14/14 typecheck targets, and 5/5 `verify:all` pillars) have already passed locally on `main`.

The items below are optional follow-up actions that require owner judgment or external/CI environment access:

1. **Wire Phase 5 Checks into CI Pipeline (Optional)**
   - Add `node docs/final-mile/phase-5/PROOF_ARTIFACTS/run-model-checks.mjs` and `tests/regression/system-invariants.test.ts` to the CI workflow so future refactors cannot regress `INV-01`..`INV-12`.
2. **Review `SqliteBrainStore.renewLease` Fake-Clock Policy (Optional / Low Priority)**
   - As documented in `STATE_MACHINE_MODELS/worker-lease-fencing-fsm.md` (`M4`), `renewLease` currently allows a worker holding the active `lease_id` to refresh an expired lease when no other worker has taken over, preserving compatibility with fake-clock unit tests (`brain-governance.test.ts`, `affective-closure.test.ts`, `brain-core.test.ts`). Double-commit is still strictly prevented by `completeEvent`'s `lease_id` fencing. If you later migrate those tests to explicit heartbeat ticks, tightening `renewLease` with `AND expires_at > ?` is a clean follow-up.
3. **Audit Production Webhook Secrets (Recommended Operational Check)**
   - `CE-04` closed the fail-open empty-secret bug in `apps/gateway/src/webhook-verify.ts`. Verify that deployed `.env` / secret managers populate non-empty values for GitHub, Email, and MCP-Host webhook secrets; any unset secret will now strictly reject incoming webhooks (`401`/`403`) instead of silently accepting forged signatures.
4. **Phase 3 Deferred Decision (`P3-5` Offline Scripts)**
   - Unchanged from Phase 3: `scripts/blender/`, `scripts/derived/`, and `apps/rendering-lab/experiments/anime-material-lab/` remain untouched pending your explicit confirmation to archive or remove.
