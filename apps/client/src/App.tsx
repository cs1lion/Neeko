import {
  NEEKO_G7_ANIME_PROFILE,
  type RenderingProfile,
} from '@neeko/rendering-core';
import {
  createIdleAmbientState,
  createInitialEmotionState,
  decayMood,
  emotionToAvatarHint,
  evaluateEmotionMoment,
  type ActiveCallInvite,
  type ApprovalDecision,
  type CameraDirectorMode,
  type DeskBriefResponse,
  type EmotionMomentType,
  type EmotionState,
  type LlmModelSelectionState,
  type RoomNeonTheme,
  type RoomQualityTier,
  type RoomWeatherCondition,
  type RoomZoneId,
  type SimulationScenario,
  type VoiceBodyOutfit,
} from '@neeko/protocol';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from 'react';
import { ApprovalCardOverlay } from './components/ApprovalCardOverlay.js';
import { CallInviteOverlay } from './components/CallInviteOverlay.js';
import { ConnectionBadge } from './components/ConnectionBadge.js';
import { MomentCaptionPill, type LiveCaptionMeta } from './components/MomentCaptionPill.js';
import { MOTION_DURATION, useFocusTrap, usePresence } from './ui/continuity.js';

const CreatorDrawer = lazy(() =>
  import('./components/CreatorDrawer.js').then((m) => ({ default: m.CreatorDrawer })),
);
const DeskBriefDrawer = lazy(() =>
  import('./components/DeskBriefDrawer.js').then((m) => ({ default: m.DeskBriefDrawer })),
);
const SelfAwarenessDrawer = lazy(() =>
  import('./components/SelfAwarenessDrawer.js').then((m) => ({
    default: m.SelfAwarenessDrawer,
  })),
);
const Live2DCanvas = lazy(() =>
  import('./scene/Live2DCanvas.js').then((m) => ({ default: m.Live2DCanvas })),
);
import { ModelSwitcherPopover } from './components/ModelSwitcherPopover.js';
import { OwnerAuthOverlay } from './components/OwnerAuthOverlay.js';
import {
  RoomChatPanel,
  buildRoomChatEntries,
  type RoomUserMessage,
} from './components/RoomChatCapsule.js';
import { ShortcutGuideOverlay } from './components/ShortcutGuideOverlay.js';
import { SpatialCommandDock } from './components/SpatialCommandDock.js';
import { StatusToast, type ToastMessage } from './components/StatusToast.js';
import { TapFeedbackLayer } from './components/TapFeedbackLayer.js';
import { TelemetryPill } from './components/TelemetryPill.js';
import {
  IconAperture,
  IconAutoTheme,
  IconEye,
  IconEyeOff,
  IconKeyboard,
  IconMoon,
  IconSparkles,
  IconSpeaker,
  IconSun,
  IconVolumeMute,
} from './ui/icons.js';
import { resolveNeekoShortcut } from './ui/shortcuts.js';
import {
  appendTapBurst,
  createTapBurst,
  getNextBurstPruneDelayMs,
  pruneExpiredTapBursts,
  type TapBurst,
  type TapBurstKind,
} from './ui/tap-feedback.js';
import {
  cycleUiThemePreference,
  getUiThemePreferenceLabel,
  loadUiThemePreference,
  resolveMoodAura,
  resolveUiTheme,
  saveUiThemePreference,
  type UiThemePreference,
} from './ui/theme.js';
import {
  INITIAL_VOICE_TELEMETRY,
  type VoiceSessionController,
  type VoiceSessionUiState,
} from './audio/voice-session-controller.js';
import { getCurrentBeijingHour } from './engine/lighting-composer.js';
import { createDefaultLookDevQaState, type LookDevQaState } from './engine/lookdev-qa.js';
import { getMomentPresetMeta, type MomentPresetMeta } from './engine/moment-presets.js';
import {
  DEFAULT_LOOK_TUNING,
  DEFAULT_OFF_DUTY_OUTFIT,
  DEFAULT_PLACEHOLDER_METRICS,
  DEFAULT_WORK_OUTFIT,
  type BaseMotionSlot,
  type ChoreographyMotionSlot,
  type ChoreographyPresetId,
  type CreatorTab,
  type LookTuning,
  type OutfitVisibilityMap,
  type VfxOverrideState,
  type VowelViseme,
} from './engine/types.js';
import { CHOREOGRAPHY_PRESETS } from './engine/choreography-engine.js';
import type { ExpressionCapabilitiesManifestLike } from './engine/expression-mapper.js';
import type { InteractiveTargetId } from './engine/room-interaction-engine.js';
import {
  computeOrbitPresetPose,
  getOrbitPresetFov,
  type OrbitFocusPreset,
} from './engine/orbit-camera.js';

const CAMERA_MODE_CYCLE: readonly { id: CameraDirectorMode; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'wide', label: '全景' },
  { id: 'desk', label: '工位' },
  { id: 'follow', label: '跟随' },
];
import { extractCallIdFromSearch } from './live/auth-state.js';
import type { LiveConnectionState } from './live/connection-machine.js';
import {
  fetchDeskBrief,
  fetchLlmModels,
  fetchSelfAwareness,
  postDebugEmotion,
  postSimulateEvent,
  selectLlmModel,
  type SelfAwarenessView,
} from './live/gateway-client.js';
import { NeekoCanvas } from './scene/NeekoCanvas.js';
import {
  createSceneBridge,
  type ClientRenderingProfileId,
  type TelemetrySnapshot,
} from './scene/scene-bridge.js';
import { ClientSessionOrchestrator } from './session/client-session-orchestrator.js';
import {
  DEFAULT_LIVE2D_SET_ID,
  MOTION_BY_ID,
  normalizeLive2DSetId,
  type Live2DAssetSetId,
  type NeekoLive2DPlayer,
} from '@neeko/live2d';
import type { FoleyCategory } from './audio/foley-bank.js';
import {
  buildDynamicMotionSlotOptions,
  buildDynamicStageDanceOptions,
  FALLBACK_LIVE2D_SETS,
  loadLive2DSetCatalog,
  loadVrmCatalog,
  parseVrmManifest,
  probeBinaryAssetAvailability,
  resolveRenderingProfileCatalogItem,
  type AssetAvailability,
  type Live2DSetCatalogEntry,
  type LocalVrmEntry,
  type VrmCatalogEntry,
} from './catalog/asset-catalog.js';
import {
  BodyHotSwapController,
  mapAvatarCommandToLive2D,
  syncLive2DLipSyncFromBridge,
} from './session/body-hotswap.js';
import { createSceneBridgeSessionPort } from './session/scene-bridge-port.js';
import {
  disposeLoadedVrm,
  loadVrmFromFile,
  tryLoadDefaultVrm,
  type LoadedVrmAsset,
} from './scene/vrm-loader.js';
import {
  loadVrmaFromFile,
  loadVrmaLibraryProgressive,
  parseVrmaManifest,
  type LoadedVrmaLibrary,
  type VrmaManifest,
} from './scene/vrma-loader.js';
import {
  loadClientPreferences,
  saveClientPreferences,
  type ClientBodyMode,
} from './storage/preferences.js';
import {
  loadStudioPreferences,
  resolveEffectiveOutputGain,
  saveStudioPreferences,
} from './storage/studio-preferences.js';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  fps: 60,
  targetFps: 60,
  mode: 'active_60',
  drawCalls: 0,
  triangles: 0,
};

function resolveInitialBodyMode(prefMode: ClientBodyMode): ClientBodyMode {
  if (typeof window === 'undefined') return prefMode;
  try {
    const raw = new URLSearchParams(window.location.search).get('body')?.trim().toLowerCase();
    if (raw === 'live2d' || raw === '2d') return 'live2d';
    if (raw === 'vrm3d' || raw === '3d') return 'vrm3d';
  } catch {
    // Ignore malformed query string
  }
  return prefMode;
}

type NeekoVrmModelId = 'v3' | 'g7' | 'g4' | 'legacy';
type RequestedVrmModel = 'sample' | NeekoVrmModelId;

const NEEKO_VRM_URLS: Readonly<Record<NeekoVrmModelId, string>> = {
  v3: '/models/neeko_v3.vrm',
  g7: '/models/neeko_g4_v2.vrm',
  g4: '/models/neeko_g4_v1.vrm',
  legacy: '/models/neeko.vrm',
};

const NEEKO_VRM_FALLBACK_CHAINS: Readonly<Record<NeekoVrmModelId, readonly string[]>> = {
  v3: [NEEKO_VRM_URLS.v3, NEEKO_VRM_URLS.g7, NEEKO_VRM_URLS.g4, NEEKO_VRM_URLS.legacy],
  g7: [NEEKO_VRM_URLS.g7, NEEKO_VRM_URLS.g4, NEEKO_VRM_URLS.legacy],
  g4: [NEEKO_VRM_URLS.g4, NEEKO_VRM_URLS.legacy],
  legacy: [NEEKO_VRM_URLS.legacy],
};

type CharacterPresetId = 'v3' | 'classic';
type NeekoModelAvailability = 'unknown' | 'available' | 'missing';

function parseRequestedCharacterPreset(): CharacterPresetId | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('character')?.trim().toLowerCase();
  if (raw === 'v3' || raw === 'new' || raw === 'latest') return 'v3';
  if (raw === 'classic' || raw === 'v2' || raw === 'g7' || raw === 'old') return 'classic';
  return null;
}

function parseRequestedVrmModel(): RequestedVrmModel | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('model')?.trim().toLowerCase();
  if (raw === 'sample' || raw === 'v3' || raw === 'g7' || raw === 'g4' || raw === 'legacy') {
    return raw;
  }
  const preset = parseRequestedCharacterPreset();
  if (preset === 'v3') return 'v3';
  if (preset === 'classic') return 'g7';
  return null;
}

function resolveInitialLive2DSetId(prefSetId: string): string {
  if (typeof window === 'undefined') return prefSetId;
  try {
    const raw = new URLSearchParams(window.location.search).get('live2d');
    const explicit = normalizeLive2DSetId(raw);
    if (explicit) return explicit;
    if (raw && raw.trim().length > 0) return raw.trim();
    const preset = parseRequestedCharacterPreset();
    if (preset === 'v3') return 'v3';
    if (preset === 'classic') return 'classic-v2';
    return prefSetId;
  } catch {
    return prefSetId;
  }
}

async function tryLoadVrmChain(
  urls: readonly string[],
  renderer: Parameters<typeof tryLoadDefaultVrm>[1],
  profile: RenderingProfile,
): Promise<LoadedVrmAsset | null> {
  for (const url of urls) {
    const loaded = await tryLoadDefaultVrm(url, renderer, profile);
    if (loaded) return loaded;
  }
  return null;
}

/** True while a desktop drag carries files (as opposed to text/selections). */
function isFileDragEvent(event: ReactDragEvent<HTMLDivElement>): boolean {
  const types = event.dataTransfer?.types;
  return types ? Array.from(types).includes('Files') : false;
}

/** Lightweight glass sheet/rail silhouette shown while a lazy drawer chunk loads. */
function SheetFallback({ className }: { readonly className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`neeko-drawer-sheet neeko-enter-sheet lg:neeko-enter-rail pointer-events-none fixed inset-x-0 bottom-0 mx-auto flex w-full flex-col overflow-hidden rounded-t-[28px] border-b-0 neeko-safe-bottom lg:inset-x-auto lg:top-[calc(var(--neeko-edge-top)+48px)] lg:right-[var(--neeko-edge-x)] lg:bottom-[var(--neeko-edge-bottom)] lg:mx-0 lg:h-auto lg:max-h-none lg:min-h-0 lg:w-[var(--neeko-rail-width)] lg:rounded-[24px] lg:border-b lg:pb-0 ${className}`}
    >
      <div className="shrink-0 px-5 pt-3 pb-3.5">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[var(--neeko-border-strong)] lg:hidden" />
        <div className="flex items-center gap-2">
          <div className="neeko-skeleton h-7 w-28" />
          <div className="neeko-skeleton ml-auto h-7 w-7 rounded-full" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2.5 px-5 pb-5">
        <div className="neeko-skeleton h-3.5 w-11/12" />
        <div className="neeko-skeleton h-3.5 w-4/5" />
        <div className="neeko-skeleton h-3.5 w-2/3" />
        <div className="mt-3 grid grid-cols-2 gap-2">
          <div className="neeko-skeleton h-16" />
          <div className="neeko-skeleton h-16" />
        </div>
      </div>
    </div>
  );
}

function parseInitialRenderingProfileId(
  fallback: ClientRenderingProfileId = 'g7_anime',
): ClientRenderingProfileId {
  if (typeof window === 'undefined') return fallback;
  const raw = new URLSearchParams(window.location.search).get('profile');
  if (
    raw === 'baseline' ||
    raw === 'anime_v1_aces' ||
    raw === 'anime_v1_agx' ||
    raw === 'g4_anime' ||
    raw === 'g7_anime'
  ) {
    return raw;
  }
  return fallback;
}

const ROOM_ZONE_LABELS: Readonly<Record<RoomZoneId, string>> = {
  stage: '中央舞台',
  desk: '星穹工位',
  sofa: '猫耳沙发',
  window: '落地窗边',
};

function resolveClientRenderingProfile(id: ClientRenderingProfileId): RenderingProfile {
  return resolveRenderingProfileCatalogItem(id).profile;
}

export interface AppProps {
  onCallAccepted?: (invite: ActiveCallInvite) => void;
}

export function App({ onCallAccepted }: AppProps = {}) {
  const initialPrefs = useMemo(() => loadClientPreferences(), []);
  const initialStudioPrefs = useMemo(() => loadStudioPreferences(), []);

  const [emotionState, setEmotionState] = useState<EmotionState>(() =>
    createInitialEmotionState(new Date().toISOString()),
  );
  const idleAmbientRef = useRef(createIdleAmbientState(new Date().toISOString()));
  const [liveState, setLiveState] = useState<LiveConnectionState | null>(null);
  const orchestratorRef = useRef<ClientSessionOrchestrator | null>(null);
  const capabilitiesManifestRef = useRef<ExpressionCapabilitiesManifestLike | null>(null);

  const isOnline = liveState?.mode === 'online';
  const effectiveEmotionState = isOnline && liveState?.emotionState ? liveState.emotionState : emotionState;
  const avatarCommand = useMemo(
    () =>
      isOnline && liveState?.avatarCommand
        ? liveState.avatarCommand
        : emotionToAvatarHint(effectiveEmotionState),
    [isOnline, liveState?.avatarCommand, effectiveEmotionState],
  );
  const effectiveAmbientState =
    isOnline && liveState?.ambientState ? liveState.ambientState : idleAmbientRef.current;

  const [lookTuning, setLookTuning] = useState<LookTuning>(initialPrefs.lookTuning);
  const [cameraMode, setCameraMode] = useState<CameraDirectorMode>(initialPrefs.cameraMode);
  const [activeOrbitPreset, setActiveOrbitPreset] = useState<OrbitFocusPreset | null>('avatar');
  const lastFixedCameraModeRef = useRef<CameraDirectorMode>(
    initialPrefs.cameraMode === 'free_orbit' ? 'auto' : initialPrefs.cameraMode,
  );
  const [qualityTier, setQualityTier] = useState<RoomQualityTier>(initialPrefs.qualityTier);
  const [neonTheme, setNeonTheme] = useState<RoomNeonTheme>(initialPrefs.neonTheme);
  const [weatherOverride, setWeatherOverride] = useState<RoomWeatherCondition | null>(null);
  const [showTelemetry, setShowTelemetry] = useState<boolean>(initialPrefs.showTelemetry);
  const [bodyMode, setBodyMode] = useState<ClientBodyMode>(() =>
    resolveInitialBodyMode(initialPrefs.bodyMode),
  );
  const bodyModeRef = useRef<ClientBodyMode>(bodyMode);
  bodyModeRef.current = bodyMode;
  const [live2dSets, setLive2dSets] = useState<readonly Live2DSetCatalogEntry[]>(
    FALLBACK_LIVE2D_SETS,
  );
  const [live2dSetId, setLive2dSetId] = useState<string>(() =>
    resolveInitialLive2DSetId(initialStudioPrefs.live2dSetId ?? initialPrefs.live2dSetId),
  );
  const selectedLive2DSet = useMemo(
    () =>
      live2dSets.find((item) => item.id === live2dSetId) ??
      live2dSets[0] ??
      FALLBACK_LIVE2D_SETS[0]!,
    [live2dSets, live2dSetId],
  );
  const [activeLive2DComboId, setActiveLive2DComboId] = useState<string | null>(null);
  const activeLive2DComboIdRef = useRef<string | null>(null);
  activeLive2DComboIdRef.current = activeLive2DComboId;
  const [activeLive2DMotionId, setActiveLive2DMotionId] = useState<string | null>(null);
  const live2dMotionTimerRef = useRef<number | null>(null);
  const hotSwapRef = useRef<BodyHotSwapController | null>(null);
  const live2dPlayerRef = useRef<NeekoLive2DPlayer | null>(null);
  const [outfitVisibility, setOutfitVisibility] = useState<OutfitVisibilityMap>(() => ({
    ...DEFAULT_WORK_OUTFIT,
  }));
  const [badgeThinkingPulse, setBadgeThinkingPulse] = useState<boolean>(false);
  const [vfxOverride, setVfxOverride] = useState<VfxOverrideState>({
    eye: null,
    head: null,
    forceBlushPout: false,
  });
  const [activeMotionSlot, setActiveMotionSlot] = useState<BaseMotionSlot>('idle');
  const [activeChoreography, setActiveChoreography] = useState<ChoreographyPresetId | null>(null);
  const [autonomousRoam, setAutonomousRoam] = useState<boolean>(initialStudioPrefs.autonomousRoam);
  const [activeRoomZone, setActiveRoomZone] = useState<RoomZoneId>('stage');
  const [audioMuted, setAudioMuted] = useState<boolean>(initialStudioPrefs.audioMuted);
  const [audioVolume, setAudioVolume] = useState<number>(initialStudioPrefs.audioVolume);
  const outputGainRef = useRef<number>(
    resolveEffectiveOutputGain(initialStudioPrefs.audioMuted, initialStudioPrefs.audioVolume),
  );
  outputGainRef.current = resolveEffectiveOutputGain(audioMuted, audioVolume);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [modelPopoverOpen, setModelPopoverOpen] = useState<boolean>(false);
  const [llmModelsState, setLlmModelsState] = useState<LlmModelSelectionState | null>(null);
  const [llmModelsLoading, setLlmModelsLoading] = useState<boolean>(false);
  const [llmModelSwitching, setLlmModelSwitching] = useState<boolean>(false);
  const pendingVrmEntryRef = useRef<VrmCatalogEntry | null>(null);
  const pendingSampleSwitchRef = useRef<boolean>(false);
  const [renderingProfileId, setRenderingProfileId] = useState<ClientRenderingProfileId>(() =>
    parseInitialRenderingProfileId(initialStudioPrefs.renderingProfileId),
  );
  const renderingProfileIdRef = useRef<ClientRenderingProfileId>(renderingProfileId);
  renderingProfileIdRef.current = renderingProfileId;
  const [lookDevQa, setLookDevQa] = useState<LookDevQaState>(() => {
    const base = createDefaultLookDevQaState();
    const initialProfile = resolveClientRenderingProfile(
      parseInitialRenderingProfileId(initialStudioPrefs.renderingProfileId),
    );
    return {
      ...base,
      toneMapping: initialProfile.renderer.toneMapping,
      faceSdfSoftness: initialProfile.materialRules.celExtension.faceSdf.softness,
      faceSdfSssIntensity: initialProfile.materialRules.celExtension.faceSdf.sssIntensity,
    };
  });

  const effectiveWeatherCondition: RoomWeatherCondition =
    weatherOverride ?? (isOnline ? (liveState?.weatherState?.condition ?? 'clear') : 'clear');
  const moodLabel = effectiveEmotionState.activeMoment
    ? effectiveEmotionState.activeMoment.type
    : effectiveEmotionState.current.valence >= 0.25
      ? '元气轻松'
      : effectiveEmotionState.current.valence <= -0.25
        ? '有点小情绪'
        : '日常发呆';

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [deskBriefOpen, setDeskBriefOpen] = useState(false);
  const [deskBriefLoading, setDeskBriefLoading] = useState(false);
  const [deskBrief, setDeskBrief] = useState<DeskBriefResponse | null>(null);
  const [selfAwarenessOpen, setSelfAwarenessOpen] = useState(false);
  const [selfAwarenessLoading, setSelfAwarenessLoading] = useState(false);
  const [selfAwarenessView, setSelfAwarenessView] = useState<SelfAwarenessView | null>(null);
  const [activeTab, setActiveTab] = useState<CreatorTab>('emotion');
  const [force30fps, setForce30fps] = useState(false);

  const [simulatedSpeech, setSimulatedSpeech] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micPending, setMicPending] = useState(false);
  const micPendingRef = useRef(false);
  const [manualViseme, setManualViseme] = useState<VowelViseme | null>(null);
  const [outfit, setOutfit] = useState<VoiceBodyOutfit>('work');
  const outfitRef = useRef<VoiceBodyOutfit>('work');
  outfitRef.current = outfit;
  const lastInteractionAtMsRef = useRef<number>(Date.now());

  const [vrmAsset, setVrmAsset] = useState<LoadedVrmAsset | null>(null);
  const [rendererReady, setRendererReady] = useState<boolean>(false);
  const [vrmaLibrary, setVrmaLibrary] = useState<LoadedVrmaLibrary | null>(null);
  const [vrmaManifest, setVrmaManifest] = useState<VrmaManifest | null>(null);
  const vrmaLibraryRef = useRef<LoadedVrmaLibrary | null>(null);
  vrmaLibraryRef.current = vrmaLibrary;
  const stageDanceIndexRef = useRef(0);
  const [activeStageDance, setActiveStageDance] = useState<string | null>(null);
  const [vrmLoading, setVrmLoading] = useState(false);
  const [activeCaption, setActiveCaption] = useState<MomentPresetMeta | null>(null);
  const [liveCaption, setLiveCaption] = useState<LiveCaptionMeta | null>(null);
  const [simulatingScenario, setSimulatingScenario] = useState<SimulationScenario | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [contextLost, setContextLost] = useState(false);
  const [dragHoverVrm, setDragHoverVrm] = useState(false);
  const [authGateLocked, setAuthGateLocked] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const deepLinkCallIdRef = useRef<string | null>(
    typeof window !== 'undefined' ? extractCallIdFromSearch(window.location.search) : null,
  );

  const toastTimerRef = useRef<number | null>(null);
  const captionTimerRef = useRef<number | null>(null);
  const captionSeqRef = useRef(0);
  const liveCaptionVisibleRef = useRef(false);
  const dragDepthRef = useRef(0);
  const toastIdRef = useRef(0);
  const [activeModelPreset, setActiveModelPreset] = useState<'sample' | 'neeko'>(() => {
    return parseRequestedVrmModel() === 'sample' ? 'sample' : 'neeko';
  });
  const [neekoVrmModelId, setNeekoVrmModelId] = useState<NeekoVrmModelId>(() => {
    const requested = parseRequestedVrmModel();
    if (requested === 'v3' || requested === 'g7' || requested === 'g4' || requested === 'legacy') {
      return requested;
    }
    if (requested === 'sample') return 'v3';
    const saved = initialStudioPrefs.activeVrmModelId;
    if (saved === 'v3' || saved === 'g7' || saved === 'g4' || saved === 'legacy') {
      return saved;
    }
    return initialPrefs.neekoModelId;
  });
  const [vrmCatalog, setVrmCatalog] = useState<readonly VrmCatalogEntry[]>(
    () => parseVrmManifest(null).entries,
  );
  const [vrmAvailability, setVrmAvailability] = useState<Readonly<Record<string, AssetAvailability>>>(
    {},
  );
  const [activeVrmModelId, setActiveVrmModelId] = useState<string>(() => {
    const requested = parseRequestedVrmModel();
    if (requested) return requested;
    return initialStudioPrefs.activeVrmModelId ?? initialPrefs.neekoModelId;
  });
  const [localVrmEntries, setLocalVrmEntries] = useState<readonly LocalVrmEntry[]>([]);
  const [activeLocalVrmId, setActiveLocalVrmId] = useState<string | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [neekoModelAvailability, setNeekoModelAvailability] = useState<
    Readonly<Record<'v3' | 'g7', NeekoModelAvailability>>
  >({ v3: 'unknown', g7: 'unknown' });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [chatAwaitingReply, setChatAwaitingReply] = useState(false);
  const [roomUserMessages, setRoomUserMessages] = useState<readonly RoomUserMessage[]>([]);
  const chatOpenRef = useRef(false);
  chatOpenRef.current = chatOpen;
  const vrmAssetRef = useRef<LoadedVrmAsset | null>(null);

  const hudDockRef = useRef<HTMLDivElement | null>(null);
  const creatorTriggerRef = useRef<HTMLButtonElement | null>(null);
  const selfAwarenessTriggerRef = useRef<HTMLButtonElement | null>(null);
  const contextLostDialogRef = useRef<HTMLDivElement | null>(null);
  // Blocking recovery dialog: keep Tab inside it while the context is lost.
  useFocusTrap(contextLost, contextLostDialogRef);
  const drawerWasOpenRef = useRef(false);
  const deskBriefWasOpenRef = useRef(false);
  const selfAwarenessWasOpenRef = useRef(false);
  const drawerPresence = usePresence(drawerOpen, MOTION_DURATION.exit);
  const deskBriefPresence = usePresence(deskBriefOpen, MOTION_DURATION.exit);
  const selfAwarenessPresence = usePresence(selfAwarenessOpen, MOTION_DURATION.exit);
  const drawerMounted = drawerOpen || drawerPresence.mounted;
  const deskBriefMounted = deskBriefOpen || deskBriefPresence.mounted;
  const selfAwarenessMounted = selfAwarenessOpen || selfAwarenessPresence.mounted;

  // Separated desktop/mobile viewport awareness & B+C adaptive theme + Zen Mode
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : false,
  );
  const [zenMode, setZenMode] = useState(false);
  const [uiThemePref, setUiThemePref] = useState<UiThemePreference>(loadUiThemePreference);
  const [tapBursts, setTapBursts] = useState<readonly TapBurst[]>([]);
  const tapBurstIdRef = useRef(0);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const mainStageRef = useRef<HTMLElement | null>(null);
  const live2dSnapCaptureRef = useRef<(() => Promise<string | null>) | null>(null);
  const handleRegisterLive2DSnap = useCallback(
    (capture: (() => Promise<string | null>) | null) => {
      live2dSnapCaptureRef.current = capture;
    },
    [],
  );

  const emitTapBurst = useCallback(
    (x: number, y: number, kind: TapBurstKind, label?: string) => {
      const nowMs = Date.now();
      tapBurstIdRef.current += 1;
      const burst = createTapBurst({
        id: tapBurstIdRef.current,
        x,
        y,
        kind,
        label,
        nowMs,
        viewportWidth: typeof window !== 'undefined' ? window.innerWidth : undefined,
        viewportHeight: typeof window !== 'undefined' ? window.innerHeight : undefined,
      });
      setTapBursts((prev) => appendTapBurst(prev, burst, nowMs));
    },
    [],
  );

  useEffect(() => {
    const delayMs = getNextBurstPruneDelayMs(tapBursts, Date.now());
    if (delayMs === null) return;
    const timer = window.setTimeout(() => {
      setTapBursts((prev) => pruneExpiredTapBursts(prev, Date.now()));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [tapBursts]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const effectiveRoomLightingPreset = useMemo(() => {
    if (lookDevQa.lightingPreset === 'night_lamp' || lookDevQa.roomLook === 'neon') {
      return 'late_night_desk' as const;
    }
    if (lookDevQa.lightingPreset === 'studio' || lookDevQa.roomLook === 'cream') {
      return 'daylight' as const;
    }
    if (lookDevQa.lightingPreset === 'sunset_room' || lookDevQa.roomLook === 'sunset') {
      return 'sunset' as const;
    }
    return avatarCommand.roomLighting?.preset;
  }, [lookDevQa.lightingPreset, lookDevQa.roomLook, avatarCommand.roomLighting?.preset]);

  const resolvedUiTheme = useMemo(
    () =>
      resolveUiTheme({
        preference: uiThemePref,
        roomLightingPreset: effectiveRoomLightingPreset,
        neonTheme,
        beijingHour: getCurrentBeijingHour(),
      }),
    [uiThemePref, effectiveRoomLightingPreset, neonTheme],
  );

  useEffect(() => {
    document.documentElement.dataset.neekoTheme = resolvedUiTheme;
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = resolvedUiTheme === 'day' ? '#F6F1EA' : '#141211';
    }
    saveUiThemePreference(uiThemePref);
  }, [resolvedUiTheme, uiThemePref]);

  const moodAura = useMemo(
    () => resolveMoodAura(effectiveEmotionState),
    [effectiveEmotionState],
  );

  const desktopRailOpen = isDesktop && (drawerOpen || deskBriefOpen || selfAwarenessOpen);
  const hudHidden = zenMode || (!isDesktop && (drawerOpen || deskBriefOpen || selfAwarenessOpen));
  const cameraModeLabel =
    CAMERA_MODE_CYCLE.find((m) => m.id === cameraMode)?.label ??
    (cameraMode === 'free_orbit' ? '自由' : '自动');

  const bridgeRef = useRef(
    createSceneBridge(
      avatarCommand,
      effectiveEmotionState.current.arousal,
      initialPrefs.lookTuning,
      initialPrefs.cameraPreset,
      initialPrefs.showTelemetry,
      initialPrefs.cameraMode,
    ),
  );


  const refreshDeskBrief = useCallback(async () => {
    const orchestrator = orchestratorRef.current;
    if (!orchestrator || !orchestrator.isOnline()) {
      setDeskBrief(null);
      return;
    }
    setDeskBriefLoading(true);
    try {
      const data = await fetchDeskBrief();
      if (data) setDeskBrief(data);
    } finally {
      setDeskBriefLoading(false);
    }
  }, []);

  const handleOpenDeskBrief = useCallback(() => {
    void import('./components/DeskBriefDrawer.js');
    setDrawerOpen(false);
    setSelfAwarenessOpen(false);
    setDeskBriefOpen(true);
    void refreshDeskBrief();
  }, [refreshDeskBrief]);

  const preloadSelfAwarenessDrawer = useCallback(() => {
    void import('./components/SelfAwarenessDrawer.js');
  }, []);

  const refreshSelfAwareness = useCallback(async () => {
    const orchestrator = orchestratorRef.current;
    if (!orchestrator || !orchestrator.isOnline()) {
      setSelfAwarenessView(null);
      return;
    }
    setSelfAwarenessLoading(true);
    try {
      const data = await fetchSelfAwareness();
      if (data) setSelfAwarenessView(data);
    } finally {
      setSelfAwarenessLoading(false);
    }
  }, []);

  const handleToggleSelfAwareness = useCallback(() => {
    preloadSelfAwarenessDrawer();
    setZenMode(false);
    setModelPopoverOpen(false);
    setShortcutsOpen(false);
    setDrawerOpen(false);
    setDeskBriefOpen(false);
    setSelfAwarenessOpen((prev) => {
      const next = !prev;
      if (next) {
        void refreshSelfAwareness();
      }
      return next;
    });
  }, [preloadSelfAwarenessDrawer, refreshSelfAwareness]);

  const preloadCreatorDrawer = useCallback(() => {
    void import('./components/CreatorDrawer.js');
  }, []);

  const preloadLive2DCanvas = useCallback(() => {
    void import('./scene/Live2DCanvas.js');
  }, []);

  const triggerOrbitPreset = useCallback((preset: OrbitFocusPreset) => {
    const bridge = bridgeRef.current;
    const aspect =
      typeof window !== 'undefined' && window.innerHeight > 0
        ? window.innerWidth / window.innerHeight
        : 1;
    computeOrbitPresetPose(
      preset,
      bridge.runtime.frame.locomotion,
      bridge.modelMetrics,
      aspect,
      bridge.orbitTransition.targetPos,
      bridge.orbitTransition.targetLookAt,
    );
    bridge.orbitTransition.targetFov = getOrbitPresetFov(preset);
    bridge.orbitTransition.active = true;
    bridge.orbitTransition.seq += 1;
    bridge.scheduler.markActivity(performance.now());
    setActiveOrbitPreset(preset);
  }, []);

  const handleCameraModeChange = useCallback(
    (nextMode: CameraDirectorMode) => {
      const bridge = bridgeRef.current;
      bridge.runtime.recordCameraSwitch();
      bridge.runtime.recordUserActivity();
      orchestratorRef.current?.recordActivity();
      if (nextMode === 'free_orbit') {
        triggerOrbitPreset('avatar');
      } else {
        lastFixedCameraModeRef.current = nextMode;
        bridge.orbitTransition.active = false;
      }
      setCameraMode(nextMode);
    },
    [triggerOrbitPreset],
  );

  const cycleCameraMode = useCallback(() => {
    const bridge = bridgeRef.current;
    bridge.runtime.recordCameraSwitch();
    bridge.runtime.recordUserActivity();
    orchestratorRef.current?.recordActivity();
    bridge.orbitTransition.active = false;
    setCameraMode((prev) => {
      const idx = CAMERA_MODE_CYCLE.findIndex((item) => item.id === prev);
      const next = CAMERA_MODE_CYCLE[(idx + 1) % CAMERA_MODE_CYCLE.length]!.id;
      lastFixedCameraModeRef.current = next;
      return next;
    });
  }, []);

  const toggleFreeOrbit = useCallback(() => {
    if (cameraMode === 'free_orbit') {
      handleCameraModeChange(lastFixedCameraModeRef.current);
      return;
    }
    lastFixedCameraModeRef.current = cameraMode;
    handleCameraModeChange('free_orbit');
  }, [cameraMode, handleCameraModeChange]);

  const handleSelectOrbitPreset = useCallback(
    (preset: OrbitFocusPreset) => {
      bridgeRef.current.runtime.recordUserActivity();
      orchestratorRef.current?.recordActivity();
      triggerOrbitPreset(preset);
    },
    [triggerOrbitPreset],
  );

  const showToast = useCallback((text: string, kind: ToastMessage['kind'] = 'info', ms = 3600) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  const [voiceState, setVoiceState] = useState<VoiceSessionUiState>({
    status: 'idle',
    muted: false,
    vadProfile: 'headset',
    inputMode: 'vad',
    cameraActive: false,
    visionPreviewUrl: null,
    visionHint: null,
    activeToolLabel: null,
    lastCaption: null,
    waitingForTts: false,
    budgetRemainingCny: null,
    errorMessage: null,
    telemetry: INITIAL_VOICE_TELEMETRY,
  });
  const voiceControllerRef = useRef<VoiceSessionController | null>(null);
  const prevVoiceCaptionRef = useRef<string | null>(null);

  const clearCaptionTimer = useCallback(() => {
    captionSeqRef.current += 1;
    if (captionTimerRef.current !== null) {
      window.clearTimeout(captionTimerRef.current);
      captionTimerRef.current = null;
    }
  }, []);

  const showLiveCaption = useCallback(
    (label: string, text: string, accentHex: string, ttlMs?: number) => {
      clearCaptionTimer();
      const seq = captionSeqRef.current;
      prevVoiceCaptionRef.current = null;
      liveCaptionVisibleRef.current = true;
      setActiveCaption(null);
      setLiveCaption({ label, text, accentHex });
      if (ttlMs !== undefined) {
        captionTimerRef.current = window.setTimeout(() => {
          if (captionSeqRef.current !== seq) return;
          captionTimerRef.current = null;
          prevVoiceCaptionRef.current = null;
          liveCaptionVisibleRef.current = false;
          setLiveCaption(null);
        }, ttlMs);
      }
    },
    [clearCaptionTimer],
  );

  const showActiveMoment = useCallback(
    (preset: MomentPresetMeta) => {
      clearCaptionTimer();
      const seq = captionSeqRef.current;
      prevVoiceCaptionRef.current = null;
      liveCaptionVisibleRef.current = false;
      setLiveCaption(null);
      setActiveCaption(preset);
      captionTimerRef.current = window.setTimeout(() => {
        if (captionSeqRef.current !== seq) return;
        captionTimerRef.current = null;
        setActiveCaption(null);
      }, 4800);
    },
    [clearCaptionTimer],
  );

  /** Drops a non-voice transient caption + timer, never touching a voice caption or active moment. */
  const clearTransientLiveCaption = useCallback(() => {
    if (prevVoiceCaptionRef.current !== null || !liveCaptionVisibleRef.current) return;
    clearCaptionTimer();
    liveCaptionVisibleRef.current = false;
    setLiveCaption(null);
  }, [clearCaptionTimer]);

  // M4.3: headless ClientSessionOrchestrator owns /ws, /ws/voice, turn bus,
  // room-interaction aggregation, room-entry somatic priming/bias and scene glue.
  useEffect(() => {
    const bridge = bridgeRef.current;
    const scene = createSceneBridgeSessionPort(bridge, {
      getLastInteractionSec: () =>
        Math.max(0, Math.round((Date.now() - lastInteractionAtMsRef.current) / 1000)),
    });
    const vrmRealizer = scene.getBodyRealizer?.();
    const hotSwap = vrmRealizer
      ? new BodyHotSwapController({
          vrmRealizer,
          port: scene,
          initialMode: bodyModeRef.current,
          getBodyState: () => ({
            posture: bridge.runtime.frame.locomotion.posture,
            outfit: bridge.inputs.outfit ?? 'work',
            lastInteractionSec: Math.max(
              0,
              Math.round((Date.now() - lastInteractionAtMsRef.current) / 1000),
            ),
          }),
          onFoley: (category) => {
            const controller = bridge.voiceController;
            if (!controller) return;
            void controller.playFoley(
              category as FoleyCategory,
              bridge.inputs.outfit ?? 'work',
            );
          },
        })
      : null;
    hotSwapRef.current = hotSwap;
    if (hotSwap && live2dPlayerRef.current) {
      hotSwap.attachLive2DTarget(live2dPlayerRef.current);
    }
    const orchestrator = new ClientSessionOrchestrator({
      scene,
      getPerformanceGuardCapabilities: () => capabilitiesManifestRef.current ?? undefined,
      onConnectionState: (next) => setLiveState(next),
      onVoiceState: (next) => {
        setVoiceState(next);
        if (next.lastCaption) {
          showLiveCaption(
            next.activeToolLabel
              ? `Neeko · ${next.activeToolLabel}`
              : next.waitingForTts
                ? 'Neeko · 思考续接中…'
                : 'Neeko · 语音连麦',
            next.lastCaption,
            next.waitingForTts ? '#fbbf24' : '#34d399',
          );
          prevVoiceCaptionRef.current = next.lastCaption;
        } else if (prevVoiceCaptionRef.current !== null) {
          prevVoiceCaptionRef.current = null;
          clearCaptionTimer();
          liveCaptionVisibleRef.current = false;
          setLiveCaption(null);
        }
      },
      onInstantCommand: (event) => {
        if (event.command === 'switch_body_mode') {
          setBodyMode((prev) => {
            const next: ClientBodyMode = event.bodyMode ?? (prev === 'vrm3d' ? 'live2d' : 'vrm3d');
            if (next !== prev) {
              showToast(
                next === 'live2d'
                  ? '已语音热切换为 2D Live2D 身体'
                  : '已语音热切换回 3D 房间身体',
                'info',
                2400,
              );
            }
            return next;
          });
        } else if (event.command === 'switch_outfit') {
          const nextOutfit: VoiceBodyOutfit =
            event.outfit ?? (outfitRef.current === 'work' ? 'off_duty' : 'work');
          bridgeRef.current.outfitTransitionSeq += 1;
          bridgeRef.current.scheduler.markActivity(performance.now());
          setOutfit(nextOutfit);
          setOutfitVisibility(
            nextOutfit === 'off_duty'
              ? { ...DEFAULT_OFF_DUTY_OUTFIT }
              : { ...DEFAULT_WORK_OUTFIT },
          );
          showToast(
            nextOutfit === 'off_duty' ? '已语音切换为下班休闲装' : '已语音切换为工作服',
            'info',
            2400,
          );
        }
      },
      onAuthGateChange: (locked) => setAuthGateLocked(locked),
      onVoiceEnabledChange: (enabled) => setVoiceEnabled(enabled),
      onBeforeOnlineTakeover: () => {
        clearCaptionTimer();
        prevVoiceCaptionRef.current = null;
        liveCaptionVisibleRef.current = false;
        setActiveCaption(null);
        setLiveCaption(null);
        setSimulatedSpeech(false);
        setManualViseme(null);
      },
      onOutboxMessage: (message) => {
        if (message.channel !== 'silent_log') {
          setChatAwaitingReply(false);
          if (!chatOpenRef.current) {
            setChatUnreadCount((count) => Math.min(99, count + 1));
          }
        }
        showLiveCaption(
          message.priority === 'urgent'
            ? 'Neeko · 紧急提示'
            : message.channel === 'call_invite'
              ? 'Neeko · 来电提醒'
              : 'Neeko',
          message.content,
          message.priority === 'urgent' ? '#f43f5e' : '#818cf8',
          5200,
        );
      },
      onErrorToast: (message) => showToast(message, 'error', 4200),
      onNotice: (message, kind = 'info') => showToast(message, kind, 3200),
      onReplaced: () => showToast('语音通话已在其他窗口或设备接管', 'info', 3200),
    });
    orchestratorRef.current = orchestrator;
    voiceControllerRef.current = orchestrator.getVoiceController();
    voiceControllerRef.current.setOutputGain(outputGainRef.current);
    setLiveState(orchestrator.getConnectionState());
    setVoiceState(orchestrator.getVoiceState());

    const onVisibility = () => orchestrator.setHidden(document.hidden);
    const onPageHide = () => orchestrator.releaseHardwareOnBackground();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    void orchestrator.start();

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      hotSwap?.dispose();
      hotSwapRef.current = null;
      orchestrator.dispose();
      orchestratorRef.current = null;
      voiceControllerRef.current = null;
    };
  }, [showToast, showLiveCaption, clearCaptionTimer]);

  useEffect(() => {
    hotSwapRef.current?.setMode(bodyMode);
    if (bodyMode === 'live2d') {
      setContextLost(false);
      // Unmounting `<NeekoCanvas>` destroys the 3D WebGLRenderer; reset readiness so
      // returning 3D -> 2D -> 3D re-initializes the VRM asset against the fresh context.
      setRendererReady(false);
    }
  }, [bodyMode]);

  const syncLive2DAmbientExpression = useCallback(
    (player: NeekoLive2DPlayer | null) => {
      if (!player) return;
      const { weights, eyeVfx } = mapAvatarCommandToLive2D(avatarCommand, vfxOverride);
      // Preserve an active user-selected combo expression (setExpressionWeights clears comboExpression).
      if (activeLive2DComboIdRef.current !== null) {
        player.setEyeVfx(eyeVfx);
        return;
      }
      player.setExpressionWeights(weights, { eyeVfx });
    },
    [avatarCommand, vfxOverride],
  );

  useEffect(() => {
    if (bodyMode !== 'live2d') return;
    syncLive2DAmbientExpression(live2dPlayerRef.current);
  }, [bodyMode, syncLive2DAmbientExpression]);

  useEffect(() => {
    voiceControllerRef.current?.setOutputGain(resolveEffectiveOutputGain(audioMuted, audioVolume));
  }, [audioMuted, audioVolume]);

  // Never keep a sheet stacked with the owner auth gate modal or the blocking
  // context-lost dialog (their Escape / focus handlers would stay live behind it).
  useEffect(() => {
    if (!authGateLocked && !contextLost) return;
    setDrawerOpen(false);
    setDeskBriefOpen(false);
    setSelfAwarenessOpen(false);
    setChatOpen(false);
    setShortcutsOpen(false);
    setModelPopoverOpen(false);
  }, [authGateLocked, contextLost]);

  useEffect(() => {
    if (chatOpen) {
      setChatUnreadCount(0);
    }
  }, [chatOpen]);

  useEffect(() => {
    if (!isDesktop && (drawerOpen || deskBriefOpen || selfAwarenessOpen)) {
      setChatOpen(false);
    }
  }, [isDesktop, drawerOpen, deskBriefOpen, selfAwarenessOpen]);

  useEffect(() => {
    if (!chatAwaitingReply) return;
    const timer = window.setTimeout(() => {
      setChatAwaitingReply(false);
    }, 25_000);
    return () => window.clearTimeout(timer);
  }, [chatAwaitingReply]);

  const roomChatEntries = useMemo(
    () => buildRoomChatEntries(roomUserMessages, liveState?.recentOutbox ?? []),
    [roomUserMessages, liveState?.recentOutbox],
  );

  const handleSendRoomChat = useCallback(
    (text: string): boolean => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator || !orchestrator.isOnline()) {
        showToast('当前离线预览中，连上 Brain 后可在房间内文字对话', 'info', 2600);
        return false;
      }
      const res = orchestrator.sendRoomChat(text);
      if (!res.sent) {
        showToast('文字消息发送失败，请检查网络连接', 'error', 2600);
        return false;
      }
      const nowIso = new Date().toISOString();
      setRoomUserMessages((prev) => [
        ...prev.slice(-23),
        { id: res.clientMessageId, text, createdAt: nowIso },
      ]);
      setChatAwaitingReply(true);
      return true;
    },
    [showToast],
  );

  // Opening a sheet makes the HUD inert (which blurs the trigger), so capture
  // the "was open" edge and return focus to the trigger once the sheet closes.
  useEffect(() => {
    if (drawerOpen) {
      drawerWasOpenRef.current = true;
      return;
    }
    if (!drawerWasOpenRef.current) return;
    drawerWasOpenRef.current = false;
    if (deskBriefOpen || selfAwarenessOpen || authGateLocked || contextLost) return;
    // The dock is already non-inert in this commit: focus the trigger now, then
    // re-assert next frame in case a late sheet cleanup moved focus elsewhere.
    creatorTriggerRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      creatorTriggerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen, deskBriefOpen, selfAwarenessOpen, authGateLocked, contextLost]);

  useEffect(() => {
    if (deskBriefOpen) {
      deskBriefWasOpenRef.current = true;
      return;
    }
    if (!deskBriefWasOpenRef.current) return;
    deskBriefWasOpenRef.current = false;
    if (drawerOpen || selfAwarenessOpen || authGateLocked || contextLost) return;
    // The dock is already non-inert in this commit: focus the trigger now, then
    // re-assert next frame in case a late sheet cleanup moved focus elsewhere.
    creatorTriggerRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      creatorTriggerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [deskBriefOpen, drawerOpen, selfAwarenessOpen, authGateLocked, contextLost]);

  useEffect(() => {
    if (selfAwarenessOpen) {
      selfAwarenessWasOpenRef.current = true;
      return;
    }
    if (!selfAwarenessWasOpenRef.current) return;
    selfAwarenessWasOpenRef.current = false;
    if (drawerOpen || deskBriefOpen || authGateLocked || contextLost) return;
    selfAwarenessTriggerRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      selfAwarenessTriggerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selfAwarenessOpen, drawerOpen, deskBriefOpen, authGateLocked, contextLost]);

  // Publish the live bottom HUD dock height so approval/toast lanes glide with it.
  // Re-runs whenever the dock's content structure changes (voice capsule expands,
  // orbit bar appears) so the measured lane always reflects the current dock.
  const hudContentKey = `${voiceState.status}|${voiceState.cameraActive}|${cameraMode === 'free_orbit'}|${drawerMounted}|${deskBriefMounted}|${selfAwarenessMounted}|${chatOpen}|${roomChatEntries.length}|${chatAwaitingReply}`;
  useEffect(() => {
    const el = hudDockRef.current;
    if (!el) return;
    const root = document.documentElement;
    const applyHeight = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height <= 0) return;
      root.style.setProperty('--neeko-hud-height', `${height}px`);
    };
    applyHeight();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(applyHeight);
      observer.observe(el);
    }
    window.addEventListener('resize', applyHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', applyHeight);
      root.style.removeProperty('--neeko-hud-height');
    };
  }, [hudContentKey]);

  // Drag-and-drop safety net: clear the overlay when a drag ends or leaves the window.
  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setDragHoverVrm(false);
    };
    const onWindowDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) resetDrag();
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('drop', resetDrag);
    window.addEventListener('dragleave', onWindowDragLeave);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('drop', resetDrag);
      window.removeEventListener('dragleave', onWindowDragLeave);
      window.removeEventListener('blur', resetDrag);
    };
  }, []);

  useEffect(() => {
    if (!isOnline || !deepLinkCallIdRef.current) return;
    const callId = deepLinkCallIdRef.current;
    deepLinkCallIdRef.current = null;
    if (liveState?.activeCallInvite?.callId === callId) {
      bridgeRef.current.scheduler.markActivity(performance.now());
      showToast('已定位到 Neeko 的来电邀请，可直接接听', 'success', 3200);
    } else {
      showToast(`已打开房间（呼入标识：${callId}）`, 'info', 2800);
    }
  }, [isOnline, liveState?.activeCallInvite?.callId, showToast]);

  const handleOwnerAuthenticated = useCallback(() => {
    setAuthGateLocked(false);
    void orchestratorRef.current?.authenticateAndStart();
    showToast('主人身份已验证，正在同步 Neeko 状态...', 'success', 2600);
  }, [showToast]);

  // Sync discrete UI state into the pre-allocated mutable SceneBridge (never triggers 60fps React renders)
  useEffect(() => {
    const bridge = bridgeRef.current;
    bridge.inputs.command = avatarCommand;
    bridge.inputs.arousal = effectiveEmotionState.current.arousal;
    bridge.inputs.lookTuning = lookTuning;
    bridge.inputs.ambientState = effectiveAmbientState;
    bridge.inputs.qualityTier = qualityTier;
    bridge.inputs.environment = {
      beijingHour: getCurrentBeijingHour(),
      weatherCondition: effectiveWeatherCondition,
      neonTheme,
      beatPulse: bridge.inputs.stageMotion?.active ? bridge.inputs.stageMotion.beatPulse : 0,
    };
    bridge.inputs.manualViseme = manualViseme;
    bridge.inputs.simulatedSpeechActive = simulatedSpeech;
    bridge.inputs.outfit = outfit;
    bridge.runtime.choreography.setOutfitPreset(outfit);
    orchestratorRef.current?.handleOutfitChange(outfit);
    bridge.inputs.cameraMode = cameraMode;
    bridge.inputs.autonomousRoam = autonomousRoam;
    bridge.inputs.callInviteActive = Boolean(isOnline && liveState?.activeCallInvite);
    bridge.cameraMode = cameraMode;
    bridge.drawerOpen = drawerOpen;
    bridge.freeOrbit = cameraMode === 'free_orbit';
    bridge.showTelemetry = showTelemetry;
    bridge.scheduler.setForceIdleFps(force30fps || qualityTier === 'eco');
    bridge.scheduler.markActivity(performance.now());
  }, [
    avatarCommand,
    effectiveEmotionState.current.arousal,
    lookTuning,
    effectiveAmbientState,
    qualityTier,
    effectiveWeatherCondition,
    neonTheme,
    manualViseme,
    simulatedSpeech,
    outfit,
    cameraMode,
    autonomousRoam,
    isOnline,
    liveState?.activeCallInvite,
    drawerOpen,
    showTelemetry,
    force30fps,
  ]);

  useEffect(() => {
    bridgeRef.current.lookDevQa = { ...lookDevQa };
    bridgeRef.current.renderingProfileId = renderingProfileId;
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, [lookDevQa, renderingProfileId]);

  const neonThemeRef = useRef(neonTheme);
  const weatherOverrideRef = useRef(weatherOverride);
  neonThemeRef.current = neonTheme;
  weatherOverrideRef.current = weatherOverride;

  // Wire throttled (~3Hz) telemetry callback, camera instincts, and interactive prop taps
  useEffect(() => {
    const bridge = bridgeRef.current;
    const showQuickQuip = (label: string, text: string, accentHex: string) => {
      bridge.runtime.triggerMomentLipSyncBurst(1.4);
      bridge.scheduler.markActivity(performance.now());
      showLiveCaption(label, text, accentHex, 4200);
    };

    bridge.onTelemetryPush = (snapshot) => {
      setTelemetry(snapshot);
    };
    bridge.onCameraReaction = (reaction, zone) => {
      if (reaction.downgraded) return;
      showQuickQuip('Neeko · 镜头感知', reaction.quipText, '#f472b6');
      const cameraSummary = `Neeko 触发镜头感知（${reaction.kind}）：${reaction.quipText}`;
      orchestratorRef.current?.enqueueRoomInteraction({
        interactionKind: 'camera_reflex',
        zone,
        escalationLevel: 0,
        summary: cameraSummary,
        deliveryMode: 'silent_remember',
      });
      voiceControllerRef.current?.sendSomaticEvent({
        kind: 'camera_reflex',
        zone,
        summary: cameraSummary,
        escalationLevel: 0,
      });
    };
    bridge.onRoomNotification = (quipText) => {
      showQuickQuip('Neeko · 桌面台灯', quipText, '#f59e0b');
    };
    bridge.onPropTapCallback = (propId) => {
      voiceControllerRef.current?.unlockAudioContextOnGesture();
      if (bodyModeRef.current === 'vrm3d' && lastPointerPosRef.current) {
        emitTapBurst(lastPointerPosRef.current.x, lastPointerPosRef.current.y, 'accent');
      }
      lastInteractionAtMsRef.current = Date.now();
      orchestratorRef.current?.recordActivity();
      const outcome = bridge.roomInteraction.handlePropTap(propId, {
        lifeMode: bridge.runtime.frame.activity.lifeMode,
        currentNeonTheme: neonThemeRef.current,
        currentWeatherOverride: weatherOverrideRef.current,
      });

      setActiveRoomZone(outcome.zone);
      if (outcome.activityOverride) {
        bridge.runtime.requestActivityOverride(
          'prop_reaction',
          outcome.activityOverride.waypointId,
          outcome.activityOverride.motion,
          outcome.activityOverride.focusKind,
          outcome.activityOverride.durationSec,
        );
      }
      if (propId === 'stage_rug') {
        if (outcome.stageToggle) {
          const danceOptions = buildDynamicStageDanceOptions(vrmaLibraryRef.current);
          if (danceOptions.length > 0) {
            const picked = danceOptions[stageDanceIndexRef.current % danceOptions.length]!.id;
            stageDanceIndexRef.current += 1;
            bridge.roomInteraction.state.stageClipName = picked;
            setActiveStageDance(picked);
          }
        } else {
          setActiveStageDance(null);
        }
      }
      if (outcome.nextNeonTheme) {
        setNeonTheme(outcome.nextNeonTheme);
      }
      if (outcome.nextWeatherOverride !== undefined) {
        setWeatherOverride(outcome.nextWeatherOverride);
      }
      if (outcome.openDeskBrief) {
        handleOpenDeskBrief();
      }

      orchestratorRef.current?.enqueueRoomInteraction({
        interactionKind: propId === 'stage_rug' ? 'stage_easter_egg' : 'prop_toggle',
        zone: outcome.zone,
        ...(propId !== 'stage_rug' ? { propId } : {}),
        escalationLevel: outcome.escalationLevel,
        summary: outcome.summary,
        deliveryMode: outcome.requestCloudReplyInRoom ? 'reply_in_room' : 'silent_remember',
      });
      if (propId !== 'stage_rug') {
        voiceControllerRef.current?.sendSomaticEvent({
          kind: 'prop_toggle',
          zone: outcome.zone,
          summary: outcome.summary,
          escalationLevel: outcome.escalationLevel,
        });
      }

      showQuickQuip(
        propId === 'stage_rug' ? 'Neeko · 中央舞台' : 'Neeko · 小房间互动',
        outcome.quipText,
        outcome.escalationLevel >= 2 ? '#f43f5e' : '#818cf8',
      );
    };
    bridge.onPokeVisualCallback = (zone) => {
      voiceControllerRef.current?.unlockAudioContextOnGesture();
      if (bodyModeRef.current === 'vrm3d' && lastPointerPosRef.current) {
        emitTapBurst(
          lastPointerPosRef.current.x,
          lastPointerPosRef.current.y,
          zone === 'head' ? 'pat' : 'poke',
          zone === 'head' ? '摸摸头 ♪' : '戳一戳 ✦',
        );
      }
      lastInteractionAtMsRef.current = Date.now();
      const pokeZone = bridge.runtime.frame.locomotion.zone;
      const pokeSummary = zone === 'head' ? '主人轻轻摸了摸 Neeko 的头' : '主人轻拍了 Neeko';
      orchestratorRef.current?.enqueueRoomInteraction({
        interactionKind: 'poke',
        zone: pokeZone,
        escalationLevel: 0,
        summary: pokeSummary,
        deliveryMode: 'silent_remember',
      });
      voiceControllerRef.current?.sendSomaticEvent({
        kind: zone === 'head' ? 'head_pat' : 'cheek_poke',
        zone: pokeZone,
        summary: pokeSummary,
        escalationLevel: 0,
      });
    };
    bridge.onUserActivityCallback = () => {
      lastInteractionAtMsRef.current = Date.now();
      orchestratorRef.current?.recordActivity();
    };
    bridge.onOneShotMotionComplete = () => {
      bridge.runtime.setPreviewMotionPosture('idle');
      setActiveMotionSlot('idle');
    };
    bridge.onChoreographyActiveChange = (activeId) => {
      setActiveChoreography(activeId);
    };
    bridge.onBodyPostureChange = (posture) => {
      orchestratorRef.current?.handleBodyPostureChange(posture);
    };
    bridge.onChoreographyOutfitChange = (nextOutfit) => {
      bridge.outfitTransitionSeq += 1;
      setOutfit(nextOutfit);
      setOutfitVisibility(
        nextOutfit === 'off_duty' ? { ...DEFAULT_OFF_DUTY_OUTFIT } : { ...DEFAULT_WORK_OUTFIT },
      );
      orchestratorRef.current?.syncOutfitFromChoreography(nextOutfit);
    };

    const onKeyDown = () => {
      bridge.runtime.recordUserActivity();
      orchestratorRef.current?.recordActivity();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      bridge.onTelemetryPush = null;
      bridge.onCameraReaction = null;
      bridge.onRoomNotification = null;
      bridge.onPropTapCallback = null;
      bridge.onPokeVisualCallback = null;
      bridge.onUserActivityCallback = null;
      bridge.onOneShotMotionComplete = null;
      bridge.onChoreographyActiveChange = null;
      bridge.onBodyPostureChange = null;
      bridge.onChoreographyOutfitChange = null;
    };
  }, [emitTapBurst, handleOpenDeskBrief, showLiveCaption]);

  // Persist visual preferences safely in localStorage
  useEffect(() => {
    bridgeRef.current.inputs.outfitVisibility = outfitVisibility;
    bridgeRef.current.inputs.badgeThinkingPulse = badgeThinkingPulse;
    bridgeRef.current.inputs.vfxOverride = vfxOverride;
    bridgeRef.current.inputs.baseMotion = activeMotionSlot;
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, [outfitVisibility, badgeThinkingPulse, vfxOverride, activeMotionSlot]);

  useEffect(() => {
    saveClientPreferences({
      lookTuning,
      cameraPreset: initialPrefs.cameraPreset,
      cameraMode,
      qualityTier,
      neonTheme,
      showTelemetry,
      bodyMode,
      live2dSetId: normalizeLive2DSetId(live2dSetId) ?? DEFAULT_LIVE2D_SET_ID,
      neekoModelId: neekoVrmModelId === 'g7' ? 'g7' : 'v3',
    });
  }, [
    lookTuning,
    initialPrefs.cameraPreset,
    cameraMode,
    qualityTier,
    neonTheme,
    showTelemetry,
    bodyMode,
    live2dSetId,
    neekoVrmModelId,
  ]);

  useEffect(() => {
    saveStudioPreferences({
      autonomousRoam,
      audioMuted,
      audioVolume,
      renderingProfileId,
      live2dSetId,
      activeVrmModelId,
    });
  }, [
    autonomousRoam,
    audioMuted,
    audioVolume,
    renderingProfileId,
    live2dSetId,
    activeVrmModelId,
  ]);

  // Cross-visit continuity spawn + last-visit timestamp tracking
  useEffect(() => {
    const LAST_VISIT_KEY = 'neeko.client.lastVisitAt.v1';
    const nowMs = Date.now();
    let offlineDurationSec = 0;
    try {
      const prevRaw = window.localStorage.getItem(LAST_VISIT_KEY);
      if (prevRaw) {
        const prevMs = Number(prevRaw);
        if (Number.isFinite(prevMs) && prevMs > 0 && nowMs >= prevMs) {
          offlineDurationSec = Math.floor((nowMs - prevMs) / 1000);
        }
      }
      window.localStorage.setItem(LAST_VISIT_KEY, String(nowMs));
    } catch {
      // Ignore Safari private-mode storage restrictions
    }

    const decision = bridgeRef.current.runtime.applyInitialSpawn({
      beijingHour: getCurrentBeijingHour(),
      weatherCondition: effectiveWeatherCondition,
      offlineDurationSec,
      activeToolRunning: effectiveAmbientState.activeTool?.status === 'running',
    });
    setActiveRoomZone(decision.zone);

    if (decision.reunionTriggered) {
      orchestratorRef.current?.enqueueRoomInteraction({
        interactionKind: 'visit_reunion',
        zone: 'stage',
        escalationLevel: 1,
        summary: `主人隔了 ${Math.round(offlineDurationSec / 3600)} 小时重新走进小房间`,
        deliveryMode: 'reply_in_room',
      });
      if (!isOnline) {
        const reunionPreset = getMomentPresetMeta('long_time_no_see');
        setActiveCaption(reunionPreset);
        bridgeRef.current.runtime.triggerMomentLipSyncBurst(reunionPreset.lipSyncBurstSec);
      }
    }

    const touchVisit = () => {
      try {
        window.localStorage.setItem(LAST_VISIT_KEY, String(Date.now()));
      } catch {
        // Ignore storage write errors
      }
    };
    window.addEventListener('pagehide', touchVisit);
    return () => {
      window.removeEventListener('pagehide', touchVisit);
    };
    // Run intentionally once on mount to place Neeko coherently on room entry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the default 3D VRM (Neeko v3, with classic G7 / G4 / legacy fallback chain)
  // and progressive `/animations/manifest.json` independently so VRM mounts immediately
  // without waiting for ~4.4 MB of optional gesture/dance clips.
  useEffect(() => {
    if (!rendererReady) return;
    const renderer = bridgeRef.current.glRenderer;
    if (!renderer) return;
    let cancelled = false;
    const requestedModel = parseRequestedVrmModel();
    const defaultVrmUrls =
      requestedModel === 'sample'
        ? ['/models/sample_anime.vrm']
        : NEEKO_VRM_FALLBACK_CHAINS[neekoVrmModelId];

    const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
    void tryLoadVrmChain(defaultVrmUrls, renderer, activeProfile).then((loaded) => {
      if (cancelled) {
        disposeLoadedVrm(loaded);
        return;
      }
      if (loaded) {
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        disposeLoadedVrm(previous);
      }
    });

    const applyVrmaClipDurations = (library: LoadedVrmaLibrary) => {
      const choreography = bridgeRef.current.runtime.choreography;
      for (const [key, anim] of library.animations.entries()) {
        if (anim.duration > 0) {
          choreography.setClipDuration(key as ChoreographyMotionSlot, anim.duration);
        }
      }
    };

    void fetch('/animations/manifest.json', { cache: 'no-cache' })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw) => {
        if (!cancelled && raw) {
          setVrmaManifest(parseVrmaManifest(raw));
        }
      })
      .catch(() => {
        // Fallback to loaded library keys when manifest is unavailable
      });

    void loadVrmaLibraryProgressive('/animations/manifest.json', (coreLib) => {
      if (!cancelled) {
        applyVrmaClipDurations(coreLib);
        setVrmaLibrary(coreLib);
      }
    }).then((fullLib) => {
      if (!cancelled) {
        applyVrmaClipDurations(fullLib);
        setVrmaLibrary(fullLib);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [rendererReady]);

  // Load capabilities v2.4.0 independently of the 3D WebGLRenderer so 2D Live2D
  // cold starts also preallocate fixed custom expression slots and mutex adjacency.
  useEffect(() => {
    let cancelled = false;
    void fetch('/models/neeko_capabilities.json')
      .then((res) => (res.ok ? (res.json() as Promise<ExpressionCapabilitiesManifestLike>) : null))
      .then((capabilities) => {
        if (!cancelled && capabilities) {
          capabilitiesManifestRef.current = capabilities;
          bridgeRef.current.runtime.configureExpressionCapabilities(capabilities);
        }
      })
      .catch(() => {
        // Built-in capability v2.4.0 defaults remain active when manifest fetch fails.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    const bridge = bridgeRef.current;
    return () => {
      bridge.micAnalyzer.stop();
      disposeLoadedVrm(vrmAssetRef.current);
      vrmAssetRef.current = null;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (captionTimerRef.current !== null) window.clearTimeout(captionTimerRef.current);
      if (live2dMotionTimerRef.current !== null) window.clearTimeout(live2dMotionTimerRef.current);
    };
  }, []);

  const handleSwitchBuiltInModel = useCallback(
    async (target: 'sample' | 'neeko') => {
      if (modelSwitching) return;
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer) return;
      setModelSwitching(true);
      try {
        const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
        const loaded =
          target === 'neeko'
            ? await tryLoadVrmChain(NEEKO_VRM_FALLBACK_CHAINS[neekoVrmModelId], renderer, activeProfile)
            : await tryLoadDefaultVrm('/models/sample_anime.vrm', renderer, activeProfile);
        if (!loaded) {
          showToast('模型加载失败，请检查模型文件是否存在', 'error', 3000);
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        setActiveModelPreset(target);
        disposeLoadedVrm(previous);
        showToast(
          target === 'neeko'
            ? neekoVrmModelId === 'g7'
              ? '已切换至 Neeko G7 经典模型'
              : '已切换至 Neeko v3 模型'
            : '已切换至标准二次元样模',
          'success',
          2200,
        );
      } finally {
        setModelSwitching(false);
      }
    },
    [modelSwitching, neekoVrmModelId, showToast],
  );

  const handleSwitchNeekoModel = useCallback(
    async (nextId: 'v3' | 'g7') => {
      if (modelSwitching) return;
      if (nextId === neekoVrmModelId && activeModelPreset === 'neeko') return;
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer) return;
      setModelSwitching(true);
      try {
        const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
        const loaded = await tryLoadDefaultVrm(
          NEEKO_VRM_URLS[nextId],
          renderer,
          activeProfile,
        );
        if (!loaded) {
          showToast(
            nextId === 'v3'
              ? 'Neeko v3 模型加载失败，可先执行 pnpm assets:vrm'
              : 'G7 经典模型加载失败，可执行 pnpm assets:vrm --set g7',
            'error',
            3200,
          );
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        setNeekoVrmModelId(nextId);
        setActiveModelPreset('neeko');
        disposeLoadedVrm(previous);
        showToast(
          nextId === 'v3' ? '已切换至 Neeko v3' : '已切换至 G7 经典模型',
          'success',
          2200,
        );
      } finally {
        setModelSwitching(false);
      }
    },
    [activeModelPreset, modelSwitching, neekoVrmModelId, showToast],
  );

  const refreshAssetCatalogs = useCallback(
    async (notify = false) => {
      const [vrmRes, live2dRes] = await Promise.all([
        loadVrmCatalog(),
        loadLive2DSetCatalog(),
      ]);
      setVrmCatalog(vrmRes.entries);
      setLive2dSets(live2dRes.sets);
      const availabilityEntries = await Promise.all(
        vrmRes.entries.map(async (entry) => [
          entry.id,
          await probeBinaryAssetAvailability(entry.url),
        ] as const),
      );
      const nextAvailability = Object.fromEntries(availabilityEntries) as Record<
        string,
        AssetAvailability
      >;
      setVrmAvailability(nextAvailability);
      setNeekoModelAvailability({
        v3: nextAvailability.v3 ?? 'unknown',
        g7: nextAvailability.g7 ?? 'unknown',
      });
      if (notify) {
        showToast(
          `已刷新资源列表（${live2dRes.sets.length} 套 2D · ${vrmRes.entries.length} 个 3D）`,
          'success',
          2200,
        );
      }
    },
    [showToast],
  );

  // Dynamically load `/models/vrm-manifest.json` & `/neeko-assets/sets.json` on mount
  useEffect(() => {
    void refreshAssetCatalogs(false);
  }, [refreshAssetCatalogs]);

  // Re-probe asset availability whenever the creator drawer opens
  useEffect(() => {
    if (!drawerOpen) return;
    void refreshAssetCatalogs(false);
  }, [drawerOpen, refreshAssetCatalogs]);

  const handleSelectVrmCatalogEntry = useCallback(
    async (entry: VrmCatalogEntry) => {
      if (modelSwitching) return;
      if (!activeLocalVrmId && activeVrmModelId === entry.id && vrmAssetRef.current) return;
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer) return;
      setModelSwitching(true);
      try {
        const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
        const loaded = await tryLoadDefaultVrm(entry.url, renderer, activeProfile);
        if (!loaded) {
          setVrmAvailability((prev) => ({ ...prev, [entry.id]: 'missing' }));
          if (entry.id === 'v3' || entry.id === 'g7') {
            setNeekoModelAvailability((prev) => ({ ...prev, [entry.id]: 'missing' }));
          }
          showToast(
            entry.downloadCommand
              ? `${entry.shortLabel} 尚未下载，可执行 ${entry.downloadCommand}`
              : `${entry.shortLabel} 加载失败，请确认文件位于 ${entry.url}`,
            'error',
            3400,
          );
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        setActiveVrmModelId(entry.id);
        setActiveLocalVrmId(null);
        setActiveModelPreset(entry.id === 'sample' ? 'sample' : 'neeko');
        if (entry.id === 'v3' || entry.id === 'g7' || entry.id === 'g4' || entry.id === 'legacy') {
          setNeekoVrmModelId(entry.id);
        }
        setVrmAvailability((prev) => ({ ...prev, [entry.id]: 'available' }));
        if (entry.id === 'v3' || entry.id === 'g7') {
          setNeekoModelAvailability((prev) => ({ ...prev, [entry.id]: 'available' }));
        }
        disposeLoadedVrm(previous);
        showToast(`已切换至 ${entry.shortLabel}`, 'success', 2200);
      } finally {
        setModelSwitching(false);
      }
    },
    [activeLocalVrmId, activeVrmModelId, modelSwitching, showToast],
  );

  const handleSelectLocalVrm = useCallback(
    async (entry: LocalVrmEntry) => {
      if (modelSwitching || vrmLoading) return;
      if (activeLocalVrmId === entry.id && vrmAssetRef.current) return;
      setVrmLoading(true);
      try {
        const nextAsset = await loadVrmFromFile(
          entry.file,
          bridgeRef.current.glRenderer ?? undefined,
          resolveClientRenderingProfile(renderingProfileIdRef.current),
        );
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = nextAsset;
        bridgeRef.current.modelMetrics = nextAsset.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(nextAsset);
        setActiveLocalVrmId(entry.id);
        disposeLoadedVrm(previous);
        showToast(`已切换至本地模型 ${entry.label}`, 'success', 2200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '本地 VRM 模型切换失败';
        showToast(msg, 'error', 3600);
      } finally {
        setVrmLoading(false);
      }
    },
    [activeLocalVrmId, modelSwitching, showToast, vrmLoading],
  );

  const handleSwitchCharacterSet = useCallback(
    async (preset: CharacterPresetId) => {
      const target2d: Live2DAssetSetId = preset === 'classic' ? 'classic-v2' : 'v3';
      const target3d: 'v3' | 'g7' = preset === 'classic' ? 'g7' : 'v3';
      setLive2dSetId(target2d);
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer || modelSwitching) {
        setNeekoVrmModelId(target3d);
        setActiveVrmModelId(target3d);
        setActiveLocalVrmId(null);
        showToast(
          preset === 'classic' ? '已切换至经典套装' : '已切换至 Neeko v3 套装',
          'success',
          2200,
        );
        return;
      }
      if (!activeLocalVrmId && target3d === activeVrmModelId && activeModelPreset === 'neeko') {
        showToast(
          preset === 'classic' ? '已切换至经典套装（2D + 3D）' : '已切换至 Neeko v3 套装（2D + 3D）',
          'success',
          2200,
        );
        return;
      }
      setModelSwitching(true);
      try {
        const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
        const targetEntry = vrmCatalog.find((e) => e.id === target3d);
        const targetUrl = targetEntry?.url ?? NEEKO_VRM_URLS[target3d];
        const loaded = await tryLoadDefaultVrm(targetUrl, renderer, activeProfile);
        if (!loaded) {
          setVrmAvailability((prev) => ({ ...prev, [target3d]: 'missing' }));
          setNeekoModelAvailability((prev) => ({ ...prev, [target3d]: 'missing' }));
          showToast(
            target3d === 'g7'
              ? '2D 已切至经典 v2；3D G7 未下载（可执行 pnpm assets:vrm --set g7）'
              : '2D 已切至 Neeko v3；3D v3 未下载（可执行 pnpm assets:vrm）',
            'error',
            3600,
          );
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        setNeekoVrmModelId(target3d);
        setActiveVrmModelId(target3d);
        setActiveLocalVrmId(null);
        setActiveModelPreset('neeko');
        setVrmAvailability((prev) => ({ ...prev, [target3d]: 'available' }));
        setNeekoModelAvailability((prev) => ({ ...prev, [target3d]: 'available' }));
        disposeLoadedVrm(previous);
        showToast(
          preset === 'classic' ? '已联动切换至经典套装（2D + 3D）' : '已联动切换至 Neeko v3 套装（2D + 3D）',
          'success',
          2400,
        );
      } finally {
        setModelSwitching(false);
      }
    },
    [activeLocalVrmId, activeModelPreset, activeVrmModelId, modelSwitching, showToast, vrmCatalog],
  );

  const handleRenderingProfileChange = useCallback(
    async (nextId: ClientRenderingProfileId) => {
      if (modelSwitching) return;
      setRenderingProfileId(nextId);
      renderingProfileIdRef.current = nextId;
      const catalogItem = resolveRenderingProfileCatalogItem(nextId);
      const nextProfile = catalogItem.profile;
      setLookDevQa((prev) => ({
        ...prev,
        toneMapping: nextProfile.renderer.toneMapping,
        faceSdfSoftness: nextProfile.materialRules.celExtension.faceSdf.softness,
        faceSdfSssIntensity: nextProfile.materialRules.celExtension.faceSdf.sssIntensity,
      }));
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer) return;
      setModelSwitching(true);
      try {
        let loaded: LoadedVrmAsset | null = null;
        const activeLocal = activeLocalVrmId
          ? localVrmEntries.find((item) => item.id === activeLocalVrmId)
          : undefined;
        if (activeLocal) {
          loaded = await loadVrmFromFile(activeLocal.file, renderer, nextProfile);
        } else {
          const activeEntry = vrmCatalog.find((item) => item.id === activeVrmModelId);
          const urls = activeEntry
            ? [activeEntry.url]
            : activeModelPreset === 'neeko'
              ? NEEKO_VRM_FALLBACK_CHAINS[neekoVrmModelId]
              : ['/models/sample_anime.vrm'];
          loaded = await tryLoadVrmChain(urls, renderer, nextProfile);
        }
        if (!loaded) {
          showToast('渲染管线切换后模型重载失败', 'error', 3000);
          return;
        }
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = loaded;
        bridgeRef.current.modelMetrics = loaded.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(loaded);
        disposeLoadedVrm(previous);
        showToast(catalogItem.toastText, 'success', 2400);
      } finally {
        setModelSwitching(false);
      }
    },
    [
      activeLocalVrmId,
      activeModelPreset,
      activeVrmModelId,
      localVrmEntries,
      modelSwitching,
      neekoVrmModelId,
      showToast,
      vrmCatalog,
    ],
  );

  const handleQuickSelectVrmEntry = useCallback(
    (entry: VrmCatalogEntry) => {
      if (bodyModeRef.current !== 'vrm3d' || !bridgeRef.current.glRenderer) {
        pendingSampleSwitchRef.current = false;
        pendingVrmEntryRef.current = entry;
        setActiveVrmModelId(entry.id);
        setActiveLocalVrmId(null);
        setActiveModelPreset(entry.id === 'sample' ? 'sample' : 'neeko');
        if (entry.id === 'v3' || entry.id === 'g7' || entry.id === 'g4' || entry.id === 'legacy') {
          setNeekoVrmModelId(entry.id);
        }
        setBodyMode('vrm3d');
        showToast(`正在切换至 3D 模型 ${entry.shortLabel}`, 'info', 2200);
        return;
      }
      void handleSelectVrmCatalogEntry(entry);
    },
    [handleSelectVrmCatalogEntry, showToast],
  );

  const handleQuickSwitchToSample = useCallback(() => {
    if (bodyModeRef.current !== 'vrm3d' || !bridgeRef.current.glRenderer) {
      pendingVrmEntryRef.current = null;
      pendingSampleSwitchRef.current = true;
      setActiveLocalVrmId(null);
      setActiveModelPreset('sample');
      setBodyMode('vrm3d');
      showToast('正在切换至 3D 标准样模', 'info', 2200);
      return;
    }
    void handleSwitchBuiltInModel('sample');
  }, [handleSwitchBuiltInModel, showToast]);

  useEffect(() => {
    if (bodyMode !== 'vrm3d' || !rendererReady || !bridgeRef.current.glRenderer) return;
    if (pendingSampleSwitchRef.current) {
      pendingSampleSwitchRef.current = false;
      void handleSwitchBuiltInModel('sample');
      return;
    }
    const pendingEntry = pendingVrmEntryRef.current;
    if (pendingEntry) {
      pendingVrmEntryRef.current = null;
      void handleSelectVrmCatalogEntry(pendingEntry);
    }
  }, [bodyMode, rendererReady, handleSelectVrmCatalogEntry, handleSwitchBuiltInModel]);

  const refreshLlmModels = useCallback(async () => {
    if (!isOnline) {
      setLlmModelsState(null);
      return;
    }
    setLlmModelsLoading(true);
    try {
      const next = await fetchLlmModels();
      if (next) {
        setLlmModelsState(next);
      }
    } finally {
      setLlmModelsLoading(false);
    }
  }, [isOnline]);

  useEffect(() => {
    if (!modelPopoverOpen || !isOnline) return;
    void refreshLlmModels();
  }, [modelPopoverOpen, isOnline, refreshLlmModels]);

  const handleSelectLlmModel = useCallback(
    async (model: string | null) => {
      if (!isOnline || llmModelSwitching) return;
      setLlmModelSwitching(true);
      try {
        const next = await selectLlmModel(model);
        setLlmModelsState(next);
        if (next.fallbackActive && next.selectedModel) {
          showToast(
            `已保存偏好 ${next.selectedModel}（当前不可用，暂回退至 ${next.activeModel ?? '其他模型'}）`,
            'info',
            3200,
          );
        } else if (next.selectedModel === null) {
          showToast(
            `AI 大脑已切换为自动择优（当前：${next.activeModel ?? '自动'}）`,
            'success',
            2400,
          );
        } else {
          showToast(`AI 大脑偏好已切换至 ${next.selectedModel}`, 'success', 2400);
        }
      } catch {
        showToast('切换 AI 模型失败，请稍后重试', 'error', 2800);
      } finally {
        setLlmModelSwitching(false);
      }
    },
    [isOnline, llmModelSwitching, showToast],
  );

  const handleRendererReady = useCallback(() => {
    setRendererReady(true);
  }, []);

  const handleTriggerMoment = useCallback(
    (type: EmotionMomentType) => {
      activeLive2DComboIdRef.current = null;
      setActiveLive2DComboId(null);
      const preset = getMomentPresetMeta(type);
      bridgeRef.current.runtime.triggerMomentLipSyncBurst(preset.lipSyncBurstSec);
      if (bodyModeRef.current === 'live2d') {
        hotSwapRef.current?.getLive2DRealizer()?.triggerMomentLipSyncBurst(preset.lipSyncBurstSec);
      }
      bridgeRef.current.scheduler.markActivity(performance.now());

      showActiveMoment(preset);

      if (isOnline) {
        void postDebugEmotion({ action: 'trigger_moment', momentType: type }).catch(() => {
          showToast('后端情绪同步失败，已本地预览', 'error', 2600);
        });
        return;
      }

      const nowIso = new Date().toISOString();
      setEmotionState((prev) => evaluateEmotionMoment(prev, preset.buildSignal(nowIso)));
    },
    [isOnline, showToast, showActiveMoment],
  );

  const handleFastForwardDecay = useCallback(() => {
    bridgeRef.current.scheduler.markActivity(performance.now());
    if (isOnline) {
      void postDebugEmotion({ action: 'fast_forward_decay' }).catch(() => {
        showToast('后端衰减请求失败', 'error', 2400);
      });
      return;
    }

    setEmotionState((prev) => {
      const next = decayMood(prev, 15);
      if (!next.activeMoment) {
        setActiveCaption(null);
      }
      return next;
    });
  }, [isOnline, showToast]);

  const handleResetEmotion = useCallback(() => {
    activeLive2DComboIdRef.current = null;
    setActiveLive2DComboId(null);
    live2dPlayerRef.current?.setComboExpression(null);
    live2dPlayerRef.current?.stopMotion();
    setActiveLive2DMotionId(null);
    bridgeRef.current.runtime.clearMomentLipSyncBurst();
    hotSwapRef.current?.getLive2DRealizer()?.clearMomentLipSyncBurst();
    bridgeRef.current.scheduler.markActivity(performance.now());
    clearCaptionTimer();
    prevVoiceCaptionRef.current = null;
    liveCaptionVisibleRef.current = false;
    setActiveCaption(null);
    setLiveCaption(null);

    if (isOnline) {
      void postDebugEmotion({ action: 'reset' }).catch(() => {
        showToast('后端重置请求失败', 'error', 2400);
      });
      return;
    }

    setEmotionState(createInitialEmotionState(new Date().toISOString()));
  }, [isOnline, showToast, clearCaptionTimer]);

  const handleApprovalDecision = useCallback(
    (approvalId: string, decision: ApprovalDecision): boolean => {
      const orchestrator = orchestratorRef.current;
      if (!orchestrator) return false;
      const clientRequestId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
      const sent = orchestrator.submitApprovalDecision(approvalId, decision, clientRequestId);
      if (!sent) {
        showToast('当前连接未就绪，稍后重连再试', 'error', 2600);
      }
      return sent;
    },
    [showToast],
  );

  const handleAcceptCall = useCallback(
    (invite: ActiveCallInvite) => {
      const voiceCtrl = voiceControllerRef.current;
      const canUseVoice = Boolean(voiceCtrl) && voiceEnabled;
      // Unlock native-rate AudioContext synchronously inside user click gesture (iOS Safari)
      if (canUseVoice) {
        voiceCtrl?.unlockAudioContextSync();
      }
      orchestratorRef.current?.sendCallAccepted(invite, { voiceTakeover: canUseVoice });
      bridgeRef.current.scheduler.markActivity(performance.now());
      onCallAccepted?.(invite);

      if (!canUseVoice || !voiceCtrl) {
        bridgeRef.current.runtime.triggerMomentLipSyncBurst(2.8);
        showLiveCaption(
          'Neeko · 文字频道接通',
          invite.content || '喂喂？听得到吗！其实刚才就在等你接电话呢。',
          '#34d399',
          4200,
        );
        return;
      }

      void voiceCtrl
        .startCall({ callId: invite.callId, inviteReason: invite.content })
        .then((res) => {
          if (!res.ok) {
            // Graceful fallback to text channel + caption burst when mic/WS fails
            bridgeRef.current.runtime.triggerMomentLipSyncBurst(2.8);
            showLiveCaption('Neeko · 文字频道接通', invite.content, '#34d399', 4200);
          }
        });
    },
    [onCallAccepted, voiceEnabled, showLiveCaption],
  );

  const handleDeclineCall = useCallback((invite: ActiveCallInvite) => {
    orchestratorRef.current?.sendCallDeclined(invite);
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, []);

  const handleSimulateScenario = useCallback(
    async (scenario: SimulationScenario) => {
      if (!isOnline) {
        showToast('离线预览模式无法直连大脑，请在终端运行 pnpm dev:live 启动联机闭环', 'info', 4200);
        return;
      }
      setSimulatingScenario(scenario);
      try {
        await postSimulateEvent({
          scenario,
          bypassCooldown: scenario === 'proactive_call',
        });
        bridgeRef.current.scheduler.markActivity(performance.now());
        showToast(`已投递模拟事件：${scenario}`, 'success', 2200);
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : '模拟事件投递失败',
          'error',
          3200,
        );
      } finally {
        setSimulatingScenario(null);
      }
    },
    [isOnline, showToast],
  );

  const handleToggleMic = useCallback(async () => {
    if (micPendingRef.current) return;
    const bridge = bridgeRef.current;
    if (bridge.micAnalyzer.isActive()) {
      bridge.micAnalyzer.stop();
      setMicActive(false);
      showToast('已关闭麦克风实时口型', 'info', 2200);
      return;
    }

    micPendingRef.current = true;
    setMicPending(true);
    try {
      const res = await bridge.micAnalyzer.start();
      if (!res.ok) {
        setMicActive(false);
        showToast(res.message, 'error', 5200);
        return;
      }

      setMicActive(true);
      bridge.scheduler.markActivity(performance.now());
      showToast('麦克风口型已开启，对着手机说话试试吧', 'success', 2800);
    } catch {
      setMicActive(bridge.micAnalyzer.isActive());
      showToast('麦克风口型启动失败，请稍后重试', 'error', 4200);
    } finally {
      micPendingRef.current = false;
      setMicPending(false);
    }
  }, [showToast]);

  // Atomic VRM hot-swap: only commits and disposes old model AFTER new VRM passes full load & validation
  const handlePickVrmFile = useCallback(
    async (file: File) => {
      setVrmLoading(true);
      try {
        const nextAsset = await loadVrmFromFile(
          file,
          bridgeRef.current.glRenderer ?? undefined,
          resolveClientRenderingProfile(renderingProfileIdRef.current),
        );
        const previous = vrmAssetRef.current;
        vrmAssetRef.current = nextAsset;
        bridgeRef.current.modelMetrics = nextAsset.metrics;
        bridgeRef.current.scheduler.markActivity(performance.now());
        setVrmAsset(nextAsset);
        const localId = `local:${file.name}:${file.size}`;
        const localEntry: LocalVrmEntry = {
          id: localId,
          label: nextAsset.name || file.name.replace(/\.vrm$/i, ''),
          file,
          sizeMb: Math.max(0.1, Math.round((file.size / (1024 * 1024)) * 10) / 10),
        };
        setLocalVrmEntries((prev) => {
          const rest = prev.filter((item) => item.id !== localId);
          return [localEntry, ...rest].slice(0, 8);
        });
        setActiveLocalVrmId(localId);
        disposeLoadedVrm(previous);
        showToast(
          `已试穿 ${nextAsset.name}（VRM ${nextAsset.metaVersion}.x · ${nextAsset.metrics.height.toFixed(2)}m）`,
          'success',
          3200,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'VRM 模型加载失败，已保留当前形象。';
        showToast(msg, 'error', 4500);
      } finally {
        setVrmLoading(false);
      }
    },
    [showToast],
  );

  const handleResetToPlaceholder = useCallback(() => {
    const previous = vrmAssetRef.current;
    vrmAssetRef.current = null;
    bridgeRef.current.modelMetrics = { ...DEFAULT_PLACEHOLDER_METRICS };
    bridgeRef.current.scheduler.markActivity(performance.now());
    setVrmAsset(null);
    setActiveLocalVrmId(null);
    disposeLoadedVrm(previous);
    showToast('已切回内置三渲二风格化占位体', 'info', 2400);
  }, [showToast]);

  const handleContextLost = useCallback(() => {
    setContextLost(true);
  }, []);

  const handleContextRestored = useCallback(() => {
    setContextLost(false);
    showToast('3D 渲染上下文已自动恢复', 'success', 2600);
  }, [showToast]);

  const handleOutfitVisibilityChange = useCallback((next: OutfitVisibilityMap) => {
    bridgeRef.current.outfitTransitionSeq += 1;
    bridgeRef.current.scheduler.markActivity(performance.now());
    setOutfitVisibility(next);
  }, []);

  const handleVoiceOutfitChange = useCallback((nextOutfit: VoiceBodyOutfit) => {
    bridgeRef.current.outfitTransitionSeq += 1;
    bridgeRef.current.scheduler.markActivity(performance.now());
    setOutfit(nextOutfit);
    setOutfitVisibility(
      nextOutfit === 'off_duty' ? { ...DEFAULT_OFF_DUTY_OUTFIT } : { ...DEFAULT_WORK_OUTFIT },
    );
  }, []);

  const handleVfxOverrideChange = useCallback((next: VfxOverrideState) => {
    if (bridgeRef.current.runtime.frame.choreography.isActive) {
      bridgeRef.current.runtime.choreography.stop();
      setActiveChoreography(null);
    }
    clearTransientLiveCaption();
    bridgeRef.current.scheduler.markActivity(performance.now());
    setVfxOverride(next);
  }, [clearTransientLiveCaption]);

  const handleMotionSlotChange = useCallback((slot: BaseMotionSlot) => {
    if (bridgeRef.current.runtime.frame.choreography.isActive) {
      bridgeRef.current.runtime.choreography.stop();
      setActiveChoreography(null);
    }
    if (bridgeRef.current.roomInteraction.state.stageActive) {
      bridgeRef.current.roomInteraction.stopStagePerformance();
      setActiveStageDance(null);
    }
    clearTransientLiveCaption();
    bridgeRef.current.runtime.setPreviewMotionPosture(slot);
    bridgeRef.current.scheduler.markActivity(performance.now());
    setActiveMotionSlot(slot);
  }, [clearTransientLiveCaption]);

  const handleStageDanceChange = useCallback((clipName: string | null) => {
    if (bridgeRef.current.runtime.frame.choreography.isActive) {
      bridgeRef.current.runtime.choreography.stop();
      setActiveChoreography(null);
    }
    if (!clipName) {
      bridgeRef.current.roomInteraction.stopStagePerformance();
      setActiveStageDance(null);
      bridgeRef.current.scheduler.markActivity(performance.now());
      return;
    }
    bridgeRef.current.runtime.setPreviewMotionPosture('idle');
    setActiveMotionSlot('idle');
    bridgeRef.current.roomInteraction.startStagePerformance(clipName, 16);
    setActiveStageDance(clipName);
    setNeonTheme('party_pulse');
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, []);

  const handleTriggerChoreography = useCallback((id: ChoreographyPresetId) => {
    const meta = CHOREOGRAPHY_PRESETS.find((p) => p.id === id);
    const runtime = bridgeRef.current.runtime;
    // Reuse the authoritative live turn instead of inventing `activeTurnId + 1`: the
    // synthetic id let the choreography cursor drift past the shared TurnInterruptBus
    // and demoted the live turn's priority-1 (filler) cues. Falls back to the engine's
    // own cursor only when no voice session exists.
    const turnId =
      voiceControllerRef.current?.turnBus.getCurrentTurnId() ??
      runtime.choreography.getActiveTurnId();
    const res = runtime.choreography.applyDirective({
      turnId,
      source: 'llm',
      priority: 2,
      directive: { combo: id },
      bodyState: {
        posture: runtime.frame.locomotion.posture,
        outfit: outfitRef.current,
        lastInteractionSec: 0,
      },
    });
    bridgeRef.current.scheduler.markActivity(performance.now());
    if (!res.accepted) return;
    setActiveChoreography(runtime.choreography.getActiveComboId());
    runtime.triggerMomentLipSyncBurst(1.6);
    if (bodyModeRef.current === 'live2d') {
      const l2d = hotSwapRef.current?.getLive2DRealizer();
      l2d?.applyPerformanceCue(
        { source: 'im_stage_b', combo: id, turnId },
        { turnId, source: 'llm', priority: 2 },
      );
      l2d?.triggerMomentLipSyncBurst(1.6);
    }
    if (meta) {
      showLiveCaption(`Neeko · ${meta.label}`, meta.summary, meta.accentHex, 4200);
    }
  }, [showLiveCaption]);

  const handleStopChoreography = useCallback(() => {
    bridgeRef.current.runtime.choreography.stop();
    setActiveChoreography(null);
    clearTransientLiveCaption();
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, [clearTransientLiveCaption]);

  const handleLive2DPlayerReady = useCallback(
    (player: NeekoLive2DPlayer | null) => {
      live2dPlayerRef.current = player;
      hotSwapRef.current?.attachLive2DTarget(player);
      if (player) {
        if (activeLive2DComboIdRef.current) {
          player.setComboExpression(activeLive2DComboIdRef.current);
        }
        syncLive2DAmbientExpression(player);
      }
    },
    [syncLive2DAmbientExpression],
  );

  const handleLive2DSetChange = useCallback(
    (nextId: string) => {
      if (nextId === live2dSetId) return;
      setLive2dSetId(nextId);
      const nextSet = live2dSets.find((item) => item.id === nextId);
      showToast(`2D 立绘已切换至 ${nextSet?.label ?? nextId}`, 'success', 2000);
    },
    [live2dSetId, live2dSets, showToast],
  );

  const handleQuickSelectLive2DSet = useCallback(
    (setId: string) => {
      handleLive2DSetChange(setId);
      if (bodyModeRef.current !== 'live2d') {
        setBodyMode('live2d');
      }
    },
    [handleLive2DSetChange],
  );

  const handleLive2DComboChange = useCallback(
    (comboId: string | null) => {
      activeLive2DComboIdRef.current = comboId;
      setActiveLive2DComboId(comboId);
      const player = live2dPlayerRef.current;
      if (!player) return;
      player.setComboExpression(comboId);
      if (comboId === null) {
        const { weights, eyeVfx } = mapAvatarCommandToLive2D(avatarCommand, vfxOverride);
        player.setExpressionWeights(weights, { eyeVfx });
      }
    },
    [avatarCommand, vfxOverride],
  );

  const handleLive2DMotionChange = useCallback((clipId: string | null) => {
    if (live2dMotionTimerRef.current !== null) {
      window.clearTimeout(live2dMotionTimerRef.current);
      live2dMotionTimerRef.current = null;
    }
    const player = live2dPlayerRef.current;
    if (!clipId) {
      player?.stopMotion();
      setActiveLive2DMotionId(null);
      return;
    }
    setActiveLive2DMotionId(clipId);
    player?.playMotion(clipId);
    const clip = MOTION_BY_ID[clipId];
    if (clip && !clip.loop) {
      live2dMotionTimerRef.current = window.setTimeout(() => {
        live2dMotionTimerRef.current = null;
        setActiveLive2DMotionId((cur) => (cur === clipId ? null : cur));
      }, Math.ceil(clip.duration * 1000) + 180);
    }
  }, []);

  const handleLive2DPoke = useCallback((zone: 'head' | 'body') => {
    hotSwapRef.current?.getLive2DRealizer()?.triggerPokeReaction(zone);
    bridgeRef.current.onPokeVisualCallback?.(zone);
  }, []);

  const handleLive2DFrameTick = useCallback(() => {
    const l2d = hotSwapRef.current?.getLive2DRealizer();
    if (!l2d) return;
    const bridge = bridgeRef.current;
    const liveAudioActive =
      Boolean(bridge.voiceController?.isPlaybackLipSyncActive()) || bridge.micAnalyzer.isActive();
    if (l2d.isMomentLipSyncBurstActive() && !liveAudioActive) {
      return;
    }
    syncLive2DLipSyncFromBridge(bridge, l2d);
  }, []);

  const handleToggleBodyMode = useCallback(() => {
    setBodyMode((prev) => {
      const next: ClientBodyMode = prev === 'vrm3d' ? 'live2d' : 'vrm3d';
      showToast(
        next === 'live2d'
          ? '已热切换为 2D Live2D 身体（连接与语音保持不断开）'
          : '已热切换回 3D 房间身体（连接与语音保持不断开）',
        'info',
        2400,
      );
      return next;
    });
  }, [showToast]);

  const handleDragEnter = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isFileDragEvent(e)) return;
    dragDepthRef.current += 1;
    setDragHoverVrm(true);
  }, []);

  const handleDragOver = useCallback((e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (isFileDragEvent(e) && dragDepthRef.current === 0) {
      dragDepthRef.current = 1;
      setDragHoverVrm(true);
    }
  }, []);

  const handleDragLeave = useCallback(() => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragHoverVrm(false);
  }, []);

  const handlePickVrmaFile = useCallback(
    (file: File) => {
      void loadVrmaFromFile(file)
        .then(({ name, animation }) => {
          setVrmaLibrary((prev) => {
            const nextMap = new Map(prev?.animations ?? []);
            const nextLoops = new Map(prev?.loopByKey ?? []);
            nextMap.set(name, animation);
            nextLoops.set(name, true);
            return { animations: nextMap, loopByKey: nextLoops };
          });
          handleStageDanceChange(name);
          showToast(`已载入 .vrma 动作「${name}」`, 'success', 2800);
        })
        .catch((err) => {
          showToast(err instanceof Error ? err.message : '.vrma 动画加载失败', 'error', 4200);
        });
    },
    [handleStageDanceChange, showToast],
  );

  const dynamicStageDanceOptions = useMemo(
    () => buildDynamicStageDanceOptions(vrmaLibrary, vrmaManifest?.stagePerformances),
    [vrmaLibrary, vrmaManifest],
  );

  const dynamicMotionSlotOptions = useMemo(
    () => buildDynamicMotionSlotOptions(vrmaLibrary, vrmaManifest),
    [vrmaLibrary, vrmaManifest],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragHoverVrm(false);
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.vrma')) {
        handlePickVrmaFile(file);
        return;
      }
      void handlePickVrmFile(file);
    },
    [handlePickVrmFile, handlePickVrmaFile],
  );

  const handleCycleUiTheme = useCallback(
    (ev?: React.MouseEvent<HTMLButtonElement>) => {
      if (ev && (ev.clientX > 0 || ev.clientY > 0)) {
        emitTapBurst(ev.clientX, ev.clientY, 'accent');
      }
      setUiThemePref((prev) => {
        const next = cycleUiThemePreference(prev);
        showToast(`视觉主题：${getUiThemePreferenceLabel(next)}`, 'info', 1800);
        return next;
      });
    },
    [emitTapBurst, showToast],
  );

  const handleStudioSnap = useCallback(async () => {
    try {
      let dataUrl: string | null = null;
      if (bodyModeRef.current === 'live2d' && live2dSnapCaptureRef.current) {
        dataUrl = await live2dSnapCaptureRef.current();
      } else {
        const canvas = mainStageRef.current?.querySelector('canvas');
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          dataUrl = canvas.toDataURL('image/png');
        }
      }
      if (!dataUrl) {
        showToast('画面尚未就绪，稍后再试一次高清留影', 'info', 2200);
        return;
      }
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `neeko-studio-${stamp}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast('已保存高清留影 PNG', 'success', 2400);
    } catch {
      showToast('高清留影保存失败，请检查浏览器下载权限', 'error', 2600);
    }
  }, [showToast]);

  const handleOfflineVoiceHint = useCallback(() => {
    showToast('当前离线预览中，连上 Brain 后即可开启语音连麦', 'info', 2800);
  }, [showToast]);

  const handleToggleAudioMute = useCallback(
    (ev?: React.MouseEvent<HTMLButtonElement>) => {
      if (ev && (ev.clientX > 0 || ev.clientY > 0)) {
        emitTapBurst(ev.clientX, ev.clientY, 'accent');
      }
      setAudioMuted((prev) => {
        const next = !prev;
        showToast(
          next
            ? '全局声音已静音（快捷键 M）'
            : `全局声音已恢复（${Math.round(audioVolume * 100)}%）`,
          'info',
          1800,
        );
        return next;
      });
    },
    [audioVolume, emitTapBurst, showToast],
  );

  const handleAudioVolumeChange = useCallback((nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(nextVolume * 100) / 100));
    setAudioVolume(clamped);
    if (clamped === 0) {
      setAudioMuted(true);
    } else {
      setAudioMuted(false);
    }
  }, []);

  const handleAutonomousRoamChange = useCallback(
    (enabled: boolean) => {
      setAutonomousRoam(enabled);
      bridgeRef.current.inputs.autonomousRoam = enabled;
      bridgeRef.current.runtime.recordUserActivity();
      bridgeRef.current.scheduler.markActivity(performance.now());
      showToast(
        enabled ? '已恢复 Neeko 房间自由巡游' : '已暂停自动巡游，Neeko 将留在当前区域',
        'info',
        2000,
      );
    },
    [showToast],
  );

  const handleGuideToZone = useCallback(
    (zone: RoomZoneId) => {
      const bridge = bridgeRef.current;
      bridge.runtime.guideToZone(zone);
      bridge.runtime.recordUserActivity();
      bridge.scheduler.markActivity(performance.now());
      setActiveRoomZone(zone);
      showToast(`正在引导 Neeko 前往${ROOM_ZONE_LABELS[zone]}`, 'info', 1800);
    },
    [showToast],
  );

  const handleTriggerRoomProp = useCallback((propId: InteractiveTargetId) => {
    bridgeRef.current.onPropTapCallback?.(propId);
  }, []);

  // Publish live clearance offset so Mobile Live2D captions sit cleanly above the compact Live2D strip.
  const mobileLive2dStripVisible =
    !isDesktop &&
    bodyMode === 'live2d' &&
    !zenMode &&
    !chatOpen &&
    !drawerMounted &&
    !deskBriefMounted &&
    !selfAwarenessMounted;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(
      '--neeko-live2d-strip-offset',
      mobileLive2dStripVisible ? '3.25rem' : '0px',
    );
    return () => {
      root.style.removeProperty('--neeko-live2d-strip-offset');
    };
  }, [mobileLive2dStripVisible]);

  // Desktop-grade keyboard shortcuts (Z / T / C / 2 / D / M / ? / Esc)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      const action = resolveNeekoShortcut(
        {
          key: ev.key,
          metaKey: ev.metaKey,
          ctrlKey: ev.ctrlKey,
          altKey: ev.altKey,
          shiftKey: ev.shiftKey,
          repeat: ev.repeat,
          isComposing: ev.isComposing,
          targetTagName: target?.tagName ?? null,
          targetIsEditable: Boolean(target?.isContentEditable),
        },
        {
          modalBlocked: authGateLocked || contextLost || Boolean(liveState?.activeCallInvite),
          zenMode,
          shortcutsOpen,
        },
      );
      if (!action) return;
      ev.preventDefault();
      if (action === 'close_shortcuts') {
        setShortcutsOpen(false);
        return;
      }
      if (action === 'exit_zen') {
        setZenMode(false);
        return;
      }
      if (action === 'toggle_shortcuts') {
        setZenMode(false);
        setModelPopoverOpen(false);
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (action === 'toggle_mute') {
        handleToggleAudioMute();
        return;
      }
      if (action === 'toggle_zen') {
        setZenMode((prev) => {
          if (!prev) {
            setChatOpen(false);
            setDrawerOpen(false);
            setDeskBriefOpen(false);
            setSelfAwarenessOpen(false);
            setShortcutsOpen(false);
            setModelPopoverOpen(false);
          }
          return !prev;
        });
        return;
      }
      if (action === 'cycle_theme') {
        handleCycleUiTheme();
        return;
      }
      if (action === 'toggle_chat') {
        setZenMode(false);
        setModelPopoverOpen(false);
        setChatOpen((prev) => !prev);
        return;
      }
      if (action === 'toggle_body_mode') {
        handleToggleBodyMode();
        return;
      }
      if (action === 'toggle_drawer') {
        preloadCreatorDrawer();
        setZenMode(false);
        setDeskBriefOpen(false);
        setSelfAwarenessOpen(false);
        setModelPopoverOpen(false);
        setDrawerOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    authGateLocked,
    contextLost,
    liveState?.activeCallInvite,
    zenMode,
    shortcutsOpen,
    handleCycleUiTheme,
    handleToggleAudioMute,
    handleToggleBodyMode,
    preloadCreatorDrawer,
  ]);

  return (
    <main
      ref={mainStageRef}
      className="relative h-[100dvh] w-full overflow-hidden bg-[var(--neeko-stage-bg)] transition-colors duration-300"
      onPointerDownCapture={(ev) => {
        voiceControllerRef.current?.unlockAudioContextOnGesture();
        lastPointerPosRef.current = { x: ev.clientX, y: ev.clientY };
        if (
          ev.button === 0 &&
          bodyModeRef.current === 'vrm3d' &&
          ev.target instanceof HTMLCanvasElement
        ) {
          emitTapBurst(ev.clientX, ev.clientY, 'ripple');
        }
      }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Fullscreen Stage Canvas (hot-swappable 3D VRM / 2D Live2D without tearing down session) */}
      {bodyMode === 'live2d' ? (
        <Suspense
          fallback={
            <div className="flex h-full w-full items-center justify-center bg-[var(--neeko-stage-bg)] text-xs text-[var(--neeko-ink-muted)]">
              正在准备 2D Live2D 舞台…
            </div>
          }
        >
          <Live2DCanvas
            assetBaseUrl={selectedLive2DSet.assetBaseUrl}
            assetSetId={selectedLive2DSet.id}
            live2dSets={live2dSets}
            onAssetSetChange={handleLive2DSetChange}
            activeComboExpressionId={activeLive2DComboId}
            onComboExpressionChange={handleLive2DComboChange}
            showTelemetry={showTelemetry}
            zenMode={zenMode}
            desktopRailOpen={desktopRailOpen}
            mobileStripHidden={chatOpen || drawerMounted || deskBriefMounted || selfAwarenessMounted}
            moodAuraHex={moodAura.accentHex}
            vfxOverride={vfxOverride}
            onVfxOverrideChange={handleVfxOverrideChange}
            registerSnapCapture={handleRegisterLive2DSnap}
            onPlayerReady={handleLive2DPlayerReady}
            onPoke={handleLive2DPoke}
            onTapFeedback={emitTapBurst}
            onTelemetryPush={setTelemetry}
            onFrameTick={handleLive2DFrameTick}
            onFallbackTo3D={() => setBodyMode('vrm3d')}
          />
        </Suspense>
      ) : (
        <NeekoCanvas
          bridge={bridgeRef.current}
          vrmAsset={vrmAsset}
          vrmaLibrary={vrmaLibrary}
          qualityTier={qualityTier}
          weatherCondition={effectiveWeatherCondition}
          moodLabel={moodLabel}
          pendingApprovalCount={isOnline ? (liveState?.pendingApprovals.length ?? 0) : 0}
          freeOrbit={cameraMode === 'free_orbit'}
          renderingProfileId={renderingProfileId}
          grayscale={lookDevQa.grayscale}
          onContextLost={handleContextLost}
          onContextRestored={handleContextRestored}
          onRendererReady={handleRendererReady}
        />
      )}

      {/* GPU-composited tactile porcelain touch ripples & geometric sparkles (0 idle cost) */}
      <TapFeedbackLayer bursts={tapBursts} />

      {/* Unified Top Safe Rail — optically aligned left/right clusters, zero hardcoded overlaps */}
      <header
        aria-label="顶部状态与视图控制"
        className={`pointer-events-none fixed inset-x-[var(--neeko-edge-x)] top-[var(--neeko-edge-top)] z-20 flex items-start justify-between gap-2 transition-[opacity,transform] duration-200 ease-out ${
          zenMode ? '-translate-y-2 opacity-0' : 'translate-y-0 opacity-100'
        }`}
        aria-hidden={zenMode || undefined}
        inert={zenMode ? true : undefined}
      >
        <div className="flex flex-wrap items-start gap-2">
          <ConnectionBadge
            mode={liveState?.mode ?? 'offline'}
            ambientState={effectiveAmbientState}
            moodAura={moodAura}
            bodyMode={bodyMode}
          />
          <TelemetryPill visible={showTelemetry} snapshot={telemetry} />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ModelSwitcherPopover
            open={modelPopoverOpen}
            onToggle={() => {
              setShortcutsOpen(false);
              setModelPopoverOpen((prev) => !prev);
            }}
            onClose={() => setModelPopoverOpen(false)}
            bodyMode={bodyMode}
            vrmCatalog={vrmCatalog}
            activeVrmModelId={activeVrmModelId}
            activeModelPreset={activeModelPreset}
            vrmAvailability={vrmAvailability}
            localVrmEntries={localVrmEntries}
            activeLocalVrmId={activeLocalVrmId}
            live2dSets={live2dSets}
            activeLive2DSetId={selectedLive2DSet.id}
            modelSwitching={modelSwitching || vrmLoading}
            onSelectVrmCatalogEntry={handleQuickSelectVrmEntry}
            onSelectLocalVrm={(entry) => {
              if (bodyModeRef.current !== 'vrm3d') {
                setBodyMode('vrm3d');
              }
              void handleSelectLocalVrm(entry);
            }}
            onSwitchToSample={handleQuickSwitchToSample}
            onSelectLive2DSet={handleQuickSelectLive2DSet}
            onRefreshCatalogs={() => void refreshAssetCatalogs(true)}
            onOpenStudioModelsTab={() => {
              preloadCreatorDrawer();
              setDeskBriefOpen(false);
              setSelfAwarenessOpen(false);
              setActiveTab('look');
              setDrawerOpen(true);
            }}
            isOnline={isOnline}
            llmState={llmModelsState}
            llmLoading={llmModelsLoading}
            llmSwitching={llmModelSwitching}
            onSelectLlmModel={(model) => void handleSelectLlmModel(model)}
            onRefreshLlmModels={() => void refreshLlmModels()}
          />

          <div className="neeko-glass pointer-events-auto flex h-10 shrink-0 items-center gap-0.5 rounded-full p-1 lg:h-9">
          <button
            ref={selfAwarenessTriggerRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={selfAwarenessOpen}
            aria-pressed={selfAwarenessOpen}
            onPointerEnter={preloadSelfAwarenessDrawer}
            onFocus={preloadSelfAwarenessDrawer}
            onClick={handleToggleSelfAwareness}
            aria-label="打开自我认知档案"
            title="Neeko 自我认知档案（MindMem+ 只读视图）"
            className={`neeko-option inline-flex h-8 w-8 items-center justify-center gap-1.5 rounded-full text-[11px] font-medium lg:h-7 lg:w-auto lg:px-2.5 ${
              selfAwarenessOpen
                ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]'
                : 'neeko-btn-ghost'
            }`}
          >
            <IconSparkles size={14} />
            <span className="hidden lg:inline">认知</span>
          </button>
          <span className="neeko-divider-v h-3.5" aria-hidden="true" />
          <button
            type="button"
            onClick={handleCycleUiTheme}
            aria-label={`切换视觉主题，当前：${getUiThemePreferenceLabel(uiThemePref)}`}
            title={`主题：${getUiThemePreferenceLabel(uiThemePref)}（快捷键 T · 自动/昼间奶油/夜间曜石）`}
            className="neeko-btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium lg:h-7"
          >
            <span key={uiThemePref} className="neeko-icon-pop inline-flex">
              {uiThemePref === 'day' ? (
                <IconSun size={14} />
              ) : uiThemePref === 'night' ? (
                <IconMoon size={14} />
              ) : (
                <IconAutoTheme size={14} />
              )}
            </span>
            <span className="hidden sm:inline">{getUiThemePreferenceLabel(uiThemePref)}</span>
          </button>
          <span className="neeko-divider-v h-3.5" aria-hidden="true" />
          <button
            type="button"
            aria-pressed={audioMuted}
            onClick={handleToggleAudioMute}
            aria-label={audioMuted ? '取消全局静音' : '开启全局静音'}
            title={
              audioMuted
                ? '全局声音已静音（点击或按 M 恢复）'
                : `全局音量 ${Math.round(audioVolume * 100)}%（点击或按 M 静音）`
            }
            className={`neeko-option inline-flex h-8 w-8 items-center justify-center rounded-full lg:h-7 lg:w-7 ${
              audioMuted
                ? 'bg-[var(--neeko-danger-soft)] text-[var(--neeko-danger)]'
                : 'neeko-btn-ghost'
            }`}
          >
            <span key={audioMuted ? 'muted' : 'unmuted'} className="neeko-icon-pop inline-flex">
              {audioMuted ? <IconVolumeMute size={14} /> : <IconSpeaker size={14} />}
            </span>
          </button>
          <span className="neeko-divider-v hidden h-3.5 lg:block" aria-hidden="true" />
          <button
            type="button"
            aria-expanded={shortcutsOpen}
            onClick={() => {
              setModelPopoverOpen(false);
              setShortcutsOpen((prev) => !prev);
            }}
            aria-label="打开键盘快捷键速查表"
            title="键盘快捷键速查表（快捷键 ?）"
            className={`neeko-option hidden h-7 w-7 items-center justify-center rounded-full lg:inline-flex ${
              shortcutsOpen
                ? 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]'
                : 'neeko-btn-ghost'
            }`}
          >
            <IconKeyboard size={14} />
          </button>
          <span className="neeko-divider-v h-3.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => {
              setChatOpen(false);
              setDrawerOpen(false);
              setDeskBriefOpen(false);
              setSelfAwarenessOpen(false);
              setShortcutsOpen(false);
              setModelPopoverOpen(false);
              setZenMode(true);
            }}
            aria-label="进入纯净欣赏模式"
            title="纯净欣赏模式（快捷键 Z · 隐藏界面并支持高清留影）"
            className="neeko-btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full lg:h-7 lg:w-7"
          >
            <IconEyeOff size={14} />
          </button>
          </div>
        </div>
      </header>

      {/* Whisper-quiet Zen Mode Studio Snap & Restore capsule */}
      {zenMode && (
        <div className="neeko-glass neeko-enter-fade fixed top-[var(--neeko-edge-top)] right-[var(--neeko-edge-x)] z-30 flex h-10 items-center gap-0.5 rounded-full p-1 opacity-85 transition-opacity hover:opacity-100 lg:h-9">
          <button
            type="button"
            onClick={() => void handleStudioSnap()}
            aria-label="保存高清留影 PNG"
            title="保存当前画布为高清留影 PNG"
            className="neeko-btn-ghost neeko-option inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium lg:h-7"
          >
            <IconAperture size={14} />
            <span>高清留影</span>
          </button>
          <span className="neeko-divider-v h-3.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setZenMode(false)}
            aria-label="退出纯净模式"
            title="恢复界面控件（快捷键 Esc / Z）"
            className="neeko-btn-ghost neeko-option inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium lg:h-7"
          >
            <IconEye size={14} />
            <span>恢复界面</span>
          </button>
        </div>
      )}

      {/* Upper-mid Proactive Call Invite Overlay */}
      <CallInviteOverlay
        invite={liveState?.activeCallInvite ?? null}
        isOnline={isOnline}
        desktopRailOpen={desktopRailOpen}
        onAccept={handleAcceptCall}
        onDecline={handleDeclineCall}
      />

      {/* Editorial Moment / Live2D Visual-Novel Dialogue Caption */}
      <MomentCaptionPill
        preset={activeCaption}
        liveCaption={liveCaption}
        suppressed={Boolean(liveState?.activeCallInvite) || (bodyMode === 'live2d' && chatOpen)}
        bodyMode={bodyMode}
        desktopRailOpen={desktopRailOpen}
        speaking={voiceState.status === 'speaking' || simulatedSpeech}
      />

      {/* Bottom non-intrusive DeferredApproval Card */}
      <ApprovalCardOverlay
        pendingApprovals={liveState?.pendingApprovals ?? []}
        submittingIds={liveState?.submittingApprovalIds ?? new Set<string>()}
        isOnline={isOnline}
        drawerOpen={drawerOpen || deskBriefOpen || selfAwarenessOpen}
        desktopRailOpen={desktopRailOpen}
        onDecide={handleApprovalDecision}
        onExpandFromDrawer={() => {
          setDeskBriefOpen(false);
          setSelfAwarenessOpen(false);
          setDrawerOpen(false);
        }}
      />

      {/* Transient status/error Toast */}
      <StatusToast
        toast={toast}
        drawerOpen={drawerMounted || deskBriefMounted || selfAwarenessMounted}
        isDesktop={isDesktop}
      />

      {/* Owner Access Token unlock gate when Gateway auth is required */}
      <OwnerAuthOverlay
        open={authGateLocked}
        onAuthenticated={handleOwnerAuthenticated}
      />

      {/* WebGL Context Lost recovery dialog */}
      {contextLost && (
        <div
          ref={contextLostDialogRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="neeko-context-lost-title"
          aria-describedby="neeko-context-lost-desc"
          style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
          className="neeko-enter-fade fixed inset-0 z-[60] flex items-center justify-center px-6 text-center backdrop-blur-md"
        >
          <div className="neeko-glass-strong neeko-enter-pop max-w-xs space-y-2.5 rounded-[24px] p-6">
            <div
              id="neeko-context-lost-title"
              className="text-sm font-semibold text-[var(--neeko-ink)]"
            >
              3D 画面暂停恢复中
            </div>
            <p
              id="neeko-context-lost-desc"
              className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]"
            >
              系统临时回收了 WebGL 渲染上下文，稍等片刻即可自动恢复，或轻点下方刷新页面。
            </p>
            <button
              type="button"
              autoFocus
              onClick={() => window.location.reload()}
              className="neeko-btn-accent neeko-tap neeko-option mt-2 rounded-full px-5 py-2 text-xs font-semibold"
            >
              重新加载房间
            </button>
          </div>
        </div>
      )}

      {/* Desktop drag-and-drop overlay */}
      {dragHoverVrm && (
        <div
          style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
          className="neeko-enter-fade pointer-events-none fixed inset-0 z-40 flex items-center justify-center px-6 backdrop-blur-sm"
        >
          <div className="neeko-glass-strong neeko-enter-pop rounded-[24px] border-2 border-dashed border-[var(--neeko-accent)] px-7 py-5 text-center text-sm font-semibold text-[var(--neeko-ink)]">
            松开手即可为 Neeko 热替换试穿本地 `.vrm` 模型，或载入 `.vrma` 动作片段
          </div>
        </div>
      )}

      {/* Room Chat Floating Glass Panel (Left-aligned on Desktop, Full-width above Dock on Mobile) */}
      <RoomChatPanel
        open={chatOpen && !hudHidden}
        isOnline={isOnline}
        awaitingReply={chatAwaitingReply}
        entries={roomChatEntries}
        onSend={handleSendRoomChat}
        onClose={() => setChatOpen(false)}
      />

      {/* Separated Desktop Centered Dock & Mobile Thumb-Zone Dock */}
      <SpatialCommandDock
        dockRef={hudDockRef}
        creatorTriggerRef={creatorTriggerRef}
        hidden={hudHidden}
        desktopRailOpen={desktopRailOpen}
        isOnline={isOnline}
        voiceEnabled={voiceEnabled}
        voiceState={voiceState}
        chatOpen={chatOpen}
        chatUnreadCount={chatUnreadCount}
        bodyMode={bodyMode}
        cameraMode={cameraMode}
        cameraModeLabel={cameraModeLabel}
        activeOrbitPreset={activeOrbitPreset}
        drawerOpen={drawerOpen}
        onStartCall={() => {
          const voiceCtrl = voiceControllerRef.current;
          if (!voiceCtrl) return;
          voiceCtrl.unlockAudioContextSync();
          void voiceCtrl.startCall();
        }}
        onHangup={() => voiceControllerRef.current?.stopCall()}
        onToggleMute={() =>
          voiceControllerRef.current?.setMuted(!voiceControllerRef.current.getState().muted)
        }
        onVadProfileChange={(profile) => voiceControllerRef.current?.setVadProfile(profile)}
        onInterrupt={() => voiceControllerRef.current?.triggerBargeIn()}
        onStartPtt={() => voiceControllerRef.current?.startPtt()}
        onStopPtt={() => voiceControllerRef.current?.stopPtt()}
        onToggleCamera={() => void voiceControllerRef.current?.toggleCamera()}
        onSnapVision={() => void voiceControllerRef.current?.snapVisionFrame()}
        onOfflineVoiceHint={handleOfflineVoiceHint}
        onToggleChat={() => setChatOpen((prev) => !prev)}
        onToggleBodyMode={handleToggleBodyMode}
        onPreloadLive2D={preloadLive2DCanvas}
        onCycleCameraMode={cycleCameraMode}
        onToggleFreeOrbit={toggleFreeOrbit}
        onSelectOrbitPreset={handleSelectOrbitPreset}
        onToggleDrawer={() => {
          preloadCreatorDrawer();
          setDeskBriefOpen(false);
          setSelfAwarenessOpen(false);
          setDrawerOpen((prev) => !prev);
        }}
        onPreloadDrawer={preloadCreatorDrawer}
      />

      {/* Adaptive Studio Inspector (Desktop Floating Right Rail / Mobile Bottom Sheet) */}
      {drawerMounted && (
        <Suspense
          fallback={<SheetFallback className="z-30 h-[54dvh] max-h-[520px] min-h-[320px]" />}
        >
          <CreatorDrawer
            open={drawerOpen}
            exiting={!drawerOpen}
            micPending={micPending}
            bodyMode={bodyMode}
            onBodyModeChange={setBodyMode}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            onClose={() => setDrawerOpen(false)}
            connectionMode={liveState?.mode ?? 'offline'}
            memorySummary={liveState?.memorySummary ?? null}
            simulatingScenario={simulatingScenario}
            onSimulateScenario={(scenario) => void handleSimulateScenario(scenario)}
            onOpenDeskBrief={handleOpenDeskBrief}
            emotionState={effectiveEmotionState}
            avatarCommand={avatarCommand}
            onTriggerMoment={handleTriggerMoment}
            onFastForwardDecay={handleFastForwardDecay}
            onResetEmotion={handleResetEmotion}
            cameraMode={cameraMode}
            onCameraModeChange={handleCameraModeChange}
            lookTuning={lookTuning}
            onLookTuningChange={setLookTuning}
            onResetLookTuning={() => setLookTuning({ ...DEFAULT_LOOK_TUNING })}
            simulatedSpeech={simulatedSpeech}
            onSimulatedSpeechChange={setSimulatedSpeech}
            micActive={micActive}
            onToggleMic={() => void handleToggleMic()}
            activeManualViseme={manualViseme}
            onManualVisemeChange={setManualViseme}
            outfit={outfit}
            onOutfitChange={handleVoiceOutfitChange}
            voiceState={voiceState}
            vrmAsset={vrmAsset}
            vrmLoading={vrmLoading}
            live2dSetId={selectedLive2DSet.id}
            live2dSets={live2dSets}
            onLive2DSetChange={handleLive2DSetChange}
            activeLive2DComboId={activeLive2DComboId}
            onLive2DComboChange={handleLive2DComboChange}
            activeLive2DMotionId={activeLive2DMotionId}
            onLive2DMotionChange={handleLive2DMotionChange}
            onCharacterSetChange={(preset) => void handleSwitchCharacterSet(preset)}
            neekoModelId={neekoVrmModelId === 'g7' ? 'g7' : 'v3'}
            neekoModelAvailability={neekoModelAvailability}
            onNeekoModelChange={(id) => void handleSwitchNeekoModel(id)}
            vrmCatalog={vrmCatalog}
            activeVrmModelId={activeVrmModelId}
            vrmAvailability={vrmAvailability}
            onSelectVrmCatalogEntry={(entry) => void handleSelectVrmCatalogEntry(entry)}
            localVrmEntries={localVrmEntries}
            activeLocalVrmId={activeLocalVrmId}
            onSelectLocalVrm={(entry) => void handleSelectLocalVrm(entry)}
            onRefreshCatalogs={() => void refreshAssetCatalogs(true)}
            activeModelPreset={activeModelPreset}
            modelSwitching={modelSwitching}
            rendererReady={rendererReady}
            onSwitchBuiltInModel={(preset) => void handleSwitchBuiltInModel(preset)}
            onPickVrmFile={(file) => void handlePickVrmFile(file)}
            onResetToPlaceholder={handleResetToPlaceholder}
            showTelemetry={showTelemetry}
            onShowTelemetryChange={setShowTelemetry}
            force30fps={force30fps}
            onForce30fpsChange={setForce30fps}
            qualityTier={qualityTier}
            onQualityTierChange={setQualityTier}
            neonTheme={neonTheme}
            onNeonThemeChange={setNeonTheme}
            weatherOverride={weatherOverride}
            onWeatherOverrideChange={setWeatherOverride}
            outfitVisibility={outfitVisibility}
            onOutfitVisibilityChange={handleOutfitVisibilityChange}
            badgeThinkingPulse={badgeThinkingPulse}
            onBadgeThinkingPulseChange={setBadgeThinkingPulse}
            vfxOverride={vfxOverride}
            onVfxOverrideChange={handleVfxOverrideChange}
            activeMotionSlot={activeMotionSlot}
            motionSlotOptions={dynamicMotionSlotOptions}
            onMotionSlotChange={handleMotionSlotChange}
            stageDanceOptions={dynamicStageDanceOptions}
            activeStageDance={activeStageDance}
            onStageDanceChange={handleStageDanceChange}
            onPickVrmaFile={handlePickVrmaFile}
            activeChoreography={activeChoreography}
            onTriggerChoreography={handleTriggerChoreography}
            onStopChoreography={handleStopChoreography}
            lookDevQa={lookDevQa}
            onLookDevQaChange={setLookDevQa}
            onResetLookDevQa={() => {
              setLookDevQa({
                ...createDefaultLookDevQaState(),
                toneMapping: NEEKO_G7_ANIME_PROFILE.renderer.toneMapping,
              });
              if (renderingProfileIdRef.current !== 'g7_anime') {
                void handleRenderingProfileChange('g7_anime');
              }
            }}
            renderingProfileId={renderingProfileId}
            onRenderingProfileChange={(nextId) => void handleRenderingProfileChange(nextId)}
            autonomousRoam={autonomousRoam}
            onAutonomousRoamChange={handleAutonomousRoamChange}
            activeRoomZone={activeRoomZone}
            onGuideToZone={handleGuideToZone}
            onTriggerRoomProp={handleTriggerRoomProp}
            audioMuted={audioMuted}
            onAudioMutedChange={setAudioMuted}
            audioVolume={audioVolume}
            onAudioVolumeChange={handleAudioVolumeChange}
          />
        </Suspense>
      )}

      {/* Read-only Retro Monitor Desk Brief Sheet / Right Rail */}
      {deskBriefMounted && (
        <Suspense
          fallback={<SheetFallback className="z-40 h-[52dvh] max-h-[500px] min-h-[300px]" />}
        >
          <DeskBriefDrawer
            open={deskBriefOpen}
            exiting={!deskBriefOpen}
            isOnline={isOnline}
            loading={deskBriefLoading}
            brief={deskBrief}
            onRefresh={() => void refreshDeskBrief()}
            onClose={() => setDeskBriefOpen(false)}
          />
        </Suspense>
      )}

      {/* Read-only MindMem+ Self-Awareness Sheet / Right Rail */}
      {selfAwarenessMounted && (
        <Suspense
          fallback={<SheetFallback className="z-40 h-[58dvh] max-h-[560px] min-h-[340px]" />}
        >
          <SelfAwarenessDrawer
            open={selfAwarenessOpen}
            exiting={!selfAwarenessOpen}
            isOnline={isOnline}
            loading={selfAwarenessLoading}
            view={selfAwarenessView}
            onRefresh={() => void refreshSelfAwareness()}
            onClose={() => setSelfAwarenessOpen(false)}
          />
        </Suspense>
      )}

      {/* Desktop Keyboard Shortcuts Cheatsheet Overlay (`?` / top-bar keyboard icon) */}
      <ShortcutGuideOverlay
        open={shortcutsOpen && !zenMode}
        onClose={() => setShortcutsOpen(false)}
      />
    </main>
  );
}
