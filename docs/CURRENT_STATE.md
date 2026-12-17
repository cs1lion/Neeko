# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-17 (`main @ 0557f8a` integrates repo slimming, PR #93/#94 16 omitted bug fixes, and PR #95 turnkey dual-character assets: default `neeko_v3.vrm` + 2D Live2D v3 bundled, classic G7 / classic-v2 switchable)
- **Active Plan**: **Turnkey Repo & Dual-Character Closure** complete on `main`; next UX track is room polish (collapsible text chat capsule & mobile HUD) plus live voice calibration ([docs/FAST_BRAIN_V2_PLAN.md](FAST_BRAIN_V2_PLAN.md)).
- **Current Slice**: **Repo Slimming, 32-Defect Closure & Turnkey Onboarding** `[x]` (PR-1–PR-4, PR #93 `f482207`, PR #94 `14734f9`, PR #95 `0557f8a` merged on `main`).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` 14/14 PASS; `pnpm lint:arch` 14/14 PASS; `pnpm ci:hygiene` PASS (1040 tracked files + 14/14); `pnpm capabilities:check` PASS (32/32); `public-assets-integrity` 58/58; `onboarding-assets` + `sync-live2d-assets` 6/6; `setup --no-download` & `fetch-vrm --check --set all` PASS; PR #93/#94 full `pnpm test` verified prior to merge.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` — clean single worktree (`0` dirty files, `0` stashes, all merged feature & temp worktrees pruned).
  - Release tags `assets-vrm-v3` and `assets-vrm-g7` published & SHA-256 verified locally (`neeko_v3.vrm`, `neeko_g4_v2.vrm`).

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: session projection (<2ms), SessionMonitor, RoomAmbient/HudBridge/CollaborativeMemory dual-WS fan-out, Deferred Stage B narration, persisted idempotency (`dea2fbd`, `72ff230`, `8a03e35`, `1c009d2`, `4aaebd7`, `f6d4d13`).
- **M2** `[x]`: nonlinear AffectStimulus/AffectDelta, 9 primary stimuli, Stage B/voice taint firewall, emotional residue episodes, room-entry somaticPriming (`4aaebd7`, `8ace5a1`).
- **M3** `[x]`: `@neeko/memory` engine + standalone `memory.sqlite` + v7 migration, Rule 13, FTS5+CJK / Top-8, live-delta, fast-recall 25ms fuse, `SplitBrainStore` routing (`3358e76`, `1f717d0`, `f37bb9d`, `3541485`, `25f5e9f`, `308a7d7`).
- **M4** `[x]`: TTS prosody, VRMA timing, 25-channel expressions, SAIBA PerformanceScore IR, headless session orchestrator, VRM/Live2D BodyRealizer, somatic bias, protocol/brain/client tests (`7dab007`, `44e4771`).
- **M5** `[x]`: numeric-only TelemetryDigestor, Self-Evo bridge, production span attrs (`b6fc107`, `3985c20`, `fd4bbb3`).
- **M6** `[~]`: M6.1 `c72d511` deterministic closure 6/6·73 checks PASS; M6.2 `439b58f` compose/digest/network isolation; live LLM/mic and slow image rebuild still environment-blocked.
- **M7** `[x]`: evidence view/provenance, flexible mind routing, hybrid escalation gate, cross-channel closure, Dreaming preview/baseline guards, causal `asOfIso`, 50-probe SMR benchmark (`c47cd55`…`52c73b6`, see [M7 evolution log](memory/M7_EVOLUTION_LOG.md)).
- **M8** `[x]`: M8.1 flow-race fixes + M8.2 prompt/expressions + M8.3 OralAudioArbiter + M8.4 `@neeko/live2d` + M8.5 Live2D canvas/hot-swap merged on `main` (`900f59b`, `4d0b4f4`).
- **G0–G8 Rendering LookDev** `[x]`: `neeko_g4_v2.vrm` LookDev polish, KTX2 textures, bangs shadow, material/outline fixes (`4a9749d`, `e9ea099`, `83ea2d6`).
- **CI Governance & P0 Borrowings** `[x]`: PR #86 (`ceed618`) + Dependabot PR #87 (`b75fe0a`).
- **Fast Brain v2 P0** `[x]`: Slice 1 (`8e56920`), Slice 2 & 3 (`6155730`), docs (`b08d4aa`) merged into `main` (`b4f5161`).
- **Fast Brain v2 P1 Voice** `[x]`: `GeminiDecisionProvider` (`audio/wav` + text), `OpenAiDecisionsProvider` (text-only), `VoiceBudgetTracker.recordDecisionTokens`, adaptive VAD endpoint (`voice.vad.endpoint_hint`), and hotfixes (`voice.instant_command` E2E, pure `barge_in_stop` silence, 350ms partial prewarm window) merged into `main`.
- **Repo Slimming, Bug Closure & Turnkey Onboarding** `[x]`: untracked caches/deepresearch (`ce9a3bd`–`d59074e`), deploy/CI/voice/runtime fixes (`0d51c1c`–`1c5c5c3`), PR #93 backend/voice/security/memory 11-item closure (`f482207`), PR #94 Live2D/client/voice UI 5-item closure (`14734f9`).
- **Dual Character Assets** `[x]`: merged via PR #95 (`0557f8a`) — symmetric Live2D `v3/` (46 parts, lossless <2 MiB, default) & `classic-v2/` (59 parts) + `sets.json`; unified `vrm-manifest.json` (`neeko_v3.vrm` default + G7 classic, missing-model UI badge) + 2D/3D linked & independent toggles in client + showcase (`?character=`, `?live2d=`, `?model=`).

## 2. Next Concrete Step
1. Verify v3 VRM/Live2D & dual-character switching in real iPhone Safari; plan PR-6 room UX polish (collapsible text chat capsule + mobile HUD).
2. Optional live calibration of `NEEKO_FAST_DECISION_PROVIDER=gemini-decision` + `NEEKO_VOICE_ADAPTIVE_ENDPOINT=true` against Chinese voice samples.
3. Optional P1 follow-up: evaluate IM 10% escalation Decision API adapter in `apps/brain` (zero changes to `packages/memory`).
4. Act on [growth review](audit/growth-architecture-review-2026-12-16.md): triage Dependabot PRs #88–#92 with owner.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.