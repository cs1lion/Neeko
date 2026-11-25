import type { RoomQualityTier, RoomWeatherCondition } from '@neeko/protocol';
import { Canvas } from '@react-three/fiber';
import { useCallback, useRef } from 'react';
import * as THREE from 'three';
import { CameraRig } from './CameraRig.js';
import { CyberCreamLoft } from './CyberCreamLoft.js';
import { FallbackNeeko } from './FallbackNeeko.js';
import { RenderController } from './RenderController.js';
import type { SceneBridge } from './scene-bridge.js';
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
  onContextLost: () => void;
  onContextRestored: () => void;
}

/**
 * Fullscreen iOS-safe 3D Canvas container (`touch-action: none`) that handles:
 * - Zero-setState drag-to-look gaze tracking
 * - Crisp tap/drag separation (`<= 8px & <= 260ms`)
 * - Fast proxy-collider-only raycasting for head/body pokes (NEVER raycasts VRM SkinnedMesh)
 */
export function NeekoCanvas({
  bridge,
  vrmAsset,
  vrmaLibrary,
  qualityTier,
  weatherCondition,
  moodLabel,
  pendingApprovalCount,
  freeOrbit,
  onContextLost,
  onContextRestored,
}: NeekoCanvasProps) {
  const maxDpr = qualityTier === 'eco' ? 1.25 : qualityTier === 'ultra' ? 2 : 1.75;
  const containerRef = useRef<HTMLDivElement>(null);
  const raycasterRef = useRef(new THREE.Raycaster());
  const ndcScratchRef = useRef(new THREE.Vector2());
  const proxyListScratchRef = useRef<THREE.Object3D[]>([]);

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
        if (hitObj === bridge.proxyColliders.head || hitObj === bridge.proxyColliders.chest) {
          const zone = hitObj === bridge.proxyColliders.head ? 'head' : 'body';
          bridge.runtime.triggerPoke(zone);
          bridge.scheduler.markActivity(performance.now());
          bridge.onPokeVisualCallback?.(zone);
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

      if (!bridge.freeOrbit) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      bridge.touchTracker.onPointerDown({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        timeMs: performance.now(),
      });
    },
    [bridge],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!bridge.touchTracker.hasActivePointer()) return;
      const container = containerRef.current;
      if (!container) return;

      const isDrag = bridge.touchTracker.onPointerMove(
        {
          pointerId: e.pointerId,
          clientX: e.clientX,
          clientY: e.clientY,
          timeMs: performance.now(),
        },
        container.getBoundingClientRect(),
      );

      if (isDrag && !bridge.freeOrbit) {
        bridge.inputs.touchDragActive = true;
        bridge.inputs.touchX = bridge.touchTracker.gazeX;
        bridge.inputs.touchY = bridge.touchTracker.gazeY;
        bridge.runtime.recordUserActivity();
        bridge.onUserActivityCallback?.();
        bridge.scheduler.markActivity(performance.now());
      }
    },
    [bridge],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }

      const outcome = bridge.touchTracker.onPointerUp({
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        timeMs: performance.now(),
      });

      bridge.inputs.touchDragActive = false;

      if (outcome.kind === 'tap') {
        performProxyTapRaycast(outcome.clientX, outcome.clientY);
      }
    },
    [bridge, performProxyTapRaycast],
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      bridge.touchTracker.onPointerCancel(e.pointerId);
      bridge.inputs.touchDragActive = false;
    },
    [bridge],
  );

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full touch-none select-none overflow-hidden"
      style={{ touchAction: 'none' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
    >
      <Canvas
        frameloop="demand"
        dpr={[1, maxDpr]}
        camera={{ fov: 32, near: 0.08, far: 30, position: [0.04, 1.18, 1.88] }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          alpha: false,
          toneMapping: THREE.NeutralToneMapping,
          toneMappingExposure: 1.04,
        }}
      >
        <RenderController
          bridge={bridge}
          onContextLost={onContextLost}
          onContextRestored={onContextRestored}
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
        {qualityTier !== 'eco' && <SelectiveBloomEffect qualityTier={qualityTier} />}
      </Canvas>
    </div>
  );
}
