import type { VRM } from '@pixiv/three-vrm';
import type { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@pixiv/three-vrm-animation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pixiv/three-vrm-animation')>();
  return {
    ...actual,
    createVRMAnimationClip: (anim: VRMAnimation) => {
      const meta = anim as unknown as {
        name: string;
        duration: number;
        bones: Array<{ bone: string; q: [number, number, number, number] }>;
      };
      const tracks = meta.bones.map(
        ({ bone, q }) =>
          new THREE.QuaternionKeyframeTrack(
            `${bone}.quaternion`,
            [0, meta.duration],
            [...q, ...q],
          ),
      );
      return new THREE.AnimationClip(meta.name, meta.duration, tracks);
    },
  };
});

import { bindMultiChannelVrmaClipsToVrm } from '../vrma-loader.js';

describe('MultiChannelVrmaMixer — 5-Channel Bone-Masked Compositing & Face Protection', () => {
  it('composes independent clips per channel (sit_idle lowerBody + typing_desk leftArm + adjust_glasses rightArm) and excludes facial bones', () => {
    const scene = new THREE.Group();
    const boneNames = [
      'hips',
      'leftUpperLeg',
      'spine',
      'leftUpperArm',
      'rightUpperArm',
      'head',
      'jaw',
      'leftEye',
    ] as const;
    const nodes: Record<string, THREE.Object3D> = {};
    for (const name of boneNames) {
      const node = new THREE.Object3D();
      node.name = name;
      scene.add(node);
      nodes[name] = node;
    }

    const mockVrm = {
      scene,
      humanoid: {
        getNormalizedBoneNode: (b: string) => nodes[b] ?? null,
        getRawBoneNode: (b: string) => nodes[b] ?? null,
      },
    } as unknown as VRM;

    const qSitLeg: [number, number, number, number] = [-0.6, 0, 0, 0.8];
    const qTypingLeft: [number, number, number, number] = [0.4, 0, 0, 0.9165];
    const qGlassesRight: [number, number, number, number] = [0, 0.5, 0, 0.866];
    const qJawBad: [number, number, number, number] = [0.3, 0, 0, 0.9539];

    const library = {
      animations: new Map<string, VRMAnimation>([
        [
          'sit_idle',
          {
            name: 'sit_idle',
            duration: 2.0,
            bones: [
              { bone: 'hips', q: [0, 0, 0, 1] },
              { bone: 'leftUpperLeg', q: qSitLeg },
              { bone: 'spine', q: [0, 0, 0, 1] },
              { bone: 'head', q: [0, 0, 0, 1] },
              // Facial bone tracks in VRMA must never hijack faceLower/faceUpper
              { bone: 'jaw', q: qJawBad },
              { bone: 'leftEye', q: qJawBad },
            ],
          } as unknown as VRMAnimation,
        ],
        [
          'typing_desk',
          {
            name: 'typing_desk',
            duration: 2.0,
            bones: [
              { bone: 'leftUpperArm', q: qTypingLeft },
              { bone: 'rightUpperArm', q: [0.1, 0, 0, 0.995] },
            ],
          } as unknown as VRMAnimation,
        ],
        [
          'adjust_glasses',
          {
            name: 'adjust_glasses',
            duration: 1.5,
            bones: [
              { bone: 'rightUpperArm', q: qGlassesRight },
              { bone: 'head', q: [0, 0.1, 0, 0.995] },
            ],
          } as unknown as VRMAnimation,
        ],
      ]),
      loopByKey: new Map<string, boolean>([
        ['sit_idle', true],
        ['typing_desk', true],
        ['adjust_glasses', false],
      ]),
    };

    const multi = bindMultiChannelVrmaClipsToVrm(mockVrm, library);
    expect(multi).not.toBeNull();
    if (!multi) return;

    expect(multi.playChannelClip('lowerBody', 'sit_idle', 'sit_idle')).toBe('switched');
    expect(multi.playChannelClip('torsoSpine', 'sit_idle', 'sit_idle')).toBe('switched');
    expect(multi.playChannelClip('leftArm', 'typing_desk', 'sit_idle')).toBe('switched');
    expect(multi.playChannelClip('rightArm', 'adjust_glasses', 'sit_idle')).toBe('switched');
    expect(multi.playChannelClip('headGaze', 'adjust_glasses', 'sit_idle')).toBe('switched');

    multi.update(0.1);

    expect(nodes.leftUpperLeg!.quaternion.x).toBeCloseTo(qSitLeg[0], 3);
    expect(nodes.leftUpperArm!.quaternion.x).toBeCloseTo(qTypingLeft[0], 3);
    expect(nodes.rightUpperArm!.quaternion.y).toBeCloseTo(qGlassesRight[1], 3);

    // Facial bones remain untouched (identity quaternion)
    expect(nodes.jaw!.quaternion.x).toBe(0);
    expect(nodes.jaw!.quaternion.w).toBe(1);
    expect(nodes.leftEye!.quaternion.x).toBe(0);
    expect(nodes.leftEye!.quaternion.w).toBe(1);

    // One-shot remaining time is reported per channel
    const rem = multi.getChannelOneShotRemainingSec('rightArm');
    expect(rem).not.toBeNull();
    expect(rem!).toBeCloseTo(1.4, 2);
    expect(multi.getChannelOneShotRemainingSec('leftArm')).toBeNull();

    multi.dispose();
  });
});
