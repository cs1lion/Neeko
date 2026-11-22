import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { SceneBridge } from './scene-bridge.js';

interface CozyRoomProps {
  bridge: SceneBridge;
}

function createContactShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  grad.addColorStop(0, 'rgba(8, 10, 22, 0.55)');
  grad.addColorStop(0.55, 'rgba(8, 10, 22, 0.22)');
  grad.addColorStop(1, 'rgba(8, 10, 22, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Minimalist cozy 3D personal room (wooden desk, warm lamp, tall window pane,
 * retro desktop monitor prop foreshadowing Phase 6 Desktop Peek, fake contact shadow).
 * Zero expensive dynamic ShadowMaps or post-processing passes — keeps Draw Calls lean on iOS.
 */
export function CozyRoom({ bridge }: CozyRoomProps) {
  const { scene } = useThree();

  const keyLightRef = useRef<THREE.DirectionalLight>(null);
  const rimLightRef = useRef<THREE.DirectionalLight>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight>(null);
  const lampLightRef = useRef<THREE.PointLight>(null);

  const windowGlowMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const lampBulbMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const monitorScreenMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const ledStripMatRef = useRef<THREE.MeshBasicMaterial>(null);

  const bgColorRef = useRef(new THREE.Color('#141827'));
  const contactShadowTex = useMemo(() => createContactShadowTexture(), []);

  useEffect(() => {
    scene.background = bgColorRef.current;
    return () => {
      contactShadowTex?.dispose();
    };
  }, [scene, contactShadowTex]);

  useFrame(() => {
    const lighting = bridge.runtime.frame.lighting;

    bgColorRef.current.setRGB(lighting.bgBottomRgb[0], lighting.bgBottomRgb[1], lighting.bgBottomRgb[2]);

    if (keyLightRef.current) {
      keyLightRef.current.color.setRGB(
        lighting.keyColorRgb[0],
        lighting.keyColorRgb[1],
        lighting.keyColorRgb[2],
      );
      keyLightRef.current.intensity = lighting.keyIntensity;
    }

    if (rimLightRef.current) {
      rimLightRef.current.color.setRGB(
        lighting.rimColorRgb[0],
        lighting.rimColorRgb[1],
        lighting.rimColorRgb[2],
      );
      rimLightRef.current.intensity = lighting.rimIntensity;
    }

    if (hemiLightRef.current) {
      hemiLightRef.current.color.setRGB(
        lighting.ambientColorRgb[0],
        lighting.ambientColorRgb[1],
        lighting.ambientColorRgb[2],
      );
      hemiLightRef.current.groundColor.setRGB(
        lighting.bgBottomRgb[0] * 0.9,
        lighting.bgBottomRgb[1] * 0.9,
        lighting.bgBottomRgb[2] * 0.9,
      );
      hemiLightRef.current.intensity = lighting.ambientIntensity;
    }

    if (lampLightRef.current) {
      lampLightRef.current.color.setRGB(
        lighting.lampColorRgb[0],
        lighting.lampColorRgb[1],
        lighting.lampColorRgb[2],
      );
      lampLightRef.current.intensity = lighting.lampIntensity * 1.4;
    }

    if (windowGlowMatRef.current) {
      windowGlowMatRef.current.color.setRGB(
        lighting.windowColorRgb[0],
        lighting.windowColorRgb[1],
        lighting.windowColorRgb[2],
      );
      windowGlowMatRef.current.opacity = Math.min(0.95, 0.35 + lighting.windowIntensity * 0.55);
    }

    if (lampBulbMatRef.current) {
      lampBulbMatRef.current.color.setRGB(
        lighting.lampColorRgb[0],
        lighting.lampColorRgb[1],
        lighting.lampColorRgb[2],
      );
    }

    if (monitorScreenMatRef.current) {
      monitorScreenMatRef.current.color.setRGB(
        lighting.monitorColorRgb[0],
        lighting.monitorColorRgb[1],
        lighting.monitorColorRgb[2],
      );
    }

    if (ledStripMatRef.current) {
      ledStripMatRef.current.color.setRGB(
        lighting.rimColorRgb[0],
        lighting.rimColorRgb[1],
        lighting.rimColorRgb[2],
      );
    }
  });

  return (
    <group name="neeko-cozy-room">
      {/* Lightweight 3-point + desk lamp rig (zero ShadowMap overhead) */}
      <hemisphereLight ref={hemiLightRef} intensity={0.65} />
      <directionalLight ref={keyLightRef} position={[1.8, 2.6, 2.4]} intensity={1.1} />
      <directionalLight ref={rimLightRef} position={[-1.9, 2.1, -1.8]} intensity={0.9} />
      <pointLight ref={lampLightRef} position={[0.72, 1.08, -1.05]} distance={4.5} decay={2} intensity={0.9} />

      {/* Floor & soft fake contact shadow under Neeko */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -0.35]}>
        <planeGeometry args={[7, 6]} />
        <meshStandardMaterial color="#272436" roughness={0.92} metalness={0.04} />
      </mesh>
      {contactShadowTex && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0]}>
          <planeGeometry args={[0.92, 0.92]} />
          <meshBasicMaterial map={contactShadowTex} transparent depthWrite={false} />
        </mesh>
      )}
      {/* Cozy round rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.001, -0.08]}>
        <circleGeometry args={[0.95, 28]} />
        <meshStandardMaterial color="#34304a" roughness={0.96} />
      </mesh>

      {/* Back wall & soft mood LED coving */}
      <mesh position={[0, 1.75, -1.68]}>
        <planeGeometry args={[7, 3.6]} />
        <meshStandardMaterial color="#22243a" roughness={0.94} />
      </mesh>
      <mesh position={[0, 0.78, -1.65]}>
        <boxGeometry args={[2.1, 0.022, 0.022]} />
        <meshBasicMaterial ref={ledStripMatRef} color="#9ae6ff" />
      </mesh>

      {/* Tall cozy window on back-left wall */}
      <group position={[-0.95, 1.72, -1.64]}>
        <mesh>
          <planeGeometry args={[1.08, 1.48]} />
          <meshBasicMaterial ref={windowGlowMatRef} color="#ffe9cc" transparent opacity={0.75} />
        </mesh>
        {/* Window frame mullions */}
        <mesh position={[0, 0, 0.015]}>
          <boxGeometry args={[1.14, 0.04, 0.03]} />
          <meshStandardMaterial color="#3b364d" roughness={0.8} />
        </mesh>
        <mesh position={[0, 0, 0.015]}>
          <boxGeometry args={[0.04, 1.54, 0.03]} />
          <meshStandardMaterial color="#3b364d" roughness={0.8} />
        </mesh>
        <mesh position={[0, 0.75, 0.015]}>
          <boxGeometry args={[1.16, 0.05, 0.04]} />
          <meshStandardMaterial color="#3b364d" roughness={0.8} />
        </mesh>
        <mesh position={[0, -0.75, 0.015]}>
          <boxGeometry args={[1.18, 0.06, 0.06]} />
          <meshStandardMaterial color="#3b364d" roughness={0.8} />
        </mesh>
      </group>

      {/* Minimalist wooden desk behind Neeko (z = -1.16, safely clear of gestures) */}
      <group position={[0.18, 0, -1.16]}>
        {/* Tabletop */}
        <mesh position={[0, 0.74, 0]}>
          <boxGeometry args={[1.65, 0.055, 0.62]} />
          <meshStandardMaterial color="#6e4e3a" roughness={0.78} />
        </mesh>
        {/* Desk legs */}
        <mesh position={[-0.74, 0.36, 0]}>
          <boxGeometry args={[0.05, 0.72, 0.54]} />
          <meshStandardMaterial color="#2f2d3f" roughness={0.7} />
        </mesh>
        <mesh position={[0.74, 0.36, 0]}>
          <boxGeometry args={[0.05, 0.72, 0.54]} />
          <meshStandardMaterial color="#2f2d3f" roughness={0.7} />
        </mesh>

        {/* Retro desktop monitor prop (foreshadowing Phase 6 Desktop Peek & Reactive Room) */}
        <group position={[-0.22, 0.77, -0.05]} rotation={[0, 0.16, 0]}>
          <mesh position={[0, 0.04, 0]}>
            <cylinderGeometry args={[0.07, 0.09, 0.025, 14]} />
            <meshStandardMaterial color="#2c2e42" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.12, -0.02]}>
            <boxGeometry args={[0.04, 0.14, 0.035]} />
            <meshStandardMaterial color="#2c2e42" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.25, 0]}>
            <boxGeometry args={[0.48, 0.31, 0.04]} />
            <meshStandardMaterial color="#25273a" roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.25, 0.022]}>
            <planeGeometry args={[0.43, 0.26]} />
            <meshBasicMaterial ref={monitorScreenMatRef} color="#7cc6fe" />
          </mesh>
        </group>

        {/* Warm ambient desk lamp */}
        <group position={[0.52, 0.77, 0.05]}>
          <mesh position={[0, 0.015, 0]}>
            <cylinderGeometry args={[0.075, 0.085, 0.03, 14]} />
            <meshStandardMaterial color="#3a384c" roughness={0.6} />
          </mesh>
          <mesh position={[0, 0.16, 0]}>
            <cylinderGeometry args={[0.014, 0.016, 0.28, 8]} />
            <meshStandardMaterial color="#4e4b66" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.31, 0]}>
            <coneGeometry args={[0.115, 0.13, 14, 1, true]} />
            <meshStandardMaterial color="#e8d6c3" roughness={0.65} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 0.27, 0]}>
            <sphereGeometry args={[0.038, 10, 10]} />
            <meshBasicMaterial ref={lampBulbMatRef} color="#ffd49c" />
          </mesh>
        </group>
      </group>

      {/* Floating wall shelf + cozy books on back-right */}
      <group position={[0.92, 1.56, -1.55]}>
        <mesh>
          <boxGeometry args={[0.78, 0.035, 0.18]} />
          <meshStandardMaterial color="#6e4e3a" roughness={0.8} />
        </mesh>
        <mesh position={[-0.2, 0.085, 0]}>
          <boxGeometry args={[0.045, 0.14, 0.11]} />
          <meshStandardMaterial color="#7e6bc4" roughness={0.8} />
        </mesh>
        <mesh position={[-0.14, 0.075, 0]}>
          <boxGeometry args={[0.04, 0.12, 0.11]} />
          <meshStandardMaterial color="#d4839f" roughness={0.8} />
        </mesh>
        <mesh position={[0.18, 0.06, 0]}>
          <cylinderGeometry args={[0.05, 0.042, 0.085, 10]} />
          <meshStandardMaterial color="#c99f7d" roughness={0.85} />
        </mesh>
        <mesh position={[0.18, 0.12, 0]}>
          <dodecahedronGeometry args={[0.052, 0]} />
          <meshStandardMaterial color="#5ca67c" roughness={0.85} />
        </mesh>
      </group>
    </group>
  );
}
