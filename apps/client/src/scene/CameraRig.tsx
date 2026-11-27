import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  computeDrawerViewOffsetYForMode,
  type CameraPose,
} from '../engine/camera-framing.js';
import { damp } from '../engine/math.js';
import { computeFovCompensatedDistance } from '../engine/lookdev-qa.js';
import {
  clampOrbitTargetInPlace,
  computeOrbitPresetPose,
  DEFAULT_ORBIT_TARGET_BOUNDS,
  getOrbitPresetFov,
  ORBIT_CONTROLS_CONFIG,
} from '../engine/orbit-camera.js';
import type { SceneBridge } from './scene-bridge.js';

interface CameraRigProps {
  bridge: SceneBridge;
  freeOrbit: boolean;
}

/**
 * 5-mode Telephoto Smooth Camera Director:
 * - Supports `auto` (12s min dwell), `wide` (FOV 46°), `desk` (FOV 31°), `follow` (FOV 30°),
 *   and `free_orbit` (OrbitControls with seamless damped recovery back to fixed shots).
 * - Distortion-free `camera.setViewOffset` composition lift while Bottom Sheet Drawer is open.
 * - Zero React setState inside `useFrame`.
 */
export function CameraRig({ bridge, freeOrbit }: CameraRigProps) {
  const { camera, gl, size } = useThree();

  const desiredPoseRef = useRef<CameraPose>({
    positionX: 0,
    positionY: 1.18,
    positionZ: 1.55,
    targetX: 0,
    targetY: 1.1,
    targetZ: 0,
    fov: 32,
  });
  const currentTargetRef = useRef(new THREE.Vector3(0, 1.1, 0));
  const initializedRef = useRef(false);
  const drawerAmountRef = useRef(0);
  const appliedOffsetYRef = useRef(-1);
  const appliedWidthRef = useRef(-1);
  const appliedHeightRef = useRef(-1);
  const controlsRef = useRef<OrbitControls | null>(null);
  const lastOrbitSeqRef = useRef(-1);
  const sizeRef = useRef({ width: 1280, height: 800 });

  useEffect(() => {
    bridge.activeCamera = camera;
    return () => {
      if (bridge.activeCamera === camera) {
        bridge.activeCamera = null;
      }
    };
  }, [bridge, camera]);

  // Mount / unmount Three.js OrbitControls ONLY when Free Orbit inspection mode is active
  useEffect(() => {
    if (!freeOrbit) {
      if (controlsRef.current) {
        controlsRef.current.dispose();
        controlsRef.current = null;
      }
      return;
    }

    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = ORBIT_CONTROLS_CONFIG.dampingFactor;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.minDistance = ORBIT_CONTROLS_CONFIG.minDistance;
    controls.maxDistance = ORBIT_CONTROLS_CONFIG.maxDistance;
    controls.minAzimuthAngle = -Infinity;
    controls.maxAzimuthAngle = Infinity;
    controls.minPolarAngle = ORBIT_CONTROLS_CONFIG.minPolarAngle;
    controls.maxPolarAngle = ORBIT_CONTROLS_CONFIG.maxPolarAngle;

    clampOrbitTargetInPlace(currentTargetRef.current, DEFAULT_ORBIT_TARGET_BOUNDS);
    controls.target.copy(currentTargetRef.current);
    controls.update();

    if (!bridge.orbitTransition.active) {
      const aspect = sizeRef.current.width / Math.max(1, sizeRef.current.height);
      computeOrbitPresetPose(
        'avatar',
        bridge.runtime.frame.locomotion,
        bridge.modelMetrics,
        aspect,
        bridge.orbitTransition.targetPos,
        bridge.orbitTransition.targetLookAt,
      );
      bridge.orbitTransition.targetFov = getOrbitPresetFov('avatar');
      bridge.orbitTransition.active = true;
      bridge.orbitTransition.seq += 1;
    }
    lastOrbitSeqRef.current = bridge.orbitTransition.seq;

    const onControlStart = () => {
      bridge.orbitTransition.active = false;
      bridge.scheduler.markActivity(performance.now());
    };
    const onControlChange = () => {
      clampOrbitTargetInPlace(controls.target, DEFAULT_ORBIT_TARGET_BOUNDS);
      bridge.scheduler.markActivity(performance.now());
    };

    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);
    controlsRef.current = controls;

    return () => {
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [bridge, camera, freeOrbit, gl]);

  // Ensure clearViewOffset on unmount
  useEffect(() => {
    return () => {
      if (camera instanceof THREE.PerspectiveCamera) {
        camera.clearViewOffset();
        camera.updateProjectionMatrix();
      }
    };
  }, [camera]);

  useFrame(() => {
    const dt = bridge.lastFrameDeltaSec;
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    sizeRef.current.width = width;
    sizeRef.current.height = height;
    const aspect = width / height;

    // 1. Smoothly apply `setViewOffset` when Bottom Sheet opens across all fixed modes
    const targetDrawer = bridge.drawerOpen && bridge.cameraMode !== 'free_orbit' ? 1 : 0;
    drawerAmountRef.current = damp(drawerAmountRef.current, targetDrawer, 9.5, dt);
    if (Math.abs(drawerAmountRef.current - targetDrawer) < 0.002) {
      drawerAmountRef.current = targetDrawer;
    }

    if (camera instanceof THREE.PerspectiveCamera) {
      const offsetY = computeDrawerViewOffsetYForMode(height, drawerAmountRef.current, bridge.cameraMode);
      const viewportChanged =
        width !== appliedWidthRef.current || height !== appliedHeightRef.current;
      if (viewportChanged || Math.abs(offsetY - appliedOffsetYRef.current) > 0.25) {
        appliedOffsetYRef.current = offsetY;
        appliedWidthRef.current = width;
        appliedHeightRef.current = height;
        if (offsetY > 0.5) {
          camera.setViewOffset(width, height, 0, offsetY, width, height);
        } else {
          camera.clearViewOffset();
        }
        camera.updateProjectionMatrix();
      }
    }

    // 2. If user is in Free Orbit mode, let OrbitControls own position/target cleanly
    if (controlsRef.current) {
      const controls = controlsRef.current;
      initializedRef.current = true;

      if (bridge.orbitTransition.active) {
        if (lastOrbitSeqRef.current !== bridge.orbitTransition.seq) {
          lastOrbitSeqRef.current = bridge.orbitTransition.seq;
          // Flush residual OrbitControls inertia before gliding to a preset
          controls.enableDamping = false;
          controls.saveState();
          controls.reset();
          controls.enableDamping = true;
        }

        const lambda = 6.5;
        const tPos = bridge.orbitTransition.targetPos;
        const tLook = bridge.orbitTransition.targetLookAt;

        camera.position.x = damp(camera.position.x, tPos.x, lambda, dt);
        camera.position.y = damp(camera.position.y, tPos.y, lambda, dt);
        camera.position.z = damp(camera.position.z, tPos.z, lambda, dt);

        controls.target.x = damp(controls.target.x, tLook.x, lambda, dt);
        controls.target.y = damp(controls.target.y, tLook.y, lambda, dt);
        controls.target.z = damp(controls.target.z, tLook.z, lambda, dt);
        clampOrbitTargetInPlace(controls.target, DEFAULT_ORBIT_TARGET_BOUNDS);

        const err =
          Math.abs(camera.position.x - tPos.x) +
          Math.abs(camera.position.y - tPos.y) +
          Math.abs(camera.position.z - tPos.z) +
          Math.abs(controls.target.x - tLook.x) +
          Math.abs(controls.target.y - tLook.y) +
          Math.abs(controls.target.z - tLook.z);

        if (err < 0.004) {
          camera.position.set(tPos.x, tPos.y, tPos.z);
          controls.target.set(tLook.x, tLook.y, tLook.z);
          clampOrbitTargetInPlace(controls.target, DEFAULT_ORBIT_TARGET_BOUNDS);
          bridge.orbitTransition.active = false;
        } else {
          bridge.scheduler.markActivity(performance.now());
        }
      }

      controls.update();
      clampOrbitTargetInPlace(controls.target, DEFAULT_ORBIT_TARGET_BOUNDS);
      currentTargetRef.current.copy(controls.target);

      const orbitFov = bridge.lookDevQa.fovOverride ?? bridge.orbitTransition.targetFov;
      if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - orbitFov) > 0.08) {
        camera.fov = damp(camera.fov, orbitFov, 5.5, dt);
        camera.updateProjectionMatrix();
      }
      if (bridge.inputs.cameraWorldPos) {
        bridge.inputs.cameraWorldPos.x = camera.position.x;
        bridge.inputs.cameraWorldPos.y = camera.position.y;
        bridge.inputs.cameraWorldPos.z = camera.position.z;
      }
      return;
    }

    // 3. 5-Mode CameraDirector framing + subtle clamped Companion parallax
    const desired = desiredPoseRef.current;
    bridge.cameraDirector.step(
      dt,
      bridge.cameraMode,
      bridge.runtime.frame.locomotion,
      bridge.modelMetrics,
      aspect,
      desired,
    );

    const targetFov = bridge.lookDevQa.fovOverride ?? desired.fov;
    if (bridge.lookDevQa.fovOverride !== null) {
      const dxBase = desired.positionX - desired.targetX;
      const dyBase = desired.positionY - desired.targetY;
      const dzBase = desired.positionZ - desired.targetZ;
      const distRatio = computeFovCompensatedDistance(1, desired.fov, targetFov);
      desired.positionX = desired.targetX + dxBase * distRatio;
      desired.positionY = desired.targetY + dyBase * distRatio;
      desired.positionZ = desired.targetZ + dzBase * distRatio;
      desired.fov = targetFov;
    }

    const parallaxScale = bridge.cameraMode === 'wide' ? 0.04 : 0.075;
    const desiredPosX = desired.positionX + bridge.runtime.frame.gaze.parallaxX * parallaxScale;
    const desiredPosY = desired.positionY + bridge.runtime.frame.gaze.parallaxY * (parallaxScale * 0.65);

    if (!initializedRef.current) {
      initializedRef.current = true;
      camera.position.set(desiredPosX, desiredPosY, desired.positionZ);
      currentTargetRef.current.set(desired.targetX, desired.targetY, desired.targetZ);
      if (camera instanceof THREE.PerspectiveCamera && Math.abs(camera.fov - desired.fov) > 0.05) {
        camera.fov = desired.fov;
        camera.updateProjectionMatrix();
      }
    } else {
      const lambda = 5.5;
      const dx = Math.abs(camera.position.x - desiredPosX);
      const dy = Math.abs(camera.position.y - desiredPosY);
      const dz = Math.abs(camera.position.z - desired.positionZ);

      camera.position.x = damp(camera.position.x, desiredPosX, lambda, dt);
      camera.position.y = damp(camera.position.y, desiredPosY, lambda, dt);
      camera.position.z = damp(camera.position.z, desired.positionZ, lambda, dt);

      currentTargetRef.current.x = damp(currentTargetRef.current.x, desired.targetX, lambda, dt);
      currentTargetRef.current.y = damp(currentTargetRef.current.y, desired.targetY, lambda, dt);
      currentTargetRef.current.z = damp(currentTargetRef.current.z, desired.targetZ, lambda, dt);

      if (dx + dy + dz > 0.03) {
        bridge.scheduler.markActivity(performance.now());
      }

      if (camera instanceof THREE.PerspectiveCamera) {
        const nextFov = damp(camera.fov, desired.fov, 5.5, dt);
        if (Math.abs(nextFov - camera.fov) > 0.05) {
          camera.fov = nextFov;
          camera.updateProjectionMatrix();
        }
      }
    }

    camera.lookAt(currentTargetRef.current);
    if (bridge.inputs.cameraWorldPos) {
      bridge.inputs.cameraWorldPos.x = camera.position.x;
      bridge.inputs.cameraWorldPos.y = camera.position.y;
      bridge.inputs.cameraWorldPos.z = camera.position.z;
    }
  });

  return null;
}
