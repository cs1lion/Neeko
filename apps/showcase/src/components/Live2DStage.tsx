import { useEffect, useRef, useState } from 'react';
import type { CameraPresetId } from '../live2d/live/pointer-tracker';
import { createNeekoLive2DPlayer, type NeekoLive2DPlayer } from '../live2d/runtime';

export interface Live2DStageProps {
  gazeFollow: boolean;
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

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    onStatusChangeRef.current('2D 加载中…');

    void createNeekoLive2DPlayer(canvas, {
      assetBaseUrl: '/neeko-assets',
      initialSettings: { gazeFollow },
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
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.runtime.settings.gazeFollow = gazeFollow;
    }
  }, [gazeFollow]);

  useEffect(() => {
    const player = playerRef.current;
    if (player) {
      player.renderer.showWireframe = wireframe;
    }
  }, [wireframe]);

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

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_30%,#1e2642_0%,#101526_70%,#0a0d17_100%)]"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        className="h-full w-full cursor-pointer touch-none"
      />

      {/* Top-left stage label */}
      <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-full border border-sky-400/25 bg-slate-950/70 px-3 py-1 text-xs font-medium text-sky-200 backdrop-blur">
        <span className="h-2 w-2 rounded-full bg-sky-400" />
        <span>2D · Live2D WebGL2</span>
      </div>

      {/* Top-right 2D camera presets & wireframe toggle */}
      <div className="absolute top-3 right-3 flex items-center gap-1 rounded-lg border border-white/10 bg-slate-950/75 p-1 backdrop-blur">
        {CAMERA_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => handleSelectPreset(p.id)}
            className={`rounded-md px-2 py-1 text-xs transition ${
              cameraPreset === p.id
                ? 'bg-sky-500/80 font-medium text-white'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            {p.label}
          </button>
        ))}
        <div className="mx-0.5 h-4 w-px bg-white/15" />
        <button
          type="button"
          onClick={() => setWireframe((prev) => !prev)}
          className={`rounded-md px-2 py-1 text-xs transition ${
            wireframe
              ? 'bg-amber-500/80 font-medium text-slate-950'
              : 'text-slate-300 hover:bg-white/10'
          }`}
        >
          线框
        </button>
      </div>

      {/* Loading overlay */}
      {!ready && !errorMsg && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/60 backdrop-blur-sm">
          <div className="text-sm font-medium text-slate-200">
            加载 Live2D 部件纹理 ({progress.loaded}/{progress.total || '…'})
          </div>
          <div className="h-1.5 w-48 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-sky-400 transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Error overlay */}
      {errorMsg && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80 p-6">
          <div className="max-w-sm rounded-xl border border-rose-400/30 bg-slate-900/90 p-4 text-center text-xs text-rose-200">
            <div className="mb-1 font-semibold text-rose-300">Live2D 资源未加载</div>
            <div className="text-slate-400">{errorMsg}</div>
          </div>
        </div>
      )}

      {/* Bottom hint */}
      {ready && (
        <div className="pointer-events-none absolute bottom-2.5 left-3 rounded-md bg-slate-950/55 px-2 py-0.5 text-[11px] text-slate-400">
          点击头部/躯干互动 · 滚轮缩放 · 拖拽平移 · 双击复位
        </div>
      )}
    </div>
  );
}
