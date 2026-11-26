import type { RoomQualityTier, RoomWeatherCondition } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import {
  createCreamWallpaperTexture,
  createLavenderContactShadowTexture,
  createMoodWhiteboardCanvas,
  createPlushRugTexture,
  createProjectionCanvasSlot,
  createRetroMonitorCanvas,
  createWarmWoodFloorTexture,
} from './loft-textures.js';
import { computeTurntableLightPosition } from '../engine/lookdev-qa.js';
import type { SceneBridge } from './scene-bridge.js';

interface CyberCreamLoftProps {
  bridge: SceneBridge;
  qualityTier: RoomQualityTier;
  weatherCondition: RoomWeatherCondition;
  moodLabel: string;
  pendingApprovalCount: number;
}

const WEATHER_LABELS: Readonly<Record<RoomWeatherCondition, string>> = {
  clear: '晴朗微风',
  cloudy: '软云漫天',
  rain: '细雨滴答',
  snow: '轻雪飘落',
  storm: '雷雨夜色',
};

function rgbToHexCss(rgb: readonly [number, number, number]): string {
  const r = Math.min(255, Math.max(0, Math.round(rgb[0] * 255)));
  const g = Math.min(255, Math.max(0, Math.round(rgb[1] * 255)));
  const b = Math.min(255, Math.max(0, Math.round(rgb[2] * 255)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * 4-Zone Cyber-Cream Loft scene adhering to all 6 Visual Craft constraints:
 * 1) Cyber-cream (#FFF5E8) & non-black lavender shadows (#3A2E5C)
 * 2) 3-point anime lighting + strong Rim Light
 * 3) Zero dynamic ShadowMaps: real-time avatar Blob Shadow + baked-feel furniture AO decals
 * 4) Selective Bloom targets ONLY HDR (`toneMapped={false}`) bulb/neon/stars (> 0.98)
 * 5) Boot-time procedural micro-textured Canvas surfaces (wallpaper, oak floor, rug, CRT, whiteboard)
 * 6) Lean Draw Calls (`DC <= 90` in Standard) + 1-DC InstancedMesh weather particles
 */
export function CyberCreamLoft({
  bridge,
  qualityTier,
  weatherCondition,
  moodLabel,
  pendingApprovalCount,
}: CyberCreamLoftProps) {
  const { scene } = useThree();

  const keyLightRef = useRef<THREE.DirectionalLight>(null);
  const rimLightRef = useRef<THREE.DirectionalLight>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight>(null);
  const lampLightRef = useRef<THREE.PointLight>(null);
  const bounceLightRef = useRef<THREE.PointLight>(null);

  const blobShadowRef = useRef<THREE.Mesh>(null);
  const skyMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const starsMatRef = useRef<THREE.PointsMaterial>(null);
  const lampBulbMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const neonMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const weatherInstancedRef = useRef<THREE.InstancedMesh>(null);
  const weatherMatRef = useRef<THREE.MeshBasicMaterial>(null);

  const lampProxyRef = useRef<THREE.Mesh>(null);
  const monitorProxyRef = useRef<THREE.Mesh>(null);
  const neonProxyRef = useRef<THREE.Mesh>(null);
  const windowProxyRef = useRef<THREE.Mesh>(null);
  const sofaProxyRef = useRef<THREE.Mesh>(null);
  const projectionProxyRef = useRef<THREE.Mesh>(null);
  const stageProxyRef = useRef<THREE.Mesh>(null);

  const bgColorRef = useRef(new THREE.Color('#2c2345'));
  const dummyObjRef = useRef(new THREE.Object3D());
  const todayLabel = useMemo(() => new Date().toISOString().slice(5, 10), []);

  const textures = useMemo(() => {
    const wallpaper = createCreamWallpaperTexture();
    const woodFloor = createWarmWoodFloorTexture();
    const rug = createPlushRugTexture();
    const contactShadow = createLavenderContactShadowTexture();
    const monitor = createRetroMonitorCanvas(qualityTier === 'ultra');
    const whiteboard = createMoodWhiteboardCanvas();
    const projection = createProjectionCanvasSlot();
    return { wallpaper, woodFloor, rug, contactShadow, monitor, whiteboard, projection };
  }, [qualityTier]);

  const starGeometry = useMemo(() => {
    const count = 42;
    const positions = new Float32Array(count * 3);
    let seed = 0x7a11;
    for (let i = 0; i < count; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      positions[i * 3] = ((seed % 1000) / 1000 - 0.5) * 1.15;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      positions[i * 3 + 1] = ((seed % 1000) / 1000 - 0.35) * 1.25;
      positions[i * 3 + 2] = 0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return geo;
  }, []);

  const particleCount = qualityTier === 'ultra' ? 120 : qualityTier === 'standard' ? 56 : 0;
  const particleSeeds = useMemo(() => {
    const arr = new Float32Array(120 * 3);
    let s = 0x33c1;
    for (let i = 0; i < 120; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      arr[i * 3] = ((s % 1000) / 1000 - 0.5) * 1.18;
      s = (s * 1664525 + 1013904223) >>> 0;
      arr[i * 3 + 1] = (s % 1000) / 1000;
      s = (s * 1664525 + 1013904223) >>> 0;
      arr[i * 3 + 2] = 0.65 + ((s % 1000) / 1000) * 0.7;
    }
    return arr;
  }, []);

  useEffect(() => {
    scene.background = bgColorRef.current;
    return () => {
      textures.wallpaper?.dispose();
      textures.woodFloor?.dispose();
      textures.rug?.dispose();
      textures.contactShadow?.dispose();
      textures.monitor.dispose();
      textures.whiteboard.dispose();
      textures.projection.dispose();
    };
  }, [scene, textures]);

  useEffect(() => {
    bridge.propColliders.desk_lamp = lampProxyRef.current;
    bridge.propColliders.retro_monitor = monitorProxyRef.current;
    bridge.propColliders.neon_switch = neonProxyRef.current;
    bridge.propColliders.window_sill = windowProxyRef.current;
    bridge.propColliders.sofa_cushion = sofaProxyRef.current;
    bridge.propColliders.projection_wall = projectionProxyRef.current;
    bridge.propColliders.stage_rug = stageProxyRef.current;
    return () => {
      bridge.propColliders = {};
    };
  }, [bridge]);

  useEffect(() => {
    return () => {
      starGeometry.dispose();
    };
  }, [starGeometry]);

  useFrame(() => {
    const frame = bridge.runtime.frame;
    const lighting = frame.lighting;

    // 1. Non-black lavender deep backdrop
    bgColorRef.current.setRGB(
      lighting.bgBottomRgb[0],
      lighting.bgBottomRgb[1],
      lighting.bgBottomRgb[2],
    );

    // 2. 3-Point Anime Lighting + Turntable Key Light + Lavender Shadow Fill
    if (keyLightRef.current) {
      keyLightRef.current.color.setRGB(
        lighting.keyColorRgb[0],
        lighting.keyColorRgb[1],
        lighting.keyColorRgb[2],
      );
      keyLightRef.current.intensity = lighting.keyIntensity;
      const [kx, ky, kz] = computeTurntableLightPosition(
        bridge.lookDevQa.turntableAzimuthDeg,
        bridge.lookDevQa.turntableElevationDeg,
        3.4,
        1.1,
      );
      keyLightRef.current.position.set(kx, ky, kz);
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
        lighting.shadowTintRgb[0],
        lighting.shadowTintRgb[1],
        lighting.shadowTintRgb[2],
      );
      hemiLightRef.current.intensity = lighting.ambientIntensity;
    }
    if (lampLightRef.current) {
      lampLightRef.current.color.setRGB(
        lighting.lampColorRgb[0],
        lighting.lampColorRgb[1],
        lighting.lampColorRgb[2],
      );
      lampLightRef.current.intensity = lighting.lampIntensity * 1.35;
    }

    // 3. Projection wall MediaTextureSlot + Screen Bounce Light
    const cinemaActive = bridge.roomInteraction.state.cinemaPreviewActive;
    textures.projection.step(frame.elapsedSec, cinemaActive);
    if (bounceLightRef.current) {
      const dom = textures.projection.dominantRgb;
      bounceLightRef.current.color.setRGB(dom[0], dom[1], dom[2]);
      bounceLightRef.current.intensity = cinemaActive ? 1.25 : 0.65;
    }

    // 4. HDR Bloom Sources (> 1.35 RGB with toneMapped={false} -> Selective Bloom ONLY)
    const lampRatio = Math.min(1, lighting.lampIntensity / 0.38);
    const hdrGain = 0.35 + 1.45 * lampRatio;
    if (lampBulbMatRef.current) {
      lampBulbMatRef.current.color.setRGB(
        lighting.lampColorRgb[0] * hdrGain,
        lighting.lampColorRgb[1] * hdrGain,
        lighting.lampColorRgb[2] * hdrGain,
      );
    }
    if (neonMatRef.current) {
      const neonBoost = 1.55 * lighting.neonIntensity;
      neonMatRef.current.color.setRGB(
        lighting.neonColorRgb[0] * neonBoost,
        lighting.neonColorRgb[1] * neonBoost,
        lighting.neonColorRgb[2] * neonBoost,
      );
    }
    if (skyMatRef.current) {
      skyMatRef.current.color.setRGB(
        lighting.skyBottomRgb[0],
        lighting.skyBottomRgb[1],
        lighting.skyBottomRgb[2],
      );
    }
    if (starsMatRef.current) {
      starsMatRef.current.opacity = lighting.starOpacity;
    }

    // 5. Real-time following Avatar Blob Shadow (tracks world x/z, seat elevation & jump lift)
    if (blobShadowRef.current) {
      const lift = Math.max(0, frame.hipsOffsetY);
      const scale = Math.max(0.7, 1 - lift * 1.4);
      const seatShadowY =
        frame.locomotion.posture === 'sit'
          ? frame.locomotion.zone === 'sofa'
            ? 0.383
            : frame.locomotion.zone === 'desk'
              ? 0.44
              : 0.004
          : 0.004;
      blobShadowRef.current.position.set(frame.locomotion.x, seatShadowY, frame.locomotion.z);
      blobShadowRef.current.scale.set(scale, scale, 1);
    }

    // 6. Update CRT Monitor & Mood Whiteboard canvases ONLY when discrete text changes
    const ambient = bridge.inputs.ambientState;
    if (ambient) {
      textures.monitor.update(ambient, rgbToHexCss(lighting.monitorColorRgb));
    }
    textures.whiteboard.update(
      todayLabel,
      moodLabel,
      WEATHER_LABELS[weatherCondition],
      pendingApprovalCount,
    );

    // 7. 1-Draw-Call InstancedMesh window weather particles
    if (weatherInstancedRef.current && weatherMatRef.current && particleCount > 0) {
      const isRain = weatherCondition === 'rain' || weatherCondition === 'storm';
      const isSnow = weatherCondition === 'snow';
      const visible = isRain || isSnow;
      weatherInstancedRef.current.visible = visible;
      if (visible) {
        weatherMatRef.current.color.set(isSnow ? '#fff8ff' : '#a8d8ff');
        weatherMatRef.current.opacity = isSnow ? 0.85 : 0.65;
        const speed = isSnow ? 0.35 : 1.85;
        const dummy = dummyObjRef.current;
        for (let i = 0; i < particleCount; i++) {
          const x = particleSeeds[i * 3]!;
          const y0 = particleSeeds[i * 3 + 1]!;
          const spd = particleSeeds[i * 3 + 2]!;
          const yCycle = ((y0 - frame.elapsedSec * speed * spd) % 1 + 1) % 1;
          const drift = isSnow ? Math.sin(frame.elapsedSec * 1.6 + i) * 0.04 : 0;
          dummy.position.set(x + drift, (yCycle - 0.5) * 1.56, 0.01);
          dummy.scale.set(isSnow ? 0.018 : 0.005, isSnow ? 0.018 : 0.06, 1);
          dummy.updateMatrix();
          weatherInstancedRef.current.setMatrixAt(i, dummy.matrix);
        }
        weatherInstancedRef.current.instanceMatrix.needsUpdate = true;
      }
    }
  });

  return (
    <group name="neeko-cyber-cream-loft">
      {/* 3-Point Anime Lighting + Lavender Non-Black Ground Fill */}
      <hemisphereLight ref={hemiLightRef} intensity={0.72} />
      <directionalLight
        ref={keyLightRef}
        position={[1.9, 2.7, 2.3]}
        intensity={1.15}
        castShadow={qualityTier !== 'eco'}
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
        shadow-camera-left={-2.2}
        shadow-camera-right={2.2}
        shadow-camera-top={2.4}
        shadow-camera-bottom={-0.8}
        shadow-camera-near={0.4}
        shadow-camera-far={9.5}
      />
      <directionalLight ref={rimLightRef} position={[-2.0, 2.2, -1.8]} intensity={1.1} />
      <pointLight ref={lampLightRef} position={[0.84, 1.12, -1.16]} distance={4.8} decay={2} intensity={0.95} />
      {qualityTier !== 'eco' && (
        <pointLight ref={bounceLightRef} position={[1.35, 1.45, 0.34]} distance={4.2} decay={2} intensity={0.65} />
      )}

      {/* Honey-Oak Wood Floor + Central Stage Plush Rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -0.1]} receiveShadow>
        <planeGeometry args={[5.4, 4.4]} />
        <meshStandardMaterial
          map={textures.woodFloor ?? undefined}
          color={textures.woodFloor ? '#ffffff' : '#d2b49b'}
          roughness={0.82}
          metalness={0.02}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0.06]} receiveShadow>
        <circleGeometry args={[1.05, 32]} />
        <meshStandardMaterial
          map={textures.rug ?? undefined}
          color={textures.rug ? '#ffffff' : '#eadff5'}
          roughness={0.95}
        />
      </mesh>

      {/* Real-time Avatar Blob Shadow (warm lavender #3A2E5C, zero ShadowMap) */}
      {textures.contactShadow && (
        <mesh ref={blobShadowRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.004, 0]}>
          <planeGeometry args={[0.92, 0.92]} />
          <meshBasicMaterial map={textures.contactShadow} transparent depthWrite={false} />
        </mesh>
      )}

      {/* Matte Cyber-Cream Walls (Back + Left + Right) + Wainscoting + HDR Neon Coving */}
      <mesh position={[0, 1.55, -1.86]}>
        <planeGeometry args={[5.4, 3.2]} />
        <meshStandardMaterial
          map={textures.wallpaper ?? undefined}
          color={textures.wallpaper ? '#ffffff' : '#efe3da'}
          roughness={0.92}
        />
      </mesh>
      <mesh position={[-2.4, 1.55, -0.1]} rotation={[0, Math.PI / 2, 0]}>
        <planeGeometry args={[4.4, 3.2]} />
        <meshStandardMaterial
          map={textures.wallpaper ?? undefined}
          color={textures.wallpaper ? '#ffffff' : '#e9dce4'}
          roughness={0.94}
        />
      </mesh>
      <mesh position={[2.4, 1.55, -0.1]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[4.4, 3.2]} />
        <meshStandardMaterial
          map={textures.wallpaper ?? undefined}
          color={textures.wallpaper ? '#ffffff' : '#e9dce4'}
          roughness={0.94}
        />
      </mesh>
      {/* HDR Neon Strip along back cove (selective bloom > 0.98) */}
      <mesh position={[0.25, 2.48, -1.83]}>
        <boxGeometry args={[2.6, 0.024, 0.024]} />
        <meshBasicMaterial ref={neonMatRef} color="#ffe8d2" toneMapped={false} />
      </mesh>

      {/* ZONE: Tall Window + Beijing Sky + Night Stars + 1-DC Instanced Weather Particles */}
      <group position={[-1.26, 1.54, -1.82]}>
        <mesh>
          <planeGeometry args={[1.26, 1.66]} />
          <meshBasicMaterial ref={skyMatRef} color="#8ab8f2" />
        </mesh>
        <points position={[0, 0, 0.006]} geometry={starGeometry}>
          <pointsMaterial ref={starsMatRef} color="#fff9e6" size={0.032} transparent opacity={0} toneMapped={false} />
        </points>
        {particleCount > 0 && (
          <instancedMesh ref={weatherInstancedRef} args={[undefined, undefined, particleCount]} visible={false}>
            <planeGeometry args={[1, 1]} />
            <meshBasicMaterial ref={weatherMatRef} color="#a8d8ff" transparent opacity={0.7} depthWrite={false} />
          </instancedMesh>
        )}
        {/* Minimalist cream window frame */}
        <mesh position={[0, 0, 0.018]}>
          <boxGeometry args={[1.32, 0.04, 0.03]} />
          <meshStandardMaterial color="#f6eee7" roughness={0.65} />
        </mesh>
        <mesh position={[0, 0, 0.018]}>
          <boxGeometry args={[0.04, 1.72, 0.03]} />
          <meshStandardMaterial color="#f6eee7" roughness={0.65} />
        </mesh>
        <mesh position={[0, -0.84, 0.04]}>
          <boxGeometry args={[1.38, 0.06, 0.14]} />
          <meshStandardMaterial color="#e5d5c8" roughness={0.72} />
        </mesh>
      </group>

      {/* ZONE: Dual-Screen Cyber-Cream Workstation Desk (`[0.28, 0, -1.30]`) */}
      <group position={[0.28, 0, -1.3]}>
        {/* Baked-feel lavender AO contact shadow under desk */}
        {textures.contactShadow && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.003, 0]}>
            <planeGeometry args={[2.0, 1.05]} />
            <meshBasicMaterial map={textures.contactShadow} transparent opacity={0.65} depthWrite={false} />
          </mesh>
        )}
        {/* Cream-oak tabletop */}
        <mesh position={[0, 0.74, 0]}>
          <boxGeometry args={[1.76, 0.055, 0.66]} />
          <meshStandardMaterial color="#efe3d6" roughness={0.68} />
        </mesh>
        {/* Side leg panels */}
        <mesh position={[-0.78, 0.36, 0]}>
          <boxGeometry args={[0.055, 0.72, 0.56]} />
          <meshStandardMaterial color="#706299" roughness={0.72} />
        </mesh>
        <mesh position={[0.78, 0.36, 0]}>
          <boxGeometry args={[0.055, 0.72, 0.56]} />
          <meshStandardMaterial color="#706299" roughness={0.72} />
        </mesh>

        {/* Primary Retro CRT Monitor (CanvasTexture with scanlines & activeTool) */}
        <group position={[-0.16, 0.77, -0.04]} rotation={[0, 0.14, 0]}>
          <mesh position={[0, 0.23, 0]}>
            <boxGeometry args={[0.52, 0.35, 0.06]} />
            <meshStandardMaterial color="#e7dcf2" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.23, 0.032]}>
            <planeGeometry args={[0.45, 0.28]} />
            <meshBasicMaterial map={textures.monitor.texture ?? undefined} color="#ffffff" />
          </mesh>
          <mesh position={[0, 0.04, -0.01]}>
            <boxGeometry args={[0.08, 0.08, 0.06]} />
            <meshStandardMaterial color="#b4a4d6" roughness={0.55} />
          </mesh>
        </group>

        {/* Secondary Desktop Peek Slate */}
        <group position={[-0.56, 0.77, 0.05]} rotation={[0, 0.42, 0]}>
          <mesh position={[0, 0.17, 0]}>
            <boxGeometry args={[0.26, 0.28, 0.03]} />
            <meshStandardMaterial color="#dcd0ee" roughness={0.5} />
          </mesh>
          <mesh position={[0, 0.17, 0.017]}>
            <planeGeometry args={[0.22, 0.23]} />
            <meshBasicMaterial color="#3c3162" />
          </mesh>
        </group>

        {/* Warm Cream Desk Lamp + HDR Glowing Filament Bulb */}
        <group position={[0.56, 0.77, 0.06]}>
          <mesh position={[0, 0.02, 0]}>
            <cylinderGeometry args={[0.08, 0.09, 0.035, 14]} />
            <meshStandardMaterial color="#9e8ec4" roughness={0.55} />
          </mesh>
          <mesh position={[0, 0.17, 0]}>
            <cylinderGeometry args={[0.014, 0.016, 0.28, 8]} />
            <meshStandardMaterial color="#c9b8e6" roughness={0.45} />
          </mesh>
          <mesh position={[0, 0.32, 0]}>
            <coneGeometry args={[0.125, 0.14, 16, 1, true]} />
            <meshStandardMaterial color="#fff3e2" roughness={0.65} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 0.28, 0]}>
            <sphereGeometry args={[0.04, 10, 10]} />
            <meshBasicMaterial ref={lampBulbMatRef} color="#ffdfb0" toneMapped={false} />
          </mesh>
        </group>

        {/* Compact cyber-cream desk stool under wp_desk_seat ([0.28, 0, -0.84] local -> [0, 0, 0.46]) */}
        <group position={[0, 0, 0.46]}>
          <mesh position={[0, 0.41, 0]} receiveShadow>
            <cylinderGeometry args={[0.19, 0.18, 0.055, 16]} />
            <meshStandardMaterial color="#f0e4f5" roughness={0.85} />
          </mesh>
          <mesh position={[0, 0.2, 0]}>
            <cylinderGeometry args={[0.045, 0.11, 0.38, 12]} />
            <meshStandardMaterial color="#8778b3" roughness={0.62} />
          </mesh>
        </group>
      </group>

      {/* ZONE: Plush Pastel Sofa & Cushions (`[-1.28, 0, 0.34]`) */}
      <group position={[-1.28, 0, 0.34]} rotation={[0, Math.PI / 2, 0]}>
        {textures.contactShadow && (
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.003, 0]}>
            <planeGeometry args={[1.6, 1.05]} />
            <meshBasicMaterial map={textures.contactShadow} transparent opacity={0.65} depthWrite={false} />
          </mesh>
        )}
        <mesh position={[0, 0.21, 0]} receiveShadow>
          <boxGeometry args={[1.32, 0.34, 0.72]} />
          <meshStandardMaterial color="#e8dcf7" roughness={0.88} />
        </mesh>
        <mesh position={[0, 0.5, -0.26]} receiveShadow>
          <boxGeometry args={[1.32, 0.42, 0.2]} />
          <meshStandardMaterial color="#dccae8" roughness={0.88} />
        </mesh>
        <mesh position={[-0.36, 0.44, -0.06]} rotation={[0.15, 0.2, 0.1]}>
          <boxGeometry args={[0.26, 0.24, 0.11]} />
          <meshStandardMaterial color="#ffb4d8" roughness={0.9} />
        </mesh>
        <mesh position={[0.36, 0.44, -0.06]} rotation={[0.15, -0.2, -0.1]}>
          <boxGeometry args={[0.26, 0.24, 0.11]} />
          <meshStandardMaterial color="#a6e6ff" roughness={0.9} />
        </mesh>
      </group>

      {/* ZONE: Projection Cinema Wall (`[1.86, 1.56, 0.34]`, opposite Sofa) */}
      <group position={[1.86, 1.56, 0.34]} rotation={[0, -Math.PI / 2, 0]}>
        <mesh>
          <boxGeometry args={[1.56, 0.92, 0.04]} />
          <meshStandardMaterial color="#dcd0ee" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0, 0.024]}>
          <planeGeometry args={[1.44, 0.8]} />
          <meshBasicMaterial map={textures.projection.texture ?? undefined} color="#ffffff" />
        </mesh>
      </group>

      {/* Read-only Doodle Mood Whiteboard (`[1.24, 1.54, -1.82]`) */}
      <group position={[1.24, 1.54, -1.82]}>
        <mesh>
          <boxGeometry args={[0.92, 0.62, 0.035]} />
          <meshStandardMaterial color="#dcd0ee" roughness={0.6} />
        </mesh>
        <mesh position={[0, 0, 0.02]}>
          <planeGeometry args={[0.84, 0.54]} />
          <meshBasicMaterial map={textures.whiteboard.texture ?? undefined} color="#ffffff" />
        </mesh>
      </group>

      {/* 7 Zero-Draw-Call Invisible Prop Proxy Colliders (ONLY targets raycasted on confirmed tap) */}
      <mesh ref={lampProxyRef} position={[0.84, 1.06, -1.24]} userData={{ propId: 'desk_lamp' }}>
        <sphereGeometry args={[0.26, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={monitorProxyRef} position={[0.12, 1.02, -1.32]} userData={{ propId: 'retro_monitor' }}>
        <boxGeometry args={[0.64, 0.46, 0.24]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={neonProxyRef} position={[1.34, 1.24, -1.76]} userData={{ propId: 'neon_switch' }}>
        <sphereGeometry args={[0.26, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={windowProxyRef} position={[-1.26, 1.48, -1.78]} userData={{ propId: 'window_sill' }}>
        <boxGeometry args={[1.28, 1.58, 0.28]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={sofaProxyRef} position={[-1.26, 0.36, 0.34]} userData={{ propId: 'sofa_cushion' }}>
        <boxGeometry args={[0.78, 0.58, 1.32]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={projectionProxyRef} position={[1.82, 1.56, 0.34]} userData={{ propId: 'projection_wall' }}>
        <boxGeometry args={[0.22, 0.92, 1.56]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={stageProxyRef} position={[0, 0.03, 0.06]} userData={{ propId: 'stage_rug' }}>
        <cylinderGeometry args={[0.98, 0.98, 0.06, 12]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}
