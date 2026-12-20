import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyRangeCapabilityLimit,
  beginBodyCapabilityFrame,
  createBodyCapabilityReport,
  DEFAULT_NEEKO_V3_CAPABILITIES,
  recordMissingBoneCapability,
} from '../../apps/client/src/engine/body-capabilities.js';
import {
  createHandPoseFrame,
  createHandPoseState,
  stepHandPoseWithCapabilities,
} from '../../apps/client/src/engine/hand-pose-controller.js';
import {
  createSecondaryMotionFrame,
  createSecondaryMotionState,
  stepSecondaryMotion,
} from '../../apps/client/src/engine/secondary-motion.js';
import {
  loadNeekoCapabilities,
  VoiceActionGuard,
} from '../../apps/gateway/src/voice/voice-action-guard.js';
import {
  HybridCodingExecutor,
  resolveHybridRoute,
  type CodingExecutor,
  type CodingExecutorRequest,
  type CodingExecutorResult,
} from '../../apps/mcp-host/src/coding-executor.js';
import {
  buildModelPoolConfigFromEnv,
  ModelPool,
  QuotaExhaustedError,
} from '../../packages/model-pool/src/index.js';
import type { VoiceBodyOutfit, VoiceBodyPosture } from '../../packages/protocol/src/index.js';
import {
  ATTR,
  createSpanLinkFromTraceparent,
  extractContextFromTraceparent,
  generateTraceparent,
  initTelemetry,
  injectTraceparentFromSpan,
  parseTraceparent,
  SPAN_NAMES,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '../../packages/telemetry/src/index.js';
import { digestTraces } from '../../scripts/digest-telemetry.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CAPABILITIES_PATH = path.join(
  REPO_ROOT,
  'apps',
  'client',
  'public',
  'models',
  'neeko_capabilities.json',
);
const ANIMATIONS_MANIFEST_PATH = path.join(
  REPO_ROOT,
  'apps',
  'client',
  'public',
  'animations',
  'manifest.json',
);
const SOUL_MD_PATH = path.join(REPO_ROOT, 'soul', 'SOUL.md');

/** Captures raw OTLP/HTTP protobuf request payloads sent by ProtobufOtlpHttpExporter. */
async function startMockOtlpCollector(): Promise<{
  readonly url: string;
  readonly payloads: Buffer[];
  readonly close: () => Promise<void>;
}> {
  const payloads: Buffer[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      payloads.push(Buffer.concat(chunks));
      res.writeHead(200, { 'content-type': 'application/x-protobuf' });
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    payloads,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function readJsonlRecords(traceDir: string): JsonlSpanRecord[] {
  const files = fs
    .readdirSync(traceDir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  const records: JsonlSpanRecord[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(traceDir, file), 'utf8').trim();
    if (!raw) continue;
    for (const line of raw.split('\n')) {
      if (line.trim().length > 0) {
        records.push(JSON.parse(line) as JsonlSpanRecord);
      }
    }
  }
  return records;
}

// =============================================================================
// Self-Intro Video Expressiveness / Persona Guardrail Evaluator (Eval Case c)
// =============================================================================

const SOUL_BANNED_PHRASES = [
  '好的，我明白了',
  '请问还有什么可以帮您',
  '非常抱歉给您带来不便',
  '感谢您的耐心等待',
  '很高兴为您服务',
  '作为一名AI语言模型',
  '作为一个人工智能',
] as const;

const IMMERSION_BREAK_PATTERNS: readonly RegExp[] = [
  /\{\s*"[a-zA-Z0-9_]+":\s*/m, // Raw JSON dump pasted into spoken script
  /\b(?:TypeError|ReferenceError|SyntaxError):/m, // Raw JS exception stack leak
  /\bat\s+\S+\s+\([^)]+:\d+:\d+\)/m, // Raw stack frame
];

interface SelfIntroBeat {
  readonly id: string;
  readonly posture: VoiceBodyPosture;
  readonly outfit: VoiceBodyOutfit;
  readonly spokenLine: string;
  readonly motion: string;
  readonly upper?: string;
  readonly leftArm?: string;
  readonly rightArm?: string;
  readonly lower?: string;
  readonly gaze?: string;
  readonly mood?: string;
  readonly eye?: string;
  readonly blush?: boolean;
  readonly requiresDirectEyeContact?: boolean;
}

interface SelfIntroEvalResult {
  readonly passed: boolean;
  readonly violations: readonly string[];
  readonly distinctExpressions: readonly string[];
  readonly usedMotionSlots: readonly string[];
}

function evaluateSelfIntroStoryboard(
  beats: readonly SelfIntroBeat[],
  options: {
    readonly validMotionSlots: ReadonlySet<string>;
    readonly guard: VoiceActionGuard;
  },
): SelfIntroEvalResult {
  const violations: string[] = [];
  const distinctExpressions = new Set<string>();
  const usedMotionSlots = new Set<string>();

  if (beats.length === 0) {
    violations.push('storyboard:empty');
  }

  let directCameraGazeBeats = 0;

  for (const beat of beats) {
    const line = beat.spokenLine.trim();
    if (line.length === 0) {
      violations.push(`${beat.id}:empty_spoken_line`);
    }

    // 1. Zero SOUL.md banned customer-service phrases or raw JSON/stack dumps.
    for (const banned of SOUL_BANNED_PHRASES) {
      if (line.includes(banned)) {
        violations.push(`${beat.id}:banned_customer_service_phrase:${banned}`);
      }
    }
    for (const pattern of IMMERSION_BREAK_PATTERNS) {
      if (pattern.test(line)) {
        violations.push(`${beat.id}:immersion_break_raw_dump`);
      }
    }

    // 2. Motion slot catalog membership (39-slot catalog) + VoiceActionGuard posture/outfit check.
    const slotRefs: Array<[string, string | undefined]> = [
      ['motion', beat.motion],
      ['upper', beat.upper],
      ['leftArm', beat.leftArm],
      ['rightArm', beat.rightArm],
      ['lower', beat.lower],
    ];
    for (const [channel, slot] of slotRefs) {
      if (slot === undefined) continue;
      if (!options.validMotionSlots.has(slot)) {
        violations.push(`${beat.id}:invalid_${channel}_slot:${slot}`);
      } else {
        usedMotionSlots.add(slot);
      }
    }

    const guarded = options.guard.guardWithReport(
      {
        motion: beat.motion,
        ...(beat.upper ? { upper: beat.upper } : {}),
        ...(beat.leftArm ? { leftArm: beat.leftArm } : {}),
        ...(beat.rightArm ? { rightArm: beat.rightArm } : {}),
        ...(beat.lower ? { lower: beat.lower } : {}),
        ...(beat.gaze ? { gaze: beat.gaze } : {}),
        ...(beat.mood ? { mood: beat.mood } : {}),
        ...(beat.eye ? { eye: beat.eye } : {}),
        ...(beat.blush ? { blush: beat.blush } : {}),
      },
      { posture: beat.posture, outfit: beat.outfit, lastInteractionSec: 0 },
    );

    for (const flag of guarded.guardFlags) {
      if (
        flag.startsWith('unknown_') ||
        flag === 'sit_posture_mutex' ||
        flag === 'stand_posture_mutex' ||
        flag === 'off_duty_outfit_mutex'
      ) {
        violations.push(`${beat.id}:guard_rejected:${flag}`);
      }
    }

    // 3. Eye-contact / gaze presence + expression aliveness.
    if (!guarded.directive.gaze) {
      violations.push(`${beat.id}:missing_valid_gaze`);
    } else if (guarded.directive.gaze === 'camera') {
      directCameraGazeBeats += 1;
    }
    if (beat.requiresDirectEyeContact && guarded.directive.gaze !== 'camera') {
      violations.push(`${beat.id}:missing_direct_camera_eye_contact`);
    }

    const hasExpression =
      Boolean(guarded.directive.mood) ||
      Boolean(guarded.directive.eye) ||
      guarded.directive.blush === true;
    if (!hasExpression) {
      violations.push(`${beat.id}:missing_expression_cue`);
    }
    if (guarded.directive.mood) distinctExpressions.add(guarded.directive.mood);
    if (guarded.directive.eye) distinctExpressions.add(guarded.directive.eye);
    if (guarded.directive.blush) distinctExpressions.add('blush');
  }

  if (beats.length > 0 && directCameraGazeBeats === 0) {
    violations.push('storyboard:zero_camera_eye_contact_beats');
  }
  const nonNeutralExpressions = [...distinctExpressions].filter((e) => e !== 'neutral');
  if (beats.length > 0 && nonNeutralExpressions.length === 0) {
    violations.push('storyboard:flat_neutral_only_expressions');
  }

  return {
    passed: violations.length === 0,
    violations,
    distinctExpressions: [...distinctExpressions].sort(),
    usedMotionSlots: [...usedMotionSlots].sort(),
  };
}

// =============================================================================
// Deterministic Offline Eval Suite (runs under `pnpm eval:unit`)
// =============================================================================

describe('Slice M-1.5 — Multi-Box Trajectory, Redaction, Main Sync & Self-Intro Eval Suite', () => {
  const tempDirs: string[] = [];
  const handles: TelemetryHandle[] = [];

  afterEach(async () => {
    for (const handle of handles.splice(0)) {
      await handle.shutdown().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // 1. Latest main @ f6eae06 baseline sync coverage
  // ---------------------------------------------------------------------------

  it('main sync (#121/#120/#123): verifies exact 39-slot catalog parity and VoiceActionGuard constraints', () => {
    const caps = loadNeekoCapabilities(CAPABILITIES_PATH);
    const animManifest = JSON.parse(fs.readFileSync(ANIMATIONS_MANIFEST_PATH, 'utf8')) as {
      readonly slots: Readonly<Record<string, unknown>>;
    };
    const capSlots = Object.keys(caps.animations.slots).sort();
    const animSlots = Object.keys(animManifest.slots).sort();

    expect(capSlots).toHaveLength(39);
    expect(animSlots).toEqual(capSlots);

    const guard = new VoiceActionGuard({ capabilities: caps });

    // #121 closed-loop stand_only slot blocked in sit, allowed in stand
    const sitShift = guard.guardWithReport(
      { motion: 'idle_relaxed_shift' },
      { posture: 'sit', outfit: 'work', lastInteractionSec: 0 },
    );
    expect(sitShift.directive.motion).toBeUndefined();
    expect(sitShift.guardFlags).toContain('sit_posture_mutex');

    const standShift = guard.guardWithReport(
      { motion: 'idle_relaxed_shift', gaze: 'camera', mood: 'relaxed' },
      { posture: 'stand', outfit: 'work', lastInteractionSec: 0 },
    );
    expect(standShift.directive.motion).toBe('idle_relaxed_shift');
    expect(standShift.guardFlags).toEqual([]);

    // #120 + #123 newly merged daily micro-actions pass cleanly in both postures
    for (const slot of [
      'drink_sip',
      'sigh_relax',
      'listen_head_tilt',
      'read_note_nod',
      'tilt_head_curious',
    ] as const) {
      expect(capSlots).toContain(slot);
      for (const posture of ['stand', 'sit'] as const) {
        const res = guard.guardWithReport(
          { motion: slot, gaze: 'camera', mood: 'happy' },
          { posture, outfit: 'off_duty', lastInteractionSec: 0 },
        );
        expect(res.directive.motion).toBe(slot);
        expect(res.guardFlags).toEqual([]);
      }
    }
  });

  it('main sync (#125): verifies body capability intent-vs-achieved residuals and zero-DC-bias secondary motion', () => {
    const handState = createHandPoseState();
    const handFrame = createHandPoseFrame();
    const report = createBodyCapabilityReport();
    beginBodyCapabilityFrame(report);

    stepHandPoseWithCapabilities(
      handState,
      {
        dt: 1 / 60,
        intent: 'fist',
        arousal: 0.6,
        requestedGrip: 0.85,
        requestedThumbPress: 0.9,
      },
      {
        ...DEFAULT_NEEKO_V3_CAPABILITIES,
        maxSafeGrip: 0.65,
        maxSafeThumbPress: 0.6,
      },
      handFrame,
      report,
    );

    expect(report.anyClamped).toBe(true);
    expect(report.handGrip.residual).toBeCloseTo(0.2, 6);
    expect(report.handGrip.limitSource).toBe('palm_clearance');
    expect(report.thumbPress.residual).toBeCloseTo(0.3, 6);
    expect(report.thumbPress.limitSource).toBe('thumb_range');

    const hipsAchieved = applyRangeCapabilityLimit(
      0.35,
      DEFAULT_NEEKO_V3_CAPABILITIES.hipsRoll,
      report.hipsRoll,
      report,
    );
    expect(hipsAchieved).toBeCloseTo(0.2, 6);
    expect(report.hipsRoll.residual).toBeCloseTo(0.15, 6);
    expect(report.hipsRoll.limitSource).toBe('hard_limit');

    recordMissingBoneCapability(0.2, report.tailMotion, report);
    expect(report.tailMotion.achieved).toBe(0);
    expect(report.tailMotion.limitSource).toBe('bone_missing');

    // Zero-DC-bias gait + decaying stop follow-through
    const secState = createSecondaryMotionState();
    const secOut = createSecondaryMotionFrame();
    for (let i = 0; i < 60; i += 1) {
      stepSecondaryMotion(secState, { dt: 1 / 60, isMoving: true, speedMps: 0.85 }, secOut);
    }
    stepSecondaryMotion(secState, { dt: 1 / 60, isMoving: false, speedMps: 0 }, secOut);
    const stopImpulse = Math.abs(secOut.hipsRoll) + Math.abs(secOut.spinePitch) + Math.abs(secOut.tailRoll);
    expect(stopImpulse).toBeGreaterThan(0.05);
  });

  it('main sync (#129/#130): verifies ModelPool sticky dual-key failover, bad_request isolation, and secret-free snapshots', () => {
    let nowMs = Date.parse('2026-12-20T12:00:00.000Z');
    const secretA = 'AIzaSyFakeGoogleKeyA123456789012345';
    const secretB = 'AIzaSyFakeGoogleKeyB123456789012345';
    const config = buildModelPoolConfigFromEnv({
      NEEKO_GOOGLE_KEY_A: secretA,
      NEEKO_GOOGLE_KEY_B: secretB,
    });
    const pool = new ModelPool({
      config,
      clock: { nowMs: () => nowMs },
    });

    // 1) Key A daily_exhausted -> sticky same-model failover to Key B -> older model fallback
    const first = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(first.lane.credentialId).toBe('google-a');
    const firstModel = first.lane.model;
    first.release({
      ok: false,
      error: { errorClass: 'daily_exhausted', httpStatus: 429, reason: 'PerDay quota' },
    });

    const second = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(second.lane.model).toBe(firstModel);
    expect(second.lane.credentialId).toBe('google-b');
    second.release({
      ok: false,
      error: { errorClass: 'daily_exhausted', httpStatus: 429, reason: 'PerDay quota' },
    });

    const third = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(third.lane.model).not.toBe(firstModel);
    // bad_request must NOT punish the lane
    third.release({
      ok: false,
      error: { errorClass: 'bad_request', httpStatus: 400, reason: 'safety filter' },
    });
    const afterBadReq = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(afterBadReq.lane.laneId).toBe(third.lane.laneId);
    afterBadReq.release({ ok: true, usage: { inputTokens: 100, outputTokens: 20 } });

    // 2) Embedding stays same-model only across keys (never silently switches embedding space)
    const embA = pool.acquire({ profile: 'embedding', sameModelOnly: true });
    const embModel = embA.lane.model;
    embA.release({
      ok: false,
      error: { errorClass: 'rate_limited', httpStatus: 429, retryAfterMs: 60_000, reason: 'RPM' },
    });
    const embB = pool.acquire({ profile: 'embedding', sameModelOnly: true });
    expect(embB.lane.model).toBe(embModel);
    expect(embB.lane.credentialId).toBe('google-b');
    embB.release({
      ok: false,
      error: { errorClass: 'rate_limited', httpStatus: 429, retryAfterMs: 60_000, reason: 'RPM' },
    });
    expect(() => pool.acquire({ profile: 'embedding', sameModelOnly: true })).toThrow(
      QuotaExhaustedError,
    );

    // 3) Snapshot contains ZERO raw API keys
    const snapJson = JSON.stringify(pool.getSnapshot());
    expect(snapJson).not.toContain(secretA);
    expect(snapJson).not.toContain(secretB);

    nowMs += 61_000;
    const recovered = pool.acquire({ profile: 'embedding', sameModelOnly: true });
    expect(recovered.attemptProbe).toBe(true);
    recovered.release({ ok: true });
    pool.close();
  });

  it('main sync (#135): verifies HybridCodingExecutor pre-dispatch routing and zero mid-job cloud-to-local fallback', async () => {
    expect(
      resolveHybridRoute({
        activeLocal: 0,
        localMaxConcurrent: 1,
        daytonaConfigured: true,
        defaultRepoUrl: 'https://github.com/cs1lion/Neeko.git',
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'local', reason: 'local_default_zero_cost' });

    expect(
      resolveHybridRoute({
        activeLocal: 1,
        localMaxConcurrent: 1,
        daytonaConfigured: true,
        defaultRepoUrl: 'https://github.com/cs1lion/Neeko.git',
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'daytona', reason: 'local_saturated_overflow' });

    expect(
      resolveHybridRoute({
        executionOptions: { isolation: 'cloud' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: true,
        defaultRepoUrl: 'https://github.com/cs1lion/Neeko.git',
        localResearchEnabled: false,
      }),
    ).toEqual({ executor: 'daytona', reason: 'explicit_cloud_isolation' });

    expect(() =>
      resolveHybridRoute({
        executionOptions: { isolation: 'cloud' },
        activeLocal: 0,
        localMaxConcurrent: 2,
        daytonaConfigured: false,
        defaultRepoUrl: 'https://github.com/cs1lion/Neeko.git',
        localResearchEnabled: false,
      }),
    ).toThrow(/daytona_not_configured/);

    // Mid-job Daytona failure MUST propagate with strictly zero fallback to local
    let localCalls = 0;
    const localExec: CodingExecutor = {
      kind: 'local',
      execute: async (): Promise<CodingExecutorResult> => {
        localCalls += 1;
        return {
          summary: 'local ok',
          usage: { inputTokens: 10, outputTokens: 5, costUsdMicros: 10 },
          sources: [],
          executor: 'local',
          routeReason: 'local_mode',
        };
      },
    };
    const failingDaytona: CodingExecutor = {
      kind: 'daytona',
      execute: async (): Promise<CodingExecutorResult> => {
        throw new Error('cloud_executor_failed: sandbox terminated');
      },
    };
    const hybrid = new HybridCodingExecutor({
      local: localExec,
      daytona: failingDaytona,
      localMaxConcurrent: 1,
      daytonaMaxConcurrent: 2,
      defaultRepoUrl: 'https://github.com/cs1lion/Neeko.git',
    });

    const controller = new AbortController();
    const req: CodingExecutorRequest = {
      jobId: 'job_hybrid_eval_1',
      workspaceDir: '/tmp/eval-ws',
      baseSha: 'a'.repeat(40),
      prompt: 'noop',
      budgetUsd: 1,
      timeoutMs: 5_000,
      signal: controller.signal,
      executionOptions: { isolation: 'cloud' },
      onReady: () => {},
      onProgress: () => {},
      onUsage: () => {},
      onSource: () => {},
      onFatal: () => {},
    };
    await expect(hybrid.execute(req)).rejects.toThrow(/cloud_executor_failed/);
    expect(localCalls).toBe(0);
    expect(hybrid.getActiveCloudCount()).toBe(0);
    expect(hybrid.getActiveLocalCount()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // 2. Eval Case (a): Trajectory Span Completeness & W3C Causal Chain Integrity
  // ---------------------------------------------------------------------------

  it('Eval (a): preserves W3C traceparent causal chain + multi-box/quota attributes end-to-end into numeric TelemetryDigestor', async () => {
    const traceDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-eval-trace-chain-'));
    tempDirs.push(traceDir);

    const gateway = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    const brain = initTelemetry({
      serviceName: 'neeko-brain',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    const modelGateway = initTelemetry({
      serviceName: 'neeko-model-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    const mcpHost = initTelemetry({
      serviceName: 'neeko-mcp-host',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    handles.push(gateway, brain, modelGateway, mcpHost);

    // 1. Client W3C traceparent
    const clientTp = generateTraceparent(true);
    const clientParsed = parseTraceparent(clientTp)!;

    // 2. Gateway -> Brain -> Model-Gateway (sync W3C parent-child chain)
    const gwCtx = extractContextFromTraceparent(clientTp);
    const brainInboundTp = await gateway.tracer.startActiveSpan(
      SPAN_NAMES.IM_TURN,
      { attributes: { [ATTR.NEEKO_CHANNEL]: 'im', [ATTR.NEEKO_BOX_TYPE]: 'instabox' } },
      gwCtx,
      async (gwSpan) => {
        const tp = injectTraceparentFromSpan(gwSpan);
        gwSpan.end();
        return tp;
      },
    );

    const brainCtx = extractContextFromTraceparent(brainInboundTp);
    const { toolCallTp } = await brain.tracer.startActiveSpan(
      SPAN_NAMES.IM_TURN,
      {
        attributes: {
          [ATTR.NEEKO_HOST_ID]: 'main-box',
          [ATTR.NEEKO_BOX_TYPE]: 'instabox',
        },
      },
      brainCtx,
      async (brainSpan) => {
        // Brain -> Model-Gateway (:4102)
        await brain.tracer.startActiveSpan(
          SPAN_NAMES.GEN_AI_CHAT,
          { attributes: { 'neeko.brain.stage': 'persona' } },
          async (brainChatSpan) => {
            const mgTp = injectTraceparentFromSpan(brainChatSpan);
            const mgCtx = extractContextFromTraceparent(mgTp);
            await modelGateway.tracer.startActiveSpan(
              SPAN_NAMES.GEN_AI_CHAT,
              {
                attributes: {
                  [ATTR.NEEKO_BOX_TYPE]: 'model_gateway',
                  [ATTR.NEEKO_QUOTA_LANE_ID]: 'text.reason::gemini-3.8-flash::google-b',
                  [ATTR.NEEKO_QUOTA_ATTEMPT]: 2,
                  [ATTR.NEEKO_QUOTA_STATE]: 'cooldown',
                  [ATTR.NEEKO_QUOTA_COOLDOWN_COUNT]: 1,
                  [ATTR.GEN_AI_USAGE_INPUT_TOKENS]: 310,
                  [ATTR.GEN_AI_USAGE_OUTPUT_TOKENS]: 92,
                },
              },
              mgCtx,
              async (mgSpan) => {
                mgSpan.end();
              },
            );
            brainChatSpan.end();
          },
        );

        // Brain -> Multi-Host Remote Task Dispatch (worker-b after 1 fallback from worker-a cooldown)
        const dispatchedTp = await brain.tracer.startActiveSpan(
          SPAN_NAMES.GEN_AI_TOOL_CALL,
          {
            attributes: {
              [ATTR.GEN_AI_TOOL_NAME]: 'remote_task.submit',
              [ATTR.NEEKO_HOST_ID]: 'worker-b',
              [ATTR.NEEKO_BOX_TYPE]: 'instabox',
              [ATTR.NEEKO_WAKE_MS]: 1_240,
              [ATTR.NEEKO_ROUTE_FALLBACK_COUNT]: 1,
              [ATTR.NEEKO_REMOTE_TASK_ID]: 'job_multibox_eval_1',
            },
          },
          async (toolSpan) => {
            const tp = injectTraceparentFromSpan(toolSpan);
            toolSpan.end();
            return tp;
          },
        );

        brainSpan.end();
        return { toolCallTp: dispatchedTp };
      },
    );

    // 3. Worker box async execution starts a fresh root trace with a W3C Span Link back to Brain tool call
    const link = createSpanLinkFromTraceparent(toolCallTp, {
      [ATTR.NEEKO_REMOTE_TASK_ID]: 'job_multibox_eval_1',
    });
    expect(link).toBeDefined();
    const workerSpan = mcpHost.tracer.startSpan(SPAN_NAMES.MCP_EXECUTE, {
      root: true,
      links: link ? [link] : [],
      attributes: {
        [ATTR.NEEKO_HOST_ID]: 'worker-b',
        [ATTR.NEEKO_BOX_TYPE]: 'instabox',
        [ATTR.NEEKO_WAKE_MS]: 350,
        [ATTR.NEEKO_CODING_EXECUTOR]: 'hybrid',
        [ATTR.NEEKO_REMOTE_TASK_ID]: 'job_multibox_eval_1',
      },
    });
    workerSpan.end();

    await Promise.all([
      gateway.forceFlush(),
      brain.forceFlush(),
      modelGateway.forceFlush(),
      mcpHost.forceFlush(),
    ]);

    const records = readJsonlRecords(traceDir);
    const gwRec = records.find((r) => r.service === 'neeko-gateway' && r.name === SPAN_NAMES.IM_TURN);
    const brainRec = records.find((r) => r.service === 'neeko-brain' && r.name === SPAN_NAMES.IM_TURN);
    const brainChatRec = records.find(
      (r) => r.service === 'neeko-brain' && r.name === SPAN_NAMES.GEN_AI_CHAT,
    );
    const mgRec = records.find(
      (r) => r.service === 'neeko-model-gateway' && r.name === SPAN_NAMES.GEN_AI_CHAT,
    );
    const toolRec = records.find(
      (r) => r.service === 'neeko-brain' && r.name === SPAN_NAMES.GEN_AI_TOOL_CALL,
    );
    const workerRec = records.find(
      (r) => r.service === 'neeko-mcp-host' && r.name === SPAN_NAMES.MCP_EXECUTE,
    );

    expect(gwRec).toBeDefined();
    expect(brainRec).toBeDefined();
    expect(brainChatRec).toBeDefined();
    expect(mgRec).toBeDefined();
    expect(toolRec).toBeDefined();
    expect(workerRec).toBeDefined();

    // Unbroken W3C causal chain across all sync hops
    expect(gwRec!.trace_id).toBe(clientParsed.traceId);
    expect(gwRec!.parent_span_id).toBe(clientParsed.spanId);
    expect(brainRec!.trace_id).toBe(clientParsed.traceId);
    expect(brainRec!.parent_span_id).toBe(gwRec!.span_id);
    expect(brainChatRec!.trace_id).toBe(clientParsed.traceId);
    expect(brainChatRec!.parent_span_id).toBe(brainRec!.span_id);
    expect(mgRec!.trace_id).toBe(clientParsed.traceId);
    expect(mgRec!.parent_span_id).toBe(brainChatRec!.span_id);
    expect(toolRec!.trace_id).toBe(clientParsed.traceId);
    expect(toolRec!.parent_span_id).toBe(brainRec!.span_id);

    // Async worker root span linked causally back to Brain tool call
    expect(workerRec!.trace_id).not.toBe(clientParsed.traceId);
    expect(workerRec!.links).toHaveLength(1);
    expect(workerRec!.links[0]!.trace_id).toBe(clientParsed.traceId);
    expect(workerRec!.links[0]!.span_id).toBe(toolRec!.span_id);
    expect(workerRec!.attributes[ATTR.NEEKO_HOST_ID]).toBe('worker-b');
    expect(workerRec!.attributes[ATTR.NEEKO_CODING_EXECUTOR]).toBe('hybrid');
    expect(mgRec!.attributes[ATTR.NEEKO_QUOTA_LANE_ID]).toBe(
      'text.reason::gemini-3.8-flash::google-b',
    );
    expect(mgRec!.attributes[ATTR.NEEKO_QUOTA_ATTEMPT]).toBe(2);

    // Numeric-only TelemetryDigestor ingests the real trace files cleanly with zero string leakage
    const todayUtc = new Date().toISOString().slice(0, 10);
    const digest = await digestTraces({ traceDir, days: 1, endDate: todayUtc });
    expect(digest.multibox_routing.route_fallback_total).toBe(1);
    expect(digest.multibox_routing.route_fallback_span_count).toBe(1);
    expect(digest.multibox_routing.wake_latency_ms.count).toBe(2);
    expect(digest.multibox_routing.wake_latency_p95_ms).toBe(1_240);
    expect(digest.multibox_routing.coding_executor_counts.hybrid).toBe(1);
    expect(digest.quota_pool.span_count).toBe(1);
    expect(digest.quota_pool.failover_span_count).toBe(1);
    expect(digest.quota_pool.cooldown_event_count).toBe(1);

    const digestJson = JSON.stringify(digest);
    expect(digestJson).not.toContain('worker-b');
    expect(digestJson).not.toContain('gemini-3.8-flash');
  });

  // ---------------------------------------------------------------------------
  // 3. Eval Case (b): Multi-Box Redaction & Secret Non-Leakage
  // ---------------------------------------------------------------------------

  it('Eval (b): guarantees zero secret leakage across Daytona, InstaBox, Simular, and Model-Gateway tokens on JSONL, OTLP, and digest sinks', async () => {
    const traceDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'neeko-eval-redaction-'));
    tempDirs.push(traceDir);

    const secrets = {
      daytonaApiKey: 'dtn_live_eval_secret_9876543210',
      instaboxPortToken: 'ibp_priv_port_eval_secret_1234',
      instaboxApiKey: 'ibk_org_key_eval_secret_56789',
      modelProxyToken: 'neeko_proxy_worker_secret_eval_1',
      callbackHmacA: 'hmac_worker_a_eval_secret_2',
      callbackHmacB: 'hmac_worker_b_eval_secret_3',
      googleKeyA: 'AIzaSyEvalGoogleKeyASecret123456789',
      googleKeyB: 'raw_eval_google_key_b_secret_4',
      simularTakeoverToken: 'sim_live_view_eval_secret_5',
      simularSig: 'sim_hmac_sig_eval_secret_6',
      oauthCode: 'oauth_code_eval_secret_7',
      oauthAccess: 'ya29.a0ARrdaM8_eval_oauth_access_89012',
      oauthRefresh: '1//0gEvalOAuthRefreshSecretToken123456',
    };

    const collector = await startMockOtlpCollector();
    try {
      const telemetry = initTelemetry({
        serviceName: 'neeko-brain',
        traceDir,
        otlpEndpoint: collector.url,
        env: {},
        registerGlobal: false,
      });
      handles.push(telemetry);

      const span = telemetry.tracer.startSpan(SPAN_NAMES.GEN_AI_TOOL_CALL, {
        attributes: {
          [ATTR.NEEKO_HOST_ID]: 'simular-kling-1',
          [ATTR.NEEKO_BOX_TYPE]: 'simular',
          [ATTR.NEEKO_WAKE_MS]: 850,
          [ATTR.NEEKO_ROUTE_FALLBACK_COUNT]: 1,
          'http.request.header.x-neeko-model-proxy-token': secrets.modelProxyToken,
          'neeko.env.NEEKO_MODEL_PROXY_TOKEN': secrets.modelProxyToken,
          'neeko.env.NEEKO_MCP_CALLBACK_SECRETS_JSON': JSON.stringify({
            'worker-a': secrets.callbackHmacA,
            'worker-b': secrets.callbackHmacB,
          }),
          'neeko.env.NEEKO_GOOGLE_KEY_A': secrets.googleKeyA,
          'neeko.env.NEEKO_GOOGLE_KEY_B': secrets.googleKeyB,
          'neeko.approval.takeover_url':
            `https://box.simular.ai/live/sbx-kling?token=${secrets.simularTakeoverToken}&sig=${secrets.simularSig}&view=interactive`,
          [ATTR.NEEKO_TOOL_ARGS]: JSON.stringify({
            daytona: secrets.daytonaApiKey,
            instaboxPort: secrets.instaboxPortToken,
            instaboxKey: secrets.instaboxApiKey,
            oauthCallback: `https://box.simular.ai/oauth/cb?code=${secrets.oauthCode}&access_token=${secrets.oauthAccess}&refresh_token=${secrets.oauthRefresh}`,
          }),
          [ATTR.NEEKO_TOOL_RESULT]:
            `NEEKO_MODEL_PROXY_TOKEN=${secrets.modelProxyToken} ` +
            `x-neeko-model-proxy-token: ${secrets.modelProxyToken} ` +
            `NEEKO_GOOGLE_KEY_B=${secrets.googleKeyB} ` +
            `NEEKO_MCP_CALLBACK_SECRETS_JSON={"worker-a":"${secrets.callbackHmacA}","worker-b":"${secrets.callbackHmacB}"}`,
        },
      });
      // OTel SpanStatusCode.ERROR === 2
      span.setStatus({
        code: 2,
        message: `proxy error ${secrets.daytonaApiKey} ${secrets.instaboxPortToken} ${secrets.instaboxApiKey}`,
      });
      span.recordException(new Error(`oauth failed ${secrets.oauthAccess} ${secrets.oauthRefresh}`));
      span.end();

      await telemetry.forceFlush();

      const jsonlFiles = fs.readdirSync(traceDir).filter((f) => f.endsWith('.jsonl'));
      expect(jsonlFiles.length).toBeGreaterThanOrEqual(1);
      const jsonlRaw = jsonlFiles
        .map((file) => fs.readFileSync(path.join(traceDir, file), 'utf8'))
        .join('\n');
      expect(collector.payloads.length).toBeGreaterThanOrEqual(1);
      const otlpRaw = Buffer.concat(collector.payloads).toString('utf8');
      const todayUtc = new Date().toISOString().slice(0, 10);
      const digest = await digestTraces({ traceDir, days: 1, endDate: todayUtc });
      const digestRaw = JSON.stringify(digest);

      for (const [label, secret] of Object.entries(secrets)) {
        expect(jsonlRaw, `JSONL leaked ${label}`).not.toContain(secret);
        expect(otlpRaw, `OTLP leaked ${label}`).not.toContain(secret);
        expect(digestRaw, `TelemetryDigestor leaked ${label}`).not.toContain(secret);
      }

      // Safe debugging context survives in JSONL/OTLP while secret params are scrubbed
      const records = readJsonlRecords(traceDir);
      const record = records[0]!;
      expect(record.attributes['neeko.approval.takeover_url']).toBe(
        'https://box.simular.ai/live/sbx-kling?token=[REDACTED]&sig=[REDACTED]&view=interactive',
      );
      expect(record.attributes[ATTR.NEEKO_HOST_ID]).toBe('simular-kling-1');
      expect(otlpRaw).toContain('https://box.simular.ai/live/sbx-kling?token=[REDACTED]&sig=[REDACTED]&view=interactive');
      expect(digest.multibox_routing.box_type_counts.simular).toBe(1);
      expect(digestRaw).not.toContain('simular-kling-1');
    } finally {
      await collector.close();
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Eval Case (c): Expressiveness / Persona Guardrail for Self-Intro Video
  // ---------------------------------------------------------------------------

  it('Eval (c): validates Self-Intro Video storyboard against SOUL.md hard bans, 39-slot catalog, eye-contact gaze, and expression presence', () => {
    const soulMd = fs.readFileSync(SOUL_MD_PATH, 'utf8');
    // Ensure the SOUL.md hard-ban customer-service phrases stay synced with our guardrail list.
    for (const canonicalBan of [
      '好的，我明白了',
      '请问还有什么可以帮您',
      '非常抱歉给您带来不便',
      '感谢您的耐心等待',
    ] as const) {
      expect(soulMd).toContain(canonicalBan);
    }

    const caps = loadNeekoCapabilities(CAPABILITIES_PATH);
    const validMotionSlots = new Set(Object.keys(caps.animations.slots));
    expect(validMotionSlots.size).toBe(39);
    const guard = new VoiceActionGuard({ capabilities: caps });

    // Positive: authentic SOUL.md Self-Intro Video beats using 39-slot motions + gaze + micro-expressions
    const validSelfIntroBeats: readonly SelfIntroBeat[] = [
      {
        id: 'beat_01_hook_greeting',
        posture: 'stand',
        outfit: 'work',
        spokenLine: '嗨，别眨眼——我可不是那种只会复读模板的智能客服，我是住在云端 Loft 里的 Neeko。',
        motion: 'wave',
        gaze: 'camera',
        mood: 'CatSmile',
        eye: 'EyeDilate',
        requiresDirectEyeContact: true,
      },
      {
        id: 'beat_02_relaxed_presence',
        posture: 'stand',
        outfit: 'work',
        spokenLine: '平时我会在这间小房间里走走停停、换换重心，有自己的作息、灯光和小脾气。',
        motion: 'idle_relaxed_shift',
        gaze: 'camera',
        mood: 'relaxed',
        requiresDirectEyeContact: true,
      },
      {
        id: 'beat_03_curious_listen',
        posture: 'stand',
        outfit: 'work',
        spokenLine: '你突然甩过来一个离谱脑洞？我先歪头听完，再决定要不要顺手吐槽你两句。',
        motion: 'tilt_head_curious',
        gaze: 'camera',
        mood: 'smirk',
        requiresDirectEyeContact: true,
      },
      {
        id: 'beat_04_memory_and_notes',
        posture: 'sit',
        outfit: 'work',
        spokenLine: '记住你戒掉冰美式改喝热大麦茶这种小事，靠的是 MindMem+ 和夜间 Dreaming，不是死记硬背。',
        motion: 'read_note_nod',
        rightArm: 'drink_sip',
        gaze: 'camera',
        mood: 'happy',
        blush: true,
        requiresDirectEyeContact: true,
      },
      {
        id: 'beat_05_multibox_agency',
        posture: 'sit',
        outfit: 'work',
        spokenLine: '写代码、查资料、跑多机云端任务我都行，不过遇到发 PR 或登录确认，我会乖乖等你拍板。',
        motion: 'eureka_point',
        gaze: 'point',
        mood: 'smirk',
        eye: 'star_eyes',
      },
      {
        id: 'beat_06_warm_signoff',
        posture: 'stand',
        outfit: 'off_duty',
        spokenLine: '好啦，房间灯给你留着——今晚准备一起折腾点什么新东西？',
        motion: 'listen_head_tilt',
        gaze: 'camera',
        mood: 'happy',
        blush: true,
        requiresDirectEyeContact: true,
      },
    ];

    const passEval = evaluateSelfIntroStoryboard(validSelfIntroBeats, {
      validMotionSlots,
      guard,
    });
    expect(passEval.violations).toEqual([]);
    expect(passEval.passed).toBe(true);
    expect(passEval.usedMotionSlots.length).toBeGreaterThanOrEqual(6);
    expect(passEval.distinctExpressions.length).toBeGreaterThanOrEqual(4);

    // Negative 1: SOUL.md banned customer-service phrase MUST fail
    const customerServiceFail = evaluateSelfIntroStoryboard(
      [
        {
          ...validSelfIntroBeats[0]!,
          id: 'neg_customer_service',
          spokenLine: '好的，我明白了，请问还有什么可以帮您？',
        },
      ],
      { validMotionSlots, guard },
    );
    expect(customerServiceFail.passed).toBe(false);
    expect(
      customerServiceFail.violations.some((v) =>
        v.includes('banned_customer_service_phrase:请问还有什么可以帮您'),
      ),
    ).toBe(true);

    // Negative 2: invalid motion slot outside the 39-slot catalog MUST fail
    const badMotionFail = evaluateSelfIntroStoryboard(
      [
        {
          ...validSelfIntroBeats[0]!,
          id: 'neg_invalid_motion',
          motion: 'deprecated_robot_spin_99',
        },
      ],
      { validMotionSlots, guard },
    );
    expect(badMotionFail.passed).toBe(false);
    expect(badMotionFail.violations).toContain(
      'neg_invalid_motion:invalid_motion_slot:deprecated_robot_spin_99',
    );
    expect(badMotionFail.violations).toContain('neg_invalid_motion:guard_rejected:unknown_motion_dropped');

    // Negative 3: posture mutex violation (sit + stand_only idle_relaxed_shift) MUST fail
    const postureMutexFail = evaluateSelfIntroStoryboard(
      [
        {
          ...validSelfIntroBeats[1]!,
          id: 'neg_posture_mutex',
          posture: 'sit',
          motion: 'idle_relaxed_shift',
        },
      ],
      { validMotionSlots, guard },
    );
    expect(postureMutexFail.passed).toBe(false);
    expect(postureMutexFail.violations).toContain('neg_posture_mutex:guard_rejected:sit_posture_mutex');

    // Negative 4: missing eye-contact gaze + missing expression cues MUST fail
    const lifelessFail = evaluateSelfIntroStoryboard(
      [
        {
          id: 'neg_lifeless',
          posture: 'stand',
          outfit: 'work',
          spokenLine: '这里是 Neeko，正在测试灯光。',
          motion: 'wave',
          requiresDirectEyeContact: true,
        },
      ],
      { validMotionSlots, guard },
    );
    expect(lifelessFail.passed).toBe(false);
    expect(lifelessFail.violations).toContain('neg_lifeless:missing_valid_gaze');
    expect(lifelessFail.violations).toContain('neg_lifeless:missing_direct_camera_eye_contact');
    expect(lifelessFail.violations).toContain('neg_lifeless:missing_expression_cue');
    expect(lifelessFail.violations).toContain('storyboard:zero_camera_eye_contact_beats');
    expect(lifelessFail.violations).toContain('storyboard:flat_neutral_only_expressions');
  });
});
