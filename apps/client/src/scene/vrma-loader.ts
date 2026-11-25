import type { VRM } from '@pixiv/three-vrm';
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
} from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { BaseMotionSlot } from '../engine/types.js';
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

/**
 * Loads `/animations/manifest.json` and resolves any present `.vrma` binary clips.
 * Missing optional slots silently resolve to absent so Layer 1 procedural fallback runs cleanly.
 */
export async function loadVrmaLibrary(
  manifestUrl = '/animations/manifest.json',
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

    await Promise.all(
      entries.map(async ([slotKey, entry]) => {
        const anim = await fetchAndParseVrmaUrl(entry.url);
        if (anim) {
          animations.set(slotKey, anim);
          loopByKey.set(slotKey, entry.loop);
        }
      }),
    );

    await Promise.all(
      manifest.stagePerformances.map(async (name) => {
        const clean = name.replace(/\.vrma$/i, '');
        const anim = await fetchAndParseVrmaUrl(`/animations/${clean}.vrma`);
        if (anim) {
          animations.set(clean, anim);
          loopByKey.set(clean, true);
        }
      }),
    );
  } catch {
    // Graceful fallback to procedural motion track
  }

  return { animations, loopByKey };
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
  dispose(): void;
}

export function bindVrmaClipsToVrm(vrm: VRM, library: LoadedVrmaLibrary): BoundVrmaMixer | null {
  if (library.animations.size === 0) return null;

  const mixer = new THREE.AnimationMixer(vrm.scene);
  const actions = new Map<string, THREE.AnimationAction>();

  for (const [key, anim] of library.animations.entries()) {
    const clip = createVRMAnimationClip(anim, vrm);
    const action = mixer.clipAction(clip);
    const shouldLoop = library.loopByKey.get(key) ?? true;
    action.setLoop(shouldLoop ? THREE.LoopRepeat : THREE.LoopOnce, shouldLoop ? Infinity : 1);
    action.clampWhenFinished = !shouldLoop;
    actions.set(key, action);
  }

  return {
    mixer,
    actions,
    loopByKey: library.loopByKey,
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(vrm.scene);
    },
  };
}
