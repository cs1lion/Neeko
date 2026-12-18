# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-18 (`main` + PR #100 dual-VRM performance; owner-approved VRM license metadata corrected and pre-releases `assets-vrm-v3-20261218` / `assets-vrm-g7-20261218` published with manifest synced)
- **Active Plan**: **Dual VRM Performance Polish** `[x]` merged via PR #100 and pre-release assets published; next track is real iPhone Safari / full HUD / full-body verification (then promote pre-releases to formal), optional live voice calibration ([docs/FAST_BRAIN_V2_PLAN.md](FAST_BRAIN_V2_PLAN.md)), and P1 debt triage ([growth review](audit/growth-architecture-review-2026-12-16.md)).
- **Current Slice**: **Dual VRM Release Metadata & Pre-release** `[x]` — v3/G7 candidate metadata corrected with owner approval (`authors=cs1lion`, `version=1.0.0`, `allowRedistribution=true`, `modification=allowModificationRedistribution`, `avatarPermission=everyone`, `commercialUsage=personalNonProfit`, `creditNotation=required`) via `scripts/derived/patch-vrm-license.mjs` (JSON meta only, BIN byte-identical); uploaded as pre-releases, readback hashes verified, manifest/onboarding tests synced; old `assets-vrm-v3` / `assets-vrm-g7` releases preserved.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` 14/14 PASS; `pnpm lint:arch` 14/14 PASS; `pnpm ci:hygiene` PASS; `pnpm capabilities:check` PASS (32/32); `pnpm test:unit --maxWorkers=2` PASS (196 files / 1143 tests); `pnpm test:platform` PASS (5/5, CI); `@neeko/client` & `@neeko/showcase` builds PASS; `assets:vrm --set all --check` PASS (new hashes); `assets:live2d --set all --check` PASS (`v3` 57 parts / `classic-v2` 59 parts).
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` — clean single worktree.
  - Release tags `assets-vrm-v3-20261218` & `assets-vrm-g7-20261218` (pre-release, pending device verification), `assets-vrm-v3` & `assets-vrm-g7` (old source assets preserved), and `assets-live2d-v3` published; `classic-v2` (59 parts / 8.74 MiB) & `v3` (57 parts / 15.01 MiB) synced & verified in WebGL2.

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
- **Dual Character Assets** `[x]`: merged via PR #95 (`0557f8a`) — symmetric Live2D `v3/` (`v3.7`: 57 parts / 6,285 verts / 10,172 tris via 20 NB3 plates, lossless `< 2 MiB`, default) & `classic-v2/` (59 parts) + `sets.json`; unified `vrm-manifest.json` (`neeko_v3.vrm` default + G7 classic) + 2D/3D linked/independent toggles in client + showcase.
- **Final Hygiene & Orchestrator Flush** `[x]`: PR #96 (`86ff0da`) redacted devlog emails, unified `NEEKO_OWNER_TOKEN` UI copy & refreshed docs; PR #97 (`c8ef93f`) moved room interaction flush scheduling into headless `ClientSessionOrchestrator` with visibility/idle/dispose guards.
- **Room UX Polish (PR-6)** `[x]`: merged via PR #98 (`fa42d9c`) — authenticated `/ws` `room.chat` pipeline with `roomOnly` reply isolation (`RoomChatCapsule`), mobile `< sm` HUD streamlining (`ConnectionBadge`, `Live2DCanvas`, compact dock), and 2D/3D `CreatorDrawer` control separation (`getCreatorDrawerCapabilities`).

## 2. Next Concrete Step
- 2026-12-18 · PR #100 + VRM release metadata fix · [Dual VRM review](DUAL_VRM_ART_DIRECTION.md) & [hashes/license](ASSET_GUIDE.md#dual-vrm-candidates). Pre-releases `assets-vrm-v3-20261218` / `assets-vrm-g7-20261218` uploaded (readback sha256 `3dc4b0df…92197` v3 24,569,324 B, `66f86519…bb1cd` G7 24,578,380 B) and manifest/onboarding tests synced; old releases preserved. Remaining: real iPhone Safari + full HUD + full-body verification, then promote both pre-releases to formal (`gh release edit <tag> --prerelease=false`) and refresh docs.
1. Verify v3 VRM/Live2D, dual-character switching, `room.chat` (`roomOnly`), mobile HUD layout, and 2D/3D `CreatorDrawer` in real iPhone Safari & desktop browsers.
2. Optional live calibration of `NEEKO_FAST_DECISION_PROVIDER=gemini-decision` + `NEEKO_VOICE_ADAPTIVE_ENDPOINT=true` against Chinese voice samples.
3. Optional P1 follow-up: evaluate IM 10% escalation Decision API adapter in `apps/brain` (zero changes to `packages/memory`).
4. Act on [growth review](audit/growth-architecture-review-2026-12-16.md): triage Dependabot PRs #88–#92 and P1 debt (`brain ↔ memory` dual-store consolidation, `scripts → apps` boundary) with owner.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
