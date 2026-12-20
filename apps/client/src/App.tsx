import {
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  NEEKO_G4_ANIME_PROFILE,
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
  type IntrospectionReply,
  type RoomNeonTheme,
  type RoomQualityTier,
  type RoomWeatherCondition,
  type SelfAwarenessView,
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
  import('./components/SelfAwarenessDrawer.js').then((m) => ({ default: m.SelfAwarenessDrawer })),
);
const Live2DCanvas = lazy(() =>
  import('./scene/Live2DCanvas.js').then((m) => ({ default: m.Live2DCanvas })),
);
import { OrbitControlsBar } from './components/OrbitControlsBar.js';
import { OwnerAuthOverlay } from './components/OwnerAuthOverlay.js';
import {
  RoomChatPanel,
  RoomChatTrigger,
  buildRoomChatEntries,
  type RoomUserMessage,
} from './components/RoomChatCapsule.js';
import { StatusToast, type ToastMessage } from './components/StatusToast.js';
import { TelemetryPill } from './components/TelemetryPill.js';
import { VoiceCallCapsule } from './components/VoiceCallCapsule.js';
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
  fetchSelfAwareness,
  postDebugEmotion,
  postSelfAwarenessReply,
  postSimulateEvent,
} from './live/gateway-client.js';
import { NeekoCanvas } from './scene/NeekoCanvas.js';
import {
  createSceneBridge,
  type ClientRenderingProfileId,
  type TelemetrySnapshot,
} from './scene/scene-bridge.js';
import { ClientSessionOrchestrator } from './session/client-session-orchestrator.js';
import {
  normalizeLive2DSetId,
  resolveLive2DSet,
  type Live2DAssetSetId,
  type NeekoLive2DPlayer,
} from '@neeko/live2d';
import type { FoleyCategory } from './audio/foley-bank.js';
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
  type LoadedVrmaLibrary,
} from './scene/vrma-loader.js';
import {
  loadClientPreferences,
  saveClientPreferences,
  type ClientBodyMode,
} from './storage/preferences.js';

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

function resolveInitialLive2DSetId(prefSetId: Live2DAssetSetId): Live2DAssetSetId {
  if (typeof window === 'undefined') return prefSetId;
  try {
    const raw = new URLSearchParams(window.location.search).get('live2d');
    const explicit = normalizeLive2DSetId(raw);
    if (explicit) return explicit;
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

/** Lightweight glass sheet silhouette shown while a lazy drawer chunk loads. */
function SheetFallback({ className }: { readonly className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`neeko-drawer-sheet neeko-enter-sheet pointer-events-none fixed inset-x-0 bottom-0 mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl border-t border-white/15 bg-slate-950/76 shadow-2xl neeko-safe-bottom ${className}`}
    >
      <div className="shrink-0 px-4 pt-2.5 pb-3">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/25" />
        <div className="flex items-center gap-2">
          <div className="neeko-skeleton h-8 w-28" />
          <div className="neeko-skeleton ml-auto h-6 w-12" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2.5 px-4 pb-5">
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

function parseInitialRenderingProfileId(): ClientRenderingProfileId {
  if (typeof window === 'undefined') return 'g7_anime';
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
  return 'g7_anime';
}

function resolveClientRenderingProfile(id: ClientRenderingProfileId): RenderingProfile {
  if (id === 'g7_anime') return NEEKO_G7_ANIME_PROFILE;
  if (id === 'g4_anime') return NEEKO_G4_ANIME_PROFILE;
  if (id === 'anime_v1_aces') return NEEKO_ANIME_V1_CAL_ACES_PROFILE;
  if (id === 'anime_v1_agx') return NEEKO_ANIME_V1_CAL_AGX_PROFILE;
  return NEEKO_BASELINE_PROFILE;
}

export interface AppProps {
  onCallAccepted?: (invite: ActiveCallInvite) => void;
}

export function App({ onCallAccepted }: AppProps = {}) {
  const initialPrefs = useMemo(() => loadClientPreferences(), []);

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
  const [live2dSetId, setLive2dSetId] = useState<Live2DAssetSetId>(() =>
    resolveInitialLive2DSetId(initialPrefs.live2dSetId),
  );
  const selectedLive2DSet = resolveLive2DSet(live2dSetId);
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
  const [renderingProfileId, setRenderingProfileId] = useState<ClientRenderingProfileId>(
    parseInitialRenderingProfileId,
  );
  const renderingProfileIdRef = useRef<ClientRenderingProfileId>(renderingProfileId);
  renderingProfileIdRef.current = renderingProfileId;
  const [lookDevQa, setLookDevQa] = useState<LookDevQaState>(() => {
    const base = createDefaultLookDevQaState();
    const initialProfile = resolveClientRenderingProfile(parseInitialRenderingProfileId());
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
  const [selfAwarenessReply, setSelfAwarenessReply] = useState<IntrospectionReply | null>(null);
  const [selfAwarenessReplyLoading, setSelfAwarenessReplyLoading] = useState(false);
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
    return initialPrefs.neekoModelId;
  });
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
  const contextLostDialogRef = useRef<HTMLDivElement | null>(null);
  // Blocking recovery dialog: keep Tab inside it while the context is lost.
  useFocusTrap(contextLost, contextLostDialogRef);
  const drawerWasOpenRef = useRef(false);
  const deskBriefWasOpenRef = useRef(false);
  const drawerPresence = usePresence(drawerOpen, MOTION_DURATION.exit);
  const deskBriefPresence = usePresence(deskBriefOpen, MOTION_DURATION.exit);
  const selfAwarenessPresence = usePresence(selfAwarenessOpen, MOTION_DURATION.exit);
  const drawerMounted = drawerOpen || drawerPresence.mounted;
  const deskBriefMounted = deskBriefOpen || deskBriefPresence.mounted;
  const selfAwarenessMounted = selfAwarenessOpen || selfAwarenessPresence.mounted;
  const hudHidden = drawerOpen || deskBriefOpen || selfAwarenessOpen;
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
    setDeskBriefOpen(true);
    void refreshDeskBrief();
  }, [refreshDeskBrief]);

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

  const handleOpenSelfAwareness = useCallback(() => {
    void import('./components/SelfAwarenessDrawer.js');
    setDrawerOpen(false);
    setDeskBriefOpen(false);
    setSelfAwarenessOpen(true);
    void refreshSelfAwareness();
  }, [refreshSelfAwareness]);

  const handleAskSelf = useCallback(async (question: string) => {
    setSelfAwarenessReplyLoading(true);
    try {
      const reply = await postSelfAwarenessReply(question);
      if (reply) setSelfAwarenessReply(reply);
    } finally {
      setSelfAwarenessReplyLoading(false);
    }
  }, []);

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
      player.setExpressionWeights(weights, { eyeVfx });
    },
    [avatarCommand, vfxOverride],
  );

  useEffect(() => {
    if (bodyMode !== 'live2d') return;
    syncLive2DAmbientExpression(live2dPlayerRef.current);
  }, [bodyMode, syncLive2DAmbientExpression]);

  // Never keep a sheet stacked with the owner auth gate modal or the blocking
  // context-lost dialog (their Escape / focus handlers would stay live behind it).
  useEffect(() => {
    if (!authGateLocked && !contextLost) return;
    setDrawerOpen(false);
    setDeskBriefOpen(false);
    setSelfAwarenessOpen(false);
    setChatOpen(false);
  }, [authGateLocked, contextLost]);

  useEffect(() => {
    if (chatOpen) {
      setChatUnreadCount(0);
    }
  }, [chatOpen]);

  useEffect(() => {
    if (drawerOpen || deskBriefOpen || selfAwarenessOpen) {
      setChatOpen(false);
    }
  }, [drawerOpen, deskBriefOpen, selfAwarenessOpen]);

  // M3: refresh an open self-awareness drawer when a Dreaming/memory
  // consolidation pushes a fresh memory.updated snapshot over the existing WS channel.
  const memorySummaryKey = liveState?.memorySummary
    ? `${liveState.memorySummary.lastDreamingDate ?? ''}|${liveState.memorySummary.lastDigestedAt ?? ''}|${liveState.memorySummary.diaryCount}|${liveState.memorySummary.noteCount}`
    : '';
  useEffect(() => {
    if (selfAwarenessOpen && memorySummaryKey) {
      void refreshSelfAwareness();
    }
  }, [memorySummaryKey, selfAwarenessOpen, refreshSelfAwareness]);

  // M3 R4: refresh an open drawer when the dedicated self_awareness.updated
  // WS signal arrives (profile / idea book / gate changed server-side).
  const selfAwarenessSignalKey = liveState?.selfAwarenessSignal
    ? JSON.stringify(liveState.selfAwarenessSignal)
    : '';
  useEffect(() => {
    if (selfAwarenessOpen && selfAwarenessSignalKey) {
      void refreshSelfAwareness();
    }
  }, [selfAwarenessSignalKey, selfAwarenessOpen, refreshSelfAwareness]);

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
    if (deskBriefOpen || authGateLocked || contextLost) return;
    // The dock is already non-inert in this commit: focus the trigger now, then
    // re-assert next frame in case a late sheet cleanup moved focus elsewhere.
    creatorTriggerRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      creatorTriggerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen, deskBriefOpen, authGateLocked, contextLost]);

  useEffect(() => {
    if (deskBriefOpen) {
      deskBriefWasOpenRef.current = true;
      return;
    }
    if (!deskBriefWasOpenRef.current) return;
    deskBriefWasOpenRef.current = false;
    if (drawerOpen || authGateLocked || contextLost) return;
    // The dock is already non-inert in this commit: focus the trigger now, then
    // re-assert next frame in case a late sheet cleanup moved focus elsewhere.
    creatorTriggerRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      creatorTriggerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [deskBriefOpen, drawerOpen, authGateLocked, contextLost]);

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
      lastInteractionAtMsRef.current = Date.now();
      orchestratorRef.current?.recordActivity();
      const outcome = bridge.roomInteraction.handlePropTap(propId, {
        lifeMode: bridge.runtime.frame.activity.lifeMode,
        currentNeonTheme: neonThemeRef.current,
        currentWeatherOverride: weatherOverrideRef.current,
      });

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
          const danceKeys = [...(vrmaLibraryRef.current?.animations.keys() ?? [])].filter((k) =>
            k.startsWith('dance_'),
          );
          if (danceKeys.length > 0) {
            const picked = danceKeys[stageDanceIndexRef.current % danceKeys.length]!;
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
  }, [handleOpenDeskBrief, showLiveCaption]);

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
      live2dSetId,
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

  // Probe local VRM file availability so CreatorDrawer can show a clear "未下载" badge
  useEffect(() => {
    if (!drawerOpen) return;
    let cancelled = false;
    const probe = async (url: string): Promise<NeekoModelAvailability> => {
      try {
        const res = await fetch(url, { method: 'HEAD', cache: 'no-cache' });
        if (!res.ok) return 'missing';
        const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
        return contentType.includes('text/html') ? 'missing' : 'available';
      } catch {
        return 'missing';
      }
    };
    void Promise.all([probe(NEEKO_VRM_URLS.v3), probe(NEEKO_VRM_URLS.g7)]).then(([v3, g7]) => {
      if (!cancelled) {
        setNeekoModelAvailability({ v3, g7 });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [drawerOpen]);

  const handleSwitchCharacterSet = useCallback(
    async (preset: CharacterPresetId) => {
      const target2d: Live2DAssetSetId = preset === 'classic' ? 'classic-v2' : 'v3';
      const target3d: 'v3' | 'g7' = preset === 'classic' ? 'g7' : 'v3';
      setLive2dSetId(target2d);
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer || modelSwitching) {
        setNeekoVrmModelId(target3d);
        showToast(
          preset === 'classic' ? '已切换至经典套装' : '已切换至 Neeko v3 套装',
          'success',
          2200,
        );
        return;
      }
      if (target3d === neekoVrmModelId && activeModelPreset === 'neeko') {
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
        const loaded = await tryLoadDefaultVrm(
          NEEKO_VRM_URLS[target3d],
          renderer,
          activeProfile,
        );
        if (!loaded) {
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
        setActiveModelPreset('neeko');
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
    [activeModelPreset, modelSwitching, neekoVrmModelId, showToast],
  );

  const handleRenderingProfileChange = useCallback(
    async (nextId: ClientRenderingProfileId) => {
      if (modelSwitching) return;
      setRenderingProfileId(nextId);
      renderingProfileIdRef.current = nextId;
      const nextProfile = resolveClientRenderingProfile(nextId);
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
        const urls =
          activeModelPreset === 'neeko'
            ? NEEKO_VRM_FALLBACK_CHAINS[neekoVrmModelId]
            : ['/models/sample_anime.vrm'];
        const loaded = await tryLoadVrmChain(urls, renderer, nextProfile);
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
        showToast(
          nextId === 'g7_anime'
            ? '已启用 G7 顶配二游材质与眉睫透视 (ACES)'
            : nextId === 'g4_anime'
              ? '已启用 G4 终版材质与眼面着色 (ACES)'
              : nextId === 'baseline'
                ? '已切回基线渲染管线 (AgX)'
                : nextId === 'anime_v1_aces'
                  ? '已启用 Anime v1 冠军材质光照 (ACES)'
                  : '已启用 Anime v1 兼容材质光照 (AgX)',
          'success',
          2400,
        );
      } finally {
        setModelSwitching(false);
      }
    },
    [activeModelPreset, modelSwitching, neekoVrmModelId, showToast],
  );

  const handleRendererReady = useCallback(() => {
    setRendererReady(true);
  }, []);

  const handleTriggerMoment = useCallback(
    (type: EmotionMomentType) => {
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
        syncLive2DAmbientExpression(player);
      }
    },
    [syncLive2DAmbientExpression],
  );

  const handleLive2DSetChange = useCallback(
    (nextId: Live2DAssetSetId) => {
      if (nextId === live2dSetId) return;
      setLive2dSetId(nextId);
      const nextSet = resolveLive2DSet(nextId);
      showToast(`2D 立绘已切换至 ${nextSet.label}`, 'success', 2000);
    },
    [live2dSetId, showToast],
  );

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

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragHoverVrm(false);
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.vrma')) {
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
        return;
      }
      void handlePickVrmFile(file);
    },
    [handlePickVrmFile, handleStageDanceChange, showToast],
  );

  return (
    <main
      className="relative h-[100dvh] w-full overflow-hidden bg-[#111524]"
      onPointerDownCapture={() => {
        voiceControllerRef.current?.unlockAudioContextOnGesture();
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
            <div className="flex h-full w-full items-center justify-center bg-slate-950 text-xs text-slate-300">
              正在准备 2D Live2D 舞台…
            </div>
          }
        >
          <Live2DCanvas
            assetBaseUrl={selectedLive2DSet.assetBaseUrl}
            assetSetId={live2dSetId}
            onAssetSetChange={handleLive2DSetChange}
            showTelemetry={showTelemetry}
            onPlayerReady={handleLive2DPlayerReady}
            onPoke={handleLive2DPoke}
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

      {/* Top-left throttled Telemetry Pill (kept mounted so toggling fades continuously) */}
      <TelemetryPill visible={showTelemetry} snapshot={telemetry} />

      {/* Top-right compact Connection & Ambient Pill */}
      <ConnectionBadge
        mode={liveState?.mode ?? 'offline'}
        ambientState={effectiveAmbientState}
      />

      {/* Upper-mid Proactive Call Invite Overlay */}
      <CallInviteOverlay
        invite={liveState?.activeCallInvite ?? null}
        isOnline={isOnline}
        onAccept={handleAcceptCall}
        onDecline={handleDeclineCall}
      />

      {/* Top safe-area Moment / Live Caption Pill */}
      <MomentCaptionPill
        preset={activeCaption}
        liveCaption={liveCaption}
        suppressed={Boolean(liveState?.activeCallInvite)}
      />

      {/* Bottom non-intrusive DeferredApproval Card (collapses to pill when any sheet is open) */}
      <ApprovalCardOverlay
        pendingApprovals={liveState?.pendingApprovals ?? []}
        submittingIds={liveState?.submittingApprovalIds ?? new Set<string>()}
        isOnline={isOnline}
        drawerOpen={drawerOpen || deskBriefOpen || selfAwarenessOpen}
        onDecide={handleApprovalDecision}
        onExpandFromDrawer={() => {
          setDeskBriefOpen(false);
          setDrawerOpen(false);
          setSelfAwarenessOpen(false);
        }}
      />

      {/* Transient status/error Toast */}
      <StatusToast toast={toast} drawerOpen={drawerMounted || deskBriefMounted || selfAwarenessMounted} />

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
          className="neeko-enter-fade fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/85 px-6 text-center"
        >
          <div className="neeko-enter-pop max-w-xs space-y-2 rounded-3xl border border-white/15 bg-slate-900/90 p-5 shadow-2xl">
            <div id="neeko-context-lost-title" className="text-sm font-semibold text-white">
              3D 画面暂停恢复中
            </div>
            <p id="neeko-context-lost-desc" className="text-xs leading-relaxed text-slate-300">
              系统临时回收了 WebGL 渲染上下文，稍等片刻即可自动恢复，或轻点下方刷新页面。
            </p>
            <button
              type="button"
              autoFocus
              onClick={() => window.location.reload()}
              className="neeko-tap neeko-option mt-2 rounded-xl border border-indigo-300/35 bg-indigo-500 px-4 py-2 text-xs font-medium text-white shadow-lg hover:bg-indigo-400"
            >
              重新加载房间
            </button>
          </div>
        </div>
      )}

      {/* Desktop drag-and-drop overlay */}
      {dragHoverVrm && (
        <div className="neeko-enter-fade pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-indigo-950/60 px-6">
          <div className="neeko-enter-pop rounded-3xl border-2 border-dashed border-indigo-300/70 bg-slate-950/75 px-6 py-4 text-center text-sm font-medium text-indigo-100 shadow-2xl">
            松开手即可为 Neeko 热替换试穿本地 `.vrm` 模型，或载入 `.vrma` 动作片段
          </div>
        </div>
      )}

      {/* Bottom floating Orbit quick-focus bar + Voice, Camera & Creator Drawer triggers */}
      <div
        ref={hudDockRef}
        data-hidden={hudHidden ? 'true' : 'false'}
        aria-hidden={hudHidden || undefined}
        inert={hudHidden ? true : undefined}
        className="neeko-dock pointer-events-none fixed inset-x-3 bottom-0 z-20 flex flex-col items-end gap-2 neeko-safe-bottom sm:inset-x-4"
      >
        <OrbitControlsBar
          visible={bodyMode === 'vrm3d' && cameraMode === 'free_orbit'}
          activePreset={activeOrbitPreset}
          onSelectPreset={handleSelectOrbitPreset}
          onExit={toggleFreeOrbit}
        />
        <RoomChatPanel
          open={chatOpen && !hudHidden}
          isOnline={isOnline}
          awaitingReply={chatAwaitingReply}
          entries={roomChatEntries}
          onSend={handleSendRoomChat}
          onClose={() => setChatOpen(false)}
        />
        <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
          <VoiceCallCapsule
            voiceState={voiceState}
            isOnline={isOnline}
            voiceEnabled={voiceEnabled}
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
          />
          <RoomChatTrigger
            open={chatOpen}
            isOnline={isOnline}
            unreadCount={chatUnreadCount}
            onToggle={() => setChatOpen((prev) => !prev)}
          />
          <button
            type="button"
            onClick={handleOpenSelfAwareness}
            aria-haspopup="dialog"
            aria-expanded={selfAwarenessOpen}
            aria-label="打开自我认知"
            className="neeko-pill-glass neeko-tap pointer-events-auto flex items-center gap-1.5 rounded-full border border-fuchsia-300/45 bg-fuchsia-500/20 px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg enabled:hover:bg-fuchsia-500/30 sm:gap-2 sm:px-3.5"
          >
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full bg-fuchsia-300 shadow-[0_0_8px_rgba(232,121,249,0.9)]"
            />
            <span className="hidden sm:inline">自我认知</span>
            <span className="sm:hidden">自我</span>
          </button>
          <button
            type="button"
            onClick={handleToggleBodyMode}
            onPointerEnter={preloadLive2DCanvas}
            onFocus={preloadLive2DCanvas}
            aria-pressed={bodyMode === 'live2d'}
            aria-label={bodyMode === 'live2d' ? '切回3D房间身体' : '切换为2D Live2D身体'}
            className={`neeko-pill-glass neeko-tap pointer-events-auto flex items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs font-medium shadow-lg sm:px-3 ${
              bodyMode === 'live2d'
                ? 'border-sky-300/65 bg-sky-500/25 text-sky-100 shadow-[0_0_18px_rgba(56,189,248,0.4)] hover:border-sky-200/80 hover:bg-sky-500/30'
                : 'border-white/15 bg-slate-950/55 text-slate-100 hover:border-sky-300/35 hover:bg-slate-900/60'
            }`}
          >
            <span className="hidden text-[11px] text-sky-200 sm:inline">身体</span>
            <span key={`${bodyMode}-sm`} className="neeko-text-enter sm:hidden">
              {bodyMode === 'live2d' ? '2D' : '3D'}
            </span>
            <span key={bodyMode} className="neeko-text-enter hidden min-w-[2.75rem] text-center sm:inline">
              {bodyMode === 'live2d' ? '2D 立绘' : '3D 房间'}
            </span>
          </button>
          {bodyMode === 'vrm3d' && (
            <>
          <button
            type="button"
            disabled={!rendererReady || modelSwitching}
            aria-busy={modelSwitching}
            onClick={() =>
              void handleSwitchBuiltInModel(activeModelPreset === 'sample' ? 'neeko' : 'sample')
            }
            aria-label="切换3D角色模型"
            className="neeko-pill-glass neeko-tap pointer-events-auto hidden items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/55 px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg enabled:hover:border-white/25 enabled:hover:bg-slate-900/60 disabled:opacity-55 sm:flex sm:px-3"
          >
            <span className="text-[11px] text-fuchsia-200">模型</span>
            <span className="inline-flex min-w-[4.5rem] items-center justify-center gap-1">
              {modelSwitching ? (
                <>
                  <span className="neeko-spinner" aria-hidden="true" />
                  <span key="switching" className="neeko-text-enter">
                    切换中…
                  </span>
                </>
              ) : (
                <span key={activeModelPreset} className="neeko-text-enter">
                  {activeModelPreset === 'neeko' ? 'Neeko' : '标准样模'}
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={cycleCameraMode}
            aria-label="切换机位"
            className="neeko-pill-glass neeko-tap pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/55 px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg enabled:hover:border-white/25 enabled:hover:bg-slate-900/60 sm:px-3"
          >
            <span className="hidden text-[11px] text-indigo-200 sm:inline">机位</span>
            <span key={cameraModeLabel} className="neeko-text-enter min-w-[2.25rem] text-center">
              {cameraModeLabel}
            </span>
          </button>
          <button
            type="button"
            onClick={toggleFreeOrbit}
            aria-pressed={cameraMode === 'free_orbit'}
            aria-label={cameraMode === 'free_orbit' ? '退出自由视角' : '进入自由视角'}
            className={`neeko-pill-glass neeko-tap pointer-events-auto items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs font-medium sm:flex sm:px-3 ${
              cameraMode === 'free_orbit'
                ? 'flex border-cyan-300/65 bg-cyan-500/25 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.45)] hover:border-cyan-200/80 hover:bg-cyan-500/30'
                : 'hidden border-white/15 bg-slate-950/55 text-slate-100 shadow-lg hover:border-cyan-300/35 hover:bg-slate-900/60'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-2 w-2 rounded-full transition-colors duration-200 ${
                cameraMode === 'free_orbit'
                  ? 'bg-cyan-300 shadow-[0_0_8px_#67e8f9]'
                  : 'bg-cyan-400/75'
              }`}
            />
            <span>自由视角</span>
          </button>
            </>
          )}
          <button
            ref={creatorTriggerRef}
            type="button"
            onClick={() => {
              preloadCreatorDrawer();
              setDrawerOpen(true);
            }}
            onPointerEnter={preloadCreatorDrawer}
            onFocus={preloadCreatorDrawer}
            onTouchStart={preloadCreatorDrawer}
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            className={`neeko-pill-glass neeko-tap pointer-events-auto flex items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg sm:gap-2 sm:px-3.5 ${
              drawerMounted
                ? 'border-indigo-300/45 bg-indigo-500/20'
                : 'border-white/15 bg-slate-950/60 hover:border-indigo-300/35 hover:bg-slate-900/65'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-2 w-2 rounded-full transition-colors duration-200 ${
                drawerMounted
                  ? 'bg-indigo-300 shadow-[0_0_8px_rgba(129,140,248,0.9)]'
                  : 'bg-indigo-400'
              }`}
            />
            <span className="sm:hidden">调试</span>
            <span className="hidden sm:inline">造物主调试</span>
          </button>
        </div>
      </div>

      {/* Half-height Bottom Sheet Creator Drawer (lazy-loaded; exits smoothly, then unmounts) */}
      {drawerMounted && (
        <Suspense
          fallback={<SheetFallback className="z-30 h-[44dvh] max-h-[430px] min-h-[300px]" />}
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
        live2dSetId={live2dSetId}
        onLive2DSetChange={handleLive2DSetChange}
        onCharacterSetChange={(preset) => void handleSwitchCharacterSet(preset)}
        neekoModelId={neekoVrmModelId === 'g7' ? 'g7' : 'v3'}
        neekoModelAvailability={neekoModelAvailability}
        onNeekoModelChange={(id) => void handleSwitchNeekoModel(id)}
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
        onMotionSlotChange={handleMotionSlotChange}
        stageDanceOptions={[
          ...(vrmaLibrary?.animations.has('dance_gokuraku')
            ? [{ id: 'dance_gokuraku', label: '极乐净土' }]
            : []),
          ...(vrmaLibrary?.animations.has('dance_wavefile')
            ? [{ id: 'dance_wavefile', label: 'WAVEFILE' }]
            : []),
        ]}
        activeStageDance={activeStageDance}
        onStageDanceChange={handleStageDanceChange}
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
          />
        </Suspense>
      )}

      {/* Read-only Retro Monitor Desk Brief Sheet (lazy-loaded; exits smoothly, then unmounts) */}
      {deskBriefMounted && (
        <Suspense
          fallback={<SheetFallback className="z-40 h-[46dvh] max-h-[450px] min-h-[290px]" />}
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

      {/* Read-only Self-awareness Sheet (lazy-loaded; exits smoothly, then unmounts) */}
      {selfAwarenessMounted && (
        <Suspense
          fallback={<SheetFallback className="z-40 h-[52dvh] max-h-[520px] min-h-[320px]" />}
        >
          <SelfAwarenessDrawer
            open={selfAwarenessOpen}
            exiting={!selfAwarenessOpen}
            isOnline={isOnline}
            loading={selfAwarenessLoading}
            view={selfAwarenessView}
            reply={selfAwarenessReply}
            replyLoading={selfAwarenessReplyLoading}
            onAsk={handleAskSelf}
            onRefresh={() => void refreshSelfAwareness()}
            onClose={() => setSelfAwarenessOpen(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
