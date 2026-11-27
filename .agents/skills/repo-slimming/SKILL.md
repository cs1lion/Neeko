---
name: repo-slimming
description: "Audit and slim repository bloat (docs, rules/skills, tests, dead code) with quantified evidence and owner sign-off. Use when the user asks to 瘦身 / 清理冗余 / 简化结构 / 去掉没必要的测试, or when docs and code have drifted so far apart that agents keep getting misled by stale rules."
---

# Repo Slimming (`/repo-slimming`)

Remove redundancy without losing irreplaceable knowledge — and keep the **owner** steering.

## Non-negotiables

1. **Evidence before opinion.** Never claim "too heavy" without measured numbers (file counts, KB, LOC, wall-clock).
2. **Owner decides the roadmap.** Deliver an audit + explicit options. Do **not** write a fixed long-range ticket plan (`T1`→`T7`, milestones, schedules) unless the user explicitly asks — a pre-baked plan steals the owner's helm and rarely yields the best delivery.
3. **Grep before delete.** A "dead" file may be re-exported, imported by a script, or hold the only test for a live helper. Verify references, then delete.
4. **Never weaken safety tests.** Trust-boundary, auth/CSRF, SSRF, injection, SQLite lease/CAS, and asset-integrity tests are the moat. Slim *volume*, not *coverage*.
5. **Rescue irreplaceable recipes first.** Extract hard-won craft knowledge (e.g. Blender normal-transfer steps, iOS audio quirks) into a living doc **before** deleting the source doc.
6. **Green gates per wave.** `pnpm typecheck && pnpm test` (plus `pnpm --filter @neeko/client build` when touching client) must pass before reporting done.

---

## Phase 1 — Quantified audit (read-only)

Measure, don't guess. Run and record the actual output:

```powershell
# Footprint
git ls-files | Measure-Object -Line                 # total tracked
git ls-files <dir> | Measure-Object -Line           # per suspect directory
Get-ChildItem docs -Recurse -Filter *.md | Measure-Object Length -Sum

# Bloat signals
git status --short                                  # untracked new docs?
Get-ChildItem **/* -Recurse | Sort-Object Length -Descending | Select-Object -First 15
git grep -n "<suspect-symbol>"                      # who references it?

# Test weight
pnpm test -- --reporter=verbose                     # record files/tests/wall-clock + slowest files
```

Then **read the real source, not just the docs**. For every "new concept" a document proposes, check whether the codebase already implements it under a different name — this is the single biggest defense against building duplicate engines and against blindly rolling back shipped work.

Classify each finding into exactly one of:

| Bucket | Meaning | Action |
| :--- | :--- | :--- |
| **求同 / merge** | Same concept, several names or duplicated files | Collapse into one canonical name + one file |
| **存异 / keep** | Verified working, project-specific, irreplaceable | Keep as-is, note why it must not be "fixed" |
| **增 / add** | Real gap that improves the core experience | Note as candidate — do not implement during slimming |
| **删 / 降级 / delete** | Redundant, stale, misleading, or dead | Delete (Git history preserves it) after grepping for refs |

## Phase 2 — Report and hand over the helm

Present a compact report (a visual artifact is nice, prose is fine) containing only:

- **Numbers**: before → projected after for tracked files, doc KB, test files, test wall-clock.
- **Findings grouped by bucket**, each with file path + evidence.
- **Safety traps found**: places where the *obvious* deletion/optimization would break things.
- **Open decisions the code cannot answer** (max 3–5), each as A/B with the trade-off. Ask, then **wait**.

Do not start editing in the same turn you deliver a proposal.

## Phase 3 — Execute in waves with disjoint ownership

- **Wave 1 — docs, skills, config**: zero blast radius on runtime code.
- **Wave 2 — dead code, duplication, test consolidation**.

When parallelizing, give each worker a **100% disjoint file set** and add a separate **read-only verifier** that runs the full gates and checks each agreed decision. Authors edit; verifiers report; nobody else touches the same file.

## Phase 4 — Post-deletion hygiene (do not skip)

1. `git grep -n "<deleted-symbol-or-path>"` across `AGENTS.md`, `docs/`, `devlog/`, `.github/` and fix stale prose that now points at deleted things.
2. Re-run the Phase 1 measurements and report the **real** delta, not the projected one.
3. Confirm gates: `pnpm typecheck && pnpm test` (+ client build if touched).
4. Record the turning point via `/neeko-journal` as a `devlog/NNN-*.md` entry, and leave deferred ideas in `docs/IDEAS_BACKLOG.md` instead of new planning docs.

---

## Neeko-specific traps (verified 2026-11-26 slimming)

| Trap | Evidence | Correct handling |
| :--- | :--- | :--- |
| Shrinking `lease-heartbeat.test.ts` timeouts | `apps/brain/src/brain-core.ts` clamps `Math.max(1_000, dreamingTimeoutMs)` and `Math.max(250, floor(leaseTtlMs/3))` | Use `vi.useFakeTimers()` or inject test-only floors; keep prod defaults |
| Deleting a whole block of `voice-pipeline-fixes.test.ts` | Only part tests dead `PipelineRealtimeSessionProvider`; the rest tests live `VoiceSessionCoordinator` | Delete the dead lines only, keep the live regression |
| Deleting `env-and-logs.test.ts` sections | One block is the **only** test for `parsePositiveNumberEnv` (used ~9× in `main.ts`) | Remove brittle log-wording/dupes, keep that block |
| Deleting `scripts/build-knowledge-index.ts` | `scripts/sync-notion.ts` imported `parseFrontmatter` from it | Inline the parser into `sync-notion.ts` first, or Notion sync breaks |
| Deleting `docs/ADR/ADR-009*` | Holds the only record of the Blender 5.3 shape-key-safe normal recipe | Extract into `docs/ASSET_GUIDE.md` before deleting |
| `.claude/skills/` on Windows | Git commits symlinked skill dirs as 111 duplicate ordinary files | `git rm -r --cached .claude/skills` + add to `.gitignore` |
| "Duplicate" engine temptation | `apps/client/src/engine/` already ships `SpringScalar`, `BlinkEngine`, `GazeEngine` delay chain, `FacialMicroLifeEngine`, `CameraAwarenessEngine` | Extend in place; never build `SpringSolver` / `AutonomicReflex` / `IdleEntropy` alongside |

## Out of scope for this skill

- Inventing new product features or a phased development roadmap (owner's call).
- Refactors that change behavior — that belongs to a normal implementation session.
- Deleting `soul/SOUL.md`, secrets/env files, or any 3D binary asset.
