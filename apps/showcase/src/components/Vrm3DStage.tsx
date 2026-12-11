import type { CameraDirectorMode } from '@neeko/protocol';
import {
  createSceneBridge,
  DEFAULT_LOOK_TUNING,
  disposeLoadedVrm,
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

export interface Vrm3DStageProps {
  gazeFollow: boolean;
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

  // Load default VRM once WebGLRenderer is ready (allows KTX2 transcoder detection)
  useEffect(() => {
    if (!rendererReady) return;
    let cancelled = false;
    setVrmLoading(true);
    onStatusChangeRef.current('3D 加载中…');

    void tryLoadDefaultVrm('/models/neeko.vrm', rendererRef.current ?? undefined)
      .then((asset) => {
        if (cancelled) {
          disposeLoadedVrm(asset);
          return;
        }
        vrmAssetRef.current = asset;
        setVrmAsset(asset);
        setVrmLoading(false);
        if (asset) {
          bridge.modelMetrics = { ...asset.metrics };
          bridge.runtime.setHeadHeightOffsetM(asset.metrics.headY);
          bridge.runtime.setModelLacksNativeBlush(!asset.expressionBindings.hasNativeBlush);
          bridge.scheduler.markActivity(performance.now());
          onStatusChangeRef.current('3D VRM 就绪');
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
  }, [bridge, rendererReady]);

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

      {/* Top-left stage label */}
      <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-full border border-violet-400/25 bg-slate-950/70 px-3 py-1 text-xs font-medium text-violet-200 backdrop-blur">
        <span className="h-2 w-2 rounded-full bg-violet-400" />
        <span>3D · VRM + VRMA</span>
      </div>

      {/* Top-right 3D camera mode presets */}
      <div className="absolute top-3 right-3 flex items-center gap-1 rounded-lg border border-white/10 bg-slate-950/75 p-1 backdrop-blur">
        {CAMERA_MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => handleSelectCameraMode(m.id)}
            className={`rounded-md px-2 py-1 text-xs transition ${
              cameraMode === m.id
                ? 'bg-violet-500/80 font-medium text-white'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Loading badge */}
      {vrmLoading && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/45 backdrop-blur-[2px]">
          <div className="rounded-lg border border-violet-400/30 bg-slate-900/85 px-4 py-2 text-xs text-violet-100">
            正在加载 neeko.vrm 与 VRMA 动作库…
          </div>
        </div>
      )}

      {contextLost && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/80 text-xs text-amber-200">
          3D WebGL 上下文暂时丢失，等待恢复…
        </div>
      )}

      <div className="pointer-events-none absolute bottom-2.5 left-3 rounded-md bg-slate-950/55 px-2 py-0.5 text-[11px] text-slate-400">
        {cameraMode === 'free_orbit'
          ? '自由环绕中：左键旋转 · 右键平移 · 滚轮缩放'
          : '点击 3D 头部/身体触发同步互动 · 可切「自由环绕」拖拽缩放'}
      </div>
    </div>
  );
}
