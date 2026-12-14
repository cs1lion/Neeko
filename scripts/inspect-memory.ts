import path from 'node:path';
import {
  NEEKO_DOMAIN_LEXICON,
  SqliteMemoryRepository,
  createMemoryEngine,
  type MentalStateSlotRecord,
  type MindReasonerStrategy,
} from '../packages/memory/src/index.js';
import {
  DEFAULT_MOOD_BASELINE,
  createInitialEmotionState,
  systemClock,
  type EmotionState,
  type MoodVector,
} from '../packages/protocol/src/index.js';

interface InspectArgs {
  readonly dbPath: string;
  readonly query: string | null;
  readonly strategy: MindReasonerStrategy;
  readonly json: boolean;
  readonly mood: MoodVector;
}

function parseArgs(argv: readonly string[]): InspectArgs {
  let dbPath = path.resolve('data', 'memory', 'memory.sqlite');
  let query: string | null = null;
  let strategy: MindReasonerStrategy = 'fast_only';
  let json = false;
  let mood = { ...DEFAULT_MOOD_BASELINE };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--db' && next) {
      dbPath = path.resolve(next);
      i += 1;
    } else if (arg === '--query' && next) {
      query = next;
      i += 1;
    } else if (arg === '--strategy' && next) {
      if (next === 'fast_only' || next === 'fast_first' || next === 'llm_preferred') {
        strategy = next;
      }
      i += 1;
    } else if (arg === '--mood' && next) {
      const parts = next.split(',').map((v) => Number(v.trim()));
      if (parts.length === 3 && parts.every((v) => Number.isFinite(v))) {
        mood = { valence: parts[0]!, arousal: parts[1]!, affection: parts[2]! };
      }
      i += 1;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: tsx scripts/inspect-memory.ts [--db <memory.sqlite>] [--query <text>] [--strategy fast_only|fast_first|llm_preferred] [--mood v,a,f] [--json]',
      );
      process.exit(0);
    }
  }
  return { dbPath, query, strategy, json, mood };
}

function summaryOfSlot(slot: MentalStateSlotRecord): Record<string, unknown> {
  return {
    id: slot.id,
    slotKey: slot.slotKey,
    epistemicKind: slot.epistemicKind,
    confidence: slot.confidence,
    evidenceSessionCount: slot.evidenceSessionCount,
    modeAffinity: slot.modeAffinity,
    visibilityScope: slot.visibilityScope,
    summaryText: slot.summaryText,
    triggerCues: slot.triggerCues ?? [],
    provenanceEpisodeIds: slot.provenanceEpisodeIds,
    items: slot.items.map((item) => ({
      text: item.text,
      superseded: item.superseded === true,
      resolved: item.resolved === true,
      situationalScope: item.situationalScope,
      mentionCount: item.mentionCount ?? 0,
      lastMentionedAt: item.lastMentionedAt,
    })),
    updatedAt: slot.updatedAt,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const repository = new SqliteMemoryRepository({
    dbPath: args.dbPath,
    autoMigrateFromBrain: false,
    clock: systemClock,
  });
  repository.init();
  try {
    const engine = createMemoryEngine({
      repository,
      lexicon: NEEKO_DOMAIN_LEXICON,
      clock: systemClock,
    });
    const slots = repository.listMentalStateSlots('neeko');
    const recentEpisodes = repository.listEpisodesAfterSeq(0, { limit: 20 });
    const migratingMarker = repository.getSystemState<unknown>('migrated_from_brain_v7');
    const dreamingState = repository.getSystemState<unknown>('dreaming_state');
    const provenanceAudit = repository.getSystemState<unknown>('dreaming_provenance_audit');

    let recall: Awaited<ReturnType<typeof engine.recall>> | null = null;
    let workingSelf: ReturnType<typeof engine.compileWorkingSelf> | null = null;
    if (args.query) {
      const nowIso = systemClock.nowIso();
      const base = createInitialEmotionState(nowIso);
      const emotionState: EmotionState = {
        ...base,
        current: {
          valence: args.mood.valence,
          arousal: args.mood.arousal,
          affection: args.mood.affection,
        },
      };
      recall = await engine.recall({
        userText: args.query,
        strategy: args.strategy,
        moodState: emotionState,
      });
      workingSelf = engine.compileWorkingSelf({ moodState: emotionState });
    }

    const report = {
      dbPath: args.dbPath,
      migratedFromBrainV7: migratingMarker ?? null,
      slotCount: slots.length,
      episodeCount: recentEpisodes.length,
      dreamingState: dreamingState ?? null,
      provenanceAudit: provenanceAudit ?? null,
      slots: slots.map(summaryOfSlot),
      recall: recall
        ? {
            guidance: recall.guidance,
            trace: recall.trace,
            selectedEpisodeIds: recall.selectedEpisodeIds,
            linkedEvidence: recall.linkedEvidence,
          }
        : null,
      workingSelf: workingSelf
        ? {
            somaticBias: workingSelf.somaticBias,
            somaticPriming: workingSelf.somaticPriming,
            cards: workingSelf.anticipatoryCards,
            prefixSha256: workingSelf.prefixSha256,
          }
        : null,
    };

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`Memory Inspector — ${args.dbPath}`);
    console.log(
      `slots=${slots.length} recentEpisodes=${recentEpisodes.length} migratedV7=${String(report.migratedFromBrainV7)}`,
    );
    for (const slot of report.slots) {
      console.log(
        `- [${slot.id}] ${slot.slotKey} (${slot.epistemicKind}, conf=${slot.confidence}, evidence=${slot.evidenceSessionCount}): ${slot.summaryText}`,
      );
    }
    if (recall) {
      console.log('\nRecall:');
      console.log(`  strategy=${recall.trace.strategy} engine=${recall.trace.engine} mode=${recall.trace.interactionMode}`);
      console.log(
        `  confidence=${recall.trace.confidence} latencyMs=${recall.trace.latencyMs.toFixed(3)} visibleSlots=${recall.trace.visibleSlotCount} ftsHits=${recall.trace.ftsHitCount}`,
      );
      console.log(`  directorNote=${recall.guidance?.directorNote ?? '(none)'}`);
      console.log(`  selectedSlots=${JSON.stringify(recall.trace.selectedSlotIds)}`);
      console.log(`  ftsCandidates=${JSON.stringify(recall.trace.ftsCandidateIds ?? [])}`);
      console.log(`  selectedEpisodes=${JSON.stringify(recall.selectedEpisodeIds)}`);
      console.log(`  explicitMemories=${recall.guidance?.explicitMemories.length ?? 0}`);
      if (workingSelf) {
        console.log(`  somaticBias=${JSON.stringify(workingSelf.somaticBias)}`);
        console.log(`  prefixSha256=${workingSelf.prefixSha256}`);
      }
    }
  } finally {
    repository.close();
  }
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
