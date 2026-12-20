import { COMBO_EXPRESSIONS, MOTION_CLIPS } from '@neeko/live2d';
import type {
  AvatarCommand,
  CameraDirectorMode,
  EmotionMomentType,
  EmotionState,
  MemorySummary,
  RoomNeonTheme,
  RoomQualityTier,
  RoomWeatherCondition,
  RoomZoneId,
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
import {
  FALLBACK_LIVE2D_SETS,
  FALLBACK_VRM_CATALOG,
  RENDERING_PROFILE_CATALOG,
  type AssetAvailability,
  type DynamicSwitchOption,
  type Live2DSetCatalogEntry,
  type LocalVrmEntry,
  type VrmCatalogEntry,
} from '../catalog/asset-catalog.js';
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
import type { InteractiveTargetId } from '../engine/room-interaction-engine.js';
import type { ClientRenderingProfileId } from '../scene/scene-bridge.js';
import type { LoadedVrmAsset } from '../scene/vrm-loader.js';
import {
  rangeFillStyle,
  useEscapeToClose,
  useFocusReturn,
  useHoldGesture,
} from '../ui/continuity.js';
import { IconClose, IconSpeaker, IconVolumeMute } from '../ui/icons.js';
import { useSheetSwipeDismiss } from '../ui/sheet-gesture.js';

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
  live2dSetId?: string;
  live2dSets?: readonly Live2DSetCatalogEntry[];
  onLive2DSetChange?: (id: string) => void;
  activeLive2DComboId?: string | null;
  onLive2DComboChange?: (id: string | null) => void;
  activeLive2DMotionId?: string | null;
  onLive2DMotionChange?: (id: string | null) => void;
  onCharacterSetChange?: (preset: 'v3' | 'classic') => void;
  neekoModelId?: 'v3' | 'g7';
  neekoModelAvailability?: Readonly<Record<'v3' | 'g7', AssetAvailability>>;
  onNeekoModelChange?: (id: 'v3' | 'g7') => void;
  vrmCatalog?: readonly VrmCatalogEntry[];
  activeVrmModelId?: string;
  vrmAvailability?: Readonly<Record<string, AssetAvailability>>;
  onSelectVrmCatalogEntry?: (entry: VrmCatalogEntry) => void;
  localVrmEntries?: readonly LocalVrmEntry[];
  activeLocalVrmId?: string | null;
  onSelectLocalVrm?: (entry: LocalVrmEntry) => void;
  onRefreshCatalogs?: () => void;
  activeModelPreset?: 'sample' | 'neeko';
  modelSwitching?: boolean;
  rendererReady?: boolean;
  onSwitchBuiltInModel?: (preset: 'sample' | 'neeko') => void;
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
  motionSlotOptions?: ReadonlyArray<{
    readonly id: BaseMotionSlot;
    readonly label: string;
    readonly loaded: boolean;
  }>;
  onMotionSlotChange?: (slot: BaseMotionSlot) => void;
  stageDanceOptions?: readonly DynamicSwitchOption[];
  activeStageDance?: string | null;
  onStageDanceChange?: (clipName: string | null) => void;
  onPickVrmaFile?: (file: File) => void;
  activeChoreography?: ChoreographyPresetId | null;
  onTriggerChoreography?: (id: ChoreographyPresetId) => void;
  onStopChoreography?: () => void;
  lookDevQa?: LookDevQaState;
  onLookDevQaChange?: (next: LookDevQaState) => void;
  onResetLookDevQa?: () => void;
  renderingProfileId?: ClientRenderingProfileId;
  onRenderingProfileChange?: (next: ClientRenderingProfileId) => void;
  autonomousRoam?: boolean;
  onAutonomousRoamChange?: (enabled: boolean) => void;
  activeRoomZone?: RoomZoneId;
  onGuideToZone?: (zone: RoomZoneId) => void;
  onTriggerRoomProp?: (propId: InteractiveTargetId) => void;
  audioMuted?: boolean;
  onAudioMutedChange?: (muted: boolean) => void;
  audioVolume?: number;
  onAudioVolumeChange?: (volume: number) => void;
}

const TABS: readonly { id: CreatorTab; label: string }[] = [
  { id: 'emotion', label: '演出' },
  { id: 'look', label: '外观' },
  { id: 'voice', label: '口型' },
  { id: 'simulate', label: '模拟' },
  { id: 'perf', label: '性能' },
];

const SIMULATION_SCENARIOS: ReadonlyArray<{
  readonly id: SimulationScenario;
  readonly label: string;
  readonly hint: string;
  readonly dotColor: string;
}> = [
  {
    id: 'important_email',
    label: '重要邮件 + 审批',
    hint: '琥珀呼吸灯 · 生成发信审批卡',
    dotColor: 'var(--neeko-warn)',
  },
  {
    id: 'github_ci_failed',
    label: 'GitHub CI 告警',
    hint: '显示器红闪 · 生成合 PR 审批卡',
    dotColor: 'var(--neeko-danger)',
  },
  {
    id: 'late_night_commit',
    label: '凌晨 2 点 Commit',
    hint: '深夜书桌暖灯 · 持久情绪落盘',
    dotColor: 'var(--neeko-accent)',
  },
  {
    id: 'nightly_dreaming',
    label: '夜间 Dreaming',
    hint: '柔蓝待机 · 写观察日记与索引',
    dotColor: 'var(--neeko-live)',
  },
  {
    id: 'proactive_call',
    label: 'Neeko 主动来电',
    hint: '跳过冷却 · 弹出磨砂来电条',
    dotColor: 'var(--neeko-live)',
  },
  {
    id: 'prompt_injection',
    label: '提示词注入拦截',
    hint: 'Untrusted 扫描 · 硬阻断写操作',
    dotColor: 'var(--neeko-danger)',
  },
];

const CAMERA_DIRECTOR_ITEMS: readonly { id: CameraDirectorMode; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'wide', label: '全景' },
  { id: 'desk', label: '工位' },
  { id: 'follow', label: '跟随' },
  { id: 'free_orbit', label: '自由' },
];

const ROOM_ZONE_ITEMS: ReadonlyArray<{
  readonly id: RoomZoneId;
  readonly label: string;
  readonly hint: string;
}> = [
  { id: 'stage', label: '中央舞台', hint: '正面互动' },
  { id: 'desk', label: '星穹工位', hint: '伏案敲字' },
  { id: 'sofa', label: '猫耳沙发', hint: '窝坐放松' },
  { id: 'window', label: '落地窗边', hint: '观景放空' },
];

const ROOM_PROP_ITEMS: ReadonlyArray<{ readonly id: InteractiveTargetId; readonly label: string }> = [
  { id: 'desk_lamp', label: '桌面台灯' },
  { id: 'retro_monitor', label: '三联显示器' },
  { id: 'neon_switch', label: '霓虹开关' },
  { id: 'window_sill', label: '落地窗帘' },
  { id: 'sofa_cushion', label: '沙发抱枕' },
  { id: 'projection_wall', label: '全息幕墙' },
  { id: 'stage_rug', label: '舞台地毯' },
];

const NEON_THEME_ITEMS: readonly { id: RoomNeonTheme; label: string }[] = [
  { id: 'cream_daily', label: '奶油日常' },
  { id: 'sakura_glow', label: '樱粉微醺' },
  { id: 'ice_focus', label: '冰蓝专注' },
  { id: 'party_pulse', label: '派对律动' },
];

const WEATHER_OVERRIDE_ITEMS: readonly { id: RoomWeatherCondition | null; label: string }[] = [
  { id: null, label: '同步' },
  { id: 'clear', label: '晴朗' },
  { id: 'rain', label: '细雨' },
  { id: 'snow', label: '飘雪' },
  { id: 'storm', label: '雷夜' },
];

const QUALITY_TIER_ITEMS: readonly { id: RoomQualityTier; label: string; hint: string }[] = [
  { id: 'eco', label: 'Eco', hint: 'dpr≤1.25 · 30fps' },
  { id: 'standard', label: 'Standard', hint: 'dpr≤1.75 · 微光' },
  { id: 'ultra', label: 'Ultra', hint: 'dpr≤2.0 · 全粒子' },
];

const OUTFIT_NODE_LABELS: ReadonlyArray<{ id: OutfitNodeId; label: string }> = [
  { id: 'Accessory_Glasses', label: '眼镜' },
  { id: 'Accessory_Headphones', label: '耳机' },
  { id: 'Accessory_Hairpin', label: '发卡' },
  { id: 'Accessory_InternBadge', label: '工牌' },
];

const VFX_EYE_ITEMS: ReadonlyArray<{ id: VfxEyeExpression; label: string }> = [
  { id: 'star_eyes', label: '星星眼' },
  { id: 'dark_eyes', label: '黑化眼' },
  { id: 'spiral_eyes', label: '蚊香眼' },
];

const VFX_HEAD_ITEMS: ReadonlyArray<{ id: VfxHeadExpression; label: string }> = [
  { id: 'vfx_anger', label: '青筋' },
  { id: 'vfx_question', label: '问号' },
  { id: 'vfx_bulb', label: '灵光' },
];

const MOTION_PREVIEW_ITEMS: ReadonlyArray<{ id: BaseMotionSlot; label: string }> = [
  { id: 'idle', label: '自动待机' },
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

function SectionHeading({
  title,
  meta,
  action,
}: {
  readonly title: string;
  readonly meta?: string;
  readonly action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
        {title}
      </span>
      <div className="flex items-center gap-2">
        {meta && (
          <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink-faint)]">
            {meta}
          </span>
        )}
        {action}
      </div>
    </div>
  );
}

function MoodBar({
  label,
  value,
  min,
  max,
  color,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly color: string;
}) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-baseline justify-between gap-1 text-[11px]">
        <span className="truncate text-[var(--neeko-ink-muted)]">{label}</span>
        <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[var(--neeko-ink)]">
          {value.toFixed(2)}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--neeko-slider-track)]">
        <div
          className="h-full w-full origin-left rounded-full transition-transform duration-300 ease-out"
          style={{ transform: `scaleX(${pct / 100})`, backgroundColor: color }}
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
  readonly vowel: VowelViseme;
  readonly active: boolean;
  readonly enabled: boolean;
  readonly onManualVisemeChange: (viseme: VowelViseme | null) => void;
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
      className={`neeko-hold neeko-option neeko-tap flex items-center justify-center rounded-xl py-2 font-mono text-xs font-semibold uppercase ${
        pressed ? 'neeko-btn-accent' : 'neeko-chip'
      }`}
    >
      {vowel}
    </button>
  );
}

/**
 * Adaptive Studio Inspector:
 * - Desktop (>= lg): Right-aligned floating glass rail leaving Neeko 100% unobstructed.
 * - Mobile (< lg): Ergonomic Bottom Sheet with tactile handle & clean hairline sections.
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
  live2dSets = FALLBACK_LIVE2D_SETS,
  onLive2DSetChange,
  activeLive2DComboId = null,
  onLive2DComboChange,
  activeLive2DMotionId = null,
  onLive2DMotionChange,
  onCharacterSetChange,
  neekoModelId = 'v3',
  neekoModelAvailability,
  onNeekoModelChange,
  vrmCatalog = FALLBACK_VRM_CATALOG,
  activeVrmModelId,
  vrmAvailability,
  onSelectVrmCatalogEntry,
  localVrmEntries = [],
  activeLocalVrmId = null,
  onSelectLocalVrm,
  onRefreshCatalogs,
  activeModelPreset = 'neeko',
  modelSwitching = false,
  rendererReady = false,
  onSwitchBuiltInModel,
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
  motionSlotOptions,
  onMotionSlotChange,
  stageDanceOptions = [],
  activeStageDance = null,
  onStageDanceChange,
  onPickVrmaFile,
  activeChoreography = null,
  onTriggerChoreography,
  onStopChoreography,
  lookDevQa = DEFAULT_LOOKDEV_QA_STATE,
  onLookDevQaChange,
  onResetLookDevQa,
  renderingProfileId = 'g7_anime',
  onRenderingProfileChange,
  autonomousRoam = true,
  onAutonomousRoamChange,
  activeRoomZone = 'stage',
  onGuideToZone,
  onTriggerRoomProp,
  audioMuted = false,
  onAudioMutedChange,
  audioVolume = 1,
  onAudioVolumeChange,
}: CreatorDrawerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const vrmaInputRef = useRef<HTMLInputElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<Map<CreatorTab, number>>(new Map());
  const restoringScrollRef = useRef(false);
  const tabButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [qaOpen, setQaOpen] = useState(false);
  const caps = getCreatorDrawerCapabilities(bodyMode);
  const resolvedMotionSlots =
    motionSlotOptions && motionSlotOptions.length > 0
      ? motionSlotOptions
      : MOTION_PREVIEW_ITEMS.map((item) => ({ ...item, loaded: true }));
  const availableOutfitNodes =
    vrmAsset && vrmAsset.toggleNodes.size > 0
      ? OUTFIT_NODE_LABELS.filter((item) => vrmAsset.toggleNodes.has(item.id))
      : OUTFIT_NODE_LABELS;
  const resolvedActiveVrmId =
    activeVrmModelId ?? (activeModelPreset === 'sample' ? 'sample' : neekoModelId);
  const activeIndex = Math.max(
    0,
    TABS.findIndex((tab) => tab.id === activeTab),
  );

  useEscapeToClose(open, onClose);
  useFocusReturn(open);
  const sheetSwipe = useSheetSwipeDismiss(open && !exiting, onClose);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus({ preventScroll: true });
  }, [open]);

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

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="造物主调试抽屉"
      aria-hidden={exiting ? true : undefined}
      inert={!open || exiting ? true : undefined}
      style={sheetSwipe.sheetStyle}
      className={`neeko-drawer-sheet fixed inset-x-0 bottom-0 z-30 mx-auto flex h-[54dvh] max-h-[520px] min-h-[320px] w-full flex-col rounded-t-[28px] border-b-0 neeko-safe-bottom lg:inset-x-auto lg:top-[calc(var(--neeko-edge-top)+48px)] lg:right-[var(--neeko-edge-x)] lg:bottom-[var(--neeko-edge-bottom)] lg:mx-0 lg:h-auto lg:max-h-none lg:min-h-0 lg:w-[var(--neeko-rail-width)] lg:rounded-[24px] lg:border-b lg:pb-0 ${
        exiting
          ? 'neeko-exit-sheet lg:neeko-exit-rail neeko-presence-exit'
          : 'neeko-enter-sheet lg:neeko-enter-rail'
      }`}
      onPointerDown={stopCanvasPointer}
      onPointerMove={stopCanvasPointer}
      onPointerUp={stopCanvasPointer}
      onPointerCancel={stopCanvasPointer}
    >
      {/* Header & Segmented Tabs (Mobile pull-down swipe-to-dismiss enabled on header/grabber) */}
      <div
        {...sheetSwipe.handleProps}
        className="shrink-0 touch-none space-y-3 border-b border-[var(--neeko-divider)] px-5 pt-3 pb-3.5 lg:touch-auto lg:pt-4"
      >
        <div
          aria-hidden="true"
          className="mx-auto h-1 w-10 rounded-full bg-[var(--neeko-border-strong)] lg:hidden"
        />

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-[var(--neeko-ink)]">
              舞台 · 工作台
            </h2>
            <span className="font-mono text-[10px] tracking-wider text-[var(--neeko-ink-faint)] uppercase">
              {caps.is2D ? 'LIVE2D' : 'LOFT 3D'}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="收起造物主调试"
            className="neeko-btn-ghost neeko-tap inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full lg:h-8 lg:w-8"
          >
            <IconClose size={15} />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="造物主调试分区"
          className="neeko-tabs w-full"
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
                  className="px-1 py-1 text-xs font-medium"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Scrollable Hairline-Separated Content */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="neeko-drawer-scroll flex-1 overflow-y-auto px-5 py-4"
        style={{ overscrollBehavior: 'contain' }}
      >
        <div
          key={activeTab}
          role="tabpanel"
          id={`creator-panel-${activeTab}`}
          aria-labelledby={`creator-tab-${activeTab}`}
          className="neeko-content-enter"
        >
          {/* TAB 1: EMOTION & PERFORMANCE */}
          {activeTab === 'emotion' && (
            <div className="space-y-5">
              {onTriggerChoreography && (
                <div className="space-y-2.5">
                  <SectionHeading
                    title="情景编排演出"
                    action={
                      activeChoreography && onStopChoreography ? (
                        <button
                          type="button"
                          onClick={onStopChoreography}
                          className="text-[11px] font-medium text-[var(--neeko-danger)] hover:underline"
                        >
                          停止演出
                        </button>
                      ) : null
                    }
                  />
                  <div className="grid grid-cols-2 gap-2">
                    {CHOREOGRAPHY_PRESETS.map((preset, idx) => {
                      const isActive = activeChoreography === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => onTriggerChoreography(preset.id)}
                          className={`neeko-chip neeko-option flex flex-col items-start rounded-2xl px-3 py-2.5 text-left ${
                            idx === 4 ? 'col-span-2' : ''
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1">
                            <span
                              className={`text-xs font-semibold ${
                                isActive ? 'text-[var(--neeko-accent)]' : 'text-[var(--neeko-ink)]'
                              }`}
                            >
                              {preset.label}
                            </span>
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: preset.accentHex }}
                            />
                          </div>
                          <span className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                            {preset.hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="neeko-divider-h" />

              <div className="space-y-2.5">
                <SectionHeading title="情绪瞬间" />
                <div className="grid grid-cols-2 gap-2">
                  {MOMENT_PRESETS.map((preset) => {
                    const isActive = emotionState.activeMoment?.type === preset.type;
                    return (
                      <button
                        key={preset.type}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => onTriggerMoment(preset.type)}
                        className="neeko-chip neeko-option flex flex-col items-start rounded-2xl px-3 py-2.5 text-left"
                      >
                        <div className="flex w-full items-center justify-between">
                          <span
                            className={`text-xs font-semibold ${
                              isActive ? 'text-[var(--neeko-accent)]' : 'text-[var(--neeko-ink)]'
                            }`}
                          >
                            {preset.label}
                          </span>
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: preset.accentHex }}
                          />
                        </div>
                        <span className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                          {preset.shortTag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="neeko-divider-h" />

              <div className="space-y-3">
                <SectionHeading
                  title="实时情感向量"
                  meta={`${avatarCommand.gesture} · ${avatarCommand.roomLighting.preset}`}
                />
                <div className="grid grid-cols-3 gap-3">
                  <MoodBar
                    label="愉悦"
                    value={emotionState.current.valence}
                    min={-1}
                    max={1}
                    color="var(--neeko-accent)"
                  />
                  <MoodBar
                    label="唤醒"
                    value={emotionState.current.arousal}
                    min={0}
                    max={1}
                    color="var(--neeko-warn)"
                  />
                  <MoodBar
                    label="亲近"
                    value={emotionState.current.affection}
                    min={0}
                    max={1}
                    color="var(--neeko-live)"
                  />
                </div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onFastForwardDecay}
                    className="neeko-chip neeko-option neeko-tap flex-1 rounded-full py-2 text-xs font-medium"
                  >
                    时间快进 +15m
                  </button>
                  <button
                    type="button"
                    onClick={onResetEmotion}
                    className="neeko-chip neeko-option neeko-tap rounded-full px-4 py-2 text-xs font-medium"
                  >
                    重置基线
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: LOOK & STAGE (2D MODE) */}
          {activeTab === 'look' && caps.is2D && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--neeko-accent-border)] bg-[var(--neeko-accent-soft)] px-3.5 py-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-semibold text-[var(--neeko-ink)]">
                    2D Live2D 二次元舞台
                  </div>
                  <p className="text-[11px] text-[var(--neeko-ink-secondary)]">
                    已聚焦 2D 生效项，可在右侧快捷条或此处切换立绘与表情特效。
                  </p>
                </div>
                {onBodyModeChange && (
                  <button
                    type="button"
                    onClick={() => onBodyModeChange('vrm3d')}
                    className="neeko-btn-accent neeko-option shrink-0 rounded-full px-3.5 py-1.5 text-[11px] font-semibold"
                  >
                    切回 3D
                  </button>
                )}
              </div>

              {onCharacterSetChange && (
                <div className="space-y-2">
                  <SectionHeading
                    title="角色形象套装（2D + 3D 联动）"
                    meta={
                      (live2dSetId === 'v3' && neekoModelId === 'g7') ||
                      (live2dSetId === 'classic-v2' && neekoModelId === 'v3')
                        ? '混搭'
                        : undefined
                    }
                  />
                  <div className="grid grid-cols-2 gap-2">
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
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-2 text-xs font-medium"
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onLive2DSetChange && (
                <div className="space-y-2">
                  <SectionHeading
                    title="2D 立绘列表（动态读取）"
                    meta={`${live2dSets.length} 套`}
                    action={
                      onRefreshCatalogs ? (
                        <button
                          type="button"
                          onClick={onRefreshCatalogs}
                          className="text-[11px] text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]"
                        >
                          刷新
                        </button>
                      ) : null
                    }
                  />
                  <div className="grid grid-cols-2 gap-2">
                    {live2dSets.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={live2dSetId === option.id}
                        onClick={() => onLive2DSetChange(option.id)}
                        className="neeko-chip neeko-option neeko-tap flex flex-col items-start rounded-xl px-3 py-2 text-left"
                      >
                        <span className="w-full truncate text-xs font-medium">
                          {option.label}
                        </span>
                        <span className="mt-0.5 w-full truncate font-mono text-[10px] text-[var(--neeko-ink-muted)]">
                          {option.character}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {onLive2DComboChange && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2">
                    <SectionHeading
                      title="2D 组合表情库"
                      meta={`${COMBO_EXPRESSIONS.length} 项`}
                      action={
                        activeLive2DComboId ? (
                          <button
                            type="button"
                            onClick={() => onLive2DComboChange(null)}
                            className="text-[11px] font-medium text-[var(--neeko-accent)] hover:underline"
                          >
                            恢复自然
                          </button>
                        ) : null
                      }
                    />
                    <div
                      className="grid max-h-[184px] grid-cols-3 gap-1.5 overflow-y-auto pr-0.5"
                      style={{ overscrollBehavior: 'contain' }}
                    >
                      {COMBO_EXPRESSIONS.map((combo) => {
                        const active = activeLive2DComboId === combo.id;
                        return (
                          <button
                            key={combo.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onLive2DComboChange(active ? null : combo.id)}
                            className="neeko-chip neeko-option neeko-tap truncate rounded-xl px-1.5 py-1.5 text-[11px] font-medium"
                          >
                            {combo.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {onLive2DMotionChange && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2">
                    <SectionHeading
                      title="2D 动作演出库"
                      meta={`${MOTION_CLIPS.length} 项`}
                      action={
                        activeLive2DMotionId ? (
                          <button
                            type="button"
                            onClick={() => onLive2DMotionChange(null)}
                            className="text-[11px] font-medium text-[var(--neeko-danger)] hover:underline"
                          >
                            停止
                          </button>
                        ) : null
                      }
                    />
                    <div
                      className="grid max-h-[164px] grid-cols-3 gap-1.5 overflow-y-auto pr-0.5"
                      style={{ overscrollBehavior: 'contain' }}
                    >
                      {MOTION_CLIPS.map((clip) => {
                        const active = activeLive2DMotionId === clip.id;
                        return (
                          <button
                            key={clip.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onLive2DMotionChange(active ? null : clip.id)}
                            className="neeko-chip neeko-option neeko-tap truncate rounded-xl px-1.5 py-1.5 text-[11px] font-medium"
                            title={`${clip.label}（${clip.duration.toFixed(1)}s）`}
                          >
                            {clip.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {vfxOverride && onVfxOverrideChange && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2">
                    <SectionHeading
                      title="2D 情绪眼神 & 脸红特效"
                      action={
                        <button
                          type="button"
                          onClick={() =>
                            onVfxOverrideChange({ eye: null, head: null, forceBlushPout: false })
                          }
                          className="text-[11px] text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]"
                        >
                          清除
                        </button>
                      }
                    />
                    <div className="grid grid-cols-2 gap-1.5">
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
                            className="neeko-chip neeko-option neeko-tap rounded-xl py-2 text-xs font-medium"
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
                        className="neeko-chip neeko-option neeko-tap rounded-xl py-2 text-xs font-medium"
                      >
                        脸红 + 嘟嘴
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: LOOK & STAGE (3D MODE) */}
          {activeTab === 'look' && !caps.is2D && (
            <div className="space-y-5">
              {/* Room Look & Atmosphere */}
              {onLookDevQaChange && (
                <div className="space-y-2">
                  <SectionHeading title="房间光色氛围" />
                  <div className="grid grid-cols-4 gap-1.5">
                    {(
                      [
                        ['original', '原光'],
                        ['cream', '奶油月光'],
                        ['neon', '霓虹猫系'],
                        ['sunset', '暮光暖房'],
                      ] as const
                    ).map(([id, label]) => {
                      const active =
                        lookDevQa.lightingPreset === 'default' &&
                        (lookDevQa.roomLook ?? 'cream') === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            onLookDevQaChange({
                              ...lookDevQa,
                              lightingPreset: 'default',
                              roomLook: id,
                            })
                          }
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-2 text-[11px] font-medium"
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Camera Director */}
              <div className="space-y-2">
                <SectionHeading
                  title="多机位导演"
                  meta={
                    cameraMode === 'wide'
                      ? 'FOV 46°'
                      : cameraMode === 'free_orbit'
                        ? '360°'
                        : 'FOV 30°–32°'
                  }
                />
                <div className="grid grid-cols-5 gap-1.5">
                  {CAMERA_DIRECTOR_ITEMS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={cameraMode === item.id}
                      onClick={() => onCameraModeChange(item.id)}
                      className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-xs font-medium"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Room Navigation, Roam Lock & Interactive Prop Guide */}
              {(onGuideToZone || onAutonomousRoamChange || onTriggerRoomProp) && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-3">
                    <SectionHeading
                      title="房间位置引导 & 巡游"
                      meta={autonomousRoam ? '自由漫步中' : '已定格当前区'}
                      action={
                        onAutonomousRoamChange ? (
                          <button
                            type="button"
                            aria-pressed={!autonomousRoam}
                            onClick={() => onAutonomousRoamChange(!autonomousRoam)}
                            className={`neeko-option neeko-tap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                              !autonomousRoam
                                ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)] ring-1 ring-inset ring-[var(--neeko-accent-border)]'
                                : 'text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]'
                            }`}
                          >
                            {autonomousRoam ? '暂停巡游' : '恢复巡游'}
                          </button>
                        ) : null
                      }
                    />
                    {onGuideToZone && (
                      <div className="grid grid-cols-4 gap-1.5">
                        {ROOM_ZONE_ITEMS.map((zone) => {
                          const active = activeRoomZone === zone.id;
                          return (
                            <button
                              key={zone.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onGuideToZone(zone.id)}
                              title={`引导 Neeko 步行前往${zone.label}（${zone.hint}）`}
                              className="neeko-chip neeko-option neeko-tap flex flex-col items-center rounded-xl px-1.5 py-2 text-center"
                            >
                              <span className="text-[11px] font-semibold">{zone.label}</span>
                              <span className="mt-0.5 text-[10px] text-[var(--neeko-ink-muted)]">
                                {zone.hint}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {onTriggerRoomProp && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-[var(--neeko-ink-muted)]">
                          <span>场景可交互家具</span>
                          <span className="font-mono text-[10px]">{ROOM_PROP_ITEMS.length} 处 · 点按触发</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {ROOM_PROP_ITEMS.map((prop) => (
                            <button
                              key={prop.id}
                              type="button"
                              onClick={() => onTriggerRoomProp(prop.id)}
                              className="neeko-chip neeko-option neeko-tap rounded-full px-2.5 py-1 text-[11px] font-medium"
                            >
                              {prop.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="neeko-divider-h" />

              {/* Precision Hairline Sliders */}
              <div className="space-y-3">
                <SectionHeading
                  title="光影质感微调"
                  action={
                    <button
                      type="button"
                      onClick={onResetLookTuning}
                      className="text-[11px] text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]"
                    >
                      重置
                    </button>
                  }
                />

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--neeko-ink-secondary)]">色温偏移（冷 ↔ 暖）</span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink)]">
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
                    style={rangeFillStyle(lookTuning.warmthOffset, -1, 1)}
                    className="neeko-slider"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--neeko-ink-secondary)]">边缘光 Rim Light</span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink)]">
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
                    style={rangeFillStyle(lookTuning.rimLightIntensity, 0, 2)}
                    className="neeko-slider"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--neeko-ink-secondary)]">环境亮度倍率</span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink)]">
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
                    style={rangeFillStyle(lookTuning.brightnessMultiplier, 0.5, 1.5)}
                    className="neeko-slider"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--neeko-ink-secondary)]">MToon 阴影柔度</span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink)]">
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
                    style={rangeFillStyle(lookTuning.shadeSoftnessOffset, -0.5, 0.5)}
                    className="neeko-slider"
                  />
                </label>
              </div>

              <div className="neeko-divider-h" />

              {/* Outfit, Accessories, VFX & Motion */}
              {outfitVisibility && onOutfitVisibilityChange && (
                <div className="space-y-3">
                  <SectionHeading
                    title="换装与饰品"
                    action={
                      <div className="flex gap-1">
                        <button
                          type="button"
                          aria-pressed={outfit === 'work'}
                          onClick={() => {
                            onOutfitVisibilityChange({ ...DEFAULT_WORK_OUTFIT });
                            onOutfitChange?.('work');
                          }}
                          className="neeko-chip neeko-option rounded-full px-2.5 py-1 text-[11px] font-medium"
                        >
                          写码
                        </button>
                        <button
                          type="button"
                          aria-pressed={outfit === 'off_duty'}
                          onClick={() => {
                            onOutfitVisibilityChange({ ...DEFAULT_OFF_DUTY_OUTFIT });
                            onOutfitChange?.('off_duty');
                          }}
                          className="neeko-chip neeko-option rounded-full px-2.5 py-1 text-[11px] font-medium"
                        >
                          休闲
                        </button>
                      </div>
                    }
                  />

                  {!vrmAsset || availableOutfitNodes.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {availableOutfitNodes.map((item) => {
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
                            className="neeko-chip neeko-option neeko-tap min-w-[54px] flex-1 rounded-xl px-2 py-1.5 text-[11px] font-medium"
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
                          className="neeko-chip neeko-option neeko-tap min-w-[54px] flex-1 rounded-xl px-2 py-1.5 text-[11px] font-medium"
                        >
                          呼吸
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[var(--neeko-ink-muted)]">
                      当前模型未配置独立饰品节点
                    </p>
                  )}

                  {vfxOverride && onVfxOverrideChange && (
                    <div className="space-y-2 pt-1">
                      <SectionHeading
                        title="漫画眼神 & 头顶特效"
                        action={
                          <button
                            type="button"
                            onClick={() =>
                              onVfxOverrideChange({ eye: null, head: null, forceBlushPout: false })
                            }
                            className="text-[11px] text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]"
                          >
                            清除
                          </button>
                        }
                      />
                      <div className="grid grid-cols-4 gap-1.5">
                        {VFX_EYE_ITEMS.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={vfxOverride.eye === item.id}
                            onClick={() =>
                              onVfxOverrideChange({
                                ...vfxOverride,
                                eye: vfxOverride.eye === item.id ? null : item.id,
                              })
                            }
                            className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                          >
                            {item.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          aria-pressed={vfxOverride.forceBlushPout}
                          onClick={() =>
                            onVfxOverrideChange({
                              ...vfxOverride,
                              forceBlushPout: !vfxOverride.forceBlushPout,
                            })
                          }
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                        >
                          脸红嘟嘴
                        </button>
                        {VFX_HEAD_ITEMS.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={vfxOverride.head === item.id}
                            onClick={() =>
                              onVfxOverrideChange({
                                ...vfxOverride,
                                head: vfxOverride.head === item.id ? null : item.id,
                              })
                            }
                            className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {onMotionSlotChange && (
                    <div className="space-y-2 pt-1">
                      <SectionHeading
                        title="招牌动作试播"
                        meta={`${resolvedMotionSlots.length} 项`}
                      />
                      <div className="grid grid-cols-4 gap-1.5">
                        {resolvedMotionSlots.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={activeMotionSlot === item.id}
                            onClick={() => onMotionSlotChange(item.id)}
                            title={item.loaded ? `${item.label}（VRMA 就绪）` : `${item.label}（程序动画回退）`}
                            className={`neeko-chip neeko-option neeko-tap truncate rounded-xl px-1 py-1.5 text-[11px] font-medium ${
                              item.loaded ? '' : 'opacity-75'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {onStageDanceChange && (stageDanceOptions.length > 0 || onPickVrmaFile) && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2">
                    <SectionHeading
                      title="中央舞台舞蹈 & VRMA"
                      meta={stageDanceOptions.length > 0 ? `${stageDanceOptions.length} 首` : undefined}
                      action={
                        <div className="flex items-center gap-2">
                          {onPickVrmaFile && (
                            <button
                              type="button"
                              onClick={() => vrmaInputRef.current?.click()}
                              className="text-[11px] font-medium text-[var(--neeko-accent)] hover:underline"
                            >
                              + 载入 .vrma
                            </button>
                          )}
                          {activeStageDance && (
                            <button
                              type="button"
                              onClick={() => onStageDanceChange(null)}
                              className="text-[11px] font-medium text-[var(--neeko-danger)]"
                            >
                              停止
                            </button>
                          )}
                        </div>
                      }
                    />
                    {onPickVrmaFile && (
                      <input
                        ref={vrmaInputRef}
                        type="file"
                        accept=".vrma"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (file) {
                            onPickVrmaFile(file);
                          }
                        }}
                      />
                    )}
                    {stageDanceOptions.length > 0 ? (
                      <div className="grid grid-cols-2 gap-2">
                        {stageDanceOptions.map((item) => {
                          const active = activeStageDance === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onStageDanceChange(active ? null : item.id)}
                              className="neeko-chip neeko-option neeko-tap flex items-center justify-between gap-1.5 rounded-xl px-3 py-2 text-left text-xs font-medium"
                            >
                              <span className="truncate">{item.label}</span>
                              {item.isCustom && (
                                <span className="shrink-0 font-mono text-[10px] text-[var(--neeko-ink-muted)]">
                                  本地
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--neeko-ink-muted)]">
                        暂未发现舞台舞曲，可点击右上角载入本地 `.vrma` 或直接拖入窗口。
                      </p>
                    )}
                  </div>
                </>
              )}

              <div className="neeko-divider-h" />

              {/* Neon Theme & Weather */}
              <div className="space-y-3">
                <div className="space-y-2">
                  <SectionHeading title="灯带主题" />
                  <div className="grid grid-cols-4 gap-1.5">
                    {NEON_THEME_ITEMS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={neonTheme === item.id}
                        onClick={() => onNeonThemeChange(item.id)}
                        className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <SectionHeading title="窗外天气" />
                  <div className="grid grid-cols-5 gap-1.5">
                    {WEATHER_OVERRIDE_ITEMS.map((item) => (
                      <button
                        key={item.id ?? 'auto'}
                        type="button"
                        aria-pressed={weatherOverride === item.id}
                        onClick={() => onWeatherOverrideChange(item.id)}
                        className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="neeko-divider-h" />

              {/* Model & VRM Hot-Swap (Includes developer built-in sample switcher) */}
              <div className="space-y-3">
                <SectionHeading
                  title="模型与 VRM 试穿"
                  meta={vrmAsset ? `VRM ${vrmAsset.metaVersion}.x` : '占位体'}
                />
                {vrmAsset && (
                  <p className="text-[11px] tabular-nums text-[var(--neeko-ink-muted)]">
                    {vrmAsset.name} · 身高 {vrmAsset.metrics.height.toFixed(2)}m · MToon{' '}
                    {vrmAsset.mtoonSnapshots.length}
                  </p>
                )}

                {onCharacterSetChange && (
                  <div className="grid grid-cols-2 gap-2">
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
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-2 text-[11px] font-medium disabled:opacity-50"
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {onSelectVrmCatalogEntry ? (
                  <div className="space-y-2">
                    <SectionHeading
                      title="3D 模型列表（动态读取）"
                      meta={`${vrmCatalog.length} 个`}
                      action={
                        onRefreshCatalogs ? (
                          <button
                            type="button"
                            onClick={onRefreshCatalogs}
                            className="text-[11px] text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]"
                          >
                            刷新列表
                          </button>
                        ) : null
                      }
                    />
                    <div className="grid grid-cols-2 gap-2">
                      {vrmCatalog.map((entry) => {
                        const selected = !activeLocalVrmId && resolvedActiveVrmId === entry.id;
                        const availability =
                          vrmAvailability?.[entry.id] ??
                          (entry.id === 'v3' || entry.id === 'g7'
                            ? neekoModelAvailability?.[entry.id]
                            : undefined) ??
                          'unknown';
                        const missing = availability === 'missing';
                        const sizeText =
                          entry.sizeMb !== null ? `${entry.sizeMb.toFixed(1)} MB` : '内置样模';
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            disabled={!rendererReady || vrmLoading || modelSwitching}
                            aria-pressed={selected}
                            onClick={() => onSelectVrmCatalogEntry(entry)}
                            title={entry.label}
                            className="neeko-chip neeko-option neeko-tap flex flex-col items-start rounded-xl px-3 py-2 text-left disabled:opacity-50"
                          >
                            <span className="w-full truncate text-[11px] font-semibold">
                              {entry.shortLabel}
                            </span>
                            <span
                              className={`mt-0.5 font-mono text-[10px] tabular-nums ${
                                missing
                                  ? 'text-[var(--neeko-warn)]'
                                  : 'text-[var(--neeko-ink-muted)]'
                              }`}
                            >
                              {missing ? `未下载 · ${sizeText}` : sizeText}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {localVrmEntries.length > 0 && onSelectLocalVrm && (
                      <div className="space-y-1.5 pt-1">
                        <SectionHeading
                          title="本次已载入的本地模型"
                          meta={`${localVrmEntries.length} 个`}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          {localVrmEntries.map((localEntry) => {
                            const selected = activeLocalVrmId === localEntry.id;
                            return (
                              <button
                                key={localEntry.id}
                                type="button"
                                disabled={!rendererReady || vrmLoading || modelSwitching}
                                aria-pressed={selected}
                                onClick={() => onSelectLocalVrm(localEntry)}
                                className="neeko-chip neeko-option neeko-tap flex flex-col items-start rounded-xl px-3 py-2 text-left disabled:opacity-50"
                              >
                                <span className="w-full truncate text-[11px] font-semibold">
                                  {localEntry.label}
                                </span>
                                <span className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-muted)]">
                                  本地 · {localEntry.sizeMb.toFixed(1)} MB
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {onNeekoModelChange && (
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            { id: 'v3', label: '3D · Neeko v3', sizeLabel: '23.4 MB' },
                            { id: 'g7', label: '3D · G7 经典', sizeLabel: '23.4 MB' },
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
                              className="neeko-chip neeko-option neeko-tap flex flex-col items-center justify-center rounded-xl py-1.5 text-[11px] font-medium disabled:opacity-50"
                            >
                              <span>{option.label}</span>
                              {missing && (
                                <span className="text-[10px] text-[var(--neeko-warn)]">
                                  未下载 · {option.sizeLabel}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {onSwitchBuiltInModel && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={!rendererReady || modelSwitching}
                          aria-pressed={activeModelPreset === 'neeko'}
                          onClick={() => onSwitchBuiltInModel('neeko')}
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium disabled:opacity-50"
                        >
                          Neeko 本体
                        </button>
                        <button
                          type="button"
                          disabled={!rendererReady || modelSwitching}
                          aria-pressed={activeModelPreset === 'sample'}
                          onClick={() => onSwitchBuiltInModel('sample')}
                          className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium disabled:opacity-50"
                        >
                          {modelSwitching && activeModelPreset === 'neeko' ? '切换中…' : '标准样模'}
                        </button>
                      </div>
                    )}
                  </>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".vrm"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                      onPickVrmFile(file);
                    }
                  }}
                />

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={vrmLoading}
                    aria-busy={vrmLoading}
                    onClick={() => fileInputRef.current?.click()}
                    className="neeko-btn-accent neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-2 text-xs font-semibold disabled:opacity-50"
                  >
                    {vrmLoading && <span className="neeko-spinner" aria-hidden="true" />}
                    <span>{vrmLoading ? '解析中…' : '选择本地 .vrm 试穿'}</span>
                  </button>
                  {vrmAsset && (
                    <button
                      type="button"
                      onClick={onResetToPlaceholder}
                      className="neeko-chip neeko-option neeko-tap rounded-full px-3.5 py-2 text-xs font-medium"
                    >
                      占位体
                    </button>
                  )}
                </div>
              </div>

              {/* Collapsible Developer LookDev QA */}
              {onLookDevQaChange && (
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      aria-expanded={qaOpen}
                      aria-controls="creator-lookdev-qa-panel"
                      onClick={() => setQaOpen((prev) => !prev)}
                      className="neeko-btn-ghost neeko-tap flex w-full items-center justify-between rounded-xl px-2 py-1.5 text-left"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-secondary)] uppercase">
                          开发者 · LookDev QA
                        </span>
                        <span className="rounded-full bg-[var(--neeko-warn-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--neeko-warn)]">
                          9-in-1
                        </span>
                      </div>
                      <svg
                        viewBox="0 0 12 12"
                        aria-hidden="true"
                        className={`h-3 w-3 shrink-0 text-[var(--neeko-ink-muted)] transition-transform duration-300 ${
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
                        <div className="space-y-3.5 pt-2">
                          <div className="space-y-1.5">
                            <div className="text-[11px] text-[var(--neeko-ink-muted)]">布光预设</div>
                            <div className="grid grid-cols-4 gap-1.5">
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
                                  className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          {onRenderingProfileChange && (
                            <div className="space-y-1.5">
                              <div className="text-[11px] text-[var(--neeko-ink-muted)]">渲染管线</div>
                              <div className="grid grid-cols-2 gap-1.5">
                                {RENDERING_PROFILE_CATALOG.map((item) => (
                                  <button
                                    key={item.id}
                                    type="button"
                                    aria-pressed={renderingProfileId === item.id}
                                    onClick={() => onRenderingProfileChange(item.id)}
                                    className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                                  >
                                    {item.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <div className="text-[11px] text-[var(--neeko-ink-muted)]">ToneMapping</div>
                            <div className="grid grid-cols-3 gap-1.5">
                              {(['AgX', 'Neutral', 'ACES'] as const).map(
                                (tm: LookDevToneMappingMode) => (
                                  <button
                                    key={tm}
                                    type="button"
                                    aria-pressed={lookDevQa.toneMapping === tm}
                                    onClick={() =>
                                      onLookDevQaChange({ ...lookDevQa, toneMapping: tm })
                                    }
                                    className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 font-mono text-[11px] font-medium"
                                  >
                                    {tm}
                                  </button>
                                ),
                              )}
                            </div>
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="tabular-nums text-[var(--neeko-ink-muted)]">
                                转盘 {Math.round(lookDevQa.turntableAzimuthDeg)}° / 仰角{' '}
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
                                  className="neeko-chip neeko-option rounded-full px-2 py-0.5 text-[10px] font-medium"
                                >
                                  {lookDevQa.turntableAutoSpin ? '旋转中' : '自动'}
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
                                  className="neeko-chip neeko-option rounded-full px-2 py-0.5 text-[10px] font-medium"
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
                              style={rangeFillStyle(lookDevQa.turntableAzimuthDeg, 0, 360)}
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
                              style={rangeFillStyle(lookDevQa.turntableElevationDeg, 10, 75)}
                              className="neeko-slider"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11px] text-[var(--neeko-ink-muted)]">相机焦段</div>
                            <div className="grid grid-cols-4 gap-1.5">
                              {(
                                [
                                  { id: null, label: '自动' },
                                  { id: 28, label: '28°' },
                                  { id: 34, label: '34°' },
                                  { id: 45, label: '45°' },
                                ] as ReadonlyArray<{ id: LookDevFovPreset | null; label: string }>
                              ).map((item) => (
                                <button
                                  key={String(item.id)}
                                  type="button"
                                  aria-pressed={lookDevQa.fovOverride === item.id}
                                  onClick={() =>
                                    onLookDevQaChange({ ...lookDevQa, fovOverride: item.id })
                                  }
                                  className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11px] text-[var(--neeko-ink-muted)]">
                              审片视图 & 素描明度
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                              {(
                                [
                                  { id: 'normal', label: '正常' },
                                  { id: 'silhouette', label: '剪影' },
                                  { id: 'unlit', label: '无光' },
                                ] as ReadonlyArray<{ id: LookDevViewMode; label: string }>
                              ).map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  aria-pressed={lookDevQa.viewMode === item.id}
                                  onClick={() =>
                                    onLookDevQaChange({ ...lookDevQa, viewMode: item.id })
                                  }
                                  className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                                >
                                  {item.label}
                                </button>
                              ))}
                              <button
                                type="button"
                                aria-pressed={lookDevQa.grayscale}
                                onClick={() =>
                                  onLookDevQaChange({
                                    ...lookDevQa,
                                    grayscale: !lookDevQa.grayscale,
                                  })
                                }
                                className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                              >
                                黑白
                              </button>
                            </div>
                          </div>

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
                              className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                            >
                              脸影：{lookDevQa.faceReceiveShadow ? '开影' : '隔离'}
                            </button>
                            <button
                              type="button"
                              aria-pressed={lookDevQa.bloomGuard}
                              onClick={() =>
                                onLookDevQaChange({
                                  ...lookDevQa,
                                  bloomGuard: !lookDevQa.bloomGuard,
                                })
                              }
                              className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                            >
                              Bloom：{lookDevQa.bloomGuard ? '限幅' : '关闭'}
                            </button>
                            <button
                              type="button"
                              aria-pressed={lookDevQa.faceSdfEnabled}
                              onClick={() =>
                                onLookDevQaChange({
                                  ...lookDevQa,
                                  faceSdfEnabled: !lookDevQa.faceSdfEnabled,
                                })
                              }
                              className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                            >
                              Face SDF：{lookDevQa.faceSdfEnabled ? '开' : '关'}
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
                              className="neeko-chip neeko-option neeko-tap rounded-xl py-1.5 text-[11px] font-medium"
                            >
                              IBL：{lookDevQa.iblEnabled ? '开' : '关'}
                            </button>
                          </div>

                          {lookDevQa.faceSdfEnabled && (
                            <div className="grid grid-cols-2 gap-3">
                              <label className="flex flex-col gap-1 text-[11px] text-[var(--neeko-ink-muted)]">
                                <span className="flex justify-between">
                                  <span>SDF 柔度</span>
                                  <span className="font-mono tabular-nums text-[var(--neeko-ink)]">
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
                                  style={rangeFillStyle(lookDevQa.faceSdfSoftness, 0.01, 0.2)}
                                  className="neeko-slider"
                                />
                              </label>
                              <label className="flex flex-col gap-1 text-[11px] text-[var(--neeko-ink-muted)]">
                                <span className="flex justify-between">
                                  <span>2D SSS</span>
                                  <span className="font-mono tabular-nums text-[var(--neeko-ink)]">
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
                                  style={rangeFillStyle(lookDevQa.faceSdfSssIntensity, 0, 0.8)}
                                  className="neeko-slider"
                                />
                              </label>
                            </div>
                          )}

                          <div className="flex items-center gap-1.5">
                            <div className="grid flex-1 grid-cols-4 gap-1">
                              {([1, 0.5, 0.2, 0.1] as const).map((ts) => (
                                <button
                                  key={ts}
                                  type="button"
                                  aria-pressed={Math.abs(lookDevQa.timeScale - ts) < 0.01}
                                  onClick={() => onLookDevQaChange({ ...lookDevQa, timeScale: ts })}
                                  className="neeko-chip neeko-option neeko-tap rounded-xl py-1 font-mono text-[11px]"
                                >
                                  {ts}x
                                </button>
                              ))}
                            </div>
                            {onResetLookDevQa && (
                              <button
                                type="button"
                                onClick={onResetLookDevQa}
                                className="neeko-chip neeko-option neeko-tap shrink-0 rounded-xl px-2.5 py-1 text-[11px]"
                              >
                                重置 QA
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 3: VOICE & LIP-SYNC */}
          {activeTab === 'voice' && (
            <div className="space-y-5">
              {(onAudioMutedChange || onAudioVolumeChange) && (
                <>
                  <div className="space-y-2.5">
                    <SectionHeading
                      title="全局声音与拟音输出"
                      meta={audioMuted ? '已静音' : `${Math.round(audioVolume * 100)}%`}
                      action={
                        onAudioMutedChange ? (
                          <button
                            type="button"
                            aria-pressed={audioMuted}
                            onClick={() => onAudioMutedChange(!audioMuted)}
                            className={`neeko-option neeko-tap inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                              audioMuted
                                ? 'bg-[var(--neeko-danger-soft)] text-[var(--neeko-danger)]'
                                : 'text-[var(--neeko-ink-muted)] hover:text-[var(--neeko-ink)]'
                            }`}
                          >
                            {audioMuted ? <IconVolumeMute size={12} /> : <IconSpeaker size={12} />}
                            <span>{audioMuted ? '取消静音' : '一键静音'}</span>
                          </button>
                        ) : null
                      }
                    />
                    {onAudioVolumeChange && (
                      <label className="block space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[var(--neeko-ink-secondary)]">
                            语音播报 & 房间拟音主音量
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[var(--neeko-ink)]">
                            {audioMuted ? '0%' : `${Math.round(audioVolume * 100)}%`}
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="全局主音量"
                          min={0}
                          max={1}
                          step={0.05}
                          value={audioMuted ? 0 : audioVolume}
                          onChange={(e) => onAudioVolumeChange(Number(e.target.value))}
                          style={rangeFillStyle(audioMuted ? 0 : audioVolume, 0, 1)}
                          className="neeko-slider"
                        />
                      </label>
                    )}
                  </div>
                  <div className="neeko-divider-h" />
                </>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={simulatedSpeech}
                  onClick={() => onSimulatedSpeechChange(!simulatedSpeech)}
                  className="neeko-chip neeko-option rounded-2xl px-3.5 py-3 text-left"
                >
                  <div className="text-xs font-semibold text-[var(--neeko-ink)]">模拟说话口型</div>
                  <div className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                    {simulatedSpeech ? '运行中（静音语流）' : '纯离线 · HTTP 可用'}
                  </div>
                </button>

                <button
                  type="button"
                  disabled={micPending}
                  aria-busy={micPending || undefined}
                  aria-pressed={micActive}
                  onClick={onToggleMic}
                  className={`neeko-chip neeko-option rounded-2xl px-3.5 py-3 text-left ${
                    micPending ? 'neeko-busy opacity-80' : ''
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--neeko-ink)]">麦克风实时口型</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--neeko-ink-muted)]">
                    {micPending && <span className="neeko-spinner" aria-hidden="true" />}
                    <span>
                      {micPending ? '请求权限…' : micActive ? '采集中（点击关闭）' : '需 HTTPS / 本地'}
                    </span>
                  </div>
                </button>
              </div>

              <div className="neeko-divider-h" />

              <div className="space-y-2.5">
                <SectionHeading
                  title="单音素按住验收"
                  meta={activeManualViseme ?? 'sil'}
                />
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
                <>
                  <div className="neeko-divider-h" />
                  <div className="space-y-2 text-[11px]">
                    <SectionHeading
                      title="语音编排遥测"
                      meta={`#${voiceState.telemetry.turnId} · ${voiceState.status}`}
                    />
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[var(--neeko-ink-secondary)]">
                      <div>
                        气口触发：
                        <span className="font-mono text-[var(--neeko-ink)] tabular-nums">
                          {voiceState.telemetry.fillerTriggered
                            ? voiceState.telemetry.fillerId ?? '是'
                            : '否'}
                        </span>
                      </div>
                      <div>
                        首声：
                        <span className="font-mono text-[var(--neeko-ink)] tabular-nums">
                          {voiceState.telemetry.fillerFirstSoundMs !== null
                            ? `${voiceState.telemetry.fillerFirstSoundMs}ms`
                            : '--'}{' '}
                          /{' '}
                          {voiceState.telemetry.ttsFirstPacketMs !== null
                            ? `${voiceState.telemetry.ttsFirstPacketMs}ms`
                            : '--'}
                        </span>
                      </div>
                      <div className="col-span-2 truncate">
                        Directive：
                        <span className="font-mono text-[var(--neeko-ink)]">
                          {voiceState.telemetry.directive
                            ? JSON.stringify(voiceState.telemetry.directive)
                            : '—'}
                        </span>
                      </div>
                      <div className="col-span-2">
                        护栏：
                        <span className="font-mono text-[var(--neeko-ink)]">
                          {voiceState.telemetry.guardFlags.length > 0
                            ? voiceState.telemetry.guardFlags.join(', ')
                            : '无'}
                        </span>
                      </div>
                      <div className="col-span-2">
                        预热缓存：
                        <span className="font-mono tabular-nums text-[var(--neeko-ink)]">
                          {voiceState.telemetry.warmupCachedCount}/
                          {voiceState.telemetry.warmupTotalCount} ·{' '}
                          {voiceState.telemetry.warmupState}
                        </span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 4: SIMULATION & MEMORY */}
          {activeTab === 'simulate' && (
            <div className="space-y-5">
              {connectionMode !== 'online' && (
                <div className="rounded-2xl border border-[var(--neeko-warn-border)] bg-[var(--neeko-warn-soft)] px-3.5 py-2.5 text-[11px] leading-relaxed text-[var(--neeko-ink)]">
                  离线预览模式。运行{' '}
                  <code className="rounded bg-[var(--neeko-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px]">
                    pnpm dev:live
                  </code>{' '}
                  即可贯通 Gateway → Brain → Memory 全链路。
                </div>
              )}

              <div className="space-y-2.5">
                <SectionHeading title="事件触发模拟" />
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
                        className={`neeko-chip neeko-option flex flex-col items-start rounded-2xl px-3 py-2.5 text-left ${
                          busy ? 'neeko-busy' : 'disabled:opacity-50'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-1">
                          <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[var(--neeko-ink)]">
                            {busy && <span className="neeko-spinner" aria-hidden="true" />}
                            <span className="truncate">{busy ? '投递中…' : item.label}</span>
                          </span>
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: item.dotColor }}
                          />
                        </div>
                        <span className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                          {item.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="neeko-divider-h" />

              <div className="space-y-3">
                <SectionHeading
                  title="Brain 记忆摘要"
                  action={
                    onOpenDeskBrief ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenDeskBrief();
                        }}
                        className="text-[11px] font-semibold text-[var(--neeko-accent)] hover:underline"
                      >
                        查看桌面日记
                      </button>
                    ) : null
                  }
                />
                {memorySummary ? (
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-2xl bg-[var(--neeko-surface-subtle)] py-2.5">
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--neeko-ink)]">
                        {memorySummary.diaryCount}
                      </div>
                      <div className="text-[11px] text-[var(--neeko-ink-muted)]">观察日记</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--neeko-surface-subtle)] py-2.5">
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--neeko-ink)]">
                        {memorySummary.noteCount}
                      </div>
                      <div className="text-[11px] text-[var(--neeko-ink-muted)]">主题笔记</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--neeko-surface-subtle)] py-2.5">
                      <div className="font-mono text-sm font-semibold tabular-nums text-[var(--neeko-ink)]">
                        {memorySummary.pendingApprovalCount}
                      </div>
                      <div className="text-[11px] text-[var(--neeko-ink-muted)]">待审批单</div>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">
                    连上 Gateway 后实时展示观察日记、主题笔记与挂起审批数。
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: PERFORMANCE */}
          {activeTab === 'perf' && (
            <div className="space-y-5">
              {caps.show3DQualityAndFps && (
                <div className="space-y-2.5">
                  <SectionHeading title="画质与功耗档位" />
                  <div className="grid grid-cols-3 gap-2">
                    {QUALITY_TIER_ITEMS.map((tier) => (
                      <button
                        key={tier.id}
                        type="button"
                        aria-pressed={qualityTier === tier.id}
                        onClick={() => onQualityTierChange(tier.id)}
                        className="neeko-chip neeko-option neeko-tap rounded-2xl px-2.5 py-2 text-left"
                      >
                        <div className="text-xs font-semibold text-[var(--neeko-ink)]">
                          {tier.label}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-muted)]">
                          {tier.hint}
                        </div>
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
                  className="neeko-chip neeko-option rounded-2xl px-3.5 py-3 text-left"
                >
                  <div className="text-xs font-semibold text-[var(--neeko-ink)]">性能监视条</div>
                  <div className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                    {showTelemetry ? '已开启 (~3Hz)' : 'FPS / Draw Calls'}
                  </div>
                </button>

                {caps.show3DQualityAndFps && (
                  <button
                    type="button"
                    aria-pressed={force30fps}
                    onClick={() => onForce30fpsChange(!force30fps)}
                    className="neeko-chip neeko-option rounded-2xl px-3.5 py-3 text-left"
                  >
                    <div className="text-xs font-semibold text-[var(--neeko-ink)]">锁定 30fps 省电</div>
                    <div className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
                      {force30fps ? '已锁定 30Hz' : '自动 60 ↔ 30Hz'}
                    </div>
                  </button>
                )}
              </div>

              <div className="neeko-divider-h" />

              <div className="space-y-1.5 text-[11px] leading-relaxed text-[var(--neeko-ink-muted)]">
                <div className="font-semibold text-[var(--neeko-ink-secondary)]">
                  {caps.is2D ? '2D Live2D · WebGL2 渲染护栏' : '3D Loft · 表现力优先渲染护栏'}
                </div>
                {caps.is2D ? (
                  <>
                    <p>• 后台自动 0fps 停帧，切回前台无缝恢复。</p>
                    <p>• 支持 WebGL2 上下文丢失自动重建纹理与着色器。</p>
                  </>
                ) : (
                  <>
                    <p>• 按需帧循环：交互 60fps / 静置 6s 自动 30fps / 后台 0fps。</p>
                    <p>• 零热路径 GC，严禁 useFrame 触发 React setState。</p>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
