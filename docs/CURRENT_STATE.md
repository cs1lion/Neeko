# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-17 (`main` integrates turnkey assets onboarding + dual-character asset sets on `feat/dual-character-assets`: default `neeko_v3.vrm` + 2D Live2D v3 bundled, classic G7 / classic-v2 switchable)
- **Active Plan**: **Fast Brain v2** ([docs/FAST_BRAIN_V2_PLAN.md](FAST_BRAIN_V2_PLAN.md)) P0 & P1 voice track complete (`GeminiDecisionProvider` / `OpenAiDecisionsProvider`, `VoiceBudgetTracker` billing, `voice.vad.endpoint_hint`, `voice.instant_command` end-to-end); M8 (`900f59b`) & CI governance ([ecosystem review](audit/ecosystem-enhancement-review-2026-12-16.md), [growth review](audit/growth-architecture-review-2026-12-16.md)) merged on `main`.
- **Current Slice**: **Fast Brain v2 Hotfixes** `[x]` (`voice.instant_command` wired for mute/camera/2D↔3D/outfit, pure `barge_in_stop` silence without re-triggering LLM, 350ms partial prewarm window with in-flight reuse & fresh client dist build). Prior P0/P1 (`b4f5161`, `99e650d`) delivered Change-Gate, early tool dispatch, hosted typed adapters & adaptive VAD endpoint.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 14/14; `pnpm ci:hygiene` PASS; `pnpm capabilities:check` PASS; `pnpm test` PASS (183 files / 1054 tests incl. Fast Brain v2 24/24); `@neeko/client build` PASS; `pnpm eval:golden` 29/29; `pnpm verify:all` 5/5 pillars; `pnpm verify:closure` 6/6 acts·73 checks; `eval-memory-l3.ts --dry-run` PASS.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` — integration tree with PR #86/#87 + Fast Brain v2 P0 & P1 voice merged
  - Registered worktrees: project + 3 dirty retained worktrees (`agent-a6da4053522e9c45a`, `agent-ab45f82c9638f1014`, `rendering-lab-g0-e7989f`); merged `D:\Neeko-fast-brain` pruned; stash `m12-wip-projection-subscribers` retained
  - Legacy unregistered `D:\Neeko-*` data/experiment dirs and `D:\neeko-p0-backup` bundles retained untouched (no git metadata; cannot prove superseded)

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
- **Dual Character Assets** `[x]`: `feat/dual-character-assets` adds bundled Live2D v3 (`apps/client/public/neeko-assets/v3/`, 46 parts, default), keeps classic-v2 at `/neeko-assets` (59 runtime parts) — `sets.json` catalog + 2D pill / `?live2d=classic-v2` switch; default 3D `neeko_v3.vrm` via Release `assets-vrm-v3` (`pnpm assets:vrm --set v3|g7|all`), classic G7 switch in Creator Drawer / `?model=g7`; `pnpm assets:live2d` sync script + `NEEKO_LIVE2D_V3_ROOT` dev override.

## 2. Next Concrete Step
1. Merge `feat/dual-character-assets` (dual asset sets default v3 + classic switchable) after review; verify v3 VRM/Live2D in real iPhone Safari.
2. Optional live calibration of `NEEKO_FAST_DECISION_PROVIDER=gemini-decision` + `NEEKO_VOICE_ADAPTIVE_ENDPOINT=true` against Chinese voice samples.
3. Optional P1 follow-up: evaluate IM 10% escalation Decision API adapter in `apps/brain` (zero changes to `packages/memory`).
4. Act on [growth review](audit/growth-architecture-review-2026-12-16.md): triage Dependabot PRs #88–#92 and the 3 dirty retained worktrees / legacy `D:\Neeko-*` dirs with owner.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.