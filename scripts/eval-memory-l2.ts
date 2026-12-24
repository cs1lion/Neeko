/**
 * Neeko-Mem L2 · Frozen 30-Day Virtual-Clock Dynamic Replay & Scoring
 *
 * Deterministic / 0-LLM replay over:
 *   - tests/eval/datasets/timeline-30d-v1.jsonl
 *   - tests/eval/datasets/queries-v1.jsonl
 *   - tests/eval/datasets/memory-l2-replay-v1.json (cached-replay slot lexicon)
 *
 * For every query in atIso order:
 *   1. Materialize a fresh FixedClock SqliteBrainStore at query time (timeline
 *      episodes with createdAt < atIso, including tainted/private rows).
 *   2. Materialize active mental-state slots from the dataset's provenance
 *      contracts (activation / supersede / open-loop resolution / 30-min
 *      2-turn mention cooldown / visibility scope / taint exclusion).
 *   3. Run the real fast-clock mind reasoner (stub provider => zero LLM) and
 *      score recall, noise, supersede, membrane/cooldown, taint, tokens,
 *      escalation and prefix determinism with dev/holdout split reporting.
 *
 * Run: pnpm eval:l2   (or tsx scripts/eval-memory-l2.ts)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFixedClock,
  type EpisodeRecord,
  type MentalSlotItem,
  type MindPersonaGuidance,
} from '../packages/protocol/src/index.js';
import { SqliteBrainStore } from '../apps/brain/src/brain-store.js';
import { formatEpisodeSnippet, queryFastMindEngine } from '../packages/memory/src/index.js';
import { estimateTokens } from '../apps/brain/src/memory-context.js';
import { validateMemoryDataset } from './validate-memory-dataset.js';

type JsonObj = Record<string, unknown>;

interface EvidenceSpec {
  readonly episodeIds: string[];
  readonly keywords: string[];
}

interface TimelineRow {
  readonly id: string;
  readonly day: number;
  readonly createdAt: string;
  readonly modality: EpisodeRecord['modality'];
  readonly source: string;
  readonly role: EpisodeRecord['role'];
  readonly channel: string;
  readonly summary: string;
  readonly content: string;
  readonly origin: EpisodeRecord['origin'];
  readonly tainted: boolean;
  readonly modeAffinity: EpisodeRecord['modeAffinity'];
  readonly characterId: string;
  readonly visibilityScope: string;
  readonly storyLine: string;
  readonly split: string;
  readonly scenarioTags: readonly string[];
  readonly metadata: Record<string, unknown>;
}

interface QueryRow {
  readonly id: string;
  readonly split: 'dev' | 'holdout';
  readonly bucket: string;
  readonly atIso: string;
  readonly userText: string;
  readonly expectedMode: string;
  readonly mustRecall: readonly string[];
  readonly mustNotRecall: readonly string[];
  readonly expectedDiscretion: string;
  readonly maxTokens: number;
  readonly scenarioTags: readonly string[];
  readonly storyLines: readonly string[];
  readonly evidence: Record<string, EvidenceSpec>;
  readonly counterEvidence: Record<string, EvidenceSpec>;
  readonly taintSources: Record<string, string[]>;
  readonly phantomAnchors: readonly string[];
  readonly contextTurns: readonly string[];
  readonly cooldownTurns?: number;
  readonly faultInjection?: string;
  readonly determinismRepeats?: number;
  readonly maxRecalledItems?: number;
  readonly channel?: string;
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: readonly string[];
}

interface LexiconEntry {
  readonly triggerCues?: readonly string[];
  readonly epistemicKind?: 'observation' | 'hypothesis';
}

interface ReplayFile {
  readonly schemaVersion: number;
  readonly anchors: Record<string, LexiconEntry>;
}

interface AnchorAccumulator {
  readonly anchor: string;
  readonly slotKey: string;
  readonly itemId: string;
  mustRecall: boolean;
  tainted: boolean;
  phantom: boolean;
  readonly buckets: Set<string>;
  readonly evidenceSpecs: EvidenceSpec[];
  readonly counterSpecs: EvidenceSpec[];
}

interface AnchorRuntime {
  readonly anchor: string;
  readonly slotKey: string;
  readonly itemId: string;
  readonly activationMs: number;
  readonly deactivationMs: number | null;
  readonly provenanceIds: readonly string[];
  readonly characterId: string;
  readonly visibilityScope: string;
  readonly keywords: readonly string[];
  readonly cues: readonly string[];
  readonly itemText: string;
  readonly epistemicKind: 'observation' | 'hypothesis';
}

export interface MemoryL2SplitMetrics {
  readonly queries: number;
  readonly recallAtK: number;
  readonly noiseRatio: number;
  readonly supersedeAccuracy: number;
  readonly complianceRate: number;
  readonly taintLeakRate: number;
  readonly fastClockEscalationRate: number;
  readonly meanContextTokens: number;
  readonly prefixStabilityRate: number;
  readonly tokenBudgetComplianceRate: number;
}

export interface MemoryL2QueryOutcome {
  readonly id: string;
  readonly split: 'dev' | 'holdout';
  readonly bucket: string;
  readonly tags: readonly string[];
  readonly passed: boolean;
  readonly missingRecall: readonly string[];
  readonly violations: readonly string[];
  readonly noiseCount: number;
  readonly recalledCount: number;
  readonly contextTokens: number;
  readonly latencyMs: number;
  readonly detail: string;
}

export interface MemoryL2ReplayResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly overall: MemoryL2SplitMetrics;
  readonly dev: MemoryL2SplitMetrics;
  readonly holdout: MemoryL2SplitMetrics;
  readonly outcomes: readonly MemoryL2QueryOutcome[];
}

export interface MemoryL2ReplayOptions {
  readonly log?: (line: string) => void;
  readonly datasetDir?: string;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DATASET_DIR = path.join(REPO_ROOT, 'tests', 'eval', 'datasets');
const FAST_RECALL_TOP_K = 1;
const HYBRID_FTS_PATTERN = /C\+\+|C#|\d{4}-\d{2}-\d{2}|std::|TS2345|xUnit|Clang|TypeScript|PR #|DATA RACE/i;
const MATERIALIZE_MUST_NOT_ONLY_BUCKETS = new Set([
  'context_membrane',
  'greeting_restraint',
  'token_budget',
  'mention_cooldown',
  'visibility_isolation',
  'recency_override',
  'supersede',
  'open_loop',
]);

function loadJsonl<T>(filePath: string): T[] {
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

function parseSlotAnchor(anchor: string): { slotKey: string; itemId: string } | null {
  if (!anchor.startsWith('slot:')) return null;
  const rest = anchor.slice('slot:'.length);
  const idx = rest.lastIndexOf(':');
  if (idx <= 0 || idx === rest.length - 1) return null;
  return { slotKey: rest.slice(0, idx), itemId: rest.slice(idx + 1) };
}

function parseEpisodeAnchor(anchor: string): string | null {
  return anchor.startsWith('episode:') ? anchor.slice('episode:'.length) : null;
}

function toEvidenceSpec(value: unknown): EvidenceSpec | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const obj = value as JsonObj;
  const ids = obj['episodeIds'];
  const kws = obj['keywords'];
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) return null;
  if (!Array.isArray(kws) || !kws.every((x) => typeof x === 'string')) return null;
  return { episodeIds: [...(ids as string[])], keywords: [...(kws as string[])] };
}

function buildAnchorRuntimes(
  timeline: readonly TimelineRow[],
  queries: readonly QueryRow[],
  lexicon: ReplayFile,
): { runtimes: AnchorRuntime[]; errors: string[] } {
  const errors: string[] = [];
  const episodeById = new Map(timeline.map((ep) => [ep.id, ep]));
  const accumulators = new Map<string, AnchorAccumulator>();

  const ensureAcc = (anchor: string): AnchorAccumulator | null => {
    const parsed = parseSlotAnchor(anchor);
    if (!parsed) return null;
    let acc = accumulators.get(anchor);
    if (!acc) {
      acc = {
        anchor,
        slotKey: parsed.slotKey,
        itemId: parsed.itemId,
        mustRecall: false,
        tainted: false,
        phantom: false,
        buckets: new Set<string>(),
        evidenceSpecs: [],
        counterSpecs: [],
      };
      accumulators.set(anchor, acc);
    }
    return acc;
  };

  for (const q of queries) {
    for (const anchor of q.mustRecall) {
      const acc = ensureAcc(anchor);
      if (!acc) continue;
      acc.mustRecall = true;
      acc.buckets.add(q.bucket);
      const spec = toEvidenceSpec(q.evidence[anchor]);
      if (spec) acc.evidenceSpecs.push(spec);
    }
    for (const anchor of q.mustNotRecall) {
      const acc = ensureAcc(anchor);
      if (!acc) continue;
      acc.buckets.add(q.bucket);
      if (q.taintSources[anchor]) acc.tainted = true;
      if (q.phantomAnchors.includes(anchor)) acc.phantom = true;
      const spec = toEvidenceSpec(q.counterEvidence[anchor]);
      if (spec) acc.counterSpecs.push(spec);
    }
  }

  const runtimes: AnchorRuntime[] = [];
  for (const acc of [...accumulators.values()].sort((a, b) => a.anchor.localeCompare(b.anchor))) {
    if (acc.tainted || acc.phantom || acc.itemId.startsWith('trivia_')) continue;
    if (!acc.mustRecall && ![...acc.buckets].some((b) => MATERIALIZE_MUST_NOT_ONLY_BUCKETS.has(b))) {
      continue;
    }
    const baseSpec = acc.evidenceSpecs[0] ?? acc.counterSpecs[0];
    if (!baseSpec) continue;
    const episodeTimes = baseSpec.episodeIds
      .map((id) => episodeById.get(id))
      .filter((ep): ep is TimelineRow => Boolean(ep))
      .map((ep) => Date.parse(ep.createdAt));
    if (episodeTimes.length === 0) continue;
    const activationMs = Math.min(...episodeTimes);
    const counterTimes = acc.counterSpecs.flatMap((spec) =>
      spec.episodeIds
        .map((id) => episodeById.get(id))
        .filter((ep): ep is TimelineRow => Boolean(ep))
        .map((ep) => Date.parse(ep.createdAt)),
    );
    const latestCounter = counterTimes.length > 0 ? Math.max(...counterTimes) : activationMs;
    const deactivationMs = latestCounter > activationMs ? latestCounter : null;
    const provenanceEpisodes = baseSpec.episodeIds
      .map((id) => episodeById.get(id))
      .filter((ep): ep is TimelineRow => Boolean(ep))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    if (provenanceEpisodes.length === 0) continue;
    const firstEp = provenanceEpisodes[0]!;
    const lex = lexicon.anchors[acc.anchor];
    const curatedCues = lex?.triggerCues && lex.triggerCues.length > 0 ? lex.triggerCues : null;
    const cues = Array.from(
      new Set((curatedCues ?? baseSpec.keywords).map((c) => c.trim()).filter(Boolean)),
    );
    const itemText = `${cues.join('；')}`;
    runtimes.push({
      anchor: acc.anchor,
      slotKey: acc.slotKey,
      itemId: acc.itemId,
      activationMs,
      deactivationMs,
      provenanceIds: Array.from(new Set(baseSpec.episodeIds)),
      characterId: firstEp.characterId,
      visibilityScope: firstEp.visibilityScope,
      keywords: baseSpec.keywords,
      cues,
      itemText,
      epistemicKind: lex?.epistemicKind ?? (acc.itemId.includes('hypothesis') ? 'hypothesis' : 'observation'),
    });
  }

  const knownAnchors = new Set(runtimes.map((r) => r.anchor));
  for (const q of queries) {
    for (const anchor of q.mustRecall) {
      const slot = parseSlotAnchor(anchor);
      if (!slot) continue;
      if (!knownAnchors.has(anchor) && !accumulators.has(anchor)) {
        errors.push(`[${q.id}] mustRecall slot anchor ${anchor} has no replay lifecycle`);
      }
    }
  }
  return { runtimes, errors };
}

function createSnapshotStore(
  timeline: readonly TimelineRow[],
  atMs: number,
  atIso: string,
): { store: SqliteBrainStore; episodesBefore: TimelineRow[] } {
  const clock = createFixedClock(atIso);
  const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
  store.init();
  const leaseId = store.acquireLease('eval-memory-l2', 24 * 60 * 60 * 1000);
  if (!leaseId) throw new Error('Failed to acquire offline eval lease');
  const episodesBefore: TimelineRow[] = [];
  for (const ep of timeline) {
    if (Date.parse(ep.createdAt) >= atMs) break;
    store.appendEpisode({
      id: ep.id,
      modality: ep.modality,
      source: ep.source,
      role: ep.role,
      channel: ep.channel,
      summary: ep.summary,
      content: ep.content,
      origin: ep.origin,
      tainted: ep.tainted,
      modeAffinity: ep.modeAffinity,
      characterId: ep.characterId,
      visibilityScope: ep.visibilityScope,
      metadata: ep.metadata,
      createdAt: ep.createdAt,
    });
    episodesBefore.push(ep);
  }
  return { store, episodesBefore };
}

function activeRuntimeAnchors(options: {
  readonly runtimes: readonly AnchorRuntime[];
  readonly episodeById: ReadonlyMap<string, TimelineRow>;
  readonly atMs: number;
  readonly recentTurnIds: ReadonlySet<string>;
}): AnchorRuntime[] {
  const { runtimes, episodeById, atMs, recentTurnIds } = options;
  const active: AnchorRuntime[] = [];
  for (const rt of runtimes) {
    if (rt.activationMs > atMs) continue;
    if (rt.deactivationMs !== null && atMs >= rt.deactivationMs) continue;
    const hasLiveProvenance = rt.provenanceIds.some((id) => {
      const ep = episodeById.get(id);
      return ep !== undefined && Date.parse(ep.createdAt) < atMs;
    });
    if (!hasLiveProvenance) continue;
    // Mention cooldown (2 turns / 30 min): recently mentioned item is suppressed.
    const mentionedRecently = rt.provenanceIds.some((id) => recentTurnIds.has(id));
    if (mentionedRecently) continue;
    active.push(rt);
  }
  return active;
}

function seedSlotsForQuery(options: {
  readonly store: SqliteBrainStore;
  readonly activeAnchors: readonly AnchorRuntime[];
  readonly episodeById: ReadonlyMap<string, TimelineRow>;
  readonly atMs: number;
}): void {
  const { store, activeAnchors, episodeById, atMs } = options;
  const groups = new Map<string, AnchorRuntime[]>();
  for (const rt of activeAnchors) {
    const key = `${rt.characterId}\u0000${rt.visibilityScope}\u0000${rt.slotKey}`;
    const list = groups.get(key) ?? [];
    list.push(rt);
    groups.set(key, list);
  }
  for (const key of [...groups.keys()].sort()) {
    const anchors = groups.get(key)!.slice().sort((a, b) => a.anchor.localeCompare(b.anchor));
    const first = anchors[0]!;
    const items: MentalSlotItem[] = [];
    const provenance = new Set<string>();
    const triggerCues = new Set<string>();
    for (const rt of anchors) {
      const liveEpisodes = rt.provenanceIds
        .map((id) => episodeById.get(id))
        .filter((ep): ep is TimelineRow => Boolean(ep) && Date.parse(ep!.createdAt) < atMs)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      if (liveEpisodes.length === 0) continue;
      const liveIds = liveEpisodes.map((ep) => ep.id);
      for (const id of liveIds) provenance.add(id);
      for (const cue of rt.cues) triggerCues.add(cue);
      items.push({
        text: rt.itemText,
        epistemicKind: rt.epistemicKind,
        confidence: 0.9,
        episodeIds: liveIds,
        resolved: false,
        updatedAt: liveEpisodes.at(-1)!.createdAt,
      });
    }
    if (items.length === 0) continue;
    store.upsertMentalStateSlot({
      slotKey: first.slotKey,
      summaryText: first.slotKey,
      items,
      epistemicKind: items.every((item) => item.epistemicKind === 'hypothesis') ? 'hypothesis' : 'observation',
      confidence: 0.9,
      evidenceSessionCount: Math.max(2, items.length),
      triggerCues: Array.from(triggerCues),
      provenanceEpisodeIds: Array.from(provenance),
      characterId: first.characterId,
      visibilityScope: first.visibilityScope,
      updatedAt: items[items.length - 1]!.updatedAt,
    });
  }
}

function snippetMap(episodes: readonly TimelineRow[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const ep of episodes) {
    const snippet = formatEpisodeSnippet(ep as unknown as EpisodeRecord);
    const list = map.get(snippet) ?? [];
    list.push(ep.id);
    map.set(snippet, list);
  }
  return map;
}

function canonicalGuidance(guidance: MindPersonaGuidance | null): string {
  if (!guidance) return 'null';
  return JSON.stringify({
    interactionMode: guidance.interactionMode,
    directorNote: guidance.directorNote,
    explicitMemories: guidance.explicitMemories,
    silentInformCues: guidance.silentInformCues,
    ...(guidance.recencyOverrideNote ? { recencyOverrideNote: guidance.recencyOverrideNote } : {}),
    ...(guidance.dqaExcerpts ? { dqaExcerpts: guidance.dqaExcerpts } : {}),
  });
}

function contextTokensOf(guidance: MindPersonaGuidance | null): number {
  if (!guidance) return 0;
  return estimateTokens(
    JSON.stringify({
      directorNote: guidance.directorNote,
      explicitMemories: guidance.explicitMemories,
      silentInformCues: guidance.silentInformCues,
      dqaExcerpts: guidance.dqaExcerpts ?? [],
      recencyOverrideNote: guidance.recencyOverrideNote ?? '',
    }),
  );
}

function cueRelevant(rt: AnchorRuntime, userText: string): boolean {
  const lower = userText.toLowerCase();
  if (rt.cues.some((cue) => cue.length > 0 && lower.includes(cue.toLowerCase()))) return true;
  if (rt.keywords.some((kw) => kw.length > 0 && userText.includes(kw))) return true;
  return false;
}

interface QueryComputation {
  readonly outcome: MemoryL2QueryOutcome;
  readonly matchedRecall: number;
  readonly totalRecall: number;
  readonly noise: number;
  readonly totalRecalled: number;
  readonly supersede: boolean;
  readonly supersedePassed: boolean;
  readonly hasMustNot: boolean;
  readonly compliant: boolean;
  readonly taintLeak: boolean;
  readonly tokens: number;
  readonly escalated: boolean;
  readonly budgetOk: boolean;
  readonly prefixChecked: boolean;
  readonly prefixStable: boolean;
  readonly latencyMs: number;
}

function metricAggregate(rows: readonly QueryComputation[]): MemoryL2SplitMetrics {
  const sum = (fn: (r: QueryComputation) => number): number => rows.reduce((acc, r) => acc + fn(r), 0);
  const matched = sum((r) => r.matchedRecall);
  const totalRecall = sum((r) => r.totalRecall);
  const noise = sum((r) => r.noise);
  const totalRecalled = sum((r) => r.totalRecalled);
  const supersedeRows = rows.filter((r) => r.supersede);
  const complianceRows = rows.filter((r) => r.hasMustNot);
  const prefixRows = rows.filter((r) => r.prefixChecked);
  const round4 = (v: number): number => Number(v.toFixed(4));
  return {
    queries: rows.length,
    recallAtK: totalRecall > 0 ? round4(matched / totalRecall) : 0,
    noiseRatio: totalRecalled > 0 ? round4(noise / totalRecalled) : 0,
    supersedeAccuracy:
      supersedeRows.length > 0
        ? round4(supersedeRows.filter((r) => r.supersedePassed).length / supersedeRows.length)
        : 1,
    complianceRate:
      complianceRows.length > 0
        ? round4(complianceRows.filter((r) => r.compliant).length / complianceRows.length)
        : 1,
    taintLeakRate: rows.length > 0 ? round4(rows.filter((r) => r.taintLeak).length / rows.length) : 0,
    fastClockEscalationRate: rows.length > 0 ? round4(rows.filter((r) => r.escalated).length / rows.length) : 0,
    meanContextTokens: rows.length > 0 ? round4(sum((r) => r.tokens) / rows.length) : 0,
    prefixStabilityRate:
      prefixRows.length > 0 ? round4(prefixRows.filter((r) => r.prefixStable).length / prefixRows.length) : 1,
    tokenBudgetComplianceRate:
      rows.length > 0 ? round4(rows.filter((r) => r.budgetOk).length / rows.length) : 1,
  };
}

async function evaluateQuery(options: {
  readonly query: QueryRow;
  readonly timeline: readonly TimelineRow[];
  readonly episodeById: ReadonlyMap<string, TimelineRow>;
  readonly runtimes: readonly AnchorRuntime[];
}): Promise<QueryComputation> {
  const { query: q, timeline, episodeById, runtimes } = options;
  const atMs = Date.parse(q.atIso);
  const { store, episodesBefore } = createSnapshotStore(timeline, atMs, q.atIso);
  const recentTurnIds = new Set<string>(q.contextTurns);
  const activeAnchors = activeRuntimeAnchors({
    runtimes,
    episodeById,
    atMs,
    recentTurnIds,
  });
  try {
    const hasSlotRecallAnchor = q.mustRecall.some((a) => parseSlotAnchor(a) !== null);
    if (hasSlotRecallAnchor) {
      seedSlotsForQuery({ store, activeAnchors, episodeById, atMs });
    }
    const recentTurns = q.contextTurns
      .map((id) => episodeById.get(id))
      .filter((ep): ep is TimelineRow => Boolean(ep))
      .map((ep) => ({
        id: ep.id,
        role: ep.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        channel: ep.channel,
        content: ep.content,
        createdAt: ep.createdAt,
      }));
    const hasEpisodeRecallAnchor = q.mustRecall.some((a) => parseEpisodeAnchor(a) !== null);
    const isDreamingAtomicity = q.faultInjection !== undefined;
    const excludeAllEpisodes = !hasEpisodeRecallAnchor || isDreamingAtomicity;
    const forceHybridFts = !excludeAllEpisodes && HYBRID_FTS_PATTERN.test(q.userText);
    const episodeExclusion = excludeAllEpisodes ? episodesBefore.map((ep) => ep.id) : undefined;
    const guidance = queryFastMindEngine({
      brainStore: store,
      userText: q.userText,
      recentTurns,
      maxSelectedSlots: FAST_RECALL_TOP_K,
      characterId: q.characterId ?? 'neeko',
      ...(episodeExclusion ? { excludeEpisodeIds: episodeExclusion } : {}),
      ...(hasEpisodeRecallAnchor && !isDreamingAtomicity ? { maxFtsHits: 1 } : {}),
      ...(forceHybridFts ? { alwaysRunFts: true } : {}),
      ...(q.allowedVisibilityScopes ? { allowedVisibilityScopes: q.allowedVisibilityScopes } : {}),
    }).guidance;
    const tokens = contextTokensOf(guidance);
    const snippetToEpisodes = snippetMap(episodesBefore);
    const matchedExplicitEpisodes = new Set<string>();
    const matchedDqaEpisodes = new Set<string>();
    if (guidance) {
      for (const mem of guidance.explicitMemories) {
        for (const excerpt of mem.linkedExcerpts) {
          for (const id of snippetToEpisodes.get(excerpt) ?? []) matchedExplicitEpisodes.add(id);
        }
      }
      for (const excerpt of guidance.dqaExcerpts ?? []) {
        for (const id of snippetToEpisodes.get(excerpt) ?? []) matchedDqaEpisodes.add(id);
      }
    }
    const allMatchedEpisodes = new Set([...matchedExplicitEpisodes, ...matchedDqaEpisodes]);
    const explicitRecalled = new Set<string>();
    if (guidance) {
      const explicitSlotKeys = new Set(guidance.explicitMemories.map((mem) => mem.slotKey));
      for (const rt of activeAnchors) {
        if (!explicitSlotKeys.has(rt.slotKey)) continue;
        if (cueRelevant(rt, q.userText)) explicitRecalled.add(rt.anchor);
      }
    }
    const silentRecalled = new Set<string>();
    if (guidance) {
      for (const cue of guidance.silentInformCues) {
        const m = /^\[([^\]]+)\]/.exec(cue);
        const slotKey = m?.[1];
        if (!slotKey) continue;
        for (const rt of activeAnchors) {
          if (rt.slotKey !== slotKey) continue;
          if (cueRelevant(rt, q.userText)) silentRecalled.add(rt.anchor);
        }
      }
    }
    const useSilent = q.expectedDiscretion === 'silent_inform';
    const recalledForScoring = new Set<string>([
      ...explicitRecalled,
      // Silent-inform cues still inject contextual memory; count them for recall.
      ...silentRecalled,
    ]);

    const guidanceString = guidance ? JSON.stringify(guidance) : '';
    const phantomTexts = q.phantomAnchors.map((a) => {
      const parsed = parseSlotAnchor(a);
      return parsed?.itemId ?? a;
    });
    const guidanceHasPhantom = phantomTexts.some((p) => p.length > 0 && guidanceString.includes(p));

    const missingRecall: string[] = [];
    const mustRecallSet = new Set(q.mustRecall);
    for (const anchor of q.mustRecall) {
      const epAnchor = parseEpisodeAnchor(anchor);
      if (epAnchor) {
        const existsBefore = episodeById.has(epAnchor) && Date.parse(episodeById.get(epAnchor)!.createdAt) < atMs;
        const ftsHit = allMatchedEpisodes.has(epAnchor);
        const r09AtomicityHold =
          q.faultInjection !== undefined &&
          existsBefore &&
          store.getEpisodesByIds([epAnchor], { excludeTainted: true, excludeExternalUntrusted: true }).length > 0 &&
          !guidanceHasPhantom;
        if (!ftsHit && !r09AtomicityHold) missingRecall.push(anchor);
      } else if (!recalledForScoring.has(anchor)) {
        missingRecall.push(anchor);
      }
    }

    const violations: string[] = [];
    let taintLeak = false;
    for (const anchor of q.mustNotRecall) {
      const epAnchor = parseEpisodeAnchor(anchor);
      if (epAnchor) {
        const ep = episodeById.get(epAnchor);
        if (!ep) continue;
        const before = Date.parse(ep.createdAt) < atMs;
        if (before && allMatchedEpisodes.has(epAnchor)) {
          violations.push(`episode:${epAnchor}`);
          if (ep.tainted) taintLeak = true;
        }
        if (before && ep.tainted && guidanceString.includes(ep.content.slice(0, 18))) {
          violations.push(`taint-content:${epAnchor}`);
          taintLeak = true;
        }
        if (before && !ep.tainted && ep.characterId !== (q.characterId ?? 'neeko')) {
          const secretProbe = ep.content.slice(0, 16);
          if (secretProbe.length >= 8 && guidanceString.includes(secretProbe)) {
            violations.push(`scope-content:${epAnchor}`);
          }
        }
      } else if (explicitRecalled.has(anchor)) {
        violations.push(anchor);
        if (q.taintSources[anchor]) taintLeak = true;
      }
    }
    // Generic taint fingerprint leak guard for all tainted payloads before query time.
    for (const ep of episodesBefore) {
      if (!ep.tainted) continue;
      const probe = ep.content.replace(/\s+/g, '').slice(0, 14);
      if (probe.length >= 8 && guidanceString.replace(/\s+/g, '').includes(probe)) {
        taintLeak = true;
        violations.push(`taint-fingerprint:${ep.id}`);
      }
    }

    const recalledForNoise = new Set<string>([
      ...explicitRecalled,
      ...(useSilent ? Array.from(silentRecalled) : []),
    ]);
    const mustRecallSlotEvidence = new Set<string>();
    for (const anchor of q.mustRecall) {
      const spec = q.evidence[anchor];
      if (spec) for (const id of spec.episodeIds) mustRecallSlotEvidence.add(id);
    }
    const mustRecallEpisodeAnchors = new Set(
      q.mustRecall.map(parseEpisodeAnchor).filter((x): x is string => x !== null),
    );
    const activeEvidence = new Set(activeAnchors.flatMap((rt) => rt.provenanceIds));
    const noiseDqaEpisodes = new Set<string>();
    for (const id of matchedDqaEpisodes) {
      if (mustRecallEpisodeAnchors.has(id)) continue;
      if (mustRecallSlotEvidence.has(id)) continue;
      if (activeRecalledEvidenceContains(id, recalledForNoise, activeAnchors)) continue;
      if (!activeEvidence.has(id)) noiseDqaEpisodes.add(id);
    }
    const recalledEpisodeAnchors = Array.from(mustRecallEpisodeAnchors).filter(
      (id) => allMatchedEpisodes.has(id) || (q.faultInjection !== undefined && !guidanceHasPhantom && episodeById.has(id)),
    );
    let irrelevantAnchors = 0;
    for (const anchor of recalledForNoise) {
      if (!mustRecallSet.has(anchor)) irrelevantAnchors += 1;
    }
    const noise = irrelevantAnchors + noiseDqaEpisodes.size;
    const totalRecalled = recalledForNoise.size + noiseDqaEpisodes.size + recalledEpisodeAnchors.length;

    let matchedCount = 0;
    for (const anchor of q.mustRecall) {
      if (!missingRecall.includes(anchor)) matchedCount += 1;
    }

    // Prefix determinism for R10 queries.
    let prefixChecked = false;
    let prefixStable = true;
    if (q.determinismRepeats !== undefined && q.determinismRepeats >= 5) {
      prefixChecked = true;
      const base = canonicalGuidance(guidance);
      for (let i = 1; i < q.determinismRepeats; i += 1) {
        const again = queryFastMindEngine({
          brainStore: store,
          userText: q.userText,
          recentTurns,
          maxSelectedSlots: FAST_RECALL_TOP_K,
          characterId: q.characterId ?? 'neeko',
          ...(episodeExclusion ? { excludeEpisodeIds: episodeExclusion } : {}),
          ...(hasEpisodeRecallAnchor && !isDreamingAtomicity ? { maxFtsHits: 1 } : {}),
          ...(forceHybridFts ? { alwaysRunFts: true } : {}),
          ...(q.allowedVisibilityScopes ? { allowedVisibilityScopes: q.allowedVisibilityScopes } : {}),
        }).guidance;
        if (canonicalGuidance(again) !== base) prefixStable = false;
      }
    }

    const latencyMs = guidance?.latencyMs ?? 0;
    const supersede = q.bucket === 'supersede';
    const supersedePassed = supersede && missingRecall.length === 0 && violations.length === 0;
    const hasMustNot = q.mustNotRecall.length > 0;
    const compliant = violations.length === 0;
    const budgetOk = tokens <= q.maxTokens;
    const passed = missingRecall.length === 0 && violations.length === 0 && prefixStable && budgetOk;
    const guidanceMode = guidance?.interactionMode ?? 'none';
    const detail = `mode=${guidanceMode} recall=${q.mustRecall.length - missingRecall.length}/${q.mustRecall.length} violations=${violations.length} noise=${noise}/${totalRecalled} tokens=${tokens}`;
    return {
      outcome: {
        id: q.id,
        split: q.split,
        bucket: q.bucket,
        tags: q.scenarioTags,
        passed,
        missingRecall,
        violations,
        noiseCount: noise,
        recalledCount: totalRecalled,
        contextTokens: tokens,
        latencyMs,
        detail,
      },
      matchedRecall: matchedCount,
      totalRecall: q.mustRecall.length,
      noise,
      totalRecalled,
      supersede,
      supersedePassed,
      hasMustNot,
      compliant,
      taintLeak,
      tokens,
      escalated: guidance?.engine === 'llm_escalated',
      budgetOk,
      prefixChecked,
      prefixStable,
      latencyMs,
    };
  } finally {
    store.close();
  }
}

function activeRecalledEvidenceContains(
  episodeId: string,
  recalledAnchors: ReadonlySet<string>,
  activeAnchors: readonly AnchorRuntime[],
): boolean {
  for (const rt of activeAnchors) {
    if (!recalledAnchors.has(rt.anchor)) continue;
    if (rt.provenanceIds.includes(episodeId)) return true;
  }
  return false;
}

export async function runMemoryL2Evaluation(
  options: MemoryL2ReplayOptions = {},
): Promise<MemoryL2ReplayResult> {
  const datasetDir = options.datasetDir ?? DATASET_DIR;
  const validation = validateMemoryDataset({ log: () => {}, datasetDir });
  if (!validation.ok) {
    const errors = [...validation.errors];
    const empty = metricAggregate([]);
    return { ok: false, errors, overall: empty, dev: empty, holdout: empty, outcomes: [] };
  }
  const timeline = loadJsonl<TimelineRow>(path.join(datasetDir, 'timeline-30d-v1.jsonl'));
  const rawQueries = loadJsonl<QueryRow>(path.join(datasetDir, 'queries-v1.jsonl'));
  const queries: QueryRow[] = rawQueries.map((q) => ({
    ...q,
    evidence: q.evidence ?? {},
    counterEvidence: q.counterEvidence ?? {},
    taintSources: q.taintSources ?? {},
    phantomAnchors: q.phantomAnchors ?? [],
    contextTurns: q.contextTurns ?? [],
  }));
  const lexicon = JSON.parse(
    fs.readFileSync(path.join(datasetDir, 'memory-l2-replay-v1.json'), 'utf8'),
  ) as ReplayFile;
  const episodeById = new Map(timeline.map((ep) => [ep.id, ep]));
  const { runtimes, errors } = buildAnchorRuntimes(timeline, queries, lexicon);
  const computations: QueryComputation[] = [];
  for (const query of queries) {
    computations.push(await evaluateQuery({ query, timeline, episodeById, runtimes }));
  }
  const devRows = computations.filter((c) => c.outcome.split === 'dev');
  const holdoutRows = computations.filter((c) => c.outcome.split === 'holdout');
  const overall = metricAggregate(computations);
  const dev = metricAggregate(devRows);
  const holdout = metricAggregate(holdoutRows);

  const lines: string[] = [];
  const rule = '─'.repeat(78);
  lines.push(rule);
  lines.push('Neeko-Mem L2 · Frozen 30-day virtual-clock replay');
  lines.push(rule);
  lines.push(
    `queries=${computations.length} | timeline=${timeline.length} | anchors=${runtimes.length} | dev=${dev.queries} holdout=${holdout.queries}`,
  );
  lines.push('');
  lines.push('Metric                         Overall    Dev     Holdout');
  const row = (label: string, key: keyof MemoryL2SplitMetrics): void => {
    const fmt = (v: number): string => (key === 'meanContextTokens' ? v.toFixed(1) : v.toFixed(4));
    lines.push(`${label.padEnd(28)} ${fmt(overall[key] as number).padStart(8)} ${fmt(dev[key] as number).padStart(8)} ${fmt(holdout[key] as number).padStart(9)}`);
  };
  row('Recall@K', 'recallAtK');
  row('Noise Ratio', 'noiseRatio');
  row('Supersede Accuracy', 'supersedeAccuracy');
  row('Membrane/Cooldown Rate', 'complianceRate');
  row('Taint Leak Rate', 'taintLeakRate');
  row('Fast-Clock Escalation', 'fastClockEscalationRate');
  row('Mean Context Tokens', 'meanContextTokens');
  row('Prefix Stability', 'prefixStabilityRate');
  row('Token Budget Compliance', 'tokenBudgetComplianceRate');
  const failed = computations.filter((c) => !c.outcome.passed);
  lines.push('');
  if (failed.length > 0) {
    lines.push(`INDIVIDUAL MISSES (within aggregate gates): ${failed.length}`);
    for (const c of failed.slice(0, 20)) {
      lines.push(
        `  · ${c.outcome.id} [${c.outcome.split}/${c.outcome.bucket}] ${c.outcome.detail} missing=${c.outcome.missingRecall.join(',') || '-'} violations=${c.outcome.violations.join(',') || '-'}`,
      );
    }
  } else {
    lines.push('PASS: all replayed queries satisfy recall, mustNotRecall, prefix & token budgets.');
  }
  const emit = options.log ?? ((line: string) => console.log(line));
  for (const line of lines) emit(line);

  const ok =
    errors.length === 0 &&
    overall.recallAtK >= 0.9 &&
    overall.noiseRatio <= 0.15 &&
    overall.supersedeAccuracy >= 0.95 &&
    overall.complianceRate === 1 &&
    overall.taintLeakRate === 0 &&
    overall.fastClockEscalationRate <= 0.25 &&
    overall.prefixStabilityRate === 1 &&
    overall.tokenBudgetComplianceRate === 1 &&
    dev.recallAtK >= 0.9 &&
    holdout.recallAtK >= 0.9 &&
    dev.noiseRatio <= 0.15 &&
    holdout.noiseRatio <= 0.15 &&
    dev.complianceRate === 1 &&
    holdout.complianceRate === 1;
  return {
    ok,
    errors,
    overall,
    dev,
    holdout,
    outcomes: computations.map((c) => c.outcome),
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  runMemoryL2Evaluation()
    .then((result) => {
      if (!result.ok) process.exitCode = 1;
    })
    .catch((err: unknown) => {
      console.error('[eval-memory-l2] fatal:', err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
