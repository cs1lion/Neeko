import { SKELETAL_CHANNELS, type SkeletalChannel } from '@neeko/protocol';
import { calmIdleVrmAnimation } from '@neeko/vrm-adapter/calm-idle';
import type { VRM } from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
} from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BaseMotionSlot, NormalizedBoneName } from '../engine/types.js';
import { hasGlbMagicHeader } from './vrm-loader.js';

export { hasGlbMagicHeader } from './vrm-loader.js';

export interface VrmaManifestEntry {
  readonly url: string;
  readonly loop: boolean;
  readonly optional?: boolean;
}

export interface VrmaManifest {
  readonly version: number;
  readonly slots: Partial<Record<BaseMotionSlot, VrmaManifestEntry>>;
  readonly stagePerformances: readonly string[];
}

export interface LoadedVrmaLibrary {
  readonly animations: ReadonlyMap<string, VRMAnimation>;
  readonly loopByKey: ReadonlyMap<string, boolean>;
}

/**
 * Canonical mapping from the 18 runtime normalized bones to the 5 disjoint skeletal channels.
 */
export const NORMALIZED_BONE_TO_CHANNEL: Readonly<Record<NormalizedBoneName, SkeletalChannel>> = {
  hips: 'lowerBody',
  spine: 'torsoSpine',
  chest: 'torsoSpine',
  upperChest: 'torsoSpine',
  neck: 'headGaze',
  head: 'headGaze',
  leftShoulder: 'leftArm',
  rightShoulder: 'rightArm',
  leftUpperArm: 'leftArm',
  rightUpperArm: 'rightArm',
  leftLowerArm: 'leftArm',
  rightLowerArm: 'rightArm',
  leftUpperLeg: 'lowerBody',
  rightUpperLeg: 'lowerBody',
  leftLowerLeg: 'lowerBody',
  rightLowerLeg: 'lowerBody',
  leftFoot: 'lowerBody',
  rightFoot: 'lowerBody',
};

const LOWER_BODY_VRM_BONES = [
  'hips',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
  'leftToes',
  'rightToes',
] as const;

const TORSO_SPINE_VRM_BONES = ['spine', 'chest', 'upperChest'] as const;

const LEFT_ARM_VRM_BONES = [
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'leftThumbMetacarpal',
  'leftThumbProximal',
  'leftThumbDistal',
  'leftIndexProximal',
  'leftIndexIntermediate',
  'leftIndexDistal',
  'leftMiddleProximal',
  'leftMiddleIntermediate',
  'leftMiddleDistal',
  'leftRingProximal',
  'leftRingIntermediate',
  'leftRingDistal',
  'leftLittleProximal',
  'leftLittleIntermediate',
  'leftLittleDistal',
] as const;

const RIGHT_ARM_VRM_BONES = [
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'rightThumbMetacarpal',
  'rightThumbProximal',
  'rightThumbDistal',
  'rightIndexProximal',
  'rightIndexIntermediate',
  'rightIndexDistal',
  'rightMiddleProximal',
  'rightMiddleIntermediate',
  'rightMiddleDistal',
  'rightRingProximal',
  'rightRingIntermediate',
  'rightRingDistal',
  'rightLittleProximal',
  'rightLittleIntermediate',
  'rightLittleDistal',
] as const;

const HEAD_GAZE_VRM_BONES = ['neck', 'head'] as const;

export function parseVrmaManifest(raw: unknown): VrmaManifest {
  if (typeof raw !== 'object' || raw === null) {
    return { version: 1, slots: {}, stagePerformances: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawSlots =
    typeof obj.slots === 'object' && obj.slots !== null
      ? (obj.slots as Record<string, unknown>)
      : {};
  const slots: Partial<Record<BaseMotionSlot, VrmaManifestEntry>> = {};

  const allowedKeys: readonly BaseMotionSlot[] = [
    'idle',
    'walk',
    'sit_idle',
    'wave',
    'stretch',
    'hands_on_hips',
    'trip_recover',
    'peek',
    'thinking_chin',
    'typing_desk',
    'adjust_glasses',
    'shy_fidget',
    'cheer_jump',
    'sleepy_nod',
    'head_pat_happy',
    'cheek_poke_shy',
    'eureka_point',
    'cat_ear_pose',
    'look_away_shy',
    'arms_cross_pout',
    'facepalm_sigh',
    'lean_forward_curious',
    'nod_fast_twice',
    'shoulder_shrug',
    'cover_mouth_laugh',
    'rub_eye_sleepy',
    'head_tilt_confused',
    'small_fist_pump',
    'wave_dismissive',
    'hand_on_chest',
    'idle_relaxed_shift',
    'sit_chin_rest',
    'hair_tuck_shy',
    'stretch_desk',
    'drink_sip',
    'sigh_relax',
    'listen_head_tilt',
    'read_note_nod',
    'tilt_head_curious',
    'stage_perform',
  ];
  for (const key of allowedKeys) {
    const item = rawSlots[key];
    if (typeof item === 'object' && item !== null) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.url === 'string' && rec.url.trim().length > 0) {
        slots[key] = {
          url: rec.url.trim(),
          loop: typeof rec.loop === 'boolean' ? rec.loop : true,
          optional: typeof rec.optional === 'boolean' ? rec.optional : true,
        };
      }
    }
  }

  const stagePerformances = Array.isArray(obj.stagePerformances)
    ? obj.stagePerformances.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];

  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    slots,
    stagePerformances,
  };
}

function createVrmaGltfLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  return loader;
}

async function fetchAndParseVrmaUrl(url: string): Promise<VRMAnimation | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    if (!hasGlbMagicHeader(buffer)) {
      return null;
    }

    const blobUrl = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
    try {
      const loader = createVrmaGltfLoader();
      const gltf = await loader.loadAsync(blobUrl);
      const list = (gltf.userData as { vrmAnimations?: VRMAnimation[] }).vrmAnimations;
      return list?.[0] ?? null;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  } catch {
    return null;
  }
}

const CORE_VRMA_SLOTS: ReadonlySet<string> = new Set(['idle', 'sit_idle', 'walk']);

/**
 * Progressive VRMA loader: fetches the 3 core locomotion clips (`idle`, `sit_idle`, `walk`,
 * ~360 KB total) first and invokes `onCoreReady` immediately so the VRM avatar renders with
 * full locomotion without waiting for ~4.4 MB of optional gestures and stage dances.
 */
export async function loadVrmaLibraryProgressive(
  manifestUrl = '/animations/manifest.json',
  onCoreReady?: (coreLibrary: LoadedVrmaLibrary) => void,
): Promise<LoadedVrmaLibrary> {
  const animations = new Map<string, VRMAnimation>();
  const loopByKey = new Map<string, boolean>();

  try {
    const res = await fetch(manifestUrl);
    if (!res.ok) return { animations, loopByKey };
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('json')) return { animations, loopByKey };

    const manifest = parseVrmaManifest(await res.json());
    const entries = Object.entries(manifest.slots) as Array<[string, VrmaManifestEntry]>;
    const coreEntries = entries.filter(([slotKey]) => CORE_VRMA_SLOTS.has(slotKey));
    const deferredEntries = entries.filter(([slotKey]) => !CORE_VRMA_SLOTS.has(slotKey));

    await Promise.all(
      coreEntries.map(async ([slotKey, entry]) => {
        const anim = await fetchAndParseVrmaUrl(entry.url);
        if (anim) {
          animations.set(slotKey, slotKey === 'idle' ? calmIdleVrmAnimation(anim) : anim);
          loopByKey.set(slotKey, entry.loop);
        }
      }),
    );

    if (onCoreReady && animations.size > 0) {
      onCoreReady({
        animations: new Map(animations),
        loopByKey: new Map(loopByKey),
      });
    }

    await Promise.all([
      ...deferredEntries.map(async ([slotKey, entry]) => {
        const anim = await fetchAndParseVrmaUrl(entry.url);
        if (anim) {
          animations.set(slotKey, slotKey === 'idle' ? calmIdleVrmAnimation(anim) : anim);
          loopByKey.set(slotKey, entry.loop);
        }
      }),
      ...manifest.stagePerformances.map(async (name) => {
        const clean = name.replace(/\.vrma$/i, '');
        const anim = await fetchAndParseVrmaUrl(`/animations/${clean}.vrma`);
        if (anim) {
          animations.set(clean, anim);
          loopByKey.set(clean, true);
        }
      }),
    ]);
  } catch {
    // Graceful fallback to procedural motion track
  }

  return { animations, loopByKey };
}

/**
 * Loads `/animations/manifest.json` and resolves any present `.vrma` binary clips.
 * Missing optional slots silently resolve to absent so Layer 1 procedural fallback runs cleanly.
 */
export async function loadVrmaLibrary(
  manifestUrl = '/animations/manifest.json',
): Promise<LoadedVrmaLibrary> {
  return loadVrmaLibraryProgressive(manifestUrl);
}

/**
 * Loads and validates a user-dropped local `.vrma` animation file atomically.
 * Always revokes temporary ObjectURL in `finally`.
 */
export async function loadVrmaFromFile(file: File): Promise<{ name: string; animation: VRMAnimation }> {
  const header = await file.slice(0, 12).arrayBuffer();
  if (!hasGlbMagicHeader(header)) {
    throw new Error('该文件不是有效的 .vrma 二进制动画文件（缺少 glTF 文件头）。');
  }

  const blobUrl = URL.createObjectURL(file);
  try {
    const loader = createVrmaGltfLoader();
    const gltf = await loader.loadAsync(blobUrl);
    const list = (gltf.userData as { vrmAnimations?: VRMAnimation[] }).vrmAnimations;
    const animation = list?.[0];
    if (!animation) {
      throw new Error('文件已读取，但不包含合法的 VRMC_vrm_animation 数据。');
    }
    return {
      name: file.name.replace(/\.vrma$/i, ''),
      animation,
    };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export interface BoundVrmaMixer {
  readonly mixer: THREE.AnimationMixer;
  readonly actions: ReadonlyMap<string, THREE.AnimationAction>;
  readonly loopByKey: ReadonlyMap<string, boolean>;
  readonly durationByKey: ReadonlyMap<string, number>;
  playClip(key: string, fadeDurationSec?: number): boolean;
  update(dt: number): void;
  getActiveKey(): string | null;
  getActiveAction(): THREE.AnimationAction | null;
  isTransitioning(): boolean;
  getActiveOneShotRemainingSec(): number | null;
  dispose(): void;
}

export function bindVrmaClipsToVrm(vrm: VRM, library: LoadedVrmaLibrary): BoundVrmaMixer | null {
  if (library.animations.size === 0) return null;

  const mixer = new THREE.AnimationMixer(vrm.scene);
  const actions = new Map<string, THREE.AnimationAction>();
  const durationByKey = new Map<string, number>();

  for (const [key, anim] of library.animations.entries()) {
    const clip = createVRMAnimationClip(anim, vrm);
    const action = mixer.clipAction(clip);
    const shouldLoop = library.loopByKey.get(key) ?? true;
    action.setLoop(shouldLoop ? THREE.LoopRepeat : THREE.LoopOnce, shouldLoop ? Infinity : 1);
    action.clampWhenFinished = !shouldLoop;
    actions.set(key, action);
    durationByKey.set(key, clip.duration);
  }

  let activeKey: string | null = null;
  let fadeRemainingSec = 0;

  return {
    mixer,
    actions,
    loopByKey: library.loopByKey,
    durationByKey,
    playClip(key: string, fadeDurationSec = 0.4): boolean {
      const nextAction = actions.get(key);
      if (!nextAction) return false;
      if (activeKey === key && nextAction.isRunning()) {
        return true;
      }

      const prevAction = activeKey ? actions.get(activeKey) ?? null : null;

      // Halt any stale third action cleanly before initiating a new cross-fade
      for (const [k, act] of actions.entries()) {
        if (k !== key && act !== prevAction) {
          act.stopFading();
          act.stopWarping();
          if (act.isRunning()) {
            act.stop();
          }
        }
      }

      nextAction.stopFading();
      nextAction.stopWarping();
      nextAction.reset();
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(1);
      nextAction.setEffectiveWeight(1);

      const safeFade = Math.max(0.05, fadeDurationSec);
      if (
        prevAction &&
        prevAction !== nextAction &&
        prevAction.isRunning() &&
        prevAction.getEffectiveWeight() > 0.001
      ) {
        prevAction.stopFading();
        prevAction.stopWarping();
        prevAction.enabled = true;
        nextAction.play();
        const canWarp =
          prevAction.getClip().duration > 0.05 && nextAction.getClip().duration > 0.05;
        prevAction.crossFadeTo(nextAction, safeFade, canWarp);
        fadeRemainingSec = safeFade;
      } else if (activeKey !== null) {
        nextAction.fadeIn(safeFade).play();
        fadeRemainingSec = safeFade;
      } else {
        nextAction.play();
        fadeRemainingSec = 0;
      }

      activeKey = key;
      return true;
    },
    update(dt: number): void {
      if (dt > 0 && fadeRemainingSec > 0) {
        fadeRemainingSec = Math.max(0, fadeRemainingSec - dt);
      }
      mixer.update(dt);
    },
    getActiveKey(): string | null {
      return activeKey;
    },
    getActiveAction(): THREE.AnimationAction | null {
      return activeKey ? actions.get(activeKey) ?? null : null;
    },
    isTransitioning(): boolean {
      return fadeRemainingSec > 0;
    },
    getActiveOneShotRemainingSec(): number | null {
      if (!activeKey) return null;
      const shouldLoop = library.loopByKey.get(activeKey) ?? true;
      if (shouldLoop) return null;
      const action = actions.get(activeKey);
      const duration = durationByKey.get(activeKey) ?? action?.getClip().duration ?? 0;
      if (!action || duration <= 0) return null;
      return Math.max(0, duration - action.time);
    },
    dispose() {
      activeKey = null;
      fadeRemainingSec = 0;
      for (const action of actions.values()) {
        action.stopFading();
        action.stopWarping();
        action.stop();
      }
      mixer.stopAllAction();
    },
  };
}

export interface MultiChannelVrmaMixer {
  readonly mixers: Readonly<Record<SkeletalChannel, THREE.AnimationMixer>>;
  readonly loopByKey: ReadonlyMap<string, boolean>;
  readonly durationByKey: ReadonlyMap<string, number>;
  hasChannelClip(channel: SkeletalChannel, key: string): boolean;
  /**
   * Ensures `channel` is playing `key` (or `fallbackKey` if `key` has no tracks on `channel`).
   * A new `pokeSeq` restarts the same touch clip once. Both a restart and a clip
   * change return `'switched'` to trigger the existing inertialization blend.
   */
  playChannelClip(
    channel: SkeletalChannel,
    key: string,
    fallbackKey?: string,
    pokeSeq?: number,
  ): 'switched' | 'unchanged' | 'missing';
  setChannelTime(channel: SkeletalChannel, timeSec: number): void;
  setChannelTimeScale(channel: SkeletalChannel, timeScale: number): void;
  update(dt: number): void;
  getChannelActiveKey(channel: SkeletalChannel): string | null;
  getChannelOneShotRemainingSec(channel: SkeletalChannel): number | null;
  isChannelRunning(channel: SkeletalChannel): boolean;
  isAnyRunning(): boolean;
  stopAll(): void;
  dispose(): void;
}

function buildNodeNameToChannelMap(vrm: VRM): Map<string, SkeletalChannel> {
  const map = new Map<string, SkeletalChannel>();
  const registerBoneList = (bones: readonly string[], channel: SkeletalChannel) => {
    for (let i = 0; i < bones.length; i++) {
      const boneName = bones[i]!;
      // Always register canonical bone name for mock/test VRMs
      map.set(boneName, channel);
      const normalized = vrm.humanoid?.getNormalizedBoneNode(boneName as never);
      if (normalized?.name) {
        map.set(normalized.name, channel);
      }
      const raw = vrm.humanoid?.getRawBoneNode(boneName as never);
      if (raw?.name) {
        map.set(raw.name, channel);
      }
    }
  };

  registerBoneList(LOWER_BODY_VRM_BONES, 'lowerBody');
  registerBoneList(TORSO_SPINE_VRM_BONES, 'torsoSpine');
  registerBoneList(LEFT_ARM_VRM_BONES, 'leftArm');
  registerBoneList(RIGHT_ARM_VRM_BONES, 'rightArm');
  registerBoneList(HEAD_GAZE_VRM_BONES, 'headGaze');
  return map;
}

function extractTrackTargetNodeName(trackName: string): string {
  const dotIdx = trackName.indexOf('.');
  return dotIdx > 0 ? trackName.slice(0, dotIdx) : trackName;
}

/**
 * Binds `.vrma` clips across 5 disjoint bone-masked `AnimationMixer` instances
 * (`lowerBody | torsoSpine | leftArm | rightArm | headGaze`) so independent channels
 * compose cleanly without single-mixer whole-body hijacking.
 * Facial bones (`leftEye`, `rightEye`, `jaw`) are excluded to protect `faceUpper`/`faceLower`.
 */
export function bindMultiChannelVrmaClipsToVrm(
  vrm: VRM,
  library: LoadedVrmaLibrary,
): MultiChannelVrmaMixer | null {
  if (library.animations.size === 0) return null;

  const nodeToChannel = buildNodeNameToChannelMap(vrm);
  const mixers: Record<SkeletalChannel, THREE.AnimationMixer> = {
    lowerBody: new THREE.AnimationMixer(vrm.scene),
    torsoSpine: new THREE.AnimationMixer(vrm.scene),
    leftArm: new THREE.AnimationMixer(vrm.scene),
    rightArm: new THREE.AnimationMixer(vrm.scene),
    headGaze: new THREE.AnimationMixer(vrm.scene),
  };

  const actionsByChannel: Record<SkeletalChannel, Map<string, THREE.AnimationAction>> = {
    lowerBody: new Map(),
    torsoSpine: new Map(),
    leftArm: new Map(),
    rightArm: new Map(),
    headGaze: new Map(),
  };
  const lastPokeSeq: Record<SkeletalChannel, number> = {
    lowerBody: 0,
    torsoSpine: 0,
    leftArm: 0,
    rightArm: 0,
    headGaze: 0,
  };
  const activeKeyByChannel: Record<SkeletalChannel, string | null> = {
    lowerBody: null,
    torsoSpine: null,
    leftArm: null,
    rightArm: null,
    headGaze: null,
  };
  const durationByKey = new Map<string, number>();

  for (const [key, anim] of library.animations.entries()) {
    const fullClip = createVRMAnimationClip(anim, vrm);
    const shouldLoop = library.loopByKey.get(key) ?? true;
    durationByKey.set(key, fullClip.duration);

    const tracksByChannel: Record<SkeletalChannel, THREE.KeyframeTrack[]> = {
      lowerBody: [],
      torsoSpine: [],
      leftArm: [],
      rightArm: [],
      headGaze: [],
    };

    for (let i = 0; i < fullClip.tracks.length; i++) {
      const track = fullClip.tracks[i]!;
      const nodeName = extractTrackTargetNodeName(track.name);
      const ch = nodeToChannel.get(nodeName);
      if (!ch) continue;
      tracksByChannel[ch].push(track);
    }

    for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
      const ch = SKELETAL_CHANNELS[i]!;
      const chTracks = tracksByChannel[ch];
      if (chTracks.length === 0) continue;
      const maskedClip = new THREE.AnimationClip(`${key}::${ch}`, fullClip.duration, chTracks);
      const action = mixers[ch].clipAction(maskedClip);
      action.setLoop(shouldLoop ? THREE.LoopRepeat : THREE.LoopOnce, shouldLoop ? Infinity : 1);
      action.clampWhenFinished = !shouldLoop;
      actionsByChannel[ch].set(key, action);
    }
  }

  return {
    mixers,
    loopByKey: library.loopByKey,
    durationByKey,
    hasChannelClip(channel: SkeletalChannel, key: string): boolean {
      return actionsByChannel[channel].has(key);
    },
    playChannelClip(
      channel: SkeletalChannel,
      key: string,
      fallbackKey?: string,
      pokeSeq = 0,
    ): 'switched' | 'unchanged' | 'missing' {
      const chActions = actionsByChannel[channel];
      const resolvedKey = chActions.has(key)
        ? key
        : fallbackKey && chActions.has(fallbackKey)
          ? fallbackKey
          : null;
      if (!resolvedKey) return 'missing';

      const nextAction = chActions.get(resolvedKey)!;
      const prevKey = activeKeyByChannel[channel];
      // A pending tap must never rewind locomotion, stage playback or a fallback.
      const replay =
        pokeSeq > 0 &&
        pokeSeq !== lastPokeSeq[channel] &&
        resolvedKey === key &&
        (key === 'head_pat_happy' || key === 'cheek_poke_shy');
      if (replay) lastPokeSeq[channel] = pokeSeq;
      if (!replay && prevKey === resolvedKey && nextAction.isRunning()) {
        return 'unchanged';
      }

      for (const [k, act] of chActions.entries()) {
        if (k !== resolvedKey && act.isRunning()) {
          act.stopFading();
          act.stopWarping();
          act.stop();
        }
      }

      nextAction.stopFading();
      nextAction.stopWarping();
      nextAction.reset();
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(1);
      nextAction.setEffectiveWeight(1);
      nextAction.play();

      activeKeyByChannel[channel] = resolvedKey;
      return 'switched';
    },
    setChannelTime(channel: SkeletalChannel, timeSec: number): void {
      const activeKey = activeKeyByChannel[channel];
      if (!activeKey) return;
      const act = actionsByChannel[channel].get(activeKey);
      if (act) {
        act.time = timeSec;
      }
    },
    setChannelTimeScale(channel: SkeletalChannel, timeScale: number): void {
      const activeKey = activeKeyByChannel[channel];
      if (!activeKey) return;
      const act = actionsByChannel[channel].get(activeKey);
      if (act) {
        const clamped = Number.isFinite(timeScale)
          ? Math.min(1.35, Math.max(0.85, timeScale))
          : 1;
        if (Math.abs(act.getEffectiveTimeScale() - clamped) > 0.005) {
          act.setEffectiveTimeScale(clamped);
        }
      }
    },
    update(dt: number): void {
      for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
        const ch = SKELETAL_CHANNELS[i]!;
        mixers[ch].update(dt);
      }
    },
    getChannelActiveKey(channel: SkeletalChannel): string | null {
      return activeKeyByChannel[channel];
    },
    getChannelOneShotRemainingSec(channel: SkeletalChannel): number | null {
      const activeKey = activeKeyByChannel[channel];
      if (!activeKey) return null;
      const shouldLoop = library.loopByKey.get(activeKey) ?? true;
      if (shouldLoop) return null;
      const action = actionsByChannel[channel].get(activeKey);
      const duration = durationByKey.get(activeKey) ?? action?.getClip().duration ?? 0;
      if (!action || duration <= 0) return null;
      return Math.max(0, duration - action.time);
    },
    isChannelRunning(channel: SkeletalChannel): boolean {
      const activeKey = activeKeyByChannel[channel];
      if (!activeKey) return false;
      return Boolean(actionsByChannel[channel].get(activeKey)?.isRunning());
    },
    isAnyRunning(): boolean {
      for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
        const ch = SKELETAL_CHANNELS[i]!;
        const activeKey = activeKeyByChannel[ch];
        if (activeKey && actionsByChannel[ch].get(activeKey)?.isRunning()) {
          return true;
        }
      }
      return false;
    },
    stopAll(): void {
      for (let i = 0; i < SKELETAL_CHANNELS.length; i++) {
        const ch = SKELETAL_CHANNELS[i]!;
        activeKeyByChannel[ch] = null;
        for (const act of actionsByChannel[ch].values()) {
          act.stopFading();
          act.stopWarping();
          act.stop();
        }
        mixers[ch].stopAllAction();
      }
    },
    dispose(): void {
      this.stopAll();
    },
  };
}

/**
 * Snapshots current base quaternions right after `mixer.update(dt)` into pre-allocated scratch quaternions.
 * Paired with `restoreBoneQuats`, this prevents Three.js `PropertyMixer` constant-track caching
 * from accumulating additive post-mixer Euler overlays frame after frame.
 */
export function snapshotBoneQuats(
  nodes: ReadonlyArray<THREE.Object3D | null>,
  indices: readonly number[],
  savedQuats: readonly THREE.Quaternion[],
): void {
  for (let i = 0; i < indices.length; i++) {
    const node = nodes[indices[i]!];
    if (node) {
      savedQuats[i]!.copy(node.quaternion);
    }
  }
}

/**
 * Restores the pre-overlay mixer base quaternions right before `mixer.update(dt)`.
 */
export function restoreBoneQuats(
  nodes: ReadonlyArray<THREE.Object3D | null>,
  indices: readonly number[],
  savedQuats: readonly THREE.Quaternion[],
): void {
  for (let i = 0; i < indices.length; i++) {
    const node = nodes[indices[i]!];
    if (node) {
      node.quaternion.copy(savedQuats[i]!);
    }
  }
}
