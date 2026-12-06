# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-06 (Wave 2 `#66/#67/#68/#75` merged on `main` `436a23c`; Wave 3 `#69/#70/#78` integrated on `feat/wave3-persona-3d` in `../Neeko-wt-wave3`, `#71` deferred/excluded)
- **Active Wave**: **Wave 3 — Persona, 3D Embodiment & VRM Slimming** (`Wave 0–2` merged on `main`; **Wave 3 `#69/#70/#78` pending full Green Gate & PR/merge**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **Wave 4** (`#72` `"早安"` 0ms skip & approval dedup, `#73` dedup stubs + 3-strike loop breaker + Voice `cancel`, `#74` async idle Jev)
- **Green Gate Baseline**: Wave 2 `main` (`436a23c`) `91` test files / `585` tests (`eval:unit`: `3` files / `14` tests); Wave 3 full `pnpm typecheck && pnpm test && pnpm eval:unit` pending verification.

## 1. Completed on `main` & `feat/wave3-persona-3d`
- **Wave 1 (`#63/#77/#64/#65`, merged on `main`)**: `@neeko/telemetry` `RedactingSpanProcessor`, W3C `traceparent`, 50MB/14d rotation, Voice FDB-v3 timing & `detectNarratedFalseDone`, zero-LLM CI security redlines (`0736101`).
- **Wave 2 (`#66/#67/#68/#75`, merged on `main` `436a23c`)**: Single-box patrol + read-time `loadLiveMoodState` + `AbortSignal` + tainted isolation + CJK FTS5 (`#66`); full `getVoiceContext()` + 21 MindMem slots + byte-stable IM/Voice memory contexts (`#67`); Conway `MindReasoner` + work-mode `silent_inform` + chunked Dreaming v2 (`#68`); slow-clock `AnticipatoryTriggerCard`s + `open-loop-engine.ts` (`#75`).
- **Wave 3 (`#69/#70/#78`, on `feat/wave3-persona-3d` in `../Neeko-wt-wave3`; `#71` deferred/excluded)**:
  - **#69 Persona & Prompt Cache**: `soul/CORE.md` + `soul/ops/tool-routing.md` split, prefix-stable voice prompt, multi-turn IM history, gentle sanitization (`persona.ts`, `openai-compatible-provider.ts`).
  - **#70 Embodiment & Foley**: Channel-selective choreography interrupts + per-channel/clip TTLs, 5-vowel MFCC lipsync (`fftSize=512`), runtime `overrideBlink` guard, double-nod & inertializer handoff fixes, `VRMUtils.combineSkeletons/combineMorphs`, hardened `FoleySoundBank` (25–30ms fade) & `FoleyDirector` (1.8s cooldown, VAD guard, TTS mutual exclusion).
  - **#78 VRM Slimming**: Slimmed `apps/client/public/models/neeko.vrm` (~9.44 MB; script-reported VRAM 176.54 MB → 22.29 MB), `public/basis/` transcoder + `attachKtx2Loader` wired in `vrm-loader.ts`, `scripts/slim-neeko-vrm.mjs` & asset budget tests.

## 2. Stratified Roadmap Baseline
- **P0 Core Order**: Wave 1 *(Merged)* → Wave 2 *(Merged `436a23c`)* → Wave 3 P0 (`#69/#70/#78` *On branch*, `#71` *Deferred/excluded*) → Wave 4 P0 (`#72`, `#73`, `#74`).
- **Reserved / Condition-Triggered**: Full `FadeMem`, `HaluMem`, `llm-dream` quote gate, `Kindroid` backoff, `OP-Bench`, LLM Wiki Flash pre-filter, 0.8B/2B Mind Selector fine-tuning (`docs/IDEAS_BACKLOG.md`).

## 3. Next Concrete 30-Min Step (For Next Session)
1. **Verify & Merge `feat/wave3-persona-3d`**: Run full `pnpm typecheck && pnpm test && pnpm eval:unit` + `390x844` visual verification, then PR/merge into `main` (close `#69`, `#70`, `#78`; remove `../Neeko-wt-wave3`).
2. **Proceed to Wave 4**: Start `#72` / `#73` / `#74` in isolated worktrees.
3. **Deployment / Unverified Notes**: `apps/mcp-host` does not load root `.env`; live commercial LLM, real-phone voice E2E, and real-device mobile VRAM checks remain pending deployment.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat` *(Tool Brain, Mind Reasoner, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
