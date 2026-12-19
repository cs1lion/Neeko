# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-19 (`main` @ `6afd8e0`; PR #110 natural idle pose + wrist clamp is OPEN, remote CI success; not merged).
- **Active Plan**: Local 0-CU closure — land pose/wrist PR #110 after device check; evaluate lab TCN V2 / LoRA V2 for runtime & asset onboarding (no unverified ship). Outstanding: real iPhone Safari / desktop verification of v3 VRM/Live2D and dual-character switch, then promote pre-releases; P1 debt triage pending owner.
- **Current Slice**: docs refresh to `main@6afd8e0`; recording unmerged lab V2 evaluation facts (TCN V2 frames, LoRA V2 ep8/10/12) as local-only, not yet in repo or runtime.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: measured on PR #110 (`4db98c07`): `pnpm typecheck` 14/14 PASS; `pnpm lint:arch` 14/14 PASS; `pnpm ci:hygiene` 14/14 PASS; `pnpm test:unit -- --maxWorkers=2` PASS (202 files / 1235 tests). Other gates (`capabilities:check`, `test:platform`, client/showcase builds, asset hash checks) were not re-run this refresh.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` — main worktree; untracked `.tmp_*.py`, `.trae/`, and local handoff docs left as-is.
  - `D:\Neeko-project-lab` on `feat/neeko-v1-lab-drop` (based `2611bd9`) — uncommitted pose/wrist edits + `director-v0*` / `viseme-tcn*` V0 runtime/weights and V2 eval artifacts under `data/`; not pushed, not merged.
  - Other feature worktrees (`pc-cloud`, `v1-p0`, `wave`, …) hold separate tracks; do not cross-switch branches.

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
- **CI Governance / Fast Brain v2 P0·P1 / Repo Slimming / Dual Character Assets / Hygiene Flush / Room UX** `[x]`: PR #86/#87 governance; Fast Brain v2 P0 slices + P1 voice providers (`GeminiDecisionProvider`, `OpenAiDecisionsProvider`, `VoiceBudgetTracker`, adaptive VAD); repo slimming & onboarding fixes; PR #95 dual Live2D/vrm manifests; PR #96/#97 hygiene + headless flush; PR #98 authenticated `room.chat` + mobile HUD + `CreatorDrawer` separation.
- **Recent PRs (merged on `main` unless marked OPEN)**:
  - #104 Mandarin lip-sync voice profile calibrated from real TTS (V1 Task 01).
  - #106 Motion Factory 2.0 — 12 HY-Motion v2 clips onboarded to the VRMA pipeline.
  - #105 V1 Task 01–04 artifact archive, index and review records.
  - #107 memory FTS5 driving order forced with CROSS JOIN on SQLite 3.51+.
  - #108 Self-Evo execution-domain git receipt + fail-closed PR gate (B4a).
  - #109 Self-Evo verification receipt + L4 gate hardening (B4b); offline L2 worktree verification runner, tamper guards, fail-closed PR verification.
  - #112 CI isolation: real L2 worktree test under `test:integration:l2`, latency-sensitive tests under `test:latency`, excluded from `test:unit`; four sequential isolated CI steps.
  - #111 pc-cloud Phase 2 PR-A: pi-durable usage accounting (`costUsdMicros/inputTokens/outputTokens`), malformed-completion rejection, sleep-wake reconcile of expired tasks before expiry.
  - #117 [PC delivery PR-B](NEEKO_PC_DELIVERY.md): isolated `@earendil-works/pi-coding-agent@1.10.0 --mode rpc` for `domain: 'coding'`, `coding-{meter,project,artifacts,verifier}`, `--profile verifier` (`verifier_net`, preserving `AS verify-deps`), and 3-hop SHA-256 authenticated downloads (bounded ≤ 2 MiB streaming in Gateway); `research` deferred to PR-C.
  - #110 `[OPEN]` natural relaxed idle pose + zero-allocation wrist anatomical clamp (±32° flex); retargeted wrists pulled back from ≈ -123.9° / -125.6° / -74.5° to ≈ -32.1°.

## 2. Local Lab WIP (NOT in repo / runtime)
- **Viseme TCN V2** — THCHS-30 frame-level CTC alignment; train 48 / val 12 speakers, 612 / 183 sentences. Final hidden=32, 16,775 params; JSON weights 354,323 B, ONNX 86,199 B. Val 6-class frame accuracy 0.8916; closed recall 0.9584 / precision 0.9554; Fish zero-shot sentence top-1 0.3429, frame-level vowel 0.2216. Artifacts in lab `data/viseme-tcn-v2/out_l4/`; not merged to repo/runtime. Weak spot: `oh` class 0/7 sentence, 77/895 frame.
- **LoRA V2 candidates** — 31 pure-2D distillation images (25 candidate + 6 Hero); rank24/alpha24, BF16, 12 epoch. ep8/ep10/ep12 checkpoints in lab `data/lora-v2-clean/run_v2_20261219/checkpoints/`. 40-image blind review: heterochromia reversal 0/10 per checkpoint, no severe defects, no overwhelming gain. Conclusion: ep12 as tied A/B candidate; do not replace V1.3 without visible improvement evidence.
- **Unaccepted V0 prototypes** — `director-v0*` and `viseme-tcn*` runtime/weights stay lab-only; do not treat as shipped.

## 3. Next Concrete Step
1. Verify PR #110 on device: `relaxed_preset` / `idle` / `shoulder_shrug` / `small_fist_pump` no skirt clip or jitter in iPhone Safari & desktop; then land #110.
2. TCN V2: decide runtime onboarding (JSON vs ONNX), keep Fish `test_*.wav` / `cal_bilabial_*.wav` out of training; address weak `oh` class before any client integration.
3. LoRA V2: hold ep12 as parallel A/B candidate; no V1.3 swap unless a future eval shows a visible, reproduced improvement.
4. Finish v3 VRM/Live2D + dual-character switch + `room.chat` (`roomOnly`) real-device verification, then promote both pre-releases to formal (`gh release edit <tag> --prerelease=false`).
5. Worktree/docs cleanup and Dependabot/P1 debt triage proceed only with owner confirmation.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
