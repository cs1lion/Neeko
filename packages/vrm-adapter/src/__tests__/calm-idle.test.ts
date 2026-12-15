import { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { calmIdleVrmAnimation, RELAXED_IDLE_POSE_OVERRIDES } from '../index.js';

function makeOscillatingQuatTrack(
  name: string,
  times: number[],
  eulers: Array<[number, number, number]>,
): THREE.QuaternionKeyframeTrack {
  const values = new Float32Array(times.length * 4);
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0; i < times.length; i += 1) {
    const [x, y, z] = eulers[i] ?? [0, 0, 0];
    e.set(x, y, z, 'XYZ');
    q.setFromEuler(e).normalize();
    values[i * 4] = q.x;
    values[i * 4 + 1] = q.y;
    values[i * 4 + 2] = q.z;
    values[i * 4 + 3] = q.w;
  }
  return new THREE.QuaternionKeyframeTrack(name, times, values);
}

describe('calmIdleVrmAnimation', () => {
  it('flattens head and neck tracks to identity and aligns leftUpperArm to RELAXED_IDLE_POSE_OVERRIDES', () => {
    const source = new VRMAnimation();
    source.duration = 2.0;

    const times = [0, 1, 2];
    source.humanoidTracks.rotation.set(
      'head',
      makeOscillatingQuatTrack('head.quaternion', times, [
        [0.18, -0.25, 0.14],
        [-0.16, 0.28, -0.12],
        [0.18, -0.25, 0.14],
      ]),
    );
    source.humanoidTracks.rotation.set(
      'neck',
      makeOscillatingQuatTrack('neck.quaternion', times, [
        [0.08, -0.12, 0.06],
        [-0.08, 0.12, -0.06],
        [0.08, -0.12, 0.06],
      ]),
    );
    source.humanoidTracks.rotation.set(
      'leftUpperArm',
      makeOscillatingQuatTrack('leftUpperArm.quaternion', times, [
        [0.4, 0.3, -0.5],
        [-0.2, -0.3, -0.9],
        [0.4, 0.3, -0.5],
      ]),
    );

    const calmed = calmIdleVrmAnimation(source);

    for (const bone of ['head', 'neck'] as const) {
      const track = calmed.humanoidTracks.rotation.get(bone);
      expect(track).toBeDefined();
      const count = track!.values.length / 4;
      expect(count).toBe(times.length);
      for (let i = 0; i < count; i += 1) {
        expect(track!.values[i * 4]).toBeCloseTo(0, 6);
        expect(track!.values[i * 4 + 1]).toBeCloseTo(0, 6);
        expect(track!.values[i * 4 + 2]).toBeCloseTo(0, 6);
        expect(track!.values[i * 4 + 3]).toBeCloseTo(1, 6);
      }
    }

    const leftUpperArmTrack = calmed.humanoidTracks.rotation.get('leftUpperArm');
    expect(leftUpperArmTrack).toBeDefined();
    const expectedOverride = RELAXED_IDLE_POSE_OVERRIDES.leftUpperArm!;
    const expectedQ = new THREE.Quaternion()
      .setFromEuler(
        new THREE.Euler(expectedOverride.x, expectedOverride.y, expectedOverride.z, 'XYZ'),
      )
      .normalize();

    const armCount = leftUpperArmTrack!.values.length / 4;
    expect(armCount).toBe(times.length);
    for (let i = 0; i < armCount; i += 1) {
      expect(leftUpperArmTrack!.values[i * 4]).toBeCloseTo(expectedQ.x, 6);
      expect(leftUpperArmTrack!.values[i * 4 + 1]).toBeCloseTo(expectedQ.y, 6);
      expect(leftUpperArmTrack!.values[i * 4 + 2]).toBeCloseTo(expectedQ.z, 6);
      expect(leftUpperArmTrack!.values[i * 4 + 3]).toBeCloseTo(expectedQ.w, 6);
    }
  });
});
