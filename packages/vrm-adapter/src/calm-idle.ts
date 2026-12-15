import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { VRMAnimation } from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { RELAXED_IDLE_POSE_OVERRIDES, type PoseBoneName } from './pose-presets.js';

const CALM_RELAXED_UPPER_BONES: readonly PoseBoneName[] = [
  'spine',
  'chest',
  'upperChest',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
] as const;

const CALM_RELAXED_UPPER_BONE_SET = new Set<string>(CALM_RELAXED_UPPER_BONES);
const CALM_UPRIGHT_HEAD_BONES = new Set<string>(['neck', 'head']);
const CALM_HAND_BONES = new Set<string>(['leftHand', 'rightHand']);
const CALM_LOWER_BODY_BONES = new Set<string>([
  'hips',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'leftFoot',
  'rightFoot',
  'leftToes',
  'rightToes',
]);

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function buildConstantQuaternionTrack(
  name: string,
  times: ArrayLike<number>,
  q: THREE.Quaternion,
): THREE.QuaternionKeyframeTrack {
  const safeTimes = times.length >= 2 ? Array.from(times) : [0, 1];
  const values = new Float32Array(safeTimes.length * 4);
  for (let i = 0; i < safeTimes.length; i += 1) {
    values[i * 4] = q.x;
    values[i * 4 + 1] = q.y;
    values[i * 4 + 2] = q.z;
    values[i * 4 + 3] = q.w;
  }
  return new THREE.QuaternionKeyframeTrack(name, safeTimes, values);
}

function buildDampedQuaternionTrack(
  track: THREE.QuaternionKeyframeTrack,
  anchor: THREE.Quaternion,
  keepMotionRatio: number,
): THREE.QuaternionKeyframeTrack {
  const count = Math.floor(track.values.length / 4);
  if (count === 0) {
    return buildConstantQuaternionTrack(track.name, track.times, anchor);
  }
  const values = new Float32Array(count * 4);
  const sampleQ = new THREE.Quaternion();
  const outQ = new THREE.Quaternion();
  const ratio = clampUnit(keepMotionRatio);

  for (let i = 0; i < count; i += 1) {
    sampleQ.set(
      track.values[i * 4] ?? 0,
      track.values[i * 4 + 1] ?? 0,
      track.values[i * 4 + 2] ?? 0,
      track.values[i * 4 + 3] ?? 1,
    );
    sampleQ.normalize();
    if (anchor.dot(sampleQ) < 0) {
      sampleQ.set(-sampleQ.x, -sampleQ.y, -sampleQ.z, -sampleQ.w);
    }
    outQ.copy(anchor).slerp(sampleQ, ratio).normalize();
    values[i * 4] = outQ.x;
    values[i * 4 + 1] = outQ.y;
    values[i * 4 + 2] = outQ.z;
    values[i * 4 + 3] = outQ.w;
  }
  return new THREE.QuaternionKeyframeTrack(track.name, Array.from(track.times), values);
}

function buildDampedVectorTrack(
  track: THREE.VectorKeyframeTrack,
  keepMotionRatio: number,
): THREE.VectorKeyframeTrack {
  const count = Math.floor(track.values.length / 3);
  if (count === 0) return track.clone();
  const x0 = track.values[0] ?? 0;
  const y0 = track.values[1] ?? 0;
  const z0 = track.values[2] ?? 0;
  const values = new Float32Array(count * 3);
  const ratio = clampUnit(keepMotionRatio);
  for (let i = 0; i < count; i += 1) {
    const x = track.values[i * 3] ?? x0;
    const y = track.values[i * 3 + 1] ?? y0;
    const z = track.values[i * 3 + 2] ?? z0;
    values[i * 3] = x0 + (x - x0) * ratio;
    values[i * 3 + 1] = y0 + (y - y0) * ratio;
    values[i * 3 + 2] = z0 + (z - z0) * ratio;
  }
  return new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), values);
}

/**
 * Produces a calmed clone of the `idle` VRMAnimation:
 * - Settles `head`/`neck` to upright identity `[0, 0, 0, 1]` (eliminating Mixamo 2s cyclic head-bobbing).
 * - Settles `spine`/`chest`/`upperChest`/shoulders/arms to `RELAXED_IDLE_POSE_OVERRIDES`.
 * - Lightly damps hips/leg rotation & translation sway (`0.12` / `0.15`) and locks hands/fingers at frame 0.
 */
export function calmIdleVrmAnimation(source: VRMAnimation): VRMAnimation {
  const calmed = new VRMAnimation();
  calmed.duration = source.duration;
  calmed.restHipsPosition.copy(source.restHipsPosition);
  calmed.lookAtTrack = source.lookAtTrack ? source.lookAtTrack.clone() : null;

  for (const [key, track] of source.expressionTracks.preset.entries()) {
    calmed.expressionTracks.preset.set(key, track.clone());
  }
  for (const [key, track] of source.expressionTracks.custom.entries()) {
    calmed.expressionTracks.custom.set(key, track.clone());
  }
  for (const [key, track] of source.humanoidTracks.translation.entries()) {
    calmed.humanoidTracks.translation.set(key, buildDampedVectorTrack(track, 0.12));
  }

  const identityQ = new THREE.Quaternion();
  const eulerScratch = new THREE.Euler();
  const relaxedQ = new THREE.Quaternion();
  const frame0Q = new THREE.Quaternion();

  for (const [boneName, track] of source.humanoidTracks.rotation.entries()) {
    if (CALM_UPRIGHT_HEAD_BONES.has(boneName)) {
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, identityQ),
      );
      continue;
    }

    if (CALM_RELAXED_UPPER_BONE_SET.has(boneName)) {
      const override = RELAXED_IDLE_POSE_OVERRIDES[boneName as PoseBoneName];
      eulerScratch.set(override?.x ?? 0, override?.y ?? 0, override?.z ?? 0, 'XYZ');
      relaxedQ.setFromEuler(eulerScratch).normalize();
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, relaxedQ),
      );
      continue;
    }

    if (CALM_HAND_BONES.has(boneName)) {
      if (track.values.length >= 4) {
        frame0Q
          .set(
            track.values[0] ?? 0,
            track.values[1] ?? 0,
            track.values[2] ?? 0,
            track.values[3] ?? 1,
          )
          .normalize();
        if (identityQ.dot(frame0Q) < 0) {
          frame0Q.set(-frame0Q.x, -frame0Q.y, -frame0Q.z, -frame0Q.w);
        }
        frame0Q.slerp(identityQ, 0.7).normalize();
      } else {
        frame0Q.copy(identityQ);
      }
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, frame0Q),
      );
      continue;
    }

    if (CALM_LOWER_BODY_BONES.has(boneName)) {
      if (track.values.length >= 4) {
        frame0Q
          .set(
            track.values[0] ?? 0,
            track.values[1] ?? 0,
            track.values[2] ?? 0,
            track.values[3] ?? 1,
          )
          .normalize();
      } else {
        frame0Q.copy(identityQ);
      }
      const keepRatio = boneName === 'hips' ? 0.12 : 0.15;
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildDampedQuaternionTrack(track, frame0Q, keepRatio),
      );
      continue;
    }

    // Finger bones & any remaining humanoid tracks: lock cleanly at frame 0 (preserves natural relaxed curl)
    if (track.values.length >= 4) {
      frame0Q
        .set(
          track.values[0] ?? 0,
          track.values[1] ?? 0,
          track.values[2] ?? 0,
          track.values[3] ?? 1,
        )
        .normalize();
      calmed.humanoidTracks.rotation.set(
        boneName,
        buildConstantQuaternionTrack(track.name, track.times, frame0Q),
      );
    } else {
      calmed.humanoidTracks.rotation.set(boneName, track.clone());
    }
  }

  // Ensure relaxed upper-body bones exist even if an idle clip omitted them
  for (const bone of CALM_RELAXED_UPPER_BONES) {
    if (!calmed.humanoidTracks.rotation.has(bone as VRMHumanBoneName)) {
      const override = RELAXED_IDLE_POSE_OVERRIDES[bone];
      eulerScratch.set(override?.x ?? 0, override?.y ?? 0, override?.z ?? 0, 'XYZ');
      relaxedQ.setFromEuler(eulerScratch).normalize();
      calmed.humanoidTracks.rotation.set(
        bone as VRMHumanBoneName,
        buildConstantQuaternionTrack(
          `${bone}.quaternion`,
          [0, Math.max(1, source.duration)],
          relaxedQ,
        ),
      );
    }
  }

  return calmed;
}
