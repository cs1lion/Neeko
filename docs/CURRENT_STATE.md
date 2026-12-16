# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-16 (branch `feat/ci-governance-hardening`; `main` = `origin/main` = `900f59b`, M8.1–M8.5 already merged)
- **Active Plan**: M8 Language × Voice × 2D/3D Orchestration Finale is merged on `main`; active track is ecosystem/CI governance hardening ([ecosystem review](audit/ecosystem-enhancement-review-2026-12-16.md)) and architecture health review ([growth review](audit/growth-architecture-review-2026-12-16.md)).
- **Current Slice**: `feat/ci-governance-hardening` — repo hygiene gate (`pnpm ci:hygiene`), CI dual-job + SHA-pinned actions, governance docs/templates + Dependabot; P0 borrowings: capabilities drift gate (`pnpm capabilities:check`), Notion outbound sanitization, memory cold-start import (`scripts/import-chat-history.ts` → pending `DeferredApproval` → `memory.import_candidates` into `external_untrusted` + `tainted` episodes), weekly diary digest (`pnpm memory:weekly-digest`).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 14/14; `pnpm ci:hygiene` PASS (+14 self-tests); `pnpm capabilities:check` PASS (+32 self-tests); `pnpm test` PASS 181 files / 1030 tests (`test:unit` + `test:platform` isolated); `pnpm eval:golden` 29/29; `pnpm verify:all` 5/5 pillars (memory 27/27·30 gates, sync 32/32·11 gates, chaos 6/6, agent 6/6, self_evo 4/4); `pnpm verify:closure` 6/6 acts·73 checks; `eval-memory-l3.ts --dry-run` PASS.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `feat/ci-governance-hardening` — integration tree; `main` is clean at `900f59b`
  - 13 registered worktrees / 16 local branches incl. stale `worktree-agent-*` and one `[gone]` remote; audited in growth review — do NOT delete owner branches without confirmation
  - `D:\Neeko-project\.claude\worktrees\rendering-lab-g0-e7989f` and external `D:\Neeko-*` worktrees remain registered (see `git worktree list`)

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

## 2. Next Concrete Step
1. Review and merge `feat/ci-governance-hardening` (P0 borrowings + CI governance) via PR; keep `main` green.
2. Act on [growth review](audit/growth-architecture-review-2026-12-16.md): branch/worktree audit PR, brain↔memory dual-store ownership, script→app boundary guard.
3. Only after real triggers: read-only memory MCP, changed-scope CI skip, knip + diff-mode secret scan, trace viewer; keep P0/P1/conditional layering per `AGENTS.md` Rule 4.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.