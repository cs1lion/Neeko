import { useEffect, useRef, useState } from 'react';
import type { CameraPresetId, NeekoLive2DPlayer } from '@neeko/live2d';
import { createNeekoLive2DPlayer } from '@neeko/live2d';

export interface Live2DStageProps {
  gazeFollow: boolean;
  assetBaseUrl?: string;
  onPlayerReady: (player: NeekoLive2DPlayer | null) => void;
  onFpsChange: (fps: number) => void;
  onStatusChange: (status: string) => void;
  onPoke: (zone: 'head' | 'body') => void;
}

const CAMERA_PRESETS: ReadonlyArray<{ readonly id: CameraPresetId; readonly label: string }> = [
  { id: 'full', label: '全身' },
  { id: 'bust', label: '半身' },
  { id: 'face', label: '特写' },
];

export function Live2DStage({
  gazeFollow,
  assetBaseUrl = '/neeko-assets/v3',
  onPlayerReady,
  onFpsChange,
  onStatusChange,
  onPoke,
}: Live2DStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<NeekoLive2DPlayer | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const lastFpsPushRef = useRef(0);

  const onPlayerReadyRef = useRef(onPlayerReady);
  onPlayerReadyRef.current = onPlayerReady;
  const onFpsChangeRef = useRef(onFpsChange);
  onFpsChangeRef.current = onFpsChange;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const onPokeRef = useRef(onPoke);
  onPokeRef.current = onPoke;

  const [progress, setProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0,
  });
  const [ready, setReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>('full');

  // Mirror user choices so values picked before the player resolves are applied on ready.
  const gazeFollowRef = useRef(gazeFollow);
  gazeFollowRef.current = gazeFollow;
  const wireframeRef = useRef(wireframe);
  wireframeRef.current = wireframe;
  const cameraPresetRef = useRef(cameraPreset);
  cameraPresetRef.current = cameraPreset;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    setReady(false);
    setErrorMsg(null);
    setProgress({ loaded: 0, total: 0 });
    onStatusChangeRef.current('2D 加载中…');

    void createNeekoLive2DPlayer(canvas, {
      assetBaseUrl,
      initialSettings: { gazeFollow: gazeFollowRef.current },
      onProgress(loaded, total) {
        if (!cancelled) {
          setProgress({ loaded, total });
        }
      },
      onFrame(_snapshot, fps) {
        if (cancelled) return;
        const now = performance.now();
        if (now - lastFpsPushRef.current >= 300) {
          lastFpsPushRef.current = now;
          onFpsChangeRef.current(fps);
        }
      },
    })
      .then((player) => {
        if (cancelled) {
          player.dispose();
          return;
        }
        playerRef.current = player;
        player.runtime.settings.gazeFollow = gazeFollowRef.current;
        player.renderer.showWireframe = wireframeRef.current;
        player.setCameraPreset(cameraPresetRef.current);
        setReady(true);
        setErrorMsg(null);
        onStatusChangeRef.current('2D 就绪');
        onPlayerReadyRef.current(player);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Live2D 资源加载失败';
        setErrorMsg(msg);
        onStatusChangeRef.current('2D 加载失败');
        onPlayerReadyRef.current(null);
      });

    return () => {
      cancelled = true;
      const p = playerRef.current;
      playerRef.current = null;
      onPlayerReadyRef.current(null);
      p?.dispose();
    };
  }, [assetBaseUrl]);

  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.runtime.settings.gazeFollow = gazeFollow;
    }
  }, [gazeFollow, ready]);

  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.renderer.showWireframe = wireframe;
    }
  }, [wireframe, ready]);

  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.setCameraPreset(cameraPreset);
    }
  }, [cameraPreset, ready]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 1 && rect.height > 1) {
        playerRef.current?.renderer.resize();
      }
    });
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  const handleSelectPreset = (preset: CameraPresetId) => {
    setCameraPreset(preset);
    playerRef.current?.setCameraPreset(preset);
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (ev.button !== 0) return;
    pointerDownRef.current = { x: ev.clientX, y: ev.clientY };
  };

  const handlePointerUp = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!start) return;

    const moved = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
    if (moved >= 6) return;

    const canvas = canvasRef.current;
    const player = playerRef.current;
    if (!canvas || !player) return;

    const rect = canvas.getBoundingClientRect();
    const relY = (ev.clientY - rect.top) / Math.max(1, rect.height);
    const zone: 'head' | 'body' = relY <= 0.52 ? 'head' : 'body';

    if (zone === 'head') {
      player.triggerGesture('earTwitch');
      player.triggerGust(0.85, -0.35);
    } else {
      player.triggerGesture('tailSwish');
      player.triggerGust(0.95, 0.25);
    }
    onPokeRef.current(zone);
  };

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;
  const activePresetIndex = Math.max(
    0,
    CAMERA_PRESETS.findIndex((preset) => preset.id === cameraPreset),
  );
  const loadingHidden = ready || Boolean(errorMsg);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_30%,#1e2642_0%,#101526_70%,#0a0d17_100%)]"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        className="h-full w-full cursor-pointer touch-none active:cursor-grabbing"
      />

      {/* Top overlay row: stage label + 2D camera toolbar (kept above loading veil) */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex items-start justify-between gap-2 sm:inset-x-3 sm:top-3">
        <div className="showcase-glass showcase-glass--sky pointer-events-none flex shrink-0 items-center gap-2 rounded-full px-2.5 py-1 text-[11px] font-medium text-sky-200 sm:px-3 sm:text-xs">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
          <span className="whitespace-nowrap">2D · Live2D WebGL2</span>
        </div>

        <div
          role="toolbar"
          aria-label="2D 舞台控制"
          className="showcase-glass showcase-toolbar pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1 rounded-xl p-1"
        >
          <div className="showcase-tabs showcase-tabs--embedded shrink-0">
            <div className="showcase-tabs-track grid-cols-3">
              <span
                aria-hidden="true"
                className="showcase-tabs-thumb"
                style={{
                  width: '33.333%',
                  transform: `translateX(${activePresetIndex * 100}%)`,
                }}
              />
              {CAMERA_PRESETS.map((preset) => {
                const selected = cameraPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectPreset(preset.id)}
                    className={`showcase-tap whitespace-nowrap px-2 text-xs font-medium sm:px-3 ${
                      selected ? 'text-white' : 'text-slate-300 hover:text-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-white/15" />

          <button
            type="button"
            aria-pressed={wireframe}
            onClick={() => setWireframe((prev) => !prev)}
            className={`showcase-option showcase-tap shrink-0 whitespace-nowrap rounded-lg border px-2.5 text-[11px] font-medium sm:text-xs ${
              wireframe
                ? 'border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/25'
                : 'border-transparent text-slate-300 hover:bg-white/10 hover:text-slate-100'
            }`}
          >
            线框
          </button>
        </div>
      </div>

      {/* Loading overlay: stays mounted so readiness fades instead of popping */}
      <div
        aria-hidden={loadingHidden}
        data-hidden={loadingHidden}
        className="showcase-overlay pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-sm"
      >
        <div className="showcase-glass flex w-full max-w-[20rem] flex-col items-center gap-3 rounded-2xl px-5 py-4">
          <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs font-medium text-slate-100 sm:text-sm">
            <span aria-hidden="true" className="showcase-spinner text-sky-300" />
            <span>加载 Live2D 部件纹理</span>
            <span className="font-mono text-[11px] tabular-nums text-sky-200 sm:text-xs">
              ({progress.loaded}/{progress.total || '…'})
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Live2D 部件纹理加载进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90"
          >
            <div
              className="h-full rounded-full bg-linear-to-r from-sky-400 to-indigo-400 transition-[width] duration-200"
              style={{
                width: `${pct}%`,
                transitionTimingFunction: 'var(--showcase-ease-out)',
              }}
            />
          </div>
        </div>
      </div>

      {/* Error overlay */}
      {errorMsg && (
        <div className="showcase-enter-fade absolute inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div
            role="alert"
            className="showcase-enter-pop showcase-glass showcase-glass--rose max-w-sm rounded-2xl px-5 py-4 text-center"
          >
            <div className="mb-1 text-sm font-semibold text-rose-200">Live2D 资源未加载</div>
            <div className="text-xs leading-relaxed text-slate-300">{errorMsg}</div>
          </div>
        </div>
      )}

      {/* Bottom hint: fades in once the player is ready */}
      <div className="pointer-events-none absolute bottom-2 left-2 right-2 z-20 flex sm:bottom-2.5 sm:left-3 sm:right-auto">
        <div
          aria-hidden={!ready}
          data-hidden={!ready}
          className="showcase-hint max-w-full truncate rounded-lg border border-white/10 bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-300 backdrop-blur-sm"
        >
          点击头部/躯干互动 · 滚轮缩放 · 拖拽平移 · 双击复位
        </div>
      </div>
    </div>
  );
}
