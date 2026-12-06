# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-06 (Completed & merged **Wave 4 P0** `#74/#72/#73` on local `main`; pending remote push)
- **Active Wave**: **Wave 0–4 P0 Core Complete** (`Wave 0–4 P0` on local `main`; **Next: push & 3D front-view visual polish**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: Push Wave 4 commits to `origin/main` & close `#72/#73/#74` P0; revisit 3D front-view visual polish; `#71` & Jev model R&D remain condition-triggered
- **Green Gate Baseline**: `pnpm typecheck && pnpm test && pnpm eval:unit` — `99` test files / `619` tests passing (`eval:unit`: `3` files / `16` tests) + `390×844` `60 FPS | DC 68 | TRI 62.5k` on Windows

## 1. Completed on `main`
- **Wave 1 (`#63/#77/#64/#65`, merged on `main`)**: `@neeko/telemetry` `RedactingSpanProcessor`, W3C `traceparent`, 50MB/14d rotation, Voice FDB-v3 timing & `detectNarratedFalseDone`, zero-LLM CI security redlines (`0736101`).
- **Wave 2 (`#66/#67/#68/#75`, merged on `main` `436a23c`)**: Single-box patrol + read-time `loadLiveMoodState` + `AbortSignal` + tainted isolation + CJK FTS5 (`#66`); full `getVoiceContext()` + 21 MindMem slots + byte-stable IM/Voice memory contexts (`#67`); Conway `MindReasoner` + work-mode `silent_inform` + chunked Dreaming v2 (`#68`); slow-clock `AnticipatoryTriggerCard`s + `open-loop-engine.ts` (`#75`).
- **Wave 3 (`#69/#70/#78`, merged on `main`; `#71` deferred/excluded)**:
  - **#69 Persona & Prompt Cache**: `soul/CORE.md` + `soul/ops/tool-routing.md` split, prefix-stable voice prompt, multi-turn IM history, gentle sanitization (`persona.ts`, `openai-compatible-provider.ts`).
  - **#70 Embodiment & Foley**: Channel-selective choreography interrupts + per-channel/clip TTLs, 5-vowel MFCC lipsync (`fftSize=512`), runtime `overrideBlink` guard, double-nod & inertializer handoff fixes, `VRMUtils.combineSkeletons/combineMorphs`, hardened `FoleySoundBank` (25–30ms fade) & `FoleyDirector` (1.8s cooldown, VAD guard, TTS mutual exclusion).
  - **#78 VRM Slimming**: Slimmed `apps/client/public/models/neeko.vrm` (~9.44 MB; script-reported VRAM 176.54 MB → 22.29 MB), `public/basis/` transcoder + `attachKtx2Loader` wired in `vrm-loader.ts`, `scripts/slim-neeko-vrm.mjs` & asset budget tests.
- **Wave 4 P0 (`#74/#72/#73`, merged on local `main`)**:
  - **#74 Idle Jev Async**: Idle voice turns (`!assistantBusy`) use 0ms `DeterministicFastDecisionFallback` and run `fastDecisionProvider.decide()` asynchronously in `pendingDecisionPromises` to refresh next-turn reaction (`voice-coordinator.ts`).
  - **#72 Greeting Skip & Approval Dedup**: Pure greetings (`isPureGreetingWithoutToolIntent`) skip Stage A Tool Brain (`0ms`) while preserving `MindReasoner` + Stage B memory awareness; single-turn canonical approval dedup (`buildCanonicalApprovalKey`) prevents duplicate approval cards (`governed-brain.ts`).
  - **#73 Stub Cleanup, 3-Strike Breaker & Voice Cancel**: `resolveExcludedBuiltinStubNames` hides overlapping stubs + `website.update_page` when real plugins load (`actions.ts`, `main.ts`); 3-strike loop breaker aborts repeated-arg or 3-error tool loops with `tool_loop_broken` `ToolFact` (`governed-brain.ts`, `persona.ts`); `POST /internal/inbox/:id/cancel` + `AbortSignal` + Gateway `cancelledTaskIds` drop late/cancelled voice results without TTS or IM fallback (`brain-core.ts`, `http-server.ts`, `voice-coordinator.ts`, `voice.ts`).

## 2. Stratified Roadmap Baseline
- **P0 Core Order**: Wave 1 *(Merged)* → Wave 2 *(Merged `436a23c`)* → Wave 3 P0 (`#69/#70/#78` *Merged*, `#71` *Deferred/excluded*) → Wave 4 P0 (`#74/#72/#73` *Local `main`, pending push*).
- **Reserved / Condition-Triggered**: Full `FadeMem`, `HaluMem`, `llm-dream` quote gate, `Kindroid` backoff, `OP-Bench`, LLM Wiki Flash pre-filter, 0.8B/2B Mind Selector fine-tuning, Colab L4 `Jev-Tiny`/`JEV-VAD` & 35B judge, 3-table Checkpointer, `SayPlan` (`docs/IDEAS_BACKLOG.md`).

## 3. Next Concrete 30-Min Step (For Next Session)
1. **Push & Issue Sync**: Push local `main` to `origin/main` and close/update `#72`, `#73`, `#74` (recording condition-triggered Jev R&D in backlog).
2. **3D Front-View Polish & Model Sync**: Revisit 3D front-view visual polish; on fresh clones, copy slimmed `neeko.vrm` (~9.44 MB) or run `node scripts/slim-neeko-vrm.mjs`.
3. **Deployment / Unverified Notes**: `apps/mcp-host` does not load root `.env`; live commercial LLM, real-phone voice E2E, front-angle VRM close-up & real-device mobile VRAM checks remain pending deployment.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat` *(Tool Brain, Mind Reasoner, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
