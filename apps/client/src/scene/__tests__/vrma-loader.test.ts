import { readFileSync } from 'node:fs';
import type { VRM } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, type VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { ChoreographyEngine } from '../../engine/choreography-engine.js';
import { bindMultiChannelVrmaClipsToVrm } from '../vrma-loader.js';

async function loadAnimation(key: string): Promise<VRMAnimation> {
  const bytes = readFileSync(new URL(`../../../public/animations/${key}.vrma`, import.meta.url));
  const loader = new GLTFLoader().register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
  return gltf.userData.vrmAnimations[0] as VRMAnimation;
}

describe('VRMA touch playback', () => {
  it.each(['head', 'body'] as const)('replays both arms once per %s tap and leaves the seat running', async (zone) => {
    const clip = zone === 'head' ? 'head_pat_happy' : 'cheek_poke_shy';
    const scene = new THREE.Group();
    for (const name of ['leftUpperLeg', 'spine', 'head', 'leftUpperArm', 'rightUpperArm']) {
      const bone = new THREE.Bone();
      bone.name = name;
      scene.add(bone);
    }
    const lookup = (name: string) => scene.getObjectByName(name);
    const vrm = {
      scene,
      meta: { metaVersion: '1' },
      humanoid: { getNormalizedBoneNode: lookup, getRawBoneNode: lookup },
    } as unknown as VRM;
    const mixer = bindMultiChannelVrmaClipsToVrm(vrm, {
      animations: new Map([
        ['sit_idle', await loadAnimation('sit_idle')],
        [clip, await loadAnimation(clip)],
      ]),
      loopByKey: new Map([['sit_idle', true], [clip, false]]),
    })!;
    const engine = new ChoreographyEngine();
    const seat = { posture: 'sit', outfit: 'work', lastInteractionSec: 0 } as const;
    engine.setBaseActivity('sit_idle', 'sit');
    const { channels } = engine.getEmbodimentFrame();
    const upper = ['torsoSpine', 'headGaze', 'leftArm', 'rightArm'] as const;
    mixer.playChannelClip('lowerBody', 'sit_idle');
    engine.triggerPokeReaction(zone, seat);
    for (const ch of upper) {
      expect(mixer.playChannelClip(ch, channels[ch].clip, 'sit_idle', channels[ch].pokeSeq)).toBe('switched');
    }
    mixer.update(0);
    const arms = [lookup('leftUpperArm')!, lookup('rightUpperArm')!];
    const start = arms.map((bone) => bone.quaternion.clone());
    for (let i = 0; i < 12; i++) mixer.update(0.05);
    for (const [i, bone] of arms.entries()) {
      expect(bone.quaternion.angleTo(start[i]!)).toBeGreaterThan(0.4);
    }
    const duration = mixer.durationByKey.get(clip)!;
    for (const ch of upper) {
      expect(mixer.playChannelClip(ch, clip, 'sit_idle', channels[ch].pokeSeq)).toBe('unchanged');
      expect(mixer.getChannelOneShotRemainingSec(ch)).toBeCloseTo(duration - 0.6);
    }
    engine.triggerPokeReaction(zone, seat);
    for (const ch of upper) {
      expect(mixer.playChannelClip(ch, clip, 'sit_idle', channels[ch].pokeSeq)).toBe('switched');
      expect(mixer.getChannelOneShotRemainingSec(ch)).toBeCloseTo(duration);
    }
    const { lowerBody, headGaze } = channels;
    expect(mixer.playChannelClip('lowerBody', lowerBody.clip, 'sit_idle', lowerBody.pokeSeq)).toBe('unchanged');
    expect(mixer.playChannelClip('lowerBody', 'missing', 'sit_idle', headGaze.pokeSeq)).toBe('unchanged');
    mixer.dispose();
  });
});
