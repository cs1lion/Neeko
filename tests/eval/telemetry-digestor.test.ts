import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../../apps/brain/src/brain-store.js';
import type { GovernedBrain } from '../../apps/brain/src/governed-brain.js';
import { BrainHttpServer } from '../../apps/brain/src/http-server.js';
import {
  assertSelfEvoDiffAllowed,
  classifySelfEvoTier,
  evaluateTaintFirewall,
} from '../../apps/brain/src/self-evo-guard.js';
import {
  SelfEvoOrchestrator,
  type SelfEvoExecutionPort,
  type SelfEvoOpenPrRequest,
  type SelfEvoOpenPrResult,
  type SelfEvoPrPort,
  type SelfEvoStartDevRequest,
  type SelfEvoStartDevResult,
} from '../../apps/brain/src/self-evo-orchestrator.js';
import {
  createFixedClock,
  SelfEvoTriggerInputSchema,
} from '../../packages/protocol/src/index.js';
import {
  buildSelfEvoProposalsFromDigest,
  DEFAULT_FAST_CONFIDENCE_THRESHOLD,
  digestTraces,
  loadBaselineSnapshotSync,
  parseDigestCliArgs,
  resolveDigestInternalToken,
  resolveDigestOwnerToken,
  runDigestCli,
  sanitizeSpanForDigest,
  submitSelfEvoProposals,
  TelemetryDigestor,
  VENDOR_SPEECH_RATES_CPS,
  type SelfEvoProposalRequest,
  type TelemetryDigest,
} from '../../scripts/digest-telemetry.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASELINE_PATH = path.join(REPO_ROOT, 'tests', 'eval', 'baselines', 'main.json');
const FIXTURE_DATE = '2026-12-14';

const SENSITIVE = {
  prompt: 'SENSITIVE_PROMPT_PROSE_ALPHA_9f3a 主人的私密日记：今天去了医院',
  completion: 'SENSITIVE_COMPLETION_PROSE_BETA_7c2b secret reply text',
  tool: 'SENSITIVE_TOOL_RESULT_GAMMA_5d1e file:///private/notes.md',
  guardFlag: 'SENSITIVE_UNKNOWN_GUARD_FLAG_DELTA_3a7f',
  vendor: 'SENSITIVE_VENDOR_TEXT_EPSILON_8b1c',
  engine: 'SENSITIVE_ENGINE_TEXT_ZETA_2e6d',
  status: 'SENSITIVE_STATUS_MESSAGE_ETA_4f9a',
  event: 'SENSITIVE_EVENT_ATTR_THETA_6c0b',
  extra: 'SENSITIVE_TOP_LEVEL_IOTA_1d8e',
  mood: 'SENSITIVE_MOOD_TEXT_KAPPA_2b7d',
  malformed: 'SENSITIVE_MALFORMED_LINE_LAMBDA_7e3c',
} as const;

const ALL_SENSITIVE_TOKENS = Object.values(SENSITIVE);

function hexTrace(prefix: number): string {
  return prefix.toString(16).padStart(32, '0');
}

let autoTraceCounter = 900_000;

function makeSpan(input: {
  name: string;
  traceId?: string;
  durationMs?: number;
  attributes?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}): Record<string, unknown> {
  autoTraceCounter += 1;
  return {
    trace_id: input.traceId ?? hexTrace(autoTraceCounter),
    span_id: '0123456789abcdef',
    parent_span_id: null,
    service: 'neeko-gateway',
    name: input.name,
    kind: 'INTERNAL',
    start_ns: '1000000000',
    end_ns: '2000000000',
    duration_ms: input.durationMs ?? 1,
    status: { code: 'OK', message: SENSITIVE.status },
    attributes: {
      ...(input.attributes ?? {}),
    },
    events: [
      {
        name: 'exception',
        time_ns: '1500000000',
        attributes: { 'neeko.event.note': SENSITIVE.event },
      },
    ],
    ...(input.extra ?? {}),
  };
}

async function writeFixture(rootDir: string): Promise<{
  traceDir: string;
  baselinePath: string;
}> {
  const traceDir = path.join(rootDir, 'traces');
  await fsp.mkdir(traceDir, { recursive: true });
  const baselinePath = path.join(rootDir, 'baseline.json');
  await fsp.writeFile(
    baselinePath,
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: '2026-12-14T00:00:00.000Z',
      chaos: {},
      agent: {},
      memory: { fast_recall_p95_ms: 2.5 },
      sync: { avg_fast_decision_latency_ms: 1 },
      self_evo: {},
    }),
    'utf8',
  );

  const mainLines: string[] = [];
  const pushRecord = (record: Record<string, unknown>): void => {
    mainLines.push(JSON.stringify(record));
  };

  // --- 1. TTS drift minimax: 30 samples, drift 10..300ms ---
  for (let i = 0; i < 30; i += 1) {
    const attrs: Record<string, unknown> = {
      'neeko.embodiment.event_kind': 'segment_drift',
      'neeko.embodiment.segment_start_drift_ms': (i + 1) * 10,
      'neeko.embodiment.tts_vendor': 'minimax',
    };
    if (i === 0 || i === 1) attrs['neeko.embodiment.foley_played'] = true;
    if (i <= 4) attrs['neeko.embodiment.guard_flags'] = 'eye_vfx_mutex';
    else if (i <= 7) attrs['neeko.embodiment.guard_flags'] = 'combo_cooldown_degraded';
    else if (i === 8) {
      attrs['neeko.embodiment.guard_flags'] = `${SENSITIVE.guardFlag},eye_vfx_mutex`;
    }
    if (i >= 10 && i <= 13) attrs['neeko.embodiment.arbiter_flags'] = 'arbiter_off_duty_mutex';
    if (i >= 14 && i <= 15) attrs['neeko.embodiment.arbiter_flags'] = 'arbiter_channel_busy';
    if (i === 0) attrs['neeko.prompt.content'] = SENSITIVE.prompt;
    if (i === 1) attrs['neeko.completion.content'] = SENSITIVE.completion;
    if (i === 2) attrs['neeko.embodiment.mood'] = SENSITIVE.mood;
    if (i === 3) attrs['neeko.tool.result'] = SENSITIVE.tool;
    if (i === 4) {
      attrs['completion.content'] = SENSITIVE.completion;
      attrs['prompt.content'] = SENSITIVE.prompt;
    }
    pushRecord(
      makeSpan({
        name: 'neeko.embodiment.act',
        traceId: hexTrace(1000 + i),
        attributes: attrs,
        ...(i === 0 ? { extra: { rawPrompt: SENSITIVE.extra } } : {}),
      }),
    );
  }

  // --- 2. TTS drift fish: 29 samples (below N>=30 gate); first resolves vendor via trace ---
  const FISH_TRACE = 'f'.repeat(32);
  for (let i = 0; i < 29; i += 1) {
    const attrs: Record<string, unknown> = {
      'neeko.embodiment.event_kind': 'segment_drift',
      'neeko.embodiment.segment_start_drift_ms': 900,
    };
    if (i !== 0) attrs['neeko.embodiment.tts_vendor'] = 'fish';
    pushRecord(
      makeSpan({
        name: 'neeko.embodiment.act',
        traceId: i === 0 ? FISH_TRACE : hexTrace(2000 + i),
        attributes: attrs,
      }),
    );
  }

  // --- 3. Default vendor: 2 samples in main file + 1 in boundary file ---
  pushRecord(
    makeSpan({
      name: 'neeko.embodiment.act',
      traceId: hexTrace(3001),
      attributes: {
        'neeko.embodiment.segment_start_drift_ms': 5,
        'neeko.embodiment.tts_vendor': SENSITIVE.vendor,
      },
    }),
  );
  pushRecord(
    makeSpan({
      name: 'neeko.embodiment.act',
      traceId: hexTrace(3002),
      attributes: {
        'neeko.embodiment.segment_start_drift_ms': 7,
      },
    }),
  );

  // --- 4. Voice turns: 4 total, 2 narrated_false_done ---
  const voiceTurns: Array<Record<string, unknown>> = [
    makeSpan({
      name: 'neeko.voice.turn',
      traceId: FISH_TRACE,
      durationMs: 1000,
      attributes: {
        'neeko.voice.tts_vendor': 'fish',
        'neeko.voice.turn.end_reason': 'completed',
      },
    }),
    makeSpan({
      name: 'neeko.voice.turn',
      traceId: hexTrace(4002),
      durationMs: 1000,
      attributes: {
        'neeko.voice.turn.end_reason': 'completed',
        'neeko.voice.turn.narrated_false_done': true,
        'neeko.voice.turn.first_response_latency_ms': 100,
      },
    }),
    makeSpan({
      name: 'neeko.voice.turn',
      traceId: hexTrace(4003),
      durationMs: 1000,
      attributes: {
        'neeko.voice.turn.end_reason': 'error',
        'neeko.voice.turn.narrated_false_done': true,
        'neeko.voice.turn.first_response_latency_ms': 200,
      },
    }),
    makeSpan({
      name: 'neeko.voice.turn',
      traceId: hexTrace(4004),
      durationMs: 1000,
      attributes: {
        'neeko.voice.turn.end_reason': 'barge_in',
        'neeko.voice.turn.tool_call_latency_ms': 50,
      },
    }),
  ];
  for (const turn of voiceTurns) pushRecord(turn);

  // --- 5. Memory retrieve: 30 fast_clock + 10 escalated (fast_confidence=0.82) ---
  for (let i = 0; i < 30; i += 1) {
    pushRecord(
      makeSpan({
        name: 'neeko.memory.retrieve',
        traceId: hexTrace(5000 + i),
        durationMs: 1,
        attributes: {
          'neeko.memory.engine': 'fast_clock',
          'neeko.memory.confidence': 0.82,
          'neeko.memory.latency_ms': i + 5,
          'neeko.memory.evidence_count': 1,
          'neeko.memory.slots_selected': 1,
          ...(i === 0 ? { 'neeko.prompt.content': SENSITIVE.prompt } : {}),
        },
      }),
    );
  }
  for (let i = 0; i < 10; i += 1) {
    pushRecord(
      makeSpan({
        name: 'neeko.memory.retrieve',
        traceId: hexTrace(6000 + i),
        durationMs: 2,
        attributes: {
          'neeko.memory.engine': 'llm_escalated',
          'neeko.memory.confidence': 1,
          'neeko.memory.fast_confidence': 0.82,
          'neeko.memory.latency_ms': 80,
          'neeko.memory.evidence_count': 4,
          'neeko.memory.slots_selected': 2,
          ...(i === 0 ? { 'neeko.completion.content': SENSITIVE.completion } : {}),
        },
      }),
    );
  }

  // --- 6. gen_ai.chat: 30 fast decision spans + 2 mind_reasoner spans ---
  for (let i = 0; i < 30; i += 1) {
    pushRecord(
      makeSpan({
        name: 'gen_ai.chat',
        traceId: hexTrace(7000 + i),
        durationMs: 10,
        attributes: {
          'neeko.fast_decision.mode': 'http',
          ...(i === 0 ? { 'neeko.prompt.content': SENSITIVE.prompt } : {}),
        },
      }),
    );
  }
  pushRecord(
    makeSpan({
      name: 'gen_ai.chat',
      traceId: hexTrace(7100),
      durationMs: 50,
      attributes: {
        'neeko.brain.stage': 'mind_reasoner',
        'gen_ai.usage.input_tokens': 120,
        'gen_ai.usage.output_tokens': 45,
        'gen_ai.usage.cache_read_input_tokens': 64,
        'neeko.prompt.content': SENSITIVE.prompt,
        'neeko.completion.content': SENSITIVE.completion,
      },
    }),
  );
  pushRecord(
    makeSpan({
      name: 'gen_ai.chat',
      traceId: hexTrace(7101),
      durationMs: 70,
      attributes: {
        'neeko.brain.stage': 'mind_reasoner',
        'gen_ai.usage.input_tokens': 80,
        'gen_ai.usage.output_tokens': 25,
        'gen_ai.usage.cache_read_input_tokens': 16,
      },
    }),
  );

  // --- 7. Unknown span (ignored; must not leak) + malformed JSON line ---
  pushRecord(
    makeSpan({
      name: 'neeko.unknown.span',
      traceId: hexTrace(8000),
      attributes: {
        'neeko.prompt.content': SENSITIVE.prompt,
        'neeko.embodiment.guard_flags': `${SENSITIVE.guardFlag},eye_vfx_mutex`,
      },
    }),
  );
  mainLines.push(`{"broken": "${SENSITIVE.malformed}"`);

  await fsp.writeFile(
    path.join(traceDir, `${FIXTURE_DATE}-neeko-gateway.jsonl`),
    `${mainLines.join('\n')}\n`,
    'utf8',
  );

  // Boundary date (2026-12-08 is the first day of the 7-day window ending 2026-12-14)
  const boundarySpan = makeSpan({
    name: 'neeko.embodiment.act',
    traceId: hexTrace(9001),
    attributes: {
      'neeko.embodiment.segment_start_drift_ms': 11,
    },
  });
  await fsp.writeFile(
    path.join(traceDir, '2026-12-08-neeko-gateway.jsonl'),
    `${JSON.stringify(boundarySpan)}\n`,
    'utf8',
  );

  // Outside the 7-day window: must never be scanned (would otherwise add 30 minimax samples)
  const outsideLines: string[] = [];
  for (let i = 0; i < 30; i += 1) {
    outsideLines.push(
      JSON.stringify(
        makeSpan({
          name: 'neeko.embodiment.act',
          traceId: hexTrace(9500 + i),
          attributes: {
            'neeko.embodiment.segment_start_drift_ms': 9999,
            'neeko.embodiment.tts_vendor': 'minimax',
            'neeko.prompt.content': SENSITIVE.prompt,
          },
        }),
      ),
    );
  }
  await fsp.writeFile(
    path.join(traceDir, '2026-12-01-neeko-gateway.jsonl'),
    `${outsideLines.join('\n')}\n`,
    'utf8',
  );

  return { traceDir, baselinePath };
}

function assertNoSensitiveLeak(serialized: string): void {
  for (const token of ALL_SENSITIVE_TOKENS) {
    expect(serialized, `sensitive token leaked: ${token.slice(0, 24)}`).not.toContain(token);
  }
  expect(serialized).not.toContain('主人的私密日记');
  expect(serialized).not.toContain('prompt.content');
  expect(serialized).not.toContain('completion.content');
}

class NoopPorts implements SelfEvoExecutionPort, SelfEvoPrPort {
  public readonly executionRequests: SelfEvoStartDevRequest[] = [];
  public readonly prRequests: SelfEvoOpenPrRequest[] = [];

  public async startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult> {
    this.executionRequests.push(req);
    return {
      jobId: `job_${req.runId}`,
      worktreePath: `/tmp/worktrees/${req.runId}`,
      branchName: req.branchName,
    };
  }

  public async openPullRequest(req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult> {
    this.prRequests.push(req);
    return {
      prNumber: 101,
      prUrl: 'https://github.com/cs1lion/Neeko/pull/101',
    };
  }
}

describe('M5.1 — offline TelemetryDigestor', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  async function setupFixture(): Promise<{
    rootDir: string;
    traceDir: string;
    baselinePath: string;
    digest: TelemetryDigest;
  }> {
    const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-digest-test-'));
    tempDirs.push(rootDir);
    const { traceDir, baselinePath } = await writeFixture(rootDir);
    const baseline = loadBaselineSnapshotSync(baselinePath);
    const digest = await digestTraces({
      traceDir,
      days: 7,
      endDate: FIXTURE_DATE,
      baseline,
    });
    return { rootDir, traceDir, baselinePath, digest };
  }

  it('sanitizes at parse entry: drops prompt/completion content and all non-numeric free text', () => {
    const sanitized = sanitizeSpanForDigest(
      makeSpan({
        name: 'neeko.memory.retrieve',
        durationMs: 12,
        attributes: {
          'neeko.memory.engine': SENSITIVE.engine,
          'neeko.memory.confidence': 0.82,
          'neeko.memory.latency_ms': 3,
          'neeko.prompt.content': SENSITIVE.prompt,
          'neeko.completion.content': SENSITIVE.completion,
          'prompt.content': SENSITIVE.prompt,
          'completion.content': SENSITIVE.completion,
          'neeko.memory.director_note': SENSITIVE.completion,
          'neeko.embodiment.guard_flags': `${SENSITIVE.guardFlag},eye_vfx_mutex`,
          'neeko.embodiment.tts_vendor': SENSITIVE.vendor,
        },
        extra: { freeText: SENSITIVE.extra },
      }),
    );

    expect(sanitized).not.toBeNull();
    expect(sanitized?.name).toBe('neeko.memory.retrieve');
    expect(sanitized?.durationMs).toBe(12);
    expect(sanitized?.numeric.memoryConfidence).toBe(0.82);
    expect(sanitized?.numeric.memoryLatencyMs).toBe(3);
    expect(sanitized?.engine).toBe('unknown');
    expect(sanitized?.vendor).toBe('default');
    expect(sanitized?.guardFlags).toEqual(['eye_vfx_mutex']);
    expect(sanitized?.unknownGuardFlagCount).toBe(1);
    const serialized = JSON.stringify(sanitized);
    assertNoSensitiveLeak(serialized);
    expect(serialized).not.toContain('director_note');
    expect(serialized).not.toContain('rawPrompt');
  });

  it('produces exact numeric aggregations and zero raw text leakage in the digest file', async () => {
    const { rootDir, traceDir, baselinePath, digest } = await setupFixture();

    // Window / streaming counters: old 2026-12-01 file excluded; 2026-12-08 boundary included.
    expect(digest.window).toEqual({
      days: 7,
      start_date: '2026-12-08',
      end_date: '2026-12-14',
      files_scanned: 2,
      lines_scanned: 140,
      parse_errors: 1,
      spans_ingested: 138,
      spans_ignored: 1,
      sample_size_gate: 30,
    });

    // Span counts
    expect(digest.spans['neeko.embodiment.act'].count).toBe(62);
    expect(digest.spans['neeko.embodiment.act'].segment_drift_count).toBe(62);
    expect(digest.spans['neeko.embodiment.act'].foley_played_count).toBe(2);
    expect(digest.spans['neeko.voice.turn'].count).toBe(4);
    expect(digest.spans['neeko.voice.turn'].narrated_false_done_count).toBe(2);
    expect(digest.spans['neeko.voice.turn'].narrated_false_done_rate).toBe(0.5);
    expect(digest.spans['neeko.voice.turn'].first_response_latency_ms).toMatchObject({
      count: 2,
      sum: 300,
      mean: 150,
      median: 150,
      p90: 200,
    });
    expect(digest.spans['neeko.voice.turn'].tool_call_latency_ms).toMatchObject({
      count: 1,
      sum: 50,
    });
    expect(digest.spans['neeko.memory.retrieve'].count).toBe(40);
    expect(digest.spans['neeko.memory.retrieve'].latency_ms).toMatchObject({
      count: 40,
      sum: 1385,
      mean: 34.625,
      median: 24.5,
      p90: 80,
      p95: 80,
    });
    expect(digest.spans['neeko.memory.retrieve'].confidence).toMatchObject({
      count: 40,
      sum: 34.6,
      min: 0.82,
      max: 1,
      mean: 0.865,
      median: 0.82,
      p90: 1,
    });
    expect(digest.spans['neeko.memory.retrieve'].fast_confidence).toMatchObject({
      count: 10,
      sum: 8.2,
      mean: 0.82,
      median: 0.82,
    });
    expect(digest.spans['neeko.memory.retrieve'].slots_selected).toMatchObject({
      count: 40,
      sum: 50,
      mean: 1.25,
    });
    expect(digest.spans['neeko.memory.retrieve'].evidence_count).toMatchObject({
      count: 40,
      sum: 70,
      mean: 1.75,
    });
    expect(digest.spans['neeko.memory.retrieve'].engine_counts).toEqual({
      fast_clock: 30,
      llm_escalated: 10,
      unknown: 0,
    });
    expect(digest.spans['neeko.memory.retrieve'].fast_recall_p95_ms).toBe(33);
    expect(digest.spans['gen_ai.chat'].count).toBe(32);
    expect(digest.spans['gen_ai.chat'].duration_ms).toMatchObject({
      count: 32,
      sum: 420,
      mean: 13.125,
      median: 10,
      p90: 10,
      p95: 50,
    });
    expect(digest.spans['gen_ai.chat'].input_tokens).toMatchObject({
      count: 2,
      sum: 200,
      mean: 100,
      min: 80,
      max: 120,
      median: 100,
      p90: 120,
    });
    expect(digest.spans['gen_ai.chat'].output_tokens).toMatchObject({
      count: 2,
      sum: 70,
      mean: 35,
    });
    expect(digest.spans['gen_ai.chat'].cache_read_input_tokens).toMatchObject({
      count: 2,
      sum: 80,
      mean: 40,
    });
    expect(digest.spans['gen_ai.chat'].stage_counts).toMatchObject({
      mind_reasoner: 2,
      fast_decision: 30,
      dreaming: 0,
      persona: 0,
      voice_turn: 0,
      voice_summary: 0,
      other: 0,
    });
    expect(digest.spans['gen_ai.chat'].fast_decision_count).toBe(30);
    expect(digest.spans['gen_ai.chat'].avg_fast_decision_latency_ms).toBe(10);

    // TTS vendor calibration: minimax N=30 exceeds tolerance -> suggestion; fish N=29 gated.
    expect(VENDOR_SPEECH_RATES_CPS).toEqual({ minimax: 4.6, fish: 5.1, default: 4.4 });
    const minimax = digest.tts_drift.minimax;
    expect(minimax).toMatchObject({
      sample_count: 30,
      median_ms: 155,
      p90_ms: 270,
      p90_abs_ms: 270,
      mean_ms: 155,
      current_cps: 4.6,
      suggested_cps: 4.24,
      delta_cps: -0.36,
      tolerance_median_ms: 100,
      tolerance_p90_ms: 250,
      sample_gate_passed: true,
      tolerance_exceeded: true,
      recommended: true,
    });

    const fish = digest.tts_drift.fish;
    expect(fish).toMatchObject({
      sample_count: 29,
      median_ms: 900,
      p90_ms: 900,
      p90_abs_ms: 900,
      mean_ms: 900,
      current_cps: 5.1,
      suggested_cps: null,
      delta_cps: null,
      sample_gate_passed: false,
      tolerance_exceeded: true,
      recommended: false,
    });

    const defaultVendor = digest.tts_drift.default;
    expect(defaultVendor).toMatchObject({
      sample_count: 3,
      median_ms: 7,
      p90_ms: 11,
      p90_abs_ms: 11,
      mean_ms: 7.6667,
      current_cps: 4.4,
      suggested_cps: null,
      sample_gate_passed: false,
      tolerance_exceeded: false,
      recommended: false,
    });

    // Memory confidence buckets + escalation benefit + threshold calibration
    expect(digest.memory_confidence).toMatchObject({
      sample_count: 40,
      fast_confidence_used_count: 10,
      current_threshold: DEFAULT_FAST_CONFIDENCE_THRESHOLD,
      threshold_tolerance: 0.05,
      sample_gate_passed: true,
      tolerance_exceeded: true,
      recommended: true,
      suggested_threshold: 0.9,
      fast_count: 30,
      escalated_count: 10,
      unknown_engine_count: 0,
      escalation_rate: 0.25,
      avg_fast_latency_ms: 19.5,
      avg_escalated_latency_ms: 80,
      evidence_gain_escalated_vs_fast: 3,
    });
    const bucket = digest.memory_confidence.buckets.find(
      (item) => item.lower === 0.8 && item.upper === 0.9,
    );
    expect(bucket).toMatchObject({
      count: 40,
      fast_count: 30,
      escalated_count: 10,
      unknown_engine_count: 0,
      escalation_rate: 0.25,
      avg_confidence: 0.82,
      median_latency_ms: 24.5,
      p90_latency_ms: 80,
      avg_evidence_count: 1.75,
      avg_slots_selected: 1.25,
      evidence_sample_count: 40,
      escalation_benefit_sample_count: 0,
      avg_escalation_benefit: 0,
      evidence_gain_escalated_vs_fast: 3,
      latency_cost_escalated_vs_fast_ms: 60.5,
      escalation_benefit_score: 3,
    });
    expect(digest.memory_confidence.buckets).toHaveLength(8);

    // Top frequency lists: only allow-listed flags; unknown flag text is never emitted.
    expect(digest.top_frequency.guard_flags).toEqual({
      total_occurrences: 9,
      unknown_occurrences: 1,
      top: [
        { value: 'eye_vfx_mutex', count: 6 },
        { value: 'combo_cooldown_degraded', count: 3 },
      ],
    });
    expect(digest.top_frequency.arbiter_flags).toEqual({
      total_occurrences: 6,
      unknown_occurrences: 0,
      top: [
        { value: 'arbiter_off_duty_mutex', count: 4 },
        { value: 'arbiter_channel_busy', count: 2 },
      ],
    });
    expect(digest.top_frequency.narrated_false_done).toEqual({
      total: 2,
      rate: 0.5,
      top: [
        { value: 'completed', count: 1 },
        { value: 'error', count: 1 },
      ],
    });

    // Baseline ratchet evaluation against main.json-shaped baseline
    expect(digest.baseline_ratchet['memory.fast_recall_p95_ms']).toEqual({
      sample_count: 30,
      sample_gate_passed: true,
      actual: 33,
      baseline: 2.5,
      tolerance: 1.5,
      direction_code: -1,
      threshold: 4,
      exceeded: true,
      eligible: true,
    });
    expect(digest.baseline_ratchet['sync.avg_fast_decision_latency_ms']).toEqual({
      sample_count: 30,
      sample_gate_passed: true,
      actual: 10,
      baseline: 1,
      tolerance: 2,
      direction_code: -1,
      threshold: 3,
      exceeded: true,
      eligible: true,
    });

    // Digest JSON file written by CLI is also leak-free
    const outDir = path.join(rootDir, 'telemetry-digest');
    const stdout: string[] = [];
    const fetchCalls: unknown[] = [];
    const result = await runDigestCli(
      [
        '--trace-dir',
        traceDir,
        '--out-dir',
        outDir,
        '--date',
        FIXTURE_DATE,
        '--baseline',
        baselinePath,
      ],
      {
        fetchImpl: (async (...args: unknown[]) => {
          fetchCalls.push(args);
          throw new Error('fetch must not be called without --propose');
        }) as typeof fetch,
        stdout: (line) => stdout.push(line),
      },
    );
    expect(fetchCalls).toHaveLength(0);
    expect(result.proposals).toHaveLength(0);
    expect(result.outputPath).toBe(path.join(outDir, `${FIXTURE_DATE}.json`));
    const rawDigest = await fsp.readFile(result.outputPath!, 'utf8');
    assertNoSensitiveLeak(rawDigest);
    expect(JSON.parse(rawDigest) as TelemetryDigest).toEqual(digest);
    expect(stdout.join('\n')).not.toContain('SENSITIVE');
  });

  it('enforces N>=30 gating and tolerance bands before suggesting changes', async () => {
    const baseline = loadBaselineSnapshotSync(BASELINE_PATH);
    expect(baseline?.memory?.['fast_recall_p95_ms']).toBe(2.5);
    expect(baseline?.sync?.['avg_fast_decision_latency_ms']).toBe(1);

    // 1) Confidence threshold: 29 samples show signal but N<30 -> no suggestion
    const underGate = new TelemetryDigestor();
    for (let i = 0; i < 19; i += 1) {
      underGate.ingestSpanRecord(
        makeSpan({
          name: 'neeko.memory.retrieve',
          attributes: {
            'neeko.memory.engine': 'fast_clock',
            'neeko.memory.confidence': 0.82,
            'neeko.memory.latency_ms': i + 5,
            'neeko.memory.evidence_count': 1,
            'neeko.memory.slots_selected': 1,
          },
        }),
      );
    }
    for (let i = 0; i < 10; i += 1) {
      underGate.ingestSpanRecord(
        makeSpan({
          name: 'neeko.memory.retrieve',
          attributes: {
            'neeko.memory.engine': 'llm_escalated',
            'neeko.memory.confidence': 1,
            'neeko.memory.fast_confidence': 0.82,
            'neeko.memory.latency_ms': 80,
            'neeko.memory.evidence_count': 4,
            'neeko.memory.slots_selected': 2,
          },
        }),
      );
    }
    const underDigest = underGate.finalize({
      days: 7,
      startDate: '2026-12-08',
      endDate: '2026-12-14',
      baseline,
    });
    expect(underDigest.memory_confidence.sample_count).toBe(29);
    expect(underDigest.memory_confidence.tolerance_exceeded).toBe(true);
    expect(underDigest.memory_confidence.sample_gate_passed).toBe(false);
    expect(underDigest.memory_confidence.recommended).toBe(false);
    expect(underDigest.memory_confidence.suggested_threshold).toBeNull();
    expect(underDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.eligible).toBe(false);
    expect(buildSelfEvoProposalsFromDigest(underDigest)).toHaveLength(0);

    // 2) Ratchet tolerance boundary: actual == baseline + tolerance is NOT exceeded
    const atBand = new TelemetryDigestor();
    const overBand = new TelemetryDigestor();
    for (let i = 0; i < 30; i += 1) {
      const attrs = {
        'neeko.memory.engine': 'fast_clock',
        'neeko.memory.confidence': 0.82,
        'neeko.memory.latency_ms': 4,
        'neeko.memory.evidence_count': 1,
        'neeko.memory.slots_selected': 1,
      };
      atBand.ingestSpanRecord(makeSpan({ name: 'neeko.memory.retrieve', attributes: attrs }));
      overBand.ingestSpanRecord(
        makeSpan({
          name: 'neeko.memory.retrieve',
          attributes: { ...attrs, 'neeko.memory.latency_ms': 4.1 },
        }),
      );
    }
    const atDigest = atBand.finalize({
      days: 7,
      startDate: '2026-12-08',
      endDate: '2026-12-14',
      baseline,
    });
    const overDigest = overBand.finalize({
      days: 7,
      startDate: '2026-12-08',
      endDate: '2026-12-14',
      baseline,
    });
    expect(atDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.actual).toBe(4);
    expect(atDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.exceeded).toBe(false);
    expect(atDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.eligible).toBe(false);
    expect(overDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.actual).toBe(4.1);
    expect(overDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.exceeded).toBe(true);
    expect(overDigest.baseline_ratchet['memory.fast_recall_p95_ms']?.eligible).toBe(true);
  });

  it('builds legal Self-Evo proposal payloads and submits only on explicit --propose', async () => {
    const { rootDir, traceDir, baselinePath, digest } = await setupFixture();
    expect(digest.tts_drift.minimax.recommended).toBe(true);
    expect(digest.memory_confidence.recommended).toBe(true);

    const proposals = buildSelfEvoProposalsFromDigest(digest);
    expect(proposals.map((p) => p.trigger.metricKey).sort()).toEqual([
      'memory.fast_confidence_threshold',
      'memory.fast_recall_p95_ms',
      'sync.avg_fast_decision_latency_ms',
      'tts.speech_rate_cps.minimax',
    ]);

    for (const proposal of proposals) {
      const parsedTrigger = SelfEvoTriggerInputSchema.parse(proposal.trigger);
      expect(parsedTrigger).toMatchObject({
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: false,
        anonymized: true,
      });
      expect(parsedTrigger.metricKey).toBe(proposal.trigger.metricKey);
      expect(evaluateTaintFirewall(parsedTrigger).allowed).toBe(true);
      expect(classifySelfEvoTier(proposal.targetPaths)).toBe('L2');
      expect(
        assertSelfEvoDiffAllowed(proposal.targetPaths, 'L2', proposal.targetPaths).allowed,
      ).toBe(true);
      expect(proposal.title.length).toBeGreaterThan(0);
      expect(proposal.summary.length).toBeGreaterThan(0);
      expect(proposal.targetPaths.length).toBeGreaterThan(0);
      assertNoSensitiveLeak(JSON.stringify(proposal));
    }

    // Mocked HTTP submission: verify exact endpoint + x-neeko-internal-token + no start/open-pr calls.
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(
        JSON.stringify({ accepted: true, run: { runId: `evo_mock_${calls.length}` } }),
        { status: 202, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const outDir = path.join(rootDir, 'proposed-digest');
    const cliResult = await runDigestCli(
      [
        `--trace-dir=${traceDir}`,
        `--out-dir=${outDir}`,
        `--date=${FIXTURE_DATE}`,
        `--baseline=${baselinePath}`,
        '--propose',
        '--brain-url=http://brain.test',
        '--internal-token=test-internal-token',
      ],
      {
        fetchImpl: mockFetch,
        stdout: () => {},
        env: { NEEKO_OWNER_TOKEN: 'test-owner-token' },
      },
    );
    expect(cliResult.proposals).toHaveLength(4);
    expect(cliResult.proposalResponses).toHaveLength(4);
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call.url).toBe('http://brain.test/internal/self-evo/propose');
      expect(call.init.method).toBe('POST');
      const headers = call.init.headers as Record<string, string>;
      expect(headers['x-neeko-internal-token']).toBe('test-internal-token');
      expect(headers['x-neeko-owner-token']).toBe('test-owner-token');
      expect(headers['content-type']).toBe('application/json');
      const body = JSON.parse(String(call.init.body)) as {
        trigger: Record<string, unknown>;
        title: string;
        summary: string;
        targetPaths: string[];
      };
      expect(body.trigger.source).toBe('telemetry_aggregate');
      expect(body.trigger.trustLevel).toBeUndefined();
      expect(body.trigger.tainted).toBeUndefined();
      expect(body.trigger.anonymized).toBeUndefined();
      expect(typeof body.trigger.summary).toBe('string');
      expect(typeof body.trigger.metricKey).toBe('string');
      assertNoSensitiveLeak(JSON.stringify(body));
    }

    // Client-side fail-closed: tampered / tainted / L4 proposals are never POSTed.
    const validProposal = proposals[0]!;
    let localFetchCalls = 0;
    const neverFetch = (async () => {
      localFetchCalls += 1;
      throw new Error('should not fetch');
    }) as typeof fetch;
    for (const tampered of [
      { ...validProposal, trigger: { ...validProposal.trigger, tainted: true } },
      { ...validProposal, trigger: { ...validProposal.trigger, trustLevel: 'owner_trusted' as const } },
      { ...validProposal, trigger: { ...validProposal.trigger, anonymized: false } },
      { ...validProposal, targetPaths: ['apps/gateway/src/owner-auth.ts'] },
    ]) {
      await expect(
        submitSelfEvoProposals({
          brainUrl: 'http://brain.test',
          internalToken: 'test-internal-token',
          proposals: [tampered],
          fetchImpl: neverFetch,
        }),
      ).rejects.toThrow(/self_evo_propose_rejects_/);
    }
    expect(localFetchCalls).toBe(0);
  });

  it('parses env/config flags and fails closed for production token resolution', () => {
    const parsed = parseDigestCliArgs(
      [
        '--days=14',
        '--date=2026-12-14',
        '--trace-dir',
        'traces',
        '--out-dir=digests',
        '--baseline=base.json',
        '--propose',
        '--brain-url',
        'http://127.0.0.1:4999',
        '--timeout-ms=2500',
      ],
      { env: { NEEKO_DATA_DIR: 'data/neeko' }, now: new Date('2026-12-14T00:00:00.000Z') },
    );
    expect(parsed).toMatchObject({
      days: 14,
      endDate: '2026-12-14',
      propose: true,
      brainUrl: 'http://127.0.0.1:4999',
      timeoutMs: 2500,
    });
    expect(parsed.traceDir).toBe(path.resolve(REPO_ROOT, 'traces'));
    expect(parsed.outDir).toBe(path.resolve(REPO_ROOT, 'digests'));

    expect(
      resolveDigestInternalToken(
        { ...parsed, internalToken: null },
        { NEEKO_INTERNAL_TOKEN: 'env-token' },
      ),
    ).toBe('env-token');
    expect(
      resolveDigestInternalToken(
        { ...parsed, internalToken: 'cli-token' },
        { NEEKO_INTERNAL_TOKEN: 'env-token' },
      ),
    ).toBe('cli-token');
    expect(() =>
      resolveDigestInternalToken({ ...parsed, internalToken: null }, { NODE_ENV: 'production' }),
    ).toThrow(/NEEKO_INTERNAL_TOKEN/);
    expect(resolveDigestOwnerToken({ NEEKO_OWNER_TOKEN: 'owner-token-new' })).toBe(
      'owner-token-new',
    );
    expect(
      resolveDigestOwnerToken({ NEEKO_OWNER_ACCESS_TOKEN: 'owner-token-legacy' }),
    ).toBe('owner-token-legacy');
    expect(resolveDigestOwnerToken({})).toBeUndefined();
    expect(() => resolveDigestOwnerToken({ NODE_ENV: 'production' })).toThrow(
      /NEEKO_OWNER_TOKEN/,
    );
    expect(() => parseDigestCliArgs(['--days=0'])).toThrow(/positive integer/);
    expect(() => parseDigestCliArgs(['--date=2026-99-99'])).toThrow(/Invalid date/);
    expect(() => parseDigestCliArgs(['--unknown-flag'])).toThrow(/Unknown CLI flag/);
  });

  it('verifies real Brain HTTP flow: L1 isolated worktree + 5/5 gates PR, L3 DeferredApproval stop, L4 owner-auth hard block', async () => {
    const clock = createFixedClock('2026-12-14T11:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);
    const ports = new NoopPorts();
    const orchestrator = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort: ports,
      prPort: ports,
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 2_000_000,
        dailyMaxUsdMicros: 10_000_000,
        maxConcurrentSelfDev: 1,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });
    const TOKEN = 'digest-http-owner-token';
    const OWNER_TOKEN = 'digest-http-owner-credential-0123456789';
    const server = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken: TOKEN,
      ownerToken: OWNER_TOKEN,
      host: '127.0.0.1',
      port: 0,
      selfEvo: orchestrator,
    });
    const addr = await server.start();
    // T2: propose wire payload only carries source/summary/metricKey; Brain derives trust fields.
    const legalTrigger = {
      source: 'telemetry_aggregate',
      summary:
        'Aggregated telemetry exceeded baseline ratchet memory.fast_recall_p95_ms: actual=33 baseline=2.5 tolerance=1.5 sample_count=30.',
      metricKey: 'memory.fast_recall_p95_ms',
    };
    const post = async (
      pathname: string,
      body: unknown,
      opts: { readonly ownerToken?: string | null } = {},
    ): Promise<{ status: number; json: Record<string, unknown> }> => {
      const ownerHeader: Record<string, string> =
        opts.ownerToken === null ? {} : { 'x-neeko-owner-token': opts.ownerToken ?? OWNER_TOKEN };
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-neeko-internal-token': TOKEN,
        ...ownerHeader,
      };
      const res = await fetch(`${addr.url}${pathname}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as Record<string, unknown>;
      return { status: res.status, json };
    };

    try {
      // L4 owner-auth.ts hard block through the HTTP propose route.
      const l4 = await post('/internal/self-evo/propose', {
        trigger: legalTrigger,
        title: 'Attempt L4 owner-auth edit',
        summary: 'Must be hard-blocked',
        targetPaths: ['apps/gateway/src/owner-auth.ts'],
      });
      expect(l4.status).toBe(200);
      expect(l4.json['accepted']).toBe(false);
      expect(l4.json['reason']).toBe('l4_immutable_security_core_blocked');

      // Missing owner credential is rejected before the self-evo route runs.
      const noOwner = await post(
        '/internal/self-evo/propose',
        {
          trigger: legalTrigger,
          title: 'No owner credential',
          summary: 'Must be rejected',
          targetPaths: ['docs/CURRENT_STATE.md'],
        },
        { ownerToken: null },
      );
      expect(noOwner.status).toBe(401);

      // T2: caller self-reported trust fields and non-allowlisted sources are rejected by .strict().
      for (const forgedTrigger of [
        { ...legalTrigger, trustLevel: 'system_aggregate' },
        { ...legalTrigger, tainted: true },
        { ...legalTrigger, anonymized: false },
        { ...legalTrigger, source: 'external_web' },
      ]) {
        const blocked = await post('/internal/self-evo/propose', {
          trigger: forgedTrigger,
          title: 'Blocked trigger',
          summary: 'Strict schema must reject',
          targetPaths: ['docs/CURRENT_STATE.md'],
        });
        expect(blocked.status).toBe(400);
      }
      expect(ports.executionRequests).toHaveLength(0);
      expect(ports.prRequests).toHaveLength(0);

      // L3 stops at DeferredApproval: propose accepted, /start without owner approval rejected.
      const l3 = await post('/internal/self-evo/propose', {
        trigger: legalTrigger,
        title: 'L3 protocol schema tweak',
        summary: 'Cross-module schema requires owner approval',
        targetPaths: ['packages/protocol/src/agent-session.ts'],
      });
      expect(l3.status).toBe(202);
      expect(l3.json['accepted']).toBe(true);
      const l3Run = l3.json['run'] as { runId: string; tier: string; state: string };
      expect(l3Run.tier).toBe('L3');
      expect(l3Run.state).toBe('PROPOSED');
      const l3Start = await post(`/internal/self-evo/runs/${l3Run.runId}/start`, {});
      expect(l3Start.status).toBe(409);
      expect(String(l3Start.json['error'])).toContain('l3_owner_approval_required');
      expect(orchestrator.getRun(l3Run.runId)?.state).toBe('PROPOSED');
      expect(ports.executionRequests).toHaveLength(0);

      // L1: isolated worktree, no auto start/PR, explicit owner /open-pr receipt with 5/5 gates.
      const l1 = await post('/internal/self-evo/propose', {
        trigger: legalTrigger,
        title: 'L1 docs calibration note',
        summary: 'Docs-only follow-up',
        targetPaths: ['docs/CURRENT_STATE.md'],
      });
      expect(l1.status).toBe(202);
      const l1Run = l1.json['run'] as { runId: string; tier: string; state: string };
      expect(l1Run.tier).toBe('L1');
      expect(ports.executionRequests).toHaveLength(0);
      expect(ports.prRequests).toHaveLength(0);

      const l1Start = await post(`/internal/self-evo/runs/${l1Run.runId}/start`, {});
      expect(l1Start.status).toBe(202);
      const l1Dev = l1Start.json as { state: string; branchName: string; worktreePath: string };
      expect(l1Dev.state).toBe('DEV_RUNNING');
      expect(l1Dev.worktreePath.length).toBeGreaterThan(0);
      expect(l1Dev.branchName).toBe(`neeko-evo/${l1Run.runId}`);
      expect(ports.executionRequests).toHaveLength(1);
      expect(ports.executionRequests[0]).toMatchObject({
        mode: 'self_dev',
        workspaceMode: 'git_worktree',
        branchName: `neeko-evo/${l1Run.runId}`,
      });
      // Start alone must never auto-open/push the PR.
      expect(ports.prRequests).toHaveLength(0);

      const receiptNow = clock.nowIso();
      const l1JobId = `job_${l1Run.runId}`;
      store.createRemoteTaskIdempotent({
        jobId: l1JobId,
        requestId: `self_dev:${l1Run.runId}`,
        hostId: 'eval-host',
        toolName: 'coding.run_task',
        domain: 'coding',
        status: 'queued',
        summary: '',
        artifactRefs: [],
        createdAt: receiptNow,
        updatedAt: receiptNow,
        expiresAt: '2026-12-20T10:00:00.000Z',
      });
      store.transitionRemoteTaskStatus(l1JobId, 'completed', {
        summary: 'completed',
        gitReceipt: {
          jobId: l1JobId,
          requestId: `self_dev:${l1Run.runId}`,
          workspaceDir: l1Dev.worktreePath,
          branchName: l1Dev.branchName,
          baseCommit: 'a'.repeat(40),
          headCommit: 'b'.repeat(40),
          worktreeClean: true,
          dirtyPaths: [],
          changedPaths: ['docs/CURRENT_STATE.md'],
          symlinkPaths: [],
          collectedAt: receiptNow,
        },
        verificationReceipt: {
          jobId: l1JobId,
          requestId: `self_dev:${l1Run.runId}`,
          workspaceDir: l1Dev.worktreePath,
          branchName: l1Dev.branchName,
          headCommit: 'b'.repeat(40),
          profile: 'L1',
          commands: [
            {
              id: 'ci_hygiene',
              command: 'node scripts/ci/check-hygiene.mjs',
              passed: true,
              exitCode: 0,
              timedOut: false,
              startedAt: receiptNow,
              endedAt: receiptNow,
              durationMs: 100,
              outputTail: 'ok',
            },
          ],
          passedCount: 1,
          totalCount: 1,
          passed: true,
          postVerifyHeadCommit: 'b'.repeat(40),
          postVerifyWorktreeClean: true,
          collectedAt: receiptNow,
        },
      });

      const openPr = await post(`/internal/self-evo/runs/${l1Run.runId}/open-pr`, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: l1Dev.branchName,
        costUsdMicros: 100_000,
        verificationGates: { passed: 5, total: 5 },
      });
      expect(openPr.status).toBe(201);
      expect(openPr.json['state']).toBe('PR_OPEN');
      expect(ports.prRequests).toHaveLength(1);
      expect(ports.prRequests[0]).toMatchObject({
        branchName: l1Dev.branchName,
        baseBranch: 'main',
        tier: 'L1',
        changedPaths: ['docs/CURRENT_STATE.md'],
      });
    } finally {
      await server.stop();
      store.close();
    }
  });

  it('submits proposals through a real Brain HTTP server into SelfEvoOrchestrator without auto-start/push', async () => {
    const { rootDir, traceDir, baselinePath } = await setupFixture();
    const clock = createFixedClock('2026-12-14T10:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);
    const ports = new NoopPorts();
    const orchestrator = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort: ports,
      prPort: ports,
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 2_000_000,
        dailyMaxUsdMicros: 10_000_000,
        maxConcurrentSelfDev: 1,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });
    const server = new BrainHttpServer({
      brain: {} as GovernedBrain,
      internalToken: 'digest-e2e-token',
      host: '127.0.0.1',
      port: 0,
      selfEvo: orchestrator,
    });
    const addr = await server.start();
    try {
      const outDir = path.join(rootDir, 'e2e-digest');
      const result = await runDigestCli(
        [
          '--trace-dir',
          traceDir,
          '--out-dir',
          outDir,
          '--date',
          FIXTURE_DATE,
          '--baseline',
          baselinePath,
          '--propose',
          '--brain-url',
          addr.url,
          '--internal-token',
          'digest-e2e-token',
        ],
        { stdout: () => {} },
      );
      expect(result.proposalResponses).toHaveLength(4);
      expect(result.proposalResponses.every((r) => r.httpStatus === 202 && r.accepted)).toBe(true);
      const runs = orchestrator.listRuns();
      expect(runs).toHaveLength(4);
      expect(runs.every((run) => run.state === 'PROPOSED')).toBe(true);
      expect(runs.every((run) => run.triggerSource === 'telemetry_aggregate')).toBe(true);
      expect(runs.every((run) => run.tier === 'L2')).toBe(true);
      // Proposal bridge must not auto-start dev or open PR/git push.
      expect(ports.executionRequests).toHaveLength(0);
      expect(ports.prRequests).toHaveLength(0);

      // Wrong internal token is rejected by the Brain HTTP server.
      await expect(
        runDigestCli(
          [
            '--trace-dir',
            traceDir,
            '--out-dir',
            path.join(rootDir, 'e2e-digest-unauthorized'),
            '--date',
            FIXTURE_DATE,
            '--baseline',
            baselinePath,
            '--propose',
            '--brain-url',
            addr.url,
            '--internal-token',
            'wrong-token',
          ],
          { stdout: () => {} },
        ),
      ).rejects.toThrow(/self_evo_propose_http_401/);
    } finally {
      await server.stop();
      store.close();
    }
  });

  it('M7.3: calibrates threshold from single-sided escalation_benefit signals and targets packages/memory/src/engine/*', () => {
    const baseline = loadBaselineSnapshotSync(BASELINE_PATH);
    const digestor = new TelemetryDigestor();
    // 32 high-confidence escalated spans emitted by M7.1 semantic-risk gate (no fast_clock samples in bucket)
    for (let i = 0; i < 32; i += 1) {
      digestor.ingestSpanRecord(
        makeSpan({
          name: 'neeko.memory.retrieve',
          attributes: {
            'neeko.memory.engine': 'llm_escalated',
            'neeko.memory.escalated': true,
            'neeko.memory.fast_confidence': 0.85,
            'neeko.memory.confidence': 0.92,
            'neeko.memory.latency_ms': 45,
            'neeko.memory.evidence_count': 2,
            'neeko.memory.slots_selected': 1,
            'neeko.memory.escalation_benefit': 1,
          },
        }),
      );
    }
    const digest = digestor.finalize({
      days: 7,
      startDate: '2026-12-08',
      endDate: '2026-12-14',
      baseline,
    });
    expect(digest.memory_confidence.sample_gate_passed).toBe(true);
    expect(digest.memory_confidence.recommended).toBe(true);
    expect(digest.memory_confidence.suggested_threshold).toBe(0.9);

    const proposals = buildSelfEvoProposalsFromDigest(digest);
    const thresholdProposal = proposals.find(
      (p) => p.trigger.metricKey === 'memory.fast_confidence_threshold',
    );
    expect(thresholdProposal?.targetPaths).toEqual(['packages/memory/src/engine/mind-reasoner.ts']);
    expect(classifySelfEvoTier(thresholdProposal!.targetPaths)).toBe('L2');
  });

  it('M-1.5: aggregates multi-host routing fallbacks, wake latency buckets/p95, and quota-pool cooldown/exhaustion strictly numerically with zero string leaks', () => {
    const digestor = new TelemetryDigestor();
    const leakHostId = 'SENSITIVE_HOST_ID_worker_secret_dtn_1234567890';
    const leakLaneId = 'SENSITIVE_LANE_ID_AIzaSySecret12345678901234';
    const leakBoxType = 'SENSITIVE_BOX_TYPE_PROSE_DO_NOT_LEAK';
    const leakExecutor = 'SENSITIVE_EXECUTOR_PROSE_DO_NOT_LEAK';
    const leakQuotaState = 'SENSITIVE_QUOTA_STATE_PROSE_DO_NOT_LEAK';

    // Multi-host tool dispatch & mcp execution spans across wake buckets:
    // wake samples: 40 (0..100), 320 (100..500), 1200 (500..1500), 4200 (1500..5000), 12000 (5000..15000), 70000 (60000+)
    const routingSpans: Array<Record<string, unknown>> = [
      makeSpan({
        name: 'gen_ai.tool.call',
        durationMs: 120,
        attributes: {
          'neeko.host_id': leakHostId,
          'neeko.box_type': 'instabox',
          'neeko.wake_ms': 40,
          'neeko.route_fallback_count': 0,
        },
      }),
      makeSpan({
        name: 'neeko.mcp.execute',
        durationMs: 500,
        attributes: {
          'neeko.host_id': 'worker-a',
          'neeko.box_type': 'instabox',
          'neeko.wake_ms': 320,
          'neeko.route_fallback_count': 1,
          'neeko.coding.executor': 'local',
        },
      }),
      makeSpan({
        name: 'neeko.mcp.execute',
        durationMs: 900,
        attributes: {
          'neeko.host_id': 'worker-b',
          'neeko.box_type': 'daytona',
          'neeko.wake_ms': 1200,
          'neeko.route_fallback_count': 2,
          'neeko.coding.executor': 'daytona',
        },
      }),
      makeSpan({
        name: 'gen_ai.tool.call',
        durationMs: 2200,
        attributes: {
          'neeko.host_id': 'simular-1',
          'neeko.box_type': 'simular_box',
          'neeko.wake_ms': 4200,
          'neeko.route_fallback_count': 1,
        },
      }),
      makeSpan({
        name: 'neeko.mcp.execute',
        durationMs: 1500,
        attributes: {
          'neeko.host_id': 'worker-hybrid',
          'neeko.box_type': 'instabox',
          'neeko.wake_ms': 12000,
          'neeko.route_fallback_count': 0,
          'neeko.coding.executor': 'hybrid',
        },
      }),
      makeSpan({
        name: 'neeko.mcp.callback',
        durationMs: 30,
        attributes: {
          'neeko.host_id': leakHostId,
          'neeko.box_type': leakBoxType,
          'neeko.wake_ms': 70000,
          'neeko.coding.executor': leakExecutor,
        },
      }),
    ];

    for (const s of routingSpans) {
      expect(digestor.ingestSpanRecord(s)).toBe(true);
    }

    // Quota-pool gen_ai.chat spans covering ready, cooldown, exhaustion, and unknown leak strings.
    const quotaSpans: Array<Record<string, unknown>> = [
      makeSpan({
        name: 'gen_ai.chat',
        durationMs: 180,
        attributes: {
          'neeko.box_type': 'model_gateway',
          'neeko.quota.lane_id': leakLaneId,
          'neeko.quota.attempt': 1,
          'neeko.quota.state': 'ready',
        },
      }),
      makeSpan({
        name: 'gen_ai.chat',
        durationMs: 260,
        attributes: {
          'neeko.box_type': 'model-gateway',
          'neeko.quota.lane_id': 'text.reason::gemini-3.8-flash::google-a',
          'neeko.quota.attempt': 2,
          'neeko.quota.state': 'cooldown',
          'neeko.quota.cooldown_count': 2,
        },
      }),
      makeSpan({
        name: 'gen_ai.chat',
        durationMs: 310,
        attributes: {
          'neeko.box_type': 'model_gateway',
          'neeko.quota.lane_id': 'text.reason::gemini-3.8-flash::google-b',
          'neeko.quota.attempt': 3,
          'neeko.quota.error_class': 'rate_limited',
        },
      }),
      makeSpan({
        name: 'gen_ai.chat',
        durationMs: 95,
        attributes: {
          'neeko.box_type': 'model_gateway',
          'neeko.quota.lane_id': leakLaneId,
          'neeko.quota.attempt': 4,
          'neeko.quota.state': 'exhausted',
          'neeko.quota.exhausted': true,
        },
      }),
      makeSpan({
        name: 'gen_ai.chat',
        durationMs: 100,
        attributes: {
          'neeko.box_type': 'model_gateway',
          'neeko.quota.lane_id': leakLaneId,
          'neeko.quota.attempt': 2,
          'neeko.quota.state': leakQuotaState,
          'neeko.quota.error_class': 'daily_exhausted',
        },
      }),
    ];

    for (const s of quotaSpans) {
      expect(digestor.ingestSpanRecord(s)).toBe(true);
    }

    const digest = digestor.finalize({
      days: 7,
      startDate: '2026-12-14',
      endDate: '2026-12-20',
      baseline: null,
    });

    // Multi-box routing numeric assertions
    expect(digest.spans['gen_ai.tool.call'].count).toBe(2);
    expect(digest.spans['neeko.mcp.execute'].count).toBe(3);
    expect(digest.spans['neeko.mcp.callback'].count).toBe(1);
    expect(digest.multibox_routing.routed_span_count).toBe(11);
    expect(digest.multibox_routing.host_attributed_span_count).toBe(6);
    expect(digest.multibox_routing.route_fallback_total).toBe(4);
    expect(digest.multibox_routing.route_fallback_span_count).toBe(3);
    expect(digest.multibox_routing.route_fallback_stats).toMatchObject({
      count: 5,
      sum: 4,
      min: 0,
      max: 2,
    });
    expect(digest.multibox_routing.wake_latency_ms).toMatchObject({
      count: 6,
      min: 40,
      max: 70000,
      p95: 70000,
    });
    expect(digest.multibox_routing.wake_latency_p95_ms).toBe(70000);
    expect(digest.multibox_routing.wake_latency_buckets).toEqual([
      { lower_ms: 0, upper_ms: 100, count: 1 },
      { lower_ms: 100, upper_ms: 500, count: 1 },
      { lower_ms: 500, upper_ms: 1500, count: 1 },
      { lower_ms: 1500, upper_ms: 5000, count: 1 },
      { lower_ms: 5000, upper_ms: 15000, count: 1 },
      { lower_ms: 15000, upper_ms: 60000, count: 0 },
      { lower_ms: 60000, upper_ms: null, count: 1 },
    ]);
    expect(digest.multibox_routing.box_type_counts).toEqual({
      instabox: 3,
      simular: 1,
      daytona: 1,
      local: 0,
      model_gateway: 5,
      unknown: 1,
    });
    expect(digest.multibox_routing.coding_executor_counts).toEqual({
      local: 1,
      daytona: 1,
      hybrid: 1,
      unknown: 1,
    });
    expect(digest.multibox_routing.wake_latency_by_box_type.instabox).toMatchObject({
      count: 3,
      min: 40,
      max: 12000,
      p95: 12000,
    });

    // Quota-pool numeric assertions
    expect(digest.quota_pool.span_count).toBe(5);
    expect(digest.quota_pool.lane_attributed_span_count).toBe(5);
    expect(digest.quota_pool.attempt).toMatchObject({
      count: 5,
      sum: 12,
      min: 1,
      max: 4,
      p95: 4,
    });
    expect(digest.quota_pool.failover_span_count).toBe(4);
    expect(digest.quota_pool.cooldown_event_count).toBe(2);
    expect(digest.quota_pool.cooldown_total).toBe(3); // 2 explicit + 1 rate_limited
    expect(digest.quota_pool.exhaustion_event_count).toBe(2);
    expect(digest.quota_pool.state_counts).toEqual({
      ready: 1,
      cooldown: 2,
      exhausted: 1,
      half_open: 0,
      disabled: 0,
      unknown: 1,
    });

    // Strictly numeric-only: zero raw host_id, lane_id, box_type, executor, or quota_state leaks.
    const serialized = JSON.stringify(digest);
    assertNoSensitiveLeak(serialized);
    for (const secret of [leakHostId, leakLaneId, leakBoxType, leakExecutor, leakQuotaState]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain('worker-a');
    expect(serialized).not.toContain('gemini-3.8-flash');
  });
});
