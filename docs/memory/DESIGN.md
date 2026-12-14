# Neeko-Mem Architecture & Extraction Design (Phase 1)

> **Goal**: Extract the dual-clock memory core (`MindMem+` + Markdown durable memory + `MemReal-Bench`) from `D:\Neeko-project` into a clean, observable, standalone TypeScript engine (`Neeko-Mem`), iterate on real-world memory quality without main-repo constraints, and plug back into `apps/brain` via a thin adapter.

## 1. Why Standalone?

In `D:\Neeko-project`, the memory system is split across `packages/memory` and `apps/brain`, with two main couplings:
- `fast-mind-engine.ts`, `mind-reasoner.ts`, `dreaming-v2.ts`, and `speculative-working-self.ts` directly depend on `BrainStore` (which also owns Inbox, Timers, Outbox, Approvals, and RemoteTasks).
- `fast-mind-engine.ts` embeds Neeko-specific regexes (`阁楼|loft|猫娘|helia|aris|...`) and `@neeko/telemetry` OpenTelemetry calls.

Spinning out `Neeko-Mem` gives us:
1. Pure memory ports (`MemoryRepository`, `DomainLexicon`, `LlmAdapter`, `MemoryTraceSink`) with zero business glue.
2. First-class observability: a local **Memory Inspector** showing exact FTS5 candidates, cue hits, confidence breakdowns, escalation decisions, and Dreaming diffs.
3. Fast virtual-clock ("30 days in 10 seconds") timeline replay and real-LLM-judge benchmarking.

## 2. Target Directory Layout

```text
D:\Neeko-Mem\
├── AGENTS.md
├── package.json
├── tsconfig.json
├── docs/
│   ├── DESIGN.md              # Architecture, contracts & Neeko re-integration map
│   └── SPEC_SCENARIOS.md      # 20 Golden Rubric scenarios (10 wins + 10 redlines)
├── src/
│   ├── index.ts               # Public API: createMemoryEngine(), types, adapters
│   ├── contracts/
│   │   ├── schemas.ts         # Zod schemas (Episode, MentalStateSlot, Guidance, Cards)
│   │   ├── ports.ts           # MemoryRepository, LlmAdapter, DomainLexicon, TraceSink, Clock
│   │   └── slot-catalog.ts    # Default 21-slot catalog + custom catalog support
│   ├── storage/
│   │   ├── sqlite-compat.ts   # Node 22 node:sqlite wrapper
│   │   ├── fts-tokenizer.ts   # CJK 2-gram + Intl.Segmenter + technical/date tokens
│   │   ├── sqlite-repo.ts     # Standalone MemoryRepository (episodes, FTS5, slots, loops)
│   │   └── file-store.ts      # Atomic Markdown/YAML diaries & user_notes (from packages/memory)
│   ├── engine/
│   │   ├── fast-clock.ts      # <1ms deterministic cue/entity/FTS5 recall + contextual membrane
│   │   ├── mind-reasoner.ts   # Dual-clock orchestrator (fast_first | llm_preferred | fast_only)
│   │   ├── dreaming.ts        # Chunked, cursor-anchored consolidation + provenance gate
│   │   ├── working-self.ts    # Speculative AnticipatoryTriggerCards + SomaticPriming
│   │   ├── open-loop.ts       # Open-loop lifecycle & resolution detection
│   │   ├── context-budget.ts  # Token estimator, truncation, recency correction detector
│   │   └── presets/
│   │       └── neeko-lexicon.ts  # Neeko-specific DomainLexicon preset (injected, not hardcoded)
│   └── eval/
│       ├── bench-kit.ts       # MemReal-Bench runner + latency scale benchmark
│       └── timeline-sim.ts    # Phase 2: 30-day synthetic timeline generator & snapshot replay
├── scripts/
│   ├── inspect.ts             # Phase 2: CLI / local Web Memory Inspector
│   └── bench.ts               # Latency & scorecard CLI runner
└── tests/
    ├── fast-clock.test.ts
    ├── dreaming.test.ts
    └── memreal-bench.test.ts
```

## 3. Core Public API (3 Entrypoints + 4 Injected Ports)

```ts
export interface MemoryEngine {
  /** Record a raw experience (dialogue, voice, somatic, or agency event) into SQLite + FTS5. */
  ingestEpisode(input: IngestEpisodeInput): EpisodeRecord;

  /** Dual-clock recall returning structured guidance + full trace breakdown for inspection. */
  recall(input: RecallInput): Promise<RecallResult>;

  /** Offline chunked consolidation (Dreaming) updating slots, diaries, and user notes. */
  consolidate(input: ConsolidateInput): Promise<ConsolidateResult>;

  /** Compile low-latency anticipatory cards & somatic priming for voice/room hot paths. */
  compileWorkingSelf(input: CompileWorkingSelfInput): WorkingSelfBundle;
}
```

### Key Decoupling Ports (`src/contracts/ports.ts`)
1. **`MemoryRepository`**: Pure subset of `BrainStore` (only `episodes`, `episodes_fts`, `mental_state_slots`, `user_notes_fts`, and `memory_meta` cursors). Ships with a built-in `SqliteMemoryRepository` (supports `:memory:` and snapshot export/import).
2. **`DomainLexicon`**: Configurable regexes/cues for `workMode`, `fatigue`, `distress`, `gift`, `history`, `worldRule`, `roleConsistency`, and `privateCompanionSlots`. Neeko's lexicon lives in `presets/neeko-lexicon.ts` instead of inside engine logic.
3. **`LlmAdapter`**: Minimal structured-output interface (`generateStructured<T>(prompt, schema, opts)`). Zero vendor SDKs; ships with a deterministic stub and an optional OpenAI-compatible fetch adapter for real-LLM evals.
4. **`MemoryTraceSink`**: Optional callback receiving structured `RecallTrace` / `DreamingTrace` events (scoring breakdown, candidates, confidence, escalation reason, latency). Powers the local Inspector in `Neeko-Mem` and bridges directly to `@neeko/telemetry` OTel spans in `Neeko-project`.

## 4. Exact Migration Map from `D:\Neeko-project`

| Source in `Neeko-project` | Destination in `Neeko-Mem` | Decoupling Action |
| :--- | :--- | :--- |
| `packages/protocol/src/memory-v2.ts` | `src/contracts/schemas.ts` & `slot-catalog.ts` | Standalone Zod schemas, no protocol coupling |
| `apps/brain/src/sqlite-compat.ts` | `src/storage/sqlite-compat.ts` | Direct port |
| `apps/brain/src/fts-tokenizer.ts` | `src/storage/fts-tokenizer.ts` | Direct port |
| `apps/brain/src/brain-store.ts` *(memory tables only)* | `src/storage/sqlite-repo.ts` | Extract `episodes`, `episodes_fts`, `mental_state_slots`, `user_notes_fts`, `system_state` subset |
| `packages/memory/src/*` | `src/storage/file-store.ts` | Keep atomic Markdown/YAML + frontmatter |
| `apps/brain/src/fast-mind-engine.ts` | `src/engine/fast-clock.ts` | Replace `BrainStore` with `MemoryRepository`; extract `DomainLexicon`; emit `RecallTrace` |
| `apps/brain/src/mind-reasoner.ts` | `src/engine/mind-reasoner.ts` | Replace OTel direct calls with `MemoryTraceSink`; accept `LlmAdapter` |
| `apps/brain/src/dreaming-v2.ts` | `src/engine/dreaming.ts` | Replace `BrainStore` + OTel with ports |
| `apps/brain/src/speculative-working-self.ts` | `src/engine/working-self.ts` | Replace `BrainStore` with `MemoryRepository` |
| `apps/brain/src/memory-context.ts` | `src/engine/context-budget.ts` | Direct port of token estimator & recency correction |
| `apps/brain/src/memreal-bench-kit.ts` | `src/eval/bench-kit.ts` | Port all 14 cases + 1k/5k latency scale bench |

## 5. Re-Integration into `Neeko-project` (Phase 4)

When `Neeko-Mem` matures, `Neeko-project/apps/brain` only needs a thin ~150-line `NeekoMemoryAdapter`:
- Maps `SqliteBrainStore` memory methods → `MemoryRepository`
- Maps `ReasoningModelProvider` → `LlmAdapter`
- Maps `Tracer` (`@neeko/telemetry`) → `MemoryTraceSink`
- Passes `NEEKO_DOMAIN_LEXICON` preset into `createMemoryEngine(...)`
- Leaves `GovernedBrain`, `BrainCore`, and `VoiceSessionCoordinator` business logic untouched.

## 6. Execution Milestones

- **Phase 1 (Bootstrap & Parity)**: Port core modules behind clean ports; pass `pnpm typecheck`, `pnpm test`, and 14/14 `MemReal-Bench` parity.
- **Phase 2 (Observability & 30-Day Sim)**: Build `scripts/inspect.ts` (trace breakdown + Dreaming diff) and 30-day virtual-clock synthetic timeline.
- **Phase 3 (Deep Algorithm R&D)**: FadeMem decay + supersede conflict resolution, HaluMem quote/provenance gate, real-LLM-judge MemReal-Bench, confidence threshold calibration.
- **Phase 4 (Re-integration)**: Package & wire back into `D:\Neeko-project`.
