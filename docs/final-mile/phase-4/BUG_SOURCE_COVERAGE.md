# Bug Source Coverage Report (Phase 4)

> Generated: 2026-12-16 | Repo: `D:\Neeko-project`

## 1. Sources Audited

| Source Category | Command / Path Inspected | Coverage | Key Findings |
|---|---|---|---|
| Git commit history (`fix` / `bug` / `security`) | `git log --grep="fix" --oneline -n 60`, `git log --oneline -n 80`, `git show --stat` on 12 major fix commits | Full recent history (`2026-11-23` to `2026-12-16`) | Yielded 18 distinct historical fix clusters spanning Security R01–R05, M8.1 races, SSRF, Feishu webhooks, Voice instant commands, Deploy secrets, and VRM/avatar fixes |
| Security red-team suite | `tests/security/redteam-r01..r05*.test.ts` | 5/5 files inspected | Confirmed concrete exploit payloads for memory poisoning (R01), deferred approval (R02), self-evo core bypass (R03), directive/TTS injection (R04), and affect manipulation (R05) |
| Architecture invariants | `tests/architecture/invariants.test.ts` | 14/14 rules verified live | Confirmed AST Rule 5 (`useFrame` zero-alloc), Rule 6 (zero `any`), Rule 7 (SQLite `ORDER BY` tie-breakers), and Rule 12 (every `IMMUTABLE_SECURITY_CORE_RULES` path exists on disk) |
| Devlogs | `devlog/001` through `devlog/011` | Directory enumerated | Historical milestone records cross-checked with git fix commits |
| Source code `TODO`/`FIXME`/`HACK`/`BUG` markers | Recursive regex scan across `packages/` and `apps/` | 100% of production TypeScript | Minimal genuine defect debt; matches were predominantly domain `todos` schema fields rather than unfixed bug markers |
| Final Mile Phase 1–3 audits | `docs/final-mile/phase-{1,2,3}/` | 100% reviewed | Surfaced `DRIFT-04` (FTS5 24-term ASCII truncation, fixed in `P3-1`), `OPT-6` WAL `hot_state.sqlite` crash/idempotency invariants, and Windows `EBUSY` teardown races |

## 2. Coverage Gaps & Known Blind Spots
1. **External Issue Tracker**: GitHub Issues (#11–#13, #30, #38, #49, #54, #55, #78) were referenced in commit messages; offline local audit relied on commit subjects, diffs, and test descriptions rather than live GitHub API comments.
2. **3D Visual / GPU / Texture Defects (`BUG-016`)**: UV-seam texture artifacts (`e9ea099`) and idle VRMA head-bobbing (`5f08ab5`) cannot be meaningfully asserted by headless Node property tests; they rely on `pnpm qa:gate` and visual inspection.
3. **Live Network / Provider Quirks**: Real Feishu cloud callbacks, external LLM streaming stalls, and Fish Audio / MiniMax live TTS API anomalies are modeled via deterministic fixtures and property generators rather than live third-party calls in CI.
4. **Full Workspace Unit Suite (`pnpm test:unit` / `pnpm test:platform`)**: Because local sandbox policy restricts `.env` reads and `pnpm` spawning, Phase 4 ran targeted Vitest suites (`historical-bugs-pbt.test.ts`, `invariants.test.ts`) plus `typecheck` and `verify:all`. Full unfiltered `pnpm test` is listed in `USER_EXECUTION_TASKS.md`.
