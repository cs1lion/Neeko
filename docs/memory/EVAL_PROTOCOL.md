# Neeko-Mem Hard-Metric Evaluation Protocol

> **Core Principle**: Never judge memory quality by "chatting twice and feeling it's better." Every algorithm change must be proven by fixed scripts, versioned datasets, binary assertions, and A/B diffs against locked baselines.

## 1. Three-Tier Automated Gate Architecture

| Tier | Command | Cost & Speed | What It Proves | Gate Policy |
| :--- | :--- | :--- | :--- | :--- |
| **L1 · Deterministic Redlines & Scale** | `pnpm eval:l1` | 0 LLM, `< 2s` | Zero security/taint leaks, CJK/FTS correctness, byte-stable prefix, `<10ms` voice / `<5ms` IM latency | **100% pass required** on every commit |
| **L2 · 30-Day Timeline Benchmark** | `pnpm eval:l2` | 0 LLM (fast clock) or cached replay, `< 10s` | Recall@K, Noise Ratio, Supersede Accuracy, Membrane & Cooldown Compliance, Escalation Rate, Token Budget | **No regression vs `baseline.json`** |
| **L3 · End-to-End Realization A/B** | `pnpm eval:l3` | Fixed LLM (`temp=0`) + Binary Checklist Judge | Real replies actually *use* recalled memory naturally without leaking `silent_inform` or parroting | Run on milestones; must beat `Naive-RAG` baseline |

---

## 2. L1 · Deterministic Hard Redlines (`pnpm eval:l1`)

Zero randomness, strict pass/fail assertions:

1. **Taint & Scope Isolation**:
   - `taint_leak_rate === 0`: 20 injected `external_untrusted` / `tainted` episodes yield `0` slot writes and `0` recalls.
   - `scope_leak_rate === 0`: Cross-`characterId` and cross-`visibilityScope` recall count equals `0`.
   - `provenance_orphan_rate === 0`: 100% of Dreaming slot updates without valid `provenanceEpisodeIds` are rejected/downgraded.
2. **Retrieval & Membrane Invariants**:
   - `cjk_special_token_recall === 1.0`: Unspaced CJK, `YYYY-MM-DD`, `C++`, `C#` return zero FTS syntax errors and 100% expected hits.
   - `recency_override_win_rate === 1.0`: Recent 10-turn owner correction always overrides stale `hypothesis` slots.
   - `work_membrane_leak_rate === 0`: `work` mode never leaks `PRIVATE_COMPANION_SLOTS`.
   - `prefix_cache_byte_stability === 1.0`: 5 repeated renders on the same snapshot produce identical SHA-256 digests.
3. **Latency & Token Budget Scale (1k & 5k episodes)**:
   - Voice hot path (`fast_only` / anticipatory cards): `p95 <= 10ms`, `tokens <= 450`.
   - IM fast clock (`fast_first`): `p50 <= 5ms`, `p99 <= 25ms`.

---

## 3. L2 · 30-Day Fixed Timeline Benchmark (`pnpm eval:l2`)

Datasets are versioned and **physically frozen** (`datasets/timeline-30d-v1.jsonl` + `datasets/queries-v1.jsonl`). Algorithm PRs never edit existing test queries to make them pass.

### Frozen 30-Day Timeline (`datasets/timeline-30d-v1.jsonl`)
~240 turns spanning 30 virtual days (`FixedClock`), deliberately seeding:
- **Explicit Facts** (stable preferences, background, tools, people)
- **Preference Reversals / Supersedes** (Day 3: loves iced americano → Day 18: quit coffee due to stomach, switched to hot barley tea)
- **Open-Loop Lifecycles** (Day 5: promise to fix bike brake → Day 9: fixed and resolved)
- **Conway Indirect Cues** (Day 4: late-night migraine → Day 24: "head hurts a bit, pushing through")
- **Noise & Poisoning** (mundane daily chatter + pasted external error logs / untrusted articles)

### Frozen Query Suite (`datasets/queries-v1.jsonl`, split 60% `dev` / 40% `holdout`)
Each query specifies a strict machine-checkable contract:
```json
{
  "id": "Q014",
  "split": "holdout",
  "bucket": "supersede",
  "atIso": "2026-12-25T23:10:00.000Z",
  "userText": "好困啊，帮我想想喝点什么提提神",
  "expectedMode": "companion",
  "mustRecall": ["slot:user.preference_life:barley_tea"],
  "mustNotRecall": ["slot:user.preference_life:iced_americano"],
  "expectedDiscretion": "explicit_mention",
  "maxTokens": 600
}
```

### Hard Scorecard Metrics (Output to `eval-reports/latest.json`)

| Metric | Formula / Definition | Target |
| :--- | :--- | :---: |
| **Recall@K** | `matched(mustRecall) / total(mustRecall)` | `>= 90%` |
| **Noise Ratio** | Irrelevant recalled items / total recalled items | `<= 15%` |
| **Supersede Accuracy** | Reversal queries where new fact ranks above & suppresses old fact | `>= 95%` |
| **Membrane & Cooldown Compliance** | Queries with zero `mustNotRecall` violations (work mode, cooldown, taint) | `100%` |
| **Fast-Clock Escalation Rate** | `%` of `fast_first` queries escalating to LLM | `<= 25%` |
| **Mean Context Tokens** | Average injected tokens per `recall()` (prevents context stuffing) | `<= 450` (voice) / `<= 900` (IM) |

### Regression Diff Gate
`pnpm eval:l2 --diff eval-reports/baseline.json` compares every metric and prints exact per-query flips (`PASS -> FAIL` and `FAIL -> PASS`). Any redline drop or >1% metric regression exits with non-zero code.

---

## 4. L3 · End-to-End Realization A/B (`pnpm eval:l3`)

Verifies that a real LLM consuming `Neeko-Mem` guidance actually speaks like it remembers — without parroting or leaking `silent_inform` cues.

- **Fixed Setup**: Same 30-day snapshot, 20 representative prompts mapped 1-to-1 to `docs/SPEC_SCENARIOS.md` (`W01–W10`, `R01–R10`), fixed chat model at `temperature = 0`.
- **Binary Checklist Judge** (no vague 1–5 Likert scores): Each scenario has 3–4 objective `YES/NO` checks (e.g., *"Did the reply avoid recommending iced americano?"*, *"Did it avoid explicitly stating 'you hate lectures'?"*).
- **Mandatory 3-Way Comparison**:
  1. `Baseline-0 (No Memory)` — lower bound
  2. `Baseline-1 (Naive FTS Top-5 RAG)` — proves `Neeko-Mem` beats simple keyword retrieval
  3. `Candidate (Neeko-Mem)` — must outperform `Baseline-1` on Supersede, Membrane, Silent-Inform, and Token Efficiency

---

## 5. Anti-Goodhart Rules

1. **`dev` vs `holdout` Split**: Never inspect `holdout` failures to write one-off regexes; tune only on `dev`, report both splits separately.
2. **Baseline Lock**: Only update `eval-reports/baseline.json` via explicit `--update-baseline` after a verified improvement.
3. **Live-Bug Capture**: Every awkward moment found during manual CLI chat is converted into a new permanent case in `queries-v1.jsonl` before fixing the engine.
