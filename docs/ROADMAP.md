# Neeko Research & Engineering Roadmap (Wave 0–4)

> **North Star**: Evolve Neeko from a working Phase 5C/Epic #25 prototype into an **observable, high-agency, deeply believable digital lifeform** — executing **minimum viable fixes for real production bugs first**, reserving clean interfaces for deeper research mechanisms, and deferring compute/ops-heavy research tracks until triggered by real pain points.

---

## 1. Locked Architecture Decisions (2026-12-04 Stratified)

1. **Anti-Overengineering Rule (`AGENTS.md` Rule 6)**: Every Wave/Issue separates **P0 Core (fixes real live bugs with minimal diff)**, **Advanced Specs (deep design preserved via clean interfaces, non-blocking)**, and **Condition-Triggered (unscheduled until real bottleneck appears)**.
2. **Dynamic Board (SSOT)**: Pure **GitHub Projects v2 + GitHub Issues** (`cs1lion/Neeko`); no Notion board sync (`pnpm devlog:sync` kept for `devlog/`).
3. **Trajectory & Eval**: Vendor-neutral **OpenTelemetry + W3C `traceparent` + OTLP**. **P0**: unified `RedactingSpanProcessor` + 4 PII regexes, verbatim `span.events`, `neeko.voice.turn` + 3 dark LLM spans, 50MB/14d native `fs` rotation (`#77`), Voice latency/filler fixes (`#64`), and zero-LLM deterministic regression redlines (`#65`). *Condition-triggered*: Phoenix OpenInference bridge, SQLite trace index, LLM judge calibration, `X-Teaming`.
4. **Memory V2 (Mem0 × MindMem)**: Local-First `node:sqlite` + Markdown. **P0**: fix single-box `fireDueTimers()`, read-time `loadLiveMoodState()`, `AbortSignal` anti-zombie Dreaming, boolean `tainted` isolation, `episodes` + native FTS5 + CJK 2-gram (`#66`), `imHotContext` vs `<=450`-tok Voice split (`#67`), chunked Dreaming v2 + `silent_inform` (`#68`), and Gateway 3–5 in-memory `Anticipatory Trigger Cards` (`#75`). *Advanced specs reserved*: 3-channel `TMA-NM`, `FadeMem`, `HaluMem`, `llm-dream` quote gate, `Kindroid` backoff.
5. **Persona, 3D & Embodiment**: **P0**: extract `soul/ops/tool-routing.md` to Tool Brain only, `<=650`-char `CORE.md`, true multi-turn IM `express()`, fix Voice truncation/cache thrash (`#69`), selective `ChoreographyEngine` channel interrupts, MFCC 5-vowel weights + `fftSize=512`, `overrideBlink` guard, `VrmAvatar` nod fix, `combineSkeletons/combineMorphs`, basic `FoleyDirector` (`#70`), and parallel `neeko.vrm` `176.5 MB -> <=30 MB` KTX2 slimming (`#78`). **3D Stack**: stay on VRM 1.0 + WebGL `MToonMaterial` (reject Live2D & neural video diffusion).
6. **Agentic & Cerebellum**: **P0**: rule-based 0ms greeting skip & per-turn approval dedup (`#72`), de-duplicate stub/real tools, 3-strike loop breaker & Voice `cancel` (`#73`), and non-blocking async Jev on idle voice turns (`#74`). *Condition-triggered*: Colab L4 Jev/JEV-VAD calibration, 35B audio judge, 2B Mind Selector fine-tuning.

---

## 2. 10–100× Multiplier Matrix & Research Anchors (`deepresearch/`)

| Track | Current Real Pain Point | P0 Minimum Viable Fix | Advanced / Condition-Triggered Anchor |
| :--- | :--- | :--- | :--- |
| **Trajectory & Eval** | OTLP bypasses redaction; `span.events` dropped; Voice & 3/4 LLMs dark; Voice waits 1–4s on TTS before dispatching tools; filler collides with speech | Unified PII/event redaction + 50MB/14d rotation (`#77`) + immediate tool dispatch & `userSpeaking` filler check (`#64`) + 0-cost deterministic CI redlines (`#65`) | [语音助手Eval与轨迹评测调研.pdf](file:///d:/Neeko-project/deepresearch/语音助手Eval与轨迹评测调研.pdf) *(Phoenix OpenInference, Coval judge calibration, `X-Teaming`, `Pass^3` CLI Diff)* |
| **Memory Recall & Use** | Single-box `tick` dead; `MoodVector` never decays on read; Dreaming zombie writes & blind overwrite; CJK/date FTS5 misses; Gateway lacks SQLite | `fireDueTimers()` patrol hook, `loadLiveMoodState()`, `AbortSignal`, `tainted` flag, `episodes` + CJK 2-gram FTS5 (`#66`), IM/Voice context split (`#67`), chunked Dreaming (`#68`), Gateway 3–5 memory cards (`#75`) | [数字生命与陪伴Agent记忆研究.pdf](file:///d:/Neeko-project/deepresearch/数字生命与陪伴Agent记忆研究.pdf) · [MindMem研究.md](file:///d:/Neeko-project/deepresearch/MindMem_心智状态驱动记忆与Mem0互补架构研究.md) *(`FadeMem`, `HaluMem`, `llm-dream`, `VoiceMem`, GDPR cascade delete)* |
| **Believability & Voice/3D** | `SOUL §6` injected into wrong brain; IM single-JSON "assistant voice"; Voice cuts `user_rules`; `ChoreographyEngine` wipes body; 1-hot lipsync; `neeko.vrm` `176.5 MB` | Tool-Brain-only routing + multi-turn IM + Voice prefix cache (`#69`), selective channel interrupts + MFCC 5-vowel + `overrideBlink` + `combineMorphs` (`#70`), KTX2 `<=30 MB` slimming (`#78`) | [虚拟人物真实感与设定研究.pdf](file:///d:/Neeko-project/deepresearch/虚拟人物真实感与设定研究.pdf) · [Live2D、3D与3渲2技术取舍.pdf](file:///d:/Neeko-project/deepresearch/Live2D、3D与3渲2技术取舍.pdf) · [Neeko_FoleyDirector方案.md](file:///d:/Neeko-project/deepresearch/Neeko_FoleyDirector触发器与全双工声画联动方案.md) *(Storylets/Deco `#71`, 4-stem arbiter, Face SDF XZ)* |
| **Agentic & Cerebellum** | Duplicate stub/real tools; unguarded tool loops; Voice cancel fails to stop IM/reflow; serial tool brain on `"早安"`; 220ms idle Jev sync wait | Greeting 0ms skip & approval dedup (`#72`), dedup stubs + 3-strike breaker + Voice `cancel` (`#73`), async Jev on idle turns (`#74`) | [具身角色组合编排技术史.pdf](file:///d:/Neeko-project/deepresearch/具身角色组合编排技术史.pdf) · `docs/JEV_AUDIO_DECISION_RESEARCH.md` *(`SayPlan`, 3-table Checkpointer, Colab `Jev-Tiny`/`JEV-VAD`, 2B Mind Selector)* |

---

## 3. Execution Waves & Tracked GitHub Issues

| Wave | P0 Scope (Ship Now) | Advanced / Condition-Triggered (Reserved / Backlog) | Tracked Issues |
| :--- | :--- | :--- | :--- |
| **Wave 0**<br>*Board & P0* | Continuity docs, Project #1 binding, `mcp.*`/`remote_task.*` injection scan, `toolObservation` handoff | — | `#62` *(Done)* |
| **Wave 1**<br>*OTel & Guardrails* | `#63` Done → **`#77` bleed-stop** (`RedactingSpanProcessor` + 4 PII, `span.events`, Voice/3-LLM spans, 50MB/14d) → **`#64`** (async tool dispatch + `userSpeaking` filler guard + 3-stage timing) → **`#65`** (0-cost deterministic CI redlines) | OpenInference / SQLite trace index; LLM judge calibration, `Pass^3`, `X-Teaming`, `from-trace` | `#63` *(Done)*, `#77` (`P0`, `ready-for-agent`), `#64` (`P0`, `ready-for-agent`), `#65` (`P1`) |
| **Wave 2**<br>*Memory Bugfixes & V2* | Single-box `fireDueTimers()`, `loadLiveMoodState()`, `AbortSignal`, `tainted`, `episodes` + CJK 2-gram FTS5, `security.ts` fix (`#66`); IM/Voice context split & fix truncation/dup (`#67`); chunked Dreaming + `silent_inform` (`#68`); Gateway 3–5 memory cards + Open-Loop (`#75`) | 3-channel `TMA-NM`, `FadeMem`, `HaluMem`, `llm-dream` quote check, `VoiceMiniIndex` JS BM25, GDPR 8-table wipe | `#66`, `#67`, `#68`, `#75` *(Re-trim before coding)* |
| **Wave 3**<br>*Persona & 3D Fixes* | Extract `tool-routing.md` to Tool Brain, `CORE.md <=650`, multi-turn IM, fix Voice cache/activeMoment (`#69`); selective interrupts, MFCC 5-vowel, `overrideBlink`, `combineMorphs`, basic `FoleyDirector` (`#70`); **`#78` parallel `<=30 MB` VRM slimming** | 6-layer SillyTavern, `Homeostasis`, 4-stem `OralAudioArbiter`, 14 T1 micro-channels, Face SDF XZ; **`#71` Storylets/Deco (`P2`, condition-triggered)** | `#69`, `#70`, `#78` *(Parallel)*, `#71` *(`P2` Deferred)* |
| **Wave 4**<br>*Low-Hanging Wins* | Rule-based `"早安"` skip & approval dedup (`#72`); dedup stub tools, 3-strike loop breaker & Voice `cancel` (`#73`); remove 220ms sync Jev wait on idle turns (`#74`) | 3-table Checkpointer, `SayPlan` 3-tier disclosure; **`#74` Colab `Jev-Tiny`/`JEV-VAD`/35B/2B algorithm R&D (`P2`, condition-triggered)** | `#72`, `#73`, `#74` *(`P2` except idle fix)* |

---

## 4. Cross-Session Continuity Protocol (Fragmented Development)

1. **New Session Start (<2 min recovery)**:
   - Read [CURRENT_STATE.md](CURRENT_STATE.md) and `AGENTS.md` Rule 6 (anti-overengineering iron rules).
   - Run `gh issue list --state open --label ready-for-agent` and `gh project item-list 1 --owner cs1lion` to pick the next atomic slice.
2. **Execution Discipline**:
   - Work in isolated `git worktree` for multi-PR waves; re-trim Wave 2–4 scope before implementation; keep `pnpm typecheck && pnpm test` 100% green before merge.
3. **15-Minute Session Handoff**:
   - Update Issue checklist / PR (`Closes #XX`) and [CURRENT_STATE.md](CURRENT_STATE.md) (strictly ≤80 lines).
   - Capture deferred ideas via `/capture-idea` ([IDEAS_BACKLOG.md](IDEAS_BACKLOG.md)); archive milestones via `/neeko-journal`.
