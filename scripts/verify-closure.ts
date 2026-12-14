/**
 * M6.1 — Deterministic 6-Act Life-Loop Closure Verification (local, 0-Docker).
 *
 * Exercises production code paths end-to-end without external LLM / microphone /
 * Docker dependencies:
 *   Act 1: IM preference reversal + remote task dispatch + 3D workstation typing
 *          + mood fluctuation + IM PerformanceCue expression/Foley.
 *   Act 2: Silent 3D room entry -> snapshot somaticPriming/somaticBias + active HUD.
 *   Act 3: Voice head pat (`voice.somatic_event`) + 20-day-old recall + energizing
 *          drink fast-recall (<25ms) + `<seg/>` CatSmile/EyeDilate + 100ms
 *          anticipation + WSS segment timing time-stretch.
 *   Act 4: Remote task approval + terminal callback -> Deferred Stage B narration,
 *          collaborative memory episode, affective feedback/residue.
 *   Act 5: 30-minute idle -> zero outbox/poll/projection traffic and zero
 *          SessionMonitor timer wake.
 *   Act 6: Offline telemetry digest (numeric-only, zero prose leak).
 *
 * Run: pnpm verify:closure   (or tsx scripts/verify-closure.ts)
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  PROTOCOL_VERSION,
  clampSomaticBiasProfile,
  createFixedClock,
  createInitialEmotionState,
  emotionToAvatarHint,
  PerformanceCueSchema,
  type AsrStreamProvider,
  type AsrStreamSession,
  type AuthStatus,
  type BrainDeltaEvent,
  type FastRecallRequest,
  type FastRecallResponse,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ServerToClientMessage,
  type TtsStreamProvider,
  type VoiceContextSnapshot,
  type VoiceServerMessage,
} from '../packages/protocol/src/index.js';
import { FileMemoryStore, removeTreeRobust } from '../packages/memory/src/index.js';
import type { SqliteBrainStore } from '../apps/brain/src/brain-store.js';
import { GovernedBrain } from '../apps/brain/src/governed-brain.js';
import { UnifiedProjectionBus } from '../apps/brain/src/projection-bus.js';
import { attachProjectionSubscribers } from '../apps/brain/src/projection-subscribers.js';
import {
  RemoteTaskCoordinator,
  type McpActionCaller,
} from '../apps/brain/src/remote-task-coordinator.js';
import { SessionMonitor } from '../apps/brain/src/session-monitor.js';
import { SplitBrainStore } from '../apps/brain/src/split-brain-store.js';
import type { BrainTransport } from '../apps/gateway/src/brain-transport.js';
import { VoiceBudgetTracker } from '../apps/gateway/src/voice/budget-tracker.js';
import {
  extractDualTrackSegment,
  DirectiveStreamParser,
} from '../apps/gateway/src/voice/directive-stream-parser.js';
import type {
  FastVoiceLlmClient,
  VoiceTurnStreamInput,
  VoiceTurnStreamResult,
} from '../apps/gateway/src/voice/fast-voice-llm.js';
import { VoiceActionGuard } from '../apps/gateway/src/voice/voice-action-guard.js';
import { VoiceSessionCoordinator } from '../apps/gateway/src/voice/voice-coordinator.js';
import type { VoiceSocketSender } from '../apps/gateway/src/voice/voice-ws-server.js';
import { DefaultTurnInterruptBus } from '../apps/client/src/audio/turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../apps/client/src/audio/voice-audio-stitcher.js';
import { VoiceSessionController } from '../apps/client/src/audio/voice-session-controller.js';
import { AvatarRuntime } from '../apps/client/src/engine/avatar-runtime.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../apps/client/src/engine/choreography-engine.js';
import { createSeededRng } from '../apps/client/src/engine/math.js';
import {
  DEFAULT_LOOK_TUNING,
  type AvatarRuntimeInputs,
} from '../apps/client/src/engine/types.js';
import type { SocketLike } from '../apps/client/src/live/connection-machine.js';
import { createSceneBridge } from '../apps/client/src/scene/scene-bridge.js';
import { ClientSessionOrchestrator } from '../apps/client/src/session/client-session-orchestrator.js';
import { createSceneBridgeSessionPort } from '../apps/client/src/session/scene-bridge-port.js';
import { VrmBodyRealizer } from '../apps/client/src/session/vrm-body-realizer.js';
import { runDigestCli } from './digest-telemetry.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CAPABILITIES_PATH = path.join(REPO_ROOT, 'apps', 'client', 'public', 'models', 'neeko_capabilities.json');
const FIXTURE_DATE = '2026-12-14';

export interface ClosureActResult {
  readonly act: number;
  readonly title: string;
  readonly passed: boolean;
  readonly checks: number;
  readonly failures: readonly string[];
  readonly evidence: Readonly<Record<string, unknown>>;
}

export interface ClosureVerificationResult {
  readonly ok: boolean;
  readonly acts: readonly ClosureActResult[];
  readonly checks: number;
  readonly failures: readonly string[];
}

class CheckCollector {
  public checks = 0;
  public readonly failures: string[] = [];

  public check(condition: boolean, label: string): boolean {
    this.checks += 1;
    if (!condition) this.failures.push(label);
    return condition;
  }
}

class ClosurePersonaProvider implements PersonaExpressionProvider {
  public readonly providerId = 'closure-persona';
  public readonly calls: Array<{
    readonly category: string | undefined;
    readonly untrusted: boolean | undefined;
    readonly summary: string | undefined;
  }> = [];

  public async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
    const fact = input.facts[0];
    this.calls.push({
      category: fact?.category,
      untrusted: fact?.untrusted,
      summary: fact?.summary,
    });
    const isMilestone = typeof fact?.details?.milestoneKind === 'string';
    if (isMilestone) {
      return {
        utterance: `人格化播报：${fact?.summary ?? '远程任务状态更新'}`,
        channel: 'im',
        priority: 'normal',
      };
    }
    return {
      utterance: '好呀，我记住啦，以后改喝热大麦茶。',
      channel: 'im',
      priority: 'normal',
      affectDelta: { dValence: 0.06, dArousal: 0.04, dAffection: 0.03 },
      performanceCue: {
        mood: 'cheerful',
        gaze: 'camera',
        gesture: 'wave',
        foleyCategory: 'emotion_giggle',
        fitPolicy: 'fit_audio',
        anticipationMs: 100,
      },
    } as PersonaExpressionOutput;
  }
}

class FakeHubSocket implements SocketLike {
  public readyState = 0;
  public onopen: (() => void) | null = null;
  public onmessage: ((ev: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public readonly sent: string[] = [];

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.readyState = 3;
  }

  public open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  public deliver(message: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function makeFakeAsr(): {
  readonly provider: AsrStreamProvider;
  readonly resolve: (turnId: number, text: string) => void;
} {
  const pending = new Map<number, (text: string) => void>();
  const provider: AsrStreamProvider = {
    providerId: 'closure-fake-asr',
    async startUtterance(turnId) {
      const session: AsrStreamSession = {
        turnId,
        async pushPcm() {},
        finishUtterance() {
          return new Promise<string>((resolve) => {
            pending.set(turnId, resolve);
          });
        },
        async abort() {
          pending.delete(turnId);
        },
        onPartial: () => () => {},
        onFinal: () => () => {},
        onError: () => () => {},
      };
      return session;
    },
  };
  return {
    provider,
    resolve: (turnId, text) => {
      const resolve = pending.get(turnId);
      if (resolve) {
        pending.delete(turnId);
        resolve(text);
      }
    },
  };
}

function makeFakeTts(): TtsStreamProvider {
  return {
    providerId: 'closure-fake-tts',
    async connect(turnId) {
      const chunkCbs: Array<(pcm: Uint8Array, seq: number) => void> = [];
      let seq = 0;
      return {
        turnId,
        async pushTextDelta(text) {
          const bytes = new Uint8Array(Math.max(4800, text.length * 2400));
          for (const cb of chunkCbs) cb(bytes, seq++);
        },
        async finishText() {},
        async abort() {},
        onPcmChunk(cb) {
          chunkCbs.push(cb);
          return () => {};
        },
        onError: () => () => {},
      };
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeAvatarInputs(
  command: AvatarRuntimeInputs['command'],
  ambientState: AvatarRuntimeInputs['ambientState'],
): AvatarRuntimeInputs {
  return {
    command,
    arousal: command.expressions.happy ?? 0.3,
    lookTuning: { ...DEFAULT_LOOK_TUNING },
    ...(ambientState ? { ambientState } : {}),
    touchDragActive: false,
    touchX: 0,
    touchY: 0,
    manualViseme: null,
    micActive: false,
    micAmplitude: 0,
    micViseme: 'aa',
    simulatedSpeechActive: false,
  };
}

export async function runClosureVerification(): Promise<ClosureVerificationResult> {
  const acts: ClosureActResult[] = [];
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m6-closure-'));
  const clock = createFixedClock('2026-12-14T01:00:00.000Z');
  const memoryStore = new FileMemoryStore({ rootDir: path.join(workspace, 'memory'), clock });
  await memoryStore.init();
  const splitStore = new SplitBrainStore({ dataRoot: workspace, clock });
  splitStore.init();
  const brainStore = splitStore as unknown as SqliteBrainStore;
  const bus = new UnifiedProjectionBus({ maxHistory: 200 });
  const provider = new ClosurePersonaProvider();
  const mcpCalls: string[] = [];
  const mcpCaller: McpActionCaller = {
    invokeControlTool: async (toolName, args) => {
      mcpCalls.push(toolName);
      if (toolName === 'tasks.submit') {
        return {
          isError: false,
          text: JSON.stringify({
            jobId: 'job_closure_task',
            requestId: String(args['requestId']),
            status: 'running',
            acceptedAt: clock.nowIso(),
          }),
        };
      }
      if (toolName === 'tasks.approve') {
        return {
          isError: false,
          text: JSON.stringify({
            jobId: String(args['jobId']),
            accepted: true,
            status: 'running',
            message: 'approved by closure verification',
          }),
        };
      }
      if (toolName === 'tasks.status') {
        return {
          isError: false,
          text: JSON.stringify({
            jobId: String(args['jobId']),
            status: 'completed',
            summary: '闭包验证修复已通过 CI',
            artifactRefs: [{ kind: 'pr', label: 'PR #999', uri: 'https://github.com/cs1lion/Neeko/pull/999' }],
            updatedAt: clock.nowIso(),
          }),
        };
      }
      if (toolName === 'tasks.cancel') {
        return {
          isError: false,
          text: JSON.stringify({
            jobId: String(args['jobId']),
            accepted: true,
            status: 'cancelled',
          }),
        };
      }
      return { isError: true, text: `unexpected control tool ${toolName}` };
    },
  };
  const coordinator = new RemoteTaskCoordinator({
    brainStore,
    mcpPlugin: mcpCaller,
    clock,
    hostId: 'simbox',
    projectionBus: bus,
  });
  let brainRef: GovernedBrain | null = null;
  const sessionMonitor = new SessionMonitor({
    brainStore,
    mcpCaller,
    projectionBus: bus,
    clock,
    pollIntervalMs: 60_000,
    onMilestone: (milestone) => {
      if (brainRef) {
        void brainRef.narrateSessionMilestone(milestone).catch(() => undefined);
      }
    },
  });
  const brain = new GovernedBrain({
    brainStore,
    memoryStore,
    clock,
    workerId: 'm6-closure-worker',
    personaProvider: provider,
    remoteTaskCoordinator: coordinator,
    projectionBus: bus,
    sessionMonitor,
    soulLoader: async () => ({ loaded: true, content: 'Neeko soul', path: 'soul/CORE.md' }),
    toolRoutingLoader: async () => ({ loaded: true, content: '', path: 'soul/ops/tool-routing.md' }),
  });
  brainRef = brain;
  const deltas: BrainDeltaEvent[] = [];
  const subscribersReady = await (async () => {
    await brain.start();
    brain.onDelta((events) => {
      deltas.push(...events);
    });
    const subscribers = attachProjectionSubscribers({
      brainStore: splitStore,
      projectionBus: bus,
      memoryStore,
      publishDeltas: (events) => brain.publishSystemDeltas(events),
      clock,
    });
    return subscribers;
  })();

  try {
    // Seed 20-day-old shared memory + old coffee preference.
    const oldBookEp = splitStore.appendEpisode({
      id: 'ep_closure_old_book',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '二十天前在旧书店淘到绝版推理小说',
      content: '二十天前主人去旧书店淘到一本绝版推理小说，特别开心。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-24T10:00:00.000Z',
    });
    const oldCoffeeEp = splitStore.appendEpisode({
      id: 'ep_closure_old_coffee',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '主人以前每天早上喝冰美式咖啡',
      content: '主人说自己每天早上都要来一杯冰美式咖啡。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-11-24T08:00:00.000Z',
    });
    splitStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '喜欢冰美式咖啡',
      items: [
        {
          text: '喜欢冰美式咖啡',
          epistemicKind: 'observation',
          confidence: 0.92,
          episodeIds: [oldCoffeeEp.id],
          resolved: false,
          updatedAt: '2026-11-24T08:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [oldCoffeeEp.id],
      triggerCues: ['咖啡', '冰美式', '提神', '喝什么'],
      evidenceSessionCount: 2,
    });
    splitStore.upsertMentalStateSlot({
      slotKey: 'shared.emotional_event',
      summaryText: '二十天前在旧书店淘到绝版推理小说',
      items: [
        {
          text: '二十天前在旧书店淘到绝版推理小说',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [oldBookEp.id],
          resolved: false,
          updatedAt: '2026-11-24T10:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [oldBookEp.id],
      triggerCues: ['旧书店', '绝版', '推理小说', '二十天前'],
      evidenceSessionCount: 1,
    });
    subscribersReady.sync();

    // =========================================================================
    // Act 1 — IM preference reversal + remote task + workstation + mood + cue
    // =========================================================================
    {
      const c = new CheckCollector();
      const beforeSnap = await brain.getSnapshot();
      const beforeMood = beforeSnap.emotionState.current;

      await brain.enqueueEvent({
        id: 'evt_closure_im_reversal',
        source: 'user_im',
        idempotencyKey: 'closure:im:reversal',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: {
          text: '最近胃不舒服，戒了冰美式，以后改喝热大麦茶了',
          channelId: 'im_closure',
        },
      });
      await brain.flush();

      const slots = splitStore.listMentalStateSlots('neeko');
      const prefSlot = slots.find((s) => s.slotKey === 'user.preference_life');
      const oldSuperseded = prefSlot?.items.some(
        (i) => i.superseded === true && i.text.includes('冰美式'),
      );
      const newActive = prefSlot?.items.some(
        (i) => i.superseded !== true && i.text.includes('热大麦茶'),
      );
      c.check(Boolean(prefSlot), 'preference slot exists');
      c.check(Boolean(oldSuperseded), 'old iced americano observation superseded');
      c.check(Boolean(newActive), 'hot barley tea observation active');
      c.check(
        (prefSlot?.triggerCues ?? []).some((cue) => cue.includes('大麦茶') || cue.includes('热饮')),
        'barley tea trigger cues merged',
      );

      const afterSnap = await brain.getSnapshot();
      const afterMood = afterSnap.emotionState.current;
      const moodDelta = {
        valence: Number((afterMood.valence - beforeMood.valence).toFixed(4)),
        arousal: Number((afterMood.arousal - beforeMood.arousal).toFixed(4)),
        affection: Number((afterMood.affection - beforeMood.affection).toFixed(4)),
      };
      c.check(
        Math.abs(moodDelta.valence) + Math.abs(moodDelta.arousal) + Math.abs(moodDelta.affection) > 0.005,
        'MoodVector fluctuates after IM appraisal',
      );
      c.check(
        Object.values(afterMood).every((v) => typeof v === 'number' && Number.isFinite(v)),
        'MoodVector finite',
      );

      const recentOutbox = splitStore.listRecentOutbox(10);
      const cueMsg = recentOutbox.find((m) => m.metadata?.performanceCue !== undefined);
      const cueParsed =
        cueMsg?.metadata?.performanceCue !== undefined
          ? PerformanceCueSchema.safeParse(cueMsg.metadata.performanceCue)
          : null;
      c.check(Boolean(cueMsg), 'IM outbox carries performanceCue metadata');
      c.check(cueParsed?.success === true, 'performanceCue parses as unified IR');
      c.check(
        cueParsed?.success === true &&
          cueParsed.data.source === 'im_stage_b' &&
          cueParsed.data.mood === 'happy' &&
          cueParsed.data.gesture === 'wave' &&
          cueParsed.data.foleyCategory === 'emotion_giggle',
        'IM Stage B cue normalized (cheerful->happy, foley/gesture preserved)',
      );

      const bridge = createSceneBridge(afterSnap.avatarCommand, afterMood.arousal);
      const foleyCalls: string[] = [];
      bridge.voiceController = {
        turnBus: { getCurrentTurnId: () => 1 },
        playFoley: async (category: string) => {
          foleyCalls.push(category);
          return true;
        },
      } as unknown as VoiceSessionController;
      const realizer = new VrmBodyRealizer({
        bridge,
        getTurnId: () => 1,
        getBodyState: () => ({ posture: 'stand', outfit: 'work', lastInteractionSec: 0 }),
        onFoley: (category) => foleyCalls.push(category),
        markActivity: () => {},
      });
      if (cueParsed?.success) realizer.applyPerformanceCue(cueParsed.data);
      c.check(foleyCalls.includes('emotion_giggle'), 'IM cue triggers Foley on VRM realizer');
      c.check(bridge.inputs.command.gesture === 'wave', 'IM cue drives 3D gesture');

      const submit = await coordinator.submitTask({
        requestId: 'req_closure_task_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { budgetUsd: 1.5 },
      });
      c.check(submit.created && submit.jobId === 'job_closure_task', 'remote task submitted');
      const session = splitStore.getAgentSessionByJobId('job_closure_task');
      c.check(session?.status === 'running', 'agent session running after submit');
      const ambient = splitStore.getAmbientState();
      c.check(ambient?.activeTool?.status === 'running', 'room ambient activeTool running');

      const runtime = new AvatarRuntime({ rng: createSeededRng(42) });
      const inputs = makeAvatarInputs(
        emotionToAvatarHint(afterSnap.emotionState, clock.nowMs()),
        ambient ?? undefined,
      );
      for (let i = 0; i < 180; i += 1) runtime.step(1 / 60, inputs);
      c.check(runtime.frame.activity.lifeMode === 'task_focus', '3D enters task_focus');
      c.check(
        runtime.frame.activity.recommendedMotion === 'typing_desk',
        '3D workstation motion typing_desk',
      );

      acts.push({
        act: 1,
        title: 'IM reversal + remote task + workstation typing + mood + PerformanceCue',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          moodDelta,
          cue: cueParsed?.success ? cueParsed.data : null,
          foley: foleyCalls,
          taskJobId: submit.jobId,
          sessionId: session?.sessionId ?? null,
          activity: {
            lifeMode: runtime.frame.activity.lifeMode,
            motion: runtime.frame.activity.recommendedMotion,
          },
        },
      });
    }

    // =========================================================================
    // Act 2 — Silent room entry: 0ms somaticPriming + somaticBias + HUD
    // =========================================================================
    {
      const c = new CheckCollector();
      const snapshot = await brain.getSnapshot();
      c.check(snapshot.somaticPriming !== null && snapshot.somaticPriming !== undefined, 'snapshot has somaticPriming');
      c.check(snapshot.somaticBias !== null && snapshot.somaticBias !== undefined, 'snapshot has somaticBias');
      c.check(
        Object.values(snapshot.somaticBias ?? {}).every(
          (v) => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1,
        ),
        'snapshot somaticBias within [-1,1]',
      );
      c.check(
        (snapshot.activeAgentSessions ?? []).some((s) => s.jobId === 'job_closure_task'),
        'snapshot activeAgentSessions includes task for HUD',
      );
      c.check(
        snapshot.ambientState.activeTool?.status === 'running',
        'snapshot ambient HUD shows active workstation task',
      );

      const bridge = createSceneBridge(snapshot.avatarCommand, snapshot.emotionState.current.arousal);
      let primingApplied = 0;
      const originalApplyPriming = bridge.runtime.choreography.applySomaticPriming.bind(
        bridge.runtime.choreography,
      );
      bridge.runtime.choreography.applySomaticPriming = (priming, bodyState, turnId) => {
        primingApplied += 1;
        return originalApplyPriming(priming, bodyState, turnId);
      };
      const sockets: FakeHubSocket[] = [];
      const stateHolder: { value: { activeAgentSessions?: readonly unknown[] } | null } = {
        value: null,
      };
      const readState = () => stateHolder.value;
      let capturedVoiceUrl: string | undefined;
      const authStatus: AuthStatus = {
        authenticated: true,
        authRequired: false,
        debugRoutesEnabled: false,
        voiceEnabled: true,
      };
      const orchestrator = new ClientSessionOrchestrator({
        scene: createSceneBridgeSessionPort(bridge),
        wsUrl: 'ws://closure.local/ws',
        voiceWsUrl: 'ws://closure.local/ws/voice',
        createSocket: () => {
          const sock = new FakeHubSocket();
          sockets.push(sock);
          return sock;
        },
        createVoiceController: (options) => {
          capturedVoiceUrl = options.wsUrl;
          return new VoiceSessionController(options);
        },
        fetchAuthStatus: async () => authStatus,
        onConnectionState: (state) => {
          stateHolder.value = state;
        },
      });
      await orchestrator.start();
      const sock = sockets[0]!;
      sock.open();
      const deliverStart = performance.now();
      sock.deliver({
        protocolVersion: PROTOCOL_VERSION,
        serverEpoch: 'closure-epoch',
        seq: 1,
        timestamp: clock.nowIso(),
        type: 'session.snapshot',
        snapshot,
      });
      const primingLatencyMs = Number((performance.now() - deliverStart).toFixed(3));
      const expectedBias = clampSomaticBiasProfile(snapshot.somaticBias ?? {});
      c.check(primingApplied === 1, 'room-entry somaticPriming applied once at 0ms');
      c.check(primingLatencyMs < 50, 'room-entry priming applied within 50ms local delivery');
      c.check(
        bridge.inputs.somaticBias !== null &&
          bridge.inputs.somaticBias !== undefined &&
          JSON.stringify(bridge.inputs.somaticBias) === JSON.stringify(expectedBias),
        'room-entry somaticBias applied to scene bridge (clamped)',
      );
      c.check(
        Boolean(
          (readState()?.activeAgentSessions as Array<{ jobId?: string | null }> | undefined)?.some(
            (s) => s.jobId === 'job_closure_task',
          ),
        ),
        'client HUD state carries active workstation session',
      );
      c.check(capturedVoiceUrl === 'ws://closure.local/ws/voice', 'voice socket URL stays separate /ws/voice');
      orchestrator.dispose();

      acts.push({
        act: 2,
        title: 'Silent room entry 0ms somaticPriming + somaticBias + active HUD',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          primingLatencyMs,
          somaticPriming: snapshot.somaticPriming,
          somaticBias: expectedBias,
          activeSessions: (snapshot.activeAgentSessions ?? []).map((s) => s.sessionId),
        },
      });
    }

    // =========================================================================
    // Act 3 — Voice call: somatic event + fast recall + <seg/> expressions/timing
    // =========================================================================
    {
      const c = new CheckCollector();
      const queryText = '二十天前我在旧书店淘到了什么绝版书？最近喝什么提神';
      const recallStarted = performance.now();
      const recall = await brain.fastRecall({ userText: queryText });
      const recallWallMs = Number((performance.now() - recallStarted).toFixed(3));
      c.check(recall.hit, 'fast-recall hit');
      c.check(recall.latencyMs < 25 && recallWallMs < 25, 'fast-recall < 25ms');
      c.check(
        recall.note.includes('大麦茶') || recall.note.includes('热大麦茶'),
        'fast-recall note contains barley tea',
      );
      c.check(
        recall.note.includes('绝版') || recall.note.includes('推理小说') || recall.note.includes('旧书店'),
        'fast-recall note contains old book memory',
      );

      // Gateway voice session: head pat somatic event + fast-recall note injection.
      const tmpVoiceUsage = path.join(workspace, 'voice-usage.json');
      const budget = new VoiceBudgetTracker({
        usageFilePath: tmpVoiceUsage,
        monthlyBudgetCny: 50,
        clock,
      });
      await budget.init();
      const asr = makeFakeAsr();
      const llmInputs: VoiceTurnStreamInput[] = [];
      let llmStartedAt = 0;
      const transport: BrainTransport = {
        healthCheck: async () => true,
        getSnapshot: async () => {
          throw new Error('unused in closure');
        },
        getVoiceContext: async (): Promise<VoiceContextSnapshot> => ({
          soulExcerpt: 'Neeko',
          emotionState: createInitialEmotionState(clock.nowIso()),
          recentDiarySummary: '',
          recentTurnHighlights: [],
          pendingApprovalsSummary: [],
          availableTools: [],
        }),
        enqueueEvent: async () => ({ inserted: true }),
        simulate: async () => ({ eventId: 'closure_sim', inserted: true }),
        debugEmotion: async () => ({}),
        debugDreaming: async () => ({}),
        fastRecall: async (input: FastRecallRequest, options?: { signal?: AbortSignal }) => {
          if (options?.signal?.aborted) throw new Error('aborted');
          return brain.fastRecall(input);
        },
      };
      const llm: FastVoiceLlmClient = {
        async streamTurn(input): Promise<VoiceTurnStreamResult> {
          llmStartedAt = performance.now();
          llmInputs.push(input);
          input.onTextDelta('记得呀，你淘到绝版推理小说，最近喝热大麦茶提神。');
          return {
            fullText: '记得呀，你淘到绝版推理小说，最近喝热大麦茶提神。',
            toolDispatchRequests: [],
          };
        },
        async summarizeCall() {
          return { summaryText: '聊了旧书和大麦茶。', todos: [] };
        },
      };
      const voiceCoordinator = new VoiceSessionCoordinator({
        brainTransport: transport,
        asrProvider: asr.provider,
        ttsProvider: makeFakeTts(),
        llmClient: llm,
        budgetTracker: budget,
        clock,
      });
      const serverMessages: VoiceServerMessage[] = [];
      let open = true;
      const sender: VoiceSocketSender = {
        sendJson: (message) => serverMessages.push(message),
        sendBinary: () => undefined,
        close: () => {
          open = false;
        },
        isOpen: () => open,
      };
      const handle = voiceCoordinator.onConnect({
        sessionId: 'vs_closure',
        replacedPrior: false,
        socket: sender,
      });
      await handle.onClientMessage?.({
        type: 'voice.hello',
        protocolVersion: PROTOCOL_VERSION,
        clientSampleRateHz: 48_000,
        vadProfile: 'headset',
        mode: 'vad',
      });
      await handle.onClientMessage?.({
        type: 'voice.somatic_event',
        kind: 'head_pat',
        zone: 'head',
        summary: '主人轻轻摸了摸 Neeko 的头',
        escalationLevel: 1,
      });
      await handle.onClientMessage?.({ type: 'voice.utterance.start', turnId: 1 });
      const endPromise = handle.onClientMessage?.({ type: 'voice.utterance.end', turnId: 1 });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const utteranceResolvedAt = performance.now();
      asr.resolve(1, queryText);
      await endPromise;
      await waitFor(() => llmInputs.length === 1);
      const ttfaAfterRecallMs = Number((llmStartedAt - utteranceResolvedAt).toFixed(3));
      const prompt = llmInputs[0]?.systemPrompt ?? '';
      c.check(prompt.includes('即时记忆召回'), 'voice prompt contains fast-recall block');
      c.check(
        prompt.includes('大麦茶') && (prompt.includes('绝版') || prompt.includes('推理小说')),
        'voice prompt carries hot barley tea + old book recall',
      );
      c.check(prompt.includes('房间即时互动'), 'voice prompt contains voice.somatic_event block');
      c.check(prompt.includes('主人轻轻摸了摸 Neeko 的头'), 'head pat summary reaches prompt');
      c.check(!serverMessages.some((m) => m.type === 'voice.turn_aborted'), 'somatic_event does not abort turn');
      c.check(ttfaAfterRecallMs < 120, 'fast-recall does not inflate voice TTFA (>120ms)');
      await handle.onClose?.('client_close');

      // `<seg/>` directive guard -> CatSmile/EyeDilate + 100ms anticipation + WSS time stretch.
      const guard = new VoiceActionGuard({ capabilitiesPath: CAPABILITIES_PATH });
      const rawScript =
        '<seg mood="CatSmile" eye="EyeDilate" motion="wave" fit="fit_audio" anticipation="100"/>我帮你把旧书和茶都记着呢。';
      const parsedAttrs: Record<string, string>[] = [];
      const parsedTexts: string[] = [];
      const parser = new DirectiveStreamParser(
        {
          onDirective: (attrs) => parsedAttrs.push(attrs),
          onText: (text) => parsedTexts.push(text),
        },
        { allowMultiSegment: true, maxSegments: 4 },
      );
      parser.push(rawScript);
      parser.finish();
      const split = extractDualTrackSegment(parsedAttrs[0] ?? {});
      const guarded = guard.guardWithReport(split.avatarRawAttrs, {
        posture: 'stand',
        outfit: 'work',
        lastInteractionSec: 0,
      });
      c.check(parsedAttrs.length === 1 && parsedTexts.join('').length > 0, '<seg/> parser isolates text + attrs');
      c.check(
        guarded.directive.mood === 'CatSmile' && guarded.directive.eye === 'EyeDilate',
        '<seg/> guard keeps CatSmile + EyeDilate',
      );
      c.check(guarded.directive.fitPolicy === 'fit_audio', '<seg/> audio fitPolicy parsed');

      const turnBus = new DefaultTurnInterruptBus(0);
      const engine = new ChoreographyEngine();
      engine.attachTurnBus(turnBus);
      // Simulate real loaded VRMA clip duration (1.8s) so actual 1.2s audio stretches within [0.85, 1.35].
      engine.setClipDuration('wave', 1.8);
      const bodyState = { posture: 'stand' as const, outfit: 'work' as const, lastInteractionSec: 0 };
      engine.queueDirectiveForSegment(
        {
          turnId: 1,
          source: 'llm',
          priority: 2,
          directive: guarded.directive,
          bodyState,
        },
        0,
      );
      let anticipationCount = 0;
      let anticipationLeadMs = 0;
      let sawInhaleFoley = false;
      let maxTimeScale = 1;
      const stitcher = new VoiceAudioStitcher({
        enqueuePcm24: () => {},
        clearPlayback: () => {},
        turnBus,
        anticipationLeadMs: 100,
        onSegmentAnticipation: (turnId, segId, leadMs) => {
          anticipationCount += 1;
          anticipationLeadMs = leadMs;
          engine.applySegmentAnticipation(turnId, segId, leadMs);
        },
        onSegmentStart: (turnId, segId, timing) => {
          engine.onSegmentStart(turnId, segId, {
            ...(timing.estDurationMs !== null ? { estDurationMs: timing.estDurationMs } : {}),
            actualDurationMs: timing.actualDurationMs,
          });
        },
        onSegmentEnd: (turnId, segId) => {
          engine.onSegmentEnd(turnId, segId);
        },
      });
      stitcher.registerSegmentBoundary(1, 0, 0, 500, 2_000);
      stitcher.handleDownlinkTtsPcm(1, new Uint8Array(Math.round(2.2 * 24_000 * 2)));
      stitcher.updateSegmentTiming(1, 0, 500, 1_200);
      const choreoFrame = createInitialChoreographyFrameOutput();
      let elapsedSec = 0;
      let sawCatSmile = false;
      let sawEyeDilate = false;
      for (let ms = 16; ms <= 2_200; ms += 16) {
        stitcher.advancePlaybackClock(1, ms);
        elapsedSec += 0.016;
        engine.step(0.016, elapsedSec, 'stand', 'work', choreoFrame);
        if (engine.getActiveAnticipationFoley() === 'breath_inhale') sawInhaleFoley = true;
        const scale = engine.getActiveSegmentTimeScale();
        if (Number.isFinite(scale) && scale > maxTimeScale) maxTimeScale = scale;
        if (choreoFrame.expressionOverrides.CatSmile > 0.5) sawCatSmile = true;
        if (choreoFrame.expressionOverrides.EyeDilate > 0.5) sawEyeDilate = true;
      }
      stitcher.dispose();
      c.check(anticipationCount === 1 && anticipationLeadMs === 100, '100ms segment anticipation fired');
      c.check(sawInhaleFoley, 'anticipation drives breath_inhale Foley');
      c.check(sawCatSmile, '<seg/> drives CatSmile expression override');
      c.check(sawEyeDilate, '<seg/> drives EyeDilate expression override');
      c.check(maxTimeScale > 1 && maxTimeScale <= 1.35, 'WSS segment timing drives safe time stretch');

      acts.push({
        act: 3,
        title: 'Voice somatic event + fast-recall + <seg/> expressions + anticipation/time-stretch',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          recall: {
            hit: recall.hit,
            latencyMs: recall.latencyMs,
            wallMs: recallWallMs,
            note: recall.note,
          },
          voice: {
            ttfaAfterRecallMs,
            promptHasRecall: prompt.includes('即时记忆召回'),
            promptHasSomatic: prompt.includes('房间即时互动'),
          },
          directive: {
            guarded: guarded.directive,
            guardFlags: guarded.guardFlags,
            anticipationCount,
            anticipationLeadMs,
            sawInhaleFoley,
            sawCatSmile,
            sawEyeDilate,
            maxTimeScale: Number(maxTimeScale.toFixed(3)),
          },
        },
      });
    }

    // =========================================================================
    // Act 4 — Remote task approval + terminal -> narration + memory + affect
    // =========================================================================
    {
      const c = new CheckCollector();
      const deltaStart = deltas.length;
      await brain.enqueueEvent({
        id: 'evt_closure_need_approval',
        source: 'mcp_host',
        idempotencyKey: 'closure:mcp:need',
        timestamp: clock.nowIso(),
        trustLevel: 'untrusted',
        payload: {
          eventId: 'evt_host_need_closure',
          jobId: 'job_closure_task',
          requestId: 'req_closure_task_1',
          hostId: 'simbox',
          timestamp: clock.nowIso(),
          kind: 'need_approval',
          approvalId: 'remote_appr_closure',
          actionType: 'git.push',
          target: 'cs1lion/Neeko@main',
          summary: '准备推送闭包验证分支',
          riskLevel: 'high',
        },
      });
      await brain.flush();
      await brain.flushMilestoneNarrations();

      const approval = splitStore.listPendingApprovals()[0];
      const waitingTask = splitStore.getRemoteTask('job_closure_task');
      c.check(approval !== undefined, 'need_approval creates local DeferredApproval');
      c.check(waitingTask?.status === 'waiting_approval', 'remote task waiting_approval');
      const waitingMilestone = deltas
        .slice(deltaStart)
        .find((d) => d.kind === 'session.milestone' && d.milestoneKind === 'waiting_approval');
      c.check(waitingMilestone !== undefined, 'waiting_approval milestone emitted');
      c.check(
        waitingMilestone?.kind === 'session.milestone' &&
          waitingMilestone.untrusted === true &&
          waitingMilestone.utterance.includes('人格化播报'),
        'Deferred Stage B personalizes waiting milestone (untrusted)',
      );
      c.check(
        provider.calls.some(
          (call) => call.category === 'remote_task_waiting_approval' && call.untrusted === true,
        ),
        'persona received untrusted waiting_approval ToolFact',
      );
      const rawEpisode = splitStore
        .listEpisodesAfterSeq(0)
        .find((ep) => ep.id === 'ep_collab_raw_evt_closure_need_approval');
      c.check(rawEpisode?.tainted === true, 'raw external callback stored tainted');

      const approveDeltaStart = deltas.length;
      await brain.enqueueEvent({
        id: 'evt_closure_approve',
        source: 'approval_decision',
        idempotencyKey: 'closure:approve',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: approval?.id ?? 'missing', decision: 'approved' },
      });
      await brain.flush();
      c.check(mcpCalls.includes('tasks.approve'), 'approval decision forwarded to host tasks.approve');
      const runningTask = splitStore.getRemoteTask('job_closure_task');
      c.check(runningTask?.status === 'running', 'task resumes running after approval');
      const approvalRecord = approval ? splitStore.getApproval(approval.id) : null;
      c.check(approvalRecord?.status === 'executed', 'local approval finalized executed');
      const decisionEpisode = approval
        ? splitStore.getEpisodesByIds([`ep_collab_approval_${approval.id}`])
        : [];
      c.check(decisionEpisode.length === 1, 'collaborative approval-decision episode persisted');
      c.check(
        deltas.slice(approveDeltaStart).some((d) => d.kind === 'approval.updated'),
        'approval.updated delta fanned out',
      );

      const beforeComplete = (await memoryStore.loadLiveMoodState(clock)).state;
      const completeDeltaStart = deltas.length;
      await brain.enqueueEvent({
        id: 'evt_closure_completed',
        source: 'mcp_host',
        idempotencyKey: 'closure:mcp:completed',
        timestamp: clock.nowIso(),
        trustLevel: 'untrusted',
        payload: {
          eventId: 'evt_host_completed_closure',
          jobId: 'job_closure_task',
          requestId: 'req_closure_task_1',
          hostId: 'simbox',
          timestamp: clock.nowIso(),
          kind: 'completed',
          summary: '闭包验证修复已通过 CI',
          artifactRefs: [
            { kind: 'pr', label: 'PR #999', uri: 'https://github.com/cs1lion/Neeko/pull/999' },
          ],
        },
      });
      await brain.flush();
      await brain.flushMilestoneNarrations();
      await subscribersReady.affective?.flush();

      const completedTask = splitStore.getRemoteTask('job_closure_task');
      const completedSession = splitStore.getAgentSessionByJobId('job_closure_task');
      c.check(completedTask?.status === 'completed', 'remote task completed');
      c.check(completedSession?.status === 'completed', 'agent session completed');
      const completedMilestone = deltas
        .slice(completeDeltaStart)
        .find((d) => d.kind === 'session.milestone' && d.milestoneKind === 'completed');
      c.check(
        completedMilestone?.kind === 'session.milestone' &&
          completedMilestone.untrusted === true &&
          completedMilestone.utterance.includes('闭包验证修复已通过 CI'),
        'completion milestone narrated via Deferred Stage B',
      );
      const terminalEpisodes = splitStore
        .listEpisodesAfterSeq(0)
        .filter((ep) => ep.id.startsWith('ep_collab_task_job_closure_task_completed'));
      c.check(terminalEpisodes.length >= 1, 'collaborative remote-task terminal episode persisted');
      c.check(
        terminalEpisodes.every((ep) => ep.origin === 'agent_inferred'),
        'terminal collaborative episode marked agent_inferred',
      );
      const afterComplete = (await memoryStore.loadLiveMoodState(clock)).state;
      c.check(
        afterComplete.current.valence > beforeComplete.current.valence,
        'affective feedback lifts valence on milestone completion',
      );
      c.check(
        afterComplete.activeMoment?.type === 'milestone_celebration',
        'milestone_celebration ActiveMoment emitted',
      );
      const residueEpisodes = splitStore
        .listEpisodesAfterSeq(0)
        .filter((ep) => ep.source === 'affect_appraisal');
      c.check(residueEpisodes.length >= 1, 'affective residue episode persisted');

      acts.push({
        act: 4,
        title: 'Remote task approval/terminal -> Stage B narration + memory + affect',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          approvalId: approval?.id ?? null,
          waitingUtterance:
            waitingMilestone?.kind === 'session.milestone' ? waitingMilestone.utterance : null,
          completedUtterance:
            completedMilestone?.kind === 'session.milestone' ? completedMilestone.utterance : null,
          terminalEpisodes: terminalEpisodes.map((e) => e.id),
          valences: {
            before: beforeComplete.current.valence,
            after: afterComplete.current.valence,
          },
          activeMoment: afterComplete.activeMoment?.type ?? null,
        },
      });
    }

    // =========================================================================
    // Act 5 — 30-minute idle: zero traffic & zero SessionMonitor timer
    // =========================================================================
    {
      const c = new CheckCollector();
      c.check(!sessionMonitor.isRunning(), 'SessionMonitor auto-stopped after terminal session');
      c.check(sessionMonitor.syncRunningState() === false, 'no active sessions remain');
      const outboxCountBefore = splitStore.listRecentOutbox(100).length;
      const mcpCallsBefore = mcpCalls.length;
      const deltasBefore = deltas.length;
      clock.advanceMs(30 * 60_000);
      // In cloud-sleep / idle mode tick() is disabled; no timers should fire traffic.
      c.check(!sessionMonitor.isRunning(), 'SessionMonitor timer remains stopped during 30m idle');
      c.check(splitStore.listRecentOutbox(100).length === outboxCountBefore, 'zero idle outbox traffic');
      c.check(mcpCalls.length === mcpCallsBefore, 'zero idle MCP polling traffic');
      c.check(deltas.length === deltasBefore, 'zero idle projection/outbox deltas');
      c.check(
        splitStore.listAgentSessions({ statuses: ['queued', 'running', 'durable_sleep', 'waiting_approval'] })
          .length === 0,
        'no non-terminal sessions during idle',
      );

      acts.push({
        act: 5,
        title: '30-minute idle: zero traffic & zero SessionMonitor wake',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          monitorRunning: sessionMonitor.isRunning(),
          outboxCountBefore,
          mcpCallsBefore,
          deltasBefore,
        },
      });
    }

    // =========================================================================
    // Act 6 — Offline telemetry digest (numeric-only, zero prose leak)
    // =========================================================================
    {
      const c = new CheckCollector();
      const traceDir = path.join(workspace, 'traces');
      const outDir = path.join(workspace, 'telemetry-digest');
      const baselinePath = path.join(workspace, 'baseline.json');
      await fs.mkdir(traceDir, { recursive: true });
      await fs.writeFile(
        baselinePath,
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: '2026-12-14T00:00:00.000Z',
          chaos: {},
          agent: {},
          memory: { fast_recall_p95_ms: 2.5 },
          sync: {},
          self_evo: {},
        }),
        'utf8',
      );
      const sensitive = 'SECRET_PROSE_CLOSURE_DO_NOT_LEAK';
      const spanRecord = {
        trace_id: '1'.repeat(32),
        span_id: '2'.repeat(16),
        parent_span_id: null,
        service: 'neeko-gateway',
        name: 'neeko.embodiment.act',
        kind: 'INTERNAL',
        start_ns: '1000000000',
        end_ns: '1005000000',
        duration_ms: 5,
        attributes: {
          'neeko.embodiment.event_kind': 'segment_drift',
          'neeko.embodiment.segment_start_drift_ms': 20,
          'neeko.embodiment.tts_vendor': 'minimax',
          'neeko.prompt.content': sensitive,
        },
      };
      await fs.writeFile(
        path.join(traceDir, `${FIXTURE_DATE}-gateway-closure.jsonl`),
        `${JSON.stringify(spanRecord)}\n`,
        'utf8',
      );
      const digestRes = await runDigestCli(
        [
          '--days=1',
          `--date=${FIXTURE_DATE}`,
          `--trace-dir=${traceDir}`,
          `--out-dir=${outDir}`,
          `--baseline=${baselinePath}`,
        ],
        { now: new Date('2026-12-14T12:00:00.000Z'), stdout: () => {} },
      );
      c.check(digestRes.outputPath !== null, 'telemetry digest output written');
      const digestText =
        digestRes.outputPath !== null ? await fs.readFile(digestRes.outputPath, 'utf8') : '';
      c.check(digestRes.digest?.window.spans_ingested === 1, 'telemetry digest ingested 1 numeric span');
      c.check(!digestText.includes(sensitive), 'telemetry digest leaks zero prose');

      acts.push({
        act: 6,
        title: 'Offline telemetry digest: numeric-only & zero prose leak',
        passed: c.failures.length === 0,
        checks: c.checks,
        failures: c.failures,
        evidence: {
          outputPath: digestRes.outputPath,
          spansIngested: digestRes.digest?.window.spans_ingested ?? 0,
          filesScanned: digestRes.digest?.window.files_scanned ?? 0,
        },
      });
    }
  } finally {
    subscribersReady.dispose();
    sessionMonitor.dispose();
    await brain.stop().catch(() => undefined);
    splitStore.close();
    await removeTreeRobust(workspace);
  }

  const failures = acts.flatMap((act) => act.failures.map((f) => `Act ${act.act}: ${f}`));
  const checks = acts.reduce((sum, act) => sum + act.checks, 0);
  return { ok: failures.length === 0, acts, checks, failures };
}

export async function runClosureCli(): Promise<number> {
  const result = await runClosureVerification();
  console.log('');
  console.log('=== Neeko M6.1 · 6-Act Life-Loop Closure Verification (deterministic local) ===');
  for (const act of result.acts) {
    console.log(
      `${act.passed ? 'PASS' : 'FAIL'} Act ${act.act} · ${act.title} (${act.checks} checks)` +
        (act.failures.length > 0 ? ` :: ${act.failures.join('; ')}` : ''),
    );
    console.log(`     evidence=${JSON.stringify(act.evidence)}`);
  }
  console.log('');
  console.log(
    `closure: ${result.ok ? 'PASS' : 'FAIL'} acts=${result.acts.filter((a) => a.passed).length}/${result.acts.length} checks=${result.checks} failures=${result.failures.length}`,
  );
  for (const failure of result.failures) console.log(`  FAIL ${failure}`);
  return result.ok ? 0 : 1;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  runClosureCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error('[verify-closure] fatal:', err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
