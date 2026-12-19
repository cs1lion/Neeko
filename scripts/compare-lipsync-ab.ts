/**
 * Neeko V1 Task 01 — Same-Audio A/B Comparison for VRM (3D) and Live2D (2D) Lip-Sync.
 *
 * Feeds the *same* real TTS WAV files through the exact production math used by
 * `VoiceSessionController` playback (`AudioLipSyncSampler` gate, `MfccLipSyncAnalyzer`,
 * `LipSyncEngine`, `mapVisemeWeightsToLive2DLipSync`, `solveMouthPose`) twice:
 *   A) Default formant centroids (baseline)
 *   B) Calibrated `neeko-voice-profile.json` centroids
 * and reports per-utterance + aggregate A/B metrics for both the VRM and Live2D paths.
 *
 * This is a deterministic offline benchmark (no browser/WebAudio needed) because
 * `extractWebAudioAnalyserFrames` replicates WebAudio `AnalyserNode`
 * (`fftSize=512`, Blackman window, `smoothingTimeConstant=0.65`, hop=256).
 *
 * Usage:
 *   npx tsx scripts/compare-lipsync-ab.ts \
 *     --input-dir data/lipsync-calibration \
 *     --profile apps/client/public/profiles/neeko-voice-profile.json \
 *     --out docs/eval-reports/lipsync-ab-20261218.json \
 *     --markdown docs/eval-reports/lipsync-ab-20261218.md \
 *     --svg docs/eval-reports/lipsync-ab-timeline.svg
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { VOWEL_VISEMES, type VisemeWeightMap, type VowelViseme } from '../apps/client/src/engine/types.js';
import { MfccLipSyncAnalyzer } from '../apps/client/src/audio/mfcc-lipsync.js';
import { parseNeekoVoiceProfile, type NeekoVoiceProfile } from '../apps/client/src/audio/neeko-voice-profile.js';
import { LipSyncEngine, type LipSyncStepResult } from '../apps/client/src/engine/lipsync-engine.js';
import { mapVisemeWeightsToLive2DLipSync } from '../packages/live2d/src/live2d-body-realizer.js';
import { solveMouthPose, VOWEL_SHAPES } from '../packages/live2d/src/engine/mouth-solver.js';
import {
  createZeroLive2DExpressionWeights,
  type ExpressionId,
  type VowelWeights as Live2DVowelWeights,
} from '../packages/live2d/src/engine/types.js';
import {
  buildMandarinLipSyncCorpus,
  decodeWavPcm16,
  extractWebAudioAnalyserFrames,
  resamplePcm,
  type LipSyncCorpusItem,
} from './calibrate-lipsync-profile.js';

const VOICED_RMS_GATE = 0.025;
const AUDIO_SAMPLER_NOISE_FLOOR = 0.012;
const AUDIO_SAMPLER_GAIN_SCALE = 5.5;

type Arm = 'default' | 'calibrated';
type Live2DVowel = keyof Live2DVowelWeights;

interface FrameRecord {
  readonly tMs: number;
  readonly gate: number;
  readonly spectralViseme: VowelViseme;
  readonly vrmViseme: VowelViseme;
  readonly vrmWeights: VisemeWeightMap;
  readonly live2dVowel: Live2DVowel;
  readonly mouthOpenY: number;
  readonly widthX: number;
  readonly roundness: number;
}

interface ArmTrace {
  readonly frames: FrameRecord[];
  readonly voicedFrames: number;
}

interface ShapeSpec {
  readonly widthX: number;
  readonly roundness: number;
  readonly openScale: number;
}

/** Mirrors `VOWEL_SHAPES` exported by packages/live2d/src/engine/mouth-solver.ts. */
const LIVE2D_VOWEL_SHAPES: Readonly<Record<keyof Live2DVowelWeights, ShapeSpec>> = {
  a: VOWEL_SHAPES.a,
  e: VOWEL_SHAPES.e,
  i: VOWEL_SHAPES.i,
  u: VOWEL_SHAPES.u,
  o: VOWEL_SHAPES.o,
};

const VISEME_TO_LIVE2D: Readonly<Record<VowelViseme, keyof Live2DVowelWeights>> = {
  aa: 'a',
  ih: 'i',
  ou: 'u',
  ee: 'e',
  oh: 'o',
};

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function dominantViseme(weights: Readonly<VisemeWeightMap>): VowelViseme {
  let best: VowelViseme = 'aa';
  let bestWeight = -1;
  for (const vowel of VOWEL_VISEMES) {
    if (weights[vowel] > bestWeight) {
      bestWeight = weights[vowel];
      best = vowel;
    }
  }
  return best;
}

function zeroVisemeWeights(): VisemeWeightMap {
  return { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
}

function classifyLive2DShape(pose: { openRaw: number; openY: number; widthX: number; roundness: number }): Live2DVowel {
  const shapedOpen = Math.pow(Math.max(pose.openRaw, 0.05), 0.9);
  const openScale = clamp((pose.openY - 0.12) / (0.84 * shapedOpen), 0, 1.2);
  let best: keyof Live2DVowelWeights = 'a';
  let bestDist = Infinity;
  for (const key of Object.keys(LIVE2D_VOWEL_SHAPES) as Array<keyof Live2DVowelWeights>) {
    const shape = LIVE2D_VOWEL_SHAPES[key];
    const dW = (pose.widthX - shape.widthX) / 0.76;
    const dR = pose.roundness - shape.roundness;
    const dO = (openScale - shape.openScale) / 0.86;
    const dist = dW * dW + dR * dR * 1.2 + dO * dO * 1.2;
    if (dist < bestDist) {
      bestDist = dist;
      best = key;
    }
  }
  return best;
}

function traceArm(
  arm: Arm,
  item: LipSyncCorpusItem,
  audio: { samples: Float32Array; sampleRateHz: number },
  profile: NeekoVoiceProfile | null,
): ArmTrace {
  const fftSize = 512;
  const hopSize = 256;
  const dtSec = hopSize / audio.sampleRateHz;
  const binCount = fftSize / 2;

  const analyzer = new MfccLipSyncAnalyzer({
    fftBinCount: binCount,
    sampleRateHz: audio.sampleRateHz,
    ...(arm === 'calibrated' && profile ? { customCentroids: profile.centroids } : {}),
  });
  const vrmEngine = new LipSyncEngine(() => 0.5);
  const vrmVisemes: VisemeWeightMap = zeroVisemeWeights();
  const stepResult: LipSyncStepResult = { activeSource: 'idle', amplitude: 0 };
  const smoothedWeights: VisemeWeightMap = zeroVisemeWeights();
  // `solveMouthPose` reads `channels` (19-dim Live2D channels) first; the `exprWeights`
  // fallback only contains the 4 ExpressionIds, so pass a neutral 4-key map + zero channels.
  const neutralExpr: Record<ExpressionId, number> = { neutral: 1, happy: 0, surprised: 0, shy: 0 };
  const zeroChannels = createZeroLive2DExpressionWeights();

  const frames = extractWebAudioAnalyserFrames(audio.samples, fftSize, hopSize, 0.65);
  const records: FrameRecord[] = [];
  let lastViseme: VowelViseme = 'aa';
  let voicedFrames = 0;

  frames.forEach((frame, index) => {
    const gate = frame.rms < AUDIO_SAMPLER_NOISE_FLOOR
      ? 0
      : clamp((frame.rms - AUDIO_SAMPLER_NOISE_FLOOR) * AUDIO_SAMPLER_GAIN_SCALE, 0, 1);

    if (gate > 0.01) {
      lastViseme = analyzer.processFloatFrequencyData(frame.freqDb, smoothedWeights, gate);
    } else {
      smoothedWeights.aa = 0;
      smoothedWeights.ih = 0;
      smoothedWeights.ou = 0;
      smoothedWeights.ee = 0;
      smoothedWeights.oh = 0;
    }

    // VRM path: LipSyncEngine -> viseme weight mix (same as AvatarRuntime.step)
    vrmEngine.step(
      dtSec,
      {
        manualViseme: null,
        micActive: true,
        micAmplitude: gate,
        micViseme: lastViseme,
        micWeights: smoothedWeights,
        simulatedSpeechActive: false,
      },
      vrmVisemes,
      stepResult,
    );

    // Live2D path: exact production reverse-map + mouth solver
    const sample2d = mapVisemeWeightsToLive2DLipSync(smoothedWeights, gate);
    const pose = solveMouthPose(
      sample2d.mouthOpenY,
      sample2d.mouthForm,
      sample2d.vowels,
      neutralExpr,
      sample2d.speaking,
      zeroChannels,
    );
    const live2dVowel = classifyLive2DShape(pose);
    const frameVrm: VisemeWeightMap = {
      aa: vrmVisemes.aa,
      ih: vrmVisemes.ih,
      ou: vrmVisemes.ou,
      ee: vrmVisemes.ee,
      oh: vrmVisemes.oh,
    };
    if (gate > 0.01 && frame.rms >= VOICED_RMS_GATE) voicedFrames += 1;
    records.push({
      tMs: Number((index * dtSec * 1000).toFixed(1)),
      gate,
      spectralViseme: lastViseme,
      vrmViseme: dominantViseme(frameVrm),
      vrmWeights: frameVrm,
      live2dVowel,
      mouthOpenY: pose.openY,
      widthX: pose.widthX,
      roundness: pose.roundness,
    });
  });

  return { frames: records, voicedFrames };
}

function evaluateUtterance(item: LipSyncCorpusItem, trace: ArmTrace) {
  const votes = zeroVisemeWeights();
  const vrmVotes = zeroVisemeWeights();
  const live2dVotes: Record<keyof Live2DVowelWeights, number> = { a: 0, e: 0, i: 0, u: 0, o: 0 };
  let vrmTargetShareSum = 0;
  let vrmL1StepSum = 0;
  let vrmL1Steps = 0;
  let prev: VisemeWeightMap | null = null;
  let live2dTargetShapeDist = 0;
  let targetOpenY = 0;
  let targetWidthX = 0;
  let targetRoundness = 0;

  for (const frame of trace.frames) {
    if (frame.gate <= 0.01) continue;
    votes[frame.spectralViseme] += 1;
    vrmVotes[frame.vrmViseme] += 1;
    live2dVotes[frame.live2dVowel] += 1;

    let weightSum = 0;
    let l1 = 0;
    for (const v of VOWEL_VISEMES) {
      weightSum += frame.vrmWeights[v];
      if (prev) l1 += Math.abs(frame.vrmWeights[v] - prev[v]);
    }
    if (weightSum > 1e-6) {
      vrmTargetShareSum += frame.vrmWeights[item.vowel] / weightSum;
    }
    if (prev) {
      vrmL1StepSum += l1;
      vrmL1Steps += 1;
    }
    prev = frame.vrmWeights;

    const targetKey = VISEME_TO_LIVE2D[item.vowel];
    const targetShape = LIVE2D_VOWEL_SHAPES[targetKey];
    const dW = (frame.widthX - targetShape.widthX) / 0.76;
    const dR = frame.roundness - targetShape.roundness;
    live2dTargetShapeDist += dW * dW + dR * dR;
    if (frame.vrmViseme === item.vowel) {
      targetOpenY += frame.mouthOpenY;
      targetWidthX += frame.widthX;
      targetRoundness += frame.roundness;
    }
  }

  // Aggregate continuous metrics over the same active gate used by the
  // production sampler. voicedFrames is a stricter RMS diagnostic gate and
  // must not be used as the denominator for frames accumulated above.
  const activeFrames = Math.max(1, trace.frames.filter((f) => f.gate > 0.01).length);
  const spectralPred = dominantViseme(votes);
  const vrmPred = dominantViseme(vrmVotes);
  let live2dPred: Live2DVowel = 'a';
  let bestLive2D = -1;
  for (const key of Object.keys(live2dVotes) as Array<keyof Live2DVowelWeights>) {
    if (live2dVotes[key] > bestLive2D) {
      bestLive2D = live2dVotes[key];
      live2dPred = key;
    }
  }
  const targetKey = VISEME_TO_LIVE2D[item.vowel];
  const matchedVrmFrames = trace.frames.filter((f) => f.gate > 0.01 && f.vrmViseme === item.vowel).length;
  const matchedLive2DFrames = trace.frames.filter((f) => f.gate > 0.01 && f.live2dVowel === targetKey).length;
  const voicedAll = Math.max(1, trace.frames.filter((f) => f.gate > 0.01).length);

  return {
    id: item.id,
    text: item.text,
    label: item.vowel,
    voicedFrames: trace.voicedFrames,
    spectralPred,
    spectralHit: spectralPred === item.vowel,
    vrmPred,
    vrmHit: vrmPred === item.vowel,
    live2dPred,
    live2dHit: live2dPred === targetKey,
    activeFrames,
    vrmTargetShare: vrmTargetShareSum / activeFrames,
    vrmFrameHitRate: matchedVrmFrames / voicedAll,
    vrmMeanL1Step: vrmL1Steps > 0 ? vrmL1StepSum / vrmL1Steps : 0,
    live2dTargetShapeDist: live2dTargetShapeDist / activeFrames,
    live2dFrameHitRate: matchedLive2DFrames / voicedAll,
    live2dMeanOpenY: targetOpenY / Math.max(1, matchedVrmFrames),
    live2dMeanWidthX: targetWidthX / Math.max(1, matchedVrmFrames),
    live2dMeanRoundness: targetRoundness / Math.max(1, matchedVrmFrames),
  };
}

type UtteranceEval = ReturnType<typeof evaluateUtterance>;

function aggregate(evals: UtteranceEval[]) {
  const n = Math.max(1, evals.length);
  const avg = (pick: (e: UtteranceEval) => number) => evals.reduce((sum, e) => sum + pick(e), 0) / n;
  return {
    utterances: evals.length,
    spectralAccuracy: avg((e) => (e.spectralHit ? 1 : 0)),
    vrmTop1Accuracy: avg((e) => (e.vrmHit ? 1 : 0)),
    live2dTop1Accuracy: avg((e) => (e.live2dHit ? 1 : 0)),
    vrmTargetShare: avg((e) => e.vrmTargetShare),
    vrmFrameHitRate: avg((e) => e.vrmFrameHitRate),
    vrmMeanL1Step: avg((e) => e.vrmMeanL1Step),
    live2dTargetShapeDist: avg((e) => e.live2dTargetShapeDist),
    live2dFrameHitRate: avg((e) => e.live2dFrameHitRate),
  };
}

function renderTimelineSvg(item: LipSyncCorpusItem, traces: Record<Arm, ArmTrace>): string {
  const width = 960;
  const laneH = 60;
  const topPad = 36;
  const height = topPad + laneH * 4 + 40;
  const arms: Arm[] = ['default', 'calibrated'];
  const totalMs = Math.max(
    1,
    ...arms.map((arm) => traces[arm].frames[traces[arm].frames.length - 1]?.tMs ?? 1),
  );
  const xOf = (tMs: number) => 120 + (tMs / totalMs) * (width - 150);
  const colors: Record<string, string> = {
    aa: '#e46a4b',
    ih: '#4c8ce0',
    ou: '#9a6ee0',
    ee: '#2fa87a',
    oh: '#d99b2b',
    silent: '#e8e8e8',
  };
  const l2dColors: Record<string, string> = {
    a: '#e46a4b',
    i: '#4c8ce0',
    u: '#9a6ee0',
    e: '#2fa87a',
    o: '#d99b2b',
    silent: '#e8e8e8',
  };

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, Microsoft YaHei, sans-serif">`);
  parts.push(`<rect width="100%" height="100%" fill="#ffffff"/>`);
  parts.push(`<text x="16" y="22" font-size="15" font-weight="600" fill="#222">Same-audio A/B viseme timeline — ${item.text} (${item.id}, label=${item.vowel}, ${(totalMs / 1000).toFixed(2)}s)</text>`);

  let y = topPad;
  for (const arm of arms) {
    // VRM viseme strip
    parts.push(`<text x="12" y="${y + 24}" font-size="12" fill="#333">${arm === 'default' ? 'Default' : 'Calibrated'} · VRM</text>`);
    parts.push(`<rect x="120" y="${y + 4}" width="${width - 150}" height="36" fill="#f5f5f5" stroke="#ddd"/>`);
    let prevKey = '';
    let segStart = 0;
    const frames = traces[arm].frames;
    for (let i = 0; i <= frames.length; i += 1) {
      const f = frames[i];
      const key = f ? (f.gate > 0.01 ? f.vrmViseme : 'silent') : '__end__';
      if (key !== prevKey) {
        if (prevKey && prevKey !== '__end__' && frames[segStart]) {
          const x0 = xOf(frames[segStart]!.tMs);
          const x1 = xOf(f?.tMs ?? totalMs);
          if (x1 - x0 > 0.4) {
            parts.push(`<rect x="${x0.toFixed(1)}" y="${y + 6}" width="${(x1 - x0).toFixed(1)}" height="32" fill="${colors[prevKey]}" opacity="0.85"/>`);
          }
        }
        prevKey = key;
        segStart = i;
      }
    }
    const peakX = frames.reduce((best, f, idx) => (f.gate > (frames[best]?.gate ?? 0) ? idx : best), 0);
    if (frames[peakX]) {
      parts.push(`<line x1="${xOf(frames[peakX]!.tMs).toFixed(1)}" y1="${y + 4}" x2="${xOf(frames[peakX]!.tMs).toFixed(1)}" y2="${y + 40}" stroke="#111" stroke-dasharray="3 2" stroke-width="1"/>`);
      parts.push(`<text x="${(xOf(frames[peakX]!.tMs) + 4).toFixed(1)}" y="${y + 14}" font-size="9" fill="#111">peak gate=${frames[peakX]!.gate.toFixed(2)}</text>`);
    }
    y += laneH;

    // Live2D pose strip (shape-classified vowel)
    parts.push(`<text x="12" y="${y + 24}" font-size="12" fill="#333">${arm === 'default' ? 'Default' : 'Calibrated'} · Live2D</text>`);
    parts.push(`<rect x="120" y="${y + 4}" width="${width - 150}" height="36" fill="#f5f5f5" stroke="#ddd"/>`);
    prevKey = '';
    segStart = 0;
    for (let i = 0; i <= frames.length; i += 1) {
      const f = frames[i];
      const key = f ? (f.gate > 0.01 ? f.live2dVowel : 'silent') : '__end__';
      if (key !== prevKey) {
        if (prevKey && prevKey !== '__end__' && frames[segStart]) {
          const x0 = xOf(frames[segStart]!.tMs);
          const x1 = xOf(f?.tMs ?? totalMs);
          if (x1 - x0 > 0.4) {
            parts.push(`<rect x="${x0.toFixed(1)}" y="${y + 6}" width="${(x1 - x0).toFixed(1)}" height="32" fill="${l2dColors[prevKey]}" opacity="0.85"/>`);
          }
        }
        prevKey = key;
        segStart = i;
      }
    }
    y += laneH;
  }

  // Legend
  const legend = [
    ['aa/a', colors.aa],
    ['ih/i', colors.ih],
    ['ou/u', colors.ou],
    ['ee/e', colors.ee],
    ['oh/o', colors.oh],
    ['silence', colors.silent],
  ] as const;
  let lx = 120;
  for (const [label, color] of legend) {
    parts.push(`<rect x="${lx}" y="${height - 28}" width="12" height="12" fill="${color}"/>`);
    parts.push(`<text x="${lx + 16}" y="${height - 18}" font-size="11" fill="#333">${label}</text>`);
    lx += 84;
  }
  parts.push('</svg>');
  return parts.join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const readArg = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const inputDir = readArg('--input-dir') ?? 'data/lipsync-calibration';
  const profilePath = readArg('--profile') ?? 'apps/client/public/profiles/neeko-voice-profile.json';
  const outPath = readArg('--out');
  const markdownPath = readArg('--markdown');
  const svgPath = readArg('--svg');
  const timelineId = readArg('--timeline-id') ?? 'test_aa_06';

  const profileRaw: unknown = JSON.parse(await fs.readFile(profilePath, 'utf8'));
  const profile = parseNeekoVoiceProfile(profileRaw);
  if (!profile) throw new Error(`Invalid profile at ${profilePath}`);

  const corpus = buildMandarinLipSyncCorpus().filter((item) => item.split === 'test');
  const results: Array<{
    item: LipSyncCorpusItem;
    audio: { samples: Float32Array; sampleRateHz: number };
    traces: Record<Arm, ArmTrace>;
  }> = [];

  for (const item of corpus) {
    let buf: Buffer;
    try {
      buf = await fs.readFile(path.join(inputDir, `${item.id}.wav`));
    } catch {
      continue;
    }
    // TTS WAVs are 24 kHz PCM; the browser AnalyserNode runs at the AudioContext rate,
    // so resample to the profile's calibration rate (48 kHz) before feature extraction.
    const decoded = decodeWavPcm16(buf);
    const audio = {
      samples: resamplePcm(decoded.samples, decoded.sampleRateHz, profile.sampleRateHz),
      sampleRateHz: profile.sampleRateHz,
    };
    results.push({
      item,
      audio,
      traces: {
        default: traceArm('default', item, audio, profile),
        calibrated: traceArm('calibrated', item, audio, profile),
      },
    });
  }
  if (results.length === 0) throw new Error(`No held-out WAV files found under ${inputDir}`);

  const perArm = {
    default: results.map((r) => evaluateUtterance(r.item, r.traces.default)),
    calibrated: results.map((r) => evaluateUtterance(r.item, r.traces.calibrated)),
  };

  const report = {
    generatedAt: new Date().toISOString(),
    audioSource: `fish-real-tts-24kHz-resampled-to-${profile.sampleRateHz}Hz`,
    profile: {
      voiceProvider: profile.voiceProvider,
      voiceId: profile.voiceId,
      calibratedAt: profile.calibratedAt,
      sampleRateHz: profile.sampleRateHz,
    },
    heldOutUtterances: results.length,
    pipeline: {
      audioSampler: {
        noiseFloor: AUDIO_SAMPLER_NOISE_FLOOR,
        gainScale: AUDIO_SAMPLER_GAIN_SCALE,
        voicedRmsGate: VOICED_RMS_GATE,
      },
      fftSize: 512,
      hopSize: 256,
      smoothingTimeConstant: 0.65,
      profileEvaluation: profile.evaluation ?? null,
    },
    aggregate: {
      default: aggregate(perArm.default),
      calibrated: aggregate(perArm.calibrated),
    },
    perUtterance: results.map((r, i) => ({
      id: r.item.id,
      text: r.item.text,
      label: r.item.vowel,
      default: perArm.default[i]!,
      calibrated: perArm.calibrated[i]!,
    })),
  };

  const outJson = JSON.stringify(report, null, 2);

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const aggD = report.aggregate.default;
  const aggC = report.aggregate.calibrated;

  const timelineTarget = results.find((r) => r.item.id === timelineId) ?? results[0]!;
  const svg = renderTimelineSvg(timelineTarget.item, timelineTarget.traces);

  const mdLines: string[] = [];
  mdLines.push('# Neeko V1 Task 01 — 同一真实 TTS 音频 VRM + Live2D 口型 A/B 对比');
  mdLines.push('');
  mdLines.push(`- 生成时间：${report.generatedAt}`);
  mdLines.push(`- 音频：Fish 真实 TTS 24 kHz WAV，保留测试集 ${report.heldOutUtterances} 条（\`${inputDir}\`，已 gitignore）；分析前重采样至 ${profile.sampleRateHz} Hz（对齐浏览器 \`AudioContext\` 原生采样率，默认质心与校准质心使用同一份重采样音频）`);
  mdLines.push(`- 配置文件：\`${profilePath}\`（voiceProvider=\`${profile.voiceProvider}\`，sampleRateHz=${profile.sampleRateHz}）`);
  mdLines.push('- 管线：复算线上播放采样器与 VRM 口型数学，并在 Live2D 侧比较 \`mapVisemeWeightsToLive2DLipSync\` + \`solveMouthPose\` 的 solver 输出；该离线报告不包含 AvatarRuntime 的逐帧弹簧平滑。\`AnalyserNode\` 使用 fftSize=512 / Blackman 窗 / smoothing=0.65 / hop=256，采样门限 noiseFloor=0.012、gainScale=5.5，口型形状常量直接取自 \`VOWEL_SHAPES\`。连续均值统一以 gate > 0.01 的 active 帧为分母。');
  mdLines.push('');
  mdLines.push('## 1. 汇总对比（默认质心 → 校准质心）');
  mdLines.push('');
  mdLines.push('| 指标 | Default（默认质心） | Calibrated（校准质心） | 变化 |');
  mdLines.push('|---|---:|---:|---:|');
  mdLines.push(`| 频谱主元音 Top-1 准确率（整句投票） | ${pct(aggD.spectralAccuracy)} | ${pct(aggC.spectralAccuracy)} | ${((aggC.spectralAccuracy - aggD.spectralAccuracy) * 100).toFixed(1)} pp |`);
  mdLines.push(`| VRM Top-1 准确率（\`LipSyncEngine\` viseme 混合投票） | ${pct(aggD.vrmTop1Accuracy)} | ${pct(aggC.vrmTop1Accuracy)} | ${((aggC.vrmTop1Accuracy - aggD.vrmTop1Accuracy) * 100).toFixed(1)} pp |`);
  mdLines.push(`| VRM 逐帧命中率（主导 viseme == 标注） | ${pct(aggD.vrmFrameHitRate)} | ${pct(aggC.vrmFrameHitRate)} | ${((aggC.vrmFrameHitRate - aggD.vrmFrameHitRate) * 100).toFixed(1)} pp |`);
  mdLines.push(`| VRM 目标元音权重占比（均值） | ${pct(aggD.vrmTargetShare)} | ${pct(aggC.vrmTargetShare)} | ${((aggC.vrmTargetShare - aggD.vrmTargetShare) * 100).toFixed(1)} pp |`);
  mdLines.push(`| VRM 帧间 L1 抖动（越小越稳） | ${aggD.vrmMeanL1Step.toFixed(3)} | ${aggC.vrmMeanL1Step.toFixed(3)} | ${(aggC.vrmMeanL1Step - aggD.vrmMeanL1Step).toFixed(3)} |`);
  mdLines.push(`| Live2D MouthPose Top-1 准确率（喉形反推） | ${pct(aggD.live2dTop1Accuracy)} | ${pct(aggC.live2dTop1Accuracy)} | ${((aggC.live2dTop1Accuracy - aggD.live2dTop1Accuracy) * 100).toFixed(1)} pp |`);
  mdLines.push(`| Live2D 逐帧命中率（MouthPose == 目标口型） | ${pct(aggD.live2dFrameHitRate)} | ${pct(aggC.live2dFrameHitRate)} | ${((aggC.live2dFrameHitRate - aggD.live2dFrameHitRate) * 100).toFixed(1)} pp |`);
  mdLines.push(`| Live2D 与目标口型形状距离（越小越准） | ${aggD.live2dTargetShapeDist.toFixed(4)} | ${aggC.live2dTargetShapeDist.toFixed(4)} | ${(aggC.live2dTargetShapeDist - aggD.live2dTargetShapeDist).toFixed(4)} |`);
  mdLines.push('');
  mdLines.push('> 说明：保留测试集标注为“整句目标元音”，真实汉语句子包含多元音/辅音，该准确率是离线回归口径，不等于逐帧音素识别率；重点看同一音频下 Default vs Calibrated 的相对变化。');
  mdLines.push('');
  mdLines.push('## 2. 逐条结果');
  mdLines.push('');
  mdLines.push('| Utterance | 文本 | 标注 | Default 频谱/VRM/Live2D | Calibrated 频谱/VRM/Live2D | VRM 目标权重占比 D→C | Live2D 形状距离 D→C |');
  mdLines.push('|---|---|---|---|---|---|---|');
  for (const row of report.perUtterance) {
    const mark = (hit: boolean) => (hit ? '✓' : '✗');
    mdLines.push(
      `| ${row.id} | ${row.text} | ${row.label} | ${row.default.spectralPred}${mark(row.default.spectralHit)} / ${row.default.vrmPred}${mark(row.default.vrmHit)} / ${row.default.live2dPred}${mark(row.default.live2dHit)} | ${row.calibrated.spectralPred}${mark(row.calibrated.spectralHit)} / ${row.calibrated.vrmPred}${mark(row.calibrated.vrmHit)} / ${row.calibrated.live2dPred}${mark(row.calibrated.live2dHit)} | ${pct(row.default.vrmTargetShare)} → ${pct(row.calibrated.vrmTargetShare)} | ${row.default.live2dTargetShapeDist.toFixed(3)} → ${row.calibrated.live2dTargetShapeDist.toFixed(3)} |`,
    );
  }
  mdLines.push('');
  mdLines.push(`## 3. 时间线图（\`${timelineTarget.item.id}\` ${timelineTarget.item.text}）`);
  mdLines.push('');
  if (svgPath) {
    mdLines.push(`![same-audio lipsync A/B timeline](${path.basename(svgPath)})`);
    mdLines.push('');
    mdLines.push(`SVG 源文件：\`${svgPath}\`。上两条为 VRM 主导 viseme 轨迹，下两条为 Live2D \`solveMouthPose\` 反推口型轨迹（颜色图例见 SVG 底部）；黑色虚线为峰值 gate 帧。`);
  }
  mdLines.push('');
  mdLines.push('## 4. 复现命令');
  mdLines.push('');
  mdLines.push('```powershell');
  mdLines.push('cd D:\\Neeko-project');
  mdLines.push(`npx tsx scripts/compare-lipsync-ab.ts --input-dir ${inputDir} --profile ${profilePath}${outPath ? ` --out ${outPath}` : ''}${markdownPath ? ` --markdown ${markdownPath}` : ''}${svgPath ? ` --svg ${svgPath}` : ''}`);
  mdLines.push('```');
  mdLines.push('');

  if (outPath) {
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, `${outJson}\n`, 'utf8');
  }
  if (markdownPath) {
    await fs.mkdir(path.dirname(markdownPath), { recursive: true });
    await fs.writeFile(markdownPath, `${mdLines.join('\n')}\n`, 'utf8');
  }
  if (svgPath) {
    await fs.mkdir(path.dirname(svgPath), { recursive: true });
    await fs.writeFile(svgPath, svg, 'utf8');
  }

  console.log(
    JSON.stringify(
      {
        heldOutUtterances: results.length,
        default: report.aggregate.default,
        calibrated: report.aggregate.calibrated,
        outputs: { outJson: outPath ?? null, markdown: markdownPath ?? null, svg: svgPath ?? null },
      },
      null,
      2,
    ),
  );
}

await main();
