# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-10 (Merged **Bionic AV/Cognitive Closure, Phoenix OTLP & Golden Eval** `5e13bb7` on `main`)
- **Active Wave**: **Wave 0–4 P0 + MindMem+ Fast-Clock + Bionic Closure/Eval Complete** (merged `5e13bb7`; **Next: browser 3D/mic & `apps/mcp-host` live checks**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: Live-check browser 3D poke/foley/mic VAD + `apps/mcp-host` `remote_task.*`, tune `MindReasoner`/`Dreaming` model timeouts, and revisit 3D front-view visual polish (`#71` & Jev model R&D remain condition-triggered in `docs/IDEAS_BACKLOG.md`)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test && pnpm eval:unit && pnpm eval:memory && pnpm eval:golden` — `106` test files / `637` tests passing (`eval:unit`: `3`/`16`; `eval:memory`: `3`/`3` + MemReal `14/14`; `eval:golden`: `14/14`) + `390×844` `60 FPS | DC 68 | TRI 62.5k` on Windows

## 1. Completed on `main`
- **Wave 1 (`#63/#77/#64/#65`, merged on `main`)**: `@neeko/telemetry` `RedactingSpanProcessor`, W3C `traceparent`, 50MB/14d rotation, Voice FDB-v3 timing & `detectNarratedFalseDone`, zero-LLM CI security redlines (`0736101`).
- **Wave 2 (`#66/#67/#68/#75`, merged on `main` `436a23c`)**: Single-box patrol + read-time `loadLiveMoodState` + `AbortSignal` + tainted isolation + CJK FTS5 (`#66`); full `getVoiceContext()` + 21 MindMem slots + byte-stable IM/Voice memory contexts (`#67`); Conway `MindReasoner` + work-mode `silent_inform` + chunked Dreaming v2 (`#68`); slow-clock `AnticipatoryTriggerCard`s + `open-loop-engine.ts` (`#75`).
- **Wave 3 (`#69/#70/#78`, merged on `main`; `#71` deferred/excluded)**:
  - **#69 Persona & Prompt Cache**: `soul/CORE.md` + `soul/ops/tool-routing.md` split, prefix-stable voice prompt, multi-turn IM history, gentle sanitization (`persona.ts`, `openai-compatible-provider.ts`).
  - **#70 Embodiment & Foley**: Channel-selective choreography interrupts + per-channel/clip TTLs, 5-vowel MFCC lipsync (`fftSize=512`), runtime `overrideBlink` guard, double-nod & inertializer handoff fixes, `VRMUtils.combineSkeletons/combineMorphs`, hardened `FoleySoundBank` (25–30ms fade) & `FoleyDirector` (1.8s cooldown, VAD guard, TTS mutual exclusion).
  - **#78 VRM Slimming**: Slimmed `apps/client/public/models/neeko.vrm` (~9.44 MB; script-reported VRAM 176.54 MB → 22.29 MB), `public/basis/` transcoder + `attachKtx2Loader` wired in `vrm-loader.ts`, `scripts/slim-neeko-vrm.mjs` & asset budget tests.
- **Wave 4 P0 (`#74/#72/#73`, merged on `main`)**:
  - **#74 Idle Jev Async**: Idle voice turns (`!assistantBusy`) use 0ms `DeterministicFastDecisionFallback` and run `fastDecisionProvider.decide()` asynchronously in `pendingDecisionPromises` to refresh next-turn reaction (`voice-coordinator.ts`).
  - **#72 Greeting Skip & Approval Dedup**: Pure greetings (`isPureGreetingWithoutToolIntent`) skip Stage A Tool Brain (`0ms`) while preserving `MindReasoner` + Stage B memory awareness; single-turn canonical approval dedup (`buildCanonicalApprovalKey`) prevents duplicate approval cards (`governed-brain.ts`).
  - **#73 Stub Cleanup, 3-Strike Breaker & Voice Cancel**: `resolveExcludedBuiltinStubNames` hides overlapping stubs + `website.update_page` when real plugins load (`actions.ts`, `main.ts`); 3-strike loop breaker aborts repeated-arg or 3-error tool loops with `tool_loop_broken` `ToolFact` (`governed-brain.ts`, `persona.ts`); `POST /internal/inbox/:id/cancel` + `AbortSignal` + Gateway `cancelledTaskIds` drop late/cancelled voice results without TTS or IM fallback (`brain-core.ts`, `http-server.ts`, `voice-coordinator.ts`, `voice.ts`).

- **MindMem+ Fast-Clock (merged on `main` `9ba0b7b`, no issue)**: Compiled dual-clock recall in `fast-mind-engine.ts` (cue/entity/FTS5 DQA direct recall, ~0.4–1.1ms p50 at 1k–5k episodes) + confidence-gated LLM escalation in `mind-reasoner.ts` (`NEEKO_MIND_STRATEGY=fast_first|llm_preferred|fast_only`); SQLite **v6→v7** `trigger_cues_json` migration (`brain-store.ts`) with Dreaming v2 emitting 3–8 compiled `triggerCues`; `dqaExcerpts` fed into Tool Brain system parts (`governed-brain.ts`); `MemReal-Bench` kit scores `14/14` (DQA 4 + SMR-5 5 + Beyond-MindMem 5, `0` recall miss / `0` realization failure, prefix-cache stable) and `4632×`/`1605×` speedup vs 1700ms MindMem baseline at 1k/5k episodes (`pnpm eval:memory`).
- **Bionic AV/Cognitive Closure, Phoenix OTLP & Golden Eval (`5e13bb7` on `main`)**: Closed 7 AV disconnections (canonical somatic `foleyCueHint` + composite `openingExpressionHint`, `fastReaction.foleyCategory` passthrough, `head_pat_happy`/`cheek_poke_shy` VRMA pokes + zero-alloc `gestureDeltas` in `VrmAvatar`, `onSegmentStart` foley timing, Fish `speed` & MiniMax `emotion`, orthogonal `VoiceActionGuard` posture/outfit/glasses checks) and cognitive loops (`summary.todos` → `relationship.open_loop`, active-call delta sync, shared `formatMoodCue`, non-`silent_log` `user_im` guard); switched OTLP to `ProtobufOtlpHttpExporter` for self-hosted Arize Phoenix, activated all 4 reserved spans + `voice.client_telemetry`, added `pnpm seed:mindmem` (21 slots), `pnpm eval:golden` (`14/14`), and headless `scripts/live-verify-e2e.ts` (Phoenix `traceCount: 100`).

## 2. Stratified Roadmap Baseline
- **P0 Core Order**: Wave 1 *(Merged)* → Wave 2 *(Merged `436a23c`)* → Wave 3 P0 (`#69/#70/#78` *Merged*, `#71` *Deferred/excluded*) → Wave 4 P0 (`#74/#72/#73` *Merged on `main`*) → **MindMem+ Fast-Clock** (`9ba0b7b` *Merged on `main`*) → **Bionic Closure/Phoenix/Eval** (`5e13bb7` *Merged on `main`*).
- **Reserved / Condition-Triggered**: Real-MemReal-Bench LLM-judge runs (2B/Flash/35B), `llm_preferred` default switch, Full `FadeMem`, `HaluMem`, `llm-dream` quote gate, `Kindroid` backoff, `OP-Bench`, LLM Wiki Flash pre-filter, 0.8B/2B Mind Selector fine-tuning, Colab L4 `Jev-Tiny`/`JEV-VAD` & 35B judge, 3-table Checkpointer, `SayPlan` (`docs/IDEAS_BACKLOG.md`).

## 3. Next Concrete 30-Min Step (For Next Session)
1. **MindMem+ Live Check**: Default `fast_first` recall is deterministic-only; run a real IM/voice session and inspect `engine/latencyMs/confidence` for false 0ms recalls, then tune the escalation threshold (`mind-reasoner.ts`) before considering `llm_preferred`.
2. **3D Front-View Polish & Model Sync**: Revisit 3D front-view visual polish; on fresh clones, copy slimmed `neeko.vrm` (~9.44 MB) or run `node scripts/slim-neeko-vrm.mjs`.
3. **Deployment / Unverified Notes**: `apps/mcp-host` does not load root `.env`; live commercial LLM, real-phone voice E2E, front-angle VRM close-up & real-device mobile VRAM checks remain pending deployment.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat` *(Tool Brain, Mind Reasoner, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
