# Neeko Research & Engineering Roadmap (Wave 0–4)

> **North Star**: Evolve Neeko from a working Phase 5C/Epic #25 prototype into an **observable, high-agency, deeply believable digital lifeform** delivering **10–100× gains** in memory recall/utilization, conversational aliveness, harness reliability, and System-1 efficiency — without violating single-box (`4C8G`), provider-agnostic, or `DeferredApproval` guardrails.

---

## 1. Locked Architecture Decisions (2026-12-02)

1. **Dynamic Board (SSOT)**: Pure **GitHub Projects v2 + GitHub Issues** (`cs1lion/Neeko`); no Notion board sync (keep `pnpm devlog:sync` for `devlog/`).
2. **Trajectory & Eval**: Vendor-neutral **OpenTelemetry + W3C `traceparent` + OTLP** (`gen_ai.*` + `neeko.voice.*` / `neeko.memory.*` / `neeko.jev.*` / `neeko.embodiment.*`). Default zero-daemon local JSONL/SQLite + CLI Diff (`packages/eval`); local single-container **Arize Phoenix** for Trace UI.
3. **Memory V2 (Mem0 × MindMem)**: Local-First `node:sqlite` + Markdown. **Mem0-style infra** (`episodes` + `Intl.Segmenter` FTS5 BM25 + bitemporal provenance) paired with **MindMem-style cognitive states** (`MentalStateSnapshot` + IM `MindPlan` / Voice async hot cache). Reserve `character_id` (default `'neeko'`) for element sisters (`He/Ar/Xe/Kr`).
4. **Persona & Embodiment**: 5-layer coupled believability (`CORE.md` + on-demand `soul/lore/` + PHI + McKee Ghost/Lie + FoleyDirector Step A/B + non-call lazy `AudioContext` Foley unlock + Storylets).
5. **Agentic & Cerebellum**: Keep custom neuro-symbolic Harness (reject heavy frameworks per `LLM-Modulo`); add SQLite Step Checkpointer, 80/20 Jev intent router, and generalized System-1 `CHOICE`/`NOUL`/`SCORE` decisions.

---

## 2. 10–100× Multiplier Matrix & Research Anchors (`deepresearch/`)

| Track | Current Baseline | Target State (10–100× Leap) | Research Anchor |
| :--- | :--- | :--- | :--- |
| **Trajectory & Eval** | Zero OTel/trajectory logs; blind manual tuning | Cross-process W3C traces + CI safety gates + `Pass^3` / DQA / SMR / FDB-v3 / Roark Diff | [语音助手Eval与轨迹评测调研.pdf](file:///d:/Neeko-project/deepresearch/语音助手Eval与轨迹评测调研.pdf) (`arXiv:2608.24314` 3.07×–6.08× LLM-judge safety miss) |
| **Memory Recall & Use** | Literal substring `searchUserNotes` (~0% hit); 100-row hard delete; Dreaming blind to `user_im` & `voice_call_summary` | `<10ms` `Intl.Segmenter` FTS5 BM25 + multimodal `episodes` (`TMA-NM` + `visibility_scope`) + ~20-dim `MentalStateSnapshot` + **0ms Dual-Clock Speculative Voice Mind** + `silent_inform` | [数字生命与陪伴Agent记忆研究.pdf](file:///d:/Neeko-project/deepresearch/数字生命与陪伴Agent记忆研究.pdf) · [MindMem研究.md](file:///d:/Neeko-project/deepresearch/MindMem_心智状态驱动记忆与Mem0互补架构研究.md) (`arXiv:2611.16223`: SMR `59.03%` vs Mem0 `29.03%`, PI `42.86%` vs `8.57%`) |
| **Believability & Voice/3D** | 74-line flat `SOUL.md`; voice truncates `SOUL+user_rules` at 1200 chars (100% `user_rules` loss); Foley unconnected | 3-layer iceberg + McKee choices + PHI + `FoleyDirector` Step A/B + oral/audio concurrency arbiter + Storylets | [虚拟人物真实感与设定研究.pdf](file:///d:/Neeko-project/deepresearch/虚拟人物真实感与设定研究.pdf) · [Neeko_FoleyDirector方案.md](file:///d:/Neeko-project/deepresearch/Neeko_FoleyDirector触发器与全双工声画联动方案.md) · [具身角色组合编排技术史.pdf](file:///d:/Neeko-project/deepresearch/具身角色组合编排技术史.pdf) |
| **Agentic & Cerebellum** | Serial dual-brain on every "早安"; flat tool list; 4-turn uncheckpointed loop; Mandarin VAD false cutoffs | 80/20 Jev router (≥40–50% faster/cheaper casual IM) + SQLite Step Checkpointer (Resume/Replay/Fork) + `Jev-Tiny`/`JEV-VAD` calibration | [具身角色组合编排技术史.pdf](file:///d:/Neeko-project/deepresearch/具身角色组合编排技术史.pdf) (LLM-Modulo ~12% raw planning) · `docs/JEV_AUDIO_DECISION_RESEARCH.md` · `JEV-VAD` (`arXiv:2611.15362`) |

---

## 3. Execution Waves & Tracked GitHub Issues

| Wave | Scope & Quantified Gate | Tracked Issues |
| :--- | :--- | :--- |
| **Wave 0**<br>*Board, Continuity & P0* | `CURRENT_STATE.md`, `ROADMAP.md`, `AGENTS.md` continuity rules, `ARCHITECTURE.md` sync, workspace hygiene, P0 fixes (`mcp.*`/`remote_task.*` injection scan + `toolObservation` handoff), GitHub Projects v2 binding | `#62` |
| **Wave 1**<br>*OTel & Independent Eval* | OTel + W3C `traceparent` + local JSONL/Phoenix OTLP; Voice FDB-v3 & Roark telemetry; `packages/eval` (`eval:unit` CI gate + 50-case DQA/SMR/Safety/Persona Diff) | `#63` (`ready-for-agent`), `#64` (`ready-for-agent`), `#65` |
| **Wave 2**<br>*Mem0 × MindMem V2* | Multimodal `episodes` (`TMA-NM` + `character_id`/`visibility_scope`) + `Intl.Segmenter` FTS5 vs `Raw-RAG`; ~20-dim `MentalStateSnapshot` (`Text`/`Structured` + Observation/Hypothesis + fix voice `user_rules`); IM `Mind Reasoner` (`silent_inform` + Contextual Membrane) + Dreaming v2; **Dual-Clock Speculative Working Self (0ms Voice Branch Predictor + Pre-Verbal Somatic Priming + Open-Loop Engine)** | `#66`, `#67`, `#68`, `#75` |
| **Wave 3**<br>*5-Layer Believability* | 3-layer iceberg `soul/` + McKee + PHI + `neeko-pc` vs `remote_task` clarity; `FoleyDirector` Step A/B + lazy Foley unlock + oral/audio arbiter; Storylets + controlled Deco diary | `#69`, `#70`, `#71` |
| **Wave 4**<br>*Jev Cerebellum & Harness* | 80/20 Jev router + SQLite Step Checkpointer; progressive Tool/Skill disclosure + loop breaker + Voice cancel/status; Colab `Jev-Tiny`/`JEV-VAD` + 35B offline judge + 2B Mind Selector eval | `#72`, `#73`, `#74` |

---

## 4. Cross-Session Continuity Protocol (Fragmented Development)

1. **New Session Start (<2 min recovery)**:
   - Read [CURRENT_STATE.md](CURRENT_STATE.md) (active wave, live worktrees, latest Eval scorecard, next 30-min step).
   - Run `gh issue list --state open --label ready-for-agent` (and `gh project item-list` once Projects v2 is bound) to pick the next atomic slice.
   - Check the slice's `deepresearch/` anchor before designing or coding.
2. **Execution Discipline**:
   - Work in isolated `git worktree` for multi-PR waves; always remove worktrees on merge.
   - Keep `pnpm typecheck && pnpm test` (and `pnpm eval:unit` after Wave 1) 100% green before merge.
3. **15-Minute Session Handoff**:
   - Update Issue checklist / PR (`Closes #XX`).
   - Update [CURRENT_STATE.md](CURRENT_STATE.md) (strictly ≤80 lines) with exact completed state, metrics, and the **next 30-minute entry point**.
   - Capture sudden ideas via `/capture-idea` ([IDEAS_BACKLOG.md](IDEAS_BACKLOG.md)); archive milestones via `/neeko-journal`.
