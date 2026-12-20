import { SKELETAL_CHANNELS, type SkeletalChannel, type VoiceBodyOutfit } from '@neeko/protocol';
import {
  NEEKO_G7_ANIME_PROFILE,
  syncEyeShaderLighting,
  syncEyeShaderTime,
} from '@neeko/rendering-core';
import { useFrame } from '@react-three/fiber';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  CoSpeechBeatEngine,
  createInitialCoSpeechBeatInput,
  createInitialCoSpeechBeatOutput,
} from '../engine/co-speech-beat.js';
import {
  BoneInertializerBank,
  createIdentityQuatTuple,
} from '../engine/inertialization.js';
import {
  applyOverrideBlinkGuardInPlace,
  createSynthesizedVrmWeights,
  synthesizeVrmWeightsInPlace,
} from './vrm/expression-mapper.js';
import { syncDesktopCelLighting } from './vrm/desktop-cel-shader.js';
import { syncFaceSdfFromHeadObject } from './vrm/face-sdf-shader.js';
import { BONE_LIMITS } from '../engine/gesture-engine.js';
import { clamp, clampDt, damp } from '../engine/math.js';
import {
  computeEmbodiedPostureOverlayInPlace,
  createInitialEmbodiedPostureOverlayOutput,
  type EmbodiedPostureOverlayInput,
} from '../engine/posture-overlay.js';
import {
  DEFAULT_OFF_DUTY_OUTFIT,
  DEFAULT_WORK_OUTFIT,
  EXPRESSION_CHANNELS,
  NORMALIZED_BONE_NAMES,
  OUTFIT_NODE_IDS,
  VFX_EYE_EXPRESSIONS,
  VFX_HEAD_EXPRESSIONS,
  VOWEL_VISEMES,
  type ChoreographyMotionSlot,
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
import { bindRoomSheen } from './room-light.js';
import {
  applyRangeCapabilityLimit,
  beginBodyCapabilityFrame,
  createBodyCapabilityReport,
  DEFAULT_NEEKO_V3_CAPABILITIES,
  recordMissingBoneCapability,
} from '../engine/body-capabilities.js';
import {
  createHandPoseFrame,
  createHandPoseState,
  getHandBoneOffsets,
  getThumbBoneOffsets,
  HAND_FINGER_NAMES,
  HAND_JOINT_NAMES,
  resolveHandPoseIntent,
  stepHandPoseWithCapabilities,
  type HandBoneOffset,
} from '../engine/hand-pose-controller.js';
import {
  createSecondaryMotionFrame,
  createSecondaryMotionState,
  stepSecondaryMotion,
} from '../engine/secondary-motion.js';
import { applyLookTuningToMToonSnapshots, type LoadedVrmAsset } from './vrm-loader.js';
import {
  bindMultiChannelVrmaClipsToVrm,
  NORMALIZED_BONE_TO_CHANNEL,
  restoreBoneQuats,
  snapshotBoneQuats,
  type LoadedVrmaLibrary,
  type MultiChannelVrmaMixer,
} from './vrma-loader.js';

interface VrmAvatarProps {
  asset: LoadedVrmAsset;
  vrmaLibrary: LoadedVrmaLibrary | null;
  bridge: SceneBridge;
}

const RAD_TO_DEG = 180 / Math.PI;
const INERTIALIZE_BLEND_SEC = 0.28;
const INERTIALIZE_BARGE_IN_SEC = 0.22;
const ONESHOT_EARLY_RETURN_SEC = 0.16;
const SPARKLE_COUNT = 20;
const OUTFIT_BURST_SEC = 0.65;
const OUTFIT_REACTION_SEC = 0.45;
// All 18 indices into NORMALIZED_BONE_NAMES
const ALL_NORMALIZED_BONE_INDICES: readonly number[] = NORMALIZED_BONE_NAMES.map((_, i) => i);
const NORMALIZED_BONE_CHANNELS: readonly SkeletalChannel[] = NORMALIZED_BONE_NAMES.map(
  (name) => NORMALIZED_BONE_TO_CHANNEL[name],
);
// Indices into NORMALIZED_BONE_NAMES for left/right UpperLeg, LowerLeg, Foot (used only when sit_idle.vrma is absent)
const SEATED_LEG_BONE_INDICES = [12, 13, 14, 15, 16, 17] as const;
const BODY_OVERLAY_BONE_INDICES = [0, 1, 2, 6, 7, 8, 9] as const;

const OUTFIT_NODE_RULES: ReadonlyArray<{
  readonly name: string;
  readonly workVisible: boolean;
  readonly offDutyVisible: boolean;
}> = [
  { name: 'Accessory_Glasses', workVisible: true, offDutyVisible: false },
  { name: 'Accessory_Headphones', workVisible: false, offDutyVisible: true },
  { name: 'Accessory_Hairpin', workVisible: true, offDutyVisible: true },
  { name: 'Accessory_InternBadge', workVisible: true, offDutyVisible: true },
];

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

interface HandBoneBinding {
  readonly sign: 1 | -1;
  readonly thumbMetacarpal: THREE.Object3D | null;
  readonly thumbProximal: THREE.Object3D | null;
  readonly thumbDistal: THREE.Object3D | null;
  readonly thumbNodes: readonly [THREE.Object3D | null, THREE.Object3D | null, THREE.Object3D | null];
  readonly fingers: ReadonlyArray<ReadonlyArray<THREE.Object3D | null>>;
  readonly allNodes: ReadonlyArray<THREE.Object3D | null>;
}

function isOutlineMesh(mesh: THREE.Mesh): boolean {
  if (mesh.name.toLowerCase().includes('outline')) return true;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.length > 0 && mats.every(
    (mat) =>
      mat.side === THREE.BackSide ||
      (mat as unknown as { isOutline?: boolean }).isOutline === true,
  );
}

/**
 * Thin R3F adapter consuming `bridge.runtime.frame` inside `useFrame`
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
  const leftEarProxyRef = useRef<THREE.Mesh>(null);
  const rightEarProxyRef = useRef<THREE.Mesh>(null);
  const sparklePointsRef = useRef<THREE.Points>(null);

  const synthWeightsRef = useRef(createSynthesizedVrmWeights());
  const smoothedChannelsRef = useRef(createZeroSmoothedChannels());
  const smoothedEyeVfxRef = useRef(createZeroSmoothedEyes());
  const headVfxAnimRef = useRef(createHeadVfxState());
  const headVfxWeightsRef = useRef<Record<VfxHeadExpression, number>>({
    vfx_anger: 0,
    vfx_question: 0,
    vfx_bulb: 0,
  });
  const smoothedHeadRollRef = useRef(0);
  const smoothedHeadPitchOffsetRef = useRef(0);
  const postureOverlayInputRef = useRef<EmbodiedPostureOverlayInput>({
    elapsedSec: 0,
    breathingPhase: 0,
    chestLift: 0,
    shoulderLift: 0,
    headYaw: 0,
    headPitch: 0,
    eyeYaw: 0,
    torsoYaw: 0,
    lipSyncAmplitude: 0,
    choreoHeadRollRad: 0,
    choreoHeadPitchOffsetRad: 0,
    isIdleClip: true,
    isSeated: false,
    headExplicitlyLocked: false,
  });
  const postureOverlayOutRef = useRef(createInitialEmbodiedPostureOverlayOutput());

  const prevInputOutfitVisRef = useRef<OutfitVisibilityMap>({ ...DEFAULT_WORK_OUTFIT });
  const lastOutfitRef = useRef<VoiceBodyOutfit | null>(null);
  const lastOutfitSeqRef = useRef(bridge.outfitTransitionSeq);
  const outfitBurstRemainingRef = useRef(0);
  const outfitReactionRemainingRef = useRef(0);
  const savedMixerQuatsRef = useRef<THREE.Quaternion[]>(
    NORMALIZED_BONE_NAMES.map(() => new THREE.Quaternion()),
  );
  const savedLegQuatsRef = useRef<THREE.Quaternion[]>(
    SEATED_LEG_BONE_INDICES.map(() => new THREE.Quaternion()),
  );
  const savedBodyOverlayQuatsRef = useRef<THREE.Quaternion[]>(
    BODY_OVERLAY_BONE_INDICES.map(() => new THREE.Quaternion()),
  );
  const savedTailQuatRef = useRef(new THREE.Quaternion());
  const savedHandQuatsRef = useRef<THREE.Quaternion[]>([]);
  const hasMixerOverlayAppliedRef = useRef(false);
  const hasSeatedLegOverrideRef = useRef(false);
  const hasBodyOverlayAppliedRef = useRef(false);
  const hasTailOverlayAppliedRef = useRef(false);
  const wasUsingMultiMixerRef = useRef(false);
  const wasSeatedLegFallbackRef = useRef(false);
  const bodyCapabilityReportRef = useRef(createBodyCapabilityReport());
  const handPoseStateRef = useRef(createHandPoseState());
  const handPoseFrameRef = useRef(createHandPoseFrame());
  const handOffsetScratchRef = useRef<HandBoneOffset>({ x: 0, y: 0, z: 0 });
  const secondaryMotionStateRef = useRef(createSecondaryMotionState());
  const secondaryMotionFrameRef = useRef(createSecondaryMotionFrame());

  const inertializerBankRef = useRef(new BoneInertializerBank(NORMALIZED_BONE_NAMES.length));
  const tempTargetQuatRef = useRef(createIdentityQuatTuple());
  const tempOutQuatRef = useRef(createIdentityQuatTuple());
  const coSpeechBeatRef = useRef(new CoSpeechBeatEngine());
  const beatInputRef = useRef(createInitialCoSpeechBeatInput());
  const beatOutRef = useRef(createInitialCoSpeechBeatOutput());
  const channelSwitchedRef = useRef<Record<SkeletalChannel, boolean>>({
    lowerBody: false,
    torsoSpine: false,
    leftArm: false,
    rightArm: false,
    headGaze: false,
  });

  const tempWorldPosRef = useRef(new THREE.Vector3());
  const sdfLightDirScratchRef = useRef(new THREE.Vector3(0.35, 0.45, 0.82));
  const baseGroundYRef = useRef(asset.vrm.scene.position.y);
  const qaCacheRef = useRef<AvatarQaMaterialCache | null>(null);
  const appliedViewModeRef = useRef<LookDevViewMode>('normal');
  const appliedFaceShadowRef = useRef(false);
  const lastChoreoTurnIdRef = useRef<number>(0);

  const multiMixer = useMemo<MultiChannelVrmaMixer | null>(() => {
    if (!vrmaLibrary || vrmaLibrary.animations.size === 0) return null;
    return bindMultiChannelVrmaClipsToVrm(asset.vrm, vrmaLibrary);
  }, [asset, vrmaLibrary]);

  useEffect(() => {
    hasMixerOverlayAppliedRef.current = false;
    hasSeatedLegOverrideRef.current = false;
    hasBodyOverlayAppliedRef.current = false;
    hasTailOverlayAppliedRef.current = false;
    bodyCapabilityReportRef.current = createBodyCapabilityReport();
    handPoseStateRef.current = createHandPoseState();
    secondaryMotionStateRef.current = createSecondaryMotionState();
    savedHandQuatsRef.current = Array.from(
      { length: cachedBones.handBindings.length * 15 },
      () => new THREE.Quaternion(),
    );
    wasUsingMultiMixerRef.current = false;
    wasSeatedLegFallbackRef.current = false;
    inertializerBankRef.current.resetAll();
    coSpeechBeatRef.current.reset();
    if (multiMixer) {
      for (const [key, durationSec] of multiMixer.durationByKey.entries()) {
        bridge.runtime.choreography.setClipDuration(key as ChoreographyMotionSlot, durationSec);
      }
    }
    return () => {
      hasMixerOverlayAppliedRef.current = false;
      hasSeatedLegOverrideRef.current = false;
      hasBodyOverlayAppliedRef.current = false;
      hasTailOverlayAppliedRef.current = false;
      wasUsingMultiMixerRef.current = false;
      wasSeatedLegFallbackRef.current = false;
      inertializerBankRef.current.resetAll();
      coSpeechBeatRef.current.reset();
      multiMixer?.dispose();
    };
  }, [bridge, multiMixer]);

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
    // Feather each point into a four-point star, including the existing outfit burst.
    material.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_particle_fragment>', `
        #include <map_particle_fragment>
        vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
        float star = pow(p.x, .54) + pow(p.y, .54);
        diffuseColor.a *= 1.0 - smoothstep(.48, 1.0, star);
      `);
    };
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

    const findFirstNode = (names: readonly string[]) => {
      for (let i = 0; i < names.length; i++) {
        const found = asset.vrm.scene.getObjectByName(names[i]!);
        if (found) {
          return {
            node: found,
            restX: found.rotation.x,
            restY: found.rotation.y,
            restZ: found.rotation.z,
          };
        }
      }
      return null;
    };

    const leftCatEar = findFirstNode(['LeftCatEar_Base', 'J_Sec_CatEar_L_01']);
    const rightCatEar = findFirstNode(['RightCatEar_Base', 'J_Sec_CatEar_R_01']);
    const ahoge = findFirstNode(['Ahoge_01', 'J_Sec_Ahoge_01']);
    const earCuff = findFirstNode(['J_Sec_EarCuff_01']);

    const highlightMaps: Array<{ map: THREE.Texture; restX: number; restY: number }> = [];
    const seenHlMaps = new Set<THREE.Texture>();
    asset.vrm.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let i = 0; i < mats.length; i++) {
        const mat = mats[i] as (THREE.Material & { map?: THREE.Texture | null }) | undefined;
        if (!mat) continue;
        const isHl =
          mat.name.toLowerCase().includes('eyehighlight') ||
          obj.name.toLowerCase().includes('eyehighlight');
        if (isHl && mat.map && !seenHlMaps.has(mat.map)) {
          seenHlMaps.add(mat.map);
          highlightMaps.push({
            map: mat.map,
            restX: mat.map.offset.x,
            restY: mat.map.offset.y,
          });
        }
      }
    });

    // Use normalized bone nodes so `vrm.update(dt)` propagates our additive
    // hand overlays to the skeleton instead of overwriting raw bones.
    const getNormalized = (name: string): THREE.Object3D | null =>
      humanoid?.getNormalizedBoneNode(name as VRMHumanBoneName) ?? null;
    const handBindings: HandBoneBinding[] = [];
    for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
      const thumbMetacarpal = getNormalized(side + 'ThumbMetacarpal');
      const thumbProximal = getNormalized(side + 'ThumbProximal');
      const thumbDistal = getNormalized(side + 'ThumbDistal');
      const fingers = HAND_FINGER_NAMES.map((finger) =>
        HAND_JOINT_NAMES.map((joint) => getNormalized(side + finger + joint)),
      );
      handBindings.push({
        sign,
        thumbMetacarpal,
        thumbProximal,
        thumbDistal,
        thumbNodes: [thumbMetacarpal, thumbProximal, thumbDistal],
        fingers,
        allNodes: [thumbMetacarpal, thumbProximal, thumbDistal, ...fingers[0]!, ...fingers[1]!, ...fingers[2]!, ...fingers[3]!],
      });
    }
    const tailNode = asset.vrm.scene.getObjectByName('tail_01') ?? null;

    return {
      nodes,
      headTrackingNode,
      chestTrackingNode,
      leftCatEar,
      rightCatEar,
      ahoge,
      earCuff,
      highlightMaps,
      handBindings,
      tailNode,
    };
  }, [asset]);

  const accessoryBindings = useMemo(() => {
    const outfitNodes: Array<{
      node: THREE.Object3D;
      workVisible: boolean;
      offDutyVisible: boolean;
    }> = [];
    for (const rule of OUTFIT_NODE_RULES) {
      const found = asset.vrm.scene.getObjectByName(rule.name);
      if (found) {
        outfitNodes.push({
          node: found,
          workVisible: rule.workVisible,
          offDutyVisible: rule.offDutyVisible,
        });
      }
    }

    const badgeMats = new Set<{ emissiveIntensity: number }>();
    const collectBadgeMats = (obj: THREE.Object3D, forceCollect: boolean) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat) continue;
          const isTarget = forceCollect || mat.name === 'Neeko_Accessories_MToon';
          if (
            isTarget &&
            'emissiveIntensity' in mat &&
            typeof (mat as { emissiveIntensity?: unknown }).emissiveIntensity === 'number'
          ) {
            badgeMats.add(mat as unknown as { emissiveIntensity: number });
          }
        }
      }
    };

    const badgeNode = asset.vrm.scene.getObjectByName('Accessory_InternBadge');
    if (badgeNode) {
      badgeNode.traverse((child) => collectBadgeMats(child, true));
    }
    asset.vrm.scene.traverse((obj) => collectBadgeMats(obj, false));

    return {
      outfitNodes,
      badgeMaterials: [...badgeMats],
    };
  }, [asset]);

  useEffect(() => {
    lastOutfitRef.current = null;
    lastChoreoTurnIdRef.current = 0;
    inertializerBankRef.current.resetAll();
    coSpeechBeatRef.current.reset();
    baseGroundYRef.current = asset.vrm.scene.position.y;
    bridge.runtime.setModelLacksNativeBlush(!asset.expressionBindings.hasNativeBlush);
    bridge.runtime.setHeadHeightOffsetM(asset.metrics.headY);
    bridge.runtime.resetAvatarFade();
    asset.vrm.springBoneManager?.reset();
    const head = headProxyRef.current;
    const chest = chestProxyRef.current;
    const leftEar = leftEarProxyRef.current;
    const rightEar = rightEarProxyRef.current;
    Object.assign(bridge.proxyColliders, { head, chest, leftEar, rightEar });

    // Desktop-tier real-time shadows: Head, Hair, Body, and Spring accessories all cast clean shadows
    asset.vrm.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const outline = isOutlineMesh(mesh);
      const isTransparentEffect =
        mesh.name.includes('Neeko_VFX') ||
        mesh.name.includes('Neeko_Blush') ||
        mesh.name.includes('Neeko_BrowThrough') ||
        mesh.name.includes('Neeko_BangsShadow');
      mesh.castShadow = !outline && !isTransparentEffect;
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
      const proxies = bridge.proxyColliders;
      if (proxies.head === head) proxies.head = null;
      if (proxies.chest === chest) proxies.chest = null;
      if (proxies.leftEar === leftEar) proxies.leftEar = null;
      if (proxies.rightEar === rightEar) proxies.rightEar = null;
    };
  }, [asset, bridge, cachedBones]);

  useEffect(() => bindRoomSheen(asset.mtoonSnapshots, bridge.roomLight, asset.isG7Layout), [asset, bridge]);

  useFrame(() => {
    const profiler = bridge.frameProfiler;
    profiler.beginFrame();

    const vrm = asset.vrm;
    const frame = bridge.runtime.frame;
    const dt = clampDt(bridge.scaledFrameDeltaSec);

    // 0. Sync outfit visibility diffs & voice choreography outfitPreset + burst/nod reaction
    const outfitVis = bridge.inputs.outfitVisibility;
    let outfitChanged = false;
    if (bridge.outfitTransitionSeq !== lastOutfitSeqRef.current) {
      lastOutfitSeqRef.current = bridge.outfitTransitionSeq;
      outfitChanged = true;
    }

    const nextVoiceOutfit = frame.choreography.outfitPreset;
    if (nextVoiceOutfit !== lastOutfitRef.current) {
      const wasInitialized = lastOutfitRef.current !== null;
      lastOutfitRef.current = nextVoiceOutfit;
      const presetMap =
        nextVoiceOutfit === 'off_duty' ? DEFAULT_OFF_DUTY_OUTFIT : DEFAULT_WORK_OUTFIT;
      for (let i = 0; i < OUTFIT_NODE_IDS.length; i++) {
        const id = OUTFIT_NODE_IDS[i]!;
        const node = asset.toggleNodes.get(id);
        if (node) {
          node.visible = presetMap[id];
        }
      }
      for (let i = 0; i < accessoryBindings.outfitNodes.length; i++) {
        const entry = accessoryBindings.outfitNodes[i]!;
        entry.node.visible =
          nextVoiceOutfit === 'off_duty' ? entry.offDutyVisible : entry.workVisible;
      }
      if (wasInitialized) {
        outfitChanged = true;
      }
    }

    if (outfitVis && asset.toggleNodes.size > 0) {
      for (let i = 0; i < OUTFIT_NODE_IDS.length; i++) {
        const id = OUTFIT_NODE_IDS[i]!;
        const visible = outfitVis[id];
        if (prevInputOutfitVisRef.current[id] !== visible) {
          prevInputOutfitVisRef.current[id] = visible;
          outfitChanged = true;
          const node = asset.toggleNodes.get(id);
          if (node) {
            node.visible = visible;
          }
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
        sparkleResources.material.size = .052;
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

    // 2. 5-Channel bone-masked .vrma compositor + Bollo quintic inertialization + 83% Co-Speech Beat layer
    const stageMotion = bridge.inputs.stageMotion;
    const baseClipKey: ChoreographyMotionSlot = loc.isMoving
      ? 'walk'
      : frame.activity.recommendedMotion === 'sit_idle' || loc.posture === 'sit'
        ? 'sit_idle'
        : 'idle';
    const activityBaseline: ChoreographyMotionSlot = loc.isMoving
      ? 'walk'
      : frame.activity.recommendedMotion;

    bridge.runtime.choreography.setBaseActivity(activityBaseline, loc.posture);
    const embodiment = bridge.runtime.choreography.getEmbodimentFrame();

    const turnChanged = frame.choreography.activeTurnId !== lastChoreoTurnIdRef.current;
    if (turnChanged) {
      lastChoreoTurnIdRef.current = frame.choreography.activeTurnId;
    }
    const inertializeBlendSec = turnChanged ? INERTIALIZE_BARGE_IN_SEC : INERTIALIZE_BLEND_SEC;

    // Restore raw mixer bone quaternions before updating mixers so PropertyMixer constant tracks never accumulate overlays
    if (hasMixerOverlayAppliedRef.current) {
      restoreBoneQuats(cachedBones.nodes, ALL_NORMALIZED_BONE_INDICES, savedMixerQuatsRef.current);
      hasMixerOverlayAppliedRef.current = false;
    }
    if (hasSeatedLegOverrideRef.current) {
      restoreBoneQuats(cachedBones.nodes, SEATED_LEG_BONE_INDICES, savedLegQuatsRef.current);
      hasSeatedLegOverrideRef.current = false;
    }
    if (hasBodyOverlayAppliedRef.current) {
      restoreBoneQuats(
        cachedBones.nodes,
        BODY_OVERLAY_BONE_INDICES,
        savedBodyOverlayQuatsRef.current,
      );
      if (hasTailOverlayAppliedRef.current && cachedBones.tailNode) {
        cachedBones.tailNode.quaternion.copy(savedTailQuatRef.current);
        hasTailOverlayAppliedRef.current = false;
      }
      for (let i = 0; i < cachedBones.handBindings.length; i++) {
        const binding = cachedBones.handBindings[i]!;
        for (let j = 0; j < binding.allNodes.length; j++) {
          const node = binding.allNodes[j];
          const saved = savedHandQuatsRef.current[i * 15 + j];
          if (node && saved) node.quaternion.copy(saved);
        }
      }
      hasBodyOverlayAppliedRef.current = false;
    }

    const canRunBaseClip = Boolean(
      multiMixer &&
        (multiMixer.hasChannelClip('lowerBody', baseClipKey) ||
          multiMixer.hasChannelClip('torsoSpine', baseClipKey) ||
          (stageMotion?.active && stageMotion.clipName && multiMixer.hasChannelClip('lowerBody', stageMotion.clipName))),
    );

    if (multiMixer && canRunBaseClip) {
      const switchedFromProcedural = !wasUsingMultiMixerRef.current;
      wasUsingMultiMixerRef.current = true;
      const switched = channelSwitchedRef.current;
      const manualBaseMotion =
        bridge.inputs.baseMotion && bridge.inputs.baseMotion !== 'idle'
          ? bridge.inputs.baseMotion
          : null;

      const activeSegmentTimeScale = bridge.runtime.choreography.getActiveSegmentTimeScale();

      for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
        const ch = SKELETAL_CHANNELS[i]!;
        const chView = embodiment.channels[ch];
        let desiredClip: string =
          stageMotion?.active && stageMotion.clipName && !loc.isMoving
            ? stageMotion.clipName
            : loc.isMoving
              ? 'walk'
              : chView.isExplicitLock
                ? chView.clip
                : manualBaseMotion ?? chView.clip;

        if (
          loc.posture === 'sit' &&
          (desiredClip === 'walk' || desiredClip === 'trip_recover' || desiredClip === 'cheer_jump')
        ) {
          desiredClip = 'sit_idle';
        }

        const playRes = multiMixer.playChannelClip(ch, desiredClip, baseClipKey, chView.pokeSeq);
        switched[ch] = switchedFromProcedural || playRes === 'switched';
        multiMixer.setChannelTimeScale(
          ch,
          !stageMotion?.active && !loc.isMoving && chView.isExplicitLock
            ? activeSegmentTimeScale
            : 1,
        );
        if (stageMotion?.active && stageMotion.audioTimeSec !== undefined) {
          multiMixer.setChannelTime(ch, stageMotion.audioTimeSec);
        }
      }

      profiler.beginSubsystem('mixer');
      multiMixer.update(dt);
      profiler.endSubsystem('mixer');

      const running = multiMixer.isAnyRunning();
      if (running) {
        profiler.beginSubsystem('compositor');
        snapshotBoneQuats(cachedBones.nodes, ALL_NORMALIZED_BONE_INDICES, savedMixerQuatsRef.current);
        hasMixerOverlayAppliedRef.current = true;

        const lowerKey = multiMixer.getChannelActiveKey('lowerBody');
        const torsoKey = multiMixer.getChannelActiveKey('torsoSpine');
        const useSeatedLegFallback =
          loc.posture === 'sit' &&
          lowerKey !== 'sit_idle' &&
          lowerKey !== 'typing_desk';
        const seatedLegFallbackSwitched = useSeatedLegFallback !== wasSeatedLegFallbackRef.current;
        wasSeatedLegFallbackRef.current = useSeatedLegFallback;

        // Only fall back to hardcoded seated leg pose if `sit_idle.vrma` is unavailable
        if (useSeatedLegFallback) {
          snapshotBoneQuats(cachedBones.nodes, SEATED_LEG_BONE_INDICES, savedLegQuatsRef.current);
          hasSeatedLegOverrideRef.current = true;
          const lThigh = cachedBones.nodes[12];
          const rThigh = cachedBones.nodes[13];
          const lShin = cachedBones.nodes[14];
          const rShin = cachedBones.nodes[15];
          const lFoot = cachedBones.nodes[16];
          const rFoot = cachedBones.nodes[17];
          if (lThigh) lThigh.rotation.set(-1.36, 0.06, 0.08);
          if (rThigh) rThigh.rotation.set(-1.36, -0.06, -0.08);
          if (lShin) lShin.rotation.set(1.24, 0, -0.05);
          if (rShin) rShin.rotation.set(1.24, 0, 0.05);
          if (lFoot) lFoot.rotation.set(0.18, 0, 0);
          if (rFoot) rFoot.rotation.set(0.18, 0, 0);
        }

        // Quintic Bollo inertialization across any channel that switched clips this frame
        const bank = inertializerBankRef.current;
        const targetQ = tempTargetQuatRef.current;
        const outQ = tempOutQuatRef.current;
        for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
          const node = cachedBones.nodes[i];
          if (!node) continue;
          const q = node.quaternion;
          targetQ.x = q.x;
          targetQ.y = q.y;
          targetQ.z = q.z;
          targetQ.w = q.w;
          const boneCh = NORMALIZED_BONE_CHANNELS[i]!;
          if (switched[boneCh] || (seatedLegFallbackSwitched && i >= 12)) {
            bank.triggerBone(i, targetQ, inertializeBlendSec);
          }
          bank.stepBone(i, dt, targetQ, outQ);
          node.quaternion.set(outQ.x, outQ.y, outQ.z, outQ.w);
        }

        // One-shot auto-return per channel (releases arbiter lock cleanly before clip ends)
        for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
          const ch = SKELETAL_CHANNELS[i]!;
          const rem = multiMixer.getChannelOneShotRemainingSec(ch);
          const activeKey = multiMixer.getChannelActiveKey(ch);
          if (
            rem !== null &&
            rem <= ONESHOT_EARLY_RETURN_SEC &&
            activeKey !== null &&
            activeKey !== baseClipKey &&
            !(stageMotion?.active && stageMotion.clipName === activeKey)
          ) {
            bridge.runtime.choreography.notifyChannelClipFinished(
              activeKey as ChoreographyMotionSlot,
              loc.posture,
            );
            if (bridge.inputs.baseMotion && bridge.inputs.baseMotion === activeKey) {
              bridge.inputs.baseMotion = 'idle';
              bridge.onOneShotMotionComplete?.();
            }
          }
        }

        // Embodied posture overlay + BEAT 83% non-semantic co-speech prosody beats
        // Zero `lipSyncAmplitude` here because CoSpeechBeatEngine owns speaking head nods,
        // preventing double-nod stacking while speaking.
        const overlayIn = postureOverlayInputRef.current;
        overlayIn.elapsedSec = frame.elapsedSec;
        overlayIn.breathingPhase = frame.breathing.phase;
        overlayIn.chestLift = frame.breathing.chestLift;
        overlayIn.shoulderLift = frame.breathing.shoulderLift;
        overlayIn.headYaw = frame.gaze.headYaw;
        overlayIn.headPitch = frame.gaze.headPitch;
        overlayIn.eyeYaw = frame.gaze.eyeYaw;
        overlayIn.torsoYaw = frame.gaze.torsoYaw;
        overlayIn.lipSyncAmplitude = 0;
        overlayIn.choreoHeadRollRad =
          frame.choreography.headRollRad + frame.choreography.anticipationHeadRollRad;
        overlayIn.choreoHeadPitchOffsetRad =
          frame.choreography.headPitchOffsetRad + frame.choreography.anticipationHeadPitchRad;
        overlayIn.isIdleClip = torsoKey === 'idle' || torsoKey === 'sit_idle';
        overlayIn.isSeated = lowerKey === 'sit_idle' || lowerKey === 'typing_desk';
        overlayIn.headExplicitlyLocked = embodiment.channels.headGaze.isExplicitLock;

        const overlayOut = postureOverlayOutRef.current;
        computeEmbodiedPostureOverlayInPlace(overlayIn, overlayOut);

        smoothedHeadRollRef.current = damp(
          smoothedHeadRollRef.current,
          overlayOut.targetHeadRollRad,
          10,
          dt,
        );
        smoothedHeadPitchOffsetRef.current = damp(
          smoothedHeadPitchOffsetRef.current,
          overlayOut.targetHeadPitchOffsetRad,
          10,
          dt,
        );

        const beatIn = beatInputRef.current;
        beatIn.elapsedSec = frame.elapsedSec;
        beatIn.isSpeaking = frame.activeLipSyncSource !== 'idle' || frame.lipSyncAmplitude > 0.03;
        beatIn.lipSyncAmplitude = frame.lipSyncAmplitude;
        beatIn.arousal = bridge.inputs.arousal;
        beatIn.beatMode = embodiment.beatMode;
        beatIn.torsoOwnedByExplicitClip = embodiment.channels.torsoSpine.isExplicitLock;
        beatIn.leftArmOwnedByExplicitClip = embodiment.channels.leftArm.isExplicitLock;
        beatIn.rightArmOwnedByExplicitClip = embodiment.channels.rightArm.isExplicitLock;
        beatIn.headOwnedByExplicitClip =
          embodiment.channels.headGaze.isExplicitLock ||
          frame.choreography.gestureOverride === 'nod';

        const beatOut = beatOutRef.current;
        coSpeechBeatRef.current.step(dt, beatIn, beatOut);

        const spineNode = cachedBones.nodes[1];
        const chestNode = cachedBones.nodes[2];
        const upperChestNode = cachedBones.nodes[3];
        const neckNode = cachedBones.nodes[4];
        const headNode = cachedBones.nodes[5];
        const leftShoulderNode = cachedBones.nodes[6];
        const rightShoulderNode = cachedBones.nodes[7];
        const leftUpperArmNode = cachedBones.nodes[8];
        const rightUpperArmNode = cachedBones.nodes[9];
        const leftLowerArmNode = cachedBones.nodes[10];
        const rightLowerArmNode = cachedBones.nodes[11];

        if (spineNode) {
          if (overlayOut.spinePitch !== 0) {
            spineNode.rotation.x = clamp(spineNode.rotation.x + overlayOut.spinePitch, -0.35, 0.35);
          }
          if (overlayOut.spineYaw !== 0) {
            spineNode.rotation.y = clamp(spineNode.rotation.y + overlayOut.spineYaw, -0.35, 0.35);
          }
          if (overlayOut.spineRoll !== 0) {
            spineNode.rotation.z = clamp(spineNode.rotation.z + overlayOut.spineRoll, -0.25, 0.25);
          }
        }
        if (chestNode) {
          const chestAddX = overlayOut.chestPitch + beatOut.chestPitchRad;
          const chestAddY = overlayOut.chestYaw + beatOut.chestYawRad;
          if (chestAddX !== 0) {
            chestNode.rotation.x = clamp(chestNode.rotation.x + chestAddX, -0.4, 0.4);
          }
          if (chestAddY !== 0) {
            chestNode.rotation.y = clamp(chestNode.rotation.y + chestAddY, -0.35, 0.35);
          }
          if (overlayOut.chestRoll !== 0) {
            chestNode.rotation.z = clamp(chestNode.rotation.z + overlayOut.chestRoll, -0.25, 0.25);
          }
        }
        if (upperChestNode && overlayOut.upperChestPitch !== 0) {
          upperChestNode.rotation.x = clamp(
            upperChestNode.rotation.x + overlayOut.upperChestPitch,
            -0.4,
            0.4,
          );
        }
        if (leftShoulderNode) {
          const addL = overlayOut.leftShoulderRoll + beatOut.leftShoulderRollRad;
          if (addL !== 0) {
            leftShoulderNode.rotation.z = clamp(leftShoulderNode.rotation.z + addL, -0.35, 0.35);
          }
        }
        if (rightShoulderNode) {
          const addR = overlayOut.rightShoulderRoll + beatOut.rightShoulderRollRad;
          if (addR !== 0) {
            rightShoulderNode.rotation.z = clamp(rightShoulderNode.rotation.z + addR, -0.35, 0.35);
          }
        }
        if (leftUpperArmNode && beatOut.leftUpperArmPitchRad !== 0) {
          leftUpperArmNode.rotation.x = clamp(
            leftUpperArmNode.rotation.x + beatOut.leftUpperArmPitchRad,
            -0.65,
            0.85,
          );
        }
        if (leftLowerArmNode && beatOut.leftLowerArmBendRad !== 0) {
          leftLowerArmNode.rotation.y = clamp(
            leftLowerArmNode.rotation.y + beatOut.leftLowerArmBendRad,
            -1.75,
            0.08,
          );
        }
        if (rightUpperArmNode && beatOut.rightUpperArmPitchRad !== 0) {
          rightUpperArmNode.rotation.x = clamp(
            rightUpperArmNode.rotation.x + beatOut.rightUpperArmPitchRad,
            -0.65,
            0.85,
          );
        }
        if (rightLowerArmNode && beatOut.rightLowerArmBendRad !== 0) {
          rightLowerArmNode.rotation.y = clamp(
            rightLowerArmNode.rotation.y + beatOut.rightLowerArmBendRad,
            -0.08,
            1.75,
          );
        }
        if (neckNode) {
          const neckAddY = frame.gaze.headYaw * 0.22;
          const neckAddX =
            frame.gaze.headPitch * 0.2 +
            smoothedHeadPitchOffsetRef.current * 0.25 +
            beatOut.headNodRad * 0.35 +
            outfitNodRad * 0.45;
          const neckAddZ =
            smoothedHeadRollRef.current * 0.35 +
            beatOut.headTiltRad * 0.35 +
            outfitSwayRad * 0.45;
          if (neckAddY !== 0) {
            neckNode.rotation.y = clamp(neckNode.rotation.y + neckAddY, -0.45, 0.45);
          }
          if (neckAddX !== 0) {
            neckNode.rotation.x = clamp(neckNode.rotation.x + neckAddX, -0.42, 0.52);
          }
          if (neckAddZ !== 0) {
            neckNode.rotation.z = clamp(neckNode.rotation.z + neckAddZ, -0.32, 0.32);
          }
        }
        if (headNode) {
          const headAddY = frame.gaze.headYaw * 0.4;
          const headAddX =
            frame.gaze.headPitch * 0.35 +
            smoothedHeadPitchOffsetRef.current * 0.75 +
            beatOut.headNodRad * 0.65 +
            outfitNodRad * 0.55;
          const headAddZ =
            smoothedHeadRollRef.current * 0.65 +
            beatOut.headTiltRad * 0.65 +
            outfitSwayRad * 0.55;
          if (headAddY !== 0) {
            headNode.rotation.y = clamp(headNode.rotation.y + headAddY, -0.65, 0.65);
          }
          if (headAddX !== 0) {
            headNode.rotation.x = clamp(headNode.rotation.x + headAddX, -0.45, 0.45);
          }
          if (headAddZ !== 0) {
            headNode.rotation.z = clamp(headNode.rotation.z + headAddZ, -0.36, 0.36);
          }
        }

        // Apply procedural GestureEngine deltas (camera reflexes, pokes, non-VRMA gestures)
        // selectively onto unlocked upper-body bones so explicit VRMA locks are never overwritten.
        for (let i = 1; i <= 11; i++) {
          const node = cachedBones.nodes[i];
          if (!node) continue;
          const boneName = NORMALIZED_BONE_NAMES[i]!;
          const ch = NORMALIZED_BONE_TO_CHANNEL[boneName];
          const channelView = embodiment.channels[ch];
          const activeClip = multiMixer.getChannelActiveKey(ch);
          // If an optional explicit clip is unavailable, the mixer may be running
          // the baseline fallback. Keep the procedural poke visible on that channel.
          if (channelView.isExplicitLock && activeClip === channelView.clip) continue;
          const delta = frame.gestureDeltas[boneName];
          if (delta.x === 0 && delta.y === 0 && delta.z === 0) continue;
          const lim = BONE_LIMITS[boneName];
          node.rotation.x = clamp(node.rotation.x + delta.x, lim.minX, lim.maxX);
          node.rotation.y = clamp(node.rotation.y + delta.y, lim.minY, lim.maxY);
          node.rotation.z = clamp(node.rotation.z + delta.z, lim.minZ, lim.maxZ);
        }

        // Clamp wrist rotations to anatomical human comfort range (~±32° flex, ±25° yaw, ±30° roll)
        // so retargeted clips (e.g. shoulder_shrug / small_fist_pump / facepalm_sigh) never bend wrists >90°.
        const humanoidForWrists = asset.vrm.humanoid;
        if (humanoidForWrists) {
          const lHand = humanoidForWrists.getNormalizedBoneNode('leftHand');
          if (lHand) {
            lHand.rotation.x = clamp(lHand.rotation.x, -0.56, 0.56);
            lHand.rotation.y = clamp(lHand.rotation.y, -0.44, 0.44);
            lHand.rotation.z = clamp(lHand.rotation.z, -0.52, 0.52);
          }
          const rHand = humanoidForWrists.getNormalizedBoneNode('rightHand');
          if (rHand) {
            rHand.rotation.x = clamp(rHand.rotation.x, -0.56, 0.56);
            rHand.rotation.y = clamp(rHand.rotation.y, -0.44, 0.44);
            rHand.rotation.z = clamp(rHand.rotation.z, -0.52, 0.52);
          }
        }

        // Record final displayed bone quaternions for next frame's C1 velocity-continuous inertialization
        for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
          const node = cachedBones.nodes[i];
          if (!node) continue;
          const q = node.quaternion;
          outQ.x = q.x;
          outQ.y = q.y;
          outQ.z = q.z;
          outQ.w = q.w;
          bank.recordDisplayedBone(i, outQ);
        }
        bank.commitFrameDt(dt);
        profiler.endSubsystem('compositor');
      }
    } else {
      profiler.beginSubsystem('compositor');
      const justSwitchedToProcedural = wasUsingMultiMixerRef.current;
      wasUsingMultiMixerRef.current = false;
      wasSeatedLegFallbackRef.current = false;
      if (multiMixer && multiMixer.isAnyRunning()) {
        multiMixer.stopAll();
      }
      // Drive VRM Normalized Bones from Layer 1 procedural fallback through the
      // inertializer bank so clip <-> procedural transitions never snap.
      const bank = inertializerBankRef.current;
      const targetQ = tempTargetQuatRef.current;
      const outQ = tempOutQuatRef.current;
      for (let i = 0; i < NORMALIZED_BONE_NAMES.length; i++) {
        const node = cachedBones.nodes[i];
        if (!node) continue;
        const boneName = NORMALIZED_BONE_NAMES[i]!;
        const euler = frame.bones[boneName];
        node.rotation.set(euler.x, euler.y, euler.z);
        const q = node.quaternion;
        targetQ.x = q.x;
        targetQ.y = q.y;
        targetQ.z = q.z;
        targetQ.w = q.w;
        if (justSwitchedToProcedural) {
          bank.triggerBone(i, targetQ, inertializeBlendSec);
        }
        bank.stepBone(i, dt, targetQ, outQ);
        node.quaternion.set(outQ.x, outQ.y, outQ.z, outQ.w);
        bank.recordDisplayedBone(i, outQ);
      }
      bank.commitFrameDt(dt);
      profiler.endSubsystem('compositor');
    }

    // 2b. Body capability overlays. Additive and reversible on normalized bones,
    // preserving explicit intent vs achieved residuals in `bodyCapabilityReportRef`.
    profiler.beginSubsystem('compositor');
    snapshotBoneQuats(cachedBones.nodes, BODY_OVERLAY_BONE_INDICES, savedBodyOverlayQuatsRef.current);
    const caps = DEFAULT_NEEKO_V3_CAPABILITIES;
    const capReport = bodyCapabilityReportRef.current;
    beginBodyCapabilityFrame(capReport);
    const secondary = secondaryMotionFrameRef.current;
    stepSecondaryMotion(secondaryMotionStateRef.current, {
      dt,
      isMoving: loc.isMoving,
      speedMps: loc.speedMps,
    }, secondary);
    const hipsOverlay = cachedBones.nodes[0];
    const spineOverlay = cachedBones.nodes[1];
    const chestOverlay = cachedBones.nodes[2];
    const leftShoulderOverlay = cachedBones.nodes[6];
    const rightShoulderOverlay = cachedBones.nodes[7];
    const leftArmOverlay = cachedBones.nodes[8];
    const rightArmOverlay = cachedBones.nodes[9];
    if (hipsOverlay) {
      hipsOverlay.rotation.z = applyRangeCapabilityLimit(
        hipsOverlay.rotation.z + secondary.hipsRoll,
        caps.hipsRoll,
        capReport.hipsRoll,
        capReport,
      );
    } else {
      recordMissingBoneCapability(secondary.hipsRoll, capReport.hipsRoll, capReport);
    }
    if (spineOverlay) {
      spineOverlay.rotation.z = applyRangeCapabilityLimit(
        spineOverlay.rotation.z + secondary.spineRoll,
        caps.spineRoll,
        capReport.spineRoll,
        capReport,
      );
      spineOverlay.rotation.x += secondary.spinePitch;
    } else {
      recordMissingBoneCapability(secondary.spineRoll, capReport.spineRoll, capReport);
    }
    if (chestOverlay) {
      chestOverlay.rotation.z = applyRangeCapabilityLimit(
        chestOverlay.rotation.z + secondary.chestRoll,
        caps.chestRoll,
        capReport.chestRoll,
        capReport,
      );
      chestOverlay.rotation.x += secondary.chestPitch;
    } else {
      recordMissingBoneCapability(secondary.chestRoll, capReport.chestRoll, capReport);
    }
    if (leftShoulderOverlay) {
      leftShoulderOverlay.rotation.z = applyRangeCapabilityLimit(
        leftShoulderOverlay.rotation.z + secondary.leftShoulderRoll,
        caps.shoulderRoll,
        capReport.leftShoulderRoll,
        capReport,
      );
    } else {
      recordMissingBoneCapability(secondary.leftShoulderRoll, capReport.leftShoulderRoll, capReport);
    }
    if (rightShoulderOverlay) {
      rightShoulderOverlay.rotation.z = applyRangeCapabilityLimit(
        rightShoulderOverlay.rotation.z + secondary.rightShoulderRoll,
        caps.shoulderRoll,
        capReport.rightShoulderRoll,
        capReport,
      );
    } else {
      recordMissingBoneCapability(secondary.rightShoulderRoll, capReport.rightShoulderRoll, capReport);
    }
    if (leftArmOverlay) {
      leftArmOverlay.rotation.x = applyRangeCapabilityLimit(
        leftArmOverlay.rotation.x + secondary.leftArmSwing,
        caps.armSwing,
        capReport.leftArmSwing,
        capReport,
      );
    } else {
      recordMissingBoneCapability(secondary.leftArmSwing, capReport.leftArmSwing, capReport);
    }
    if (rightArmOverlay) {
      rightArmOverlay.rotation.x = applyRangeCapabilityLimit(
        rightArmOverlay.rotation.x + secondary.rightArmSwing,
        caps.armSwing,
        capReport.rightArmSwing,
        capReport,
      );
    } else {
      recordMissingBoneCapability(secondary.rightArmSwing, capReport.rightArmSwing, capReport);
    }
    if (cachedBones.tailNode) {
      savedTailQuatRef.current.copy(cachedBones.tailNode.quaternion);
      cachedBones.tailNode.rotation.z = applyRangeCapabilityLimit(
        cachedBones.tailNode.rotation.z + secondary.tailRoll,
        caps.tailRoll,
        capReport.tailMotion,
        capReport,
      );
      cachedBones.tailNode.rotation.y = clamp(
        cachedBones.tailNode.rotation.y + secondary.tailYaw,
        caps.tailYaw.min,
        caps.tailYaw.max,
      );
      hasTailOverlayAppliedRef.current = true;
    } else {
      recordMissingBoneCapability(secondary.tailRoll, capReport.tailMotion, capReport);
    }

    const handMotion = frame.choreography.motionSlot ?? bridge.inputs.baseMotion ?? frame.activity.recommendedMotion;
    const handPose = handPoseFrameRef.current;
    stepHandPoseWithCapabilities(
      handPoseStateRef.current,
      {
        dt,
        intent: resolveHandPoseIntent(handMotion, loc.isMoving),
        arousal: bridge.inputs.arousal,
      },
      caps,
      handPose,
      capReport,
    );
    const handOffset = handOffsetScratchRef.current;
    for (let i = 0; i < cachedBones.handBindings.length; i++) {
      const binding = cachedBones.handBindings[i]!;
      for (let j = 0; j < binding.allNodes.length; j++) {
        const node = binding.allNodes[j];
        if (node) {
          const saved = savedHandQuatsRef.current[i * 15 + j];
          if (saved) saved.copy(node.quaternion);
        }
      }
      for (let fingerIndex = 0; fingerIndex < binding.fingers.length; fingerIndex++) {
        const finger = binding.fingers[fingerIndex]!;
        for (let jointIndex = 0; jointIndex < finger.length; jointIndex++) {
          const node = finger[jointIndex];
          if (!node) continue;
          getHandBoneOffsets(handPose, binding.sign, fingerIndex, jointIndex, handOffset);
          node.rotation.x += handOffset.x;
          node.rotation.y += handOffset.y;
          node.rotation.z += handOffset.z;
        }
      }
      for (let j = 0; j < binding.thumbNodes.length; j++) {
        const node = binding.thumbNodes[j];
        if (!node) continue;
        getThumbBoneOffsets(
          handPose,
          binding.sign,
          j === 0 ? 'metacarpal' : j === 1 ? 'proximal' : 'distal',
          handOffset,
        );
        node.rotation.x += handOffset.x;
        node.rotation.y += handOffset.y;
        node.rotation.z += handOffset.z;
      }
    }
    hasBodyOverlayAppliedRef.current = true;
    profiler.endSubsystem('compositor');

    // 3. Smooth-damped expressions (~0.20s lerp/damp), comic VFX easeOutBack, and lip-sync visemes
    profiler.beginSubsystem('expressions');
    const exprManager = vrm.expressionManager;
    const headVfxWeights = headVfxWeightsRef.current;
    headVfxWeights.vfx_anger = 0;
    headVfxWeights.vfx_question = 0;
    headVfxWeights.vfx_bulb = 0;

    if (exprManager) {
      const vfx = bridge.inputs.vfxOverride;
      const activeEyeVfx = frame.choreography.eyeVfx ?? vfx?.eye ?? null;
      const smoothedEyes = smoothedEyeVfxRef.current;
      for (let i = 0; i < VFX_EYE_EXPRESSIONS.length; i++) {
        const eyeKey = VFX_EYE_EXPRESSIONS[i]!;
        const vrmKey =
          asset.expressionBindings.eyeVfx[eyeKey] ??
          (exprManager.getExpression(eyeKey) ? eyeKey : null);
        if (!vrmKey) continue;
        const target = activeEyeVfx === eyeKey ? 1 : 0;
        smoothedEyes[eyeKey] = dt > 0 ? damp(smoothedEyes[eyeKey], target, 14, dt) : target;
        if (smoothedEyes[eyeKey] < 0.002 && target === 0) smoothedEyes[eyeKey] = 0;
        exprManager.setValue(vrmKey, smoothedEyes[eyeKey]);
      }

      const synth = synthWeightsRef.current;
      synthesizeVrmWeightsInPlace(
        frame.expressions,
        frame.visemes,
        frame.lipSyncAmplitude,
        asset.expressionBindings,
        synth,
        dt,
        smoothedEyes,
      );
      applyOverrideBlinkGuardInPlace(synth, asset.expressionBindings, smoothedEyes, true);

      const smoothedCh = smoothedChannelsRef.current;
      let choreoSuppressesBaseline =
        (frame.choreography.hasExpressionOverride &&
          (frame.choreography.expressionOverrides.angry > 0.15 ||
            frame.choreography.expressionOverrides.sad > 0.15 ||
            frame.choreography.expressionOverrides.surprised > 0.15 ||
            frame.choreography.expressionOverrides.pout > 0.15 ||
            frame.choreography.expressionOverrides.smirk > 0.15 ||
            frame.choreography.expressionOverrides.happy > 0.3 ||
            frame.choreography.expressionOverrides.relaxed > 0.3)) ||
        vfx?.forceBlushPout === true;
      if (!choreoSuppressesBaseline && frame.choreography.hasExpressionOverride) {
        for (let i = 0; i < EXPRESSION_CHANNELS.length; i++) {
          const ch = EXPRESSION_CHANNELS[i]!;
          const w = frame.choreography.expressionOverrides[ch];
          if (w > 0.15) {
            choreoSuppressesBaseline = true;
            break;
          }
        }
      }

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

        if (ch === 'blink' || ch === 'blinkLeft' || ch === 'blinkRight') {
          smoothedCh[ch] = target;
        } else {
          smoothedCh[ch] = damp(smoothedCh[ch], target, 14, dt);
          if (smoothedCh[ch] < 0.002 && target === 0) smoothedCh[ch] = 0;
        }
        exprManager.setValue(vrmKey, smoothedCh[ch]);
      }

      const activeHeadVfx = frame.choreography.headVfx ?? vfx?.head ?? null;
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

        const vrmKey =
          asset.expressionBindings.headVfx[headKey] ??
          (exprManager.getExpression(headKey) ? headKey : null);
        if (vrmKey) {
          exprManager.setValue(vrmKey, clamp(headVfxWeights[headKey], 0, 1));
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
    profiler.endSubsystem('expressions');

    // 3b. InternBadge emissive pulse across shared Accessory Emission Mask & badge materials
    let badgeIntensity = 1.42;
    if (frame.choreography.waitingForTts || frame.choreography.badgeState !== 'idle') {
      badgeIntensity =
        frame.choreography.badgeState === 'eureka'
          ? 1.85 + 0.45 * Math.sin(frame.elapsedSec * 11.5)
          : frame.choreography.badgeEmissiveIntensity;
    } else if (
      bridge.inputs.badgeThinkingPulse === true ||
      bridge.inputs.ambientState?.activeTool?.status === 'running'
    ) {
      badgeIntensity = 1.55 + 0.55 * Math.sin(frame.elapsedSec * 4.2);
    }
    if (asset.accessoryEmissiveMaterial) {
      asset.accessoryEmissiveMaterial.emissiveIntensity = badgeIntensity;
    }
    for (let i = 0; i < accessoryBindings.badgeMaterials.length; i++) {
      accessoryBindings.badgeMaterials[i]!.emissiveIntensity = badgeIntensity;
    }

    // 4. Drive VRM eye LookAt in degrees + cat-ear/ahoge & highlight saccade micro-jiggle
    profiler.beginSubsystem('lookAt');
    if (vrm.lookAt) {
      vrm.lookAt.yaw = frame.gaze.eyeYaw * RAD_TO_DEG;
      // Gaze targets are positive up. three-vrm turns the eyes down for positive pitch.
      vrm.lookAt.pitch = -frame.gaze.eyePitch * RAD_TO_DEG;
    }
    if (cachedBones.leftCatEar) {
      const b = cachedBones.leftCatEar;
      b.node.rotation.set(
        b.restX + frame.catEar.leftEar.x,
        b.restY + frame.catEar.leftEar.y,
        b.restZ + frame.catEar.leftEar.z,
      );
    }
    if (cachedBones.rightCatEar) {
      const b = cachedBones.rightCatEar;
      b.node.rotation.set(
        b.restX + frame.catEar.rightEar.x,
        b.restY + frame.catEar.rightEar.y,
        b.restZ + frame.catEar.rightEar.z,
      );
    }
    if (cachedBones.ahoge) {
      const b = cachedBones.ahoge;
      b.node.rotation.set(
        b.restX + frame.catEar.ahoge.x,
        b.restY + frame.catEar.ahoge.y,
        b.restZ + frame.catEar.ahoge.z,
      );
    }
    if (cachedBones.earCuff) {
      const b = cachedBones.earCuff;
      b.node.rotation.set(
        b.restX + frame.catEar.earCuff.x,
        b.restY + frame.catEar.earCuff.y,
        b.restZ + frame.catEar.earCuff.z,
      );
    }
    for (let i = 0; i < cachedBones.highlightMaps.length; i++) {
      const hm = cachedBones.highlightMaps[i]!;
      hm.map.offset.set(
        hm.restX + frame.catEar.highlightUvOffsetX,
        hm.restY + frame.catEar.highlightUvOffsetY,
      );
    }
    const qa = bridge.lookDevQa;
    if (
      asset.desktopCelHandles.length > 0 ||
      (asset.eyeShaderHandles?.length ?? 0) > 0 ||
      asset.browThroughHandle !== null ||
      (asset.faceSdfHandles.length > 0 && cachedBones.headTrackingNode)
    ) {
      const keyLightDir = sdfLightDirScratchRef.current.copy(bridge.roomLight.key);
      keyLightDir.y -= 1.45;
      keyLightDir.normalize();
      if (asset.desktopCelHandles.length > 0) {
        syncDesktopCelLighting(asset.desktopCelHandles, keyLightDir, cachedBones.headTrackingNode);
      }
      if (asset.eyeShaderHandles && asset.eyeShaderHandles.length > 0) {
        syncEyeShaderLighting(asset.eyeShaderHandles, keyLightDir);
        syncEyeShaderTime(asset.eyeShaderHandles, frame.elapsedSec);
      }
      if (asset.browThroughHandle) {
        asset.browThroughHandle.syncLightDirection(
          keyLightDir,
          cachedBones.headTrackingNode ?? vrm.scene,
        );
      }
      if (asset.faceSdfHandles.length > 0 && cachedBones.headTrackingNode) {
        const isG7 = bridge.renderingProfileId === 'g7_anime';
        const isG4 = bridge.renderingProfileId === 'g4_anime';
        const g7Sdf = NEEKO_G7_ANIME_PROFILE.materialRules.celExtension.faceSdf;
        const sdfStrength = qa.faceSdfEnabled ? (isG7 ? g7Sdf.shadowStrength : 0.85) : 0;
        const faceShadowMaskStrength = qa.faceSdfEnabled
          ? isG7
            ? (g7Sdf.maskStrength ?? 0.42)
            : isG4
              ? 0.7
              : 0
          : 0;
        const bangShadowStrength = qa.faceSdfEnabled
          ? isG7
            ? (g7Sdf.bangShadowStrength ?? 0.38)
            : isG4
              ? 0.42
              : 0
          : 0;
        const horizontalProj = isG7 ? 1 : 0;
        for (let i = 0; i < asset.faceSdfHandles.length; i++) {
          const handle = asset.faceSdfHandles[i]!;
          syncFaceSdfFromHeadObject(handle, cachedBones.headTrackingNode, keyLightDir);
          handle.uniforms.uSdfShadowStrength.value = sdfStrength;
          handle.uniforms.uSdfSoftness.value = qa.faceSdfSoftness;
          handle.uniforms.uSdfSssIntensity.value = qa.faceSdfSssIntensity;
          handle.uniforms.uFaceShadowMaskStrength.value = faceShadowMaskStrength;
          handle.uniforms.uBangShadowStrength.value = bangShadowStrength;
          handle.uniforms.uSdfHorizontalProj.value = horizontalProj;
        }
      }
    }
    profiler.endSubsystem('lookAt');

    // 5. Non-destructive MToon shader tuning + LookDev QA viewMode / shadow mask overrides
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
    profiler.beginSubsystem('springBones');
    vrm.update(dt);
    profiler.endSubsystem('springBones');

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

    // The ear pivot is under the hair. Place each hit sphere halfway to the moving tip.
    const temp = tempWorldPosRef.current;
    const earOffset = asset.metrics.height * 0.041;
    if (leftEarProxyRef.current && cachedBones.leftCatEar) {
      temp.set(-0.018, earOffset, 0);
      leftEarProxyRef.current.position.copy(cachedBones.leftCatEar.node.localToWorld(temp));
    }
    if (rightEarProxyRef.current && cachedBones.rightCatEar) {
      temp.set(0.018, earOffset, 0);
      rightEarProxyRef.current.position.copy(cachedBones.rightCatEar.node.localToWorld(temp));
    }
    // Reuse the burst buffer and follow the moving ear in the avatar's local space.
    const light = bridge.roomLight;
    const ear = light.touchSide > 0 ? leftEarProxyRef.current : rightEarProxyRef.current;
    if (light.touchSide && light.touchAge < .85 && light.strength > 0 && ear &&
        rootRef.current && sparklePointsRef.current && outfitBurstRemainingRef.current <= 0) {
      rootRef.current.worldToLocal(temp.copy(ear.position));
      const u = light.touchAge / .85;
      const { positions, angles, posAttr, material } = sparkleResources;
      sparklePointsRef.current.visible = true;
      material.size = .028;
      material.opacity = Math.sin(Math.PI * u) * light.strength;
      for (let i = 0; i < SPARKLE_COUNT; i++) {
        const a = angles[i]! + u * 1.8;
        const radius = (.025 + .095 * u) * (.55 + (i % 5) * .14);
        positions[i * 3] = temp.x + Math.cos(a) * radius;
        positions[i * 3 + 1] = temp.y + u * .095 + Math.sin(a) * radius;
        positions[i * 3 + 2] = temp.z + .035 * Math.sin(i * 2.4);
      }
      posAttr.needsUpdate = true;
    }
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
    profiler.endFrame();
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
      {cachedBones.leftCatEar && (
        <mesh ref={leftEarProxyRef} name="ear-hit-left">
          <sphereGeometry args={[headRadius * 0.4, 8, 8]} />
          <meshBasicMaterial visible={false} />
        </mesh>
      )}
      {cachedBones.rightCatEar && (
        <mesh ref={rightEarProxyRef} name="ear-hit-right">
          <sphereGeometry args={[headRadius * 0.4, 8, 8]} />
          <meshBasicMaterial visible={false} />
        </mesh>
      )}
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
