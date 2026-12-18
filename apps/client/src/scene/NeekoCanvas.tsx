import type { RoomQualityTier, RoomWeatherCondition } from '@neeko/protocol';
import { Canvas } from '@react-three/fiber';
import { memo, useCallback, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { TONE_MAPPING_EXPOSURE } from '../engine/lookdev-qa.js';
import { CameraRig } from './CameraRig.js';
import { CyberCreamLoft } from './CyberCreamLoft.js';
import { FallbackNeeko } from './FallbackNeeko.js';
import { RenderController } from './RenderController.js';
import type { ClientRenderingProfileId, SceneBridge } from './scene-bridge.js';
import { SelectiveBloomEffect } from './SelectiveBloomEffect.js';
import { VrmAvatar } from './VrmAvatar.js';
import type { LoadedVrmAsset } from './vrm-loader.js';
import type { LoadedVrmaLibrary } from './vrma-loader.js';

interface NeekoCanvasProps {
  bridge: SceneBridge;
  vrmAsset: LoadedVrmAsset | null;
  vrmaLibrary: LoadedVrmaLibrary | null;
  qualityTier: RoomQualityTier;
  weatherCondition: RoomWeatherCondition;
  moodLabel: string;
  pendingApprovalCount: number;
  freeOrbit: boolean;
  renderingProfileId?: ClientRenderingProfileId;
  grayscale?: boolean;
  onContextLost: () => void;
  onContextRestored: () => void;
  onRendererReady?: (renderer: THREE.WebGLRenderer) => void;
}

/**
 * Fullscreen iOS-safe 3D Canvas container (`touch-action: none`) that handles:
 * - Zero-setState drag-to-look gaze tracking
 * - Crisp tap/drag separation (`<= 8px & <= 260ms`)
 * - Fast proxy-collider-only raycasting for head/body pokes (NEVER raycasts VRM SkinnedMesh)
 */
export const NeekoCanvas = memo(function NeekoCanvas({
  bridge,
  vrmAsset,
  vrmaLibrary,
  qualityTier,
  weatherCondition,
  moodLabel,
  pendingApprovalCount,
  freeOrbit,
  renderingProfileId,
  grayscale = false,
  onContextLost,
  onContextRestored,
  onRendererReady,
}: NeekoCanvasProps) {
  const effectiveProfileId = renderingProfileId ?? bridge.renderingProfileId;
  const maxDpr =
    qualityTier === 'eco'
      ? 1.25
      : qualityTier === 'ultra' || effectiveProfileId === 'g7_anime'
        ? 2
        : 1.75;
  const containerRef = useRef<HTMLDivElement>(null);
  const raycasterRef = useRef(new THREE.Raycaster());
  const ndcScratchRef = useRef(new THREE.Vector2());
  const proxyListScratchRef = useRef<THREE.Object3D[]>([]);
  const lastMouseClientRef = useRef<{ x: number; y: number } | null>(null);
  const orbitTapRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    startMs: number;
    maxDistSq: number;
  }>({
    pointerId: null,
    startX: 0,
    startY: 0,
    startMs: 0,
    maxDistSq: 0,
  });

  useEffect(() => {
    if (freeOrbit) {
      bridge.inputs.mouseHoverActive = false;
      bridge.inputs.touchDragActive = false;
      lastMouseClientRef.current = null;
    }
  }, [bridge, freeOrbit]);

  const performProxyTapRaycast = useCallback(
    (clientX: number, clientY: number) => {
      const container = containerRef.current;
      const camera = bridge.activeCamera;
      if (!container || !camera) return;

      const rect = container.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return;

      const ndc = ndcScratchRef.current;
      ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -(((clientY - rect.top) / rect.height) * 2 - 1),
      );

      const list = proxyListScratchRef.current;
      list.length = 0;
      const { leftEar, rightEar } = bridge.proxyColliders;
      if (leftEar) list.push(leftEar);
      if (rightEar) list.push(rightEar);
      if (bridge.proxyColliders.head) list.push(bridge.proxyColliders.head);
      if (bridge.proxyColliders.chest) list.push(bridge.proxyColliders.chest);
      for (const propObj of Object.values(bridge.propColliders)) {
        if (propObj) list.push(propObj);
      }
      if (list.length === 0) return;

      const raycaster = raycasterRef.current;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(list, false);

      if (hits.length > 0) {
        const hitObj = hits[0]!.object;
        const ear = hitObj === leftEar ? 'left' : hitObj === rightEar ? 'right' : undefined;
        if (ear || hitObj === bridge.proxyColliders.head || hitObj === bridge.proxyColliders.chest) {
          const zone = hitObj === bridge.proxyColliders.chest ? 'body' : 'head';
          const bodyState = bridge.voiceController?.getCurrentBodyState() ?? {
            posture: bridge.runtime.frame.locomotion.posture,
            outfit: bridge.inputs.outfit ?? bridge.runtime.choreography.getOutfitPreset() ?? 'work',
            lastInteractionSec: 0,
          };
          bridge.runtime.triggerPoke(zone, ear);
          if (ear) {
            bridge.roomLight.touchAge = 0;
            bridge.roomLight.touchSide = ear === 'left' ? 1 : -1;
          }
          bridge.runtime.choreography.triggerPokeReaction(zone, bodyState);
          bridge.scheduler.markActivity(performance.now());
          bridge.onPokeVisualCallback?.(zone);
          bridge.voiceController?.unlockAudioContextOnGesture();
          void bridge.voiceController?.playFoley(zone === 'head' ? 'emotion_shy' : 'emotion_giggle');
          return;
        }
        const propId = hitObj.userData?.propId;
        if (typeof propId === 'string') {
          bridge.scheduler.markActivity(performance.now());
          bridge.onPropTapCallback?.(propId as keyof typeof bridge.propColliders);
        }
      }
    },
    [bridge],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      bridge.scheduler.markActivity(performance.now());
      bridge.runtime.recordUserActivity();
      bridge.onUserActivityCallback?.();
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      const isFreeOrbit = freeOrbit || bridge.freeOrbit;
      if (!isFreeOrbit) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }

      const nowMs = performance.now();
      if (orbitTapRef.current.pointerId === null) {
        orbitTapRef.current.pointerId = e.pointerId;
        orbitTapRef.current.startX = e.clientX;
        orbitTapRef.current.startY = e.clientY;
        orbitTapRef.current.startMs = nowMs;
        orbitTapRef.current.maxDistSq = 0;
      } else {
        // Multi-touch detected: invalidate tap candidate
        orbitTapRef.current.maxDistSq = 9999;
      }

      bridge.touchTracker.onPointerDown({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        timeMs: nowMs,
      });
    },
    [bridge, freeOrbit],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const isFreeOrbit = freeOrbit || bridge.freeOrbit;

      if (orbitTapRef.current.pointerId === e.pointerId) {
        const dx = e.clientX - orbitTapRef.current.startX;
        const dy = e.clientY - orbitTapRef.current.startY;
        const distSq = dx * dx + dy * dy;
        if (distSq > orbitTapRef.current.maxDistSq) {
          orbitTapRef.current.maxDistSq = distSq;
        }
      }

      // Passive desktop mouse hover gaze tracking (disabled during free-orbit so OrbitControls owns camera)
      if (e.pointerType === 'mouse' && !isFreeOrbit && rect.width > 1 && rect.height > 1) {
        const last = lastMouseClientRef.current;
        const movedEnough =
          !last || Math.hypot(e.clientX - last.x, e.clientY - last.y) >= 2;
        if (movedEnough) {
          lastMouseClientRef.current = { x: e.clientX, y: e.clientY };
          const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
          const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
          bridge.inputs.mouseHoverActive = true;
          bridge.inputs.mouseX = THREE.MathUtils.clamp(nx, -1, 1);
          bridge.inputs.mouseY = THREE.MathUtils.clamp(ny, -1, 1);
          bridge.inputs.mouseIdleSec = 0;
          bridge.scheduler.markActivity(performance.now());
        }
      }

      if (!bridge.touchTracker.hasActivePointer()) return;

      const isDrag = bridge.touchTracker.onPointerMove(
        {
          pointerId: e.pointerId,
          clientX: e.clientX,
          clientY: e.clientY,
          timeMs: performance.now(),
        },
        rect,
      );

      if (isDrag && !isFreeOrbit) {
        bridge.inputs.touchDragActive = true;
        bridge.inputs.touchX = bridge.touchTracker.gazeX;
        bridge.inputs.touchY = bridge.touchTracker.gazeY;
        bridge.runtime.recordUserActivity();
        bridge.onUserActivityCallback?.();
        bridge.scheduler.markActivity(performance.now());
      }
    },
    [bridge, freeOrbit],
  );

  const handlePointerLeave = useCallback(() => {
    bridge.inputs.mouseHoverActive = false;
    lastMouseClientRef.current = null;
  }, [bridge]);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      const nowMs = performance.now();
      const tapRef = orbitTapRef.current;
      let withinStrictOrbitTap = true;
      if (tapRef.pointerId === e.pointerId) {
        const dx = e.clientX - tapRef.startX;
        const dy = e.clientY - tapRef.startY;
        const finalDistSq = Math.max(tapRef.maxDistSq, dx * dx + dy * dy);
        const elapsedMs = nowMs - tapRef.startMs;
        withinStrictOrbitTap = finalDistSq <= 64 && elapsedMs <= 260;
        tapRef.pointerId = null;
        tapRef.maxDistSq = 0;
      }

      const outcome = bridge.touchTracker.onPointerUp({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        timeMs: nowMs,
      });

      bridge.inputs.touchDragActive = false;

      if (outcome.kind === 'tap' && (!(freeOrbit || bridge.freeOrbit) || withinStrictOrbitTap)) {
        performProxyTapRaycast(outcome.clientX, outcome.clientY);
      }
    },
    [bridge, freeOrbit, performProxyTapRaycast],
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (orbitTapRef.current.pointerId === e.pointerId) {
        orbitTapRef.current.pointerId = null;
        orbitTapRef.current.maxDistSq = 0;
      }
      bridge.touchTracker.onPointerCancel(e.pointerId);
      bridge.inputs.touchDragActive = false;
    },
    [bridge],
  );

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full touch-none select-none overflow-hidden"
      style={{
        touchAction: 'none',
        filter: grayscale ? 'grayscale(1)' : undefined,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
    >
      <Canvas
        shadows
        frameloop="demand"
        dpr={[1, maxDpr]}
        camera={{ fov: 34, near: 0.08, far: 30, position: [0.04, 1.18, 1.85] }}
        gl={{
          antialias: true,
          stencil: true,
          powerPreference: 'high-performance',
          alpha: false,
          toneMapping: THREE.AgXToneMapping,
          toneMappingExposure: TONE_MAPPING_EXPOSURE.AgX,
        }}
        onCreated={({ gl }) => {
          bridge.glRenderer = gl;
          onRendererReady?.(gl);
        }}
      >
        <RenderController
          bridge={bridge}
          onContextLost={onContextLost}
          onContextRestored={onContextRestored}
          onRendererReady={onRendererReady}
        />
        <CyberCreamLoft
          bridge={bridge}
          qualityTier={qualityTier}
          weatherCondition={weatherCondition}
          moodLabel={moodLabel}
          pendingApprovalCount={pendingApprovalCount}
        />
        {vrmAsset ? (
          <VrmAvatar asset={vrmAsset} vrmaLibrary={vrmaLibrary} bridge={bridge} />
        ) : (
          <FallbackNeeko bridge={bridge} />
        )}
        <CameraRig bridge={bridge} freeOrbit={freeOrbit} />
        {qualityTier !== 'eco' && (
          <SelectiveBloomEffect
            qualityTier={qualityTier}
            renderingProfileId={effectiveProfileId}
            bridge={bridge}
          />
        )}
      </Canvas>
    </div>
  );
});
