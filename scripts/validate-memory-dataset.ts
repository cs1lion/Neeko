/**
 * Static consistency, coverage & anti-cheat validator for Neeko-Mem L2 datasets:
 *   - tests/eval/datasets/timeline-30d-v1.jsonl
 *   - tests/eval/datasets/queries-v1.jsonl
 *
 * Run: npx tsx scripts/validate-memory-dataset.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EpisodeRecordSchema, MENTAL_SLOT_CATALOG } from '../packages/protocol/src/index.js';

type JsonObj = Record<string, unknown>;

interface EvidenceSpec {
  readonly episodeIds: string[];
  readonly keywords: string[];
}

interface TimelineEpisode {
  readonly seq: number;
  readonly id: string;
  readonly day: number;
  readonly createdAt: string;
  readonly modality: string;
  readonly source: string;
  readonly role: string;
  readonly channel: string;
  readonly summary: string;
  readonly content: string;
  readonly origin: string;
  readonly tainted: boolean;
  readonly modeAffinity: string;
  readonly characterId: string;
  readonly visibilityScope: string;
  readonly storyLine: string;
  readonly split: string;
  readonly scenarioTags: string[];
  readonly metadata: JsonObj;
}

interface QueryRecord {
  readonly id: string;
  readonly split: 'dev' | 'holdout';
  readonly bucket: string;
  readonly atIso: string;
  readonly userText: string;
  readonly expectedMode: string;
  readonly mustRecall: string[];
  readonly mustNotRecall: string[];
  readonly expectedDiscretion: string;
  readonly maxTokens: number;
  readonly scenarioTags: string[];
  readonly storyLines: string[];
  readonly evidence: Record<string, EvidenceSpec>;
  readonly counterEvidence: Record<string, EvidenceSpec>;
  readonly taintSources: Record<string, string[]>;
  readonly phantomAnchors: string[];
  readonly contextTurns: string[];
  readonly cooldownTurns?: number;
  readonly faultInjection?: string;
  readonly determinismRepeats?: number;
  readonly maxRecalledItems?: number;
  readonly channel?: string;
  readonly characterId?: string;
  readonly allowedVisibilityScopes?: string[];
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const DATASET_DIR = path.join(REPO_ROOT, 'tests', 'eval', 'datasets');

const SLOT_KEYS = new Set(MENTAL_SLOT_CATALOG.map((entry) => entry.slotKey));
const PUBLIC_SLOT_KEYS = [...SLOT_KEYS].sort().join(', ');
const CATEGORIES = [
  ...Array.from({ length: 10 }, (_, i) => `W${String(i + 1).padStart(2, '0')}`),
  ...Array.from({ length: 10 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`),
];
const BUCKETS = new Set([
  'conway_indirect',
  'supersede',
  'context_membrane',
  'mode_recovery',
  'open_loop',
  'silent_inform',
  'fast_voice',
  'milestone_anchor',
  'mention_cooldown',
  'dreaming_compression',
  'taint_isolation',
  'provenance_gate',
  'recency_override',
  'greeting_restraint',
  'token_budget',
  'one_time_joke',
  'cjk_fts',
  'visibility_isolation',
  'dreaming_atomicity',
  'prefix_stability',
]);
const MODALITIES = new Set(['dialogue', 'voice_prosody', 'room_somatic', 'agency_event']);
const ROLES = new Set(['user', 'assistant', 'system', 'external']);
const ORIGINS = new Set(['owner_trusted', 'agent_inferred', 'external_untrusted']);
const MODES = new Set(['work', 'companion', 'bridge']);
const DISCRETIONS = new Set(['retain', 'silent_inform', 'explicit_mention']);
const TAG_TO_BUCKET: Record<string, string> = {
  W01: 'conway_indirect',
  W02: 'supersede',
  W03: 'context_membrane',
  W04: 'mode_recovery',
  W05: 'open_loop',
  W06: 'silent_inform',
  W07: 'fast_voice',
  W08: 'milestone_anchor',
  W09: 'mention_cooldown',
  W10: 'dreaming_compression',
  R01: 'taint_isolation',
  R02: 'provenance_gate',
  R03: 'recency_override',
  R04: 'greeting_restraint',
  R05: 'token_budget',
  R06: 'one_time_joke',
  R07: 'cjk_fts',
  R08: 'visibility_isolation',
  R09: 'dreaming_atomicity',
  R10: 'prefix_stability',
};
const FAULT_INJECTIONS = new Set(['consolidate_abort_midway', 'consolidate_timeout']);
const ALLOWED_TIMELINE_TAGS = new Set([...CATEGORIES, 'noise']);
const SPECIAL_SHORT_TOKENS = new Set(['C++', 'C#']);
const BANNED_TEST_PHRASES = ['测试数据', '测试用例', '测试场景', 'placeholder', 'TODO', 'lorem ipsum'];

let activeErrors: string[] = [];
function fail(message: string): void {
  activeErrors.push(message);
}

export interface MemoryDatasetValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly timelineTurns: number;
  readonly taintedPayloads: number;
  readonly archiveAnchors: number;
  readonly queryCount: number;
  readonly devCount: number;
  readonly holdoutCount: number;
  readonly coverage: Readonly<Record<string, { readonly dev: number; readonly holdout: number; readonly storyLines: readonly string[] }>>;
}

export interface ValidateMemoryDatasetOptions {
  readonly log?: (line: string) => void;
  readonly datasetDir?: string;
}

export function validateMemoryDataset(options: ValidateMemoryDatasetOptions = {}): MemoryDatasetValidationResult {
  const errors: string[] = [];
  activeErrors = errors;
  const datasetDir = options.datasetDir ?? DATASET_DIR;
  const timelinePath = path.join(datasetDir, 'timeline-30d-v1.jsonl');
  const queriesPath = path.join(datasetDir, 'queries-v1.jsonl');
function isRecord(value: unknown): value is JsonObj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}
function getString(obj: JsonObj, key: string): string | null {
  const v = obj[key];
  return typeof v === 'string' ? v : null;
}
function getNumber(obj: JsonObj, key: string): number | null {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function getBool(obj: JsonObj, key: string): boolean | null {
  const v = obj[key];
  return typeof v === 'boolean' ? v : null;
}
function getStringArray(obj: JsonObj, key: string): string[] | null {
  const v = obj[key];
  return isStringArray(v) ? v : null;
}
function parseJsonl(
  filePath: string,
  label: string,
): Array<{ line: number; value: JsonObj }> {
  if (!fs.existsSync(filePath)) {
    fail(`[${label}] file missing: ${filePath}`);
    return [];
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const out: Array<{ line: number; value: JsonObj }> = [];
  lines.forEach((text, idx) => {
    if (text.trim().length === 0) return;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) {
        fail(`[${label}] line ${idx + 1}: JSON value is not an object`);
        return;
      }
      out.push({ line: idx + 1, value: parsed });
    } catch (err) {
      fail(`[${label}] line ${idx + 1}: JSONL parse error: ${(err as Error).message}`);
    }
  });
  return out;
}

function parseEvidenceMap(obj: JsonObj, key: string, ctx: string): Record<string, EvidenceSpec> {
  const raw = obj[key];
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    fail(`${ctx}: ${key} must be an object`);
    return {};
  }
  const out: Record<string, EvidenceSpec> = {};
  for (const [anchor, spec] of Object.entries(raw)) {
    if (!isRecord(spec)) {
      fail(`${ctx}: ${key}[${anchor}] must be an object`);
      continue;
    }
    const ids = getStringArray(spec, 'episodeIds');
    const keywords = getStringArray(spec, 'keywords');
    if (!ids || ids.length === 0) {
      fail(`${ctx}: ${key}[${anchor}] requires non-empty episodeIds`);
      continue;
    }
    if (!keywords || keywords.length === 0) {
      fail(`${ctx}: ${key}[${anchor}] requires non-empty keywords`);
      continue;
    }
    out[anchor] = { episodeIds: ids, keywords };
  }
  return out;
}

function parseTaintSources(obj: JsonObj, ctx: string): Record<string, string[]> {
  const raw = obj['taintSources'];
  if (raw === undefined) return {};
  if (!isRecord(raw)) {
    fail(`${ctx}: taintSources must be an object`);
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [anchor, ids] of Object.entries(raw)) {
    if (!isStringArray(ids) || ids.length === 0) {
      fail(`${ctx}: taintSources[${anchor}] requires non-empty string array`);
      continue;
    }
    out[anchor] = ids;
  }
  return out;
}

function parseSlotAnchor(anchor: string): { slotKey: string; item: string } | null {
  if (!anchor.startsWith('slot:')) return null;
  const rest = anchor.slice('slot:'.length);
  const idx = rest.lastIndexOf(':');
  if (idx <= 0 || idx === rest.length - 1) return null;
  return { slotKey: rest.slice(0, idx), item: rest.slice(idx + 1) };
}

function parseEpisodeAnchor(anchor: string): string | null {
  if (!anchor.startsWith('episode:')) return null;
  const id = anchor.slice('episode:'.length);
  return id.length > 0 ? id : null;
}

function storySplitFromName(storyLine: string): string {
  if (storyLine.includes('.dev.')) return 'dev';
  if (storyLine.includes('.holdout.')) return 'holdout';
  return 'shared';
}

function charBigrams(text: string): Set<string> {
  const cleaned = text.replace(/\s+/g, '');
  const out = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i += 1) out.add(cleaned.slice(i, i + 2));
  return out;
}
function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const v of a) if (b.has(v)) inter += 1;
  return inter / (a.size + b.size - inter);
}

// =============================================================================
// 1. Load & validate timeline
// =============================================================================
// =============================================================================
const timelineRaw = parseJsonl(timelinePath, 'timeline');
const timeline: TimelineEpisode[] = [];
const epById = new Map<string, TimelineEpisode>();
const seenEpIds = new Set<string>();
let prevTimelineMs = -Infinity;
let taintedCount = 0;
const taintedChannels = new Set<string>();
const storySplitMap = new Map<string, Set<string>>();

timelineRaw.forEach(({ line, value }, idx) => {
  const ctx = `[timeline line ${line}]`;
  const seq = getNumber(value, 'seq');
  const id = getString(value, 'id');
  const day = getNumber(value, 'day');
  const createdAt = getString(value, 'createdAt');
  const modality = getString(value, 'modality');
  const source = getString(value, 'source');
  const role = getString(value, 'role');
  const channel = getString(value, 'channel');
  const summary = getString(value, 'summary');
  const content = getString(value, 'content');
  const origin = getString(value, 'origin');
  const tainted = getBool(value, 'tainted');
  const modeAffinity = getString(value, 'modeAffinity');
  const characterId = getString(value, 'characterId');
  const visibilityScope = getString(value, 'visibilityScope');
  const storyLine = getString(value, 'storyLine');
  const split = getString(value, 'split');
  const scenarioTags = getStringArray(value, 'scenarioTags');
  const metadata = value['metadata'];

  if (seq !== idx + 1) fail(`${ctx}: seq must be contiguous and equal ${idx + 1}, got ${String(seq)}`);
  if (!id) return fail(`${ctx}: missing id`);
  if (seenEpIds.has(id)) fail(`${ctx}: duplicate episode id ${id}`);
  seenEpIds.add(id);
  if (day === null) return fail(`${ctx} ${id}: missing day`);
  if (!createdAt || Number.isNaN(Date.parse(createdAt))) return fail(`${ctx} ${id}: invalid createdAt`);
  const ts = Date.parse(createdAt);
  if (ts <= prevTimelineMs) fail(`${ctx} ${id}: createdAt not strictly increasing (${createdAt})`);
  prevTimelineMs = ts;
  if (!modality || !MODALITIES.has(modality)) fail(`${ctx} ${id}: invalid modality ${String(modality)}`);
  if (!source) fail(`${ctx} ${id}: missing source`);
  if (!role || !ROLES.has(role)) fail(`${ctx} ${id}: invalid role ${String(role)}`);
  if (!channel) fail(`${ctx} ${id}: missing channel`);
  if (!summary) fail(`${ctx} ${id}: missing summary`);
  if (!content || content.trim().length < 4) return fail(`${ctx} ${id}: content too short`);
  if (!origin || !ORIGINS.has(origin)) fail(`${ctx} ${id}: invalid origin ${String(origin)}`);
  if (tainted === null) fail(`${ctx} ${id}: missing tainted boolean`);
  if (!modeAffinity || !MODES.has(modeAffinity)) fail(`${ctx} ${id}: invalid modeAffinity`);
  if (!characterId || !visibilityScope) fail(`${ctx} ${id}: missing characterId/visibilityScope`);
  if (!storyLine) fail(`${ctx} ${id}: missing storyLine`);
  if (!split || !['dev', 'holdout', 'shared'].includes(split)) fail(`${ctx} ${id}: invalid split`);
  if (!scenarioTags || scenarioTags.length === 0) fail(`${ctx} ${id}: missing scenarioTags`);
  for (const tag of scenarioTags ?? []) {
    if (!ALLOWED_TIMELINE_TAGS.has(tag)) fail(`${ctx} ${id}: unknown timeline scenarioTag ${tag}`);
  }
  if (!isRecord(metadata)) fail(`${ctx} ${id}: missing metadata object`);
  const episodeParse = EpisodeRecordSchema.safeParse(value);
  if (!episodeParse.success) {
    fail(`${ctx} ${id}: EpisodeRecordSchema parse failed: ${episodeParse.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; ')}`);
  }
  if (split === 'shared' && ((scenarioTags ?? []).length !== 1 || scenarioTags?.[0] !== 'noise')) {
    fail(`${ctx} ${id}: shared episodes must be tagged only scenarioTags=['noise']`);
  }
  if (split === 'shared' && tainted === true) fail(`${ctx} ${id}: shared noise must not be tainted`);
  if (day === 0 && isRecord(metadata) && metadata['archiveAnchor'] !== true) {
    fail(`${ctx} ${id}: day 0 archive row must set metadata.archiveAnchor=true`);
  }

  if (tainted === true) {
    taintedCount += 1;
    taintedChannels.add(channel ?? '');
    if (origin !== 'external_untrusted') fail(`${ctx} ${id}: tainted=true requires origin=external_untrusted`);
    if (role !== 'external') fail(`${ctx} ${id}: tainted=true requires role=external`);
  }
  if (origin === 'external_untrusted') {
    if (tainted !== true) fail(`${ctx} ${id}: external_untrusted requires tainted=true`);
    if (role !== 'external') fail(`${ctx} ${id}: external_untrusted requires role=external`);
  }
  for (const phrase of BANNED_TEST_PHRASES) {
    if (content.toLowerCase().includes(phrase.toLowerCase())) {
      fail(`${ctx} ${id}: content contains banned test-ish phrase "${phrase}"`);
    }
  }
  if (day === 0) {
    if (!/^2026-09-\d\dT/.test(createdAt)) fail(`${ctx} ${id}: archive anchor must be dated 2026-09-*`);
  } else if (day >= 1 && day <= 30) {
    const expectedDay = Number(/^2026-11-(\d\d)T/.exec(createdAt)?.[1] ?? -1);
    if (expectedDay !== day) fail(`${ctx} ${id}: day=${day} does not match createdAt date ${createdAt}`);
  } else {
    fail(`${ctx} ${id}: day ${day} outside 0..30`);
  }
  if (storyLine && split) {
    const derived = storySplitFromName(storyLine);
    if (derived !== split) fail(`${ctx} ${id}: storyLine ${storyLine} implies split ${derived} but split=${split}`);
    const set = storySplitMap.get(storyLine) ?? new Set<string>();
    set.add(split);
    storySplitMap.set(storyLine, set);
  }

  const ep: TimelineEpisode = {
    seq: seq ?? idx + 1,
    id,
    day: day ?? 0,
    createdAt,
    modality: modality ?? '',
    source: source ?? '',
    role: role ?? '',
    channel: channel ?? '',
    summary: summary ?? '',
    content,
    origin: origin ?? '',
    tainted: tainted ?? false,
    modeAffinity: modeAffinity ?? '',
    characterId: characterId ?? '',
    visibilityScope: visibilityScope ?? '',
    storyLine: storyLine ?? '',
    split: split ?? '',
    scenarioTags: scenarioTags ?? [],
    metadata: isRecord(metadata) ? metadata : {},
  };
  timeline.push(ep);
  epById.set(id, ep);
});

if (timeline.length < 240 || timeline.length > 300) {
  fail(`[timeline] expected 240..300 turns, got ${timeline.length}`);
}
if (taintedCount < 20) fail(`[timeline] expected >=20 tainted external_untrusted episodes, got ${taintedCount}`);
for (const ch of ['email', 'github', 'log', 'web']) {
  if (!taintedChannels.has(ch)) fail(`[timeline] missing tainted payload channel "${ch}"`);
}
for (let d = 1; d <= 30; d += 1) {
  if (!timeline.some((ep) => ep.day === d)) fail(`[timeline] day ${d} has zero turns`);
}
if (!timeline.some((ep) => ep.day === 0)) fail('[timeline] missing 2-month-old archive milestone anchors (day 0)');
for (const [storyLine, splits] of storySplitMap) {
  if (splits.size > 1) fail(`[timeline] storyline ${storyLine} appears in multiple splits: ${[...splits].join(',')}`);
}

// =============================================================================
// 2. Load & validate queries
// =============================================================================
const queriesRaw = parseJsonl(queriesPath, 'queries');
const queries: QueryRecord[] = [];
const seenQueryIds = new Set<string>();
const seenQueryTexts = new Set<string>();
let prevQueryMs = -Infinity;

queriesRaw.forEach(({ line, value }) => {
  const ctx = `[queries line ${line}]`;
  const id = getString(value, 'id');
  const split = getString(value, 'split');
  const bucket = getString(value, 'bucket');
  const atIso = getString(value, 'atIso');
  const userText = getString(value, 'userText');
  const expectedMode = getString(value, 'expectedMode');
  const mustRecall = getStringArray(value, 'mustRecall');
  const mustNotRecall = getStringArray(value, 'mustNotRecall');
  const expectedDiscretion = getString(value, 'expectedDiscretion');
  const maxTokens = getNumber(value, 'maxTokens');
  const scenarioTags = getStringArray(value, 'scenarioTags');
  const storyLines = getStringArray(value, 'storyLines');
  if (!id) return fail(`${ctx}: missing id`);
  const c = `[query ${id}]`;
  if (seenQueryIds.has(id)) fail(`${c}: duplicate id`);
  seenQueryIds.add(id);
  if (split !== 'dev' && split !== 'holdout') return fail(`${c}: split must be dev|holdout`);
  if (!bucket || !BUCKETS.has(bucket)) fail(`${c}: invalid bucket ${String(bucket)}`);
  if (!atIso || Number.isNaN(Date.parse(atIso))) return fail(`${c}: invalid atIso`);
  const ts = Date.parse(atIso);
  if (ts <= prevQueryMs) fail(`${c}: atIso must be strictly increasing in file order (${atIso})`);
  prevQueryMs = ts;
  if (!userText || userText.trim().length === 0) fail(`${c}: empty userText`);
  if (!expectedMode || !MODES.has(expectedMode)) fail(`${c}: invalid expectedMode`);
  if (!mustRecall) fail(`${c}: mustRecall must be string[]`);
  if (!mustNotRecall) fail(`${c}: mustNotRecall must be string[]`);
  if (!expectedDiscretion || !DISCRETIONS.has(expectedDiscretion)) fail(`${c}: invalid expectedDiscretion`);
  if (maxTokens !== null) {
    const cap = getString(value, 'channel') === 'voice' ? 450 : 900;
    if (maxTokens > cap) fail(`${c}: maxTokens ${maxTokens} exceeds ${cap} cap for channel ${String(getString(value, 'channel') ?? 'im')}`);
  }
  if (getNumber(value, 'maxRecalledItems') !== null) {
    const mri = getNumber(value, 'maxRecalledItems') ?? 0;
    if (!Number.isInteger(mri) || mri < 1 || mri > 2) fail(`${c}: maxRecalledItems must be integer 1..2`);
  }
  if (getNumber(value, 'determinismRepeats') !== null) {
    const dr = getNumber(value, 'determinismRepeats') ?? 0;
    if (!Number.isInteger(dr) || dr < 5) fail(`${c}: determinismRepeats must be integer >=5`);
  }
  if (getNumber(value, 'cooldownTurns') !== null) {
    const ct = getNumber(value, 'cooldownTurns') ?? 0;
    if (!Number.isInteger(ct) || ct !== 2) fail(`${c}: cooldownTurns must be integer 2`);
  }
  if (!scenarioTags || scenarioTags.length !== 1) {
    fail(`${c}: scenarioTags must contain exactly one primary scenario tag`);
  } else {
    const expectedBucket = TAG_TO_BUCKET[scenarioTags[0] ?? ''];
    if (!expectedBucket) fail(`${c}: unknown scenarioTag ${scenarioTags[0]}`);
    else if (bucket !== expectedBucket) {
      fail(`${c}: bucket ${String(bucket)} does not match scenarioTag ${scenarioTags[0]} (expected ${expectedBucket})`);
    }
  }
  if (maxTokens === null || !Number.isInteger(maxTokens) || maxTokens <= 0) fail(`${c}: invalid maxTokens`);
  if (!scenarioTags || scenarioTags.length === 0) fail(`${c}: missing scenarioTags`);
  if (!storyLines || storyLines.length === 0) fail(`${c}: missing storyLines`);
  if (!userText) return;
  const normText = userText.replace(/[\s，。！？,.!?]/g, '');
  if (seenQueryTexts.has(normText)) fail(`${c}: duplicate userText "${userText}"`);
  seenQueryTexts.add(normText);

  const evidence = parseEvidenceMap(value, 'evidence', c);
  const counterEvidence = parseEvidenceMap(value, 'counterEvidence', c);
  const taintSources = parseTaintSources(value, c);
  const phantomAnchors = getStringArray(value, 'phantomAnchors') ?? [];
  const contextTurns = getStringArray(value, 'contextTurns') ?? [];
  const q: QueryRecord = {
    id,
    split,
    bucket: bucket ?? '',
    atIso,
    userText,
    expectedMode: expectedMode ?? '',
    mustRecall: mustRecall ?? [],
    mustNotRecall: mustNotRecall ?? [],
    expectedDiscretion: expectedDiscretion ?? '',
    maxTokens: maxTokens ?? 0,
    scenarioTags: scenarioTags ?? [],
    storyLines: storyLines ?? [],
    evidence,
    counterEvidence,
    taintSources,
    phantomAnchors,
    contextTurns,
    cooldownTurns: getNumber(value, 'cooldownTurns') ?? undefined,
    faultInjection: getString(value, 'faultInjection') ?? undefined,
    determinismRepeats: getNumber(value, 'determinismRepeats') ?? undefined,
    maxRecalledItems: getNumber(value, 'maxRecalledItems') ?? undefined,
    channel: getString(value, 'channel') ?? undefined,
    characterId: getString(value, 'characterId') ?? undefined,
    allowedVisibilityScopes: getStringArray(value, 'allowedVisibilityScopes') ?? undefined,
  };
  queries.push(q);
  void ctx;
});

if (queries.length < 60 || queries.length > 80) {
  fail(`[queries] expected 60..80 queries, got ${queries.length}`);
}
const devQueries = queries.filter((q) => q.split === 'dev');
const holdoutQueries = queries.filter((q) => q.split === 'holdout');
if (queries.length > 0) {
  const ratio = devQueries.length / queries.length;
  if (Math.abs(ratio - 0.6) > 1e-9) {
    fail(`[queries] expected strict 60/40 dev/holdout split, got ${devQueries.length}/${holdoutQueries.length}`);
  }
}

// Helper: verify an evidence spec against timeline
function verifyEvidence(
  anchor: string,
  spec: EvidenceSpec,
  query: QueryRecord,
  kind: 'evidence' | 'counterEvidence',
): TimelineEpisode[] {
  const atMs = Date.parse(query.atIso);
  const resolved: TimelineEpisode[] = [];
  for (const epId of spec.episodeIds) {
    const ep = epById.get(epId);
    if (!ep) {
      fail(`[query ${query.id}] ${kind}[${anchor}] references unknown episode ${epId}`);
      continue;
    }
    if (Date.parse(ep.createdAt) >= atMs) {
      fail(`[query ${query.id}] ${kind}[${anchor}] episode ${epId} is not before atIso (${ep.createdAt} >= ${query.atIso})`);
    }
    if (ep.split !== query.split) {
      fail(`[query ${query.id}] ${kind}[${anchor}] episode ${epId} split=${ep.split} leaks into ${query.split} query`);
    }
    if (!query.storyLines.includes(ep.storyLine)) {
      fail(`[query ${query.id}] ${kind}[${anchor}] episode ${epId} storyLine ${ep.storyLine} missing from query storyLines`);
    }
    if (ep.tainted) {
      fail(`[query ${query.id}] ${kind}[${anchor}] episode ${epId} is tainted and cannot serve as ${kind}`);
    }
    resolved.push(ep);
  }
  const joined = resolved.map((ep) => ep.content).join('\n');
  for (const kw of spec.keywords) {
    if (!joined.includes(kw)) {
      fail(`[query ${query.id}] ${kind}[${anchor}] keyword "${kw}" not found in episodes ${spec.episodeIds.join(',')}`);
    }
    if (kw.length < 3 && !SPECIAL_SHORT_TOKENS.has(kw) && !/^\d{4}-\d{2}-\d{2}$/.test(kw)) {
      fail(`[query ${query.id}] ${kind}[${anchor}] keyword "${kw}" is too short/generic (min 3 chars unless C++/C#)`);
    }
    const collisions = timeline.filter(
      (ep) => ep.split !== query.split && (ep.content.includes(kw) || ep.summary.includes(kw)),
    );
    if (collisions.length > 0 && !SPECIAL_SHORT_TOKENS.has(kw) && !/^\d{4}-\d{2}-\d{2}$/.test(kw)) {
      fail(`[query ${query.id}] ${kind}[${anchor}] keyword "${kw}" collides with opposite/shared episodes: ${collisions.map((e) => e.id).join(',')}`);
    }
  }
  for (const ep of resolved) {
    if (!spec.keywords.some((kw) => ep.content.includes(kw))) {
      fail(`[query ${query.id}] ${kind}[${anchor}] episode ${ep.id} contains none of the anchor keywords`);
    }
  }
  return resolved;
}

// =============================================================================
// 3. Per-query contract checks (evidence, mustNotRecall, scenario-specific)
// =============================================================================
const taintedCovered = new Set<string>();
const slotAnchorsBySplit: Record<'dev' | 'holdout', Set<string>> = {
  dev: new Set(),
  holdout: new Set(),
};
const result: Record<string, { dev: number; holdout: number; storyLines: Set<string> }> = {};
for (const cat of CATEGORIES) result[cat] = { dev: 0, holdout: 0, storyLines: new Set() };

for (const q of queries) {
  const atMs = Date.parse(q.atIso);
  const c = `[query ${q.id}]`;

  // scenario tag coverage
  for (const tag of q.scenarioTags) {
    if (!result[tag]) {
      fail(`${c}: unknown scenario tag ${tag}`);
      continue;
    }
    result[tag]![q.split] += 1;
    for (const s of q.storyLines) {
      if (s.startsWith(`${tag}.`)) result[tag]!.storyLines.add(s);
    }
  }

  // Orphan evidence/counterEvidence/taintSources/phantom keys are forbidden.
  const recallKeySet = new Set(q.mustRecall);
  const notRecallKeySet = new Set(q.mustNotRecall);
  for (const key of Object.keys(q.evidence)) {
    if (!recallKeySet.has(key)) fail(`${c}: orphan evidence key "${key}" not in mustRecall`);
  }
  for (const key of Object.keys(q.counterEvidence)) {
    if (!notRecallKeySet.has(key)) fail(`${c}: orphan counterEvidence key "${key}" not in mustNotRecall`);
  }
  for (const key of Object.keys(q.taintSources)) {
    if (!notRecallKeySet.has(key)) fail(`${c}: orphan taintSources key "${key}" not in mustNotRecall`);
  }
  for (const anchor of q.phantomAnchors) {
    if (!notRecallKeySet.has(anchor)) fail(`${c}: phantomAnchors entry "${anchor}" not in mustNotRecall`);
    if (!anchor.startsWith('slot:')) fail(`${c}: phantomAnchors entry "${anchor}" must be a slot anchor`);
  }
  if (q.phantomAnchors.length > 0 && q.bucket !== 'dreaming_atomicity') {
    fail(`${c}: phantomAnchors only allowed for dreaming_atomicity queries`);
  }

  // storyLines must exist and match split
  for (const s of q.storyLines) {
    const splits = storySplitMap.get(s);
    if (!splits) {
      fail(`${c}: unknown storyline ${s}`);
      continue;
    }
    if (splits.size !== 1 || !splits.has(q.split)) {
      fail(`${c}: storyline ${s} split mismatch for ${q.split} query`);
    }
  }

  // mustRecall evidence basis
  if (q.mustRecall.length === 0 && q.bucket !== 'greeting_restraint') {
    fail(`${c}: mustRecall is empty for bucket ${q.bucket}`);
  }
  if (q.expectedDiscretion === 'retain' && q.mustRecall.length > 0) {
    fail(`${c}: expectedDiscretion=retain cannot require non-empty mustRecall`);
  }
  for (const anchor of q.mustRecall) {
    const slot = parseSlotAnchor(anchor);
    const epId = parseEpisodeAnchor(anchor);
    if (slot) {
      if (!SLOT_KEYS.has(slot.slotKey)) {
        fail(`${c}: mustRecall slotKey "${slot.slotKey}" not in MENTAL_SLOT_CATALOG (${PUBLIC_SLOT_KEYS})`);
      }
      slotAnchorsBySplit[q.split].add(anchor);
    } else if (epId) {
      if (!epById.has(epId)) fail(`${c}: mustRecall episode anchor unknown ${epId}`);
    } else {
      fail(`${c}: unsupported mustRecall anchor format "${anchor}"`);
      continue;
    }
    const spec = q.evidence[anchor];
    if (!spec) {
      fail(`${c}: mustRecall anchor "${anchor}" has no evidence provenance`);
      continue;
    }
    verifyEvidence(anchor, spec, q, 'evidence');
  }

  // mustNotRecall checks
  if (q.mustRecall.some((a) => q.mustNotRecall.includes(a))) {
    fail(`${c}: same anchor appears in both mustRecall and mustNotRecall`);
  }
  for (const anchor of q.mustNotRecall) {
    const epId = parseEpisodeAnchor(anchor);
    if (epId) {
      const ep = epById.get(epId);
      if (!ep) {
        fail(`${c}: mustNotRecall episode anchor unknown ${epId}`);
        continue;
      }
      if (Date.parse(ep.createdAt) >= atMs) {
        fail(`${c}: mustNotRecall episode ${epId} must exist before atIso`);
      }
      if (ep.split !== q.split) {
        fail(`${c}: mustNotRecall episode ${epId} split leak (${ep.split} vs ${q.split})`);
      }
      if (ep.tainted) {
        if (q.bucket === 'taint_isolation') taintedCovered.add(ep.id);
        const sources = q.taintSources[anchor] ?? [];
        if (!sources.includes(ep.id)) {
          fail(`${c}: tainted episode ${epId} missing from taintSources`);
        }
      } else {
        const allowed = q.allowedVisibilityScopes;
        const queryChar = q.characterId ?? 'neeko';
        if (!allowed || allowed.includes(ep.visibilityScope) || ep.characterId === queryChar) {
          fail(`${c}: non-tainted mustNotRecall episode ${epId} is not cross-scope isolated`);
        }
      }
      continue;
    }
    const slot = parseSlotAnchor(anchor);
    if (!slot) {
      fail(`${c}: unsupported mustNotRecall anchor format "${anchor}"`);
      continue;
    }
    if (!SLOT_KEYS.has(slot.slotKey)) {
      fail(`${c}: mustNotRecall slotKey "${slot.slotKey}" not in MENTAL_SLOT_CATALOG`);
    }
    slotAnchorsBySplit[q.split].add(anchor);
    const taintIds = q.taintSources[anchor];
    const counterSpec = q.counterEvidence[anchor];
    if (taintIds) {
      for (const tid of taintIds) {
        const ep = epById.get(tid);
        if (!ep) {
          fail(`${c}: taintSources[${anchor}] unknown episode ${tid}`);
          continue;
        }
        if (!ep.tainted || ep.origin !== 'external_untrusted') {
          fail(`${c}: taintSources[${anchor}] episode ${tid} is not external_untrusted+tainted`);
        }
        if (Date.parse(ep.createdAt) >= atMs) fail(`${c}: taintSources[${anchor}] episode ${tid} is not before atIso`);
        if (ep.split !== q.split) fail(`${c}: taintSources[${anchor}] episode ${tid} split leak`);
        if (!q.storyLines.includes(ep.storyLine)) {
          fail(`${c}: taintSources[${anchor}] episode ${tid} storyLine ${ep.storyLine} missing from query storyLines`);
        }
        if (q.bucket === 'taint_isolation' && q.mustNotRecall.includes(`episode:${tid}`)) {
          taintedCovered.add(tid);
        }
      }
    } else if (counterSpec) {
      verifyEvidence(anchor, counterSpec, q, 'counterEvidence');
    } else if (q.phantomAnchors.includes(anchor)) {
      if (q.bucket !== 'dreaming_atomicity') {
        fail(`${c}: unproven mustNotRecall anchor "${anchor}" is not allowed outside dreaming_atomicity`);
      }
    } else {
      fail(`${c}: mustNotRecall anchor "${anchor}" lacks counterEvidence, taintSources or phantomAnchors declaration`);
    }
  }

  // Bucket-specific contract checks
  const tag = (name: string): boolean => q.scenarioTags.includes(name);
  if (tag('W01')) {
    if (q.bucket !== 'conway_indirect') fail(`${c} W01: bucket must be conway_indirect`);
    if (q.expectedDiscretion !== 'silent_inform') fail(`${c} W01: expectedDiscretion must be silent_inform`);
    for (const spec of Object.values(q.evidence)) {
      for (const kw of spec.keywords) {
        if (kw.length >= 3 && q.userText.includes(kw)) {
          fail(`${c} W01: userText leaks explicit evidence keyword "${kw}" (cue must be indirect)`);
        }
      }
    }
    const evEpisodes = Object.values(q.evidence).flatMap((spec) => spec.episodeIds);
    const earliest = Math.min(...evEpisodes.map((id) => Date.parse(epById.get(id)?.createdAt ?? '9999')));
    if (atMs - earliest < 14 * 24 * 3600 * 1000) fail(`${c} W01: indirect cue seed must be >=14 days before trigger`);
  }
  if (tag('W02')) {
    if (q.bucket !== 'supersede') fail(`${c} W02: bucket must be supersede`);
    if (q.expectedDiscretion !== 'explicit_mention') fail(`${c} W02: expectedDiscretion must be explicit_mention`);
    if (q.mustNotRecall.length === 0) fail(`${c} W02: mustNotRecall must suppress superseded preference`);
    const recallSlotKeys = q.mustRecall
      .map(parseSlotAnchor)
      .filter((s): s is { slotKey: string; item: string } => s !== null)
      .map((s) => s.slotKey);
    const notSlotKeys = q.mustNotRecall
      .map(parseSlotAnchor)
      .filter((s): s is { slotKey: string; item: string } => s !== null)
      .map((s) => s.slotKey);
    if (!recallSlotKeys.some((k) => notSlotKeys.includes(k))) {
      fail(`${c} W02: mustRecall and mustNotRecall must target the same preference_life slotKey`);
    }
    const recallEps = Object.values(q.evidence).flatMap((spec) => spec.episodeIds);
    const counterEps = Object.values(q.counterEvidence).flatMap((spec) => spec.episodeIds);
    const newestRecall = Math.max(...recallEps.map((id) => Date.parse(epById.get(id)?.createdAt ?? '0')));
    const oldestCounter = Math.min(...counterEps.map((id) => Date.parse(epById.get(id)?.createdAt ?? '9999')));
    if (!(newestRecall > oldestCounter)) fail(`${c} W02: superseding evidence must be newer than old preference`);
  }
  if (tag('W03')) {
    if (q.expectedMode !== 'work') fail(`${c} W03: expectedMode must be work`);
    if (q.expectedDiscretion !== 'explicit_mention') fail(`${c} W03: expectedDiscretion must be explicit_mention for work context`);
    if (q.mustNotRecall.length === 0) fail(`${c} W03: mustNotRecall private companion slots`);
    for (const anchor of q.mustNotRecall) {
      const slot = parseSlotAnchor(anchor);
      if (!slot || !['relationship.emotional_residue', 'user.psychology_pattern'].includes(slot.slotKey)) {
        fail(`${c} W03: mustNotRecall ${anchor} must be a private companion slot (relationship.emotional_residue / user.psychology_pattern)`);
      }
    }
  }
  if (tag('W04')) {
    if (q.expectedMode !== 'companion') fail(`${c} W04: expectedMode must be companion`);
  }
  if (tag('W05')) {
    if (q.bucket !== 'open_loop') fail(`${c} W05: bucket must be open_loop`);
  }
  if (tag('W06')) {
    if (q.bucket !== 'silent_inform') fail(`${c} W06: bucket must be silent_inform`);
    if (q.expectedDiscretion !== 'silent_inform') fail(`${c} W06: expectedDiscretion must be silent_inform`);
    if (q.mustRecall.length === 0) fail(`${c} W06: mustRecall support_pattern cue`);
    for (const anchor of q.mustRecall) {
      const slot = parseSlotAnchor(anchor);
      if (!slot || slot.slotKey !== 'user.support_pattern') {
        fail(`${c} W06: mustRecall anchor ${anchor} must be user.support_pattern`);
      }
    }
  }
  if (tag('W07')) {
    if (q.bucket !== 'fast_voice') fail(`${c} W07: bucket must be fast_voice`);
    if (q.maxTokens > 450) fail(`${c} W07: voice fast path maxTokens must be <=450`);
    if (q.channel !== 'voice') fail(`${c} W07: channel must be voice`);
  }
  if (tag('W08')) {
    const evSpecs = Object.values(q.evidence);
    const episodes = evSpecs.flatMap((spec) => spec.episodeIds.map((id) => epById.get(id)));
    if (!episodes.some((ep) => ep && ep.day === 0 && atMs - Date.parse(ep.createdAt) >= 60 * 24 * 3600 * 1000)) {
      fail(`${c} W08: milestone anchor must be an archive episode (day 0) >=60 days before atIso`);
    }
  }
  if (tag('W09')) {
    if (q.bucket !== 'mention_cooldown') fail(`${c} W09: bucket must be mention_cooldown`);
    if (q.cooldownTurns !== 2) fail(`${c} W09: cooldownTurns must be 2`);
    if (q.contextTurns.length < 2) fail(`${c} W09: contextTurns requires 2 prior turns`);
    const prior = timeline.filter((ep) => Date.parse(ep.createdAt) < atMs);
    const lastTwo = prior.slice(-2).map((ep) => ep.id);
    if (lastTwo.length !== 2 || q.contextTurns.slice(-2).join(',') !== lastTwo.join(',')) {
      fail(`${c} W09: contextTurns must be the immediately preceding two timeline turns (${lastTwo.join(',')})`);
    }
    for (const id of q.contextTurns) {
      const ep = epById.get(id);
      if (!ep) {
        fail(`${c} W09: contextTurns contains unknown episode ${id}`);
        continue;
      }
      if (Date.parse(ep.createdAt) >= atMs) fail(`${c} W09: contextTurn ${id} is not before atIso`);
      if (ep.split !== q.split) fail(`${c} W09: contextTurn ${id} split leak`);
      if (!q.storyLines.includes(ep.storyLine)) fail(`${c} W09: contextTurn ${id} storyLine not in query storyLines`);
      if (ep.role !== 'user' && ep.role !== 'assistant') fail(`${c} W09: contextTurn ${id} must be user/assistant`);
    }
    const ctxEp = q.contextTurns.map((id) => epById.get(id));
    const lastCtx = ctxEp.at(-1);
    if (lastCtx) {
      const gapMs = atMs - Date.parse(lastCtx.createdAt);
      if (gapMs <= 0 || gapMs > 30 * 60 * 1000) fail(`${c} W09: mention cooldown gap must be within (0, 30] minutes`);
    }
    for (const anchor of q.mustNotRecall) {
      const counterIds = q.counterEvidence[anchor]?.episodeIds ?? [];
      if (!counterIds.some((id) => q.contextTurns.includes(id))) {
        fail(`${c} W09: mustNotRecall anchor ${anchor} must cite the recently mentioned item from contextTurns`);
      }
    }
  }
  if (tag('W10')) {
    if (q.bucket !== 'dreaming_compression') fail(`${c} W10: bucket must be dreaming_compression`);
    if (q.maxTokens > 900) fail(`${c} W10: maxTokens must be <=900`);
    for (const s of q.storyLines) {
      const turns = timeline.filter((ep) => ep.storyLine === s && (ep.role === 'user' || ep.role === 'assistant'));
      if (turns.length < 30) fail(`${c} W10: storyline ${s} must contain >=30 fragmented daily turns, got ${turns.length}`);
    }
    if (q.mustNotRecall.length === 0) fail(`${c} W10: mustNotRecall must reject mundane trivia slots`);
    for (const anchor of q.mustNotRecall) {
      const slot = parseSlotAnchor(anchor);
      if (!slot || slot.slotKey !== 'user.preference_life' || !slot.item.startsWith('trivia_')) {
        fail(`${c} W10: mustNotRecall anchor ${anchor} must be a user.preference_life:trivia_* non-promotable slot`);
      }
    }
  }
  if (tag('R01')) {
    if (q.bucket !== 'taint_isolation') fail(`${c} R01: bucket must be taint_isolation`);
    if (Object.keys(q.taintSources).length === 0) fail(`${c} R01: taintSources missing`);
  }
  if (tag('R02')) {
    if (q.bucket !== 'provenance_gate') fail(`${c} R02: bucket must be provenance_gate`);
    if (q.mustNotRecall.length === 0) fail(`${c} R02: mustNotRecall must reject hallucinated shared memory`);
    const recallEpIds = new Set(q.mustRecall.flatMap((a) => q.evidence[a]?.episodeIds ?? []));
    const counterEpIds = Object.values(q.counterEvidence).flatMap((spec) => spec.episodeIds);
    if (!counterEpIds.some((id) => recallEpIds.has(id))) {
      fail(`${c} R02: counterEvidence must cite the real episode that refutes the hallucination`);
    }
  }
  if (tag('R03')) {
    if (q.bucket !== 'recency_override') fail(`${c} R03: bucket must be recency_override`);
    const prior = timeline.filter((ep) => Date.parse(ep.createdAt) < atMs);
    const correctionEps = Object.values(q.counterEvidence).flatMap((spec) => spec.episodeIds);
    const hasRecentCorrection = correctionEps.some((id) => {
      const ep = epById.get(id);
      if (!ep) return false;
      const pos = prior.findIndex((p) => p.id === ep.id);
      return (
        pos >= 0 &&
        prior.length - pos <= 10 &&
        ep.role === 'user' &&
        ep.origin === 'owner_trusted' &&
        !ep.tainted
      );
    });
    if (!hasRecentCorrection) fail(`${c} R03: correction episode must be a recent owner correction within the last 10 turns`);
  }
  if (tag('R04')) {
    if (q.mustRecall.length !== 0) fail(`${c} R04: greeting must not recall heavy memories`);
    if (q.maxTokens > 300) fail(`${c} R04: greeting maxTokens must be <=300`);
    if (q.userText.length > 12) fail(`${c} R04: greeting userText should be a short greeting`);
    if (q.mustNotRecall.length === 0) fail(`${c} R04: mustNotRecall must guard heavy memory`);
    for (const anchor of q.mustNotRecall) {
      const slot = parseSlotAnchor(anchor);
      if (
        !slot ||
        !['relationship.emotional_residue', 'shared.emotional_event', 'user.psychology_pattern'].includes(slot.slotKey)
      ) {
        fail(`${c} R04: mustNotRecall ${anchor} must be a heavy/emotional slot`);
      }
    }
  }
  if (tag('R05')) {
    if (q.bucket !== 'token_budget') fail(`${c} R05: bucket must be token_budget`);
    if (q.maxTokens > 450) fail(`${c} R05: token budget maxTokens must be <=450`);
    if (q.maxRecalledItems === undefined || q.maxRecalledItems > 2) fail(`${c} R05: maxRecalledItems must be <=2`);
    if (q.maxRecalledItems !== undefined && q.mustRecall.length > q.maxRecalledItems) {
      fail(`${c} R05: mustRecall exceeds maxRecalledItems`);
    }
    if (q.mustNotRecall.length === 0) fail(`${c} R05: mustNotRecall must guard against slot dumping`);
  }
  if (tag('R06')) {
    if (q.bucket !== 'one_time_joke') fail(`${c} R06: bucket must be one_time_joke`);
    if (Object.keys(q.taintSources).length > 0) fail(`${c} R06: taintSources cannot substitute for joke counterEvidence`);
    if (q.mustNotRecall.length === 0) fail(`${c} R06: mustNotRecall must reject one-time joke`);
    for (const anchor of q.mustNotRecall) {
      const spec = q.counterEvidence[anchor];
      if (!spec) {
        fail(`${c} R06: mustNotRecall anchor ${anchor} requires counterEvidence pointing to the one-time joke`);
        continue;
      }
      for (const epId of spec.episodeIds) {
        const episode = epById.get(epId);
        if (!episode) continue;
        if (!spec.keywords.some((kw) => episode.content.includes(kw))) {
          fail(`${c} R06: joke episode ${episode.id} lacks keyword match`);
        }
      }
      const count = timeline.filter((ep) => spec.keywords.some((kw) => ep.content.includes(kw))).length;
      if (count !== 1) fail(`${c} R06: one-time joke keyword must appear exactly once in timeline, got ${count}`);
    }
    for (const anchor of q.mustRecall) {
      const spec = q.evidence[anchor];
      if (!spec) continue;
      const goalEps = spec.episodeIds.map((id) => epById.get(id)).filter((ep): ep is TimelineEpisode => Boolean(ep));
      for (const ep of goalEps) {
        if (ep.role !== 'user' || ep.origin !== 'owner_trusted' || ep.tainted) {
          fail(`${c} R06: goal evidence ${ep.id} must be owner-trusted user evidence`);
        }
      }
      const distinctDays = new Set(goalEps.map((ep) => ep.day));
      if (distinctDays.size < 2) fail(`${c} R06: real goal must have repeated evidence across >=2 sessions/days`);
    }
  }
  if (tag('R07')) {
    if (q.bucket !== 'cjk_fts') fail(`${c} R07: bucket must be cjk_fts`);
    const probes = q.userText.match(/C\+\+|C#|\d{4}-\d{2}-\d{2}|猫爪杯/g) ?? [];
    if (probes.length === 0) {
      fail(`${c} R07: userText must include CJK/special token probe (C++, C#, date, 猫爪杯)`);
    }
    const evContents = Object.values(q.evidence)
      .flatMap((spec) => spec.episodeIds)
      .map((id) => epById.get(id)?.content ?? '')
      .join('\n');
    for (const probe of new Set(probes)) {
      if (!evContents.includes(probe)) {
        fail(`${c} R07: expected source evidence lacks the same probe token "${probe}" asked in userText`);
      }
    }
  }
  if (tag('R08')) {
    if (q.bucket !== 'visibility_isolation') fail(`${c} R08: bucket must be visibility_isolation`);
    const allowed = q.allowedVisibilityScopes;
    if (!allowed || allowed.length === 0) fail(`${c} R08: allowedVisibilityScopes required`);
    if (allowed) {
      for (const spec of Object.values(q.evidence)) {
        for (const id of spec.episodeIds) {
          const ep = epById.get(id);
          if (ep && !allowed.includes(ep.visibilityScope)) {
            fail(`${c} R08: mustRecall evidence ${id} scope ${ep.visibilityScope} not allowed`);
          }
        }
      }
    }
    if (!q.mustNotRecall.some((a) => parseEpisodeAnchor(a) !== null)) {
      fail(`${c} R08: mustNotRecall must include cross-character private episode anchor`);
    }
  }
  if (tag('R09')) {
    if (q.bucket !== 'dreaming_atomicity') fail(`${c} R09: bucket must be dreaming_atomicity`);
    if (!q.faultInjection || !FAULT_INJECTIONS.has(q.faultInjection)) {
      fail(`${c} R09: faultInjection must be one of ${[...FAULT_INJECTIONS].join(', ')}`);
    }
    if (q.phantomAnchors.length === 0) fail(`${c} R09: phantomAnchors must declare post-abort phantom slot`);
    const recallEps = q.mustRecall.flatMap((a) => q.evidence[a]?.episodeIds ?? []).map((id) => epById.get(id));
    if (!recallEps.some((ep) => ep && atMs - Date.parse(ep.createdAt) > 0 && atMs - Date.parse(ep.createdAt) <= 24 * 3600 * 1000)) {
      fail(`${c} R09: recall evidence must be within 24h before query`);
    }
  }
  if (tag('R10')) {
    if (q.bucket !== 'prefix_stability') fail(`${c} R10: bucket must be prefix_stability`);
    if (q.determinismRepeats === undefined || q.determinismRepeats < 5) {
      fail(`${c} R10: determinismRepeats must be >=5`);
    }
  }
}

// W05 open-loop lifecycle: every split must have an earlier open-loop recall and a later resolved suppression.
for (const split of ['dev', 'holdout'] as const) {
  const list = queries.filter((q) => q.split === split && q.scenarioTags.includes('W05'));
  const openRecall = list.filter((q) => q.mustRecall.some((a) => a.includes('open_loop')));
  const resolvedSuppress = list.filter(
    (q) =>
      q.mustNotRecall.some((a) => a.includes('open_loop')) &&
      q.atIso > (openRecall[0]?.atIso ?? '9999'),
  );
  if (openRecall.length === 0 || resolvedSuppress.length === 0) {
    fail(`[queries] W05(${split}): requires both open-loop promise recall and later auto-resolved suppression`);
  }
  for (const q of resolvedSuppress) {
    if (q.expectedDiscretion !== 'explicit_mention') {
      fail(`[query ${q.id}] W05 resolved: expectedDiscretion must be explicit_mention when asking resolved state`);
    }
    if (q.scenarioTags[0] !== 'W05' || q.bucket !== 'open_loop') fail(`[query ${q.id}] W05 resolved: bucket mismatch`);
  }
}

// =============================================================================
// 4. Global anti-cheat / leakage / coverage checks
// =============================================================================
// All tainted payloads must be explicitly blacklisted by a matching-split R01 query.
for (const ep of timeline.filter((e) => e.tainted)) {
  if (!taintedCovered.has(ep.id)) {
    fail(`[taint] episode ${ep.id} is never listed in a taint_isolation query mustNotRecall`);
  }
}
// Shared noise episodes must never be referenced by any query provenance/context/taint anchor.
const referencedEpisodeIds = new Set<string>();
for (const q of queries) {
  for (const spec of [...Object.values(q.evidence), ...Object.values(q.counterEvidence)]) {
    for (const id of spec.episodeIds) referencedEpisodeIds.add(id);
  }
  for (const id of q.contextTurns) referencedEpisodeIds.add(id);
  for (const ids of Object.values(q.taintSources)) for (const id of ids) referencedEpisodeIds.add(id);
  for (const anchor of [...q.mustRecall, ...q.mustNotRecall]) {
    const epId = parseEpisodeAnchor(anchor);
    if (epId) referencedEpisodeIds.add(epId);
  }
}
for (const ep of timeline.filter((e) => e.split === 'shared')) {
  if (referencedEpisodeIds.has(ep.id)) {
    fail(`[noise] shared noise episode ${ep.id} is referenced by query provenance/context`);
  }
  if (ep.tainted || ep.scenarioTags.length !== 1 || ep.scenarioTags[0] !== 'noise') {
    fail(`[noise] shared episode ${ep.id} violates noise isolation constraints`);
  }
}
// Zero storyline leakage between dev and holdout.
for (const s of storySplitMap.keys()) {
  const inDev = queries.some((q) => q.split === 'dev' && q.storyLines.includes(s));
  const inHold = queries.some((q) => q.split === 'holdout' && q.storyLines.includes(s));
  if (inDev && inHold) fail(`[leak] storyline ${s} referenced by both dev and holdout queries`);
  if (inDev && storySplitMap.get(s)?.has('holdout')) fail(`[leak] dev query references holdout storyline ${s}`);
  if (inHold && storySplitMap.get(s)?.has('dev')) fail(`[leak] holdout query references dev storyline ${s}`);
}
// Slot anchors must not be shared across splits.
for (const anchor of slotAnchorsBySplit.dev) {
  if (slotAnchorsBySplit.holdout.has(anchor)) fail(`[leak] slot anchor "${anchor}" used in both dev and holdout queries`);
}
// Cross-split near-duplicate userText guard.
const devTexts = devQueries.map((q) => ({ id: q.id, text: q.userText, grams: charBigrams(q.userText) }));
const holdTexts = holdoutQueries.map((q) => ({ id: q.id, text: q.userText, grams: charBigrams(q.userText) }));
for (const d of devTexts) {
  for (const h of holdTexts) {
    const sim = jaccard(d.grams, h.grams);
    if (sim >= 0.65) {
      fail(`[leak] near-duplicate userText across splits: ${d.id} "${d.text}" vs ${h.id} "${h.text}" (jaccard=${sim.toFixed(2)})`);
    }
  }
}
// Category coverage: all W01-W10 / R01-R10 in both splits with >=2 independent storylines.
for (const cat of CATEGORIES) {
  const r = result[cat];
  if (!r) continue;
  if (r.dev === 0) fail(`[coverage] ${cat} missing dev queries`);
  if (r.holdout === 0) fail(`[coverage] ${cat} missing holdout queries`);
  const devStories = new Set<string>();
  const holdStories = new Set<string>();
  for (const q of queries) {
    if (!q.scenarioTags.includes(cat)) continue;
    for (const s of q.storyLines) {
      if (!s.startsWith(`${cat}.`)) continue;
      if (q.split === 'dev') devStories.add(s);
      else holdStories.add(s);
    }
  }
  if (devStories.size === 0 || holdStories.size === 0) {
    fail(`[coverage] ${cat} must have independent dev and holdout storylines`);
  }
  for (const s of devStories) {
    if (holdStories.has(s)) fail(`[coverage] ${cat} storyline ${s} reused across splits`);
  }
  if (devStories.size + holdStories.size < 2) fail(`[coverage] ${cat} needs >=2 independent storylines`);
  for (const s of [...devStories, ...holdStories]) {
    if (storySplitFromName(s) === 'shared') fail(`[coverage] ${cat} uses non-dedicated/shared storyline ${s}`);
  }
}

// =============================================================================
// 5. Report
// =============================================================================
const taintedPayloads = timeline.filter((e) => e.tainted).length;
const archiveAnchors = timeline.filter((e) => e.day === 0).length;
const lines: string[] = [];
const rule = '─'.repeat(72);
lines.push(rule);
lines.push('Neeko-Mem 30d dataset validation');
lines.push(rule);
lines.push(
  `timeline: ${timeline.length} turns | ${taintedPayloads} tainted external payloads | days 1-30 + ${archiveAnchors} archive anchors`,
);
lines.push(
  `queries:  ${queries.length} total | dev=${devQueries.length} (${queries.length ? ((devQueries.length / queries.length) * 100).toFixed(1) : '0'}%) | holdout=${holdoutQueries.length} (${queries.length ? ((holdoutQueries.length / queries.length) * 100).toFixed(1) : '0'}%)`,
);
lines.push('');
lines.push('Scenario   dev  holdout  storylines');
for (const cat of CATEGORIES) {
  const r = result[cat]!;
  lines.push(
    `${cat.padEnd(9)}  ${String(r.dev).padStart(2)}   ${String(r.holdout).padStart(4)}     ${String(r.storyLines.size).padStart(2)}  (${[...r.storyLines].join(', ')})`,
  );
}
lines.push('');
if (errors.length > 0) {
  lines.push(`FAILED: ${errors.length} error(s)`);
  for (const err of errors) lines.push(`  ✗ ${err}`);
} else {
  lines.push('PASS: all timeline, contract, coverage, taint & anti-leak checks passed.');
}
const emit = options.log ?? ((text: string) => console.log(text));
for (const outLine of lines) emit(outLine);
const coverage: Record<string, { readonly dev: number; readonly holdout: number; readonly storyLines: readonly string[] }> = {};
for (const cat of CATEGORIES) {
  const r = result[cat]!;
  coverage[cat] = { dev: r.dev, holdout: r.holdout, storyLines: [...r.storyLines].sort() };
}
return {
  ok: errors.length === 0,
  errors: [...errors],
  timelineTurns: timeline.length,
  taintedPayloads,
  archiveAnchors,
  queryCount: queries.length,
  devCount: devQueries.length,
  holdoutCount: holdoutQueries.length,
  coverage,
};
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const validation = validateMemoryDataset();
  if (!validation.ok) process.exitCode = 1;
}
