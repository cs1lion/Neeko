import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { clamp } from '../engine/math.js';
import type { SceneBridge } from './scene-bridge.js';

interface FallbackNeekoProps {
  bridge: SceneBridge;
}

function createToonGradientTexture(): THREE.DataTexture {
  // Crisp 3-band anime cel-shading gradient with warm lavender shadows (NEVER muddy black/gray)
  const data = new Uint8Array([
    138, 124, 168, 255, // #8A7CA8 warm lavender shadow band
    214, 206, 228, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Expressive, cel-shaded stylized 3D placeholder body for Neeko when `/models/neeko.vrm`
 * is not yet present. Grounded strictly at y = 0, total height ~1.48m, consuming the
 * exact same `AvatarFrameOutput` as a real VRM (blink, gaze, breathing, all 9 gestures,
 * blush cheeks, expressive brows, and 5-vowel lip-sync).
 */
export function FallbackNeeko({ bridge }: FallbackNeekoProps) {
  const rootRef = useRef<THREE.Group>(null);
  const hipsRef = useRef<THREE.Group>(null);
  const spineRef = useRef<THREE.Group>(null);
  const chestRef = useRef<THREE.Group>(null);
  const neckRef = useRef<THREE.Group>(null);
  const headRef = useRef<THREE.Group>(null);

  const leftArmRef = useRef<THREE.Group>(null);
  const rightArmRef = useRef<THREE.Group>(null);
  const leftForearmRef = useRef<THREE.Group>(null);
  const rightForearmRef = useRef<THREE.Group>(null);
  const leftUpperLegRef = useRef<THREE.Group>(null);
  const rightUpperLegRef = useRef<THREE.Group>(null);
  const leftLowerLegRef = useRef<THREE.Group>(null);
  const rightLowerLegRef = useRef<THREE.Group>(null);

  const leftEyeGroupRef = useRef<THREE.Group>(null);
  const rightEyeGroupRef = useRef<THREE.Group>(null);
  const leftPupilRef = useRef<THREE.Group>(null);
  const rightPupilRef = useRef<THREE.Group>(null);
  const leftBrowRef = useRef<THREE.Mesh>(null);
  const rightBrowRef = useRef<THREE.Mesh>(null);
  const mouthOpenRef = useRef<THREE.Mesh>(null);
  const mouthSmileRef = useRef<THREE.Mesh>(null);

  const leftBlushMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const rightBlushMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const earGlowMatRef = useRef<THREE.MeshStandardMaterial>(null);
  const sweaterMatRef = useRef<THREE.MeshToonMaterial>(null);

  const headProxyRef = useRef<THREE.Mesh>(null);
  const chestProxyRef = useRef<THREE.Mesh>(null);
  const tempPosRef = useRef(new THREE.Vector3());

  const gradientMap = useMemo(() => createToonGradientTexture(), []);

  useEffect(() => {
    bridge.runtime.setModelLacksNativeBlush(false);
    bridge.runtime.resetAvatarFade();
    bridge.proxyColliders.head = headProxyRef.current;
    bridge.proxyColliders.chest = chestProxyRef.current;

    return () => {
      gradientMap.dispose();
      if (bridge.proxyColliders.head === headProxyRef.current) {
        bridge.proxyColliders.head = null;
      }
      if (bridge.proxyColliders.chest === chestProxyRef.current) {
        bridge.proxyColliders.chest = null;
      }
    };
  }, [bridge, gradientMap]);

  useFrame(() => {
    const frame = bridge.runtime.frame;
    const { bones, expressions, visemes, gaze, breathing, lighting, locomotion } = frame;

    if (rootRef.current) {
      rootRef.current.position.set(locomotion.x, locomotion.seatOffsetY + frame.hipsOffsetY, locomotion.z);
      rootRef.current.rotation.y = locomotion.yaw;
      const revealScale = 0.94 + 0.06 * frame.avatarFadeOpacity;
      rootRef.current.scale.setScalar(revealScale);
    }

    if (hipsRef.current) {
      hipsRef.current.rotation.set(bones.hips.x, bones.hips.y, bones.hips.z);
    }
    if (leftUpperLegRef.current) {
      leftUpperLegRef.current.rotation.set(
        bones.leftUpperLeg.x,
        bones.leftUpperLeg.y,
        bones.leftUpperLeg.z,
      );
    }
    if (rightUpperLegRef.current) {
      rightUpperLegRef.current.rotation.set(
        bones.rightUpperLeg.x,
        bones.rightUpperLeg.y,
        bones.rightUpperLeg.z,
      );
    }
    if (leftLowerLegRef.current) {
      leftLowerLegRef.current.rotation.set(
        bones.leftLowerLeg.x,
        bones.leftLowerLeg.y,
        bones.leftLowerLeg.z,
      );
    }
    if (rightLowerLegRef.current) {
      rightLowerLegRef.current.rotation.set(
        bones.rightLowerLeg.x,
        bones.rightLowerLeg.y,
        bones.rightLowerLeg.z,
      );
    }

    if (spineRef.current) {
      spineRef.current.rotation.set(bones.spine.x, bones.spine.y, bones.spine.z);
    }

    if (chestRef.current) {
      chestRef.current.rotation.set(bones.chest.x, bones.chest.y, bones.chest.z);
      const breathScale = 1 + breathing.chestLift * 0.025;
      chestRef.current.scale.set(breathScale, 1 + breathing.chestLift * 0.015, breathScale);
    }

    if (neckRef.current) {
      neckRef.current.rotation.set(bones.neck.x, bones.neck.y, bones.neck.z);
    }

    if (headRef.current) {
      headRef.current.rotation.set(bones.head.x, bones.head.y, bones.head.z);
    }

    // Arms follow the exact same Normalized Bone conventions (T-pose along +X / -X)
    if (leftArmRef.current) {
      leftArmRef.current.rotation.set(
        bones.leftUpperArm.x,
        bones.leftUpperArm.y,
        bones.leftUpperArm.z,
      );
    }
    if (rightArmRef.current) {
      rightArmRef.current.rotation.set(
        bones.rightUpperArm.x,
        bones.rightUpperArm.y,
        bones.rightUpperArm.z,
      );
    }
    if (leftForearmRef.current) {
      leftForearmRef.current.rotation.set(
        bones.leftLowerArm.x,
        bones.leftLowerArm.y,
        bones.leftLowerArm.z,
      );
    }
    if (rightForearmRef.current) {
      rightForearmRef.current.rotation.set(
        bones.rightLowerArm.x,
        bones.rightLowerArm.y,
        bones.rightLowerArm.z,
      );
    }

    // Eye blinking & happy squint
    const leftClose = clamp(
      Math.max(expressions.blink, expressions.blinkLeft) + expressions.happy * 0.25,
      0,
      0.95,
    );
    const rightClose = clamp(
      Math.max(expressions.blink, expressions.blinkRight) + expressions.happy * 0.25,
      0,
      0.95,
    );
    const surpriseScale = 1 + expressions.surprised * 0.18;
    if (leftEyeGroupRef.current) {
      leftEyeGroupRef.current.scale.set(1, Math.max(0.08, (1 - leftClose) * surpriseScale), 1);
    }
    if (rightEyeGroupRef.current) {
      rightEyeGroupRef.current.scale.set(1, Math.max(0.08, (1 - rightClose) * surpriseScale), 1);
    }

    // Pupil LookAt tracking
    const pupilOffsetX = clamp(gaze.eyeYaw * 0.048, -0.015, 0.015);
    const pupilOffsetY = clamp(gaze.eyePitch * 0.045, -0.012, 0.012);
    if (leftPupilRef.current) {
      leftPupilRef.current.position.set(pupilOffsetX, pupilOffsetY, 0.008);
    }
    if (rightPupilRef.current) {
      rightPupilRef.current.position.set(pupilOffsetX, pupilOffsetY, 0.008);
    }

    // Expressive horizontal eyebrows (capsule geometry defaults vertical along Y, so base Z = PI/2)
    const browRaise =
      expressions.surprised * 0.018 +
      expressions.happy * 0.008 -
      expressions.angry * 0.01 -
      expressions.pout * 0.007;
    const browTilt =
      expressions.angry * 0.34 +
      expressions.pout * 0.22 -
      expressions.sad * 0.32 -
      expressions.relaxed * 0.08;
    if (leftBrowRef.current) {
      leftBrowRef.current.position.y = 0.064 + browRaise;
      leftBrowRef.current.rotation.z = Math.PI / 2 - browTilt;
    }
    if (rightBrowRef.current) {
      rightBrowRef.current.position.y = 0.064 + browRaise;
      rightBrowRef.current.rotation.z = Math.PI / 2 + browTilt;
    }

    // Blush cheeks
    const blushOpacity = clamp(expressions.blush * 0.68, 0, 0.72);
    if (leftBlushMatRef.current) leftBlushMatRef.current.opacity = blushOpacity;
    if (rightBlushMatRef.current) rightBlushMatRef.current.opacity = blushOpacity;

    // 5-vowel mouth morphing + emotional smile/pout modulation
    const openH = clamp(
      visemes.aa * 1.0 +
        visemes.oh * 0.85 +
        visemes.ee * 0.45 +
        visemes.ih * 0.32 +
        visemes.ou * 0.55 +
        expressions.surprised * 0.45,
      0,
      1.15,
    );
    const widthScale = clamp(
      0.85 +
        visemes.ee * 0.65 +
        visemes.ih * 0.45 +
        visemes.aa * 0.2 -
        visemes.ou * 0.42 -
        visemes.oh * 0.2 -
        expressions.pout * 0.25,
      0.42,
      1.55,
    );

    if (mouthOpenRef.current && mouthSmileRef.current) {
      const speaking = openH > 0.08;
      mouthOpenRef.current.visible = speaking;
      mouthSmileRef.current.visible = !speaking;
      if (speaking) {
        mouthOpenRef.current.scale.set(widthScale, Math.max(0.18, openH), 1);
      } else {
        const smileCurve =
          expressions.happy * 0.35 +
          expressions.smirk * 0.25 -
          expressions.sad * 0.3 -
          expressions.pout * 0.35;
        mouthSmileRef.current.rotation.z = Math.PI + (smileCurve >= 0 ? 0 : Math.PI);
        mouthSmileRef.current.scale.set(
          1 + expressions.happy * 0.35 - expressions.pout * 0.3,
          0.45 + Math.abs(smileCurve) * 1.2,
          1,
        );
      }
    }

    // Sync subtle glowing hairband accent & sweater rim response to room mood lighting + thinking badge pulse
    if (earGlowMatRef.current) {
      earGlowMatRef.current.emissive.setRGB(
        lighting.rimColorRgb[0],
        lighting.rimColorRgb[1],
        lighting.rimColorRgb[2],
      );
      const badgeBoost =
        frame.choreography.badgeState === 'thinking'
          ? frame.choreography.badgeEmissiveIntensity * 0.45
          : 0;
      earGlowMatRef.current.emissiveIntensity = clamp(
        0.55 + lighting.rimIntensity * 0.45 + badgeBoost,
        0.2,
        2.0,
      );
    }

    if (sweaterMatRef.current) {
      const shadeShift = bridge.inputs.lookTuning.shadeSoftnessOffset;
      sweaterMatRef.current.emissive.setRGB(
        lighting.rimColorRgb[0] * 0.08,
        lighting.rimColorRgb[1] * 0.08,
        lighting.rimColorRgb[2] * 0.08,
      );
      sweaterMatRef.current.emissiveIntensity = clamp(
        0.35 + lighting.rimIntensity * 0.3 + shadeShift * 0.25,
        0.05,
        1.2,
      );
    }

    // Update lightweight proxy colliders for fast tap-to-poke raycasting
    const temp = tempPosRef.current;
    if (headRef.current && headProxyRef.current) {
      headRef.current.getWorldPosition(temp);
      headProxyRef.current.position.copy(temp);
    }
    if (chestRef.current && chestProxyRef.current) {
      chestRef.current.getWorldPosition(temp);
      chestProxyRef.current.position.copy(temp);
    }
  });

  return (
    <group name="neeko-fallback-world">
      <group ref={rootRef} name="neeko-fallback-rig">
      {/* Hips (parent of articulated legs + torso so walking/sitting never detaches) */}
      <group ref={hipsRef} position={[0, 0.64, 0]}>
        {/* Left articulated leg */}
        <group ref={leftUpperLegRef} position={[0.08, -0.02, 0]}>
          <mesh position={[0, -0.15, 0]}>
            <capsuleGeometry args={[0.036, 0.23, 6, 12]} />
            <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
          </mesh>
          <group ref={leftLowerLegRef} position={[0, -0.29, 0]}>
            <mesh position={[0, -0.14, 0]}>
              <capsuleGeometry args={[0.034, 0.21, 6, 12]} />
              <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
            </mesh>
            <mesh position={[0, -0.275, 0.012]}>
              <capsuleGeometry args={[0.044, 0.05, 6, 12]} />
              <meshToonMaterial color="#3a335c" gradientMap={gradientMap} />
            </mesh>
          </group>
        </group>

        {/* Right articulated leg */}
        <group ref={rightUpperLegRef} position={[-0.08, -0.02, 0]}>
          <mesh position={[0, -0.15, 0]}>
            <capsuleGeometry args={[0.036, 0.23, 6, 12]} />
            <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
          </mesh>
          <group ref={rightLowerLegRef} position={[0, -0.29, 0]}>
            <mesh position={[0, -0.14, 0]}>
              <capsuleGeometry args={[0.034, 0.21, 6, 12]} />
              <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
            </mesh>
            <mesh position={[0, -0.275, 0.012]}>
              <capsuleGeometry args={[0.044, 0.05, 6, 12]} />
              <meshToonMaterial color="#3a335c" gradientMap={gradientMap} />
            </mesh>
          </group>
        </group>

        {/* Cozy pleated skirt */}
        <mesh position={[0, -0.02, 0]}>
          <cylinderGeometry args={[0.125, 0.21, 0.24, 18]} />
          <meshToonMaterial color="#353b5e" gradientMap={gradientMap} />
        </mesh>

        {/* Spine */}
        <group ref={spineRef} position={[0, 0.1, 0]}>
          {/* Chest & oversized knit sweater */}
          <group ref={chestRef} position={[0, 0.16, 0]}>
            <mesh position={[0, 0.01, 0]}>
              <capsuleGeometry args={[0.125, 0.17, 8, 16]} />
              <meshToonMaterial
                ref={sweaterMatRef}
                color="#e8e2f6"
                gradientMap={gradientMap}
              />
            </mesh>
            {/* Collar accent */}
            <mesh position={[0, 0.155, 0.01]} rotation={[0.12, 0, 0]}>
              <torusGeometry args={[0.072, 0.02, 8, 18]} />
              <meshToonMaterial color="#6e76c9" gradientMap={gradientMap} />
            </mesh>

            {/* Left Arm (extends along +X in rest T-pose so Normalized Bone Z rotates it cleanly) */}
            <group ref={leftArmRef} position={[0.155, 0.115, 0]}>
              <mesh position={[0.095, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                <capsuleGeometry args={[0.038, 0.165, 6, 12]} />
                <meshToonMaterial color="#e8e2f6" gradientMap={gradientMap} />
              </mesh>
              <group ref={leftForearmRef} position={[0.195, 0, 0]}>
                <mesh position={[0.085, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                  <capsuleGeometry args={[0.033, 0.15, 6, 12]} />
                  <meshToonMaterial color="#d8d1ee" gradientMap={gradientMap} />
                </mesh>
                <mesh position={[0.175, 0, 0]}>
                  <sphereGeometry args={[0.034, 10, 10]} />
                  <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
                </mesh>
              </group>
            </group>

            {/* Right Arm (extends along -X in rest T-pose) */}
            <group ref={rightArmRef} position={[-0.155, 0.115, 0]}>
              <mesh position={[-0.095, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                <capsuleGeometry args={[0.038, 0.165, 6, 12]} />
                <meshToonMaterial color="#e8e2f6" gradientMap={gradientMap} />
              </mesh>
              <group ref={rightForearmRef} position={[-0.195, 0, 0]}>
                <mesh position={[-0.085, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
                  <capsuleGeometry args={[0.033, 0.15, 6, 12]} />
                  <meshToonMaterial color="#d8d1ee" gradientMap={gradientMap} />
                </mesh>
                <mesh position={[-0.175, 0, 0]}>
                  <sphereGeometry args={[0.034, 10, 10]} />
                  <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
                </mesh>
              </group>
            </group>

            {/* Neck */}
            <group ref={neckRef} position={[0, 0.18, 0]}>
              <mesh position={[0, 0.035, 0]}>
                <cylinderGeometry args={[0.042, 0.048, 0.08, 12]} />
                <meshToonMaterial color="#fde3d8" gradientMap={gradientMap} />
              </mesh>

              {/* Head (world Y ≈ 1.24m) */}
              <group ref={headRef} position={[0, 0.16, 0]}>
                {/* Face sphere */}
                <mesh>
                  <sphereGeometry args={[0.145, 22, 20]} />
                  <meshToonMaterial color="#ffe7dc" gradientMap={gradientMap} />
                </mesh>

                {/* Hair dome & stylized twin side bangs */}
                <mesh position={[0, 0.044, -0.016]}>
                  <sphereGeometry args={[0.154, 20, 18, 0, Math.PI * 2, 0, Math.PI * 0.54]} />
                  <meshToonMaterial color="#2b264f" gradientMap={gradientMap} />
                </mesh>
                <mesh position={[0, -0.02, -0.058]}>
                  <sphereGeometry args={[0.146, 16, 14]} />
                  <meshToonMaterial color="#2b264f" gradientMap={gradientMap} />
                </mesh>
                {/* Side hair locks */}
                <mesh position={[0.128, -0.045, 0.03]} rotation={[0.08, 0, -0.14]}>
                  <capsuleGeometry args={[0.032, 0.15, 6, 10]} />
                  <meshToonMaterial color="#312b5a" gradientMap={gradientMap} />
                </mesh>
                <mesh position={[-0.128, -0.045, 0.03]} rotation={[0.08, 0, 0.14]}>
                  <capsuleGeometry args={[0.032, 0.15, 6, 10]} />
                  <meshToonMaterial color="#312b5a" gradientMap={gradientMap} />
                </mesh>

                {/* Playful cyber cat-ear headband accents */}
                <group position={[0, 0.148, 0.008]}>
                  <mesh position={[0.085, 0.03, 0]} rotation={[0, 0, -0.28]}>
                    <coneGeometry args={[0.042, 0.09, 4]} />
                    <meshToonMaterial color="#2b264f" gradientMap={gradientMap} />
                  </mesh>
                  <mesh position={[0.085, 0.032, 0.014]} rotation={[0, 0, -0.28]}>
                    <coneGeometry args={[0.022, 0.055, 4]} />
                    <meshStandardMaterial
                      ref={earGlowMatRef}
                      color="#ff9ad5"
                      emissive="#ff9ad5"
                      emissiveIntensity={0.8}
                      roughness={0.3}
                    />
                  </mesh>
                  <mesh position={[-0.085, 0.03, 0]} rotation={[0, 0, 0.28]}>
                    <coneGeometry args={[0.042, 0.09, 4]} />
                    <meshToonMaterial color="#2b264f" gradientMap={gradientMap} />
                  </mesh>
                  <mesh position={[-0.085, 0.032, 0.014]} rotation={[0, 0, 0.28]}>
                    <coneGeometry args={[0.022, 0.055, 4]} />
                    <meshStandardMaterial
                      color="#9ae6ff"
                      emissive="#7ef9ff"
                      emissiveIntensity={0.7}
                      roughness={0.3}
                    />
                  </mesh>
                </group>

                {/* Eyebrows (horizontal capsules sitting cleanly above eyes) */}
                <mesh ref={leftBrowRef} position={[0.054, 0.064, 0.138]} rotation={[0, 0, Math.PI / 2]}>
                  <capsuleGeometry args={[0.0055, 0.026, 4, 8]} />
                  <meshBasicMaterial color="#352d5c" />
                </mesh>
                <mesh ref={rightBrowRef} position={[-0.054, 0.064, 0.138]} rotation={[0, 0, Math.PI / 2]}>
                  <capsuleGeometry args={[0.0055, 0.026, 4, 8]} />
                  <meshBasicMaterial color="#352d5c" />
                </mesh>

                {/* Left Eye (viewer right) */}
                <group ref={leftEyeGroupRef} position={[0.054, 0.016, 0.138]}>
                  <mesh>
                    <circleGeometry args={[0.027, 16]} />
                    <meshBasicMaterial color="#ece7f5" />
                  </mesh>
                  <group ref={leftPupilRef} position={[0, 0, 0.004]}>
                    <mesh>
                      <circleGeometry args={[0.019, 16]} />
                      <meshBasicMaterial color="#342b68" />
                    </mesh>
                    <mesh position={[0, -0.005, 0.001]}>
                      <circleGeometry args={[0.011, 12]} />
                      <meshBasicMaterial color="#8377e8" />
                    </mesh>
                    <mesh position={[0.006, 0.007, 0.002]}>
                      <circleGeometry args={[0.0065, 10]} />
                      <meshBasicMaterial color="#ffffff" />
                    </mesh>
                  </group>
                </group>

                {/* Right Eye (viewer left) */}
                <group ref={rightEyeGroupRef} position={[-0.054, 0.016, 0.138]}>
                  <mesh>
                    <circleGeometry args={[0.027, 16]} />
                    <meshBasicMaterial color="#ece7f5" />
                  </mesh>
                  <group ref={rightPupilRef} position={[0, 0, 0.004]}>
                    <mesh>
                      <circleGeometry args={[0.019, 16]} />
                      <meshBasicMaterial color="#342b68" />
                    </mesh>
                    <mesh position={[0, -0.005, 0.001]}>
                      <circleGeometry args={[0.011, 12]} />
                      <meshBasicMaterial color="#8377e8" />
                    </mesh>
                    <mesh position={[0.006, 0.007, 0.002]}>
                      <circleGeometry args={[0.0065, 10]} />
                      <meshBasicMaterial color="#ffffff" />
                    </mesh>
                  </group>
                </group>

                {/* Blush Cheeks */}
                <mesh position={[0.08, -0.02, 0.129]} rotation={[0, 0.35, 0]} scale={[1.45, 0.72, 1]}>
                  <circleGeometry args={[0.02, 12]} />
                  <meshBasicMaterial
                    ref={leftBlushMatRef}
                    color="#ff7ba9"
                    transparent
                    opacity={0}
                    depthWrite={false}
                  />
                </mesh>
                <mesh position={[-0.08, -0.02, 0.129]} rotation={[0, -0.35, 0]} scale={[1.45, 0.72, 1]}>
                  <circleGeometry args={[0.02, 12]} />
                  <meshBasicMaterial
                    ref={rightBlushMatRef}
                    color="#ff7ba9"
                    transparent
                    opacity={0}
                    depthWrite={false}
                  />
                </mesh>

                {/* Mouth: open vowel shape when speaking / smiling arc when resting */}
                <mesh ref={mouthOpenRef} position={[0, -0.054, 0.14]} visible={false}>
                  <circleGeometry args={[0.024, 14]} />
                  <meshBasicMaterial color="#b24d67" />
                </mesh>
                <mesh ref={mouthSmileRef} position={[0, -0.052, 0.14]}>
                  <ringGeometry args={[0.014, 0.02, 14, 1, 0, Math.PI]} />
                  <meshBasicMaterial color="#c4657d" side={THREE.DoubleSide} />
                </mesh>
              </group>
            </group>
          </group>
        </group>
      </group>
      </group>

      {/* Lightweight invisible proxy colliders — ONLY targets ever raycasted on tap (0 draw calls) */}
      <mesh ref={headProxyRef} position={[0, 1.24, 0]}>
        <sphereGeometry args={[0.17, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={chestProxyRef} position={[0, 0.92, 0]}>
        <sphereGeometry args={[0.21, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}
