/**
 * Offline TelemetryDigestor + legal Self-Evo proposal bridge (M5.1 / M5.2).
 *
 * Security posture:
 * - Reads traces as streams (`data/traces/YYYY-MM-DD-*.jsonl`), never loads whole files.
 * - At parse entry, only explicitly allow-listed numeric attributes and controlled
 *   enum/allow-list tokens are extracted. `neeko.prompt.content`,
 *   `neeko.completion.content`, status/event text, and every unknown/free-text
 *   attribute are discarded before aggregation. Raw input strings are never copied
 *   into the digest.
 * - Output digest (`data/telemetry-digest/YYYY-MM-DD.json`) contains numeric
 *   aggregations + fixed controlled identifiers only (vendor/flag/schema keys).
 * - Sample-size gate N >= 30 and tolerance-band exceedance are required before a
 *   calibration suggestion is emitted.
 * - Self-Evo proposals are built ONLY from legal telemetry aggregate triggers and
 *   are submitted ONLY when the operator passes the explicit `--propose` flag.
 *   There is no online hot path, no auto git push, and no async completion listener.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SelfEvoTriggerInputSchema, type SelfEvoTriggerInput } from '../packages/protocol/src/self-evo.js';
import { ATTR } from '../packages/telemetry/src/constants.js';
import { classifySelfEvoTier } from '../apps/brain/src/self-evo-guard.js';

export const DIGEST_SCHEMA_VERSION = 1;
export const DEFAULT_WINDOW_DAYS = 7;
export const MIN_SAMPLE_SIZE = 30;
export const MAX_TOP_LIST_ITEMS = 10;

export const TRACKED_SPAN_NAMES = [
  'neeko.embodiment.act',
  'neeko.voice.turn',
  'neeko.memory.retrieve',
  'gen_ai.chat',
  'gen_ai.tool.call',
  'neeko.mcp.execute',
  'neeko.mcp.callback',
] as const;
export type TrackedSpanName = (typeof TRACKED_SPAN_NAMES)[number];
const TRACKED_SPAN_NAME_SET: ReadonlySet<string> = new Set(TRACKED_SPAN_NAMES);

export type TtsVendorBucket = 'minimax' | 'fish' | 'default';
export const TTS_VENDOR_BUCKETS: readonly TtsVendorBucket[] = ['minimax', 'fish', 'default'];

/** Mirrors gateway `VENDOR_SPEECH_RATES_CPS` (voice-coordinator.ts). */
export const VENDOR_SPEECH_RATES_CPS: Readonly<Record<TtsVendorBucket, number>> = {
  minimax: 4.6,
  fish: 5.1,
  default: 4.4,
};

/** Mirrors brain `DEFAULT_FAST_CONFIDENCE_THRESHOLD` (mind-reasoner.ts). */
export const DEFAULT_FAST_CONFIDENCE_THRESHOLD = 0.72;
export const CONFIDENCE_THRESHOLD_TOLERANCE = 0.05;

export const DRIFT_MEDIAN_TOLERANCE_MS = 100;
export const DRIFT_P90_TOLERANCE_MS = 250;
export const DRIFT_NOMINAL_SEGMENT_DURATION_MS = 2_000;

export const CONFIDENCE_BUCKET_EDGES = [0, 0.4, 0.5, 0.6, 0.7, 0.72, 0.8, 0.9, 1.0] as const;

export const KNOWN_GUARD_FLAGS = [
  'eye_vfx_mutex',
  'unknown_motion_dropped',
  'unknown_combo_dropped',
  'unknown_upper_dropped',
  'unknown_left_arm_dropped',
  'unknown_right_arm_dropped',
  'unknown_lower_dropped',
  'unknown_ear_dropped',
  'unknown_beat_dropped',
  'unknown_gaze_dropped',
  'unknown_foley_dropped',
  'sit_posture_mutex',
  'stand_posture_mutex',
  'off_duty_outfit_mutex',
  'combo_cooldown_degraded',
] as const;
export type KnownGuardFlag = (typeof KNOWN_GUARD_FLAGS)[number];
const KNOWN_GUARD_FLAG_SET: ReadonlySet<string> = new Set(KNOWN_GUARD_FLAGS);

export const KNOWN_ARBITER_FLAGS = [
  'arbiter_off_duty_mutex',
  'arbiter_sit_posture_mutex',
  'arbiter_stand_posture_mutex',
  'arbiter_sit_lower_protected',
  'arbiter_channel_busy',
] as const;
export type KnownArbiterFlag = (typeof KNOWN_ARBITER_FLAGS)[number];
const KNOWN_ARBITER_FLAG_SET: ReadonlySet<string> = new Set(KNOWN_ARBITER_FLAGS);

export const KNOWN_VOICE_END_REASONS = [
  'completed',
  'barge_in',
  'error',
  'session_closed',
  'client_close',
  'no_asr',
  'asr_failed',
  'empty_asr',
  'superseded',
  'backchannel_only',
  'ignore_noise',
  'yield_and_listen',
] as const;
export type KnownVoiceEndReason = (typeof KNOWN_VOICE_END_REASONS)[number];
export type VoiceEndReasonBucket = KnownVoiceEndReason | 'unknown';
const KNOWN_VOICE_END_REASON_SET: ReadonlySet<string> = new Set(KNOWN_VOICE_END_REASONS);

export type GenAiStage =
  | 'mind_reasoner'
  | 'dreaming'
  | 'persona'
  | 'fast_decision'
  | 'voice_turn'
  | 'voice_summary'
  | 'other';
export const GEN_AI_STAGES: readonly GenAiStage[] = [
  'mind_reasoner',
  'dreaming',
  'persona',
  'fast_decision',
  'voice_turn',
  'voice_summary',
  'other',
];

export type MemoryEngineKind = 'fast_clock' | 'llm_escalated' | 'unknown';

export const KNOWN_BOX_TYPES = [
  'instabox',
  'simular',
  'daytona',
  'local',
  'model_gateway',
  'unknown',
] as const;
export type KnownBoxType = (typeof KNOWN_BOX_TYPES)[number];
const KNOWN_BOX_TYPE_SET: ReadonlySet<string> = new Set(KNOWN_BOX_TYPES);

export const KNOWN_CODING_EXECUTORS = ['local', 'daytona', 'hybrid', 'unknown'] as const;
export type KnownCodingExecutor = (typeof KNOWN_CODING_EXECUTORS)[number];
const KNOWN_CODING_EXECUTOR_SET: ReadonlySet<string> = new Set(KNOWN_CODING_EXECUTORS);

export const KNOWN_QUOTA_STATES = [
  'ready',
  'cooldown',
  'exhausted',
  'half_open',
  'disabled',
  'unknown',
] as const;
export type KnownQuotaState = (typeof KNOWN_QUOTA_STATES)[number];
const KNOWN_QUOTA_STATE_SET: ReadonlySet<string> = new Set(KNOWN_QUOTA_STATES);

export const WAKE_LATENCY_BUCKET_EDGES_MS = [0, 100, 500, 1_500, 5_000, 15_000, 60_000] as const;

export type NumericDigestField =
  | 'segmentId'
  | 'segmentStartDriftMs'
  | 'segmentTextChars'
  | 'foleyPlayed'
  | 'firstResponseLatencyMs'
  | 'toolCallLatencyMs'
  | 'taskCompletionLatencyMs'
  | 'memoryConfidence'
  | 'memoryFastConfidence'
  | 'memoryLatencyMs'
  | 'memorySlotsSelected'
  | 'memoryEvidenceCount'
  | 'memoryEscalationBenefit'
  | 'inputTokens'
  | 'outputTokens'
  | 'cacheReadInputTokens'
  | 'hostWakeMs'
  | 'routeFallbackCount'
  | 'quotaAttempt'
  | 'quotaCooldownCount';

const NUMERIC_DIGEST_FIELDS: readonly NumericDigestField[] = [
  'segmentId',
  'segmentStartDriftMs',
  'segmentTextChars',
  'foleyPlayed',
  'firstResponseLatencyMs',
  'toolCallLatencyMs',
  'taskCompletionLatencyMs',
  'memoryConfidence',
  'memoryFastConfidence',
  'memoryLatencyMs',
  'memorySlotsSelected',
  'memoryEvidenceCount',
  'memoryEscalationBenefit',
  'inputTokens',
  'outputTokens',
  'cacheReadInputTokens',
  'hostWakeMs',
  'routeFallbackCount',
  'quotaAttempt',
  'quotaCooldownCount',
];

/**
 * Explicit numeric-attribute allow-list. Every other attribute key (including
 * `neeko.prompt.content`, `neeko.completion.content`, tool args/results, mood,
 * free-form summaries, etc.) is ignored at parse entry.
 */
const NUMERIC_ATTRIBUTE_FIELDS: Readonly<Record<string, NumericDigestField>> = {
  'neeko.embodiment.segment_id': 'segmentId',
  'neeko.embodiment.segment_start_drift_ms': 'segmentStartDriftMs',
  'neeko.embodiment.segment_text_chars': 'segmentTextChars',
  'neeko.voice.turn.first_response_latency_ms': 'firstResponseLatencyMs',
  'neeko.voice.turn.tool_call_latency_ms': 'toolCallLatencyMs',
  'neeko.voice.turn.task_completion_latency_ms': 'taskCompletionLatencyMs',
  'neeko.memory.confidence': 'memoryConfidence',
  'neeko.memory.fast_confidence': 'memoryFastConfidence',
  'neeko.memory.latency_ms': 'memoryLatencyMs',
  'neeko.memory.slots_selected': 'memorySlotsSelected',
  'neeko.memory.evidence_count': 'memoryEvidenceCount',
  'neeko.memory.escalation_benefit': 'memoryEscalationBenefit',
  'gen_ai.usage.input_tokens': 'inputTokens',
  'gen_ai.usage.output_tokens': 'outputTokens',
  'gen_ai.usage.cache_read_input_tokens': 'cacheReadInputTokens',
  [ATTR.NEEKO_WAKE_MS]: 'hostWakeMs',
  [ATTR.NEEKO_ROUTE_FALLBACK_COUNT]: 'routeFallbackCount',
  [ATTR.NEEKO_QUOTA_ATTEMPT]: 'quotaAttempt',
  [ATTR.NEEKO_QUOTA_COOLDOWN_COUNT]: 'quotaCooldownCount',
};

const VENDOR_ATTRIBUTE_KEYS = [
  'neeko.embodiment.tts_vendor',
  'neeko.voice.tts_vendor',
  'neeko.voice.turn.tts_vendor',
  'neeko.tts_vendor',
  'neeko.tts.vendor',
  'neeko.embodiment.vendor',
  'neeko.voice.vendor',
  'tts_vendor',
] as const;

export interface SanitizedDigestSpan {
  readonly name: TrackedSpanName;
  readonly durationMs: number;
  /** Internal-only hex trace key used for vendor correlation; never emitted. */
  readonly traceKey: string | null;
  readonly vendor: TtsVendorBucket | null;
  readonly eventKind: 'segment_drift' | 'other';
  readonly engine: MemoryEngineKind;
  readonly memoryEscalated: boolean | null;
  readonly endReason: VoiceEndReasonBucket;
  readonly genAiStage: GenAiStage;
  readonly guardFlags: readonly KnownGuardFlag[];
  readonly unknownGuardFlagCount: number;
  readonly arbiterFlags: readonly KnownArbiterFlag[];
  readonly unknownArbiterFlagCount: number;
  readonly narratedFalseDone: boolean;
  /** Boolean presence only; raw host_id strings are discarded at parse entry. */
  readonly hasHostId: boolean;
  readonly boxType: KnownBoxType | null;
  readonly codingExecutor: KnownCodingExecutor | null;
  /** Boolean presence only; raw quota.lane_id strings are discarded at parse entry. */
  readonly hasQuotaLaneId: boolean;
  readonly quotaState: KnownQuotaState | null;
  readonly quotaCooldownTriggered: boolean;
  readonly quotaExhausted: boolean;
  readonly numeric: Readonly<Partial<Record<NumericDigestField, number>>>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

function readBoolLike(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (typeof value === 'boolean') return value;
  if (value === 1) return true;
  if (value === 0) return false;
  // Controlled string booleans only; any other free text returns undefined and is dropped.
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function pickControlled<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string> | readonly T[],
  fallback: T,
): T {
  const value = record[key];
  if (typeof value !== 'string') return fallback;
  const isAllowed = Array.isArray(allowed)
    ? (allowed as readonly string[]).includes(value)
    : (allowed as ReadonlySet<string>).has(value);
  return isAllowed ? (value as T) : fallback;
}

function normalizeVendor(raw: string): TtsVendorBucket {
  const lower = raw.trim().toLowerCase();
  if (lower === 'minimax') return 'minimax';
  if (lower === 'fish') return 'fish';
  return 'default';
}

function normalizeBoxType(raw: unknown): KnownBoxType | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/-/g, '_');
  if (normalized.length === 0) return null;
  if (KNOWN_BOX_TYPE_SET.has(normalized)) return normalized as KnownBoxType;
  if (normalized === 'simular_box' || normalized === 'native_mcp_computer') return 'simular';
  if (normalized === 'instabox_worker' || normalized === 'instabox_main') return 'instabox';
  return 'unknown';
}

function normalizeCodingExecutor(raw: unknown): KnownCodingExecutor | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return null;
  return KNOWN_CODING_EXECUTOR_SET.has(normalized)
    ? (normalized as KnownCodingExecutor)
    : 'unknown';
}

function normalizeQuotaState(raw: unknown): KnownQuotaState | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/-/g, '_');
  if (normalized.length === 0) return null;
  return KNOWN_QUOTA_STATE_SET.has(normalized)
    ? (normalized as KnownQuotaState)
    : 'unknown';
}

function parseFlags<T extends string>(
  attrs: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string>,
): { readonly known: T[]; readonly unknownCount: number } {
  const raw = attrs[key];
  let tokens: string[] = [];
  if (typeof raw === 'string') {
    tokens = raw.split(',');
  } else if (Array.isArray(raw)) {
    tokens = raw.filter((item): item is string => typeof item === 'string');
  }
  const known: T[] = [];
  const seen = new Set<string>();
  let unknownCount = 0;
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (token.length === 0) continue;
    if (allowed.has(token)) {
      if (!seen.has(token)) {
        seen.add(token);
        known.push(token as T);
      }
    } else {
      unknownCount += 1;
    }
  }
  return { known, unknownCount };
}

function resolveDurationMs(record: Record<string, unknown>): number {
  const direct = readFiniteNumber(record, 'duration_ms');
  if (direct !== undefined && direct >= 0) {
    return direct;
  }
  const startRaw = record['start_ns'];
  const endRaw = record['end_ns'];
  try {
    const start = typeof startRaw === 'number' ? BigInt(Math.trunc(startRaw)) : typeof startRaw === 'string' && /^\d+$/.test(startRaw) ? BigInt(startRaw) : null;
    const end = typeof endRaw === 'number' ? BigInt(Math.trunc(endRaw)) : typeof endRaw === 'string' && /^\d+$/.test(endRaw) ? BigInt(endRaw) : null;
    if (start !== null && end !== null && end >= start) {
      const computed = Number(end - start) / 1_000_000;
      if (Number.isFinite(computed) && computed >= 0) return computed;
    }
  } catch {
    // ignore malformed timestamps
  }
  return 0;
}

/**
 * Parse-entry sanitizer. Only allow-listed numeric attributes and controlled
 * identifiers survive; prompt/completion content and all free text are dropped.
 */
export function sanitizeSpanForDigest(raw: unknown): SanitizedDigestSpan | null {
  const record = asRecord(raw);
  if (!record) return null;

  const nameRaw = record['name'];
  if (typeof nameRaw !== 'string' || !TRACKED_SPAN_NAME_SET.has(nameRaw)) {
    return null;
  }
  const name = nameRaw as TrackedSpanName;

  const attrsRaw = record['attributes'];
  const attrs = asRecord(attrsRaw) ?? {};

  const numeric: Partial<Record<NumericDigestField, number>> = {};
  for (const attrKey of Object.keys(NUMERIC_ATTRIBUTE_FIELDS)) {
    const field = NUMERIC_ATTRIBUTE_FIELDS[attrKey];
    if (!field) continue;
    const value = readFiniteNumber(attrs, attrKey);
    if (value !== undefined) {
      numeric[field] = value;
    }
  }

  const foleyPlayed = readBoolLike(attrs, 'neeko.embodiment.foley_played');
  if (foleyPlayed !== undefined) numeric.foleyPlayed = foleyPlayed ? 1 : 0;

  const narratedFalseDone = readBoolLike(attrs, 'neeko.voice.turn.narrated_false_done') === true;
  const memoryEscalatedFlag = readBoolLike(attrs, 'neeko.memory.escalated');

  let vendor: TtsVendorBucket | null = null;
  for (const key of VENDOR_ATTRIBUTE_KEYS) {
    const candidate = attrs[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      vendor = normalizeVendor(candidate);
      break;
    }
  }

  const eventKind =
    pickControlled(attrs, 'neeko.embodiment.event_kind', ['segment_drift'], 'other' as const);

  const engineRaw = attrs['neeko.memory.engine'];
  const engine: MemoryEngineKind =
    engineRaw === 'fast_clock' || engineRaw === 'llm_escalated' ? engineRaw : 'unknown';

  const endReason = pickControlled<VoiceEndReasonBucket>(
    attrs,
    'neeko.voice.turn.end_reason',
    KNOWN_VOICE_END_REASON_SET,
    'unknown',
  );

  let genAiStage: GenAiStage = 'other';
  const brainStage = attrs['neeko.brain.stage'];
  if (brainStage === 'mind_reasoner' || brainStage === 'dreaming' || brainStage === 'persona') {
    genAiStage = brainStage;
  } else if (typeof attrs['neeko.fast_decision.mode'] === 'string') {
    genAiStage = 'fast_decision';
  } else if (attrs['neeko.voice.llm.call'] === 'turn') {
    genAiStage = 'voice_turn';
  } else if (attrs['neeko.voice.llm.call'] === 'summary') {
    genAiStage = 'voice_summary';
  }

  const guard = parseFlags<KnownGuardFlag>(
    attrs,
    'neeko.embodiment.guard_flags',
    KNOWN_GUARD_FLAG_SET,
  );
  const arbiter = parseFlags<KnownArbiterFlag>(
    attrs,
    'neeko.embodiment.arbiter_flags',
    KNOWN_ARBITER_FLAG_SET,
  );

  const traceRaw = record['trace_id'];
  const traceKey = typeof traceRaw === 'string' && /^[0-9a-f]{16,64}$/i.test(traceRaw) ? traceRaw : null;

  const rawHostId = attrs[ATTR.NEEKO_HOST_ID];
  const hasHostId = typeof rawHostId === 'string' && rawHostId.trim().length > 0;
  const boxType = normalizeBoxType(attrs[ATTR.NEEKO_BOX_TYPE]);
  const codingExecutor = normalizeCodingExecutor(attrs[ATTR.NEEKO_CODING_EXECUTOR]);

  const rawQuotaLaneId = attrs[ATTR.NEEKO_QUOTA_LANE_ID];
  const hasQuotaLaneId = typeof rawQuotaLaneId === 'string' && rawQuotaLaneId.trim().length > 0;
  const rawErrorClass = attrs['neeko.quota.error_class'];
  let quotaState = normalizeQuotaState(attrs[ATTR.NEEKO_QUOTA_STATE]);
  const quotaExhaustedFlag = readBoolLike(attrs, ATTR.NEEKO_QUOTA_EXHAUSTED) === true;
  const errorClassRateLimited = rawErrorClass === 'rate_limited';
  const errorClassExhausted = rawErrorClass === 'daily_exhausted';
  if (quotaState === null) {
    if (quotaExhaustedFlag || errorClassExhausted) {
      quotaState = 'exhausted';
    } else if (errorClassRateLimited) {
      quotaState = 'cooldown';
    }
  }
  const quotaCooldownTriggered =
    quotaState === 'cooldown' ||
    errorClassRateLimited ||
    (numeric.quotaCooldownCount !== undefined && numeric.quotaCooldownCount > 0);
  const quotaExhausted =
    quotaExhaustedFlag || quotaState === 'exhausted' || errorClassExhausted;

  return {
    name,
    durationMs: Math.max(0, resolveDurationMs(record)),
    traceKey,
    vendor,
    eventKind,
    engine,
    memoryEscalated: memoryEscalatedFlag ?? null,
    endReason,
    genAiStage,
    guardFlags: guard.known,
    unknownGuardFlagCount: guard.unknownCount,
    arbiterFlags: arbiter.known,
    unknownArbiterFlagCount: arbiter.unknownCount,
    narratedFalseDone,
    hasHostId,
    boxType,
    codingExecutor,
    hasQuotaLaneId,
    quotaState,
    quotaCooldownTriggered,
    quotaExhausted,
    numeric,
  };
}

export function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const value of values) sum += value;
  return sum / values.length;
}

export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const a = sorted[mid - 1] ?? 0;
  const b = sorted[mid] ?? 0;
  return (a + b) / 2;
}

/** Nearest-rank percentile: index = ceil(q * n) - 1 (matches existing repo p95 logic). */
export function quantileOf(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (q <= 0) return sorted[0] ?? 0;
  if (q >= 1) return sorted[sorted.length - 1] ?? 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export interface NumericStats {
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly median: number;
  readonly p90: number;
  readonly p95: number;
}

export function computeNumericStats(values: readonly number[]): NumericStats {
  if (values.length === 0) {
    return { count: 0, sum: 0, min: 0, max: 0, mean: 0, median: 0, p90: 0, p95: 0 };
  }
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    sum += value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return {
    count: values.length,
    sum: roundTo(sum, 4),
    min: roundTo(min, 4),
    max: roundTo(max, 4),
    mean: roundTo(sum / values.length, 4),
    median: roundTo(medianOf(values), 4),
    p90: roundTo(quantileOf(values, 0.9), 4),
    p95: roundTo(quantileOf(values, 0.95), 4),
  };
}

export interface BaselineSnapshot {
  readonly [pillar: string]: Readonly<Record<string, number>>;
}

export function loadBaselineSnapshotSync(baselinePath: string): BaselineSnapshot | null {
  if (!fs.existsSync(baselinePath)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const root = asRecord(parsed);
    if (!root) return null;
    const snapshot: Record<string, Record<string, number>> = {};
    for (const pillar of ['chaos', 'agent', 'memory', 'sync', 'self_evo']) {
      const block = asRecord(root[pillar]);
      const numeric: Record<string, number> = {};
      if (block) {
        for (const [key, value] of Object.entries(block)) {
          if (typeof value === 'number' && Number.isFinite(value)) {
            numeric[key] = value;
          }
        }
      }
      snapshot[pillar] = numeric;
    }
    return snapshot;
  } catch {
    return null;
  }
}

export interface DigestWindowMeta {
  readonly days: number;
  readonly start_date: string;
  readonly end_date: string;
  readonly files_scanned: number;
  readonly lines_scanned: number;
  readonly parse_errors: number;
  readonly spans_ingested: number;
  readonly spans_ignored: number;
  readonly sample_size_gate: number;
}

export interface EmbodimentSpanDigest {
  readonly count: number;
  readonly duration_ms: NumericStats;
  readonly segment_drift_count: number;
  readonly foley_played_count: number;
}

export interface VoiceTurnSpanDigest {
  readonly count: number;
  readonly duration_ms: NumericStats;
  readonly first_response_latency_ms: NumericStats;
  readonly tool_call_latency_ms: NumericStats;
  readonly task_completion_latency_ms: NumericStats;
  readonly narrated_false_done_count: number;
  readonly narrated_false_done_rate: number;
  readonly end_reason_counts: Readonly<Record<string, number>>;
}

export interface MemoryRetrieveSpanDigest {
  readonly count: number;
  readonly duration_ms: NumericStats;
  readonly latency_ms: NumericStats;
  readonly confidence: NumericStats;
  readonly fast_confidence: NumericStats;
  readonly slots_selected: NumericStats;
  readonly evidence_count: NumericStats;
  readonly engine_counts: {
    readonly fast_clock: number;
    readonly llm_escalated: number;
    readonly unknown: number;
  };
  readonly fast_recall_p95_ms: number;
}

export interface GenAiChatSpanDigest {
  readonly count: number;
  readonly duration_ms: NumericStats;
  readonly input_tokens: NumericStats;
  readonly output_tokens: NumericStats;
  readonly cache_read_input_tokens: NumericStats;
  readonly stage_counts: Readonly<Record<GenAiStage, number>>;
  readonly fast_decision_count: number;
  readonly fast_decision_duration_ms: NumericStats;
  readonly avg_fast_decision_latency_ms: number;
}

export interface VendorDriftDigest {
  readonly sample_count: number;
  readonly median_ms: number;
  readonly p90_ms: number;
  readonly p90_abs_ms: number;
  readonly mean_ms: number;
  readonly current_cps: number;
  readonly suggested_cps: number | null;
  readonly delta_cps: number | null;
  readonly tolerance_median_ms: number;
  readonly tolerance_p90_ms: number;
  readonly sample_gate_passed: boolean;
  readonly tolerance_exceeded: boolean;
  readonly recommended: boolean;
}

export interface ConfidenceBucketDigest {
  readonly lower: number;
  readonly upper: number;
  readonly count: number;
  readonly fast_count: number;
  readonly escalated_count: number;
  readonly unknown_engine_count: number;
  readonly escalation_rate: number;
  readonly avg_confidence: number;
  readonly median_latency_ms: number;
  readonly p90_latency_ms: number;
  readonly avg_evidence_count: number;
  readonly avg_slots_selected: number;
  readonly evidence_sample_count: number;
  readonly escalation_benefit_sample_count: number;
  readonly avg_escalation_benefit: number;
  readonly evidence_gain_escalated_vs_fast: number;
  readonly latency_cost_escalated_vs_fast_ms: number;
  readonly escalation_benefit_score: number;
}

export interface MemoryConfidenceDigest {
  readonly sample_count: number;
  readonly fast_confidence_used_count: number;
  readonly current_threshold: number;
  readonly threshold_tolerance: number;
  readonly sample_gate_passed: boolean;
  readonly tolerance_exceeded: boolean;
  readonly recommended: boolean;
  readonly suggested_threshold: number | null;
  readonly fast_count: number;
  readonly escalated_count: number;
  readonly unknown_engine_count: number;
  readonly escalation_rate: number;
  readonly avg_fast_latency_ms: number;
  readonly avg_escalated_latency_ms: number;
  readonly evidence_gain_escalated_vs_fast: number;
  readonly buckets: readonly ConfidenceBucketDigest[];
}

export interface TopValueCount {
  readonly value: string;
  readonly count: number;
}

export interface FlagTopDigest {
  readonly total_occurrences: number;
  readonly unknown_occurrences: number;
  readonly top: readonly TopValueCount[];
}

export interface NarratedFalseDoneDigest {
  readonly total: number;
  readonly rate: number;
  readonly top: readonly TopValueCount[];
}

export interface BaselineRatchetDigestEntry {
  readonly sample_count: number;
  readonly sample_gate_passed: boolean;
  readonly actual: number;
  readonly baseline: number | null;
  readonly tolerance: number;
  readonly direction_code: number;
  readonly threshold: number | null;
  readonly exceeded: boolean;
  readonly eligible: boolean;
}

export interface BasicSpanDigest {
  readonly count: number;
  readonly duration_ms: NumericStats;
}

export interface WakeLatencyBucketDigest {
  readonly lower_ms: number;
  readonly upper_ms: number | null;
  readonly count: number;
}

export interface MultiBoxRoutingDigest {
  readonly routed_span_count: number;
  readonly host_attributed_span_count: number;
  readonly route_fallback_total: number;
  readonly route_fallback_span_count: number;
  readonly route_fallback_stats: NumericStats;
  readonly wake_latency_ms: NumericStats;
  readonly wake_latency_p95_ms: number;
  readonly wake_latency_buckets: readonly WakeLatencyBucketDigest[];
  readonly wake_latency_by_box_type: Readonly<Record<KnownBoxType, NumericStats>>;
  readonly box_type_counts: Readonly<Record<KnownBoxType, number>>;
  readonly coding_executor_counts: Readonly<Record<KnownCodingExecutor, number>>;
}

export interface QuotaPoolDigest {
  readonly span_count: number;
  readonly lane_attributed_span_count: number;
  readonly attempt: NumericStats;
  readonly failover_span_count: number;
  readonly cooldown_event_count: number;
  readonly cooldown_total: number;
  readonly exhaustion_event_count: number;
  readonly state_counts: Readonly<Record<KnownQuotaState, number>>;
}

export interface TelemetryDigest {
  readonly schema_version: number;
  readonly window: DigestWindowMeta;
  readonly spans: {
    readonly 'neeko.embodiment.act': EmbodimentSpanDigest;
    readonly 'neeko.voice.turn': VoiceTurnSpanDigest;
    readonly 'neeko.memory.retrieve': MemoryRetrieveSpanDigest;
    readonly 'gen_ai.chat': GenAiChatSpanDigest;
    readonly 'gen_ai.tool.call': BasicSpanDigest;
    readonly 'neeko.mcp.execute': BasicSpanDigest;
    readonly 'neeko.mcp.callback': BasicSpanDigest;
  };
  readonly tts_drift: Readonly<Record<TtsVendorBucket, VendorDriftDigest>>;
  readonly memory_confidence: MemoryConfidenceDigest;
  readonly multibox_routing: MultiBoxRoutingDigest;
  readonly quota_pool: QuotaPoolDigest;
  readonly top_frequency: {
    readonly guard_flags: FlagTopDigest;
    readonly arbiter_flags: FlagTopDigest;
    readonly narrated_false_done: NarratedFalseDoneDigest;
  };
  readonly baseline_ratchet: Readonly<Record<string, BaselineRatchetDigestEntry>>;
}

interface DriftSample {
  readonly traceKey: string | null;
  readonly vendor: TtsVendorBucket | null;
  readonly driftMs: number;
  readonly textChars: number | null;
}

interface MemorySample {
  readonly confidence: number | null;
  readonly fastConfidence: number | null;
  readonly engine: MemoryEngineKind;
  readonly escalatedFlag: boolean | null;
  readonly latencyMs: number;
  readonly evidenceCount: number | null;
  readonly slotsSelected: number | null;
  readonly benefit: number | null;
}

interface BuiltBucket {
  readonly lower: number;
  readonly upper: number;
  readonly samples: MemorySample[];
}

function resolveEscalated(sample: MemorySample): boolean | null {
  if (sample.escalatedFlag !== null) return sample.escalatedFlag;
  if (sample.engine === 'llm_escalated') return true;
  if (sample.engine === 'fast_clock') return false;
  return null;
}

function calibrationConfidenceOf(sample: MemorySample): number | null {
  const value = sample.fastConfidence ?? sample.confidence;
  if (value === null || !Number.isFinite(value) || value < 0 || value > 1) return null;
  return value;
}

function sortedTop(counts: ReadonlyMap<string, number>): TopValueCount[] {
  return Array.from(counts.entries())
    .filter(([, count]) => count > 0)
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, MAX_TOP_LIST_ITEMS);
}

function buildFlagDigest(
  counts: ReadonlyMap<string, number>,
  unknownOccurrences: number,
): FlagTopDigest {
  let total = 0;
  for (const count of counts.values()) total += count;
  return {
    total_occurrences: total,
    unknown_occurrences: unknownOccurrences,
    top: sortedTop(counts),
  };
}

function buildPercentilesForEdges(): readonly BuiltBucket[] {
  const edges = CONFIDENCE_BUCKET_EDGES;
  const out: BuiltBucket[] = [];
  for (let i = 0; i < edges.length - 1; i += 1) {
    const lower = edges[i] ?? 0;
    const upper = edges[i + 1] ?? 1;
    out.push({ lower, upper, samples: [] });
  }
  return out;
}

export function isValidIsoDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addDaysUtc(dateStr: string, deltaDays: number): string {
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + deltaDays);
  return parsed.toISOString().slice(0, 10);
}

export function computeWindowDates(
  endDate: string,
  days: number,
): { readonly startDate: string; readonly endDate: string; readonly dates: readonly string[]; readonly dateSet: ReadonlySet<string> } {
  if (!isValidIsoDateString(endDate)) {
    throw new Error(`Invalid date (expected YYYY-MM-DD): ${endDate}`);
  }
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`Invalid window days (expected integer >= 1): ${String(days)}`);
  }
  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    dates.push(addDaysUtc(endDate, -i));
  }
  return {
    startDate: dates[0] ?? endDate,
    endDate,
    dates,
    dateSet: new Set(dates),
  };
}

export class TelemetryDigestor {
  private filesScanned = 0;
  private linesScanned = 0;
  private parseErrors = 0;
  private spansIngested = 0;
  private spansIgnored = 0;

  private readonly durationsBySpan = new Map<TrackedSpanName, number[]>();
  private readonly numericValues = new Map<NumericDigestField, number[]>();
  private readonly driftSamples: DriftSample[] = [];
  private readonly memorySamples: MemorySample[] = [];
  private readonly genAiStageCounts: Record<GenAiStage, number> = {
    mind_reasoner: 0,
    dreaming: 0,
    persona: 0,
    fast_decision: 0,
    voice_turn: 0,
    voice_summary: 0,
    other: 0,
  };
  private readonly fastDecisionDurations: number[] = [];
  private readonly traceVendor = new Map<string, TtsVendorBucket>();
  private readonly guardFlagCounts = new Map<string, number>();
  private readonly arbiterFlagCounts = new Map<string, number>();
  private unknownGuardFlagOccurrences = 0;
  private unknownArbiterFlagOccurrences = 0;
  private voiceTurnCount = 0;
  private narratedFalseDoneCount = 0;
  private readonly voiceEndReasonCounts = new Map<string, number>();
  private readonly narratedFalseDoneReasonCounts = new Map<string, number>();

  // Strictly numeric-only multi-box & quota-pool accumulators (Slice M-1.5).
  private routedSpanCount = 0;
  private hostAttributedSpanCount = 0;
  private routeFallbackTotal = 0;
  private routeFallbackSpanCount = 0;
  private readonly routeFallbackSamples: number[] = [];
  private readonly wakeLatencySamples: number[] = [];
  private readonly wakeLatenciesByBoxType: Record<KnownBoxType, number[]> = {
    instabox: [],
    simular: [],
    daytona: [],
    local: [],
    model_gateway: [],
    unknown: [],
  };
  private readonly boxTypeCounts: Record<KnownBoxType, number> = {
    instabox: 0,
    simular: 0,
    daytona: 0,
    local: 0,
    model_gateway: 0,
    unknown: 0,
  };
  private readonly codingExecutorCounts: Record<KnownCodingExecutor, number> = {
    local: 0,
    daytona: 0,
    hybrid: 0,
    unknown: 0,
  };
  private quotaSpanCount = 0;
  private quotaLaneAttributedSpanCount = 0;
  private readonly quotaAttemptSamples: number[] = [];
  private quotaFailoverSpanCount = 0;
  private quotaCooldownEventCount = 0;
  private quotaCooldownTotal = 0;
  private quotaExhaustionEventCount = 0;
  private readonly quotaStateCounts: Record<KnownQuotaState, number> = {
    ready: 0,
    cooldown: 0,
    exhausted: 0,
    half_open: 0,
    disabled: 0,
    unknown: 0,
  };

  public get counters(): {
    readonly filesScanned: number;
    readonly linesScanned: number;
    readonly parseErrors: number;
    readonly spansIngested: number;
    readonly spansIgnored: number;
  } {
    return {
      filesScanned: this.filesScanned,
      linesScanned: this.linesScanned,
      parseErrors: this.parseErrors,
      spansIngested: this.spansIngested,
      spansIgnored: this.spansIgnored,
    };
  }

  private pushNumeric(field: NumericDigestField, value: number): void {
    let list = this.numericValues.get(field);
    if (!list) {
      list = [];
      this.numericValues.set(field, list);
    }
    list.push(value);
  }

  private statsFor(field: NumericDigestField): NumericStats {
    return computeNumericStats(this.numericValues.get(field) ?? []);
  }

  private durationsFor(name: TrackedSpanName): NumericStats {
    return computeNumericStats(this.durationsBySpan.get(name) ?? []);
  }

  public ingestSanitizedSpan(span: SanitizedDigestSpan): void {
    this.spansIngested += 1;

    let durations = this.durationsBySpan.get(span.name);
    if (!durations) {
      durations = [];
      this.durationsBySpan.set(span.name, durations);
    }
    durations.push(span.durationMs);

    for (const field of NUMERIC_DIGEST_FIELDS) {
      const value = span.numeric[field];
      if (value !== undefined) {
        this.pushNumeric(field, value);
      }
    }

    if (span.traceKey && span.vendor) {
      const existing = this.traceVendor.get(span.traceKey);
      if (!existing || (existing === 'default' && span.vendor !== 'default')) {
        this.traceVendor.set(span.traceKey, span.vendor);
      }
    }

    for (const flag of span.guardFlags) {
      this.guardFlagCounts.set(flag, (this.guardFlagCounts.get(flag) ?? 0) + 1);
    }
    this.unknownGuardFlagOccurrences += span.unknownGuardFlagCount;
    for (const flag of span.arbiterFlags) {
      this.arbiterFlagCounts.set(flag, (this.arbiterFlagCounts.get(flag) ?? 0) + 1);
    }
    this.unknownArbiterFlagOccurrences += span.unknownArbiterFlagCount;

    if (span.name === 'neeko.embodiment.act') {
      const driftMs = span.numeric.segmentStartDriftMs;
      if (driftMs !== undefined) {
        const charsRaw = span.numeric.segmentTextChars;
        this.driftSamples.push({
          traceKey: span.traceKey,
          vendor: span.vendor,
          driftMs,
          textChars: charsRaw !== undefined && charsRaw > 0 ? charsRaw : null,
        });
      }
    }

    if (span.name === 'neeko.voice.turn') {
      this.voiceTurnCount += 1;
      this.voiceEndReasonCounts.set(
        span.endReason,
        (this.voiceEndReasonCounts.get(span.endReason) ?? 0) + 1,
      );
      if (span.narratedFalseDone) {
        this.narratedFalseDoneCount += 1;
        this.narratedFalseDoneReasonCounts.set(
          span.endReason,
          (this.narratedFalseDoneReasonCounts.get(span.endReason) ?? 0) + 1,
        );
      }
    }

    if (span.name === 'neeko.memory.retrieve') {
      const confidence = span.numeric.memoryConfidence;
      const fastConfidence = span.numeric.memoryFastConfidence;
      this.memorySamples.push({
        confidence: confidence !== undefined && confidence >= 0 && confidence <= 1 ? confidence : null,
        fastConfidence:
          fastConfidence !== undefined && fastConfidence >= 0 && fastConfidence <= 1
            ? fastConfidence
            : null,
        engine: span.engine,
        escalatedFlag: span.memoryEscalated,
        latencyMs:
          span.numeric.memoryLatencyMs !== undefined
            ? Math.max(0, span.numeric.memoryLatencyMs)
            : Math.max(0, span.durationMs),
        evidenceCount:
          span.numeric.memoryEvidenceCount !== undefined
            ? Math.max(0, span.numeric.memoryEvidenceCount)
            : null,
        slotsSelected:
          span.numeric.memorySlotsSelected !== undefined
            ? Math.max(0, span.numeric.memorySlotsSelected)
            : null,
        benefit:
          span.numeric.memoryEscalationBenefit !== undefined
            ? span.numeric.memoryEscalationBenefit
            : null,
      });
    }

    if (span.name === 'gen_ai.chat') {
      this.genAiStageCounts[span.genAiStage] += 1;
      if (span.genAiStage === 'fast_decision') {
        this.fastDecisionDurations.push(span.durationMs);
      }
    }

    // Multi-box routing & wake latency (numeric + controlled enums only).
    const wakeMs = span.numeric.hostWakeMs;
    const fallbackCount = span.numeric.routeFallbackCount;
    const hasRoutingSignal =
      span.hasHostId ||
      span.boxType !== null ||
      span.codingExecutor !== null ||
      (wakeMs !== undefined && wakeMs >= 0) ||
      (fallbackCount !== undefined && fallbackCount >= 0) ||
      span.name === 'neeko.mcp.execute' ||
      span.name === 'neeko.mcp.callback';
    if (hasRoutingSignal) {
      this.routedSpanCount += 1;
    }
    if (span.hasHostId) {
      this.hostAttributedSpanCount += 1;
    }
    if (span.boxType !== null) {
      this.boxTypeCounts[span.boxType] += 1;
    }
    if (span.codingExecutor !== null) {
      this.codingExecutorCounts[span.codingExecutor] += 1;
    }
    if (fallbackCount !== undefined && fallbackCount >= 0) {
      const normalizedFallbacks = Math.floor(fallbackCount);
      this.routeFallbackSamples.push(normalizedFallbacks);
      this.routeFallbackTotal += normalizedFallbacks;
      if (normalizedFallbacks > 0) {
        this.routeFallbackSpanCount += 1;
      }
    }
    if (wakeMs !== undefined && wakeMs >= 0) {
      this.wakeLatencySamples.push(wakeMs);
      const wakeBucketKey: KnownBoxType = span.boxType ?? 'unknown';
      this.wakeLatenciesByBoxType[wakeBucketKey].push(wakeMs);
    }

    // Quota-pool cooldown / exhaustion / attempt failover (numeric + controlled enums only).
    const quotaAttempt = span.numeric.quotaAttempt;
    const quotaCooldownCount = span.numeric.quotaCooldownCount;
    const hasQuotaSignal =
      span.hasQuotaLaneId ||
      span.quotaState !== null ||
      span.quotaCooldownTriggered ||
      span.quotaExhausted ||
      (quotaAttempt !== undefined && quotaAttempt >= 0) ||
      (quotaCooldownCount !== undefined && quotaCooldownCount >= 0);
    if (hasQuotaSignal) {
      this.quotaSpanCount += 1;
    }
    if (span.hasQuotaLaneId) {
      this.quotaLaneAttributedSpanCount += 1;
    }
    if (quotaAttempt !== undefined && quotaAttempt >= 0) {
      const normalizedAttempt = Math.floor(quotaAttempt);
      this.quotaAttemptSamples.push(normalizedAttempt);
      if (normalizedAttempt > 1) {
        this.quotaFailoverSpanCount += 1;
      }
    }
    if (span.quotaState !== null) {
      this.quotaStateCounts[span.quotaState] += 1;
    }
    if (span.quotaCooldownTriggered) {
      this.quotaCooldownEventCount += 1;
      const delta =
        quotaCooldownCount !== undefined && quotaCooldownCount > 0
          ? Math.floor(quotaCooldownCount)
          : 1;
      this.quotaCooldownTotal += delta;
    }
    if (span.quotaExhausted) {
      this.quotaExhaustionEventCount += 1;
    }
  }

  public ingestSpanRecord(raw: unknown): boolean {
    const sanitized = sanitizeSpanForDigest(raw);
    if (!sanitized) {
      this.spansIgnored += 1;
      return false;
    }
    this.ingestSanitizedSpan(sanitized);
    return true;
  }

  public ingestLine(line: string): void {
    if (line.trim().length === 0) return;
    this.linesScanned += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      this.parseErrors += 1;
      return;
    }
    this.ingestSpanRecord(parsed);
  }

  public async ingestFile(filePath: string): Promise<void> {
    this.filesScanned += 1;
    const input = fs.createReadStream(filePath, { encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
    try {
      for await (const line of lines) {
        this.ingestLine(line);
      }
    } finally {
      lines.close();
      input.destroy();
    }
  }

  public async ingestTraceDirectory(
    traceDir: string,
    dateSet: ReadonlySet<string>,
  ): Promise<readonly string[]> {
    let names: string[];
    try {
      names = await fsp.readdir(traceDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw err;
    }
    const matched: string[] = [];
    for (const name of names) {
      const match = /^(\d{4}-\d{2}-\d{2})-.*\.jsonl$/.exec(name);
      if (!match) continue;
      const datePart = match[1];
      if (!datePart || !dateSet.has(datePart)) continue;
      matched.push(path.join(traceDir, name));
    }
    matched.sort();
    for (const filePath of matched) {
      await this.ingestFile(filePath);
    }
    return matched;
  }

  private finalizeTtsDrift(): Readonly<Record<TtsVendorBucket, VendorDriftDigest>> {
    const byVendor: Record<TtsVendorBucket, { drift: number[]; chars: number[] }> = {
      minimax: { drift: [], chars: [] },
      fish: { drift: [], chars: [] },
      default: { drift: [], chars: [] },
    };

    for (const sample of this.driftSamples) {
      const vendor: TtsVendorBucket =
        sample.vendor ??
        (sample.traceKey ? this.traceVendor.get(sample.traceKey) : undefined) ??
        'default';
      const bucket = byVendor[vendor];
      bucket.drift.push(sample.driftMs);
      if (sample.textChars !== null) bucket.chars.push(sample.textChars);
    }

    const out = {} as Record<TtsVendorBucket, VendorDriftDigest>;
    for (const vendor of TTS_VENDOR_BUCKETS) {
      const values = byVendor[vendor].drift;
      const sampleCount = values.length;
      const currentCps = VENDOR_SPEECH_RATES_CPS[vendor];
      const medianMs = roundTo(medianOf(values), 4);
      const p90Ms = roundTo(quantileOf(values, 0.9), 4);
      const p90AbsMs = roundTo(
        quantileOf(
          values.map((v) => Math.abs(v)),
          0.9,
        ),
        4,
      );
      const meanMs = roundTo(meanOf(values), 4);

      const sampleGatePassed = sampleCount >= MIN_SAMPLE_SIZE;
      const toleranceExceeded =
        sampleCount > 0 &&
        (Math.abs(medianMs) > DRIFT_MEDIAN_TOLERANCE_MS || p90AbsMs > DRIFT_P90_TOLERANCE_MS);
      const recommended = sampleGatePassed && toleranceExceeded;

      let suggestedCps: number | null = null;
      if (recommended) {
        // Positive median drift means real audio starts later than the text-share
        // estimate (speech slower than assumed) -> lower cps proportionally. The
        // nominal segment duration is used unless segment_text_chars is present.
        const chars = byVendor[vendor].chars;
        const referenceDurationMs =
          chars.length > 0
            ? Math.max(1, (meanOf(chars) / currentCps) * 1000)
            : DRIFT_NOMINAL_SEGMENT_DURATION_MS;
        const ratio = Math.max(-0.5, Math.min(0.5, medianMs / referenceDurationMs));
        suggestedCps = roundTo(
          Math.max(2, Math.min(12, currentCps * (1 - ratio))),
          2,
        );
      }
      const deltaCps =
        suggestedCps === null ? null : roundTo(suggestedCps - currentCps, 2);

      out[vendor] = {
        sample_count: sampleCount,
        median_ms: medianMs,
        p90_ms: p90Ms,
        p90_abs_ms: p90AbsMs,
        mean_ms: meanMs,
        current_cps: currentCps,
        suggested_cps: suggestedCps,
        delta_cps: deltaCps,
        tolerance_median_ms: DRIFT_MEDIAN_TOLERANCE_MS,
        tolerance_p90_ms: DRIFT_P90_TOLERANCE_MS,
        sample_gate_passed: sampleGatePassed,
        tolerance_exceeded: toleranceExceeded,
        recommended,
      };
    }
    return out;
  }

  private finalizeMemoryConfidence(): MemoryConfidenceDigest {
    const currentThreshold = DEFAULT_FAST_CONFIDENCE_THRESHOLD;
    const validSamples = this.memorySamples
      .map((sample) => ({ sample, calibrationConfidence: calibrationConfidenceOf(sample) }))
      .filter(
        (
          entry,
        ): entry is { readonly sample: MemorySample; readonly calibrationConfidence: number } =>
          entry.calibrationConfidence !== null,
      );

    const buckets = buildPercentilesForEdges();
    for (const entry of validSamples) {
      const confidence = entry.calibrationConfidence;
      let target = buckets[buckets.length - 1];
      for (const bucket of buckets) {
        if (confidence >= bucket.lower && confidence < bucket.upper) {
          target = bucket;
          break;
        }
      }
      target?.samples.push(entry.sample);
    }

    const builtBuckets: ConfidenceBucketDigest[] = buckets.map((bucket) => {
      const latencies = bucket.samples.map((s) => s.latencyMs);
      const confidences = bucket.samples.map((s) => calibrationConfidenceOf(s) ?? 0);
      const fastLatencies: number[] = [];
      const escLatencies: number[] = [];
      const fastEvidence: number[] = [];
      const escEvidence: number[] = [];
      const allEvidence: number[] = [];
      const slots: number[] = [];
      const benefits: number[] = [];
      let fastCount = 0;
      let escalatedCount = 0;
      let unknownCount = 0;

      for (const sample of bucket.samples) {
        const escalated = resolveEscalated(sample);
        if (escalated === true) {
          escalatedCount += 1;
          escLatencies.push(sample.latencyMs);
          if (sample.evidenceCount !== null) escEvidence.push(sample.evidenceCount);
        } else if (escalated === false) {
          fastCount += 1;
          fastLatencies.push(sample.latencyMs);
          if (sample.evidenceCount !== null) fastEvidence.push(sample.evidenceCount);
        } else {
          unknownCount += 1;
        }
        if (sample.evidenceCount !== null) allEvidence.push(sample.evidenceCount);
        if (sample.slotsSelected !== null) slots.push(sample.slotsSelected);
        if (sample.benefit !== null) benefits.push(sample.benefit);
      }

      const hasComparison = fastEvidence.length > 0 && escEvidence.length > 0;
      const evidenceGain = hasComparison
        ? roundTo(meanOf(escEvidence) - meanOf(fastEvidence), 4)
        : 0;
      const latencyCost =
        fastLatencies.length > 0 && escLatencies.length > 0
          ? roundTo(meanOf(escLatencies) - meanOf(fastLatencies), 4)
          : 0;
      const avgBenefit =
        benefits.length > 0 ? roundTo(meanOf(benefits), 4) : 0;
      const benefitScore =
        benefits.length > 0 ? avgBenefit : hasComparison ? evidenceGain : 0;

      return {
        lower: bucket.lower,
        upper: bucket.upper,
        count: bucket.samples.length,
        fast_count: fastCount,
        escalated_count: escalatedCount,
        unknown_engine_count: unknownCount,
        escalation_rate:
          bucket.samples.length > 0
            ? roundTo(escalatedCount / bucket.samples.length, 4)
            : 0,
        avg_confidence: roundTo(meanOf(confidences), 4),
        median_latency_ms: roundTo(medianOf(latencies), 4),
        p90_latency_ms: roundTo(quantileOf(latencies, 0.9), 4),
        avg_evidence_count: allEvidence.length > 0 ? roundTo(meanOf(allEvidence), 4) : 0,
        avg_slots_selected: slots.length > 0 ? roundTo(meanOf(slots), 4) : 0,
        evidence_sample_count: allEvidence.length,
        escalation_benefit_sample_count: benefits.length,
        avg_escalation_benefit: avgBenefit,
        evidence_gain_escalated_vs_fast: evidenceGain,
        latency_cost_escalated_vs_fast_ms: latencyCost,
        escalation_benefit_score: benefitScore,
      };
    });

    // Detect whether a bucket below the current threshold shows no benefit from
    // escalation (lower the threshold to make it fast), or a bucket above the
    // current threshold shows positive escalation benefit (raise the threshold).
    // Supports both paired fast-vs-escalated evidence comparisons AND single-sided
    // explicit `neeko.memory.escalation_benefit` signals emitted by the hybrid gate (M7.3).
    let candidate: number | null = null;
    const below = [...builtBuckets]
      .filter((b) => b.upper <= currentThreshold && b.count > 0 && b.escalated_count > 0)
      .sort((a, b) => b.upper - a.upper)[0];
    if (below && below.evidence_gain_escalated_vs_fast <= 0) {
      const hasBenefitSignal =
        below.escalation_benefit_sample_count > 0 ||
        (below.fast_count > 0 && below.escalated_count > 0);
      const latencyCostPositive =
        below.latency_cost_escalated_vs_fast_ms > 0 ||
        (below.fast_count === 0 &&
          below.escalation_benefit_sample_count > 0 &&
          below.median_latency_ms > 10);
      const explicitBenefitNonPositive =
        below.escalation_benefit_sample_count === 0 || below.avg_escalation_benefit <= 0;
      if (hasBenefitSignal && latencyCostPositive && explicitBenefitNonPositive) {
        candidate = below.lower;
      }
    }
    if (candidate === null) {
      const above = [...builtBuckets]
        .filter((b) => {
          if (b.lower < currentThreshold || b.count === 0 || b.escalated_count === 0) {
            return false;
          }
          const pairedEvidenceGain = b.fast_count > 0 && b.evidence_gain_escalated_vs_fast > 0;
          const explicitPositiveBenefit =
            b.escalation_benefit_sample_count > 0 && b.avg_escalation_benefit > 0;
          return pairedEvidenceGain || explicitPositiveBenefit;
        })
        .sort((a, b) => a.lower - b.lower)[0];
      if (above) {
        candidate = above.upper;
      }
    }

    const sampleCount = validSamples.length;
    const sampleGatePassed = sampleCount >= MIN_SAMPLE_SIZE;
    const toleranceExceeded =
      candidate !== null && Math.abs(candidate - currentThreshold) > CONFIDENCE_THRESHOLD_TOLERANCE + 1e-9;
    const recommended = sampleGatePassed && toleranceExceeded;
    const suggestedThreshold = recommended ? candidate : null;

    const allFastLatencies: number[] = [];
    const allEscLatencies: number[] = [];
    const allFastEvidence: number[] = [];
    const allEscEvidence: number[] = [];
    let fastCount = 0;
    let escalatedCount = 0;
    let unknownEngineCount = 0;
    let fastConfidenceUsedCount = 0;
    for (const entry of validSamples) {
      const sample = entry.sample;
      if (sample.fastConfidence !== null) fastConfidenceUsedCount += 1;
      const escalated = resolveEscalated(sample);
      if (escalated === true) {
        escalatedCount += 1;
        allEscLatencies.push(sample.latencyMs);
        if (sample.evidenceCount !== null) allEscEvidence.push(sample.evidenceCount);
      } else if (escalated === false) {
        fastCount += 1;
        allFastLatencies.push(sample.latencyMs);
        if (sample.evidenceCount !== null) allFastEvidence.push(sample.evidenceCount);
      } else {
        unknownEngineCount += 1;
      }
    }
    const globalEvidenceGain =
      allFastEvidence.length > 0 && allEscEvidence.length > 0
        ? roundTo(meanOf(allEscEvidence) - meanOf(allFastEvidence), 4)
        : 0;

    return {
      sample_count: sampleCount,
      fast_confidence_used_count: fastConfidenceUsedCount,
      current_threshold: currentThreshold,
      threshold_tolerance: CONFIDENCE_THRESHOLD_TOLERANCE,
      sample_gate_passed: sampleGatePassed,
      tolerance_exceeded: toleranceExceeded,
      recommended,
      suggested_threshold: suggestedThreshold,
      fast_count: fastCount,
      escalated_count: escalatedCount,
      unknown_engine_count: unknownEngineCount,
      escalation_rate:
        sampleCount > 0 ? roundTo(escalatedCount / sampleCount, 4) : 0,
      avg_fast_latency_ms:
        allFastLatencies.length > 0 ? roundTo(meanOf(allFastLatencies), 4) : 0,
      avg_escalated_latency_ms:
        allEscLatencies.length > 0 ? roundTo(meanOf(allEscLatencies), 4) : 0,
      evidence_gain_escalated_vs_fast: globalEvidenceGain,
      buckets: builtBuckets,
    };
  }

  private finalizeMultiBoxRouting(): MultiBoxRoutingDigest {
    const wakeBuckets: WakeLatencyBucketDigest[] = [];
    for (let i = 0; i < WAKE_LATENCY_BUCKET_EDGES_MS.length; i += 1) {
      const lower = WAKE_LATENCY_BUCKET_EDGES_MS[i]!;
      const upper =
        i + 1 < WAKE_LATENCY_BUCKET_EDGES_MS.length
          ? WAKE_LATENCY_BUCKET_EDGES_MS[i + 1]!
          : null;
      let count = 0;
      for (const sample of this.wakeLatencySamples) {
        if (upper === null) {
          if (sample >= lower) count += 1;
        } else if (sample >= lower && sample < upper) {
          count += 1;
        }
      }
      wakeBuckets.push({ lower_ms: lower, upper_ms: upper, count });
    }

    const wakeStats = computeNumericStats(this.wakeLatencySamples);
    const wakeByBox = {} as Record<KnownBoxType, NumericStats>;
    const boxCounts = {} as Record<KnownBoxType, number>;
    for (const boxType of KNOWN_BOX_TYPES) {
      wakeByBox[boxType] = computeNumericStats(this.wakeLatenciesByBoxType[boxType]);
      boxCounts[boxType] = this.boxTypeCounts[boxType];
    }
    const execCounts = {} as Record<KnownCodingExecutor, number>;
    for (const exec of KNOWN_CODING_EXECUTORS) {
      execCounts[exec] = this.codingExecutorCounts[exec];
    }

    return {
      routed_span_count: this.routedSpanCount,
      host_attributed_span_count: this.hostAttributedSpanCount,
      route_fallback_total: this.routeFallbackTotal,
      route_fallback_span_count: this.routeFallbackSpanCount,
      route_fallback_stats: computeNumericStats(this.routeFallbackSamples),
      wake_latency_ms: wakeStats,
      wake_latency_p95_ms: wakeStats.p95,
      wake_latency_buckets: wakeBuckets,
      wake_latency_by_box_type: wakeByBox,
      box_type_counts: boxCounts,
      coding_executor_counts: execCounts,
    };
  }

  private finalizeQuotaPool(): QuotaPoolDigest {
    const stateCounts = {} as Record<KnownQuotaState, number>;
    for (const state of KNOWN_QUOTA_STATES) {
      stateCounts[state] = this.quotaStateCounts[state];
    }
    return {
      span_count: this.quotaSpanCount,
      lane_attributed_span_count: this.quotaLaneAttributedSpanCount,
      attempt: computeNumericStats(this.quotaAttemptSamples),
      failover_span_count: this.quotaFailoverSpanCount,
      cooldown_event_count: this.quotaCooldownEventCount,
      cooldown_total: this.quotaCooldownTotal,
      exhaustion_event_count: this.quotaExhaustionEventCount,
      state_counts: stateCounts,
    };
  }

  public finalize(options: {
    readonly days: number;
    readonly startDate: string;
    readonly endDate: string;
    readonly baseline?: BaselineSnapshot | null;
  }): TelemetryDigest {
    const ttsDrift = this.finalizeTtsDrift();
    const memoryConfidence = this.finalizeMemoryConfidence();
    const multiBoxRouting = this.finalizeMultiBoxRouting();
    const quotaPool = this.finalizeQuotaPool();

    const memoryLatencies = this.memorySamples.map((s) => s.latencyMs);
    const fastEngineLatencies = this.memorySamples
      .filter((s) => resolveEscalated(s) === false || s.engine === 'fast_clock')
      .map((s) => s.latencyMs);
    const fastRecallSamples = fastEngineLatencies.length > 0 ? fastEngineLatencies : memoryLatencies;
    const fastRecallP95 =
      fastRecallSamples.length > 0 ? roundTo(quantileOf(fastRecallSamples, 0.95), 4) : 0;

    const fastDecisionAvg =
      this.fastDecisionDurations.length > 0
        ? roundTo(meanOf(this.fastDecisionDurations), 4)
        : 0;

    const baselineRatchet: Record<string, BaselineRatchetDigestEntry> = {};
    // Tolerances/directions mirror the active ratchet rules in
    // tests/eval/platform/suites/{memory,sync}-suite.ts while baseline values
    // come from tests/eval/baselines/main.json (passed via `options.baseline`).
    const rules: readonly {
      readonly metricKey: string;
      readonly pillar: string;
      readonly metric: string;
      readonly directionCode: 1 | -1;
      readonly tolerance: number;
      readonly samples: readonly number[];
      readonly aggregate: (samples: readonly number[]) => number;
    }[] = [
      {
        metricKey: 'memory.fast_recall_p95_ms',
        pillar: 'memory',
        metric: 'fast_recall_p95_ms',
        directionCode: -1,
        tolerance: 1.5,
        samples: fastRecallSamples,
        aggregate: (samples) => roundTo(quantileOf(samples, 0.95), 4),
      },
      {
        metricKey: 'sync.avg_fast_decision_latency_ms',
        pillar: 'sync',
        metric: 'avg_fast_decision_latency_ms',
        directionCode: -1,
        tolerance: 2,
        samples: this.fastDecisionDurations,
        aggregate: (samples) => roundTo(meanOf(samples), 4),
      },
    ];

    for (const rule of rules) {
      const sampleCount = rule.samples.length;
      const actual = sampleCount > 0 ? rule.aggregate(rule.samples) : 0;
      const baselineValue = options.baseline?.[rule.pillar]?.[rule.metric];
      const baseline =
        typeof baselineValue === 'number' && Number.isFinite(baselineValue) ? baselineValue : null;
      const threshold =
        baseline === null
          ? null
          : rule.directionCode === -1
            ? roundTo(baseline + rule.tolerance, 4)
            : roundTo(baseline - rule.tolerance, 4);
      const exceeded =
        baseline !== null &&
        sampleCount > 0 &&
        (rule.directionCode === -1
          ? actual > baseline + rule.tolerance + 1e-9
          : actual < baseline - rule.tolerance - 1e-9);
      const sampleGatePassed = sampleCount >= MIN_SAMPLE_SIZE;
      baselineRatchet[rule.metricKey] = {
        sample_count: sampleCount,
        sample_gate_passed: sampleGatePassed,
        actual,
        baseline,
        tolerance: rule.tolerance,
        direction_code: rule.directionCode,
        threshold,
        exceeded,
        eligible: exceeded && sampleGatePassed,
      };
    }

    const guardDigest = buildFlagDigest(
      this.guardFlagCounts,
      this.unknownGuardFlagOccurrences,
    );
    const arbiterDigest = buildFlagDigest(
      this.arbiterFlagCounts,
      this.unknownArbiterFlagOccurrences,
    );

    const endReasonCounts: Record<string, number> = {};
    for (const reason of [...KNOWN_VOICE_END_REASONS, 'unknown']) {
      endReasonCounts[reason] = this.voiceEndReasonCounts.get(reason) ?? 0;
    }

    const stageCounts = {} as Record<GenAiStage, number>;
    for (const stage of GEN_AI_STAGES) {
      stageCounts[stage] = this.genAiStageCounts[stage];
    }

    return {
      schema_version: DIGEST_SCHEMA_VERSION,
      window: {
        days: options.days,
        start_date: options.startDate,
        end_date: options.endDate,
        files_scanned: this.filesScanned,
        lines_scanned: this.linesScanned,
        parse_errors: this.parseErrors,
        spans_ingested: this.spansIngested,
        spans_ignored: this.spansIgnored,
        sample_size_gate: MIN_SAMPLE_SIZE,
      },
      spans: {
        'neeko.embodiment.act': {
          count: this.durationsBySpan.get('neeko.embodiment.act')?.length ?? 0,
          duration_ms: this.durationsFor('neeko.embodiment.act'),
          segment_drift_count: this.driftSamples.length,
          foley_played_count: (this.numericValues.get('foleyPlayed') ?? []).filter((v) => v === 1).length,
        },
        'neeko.voice.turn': {
          count: this.voiceTurnCount,
          duration_ms: this.durationsFor('neeko.voice.turn'),
          first_response_latency_ms: this.statsFor('firstResponseLatencyMs'),
          tool_call_latency_ms: this.statsFor('toolCallLatencyMs'),
          task_completion_latency_ms: this.statsFor('taskCompletionLatencyMs'),
          narrated_false_done_count: this.narratedFalseDoneCount,
          narrated_false_done_rate:
            this.voiceTurnCount > 0
              ? roundTo(this.narratedFalseDoneCount / this.voiceTurnCount, 4)
              : 0,
          end_reason_counts: endReasonCounts,
        },
        'neeko.memory.retrieve': {
          count: this.durationsBySpan.get('neeko.memory.retrieve')?.length ?? 0,
          duration_ms: this.durationsFor('neeko.memory.retrieve'),
          latency_ms: this.statsFor('memoryLatencyMs'),
          confidence: this.statsFor('memoryConfidence'),
          fast_confidence: this.statsFor('memoryFastConfidence'),
          slots_selected: this.statsFor('memorySlotsSelected'),
          evidence_count: this.statsFor('memoryEvidenceCount'),
          engine_counts: {
            fast_clock: this.memorySamples.filter((s) => s.engine === 'fast_clock').length,
            llm_escalated: this.memorySamples.filter((s) => s.engine === 'llm_escalated').length,
            unknown: this.memorySamples.filter((s) => s.engine === 'unknown').length,
          },
          fast_recall_p95_ms: fastRecallP95,
        },
        'gen_ai.chat': {
          count: this.durationsBySpan.get('gen_ai.chat')?.length ?? 0,
          duration_ms: this.durationsFor('gen_ai.chat'),
          input_tokens: this.statsFor('inputTokens'),
          output_tokens: this.statsFor('outputTokens'),
          cache_read_input_tokens: this.statsFor('cacheReadInputTokens'),
          stage_counts: stageCounts,
          fast_decision_count: this.fastDecisionDurations.length,
          fast_decision_duration_ms: computeNumericStats(this.fastDecisionDurations),
          avg_fast_decision_latency_ms: fastDecisionAvg,
        },
        'gen_ai.tool.call': {
          count: this.durationsBySpan.get('gen_ai.tool.call')?.length ?? 0,
          duration_ms: this.durationsFor('gen_ai.tool.call'),
        },
        'neeko.mcp.execute': {
          count: this.durationsBySpan.get('neeko.mcp.execute')?.length ?? 0,
          duration_ms: this.durationsFor('neeko.mcp.execute'),
        },
        'neeko.mcp.callback': {
          count: this.durationsBySpan.get('neeko.mcp.callback')?.length ?? 0,
          duration_ms: this.durationsFor('neeko.mcp.callback'),
        },
      },
      tts_drift: ttsDrift,
      memory_confidence: memoryConfidence,
      multibox_routing: multiBoxRouting,
      quota_pool: quotaPool,
      top_frequency: {
        guard_flags: guardDigest,
        arbiter_flags: arbiterDigest,
        narrated_false_done: {
          total: this.narratedFalseDoneCount,
          rate:
            this.voiceTurnCount > 0
              ? roundTo(this.narratedFalseDoneCount / this.voiceTurnCount, 4)
              : 0,
          top: sortedTop(this.narratedFalseDoneReasonCounts),
        },
      },
      baseline_ratchet: baselineRatchet,
    };
  }
}

export interface DigestRunOptions {
  readonly traceDir?: string;
  readonly days?: number;
  readonly endDate?: string;
  readonly baseline?: BaselineSnapshot | null;
}

export async function digestTraces(options: DigestRunOptions = {}): Promise<TelemetryDigest> {
  const days = options.days ?? DEFAULT_WINDOW_DAYS;
  const endDate = options.endDate ?? new Date().toISOString().slice(0, 10);
  const traceDir = options.traceDir ?? path.join(REPO_ROOT, 'data', 'traces');
  const windowInfo = computeWindowDates(endDate, days);
  const digestor = new TelemetryDigestor();
  await digestor.ingestTraceDirectory(traceDir, windowInfo.dateSet);
  return digestor.finalize({
    days,
    startDate: windowInfo.startDate,
    endDate: windowInfo.endDate,
    baseline: options.baseline ?? null,
  });
}

// ---------------------------------------------------------------------------
// M5.2 — legal SelfEvoTriggerInput bridge
// ---------------------------------------------------------------------------

export interface SelfEvoProposalRequest {
  readonly trigger: SelfEvoTriggerInput;
  readonly title: string;
  readonly summary: string;
  readonly targetPaths: readonly string[];
}

/**
 * Safe L2 target paths per telemetry metric family. L4/security-core paths are
 * never allowed here; `makeProposalRequest` re-checks via classifySelfEvoTier.
 */
const PROPOSAL_TARGET_PATHS: Readonly<Record<string, readonly string[]>> = {
  'memory.fast_recall_p95_ms': ['packages/memory/src/engine/fast-clock.ts'],
  'sync.avg_fast_decision_latency_ms': ['apps/gateway/src/voice/fast-decision-provider.ts'],
  'tts.speech_rate_cps': ['apps/gateway/src/voice/voice-coordinator.ts'],
  'memory.fast_confidence_threshold': ['packages/memory/src/engine/mind-reasoner.ts'],
};

function makeProposalRequest(input: {
  readonly metricKey: string;
  readonly title: string;
  readonly summary: string;
  readonly targetPaths: readonly string[];
}): SelfEvoProposalRequest {
  if (input.title.length < 1 || input.title.length > 256) {
    throw new Error(`invalid_proposal_title:${input.metricKey}`);
  }
  if (input.summary.length < 1 || input.summary.length > 4000) {
    throw new Error(`invalid_proposal_summary:${input.metricKey}`);
  }
  if (input.targetPaths.length < 1 || input.targetPaths.length > 20) {
    throw new Error(`invalid_proposal_target_paths:${input.metricKey}`);
  }
  if (classifySelfEvoTier(input.targetPaths) === 'L4') {
    throw new Error(`l4_proposal_target_forbidden:${input.metricKey}`);
  }
  const trigger = SelfEvoTriggerInputSchema.parse({
    source: 'telemetry_aggregate',
    trustLevel: 'system_aggregate',
    tainted: false,
    anonymized: true,
    summary: input.summary,
    metricKey: input.metricKey,
  });
  return {
    trigger,
    title: input.title,
    summary: input.summary,
    targetPaths: [...input.targetPaths],
  };
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? String(roundTo(value, 4)) : '0';
}

/**
 * Converts numeric digest exceedances into legal, anonymized system-aggregate
 * Self-Evo proposal requests. Contains only controlled labels + numbers (zero
 * raw telemetry text).
 */
export function buildSelfEvoProposalsFromDigest(digest: TelemetryDigest): SelfEvoProposalRequest[] {
  const proposals: SelfEvoProposalRequest[] = [];
  const seen = new Set<string>();

  for (const [metricKey, entry] of Object.entries(digest.baseline_ratchet)) {
    if (!entry.eligible || seen.has(metricKey)) continue;
    const targetPaths = PROPOSAL_TARGET_PATHS[metricKey];
    if (!targetPaths) continue;
    seen.add(metricKey);
    const summary =
      `Aggregated telemetry exceeded baseline ratchet ${metricKey}: ` +
      `actual=${formatNumber(entry.actual)} baseline=${formatNumber(entry.baseline ?? 0)} ` +
      `tolerance=${formatNumber(entry.tolerance)} sample_count=${entry.sample_count}.`;
    proposals.push(
      makeProposalRequest({
        metricKey,
        title: `Telemetry ratchet exceedance: ${metricKey}`,
        summary,
        targetPaths,
      }),
    );
  }

  for (const vendor of TTS_VENDOR_BUCKETS) {
    const drift = digest.tts_drift[vendor];
    if (!drift.recommended || drift.suggested_cps === null) continue;
    const metricKey = `tts.speech_rate_cps.${vendor}`;
    if (seen.has(metricKey)) continue;
    const targetPaths = PROPOSAL_TARGET_PATHS['tts.speech_rate_cps'];
    if (!targetPaths) continue;
    seen.add(metricKey);
    const summary =
      `Aggregated telemetry TTS drift for ${vendor}: sample_count=${drift.sample_count} ` +
      `median_drift_ms=${formatNumber(drift.median_ms)} p90_drift_ms=${formatNumber(drift.p90_ms)} ` +
      `current_cps=${formatNumber(drift.current_cps)} suggested_cps=${formatNumber(drift.suggested_cps)}.`;
    proposals.push(
      makeProposalRequest({
        metricKey,
        title: `Recalibrate TTS speech rate for ${vendor}`,
        summary,
        targetPaths,
      }),
    );
  }

  const memory = digest.memory_confidence;
  if (memory.recommended && memory.suggested_threshold !== null) {
    const metricKey = 'memory.fast_confidence_threshold';
    const targetPaths = PROPOSAL_TARGET_PATHS[metricKey];
    if (targetPaths && !seen.has(metricKey)) {
      seen.add(metricKey);
      const summary =
        `Aggregated telemetry memory confidence calibration: sample_count=${memory.sample_count} ` +
        `current_threshold=${formatNumber(memory.current_threshold)} ` +
        `suggested_threshold=${formatNumber(memory.suggested_threshold)} ` +
        `fast_count=${memory.fast_count} escalated_count=${memory.escalated_count}.`;
      proposals.push(
        makeProposalRequest({
          metricKey,
          title: 'Calibrate fast memory confidence threshold',
          summary,
          targetPaths,
        }),
      );
    }
  }

  return proposals;
}

export interface SelfEvoProposalSubmitResult {
  readonly metricKey: string | null;
  readonly httpStatus: number;
  readonly accepted: boolean;
  readonly runId: string | null;
  readonly reason: string | null;
}

export interface SubmitSelfEvoProposalsOptions {
  readonly brainUrl: string;
  readonly internalToken: string;
  /** T2 owner control-plane credential required by POST /internal/self-evo/propose. */
  readonly ownerToken?: string;
  readonly proposals: readonly SelfEvoProposalRequest[];
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * T2: propose requests no longer self-report derived trust fields. Brain
 * derives trustLevel/tainted/anonymized from the trusted source label.
 */
function toSelfEvoProposeWireBody(proposal: SelfEvoProposalRequest): {
  readonly trigger: {
    readonly source: 'telemetry_aggregate';
    readonly summary: string;
    readonly metricKey?: string;
  };
  readonly title: string;
  readonly summary: string;
  readonly targetPaths: readonly string[];
} {
  return {
    trigger: {
      source: 'telemetry_aggregate',
      summary: proposal.trigger.summary,
      ...(proposal.trigger.metricKey !== undefined ? { metricKey: proposal.trigger.metricKey } : {}),
    },
    title: proposal.title,
    summary: proposal.summary,
    targetPaths: [...proposal.targetPaths],
  };
}

export async function submitSelfEvoProposals(
  options: SubmitSelfEvoProposalsOptions,
): Promise<SelfEvoProposalSubmitResult[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const endpoint = `${options.brainUrl.replace(/\/+$/, '')}/internal/self-evo/propose`;
  const results: SelfEvoProposalSubmitResult[] = [];

  for (const proposal of options.proposals) {
    const parsedTrigger = SelfEvoTriggerInputSchema.safeParse(proposal.trigger);
    if (
      !parsedTrigger.success ||
      parsedTrigger.data.source !== 'telemetry_aggregate' ||
      parsedTrigger.data.trustLevel !== 'system_aggregate' ||
      parsedTrigger.data.tainted !== false ||
      parsedTrigger.data.anonymized !== true
    ) {
      throw new Error('self_evo_propose_rejects_non_aggregate_trigger');
    }
    if (classifySelfEvoTier(proposal.targetPaths) === 'L4') {
      throw new Error('self_evo_propose_rejects_l4_target');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'x-neeko-internal-token': options.internalToken,
            ...(options.ownerToken && options.ownerToken.length > 0
              ? { 'x-neeko-owner-token': options.ownerToken }
              : {}),
          },
          body: JSON.stringify(toSelfEvoProposeWireBody(proposal)),
          signal: controller.signal,
        });
      } catch (err) {
        throw new Error(
          `self_evo_propose_request_failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const rawText = await response.text();
      let body: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(rawText);
        body = asRecord(parsed);
      } catch {
        body = null;
      }

      if (!response.ok) {
        const serverError = typeof body?.['error'] === 'string' ? body['error'].slice(0, 300) : '';
        throw new Error(
          `self_evo_propose_http_${response.status}${serverError ? `: ${serverError}` : ''}`,
        );
      }

      const accepted = body?.['accepted'] === true;
      const runObj = asRecord(body?.['run']);
      const runId = typeof runObj?.['runId'] === 'string' ? runObj['runId'] : null;
      const reason = typeof body?.['reason'] === 'string' ? body['reason'].slice(0, 300) : null;
      results.push({
        metricKey: proposal.trigger.metricKey ?? null,
        httpStatus: response.status,
        accepted,
        runId,
        reason,
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export interface DigestCliArgs {
  readonly days: number;
  readonly traceDir: string;
  readonly outDir: string;
  readonly endDate: string;
  readonly baselinePath: string;
  readonly propose: boolean;
  readonly brainUrl: string;
  readonly internalToken: string | null;
  readonly timeoutMs: number;
  readonly help: boolean;
}

function resolveFromRoot(target: string): string {
  return path.isAbsolute(target) ? path.normalize(target) : path.resolve(REPO_ROOT, target);
}

function defaultDataRoot(env: NodeJS.ProcessEnv): string {
  const explicit = env.NEEKO_DATA_DIR?.trim();
  return explicit ? resolveFromRoot(explicit) : path.join(REPO_ROOT, 'data');
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${flag} value: ${raw} (expected positive integer)`);
  }
  return value;
}

export function parseDigestCliArgs(
  argv: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly now?: Date } = {},
): DigestCliArgs {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const dataRoot = defaultDataRoot(env);
  const defaultTraceDir = env.NEEKO_TRACE_DIR?.trim()
    ? resolveFromRoot(env.NEEKO_TRACE_DIR.trim())
    : path.join(dataRoot, 'traces');
  const defaultOutDir = env.NEEKO_TELEMETRY_DIGEST_DIR?.trim()
    ? resolveFromRoot(env.NEEKO_TELEMETRY_DIGEST_DIR.trim())
    : path.join(dataRoot, 'telemetry-digest');

  let days = DEFAULT_WINDOW_DAYS;
  let traceDir = defaultTraceDir;
  let outDir = defaultOutDir;
  let endDate = now.toISOString().slice(0, 10);
  let baselinePath = path.join(REPO_ROOT, 'tests', 'eval', 'baselines', 'main.json');
  let propose = false;
  let brainUrl = env.NEEKO_BRAIN_URL?.trim() || 'http://127.0.0.1:4101';
  let internalToken: string | null = null;
  let timeoutMs = 10_000;
  let help = false;

  if (argv.includes('--help') || argv.includes('-h')) {
    help = true;
  }

  const takeValue = (flag: string, inline: string | undefined, index: number): { value: string; nextIndex: number } => {
    if (inline !== undefined) return { value: inline, nextIndex: index };
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return { value: next, nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--') continue;
    if (arg === '--propose') {
      propose = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (!arg.startsWith('-')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);

    switch (flag) {
      case '--days': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        days = parsePositiveInt(res.value, '--days');
        break;
      }
      case '--trace-dir': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        traceDir = resolveFromRoot(res.value);
        break;
      }
      case '--out-dir':
      case '--output-dir': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        outDir = resolveFromRoot(res.value);
        break;
      }
      case '--date':
      case '--end-date': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        if (!isValidIsoDateString(res.value)) {
          throw new Error(`Invalid date (expected YYYY-MM-DD): ${res.value}`);
        }
        endDate = res.value;
        break;
      }
      case '--baseline': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        baselinePath = resolveFromRoot(res.value);
        break;
      }
      case '--brain-url': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        brainUrl = res.value.trim();
        if (brainUrl.length === 0) throw new Error('--brain-url must not be empty');
        break;
      }
      case '--internal-token': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        internalToken = res.value.trim();
        break;
      }
      case '--timeout-ms': {
        const res = takeValue(flag, inline, i);
        i = res.nextIndex;
        timeoutMs = parsePositiveInt(res.value, '--timeout-ms');
        break;
      }
      default:
        throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  return {
    days,
    traceDir,
    outDir,
    endDate,
    baselinePath,
    propose,
    brainUrl,
    internalToken,
    timeoutMs,
    help,
  };
}

export function resolveDigestOwnerToken(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const resolved =
    env.NEEKO_OWNER_TOKEN?.trim() || env.NEEKO_OWNER_ACCESS_TOKEN?.trim() || '';
  if (resolved.length > 0) return resolved;
  if ((env.NODE_ENV ?? '').trim() === 'production') {
    throw new Error('NEEKO_OWNER_TOKEN is required for --propose in production');
  }
  return undefined;
}

export function resolveDigestInternalToken(
  args: DigestCliArgs,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = args.internalToken && args.internalToken.trim().length > 0
    ? args.internalToken.trim()
    : env.NEEKO_INTERNAL_TOKEN?.trim();
  if (explicit && explicit.length > 0) return explicit;
  if ((env.NODE_ENV ?? '').trim() === 'production') {
    throw new Error('NEEKO_INTERNAL_TOKEN is required for --propose in production');
  }
  // Matches Brain's local-dev token so local owner runs work without config.
  return 'neeko-local-dev-internal-token';
}

export async function writeDigestAtomically(
  outDir: string,
  endDate: string,
  digest: TelemetryDigest,
): Promise<string> {
  await fsp.mkdir(outDir, { recursive: true });
  const finalPath = path.join(outDir, `${endDate}.json`);
  const tmpPath = `${finalPath}.tmp.${process.pid}.${Date.now()}`;
  await fsp.writeFile(tmpPath, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
  await fsp.rename(tmpPath, finalPath);
  return finalPath;
}

export interface DigestCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: Date;
  readonly fetchImpl?: typeof fetch;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

export interface DigestCliResult {
  readonly args: DigestCliArgs;
  readonly digest: TelemetryDigest | null;
  readonly outputPath: string | null;
  readonly proposals: readonly SelfEvoProposalRequest[];
  readonly proposalResponses: readonly SelfEvoProposalSubmitResult[];
}

const USAGE_TEXT = [
  'Usage: pnpm telemetry:digest [--days=7] [--date=YYYY-MM-DD] [--trace-dir=DIR] [--out-dir=DIR]',
  '       [--baseline=FILE] [--propose] [--brain-url=URL] [--internal-token=TOKEN] [--timeout-ms=10000]',
].join('\n');

export async function runDigestCli(
  argv: readonly string[],
  deps: DigestCliDeps = {},
): Promise<DigestCliResult> {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const args = parseDigestCliArgs(argv, { env, ...(deps.now ? { now: deps.now } : {}) });
  if (args.help) {
    stdout(USAGE_TEXT);
    return {
      args,
      digest: null,
      outputPath: null,
      proposals: [],
      proposalResponses: [],
    };
  }

  const baseline = loadBaselineSnapshotSync(args.baselinePath);
  const digest = await digestTraces({
    traceDir: args.traceDir,
    days: args.days,
    endDate: args.endDate,
    baseline,
  });
  const outputPath = await writeDigestAtomically(args.outDir, args.endDate, digest);

  stdout(
    `[telemetry-digest] wrote ${outputPath} files=${digest.window.files_scanned} ` +
      `spans=${digest.window.spans_ingested} ignored=${digest.window.spans_ignored} ` +
      `parse_errors=${digest.window.parse_errors}`,
  );

  let proposals: SelfEvoProposalRequest[] = [];
  let proposalResponses: SelfEvoProposalSubmitResult[] = [];

  if (args.propose) {
    proposals = buildSelfEvoProposalsFromDigest(digest);
    if (proposals.length === 0) {
      stdout('[telemetry-digest] propose: no eligible proposals');
    } else {
      const internalToken = resolveDigestInternalToken(args, env);
      const ownerToken = resolveDigestOwnerToken(env);
      proposalResponses = await submitSelfEvoProposals({
        brainUrl: args.brainUrl,
        internalToken,
        ...(ownerToken !== undefined ? { ownerToken } : {}),
        proposals,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        timeoutMs: args.timeoutMs,
      });
      for (const response of proposalResponses) {
        stdout(
          `[telemetry-digest] propose metric=${response.metricKey ?? 'unknown'} ` +
            `status=${response.httpStatus} accepted=${String(response.accepted)} ` +
            `run=${response.runId ?? '-'}`,
        );
      }
    }
  }

  return { args, digest, outputPath, proposals, proposalResponses };
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runDigestCli(process.argv.slice(2))
    .then((result) => {
      const rejected = result.proposalResponses.some((response) => !response.accepted);
      if (rejected) process.exitCode = 1;
    })
    .catch((err: unknown) => {
      console.error(
        '[telemetry-digest] fatal:',
        err instanceof Error ? err.message : String(err),
      );
      process.exitCode = 1;
    });
}
