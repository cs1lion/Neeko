import type { CameraDirectorMode } from '@neeko/protocol';
import {
  createSceneBridge,
  DEFAULT_LOOK_TUNING,
  disposeLoadedVrm,
  NEEKO_G7_ANIME_PROFILE,
  loadVrmaLibrary,
  NeekoCanvas,
  tryLoadDefaultVrm,
  type FoleyCategory,
  type LoadedVrmAsset,
  type LoadedVrmaLibrary,
  type SceneBridge,
} from '@neeko/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type * as THREE from 'three';
import {
  attachShowcaseVoiceControllerAdapter,
  calmVrmaLibraryIdle,
  createDefaultShowcaseCommand,
  type ShowcaseLipSyncFeeder,
} from '../adapters/showcase-sync';

export type ShowcaseVrmModelId = 'v3' | 'g7';

const SHOWCASE_VRM_FALLBACKS: Readonly<Record<ShowcaseVrmModelId, readonly string[]>> = {
  v3: ['/models/neeko_v3.vrm', '/models/neeko_g4_v2.vrm', '/models/neeko.vrm'],
  g7: ['/models/neeko_g4_v2.vrm', '/models/neeko_g4_v1.vrm', '/models/neeko.vrm'],
};

export interface Vrm3DStageProps {
  gazeFollow: boolean;
  vrmModelId?: ShowcaseVrmModelId;
  lipSyncFeeder: ShowcaseLipSyncFeeder;
  onBridgeReady: (bridge: SceneBridge | null) => void;
  onFpsChange: (fps: number) => void;
  onStatusChange: (status: string) => void;
  onPoke: (zone: 'head' | 'body') => void;
  onUnlockAudio: () => void;
  onPlayFoley: (category: FoleyCategory) => void;
}

const CAMERA_MODES: ReadonlyArray<{ readonly id: CameraDirectorMode; readonly label: string }> = [
  { id: 'follow', label: '跟随' },
  { id: 'free_orbit', label: '自由环绕' },
  { id: 'auto', label: '自动' },
  { id: 'wide', label: '全景' },
  { id: 'desk', label: '工位' },
];

const SHOWCASE_LOOK_TUNING = {
  ...DEFAULT_LOOK_TUNING,
  brightnessMultiplier: 1.06,
  rimLightIntensity: 1.15,
} as const;

export function Vrm3DStage({
  gazeFollow,
  vrmModelId = 'v3',
  lipSyncFeeder,
  onBridgeReady,
  onFpsChange,
  onStatusChange,
  onPoke,
  onUnlockAudio,
  onPlayFoley,
}: Vrm3DStageProps) {
  const [cameraMode, setCameraMode] = useState<CameraDirectorMode>('follow');
  const [vrmAsset, setVrmAsset] = useState<LoadedVrmAsset | null>(null);
  const [vrmaLibrary, setVrmaLibrary] = useState<LoadedVrmaLibrary | null>(null);
  const [rendererReady, setRendererReady] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [vrmLoading, setVrmLoading] = useState(true);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const vrmAssetRef = useRef<LoadedVrmAsset | null>(null);

  const onBridgeReadyRef = useRef(onBridgeReady);
  onBridgeReadyRef.current = onBridgeReady;
  const onFpsChangeRef = useRef(onFpsChange);
  onFpsChangeRef.current = onFpsChange;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const onPokeRef = useRef(onPoke);
  onPokeRef.current = onPoke;
  const onUnlockAudioRef = useRef(onUnlockAudio);
  onUnlockAudioRef.current = onUnlockAudio;
  const onPlayFoleyRef = useRef(onPlayFoley);
  onPlayFoleyRef.current = onPlayFoley;

  const bridgeRef = useRef<SceneBridge | null>(null);
  if (!bridgeRef.current) {
    const bridge = createSceneBridge(
      createDefaultShowcaseCommand(),
      0.3,
      SHOWCASE_LOOK_TUNING,
      'bust',
      true,
      'follow',
    );
    bridge.inputs.autonomousRoam = false;
    bridge.inputs.outfit = 'work';
    bridge.inputs.qualityTier = 'ultra';
    bridge.inputs.environment = {
      beijingHour: 14,
      weatherCondition: 'clear',
      neonTheme: 'cream_daily',
      beatPulse: 0,
    };
    bridge.lookDevQa.lightingPreset = 'studio';
    bridge.showTelemetry = true;
    bridgeRef.current = bridge;
  }
  const bridge = bridgeRef.current;

  useEffect(() => {
    attachShowcaseVoiceControllerAdapter(bridge, lipSyncFeeder, {
      onUnlockAudio: () => onUnlockAudioRef.current(),
      onPlayFoley: (category) => onPlayFoleyRef.current(category),
    });

    bridge.onTelemetryPush = (snap) => {
      onFpsChangeRef.current(snap.fps);
    };
    bridge.onPokeVisualCallback = (zone) => {
      onPokeRef.current(zone);
    };
    onBridgeReadyRef.current(bridge);

    return () => {
      bridge.onTelemetryPush = null;
      bridge.onPokeVisualCallback = null;
      onBridgeReadyRef.current(null);
    };
  }, [bridge, lipSyncFeeder]);

  useEffect(() => {
    if (!gazeFollow) {
      bridge.inputs.mouseHoverActive = false;
    }
  }, [bridge, gazeFollow]);

  // Keep 3D at smooth 60 FPS for side-by-side comparison and prevent 8s idle `long_stare` camera reflex
  useEffect(() => {
    const fpsKeepAliveTimer = window.setInterval(() => {
      if (!document.hidden) {
        bridge.scheduler.markActivity(performance.now());
      }
    }, 1000);
    const suppressLongStareTimer = window.setInterval(() => {
      if (!document.hidden) {
        bridge.runtime.recordUserActivity();
      }
    }, 4000);
    return () => {
      window.clearInterval(fpsKeepAliveTimer);
      window.clearInterval(suppressLongStareTimer);
    };
  }, [bridge]);

  // Load VRMA clip library once and calm the looping `idle` slot to a steady natural standing pose
  useEffect(() => {
    let cancelled = false;
    void loadVrmaLibrary('/animations/manifest.json').then((lib) => {
      if (!cancelled) {
        setVrmaLibrary(calmVrmaLibraryIdle(lib));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load selected VRM once WebGLRenderer is ready (allows KTX2 transcoder detection)
  useEffect(() => {
    if (!rendererReady) return;
    let cancelled = false;
    setVrmLoading(true);
    onStatusChangeRef.current('3D 加载中…');

    const urls = SHOWCASE_VRM_FALLBACKS[vrmModelId];
    void (async () => {
      for (const url of urls) {
        const loaded = await tryLoadDefaultVrm(
          url,
          rendererRef.current ?? undefined,
          NEEKO_G7_ANIME_PROFILE,
        );
        if (loaded) return loaded;
      }
      return null;
    })()
      .then((asset) => {
        if (cancelled) {
          disposeLoadedVrm(asset);
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = asset;
        setVrmAsset(asset);
        setVrmLoading(false);
        if (previous && previous !== asset) {
          disposeLoadedVrm(previous);
        }
        if (asset) {
          bridge.modelMetrics = { ...asset.metrics };
          bridge.runtime.setHeadHeightOffsetM(asset.metrics.headY);
          bridge.runtime.setModelLacksNativeBlush(!asset.expressionBindings.hasNativeBlush);
          bridge.scheduler.markActivity(performance.now());
          onStatusChangeRef.current(vrmModelId === 'g7' ? '3D G7 就绪' : '3D v3 就绪');
        } else {
          onStatusChangeRef.current('3D 回退模型');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVrmLoading(false);
          onStatusChangeRef.current('3D 回退模型');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [bridge, rendererReady, vrmModelId]);

  // Dispose VRM GPU assets on unmount
  useEffect(() => {
    return () => {
      disposeLoadedVrm(vrmAssetRef.current);
      vrmAssetRef.current = null;
    };
  }, []);

  const handleSelectCameraMode = (mode: CameraDirectorMode) => {
    setCameraMode(mode);
    bridge.cameraMode = mode;
    bridge.inputs.cameraMode = mode;
    bridge.freeOrbit = mode === 'free_orbit';
    if (mode !== 'free_orbit') {
      bridge.orbitTransition.active = false;
    }
    bridge.runtime.recordCameraSwitch();
    bridge.runtime.recordUserActivity();
    bridge.scheduler.markActivity(performance.now());
  };

  const handleRendererReady = useCallback((renderer: THREE.WebGLRenderer) => {
    rendererRef.current = renderer;
    setRendererReady(true);
  }, []);

  const handleContextLost = useCallback(() => {
    setContextLost(true);
    onStatusChangeRef.current('3D WebGL 暂停');
  }, []);

  const handleContextRestored = useCallback(() => {
    setContextLost(false);
    bridge.scheduler.markActivity(performance.now());
    onStatusChangeRef.current(vrmAssetRef.current ? '3D VRM 就绪' : '3D 回退模型');
  }, [bridge]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#111524]">
      <NeekoCanvas
        bridge={bridge}
        vrmAsset={vrmAsset}
        vrmaLibrary={vrmaLibrary}
        qualityTier="ultra"
        weatherCondition="clear"
        moodLabel="同屏对比演出"
        pendingApprovalCount={0}
        freeOrbit={cameraMode === 'free_orbit'}
        onContextLost={handleContextLost}
        onContextRestored={handleContextRestored}
        onRendererReady={handleRendererReady}
      />

      {/* Top overlay row: stage label + 3D camera toolbar */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex items-start justify-between gap-2 sm:inset-x-3 sm:top-3">
        <div className="showcase-glass showcase-glass--violet pointer-events-none flex shrink-0 items-center gap-2 rounded-full px-2.5 py-1 text-[11px] font-medium text-violet-200 sm:px-3 sm:text-xs">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-violet-400" />
          <span className="whitespace-nowrap">3D · VRM + VRMA</span>
        </div>

        <div
          role="toolbar"
          aria-label="3D 机位"
          className="showcase-glass showcase-toolbar pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-0.5 rounded-xl p-1 sm:gap-1"
        >
          {CAMERA_MODES.map((mode) => {
            const selected = cameraMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                aria-pressed={selected}
                onClick={() => handleSelectCameraMode(mode.id)}
                className={`showcase-option showcase-tap shrink-0 whitespace-nowrap rounded-lg border px-1.5 text-[11px] font-medium sm:px-2.5 sm:text-xs ${
                  selected
                    ? 'border-violet-400/50 bg-violet-500/80 text-white'
                    : 'border-transparent text-slate-300 hover:bg-white/10 hover:text-slate-100'
                }`}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading veil: stays mounted so completion fades instead of popping */}
      <div
        aria-hidden={!vrmLoading}
        data-hidden={!vrmLoading}
        className="showcase-overlay pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-slate-950/45 px-4 backdrop-blur-[2px]"
      >
        <div
          role="status"
          aria-live="polite"
          className="showcase-glass showcase-glass--violet flex items-center gap-2 rounded-xl px-4 py-2 text-xs text-violet-100"
        >
          <span aria-hidden="true" className="showcase-spinner text-violet-300" />
          <span>正在加载 Neeko v3 与 VRMA 动作库…</span>
        </div>
      </div>

      {contextLost && (
        <div
          role="status"
          aria-live="polite"
          className="showcase-enter-fade pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-slate-950/80 px-4"
        >
          <div className="showcase-enter-pop showcase-glass showcase-glass--amber rounded-xl px-4 py-2.5 text-xs font-medium leading-relaxed text-amber-200">
            3D WebGL 上下文暂时丢失，等待恢复…
          </div>
        </div>
      )}

      {/* Bottom hint re-enters smoothly per camera mode, truncating safely on narrow stages */}
      <div className="pointer-events-none absolute bottom-2 left-2 right-2 z-20 flex sm:bottom-2.5 sm:left-3 sm:right-auto">
        <div
          key={cameraMode}
          className="showcase-text-enter showcase-glass max-w-full truncate rounded-lg px-2.5 py-1 text-[11px] text-slate-300"
        >
          {cameraMode === 'free_orbit'
            ? '自由环绕中：左键旋转 · 右键平移 · 滚轮缩放'
            : '点击 3D 头部/身体触发同步互动 · 可切「自由环绕」拖拽缩放'}
        </div>
      </div>
    </div>
  );
}
