import type { LlmModelHealth, LlmModelSelectionState } from '@neeko/protocol';
import { useEffect, useRef, useState } from 'react';
import type {
  AssetAvailability,
  Live2DSetCatalogEntry,
  LocalVrmEntry,
  VrmCatalogEntry,
} from '../catalog/asset-catalog.js';
import type { ClientBodyMode } from '../storage/preferences.js';
import {
  IconCheck,
  IconChevronDown,
  IconCube3D,
  IconPortrait2D,
  IconRefresh,
  IconSliders,
  IconSparkles,
} from '../ui/icons.js';

type ModelPopoverTab = ClientBodyMode | 'llm';

export interface ActiveModelDisplayInput {
  readonly bodyMode: ClientBodyMode;
  readonly activeModelPreset: 'sample' | 'neeko';
  readonly activeVrmModelId: string;
  readonly activeLocalVrmId: string | null;
  readonly vrmCatalog: readonly VrmCatalogEntry[];
  readonly localVrmEntries: readonly LocalVrmEntry[];
  readonly live2dSets: readonly Live2DSetCatalogEntry[];
  readonly activeLive2DSetId: string;
}

export interface ActiveModelDisplay {
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly modeLabel: string;
}

export function stripDefaultSuffix(label: string): string {
  return label.replace(/（默认）|\(默认\)/g, '').trim();
}

export function resolveActiveModelDisplay(
  input: ActiveModelDisplayInput,
): ActiveModelDisplay {
  if (input.bodyMode === 'live2d') {
    const activeSet =
      input.live2dSets.find((item) => item.id === input.activeLive2DSetId) ??
      input.live2dSets[0];
    if (activeSet) {
      return {
        shortLabel: stripDefaultSuffix(activeSet.label || activeSet.shortCode),
        fullLabel: activeSet.label,
        modeLabel: '2D 立绘',
      };
    }
    return {
      shortLabel: input.activeLive2DSetId,
      fullLabel: input.activeLive2DSetId,
      modeLabel: '2D 立绘',
    };
  }

  if (input.activeLocalVrmId) {
    const local = input.localVrmEntries.find((item) => item.id === input.activeLocalVrmId);
    if (local) {
      return {
        shortLabel: local.label,
        fullLabel: `${local.label}（本地导入）`,
        modeLabel: '3D 本地',
      };
    }
  }

  if (input.activeModelPreset === 'sample') {
    return {
      shortLabel: '标准样模',
      fullLabel: '标准样模 (sample_anime.vrm)',
      modeLabel: '3D 样模',
    };
  }

  const catalogMatch = input.vrmCatalog.find((item) => item.id === input.activeVrmModelId);
  if (catalogMatch) {
    return {
      shortLabel: stripDefaultSuffix(catalogMatch.shortLabel || catalogMatch.label),
      fullLabel: catalogMatch.label,
      modeLabel: '3D 角色',
    };
  }

  return {
    shortLabel: input.activeVrmModelId || '3D 模型',
    fullLabel: input.activeVrmModelId || '3D 模型',
    modeLabel: '3D 角色',
  };
}

export interface ModelSwitcherPopoverProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly bodyMode: ClientBodyMode;
  readonly vrmCatalog: readonly VrmCatalogEntry[];
  readonly activeVrmModelId: string;
  readonly activeModelPreset: 'sample' | 'neeko';
  readonly vrmAvailability: Readonly<Record<string, AssetAvailability>>;
  readonly localVrmEntries: readonly LocalVrmEntry[];
  readonly activeLocalVrmId: string | null;
  readonly live2dSets: readonly Live2DSetCatalogEntry[];
  readonly activeLive2DSetId: string;
  readonly modelSwitching: boolean;
  readonly onSelectVrmCatalogEntry: (entry: VrmCatalogEntry) => void;
  readonly onSelectLocalVrm: (entry: LocalVrmEntry) => void;
  readonly onSwitchToSample: () => void;
  readonly onSelectLive2DSet: (setId: string) => void;
  readonly onRefreshCatalogs: () => void;
  readonly onOpenStudioModelsTab: () => void;
  readonly isOnline?: boolean;
  readonly llmState?: LlmModelSelectionState | null;
  readonly llmLoading?: boolean;
  readonly llmSwitching?: boolean;
  readonly onSelectLlmModel?: (model: string | null) => void;
  readonly onRefreshLlmModels?: () => void;
}

function LlmHealthBadge({ status }: { readonly status: LlmModelHealth }) {
  if (status === 'healthy') {
    return (
      <span className="shrink-0 rounded-full bg-[var(--neeko-live-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-live)]">
        可用
      </span>
    );
  }
  if (status === 'cooldown') {
    return (
      <span className="shrink-0 rounded-full bg-[var(--neeko-warn-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-warn)]">
        冷却
      </span>
    );
  }
  if (status === 'exhausted') {
    return (
      <span className="shrink-0 rounded-full bg-[var(--neeko-danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-danger)]">
        耗尽
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded-full bg-[var(--neeko-surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-ink-faint)]">
      停用
    </span>
  );
}

function AvailabilityBadge({ state }: { readonly state: AssetAvailability | undefined }) {
  if (state === 'available') {
    return (
      <span className="shrink-0 rounded-full bg-[var(--neeko-live-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-live)]">
        已就绪
      </span>
    );
  }
  if (state === 'missing') {
    return (
      <span className="shrink-0 rounded-full bg-[var(--neeko-danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--neeko-danger)]">
        未下载
      </span>
    );
  }
  return null;
}

/**
 * Compact main-screen button + glassmorphic popover list for viewing and switching
 * the active character model (3D VRM catalog / local imports / sample, and 2D Live2D sets).
 */
export function ModelSwitcherPopover({
  open,
  onToggle,
  onClose,
  bodyMode,
  vrmCatalog,
  activeVrmModelId,
  activeModelPreset,
  vrmAvailability,
  localVrmEntries,
  activeLocalVrmId,
  live2dSets,
  activeLive2DSetId,
  modelSwitching,
  onSelectVrmCatalogEntry,
  onSelectLocalVrm,
  onSwitchToSample,
  onSelectLive2DSet,
  onRefreshCatalogs,
  onOpenStudioModelsTab,
  isOnline = false,
  llmState = null,
  llmLoading = false,
  llmSwitching = false,
  onSelectLlmModel,
  onRefreshLlmModels,
}: ModelSwitcherPopoverProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<ModelPopoverTab>(bodyMode);

  useEffect(() => {
    if (open) {
      setViewMode(bodyMode);
    }
  }, [open, bodyMode]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target;
      if (target instanceof Node && containerRef.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose]);

  const active = resolveActiveModelDisplay({
    bodyMode,
    activeModelPreset,
    activeVrmModelId,
    activeLocalVrmId,
    vrmCatalog,
    localVrmEntries,
    live2dSets,
    activeLive2DSetId,
  });

  const isSampleActive =
    bodyMode === 'vrm3d' && !activeLocalVrmId && activeModelPreset === 'sample';
  const catalogEntries = vrmCatalog.filter((entry) => entry.id !== 'sample');
  const sampleEntry = vrmCatalog.find((entry) => entry.id === 'sample');
  const total3dCount = catalogEntries.length + localVrmEntries.length + 1;

  return (
    <div ref={containerRef} className="pointer-events-auto relative shrink-0">
      <button
        type="button"
        onClick={onToggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`查看或切换模型，当前：${active.modeLabel} ${active.fullLabel}`}
        title={`当前模型：${active.fullLabel}（点击查看与切换）`}
        className={`neeko-glass neeko-option neeko-tap flex h-10 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium transition-colors sm:px-3 lg:h-9 ${
          open
            ? 'border-[var(--neeko-accent)] text-[var(--neeko-accent)]'
            : 'text-[var(--neeko-ink)]'
        }`}
      >
        <span className="inline-flex shrink-0">
          {modelSwitching ? (
            <span
              className="h-3.5 w-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent"
              aria-hidden="true"
            />
          ) : bodyMode === 'live2d' ? (
            <IconPortrait2D size={14} />
          ) : (
            <IconCube3D size={14} />
          )}
        </span>
        <span className="hidden max-w-[132px] truncate sm:inline">
          {active.shortLabel}
        </span>
        <IconChevronDown
          size={13}
          className={`shrink-0 opacity-70 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="查看与切换角色模型"
          className="neeko-glass-strong neeko-enter-pop fixed top-[calc(var(--neeko-edge-top)+3rem)] right-[var(--neeko-edge-x)] z-40 w-[min(312px,calc(100vw-2*var(--neeko-edge-x)))] rounded-[20px] p-2.5 shadow-xl lg:absolute lg:top-full lg:right-0 lg:mt-2 lg:w-[312px]"
        >
          {/* Current model summary */}
          <div className="mb-2 flex items-center justify-between gap-2 px-1.5">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-faint)] uppercase">
                {viewMode === 'llm'
                  ? `AI 大脑 · ${llmState?.selectedModel ? '已偏好' : '自动择优'}`
                  : `当前模型 · ${active.modeLabel}`}
              </p>
              <p className="truncate text-xs font-semibold text-[var(--neeko-ink)]">
                {viewMode === 'llm'
                  ? isOnline
                    ? (llmState?.activeModel ?? (llmLoading ? '读取中…' : '暂无可用模型'))
                    : '离线预览中'
                  : active.fullLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (viewMode === 'llm') {
                  onRefreshLlmModels?.();
                } else {
                  onRefreshCatalogs();
                }
              }}
              aria-label={viewMode === 'llm' ? '刷新 AI 模型状态' : '刷新模型目录'}
              title={viewMode === 'llm' ? '刷新 AI 模型可用状态' : '重新检测可用模型'}
              className="neeko-btn-ghost neeko-option inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
            >
              <IconRefresh size={13} className={viewMode === 'llm' && llmLoading ? 'animate-spin' : ''} />
            </button>
          </div>

          {/* 3D / 2D / AI Brain segmented switch */}
          <div
            role="tablist"
            aria-label="模型类型"
            className="mb-2 grid grid-cols-3 gap-1 rounded-full bg-[var(--neeko-surface-subtle)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'vrm3d'}
              onClick={() => setViewMode('vrm3d')}
              className={`neeko-option inline-flex h-7 items-center justify-center gap-1 rounded-full text-[11px] font-medium transition-colors ${
                viewMode === 'vrm3d'
                  ? 'bg-[var(--neeko-surface-strong)] text-[var(--neeko-ink)] shadow-xs'
                  : 'text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]'
              }`}
            >
              <IconCube3D size={12} />
              <span>3D</span>
              <span className="text-[10px] opacity-65">{total3dCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'live2d'}
              onClick={() => setViewMode('live2d')}
              className={`neeko-option inline-flex h-7 items-center justify-center gap-1 rounded-full text-[11px] font-medium transition-colors ${
                viewMode === 'live2d'
                  ? 'bg-[var(--neeko-surface-strong)] text-[var(--neeko-ink)] shadow-xs'
                  : 'text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]'
              }`}
            >
              <IconPortrait2D size={12} />
              <span>2D</span>
              <span className="text-[10px] opacity-65">{live2dSets.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'llm'}
              onClick={() => {
                setViewMode('llm');
                if (isOnline && !llmState && !llmLoading) {
                  onRefreshLlmModels?.();
                }
              }}
              className={`neeko-option inline-flex h-7 items-center justify-center gap-1 rounded-full text-[11px] font-medium transition-colors ${
                viewMode === 'llm'
                  ? 'bg-[var(--neeko-surface-strong)] text-[var(--neeko-ink)] shadow-xs'
                  : 'text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]'
              }`}
            >
              <IconSparkles size={12} />
              <span>AI 大脑</span>
            </button>
          </div>

          {/* Scrollable model list */}
          <div className="max-h-[min(52dvh,300px)] space-y-1 overflow-y-auto pr-0.5">
            {viewMode === 'llm' ? (
              !isOnline ? (
                <div className="rounded-2xl border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] px-3 py-4 text-center">
                  <p className="text-xs font-medium text-[var(--neeko-ink-secondary)]">
                    当前为离线预览模式
                  </p>
                  <p className="mt-1 text-[10px] leading-relaxed text-[var(--neeko-ink-faint)]">
                    连接 Neeko 大脑后，可查看当前生效模型并切换偏好。
                  </p>
                </div>
              ) : llmLoading && !llmState ? (
                <div className="rounded-2xl px-3 py-4 text-center text-xs text-[var(--neeko-ink-muted)]">
                  正在读取可用模型…
                </div>
              ) : !llmState ? (
                <div className="rounded-2xl border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] px-3 py-4 text-center">
                  <p className="text-xs text-[var(--neeko-ink-secondary)]">
                    暂未获取到模型状态
                  </p>
                  <button
                    type="button"
                    onClick={() => onRefreshLlmModels?.()}
                    className="neeko-btn-ghost mt-2 rounded-full px-3 py-1 text-[11px] font-medium"
                  >
                    重试
                  </button>
                </div>
              ) : (
                <>
                  {llmState.fallbackActive && llmState.selectedModel && (
                    <div
                      role="status"
                      className="mb-1.5 rounded-2xl border border-[var(--neeko-warn-border)] bg-[var(--neeko-warn-soft)] px-3 py-2 text-[11px] leading-snug text-[var(--neeko-warn)]"
                    >
                      偏好模型 <span className="font-semibold">{llmState.selectedModel}</span> 暂不可用，已自动回退至{' '}
                      <span className="font-semibold">{llmState.activeModel ?? '无可用模型'}</span>
                    </div>
                  )}

                  {llmState.poolEnabled && (
                    <button
                      type="button"
                      disabled={llmSwitching}
                      aria-pressed={llmState.selectedModel === null}
                      onClick={() => onSelectLlmModel?.(null)}
                      className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors disabled:opacity-55 ${
                        llmState.selectedModel === null
                          ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                          : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">
                          自动（Auto）
                        </span>
                        <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                          按优先级自动选用健康模型并容灾切换
                        </p>
                      </div>
                      {llmState.selectedModel === null && (
                        <IconCheck size={14} className="shrink-0 text-[var(--neeko-accent)]" />
                      )}
                    </button>
                  )}

                  {llmState.models.length > 0 && (
                    <div className="pt-1">
                      <p className="mb-1 px-2 text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-faint)] uppercase">
                        {llmState.poolEnabled ? '偏好模型（不可用时自动回退）' : '当前固定模型'}
                      </p>
                      <div className="space-y-1">
                        {llmState.models.map((item) => {
                          const isSelected = llmState.poolEnabled
                            ? llmState.selectedModel === item.id
                            : llmState.activeModel === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={!llmState.poolEnabled || llmSwitching}
                              aria-pressed={isSelected}
                              onClick={() => {
                                if (!llmState.poolEnabled) return;
                                onSelectLlmModel?.(item.id);
                              }}
                              className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors disabled:opacity-70 ${
                                isSelected
                                  ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                                  : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-xs font-medium">
                                    {item.id}
                                  </span>
                                  <LlmHealthBadge status={item.status} />
                                </div>
                                <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                                  {item.provider}
                                  {llmState.activeModel === item.id ? ' · 当前生效' : ''}
                                </p>
                              </div>
                              {isSelected && (
                                <IconCheck
                                  size={14}
                                  className="shrink-0 text-[var(--neeko-accent)]"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {!llmState.poolEnabled && (
                    <p className="px-2 pt-2 text-[10px] text-[var(--neeko-ink-faint)]">
                      服务端未启用多模型池，当前仅支持查看。
                    </p>
                  )}
                </>
              )
            ) : viewMode === 'vrm3d' ? (
              <>
                {catalogEntries.map((entry) => {
                  const isActive =
                    bodyMode === 'vrm3d' &&
                    !activeLocalVrmId &&
                    activeModelPreset === 'neeko' &&
                    activeVrmModelId === entry.id;
                  const availability = vrmAvailability[entry.id];
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={modelSwitching}
                      aria-pressed={isActive}
                      onClick={() => {
                        onSelectVrmCatalogEntry(entry);
                        onClose();
                      }}
                      className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors disabled:opacity-55 ${
                        isActive
                          ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                          : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">
                            {stripDefaultSuffix(entry.shortLabel || entry.label)}
                          </span>
                          <AvailabilityBadge state={availability} />
                        </div>
                        <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                          {entry.filename}
                          {entry.sizeMb !== null ? ` · ${entry.sizeMb.toFixed(1)} MB` : ''}
                        </p>
                      </div>
                      {isActive && (
                        <IconCheck size={14} className="shrink-0 text-[var(--neeko-accent)]" />
                      )}
                    </button>
                  );
                })}

                {localVrmEntries.length > 0 && (
                  <div className="pt-1.5">
                    <p className="mb-1 px-2 text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-faint)] uppercase">
                      本地导入
                    </p>
                    <div className="space-y-1">
                      {localVrmEntries.map((entry) => {
                        const isActive =
                          bodyMode === 'vrm3d' && activeLocalVrmId === entry.id;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={modelSwitching}
                            aria-pressed={isActive}
                            onClick={() => {
                              onSelectLocalVrm(entry);
                              onClose();
                            }}
                            className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors disabled:opacity-55 ${
                              isActive
                                ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                                : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium">
                                {entry.label}
                              </span>
                              <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                                本地 .vrm · {entry.sizeMb.toFixed(1)} MB
                              </p>
                            </div>
                            {isActive && (
                              <IconCheck
                                size={14}
                                className="shrink-0 text-[var(--neeko-accent)]"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="pt-1.5">
                  <p className="mb-1 px-2 text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-faint)] uppercase">
                    内置兜底
                  </p>
                  <button
                    type="button"
                    disabled={modelSwitching}
                    aria-pressed={isSampleActive}
                    onClick={() => {
                      onSwitchToSample();
                      onClose();
                    }}
                    className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors disabled:opacity-55 ${
                      isSampleActive
                        ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                        : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="block truncate text-xs font-medium">标准样模</span>
                        <AvailabilityBadge
                          state={sampleEntry ? vrmAvailability[sampleEntry.id] : undefined}
                        />
                      </div>
                      <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                        {sampleEntry?.filename ?? 'sample_anime.vrm'}
                      </p>
                    </div>
                    {isSampleActive && (
                      <IconCheck size={14} className="shrink-0 text-[var(--neeko-accent)]" />
                    )}
                  </button>
                </div>
              </>
            ) : (
              live2dSets.map((set) => {
                const isActive = bodyMode === 'live2d' && activeLive2DSetId === set.id;
                return (
                  <button
                    key={set.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => {
                      onSelectLive2DSet(set.id);
                      onClose();
                    }}
                    className={`neeko-option flex w-full items-center justify-between gap-2 rounded-2xl border px-3 py-2 text-left transition-colors ${
                      isActive
                        ? 'border-[var(--neeko-accent)] bg-[var(--neeko-accent-soft)] text-[var(--neeko-ink)]'
                        : 'border-transparent hover:bg-[var(--neeko-surface-hover)] text-[var(--neeko-ink)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">
                        {set.label}
                      </span>
                      <p className="truncate text-[10px] text-[var(--neeko-ink-faint)]">
                        {set.shortCode} · {set.character}
                      </p>
                    </div>
                    {isActive && (
                      <IconCheck size={14} className="shrink-0 text-[var(--neeko-accent)]" />
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Footer link to full studio appearance tab */}
          <div className="mt-2 border-t border-[var(--neeko-border)] pt-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenStudioModelsTab();
              }}
              className="neeko-btn-ghost neeko-option flex w-full items-center justify-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-medium"
            >
              <IconSliders size={13} />
              <span>导入本地 .vrm 与外观精调</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
