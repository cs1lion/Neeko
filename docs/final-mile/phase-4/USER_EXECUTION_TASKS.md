# User Execution Tasks (Phase 4)

> Status: `USER_EXECUTION_REQUIRED` items that are intentionally deferred to user/CI execution due to long runtime, `.env` sandbox restrictions, or GPU/rendering requirements.

| Task ID | Command | Why Deferred | Expected Pass Criterion |
|---|---|---|---|
| `UET-P4-01` | `pnpm test` | Runs full monorepo unit + platform test suite (`test:unit` + `test:platform`), which requires unfiltered `.env` access outside the sandbox policy | All test files pass, including `tests/regression/historical-bugs-pbt.test.ts` |
| `UET-P4-02` | `NEEKO_PBT_RUNS=1000 pnpm vitest run tests/regression/historical-bugs-pbt.test.ts` | Nightly deep fuzzing tier (1,000 iterations per property vs 80 PR-tier default) | 8/8 properties pass with zero counterexamples in `< 5s` |
| `UET-P4-03` | `pnpm qa:gate` | Visual / GPU rendering QA gate for `BUG-016` (VRM blendshapes, head-bobbing, UV-seam textures) | All rendering QA gates pass with zero visual regressions |
| `UET-P4-04` | `pnpm ci:hygiene && pnpm capabilities:check` | Full CI hygiene and capability manifest verification | Exit code 0 |
