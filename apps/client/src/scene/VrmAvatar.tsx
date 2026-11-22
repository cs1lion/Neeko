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

interface VrmAvatarProps {
  asset: LoadedVrmAsset;
  bridge: SceneBridge;
}

const RAD_TO_DEG = 180 / Math.PI;

/**
 * Thin R3F adapter that consumes `bridge.runtime.frame` inside `useFrame`
 * (zero React setState, zero per-frame allocations) and drives VRM Normalized Bones,
 * ExpressionManager (with alias & fallback synthesis), LookAt, MToon tuning, and
 * 2 lightweight invisible proxy colliders for fast iOS tap-to-poke raycasting.
 */
export function VrmAvatar({ asset, bridge }: VrmAvatarProps) {
  const headProxyRef = useRef<THREE.Mesh>(null);
  const chestProxyRef = useRef<THREE.Mesh>(null);

  const synthWeightsRef = useRef(createSynthesizedVrmWeights());
  const tempWorldPosRef = useRef(new THREE.Vector3());
  const baseGroundYRef = useRef(asset.vrm.scene.position.y);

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

    // 1. Apply subtle vertical bounce from gesture/poke without breaking y=0 ground anchor
    vrm.scene.position.y = baseGroundYRef.current + frame.hipsOffsetY;

    // 2. Drive VRM Normalized Bones uniformly (shields 0.x vs 1.0 axis differences)
    for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
      const node = cachedBones.nodes[i];
      if (!node) continue;
      const boneName = NORMALIZED_BONE_NAMES[i]!;
      const euler = frame.bones[boneName];
      node.rotation.set(euler.x, euler.y, euler.z);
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
    <group name="neeko-vrm-root">
      <primitive object={asset.vrm.scene} />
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
