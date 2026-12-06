# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-06 (Completed **Wave 2** `#66 → #67 → #68 → #75` Conway/MindMem Bionic Memory V2 on `feat/wave2-memory-v2` in `../Neeko-wt-wave2`)
- **Active Wave**: **Wave 2 — Dual-Layer Memory V2 (Mem0 × MindMem)** (`Wave 0` `#62` Done; `Wave 1` `#63/#77/#64/#65` Done & merged on `main`; **Wave 2 `#66/#67/#68/#75` ready for PR/merge**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **Wave 3** (`#78` `<=30MB` VRM Slimming + budget guard, `#69` 5-layer persona & `tool-routing.md` split, `#70` `FoleyDirector` & MFCC lipsync)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test && pnpm eval:unit` — `91` test files / `585` tests passing (`eval:unit`: `3` files / `14` tests) on Windows

## 1. Completed in Wave 1 & Wave 2 (`feat/wave2-memory-v2`)
- **Wave 1 (`#63/#77/#64/#65`, merged on `main`)**: `@neeko/telemetry` `RedactingSpanProcessor`, W3C `traceparent`, 50MB/14d rotation, Voice FDB-v3 timing & `detectNarratedFalseDone`, zero-LLM CI security redlines (`0736101`).
- **Wave 2.1 (`#66`, `6da4f57`)**: Single-box `handleGatewayPatrolEvent` firing `fireDueTimers()` + `onTickSweep()`; read-time `loadLiveMoodState(clock)` + `emotionToAvatarHint` moment expiry; `AbortSignal` end-to-end cancellation + zero zombie writes; `tainted = 1` isolation + incremental `mergeUserNoteContent`; append-only multimodal `episodes` (SQLite v5) + CJK 2-gram/`Intl.Segmenter` FTS5 (`"上次"`, `"猫耳"`, `"2026-12-03"`, `"C++"`); `memory.search_notes` catalog + `memory.read_note`; tightened `security.ts` secret exfiltration regex.
- **Wave 2.2 (`#67`, `2eea797`)**: Removed `.slice(0, 1200)` truncation in `getVoiceContext()` (preserving full `CORE.md`, `user_rules.md`, live `activeMoment`); deduplicated IM `recentMessages` & removed duplicate `recordPastMessage()` writes; SQLite v6 `mental_state_slots` (21 MindMem slots, `observation` vs `hypothesis`, Recency Override confidence decay, `MoodVector` decoupling); byte-stable `buildImHotContext` vs `<=450`-tok `buildVoiceCompactMemoryContext`.
- **Wave 2.3 (`#68`, `62d0b5d`)**: Conway "Think-Before-Search" IM `MindReasoner` (`mind-reasoner.ts`, `<=16` `LinkedEvidence`, non-sycophantic stance, verified by golden writing-reminder test); work-mode `silent_inform` Contextual Membrane; Chunked Cursor Dreaming v2 (`dreaming-v2.ts`, `<=40`/batch, 18s `AbortSignal`, `<=10%` daily budget, `setImmediate` yield, zero cursor advance on abort).
- **Wave 2.4 (`#75`, `29319dd`)**: Slow-clock `compileSpeculativeWorkingSelf` (3–5 situational `AnticipatoryTriggerCard`s + `PreVerbalSomaticPriming` within `<=450` tok); Gateway 0ms in-memory `matchAnticipatoryCards` + `firedCardIds` call dedup + `voice.ready` `somaticPriming`; `open-loop-engine.ts` (`00:00–07:00 CST` quiet-hours deferral to `07:05`, auto-cancel on IM/voice resolution).

## 2. Stratified Roadmap Baseline
- **P0 Core Order**: Wave 1 *(Done)* → Wave 2 *(Done on branch)* → Wave 3 P0 (`#78` `<=30MB` VRM, `#69` `tool-routing.md` split + multi-turn IM + Voice prefix cache, `#70` selective interrupts + MFCC 5-vowel + `overrideBlink` + `combineMorphs` + basic `FoleyDirector`) → Wave 4 P0 (`#72` `"早安"` 0ms skip & approval dedup, `#73` dedup stubs + 3-strike loop breaker + Voice `cancel`, `#74` async idle Jev).
- **Reserved / Condition-Triggered**: Full `FadeMem`, `HaluMem`, `llm-dream` quote gate, `Kindroid` backoff, `OP-Bench`, LLM Wiki Flash pre-filter, 0.8B/2B Mind Selector fine-tuning (`docs/IDEAS_BACKLOG.md`).

## 3. Next Concrete 30-Min Step (For Next Session)
1. **Review & Merge `feat/wave2-memory-v2`** into `main` (and remove `../Neeko-wt-wave2` worktree + `git pull` on `main`; close `#66`, `#67`, `#68`, `#75` on merge).
2. **Proceed to Wave 3**: `#78` (`<=30MB` KTX2 VRM slimming + budget guard) or `#69` (`soul/ops/tool-routing.md` extraction & multi-turn IM).
3. **Deployment note**: `apps/mcp-host` does not load root `.env`; live commercial LLM / real-phone voice E2E for Wave 2 remains unverified until deployed.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat` *(Tool Brain, Mind Reasoner, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
