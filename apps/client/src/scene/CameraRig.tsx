import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  computeCameraPoseForPreset,
  computeDrawerViewOffsetY,
  type CameraPose,
} from '../engine/camera-framing.js';
import { damp } from '../engine/math.js';
import type { SceneBridge } from './scene-bridge.js';

interface CameraRigProps {
  bridge: SceneBridge;
  freeOrbit: boolean;
}

/**
 * Smooth height-scaled camera controller with:
 * - 3 framing presets ('bust' | 'closeup' | 'room') anchored to real model headY
 * - Subtle clamped parallax in Companion Mode
 * - Distortion-free `camera.setViewOffset` shift while Bottom Sheet Drawer is open
 * - Optional 360° Free Orbit inspection mode via Three.js OrbitControls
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
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.minDistance = 0.55;
    controls.maxDistance = 4.5;
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.target.copy(currentTargetRef.current);
    controls.update();

    const onControlChange = () => {
      bridge.scheduler.markActivity(performance.now());
    };
    controls.addEventListener('change', onControlChange);
    controlsRef.current = controls;

    return () => {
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
    const aspect = width / height;

    // 1. Smoothly apply `setViewOffset` when Bottom Sheet opens (avoids pitch tilt distortion)
    const targetDrawer = bridge.drawerOpen ? 1 : 0;
    drawerAmountRef.current = damp(drawerAmountRef.current, targetDrawer, 9.5, dt);
    if (Math.abs(drawerAmountRef.current - targetDrawer) < 0.002) {
      drawerAmountRef.current = targetDrawer;
    }

    if (camera instanceof THREE.PerspectiveCamera) {
      const offsetY = computeDrawerViewOffsetY(height, drawerAmountRef.current, bridge.cameraPreset);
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

    // 2. If user is in Free Orbit mode, let OrbitControls own position/target
    if (controlsRef.current) {
      controlsRef.current.update();
      currentTargetRef.current.copy(controlsRef.current.target);
      return;
    }

    // 3. Companion Mode: compute height-scaled preset framing + subtle clamped parallax
    const desired = desiredPoseRef.current;
    computeCameraPoseForPreset(bridge.cameraPreset, bridge.modelMetrics, aspect, desired);

    const parallaxScale = bridge.cameraPreset === 'closeup' ? 0.045 : 0.085;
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
      const lambda = 6.5;
      camera.position.x = damp(camera.position.x, desiredPosX, lambda, dt);
      camera.position.y = damp(camera.position.y, desiredPosY, lambda, dt);
      camera.position.z = damp(camera.position.z, desired.positionZ, lambda, dt);

      currentTargetRef.current.x = damp(currentTargetRef.current.x, desired.targetX, lambda, dt);
      currentTargetRef.current.y = damp(currentTargetRef.current.y, desired.targetY, lambda, dt);
      currentTargetRef.current.z = damp(currentTargetRef.current.z, desired.targetZ, lambda, dt);

      if (camera instanceof THREE.PerspectiveCamera) {
        const nextFov = damp(camera.fov, desired.fov, 6.5, dt);
        if (Math.abs(nextFov - camera.fov) > 0.05) {
          camera.fov = nextFov;
          camera.updateProjectionMatrix();
        }
      }
    }

    camera.lookAt(currentTargetRef.current);
  });

  return null;
}
