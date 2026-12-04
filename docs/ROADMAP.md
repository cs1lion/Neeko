# Neeko Research & Engineering Roadmap (Wave 0–4)

> **North Star**: Evolve Neeko from a working Phase 5C/Epic #25 prototype into an **observable, high-agency, deeply believable digital lifeform** delivering **10–100× gains** in memory recall/utilization, conversational aliveness, harness reliability, and System-1 efficiency — without violating single-box (`4C8G`), provider-agnostic, or `DeferredApproval` guardrails.

---

## 1. Locked Architecture Decisions (2026-12-04 Hardened)

1. **Dynamic Board (SSOT)**: Pure **GitHub Projects v2 + GitHub Issues** (`cs1lion/Neeko`); no Notion board sync (keep `pnpm devlog:sync` for `devlog/`).
2. **Trajectory & Eval**: Vendor-neutral **OpenTelemetry + W3C `traceparent` + OTLP** (`gen_ai.*` + OpenInference bridge + `neeko.voice.*` / `neeko.memory.*` / `neeko.jev.*` / `neeko.embodiment.*`) with unified `RedactingSpanProcessor` (PII + `span.events` + OTLP parity), 50MB/14d JSONL rotation, and local single-container **Arize Phoenix** (`OTEL_EXPORTER_OTLP_ENDPOINT`). `packages/eval` enforces a strict **Deterministic-vs-LLM Firewall** (`arXiv:2608.24314`), Coval judge calibration (`Catch Rate >= 0.90`, `κ >= 0.70`), stratified `Pass^3`, `X-Teaming` multi-turn red-team, and 3-way audio-trajectory-embodiment alignment.
3. **Memory V2 (Mem0 × MindMem)**: Local-First `node:sqlite` + Markdown. **Mem0-style infra** (append-only multimodal `episodes` + dual-column `Intl.Segmenter` + CJK bigram FTS5 BM25 + full 3-channel `TMA-NM` taint binding + legal cascading hard-delete) paired with **MindMem-style cognitive states** (21-dim reversible `MentalStateSnapshot` + `HERMES`-gated `imHotContext` vs `<=450`-tok `voiceCompactContext` + `HaluMem`/`llm-dream` verified Dreaming v2 + Gateway-resident `VoiceMiniIndex` & 0ms Dual-Clock Speculative Mind). Reserve `character_id` (default `'neeko'`) and `visibility_scope` for element sisters (`He/Ar/Xe/Kr`).
4. **Persona, 3D & Embodiment**: 5-layer coupled believability (`CORE.md` `<=650` chars + on-demand `soul/lore/` + trailing `PHI.md` + Tool-Brain-only `soul/ops/tool-routing.md` + McKee Ghost/Lie + `HomeostasisCounters` + `FoleyDirector` 4-stem `OralAudioArbiter` + `AsapRealizer` selective interrupts + Level-2 MFCC 5-vowel + `overrideBlink` + Storylets + zero-wake Deco). **3D Stack**: Stay on **VRM 1.0 + WebGL `MToonMaterial`** (reject Live2D Cubism licensing trap & 5.8–46.8 GB neural video diffusion; track `176.5 MB -> <=25 MB` KTX2 slimming & Face SDF horizontal projection in parallel `#78`).
5. **Agentic & Cerebellum**: Keep custom neuro-symbolic Harness wrapped by a real `LLM-Modulo` symbolic precondition verifier; add single-pass fused System-1.5 Router + Mind Reasoner, 3-table deterministic SQLite Step Checkpointer, `SayPlan` 3-tier tool disclosure + `COAST` 6-rule loop breaker, Voice `cancel`/`supersede`, and acoustic-first `Jev-Tiny`/`JEV-VAD` (`CC BY-NC-SA 4.0` research boundary).

---

## 2. 10–100× Multiplier Matrix & Research Anchors (`deepresearch/`)

| Track | Current Baseline | Target State (10–100× Leap) | Research Anchor |
| :--- | :--- | :--- | :--- |
| **Trajectory & Eval** | Voice 95% dark; `span.events` dropped; OTLP unredacted; 3/4 LLM paths dark; blind tuning | Unified PII/event OTel + OpenInference + 3-stage Voice FDB-v3 & 5-metric Roark + Deterministic CI Firewall & calibrated `Pass^3` / DQA / SMR Diff | [语音助手Eval与轨迹评测调研.pdf](file:///d:/Neeko-project/deepresearch/语音助手Eval与轨迹评测调研.pdf) (`arXiv:2608.24314` 3.07×–6.08× LLM safety miss; `FDB-v3`; `Roark`; `X-Teaming`) |
| **Memory Recall & Use** | Literal `searchUserNotes` (~0% hit); 100-row hard delete; Dreaming blind/poisonable; undecayed `MoodVector`; single-box `tick` dead | Dual-column CJK bigram FTS5 (`<10ms`) + full `TMA-NM` taint + `HaluMem`/`llm-dream` verified Dreaming v2 + **Gateway `VoiceMiniIndex` & 0ms Dual-Clock Voice Mind** + `silent_inform` + Kindroid backoff | [数字生命与陪伴Agent记忆研究.pdf](file:///d:/Neeko-project/deepresearch/数字生命与陪伴Agent记忆研究.pdf) (`TMA-NM`, `HaluMem`, `llm-dream`, `HERMES`, `VoiceMem`, `FadeMem`, `Deco`, `AutoPersonas`, `Conversational Homeostasis`) · [MindMem研究.md](file:///d:/Neeko-project/deepresearch/MindMem_心智状态驱动记忆与Mem0互补架构研究.md) (`arXiv:2611.16223`: SMR `59.03%` vs `29.03%`) |
| **Believability & Voice/3D** | Flat `SOUL.md` (`§6` wrong brain); Voice truncates 64.2% & thrashes cache; nuclear arbiter resets; 1-hot lip-sync; `neeko.vrm` `176.5 MB` VRAM | 3-layer iceberg + multi-turn IM + trailing PHI + `AsapRealizer` selective arbiter + 4-stem `FoleyDirector` + MFCC 5-vowel + `overrideBlink` + `combineMorphs` + parallel KTX2/SDF LookDev V3 | [虚拟人物真实感与设定研究.pdf](file:///d:/Neeko-project/deepresearch/虚拟人物真实感与设定研究.pdf) · [Live2D、3D与3渲2技术取舍.pdf](file:///d:/Neeko-project/deepresearch/Live2D、3D与3渲2技术取舍.pdf) · [Neeko_FoleyDirector方案.md](file:///d:/Neeko-project/deepresearch/Neeko_FoleyDirector触发器与全双工声画联动方案.md) · [具身角色组合编排技术史.pdf](file:///d:/Neeko-project/deepresearch/具身角色组合编排技术史.pdf) |
| **Agentic & Cerebellum** | Serial dual-brain on every "早安"; duplicate stub/real tools; uncheckpointed loop; Jev gated on ASR & idle sync wait | Fused System-1.5 Router/Mind (`>=45%` faster/cheaper casual IM) + `LLM-Modulo` verifier + 3-table Checkpointer + `SayPlan` + `COAST` breaker + acoustic 160ms Jev/JEV-VAD (`P95<=140ms`) | [具身角色组合编排技术史.pdf](file:///d:/Neeko-project/deepresearch/具身角色组合编排技术史.pdf) (`LLM-Modulo` ~12% raw planning, `SayPlan`, `COAST`) · `docs/JEV_AUDIO_DECISION_RESEARCH.md` · `JEV-VAD` (`arXiv:2611.15362`) |

---

## 3. Execution Waves & Tracked GitHub Issues

| Wave | Scope & Quantified Gate | Tracked Issues |
| :--- | :--- | :--- |
| **Wave 0**<br>*Board, Continuity & P0* | `CURRENT_STATE.md`, `ROADMAP.md`, `AGENTS.md` continuity rules, `ARCHITECTURE.md` sync, workspace hygiene, P0 fixes (`mcp.*`/`remote_task.*` injection scan + `toolObservation` handoff), GitHub Projects v2 binding | `#62` *(Done)* |
| **Wave 1**<br>*OTel & Independent Eval* | W3C `traceparent` spine (`#63` Done) → **Wave 1.1b P0 hardening** (`RedactingSpanProcessor` + PII, `span.events`, 3 dark LLM spans, OpenInference, async correlation, JSONL rotation) → real 3-level Voice FDB-v3 & 5-metric Roark + client metrics + filler/dispatch bugfixes → `packages/eval` Deterministic Firewall, calibrated judge, `X-Teaming`, `Pass^3` & `from-trace` | `#63` *(Done)*, `#77` (`ready-for-agent`, P0 prereq), `#64` (`ready-for-agent`, deps `#77`), `#65` |
| **Wave 2**<br>*Mem0 × MindMem V2* | **Step 0** (`loadLiveMoodState`, `AbortSignal` anti-zombie writes, single-box `fireDueTimers`) → dual-column CJK bigram FTS5 + `episodes` + full `TMA-NM` + legal cascade delete vs `Raw-RAG`; 21-dim `MentalStateSnapshot` + `HERMES`-safe `imHotContext` / `voiceCompactContext` + fix Voice truncation/duplication; IM `Mind Reasoner` (`silent_inform` + `OP-Bench` guard) + chunked `HaluMem`/`llm-dream` Dreaming v2; **Dual-Clock Speculative Working Self (`VoiceMiniIndex` + 0ms Voice Branch Predictor + Pre-Verbal Somatic Priming + Open-Loop `2h->4h->8h` Engine)** | `#66`, `#67`, `#68`, `#75` |
| **Wave 3**<br>*5-Layer Believability & 3D* | 3-layer iceberg `soul/` + Tool-Brain `soul/ops/tool-routing.md` + multi-turn IM + cache-stable Voice + Homeostasis + Regex scrubber; `AsapRealizer` selective arbiter + 4-stem `FoleyDirector` + MFCC 5-vowel + `overrideBlink` + `combineMorphs` + 14 T1 micro-channels; Storylets DSL (incl. silent cues) + zero-wake Deco; **Parallel 3D LookDev V3** (`176.5 MB -> <=25 MB` KTX2, Face SDF XZ fix, Element Squad gate) | `#69`, `#70`, `#71`, `#78` *(Parallel 3D)* |
| **Wave 4**<br>*Jev Cerebellum & Harness* | Single-pass fused System-1.5 Router/Mind + `LLM-Modulo` verifier + 3-table Checkpointer; de-duplicated `SayPlan` 3-tier disclosure + 6-rule `COAST` loop breaker + Voice `cancel`/`supersede`/status; acoustic-first 160ms Jev/JEV-VAD + 3.2s window + de-biased 35B judge + 2B Mind Selector + License Firewall | `#72`, `#73`, `#74` |

---

## 4. Cross-Session Continuity Protocol (Fragmented Development)

1. **New Session Start (<2 min recovery)**:
   - Read [CURRENT_STATE.md](CURRENT_STATE.md) (active wave, live worktrees, latest Eval scorecard, next 30-min step).
   - Run `gh issue list --state open --label ready-for-agent` and `gh project item-list 1 --owner cs1lion` to pick the next atomic slice.
   - Check the slice's `deepresearch/` anchor before designing or coding.
2. **Execution Discipline**:
   - Work in isolated `git worktree` for multi-PR waves; always remove worktrees on merge.
   - Keep `pnpm typecheck && pnpm test` (and `pnpm eval:unit` after Wave 1) 100% green before merge.
3. **15-Minute Session Handoff**:
   - Update Issue checklist / PR (`Closes #XX`).
   - Update [CURRENT_STATE.md](CURRENT_STATE.md) (strictly ≤80 lines) with exact completed state, metrics, and the **next 30-minute entry point**.
   - Capture sudden ideas via `/capture-idea` ([IDEAS_BACKLOG.md](IDEAS_BACKLOG.md)); archive milestones via `/neeko-journal`.
