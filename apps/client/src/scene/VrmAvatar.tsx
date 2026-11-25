import { useFrame } from '@react-three/fiber';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  createSynthesizedVrmWeights,
  synthesizeVrmWeightsInPlace,
} from '../engine/expression-mapper.js';
import {
  EXPRESSION_CHANNELS,
  NORMALIZED_BONE_NAMES,
  VOWEL_VISEMES,
} from '../engine/types.js';
import type { SceneBridge } from './scene-bridge.js';
import { applyLookTuningToMToonSnapshots, type LoadedVrmAsset } from './vrm-loader.js';
import { bindVrmaClipsToVrm, type BoundVrmaMixer, type LoadedVrmaLibrary } from './vrma-loader.js';

interface VrmAvatarProps {
  asset: LoadedVrmAsset;
  vrmaLibrary: LoadedVrmaLibrary | null;
  bridge: SceneBridge;
}

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Thin R3F adapter that consumes `bridge.runtime.frame` inside `useFrame`
 * (zero React setState, zero per-frame allocations) and drives VRM Normalized Bones,
 * ExpressionManager (with alias & fallback synthesis), LookAt, MToon tuning, and
 * 2 lightweight invisible proxy colliders for fast iOS tap-to-poke raycasting.
 */
export function VrmAvatar({ asset, vrmaLibrary, bridge }: VrmAvatarProps) {
  const rootRef = useRef<THREE.Group>(null);
  const headProxyRef = useRef<THREE.Mesh>(null);
  const chestProxyRef = useRef<THREE.Mesh>(null);

  const synthWeightsRef = useRef(createSynthesizedVrmWeights());
  const tempWorldPosRef = useRef(new THREE.Vector3());
  const baseGroundYRef = useRef(asset.vrm.scene.position.y);
  const activeVrmaKeyRef = useRef<string | null>(null);

  const boundMixer = useMemo<BoundVrmaMixer | null>(() => {
    if (!vrmaLibrary || vrmaLibrary.animations.size === 0) return null;
    return bindVrmaClipsToVrm(asset.vrm, vrmaLibrary);
  }, [asset, vrmaLibrary]);

  useEffect(() => {
    return () => {
      activeVrmaKeyRef.current = null;
      boundMixer?.dispose();
    };
  }, [boundMixer]);

  // Pre-resolve normalized bone nodes once per loaded VRM asset
  const cachedBones = useMemo(() => {
    const humanoid = asset.vrm.humanoid;
    const nodes: Array<THREE.Object3D | null> = NORMALIZED_BONE_NAMES.map((name) =>
      humanoid ? humanoid.getNormalizedBoneNode(name as VRMHumanBoneName) : null,
    );
    const headTrackingNode =
      humanoid?.getRawBoneNode('head') ?? humanoid?.getNormalizedBoneNode('head') ?? null;
    const chestTrackingNode =
      humanoid?.getRawBoneNode('chest') ??
      humanoid?.getRawBoneNode('upperChest') ??
      humanoid?.getRawBoneNode('spine') ??
      null;

    return { nodes, headTrackingNode, chestTrackingNode };
  }, [asset]);

  useEffect(() => {
    baseGroundYRef.current = asset.vrm.scene.position.y;
    bridge.runtime.setModelLacksNativeBlush(!asset.expressionBindings.hasNativeBlush);
    bridge.runtime.resetAvatarFade();
    asset.vrm.springBoneManager?.reset();
    bridge.proxyColliders.head = headProxyRef.current;
    bridge.proxyColliders.chest = chestProxyRef.current;

    return () => {
      if (bridge.proxyColliders.head === headProxyRef.current) {
        bridge.proxyColliders.head = null;
      }
      if (bridge.proxyColliders.chest === chestProxyRef.current) {
        bridge.proxyColliders.chest = null;
      }
    };
  }, [asset, bridge]);

  useFrame(() => {
    const vrm = asset.vrm;
    const frame = bridge.runtime.frame;
    const dt = bridge.lastFrameDeltaSec;

    // 0. Smooth 0.45s reveal scale & headless Waypoint locomotion transform
    const loc = frame.locomotion;
    if (rootRef.current) {
      rootRef.current.position.set(loc.x, loc.seatOffsetY + frame.hipsOffsetY, loc.z);
      rootRef.current.rotation.y = loc.yaw;
      const revealScale = 0.94 + 0.06 * frame.avatarFadeOpacity;
      rootRef.current.scale.setScalar(revealScale);
    }

    // Keep internal VRM ground alignment clean inside rootRef
    vrm.scene.position.y = baseGroundYRef.current;

    // 2. Dual-track motion: play matching .vrma AnimationClip when loaded, else Layer 1 procedural Normalized Bones
    const stageMotion = bridge.inputs.stageMotion;
    const requestedClipKey =
      stageMotion?.active && stageMotion.clipName
        ? stageMotion.clipName
        : loc.isMoving
          ? 'walk'
          : bridge.inputs.baseMotion && bridge.inputs.baseMotion !== 'idle'
            ? bridge.inputs.baseMotion
            : frame.activity.recommendedMotion;
    const vrmaAction = boundMixer?.actions.get(requestedClipKey) ?? null;

    if (boundMixer && vrmaAction) {
      if (activeVrmaKeyRef.current !== requestedClipKey) {
        const prevAction = activeVrmaKeyRef.current
          ? boundMixer.actions.get(activeVrmaKeyRef.current)
          : null;
        vrmaAction.reset().play();
        if (prevAction && prevAction !== vrmaAction) {
          prevAction.crossFadeTo(vrmaAction, 0.35, true);
        }
        activeVrmaKeyRef.current = requestedClipKey;
      }
      if (stageMotion?.active && stageMotion.audioTimeSec !== undefined) {
        vrmaAction.time = stageMotion.audioTimeSec;
      }
      boundMixer.mixer.update(dt);

      // Additive Layer 1 head/neck gaze micro-overlay on top of .vrma base pose
      const neckNode = cachedBones.nodes[4];
      const headNode = cachedBones.nodes[5];
      if (neckNode) {
        neckNode.rotation.y += frame.gaze.headYaw * 0.25;
        neckNode.rotation.x += frame.gaze.headPitch * 0.25;
      }
      if (headNode) {
        headNode.rotation.y += frame.gaze.headYaw * 0.45;
        headNode.rotation.x += frame.gaze.headPitch * 0.45;
      }
    } else {
      if (activeVrmaKeyRef.current !== null && boundMixer) {
        boundMixer.mixer.stopAllAction();
        activeVrmaKeyRef.current = null;
      }
      // Drive VRM Normalized Bones uniformly from Layer 1 procedural fallback
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const node = cachedBones.nodes[i];
        if (!node) continue;
        const boneName = NORMALIZED_BONE_NAMES[i]!;
        const euler = frame.bones[boneName];
        node.rotation.set(euler.x, euler.y, euler.z);
      }
    }

    // 3. Apply synthesized expressions & lip-sync visemes
    const exprManager = vrm.expressionManager;
    if (exprManager) {
      const synth = synthWeightsRef.current;
      synthesizeVrmWeightsInPlace(
        frame.expressions,
        frame.visemes,
        frame.lipSyncAmplitude,
        asset.expressionBindings,
        synth,
      );

      for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
        const ch = EXPRESSION_CHANNELS[i]!;
        const vrmKey = asset.expressionBindings.channels[ch];
        if (vrmKey !== null) {
          exprManager.setValue(vrmKey, synth.channels[ch]);
        }
      }

      for (let i = 0; i < VOWEL_VISEMES.length; i++) {
        const v = VOWEL_VISEMES[i]!;
        const vrmKey = asset.expressionBindings.visemes[v];
        if (vrmKey !== null) {
          exprManager.setValue(vrmKey, synth.visemes[v]);
        }
      }
    }

    // 4. Drive VRM eye LookAt in degrees
    if (vrm.lookAt) {
      vrm.lookAt.yaw = frame.gaze.eyeYaw * RAD_TO_DEG;
      vrm.lookAt.pitch = frame.gaze.eyePitch * RAD_TO_DEG;
    }

    // 5. Non-destructive MToon shader tuning (skips non-MToon PBR materials safely)
    if (asset.mtoonSnapshots.length > 0) {
      applyLookTuningToMToonSnapshots(
        asset.mtoonSnapshots,
        bridge.inputs.lookTuning,
        frame.lighting.rimColorRgb,
      );
    }

    // 6. Step VRM internal humanoid, expressions, LookAt, and SpringBone physics
    vrm.update(dt);

    // 7. Sync 2 lightweight invisible proxy colliders to head & chest bones
    const temp = tempWorldPosRef.current;
    if (headProxyRef.current) {
      if (cachedBones.headTrackingNode) {
        cachedBones.headTrackingNode.getWorldPosition(temp);
        headProxyRef.current.position.set(temp.x, temp.y + 0.05, temp.z);
      } else {
        headProxyRef.current.position.set(0, asset.metrics.headY, 0);
      }
    }
    if (chestProxyRef.current) {
      if (cachedBones.chestTrackingNode) {
        cachedBones.chestTrackingNode.getWorldPosition(temp);
        chestProxyRef.current.position.set(temp.x, temp.y, temp.z);
      } else {
        chestProxyRef.current.position.set(0, asset.metrics.chestY, 0);
      }
    }
  });

  const headRadius = Math.max(0.12, asset.metrics.height * 0.095);
  const chestRadius = Math.max(0.17, asset.metrics.height * 0.14);

  return (
    <group name="neeko-vrm-world">
      <group ref={rootRef} name="neeko-vrm-root">
        <primitive object={asset.vrm.scene} />
      </group>
      {/* Lightweight invisible proxy colliders — ONLY targets ever raycasted on tap (0 draw calls) */}
      <mesh ref={headProxyRef} position={[0, asset.metrics.headY, 0]}>
        <sphereGeometry args={[headRadius, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={chestProxyRef} position={[0, asset.metrics.chestY, 0]}>
        <sphereGeometry args={[chestRadius, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}
