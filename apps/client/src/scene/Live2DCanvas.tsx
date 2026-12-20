import {
  COMBO_EXPRESSIONS,
  createNeekoLive2DPlayer,
  type CameraPresetId,
  type NeekoLive2DPlayer,
} from '@neeko/live2d';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FALLBACK_LIVE2D_SETS,
  type Live2DSetCatalogEntry,
} from '../catalog/asset-catalog.js';
import type { VfxOverrideState } from '../engine/types.js';
import { useEscapeToClose } from '../ui/continuity.js';
import {
  IconClose,
  IconFrameBust,
  IconFrameFace,
  IconFrameFull,
  IconHand,
  IconSmile,
  IconSparkles,
} from '../ui/icons.js';
import type { TelemetrySnapshot } from './scene-bridge.js';

export interface Live2DCanvasProps {
  readonly assetBaseUrl?: string;
  readonly assetSetId?: string;
  readonly live2dSets?: readonly Live2DSetCatalogEntry[];
  readonly onAssetSetChange?: (id: string) => void;
  readonly showTelemetry?: boolean;
  readonly zenMode?: boolean;
  readonly desktopRailOpen?: boolean;
  readonly mobileStripHidden?: boolean;
  readonly moodAuraHex?: string;
  readonly vfxOverride?: VfxOverrideState;
  readonly onVfxOverrideChange?: (next: VfxOverrideState) => void;
  readonly activeComboExpressionId?: string | null;
  readonly onComboExpressionChange?: (id: string | null) => void;
  readonly registerSnapCapture?: (capture: (() => Promise<string | null>) | null) => void;
  readonly onPlayerReady: (player: NeekoLive2DPlayer | null) => void;
  readonly onPoke?: (zone: 'head' | 'body') => void;
  readonly onTapFeedback?: (
    x: number,
    y: number,
    kind: 'ripple' | 'pat' | 'poke',
    label?: string,
  ) => void;
  readonly onTelemetryPush?: (snapshot: TelemetrySnapshot) => void;
  readonly onFrameTick?: (player: NeekoLive2DPlayer) => void;
  readonly onFallbackTo3D?: () => void;
}

const CAMERA_PRESETS: ReadonlyArray<{
  readonly id: CameraPresetId;
  readonly label: string;
  readonly icon: 'full' | 'bust' | 'face';
}> = [
  { id: 'full', label: '全身', icon: 'full' },
  { id: 'bust', label: '半身', icon: 'bust' },
  { id: 'face', label: '特写', icon: 'face' },
];

const QUICK_EXPRESSIONS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly value: VfxOverrideState;
}> = [
  { id: 'default', label: '默认', value: { eye: null, head: null, forceBlushPout: false } },
  { id: 'star', label: '星星眼', value: { eye: 'star_eyes', head: null, forceBlushPout: false } },
  { id: 'blush', label: '脸红嘟嘴', value: { eye: null, head: null, forceBlushPout: true } },
  { id: 'spiral', label: '蚊香眼', value: { eye: 'spiral_eyes', head: null, forceBlushPout: false } },
];

const HOLD_PET_DURATION_MS = 440;

function PresetGlyph({ kind }: { readonly kind: 'full' | 'bust' | 'face' }) {
  if (kind === 'full') return <IconFrameFull size={15} />;
  if (kind === 'face') return <IconFrameFace size={15} />;
  return <IconFrameBust size={15} />;
}

function isExpressionPresetActive(
  current: VfxOverrideState | undefined,
  candidate: VfxOverrideState,
): boolean {
  const curEye = current?.eye ?? null;
  const curBlush = Boolean(current?.forceBlushPout);
  return curEye === candidate.eye && curBlush === candidate.forceBlushPout;
}

export function Live2DCanvas({
  assetBaseUrl = '/neeko-assets/v3',
  assetSetId,
  live2dSets = FALLBACK_LIVE2D_SETS,
  onAssetSetChange,
  showTelemetry = false,
  zenMode = false,
  desktopRailOpen = false,
  mobileStripHidden = false,
  moodAuraHex,
  vfxOverride,
  onVfxOverrideChange,
  activeComboExpressionId = null,
  onComboExpressionChange,
  registerSnapCapture,
  onPlayerReady,
  onPoke,
  onTapFeedback,
  onTelemetryPush,
  onFrameTick,
  onFallbackTo3D,
}: Live2DCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<NeekoLive2DPlayer | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdFiredRef = useRef(false);
  const lastTelemetryPushMsRef = useRef(0);
  const pendingSnapResolversRef = useRef<Array<(dataUrl: string | null) => void>>([]);

  const onPlayerReadyRef = useRef(onPlayerReady);
  onPlayerReadyRef.current = onPlayerReady;
  const onPokeRef = useRef(onPoke);
  onPokeRef.current = onPoke;
  const onTapFeedbackRef = useRef(onTapFeedback);
  onTapFeedbackRef.current = onTapFeedback;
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
  const [exprPopoverOpen, setExprPopoverOpen] = useState(false);
  const [mobileExprOpen, setMobileExprOpen] = useState(false);
  const [petHoldPos, setPetHoldPos] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const cameraPresetRef = useRef<CameraPresetId>(cameraPreset);
  cameraPresetRef.current = cameraPreset;

  const cancelPetHold = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setPetHoldPos(null);
  }, []);

  useEffect(() => () => cancelPetHold(), [cancelPetHold]);

  useEffect(() => {
    const captureFromLiveCanvas = (): string | null => {
      const src = canvasRef.current;
      if (!src || src.width === 0 || src.height === 0) return null;
      try {
        const out = document.createElement('canvas');
        out.width = src.width;
        out.height = src.height;
        const ctx = out.getContext('2d');
        if (!ctx) return src.toDataURL('image/png');
        const isNight = document.documentElement.dataset.neekoTheme === 'night';
        const grad = ctx.createRadialGradient(
          out.width * 0.5,
          out.height * 0.34,
          out.width * 0.05,
          out.width * 0.5,
          out.height * 0.5,
          Math.max(out.width, out.height) * 0.78,
        );
        if (isNight) {
          grad.addColorStop(0, '#2b2421');
          grad.addColorStop(0.55, '#191514');
          grad.addColorStop(1, '#121010');
        } else {
          grad.addColorStop(0, '#fdfaf5');
          grad.addColorStop(0.55, '#f4ebe0');
          grad.addColorStop(1, '#ebe0d3');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.drawImage(src, 0, 0);
        return out.toDataURL('image/png');
      } catch {
        return null;
      }
    };

    if (!registerSnapCapture) return;
    registerSnapCapture(() => {
      return new Promise<string | null>((resolve) => {
        if (!playerRef.current || !canvasRef.current) {
          resolve(null);
          return;
        }
        let settled = false;
        const finish = (url: string | null) => {
          if (settled) return;
          settled = true;
          resolve(url);
        };
        pendingSnapResolversRef.current.push(finish);
        window.setTimeout(() => {
          if (!settled) {
            pendingSnapResolversRef.current = pendingSnapResolversRef.current.filter(
              (fn) => fn !== finish,
            );
            finish(captureFromLiveCanvas());
          }
        }, 900);
      });
    });

    return () => {
      registerSnapCapture(null);
      pendingSnapResolversRef.current.splice(0).forEach((fn) => fn(null));
    };
  }, [registerSnapCapture]);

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
        if (pendingSnapResolversRef.current.length > 0) {
          const resolvers = pendingSnapResolversRef.current.splice(0);
          let dataUrl: string | null = null;
          try {
            const out = document.createElement('canvas');
            out.width = canvas.width;
            out.height = canvas.height;
            const ctx = out.getContext('2d');
            if (ctx) {
              const isNight = document.documentElement.dataset.neekoTheme === 'night';
              const grad = ctx.createRadialGradient(
                out.width * 0.5,
                out.height * 0.34,
                out.width * 0.05,
                out.width * 0.5,
                out.height * 0.5,
                Math.max(out.width, out.height) * 0.78,
              );
              if (isNight) {
                grad.addColorStop(0, '#2b2421');
                grad.addColorStop(0.55, '#191514');
                grad.addColorStop(1, '#121010');
              } else {
                grad.addColorStop(0, '#fdfaf5');
                grad.addColorStop(0.55, '#f4ebe0');
                grad.addColorStop(1, '#ebe0d3');
              }
              ctx.fillStyle = grad;
              ctx.fillRect(0, 0, out.width, out.height);
              ctx.drawImage(canvas, 0, 0);
              dataUrl = out.toDataURL('image/png');
            } else {
              dataUrl = canvas.toDataURL('image/png');
            }
          } catch {
            dataUrl = null;
          }
          resolvers.forEach((fn) => fn(dataUrl));
        }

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

  const showSideRail = !zenMode && !desktopRailOpen;

  useEffect(() => {
    if (!showSideRail && exprPopoverOpen) {
      setExprPopoverOpen(false);
    }
  }, [showSideRail, exprPopoverOpen]);

  useEffect(() => {
    if ((zenMode || mobileStripHidden) && mobileExprOpen) {
      setMobileExprOpen(false);
    }
  }, [zenMode, mobileStripHidden, mobileExprOpen]);

  useEscapeToClose(exprPopoverOpen || mobileExprOpen, () => {
    setExprPopoverOpen(false);
    setMobileExprOpen(false);
  });

  const emitPokeFeedback = useCallback(
    (zone: 'head' | 'body', clientX: number, clientY: number) => {
      const kind = zone === 'head' ? 'pat' : 'poke';
      const label = zone === 'head' ? '摸摸头 ♪' : '戳一戳 ✦';
      onTapFeedbackRef.current?.(clientX, clientY, kind, label);
      onPokeRef.current?.(zone);
    },
    [],
  );

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (ev.button !== 0) return;
    if (exprPopoverOpen) setExprPopoverOpen(false);
    if (mobileExprOpen) setMobileExprOpen(false);
    pointerDownRef.current = { x: ev.clientX, y: ev.clientY };
    holdFiredRef.current = false;
    cancelPetHold();

    if (playerRef.current) {
      const startX = ev.clientX;
      const startY = ev.clientY;
      setPetHoldPos({ x: startX, y: startY });
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        setPetHoldPos(null);
        if (!pointerDownRef.current) return;
        holdFiredRef.current = true;
        emitPokeFeedback('head', startX, startY);
      }, HOLD_PET_DURATION_MS);
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const start = pointerDownRef.current;
    if (!start) return;
    if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) >= 10) {
      cancelPetHold();
    }
  };

  const handlePointerUp = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    cancelPetHold();
    if (holdFiredRef.current) {
      holdFiredRef.current = false;
      return;
    }
    if (!start) return;

    const moved = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
    if (moved >= 6) return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const relY = (ev.clientY - rect.top) / Math.max(1, rect.height);
    const zone: 'head' | 'body' = relY <= 0.52 ? 'head' : 'body';
    if (playerRef.current) {
      emitPokeFeedback(zone, ev.clientX, ev.clientY);
    } else {
      onTapFeedbackRef.current?.(ev.clientX, ev.clientY, 'ripple');
    }
  };

  const handlePointerCancel = () => {
    pointerDownRef.current = null;
    holdFiredRef.current = false;
    cancelPetHold();
  };

  const handleQuickPoke = (zone: 'head' | 'body') => {
    const rect = containerRef.current?.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width * (zone === 'head' ? 0.5 : 0.57) : 320;
    const cy = rect ? rect.top + rect.height * (zone === 'head' ? 0.19 : 0.42) : 220;
    emitPokeFeedback(zone, cx, cy);
  };

  const hasActiveExpressionOverride = Boolean(
    vfxOverride?.eye || vfxOverride?.forceBlushPout || activeComboExpressionId,
  );

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.loaded / progress.total) * 100)) : 0;

  return (
    <div
      ref={containerRef}
      style={{ background: 'var(--neeko-live2d-bg)' }}
      className="relative flex h-full w-full items-center justify-center overflow-hidden transition-[background] duration-300"
    >
      {/* Subtle breathing Ambient Mood Halo gently echoing Neeko's emotional state */}
      {moodAuraHex && (
        <div
          aria-hidden="true"
          className="neeko-mood-halo pointer-events-none absolute inset-0"
          style={{
            backgroundImage: `radial-gradient(circle at 50% 44%, ${moodAuraHex}2e 0%, ${moodAuraHex}0e 36%, transparent 66%)`,
          }}
        />
      )}

      {/* Subtle editorial studio vignette framing Neeko without competing with lineart */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 42%, transparent 48%, rgba(24, 18, 14, 0.08) 100%)',
        }}
      />

      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        className="relative z-[1] h-full w-full cursor-pointer touch-none active:cursor-grabbing"
      />

      {/* Hold-to-pet charging tactile halo */}
      {petHoldPos && (
        <span
          aria-hidden="true"
          className="neeko-pet-halo pointer-events-none fixed z-[44] h-16 w-16 rounded-full border-2 border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)]"
          style={{ left: `${petHoldPos.x}px`, top: `${petHoldPos.y}px` }}
        />
      )}

      {/* Desktop Live2D Anime Stage Right-Edge Vertical Action Rail */}
      <aside
        aria-label="Live2D 二次元互动快捷栏"
        aria-hidden={!showSideRail || undefined}
        className={`pointer-events-none fixed right-[var(--neeko-edge-x)] top-1/2 z-20 hidden -translate-y-1/2 transition-[opacity,transform] duration-200 ease-out lg:flex ${
          showSideRail ? 'translate-x-0 opacity-100' : 'translate-x-4 opacity-0'
        }`}
      >
        <div
          className={`neeko-glass relative flex flex-col items-center gap-1 rounded-[22px] p-1.5 ${
            showSideRail ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {/* Framing presets */}
          <div role="toolbar" aria-label="Live2D 镜头构图" className="flex flex-col gap-1">
            {CAMERA_PRESETS.map((preset) => {
              const selected = cameraPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={selected}
                  title={`切换为${preset.label}构图`}
                  onClick={() => setCameraPreset(preset.id)}
                  className={`neeko-option flex h-11 w-12 flex-col items-center justify-center gap-0.5 rounded-[14px] text-[10px] font-medium ${
                    selected ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                  }`}
                >
                  <span
                    key={selected ? `${preset.id}-active` : preset.id}
                    className={selected ? 'neeko-icon-pop inline-flex' : 'inline-flex'}
                  >
                    <PresetGlyph kind={preset.icon} />
                  </span>
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>

          {onAssetSetChange && live2dSets.length > 0 && (
            <>
              <div className="neeko-divider-h my-0.5 w-7" />
              <div
                role="toolbar"
                aria-label="Live2D 立绘版本"
                className="flex max-h-[120px] flex-col gap-1 overflow-y-auto"
              >
                {live2dSets.map((set) => {
                  const selected = assetSetId === set.id;
                  return (
                    <button
                      key={set.id}
                      type="button"
                      aria-pressed={selected}
                      aria-label={`切换为 ${set.label} 立绘`}
                      title={`${set.label} · ${set.character}`}
                      onClick={() => onAssetSetChange(set.id)}
                      className={`neeko-option flex h-8 w-12 shrink-0 items-center justify-center rounded-[12px] font-mono text-[11px] font-semibold tracking-tight ${
                        selected
                          ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)] ring-1 ring-inset ring-[var(--neeko-accent-border)]'
                          : 'neeko-btn-ghost'
                      }`}
                    >
                      {set.shortCode}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {(onVfxOverrideChange || onComboExpressionChange) && (
            <>
              <div className="neeko-divider-h my-0.5 w-7" />
              <div className="relative">
                <button
                  type="button"
                  aria-expanded={exprPopoverOpen}
                  aria-haspopup="menu"
                  title="快捷切换 Live2D 二次元表情（含 29 种组合表情）"
                  onClick={() => setExprPopoverOpen((prev) => !prev)}
                  className={`neeko-option flex h-11 w-12 flex-col items-center justify-center gap-0.5 rounded-[14px] text-[10px] font-medium ${
                    exprPopoverOpen || hasActiveExpressionOverride
                      ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)] ring-1 ring-inset ring-[var(--neeko-accent-border)]'
                      : 'neeko-btn-ghost'
                  }`}
                >
                  <IconSmile size={15} />
                  <span>表情</span>
                </button>

                {exprPopoverOpen && (
                  <div className="absolute right-[calc(100%+12px)] top-1/2 z-30 -translate-y-1/2">
                    <div
                      role="menu"
                      aria-label="Live2D 快捷表情"
                      className="neeko-glass-strong neeko-enter-pop flex w-[288px] flex-col gap-2 rounded-[20px] p-2.5"
                    >
                      {onVfxOverrideChange && (
                        <div className="flex items-center gap-1">
                          {QUICK_EXPRESSIONS.map((preset) => {
                            const active = isExpressionPresetActive(vfxOverride, preset.value);
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={active}
                                onClick={() => {
                                  onVfxOverrideChange({
                                    ...preset.value,
                                    head: vfxOverride?.head ?? null,
                                  });
                                }}
                                className={`neeko-option flex-1 rounded-[11px] px-2 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                                  active ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {onComboExpressionChange && (
                        <>
                          <div className="neeko-divider-h" />
                          <div className="flex items-center justify-between px-0.5">
                            <span className="text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                              组合表情 ({COMBO_EXPRESSIONS.length})
                            </span>
                            {activeComboExpressionId && (
                              <button
                                type="button"
                                onClick={() => onComboExpressionChange(null)}
                                className="text-[10px] font-medium text-[var(--neeko-accent)] hover:underline"
                              >
                                恢复自然
                              </button>
                            )}
                          </div>
                          <div className="neeko-drawer-scroll grid max-h-[212px] grid-cols-3 gap-1 overflow-y-auto pr-0.5">
                            {COMBO_EXPRESSIONS.map((combo) => {
                              const active = activeComboExpressionId === combo.id;
                              return (
                                <button
                                  key={combo.id}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={active}
                                  onClick={() =>
                                    onComboExpressionChange(active ? null : combo.id)
                                  }
                                  className={`neeko-option truncate rounded-[10px] px-2 py-1.5 text-[11px] font-medium ${
                                    active ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                                  }`}
                                >
                                  {combo.label}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          <div className="neeko-divider-h my-0.5 w-7" />

          {/* Quick tactile anime interactions */}
          <div role="group" aria-label="二次元触碰互动" className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => handleQuickPoke('head')}
              title="摸摸 Neeko 的头（也可长按画面摸头）"
              className="neeko-btn-ghost neeko-option flex h-11 w-12 flex-col items-center justify-center gap-0.5 rounded-[14px] text-[10px] font-medium"
            >
              <IconHand size={15} />
              <span>摸头</span>
            </button>
            <button
              type="button"
              onClick={() => handleQuickPoke('body')}
              title="轻戳 Neeko 互动"
              className="neeko-btn-ghost neeko-option flex h-11 w-12 flex-col items-center justify-center gap-0.5 rounded-[14px] text-[10px] font-medium"
            >
              <IconSparkles size={15} />
              <span>戳脸</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Live2D Quick Expression Palette (anchored cleanly above the mobile strip) */}
      {!zenMode && !mobileStripHidden && mobileExprOpen && (onVfxOverrideChange || onComboExpressionChange) && (
        <div
          style={{ bottom: 'calc(var(--neeko-hud-height, 5.25rem) + 3.7rem)' }}
          className="pointer-events-auto fixed left-1/2 z-20 w-[min(calc(100vw-24px),344px)] -translate-x-1/2 lg:hidden"
        >
          <div
            role="dialog"
            aria-label="Live2D 移动端快捷表情"
            className="neeko-glass-strong neeko-enter-pop flex flex-col gap-2 rounded-[22px] p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--neeko-ink)]">快捷表情</span>
                <span className="font-mono text-[10px] text-[var(--neeko-ink-muted)]">
                  {COMBO_EXPRESSIONS.length} 组
                </span>
              </div>
              <div className="flex items-center gap-2">
                {hasActiveExpressionOverride && (
                  <button
                    type="button"
                    onClick={() => {
                      onComboExpressionChange?.(null);
                      onVfxOverrideChange?.({
                        eye: null,
                        head: vfxOverride?.head ?? null,
                        forceBlushPout: false,
                      });
                    }}
                    className="text-[11px] font-medium text-[var(--neeko-accent)] hover:underline"
                  >
                    恢复自然
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setMobileExprOpen(false)}
                  aria-label="收起快捷表情"
                  className="neeko-btn-ghost neeko-tap inline-flex h-6 w-6 items-center justify-center rounded-full"
                >
                  <IconClose size={13} />
                </button>
              </div>
            </div>

            {onVfxOverrideChange && (
              <div className="grid grid-cols-4 gap-1">
                {QUICK_EXPRESSIONS.map((preset) => {
                  const active = isExpressionPresetActive(vfxOverride, preset.value);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        onVfxOverrideChange({
                          ...preset.value,
                          head: vfxOverride?.head ?? null,
                        })
                      }
                      className={`neeko-option neeko-tap rounded-[11px] px-1.5 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                        active ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}

            {onComboExpressionChange && (
              <>
                <div className="neeko-divider-h" />
                <div
                  className="neeko-drawer-scroll grid max-h-[184px] grid-cols-3 gap-1 overflow-y-auto pr-0.5"
                  style={{ overscrollBehavior: 'contain' }}
                >
                  {COMBO_EXPRESSIONS.map((combo) => {
                    const active = activeComboExpressionId === combo.id;
                    return (
                      <button
                        key={combo.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => onComboExpressionChange(active ? null : combo.id)}
                        className={`neeko-option neeko-tap truncate rounded-[10px] px-2 py-1.5 text-[11px] font-medium ${
                          active ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                        }`}
                      >
                        {combo.label}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Mobile Live2D Compact Framing, Expression & Set Strip (hides cleanly when Chat or Sheet opens) */}
      {!zenMode && !mobileStripHidden && (
        <div
          style={{ bottom: 'calc(var(--neeko-hud-height, 5.25rem) + 0.65rem)' }}
          className="neeko-enter-fade pointer-events-none fixed inset-x-[var(--neeko-edge-x)] z-10 flex justify-center lg:hidden"
        >
          <div className="neeko-glass pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-full p-1">
            <div role="toolbar" aria-label="Live2D 镜头" className="flex shrink-0 items-center gap-0.5">
              {CAMERA_PRESETS.map((preset) => {
                const selected = cameraPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCameraPreset(preset.id)}
                    className={`neeko-option rounded-full px-2.5 py-1.5 text-[11px] font-medium whitespace-nowrap ${
                      selected ? 'neeko-btn-accent' : 'neeko-btn-ghost'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            {onAssetSetChange && live2dSets.length > 0 && (
              <>
                <span className="neeko-divider-v mx-0.5 h-3.5 shrink-0" aria-hidden="true" />
                <div
                  role="toolbar"
                  aria-label="Live2D 立绘版本"
                  className="flex shrink-0 items-center gap-0.5"
                >
                  {live2dSets.map((set) => {
                    const selected = assetSetId === set.id;
                    return (
                      <button
                        key={set.id}
                        type="button"
                        aria-pressed={selected}
                        aria-label={`切换为 ${set.label} 立绘`}
                        onClick={() => onAssetSetChange(set.id)}
                        className={`neeko-option rounded-full px-2 py-1.5 font-mono text-[11px] font-semibold whitespace-nowrap ${
                          selected
                            ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]'
                            : 'neeko-btn-ghost'
                        }`}
                      >
                        {set.shortCode}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            {(onVfxOverrideChange || onComboExpressionChange) && (
              <>
                <span className="neeko-divider-v mx-0.5 h-3.5 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  aria-expanded={mobileExprOpen}
                  aria-label="快捷切换 Live2D 表情"
                  title="快捷切换 Live2D 表情（含 29 种组合表情）"
                  onClick={() => setMobileExprOpen((prev) => !prev)}
                  className={`neeko-option neeko-tap inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap ${
                    mobileExprOpen || hasActiveExpressionOverride
                      ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]'
                      : 'neeko-btn-ghost'
                  }`}
                >
                  <IconSmile size={13} />
                  <span>表情</span>
                </button>
              </>
            )}
            <span className="neeko-divider-v mx-0.5 h-3.5 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={() => handleQuickPoke('head')}
              aria-label="摸摸 Neeko 的头"
              title="摸摸 Neeko 的头"
              className="neeko-btn-ghost neeko-option inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
            >
              <IconHand size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Loading veil */}
      {!ready && !errorMsg && (
        <div
          className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-4 backdrop-blur-sm"
          style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
        >
          <div className="neeko-glass-strong flex w-full max-w-xs flex-col items-center gap-3 rounded-[22px] px-5 py-4">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--neeko-ink)]">
              <span className="neeko-spinner text-[var(--neeko-accent)]" aria-hidden="true" />
              <span>正在展开 Live2D 二次元舞台</span>
              <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-accent)]">
                {progress.loaded}/{progress.total || '…'}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Live2D 纹理加载进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="h-1 w-full overflow-hidden rounded-full bg-[var(--neeko-slider-track)]"
            >
              <div
                className="h-full rounded-full bg-[var(--neeko-accent)] transition-[width] duration-200"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* WebGL2 context-lost recovery veil */}
      {contextLost && !errorMsg && (
        <div
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center px-4 backdrop-blur-sm"
          style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
        >
          <div className="neeko-glass-strong flex items-center gap-2.5 rounded-full px-4 py-2.5 text-xs font-medium text-[var(--neeko-warn)]">
            <span className="neeko-spinner" aria-hidden="true" />
            <span>正在恢复 2D 渲染上下文…</span>
          </div>
        </div>
      )}

      {/* Error fallback */}
      {errorMsg && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center p-4 backdrop-blur-sm"
          style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
        >
          <div
            role="alert"
            className="neeko-glass-strong max-w-sm space-y-3 rounded-[24px] px-6 py-5 text-center"
          >
            <div className="text-sm font-semibold text-[var(--neeko-danger)]">
              Live2D 资源未加载
            </div>
            <div className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
              {errorMsg}
            </div>
            {onFallbackTo3D && (
              <button
                type="button"
                onClick={onFallbackTo3D}
                className="neeko-btn-accent neeko-tap mt-1 rounded-full px-5 py-2 text-xs font-semibold"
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
