import type {
  AvatarCommand,
  CameraDirectorMode,
  EmotionMomentType,
  EmotionState,
  MemorySummary,
  RoomNeonTheme,
  RoomQualityTier,
  RoomWeatherCondition,
  SimulationScenario,
  VoiceBodyOutfit,
} from '@neeko/protocol';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent as ReactUIEvent,
} from 'react';
import type { VoiceSessionUiState } from '../audio/voice-session-controller.js';
import { CHOREOGRAPHY_PRESETS } from '../engine/choreography-engine.js';
import {
  DEFAULT_LOOKDEV_QA_STATE,
  LOOKDEV_LIGHTING_MATRIX,
  type LookDevFovPreset,
  type LookDevLightingPreset,
  type LookDevQaState,
  type LookDevToneMappingMode,
  type LookDevViewMode,
} from '../engine/lookdev-qa.js';
import { MOMENT_PRESETS } from '../engine/moment-presets.js';
import {
  DEFAULT_OFF_DUTY_OUTFIT,
  DEFAULT_WORK_OUTFIT,
  VOWEL_VISEMES,
  type BaseMotionSlot,
  type ChoreographyPresetId,
  type CreatorTab,
  type LookTuning,
  type OutfitNodeId,
  type OutfitVisibilityMap,
  type VfxEyeExpression,
  type VfxHeadExpression,
  type VfxOverrideState,
  type VowelViseme,
} from '../engine/types.js';
import type { ConnectionMode } from '../live/connection-machine.js';
import type { ClientRenderingProfileId } from '../scene/scene-bridge.js';
import type { LoadedVrmAsset } from '../scene/vrm-loader.js';
import {
  rangeFillStyle,
  useEscapeToClose,
  useFocusReturn,
  useHoldGesture,
} from '../ui/continuity.js';

export interface CreatorDrawerCapabilities {
  readonly is2D: boolean;
  readonly show3DCameraDirector: boolean;
  readonly show3DLookSliders: boolean;
  readonly show3DOutfitAndMotion: boolean;
  readonly show3DEnvironmentControls: boolean;
  readonly show3DLookDevQa: boolean;
  readonly show3DVrmUpload: boolean;
  readonly show3DQualityAndFps: boolean;
  readonly show2DLive2DControls: boolean;
  readonly showSharedCharacterSet: boolean;
  readonly showSharedEyeVfx: boolean;
}

export function getCreatorDrawerCapabilities(
  bodyMode: 'vrm3d' | 'live2d',
): CreatorDrawerCapabilities {
  const is2D = bodyMode === 'live2d';
  return {
    is2D,
    show3DCameraDirector: !is2D,
    show3DLookSliders: !is2D,
    show3DOutfitAndMotion: !is2D,
    show3DEnvironmentControls: !is2D,
    show3DLookDevQa: !is2D,
    show3DVrmUpload: !is2D,
    show3DQualityAndFps: !is2D,
    show2DLive2DControls: is2D,
    showSharedCharacterSet: true,
    showSharedEyeVfx: true,
  };
}

interface CreatorDrawerProps {
  open: boolean;
  exiting?: boolean;
  micPending?: boolean;
  bodyMode?: 'vrm3d' | 'live2d';
  onBodyModeChange?: (mode: 'vrm3d' | 'live2d') => void;
  activeTab: CreatorTab;
  onTabChange: (tab: CreatorTab) => void;
  onClose: () => void;

  connectionMode: ConnectionMode;
  memorySummary: MemorySummary | null;
  simulatingScenario: SimulationScenario | null;
  onSimulateScenario: (scenario: SimulationScenario) => void;
  onOpenDeskBrief?: () => void;

  emotionState: EmotionState;
  avatarCommand: AvatarCommand;
  onTriggerMoment: (type: EmotionMomentType) => void;
  onFastForwardDecay: () => void;
  onResetEmotion: () => void;

  cameraMode: CameraDirectorMode;
  onCameraModeChange: (mode: CameraDirectorMode) => void;
  lookTuning: LookTuning;
  onLookTuningChange: (next: LookTuning) => void;
  onResetLookTuning: () => void;

  simulatedSpeech: boolean;
  onSimulatedSpeechChange: (enabled: boolean) => void;
  micActive: boolean;
  onToggleMic: () => void;
  activeManualViseme: VowelViseme | null;
  onManualVisemeChange: (viseme: VowelViseme | null) => void;
  outfit?: VoiceBodyOutfit;
  onOutfitChange?: (outfit: VoiceBodyOutfit) => void;
  voiceState?: VoiceSessionUiState;

  vrmAsset: LoadedVrmAsset | null;
  vrmLoading: boolean;
  live2dSetId?: 'v3' | 'classic-v2';
  onLive2DSetChange?: (id: 'v3' | 'classic-v2') => void;
  onCharacterSetChange?: (preset: 'v3' | 'classic') => void;
  neekoModelId?: 'v3' | 'g7';
  neekoModelAvailability?: Readonly<Record<'v3' | 'g7', 'unknown' | 'available' | 'missing'>>;
  onNeekoModelChange?: (id: 'v3' | 'g7') => void;
  onPickVrmFile: (file: File) => void;
  onResetToPlaceholder: () => void;

  showTelemetry: boolean;
  onShowTelemetryChange: (visible: boolean) => void;
  force30fps: boolean;
  onForce30fpsChange: (forced: boolean) => void;
  qualityTier: RoomQualityTier;
  onQualityTierChange: (tier: RoomQualityTier) => void;
  neonTheme: RoomNeonTheme;
  onNeonThemeChange: (theme: RoomNeonTheme) => void;
  weatherOverride: RoomWeatherCondition | null;
  onWeatherOverrideChange: (weather: RoomWeatherCondition | null) => void;

  outfitVisibility?: OutfitVisibilityMap;
  onOutfitVisibilityChange?: (next: OutfitVisibilityMap) => void;
  badgeThinkingPulse?: boolean;
  onBadgeThinkingPulseChange?: (enabled: boolean) => void;
  vfxOverride?: VfxOverrideState;
  onVfxOverrideChange?: (next: VfxOverrideState) => void;
  activeMotionSlot?: BaseMotionSlot;
  onMotionSlotChange?: (slot: BaseMotionSlot) => void;
  stageDanceOptions?: ReadonlyArray<{ id: string; label: string }>;
  activeStageDance?: string | null;
  onStageDanceChange?: (clipName: string | null) => void;
  activeChoreography?: ChoreographyPresetId | null;
  onTriggerChoreography?: (id: ChoreographyPresetId) => void;
  onStopChoreography?: () => void;
  lookDevQa?: LookDevQaState;
  onLookDevQaChange?: (next: LookDevQaState) => void;
  onResetLookDevQa?: () => void;
  renderingProfileId?: ClientRenderingProfileId;
  onRenderingProfileChange?: (next: ClientRenderingProfileId) => void;
}

const TABS: readonly { id: CreatorTab; label: string }[] = [
  { id: 'emotion', label: '情绪' },
  { id: 'simulate', label: '模拟' },
  { id: 'look', label: '外观' },
  { id: 'voice', label: '口型' },
  { id: 'perf', label: '性能' },
];

const SIMULATION_SCENARIOS: ReadonlyArray<{
  readonly id: SimulationScenario;
  readonly label: string;
  readonly hint: string;
  readonly accentClass: string;
}> = [
  {
    id: 'important_email',
    label: '重要邮件 + 审批',
    hint: '琥珀呼吸灯 · 生成发信审批卡',
    accentClass: 'bg-amber-400',
  },
  {
    id: 'github_ci_failed',
    label: 'GitHub CI 告警',
    hint: '显示器红闪 · 生成合 PR 审批卡',
    accentClass: 'bg-rose-400',
  },
  {
    id: 'late_night_commit',
    label: '凌晨 2 点 Commit',
    hint: '深夜书桌暖灯 · 持久情绪落盘',
    accentClass: 'bg-indigo-400',
  },
  {
    id: 'nightly_dreaming',
    label: '夜间 Dreaming',
    hint: '柔蓝待机 · 写观察日记与索引',
    accentClass: 'bg-sky-400',
  },
  {
    id: 'proactive_call',
    label: 'Neeko 主动来电',
    hint: '跳过冷却 · 弹出磨砂来电条',
    accentClass: 'bg-emerald-400',
  },
  {
    id: 'prompt_injection',
    label: '提示词注入拦截',
    hint: 'Untrusted 扫描 · 硬阻断写操作',
    accentClass: 'bg-red-500',
  },
];

const CAMERA_DIRECTOR_ITEMS: readonly { id: CameraDirectorMode; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'wide', label: '全景' },
  { id: 'desk', label: '工位' },
  { id: 'follow', label: '跟随' },
  { id: 'free_orbit', label: '自由' },
];

const NEON_THEME_ITEMS: readonly { id: RoomNeonTheme; label: string }[] = [
  { id: 'cream_daily', label: '奶油日常' },
  { id: 'sakura_glow', label: '樱粉微醺' },
  { id: 'ice_focus', label: '冰蓝专注' },
  { id: 'party_pulse', label: '派对律动' },
];

const WEATHER_OVERRIDE_ITEMS: readonly { id: RoomWeatherCondition | null; label: string }[] = [
  { id: null, label: '真实同步' },
  { id: 'clear', label: '晴朗' },
  { id: 'rain', label: '细雨' },
  { id: 'snow', label: '飘雪' },
  { id: 'storm', label: '雷夜' },
];

const QUALITY_TIER_ITEMS: readonly { id: RoomQualityTier; label: string; hint: string }[] = [
  { id: 'eco', label: 'Eco', hint: 'dpr≤1.25 · 30fps' },
  { id: 'standard', label: 'Standard', hint: 'dpr≤1.75 · 局部微光' },
  { id: 'ultra', label: 'Ultra', hint: 'dpr≤2.0 · 全粒子' },
];

const OUTFIT_NODE_LABELS: ReadonlyArray<{ id: OutfitNodeId; label: string }> = [
  { id: 'Accessory_Glasses', label: '防蓝光眼镜' },
  { id: 'Accessory_Headphones', label: '电竞耳机' },
  { id: 'Accessory_Hairpin', label: '像素发卡' },
  { id: 'Accessory_InternBadge', label: '极客挂件' },
];

const VFX_EYE_ITEMS: ReadonlyArray<{ id: VfxEyeExpression; label: string }> = [
  { id: 'star_eyes', label: '星星眼' },
  { id: 'dark_eyes', label: '黑化眼' },
  { id: 'spiral_eyes', label: '蚊香眼' },
];

const VFX_HEAD_ITEMS: ReadonlyArray<{ id: VfxHeadExpression; label: string }> = [
  { id: 'vfx_anger', label: '十字青筋' },
  { id: 'vfx_question', label: '立体问号' },
  { id: 'vfx_bulb', label: '灵光灯泡' },
];

const MOTION_PREVIEW_ITEMS: ReadonlyArray<{ id: BaseMotionSlot; label: string }> = [
  { id: 'idle', label: '自动/待机' },
  { id: 'wave', label: '招手' },
  { id: 'stretch', label: '伸懒腰' },
  { id: 'hands_on_hips', label: '叉腰' },
  { id: 'trip_recover', label: '绊倒扶箍' },
  { id: 'peek', label: '探头偷看' },
  { id: 'thinking_chin', label: '托腮思考' },
  { id: 'typing_desk', label: '工位敲码' },
  { id: 'adjust_glasses', label: '推眼镜' },
  { id: 'shy_fidget', label: '害羞晃肩' },
  { id: 'cheer_jump', label: '欢呼雀跃' },
  { id: 'sleepy_nod', label: '犯困点头' },
  { id: 'head_pat_happy', label: '摸头迎合' },
  { id: 'cheek_poke_shy', label: '戳脸害羞' },
  { id: 'eureka_point', label: '灵光指点' },
  { id: 'cat_ear_pose', label: '猫爪营业' },
];

function MoodBar({
  label,
  value,
  min,
  max,
  colorClass,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  colorClass: string;
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <span className="min-w-0 text-slate-300">{label}</span>
        <span className="min-w-[2.25rem] shrink-0 text-right font-mono text-slate-200 tabular-nums">
          {value.toFixed(2)}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full w-full origin-left rounded-full transition-transform duration-300 ease-out ${colorClass}`}
          style={{ transform: `scaleX(${pct / 100})` }}
        />
      </div>
    </div>
  );
}

function HoldVowelButton({
  vowel,
  active,
  enabled,
  onManualVisemeChange,
}: {
  vowel: VowelViseme;
  active: boolean;
  enabled: boolean;
  onManualVisemeChange: (viseme: VowelViseme | null) => void;
}) {
  const { holding, bindings } = useHoldGesture<HTMLButtonElement>(
    () => onManualVisemeChange(vowel),
    () => onManualVisemeChange(null),
    { enabled },
  );
  const pressed = active || holding;
  return (
    <button
      type="button"
      {...bindings}
      aria-pressed={pressed}
      aria-label={`按住发 ${vowel.toUpperCase()} 音`}
      className={`neeko-hold neeko-option neeko-tap flex items-center justify-center rounded-xl border py-2 font-mono text-xs font-semibold uppercase ${
        pressed
          ? 'border-pink-300 bg-pink-500/40 text-white'
          : 'border-white/12 bg-white/8 text-slate-200 hover:bg-white/12'
      }`}
    >
      {vowel}
    </button>
  );
}

/**
 * Half-height frosted Bottom Sheet Creator Drawer (~44dvh).
 * - Enters/exits continuously; unmounts after the exit animation so `backdrop-filter` costs 0 GPU on iOS idle.
 * - Blocks pointer propagation to the 3D canvas and uses `overscroll-behavior: contain`.
 * - Guarantees 5-vowel test buttons always release on pointerup/cancel/lost-capture/blur/tab-switch/close.
 */
export function CreatorDrawer({
  open,
  exiting = false,
  micPending = false,
  bodyMode = 'vrm3d',
  onBodyModeChange,
  activeTab,
  onTabChange,
  onClose,
  connectionMode,
  memorySummary,
  simulatingScenario,
  onSimulateScenario,
  onOpenDeskBrief,
  emotionState,
  avatarCommand,
  onTriggerMoment,
  onFastForwardDecay,
  onResetEmotion,
  cameraMode,
  onCameraModeChange,
  lookTuning,
  onLookTuningChange,
  onResetLookTuning,
  simulatedSpeech,
  onSimulatedSpeechChange,
  micActive,
  onToggleMic,
  activeManualViseme,
  onManualVisemeChange,
  outfit = 'work',
  onOutfitChange,
  voiceState,
  vrmAsset,
  vrmLoading,
  live2dSetId = 'v3',
  onLive2DSetChange,
  onCharacterSetChange,
  neekoModelId = 'v3',
  neekoModelAvailability,
  onNeekoModelChange,
  onPickVrmFile,
  onResetToPlaceholder,
  showTelemetry,
  onShowTelemetryChange,
  force30fps,
  onForce30fpsChange,
  qualityTier,
  onQualityTierChange,
  neonTheme,
  onNeonThemeChange,
  weatherOverride,
  onWeatherOverrideChange,
  outfitVisibility,
  onOutfitVisibilityChange,
  badgeThinkingPulse = false,
  onBadgeThinkingPulseChange,
  vfxOverride,
  onVfxOverrideChange,
  activeMotionSlot = 'idle',
  onMotionSlotChange,
  stageDanceOptions = [],
  activeStageDance = null,
  onStageDanceChange,
  activeChoreography = null,
  onTriggerChoreography,
  onStopChoreography,
  lookDevQa = DEFAULT_LOOKDEV_QA_STATE,
  onLookDevQaChange,
  onResetLookDevQa,
  renderingProfileId = 'g7_anime',
  onRenderingProfileChange,
}: CreatorDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<Map<CreatorTab, number>>(new Map());
  const restoringScrollRef = useRef(false);
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [qaOpen, setQaOpen] = useState(false);
  const caps = getCreatorDrawerCapabilities(bodyMode);
  const activeIndex = Math.max(
    0,
    TABS.findIndex((tab) => tab.id === activeTab),
  );

  useEscapeToClose(open, onClose);
  useFocusReturn(open);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Restore each tab's remembered scroll offset after switching (or reopening).
  useLayoutEffect(() => {
    if (!open) return;
    const container = scrollRef.current;
    if (!container) return;
    const target = scrollPositionsRef.current.get(activeTab) ?? 0;
    restoringScrollRef.current = true;
    container.scrollTop = target;
    const frame = window.requestAnimationFrame(() => {
      restoringScrollRef.current = false;
      if (scrollRef.current) {
        scrollPositionsRef.current.set(activeTab, scrollRef.current.scrollTop);
      }
    });
    return () => {
      window.cancelAnimationFrame(frame);
      restoringScrollRef.current = false;
    };
  }, [activeTab, open]);

  // Release any held manual viseme if drawer closes, tab changes, or browser loses focus
  useEffect(() => {
    if (!open || activeTab !== 'voice') {
      onManualVisemeChange(null);
    }
  }, [open, activeTab, onManualVisemeChange]);

  useEffect(() => {
    if (!open) return;
    const clearHeld = () => onManualVisemeChange(null);
    window.addEventListener('blur', clearHeld);
    return () => {
      window.removeEventListener('blur', clearHeld);
      onManualVisemeChange(null);
    };
  }, [open, onManualVisemeChange]);

  if (!open && !exiting) {
    return null;
  }

  const stopCanvasPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const selectTab = (nextTab: CreatorTab) => {
    if (nextTab !== activeTab && scrollRef.current) {
      scrollPositionsRef.current.set(activeTab, scrollRef.current.scrollTop);
    }
    onTabChange(nextTab);
  };

  const handleScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    if (restoringScrollRef.current) return;
    scrollPositionsRef.current.set(activeTab, event.currentTarget.scrollTop);
  };

  const handleTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (activeIndex + 1) % TABS.length;
        break;
      case 'ArrowLeft':
        nextIndex = (activeIndex - 1 + TABS.length) % TABS.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = TABS.length - 1;
        break;
      default:
        return;
    }
    if (nextIndex === null) return;
    const nextTab = TABS[nextIndex];
    if (!nextTab) return;
    event.preventDefault();
    selectTab(nextTab.id);
    tabButtonRefs.current[nextIndex]?.focus({ preventScroll: true });
  };

  const stageDanceSection =
    onStageDanceChange && stageDanceOptions.length > 0 ? (
      <div className="space-y-1.5 rounded-2xl border border-white/10 bg-white/5 p-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
          <span>中央舞台经典舞蹈（`.vmd` 转制）</span>
          {activeStageDance && (
            <button
              type="button"
              onClick={() => onStageDanceChange(null)}
              className="neeko-option neeko-tap inline-flex shrink-0 items-center justify-center rounded-lg px-2 py-0.5 text-[11px] text-rose-300 hover:text-rose-200"
            >
              停止舞台
            </button>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {stageDanceOptions.map((item) => {
            const active = activeStageDance === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => onStageDanceChange(active ? null : item.id)}
                className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                  active
                    ? 'border-fuchsia-300/70 bg-fuchsia-500/30 text-white'
                    : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="造物主调试抽屉"
      aria-hidden={exiting ? true : undefined}
      inert={!open || exiting ? true : undefined}
      className={`neeko-drawer-sheet fixed inset-x-0 bottom-0 z-30 mx-auto flex h-[44dvh] max-h-[430px] min-h-[300px] w-full max-w-3xl flex-col rounded-t-3xl border-t border-white/15 bg-slate-950/76 shadow-2xl neeko-safe-bottom ${
        exiting ? 'neeko-exit-sheet neeko-presence-exit' : 'neeko-enter-sheet'
      }`}
      onPointerDown={stopCanvasPointer}
      onPointerMove={stopCanvasPointer}
      onPointerUp={stopCanvasPointer}
      onPointerCancel={stopCanvasPointer}
    >
      {/* Header & Tabs */}
      <div className="shrink-0 px-4 pt-2.5 pb-2">
        <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-white/25" />
        <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="造物主调试分区"
            className="neeko-tabs min-w-0 flex-1"
            onKeyDown={handleTabListKeyDown}
          >
            <div
              role="presentation"
              className="neeko-tabs-track"
              style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}
            >
              <div
                className="neeko-tabs-thumb"
                style={{
                  width: `${100 / TABS.length}%`,
                  transform: `translateX(${activeIndex * 100}%)`,
                }}
                aria-hidden="true"
              />
              {TABS.map((tab, index) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(node) => {
                      tabButtonRefs.current[index] = node;
                    }}
                    id={`creator-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={active ? `creator-panel-${tab.id}` : undefined}
                    tabIndex={active ? 0 : -1}
                    onClick={() => selectTab(tab.id)}
                    className={`px-1.5 py-1 text-xs font-medium ${
                      active ? 'text-white' : 'text-slate-300'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="收起造物主调试"
            className="neeko-tap neeko-option inline-flex shrink-0 items-center justify-center rounded-xl border border-white/12 bg-white/8 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-white/15 active:bg-white/20"
          >
            收起
          </button>
        </div>
      </div>

      {/* Scrollable Tab Content */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="neeko-drawer-scroll flex-1 overflow-y-auto px-4 pb-3 pt-1"
        style={{ overscrollBehavior: 'contain' }}
      >
        <div
          key={activeTab}
          role="tabpanel"
          id={`creator-panel-${activeTab}`}
          aria-labelledby={`creator-tab-${activeTab}`}
          className="neeko-content-enter"
        >
        {activeTab === 'emotion' && (
          <div className="space-y-3">
            {/* Choreographed Linked Presets */}
            {onTriggerChoreography && (
              <div className="space-y-2 rounded-2xl border border-indigo-300/20 bg-indigo-500/8 p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-indigo-100">情景表演（错峰编排演出）</span>
                  {activeChoreography && onStopChoreography && (
                    <button
                      type="button"
                      onClick={onStopChoreography}
                      className="neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2.5 py-0.5 text-[11px] text-slate-200 hover:bg-white/20"
                    >
                      停止演出
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CHOREOGRAPHY_PRESETS.map((preset, idx) => {
                    const isActive = activeChoreography === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => onTriggerChoreography(preset.id)}
                        className={`neeko-option flex flex-col items-start rounded-xl border px-2.5 py-2 text-left ${
                          idx === 4 ? 'col-span-2' : ''
                        } ${
                          isActive
                            ? 'border-amber-300/75 bg-amber-500/25 text-white shadow-md'
                            : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-1">
                          <span className="text-xs font-semibold">{preset.label}</span>
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: preset.accentHex }}
                          />
                        </div>
                        <span className="mt-0.5 text-[11px] text-slate-300/85">{preset.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {MOMENT_PRESETS.map((preset) => {
                const isActive = emotionState.activeMoment?.type === preset.type;
                return (
                  <button
                    key={preset.type}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onTriggerMoment(preset.type)}
                    className={`neeko-option flex flex-col items-start rounded-2xl border px-3 py-2 text-left ${
                      isActive
                        ? 'border-indigo-300/70 bg-indigo-500/25 text-white shadow-md'
                        : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span className="text-xs font-semibold">{preset.label}</span>
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: preset.accentHex }}
                      />
                    </div>
                    <span className="mt-0.5 text-[11px] text-slate-300/85">
                      {preset.shortTag}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/5 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
                <span className="font-medium text-slate-200">
                  当前状态：{emotionState.activeMoment ? emotionState.activeMoment.type : '基线待机'}
                </span>
                <span className="font-mono text-[11px] text-indigo-200/90 tabular-nums">
                  {avatarCommand.gesture} · {avatarCommand.roomLighting.preset}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2.5 pt-0.5">
                <MoodBar
                  label="愉悦 Valence"
                  value={emotionState.current.valence}
                  min={-1}
                  max={1}
                  colorClass="bg-pink-400"
                />
                <MoodBar
                  label="唤醒 Arousal"
                  value={emotionState.current.arousal}
                  min={0}
                  max={1}
                  colorClass="bg-amber-400"
                />
                <MoodBar
                  label="亲近 Affection"
                  value={emotionState.current.affection}
                  min={0}
                  max={1}
                  colorClass="bg-sky-400"
                />
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onFastForwardDecay}
                className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center rounded-xl border border-white/12 bg-white/8 py-2 text-xs font-medium text-slate-100 hover:bg-white/12 active:bg-white/15"
              >
                时间快进衰减 +15m
              </button>
              <button
                type="button"
                onClick={onResetEmotion}
                className="neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border border-white/12 bg-white/8 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-white/12 active:bg-white/15"
              >
                重置基线
              </button>
            </div>
          </div>
        )}

        {activeTab === 'simulate' && (
          <div className="space-y-3">
            {connectionMode !== 'online' && (
              <div className="rounded-2xl border border-amber-300/30 bg-amber-500/15 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
                当前处于离线预览模式。在仓库根目录运行{' '}
                <code className="rounded bg-black/30 px-1 py-0.5 font-mono text-[10px]">
                  pnpm dev:live
                </code>{' '}
                即可跑通 Gateway → Inbox → Brain → Memory → Outbox 全链路闭环。
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {SIMULATION_SCENARIOS.map((item) => {
                const busy = simulatingScenario === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={simulatingScenario !== null}
                    aria-busy={busy || undefined}
                    onClick={() => onSimulateScenario(item.id)}
                    className={`neeko-option flex flex-col items-start rounded-2xl border border-white/10 bg-white/6 px-3 py-2 text-left text-slate-200 ${
                      busy
                        ? 'neeko-busy'
                        : 'hover:bg-white/10 disabled:opacity-50'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold">
                        {busy && <span className="neeko-spinner" aria-hidden="true" />}
                        <span
                          key={busy ? 'busy' : 'idle'}
                          className={busy ? 'neeko-text-enter' : undefined}
                        >
                          {busy ? '投递中…' : item.label}
                        </span>
                      </span>
                      <span className={`h-2 w-2 shrink-0 rounded-full ${item.accentClass}`} />
                    </div>
                    <span className="mt-0.5 text-[11px] text-slate-300/85">{item.hint}</span>
                  </button>
                );
              })}
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-[11px] text-slate-300">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 font-medium text-slate-100">
                <span>Brain 持久记忆摘要</span>
                <div className="flex items-center gap-2">
                  {onOpenDeskBrief && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenDeskBrief();
                      }}
                      className="neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border border-sky-300/35 bg-sky-500/20 px-2 py-0.5 text-[11px] font-medium text-sky-100 hover:bg-sky-500/30 active:bg-sky-500/35"
                    >
                      查看桌面日记
                    </button>
                  )}
                  <span className="whitespace-nowrap font-mono text-[11px] text-slate-400 tabular-nums">
                    {connectionMode === 'online' ? '已联机同步' : '离线未同步'}
                  </span>
                </div>
              </div>
              {memorySummary ? (
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-white/5 py-1.5">
                    <div className="font-mono text-xs font-semibold text-white tabular-nums">
                      {memorySummary.diaryCount}
                    </div>
                    <div className="text-[11px] text-slate-400">观察日记</div>
                  </div>
                  <div className="rounded-xl bg-white/5 py-1.5">
                    <div className="font-mono text-xs font-semibold text-white tabular-nums">
                      {memorySummary.noteCount}
                    </div>
                    <div className="text-[11px] text-slate-400">主题笔记</div>
                  </div>
                  <div className="rounded-xl bg-white/5 py-1.5">
                    <div className="font-mono text-xs font-semibold text-white tabular-nums">
                      {memorySummary.pendingApprovalCount}
                    </div>
                    <div className="text-[11px] text-slate-400">待审批单</div>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  连上 Gateway 后将在此实时展示日记、主题笔记与挂起审批数量。
                </p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'look' && caps.is2D && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-sky-300/25 bg-sky-500/10 p-3 text-xs">
              <div className="min-w-0 space-y-0.5">
                <div className="font-semibold text-sky-100">当前为 2D Live2D 立绘模式</div>
                <p className="text-[11px] text-slate-300">
                  仅展示 2D 生效项；3D 镜头、灯光、换装与 VRM 调参已自动隐藏。
                </p>
              </div>
              {onBodyModeChange && (
                <button
                  type="button"
                  onClick={() => onBodyModeChange('vrm3d')}
                  className="neeko-option neeko-tap shrink-0 rounded-xl border border-sky-300/40 bg-sky-500/25 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500/35"
                >
                  切回 3D 房间
                </button>
              )}
            </div>

            <div className="space-y-2.5 rounded-2xl border border-white/10 bg-white/5 p-3">
              {onCharacterSetChange && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                    <span>角色形象套装（2D + 3D 联动）</span>
                    {((live2dSetId === 'v3' && neekoModelId === 'g7') ||
                      (live2dSetId === 'classic-v2' && neekoModelId === 'v3')) && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-amber-200">
                        当前混搭
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'v3', label: 'Neeko v3（默认）' },
                        { id: 'classic', label: '经典版（v2 + G7）' },
                      ] as const
                    ).map((preset) => {
                      const selected =
                        preset.id === 'v3'
                          ? live2dSetId === 'v3' && neekoModelId === 'v3'
                          : live2dSetId === 'classic-v2' && neekoModelId === 'g7';
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onCharacterSetChange(preset.id)}
                          className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1.5 text-[11px] font-medium ${
                            selected
                              ? 'border-sky-300/70 bg-sky-500/25 text-white'
                              : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onLive2DSetChange && (
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">独立切换 2D Live2D 立绘</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'v3', label: 'Neeko v3（默认）' },
                        { id: 'classic-v2', label: '经典 v2' },
                      ] as const
                    ).map((option) => {
                      const selected = live2dSetId === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onLive2DSetChange(option.id)}
                          className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1.5 text-[11px] font-medium ${
                            selected
                              ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                              : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {vfxOverride && onVfxOverrideChange && (
              <div className="space-y-1.5 rounded-2xl border border-white/10 bg-white/5 p-3">
                <div className="flex items-center justify-between text-[11px] text-slate-300">
                  <span>2D 情绪眼神 & 脸红特效</span>
                  <button
                    type="button"
                    onClick={() =>
                      onVfxOverrideChange({ eye: null, head: null, forceBlushPout: false })
                    }
                    className="neeko-option neeko-tap inline-flex items-center justify-center rounded-lg px-2 py-0.5 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    清除特效
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {VFX_EYE_ITEMS.map((item) => {
                    const active = vfxOverride.eye === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          onVfxOverrideChange({
                            ...vfxOverride,
                            eye: active ? null : item.id,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                          active
                            ? 'border-pink-300/70 bg-pink-500/30 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-pressed={vfxOverride.forceBlushPout}
                    onClick={() =>
                      onVfxOverrideChange({
                        ...vfxOverride,
                        forceBlushPout: !vfxOverride.forceBlushPout,
                      })
                    }
                    className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                      vfxOverride.forceBlushPout
                        ? 'border-rose-300/70 bg-rose-500/30 text-white'
                        : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    脸红+嘟嘴
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'look' && !caps.is2D && (
          <div className="space-y-3">
            {onLookDevQaChange && (
              <fieldset className="space-y-1.5">
                <legend className="text-[11px] text-slate-300">房间光色 · 触碰猫耳试试</legend>
                <div className="grid grid-cols-4 gap-1">
                  {([['original', '原光'], ['cream', '奶油月光'], ['neon', '霓虹猫系'], ['sunset', '暮光暖房']] as const).map(([id, label]) => {
                    const active = lookDevQa.lightingPreset === 'default' &&
                      (lookDevQa.roomLook ?? 'cream') === id;
                    return (
                      <button key={id} type="button" aria-pressed={active}
                        className={`neeko-option neeko-tap rounded-xl border py-2 text-[11px] ${active
                          ? 'border-sky-300/70 bg-sky-500/25 text-sky-100'
                          : 'border-white/10 bg-white/5 text-slate-300'}`}
                        onClick={() => onLookDevQaChange({ ...lookDevQa, lightingPreset: 'default', roomLook: id })}>
                        {label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}
            {/* 5-Mode Telephoto Camera Director */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                <span>多机位导演（长焦人像构图）</span>
                <span className="min-w-[6.5rem] shrink-0 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                  {cameraMode === 'wide' ? 'FOV 46° 全景' : cameraMode === 'free_orbit' ? '360° 自由环绕' : 'FOV 30°–32°'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {CAMERA_DIRECTOR_ITEMS.map((item) => {
                  const selected = cameraMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onCameraModeChange(item.id)}
                      className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1.5 text-xs font-medium ${
                        selected
                          ? item.id === 'free_orbit'
                            ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
                            : 'border-indigo-300/60 bg-indigo-500/30 text-white'
                          : 'border-white/10 bg-white/6 text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sliders */}
            <div className="space-y-2.5 rounded-2xl border border-white/10 bg-white/5 p-3">
              <label className="block space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>灯光色温偏移（冷 ↔ 暖）</span>
                  <span className="min-w-[3.25rem] shrink-0 text-right font-mono text-slate-200 tabular-nums">
                    {lookTuning.warmthOffset >= 0 ? '+' : ''}
                    {lookTuning.warmthOffset.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={lookTuning.warmthOffset}
                  onChange={(e) =>
                    onLookTuningChange({ ...lookTuning, warmthOffset: Number(e.target.value) })
                  }
                  style={rangeFillStyle(lookTuning.warmthOffset, -1, 1, '#fbbf24')}
                  className="neeko-slider"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>边缘光 Rim Light 强度</span>
                  <span className="min-w-[3.25rem] shrink-0 text-right font-mono text-slate-200 tabular-nums">
                    {lookTuning.rimLightIntensity.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={lookTuning.rimLightIntensity}
                  onChange={(e) =>
                    onLookTuningChange({
                      ...lookTuning,
                      rimLightIntensity: Number(e.target.value),
                    })
                  }
                  style={rangeFillStyle(lookTuning.rimLightIntensity, 0, 2, '#a5b4fc')}
                  className="neeko-slider"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>环境亮度倍率</span>
                  <span className="min-w-[3.25rem] shrink-0 text-right font-mono text-slate-200 tabular-nums">
                    {lookTuning.brightnessMultiplier.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  value={lookTuning.brightnessMultiplier}
                  onChange={(e) =>
                    onLookTuningChange({
                      ...lookTuning,
                      brightnessMultiplier: Number(e.target.value),
                    })
                  }
                  style={rangeFillStyle(lookTuning.brightnessMultiplier, 0.5, 1.5, '#fde68a')}
                  className="neeko-slider"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                  <span>MToon 阴影软硬度（硬 ↔ 柔）</span>
                  <span className="min-w-[3.25rem] shrink-0 text-right font-mono text-slate-200 tabular-nums">
                    {lookTuning.shadeSoftnessOffset >= 0 ? '+' : ''}
                    {lookTuning.shadeSoftnessOffset.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={-0.5}
                  max={0.5}
                  step={0.05}
                  value={lookTuning.shadeSoftnessOffset}
                  onChange={(e) =>
                    onLookTuningChange({
                      ...lookTuning,
                      shadeSoftnessOffset: Number(e.target.value),
                    })
                  }
                  style={rangeFillStyle(lookTuning.shadeSoftnessOffset, -0.5, 0.5, '#c4b5fd')}
                  className="neeko-slider"
                />
              </label>
            </div>

            {/* Work / Off-Duty Outfit & Accessories + VFX */}
            {outfitVisibility && onOutfitVisibilityChange && (
              <div className="space-y-2 rounded-2xl border border-white/10 bg-white/5 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-200">
                  <span>工作 / 下班换装与饰品</span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      aria-pressed={outfit === 'work'}
                      onClick={() => {
                        onOutfitVisibilityChange({ ...DEFAULT_WORK_OUTFIT });
                        onOutfitChange?.('work');
                      }}
                      className={`neeko-option neeko-tap inline-flex items-center justify-center whitespace-nowrap rounded-lg border px-2 py-0.5 text-[11px] font-medium ${
                        outfit === 'work'
                          ? 'border-indigo-300/70 bg-indigo-500/35 text-white'
                          : 'border-indigo-300/30 bg-indigo-500/15 text-indigo-100 hover:bg-indigo-500/25'
                      }`}
                    >
                      极客写码 (work)
                    </button>
                    <button
                      type="button"
                      aria-pressed={outfit === 'off_duty'}
                      onClick={() => {
                        onOutfitVisibilityChange({ ...DEFAULT_OFF_DUTY_OUTFIT });
                        onOutfitChange?.('off_duty');
                      }}
                      className={`neeko-option neeko-tap inline-flex items-center justify-center whitespace-nowrap rounded-lg border px-2 py-0.5 text-[11px] font-medium ${
                        outfit === 'off_duty'
                          ? 'border-amber-300/70 bg-amber-500/35 text-white'
                          : 'border-amber-300/30 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25'
                      }`}
                    >
                      电竞休闲 (off_duty)
                    </button>
                  </div>
                </div>
                {!vrmAsset || vrmAsset.toggleNodes.size > 0 ? (
                  <div className="grid grid-cols-4 gap-1">
                  {OUTFIT_NODE_LABELS.map((item) => {
                    const active = outfitVisibility[item.id];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          onOutfitVisibilityChange({
                            ...outfitVisibility,
                            [item.id]: !active,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                          active
                            ? 'border-emerald-300/60 bg-emerald-500/25 text-emerald-100'
                            : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                  {onBadgeThinkingPulseChange && (
                    <button
                      type="button"
                      aria-pressed={badgeThinkingPulse}
                      onClick={() => onBadgeThinkingPulseChange(!badgeThinkingPulse)}
                      className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                        badgeThinkingPulse
                          ? 'border-teal-300/70 bg-teal-500/30 text-teal-100'
                          : 'border-white/10 bg-white/5 text-slate-400 hover:bg-white/10'
                      }`}
                    >
                      工牌呼吸
                    </button>
                  )}
                </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    当前模型未配置独立饰品或工牌开关节点
                  </p>
                )}

                {vfxOverride && onVfxOverrideChange && (
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <div className="flex items-center justify-between text-[11px] text-slate-300">
                      <span>二期情绪眼神 & 漫画特效</span>
                      <button
                        type="button"
                        onClick={() =>
                          onVfxOverrideChange({ eye: null, head: null, forceBlushPout: false })
                        }
                        className="neeko-option neeko-tap inline-flex items-center justify-center rounded-lg px-2 py-0.5 text-[11px] text-slate-400 hover:text-slate-200"
                      >
                        清除特效
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {VFX_EYE_ITEMS.map((item) => {
                        const active = vfxOverride.eye === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              onVfxOverrideChange({
                                ...vfxOverride,
                                eye: active ? null : item.id,
                              })
                            }
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                              active
                                ? 'border-pink-300/70 bg-pink-500/30 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        aria-pressed={vfxOverride.forceBlushPout}
                        onClick={() =>
                          onVfxOverrideChange({
                            ...vfxOverride,
                            forceBlushPout: !vfxOverride.forceBlushPout,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                          vfxOverride.forceBlushPout
                            ? 'border-rose-300/70 bg-rose-500/30 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        脸红+嘟嘴
                      </button>
                      {VFX_HEAD_ITEMS.map((item) => {
                        const active = vfxOverride.head === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              onVfxOverrideChange({
                                ...vfxOverride,
                                head: active ? null : item.id,
                              })
                            }
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                              active
                                ? 'border-amber-300/70 bg-amber-500/30 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {onMotionSlotChange && (
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <div className="text-[11px] text-slate-300">二期 `.vrma` 招牌动作试播</div>
                    <div className="grid grid-cols-3 gap-1">
                      {MOTION_PREVIEW_ITEMS.map((item) => {
                        const active = activeMotionSlot === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onMotionSlotChange(item.id)}
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                              active
                                ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {stageDanceSection}

            {/* Neon Theme & Weather Preview */}
            <div className="space-y-2 rounded-2xl border border-white/10 bg-white/5 p-2.5">
              <div className="text-[11px] text-slate-300">赛博奶油灯带主题</div>
              <div className="grid grid-cols-4 gap-1.5">
                {NEON_THEME_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={neonTheme === item.id}
                    onClick={() => onNeonThemeChange(item.id)}
                    className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                      neonTheme === item.id
                        ? 'border-pink-300/70 bg-pink-500/25 text-white'
                        : 'border-white/10 bg-white/6 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="pt-1 text-[11px] text-slate-300">窗外天气试玩</div>
              <div className="grid grid-cols-5 gap-1">
                {WEATHER_OVERRIDE_ITEMS.map((item) => (
                  <button
                    key={item.id ?? 'auto'}
                    type="button"
                    aria-pressed={weatherOverride === item.id}
                    onClick={() => onWeatherOverrideChange(item.id)}
                    className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1 text-[11px] font-medium ${
                      weatherOverride === item.id
                        ? 'border-sky-300/70 bg-sky-500/25 text-white'
                        : 'border-white/10 bg-white/6 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Collapsible 9-in-1 LookDev QA Inspection Tooling (0 idle overhead when collapsed) */}
            {onLookDevQaChange && (
              <div className="rounded-2xl border border-amber-300/25 bg-white/5 p-2.5">
                <button
                  type="button"
                  aria-expanded={qaOpen}
                  aria-controls="creator-lookdev-qa-panel"
                  onClick={() => setQaOpen((prev) => !prev)}
                  className="neeko-option neeko-tap flex w-full items-center justify-between gap-2 rounded-xl px-2 py-1 text-left"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-[11px] font-semibold text-amber-100">
                      质感验收（LookDev QA）
                    </span>
                    <span className="shrink-0 rounded-full bg-amber-400/15 px-1.5 py-0.5 text-[10px] text-amber-200">
                      9合1审片
                    </span>
                  </div>
                  <svg
                    viewBox="0 0 12 12"
                    aria-hidden="true"
                    className={`h-3 w-3 shrink-0 text-slate-300 transition-transform duration-300 ${
                      qaOpen ? 'rotate-90' : 'rotate-0'
                    }`}
                  >
                    <path
                      d="M4 2.5 8 6l-4 3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>

                <div
                  className={`grid transition-[grid-template-rows] duration-300 ease-out ${
                    qaOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
                  }`}
                >
                  <div
                    id="creator-lookdev-qa-panel"
                    className="min-h-0 overflow-hidden"
                    inert={!qaOpen ? true : undefined}
                    aria-hidden={!qaOpen}
                  >
                    <div className="mt-2.5 space-y-2.5 border-t border-white/10 pt-2.5">
                    {/* 1. Room Lighting Preset */}
                    <div>
                      <div className="mb-1 text-[11px] text-slate-300">布光环境预设</div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { id: 'default', label: '默认' },
                            { id: 'studio', label: LOOKDEV_LIGHTING_MATRIX.studio.label },
                            { id: 'sunset_room', label: LOOKDEV_LIGHTING_MATRIX.sunset_room.label },
                            { id: 'night_lamp', label: LOOKDEV_LIGHTING_MATRIX.night_lamp.label },
                          ] as const
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={lookDevQa.lightingPreset === item.id}
                            onClick={() =>
                              onLookDevQaChange({
                                ...lookDevQa,
                                lightingPreset: item.id as LookDevLightingPreset,
                              })
                            }
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                              lookDevQa.lightingPreset === item.id
                                ? 'border-amber-300/75 bg-amber-400/25 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 1b. Rendering Pipeline Profile Preset (opt-in Anime v1_cal) */}
                    {onRenderingProfileChange && (
                      <div>
                        <div className="mb-1 text-[10px] text-slate-300">渲染管线预设</div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              { id: 'g7_anime', label: 'G7 顶配 (ACES)' },
                              { id: 'g4_anime', label: 'G4 终版 (ACES)' },
                              { id: 'anime_v1_aces', label: 'Anime v1 (ACES)' },
                              { id: 'anime_v1_agx', label: 'Anime v1 (AgX)' },
                              { id: 'baseline', label: '基线 (AgX)' },
                            ] as const
                          ).map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => onRenderingProfileChange(item.id)}
                              className={`rounded-lg border py-1 text-[10px] font-medium transition-colors ${
                                renderingProfileId === item.id
                                  ? 'border-fuchsia-300/75 bg-fuchsia-400/25 text-white'
                                  : 'border-white/10 bg-white/5 text-slate-300'
                              }`}
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 2. ToneMapping Switch */}
                    <div>
                      <div className="mb-1 text-[11px] text-slate-300">ToneMapping 色调映射</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['AgX', 'Neutral', 'ACES'] as const).map((tm: LookDevToneMappingMode) => (
                          <button
                            key={tm}
                            type="button"
                            aria-pressed={lookDevQa.toneMapping === tm}
                            onClick={() => onLookDevQaChange({ ...lookDevQa, toneMapping: tm })}
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                              lookDevQa.toneMapping === tm
                                ? 'border-emerald-300/75 bg-emerald-400/25 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {tm}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 3. Turntable Key Light */}
                    <div className="space-y-1.5 rounded-xl bg-black/20 p-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                        <span className="text-slate-300 tabular-nums">
                          打光转盘方位 {Math.round(lookDevQa.turntableAzimuthDeg)}° / 仰角{' '}
                          {Math.round(lookDevQa.turntableElevationDeg)}°
                        </span>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            aria-pressed={lookDevQa.turntableAutoSpin}
                            onClick={() =>
                              onLookDevQaChange({
                                ...lookDevQa,
                                turntableAutoSpin: !lookDevQa.turntableAutoSpin,
                              })
                            }
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] ${
                              lookDevQa.turntableAutoSpin
                                ? 'bg-amber-400/30 text-amber-100'
                                : 'bg-white/10 text-slate-300 hover:bg-white/15'
                            }`}
                          >
                            {lookDevQa.turntableAutoSpin ? '转盘旋转中' : '自动旋转'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onLookDevQaChange({
                                ...lookDevQa,
                                turntableAzimuthDeg: 36,
                                turntableElevationDeg: 44,
                                turntableAutoSpin: false,
                              })
                            }
                            className="neeko-option neeko-tap inline-flex items-center justify-center rounded-md bg-white/10 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/15"
                          >
                            3/4角
                          </button>
                        </div>
                      </div>
                      <input
                        type="range"
                        aria-label="打光转盘方位角"
                        min={0}
                        max={360}
                        step={1}
                        value={lookDevQa.turntableAzimuthDeg}
                        onChange={(e) =>
                          onLookDevQaChange({
                            ...lookDevQa,
                            turntableAzimuthDeg: Number(e.target.value),
                            turntableAutoSpin: false,
                          })
                        }
                        style={rangeFillStyle(lookDevQa.turntableAzimuthDeg, 0, 360, '#fcd34d')}
                        className="neeko-slider"
                      />
                      <input
                        type="range"
                        aria-label="打光转盘仰角"
                        min={10}
                        max={75}
                        step={1}
                        value={lookDevQa.turntableElevationDeg}
                        onChange={(e) =>
                          onLookDevQaChange({
                            ...lookDevQa,
                            turntableElevationDeg: Number(e.target.value),
                          })
                        }
                        style={rangeFillStyle(lookDevQa.turntableElevationDeg, 10, 75, '#fcd34d')}
                        className="neeko-slider"
                      />
                    </div>

                    {/* 4. Camera FOV Compare */}
                    <div>
                      <div className="mb-1 text-[11px] text-slate-300">相机焦段 (等距补偿)</div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { id: null, label: '自动' },
                            { id: 28, label: '28° 特写' },
                            { id: 34, label: '34° 标准' },
                            { id: 45, label: '45° 广角' },
                          ] as ReadonlyArray<{ id: LookDevFovPreset | null; label: string }>
                        ).map((item) => (
                          <button
                            key={String(item.id)}
                            type="button"
                            aria-pressed={lookDevQa.fovOverride === item.id}
                            onClick={() => onLookDevQaChange({ ...lookDevQa, fovOverride: item.id })}
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                              lookDevQa.fovOverride === item.id
                                ? 'border-sky-300/75 bg-sky-400/25 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 5 & 6. View Mode & Grayscale Value Check */}
                    <div>
                      <div className="mb-1 text-[11px] text-slate-300">审片视图 & 素描明度</div>
                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { id: 'normal', label: '正常着色' },
                            { id: 'silhouette', label: '纯黑剪影' },
                            { id: 'unlit', label: '无光色块' },
                          ] as ReadonlyArray<{ id: LookDevViewMode; label: string }>
                        ).map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={lookDevQa.viewMode === item.id}
                            onClick={() => onLookDevQaChange({ ...lookDevQa, viewMode: item.id })}
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                              lookDevQa.viewMode === item.id
                                ? 'border-purple-300/75 bg-purple-400/25 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          aria-pressed={lookDevQa.grayscale}
                          onClick={() =>
                            onLookDevQaChange({ ...lookDevQa, grayscale: !lookDevQa.grayscale })
                          }
                          className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                            lookDevQa.grayscale
                              ? 'border-white/80 bg-white/30 text-white'
                              : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          黑白素描
                        </button>
                      </div>
                    </div>

                    {/* 7 & 8. Face Shadow Mask & Bloom Guard */}
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        aria-pressed={!lookDevQa.faceReceiveShadow}
                        onClick={() =>
                          onLookDevQaChange({
                            ...lookDevQa,
                            faceReceiveShadow: !lookDevQa.faceReceiveShadow,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                          !lookDevQa.faceReceiveShadow
                            ? 'border-pink-300/70 bg-pink-400/20 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        脸部影遮罩：{lookDevQa.faceReceiveShadow ? '开影' : '隔离'}
                      </button>
                      <button
                        type="button"
                        aria-pressed={lookDevQa.bloomGuard}
                        onClick={() =>
                          onLookDevQaChange({ ...lookDevQa, bloomGuard: !lookDevQa.bloomGuard })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                          lookDevQa.bloomGuard
                            ? 'border-cyan-300/70 bg-cyan-400/25 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        Bloom护盾：{lookDevQa.bloomGuard ? '限幅中' : '关闭'}
                      </button>
                    </div>

                    {/* 8b. Face SDF + 2D SSS & Procedural IBL A/B Toggles */}
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        aria-pressed={lookDevQa.faceSdfEnabled}
                        onClick={() =>
                          onLookDevQaChange({
                            ...lookDevQa,
                            faceSdfEnabled: !lookDevQa.faceSdfEnabled,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                          lookDevQa.faceSdfEnabled
                            ? 'border-rose-300/70 bg-rose-400/25 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        Face SDF：{lookDevQa.faceSdfEnabled ? '开启' : '关闭'}
                      </button>
                      <button
                        type="button"
                        aria-pressed={lookDevQa.iblEnabled}
                        onClick={() =>
                          onLookDevQaChange({
                            ...lookDevQa,
                            iblEnabled: !lookDevQa.iblEnabled,
                          })
                        }
                        className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                          lookDevQa.iblEnabled
                            ? 'border-sky-300/70 bg-sky-400/25 text-white'
                            : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        环境 IBL：{lookDevQa.iblEnabled ? '开启' : '关闭'}
                      </button>
                    </div>

                    {lookDevQa.faceSdfEnabled && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-0.5 text-[11px] text-slate-300">
                          <span className="flex justify-between gap-1">
                            <span>SDF 柔度</span>
                            <span className="min-w-[2.75rem] text-right font-mono text-slate-200 tabular-nums">
                              {lookDevQa.faceSdfSoftness.toFixed(3)}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0.01}
                            max={0.2}
                            step={0.005}
                            value={lookDevQa.faceSdfSoftness}
                            onChange={(e) =>
                              onLookDevQaChange({
                                ...lookDevQa,
                                faceSdfSoftness: Number(e.target.value),
                              })
                            }
                            style={rangeFillStyle(lookDevQa.faceSdfSoftness, 0.01, 0.2, '#fda4af')}
                            className="neeko-slider"
                          />
                        </label>
                        <label className="flex flex-col gap-0.5 text-[11px] text-slate-300">
                          <span className="flex justify-between gap-1">
                            <span>2D SSS 强度</span>
                            <span className="min-w-[2.75rem] text-right font-mono text-slate-200 tabular-nums">
                              {lookDevQa.faceSdfSssIntensity.toFixed(2)}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={0.8}
                            step={0.02}
                            value={lookDevQa.faceSdfSssIntensity}
                            onChange={(e) =>
                              onLookDevQaChange({
                                ...lookDevQa,
                                faceSdfSssIntensity: Number(e.target.value),
                              })
                            }
                            style={rangeFillStyle(lookDevQa.faceSdfSssIntensity, 0, 0.8, '#fcd34d')}
                            className="neeko-slider"
                          />
                        </label>
                      </div>
                    )}

                    {/* 9. Physics & CrossFade TimeScale */}
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="shrink-0 text-[11px] text-slate-300">慢放验收</span>
                      <div className="grid min-w-0 flex-1 grid-cols-4 gap-1">
                        {([1, 0.5, 0.2, 0.1] as const).map((ts) => (
                          <button
                            key={ts}
                            type="button"
                            aria-pressed={Math.abs(lookDevQa.timeScale - ts) < 0.01}
                            onClick={() => onLookDevQaChange({ ...lookDevQa, timeScale: ts })}
                            className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-lg border py-1 text-[11px] font-medium ${
                              Math.abs(lookDevQa.timeScale - ts) < 0.01
                                ? 'border-indigo-300/75 bg-indigo-400/25 text-white'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                            }`}
                          >
                            {ts}x
                          </button>
                        ))}
                      </div>
                      {onResetLookDevQa && (
                        <button
                          type="button"
                          onClick={onResetLookDevQa}
                          className="neeko-option neeko-tap inline-flex shrink-0 items-center justify-center rounded-lg border border-white/15 bg-white/10 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/20 active:bg-white/25"
                        >
                          重置验收
                        </button>
                      )}
                    </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Local VRM Hot-Swap */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="shrink-0 text-slate-300">当前躯体</span>
                <span className="max-w-[65%] truncate font-medium text-slate-100 tabular-nums">
                  {vrmAsset
                    ? `VRM ${vrmAsset.metaVersion}.x · ${vrmAsset.name}`
                    : '内置三渲二风格化占位体'}
                </span>
              </div>
              {vrmAsset && (
                <div className="text-[11px] text-slate-400 tabular-nums">
                  身高 {vrmAsset.metrics.height.toFixed(2)}m · MToon 材质 {vrmAsset.mtoonSnapshots.length} 个
                  {vrmAsset.expressionBindings.hasNativeBlush
                    ? ` · 脸红表情已匹配 (${vrmAsset.expressionBindings.channels.blush})`
                    : ' · 脸红/撇嘴已启用标准微表情合成降级'}
                </div>
              )}

              {onCharacterSetChange && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>角色形象套装（2D + 3D 联动）</span>
                    {((live2dSetId === 'v3' && neekoModelId === 'g7') ||
                      (live2dSetId === 'classic-v2' && neekoModelId === 'v3')) && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-amber-200">
                        当前混搭
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'v3', label: 'Neeko v3（默认）' },
                        { id: 'classic', label: '经典版（v2 + G7）' },
                      ] as const
                    ).map((preset) => {
                      const selected =
                        preset.id === 'v3'
                          ? live2dSetId === 'v3' && neekoModelId === 'v3'
                          : live2dSetId === 'classic-v2' && neekoModelId === 'g7';
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={vrmLoading}
                          aria-pressed={selected}
                          onClick={() => onCharacterSetChange(preset.id)}
                          className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border py-1.5 text-[11px] font-medium disabled:opacity-50 ${
                            selected
                              ? 'border-sky-300/70 bg-sky-500/25 text-white'
                              : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onNeekoModelChange && (
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">独立切换 3D VRM 模型</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'v3', label: 'Neeko v3（默认）', sizeLabel: '19 MB' },
                        { id: 'g7', label: 'G7 经典', sizeLabel: '24 MB' },
                      ] as const
                    ).map((option) => {
                      const selected = neekoModelId === option.id;
                      const missing = neekoModelAvailability?.[option.id] === 'missing';
                      return (
                        <button
                          key={option.id}
                          type="button"
                          disabled={vrmLoading}
                          aria-pressed={selected}
                          onClick={() => onNeekoModelChange(option.id)}
                          className={`neeko-option neeko-tap inline-flex flex-col items-center justify-center gap-0.5 rounded-xl border py-1.5 text-[11px] font-medium disabled:opacity-50 ${
                            selected
                              ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                              : missing
                                ? 'border-amber-400/25 bg-amber-500/10 text-amber-100 hover:bg-amber-500/15'
                                : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          <span>{option.label}</span>
                          {missing && (
                            <span className="text-[10px] font-normal text-amber-300/90">
                              未下载 · {option.sizeLabel}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) {
                    onPickVrmFile(file);
                  }
                }}
              />

              <div className="flex gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={vrmLoading}
                  aria-busy={vrmLoading}
                  onClick={() => fileInputRef.current?.click()}
                  className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-indigo-300/40 bg-indigo-500/25 py-2 text-xs font-medium text-indigo-100 hover:bg-indigo-500/35 active:bg-indigo-500/40 disabled:opacity-50"
                >
                  {vrmLoading && <span className="neeko-spinner" aria-hidden="true" />}
                  <span>{vrmLoading ? '解析模型中…' : '选择本地 .vrm 试穿'}</span>
                </button>
                {vrmAsset && (
                  <button
                    type="button"
                    onClick={onResetToPlaceholder}
                    className="neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border border-white/12 bg-white/8 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-white/12 active:bg-white/15"
                  >
                    还原占位体
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                支持 VRM 1.0 / 0.x 原子热替换；桌面端也可直接拖入 .vrm 文件，或放置至 public/models/neeko_v3.vrm（经典 G7 为 neeko_g4_v2.vrm）。
              </p>
            </div>

            <button
              type="button"
              onClick={onResetLookTuning}
              className="neeko-option neeko-tap inline-flex w-full items-center justify-center rounded-xl border border-white/12 bg-white/8 py-2 text-xs font-medium text-slate-200 hover:bg-white/12 active:bg-white/15"
            >
              恢复默认质感参数
            </button>
          </div>
        )}

        {activeTab === 'voice' && (
          <div className="space-y-3">
            {/* Lip-Sync Sources */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={simulatedSpeech}
                onClick={() => onSimulatedSpeechChange(!simulatedSpeech)}
                className={`neeko-option rounded-2xl border px-3 py-2.5 text-left ${
                  simulatedSpeech
                    ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                    : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                }`}
              >
                <div className="text-xs font-semibold">模拟说话口型</div>
                <div className="mt-0.5 text-[11px] text-slate-300">
                  {simulatedSpeech ? '运行中（纯静音语流）' : '纯离线 · HTTP 可用'}
                </div>
              </button>

              <button
                type="button"
                disabled={micPending}
                aria-busy={micPending || undefined}
                aria-pressed={micActive}
                onClick={onToggleMic}
                className={`neeko-option rounded-2xl border px-3 py-2.5 text-left ${
                  micPending
                    ? 'neeko-busy border-emerald-300/40 bg-emerald-500/15 text-emerald-50 disabled:opacity-80'
                    : micActive
                      ? 'border-emerald-300/70 bg-emerald-500/25 text-emerald-100'
                      : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                }`}
              >
                <div className="text-xs font-semibold">麦克风实时口型</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-300">
                  {micPending && <span className="neeko-spinner" aria-hidden="true" />}
                  <span>
                    {micPending
                      ? '请求麦克风…'
                      : micActive
                        ? '采集中（点击关闭）'
                        : '需 HTTPS / localhost'}
                  </span>
                </div>
              </button>
            </div>

            {/* 5-Vowel Hold-to-Test Strip (Guaranteed Release on Interrupt) */}
            <div className="rounded-2xl border border-white/10 bg-white/5 p-2.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-slate-300">
                <span>单音素按住验收（松手自动闭合）</span>
                <span
                  key={activeManualViseme ?? 'sil'}
                  className="neeko-text-enter min-w-[2rem] text-right font-mono text-[11px] text-indigo-200 tabular-nums"
                >
                  {activeManualViseme ?? 'sil'}
                </span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {VOWEL_VISEMES.map((vowel) => (
                  <HoldVowelButton
                    key={vowel}
                    vowel={vowel}
                    active={activeManualViseme === vowel}
                    enabled={open && activeTab === 'voice'}
                    onManualVisemeChange={onManualVisemeChange}
                  />
                ))}
              </div>
            </div>

            {voiceState && (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-2 font-medium text-slate-100">
                  <span className="shrink-0">语音编排遥测</span>
                  <span className="min-w-0 max-w-[62%] truncate text-right font-mono text-[11px] text-emerald-300 tabular-nums">
                    turnId #{voiceState.telemetry.turnId} · {voiceState.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-300">
                  <div>
                    气口词触发：
                    <span className="font-mono text-slate-100 tabular-nums">
                      {voiceState.telemetry.fillerTriggered
                        ? `是 (${voiceState.telemetry.fillerId ?? '-'})`
                        : '否'}
                    </span>
                  </div>
                  <div>
                    首声耗时：
                    <span className="font-mono text-slate-100 tabular-nums">
                      气口{' '}
                      <span className="inline-block min-w-[2.75rem]">
                        {voiceState.telemetry.fillerFirstSoundMs !== null
                          ? `${voiceState.telemetry.fillerFirstSoundMs}ms`
                          : '--'}
                      </span>{' '}
                      / TTS{' '}
                      <span className="inline-block min-w-[2.75rem]">
                        {voiceState.telemetry.ttsFirstPacketMs !== null
                          ? `${voiceState.telemetry.ttsFirstPacketMs}ms`
                          : '--'}
                      </span>
                    </span>
                  </div>
                  <div className="col-span-2 truncate">
                    3D Directive ({voiceState.telemetry.directiveSource ?? 'none'})：
                    <span className="font-mono text-indigo-200 tabular-nums">
                      {voiceState.telemetry.directive
                        ? JSON.stringify(voiceState.telemetry.directive)
                        : '—'}
                    </span>
                  </div>
                  <div className="col-span-2">
                    护栏拦截/降级：
                    <span className="font-mono text-amber-200 tabular-nums">
                      {voiceState.telemetry.guardFlags.length > 0
                        ? voiceState.telemetry.guardFlags.join(', ')
                        : '无'}
                    </span>
                    {voiceState.telemetry.insertedPauseMs !== null && (
                      <span className="ml-2 inline-block min-w-[4.5rem] font-mono text-slate-400 tabular-nums">
                        (换气 {voiceState.telemetry.insertedPauseMs}ms)
                      </span>
                    )}
                  </div>
                  <div>
                    网关路由原因：
                    <span className="font-mono text-slate-100 tabular-nums">
                      {voiceState.telemetry.fillerRouteReason ?? '—'}
                    </span>
                  </div>
                  <div>
                    播放结果：
                    <span className="font-mono text-emerald-200 tabular-nums">
                      {voiceState.telemetry.fillerPlaybackReason ?? '—'}
                    </span>
                  </div>
                  <div className="col-span-2">
                    预热缓存：
                    <span className="font-mono text-indigo-200 tabular-nums">
                      已预热 {voiceState.telemetry.warmupCachedCount}/{voiceState.telemetry.warmupTotalCount} · {voiceState.telemetry.warmupState}
                    </span>
                  </div>
                </div>
              </div>
            )}

          </div>
        )}

        {activeTab === 'perf' && (
          <div className="space-y-3">
            {caps.show3DQualityAndFps && (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-2.5 space-y-2">
                <div className="text-[11px] font-medium text-slate-200">画质与功耗档位</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {QUALITY_TIER_ITEMS.map((tier) => (
                    <button
                      key={tier.id}
                      type="button"
                      aria-pressed={qualityTier === tier.id}
                      onClick={() => onQualityTierChange(tier.id)}
                      className={`neeko-option neeko-tap rounded-xl border px-2 py-1.5 text-left ${
                        qualityTier === tier.id
                          ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                          : 'border-white/10 bg-white/6 text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      <div className="text-xs font-semibold">{tier.label}</div>
                      <div className="text-[10px] text-slate-300/80 tabular-nums">{tier.hint}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={`grid gap-2 ${caps.show3DQualityAndFps ? 'grid-cols-2' : 'grid-cols-1'}`}>
              <button
                type="button"
                aria-pressed={showTelemetry}
                onClick={() => onShowTelemetryChange(!showTelemetry)}
                className={`neeko-option rounded-2xl border px-3 py-2.5 text-left ${
                  showTelemetry
                    ? 'border-indigo-300/70 bg-indigo-500/30 text-white'
                    : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                }`}
              >
                <div className="text-xs font-semibold">性能悬浮监视条</div>
                <div className="mt-0.5 text-[11px] text-slate-300">
                  {showTelemetry ? '已开启（~3Hz 节流）' : 'FPS / Draw Calls'}
                </div>
              </button>

              {caps.show3DQualityAndFps && (
                <button
                  type="button"
                  aria-pressed={force30fps}
                  onClick={() => onForce30fpsChange(!force30fps)}
                  className={`neeko-option rounded-2xl border px-3 py-2.5 text-left ${
                    force30fps
                      ? 'border-amber-300/70 bg-amber-500/25 text-amber-100'
                      : 'border-white/10 bg-white/6 text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <div className="text-xs font-semibold">强制 30fps 省电</div>
                  <div className="mt-0.5 text-[11px] text-slate-300">
                    {force30fps ? '已锁定 30Hz 档位' : '自动 60Hz ↔ 30Hz'}
                  </div>
                </button>
              )}
            </div>

            {caps.is2D ? (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-[11px] leading-relaxed text-slate-300 space-y-1">
                <div className="font-medium text-slate-100">2D Live2D · WebGL2 渲染参考</div>
                <div>• 后台自动 0fps 停帧，切回前台无缝恢复，不消耗后台 GPU</div>
                <div>• 支持 WebGL2 上下文丢失自动重建纹理与着色器</div>
                <div>• 3D 画质档位与 30fps 锁帧仅在 3D 房间模式下生效</div>
              </div>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-[11px] leading-relaxed text-slate-300 space-y-1">
                <div className="font-medium text-slate-100">LookDev V2 · 表现力优先 Telemetry 参考</div>
                <div>• 按需帧循环：交互 60fps / 静置 6s 自动 30fps / 切后台 0fps 停帧</div>
                <div>• 零热路径 GC + 严禁 useFrame 触发 React setState（dt ≤ 50ms 防抖）</div>
                <div>• LookDev V2 质感管线：AgX 色调映射 + 局部 Selective Bloom + 主体软阴影</div>
                <div>• 性能监视条（FPS / Draw Calls / TRI）仅作功耗参考，表现力与微表情优先</div>
              </div>
            )}
          </div>
        )}
        </div>
      </div>
    </section>
  );
}
