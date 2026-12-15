import type { VoiceBodyOutfit, VoiceBodyPosture } from '@neeko/protocol';
import { NEEKO_G7_ANIME_PROFILE } from '@neeko/rendering-core';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import {
  TONE_MAPPING_EXPOSURE,
  clampAnimationTimeScale,
  type LookDevToneMappingMode,
} from '../engine/lookdev-qa.js';
import {
  syncVoiceLipSyncInputs,
  type ClientRenderingProfileId,
  type SceneBridge,
} from './scene-bridge.js';

function resolveThreeToneMapping(mode: LookDevToneMappingMode): THREE.ToneMapping {
  switch (mode) {
    case 'ACES':
      return THREE.ACESFilmicToneMapping;
    case 'Neutral':
      return THREE.NeutralToneMapping;
    case 'AgX':
    default:
      return THREE.AgXToneMapping;
  }
}

interface RenderControllerProps {
  bridge: SceneBridge;
  onContextLost: () => void;
  onContextRestored: () => void;
  onRendererReady?: (renderer: THREE.WebGLRenderer) => void;
}

/**
 * Owns the single `requestAnimationFrame` loop driving R3F `frameloop="demand"`:
 * - Active 60fps -> Idle 30fps via accumulator frame skipping (never `setInterval`)
 * - Background 0fps by cancelling rAF on `visibilitychange` / `pagehide`
 * - `webglcontextlost` / `webglcontextrestored` recovery listeners
 * - Headless `AvatarRuntime.step()` invocation at frame priority -1 (zero React setState)
 * - Throttled (~3Hz) telemetry readout only when monitoring pill is enabled
 */
export function RenderController({
  bridge,
  onContextLost,
  onContextRestored,
  onRendererReady,
}: RenderControllerProps) {
  const { gl, invalidate } = useThree();
  const onRendererReadyRef = useRef(onRendererReady);
  onRendererReadyRef.current = onRendererReady;

  const rafIdRef = useRef<number | null>(null);
  const contextLostRef = useRef(false);

  // Rolling FPS measurement state (mutable refs, zero React state)
  const frameCountWindowRef = useRef(0);
  const lastTelemetryPushMsRef = useRef(0);
  const latestModeRef = useRef<'paused' | 'idle_30' | 'active_60'>('active_60');
  const latestTargetFpsRef = useRef(60);
  const lastHandledReactionSeqRef = useRef(0);
  const lastRoomNotifSeqRef = useRef(0);
  const lastChoreoIdRef = useRef(bridge.runtime.frame.choreography.activeComboId);
  const appliedToneMappingRef = useRef<LookDevToneMappingMode | null>(null);
  const appliedProfileIdRef = useRef<ClientRenderingProfileId | null>(null);
  const lastBodyPostureRef = useRef<VoiceBodyPosture>('stand');
  const lastChoreographyOutfitRef = useRef<VoiceBodyOutfit>('work');

  // Run headless runtime step FIRST on every rendered frame (no React setState!)
  useFrame(() => {
    const rawDt = bridge.lastFrameDeltaSec;
    const dt = bridge.scaledFrameDeltaSec;

    // 0. Sync QA Tone Mapping + profile exposure + auto turntable light rotation (zero heap allocation)
    const qa = bridge.lookDevQa;
    if (
      appliedToneMappingRef.current !== qa.toneMapping ||
      appliedProfileIdRef.current !== bridge.renderingProfileId
    ) {
      appliedToneMappingRef.current = qa.toneMapping;
      appliedProfileIdRef.current = bridge.renderingProfileId;
      gl.toneMapping = resolveThreeToneMapping(qa.toneMapping);
      gl.toneMappingExposure =
        bridge.renderingProfileId === 'g7_anime' && qa.toneMapping === 'ACES'
          ? NEEKO_G7_ANIME_PROFILE.renderer.exposure
          : TONE_MAPPING_EXPOSURE[qa.toneMapping];
    }
    bridge.inputs.lookDevPreset = qa.lightingPreset;
    if (qa.turntableAutoSpin && rawDt > 0) {
      qa.turntableAzimuthDeg = (qa.turntableAzimuthDeg + rawDt * 42) % 360;
    }

    if (bridge.inputs.mouseHoverActive) {
      bridge.inputs.mouseIdleSec = Math.min(30, (bridge.inputs.mouseIdleSec ?? 10) + rawDt);
    }

    bridge.roomInteraction.step(dt);
    if (bridge.inputs.environment) {
      bridge.inputs.environment.lampOn = bridge.roomInteraction.state.lampOn;
      bridge.inputs.environment.cinemaPreviewActive =
        bridge.roomInteraction.state.cinemaPreviewActive;
      if (bridge.roomInteraction.state.stageActive) {
        bridge.inputs.environment.beatPulse = bridge.roomInteraction.state.stageBeatPulse;
      }
    }
    if (!bridge.inputs.stageMotion) {
      bridge.inputs.stageMotion = { active: false, beatPulse: 0 };
    }
    if (bridge.roomInteraction.state.stageActive) {
      bridge.inputs.stageMotion.active = true;
      bridge.inputs.stageMotion.clipName = bridge.roomInteraction.state.stageClipName;
      bridge.inputs.stageMotion.beatPulse = bridge.roomInteraction.state.stageBeatPulse;
    } else if (bridge.inputs.stageMotion.active) {
      bridge.inputs.stageMotion.active = false;
      bridge.inputs.stageMotion.clipName = undefined;
      bridge.inputs.stageMotion.beatPulse = 0;
    }

    if (
      bridge.roomInteraction.state.notificationSeq !== lastRoomNotifSeqRef.current &&
      bridge.roomInteraction.state.lastNotificationQuip
    ) {
      lastRoomNotifSeqRef.current = bridge.roomInteraction.state.notificationSeq;
      bridge.onRoomNotification?.(bridge.roomInteraction.state.lastNotificationQuip);
    }

    syncVoiceLipSyncInputs(bridge);

    bridge.runtime.step(dt, bridge.inputs);

    if (bridge.runtime.frame.locomotion.posture !== lastBodyPostureRef.current) {
      lastBodyPostureRef.current = bridge.runtime.frame.locomotion.posture;
      bridge.onBodyPostureChange?.(lastBodyPostureRef.current);
    }
    if (bridge.runtime.frame.choreography.activeComboId !== lastChoreoIdRef.current) {
      lastChoreoIdRef.current = bridge.runtime.frame.choreography.activeComboId;
      bridge.onChoreographyActiveChange?.(lastChoreoIdRef.current);
    }
    if (bridge.runtime.frame.choreography.outfitPreset !== lastChoreographyOutfitRef.current) {
      lastChoreographyOutfitRef.current = bridge.runtime.frame.choreography.outfitPreset;
      bridge.onChoreographyOutfitChange?.(lastChoreographyOutfitRef.current);
    }

    if (
      bridge.runtime.frame.cameraReactionSeq !== lastHandledReactionSeqRef.current &&
      bridge.runtime.frame.latestCameraReaction
    ) {
      lastHandledReactionSeqRef.current = bridge.runtime.frame.cameraReactionSeq;
      bridge.onCameraReaction?.(
        bridge.runtime.frame.latestCameraReaction,
        bridge.runtime.frame.locomotion.zone,
      );
    }

    // Throttled telemetry push (~3Hz max, only when user enabled TelemetryPill)
    if (bridge.showTelemetry && bridge.onTelemetryPush) {
      frameCountWindowRef.current += 1;
      const nowMs = performance.now();
      const elapsedMs = nowMs - lastTelemetryPushMsRef.current;
      if (elapsedMs >= 330) {
        const fps =
          lastTelemetryPushMsRef.current === 0
            ? latestTargetFpsRef.current
            : Math.round((frameCountWindowRef.current * 1000) / elapsedMs);
        frameCountWindowRef.current = 0;
        lastTelemetryPushMsRef.current = nowMs;
        bridge.onTelemetryPush({
          fps: Math.min(120, Math.max(0, fps)),
          targetFps: latestTargetFpsRef.current,
          mode: latestModeRef.current,
          drawCalls: gl.info.render.calls,
          triangles: gl.info.render.triangles,
        });
      }
    }
  }, -1);

  // Publish WebGLRenderer as soon as Canvas mounts (before VrmAvatar loads) so KTX2Loader can detect GPU support
  useEffect(() => {
    bridge.glRenderer = gl;
    onRendererReadyRef.current?.(gl);
    return () => {
      if (bridge.glRenderer === gl) {
        bridge.glRenderer = null;
      }
    };
  }, [bridge, gl]);

  useEffect(() => {
    let disposed = false;

    const stopLoop = () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };

    const tick = (nowMs: number) => {
      if (disposed || contextLostRef.current || document.hidden) {
        rafIdRef.current = null;
        return;
      }

      const continuousActivity =
        bridge.runtime.frame.wantsHighFps ||
        bridge.lookDevQa.turntableAutoSpin;
      const decision = bridge.scheduler.tick(nowMs, continuousActivity);
      latestModeRef.current = decision.mode;
      latestTargetFpsRef.current = decision.targetFps;

      if (decision.shouldRender) {
        bridge.lastFrameDeltaSec = decision.deltaSec;
        bridge.scaledFrameDeltaSec =
          decision.deltaSec * clampAnimationTimeScale(bridge.lookDevQa.timeScale);
        invalidate();
      }

      rafIdRef.current = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (disposed || contextLostRef.current || document.hidden) return;
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    const handleVisibility = () => {
      const nowMs = performance.now();
      if (document.hidden) {
        bridge.scheduler.setHidden(true, nowMs);
        stopLoop();
      } else {
        bridge.scheduler.setHidden(false, nowMs);
        lastTelemetryPushMsRef.current = nowMs;
        frameCountWindowRef.current = 0;
        startLoop();
      }
    };

    const handlePageHide = () => {
      bridge.scheduler.setHidden(true, performance.now());
      stopLoop();
    };

    const handlePageShow = () => {
      if (!document.hidden) {
        bridge.scheduler.setHidden(false, performance.now());
        startLoop();
      }
    };

    const canvas = gl.domElement;
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      contextLostRef.current = true;
      stopLoop();
      onContextLost();
    };

    const handleContextRestored = () => {
      contextLostRef.current = false;
      bridge.scheduler.setHidden(false, performance.now());
      bridge.scheduler.markActivity(performance.now());
      onContextRestored();
      startLoop();
      invalidate();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    // Kick off initial render loop
    bridge.scheduler.setHidden(document.hidden, performance.now());
    startLoop();

    return () => {
      disposed = true;
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
    };
  }, [bridge, gl, invalidate, onContextLost, onContextRestored]);

  return null;
}
