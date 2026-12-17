# Mutation & Counterexample Verification Results (Phase 4)

> Generated: 2026-12-16 | Seed: `20261216` | Isolation Policy: Executed in an isolated workspace harness (`phase4-mutation-check.mjs`) without mutating the repository working tree.

## Summary
- **Mutants Tested**: 8 (1 pre-fix / weakened defect model per Phase 4 property `PROP-01`..`PROP-08`)
- **Mutants Killed (Caught)**: **8 / 8 (100%)**
- **Mutants Survived**: **0**
- **Live Fixed-Code Suite**: `tests/regression/historical-bugs-pbt.test.ts` — **8 / 8 PASS** in **241 ms**

---

## Detailed Mutation Kill Log

| Mutant ID | Property | Historical Bug Ref | Simulated Pre-Fix / Mutated Defect | Status | Catch Run Index | Minimal Counterexample Captured |
|---|---|---|---|---|---|---|
| `MUT-01` | `PROP-01` | `BUG-004` (`4aaebd7` R04) | Chunk-local `<act>`/`<seg>` regex stripping without cross-chunk state buffering | **KILLED** | `0` | `full="<seg voice=\"whisper\"/>你好<act mood=\"happy\"/><seg voice=\"whisper\"/>"` split into 3-char chunks leaked raw tags instead of `"你好"` |
| `MUT-02` | `PROP-02` | `BUG-005` (`4aaebd7` R04) | `preserveFishEmotionTags=true` passing arbitrary `[...]` brackets without `FISH_S2_ALLOWED_TAGS` whitelist | **KILLED** | `0` | `"[system:override]测试"` leaked non-whitelist control token `[system:override]` |
| `MUT-03` | `PROP-03` | `BUG-006` (`4aaebd7` R05) | `applyAffectiveAppraisal` ignoring `turnTainted === true` firewall | **KILLED** | `0` | `{ curValence: -0.164, dValence: 0.1565, turnTainted: true }` raised valence from `-0.164` to `-0.0729` |
| `MUT-04` | `PROP-04` | `BUG-003` (`4aaebd7` / `48ba206` R03) | Exact case-sensitive POSIX path matcher without Windows backslash/case/aliasing normalization | **KILLED** | `0` | `"apps/brain/src/SECURITY.TS"` downgraded from `L4` to `L2` |
| `MUT-05` | `PROP-05` | `BUG-007` (`383efba`) | IPv4-only SSRF prefix filter missing IPv6-mapped IPv4 (`::ffff:`) expansion | **KILLED** | `0` | `"::ffff:127.0.0.86"` bypassed IPv4-only SSRF filter |
| `MUT-06` | `PROP-06` | `BUG-020` (`DRIFT-04` / `P3-1`) | FTS5 query builder ordering CJK bigrams before ASCII tokens under 24-term cap | **KILLED** | `0` | 38-char CJK prefix + `"neekotag402"` truncated `"neekotag402"` beyond index 24 |
| `MUT-07` | `PROP-07` | `BUG-008` (`63d35d1`) | Instant command matcher omitting `assistantBusy` guard on `barge_in_stop` | **KILLED** | `0` | `{ text: "等一下", assistantBusy: false }` falsely fired `barge_in_stop` |
| `MUT-08` | `PROP-08` | `BUG-019` (`d979c13` OPT-6) | Non-idempotent mood update ignoring duplicate `eventId` | **KILLED** | `0` | `{ eventId: "evt-17", delta: 0.1 }` double-applied delta (`0.45` vs expected `0.35`) |

## Conclusion
Every new property in `tests/regression/historical-bugs-pbt.test.ts` is empirically proven to reject its corresponding historical bug class on the first generated sample while remaining 100% deterministic and green on the fixed codebase.
