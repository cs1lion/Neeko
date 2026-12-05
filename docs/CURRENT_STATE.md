# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-05 (Completed `#65` Wave 1.3 zero-cost deterministic CI redlines on `feat/issue-65-eval-guardrails` after `#64` / `PR #80`)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` Done; `Wave 1.1` `#63` Done; `Wave 1.1b` `#77` Done / `PR #79`; `#64` Done / `PR #80`; **`#65` PR ready**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **`#78`** *(Parallel `<=30MB` VRM Slimming + VRM budget guard)* → **Wave 2** (`#66`, `#67`, `#68`, `#75` after scope re-trim)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `86` test files / `567` tests passing (default `pnpm test`, Windows)

## 1. Completed in Wave 1 (#63, #77, #64) & #65 (PR Ready)
- **Shipped in `#63` & `#77` (`df7bdd6`)**: `@neeko/telemetry` unified `RedactingSpanProcessor` (JSONL + OTLP + 4 PII regexes), verbatim `span.events`, 50MB/14d native rotation, W3C `traceparent` across Gateway→Brain→MCP, SQLite v4 `traceparent`, zero-SDK `apps/client`, `neeko.voice.turn` span + Stage B Persona / Voice LLM / Dreaming usage spans.
- **Shipped in `#64` (`f2ee0c0`)**: early async `toolDispatchRequests` dispatch before `ttsSendChain`/`finishText()`, `state.userSpeaking` guard inside `fillerTimer`, `VoiceTurnTelemetry` FDB-v3 3-stage latencies, and `detectNarratedFalseDone`.
- **Implemented in `#65` (`feat/issue-65-eval-guardrails`)**: slimmed 0-LLM deterministic redlines without premature `@neeko/eval` package — dual-sink PII boundary & non-false-positive Luhn/IIN checks (`redacting-span-processor.test.ts`), `GovernedBrain` approval CAS anti-replay & single-turn external injection write-lock across all 5 untrusted prefixes, runaway identical tool-call loop hard-capped at `DEFAULT_MAX_TOOL_TURNS=4` (`governed-brain-redlines.test.ts`), single-source `BANNED_CUSTOMER_SERVICE_PATTERNS` / `containsBannedCustomerServiceTone` (`persona.ts` + `brain-core.test.ts`), and `pnpm eval:unit`. *(Smart same-args 3-strike loop breaker stays in `#73`; VRM VRAM/morph budget guard stays in `#78`.)*

## 2. Stratified Roadmap Baseline (2026-12-04 Anti-Overengineering Audit)
- **P0 Core Execution Order**: `#77` *(Done)* → `#64` *(Done)* → `#65` *(PR)* (0-cost deterministic CI redlines) → Wave 2 P0 bugfixes (`fireDueTimers()`, `loadLiveMoodState()`, `AbortSignal`, `tainted`, CJK 2-gram FTS5, `security.ts`, IM/Voice context split, Gateway 3–5 memory cards) → Wave 3 P0 (`tool-routing.md` split, true multi-turn IM, selective interrupts, MFCC 5-vowel, `overrideBlink`, `combineMorphs`, `#78` `<=30MB` VRM) → Wave 4 P0 (dedup stubs, 3-strike loop breaker, Voice `cancel`, `"早安"` skip, idle Jev async).
- **Advanced Specs & Condition-Triggered**: Deeper designs (full `TMA-NM`, `HaluMem`, `llm-dream`, `FadeMem`, `Homeostasis`, 4-stem `OralAudioArbiter`, 3-table Checkpointer, `SayPlan`) remain preserved in Issue Advanced sections with clean interfaces; compute/ops-heavy tracks (`#71` Storylets/Deco, `#74` Colab/2B/35B R&D) are `P2` condition-triggered in `docs/IDEAS_BACKLOG.md`.

## 3. Eval Scorecard Baseline (Wave 1 Populating Live Metrics)
- Unit/Integration Gate: `86` files / `567` tests green (`pnpm eval:unit`: `3` files / `14` tests) | Wave 1 deterministic CI redlines (`#65`) wired

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Merge `#65` PR** into `main`, remove `../Neeko-wt-65` worktree, and `git pull` on `main`.
2. **Proceed to `#78` (`<=30MB` KTX2 VRM slimming + budget guard)** or **Wave 2 (`#66` after scope re-trim)**.
3. **Deployment note**: `apps/mcp-host` does not load root `.env` (containers must inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`).

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn` *(with FDB-v3 3-stage latencies & `narrated_false_done`)*, `gen_ai.chat` *(Tool Brain, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
