import {
  FoleyDirector,
  FoleySoundBank,
  MfccLipSyncAnalyzer,
  type FoleyCategory,
  type SceneBridge,
  type VisemeWeightMap,
} from '@neeko/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyShowcaseSampleTo3DBridge,
  applySyncedExpression,
  buildSyncedLipSyncFrom3D,
  cancelPendingSyncedActionReset,
  clampSigned,
  clampUnit,
  clearSyncedLipSync,
  createShowcaseLipSyncFeeder,
  dispatchSyncedAction,
  pushSyncedLipSyncFrame,
  reset3DBridgeToCalmIdle,
  sampleSimulatedSpeechSynced,
  type ShowcaseActionId,
} from './adapters/showcase-sync';
import { Live2DStage } from './components/Live2DStage';
import { Vrm3DStage } from './components/Vrm3DStage';
import {
  collectShowcaseEvents,
  sampleShowcaseAt,
  SHOWCASE_CLIP_V1,
} from './live2d/engine/showcase-sequence';
import type { ExpressionId } from './live2d/engine/types';
import type { NeekoLive2DPlayer } from './live2d/runtime';

type ViewMode = 'dual' | '2d' | '3d';
type LipSyncDriverMode = 'off' | 'simulated' | 'mic';

const VIEW_MODES: ReadonlyArray<{ readonly id: ViewMode; readonly label: string }> = [
  { id: 'dual', label: '双屏对照' },
  { id: '2d', label: '纯 2D' },
  { id: '3d', label: '纯 3D' },
];

const EXPRESSIONS: ReadonlyArray<{ readonly id: ExpressionId; readonly label: string }> = [
  { id: 'neutral', label: '自然' },
  { id: 'happy', label: '开心' },
  { id: 'surprised', label: '惊讶' },
  { id: 'shy', label: '害羞' },
];

const ACTIONS: ReadonlyArray<{ readonly id: ShowcaseActionId; readonly label: string }> = [
  { id: 'nod', label: '点头' },
  { id: 'shake', label: '摇头' },
  { id: 'wave', label: '挥手' },
  { id: 'earTwitch', label: '抖猫耳' },
  { id: 'gust', label: '微风吹拂' },
  { id: 'pokeHead', label: '戳头互动' },
];

interface MicPipeline {
  ctx: AudioContext;
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  mfcc: MfccLipSyncAnalyzer;
  timeData: Float32Array<ArrayBuffer>;
  freqDb: Float32Array<ArrayBuffer>;
  weightsScratch: VisemeWeightMap;
}

export function App() {
  const [viewMode, setViewMode] = useState<ViewMode>('dual');
  const [unifiedGazeFollow, setUnifiedGazeFollow] = useState(false);
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('neutral');
  const [lipMode, setLipMode] = useState<LipSyncDriverMode>('off');
  const [micError, setMicError] = useState<string | null>(null);

  const [showcasePlaying, setShowcasePlaying] = useState(false);
  const [showcaseLoop, setShowcaseLoop] = useState(true);
  const [showcaseTimeSec, setShowcaseTimeSec] = useState(0);
  const [showcasePhase, setShowcasePhase] = useState(
    SHOWCASE_CLIP_V1.keyframes[0]?.phase ?? '01 · 挥手打招呼',
  );

  const [fps2d, setFps2d] = useState(0);
  const [fps3d, setFps3d] = useState(0);
  const [status2d, setStatus2d] = useState('2D 初始化');
  const [status3d, setStatus3d] = useState('3D 初始化');

  const stageRef = useRef<HTMLDivElement>(null);
  const vrmSectionRef = useRef<HTMLElement>(null);
  const live2dRef = useRef<NeekoLive2DPlayer | null>(null);
  const bridgeRef = useRef<SceneBridge | null>(null);
  const lipSyncFeederRef = useRef(createShowcaseLipSyncFeeder());
  const activeExpressionRef = useRef<ExpressionId>(activeExpression);
  activeExpressionRef.current = activeExpression;

  const foleyAudioCtxRef = useRef<AudioContext | null>(null);
  const foleyBankRef = useRef<FoleySoundBank | null>(null);
  const foleyDirectorRef = useRef<FoleyDirector | null>(null);

  const micPipelineRef = useRef<MicPipeline | null>(null);
  const showcaseLoopRef = useRef(showcaseLoop);
  showcaseLoopRef.current = showcaseLoop;
  const showcaseTimeRef = useRef(showcaseTimeSec);
  showcaseTimeRef.current = showcaseTimeSec;

  // Lazy Foley sound bank & director (shared across 2D & 3D pokes / actions)
  const ensureAudioContextUnlocked = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtxCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return null;

    if (!foleyAudioCtxRef.current) {
      foleyAudioCtxRef.current = new AudioCtxCtor();
    }
    if (foleyAudioCtxRef.current.state === 'suspended') {
      void foleyAudioCtxRef.current.resume().catch(() => {});
    }
    if (!foleyBankRef.current) {
      foleyBankRef.current = new FoleySoundBank({ manifestUrl: '/audio/foley/manifest.json' });
      void foleyBankRef.current.prefetchManifest();
    }
    if (!foleyDirectorRef.current) {
      foleyDirectorRef.current = new FoleyDirector({
        bank: foleyBankRef.current,
        globalCooldownMs: 650,
        getAudioContext: () => foleyAudioCtxRef.current,
      });
    }
    return foleyAudioCtxRef.current;
  }, []);

  const triggerFoley = useCallback(
    (category: FoleyCategory) => {
      const ctx = ensureAudioContextUnlocked();
      if (!ctx || !foleyDirectorRef.current) return;
      void foleyDirectorRef.current.trigger(category, {
        audioContext: ctx,
        bypassGlobalCooldown: false,
      });
    },
    [ensureAudioContextUnlocked],
  );

  // Stop & release microphone resources cleanly
  const stopMicPipeline = useCallback(() => {
    const mic = micPipelineRef.current;
    micPipelineRef.current = null;
    if (!mic) return;
    try {
      mic.source.disconnect();
    } catch {
      // ignore disconnect errors
    }
    for (const track of mic.stream.getTracks()) {
      track.stop();
    }
    void mic.ctx.close().catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingSyncedActionReset();
      stopMicPipeline();
      foleyBankRef.current?.clear();
      if (foleyAudioCtxRef.current) {
        void foleyAudioCtxRef.current.close().catch(() => {});
        foleyAudioCtxRef.current = null;
      }
    };
  }, [stopMicPipeline]);

  // Trigger resize after CSS view-mode switch so retained WebGL canvases adapt immediately
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
      live2dRef.current?.renderer.resize();
      bridgeRef.current?.scheduler.markActivity(performance.now());
    });
    return () => cancelAnimationFrame(raf);
  }, [viewMode]);

  // Unified mouse gaze tracking across the entire center stage
  const handleStagePointerMove = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      const bridge = bridgeRef.current;
      if (!unifiedGazeFollow || showcasePlaying) {
        // Prevent NeekoCanvas passive mouse hover from turning the head while gaze follow is off
        if (bridge) {
          bridge.inputs.mouseHoverActive = false;
        }
        return;
      }
      const el = stageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;

      const GAZE_GAIN = 0.55;
      const nx = clampSigned(((ev.clientX - rect.left) / rect.width) * 2 - 1);
      const ny = clampSigned(-(((ev.clientY - rect.top) / rect.height) * 2 - 1));

      const live2d = live2dRef.current;
      if (live2d) {
        live2d.pointer.pointerX = nx * GAZE_GAIN;
        live2d.pointer.pointerY = ny * GAZE_GAIN;
        live2d.pointer.pointerActive = true;
      }

      if (bridge && !bridge.freeOrbit) {
        const insideVrmPanel =
          vrmSectionRef.current !== null &&
          ev.target instanceof Node &&
          vrmSectionRef.current.contains(ev.target);
        if (insideVrmPanel) {
          // Keep NeekoCanvas's own panel-local normalized coordinates, softly attenuated to avoid neck-snap
          bridge.inputs.mouseX = clampSigned((bridge.inputs.mouseX ?? 0) * GAZE_GAIN);
          bridge.inputs.mouseY = clampSigned((bridge.inputs.mouseY ?? 0) * GAZE_GAIN);
        } else {
          bridge.inputs.mouseHoverActive = true;
          bridge.inputs.mouseX = nx * GAZE_GAIN;
          bridge.inputs.mouseY = ny * GAZE_GAIN;
          bridge.inputs.mouseIdleSec = 0;
        }
        bridge.scheduler.markActivity(performance.now());
      }
    },
    [unifiedGazeFollow, showcasePlaying],
  );

  const handleStagePointerLeave = useCallback(() => {
    const live2d = live2dRef.current;
    if (live2d) {
      live2d.pointer.pointerActive = false;
    }
    const bridge = bridgeRef.current;
    if (bridge) {
      bridge.inputs.mouseHoverActive = false;
    }
  }, []);

  // Synchronized 20s SHOWCASE_CLIP_V1 playback loop
  useEffect(() => {
    if (!showcasePlaying) return;

    const dur = SHOWCASE_CLIP_V1.durationSec;
    let rafId = 0;
    let lastNow = performance.now();
    let prevT = showcaseTimeRef.current;
    let lastUiSyncMs = 0;

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      const live2d = live2dRef.current;
      const bridge = bridgeRef.current;
      const liveState = live2d?.getShowcaseState();

      let currentT: number;
      let stillPlaying = true;

      if (liveState && liveState.playing) {
        currentT = liveState.timeSec;
      } else if (liveState && !liveState.playing && !showcaseLoopRef.current && prevT >= dur - 0.15) {
        currentT = dur;
        stillPlaying = false;
      } else {
        const nextT = prevT + dt;
        if (nextT >= dur) {
          if (showcaseLoopRef.current) {
            currentT = nextT % dur;
          } else {
            currentT = dur;
            stillPlaying = false;
          }
        } else {
          currentT = nextT;
        }
      }

      // Mirror discrete showcase events to 3D
      const handleEventsRange = (a: number, b: number) => {
        for (const ev of collectShowcaseEvents(a, b, SHOWCASE_CLIP_V1)) {
          if (ev.type === 'earTwitch' && bridge) {
            bridge.runtime.triggerPoke('body');
          }
        }
      };

      if (currentT < prevT) {
        handleEventsRange(prevT, dur);
        handleEventsRange(-0.001, currentT);
      } else {
        handleEventsRange(prevT, currentT);
      }
      prevT = currentT;
      showcaseTimeRef.current = currentT;

      const sample = sampleShowcaseAt(currentT, showcaseLoopRef.current, SHOWCASE_CLIP_V1);
      if (bridge) {
        applyShowcaseSampleTo3DBridge(sample, bridge, lipSyncFeederRef.current);
        bridge.scheduler.markActivity(now);
      }

      if (now - lastUiSyncMs >= 50 || !stillPlaying) {
        lastUiSyncMs = now;
        setShowcaseTimeSec(currentT);
        setShowcasePhase(sample.phase);
      }

      if (!stillPlaying) {
        cancelPendingSyncedActionReset();
        live2d?.stopShowcase();
        live2d?.setExpression(activeExpressionRef.current);
        clearSyncedLipSync({
          live2d,
          bridge,
          feeder: lipSyncFeederRef.current,
        });
        reset3DBridgeToCalmIdle(bridge, activeExpressionRef.current);
        setShowcasePlaying(false);
        return;
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [showcasePlaying]);

  // Synchronized Simulated Speech / MFCC Microphone lip-sync loop
  useEffect(() => {
    if (lipMode === 'off' || showcasePlaying) return;

    let rafId = 0;
    const startMs = performance.now();

    const step = (now: number) => {
      const live2d = live2dRef.current;
      const bridge = bridgeRef.current;

      if (lipMode === 'simulated') {
        const elapsedSec = (now - startMs) * 0.001;
        const frame = sampleSimulatedSpeechSynced(elapsedSec);
        pushSyncedLipSyncFrame(frame, {
          live2d,
          bridge,
          feeder: lipSyncFeederRef.current,
        });
        bridge?.scheduler.markActivity(now);
      } else if (lipMode === 'mic' && micPipelineRef.current) {
        const mic = micPipelineRef.current;
        mic.analyser.getFloatTimeDomainData(mic.timeData);
        mic.analyser.getFloatFrequencyData(mic.freqDb);

        let sumSq = 0;
        for (let i = 0; i < mic.timeData.length; i += 1) {
          const s = mic.timeData[i] ?? 0;
          sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, mic.timeData.length));
        const amplitude = clampUnit((rms - 0.014) * 6.8);

        mic.mfcc.processFloatFrequencyData(mic.freqDb, mic.weightsScratch, amplitude);
        const frame = buildSyncedLipSyncFrom3D(mic.weightsScratch, amplitude);
        pushSyncedLipSyncFrame(frame, {
          live2d,
          bridge,
          feeder: lipSyncFeederRef.current,
        });
        bridge?.scheduler.markActivity(now);
      }

      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      clearSyncedLipSync({
        live2d: live2dRef.current,
        bridge: bridgeRef.current,
        feeder: lipSyncFeederRef.current,
      });
    };
  }, [lipMode, showcasePlaying]);

  const stopShowcasePlayback = useCallback(() => {
    cancelPendingSyncedActionReset();
    setShowcasePlaying(false);
    live2dRef.current?.stopShowcase();
    live2dRef.current?.setExpression(activeExpressionRef.current);
    clearSyncedLipSync({
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
      feeder: lipSyncFeederRef.current,
    });
    reset3DBridgeToCalmIdle(bridgeRef.current, activeExpressionRef.current);
  }, []);

  const handleToggleShowcase = () => {
    ensureAudioContextUnlocked();
    if (showcasePlaying) {
      stopShowcasePlayback();
      return;
    }

    cancelPendingSyncedActionReset();
    if (lipMode !== 'off') {
      stopMicPipeline();
      setLipMode('off');
    }

    const dur = SHOWCASE_CLIP_V1.durationSec;
    const startAt = showcaseTimeRef.current >= dur - 0.05 ? 0 : showcaseTimeRef.current;
    showcaseTimeRef.current = startAt;
    setShowcaseTimeSec(startAt);

    const live2d = live2dRef.current;
    if (live2d) {
      live2d.startShowcase(showcaseLoop);
      if (startAt > 0.01) {
        live2d.seekShowcase(startAt);
      }
    }
    setShowcasePlaying(true);
  };

  const handleToggleLoop = () => {
    const next = !showcaseLoop;
    setShowcaseLoop(next);
    if (showcasePlaying && live2dRef.current) {
      const currentT = live2dRef.current.getShowcaseState().timeSec;
      live2dRef.current.startShowcase(next);
      live2dRef.current.seekShowcase(currentT);
    }
  };

  const handleSeekShowcase = (nextTime: number) => {
    const clamped = Math.max(0, Math.min(SHOWCASE_CLIP_V1.durationSec, nextTime));
    showcaseTimeRef.current = clamped;
    setShowcaseTimeSec(clamped);

    const sample = sampleShowcaseAt(clamped, false, SHOWCASE_CLIP_V1);
    setShowcasePhase(sample.phase);

    live2dRef.current?.seekShowcase(clamped);
    if (bridgeRef.current) {
      applyShowcaseSampleTo3DBridge(sample, bridgeRef.current, lipSyncFeederRef.current);
      bridgeRef.current.scheduler.markActivity(performance.now());
    }
  };

  const handleSelectExpression = (expr: ExpressionId) => {
    ensureAudioContextUnlocked();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    setActiveExpression(expr);
    applySyncedExpression(expr, {
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
    });
  };

  const handleAction = (action: ShowcaseActionId) => {
    ensureAudioContextUnlocked();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    dispatchSyncedAction(action, {
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
      onFoley: triggerFoley,
    });
  };

  const handleToggleSimulatedSpeech = () => {
    ensureAudioContextUnlocked();
    setMicError(null);
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    if (lipMode === 'simulated') {
      setLipMode('off');
      return;
    }
    stopMicPipeline();
    setLipMode('simulated');
  };

  const handleToggleMic = async () => {
    ensureAudioContextUnlocked();
    setMicError(null);
    if (showcasePlaying) {
      stopShowcasePlayback();
    }

    if (lipMode === 'mic') {
      stopMicPipeline();
      setLipMode('off');
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setMicError('当前浏览器不支持麦克风接口，请改用「模拟说话」。');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) {
        for (const t of stream.getTracks()) t.stop();
        setMicError('当前环境不支持 Web Audio API。');
        return;
      }

      const ctx = new AudioCtxCtor();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      const mfcc = new MfccLipSyncAnalyzer({
        sampleRateHz: ctx.sampleRate,
        fftBinCount: analyser.frequencyBinCount,
        smoothingAlpha: 0.45,
      });

      micPipelineRef.current = {
        ctx,
        stream,
        source,
        analyser,
        mfcc,
        timeData: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
        freqDb: new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4)),
        weightsScratch: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
      };
      setLipMode('mic');
    } catch {
      stopMicPipeline();
      setMicError('麦克风权限未授予或设备不可用。');
    }
  };

  // Cross-sync pokes from 2D -> 3D + Foley
  const handleLive2DPoke = useCallback(
    (zone: 'head' | 'body') => {
      ensureAudioContextUnlocked();
      const bridge = bridgeRef.current;
      if (bridge) {
        bridge.runtime.triggerPoke(zone);
        bridge.runtime.choreography.triggerPokeReaction(zone, {
          posture: bridge.runtime.frame.locomotion.posture,
          outfit: bridge.inputs.outfit ?? 'work',
          lastInteractionSec: 0,
        });
        bridge.scheduler.markActivity(performance.now());
      }
      triggerFoley(zone === 'head' ? 'emotion_shy' : 'emotion_giggle');
    },
    [ensureAudioContextUnlocked, triggerFoley],
  );

  // Cross-sync pokes from 3D -> 2D (Foley is already invoked by NeekoCanvas via voiceController adapter)
  const handle3DPoke = useCallback((zone: 'head' | 'body') => {
    const live2d = live2dRef.current;
    if (!live2d) return;
    if (zone === 'head') {
      live2d.triggerGesture('earTwitch');
      live2d.triggerGust(0.85, -0.35);
    } else {
      live2d.triggerGesture('tailSwish');
      live2d.triggerGust(0.95, 0.25);
    }
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#0d101c] text-slate-100">
      {/* Top Bar */}
      <header className="flex h-13 shrink-0 items-center justify-between border-b border-white/10 bg-slate-950/90 px-4">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-sky-400 to-violet-500 text-xs font-bold text-slate-950">
              N
            </span>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-slate-100">
                Neeko 同屏对比舞台
              </h1>
            </div>
          </div>

          <div className="ml-2 flex items-center rounded-lg border border-white/10 bg-slate-900/90 p-0.5">
            {VIEW_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setViewMode(m.id)}
                className={`rounded-md px-3 py-1 text-xs transition ${
                  viewMode === m.id
                    ? 'bg-slate-100 font-semibold text-slate-950'
                    : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => setUnifiedGazeFollow((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1 transition ${
              unifiedGazeFollow
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                : 'border-white/15 bg-slate-900 text-slate-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                unifiedGazeFollow ? 'bg-emerald-400' : 'bg-slate-500'
              }`}
            />
            <span>统一视线跟随</span>
          </button>

          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-slate-900/80 px-3 py-1 font-mono text-[11px] text-slate-300">
            <span className="text-sky-300">2D {fps2d} FPS</span>
            <span className="text-slate-600">|</span>
            <span className="text-violet-300">3D {fps3d} FPS</span>
            <span className="text-slate-600">|</span>
            <span className="font-sans text-slate-400">
              {status2d} · {status3d}
            </span>
          </div>
        </div>
      </header>

      {/* Center Stage (Retains both canvases via CSS visibility so switching never reloads WebGL) */}
      <main
        ref={stageRef}
        onPointerMove={handleStagePointerMove}
        onPointerLeave={handleStagePointerLeave}
        className="relative flex min-h-0 flex-1 overflow-hidden"
      >
        <section
          className={`relative min-w-0 flex-1 ${
            viewMode === '3d' ? 'hidden' : 'block'
          } ${viewMode === 'dual' ? 'border-r border-white/10' : ''}`}
        >
          <Live2DStage
            gazeFollow={unifiedGazeFollow && !showcasePlaying}
            onPlayerReady={(p) => {
              live2dRef.current = p;
            }}
            onFpsChange={setFps2d}
            onStatusChange={setStatus2d}
            onPoke={handleLive2DPoke}
          />
        </section>

        <section
          ref={vrmSectionRef}
          className={`relative min-w-0 flex-1 ${viewMode === '2d' ? 'hidden' : 'block'}`}
        >
          <Vrm3DStage
            gazeFollow={unifiedGazeFollow && !showcasePlaying}
            lipSyncFeeder={lipSyncFeederRef.current}
            onBridgeReady={(b) => {
              bridgeRef.current = b;
            }}
            onFpsChange={setFps3d}
            onStatusChange={setStatus3d}
            onPoke={handle3DPoke}
            onUnlockAudio={ensureAudioContextUnlocked}
            onPlayFoley={triggerFoley}
          />
        </section>
      </main>

      {/* Bottom Compact Control Bar */}
      <footer className="shrink-0 border-t border-white/10 bg-slate-950/95 px-4 py-2.5">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2">
          {/* Row 1: 20s SHOWCASE_CLIP_V1 synchronized performance timeline */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleShowcase}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  showcasePlaying
                    ? 'bg-rose-500 text-white hover:bg-rose-400'
                    : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                }`}
              >
                {showcasePlaying ? '暂停演出' : '播放 20s 同期演出'}
              </button>
              <button
                type="button"
                onClick={handleToggleLoop}
                className={`rounded-md border px-2.5 py-1.5 text-xs transition ${
                  showcaseLoop
                    ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                    : 'border-white/15 bg-slate-900 text-slate-400 hover:bg-white/10'
                }`}
              >
                循环
              </button>
            </div>

            <div className="flex min-w-[220px] flex-1 items-center gap-2.5">
              <span className="w-24 shrink-0 font-mono text-[11px] text-slate-300">
                {showcaseTimeSec.toFixed(1)}s / {SHOWCASE_CLIP_V1.durationSec.toFixed(1)}s
              </span>
              <input
                type="range"
                min={0}
                max={SHOWCASE_CLIP_V1.durationSec}
                step={0.05}
                value={showcaseTimeSec}
                onChange={(e) => handleSeekShowcase(Number(e.target.value))}
                className="showcase-range flex-1"
              />
              <span className="min-w-[140px] truncate rounded bg-slate-900 px-2 py-0.5 text-right text-xs font-medium text-sky-200">
                {showcasePhase}
              </span>
            </div>
          </div>

          {/* Row 2: Expressions + Actions + Lip-Sync */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2">
            {/* 4 synced expressions */}
            <div className="flex items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-slate-400">表情</span>
              {EXPRESSIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectExpression(item.id)}
                  className={`rounded-md px-2.5 py-1 text-xs transition ${
                    activeExpression === item.id && !showcasePlaying
                      ? 'bg-violet-500 font-medium text-white'
                      : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* 6 synced actions */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-slate-400">动作</span>
              {ACTIONS.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => handleAction(act.id)}
                  className="rounded-md border border-white/10 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 transition hover:border-sky-400/40 hover:bg-slate-800 active:scale-95"
                >
                  {act.label}
                </button>
              ))}
            </div>

            {/* Lip-sync controls */}
            <div className="flex items-center gap-1.5">
              <span className="mr-1 text-[11px] font-medium text-slate-400">口型</span>
              <button
                type="button"
                onClick={handleToggleSimulatedSpeech}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  lipMode === 'simulated'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-900 text-slate-200 hover:bg-slate-800'
                }`}
              >
                {lipMode === 'simulated' ? '停止模拟说话' : '模拟说话'}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleMic()}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  lipMode === 'mic'
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-900 text-slate-200 hover:bg-slate-800'
                }`}
              >
                {lipMode === 'mic' ? '关闭麦克风口型' : '麦克风口型'}
              </button>
              {micError && <span className="text-[11px] text-rose-300">{micError}</span>}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
