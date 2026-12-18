import {
  FoleyDirector,
  FoleySoundBank,
  MfccLipSyncAnalyzer,
  type FoleyCategory,
  type SceneBridge,
  type VisemeWeightMap,
} from '@neeko/client';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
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
import { Vrm3DStage, type ShowcaseVrmModelId } from './components/Vrm3DStage';
import {
  collectShowcaseEvents,
  COMBO_EXPRESSIONS,
  DEFAULT_LIVE2D_SET_ID,
  LIVE2D_ASSET_SETS,
  MOTION_CLIPS,
  normalizeLive2DSetId,
  resolveLive2DSet,
  sampleShowcaseAt,
  SHOWCASE_CLIP_V1,
  type ExpressionId,
  type Live2DAssetSetId,
  type NeekoLive2DPlayer,
} from '@neeko/live2d';

type ViewMode = 'dual' | '2d' | '3d';
type LipSyncDriverMode = 'off' | 'simulated' | 'mic';

type ShowcaseRangeStyle = CSSProperties & {
  '--showcase-range-fill': string;
};

interface TriggeredActionFeedback {
  readonly id: ShowcaseActionId;
  readonly nonce: number;
}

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

type TestVowelId = 'a' | 'e' | 'i' | 'u' | 'o';
type Special2DMouthId = 'cat_w' | 'wink_tongue';
type PoseOverrideId = 'peace' | 'kiss';

const QUICK_COMBOS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'shy_happy', label: '害羞笑' },
  { id: 'pout', label: '鼓嘴' },
  { id: 'tease_wink', label: '狡黠眨眼' },
  { id: 'surprised_joy', label: '惊喜' },
];

const FEATURED_MOTIONS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: 'wave_hello', label: '挥手问候' },
  { id: 'heart_hands', label: '双手比心' },
  { id: 'jump_cheer', label: '欢呼跳' },
  { id: 'shy_fidget', label: '害羞扭捏' },
  { id: 'proud_pose', label: '叉腰得意' },
  { id: 'stretch', label: '伸懒腰' },
  { id: 'love_combo', label: '爱你组合' },
];

const TEST_VOWELS: ReadonlyArray<{ readonly id: TestVowelId; readonly label: string }> = [
  { id: 'a', label: 'A' },
  { id: 'e', label: 'E' },
  { id: 'i', label: 'I' },
  { id: 'u', label: 'U' },
  { id: 'o', label: 'O' },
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
  const [live2dSetId, setLive2dSetId] = useState<Live2DAssetSetId>(() => {
    if (typeof window === 'undefined') return DEFAULT_LIVE2D_SET_ID;
    const params = new URLSearchParams(window.location.search);
    const explicit = normalizeLive2DSetId(params.get('live2d'));
    if (explicit) return explicit;
    const charParam = params.get('character')?.trim().toLowerCase();
    if (charParam === 'classic' || charParam === 'v2' || charParam === 'g7') return 'classic-v2';
    return DEFAULT_LIVE2D_SET_ID;
  });
  const live2dAssetBaseUrl = resolveLive2DSet(live2dSetId).assetBaseUrl;
  const [vrmModelId, setVrmModelId] = useState<ShowcaseVrmModelId>(() => {
    if (typeof window === 'undefined') return 'v3';
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('model')?.trim().toLowerCase();
    if (raw === 'g7') return 'g7';
    if (raw === 'v3') return 'v3';
    const charParam = params.get('character')?.trim().toLowerCase();
    return charParam === 'classic' || charParam === 'v2' || charParam === 'g7' ? 'g7' : 'v3';
  });
  const [unifiedGazeFollow, setUnifiedGazeFollow] = useState(false);
  const [activeExpression, setActiveExpression] = useState<ExpressionId>('neutral');
  const [activeComboId, setActiveComboId] = useState<string | null>(null);
  const [activeSpecial2D, setActiveSpecial2D] = useState<Special2DMouthId | null>(null);
  const [activeMotionId, setActiveMotionId] = useState<string | null>(null);
  const [activePose2D, setActivePose2D] = useState<PoseOverrideId | null>(null);
  const [activeVowel, setActiveVowel] = useState<TestVowelId | null>(null);
  const [lipMode, setLipMode] = useState<LipSyncDriverMode>('off');
  const [micError, setMicError] = useState<string | null>(null);
  const [micPending, setMicPending] = useState(false);
  const [lastTriggeredAction, setLastTriggeredAction] = useState<TriggeredActionFeedback | null>(
    null,
  );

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

  const mountedRef = useRef(true);
  const micPipelineRef = useRef<MicPipeline | null>(null);
  const micRequestTokenRef = useRef(0);
  const micPendingRef = useRef(false);
  const showcasePlayingRef = useRef(false);
  const showcaseLoopRef = useRef(showcaseLoop);
  showcaseLoopRef.current = showcaseLoop;
  const showcaseTimeRef = useRef(showcaseTimeSec);
  showcaseTimeRef.current = showcaseTimeSec;
  const seekRevisionRef = useRef(0);
  const actionNonceRef = useRef(0);
  const actionFeedbackTimerRef = useRef<number | null>(null);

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

  // Invalidate an in-flight permission request (and release any half-built pipeline).
  const cancelPendingMicRequest = useCallback(() => {
    if (!micPendingRef.current) return;
    micRequestTokenRef.current += 1;
    micPendingRef.current = false;
    setMicPending(false);
    stopMicPipeline();
  }, [stopMicPipeline]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      micRequestTokenRef.current += 1;
      micPendingRef.current = false;
      if (actionFeedbackTimerRef.current !== null) {
        window.clearTimeout(actionFeedbackTimerRef.current);
        actionFeedbackTimerRef.current = null;
      }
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
    let lastSeekRevision = seekRevisionRef.current;
    let lastUiSyncMs = 0;

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      // Rebasing after a scrub keeps phase sampling and 2D events continuous across the jump.
      if (lastSeekRevision !== seekRevisionRef.current) {
        lastSeekRevision = seekRevisionRef.current;
        prevT = showcaseTimeRef.current;
      }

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
        showcasePlayingRef.current = false;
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

  // Hold steady AEIOU vowel test pose across 2D + 3D when toggled from the vowel strip
  useEffect(() => {
    if (!activeVowel || lipMode !== 'off' || showcasePlaying) return;
    const weights3d: VisemeWeightMap = {
      aa: activeVowel === 'a' ? 1 : 0,
      ee: activeVowel === 'e' ? 1 : 0,
      ih: activeVowel === 'i' ? 1 : 0,
      ou: activeVowel === 'u' ? 1 : 0,
      oh: activeVowel === 'o' ? 1 : 0,
    };
    const pushFrame = () => {
      const frame = buildSyncedLipSyncFrom3D(weights3d, 0.78);
      pushSyncedLipSyncFrame(frame, {
        live2d: live2dRef.current,
        bridge: bridgeRef.current,
        feeder: lipSyncFeederRef.current,
      });
      bridgeRef.current?.scheduler.markActivity(performance.now());
    };
    pushFrame();
    const timer = window.setInterval(pushFrame, 90);
    return () => {
      window.clearInterval(timer);
      clearSyncedLipSync({
        live2d: live2dRef.current,
        bridge: bridgeRef.current,
        feeder: lipSyncFeederRef.current,
      });
    };
  }, [activeVowel, lipMode, showcasePlaying]);

  const clearExtended2DModes = useCallback(() => {
    setActiveComboId(null);
    setActiveSpecial2D(null);
    setActiveMotionId(null);
    setActivePose2D(null);
    setActiveVowel(null);
    const live2d = live2dRef.current;
    if (live2d) {
      live2d.stopMotion();
      live2d.setComboExpression(null);
      live2d.setParamOverride('armPosePeaceL', undefined);
      live2d.setParamOverride('armPoseKissR', undefined);
    }
  }, []);

  const stopShowcasePlayback = useCallback(() => {
    cancelPendingMicRequest();
    cancelPendingSyncedActionReset();
    showcasePlayingRef.current = false;
    setShowcasePlaying(false);
    clearExtended2DModes();
    live2dRef.current?.stopShowcase();
    live2dRef.current?.setExpression(activeExpressionRef.current);
    clearSyncedLipSync({
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
      feeder: lipSyncFeederRef.current,
    });
    reset3DBridgeToCalmIdle(bridgeRef.current, activeExpressionRef.current);
  }, [cancelPendingMicRequest, clearExtended2DModes]);

  const handleToggleShowcase = () => {
    ensureAudioContextUnlocked();
    if (showcasePlaying) {
      stopShowcasePlayback();
      return;
    }

    cancelPendingMicRequest();
    cancelPendingSyncedActionReset();
    if (lipMode !== 'off') {
      stopMicPipeline();
      setLipMode('off');
    }
    clearExtended2DModes();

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
    showcasePlayingRef.current = true;
    setShowcasePlaying(true);
  };

  const handleToggleLoop = () => {
    cancelPendingMicRequest();
    const next = !showcaseLoop;
    showcaseLoopRef.current = next;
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
    seekRevisionRef.current += 1;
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
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    clearExtended2DModes();
    setActiveExpression(expr);
    applySyncedExpression(expr, {
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
    });
  };

  const handleSelectCombo = (comboId: string | null) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    setActiveSpecial2D(null);
    setActiveMotionId(null);
    live2dRef.current?.stopMotion();
    const nextId = activeComboId === comboId ? null : comboId;
    setActiveComboId(nextId);
    live2dRef.current?.setComboExpression(nextId);
  };

  const handleSelectSpecial2D = (mode: Special2DMouthId) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    setActiveComboId(null);
    setActiveMotionId(null);
    live2dRef.current?.stopMotion();
    if (activeSpecial2D === mode) {
      setActiveSpecial2D(null);
      live2dRef.current?.setExpressionWeights(null, { fallbackPreset: activeExpression, earMode: 'neutral' });
      return;
    }
    setActiveSpecial2D(mode);
    if (mode === 'cat_w') {
      live2dRef.current?.setExpressionWeights(
        { CatSmile: 1.0, happy: 0.35, blush: 0.45 },
        { fallbackPreset: 'happy', earMode: 'perk' },
      );
    } else {
      live2dRef.current?.setExpressionWeights(
        { WinkTongue: 1.0, blinkLeft: 1.0, TongueOut: 0.9, blush: 0.55 },
        { fallbackPreset: 'happy', earMode: 'flick' },
      );
    }
  };

  const handlePlayMotion2D = (clipId: string) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    setActiveComboId(null);
    setActivePose2D(null);
    live2dRef.current?.setParamOverride('armPosePeaceL', undefined);
    live2dRef.current?.setParamOverride('armPoseKissR', undefined);
    if (activeMotionId === clipId) {
      setActiveMotionId(null);
      live2dRef.current?.stopMotion();
      return;
    }
    if (live2dRef.current?.playMotion(clipId)) {
      setActiveMotionId(clipId);
    }
  };

  const handleTogglePose2D = (pose: PoseOverrideId) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    setActiveMotionId(null);
    live2dRef.current?.stopMotion();
    const next = activePose2D === pose ? null : pose;
    setActivePose2D(next);
    live2dRef.current?.setParamOverride('armPosePeaceL', next === 'peace' ? 1 : undefined);
    live2dRef.current?.setParamOverride('armPoseKissR', next === 'kiss' ? 1 : undefined);
    live2dRef.current?.setParamOverride('handWaveR', next === 'kiss' ? 0.55 : undefined);
  };

  const handleSelectVowel = (vowel: TestVowelId | null) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    if (lipMode !== 'off') {
      stopMicPipeline();
      setLipMode('off');
    }
    setActiveMotionId(null);
    live2dRef.current?.stopMotion();
    setActiveVowel((prev) => (prev === vowel ? null : vowel));
  };

  const handleAction = (action: ShowcaseActionId) => {
    ensureAudioContextUnlocked();
    cancelPendingMicRequest();
    if (showcasePlaying) {
      stopShowcasePlayback();
    }
    dispatchSyncedAction(action, {
      live2d: live2dRef.current,
      bridge: bridgeRef.current,
      onFoley: triggerFoley,
    });

    actionNonceRef.current += 1;
    setLastTriggeredAction({ id: action, nonce: actionNonceRef.current });
    if (actionFeedbackTimerRef.current !== null) {
      window.clearTimeout(actionFeedbackTimerRef.current);
    }
    actionFeedbackTimerRef.current = window.setTimeout(() => {
      actionFeedbackTimerRef.current = null;
      setLastTriggeredAction(null);
    }, 520);
  };

  const handleToggleSimulatedSpeech = () => {
    ensureAudioContextUnlocked();
    setMicError(null);
    cancelPendingMicRequest();
    setActiveVowel(null);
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
    if (micPendingRef.current) return;
    if (showcasePlaying) {
      stopShowcasePlayback();
    }

    if (lipMode === 'mic') {
      micRequestTokenRef.current += 1;
      stopMicPipeline();
      setLipMode('off');
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setMicError('当前浏览器不支持麦克风接口，请改用「模拟说话」。');
      return;
    }

    // Before starting a new request: release the old pipeline and claim a fresh token.
    stopMicPipeline();
    const token = micRequestTokenRef.current + 1;
    micRequestTokenRef.current = token;
    micPendingRef.current = true;
    setMicPending(true);

    const isRequestCurrent = () =>
      token === micRequestTokenRef.current && mountedRef.current && !showcasePlayingRef.current;

    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    try {
      const acquiredStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      stream = acquiredStream;
      if (!isRequestCurrent()) {
        for (const t of acquiredStream.getTracks()) t.stop();
        stream = null;
        return;
      }

      const AudioCtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) {
        for (const t of acquiredStream.getTracks()) t.stop();
        stream = null;
        setMicError('当前环境不支持 Web Audio API。');
        return;
      }

      const audioCtx = new AudioCtxCtor();
      ctx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      if (!isRequestCurrent()) {
        return;
      }

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      const source = audioCtx.createMediaStreamSource(acquiredStream);
      source.connect(analyser);

      const mfcc = new MfccLipSyncAnalyzer({
        sampleRateHz: audioCtx.sampleRate,
        fftBinCount: analyser.frequencyBinCount,
        smoothingAlpha: 0.45,
      });

      micPipelineRef.current = {
        ctx: audioCtx,
        stream: acquiredStream,
        source,
        analyser,
        mfcc,
        timeData: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)),
        freqDb: new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4)),
        weightsScratch: { aa: 0, ee: 0, ih: 0, ou: 0, oh: 0 },
      };
      stream = null;
      ctx = null;
      micPendingRef.current = false;
      setMicPending(false);
      setLipMode('mic');
    } catch {
      if (isRequestCurrent()) {
        stopMicPipeline();
        setMicError('麦克风权限未授予或设备不可用。');
      }
    } finally {
      // Release anything that was not handed off to the live pipeline (stale, unmounted or failed).
      if (stream) {
        for (const t of stream.getTracks()) t.stop();
      }
      if (ctx) {
        void ctx.close().catch(() => {});
      }
      if (token === micRequestTokenRef.current) {
        micPendingRef.current = false;
        if (mountedRef.current) {
          setMicPending(false);
        }
      }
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

  const showcaseDuration = SHOWCASE_CLIP_V1.durationSec;
  const showcaseProgressPct =
    showcaseDuration > 0
      ? Math.max(0, Math.min(100, (showcaseTimeSec / showcaseDuration) * 100))
      : 0;
  const rangeFillStyle: ShowcaseRangeStyle = {
    '--showcase-range-fill': `${showcaseProgressPct}%`,
  };
  const viewModeIndex = Math.max(
    0,
    VIEW_MODES.findIndex((mode) => mode.id === viewMode),
  );
  const showcaseEnded = !showcasePlaying && showcaseTimeSec >= showcaseDuration - 0.05;
  const showcasePausedMidway = !showcasePlaying && !showcaseEnded && showcaseTimeSec > 0.05;
  const showcasePlayLabel = showcasePlaying
    ? '暂停演出'
    : showcaseEnded
      ? '重播 20s 演出'
      : showcasePausedMidway
        ? '继续演出'
        : '播放 20s 同期演出';

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[#0d101c] text-slate-100">
      {/* Top Bar */}
      <header className="showcase-glass showcase-bar showcase-bar--top showcase-safe-top showcase-safe-x relative z-20 flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 pb-2 md:pb-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2 sm:gap-x-3">
          <div className="flex shrink-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-linear-to-br from-sky-400 to-violet-500 text-xs font-bold text-slate-950 shadow-[0_4px_14px_rgba(56,189,248,0.25)]"
            >
              N
            </span>
            <h1 className="whitespace-nowrap text-[13px] font-semibold tracking-tight text-slate-100 sm:text-sm">
              Neeko 同屏对比舞台
            </h1>
          </div>

          <div
            role="group"
            aria-label="视图模式"
            data-tone="light"
            className="showcase-tabs shrink-0"
          >
            <div className="showcase-tabs-track grid-cols-3">
              <span
                aria-hidden="true"
                className="showcase-tabs-thumb"
                style={{
                  width: '33.333%',
                  transform: `translateX(${viewModeIndex * 100}%)`,
                }}
              />
              {VIEW_MODES.map((m) => {
                const selected = viewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={selected}
                    aria-label={`视图：${m.label}`}
                    onClick={() => setViewMode(m.id)}
                    className={`showcase-tap whitespace-nowrap px-2 text-xs font-medium sm:px-3 ${
                      selected ? 'text-slate-950' : 'text-slate-300 hover:text-slate-100'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs sm:gap-3">
          <button
            type="button"
            onClick={() => setUnifiedGazeFollow((prev) => !prev)}
            aria-pressed={unifiedGazeFollow}
            className={`showcase-option showcase-tap shrink-0 gap-1.5 rounded-full border px-2.5 text-xs font-medium sm:px-3 ${
              unifiedGazeFollow
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/20'
                : 'border-white/15 bg-slate-900/80 text-slate-400 hover:border-white/25 hover:bg-slate-800/90 hover:text-slate-200'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full transition-colors duration-200 ${
                unifiedGazeFollow
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                  : 'bg-slate-500'
              }`}
            />
            <span>统一视线跟随</span>
          </button>

          <div
            role="group"
            aria-label="角色套装联动"
            data-tone="light"
            className="showcase-glass flex shrink-0 items-center gap-0.5 rounded-full p-0.5 text-xs"
          >
            <span className="px-1.5 text-[11px] text-slate-400">套装</span>
            {(
              [
                { id: 'v3', label: 'v3 全套' },
                { id: 'classic', label: '经典全套' },
              ] as const
            ).map((preset) => {
              const selected =
                preset.id === 'v3'
                  ? live2dSetId === 'v3' && vrmModelId === 'v3'
                  : live2dSetId === 'classic-v2' && vrmModelId === 'g7';
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setLive2dSetId(preset.id === 'classic' ? 'classic-v2' : 'v3');
                    setVrmModelId(preset.id === 'classic' ? 'g7' : 'v3');
                  }}
                  className={`showcase-tap rounded-full px-2 py-1 text-xs font-medium transition-colors sm:px-2.5 ${
                    selected
                      ? 'bg-emerald-400 text-slate-950'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="2D 立绘版本"
            data-tone="light"
            className="showcase-glass flex shrink-0 items-center gap-0.5 rounded-full p-0.5 text-xs"
          >
            <span className="px-1.5 text-[11px] text-slate-400">2D 立绘</span>
            {LIVE2D_ASSET_SETS.map((set) => {
              const selected = live2dSetId === set.id;
              return (
                <button
                  key={set.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setLive2dSetId(set.id)}
                  className={`showcase-tap rounded-full px-2 py-1 text-xs font-medium transition-colors sm:px-2.5 ${
                    selected
                      ? 'bg-sky-400 text-slate-950'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {set.label}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="3D 模型版本"
            data-tone="light"
            className="showcase-glass flex shrink-0 items-center gap-0.5 rounded-full p-0.5 text-xs"
          >
            <span className="px-1.5 text-[11px] text-slate-400">3D 模型</span>
            {(
              [
                { id: 'v3', label: 'Neeko v3' },
                { id: 'g7', label: 'G7 经典' },
              ] as const
            ).map((option) => {
              const selected = vrmModelId === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setVrmModelId(option.id)}
                  className={`showcase-tap rounded-full px-2 py-1 text-xs font-medium transition-colors sm:px-2.5 ${
                    selected
                      ? 'bg-sky-400 text-slate-950'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <div
            role="status"
            aria-live="polite"
            className="showcase-glass flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full px-2.5 py-1 font-mono text-[11px] tabular-nums text-slate-300 sm:px-3"
          >
            <span className="shrink-0 text-sky-300">2D {fps2d} FPS</span>
            <span aria-hidden="true" className="text-slate-600">
              |
            </span>
            <span className="shrink-0 text-violet-300">3D {fps3d} FPS</span>
            <span aria-hidden="true" className="text-slate-600">
              |
            </span>
            <span
              key={`${status2d}|${status3d}`}
              className="showcase-text-enter w-[8.5rem] shrink-0 truncate font-sans text-slate-300 sm:w-[10.5rem]"
            >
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
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
      >
        <section
          className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${
            viewMode === '3d' ? 'hidden' : 'block'
          } ${
            viewMode === 'dual' ? 'border-b border-white/10 md:border-b-0 md:border-r' : ''
          }`}
        >
          <Live2DStage
            gazeFollow={unifiedGazeFollow && !showcasePlaying}
            assetBaseUrl={live2dAssetBaseUrl}
            onPlayerReady={(p) => {
              live2dRef.current = p;
              if (p && showcasePlayingRef.current) {
                p.startShowcase(showcaseLoopRef.current);
                p.seekShowcase(showcaseTimeRef.current);
              }
            }}
            onFpsChange={setFps2d}
            onStatusChange={setStatus2d}
            onPoke={handleLive2DPoke}
          />
        </section>

        <section
          ref={vrmSectionRef}
          className={`relative min-h-0 min-w-0 flex-1 overflow-hidden ${
            viewMode === '2d' ? 'hidden' : 'block'
          }`}
        >
          <Vrm3DStage
            gazeFollow={unifiedGazeFollow && !showcasePlaying}
            vrmModelId={vrmModelId}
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
      <footer className="showcase-glass showcase-bar showcase-bar--bottom showcase-safe-bottom showcase-safe-x relative z-20 shrink-0 pt-2 md:pt-2.5">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-2">
          {/* Row 1: 20s SHOWCASE_CLIP_V1 synchronized performance timeline */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleShowcase}
                aria-pressed={showcasePlaying}
                aria-label={showcasePlayLabel}
                className={`showcase-option showcase-tap min-w-[9rem] whitespace-nowrap rounded-lg border px-3 text-xs font-semibold ${
                  showcasePlaying
                    ? 'border-rose-300/50 bg-rose-500/90 text-white hover:border-rose-200/70 hover:bg-rose-400'
                    : 'border-sky-300/50 bg-sky-400 text-slate-950 hover:border-sky-200/70 hover:bg-sky-300'
                }`}
              >
                {showcasePlayLabel}
              </button>
              <button
                type="button"
                onClick={handleToggleLoop}
                aria-pressed={showcaseLoop}
                className={`showcase-option showcase-tap gap-1.5 rounded-lg border px-2.5 text-xs font-medium ${
                  showcaseLoop
                    ? 'border-sky-400/50 bg-sky-500/20 text-sky-200 hover:bg-sky-500/25'
                    : 'border-white/10 bg-slate-900/80 text-slate-400 hover:border-white/20 hover:bg-slate-800/90 hover:text-slate-200'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full transition-colors duration-200 ${
                    showcaseLoop
                      ? 'bg-sky-300 shadow-[0_0_8px_rgba(125,211,252,0.75)]'
                      : 'bg-slate-500'
                  }`}
                />
                <span>循环</span>
              </button>
            </div>

            <div className="relative flex min-w-[210px] flex-1 items-center gap-2 sm:gap-2.5">
              <span className="w-[5.75rem] shrink-0 whitespace-nowrap font-mono text-[11px] tabular-nums text-slate-300 sm:w-24">
                {showcaseTimeSec.toFixed(1)}s / {showcaseDuration.toFixed(1)}s
              </span>
              <div className="relative min-w-0 flex-1">
                <input
                  type="range"
                  min={0}
                  max={showcaseDuration}
                  step={0.05}
                  value={showcaseTimeSec}
                  onChange={(e) => handleSeekShowcase(Number(e.target.value))}
                  aria-label="演出时间轴"
                  aria-valuetext={`${showcaseTimeSec.toFixed(1)} 秒 · ${showcasePhase}`}
                  className="showcase-range relative z-[1] block w-full"
                  style={rangeFillStyle}
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-3 bottom-[3px] h-0.5 overflow-hidden rounded-full bg-sky-400/10"
                >
                  <div
                    className="h-full rounded-full bg-sky-300/70 transition-[width] duration-150 ease-linear"
                    style={{ width: `${showcaseProgressPct}%` }}
                  />
                </div>
              </div>
              <span className="flex w-[7rem] shrink-0 justify-end sm:w-[9.75rem]">
                <span
                  key={showcasePhase}
                  className="showcase-text-enter max-w-full truncate rounded-md border border-sky-400/20 bg-slate-900/70 px-2 py-0.5 text-xs font-medium text-sky-200"
                >
                  {showcasePhase}
                </span>
              </span>
            </div>
          </div>

          {/* Row 2: Expressions + Actions + Lip-Sync */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-white/5 pt-2">
            {/* 4 synced expressions */}
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                id="showcase-expression-label"
                className="shrink-0 text-[11px] font-medium text-slate-400"
              >
                表情
              </span>
              <div
                role="group"
                aria-labelledby="showcase-expression-label"
                className="showcase-glass flex items-center gap-1 rounded-xl p-0.5"
              >
                {EXPRESSIONS.map((item) => {
                  const isActive = activeExpression === item.id;
                  const isSelected = isActive && !showcasePlaying;
                  const isPlayingSelection = isActive && showcasePlaying;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={isSelected}
                      data-playing={isPlayingSelection ? 'true' : undefined}
                      onClick={() => handleSelectExpression(item.id)}
                      className={`showcase-option showcase-tap rounded-lg px-2.5 text-xs font-medium ${
                        isSelected
                          ? 'bg-violet-500 text-white'
                          : isPlayingSelection
                            ? 'bg-violet-500/15 text-violet-200/80'
                            : 'text-slate-300 hover:bg-white/10 hover:text-slate-100'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 6 synced actions */}
            <div
              role="group"
              aria-labelledby="showcase-actions-label"
              className="flex min-w-0 flex-wrap items-center gap-1.5"
            >
              <span
                id="showcase-actions-label"
                className="shrink-0 text-[11px] font-medium text-slate-400"
              >
                动作
              </span>
              {ACTIONS.map((act) => {
                const triggered = lastTriggeredAction?.id === act.id;
                return (
                  <button
                    key={act.id}
                    type="button"
                    data-triggered={triggered ? 'true' : undefined}
                    onClick={() => handleAction(act.id)}
                    className="showcase-option showcase-action showcase-tap relative overflow-hidden rounded-lg border border-white/10 bg-slate-900/80 px-2.5 text-xs font-medium text-slate-200 hover:border-sky-400/40 hover:bg-slate-800/90"
                  >
                    {triggered && lastTriggeredAction && (
                      <span
                        key={lastTriggeredAction.nonce}
                        aria-hidden="true"
                        className="showcase-action-ripple pointer-events-none absolute inset-0 rounded-lg"
                      />
                    )}
                    <span className="relative z-[1]">{act.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Lip-sync controls */}
            <div
              role="group"
              aria-labelledby="showcase-lipsync-label"
              className="flex min-w-0 flex-wrap items-center gap-1.5"
            >
              <span
                id="showcase-lipsync-label"
                className="shrink-0 text-[11px] font-medium text-slate-400"
              >
                口型
              </span>
              <button
                type="button"
                onClick={handleToggleSimulatedSpeech}
                aria-pressed={lipMode === 'simulated'}
                className={`showcase-option showcase-tap min-w-[6rem] whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium ${
                  lipMode === 'simulated'
                    ? 'border-emerald-300/50 bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'border-white/10 bg-slate-900/80 text-slate-200 hover:border-emerald-300/40 hover:bg-slate-800/90'
                }`}
              >
                {lipMode === 'simulated' ? '停止模拟说话' : '模拟说话'}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleMic()}
                disabled={micPending}
                aria-busy={micPending || undefined}
                aria-pressed={lipMode === 'mic'}
                className={`showcase-option showcase-tap min-w-[7rem] gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs font-medium ${
                  lipMode === 'mic'
                    ? 'border-amber-300/60 bg-amber-400 text-slate-950 hover:bg-amber-300'
                    : micPending
                      ? 'border-amber-300/30 bg-slate-900/80 text-amber-100'
                      : 'border-white/10 bg-slate-900/80 text-slate-200 hover:border-amber-300/40 hover:bg-slate-800/90'
                }`}
              >
                {micPending ? (
                  <>
                    <span aria-hidden="true" className="showcase-spinner text-amber-200" />
                    <span>等待授权…</span>
                  </>
                ) : lipMode === 'mic' ? (
                  '关闭麦克风口型'
                ) : (
                  '麦克风口型'
                )}
              </button>
              {micError && (
                <span
                  role="alert"
                  aria-live="assertive"
                  className="showcase-enter-pop showcase-glass showcase-glass--rose inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium text-rose-200"
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400"
                  />
                  <span className="min-w-0 leading-snug">{micError}</span>
                </span>
              )}
            </div>
          </div>

          {/* Row 3: 2D NB3 Combo Expressions + Acting Motions & Poses + AEIOU Vowels */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-white/5 pt-2">
            {/* 2D Combo Expressions & Cat-Mouth */}
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="shrink-0 text-[11px] font-medium text-slate-400">2D 微表情</span>
              {QUICK_COMBOS.map((item) => {
                const selected = activeComboId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectCombo(item.id)}
                    className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                      selected
                        ? 'border-fuchsia-300/60 bg-fuchsia-500/30 text-fuchsia-100'
                        : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={activeSpecial2D === 'cat_w'}
                onClick={() => handleSelectSpecial2D('cat_w')}
                className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                  activeSpecial2D === 'cat_w'
                    ? 'border-pink-300/60 bg-pink-500/30 text-pink-100'
                    : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                :3 猫嘴
              </button>
              <button
                type="button"
                aria-pressed={activeSpecial2D === 'wink_tongue'}
                onClick={() => handleSelectSpecial2D('wink_tongue')}
                className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                  activeSpecial2D === 'wink_tongue'
                    ? 'border-pink-300/60 bg-pink-500/30 text-pink-100'
                    : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                吐舌Wink
              </button>
              <select
                aria-label="全部 29 种复合表情"
                value={activeComboId ?? ''}
                onChange={(e) => handleSelectCombo(e.target.value || null)}
                className="h-7 rounded-lg border border-white/15 bg-slate-900/90 px-2 text-xs text-slate-200 outline-none focus:border-sky-400"
              >
                <option value="">29 复合表情…</option>
                {COMBO_EXPRESSIONS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            {/* 2D Acting Motions & Shoulder-Connected Poses */}
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="shrink-0 text-[11px] font-medium text-slate-400">2D 演绎</span>
              {FEATURED_MOTIONS.map((m) => {
                const selected = activeMotionId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handlePlayMotion2D(m.id)}
                    className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                      selected
                        ? 'border-sky-300/60 bg-sky-500/30 text-sky-100'
                        : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={activePose2D === 'peace'}
                onClick={() => handleTogglePose2D('peace')}
                className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                  activePose2D === 'peace'
                    ? 'border-emerald-300/60 bg-emerald-500/30 text-emerald-100'
                    : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                比耶手
              </button>
              <button
                type="button"
                aria-pressed={activePose2D === 'kiss'}
                onClick={() => handleTogglePose2D('kiss')}
                className={`showcase-option showcase-tap rounded-lg border px-2 text-xs font-medium ${
                  activePose2D === 'kiss'
                    ? 'border-emerald-300/60 bg-emerald-500/30 text-emerald-100'
                    : 'border-white/10 bg-slate-900/80 text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                飞吻手
              </button>
              <select
                aria-label="全部演绎动作库"
                value={activeMotionId ?? ''}
                onChange={(e) => e.target.value && handlePlayMotion2D(e.target.value)}
                className="h-7 rounded-lg border border-white/15 bg-slate-900/90 px-2 text-xs text-slate-200 outline-none focus:border-sky-400"
              >
                <option value="">全部动作 ({MOTION_CLIPS.length})…</option>
                {MOTION_CLIPS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {/* AEIOU Vowels */}
            <div className="flex min-w-0 items-center gap-1">
              <span className="shrink-0 text-[11px] font-medium text-slate-400">元音</span>
              {TEST_VOWELS.map((v) => {
                const selected = activeVowel === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectVowel(v.id)}
                    className={`showcase-option showcase-tap min-w-[1.85rem] rounded-lg border px-1.5 font-mono text-xs font-semibold ${
                      selected
                        ? 'border-amber-300/70 bg-amber-400 text-slate-950'
                        : 'border-white/10 bg-slate-900/80 text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
