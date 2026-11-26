import { useFrame } from '@react-three/fiber';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  createSynthesizedVrmWeights,
  synthesizeVrmWeightsInPlace,
} from '../engine/expression-mapper.js';
import { clamp, damp } from '../engine/math.js';
import {
  DEFAULT_WORK_OUTFIT,
  EXPRESSION_CHANNELS,
  NORMALIZED_BONE_NAMES,
  OUTFIT_NODE_IDS,
  VFX_EYE_EXPRESSIONS,
  VFX_HEAD_EXPRESSIONS,
  VOWEL_VISEMES,
  type ExpressionChannel,
  type OutfitVisibilityMap,
  type VfxEyeExpression,
  type VfxHeadExpression,
} from '../engine/types.js';
import type { SceneBridge } from './scene-bridge.js';
import {
  applyAvatarQaMaterialMode,
  applyFaceReceiveShadow,
  createAvatarQaMaterialCache,
  disposeAvatarQaMaterialCache,
  type AvatarQaMaterialCache,
} from './lookdev-qa-materials.js';
import type { LookDevViewMode } from '../engine/lookdev-qa.js';
import { applyLookTuningToMToonSnapshots, type LoadedVrmAsset } from './vrm-loader.js';
import {
  bindVrmaClipsToVrm,
  restoreBoneQuats,
  snapshotBoneQuats,
  type BoundVrmaMixer,
  type LoadedVrmaLibrary,
} from './vrma-loader.js';

interface VrmAvatarProps {
  asset: LoadedVrmAsset;
  vrmaLibrary: LoadedVrmaLibrary | null;
  bridge: SceneBridge;
}

const RAD_TO_DEG = 180 / Math.PI;
const CROSSFADE_SEC = 0.4;
const SPARKLE_COUNT = 20;
const OUTFIT_BURST_SEC = 0.65;
const OUTFIT_REACTION_SEC = 0.45;
// Indices into NORMALIZED_BONE_NAMES for chest, upperChest, neck, head, leftShoulder, rightShoulder
const OVERLAY_BONE_INDICES = [2, 3, 4, 5, 6, 7] as const;

/**
 * Elastic pop curve peaking at ~1.15 and settling smoothly at 1.0.
 */
function easeOutBack(t: number): number {
  const c1 = 1.95;
  const c3 = c1 + 1;
  const x = clamp(t, 0, 1) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

function createZeroSmoothedChannels(): Record<ExpressionChannel, number> {
  const rec = {} as Record<ExpressionChannel, number>;
  for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
    rec[EXPRESSION_CHANNELS[i]!] = 0;
  }
  return rec;
}

function createZeroSmoothedEyes(): Record<VfxEyeExpression, number> {
  return { star_eyes: 0, dark_eyes: 0, spiral_eyes: 0 };
}

function createHeadVfxState(): Record<VfxHeadExpression, { progress: number; activeSec: number }> {
  return {
    vfx_anger: { progress: 0, activeSec: 0 },
    vfx_question: { progress: 0, activeSec: 0 },
    vfx_bulb: { progress: 0, activeSec: 0 },
  };
}

function isOutlineMesh(mesh: THREE.Mesh): boolean {
  if (mesh.name.toLowerCase().includes('outline')) return true;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some(
    (mat) =>
      mat.side === THREE.BackSide ||
      (mat as unknown as { isOutline?: boolean }).isOutline === true,
  );
}

/**
 * Thin R3F adapter consuming `bridge.runtime.frame` & `bridge.choreography.frame` inside `useFrame`
 * (zero React setState, zero per-frame heap allocations) to drive:
 * - Single-mixer .vrma crossFading (`0.4s`) + automatic one-shot blend-back to base idle
 * - Continuous subtle chest/shoulder breathing layered softly onto idle/sit_idle
 * - Smooth damped expressions + bouncy easeOutBack comic VFX + ongoing float/pulse
 * - Outfit/accessory sparkle burst + scale/nod reaction
 * - Eyes-first -> delayed head mouse/touch gaze tracking
 */
export function VrmAvatar({ asset, vrmaLibrary, bridge }: VrmAvatarProps) {
  const rootRef = useRef<THREE.Group>(null);
  const headProxyRef = useRef<THREE.Mesh>(null);
  const chestProxyRef = useRef<THREE.Mesh>(null);
  const sparklePointsRef = useRef<THREE.Points>(null);

  const synthWeightsRef = useRef(createSynthesizedVrmWeights());
  const smoothedChannelsRef = useRef(createZeroSmoothedChannels());
  const smoothedEyeVfxRef = useRef(createZeroSmoothedEyes());
  const headVfxAnimRef = useRef(createHeadVfxState());
  const smoothedHeadRollRef = useRef(0);
  const smoothedHeadPitchOffsetRef = useRef(0);

  const prevOutfitVisRef = useRef<OutfitVisibilityMap>({ ...DEFAULT_WORK_OUTFIT });
  const lastOutfitSeqRef = useRef(bridge.outfitTransitionSeq);
  const outfitBurstRemainingRef = useRef(0);
  const outfitReactionRemainingRef = useRef(0);
  const savedOverlayQuatsRef = useRef<THREE.Quaternion[]>(
    OVERLAY_BONE_INDICES.map(() => new THREE.Quaternion()),
  );
  const hasOverlayAppliedRef = useRef(false);

  const tempWorldPosRef = useRef(new THREE.Vector3());
  const baseGroundYRef = useRef(asset.vrm.scene.position.y);
  const qaCacheRef = useRef<AvatarQaMaterialCache | null>(null);
  const appliedViewModeRef = useRef<LookDevViewMode>('normal');
  const appliedFaceShadowRef = useRef(false);

  const boundMixer = useMemo<BoundVrmaMixer | null>(() => {
    if (!vrmaLibrary || vrmaLibrary.animations.size === 0) return null;
    return bindVrmaClipsToVrm(asset.vrm, vrmaLibrary);
  }, [asset, vrmaLibrary]);

  useEffect(() => {
    hasOverlayAppliedRef.current = false;
    return () => {
      hasOverlayAppliedRef.current = false;
      boundMixer?.dispose();
    };
  }, [boundMixer]);

  // Pre-allocated 20-particle sparkle burst geometry & material (0 DC while hidden)
  const sparkleResources = useMemo(() => {
    const positions = new Float32Array(SPARKLE_COUNT * 3);
    const colors = new Float32Array(SPARKLE_COUNT * 3);
    const angles = new Float32Array(SPARKLE_COUNT);
    const radii = new Float32Array(SPARKLE_COUNT);
    const baseY = new Float32Array(SPARKLE_COUNT);
    const palette = [
      new THREE.Color('#fff4d6'),
      new THREE.Color('#ffd166'),
      new THREE.Color('#fda4af'),
      new THREE.Color('#a5f3fc'),
    ];
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      const a = (i / SPARKLE_COUNT) * Math.PI * 2;
      angles[i] = a;
      radii[i] = 0.24 + (i % 5) * 0.045;
      baseY[i] = 0.72 + ((i * 7) % SPARKLE_COUNT) * 0.042;
      const c = palette[i % palette.length]!;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
      size: 0.052,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return { geometry, material, positions, posAttr, angles, radii, baseY };
  }, []);

  useEffect(() => {
    return () => {
      sparkleResources.geometry.dispose();
      sparkleResources.material.dispose();
    };
  }, [sparkleResources]);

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

    // Cast shadows strictly from main non-outline Body mesh to keep room TRI <= 65k
    asset.vrm.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const outline = isOutlineMesh(mesh);
      const isTransparentEffect =
        mesh.name.includes('Neeko_VFX') || mesh.name.includes('Neeko_Blush');
      mesh.castShadow =
        (mesh.name === 'Body' || mesh.name.startsWith('Body')) && !outline;
      mesh.receiveShadow = !isTransparentEffect && !outline;
    });
    const qaCache = createAvatarQaMaterialCache(asset.vrm.scene);
    applyFaceReceiveShadow(qaCache, bridge.lookDevQa.faceReceiveShadow);
    applyAvatarQaMaterialMode(qaCache, bridge.lookDevQa.viewMode);
    qaCacheRef.current = qaCache;
    appliedViewModeRef.current = bridge.lookDevQa.viewMode;
    appliedFaceShadowRef.current = bridge.lookDevQa.faceReceiveShadow;

    return () => {
      disposeAvatarQaMaterialCache(qaCache);
      if (qaCacheRef.current === qaCache) {
        qaCacheRef.current = null;
      }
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
    const choreo = bridge.choreography.frame;
    const dt = bridge.scaledFrameDeltaSec;

    // 0. Sync outfit visibility diffs & trigger transition burst + light body reaction
    const outfitVis = bridge.inputs.outfitVisibility;
    let outfitChanged = false;
    if (bridge.outfitTransitionSeq !== lastOutfitSeqRef.current) {
      lastOutfitSeqRef.current = bridge.outfitTransitionSeq;
      outfitChanged = true;
    }
    if (outfitVis && asset.toggleNodes.size > 0) {
      for (let i = 0; i < OUTFIT_NODE_IDS.length; i++) {
        const id = OUTFIT_NODE_IDS[i]!;
        const visible = outfitVis[id];
        if (prevOutfitVisRef.current[id] !== visible) {
          prevOutfitVisRef.current[id] = visible;
          outfitChanged = true;
        }
        const node = asset.toggleNodes.get(id);
        if (node) {
          node.visible = visible;
        }
      }
    }
    if (outfitChanged) {
      outfitBurstRemainingRef.current = OUTFIT_BURST_SEC;
      outfitReactionRemainingRef.current = OUTFIT_REACTION_SEC;
      bridge.scheduler.markActivity(performance.now());
    }

    if (outfitBurstRemainingRef.current > 0 && dt > 0) {
      outfitBurstRemainingRef.current = Math.max(0, outfitBurstRemainingRef.current - dt);
    }
    if (outfitReactionRemainingRef.current > 0 && dt > 0) {
      outfitReactionRemainingRef.current = Math.max(0, outfitReactionRemainingRef.current - dt);
    }

    // 1. Reveal scale, locomotion, and subtle outfit-change bounce
    const loc = frame.locomotion;
    let outfitPopScale = 1;
    let outfitNodRad = 0;
    let outfitSwayRad = 0;
    if (outfitReactionRemainingRef.current > 0) {
      const u = 1 - outfitReactionRemainingRef.current / OUTFIT_REACTION_SEC;
      outfitPopScale = 1 + 0.022 * Math.sin(Math.PI * u);
      outfitNodRad = 0.13 * Math.sin(Math.PI * u);
      outfitSwayRad = 0.08 * Math.sin(2 * Math.PI * u);
    }
    if (rootRef.current) {
      rootRef.current.position.set(loc.x, loc.seatOffsetY + frame.hipsOffsetY, loc.z);
      rootRef.current.rotation.y = loc.yaw;
      const revealScale = (0.94 + 0.06 * frame.avatarFadeOpacity) * outfitPopScale;
      rootRef.current.scale.setScalar(revealScale);
    }

    // Animate 1-DC sparkle burst (0 DC when inactive)
    if (sparklePointsRef.current) {
      if (outfitBurstRemainingRef.current > 0) {
        const u = 1 - outfitBurstRemainingRef.current / OUTFIT_BURST_SEC;
        sparklePointsRef.current.visible = true;
        sparkleResources.material.opacity = Math.sin(Math.PI * u) * 0.92;
        const pos = sparkleResources.positions;
        for (let i = 0; i < SPARKLE_COUNT; i++) {
          const theta = sparkleResources.angles[i]! + u * 2.8;
          const r = sparkleResources.radii[i]! * (0.85 + 0.45 * u);
          pos[i * 3] = Math.cos(theta) * r;
          pos[i * 3 + 1] = sparkleResources.baseY[i]! + u * 0.28;
          pos[i * 3 + 2] = Math.sin(theta) * r + 0.05;
        }
        sparkleResources.posAttr.needsUpdate = true;
      } else {
        sparklePointsRef.current.visible = false;
      }
    }

    // Keep internal VRM ground alignment clean inside rootRef
    vrm.scene.position.y = baseGroundYRef.current;

    // 2. Dual-track motion with single-mixer crossFadeTo(0.4s) & one-shot auto-return
    const stageMotion = bridge.inputs.stageMotion;
    const baseClipKey = loc.isMoving
      ? 'walk'
      : frame.activity.recommendedMotion === 'sit_idle'
        ? 'sit_idle'
        : 'idle';
    const requestedClipKey =
      stageMotion?.active && stageMotion.clipName
        ? stageMotion.clipName
        : choreo.active && choreo.motionSlot
          ? choreo.motionSlot
          : loc.isMoving
            ? 'walk'
            : bridge.inputs.baseMotion && bridge.inputs.baseMotion !== 'idle'
              ? bridge.inputs.baseMotion
              : baseClipKey;

    const targetAction = boundMixer?.actions.get(requestedClipKey) ?? null;

    // Restore base mixer bone quaternions before updating mixer so constant tracks never accumulate additive overlays
    if (hasOverlayAppliedRef.current) {
      restoreBoneQuats(cachedBones.nodes, OVERLAY_BONE_INDICES, savedOverlayQuatsRef.current);
      hasOverlayAppliedRef.current = false;
    }

    if (boundMixer && targetAction) {
      if (boundMixer.getActiveKey() !== requestedClipKey) {
        boundMixer.playClip(requestedClipKey, CROSSFADE_SEC);
      }

      if (stageMotion?.active && stageMotion.audioTimeSec !== undefined) {
        targetAction.time = stageMotion.audioTimeSec;
      }
      boundMixer.update(dt);

      // Smoothly crossfade one-shot clips back to idle / sit_idle 0.4s before ending
      const remainingOneShotSec = boundMixer.getActiveOneShotRemainingSec();
      const activeKey = boundMixer.getActiveKey();
      if (
        remainingOneShotSec !== null &&
        remainingOneShotSec <= CROSSFADE_SEC &&
        activeKey !== baseClipKey &&
        !(stageMotion?.active && stageMotion.clipName === activeKey)
      ) {
        boundMixer.playClip(baseClipKey, CROSSFADE_SEC);
        if (bridge.inputs.baseMotion && bridge.inputs.baseMotion !== 'idle') {
          bridge.inputs.baseMotion = 'idle';
          bridge.onOneShotMotionComplete?.();
        }
        if (choreo.active && choreo.motionSlot === activeKey) {
          bridge.choreography.notifyOneShotMotionFinished();
        }
      }

      const activeActionNow = boundMixer.getActiveAction();
      const running = Boolean(activeActionNow?.isRunning());

      // Smooth-damp choreography head tilt offsets
      smoothedHeadRollRef.current = damp(
        smoothedHeadRollRef.current,
        choreo.active ? choreo.headRollRad : 0,
        10,
        dt,
      );
      smoothedHeadPitchOffsetRef.current = damp(
        smoothedHeadPitchOffsetRef.current,
        choreo.active ? choreo.headPitchOffsetRad : 0,
        10,
        dt,
      );

      // Additive micro-life layer on top of .vrma: continuous breathing + gaze + head tilt (snapshot base first!)
      if (running) {
        snapshotBoneQuats(cachedBones.nodes, OVERLAY_BONE_INDICES, savedOverlayQuatsRef.current);
        hasOverlayAppliedRef.current = true;
        const currentKey = boundMixer.getActiveKey();
        if (currentKey === 'idle' || currentKey === 'sit_idle') {
          const chestNode = cachedBones.nodes[2];
          const upperChestNode = cachedBones.nodes[3];
          const leftShoulderNode = cachedBones.nodes[6];
          const rightShoulderNode = cachedBones.nodes[7];
          if (chestNode) {
            chestNode.rotation.x = clamp(
              chestNode.rotation.x - frame.breathing.chestLift * 0.028,
              -0.4,
              0.4,
            );
          }
          if (upperChestNode) {
            upperChestNode.rotation.x = clamp(
              upperChestNode.rotation.x - frame.breathing.chestLift * 0.016,
              -0.4,
              0.4,
            );
          }
          if (leftShoulderNode) {
            leftShoulderNode.rotation.z = clamp(
              leftShoulderNode.rotation.z + frame.breathing.shoulderLift * 0.032,
              -0.35,
              0.35,
            );
          }
          if (rightShoulderNode) {
            rightShoulderNode.rotation.z = clamp(
              rightShoulderNode.rotation.z - frame.breathing.shoulderLift * 0.032,
              -0.35,
              0.35,
            );
          }
        }

        const neckNode = cachedBones.nodes[4];
        const headNode = cachedBones.nodes[5];
        if (neckNode) {
          neckNode.rotation.y = clamp(neckNode.rotation.y + frame.gaze.headYaw * 0.22, -0.45, 0.45);
          neckNode.rotation.x = clamp(
            neckNode.rotation.x + frame.gaze.headPitch * 0.2 + outfitNodRad * 0.45,
            -0.42,
            0.52,
          );
          neckNode.rotation.z = clamp(
            neckNode.rotation.z + smoothedHeadRollRef.current * 0.35 + outfitSwayRad * 0.45,
            -0.32,
            0.32,
          );
        }
        if (headNode) {
          headNode.rotation.y = clamp(headNode.rotation.y + frame.gaze.headYaw * 0.4, -0.65, 0.65);
          headNode.rotation.x = clamp(
            headNode.rotation.x +
              frame.gaze.headPitch * 0.35 +
              smoothedHeadPitchOffsetRef.current +
              outfitNodRad * 0.55,
            -0.45,
            0.45,
          );
          headNode.rotation.z = clamp(
            headNode.rotation.z + smoothedHeadRollRef.current * 0.65 + outfitSwayRad * 0.55,
            -0.36,
            0.36,
          );
        }
      }
    } else {
      if (boundMixer && boundMixer.getActiveKey() !== null) {
        boundMixer.mixer.stopAllAction();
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

    // 3. Smooth-damped expressions (~0.20s lerp/damp), comic VFX easeOutBack, and lip-sync visemes
    const exprManager = vrm.expressionManager;
    const headVfxWeights: Record<VfxHeadExpression, number> = {
      vfx_anger: 0,
      vfx_question: 0,
      vfx_bulb: 0,
    };

    if (exprManager) {
      const synth = synthWeightsRef.current;
      synthesizeVrmWeightsInPlace(
        frame.expressions,
        frame.visemes,
        frame.lipSyncAmplitude,
        asset.expressionBindings,
        synth,
      );

      const vfx = bridge.inputs.vfxOverride;
      const smoothedCh = smoothedChannelsRef.current;
      const choreoSuppressesBaseline =
        (choreo.active &&
          (choreo.expressions.angry > 0.15 ||
            choreo.expressions.sad > 0.15 ||
            choreo.expressions.surprised > 0.15 ||
            choreo.expressions.pout > 0.15 ||
            choreo.expressions.smirk > 0.15 ||
            choreo.expressions.happy > 0.3 ||
            choreo.expressions.relaxed > 0.3)) ||
        vfx?.forceBlushPout === true;

      for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
        const ch = EXPRESSION_CHANNELS[i]!;
        const vrmKey = asset.expressionBindings.channels[ch];
        if (vrmKey === null) continue;

        let target = synth.channels[ch];
        if (choreoSuppressesBaseline) {
          if (ch === 'relaxed') {
            target = Math.max(0, target - frame.microLife.baselineRelaxed);
          } else if (ch === 'happy') {
            target = Math.max(0, target - frame.microLife.baselineHappy);
          }
        }
        if (vfx?.forceBlushPout && (ch === 'blush' || ch === 'pout')) {
          target = Math.max(target, 1);
        }
        if (choreo.active && choreo.expressions[ch] > target) {
          target = choreo.expressions[ch];
        }

        if (ch === 'blink' || ch === 'blinkLeft' || ch === 'blinkRight') {
          smoothedCh[ch] = target;
        } else {
          smoothedCh[ch] = damp(smoothedCh[ch], target, 14, dt);
          if (smoothedCh[ch] < 0.002 && target === 0) smoothedCh[ch] = 0;
        }
        exprManager.setValue(vrmKey, smoothedCh[ch]);
      }

      const activeEyeVfx = choreo.active ? choreo.vfxEye : (vfx?.eye ?? null);
      const smoothedEyes = smoothedEyeVfxRef.current;
      for (let i = 0; i < VFX_EYE_EXPRESSIONS.length; i++) {
        const eyeKey = VFX_EYE_EXPRESSIONS[i]!;
        if (!exprManager.getExpression(eyeKey)) continue;
        const target = activeEyeVfx === eyeKey ? 1 : 0;
        smoothedEyes[eyeKey] = damp(smoothedEyes[eyeKey], target, 14, dt);
        if (smoothedEyes[eyeKey] < 0.002 && target === 0) smoothedEyes[eyeKey] = 0;
        exprManager.setValue(eyeKey, smoothedEyes[eyeKey]);
      }

      const activeHeadVfx = choreo.active ? choreo.vfxHead : (vfx?.head ?? null);
      const headAnims = headVfxAnimRef.current;
      for (let i = 0; i < VFX_HEAD_EXPRESSIONS.length; i++) {
        const headKey = VFX_HEAD_EXPRESSIONS[i]!;
        const st = headAnims[headKey];
        const isTargetActive = activeHeadVfx === headKey;

        if (isTargetActive) {
          st.progress = clamp(st.progress + dt / 0.28, 0, 1);
          st.activeSec += dt;
          let weight = easeOutBack(st.progress);
          if (st.progress >= 0.99) {
            if (headKey === 'vfx_anger') {
              weight += 0.08 * Math.sin(st.activeSec * 8.5);
            } else if (headKey === 'vfx_question') {
              weight += 0.055 * Math.sin(st.activeSec * 3.1);
            } else {
              weight += 0.055 * Math.sin(st.activeSec * 3.5);
            }
          }
          headVfxWeights[headKey] = Math.max(0, weight);
        } else {
          st.progress = clamp(st.progress - dt / 0.14, 0, 1);
          st.activeSec = 0;
          headVfxWeights[headKey] = st.progress * st.progress;
        }

        if (exprManager.getExpression(headKey)) {
          exprManager.setValue(headKey, clamp(headVfxWeights[headKey], 0, 1));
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

    // 3c. InternBadge thinking pulse on shared Accessory Emission Mask (high-freq on eureka_flash)
    if (asset.accessoryEmissiveMaterial) {
      if (choreo.active && choreo.badgePulseMode === 'eureka') {
        asset.accessoryEmissiveMaterial.emissiveIntensity =
          1.85 + 0.45 * Math.sin(frame.elapsedSec * 11.5);
      } else {
        const thinking =
          bridge.inputs.badgeThinkingPulse === true ||
          bridge.inputs.ambientState?.activeTool?.status === 'running';
        asset.accessoryEmissiveMaterial.emissiveIntensity = thinking
          ? 1.55 + 0.55 * Math.sin(frame.elapsedSec * 4.2)
          : 1.42;
      }
    }

    // 4. Drive VRM eye LookAt in degrees
    if (vrm.lookAt) {
      vrm.lookAt.yaw = frame.gaze.eyeYaw * RAD_TO_DEG;
      vrm.lookAt.pitch = frame.gaze.eyePitch * RAD_TO_DEG;
    }

    // 5. Non-destructive MToon shader tuning + LookDev QA viewMode / shadow mask overrides
    const qa = bridge.lookDevQa;
    if (appliedFaceShadowRef.current !== qa.faceReceiveShadow) {
      appliedFaceShadowRef.current = qa.faceReceiveShadow;
      applyFaceReceiveShadow(qaCacheRef.current, qa.faceReceiveShadow);
    }
    if (appliedViewModeRef.current !== qa.viewMode) {
      appliedViewModeRef.current = qa.viewMode;
      applyAvatarQaMaterialMode(qaCacheRef.current, qa.viewMode);
    }
    if (qa.viewMode === 'normal' && asset.mtoonSnapshots.length > 0) {
      applyLookTuningToMToonSnapshots(
        asset.mtoonSnapshots,
        bridge.inputs.lookTuning,
        frame.lighting.rimColorRgb,
      );
    }

    // 6. Step VRM internal humanoid, expressions, LookAt, and SpringBone physics
    vrm.update(dt);

    // 6b. Apply unclamped easeOutBack (>1.0 overshoot) & ongoing float/pulse to VFX morph targets
    if (asset.vfxMorphTargets.size > 0) {
      for (let i = 0; i < VFX_HEAD_EXPRESSIONS.length; i++) {
        const headKey = VFX_HEAD_EXPRESSIONS[i]!;
        const ref = asset.vfxMorphTargets.get(headKey);
        const targetWeight = headVfxWeights[headKey];
        if (ref && ref.mesh.morphTargetInfluences && targetWeight > 0) {
          ref.mesh.morphTargetInfluences[ref.morphIndex] = targetWeight;
        }
      }
    }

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
        <points
          ref={sparklePointsRef}
          name="neeko-outfit-sparkles"
          geometry={sparkleResources.geometry}
          material={sparkleResources.material}
          visible={false}
          frustumCulled={false}
        />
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
