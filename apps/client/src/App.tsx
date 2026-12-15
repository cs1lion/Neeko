import {
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  NEEKO_G4_ANIME_PROFILE,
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
  type RoomNeonTheme,
  type RoomQualityTier,
  type RoomWeatherCondition,
  type SimulationScenario,
  type VoiceBodyOutfit,
} from '@neeko/protocol';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApprovalCardOverlay } from './components/ApprovalCardOverlay.js';
import { CallInviteOverlay } from './components/CallInviteOverlay.js';
import { ConnectionBadge } from './components/ConnectionBadge.js';
import { MomentCaptionPill, type LiveCaptionMeta } from './components/MomentCaptionPill.js';

const CreatorDrawer = lazy(() =>
  import('./components/CreatorDrawer.js').then((m) => ({ default: m.CreatorDrawer })),
);
const DeskBriefDrawer = lazy(() =>
  import('./components/DeskBriefDrawer.js').then((m) => ({ default: m.DeskBriefDrawer })),
);
import { OrbitControlsBar } from './components/OrbitControlsBar.js';
import { OwnerAuthOverlay } from './components/OwnerAuthOverlay.js';
import { StatusToast, type ToastMessage } from './components/StatusToast.js';
import { TelemetryPill } from './components/TelemetryPill.js';
import { VoiceCallCapsule } from './components/VoiceCallCapsule.js';
import {
  INITIAL_VOICE_TELEMETRY,
  VoiceSessionController,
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
  type ChoreographyPresetId,
  type CreatorTab,
  type LookTuning,
  type OutfitVisibilityMap,
  type VfxOverrideState,
  type VowelViseme,
} from './engine/types.js';
import { CHOREOGRAPHY_PRESETS } from './engine/choreography-engine.js';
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
import { extractCallIdFromSearch, resolveInitialAuthGate } from './live/auth-state.js';
import { LiveConnectionMachine, type LiveConnectionState } from './live/connection-machine.js';
import {
  buildRelativeWsUrl,
  createBrowserSocket,
  fetchAuthStatus,
  fetchDeskBrief,
  postDebugEmotion,
  postSimulateEvent,
} from './live/gateway-client.js';
import { RoomInteractionAggregator } from './live/room-interaction-aggregator.js';
import { NeekoCanvas } from './scene/NeekoCanvas.js';
import {
  createSceneBridge,
  type ClientRenderingProfileId,
  type TelemetrySnapshot,
} from './scene/scene-bridge.js';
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
import { loadClientPreferences, saveClientPreferences } from './storage/preferences.js';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  fps: 60,
  targetFps: 60,
  mode: 'active_60',
  drawCalls: 0,
  triangles: 0,
};

function parseInitialRenderingProfileId(): ClientRenderingProfileId {
  if (typeof window === 'undefined') return 'g4_anime';
  const raw = new URLSearchParams(window.location.search).get('profile');
  if (raw === 'baseline' || raw === 'anime_v1_aces' || raw === 'anime_v1_agx' || raw === 'g4_anime') {
    return raw;
  }
  return 'g4_anime';
}

function resolveClientRenderingProfile(id: ClientRenderingProfileId): RenderingProfile {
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
  const machineRef = useRef<LiveConnectionMachine | null>(null);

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
    return { ...base, toneMapping: initialProfile.renderer.toneMapping };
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
  const [activeTab, setActiveTab] = useState<CreatorTab>('emotion');
  const [force30fps, setForce30fps] = useState(false);

  const [simulatedSpeech, setSimulatedSpeech] = useState(false);
  const [micActive, setMicActive] = useState(false);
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
  const toastIdRef = useRef(0);
  const [activeModelPreset, setActiveModelPreset] = useState<'sample' | 'neeko'>(() => {
    if (typeof window === 'undefined') return 'neeko';
    return new URLSearchParams(window.location.search).get('model') === 'sample'
      ? 'sample'
      : 'neeko';
  });
  const [modelSwitching, setModelSwitching] = useState(false);
  const vrmAssetRef = useRef<LoadedVrmAsset | null>(null);
  const aggregatorRef = useRef(new RoomInteractionAggregator());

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

  const flushReadyRoomInteractions = useCallback(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const machine = machineRef.current;
    if (!machine || machine.getState().mode !== 'online') return;
    const ready = aggregatorRef.current.drainReady();
    for (const payload of ready) {
      machine.sendRoomInteraction(payload);
    }
  }, []);

  const refreshDeskBrief = useCallback(async () => {
    const machine = machineRef.current;
    if (!machine || machine.getState().mode !== 'online') {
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
    setDrawerOpen(false);
    setDeskBriefOpen(true);
    void refreshDeskBrief();
  }, [refreshDeskBrief]);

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
      aggregatorRef.current.recordActivity();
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
    aggregatorRef.current.recordActivity();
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
      aggregatorRef.current.recordActivity();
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

  useEffect(() => {
    const controller = new VoiceSessionController({
      getBodyState: () => ({
        posture: bridgeRef.current.runtime.frame.locomotion.posture,
        outfit: outfitRef.current,
        lastInteractionSec: Math.max(
          0,
          Math.round((Date.now() - lastInteractionAtMsRef.current) / 1000),
        ),
      }),
      onDirective: (ev) => {
        // Timeline-aligned cues (segmentId present) queue until their sentence audio
        // starts playing; legacy immediate directives keep the old path.
        const res =
          ev.segmentId !== undefined
            ? bridgeRef.current.runtime.choreography.queueDirectiveForSegment(ev, ev.segmentId)
            : bridgeRef.current.runtime.choreography.applyDirective(ev);
        if (res.clientGuardFlags.length > 0 || !res.accepted) {
          const arbiterFlags = res.clientGuardFlags.filter(
            (f) => f.includes('arbiter_') || f.includes('mutex') || f.includes('dropped'),
          );
          controller.reportClientTelemetry({
            turnId: ev.turnId,
            eventKind: arbiterFlags.length > 0 ? 'arbiter_downgrade' : 'directive_applied',
            ...(ev.segmentId !== undefined ? { segmentId: ev.segmentId } : {}),
            guardFlags: [...res.clientGuardFlags],
            ...(arbiterFlags.length > 0 ? { arbiterFlags } : {}),
            ...(ev.directive.motion ? { motionSlot: ev.directive.motion } : {}),
          });
        }
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onSegmentAnticipation: () => {
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onSegmentStart: (turnId, segmentId) => {
        const res = bridgeRef.current.runtime.choreography.onSegmentStart(turnId, segmentId);
        if (res && (res.clientGuardFlags.length > 0 || !res.accepted)) {
          const arbiterFlags = res.clientGuardFlags.filter(
            (f) => f.includes('arbiter_') || f.includes('mutex') || f.includes('dropped'),
          );
          controller.reportClientTelemetry({
            turnId,
            eventKind: arbiterFlags.length > 0 ? 'arbiter_downgrade' : 'directive_applied',
            segmentId,
            guardFlags: [...res.clientGuardFlags],
            ...(arbiterFlags.length > 0 ? { arbiterFlags } : {}),
          });
        }
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onSegmentTimingUpdate: (turnId, segmentId, actualDurationMs) => {
        bridgeRef.current.runtime.choreography.onSegmentTimingUpdate(
          turnId,
          segmentId,
          actualDurationMs,
        );
      },
      onSegmentEnd: (turnId, segmentId) => {
        const snap = bridgeRef.current.runtime.choreography.onSegmentEnd(turnId, segmentId);
        if (snap) {
          controller.reportClientTelemetry({
            turnId,
            eventKind: 'segment_aligned',
            segmentId,
            appliedTimeScale: snap.appliedTimeScale,
            endOverflowMs: snap.endOverflowMs,
          });
        }
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onWaitingTtsChange: (waiting) => {
        bridgeRef.current.runtime.choreography.setWaitingForTts(waiting);
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onSomaticPriming: (priming) => {
        const runtime = bridgeRef.current.runtime;
        runtime.choreography.applySomaticPriming(priming, {
          posture: runtime.frame.locomotion.posture,
          outfit: outfitRef.current,
          lastInteractionSec: 0,
        });
        bridgeRef.current.scheduler.markActivity(performance.now());
      },
      onStateChange: (next) => {
        setVoiceState(next);
        if (next.lastCaption) {
          prevVoiceCaptionRef.current = next.lastCaption;
          setActiveCaption(null);
          setLiveCaption({
            label: next.activeToolLabel
              ? `Neeko · ${next.activeToolLabel}`
              : next.waitingForTts
                ? 'Neeko · 思考续接中…'
                : 'Neeko · 语音连麦',
            text: next.lastCaption,
            accentHex: next.waitingForTts ? '#fbbf24' : '#34d399',
          });
        } else if (prevVoiceCaptionRef.current !== null) {
          prevVoiceCaptionRef.current = null;
          setLiveCaption(null);
        }
      },
      onErrorToast: (message) => showToast(message, 'error', 4200),
      onNotice: (message, kind = 'info') => showToast(message, kind, 3200),
      onReplaced: () => showToast('语音通话已在其他窗口或设备接管', 'info', 3200),
    });
    voiceControllerRef.current = controller;
    bridgeRef.current.voiceController = controller;
    // Turn fencing now flows through the shared bus: choreography cleans itself up on
    // interrupt/reset, and any turn change wakes the scheduler. No per-subsystem glue.
    const detachChoreoBus = bridgeRef.current.runtime.choreography.attachTurnBus(
      controller.turnBus,
    );
    const unsubSchedulerWake = controller.turnBus.subscribe(() => {
      bridgeRef.current.scheduler.markActivity(performance.now());
    });
    return () => {
      unsubSchedulerWake();
      detachChoreoBus();
      controller.dispose();
      voiceControllerRef.current = null;
      bridgeRef.current.voiceController = undefined;
    };
  }, [showToast]);

  // Start headless dual-mode Gateway connection (silently degrades to Step 2 offline if unreachable)
  useEffect(() => {
    const machine = new LiveConnectionMachine({
      wsUrl: buildRelativeWsUrl('/ws'),
      createSocket: createBrowserSocket,
      onBeforeOnlineTakeover: () => {
        if (captionTimerRef.current !== null) {
          window.clearTimeout(captionTimerRef.current);
          captionTimerRef.current = null;
        }
        setActiveCaption(null);
        setLiveCaption(null);
        setSimulatedSpeech(false);
        setManualViseme(null);
        bridgeRef.current.runtime.clearMomentLipSyncBurst();
      },
      onOutboxMessage: (message) => {
        if (message.channel === 'silent_log') return;
        bridgeRef.current.runtime.triggerMomentLipSyncBurst(2.5);
        bridgeRef.current.scheduler.markActivity(performance.now());
        setActiveCaption(null);
        setLiveCaption({
          label:
            message.priority === 'urgent'
              ? 'Neeko · 紧急提示'
              : message.channel === 'call_invite'
                ? 'Neeko · 来电提醒'
                : 'Neeko',
          text: message.content,
          accentHex: message.priority === 'urgent' ? '#f43f5e' : '#818cf8',
        });
        if (captionTimerRef.current !== null) {
          window.clearTimeout(captionTimerRef.current);
        }
        captionTimerRef.current = window.setTimeout(() => {
          setLiveCaption(null);
          captionTimerRef.current = null;
        }, 5200);
      },
    });
    let cancelled = false;
    machineRef.current = machine;
    setLiveState(machine.getState());
    const unsubscribe = machine.subscribe((next) => setLiveState(next));

    void fetchAuthStatus().then((status) => {
      if (cancelled) return;
      if (typeof status?.voiceEnabled === 'boolean') {
        setVoiceEnabled(status.voiceEnabled);
      }
      const gate = resolveInitialAuthGate(status);
      if (gate.gateLocked) {
        setAuthGateLocked(true);
        return;
      }
      setAuthGateLocked(false);
      machine.start();
    });

    const onVisibility = () => {
      machine.setHidden(document.hidden);
      if (document.hidden) {
        voiceControllerRef.current?.releaseHardwareOnBackground();
      }
    };
    const onPageHide = () => {
      voiceControllerRef.current?.releaseHardwareOnBackground();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      unsubscribe();
      machine.stop();
      machineRef.current = null;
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
    machineRef.current?.start();
    void fetchAuthStatus().then((status) => {
      if (typeof status?.voiceEnabled === 'boolean') {
        setVoiceEnabled(status.voiceEnabled);
      }
    });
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
    voiceControllerRef.current?.updateBodyState({ outfit });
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
      setActiveCaption(null);
      setLiveCaption({ label, text, accentHex });
      if (captionTimerRef.current !== null) {
        window.clearTimeout(captionTimerRef.current);
      }
      captionTimerRef.current = window.setTimeout(() => {
        setLiveCaption(null);
        captionTimerRef.current = null;
      }, 4200);
    };

    bridge.onTelemetryPush = (snapshot) => {
      setTelemetry(snapshot);
    };
    bridge.onCameraReaction = (reaction, zone) => {
      if (reaction.downgraded) return;
      showQuickQuip('Neeko · 镜头感知', reaction.quipText, '#f472b6');
      aggregatorRef.current.enqueue({
        interactionKind: 'camera_reflex',
        zone,
        escalationLevel: 0,
        summary: `Neeko 触发镜头感知（${reaction.kind}）：${reaction.quipText}`,
        deliveryMode: 'silent_remember',
      });
    };
    bridge.onRoomNotification = (quipText) => {
      showQuickQuip('Neeko · 桌面台灯', quipText, '#f59e0b');
    };
    bridge.onPropTapCallback = (propId) => {
      voiceControllerRef.current?.unlockAudioContextOnGesture();
      lastInteractionAtMsRef.current = Date.now();
      aggregatorRef.current.recordActivity();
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

      aggregatorRef.current.enqueue({
        interactionKind: propId === 'stage_rug' ? 'stage_easter_egg' : 'prop_toggle',
        zone: outcome.zone,
        ...(propId !== 'stage_rug' ? { propId } : {}),
        escalationLevel: outcome.escalationLevel,
        summary: outcome.summary,
        deliveryMode: outcome.requestCloudReplyInRoom ? 'reply_in_room' : 'silent_remember',
      });
      if (outcome.requestCloudReplyInRoom) {
        flushReadyRoomInteractions();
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
      aggregatorRef.current.enqueue({
        interactionKind: 'poke',
        zone: bridge.runtime.frame.locomotion.zone,
        escalationLevel: 0,
        summary: zone === 'head' ? '主人轻轻摸了摸 Neeko 的头' : '主人轻拍了 Neeko',
        deliveryMode: 'silent_remember',
      });
    };
    bridge.onUserActivityCallback = () => {
      lastInteractionAtMsRef.current = Date.now();
      aggregatorRef.current.recordActivity();
    };
    bridge.onOneShotMotionComplete = () => {
      bridge.runtime.setPreviewMotionPosture('idle');
      setActiveMotionSlot('idle');
    };
    bridge.onChoreographyActiveChange = (activeId) => {
      setActiveChoreography(activeId);
    };
    bridge.onBodyPostureChange = (posture) => {
      voiceControllerRef.current?.updateBodyState({ posture });
    };
    bridge.onChoreographyOutfitChange = (nextOutfit) => {
      bridge.outfitTransitionSeq += 1;
      setOutfit(nextOutfit);
      setOutfitVisibility(
        nextOutfit === 'off_duty' ? { ...DEFAULT_OFF_DUTY_OUTFIT } : { ...DEFAULT_WORK_OUTFIT },
      );
      voiceControllerRef.current?.syncOutfitFromChoreography(nextOutfit);
    };

    const onKeyDown = () => {
      bridge.runtime.recordUserActivity();
      aggregatorRef.current.recordActivity();
    };
    window.addEventListener('keydown', onKeyDown);

    const flushTimer = window.setInterval(() => {
      flushReadyRoomInteractions();
    }, 15_000);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.clearInterval(flushTimer);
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
  }, [flushReadyRoomInteractions, handleOpenDeskBrief]);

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
    });
  }, [lookTuning, initialPrefs.cameraPreset, cameraMode, qualityTier, neonTheme, showTelemetry]);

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
      aggregatorRef.current.enqueue({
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

  // Load default `/models/neeko.vrm` and progressive `/animations/manifest.json` independently
  // so VRM mounts immediately without waiting for ~4.4 MB of optional gesture/dance clips.
  useEffect(() => {
    if (!rendererReady) return;
    const renderer = bridgeRef.current.glRenderer;
    if (!renderer) return;
    let cancelled = false;
    const requestedModel = new URLSearchParams(window.location.search).get('model');
    const defaultVrmUrl =
      requestedModel === 'sample'
        ? '/models/sample_anime.vrm'
        : requestedModel === 'legacy'
          ? '/models/neeko.vrm'
          : '/models/neeko_g4_v1.vrm';

    const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
    void tryLoadDefaultVrm(defaultVrmUrl, renderer, activeProfile)
      .then((asset) =>
        asset ??
        (defaultVrmUrl !== '/models/neeko.vrm'
          ? tryLoadDefaultVrm('/models/neeko.vrm', renderer, activeProfile)
          : null),
      )
      .then((loaded) => {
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

    void loadVrmaLibraryProgressive('/animations/manifest.json', (coreLib) => {
      if (!cancelled) {
        setVrmaLibrary(coreLib);
      }
    }).then((fullLib) => {
      if (!cancelled) {
        setVrmaLibrary(fullLib);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [rendererReady]);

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
        const url = target === 'neeko' ? '/models/neeko_g4_v1.vrm' : '/models/sample_anime.vrm';
        const activeProfile = resolveClientRenderingProfile(renderingProfileIdRef.current);
        const loaded =
          (await tryLoadDefaultVrm(url, renderer, activeProfile)) ??
          (target === 'neeko'
            ? await tryLoadDefaultVrm('/models/neeko.vrm', renderer, activeProfile)
            : null);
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
          target === 'neeko' ? '已切换至 Neeko 模型' : '已切换至标准二次元样模',
          'success',
          2200,
        );
      } finally {
        setModelSwitching(false);
      }
    },
    [modelSwitching, showToast],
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
      }));
      const renderer = bridgeRef.current.glRenderer;
      if (!renderer) return;
      setModelSwitching(true);
      try {
        const requestedModel =
          typeof window !== 'undefined'
            ? new URLSearchParams(window.location.search).get('model')
            : null;
        const neekoDefaultUrl =
          requestedModel === 'legacy' ? '/models/neeko.vrm' : '/models/neeko_g4_v1.vrm';
        const url = activeModelPreset === 'neeko' ? neekoDefaultUrl : '/models/sample_anime.vrm';
        const loaded =
          (await tryLoadDefaultVrm(url, renderer, nextProfile)) ??
          (url === '/models/neeko_g4_v1.vrm'
            ? await tryLoadDefaultVrm('/models/neeko.vrm', renderer, nextProfile)
            : null);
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
          nextId === 'g4_anime'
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
    [activeModelPreset, modelSwitching, showToast],
  );

  const handleRendererReady = useCallback(() => {
    setRendererReady(true);
  }, []);

  const handleTriggerMoment = useCallback(
    (type: EmotionMomentType) => {
      const preset = getMomentPresetMeta(type);
      bridgeRef.current.runtime.triggerMomentLipSyncBurst(preset.lipSyncBurstSec);
      bridgeRef.current.scheduler.markActivity(performance.now());

      setLiveCaption(null);
      setActiveCaption(preset);
      if (captionTimerRef.current !== null) {
        window.clearTimeout(captionTimerRef.current);
      }
      captionTimerRef.current = window.setTimeout(() => {
        setActiveCaption(null);
        captionTimerRef.current = null;
      }, 4800);

      if (isOnline) {
        void postDebugEmotion({ action: 'trigger_moment', momentType: type }).catch(() => {
          showToast('后端情绪同步失败，已本地预览', 'error', 2600);
        });
        return;
      }

      const nowIso = new Date().toISOString();
      setEmotionState((prev) => evaluateEmotionMoment(prev, preset.buildSignal(nowIso)));
    },
    [isOnline, showToast],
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
    bridgeRef.current.scheduler.markActivity(performance.now());
    setActiveCaption(null);
    setLiveCaption(null);

    if (isOnline) {
      void postDebugEmotion({ action: 'reset' }).catch(() => {
        showToast('后端重置请求失败', 'error', 2400);
      });
      return;
    }

    setEmotionState(createInitialEmotionState(new Date().toISOString()));
  }, [isOnline, showToast]);

  const handleApprovalDecision = useCallback(
    (approvalId: string, decision: ApprovalDecision) => {
      const machine = machineRef.current;
      if (!machine) return;
      const clientRequestId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}_${Math.random().toString(16).slice(2)}`;
      const sent = machine.submitApprovalDecision(approvalId, decision, clientRequestId);
      if (!sent) {
        showToast('当前连接未就绪，稍后重连再试', 'error', 2600);
      }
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
      machineRef.current?.sendCallResponse(invite.callId, 'accepted', {
        voiceTakeover: canUseVoice,
      });
      bridgeRef.current.scheduler.markActivity(performance.now());
      onCallAccepted?.(invite);

      if (!canUseVoice || !voiceCtrl) {
        bridgeRef.current.runtime.triggerMomentLipSyncBurst(2.8);
        setActiveCaption(null);
        setLiveCaption({
          label: 'Neeko · 文字频道接通',
          text: invite.content || '喂喂？听得到吗！其实刚才就在等你接电话呢。',
          accentHex: '#34d399',
        });
        return;
      }

      void voiceCtrl
        .startCall({ callId: invite.callId, inviteReason: invite.content })
        .then((res) => {
          if (!res.ok) {
            // Graceful fallback to text channel + caption burst when mic/WS fails
            bridgeRef.current.runtime.triggerMomentLipSyncBurst(2.8);
            setActiveCaption(null);
            setLiveCaption({
              label: 'Neeko · 文字频道接通',
              text: invite.content,
              accentHex: '#34d399',
            });
          }
        });
    },
    [onCallAccepted, voiceEnabled],
  );

  const handleDeclineCall = useCallback((invite: ActiveCallInvite) => {
    machineRef.current?.sendCallResponse(invite.callId, 'declined');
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
    const bridge = bridgeRef.current;
    if (bridge.micAnalyzer.isActive()) {
      bridge.micAnalyzer.stop();
      setMicActive(false);
      showToast('已关闭麦克风实时口型', 'info', 2200);
      return;
    }

    const res = await bridge.micAnalyzer.start();
    if (!res.ok) {
      setMicActive(false);
      showToast(res.message, 'error', 5200);
      return;
    }

    setMicActive(true);
    bridge.scheduler.markActivity(performance.now());
    showToast('麦克风口型已开启，对着手机说话试试吧', 'success', 2800);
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
    bridgeRef.current.scheduler.markActivity(performance.now());
    setVfxOverride(next);
  }, []);

  const handleMotionSlotChange = useCallback((slot: BaseMotionSlot) => {
    if (bridgeRef.current.runtime.frame.choreography.isActive) {
      bridgeRef.current.runtime.choreography.stop();
      setActiveChoreography(null);
    }
    if (bridgeRef.current.roomInteraction.state.stageActive) {
      bridgeRef.current.roomInteraction.stopStagePerformance();
      setActiveStageDance(null);
    }
    bridgeRef.current.runtime.setPreviewMotionPosture(slot);
    bridgeRef.current.scheduler.markActivity(performance.now());
    setActiveMotionSlot(slot);
  }, []);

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
    if (res.accepted) {
      setActiveChoreography(runtime.choreography.getActiveComboId());
    }
    runtime.triggerMomentLipSyncBurst(1.6);
    bridgeRef.current.scheduler.markActivity(performance.now());
    if (meta) {
      setLiveCaption({
        label: `Neeko · ${meta.label}`,
        text: meta.summary,
        accentHex: meta.accentHex,
      });
      if (captionTimerRef.current !== null) {
        window.clearTimeout(captionTimerRef.current);
      }
      captionTimerRef.current = window.setTimeout(() => {
        setLiveCaption(null);
        captionTimerRef.current = null;
      }, 4200);
    }
  }, []);

  const handleStopChoreography = useCallback(() => {
    bridgeRef.current.runtime.choreography.stop();
    setActiveChoreography(null);
    bridgeRef.current.scheduler.markActivity(performance.now());
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!dragHoverVrm) setDragHoverVrm(true);
  }, [dragHoverVrm]);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setDragHoverVrm(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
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
            bridgeRef.current.roomInteraction.startStagePerformance(name, 16);
            setNeonTheme('party_pulse');
            bridgeRef.current.scheduler.markActivity(performance.now());
            showToast(`已载入 .vrma 动作「${name}」`, 'success', 2800);
          })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : '.vrma 动画加载失败', 'error', 4200);
          });
        return;
      }
      void handlePickVrmFile(file);
    },
    [handlePickVrmFile, showToast],
  );

  return (
    <main
      className="relative h-[100dvh] w-full overflow-hidden bg-[#111524]"
      onPointerDownCapture={() => {
        voiceControllerRef.current?.unlockAudioContextOnGesture();
      }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Fullscreen 3D Canvas */}
      <NeekoCanvas
        bridge={bridgeRef.current}
        vrmAsset={vrmAsset}
        vrmaLibrary={vrmaLibrary}
        qualityTier={qualityTier}
        weatherCondition={effectiveWeatherCondition}
        moodLabel={moodLabel}
        pendingApprovalCount={isOnline ? (liveState?.pendingApprovals.length ?? 0) : 0}
        freeOrbit={cameraMode === 'free_orbit'}
        grayscale={lookDevQa.grayscale}
        onContextLost={handleContextLost}
        onContextRestored={handleContextRestored}
        onRendererReady={handleRendererReady}
      />

      {/* Top-left throttled Telemetry Pill (mounted only when toggled on) */}
      <TelemetryPill visible={showTelemetry} snapshot={telemetry} />

      {/* Top-right compact Connection & Ambient Pill */}
      <ConnectionBadge
        mode={liveState?.mode ?? 'offline'}
        ambientState={effectiveAmbientState}
      />

      {/* Upper-mid Proactive Call Invite Overlay */}
      <CallInviteOverlay
        invite={isOnline ? (liveState?.activeCallInvite ?? null) : null}
        isOnline={isOnline}
        onAccept={handleAcceptCall}
        onDecline={handleDeclineCall}
      />

      {/* Top safe-area Moment / Live Caption Pill */}
      <MomentCaptionPill preset={activeCaption} liveCaption={liveCaption} />

      {/* Bottom non-intrusive DeferredApproval Card (collapses to pill when drawer opens) */}
      <ApprovalCardOverlay
        pendingApprovals={liveState?.pendingApprovals ?? []}
        submittingIds={liveState?.submittingApprovalIds ?? new Set<string>()}
        isOnline={isOnline}
        drawerOpen={drawerOpen}
        onDecide={handleApprovalDecision}
        onExpandFromDrawer={() => setDrawerOpen(false)}
      />

      {/* Transient status/error Toast */}
      <StatusToast toast={toast} drawerOpen={drawerOpen} />

      {/* Owner Access Token unlock gate when Gateway auth is required */}
      <OwnerAuthOverlay
        open={authGateLocked}
        onAuthenticated={handleOwnerAuthenticated}
      />

      {/* WebGL Context Lost recovery banner */}
      {contextLost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 px-6 text-center">
          <div className="max-w-xs space-y-2 rounded-3xl border border-white/15 bg-slate-900/90 p-5">
            <div className="text-sm font-semibold text-white">3D 画面暂停恢复中</div>
            <p className="text-xs leading-relaxed text-slate-300">
              系统临时回收了 WebGL 渲染上下文，稍等片刻即可自动恢复，或轻点下方刷新页面。
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 rounded-xl bg-indigo-500 px-4 py-1.5 text-xs font-medium text-white"
            >
              重新加载房间
            </button>
          </div>
        </div>
      )}

      {/* Desktop drag-and-drop overlay */}
      {dragHoverVrm && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-indigo-950/60">
          <div className="rounded-3xl border-2 border-dashed border-indigo-300/70 bg-slate-950/75 px-6 py-4 text-sm font-medium text-indigo-100">
            松开手即可为 Neeko 热替换试穿本地 `.vrm` 模型
          </div>
        </div>
      )}

      {/* Bottom floating Orbit quick-focus bar + Voice, Camera & Creator Drawer triggers */}
      {!drawerOpen && (
        <div className="pointer-events-none fixed inset-x-3 bottom-0 z-20 flex flex-col items-end gap-2 neeko-safe-bottom sm:inset-x-4">
          <OrbitControlsBar
            visible={cameraMode === 'free_orbit'}
            activePreset={activeOrbitPreset}
            onSelectPreset={handleSelectOrbitPreset}
            onExit={toggleFreeOrbit}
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
            <button
              type="button"
              disabled={modelSwitching}
              onClick={() =>
                void handleSwitchBuiltInModel(activeModelPreset === 'sample' ? 'neeko' : 'sample')
              }
              aria-label="切换3D角色模型"
              className="neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/55 px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg transition-transform active:scale-95 disabled:opacity-50 sm:px-3"
            >
              <span className="text-[11px] text-fuchsia-200">模型</span>
              <span>
                {modelSwitching
                  ? '切换中…'
                  : activeModelPreset === 'neeko'
                    ? 'Neeko'
                    : '标准样模'}
              </span>
            </button>
            <button
              type="button"
              onClick={cycleCameraMode}
              aria-label="切换机位"
              className="neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/55 px-2.5 py-2 text-xs font-medium text-slate-100 shadow-lg transition-transform active:scale-95 sm:px-3"
            >
              <span className="text-[11px] text-indigo-200">机位</span>
              <span>
                {CAMERA_MODE_CYCLE.find((m) => m.id === cameraMode)?.label ??
                  (cameraMode === 'free_orbit' ? '自由' : '自动')}
              </span>
            </button>
            <button
              type="button"
              onClick={toggleFreeOrbit}
              aria-pressed={cameraMode === 'free_orbit'}
              aria-label={cameraMode === 'free_orbit' ? '退出自由视角' : '进入自由视角'}
              className={`neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs font-medium transition-all active:scale-95 sm:px-3 ${
                cameraMode === 'free_orbit'
                  ? 'border-cyan-300/65 bg-cyan-500/25 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.45)]'
                  : 'border-white/15 bg-slate-950/55 text-slate-100 shadow-lg hover:border-cyan-300/35'
              }`}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  cameraMode === 'free_orbit' ? 'bg-cyan-300 shadow-[0_0_8px_#67e8f9]' : 'bg-cyan-400/75'
                }`}
              />
              <span>自由视角</span>
            </button>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/60 px-3 py-2 text-xs font-medium text-slate-100 shadow-lg transition-transform active:scale-95 sm:gap-2 sm:px-3.5"
            >
              <span className="inline-block h-2 w-2 rounded-full bg-indigo-400" />
              <span>造物主调试</span>
            </button>
          </div>
        </div>
      )}

      {/* Half-height Bottom Sheet Creator Drawer (lazy-loaded & unmounted when closed) */}
      {drawerOpen && (
        <Suspense fallback={null}>
          <CreatorDrawer
        open={drawerOpen}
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
            toneMapping: NEEKO_G4_ANIME_PROFILE.renderer.toneMapping,
          });
          if (renderingProfileIdRef.current !== 'g4_anime') {
            void handleRenderingProfileChange('g4_anime');
          }
        }}
        renderingProfileId={renderingProfileId}
        onRenderingProfileChange={(nextId) => void handleRenderingProfileChange(nextId)}
          />
        </Suspense>
      )}

      {/* Read-only Retro Monitor Desk Brief Sheet (lazy-loaded when opened) */}
      {deskBriefOpen && (
        <Suspense fallback={null}>
          <DeskBriefDrawer
            open={deskBriefOpen}
            isOnline={isOnline}
            loading={deskBriefLoading}
            brief={deskBrief}
            onRefresh={() => void refreshDeskBrief()}
            onClose={() => setDeskBriefOpen(false)}
          />
        </Suspense>
      )}
    </main>
  );
}
