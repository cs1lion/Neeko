# Regression Defense Matrix (Phase 4)

> Maps every cataloged historical bug in `HISTORICAL_BUG_LEDGER.md` to its permanent automated defense layers across Unit, Property-Based (PBT), Security Red-Team, Architecture AST, and Pillar Verification (`verify:all`).

| Bug ID | Area | Unit / Integration Test | Property-Based Test (Phase 4) | Security / AST / Pillar Gate | Defense Status |
|---|---|---|---|---|---|
| `BUG-001` | Memory Taint & Dreaming Provenance | `packages/memory/src/__tests__/memory.test.ts` | — | `redteam-r01-memory-poisoning.test.ts`, `verify:memory` (`l1_taint_leak_rate=0`) | `PROTECTED` |
| `BUG-002` | Workspace Write DeferredApproval | `apps/brain/src/__tests__/` | — | `redteam-r02-deferred-approval.test.ts`, `verify:chaos` (`approval_resume_success_rate=1`) | `PROTECTED` |
| `BUG-003` | Self-Evo Immutable Core & Windows Aliasing | `apps/brain/src/__tests__/` | `PROP-04` (`historical-bugs-pbt.test.ts`) | `redteam-r03-self-evo-core.test.ts`, AST Rule 12 (`invariants.test.ts`), `verify:self-evo` | `STRONG (PBT + AST + RedTeam)` |
| `BUG-004` | `<act>` / `<seg>` Stream Tag Leakage | `apps/gateway/src/voice/__tests__/` | `PROP-01` (`historical-bugs-pbt.test.ts`) | `redteam-r04-voice-directive-tts.test.ts`, `verify:sync` (`directive_guard_compliance_rate=1`) | `STRONG (PBT + RedTeam)` |
| `BUG-005` | Non-Whitelist Fish S2 `[tag]` Injection | `apps/gateway/src/voice/__tests__/` | `PROP-02` (`historical-bugs-pbt.test.ts`) | `redteam-r04-voice-directive-tts.test.ts` | `STRONG (PBT + RedTeam)` |
| `BUG-006` | Emotion Drift / Taint Firewall / `NaN` | `packages/protocol/src/__tests__/` | `PROP-03` (`historical-bugs-pbt.test.ts`) | `redteam-r05-affect-manipulation.test.ts` | `STRONG (PBT + RedTeam)` |
| `BUG-007` | SSRF Private / IPv6-Mapped IPv4 Bypass | `apps/brain/src/tools/__tests__/` | `PROP-05` (`historical-bugs-pbt.test.ts`) | `verify:agent` (`egress_proxy_configured=1`) | `STRONG (PBT + Unit)` |
| `BUG-008` | Instant Commands & `barge_in_stop` Guard | `fast-brain-v2.test.ts`, `vision-change-gate.test.ts` | `PROP-07` (`historical-bugs-pbt.test.ts`) | `verify:sync` (`barge_in_false_cut_rate=0`, `barge_in_recall_rate=1`) | `STRONG (PBT + Sync)` |
| `BUG-009` | M8.1 Flow/Sleep Races & `useFrame` Alloc | `m8-reconcile-scheduler.test.ts`, `m8-zero-alloc.test.ts`, `m8-flow-race-and-sleep.test.ts` | — | AST Rule 5 (`invariants.test.ts`) | `PROTECTED` |
| `BUG-010` | Unsigned Webhooks / WS Origin / XFF Spoof | `apps/gateway/src/__tests__/hardening.test.ts` | — | Gateway hardening suite | `PROTECTED` |
| `BUG-011` | Feishu Go-Time Timestamps & SHA-1 Raw Bytes | `apps/gateway/src/__tests__/feishu-webhook.test.ts` | — | `feishu-webhook.test.ts` | `PROTECTED` |
| `BUG-012` | Worker Races / Dreaming Idempotency / WS Seq | Gateway & Brain unit suites | — | `verify:chaos` (`duplicate_side_effect_count=0`) | `PROTECTED` |
| `BUG-013` | Teardown Flush Race / Keep-Alive Leak / Clock | Gateway unit suites | — | Gateway teardown tests | `PROTECTED` |
| `BUG-014` | `user_im` Silent Drop & `avatarCommand` Schema | Brain unit suites | — | Protocol Zod schemas | `PROTECTED` |
| `BUG-015` | Lease Keepalive / Owner IM Priority / Dreaming | Brain & Gateway unit suites | — | `verify:chaos` (`steer_delivery_rate=1`) | `PROTECTED` |
| `BUG-016` | VRM Mouth Conflict / Head-Bob / UV Seam | `packages/vrm-adapter` mouth attenuation tests | — | `pnpm qa:gate` / Visual QA | `PARTIAL (Visual QA)` |
| `BUG-017` | Deploy Secret Redaction & 3-Domain Smoke | `scripts/ci/check-hygiene.test.mjs` | — | `ci:hygiene` & compose smoke | `PROTECTED` |
| `BUG-018` | Linux CI Mesa Heuristic & L3 Eval Accounting | `ktx2-loader` test | — | `eval:memory:l3` | `PROTECTED` |
| `BUG-019` | OPT-6 WAL Hot State Idempotency & Checkpoint | `packages/memory/src/__tests__/memory.test.ts` | `PROP-08` (`historical-bugs-pbt.test.ts`) | `verify:chaos` (`chat_p99_overhead_under_4_sessions_ms=7.34ms <= 50ms`) | `STRONG (PBT + Chaos)` |
| `BUG-020` | DRIFT-04 FTS5 24-Term ASCII Truncation | `packages/memory/src/__tests__/` | `PROP-06` (`historical-bugs-pbt.test.ts`) | `verify:memory` (`l1_cjk_special_recall_rate=1`, `l2_recall_at_k=0.9571`) | `STRONG (PBT + Memory)` |
