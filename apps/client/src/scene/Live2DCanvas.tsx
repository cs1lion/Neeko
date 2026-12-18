import {
  LIVE2D_ASSET_SETS,
  createNeekoLive2DPlayer,
  type CameraPresetId,
  type Live2DAssetSetId,
  type NeekoLive2DPlayer,
} from '@neeko/live2d';
import { useEffect, useRef, useState } from 'react';
import type { TelemetrySnapshot } from './scene-bridge.js';

export interface Live2DCanvasProps {
  readonly assetBaseUrl?: string;
  readonly assetSetId?: Live2DAssetSetId;
  readonly onAssetSetChange?: (id: Live2DAssetSetId) => void;
  readonly showTelemetry?: boolean;
  readonly onPlayerReady: (player: NeekoLive2DPlayer | null) => void;
  readonly onPoke?: (zone: 'head' | 'body') => void;
  readonly onTelemetryPush?: (snapshot: TelemetrySnapshot) => void;
  readonly onFrameTick?: (player: NeekoLive2DPlayer) => void;
  readonly onFallbackTo3D?: () => void;
}

const CAMERA_PRESETS: ReadonlyArray<{ readonly id: CameraPresetId; readonly label: string }> = [
  { id: 'full', label: '全身' },
  { id: 'bust', label: '半身' },
  { id: 'face', label: '特写' },
];

export function Live2DCanvas({
  assetBaseUrl = '/neeko-assets/v3',
  assetSetId,
  onAssetSetChange,
  showTelemetry = false,
  onPlayerReady,
  onPoke,
  onTelemetryPush,
  onFrameTick,
  onFallbackTo3D,
}: Live2DCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<NeekoLive2DPlayer | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const lastTelemetryPushMsRef = useRef(0);

  const onPlayerReadyRef = useRef(onPlayerReady);
  onPlayerReadyRef.current = onPlayerReady;
  const onPokeRef = useRef(onPoke);
  onPokeRef.current = onPoke;
  const onTelemetryPushRef = useRef(onTelemetryPush);
  onTelemetryPushRef.current = onTelemetryPush;
  const onFrameTickRef = useRef(onFrameTick);
  onFrameTickRef.current = onFrameTick;
  const showTelemetryRef = useRef(showTelemetry);
  showTelemetryRef.current = showTelemetry;

  const [progress, setProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0,
  });
  const [ready, setReady] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>('bust');
  const cameraPresetRef = useRef<CameraPresetId>(cameraPreset);
  cameraPresetRef.current = cameraPreset;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    setReady(false);
    setErrorMsg(null);
    setProgress({ loaded: 0, total: 0 });

    void createNeekoLive2DPlayer(canvas, {
      assetBaseUrl,
      initialSettings: { gazeFollow: true },
      onProgress(loaded, total) {
        if (!cancelled) {
          setProgress({ loaded, total });
        }
      },
      onContextLost() {
        if (!cancelled) {
          setContextLost(true);
        }
      },
      onContextRestored() {
        if (!cancelled) {
          setContextLost(false);
        }
      },
      onFrame(snapshot, fps) {
        if (cancelled) return;
        const player = playerRef.current;
        if (player) {
          onFrameTickRef.current?.(player);
        }
        if (showTelemetryRef.current && onTelemetryPushRef.current) {
          const now = performance.now();
          if (now - lastTelemetryPushMsRef.current >= 330) {
            lastTelemetryPushMsRef.current = now;
            onTelemetryPushRef.current({
              fps: Math.min(120, Math.max(0, Math.round(fps))),
              targetFps: 60,
              mode: 'active_60',
              drawCalls: snapshot.parts.length,
              triangles: 0,
            });
          }
        }
      },
    })
      .then((player) => {
        if (cancelled) {
          player.dispose();
          return;
        }
        playerRef.current = player;
        player.setCameraPreset(cameraPresetRef.current);
        setReady(true);
        setErrorMsg(null);
        onPlayerReadyRef.current(player);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Live2D 资源加载失败';
        setErrorMsg(msg);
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
    onPokeRef.current?.(zone);
  };

  const handlePointerCancel = () => {
    pointerDownRef.current = null;
  };

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_28%,#242c4d_0%,#13182b_65%,#0b0f1c_100%)]"
    >
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        className="h-full w-full cursor-pointer touch-none active:cursor-grabbing"
      />

      {/* Compact 2D set + camera framing pills (hugging top-left, clearing telemetry pill when visible) */}
      <div
        className={`pointer-events-none fixed left-3 z-20 flex flex-col items-start gap-1.5 neeko-safe-top transition-[top] duration-200 ease-out sm:left-4 ${
          showTelemetry ? 'top-12' : 'top-3'
        }`}
      >
        {onAssetSetChange && (
          <div
            role="toolbar"
            aria-label="2D Live2D 立绘版本"
            className="neeko-pill-glass pointer-events-auto flex items-center gap-0.5 rounded-full border border-white/15 bg-slate-950/60 p-1 shadow-lg"
          >
            <span className="px-2 text-[11px] font-medium text-sky-200">立绘</span>
            {LIVE2D_ASSET_SETS.map((set) => {
              const selected = assetSetId === set.id;
              return (
                <button
                  key={set.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onAssetSetChange(set.id)}
                  className={`neeko-tap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    selected
                      ? 'bg-sky-500/30 text-white'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {set.label}
                </button>
              );
            })}
          </div>
        )}
        <div
          role="toolbar"
          aria-label="2D Live2D 镜头"
          className="neeko-pill-glass pointer-events-auto flex items-center gap-0.5 rounded-full border border-white/15 bg-slate-950/60 p-1 shadow-lg"
        >
          <span className="px-2 text-[11px] font-medium text-sky-200">2D</span>
          {CAMERA_PRESETS.map((preset) => {
            const selected = cameraPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setCameraPreset(preset.id)}
                className={`neeko-tap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  selected
                    ? 'bg-sky-500/30 text-white'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading veil */}
      {!ready && !errorMsg && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-slate-950/55 px-4 backdrop-blur-sm">
          <div className="neeko-pill-glass flex w-full max-w-xs flex-col items-center gap-3 rounded-2xl border border-white/15 bg-slate-900/80 px-5 py-4 shadow-2xl">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
              <span className="neeko-spinner" aria-hidden="true" />
              <span>加载 Live2D 2D 身体</span>
              <span className="font-mono text-[11px] tabular-nums text-sky-200">
                ({progress.loaded}/{progress.total || '…'})
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Live2D 纹理加载进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90"
            >
              <div
                className="h-full rounded-full bg-sky-400 transition-[width] duration-200"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* WebGL2 context-lost recovery veil */}
      {contextLost && !errorMsg && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-slate-950/70 px-4 backdrop-blur-sm">
          <div className="neeko-pill-glass flex items-center gap-2 rounded-2xl border border-amber-300/25 bg-slate-900/90 px-4 py-3 text-xs font-medium text-amber-100 shadow-2xl">
            <span className="neeko-spinner" aria-hidden="true" />
            <span>正在恢复 2D 渲染上下文…</span>
          </div>
        </div>
      )}

      {/* Error fallback */}
      {errorMsg && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div
            role="alert"
            className="max-w-sm space-y-2.5 rounded-3xl border border-rose-300/25 bg-slate-900/90 px-5 py-4 text-center shadow-2xl"
          >
            <div className="text-sm font-semibold text-rose-200">Live2D 资源未加载</div>
            <div className="text-xs leading-relaxed text-slate-300">{errorMsg}</div>
            {onFallbackTo3D && (
              <button
                type="button"
                onClick={onFallbackTo3D}
                className="neeko-tap mt-1 rounded-xl border border-indigo-300/35 bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-lg hover:bg-indigo-400"
              >
                切回 3D 房间
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
