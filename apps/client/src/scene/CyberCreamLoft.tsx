import type { RoomQualityTier, RoomWeatherCondition } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { computeTurntableLightPosition } from '../engine/lookdev-qa.js';
import { buildCyberLoftGeometries } from './cyber-loft-props.js';
import {
  createCitySkylineTexture,
  createCodeMonitorCanvas,
  createCreamWallpaperTexture,
  createLavenderContactShadowTexture,
  createMoodWhiteboardCanvas,
  createNeonSignTexture,
  createPlushRugTexture,
  createProjectionCanvasSlot,
  createRetroMonitorCanvas,
  createWarmWoodFloorTexture,
} from './loft-textures.js';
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

const HDR_SIGN_TINT = new THREE.Color(1.48, 1.48, 1.48);
const HDR_CYAN_COLOR = new THREE.Color(0.36 * 1.48, 0.88 * 1.48, 0.92 * 1.48);
const HDR_CORAL_COLOR = new THREE.Color(1.0 * 1.45, 0.46 * 1.45, 0.56 * 1.45);

function rgbToHexCss(rgb: readonly [number, number, number]): string {
  const r = Math.min(255, Math.max(0, Math.round(rgb[0] * 255)));
  const g = Math.min(255, Math.max(0, Math.round(rgb[1] * 255)));
  const b = Math.min(255, Math.max(0, Math.round(rgb[2] * 255)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * 360° Dollhouse Cutaway Cyber-Neon Loft:
 * - All 4 walls (`FrontSide` inward) + open-top coffered ceiling (`y=3.05`, `FrontSide` `-Y`)
 *   auto-cull from outside during 360° Free Orbit so walls never block the camera.
 * - Preserves exact seated alignments (`y=0.44` chair, `y=0.388` sofa), all 7 zero-DC prop proxies,
 *   and strict mobile-cool budget (`DC <= 90`, `TRI <= 65k`, zero-GC `useFrame`).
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
    const citySkyline = createCitySkylineTexture();
    const codeMonitor = createCodeMonitorCanvas();
    const neekoEmblem = createNeonSignTexture('>_ NEEKO', 'CYBER LOFT // 01', '#6cf0ff', '#ff7eb6', 512, 128);
    const doorSign = createNeonSignTexture('NEEKO // LOFT-01', null, '#6cf0ff', '#ff7eb6', 512, 96);
    const doorKeypad = createNeonSignTexture('ACCESS', 'OWNER', '#5ce1e6', '#50fa7b', 192, 192);
    const monitor = createRetroMonitorCanvas(qualityTier === 'ultra');
    const whiteboard = createMoodWhiteboardCanvas();
    const projection = createProjectionCanvasSlot();
    return {
      wallpaper,
      woodFloor,
      rug,
      contactShadow,
      citySkyline,
      codeMonitor,
      neekoEmblem,
      doorSign,
      doorKeypad,
      monitor,
      whiteboard,
      projection,
    };
  }, [qualityTier]);

  const mergedGeos = useMemo(() => buildCyberLoftGeometries(), []);

  const sharedMats = useMemo(() => {
    const wall = new THREE.MeshStandardMaterial({
      map: textures.wallpaper ?? undefined,
      color: textures.wallpaper ? '#ffffff' : '#1d2038',
      roughness: 0.88,
      metalness: 0.08,
      side: THREE.FrontSide,
    });
    const ceiling = new THREE.MeshStandardMaterial({
      color: '#17192d',
      roughness: 0.9,
      metalness: 0.1,
      side: THREE.FrontSide,
    });
    const titaniumMetal = new THREE.MeshStandardMaterial({
      color: '#2c334d',
      roughness: 0.34,
      metalness: 0.68,
      side: THREE.FrontSide,
    });
    const darkGraphite = new THREE.MeshStandardMaterial({
      color: '#171a2b',
      roughness: 0.52,
      metalness: 0.25,
      side: THREE.FrontSide,
    });
    const baseboard = new THREE.MeshStandardMaterial({
      color: '#131526',
      roughness: 0.7,
      metalness: 0.2,
      side: THREE.FrontSide,
    });
    const cofferBeam = new THREE.MeshStandardMaterial({
      color: '#1c1f36',
      roughness: 0.75,
      metalness: 0.22,
      side: THREE.FrontSide,
    });
    const cyanHdr = new THREE.MeshBasicMaterial({
      color: HDR_CYAN_COLOR,
      toneMapped: false,
    });
    const coralHdr = new THREE.MeshBasicMaterial({
      color: HDR_CORAL_COLOR,
      toneMapped: false,
    });
    const sofaPlum = new THREE.MeshStandardMaterial({
      color: '#251e38',
      roughness: 0.86,
      metalness: 0.05,
    });
    const sofaBack = new THREE.MeshStandardMaterial({
      color: '#1e182e',
      roughness: 0.88,
      metalness: 0.05,
    });
    const plantLeaf = new THREE.MeshStandardMaterial({
      color: '#4de8b8',
      emissive: '#104a3c',
      emissiveIntensity: 0.45,
      roughness: 0.45,
    });
    const contactShadow = textures.contactShadow
      ? new THREE.MeshBasicMaterial({
          map: textures.contactShadow,
          transparent: true,
          opacity: 0.65,
          depthWrite: false,
        })
      : null;

    return {
      wall,
      ceiling,
      titaniumMetal,
      darkGraphite,
      baseboard,
      cofferBeam,
      cyanHdr,
      coralHdr,
      sofaPlum,
      sofaBack,
      plantLeaf,
      contactShadow,
    };
  }, [textures]);

  const starGeometry = useMemo(() => {
    const count = 42;
    const positions = new Float32Array(count * 3);
    let seed = 0x7a11;
    for (let i = 0; i < count; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      positions[i * 3] = ((seed % 1000) / 1000 - 0.5) * 1.18;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      positions[i * 3 + 1] = 0.08 + ((seed % 1000) / 1000) * 0.65;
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
      textures.citySkyline?.dispose();
      textures.codeMonitor?.dispose();
      textures.neekoEmblem?.dispose();
      textures.doorSign?.dispose();
      textures.doorKeypad?.dispose();
      textures.monitor.dispose();
      textures.whiteboard.dispose();
      textures.projection.dispose();
    };
  }, [scene, textures]);

  useEffect(() => {
    return () => {
      mergedGeos.dispose();
      starGeometry.dispose();
      sharedMats.wall.dispose();
      sharedMats.ceiling.dispose();
      sharedMats.titaniumMetal.dispose();
      sharedMats.darkGraphite.dispose();
      sharedMats.baseboard.dispose();
      sharedMats.cofferBeam.dispose();
      sharedMats.cyanHdr.dispose();
      sharedMats.coralHdr.dispose();
      sharedMats.sofaPlum.dispose();
      sharedMats.sofaBack.dispose();
      sharedMats.plantLeaf.dispose();
      sharedMats.contactShadow?.dispose();
    };
  }, [mergedGeos, sharedMats, starGeometry]);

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

    // 6. Update Cyber-OS Monitor & Holo Mood Board canvases ONLY when discrete text changes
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

      {/* Dark Satin Indigo-Walnut Herringbone Floor + Octagonal Cyber Stage Rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0.02]} receiveShadow>
        <planeGeometry args={[4.8, 3.76]} />
        <meshStandardMaterial
          map={textures.woodFloor ?? undefined}
          color={textures.woodFloor ? '#ffffff' : '#222338'}
          roughness={0.58}
          metalness={0.14}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, Math.PI / 8]} position={[0, 0.002, 0.06]} receiveShadow>
        <circleGeometry args={[1.06, 8]} />
        <meshStandardMaterial
          map={textures.rug ?? undefined}
          color={textures.rug ? '#ffffff' : '#221e3e'}
          roughness={0.9}
        />
      </mesh>

      {/* Real-time Avatar Blob Shadow (warm lavender #3A2E5C, zero ShadowMap) */}
      {sharedMats.contactShadow && (
        <mesh
          ref={blobShadowRef}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, 0.004, 0]}
          material={sharedMats.contactShadow}
        >
          <planeGeometry args={[0.92, 0.92]} />
        </mesh>
      )}

      {/* 360° Dollhouse Cutaway Shell: All 4 Walls + Coffered Ceiling use FrontSide inward */}
      {/* Back Wall (z=-1.86, facing +Z) */}
      <mesh position={[0, 1.525, -1.86]} material={sharedMats.wall}>
        <planeGeometry args={[4.8, 3.05]} />
      </mesh>
      {/* Front Wall (z=1.90, facing -Z inward -> culled when camera z > 1.90) */}
      <mesh position={[0, 1.525, 1.9]} rotation={[0, Math.PI, 0]} material={sharedMats.wall}>
        <planeGeometry args={[4.8, 3.05]} />
      </mesh>
      {/* Left Wall (x=-2.4, facing +X) */}
      <mesh position={[-2.4, 1.525, 0.02]} rotation={[0, Math.PI / 2, 0]} material={sharedMats.wall}>
        <planeGeometry args={[3.76, 3.05]} />
      </mesh>
      {/* Right Wall (x=2.4, facing -X) */}
      <mesh position={[2.4, 1.525, 0.02]} rotation={[0, -Math.PI / 2, 0]} material={sharedMats.wall}>
        <planeGeometry args={[3.76, 3.05]} />
      </mesh>
      {/* Coffered Ceiling (y=3.05, facing -Y downward -> culled from above) */}
      <mesh position={[0, 3.05, 0.02]} rotation={[Math.PI / 2, 0, 0]} material={sharedMats.ceiling}>
        <planeGeometry args={[4.8, 3.76]} />
      </mesh>

      {/* Batched Architectural & Prop Geometries (7 Draw Calls total) */}
      <mesh geometry={mergedGeos.titaniumMetal} material={sharedMats.titaniumMetal} />
      <mesh geometry={mergedGeos.darkGraphite} material={sharedMats.darkGraphite} />
      <mesh geometry={mergedGeos.inwardBaseboards} material={sharedMats.baseboard} />
      <mesh geometry={mergedGeos.cyanHdrAccents} material={sharedMats.cyanHdr} />
      <mesh geometry={mergedGeos.coralHdrAccents} material={sharedMats.coralHdr} />
      <mesh geometry={mergedGeos.cofferBeams} material={sharedMats.cofferBeam} />
      <mesh geometry={mergedGeos.sofaArmrests} material={sharedMats.sofaBack} receiveShadow />
      <mesh geometry={mergedGeos.cyberPlantLeaves} material={sharedMats.plantLeaf} />

      {/* Theme-Reactive Dual HDR Ceiling Neon Coves */}
      <mesh geometry={mergedGeos.dynamicNeonCoves}>
        <meshBasicMaterial ref={neonMatRef} color="#6cf0ff" toneMapped={false} />
      </mesh>

      {/* ZONE: Recessed Panoramic Cyber Bay Window (`[-1.26, 1.54, -1.82]`) */}
      <group position={[-1.26, 1.54, -1.82]}>
        <mesh position={[0, 0, -0.02]}>
          <planeGeometry args={[1.28, 1.64]} />
          <meshBasicMaterial ref={skyMatRef} color="#3a4c7a" />
        </mesh>
        <points position={[0, 0, -0.015]} geometry={starGeometry}>
          <pointsMaterial ref={starsMatRef} color="#fff9e6" size={0.032} transparent opacity={0} toneMapped={false} />
        </points>
        {textures.citySkyline && (
          <mesh position={[0, 0, -0.008]}>
            <planeGeometry args={[1.28, 1.64]} />
            <meshBasicMaterial map={textures.citySkyline} transparent depthWrite={false} />
          </mesh>
        )}
        {particleCount > 0 && (
          <instancedMesh ref={weatherInstancedRef} args={[undefined, undefined, particleCount]} visible={false}>
            <planeGeometry args={[1, 1]} />
            <meshBasicMaterial ref={weatherMatRef} color="#a8d8ff" transparent opacity={0.7} depthWrite={false} />
          </instancedMesh>
        )}
      </group>

      {/* ZONE: Cyber Sliding Door Signage & Frosted Glass Slit (`[2.37, 0, -1.15]`) */}
      <mesh position={[2.346, 1.11, -1.15]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[0.095, 2.08]} />
        <meshBasicMaterial color="#4de8ff" transparent opacity={0.56} toneMapped={false} />
      </mesh>
      {textures.doorSign && (
        <mesh position={[2.344, 2.38, -1.15]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[0.88, 0.16]} />
          <meshBasicMaterial map={textures.doorSign} toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}
      {textures.doorKeypad && (
        <mesh position={[2.348, 1.18, -0.54]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[0.14, 0.17]} />
          <meshBasicMaterial map={textures.doorKeypad} toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}

      {/* ZONE: Cyber-Gamer Battlestation Desk Contact AO, Screens, PC Glass, Lamp Halo & Chair */}
      {sharedMats.contactShadow && (
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0.28, 0.003, -1.3]}
          material={sharedMats.contactShadow}
        >
          <planeGeometry args={[2.0, 1.05]} />
        </mesh>
      )}
      {/* Primary Curved-Bezel Cyber-OS Monitor Screen */}
      <group position={[0.12, 1.02, -1.36]} rotation={[0, 0.14, 0]}>
        <mesh position={[0, 0, 0.022]}>
          <planeGeometry args={[0.48, 0.29]} />
          <meshBasicMaterial map={textures.monitor.texture ?? undefined} color="#ffffff" />
        </mesh>
      </group>
      {/* Vertical Syntax-Highlighted Code Side Monitor Screen */}
      <group position={[-0.28, 0.98, -1.25]} rotation={[0, 0.42, 0]}>
        <mesh position={[0, 0, 0.017]}>
          <planeGeometry args={[0.22, 0.31]} />
          <meshBasicMaterial map={textures.codeMonitor ?? undefined} color="#ffffff" />
        </mesh>
      </group>
      {/* Under-Desk Mini-ITX PC Tower Tempered Glass Panel */}
      <mesh position={[0.758, 0.23, -1.32]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[0.36, 0.38]} />
        <meshStandardMaterial color="#182442" transparent opacity={0.32} roughness={0.14} metalness={0.6} />
      </mesh>
      {/* Cantilevered Cyber Halo Ring Desk Lamp Head (aligned to desk_lamp [0.84, 1.06, -1.24]) */}
      <mesh position={[0.84, 1.08, -1.24]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.09, 0.014, 10, 24]} />
        <meshBasicMaterial ref={lampBulbMatRef} color="#ffdfb0" toneMapped={false} />
      </mesh>
      <mesh position={[0.84, 1.095, -1.24]} material={sharedMats.titaniumMetal}>
        <cylinderGeometry args={[0.105, 0.105, 0.012, 18]} />
      </mesh>
      {/* Ergonomic Cyber Gaming Chair Seat Cushion (`[0.28, 0, -0.84]`, top strictly y = 0.44) */}
      <mesh position={[0.28, 0.415, -0.84]} material={sharedMats.sofaPlum} receiveShadow>
        <boxGeometry args={[0.4, 0.05, 0.38]} />
      </mesh>

      {/* ZONE: Modular Cyber Lounge Sofa (`[-1.28, 0, 0.34]`, seat top strictly y = 0.388) & Side Table */}
      {sharedMats.contactShadow && (
        <mesh
          rotation={[-Math.PI / 2, 0, Math.PI / 2]}
          position={[-1.28, 0.003, 0.34]}
          material={sharedMats.contactShadow}
        >
          <planeGeometry args={[1.6, 1.05]} />
        </mesh>
      )}
      <mesh position={[-1.24, 0.299, 0.34]} rotation={[0, Math.PI / 2, 0]} material={sharedMats.sofaPlum} receiveShadow>
        <boxGeometry args={[1.18, 0.178, 0.68]} />
      </mesh>
      <group position={[-1.53, 0.5, 0.34]} rotation={[0, Math.PI / 2, 0]}>
        <mesh rotation={[-0.14, 0, 0]} material={sharedMats.sofaBack} receiveShadow>
          <boxGeometry args={[1.24, 0.44, 0.18]} />
        </mesh>
      </group>
      {/* Cyan (#5CE1E6) & Coral (#FF758F) Lounge Pillows */}
      <mesh position={[-1.38, 0.46, 0.0]} rotation={[0.18, Math.PI / 2 + 0.2, 0.12]}>
        <boxGeometry args={[0.25, 0.23, 0.1]} />
        <meshStandardMaterial color="#5CE1E6" roughness={0.85} />
      </mesh>
      <mesh position={[-1.38, 0.46, 0.68]} rotation={[-0.18, Math.PI / 2 - 0.2, 0.12]}>
        <boxGeometry args={[0.25, 0.23, 0.1]} />
        <meshStandardMaterial color="#FF758F" roughness={0.85} />
      </mesh>
      {/* Sleek Smoked Acrylic Side Table Top */}
      <mesh position={[-1.36, 0.415, 1.26]}>
        <cylinderGeometry args={[0.19, 0.19, 0.016, 24]} />
        <meshStandardMaterial color="#283558" transparent opacity={0.62} roughness={0.18} metalness={0.35} />
      </mesh>

      {/* ZONE: Cinema Media Wall Screen (`[1.86, 1.56, 0.34]`, opposite Sofa) */}
      <mesh position={[1.832, 1.56, 0.34]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[1.48, 0.84]} />
        <meshBasicMaterial map={textures.projection.texture ?? undefined} color="#ffffff" />
      </mesh>

      {/* Back Wall Decor: `>_ NEEKO` Pixel Neon Emblem & Holo Mood Board */}
      {textures.neekoEmblem && (
        <mesh position={[0.12, 2.24, -1.845]}>
          <planeGeometry args={[0.92, 0.23]} />
          <meshBasicMaterial map={textures.neekoEmblem} toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}
      <mesh position={[1.24, 1.6, -1.812]}>
        <planeGeometry args={[0.86, 0.56]} />
        <meshBasicMaterial map={textures.whiteboard.texture ?? undefined} color="#ffffff" />
      </mesh>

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
