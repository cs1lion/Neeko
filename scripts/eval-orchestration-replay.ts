import {
  SAFE_TIME_WARP_MAX,
  SAFE_TIME_WARP_MIN,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
} from '../packages/protocol/src/index.js';
import {
  ChoreographyEngine,
  createInitialChoreographyFrameOutput,
} from '../apps/client/src/engine/choreography-engine.js';
import { DefaultTurnInterruptBus } from '../apps/client/src/audio/turn-interrupt-bus.js';
import { VoiceAudioStitcher } from '../apps/client/src/audio/voice-audio-stitcher.js';
import {
  DirectiveStreamParser,
  extractDualTrackSegment,
} from '../apps/gateway/src/voice/directive-stream-parser.js';
import { VoiceActionGuard } from '../apps/gateway/src/voice/voice-action-guard.js';

interface ReplayScenario {
  readonly id: string;
  readonly posture: VoiceBodyPosture;
  readonly outfit: VoiceBodyOutfit;
  readonly chunkSize: number;
  readonly rateErrorFactor: number;
  readonly clipDurationMs: number;
  readonly script: string;
}

const REPLAY_SCENARIOS: readonly ReplayScenario[] = [
  {
    id: 'companion_3seg_slow_tts',
    posture: 'stand',
    outfit: 'work',
    chunkSize: 2,
    rateErrorFactor: 1.35,
    clipDurationMs: 1800,
    script:
      '<seg mood="blush" voice="whisper" pause="180" fit="auto" motion="shy_fidget"/>等一下哦，' +
      '<seg mood="CatSmile" eye="EyeDilate" voice="cheerful" speed="1.1" fit="auto" motion="eureka_point" foley="emotion_giggle"/>我帮你把今晚的安排都理清楚啦！' +
      '<seg mood="relaxed" fit="auto" gaze="camera"/>我们先看最紧要的那一项吧。',
  },
  {
    id: 'work_sit_2seg_fast_tts',
    posture: 'sit',
    outfit: 'work',
    chunkSize: 3,
    rateErrorFactor: 0.65,
    clipDurationMs: 2200,
    script:
      '<seg mood="neutral" voice="calm" fit="auto" motion="typing_desk" anticipation="100"/>我看了一下最新的日志，问题出在队列刷新时机。' +
      '<seg mood="happy" voice="warm" pause="120" fit="auto" ear="happy_flick"/>我已经把修复方案写好，可以直接跑一遍验证。',
  },
  {
    id: 'off_duty_4seg_extreme_jitter',
    posture: 'sit',
    outfit: 'off_duty',
    chunkSize: 1,
    rateErrorFactor: 1.4,
    clipDurationMs: 1200,
    script:
      '<seg mood="relaxed" eye="EyeSquint" voice="soft" pause="250" fit="auto" ear="droop" foley="off_duty_yawn"/>唔……今天真的好忙呀。' +
      '<seg mood="WinkTongue" fit="auto" gaze="camera"/>不过能和你聊会儿天感觉轻松多了。' +
      '<seg mood="TongueOut" eye="EyeCross" voice="cheerful" fit="auto" foley="emotion_giggle"/>明天早上我再提醒你那件事。' +
      '<seg mood="relaxed" eye="EyeShrink" fit="auto"/>早点休息吧。',
  },
  {
    id: 'auto_fit_long_clip_oneshot_guard',
    posture: 'stand',
    outfit: 'work',
    chunkSize: 2,
    rateErrorFactor: 0.85,
    clipDurationMs: 7270,
    script:
      '<seg mood="happy" motion="wave" foley="emotion_giggle"/>早安呀，今天也要元气满满！' +
      '<seg mood="smirk" motion="hands_on_hips"/>交给我来处理就好。',
  },
];

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

const guard = new VoiceActionGuard();
const startDriftsMs: number[] = [];
const endOverflowsMs: number[] = [];
let totalSegments = 0;
let zeroLeakScenarios = 0;
let safeTimeWarps = 0;
let anticipationFiredCount = 0;

for (let sIdx = 0; sIdx < REPLAY_SCENARIOS.length; sIdx += 1) {
  const sc = REPLAY_SCENARIOS[sIdx]!;
  const parsedSegments: Array<{ attrs: Record<string, string>; text: string }> = [];
  let currentText = '';
  let currentAttrs: Record<string, string> | null = null;
  let allSpoken = '';

  const parser = new DirectiveStreamParser(
    {
      onDirective: (attrs) => {
        if (currentAttrs) {
          parsedSegments.push({ attrs: currentAttrs, text: currentText });
          currentText = '';
        }
        currentAttrs = attrs;
      },
      onText: (text) => {
        currentText += text;
        allSpoken += text;
      },
    },
    { allowMultiSegment: true, maxSegments: 4 },
  );

  for (let i = 0; i < sc.script.length; i += sc.chunkSize) {
    parser.push(sc.script.slice(i, i + sc.chunkSize));
  }
  parser.finish();
  if (currentAttrs) {
    parsedSegments.push({ attrs: currentAttrs, text: currentText });
  }

  const leaked = /<(seg|act)\b|\/?>/.test(allSpoken);
  if (!leaked) zeroLeakScenarios += 1;

  const bus = new DefaultTurnInterruptBus();
  const choreography = new ChoreographyEngine();
  choreography.attachTurnBus(bus);

  const segEstDurations = new Map<number, number>();
  const segActualDurations = new Map<number, number>();

  const stitcher = new VoiceAudioStitcher({
    turnBus: bus,
    enqueuePcm24: () => {},
    clearPlayback: () => {},
    onSegmentAnticipation: () => {
      anticipationFiredCount += 1;
    },
    onSegmentStart: (turnId, segId) => {
      choreography.onSegmentStart(turnId, segId, {
        estDurationMs: segEstDurations.get(segId) ?? 1500,
        clipDurationMs: sc.clipDurationMs,
      });
    },
    onSegmentStartDrift: (sample) => {
      startDriftsMs.push(Math.abs(sample.driftMs));
    },
    onSegmentEnd: (turnId, segId) => {
      const snap = choreography.onSegmentEnd(turnId, segId);
      if (snap) {
        endOverflowsMs.push(Math.abs(snap.endOverflowMs));
        if (
          snap.appliedTimeScale >= SAFE_TIME_WARP_MIN &&
          snap.appliedTimeScale <= SAFE_TIME_WARP_MAX
        ) {
          safeTimeWarps += 1;
        }
      }
    },
  });

  const turnId = sIdx + 1;
  let estCursorMs = 0;
  let actualCursorMs = 0;
  let actualCursorBytes = 0;

  for (let segId = 0; segId < parsedSegments.length; segId += 1) {
    totalSegments += 1;
    const seg = parsedSegments[segId]!;
    const split = extractDualTrackSegment(seg.attrs);
    const bodyState = { posture: sc.posture, outfit: sc.outfit, lastInteractionSec: 0 };
    const guarded = guard.guardWithReport(split.avatarRawAttrs, bodyState);

    const estDurMs = Math.max(600, seg.text.length * 140);
    const pauseMs = split.audio.prePauseMs ?? 0;
    const actualDurMs = Math.max(450, Math.round(estDurMs * sc.rateErrorFactor) + pauseMs);
    segEstDurations.set(segId, estDurMs);
    segActualDurations.set(segId, actualDurMs);

    choreography.queueDirectiveForSegment(
      {
        turnId,
        source: 'llm',
        priority: 2,
        directive: guarded.directive,
        bodyState,
      },
      segId,
    );
    stitcher.registerSegmentBoundary(turnId, segId, actualCursorBytes, estCursorMs, estDurMs);

    const segBytes = Math.round((actualDurMs / 1000) * 24_000 * 2);
    stitcher.handleDownlinkTtsPcm(turnId, new Uint8Array(segBytes));
    stitcher.updateSegmentTiming(turnId, segId, actualCursorMs, actualDurMs);

    estCursorMs += estDurMs;
    actualCursorMs += actualDurMs;
    actualCursorBytes += segBytes;
  }

  const frameOut = createInitialChoreographyFrameOutput();
  let elapsedSec = 0;
  for (let ms = 16; ms <= actualCursorMs + 64; ms += 16) {
    stitcher.advancePlaybackClock(turnId, ms);
    for (const [segId, durMs] of segActualDurations.entries()) {
      choreography.onSegmentTimingUpdate(turnId, segId, durMs);
    }
    elapsedSec += 0.016;
    choreography.step(0.016, elapsedSec, sc.posture, sc.outfit, frameOut);
  }

  stitcher.dispose();
}

const report = {
  scenarios: REPLAY_SCENARIOS.length,
  totalSegments,
  zeroLeakRate: zeroLeakScenarios / REPLAY_SCENARIOS.length,
  p50SegmentStartDriftMs: percentile(startDriftsMs, 0.5),
  p95SegmentStartDriftMs: percentile(startDriftsMs, 0.95),
  p95SegmentEndOverflowMs: percentile(endOverflowsMs, 0.95),
  timeWarpSafetyRate: totalSegments > 0 ? safeTimeWarps / totalSegments : 1,
  anticipationFiredCount,
};

console.log('=== Neeko Orchestration Offline Replay Eval ===');
console.log(JSON.stringify(report, null, 2));

const passed =
  report.zeroLeakRate === 1 &&
  report.p95SegmentStartDriftMs < 50 &&
  report.p95SegmentEndOverflowMs < 120 &&
  report.timeWarpSafetyRate === 1;

if (!passed) {
  console.error('[FAIL] Orchestration replay regression detected.');
  process.exitCode = 1;
}
