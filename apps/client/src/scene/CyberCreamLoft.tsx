import type { RoomQualityTier, RoomWeatherCondition } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { computeTurntableLightPositionInto } from '../engine/lookdev-qa.js';
import { applyRoomLight } from './room-light.js';
import { WindowRays } from './WindowRays.js';
import {
  buildCyberLoftGeometries,
  LOFT_ROOF_PITCH_RAD,
} from './cyber-loft-props.js';
import {
  createCatFacePillowTexture,
  createCatTowerCubbyTexture,
  createCitySkylineTexture,
  createCodeMonitorCanvas,
  createCreamWallpaperTexture,
  createFrostedDoorPanelTexture,
  createGeminiDoorSignTexture,
  createGeminiStarHoloTexture,
  createLavenderContactShadowTexture,
  createMoodWhiteboardCanvas,
  createPixelCatHoloTexture,
  createPlushRugTexture,
  createProjectionCanvasSlot,
  createRetroMonitorCanvas,
  createSoundbarVisualizerTexture,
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

const HDR_SIGN_TINT = new THREE.Color(2.05, 2.05, 2.05);
const HDR_ASTRAL_BLUE = new THREE.Color(0.26 * 2.15, 0.52 * 2.15, 0.96 * 2.15);
const HDR_ASTRAL_VIOLET = new THREE.Color(0.61 * 2.05, 0.45 * 2.05, 0.8 * 2.05);
const HDR_ASTRAL_PINK = new THREE.Color(0.96 * 2.0, 0.45 * 2.0, 0.71 * 2.0);
const PC_FAN_Y: readonly [number, number, number] = [0.86, 0.97, 1.08];
const PC_FAN_DIR: readonly [number, number, number] = [1, -0.9, 1.1];

function rgbToHexCss(rgb: readonly [number, number, number]): string {
  const r = Math.min(255, Math.max(0, Math.round(rgb[0] * 255)));
  const g = Math.min(255, Math.max(0, Math.round(rgb[1] * 255)));
  const b = Math.min(255, Math.max(0, Math.round(rgb[2] * 255)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * 360° Dollhouse Cutaway Astral Glass Lab × Gemini Catgirl Loft:
 * - All walls, pitched skylight roof, back-wall mounts, and right-wall door elements use inward `FrontSide`
 *   culling so 360° Free Orbit never shows floating outer handles, window skeletons, or roof coves.
 * - Keeps `wp_stage_center` unobstructed, aligns straight-edged frosted glass L-desk to `obs_desk`,
 *   tucks cat climbing tower into `obs_cat_tower`, and operates well within `DC <= 90`, `TRI <= 65k`.
 */
export function CyberCreamLoft({
  bridge,
  qualityTier,
  weatherCondition,
  moodLabel,
  pendingApprovalCount,
}: CyberCreamLoftProps) {
  const { scene, gl } = useThree();

  const keyLightRef = useRef<THREE.DirectionalLight>(null);
  const fillLightRef = useRef<THREE.DirectionalLight>(null);
  const rimLightRef = useRef<THREE.DirectionalLight>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight>(null);
  const lampLightRef = useRef<THREE.PointLight>(null);
  const bounceLightRef = useRef<THREE.PointLight>(null);

  const blobShadowRef = useRef<THREE.Mesh>(null);
  const skyMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const skylightSkyMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const starsMatRef = useRef<THREE.PointsMaterial>(null);
  const lampBulbMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const neonMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const weatherInstancedRef = useRef<THREE.InstancedMesh>(null);
  const weatherMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const fairyInstancedRef = useRef<THREE.InstancedMesh>(null);
  const pcFansInstancedRef = useRef<THREE.InstancedMesh>(null);
  const iblTargetRef = useRef<THREE.WebGLRenderTarget | null>(null);

  const lampProxyRef = useRef<THREE.Mesh>(null);
  const monitorProxyRef = useRef<THREE.Mesh>(null);
  const neonProxyRef = useRef<THREE.Mesh>(null);
  const windowProxyRef = useRef<THREE.Mesh>(null);
  const sofaProxyRef = useRef<THREE.Mesh>(null);
  const projectionProxyRef = useRef<THREE.Mesh>(null);
  const stageProxyRef = useRef<THREE.Mesh>(null);

  const bgColorRef = useRef(new THREE.Color('#211b3d'));
  const dummyObjRef = useRef(new THREE.Object3D());
  const todayLabel = useMemo(() => new Date().toISOString().slice(5, 10), []);

  const textures = useMemo(() => {
    const wallpaper = createCreamWallpaperTexture();
    const woodFloor = createWarmWoodFloorTexture();
    const rug = createPlushRugTexture();
    const contactShadow = createLavenderContactShadowTexture();
    const citySkyline = createCitySkylineTexture();
    const codeMonitor = createCodeMonitorCanvas();
    const doorSign = createGeminiDoorSignTexture();
    const doorPanelStar = createFrostedDoorPanelTexture('star');
    const doorPanelCat = createFrostedDoorPanelTexture('cat');
    const starHolo = createGeminiStarHoloTexture();
    const pixelCatHolo = createPixelCatHoloTexture();
    const pillowPink = createCatFacePillowTexture('pink');
    const pillowBlue = createCatFacePillowTexture('blue');
    const catTowerCubby = createCatTowerCubbyTexture();
    const soundbarViz = createSoundbarVisualizerTexture();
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
      doorSign,
      doorPanelStar,
      doorPanelCat,
      starHolo,
      pixelCatHolo,
      pillowPink,
      pillowBlue,
      catTowerCubby,
      soundbarViz,
      monitor,
      whiteboard,
      projection,
    };
  }, [qualityTier]);

  const mergedGeos = useMemo(() => buildCyberLoftGeometries(), []);

  const sharedMats = useMemo(() => {
    const wall = new THREE.MeshStandardMaterial({
      map: textures.wallpaper ?? undefined,
      color: textures.wallpaper ? '#ffffff' : '#171936',
      roughness: 0.88,
      metalness: 0.08,
      side: THREE.FrontSide,
    });
    const ceiling = new THREE.MeshStandardMaterial({
      color: '#13152c',
      roughness: 0.88,
      metalness: 0.12,
      side: THREE.FrontSide,
    });
    const titaniumMetal = new THREE.MeshStandardMaterial({
      color: '#2e3656',
      roughness: 0.32,
      metalness: 0.68,
      side: THREE.FrontSide,
    });
    const darkGraphite = new THREE.MeshStandardMaterial({
      color: '#16192c',
      roughness: 0.5,
      metalness: 0.28,
      side: THREE.FrontSide,
    });
    const baseboard = new THREE.MeshStandardMaterial({
      color: '#121426',
      roughness: 0.72,
      metalness: 0.2,
      side: THREE.FrontSide,
    });
    const cofferBeam = new THREE.MeshStandardMaterial({
      color: '#1b1f3a',
      roughness: 0.72,
      metalness: 0.24,
      side: THREE.FrontSide,
    });
    const astralBlueHdr = new THREE.MeshBasicMaterial({
      color: HDR_ASTRAL_BLUE,
      toneMapped: false,
    });
    const astralVioletHdr = new THREE.MeshBasicMaterial({
      color: HDR_ASTRAL_VIOLET,
      toneMapped: false,
    });
    const astralPinkHdr = new THREE.MeshBasicMaterial({
      color: HDR_ASTRAL_PINK,
      toneMapped: false,
    });
    const sofaPlum = new THREE.MeshStandardMaterial({
      color: '#322652',
      roughness: 0.86,
      metalness: 0.05,
    });
    const catTowerPlush = new THREE.MeshStandardMaterial({
      color: '#3c2e60',
      roughness: 0.88,
      metalness: 0.04,
    });
    const woodConsole = new THREE.MeshStandardMaterial({
      color: '#262344',
      roughness: 0.62,
      metalness: 0.16,
    });
    const frostedGlass = new THREE.MeshStandardMaterial({
      color: '#88b4ff',
      emissive: '#223668',
      emissiveIntensity: 0.28,
      transparent: true,
      opacity: 0.34,
      roughness: 0.16,
      metalness: 0.22,
      depthWrite: false,
    });
    const plantLeaf = new THREE.MeshStandardMaterial({
      color: '#5ce8c8',
      emissive: '#144c44',
      emissiveIntensity: 0.45,
      roughness: 0.45,
    });
    const contactShadow = textures.contactShadow
      ? new THREE.MeshBasicMaterial({
          map: textures.contactShadow,
          transparent: true,
          opacity: 0.72,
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
      astralBlueHdr,
      astralVioletHdr,
      astralPinkHdr,
      sofaPlum,
      catTowerPlush,
      woodConsole,
      frostedGlass,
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
      positions[i * 3] = ((seed % 1000) / 1000 - 0.5) * 1.24;
      seed = (seed * 1664525 + 1013904223) >>> 0;
      positions[i * 3 + 1] = 0.08 + ((seed % 1000) / 1000) * 0.68;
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
      arr[i * 3] = ((s % 1000) / 1000 - 0.5) * 1.24;
      s = (s * 1664525 + 1013904223) >>> 0;
      arr[i * 3 + 1] = (s % 1000) / 1000;
      s = (s * 1664525 + 1013904223) >>> 0;
      arr[i * 3 + 2] = 0.65 + ((s % 1000) / 1000) * 0.7;
    }
    return arr;
  }, []);

  // Procedural Studio/Room IBL Environment via PMREMGenerator for metallic, crystal & glass reflections.
  // The QA loop owns enable/disable at runtime so CreatorDrawer switches do not rebuild the PMREM target.
  useEffect(() => {
    let disposed = false;
    const prevEnv = scene.environment;
    const prevEnvIntensity = scene.environmentIntensity;
    const pmrem = new THREE.PMREMGenerator(gl);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    pmrem.dispose();
    if (!disposed) {
      iblTargetRef.current = envTarget;
      if (bridge.lookDevQa.iblEnabled) {
        scene.environment = envTarget.texture;
        scene.environmentIntensity = qualityTier === 'eco' ? 0.22 : 0.28;
      }
    } else {
      envTarget.dispose();
    }
    return () => {
      disposed = true;
      if (iblTargetRef.current === envTarget) {
        iblTargetRef.current = null;
      }
      if (scene.environment === envTarget.texture) {
        scene.environment = prevEnv;
        scene.environmentIntensity = prevEnvIntensity;
      }
      envTarget.dispose();
    };
  }, [bridge, gl, scene, qualityTier]);

  useEffect(() => {
    const maxAniso = gl.capabilities?.getMaxAnisotropy?.() ?? 0;
    if (maxAniso <= 1) return;
    const targetAniso = Math.min(8, maxAniso);
    for (const tex of Object.values(textures)) {
      if (tex instanceof THREE.Texture) {
        tex.anisotropy = targetAniso;
        tex.needsUpdate = true;
      }
    }
  }, [gl, textures]);
  // Populate 1-Draw-Call fairy star string lights InstancedMesh once
  useEffect(() => {
    const inst = fairyInstancedRef.current;
    if (!inst) return;
    const dummy = dummyObjRef.current;
    const color = new THREE.Color();
    const positions = mergedGeos.fairyBulbPositions;
    for (let i = 0; i < positions.length; i++) {
      const [bx, by, bz] = positions[i]!;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0, 0, Math.PI / 4);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      color.set(i % 3 === 0 ? '#7cc4fa' : i % 3 === 1 ? '#f472b6' : '#ffe8a3');
      color.multiplyScalar(2.15);
      inst.setColorAt(i, color);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  }, [mergedGeos]);

  // Populate 1-Draw-Call PC `✦` fan colors once
  // Populate 1-Draw-Call fairy star string lights InstancedMesh once
  useEffect(() => {
    const fans = pcFansInstancedRef.current;
    if (!fans) return;
    const color = new THREE.Color();
    const fanHexes = ['#4285f4', '#9b72cb', '#f472b6'] as const;
    const dummy = dummyObjRef.current;
    for (let i = 0; i < 3; i++) {
      dummy.position.set(0.97, PC_FAN_Y[i]!, -1.076);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      fans.setMatrixAt(i, dummy.matrix);
      color.set(fanHexes[i]!);
      color.multiplyScalar(1.58);
      fans.setColorAt(i, color);
    }
    fans.instanceMatrix.needsUpdate = true;
    if (fans.instanceColor) fans.instanceColor.needsUpdate = true;
  }, []);

  // Populate 1-Draw-Call fairy star string lights InstancedMesh once
  useEffect(() => {
    scene.background = bgColorRef.current;
    return () => {
      textures.wallpaper?.dispose();
      textures.woodFloor?.dispose();
      textures.rug?.dispose();
      textures.contactShadow?.dispose();
      textures.citySkyline?.dispose();
      textures.codeMonitor?.dispose();
      textures.doorSign?.dispose();
      textures.doorPanelStar?.dispose();
      textures.doorPanelCat?.dispose();
      textures.starHolo?.dispose();
      textures.pixelCatHolo?.dispose();
      textures.pillowPink?.dispose();
      textures.pillowBlue?.dispose();
      textures.catTowerCubby?.dispose();
      textures.soundbarViz?.dispose();
      textures.monitor.dispose();
      textures.whiteboard.dispose();
      textures.projection.dispose();
    };
  }, [scene, textures]);

  // Populate 1-Draw-Call fairy star string lights InstancedMesh once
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
      sharedMats.astralBlueHdr.dispose();
      sharedMats.astralVioletHdr.dispose();
      sharedMats.astralPinkHdr.dispose();
      sharedMats.sofaPlum.dispose();
      sharedMats.catTowerPlush.dispose();
      sharedMats.woodConsole.dispose();
      sharedMats.frostedGlass.dispose();
      sharedMats.plantLeaf.dispose();
      sharedMats.contactShadow?.dispose();
    };
  }, [mergedGeos, sharedMats, starGeometry]);

  // Populate 1-Draw-Call fairy star string lights InstancedMesh once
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

    // 1. Non-black deep indigo backdrop
    bgColorRef.current.setRGB(
      lighting.bgBottomRgb[0],
      lighting.bgBottomRgb[1],
      lighting.bgBottomRgb[2],
    );

    // 2. 3-Point Anime Lighting + Turntable Key Light + Layered Fill Separation (v1_cal / G7)
    const animeLayeredLighting =
      bridge.renderingProfileId !== 'baseline' && bridge.lookDevQa.lightingPreset === 'default';
    const g7LayeredLighting =
      bridge.renderingProfileId === 'g7_anime' && bridge.lookDevQa.lightingPreset === 'default';
    if (keyLightRef.current) {
      keyLightRef.current.color.setRGB(
        lighting.keyColorRgb[0],
        lighting.keyColorRgb[1],
        lighting.keyColorRgb[2],
      );
      keyLightRef.current.intensity = g7LayeredLighting
        ? lighting.keyIntensity * (1.42 / 1.15)
        : animeLayeredLighting
          ? lighting.keyIntensity * (1.25 / 1.15)
          : lighting.keyIntensity;
      keyLightRef.current.position.copy(bridge.roomLight.key);
    }
    if (fillLightRef.current) {
      if (g7LayeredLighting) {
        // D2: Facing-aware warm front-left fill lifts skin & separates Neeko from dark Loft backdrop
        const avatarFacingDeg = (frame.locomotion.yaw * 180) / Math.PI;
        computeTurntableLightPositionInto(
          fillLightRef.current.position,
          avatarFacingDeg - 38,
          16,
          3.2,
          1.1,
        );
        fillLightRef.current.color.setRGB(1.0, 0.9333, 0.9647);
        fillLightRef.current.intensity = 0.56;
      } else if (animeLayeredLighting) {
        computeTurntableLightPositionInto(
          fillLightRef.current.position,
          bridge.lookDevQa.turntableAzimuthDeg - 95,
          18,
          3.2,
          1.1,
        );
        fillLightRef.current.color.setRGB(0.7373, 0.7843, 1.0);
        fillLightRef.current.intensity = 0.42;
      } else {
        fillLightRef.current.intensity = 0;
      }
    }
    if (rimLightRef.current) {
      rimLightRef.current.color.setRGB(
        lighting.rimColorRgb[0],
        lighting.rimColorRgb[1],
        lighting.rimColorRgb[2],
      );
      rimLightRef.current.intensity = g7LayeredLighting
        ? lighting.rimIntensity * (1.35 / 1.15)
        : animeLayeredLighting
          ? lighting.rimIntensity * (1.45 / 1.15)
          : lighting.rimIntensity;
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
      hemiLightRef.current.intensity = g7LayeredLighting
        ? lighting.ambientIntensity * (0.54 / 0.72)
        : animeLayeredLighting
          ? lighting.ambientIntensity * (0.42 / 0.72)
          : lighting.ambientIntensity;
    }
    if (keyLightRef.current && fillLightRef.current && rimLightRef.current && hemiLightRef.current) {
      applyRoomLight(bridge.roomLight, frame.locomotion.yaw, keyLightRef.current,
        fillLightRef.current, rimLightRef.current, hemiLightRef.current);
    }
    const iblTarget = iblTargetRef.current;
    if (iblTarget) {
      const iblEnabled = bridge.lookDevQa.iblEnabled;
      const desiredEnvironment = iblEnabled ? iblTarget.texture : null;
      if (scene.environment !== desiredEnvironment) {
        scene.environment = desiredEnvironment;
      }
      scene.environmentIntensity = iblEnabled
        ? g7LayeredLighting
          ? qualityTier === 'eco'
            ? 0.18
            : 0.24
          : animeLayeredLighting
            ? qualityTier === 'eco'
              ? 0.16
              : 0.2
            : qualityTier === 'eco'
              ? 0.22
              : 0.28
        : 0;
    }
    if (lampLightRef.current) {
      lampLightRef.current.color.setRGB(
        lighting.lampColorRgb[0],
        lighting.lampColorRgb[1],
        lighting.lampColorRgb[2],
      );
      lampLightRef.current.intensity = lighting.lampIntensity * 1.35;
    }

    // 3. Door-side Holo Visualizer + Screen Bounce Light
    const cinemaActive = bridge.roomInteraction.state.cinemaPreviewActive;
    textures.projection.step(frame.elapsedSec, cinemaActive);
    if (bounceLightRef.current) {
      const dom = textures.projection.dominantRgb;
      bounceLightRef.current.color.setRGB(dom[0], dom[1], dom[2]);
      bounceLightRef.current.intensity = cinemaActive ? 1.25 : 0.65;
    }

    // 4. HDR Bloom Sources (> 1.80 RGB with toneMapped={false} -> Selective Bloom ONLY)
    const lampRatio = Math.min(1, lighting.lampIntensity / 0.38);
    const hdrGain = 0.45 + 1.85 * lampRatio;
    if (lampBulbMatRef.current) {
      lampBulbMatRef.current.color.setRGB(
        lighting.lampColorRgb[0] * hdrGain,
        lighting.lampColorRgb[1] * hdrGain,
        lighting.lampColorRgb[2] * hdrGain,
      );
    }
    if (neonMatRef.current) {
      const neonBoost = 2.05 * lighting.neonIntensity;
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
      skyMatRef.current.color.lerp(bridge.roomLight.tint.value, .24 * bridge.roomLight.strength);
    }
    if (skylightSkyMatRef.current) {
      skylightSkyMatRef.current.color.setRGB(
        lighting.skyTopRgb[0],
        lighting.skyTopRgb[1],
        lighting.skyTopRgb[2],
      );
    }
    if (starsMatRef.current) {
      starsMatRef.current.opacity = lighting.starOpacity;
    }

    // 5. 1-Draw-Call rotating glowing `✦` PC fans (flat XY spin facing +Z, zero alloc)
    if (pcFansInstancedRef.current) {
      const dummy = dummyObjRef.current;
      const fanSpin = frame.elapsedSec * 3.2;
      for (let i = 0; i < 3; i++) {
        dummy.position.set(0.97, PC_FAN_Y[i]!, -1.076);
        dummy.rotation.set(0, 0, fanSpin * PC_FAN_DIR[i]!);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        pcFansInstancedRef.current.setMatrixAt(i, dummy.matrix);
      }
      pcFansInstancedRef.current.instanceMatrix.needsUpdate = true;
    }

    // 6. Real-time following Avatar Blob Shadow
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

    // 7. Update Cyber-OS Monitor & Astral Mood Board canvases ONLY on discrete changes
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

    // 8. 1-Draw-Call InstancedMesh window weather particles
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
          dummy.position.set(x + drift, (yCycle - 0.5) * 1.64, 0.01);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(isSnow ? 0.018 : 0.005, isSnow ? 0.018 : 0.06, 1);
          dummy.updateMatrix();
          weatherInstancedRef.current.setMatrixAt(i, dummy.matrix);
        }
        weatherInstancedRef.current.instanceMatrix.needsUpdate = true;
      }
    }
  });

  return (
    <group name="neeko-astral-gemini-loft">
      {/* 3-Point Anime Lighting + Lavender Non-Black Ground Fill */}
      <hemisphereLight ref={hemiLightRef} intensity={0.72} />
      <directionalLight
        ref={keyLightRef}
        position={[1.9, 2.7, 2.3]}
        intensity={1.15}
        castShadow={qualityTier !== 'eco'}
        shadow-mapSize={qualityTier === 'eco' ? [1024, 1024] : [4096, 4096]}
        shadow-bias={-0.00018}
        shadow-normalBias={0.012}
        shadow-camera-left={-1.25}
        shadow-camera-right={1.25}
        shadow-camera-top={2.0}
        shadow-camera-bottom={-0.2}
        shadow-camera-near={0.4}
        shadow-camera-far={8.5}
      />
      <directionalLight ref={fillLightRef} position={[-2.4, 1.9, 1.8]} color="#bcc8ff" intensity={0} />
      <directionalLight ref={rimLightRef} position={[-2.0, 2.2, -1.8]} intensity={1.1} />
      <pointLight ref={lampLightRef} position={[-0.36, 1.02, -1.26]} distance={4.8} decay={2} intensity={0.95} />
      {qualityTier !== 'eco' && (
        <pointLight ref={bounceLightRef} position={[1.82, 1.45, 0.56]} distance={4.2} decay={2} intensity={0.65} />
      )}

      {/* Dark Cosmic Herringbone Floor + Circular Astral Star-Compass x Cat-Paw Rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0.02]} receiveShadow>
        <planeGeometry args={[4.8, 3.76]} />
        <meshStandardMaterial
          map={textures.woodFloor ?? undefined}
          color={textures.woodFloor ? '#ffffff' : '#1b1c36'}
          roughness={0.56}
          metalness={0.16}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.002, 0.06]} receiveShadow>
        <circleGeometry args={[1.06, 48]} />
        <meshStandardMaterial
          map={textures.rug ?? undefined}
          color={textures.rug ? '#ffffff' : '#1e1a3c'}
          roughness={0.9}
        />
      </mesh>

      {/* Static Desk/Sofa Contact Shadows + Real-time Avatar Blob Shadow */}
      {sharedMats.contactShadow && (
        <>
          <mesh geometry={mergedGeos.staticContactShadows} material={sharedMats.contactShadow} />
          <mesh
            ref={blobShadowRef}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, 0.004, 0]}
            material={sharedMats.contactShadow}
          >
            <planeGeometry args={[0.92, 0.92]} />
          </mesh>
        </>
      )}

      {/* 360° Cutaway Shell (2 batched DCs: inward FrontSide gable walls & pitched roof) */}
      <mesh geometry={mergedGeos.wallsShell} material={sharedMats.wall} />
      <mesh geometry={mergedGeos.ceilingShell} material={sharedMats.ceiling} />

      {/* Batched Architectural & Prop Geometries (13 Draw Calls total) */}
      <mesh geometry={mergedGeos.titaniumMetal} material={sharedMats.titaniumMetal} />
      <mesh geometry={mergedGeos.darkGraphite} material={sharedMats.darkGraphite} />
      <mesh geometry={mergedGeos.inwardBaseboards} material={sharedMats.baseboard} />
      <mesh geometry={mergedGeos.astralBlueHdrAccents} material={sharedMats.astralBlueHdr} />
      <mesh geometry={mergedGeos.astralVioletHdrAccents} material={sharedMats.astralVioletHdr} />
      <mesh geometry={mergedGeos.astralPinkHdrAccents} material={sharedMats.astralPinkHdr} />
      <mesh geometry={mergedGeos.cofferBeams} material={sharedMats.cofferBeam} />
      <mesh geometry={mergedGeos.sofaVelvet} material={sharedMats.sofaPlum} receiveShadow />
      <mesh geometry={mergedGeos.catTowerPlush} material={sharedMats.catTowerPlush} receiveShadow />
      <mesh geometry={mergedGeos.woodConsole} material={sharedMats.woodConsole} receiveShadow />
      <mesh geometry={mergedGeos.frostedGlass} material={sharedMats.frostedGlass} />
      <mesh geometry={mergedGeos.cyberPlantLeaves} material={sharedMats.plantLeaf} />
      <mesh geometry={mergedGeos.fairyCord} material={sharedMats.darkGraphite} />

      {/* Theme-Reactive Dual Pitched Skylight `✦` Roof Coves (`FrontSide` downward) */}
      <mesh geometry={mergedGeos.dynamicNeonCoves}>
        <meshBasicMaterial ref={neonMatRef} color="#9b72cb" toneMapped={false} />
      </mesh>

      {/* 1-Draw-Call Fairy Star String Lights on Left Wall */}
      <instancedMesh
        ref={fairyInstancedRef}
        args={[undefined, undefined, mergedGeos.fairyBulbPositions.length]}
      >
        <octahedronGeometry args={[0.018, 0]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>

      {/* ZONE: Aurora Bay Window (`[-1.26, 1.59, -1.82]`, strictly capped below transom y=2.48) */}
      <WindowRays bridge={bridge} quality={qualityTier} />
      <group position={[-1.26, 1.59, -1.82]}>
        <mesh position={[0, 0, -0.02]}>
          <planeGeometry args={[1.32, 1.72]} />
          <meshBasicMaterial ref={skyMatRef} color="#28346a" />
        </mesh>
        <points position={[0, 0, -0.015]} geometry={starGeometry}>
          <pointsMaterial ref={starsMatRef} color="#fff9e6" size={0.032} transparent opacity={0} toneMapped={false} />
        </points>
        {textures.citySkyline && (
          <mesh position={[0, 0, -0.008]}>
            <planeGeometry args={[1.32, 1.72]} />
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
      {/* Flush Roof Skylight Sky Glow (`FrontSide` inward-downward -> culls cleanly from above `+Y`) */}
      <mesh
        position={[-1.26, 2.956, -1.16]}
        rotation={[Math.PI / 2, LOFT_ROOF_PITCH_RAD, 0]}
      >
        <planeGeometry args={[1.32, 1.1]} />
        <meshBasicMaterial ref={skylightSkyMatRef} color="#181b44" />
      </mesh>

      {/* ZONE: Right Frosted Sliding Doors (`NEEKO // GEMINI LOFT` + `✦` & Cat Face) */}
      {textures.doorPanelStar && (
        <mesh position={[2.356, 1.12, -1.355]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[0.57, 2.18]} />
          <meshStandardMaterial
            map={textures.doorPanelStar}
            transparent
            opacity={0.86}
            roughness={0.25}
            metalness={0.18}
          />
        </mesh>
      )}
      {textures.doorPanelCat && (
        <mesh position={[2.356, 1.12, -0.765]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[0.57, 2.18]} />
          <meshStandardMaterial
            map={textures.doorPanelCat}
            transparent
            opacity={0.86}
            roughness={0.25}
            metalness={0.18}
          />
        </mesh>
      )}
      {textures.doorSign && (
        <mesh position={[2.344, 2.4, -1.06]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[1.08, 0.22]} />
          <meshBasicMaterial map={textures.doorSign} toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}
      {textures.starHolo && (
        <mesh position={[2.346, 1.18, -0.34]} rotation={[0, -Math.PI / 2, 0]}>
          <planeGeometry args={[0.13, 0.17]} />
          <meshBasicMaterial map={textures.starHolo} toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}

      {/* ZONE: Door-Side Holo Visualizer Screen (`[2.324, 1.48, 0.56]`) */}
      <mesh position={[2.324, 1.48, 0.56]} rotation={[0, -Math.PI / 2, 0]}>
        <planeGeometry args={[1.36, 0.78]} />
        <meshBasicMaterial map={textures.projection.texture ?? undefined} color="#ffffff" />
      </mesh>

      {/* ZONE: Desk Screens (1 batched code mesh + 1 HUD screen), Holo Widgets & Mood Board */}
      <mesh position={[0.24, 1.01, -1.441]}>
        <planeGeometry args={[0.47, 0.28]} />
        <meshBasicMaterial map={textures.monitor.texture ?? undefined} color="#bcc3da" />
      </mesh>
      <mesh geometry={mergedGeos.codeMonitorScreens}>
        <meshBasicMaterial map={textures.codeMonitor ?? undefined} color="#929bb6" />
      </mesh>
      {textures.starHolo && (
        <mesh position={[-0.36, 1.42, -1.815]}>
          <planeGeometry args={[0.24, 0.24]} />
          <meshBasicMaterial map={textures.starHolo} transparent opacity={0.55} toneMapped={false} color="#99a4ca" />
        </mesh>
      )}
      {textures.pixelCatHolo && (
        <mesh position={[0.84, 1.42, -1.815]}>
          <planeGeometry args={[0.24, 0.24]} />
          <meshBasicMaterial map={textures.pixelCatHolo} transparent toneMapped={false} color={HDR_SIGN_TINT} />
        </mesh>
      )}
      <mesh position={[1.46, 1.56, -1.818]}>
        <planeGeometry args={[0.66, 0.46]} />
        <meshBasicMaterial map={textures.whiteboard.texture ?? undefined} color="#ffffff" />
      </mesh>

      {/* `✦` Frosted Glass Desk Orb Lamp (`desk_lamp` at `[-0.36, 0.90, -1.30]`) */}
      <mesh position={[-0.36, 0.875, -1.30]} material={sharedMats.frostedGlass}>
        <sphereGeometry args={[0.088, 16, 14]} />
      </mesh>
      <mesh position={[-0.36, 0.875, -1.30]} scale={[0.75, 1.35, 0.75]}>
        <octahedronGeometry args={[0.042, 0]} />
        <meshBasicMaterial ref={lampBulbMatRef} color="#e6d8ff" toneMapped={false} />
      </mesh>

      {/* 1-Draw-Call 3 Rotating Glowing `✦` PC Tower Fans (flat XY spin facing +Z) */}
      <instancedMesh
        ref={pcFansInstancedRef}
        args={[mergedGeos.pcFanStar, undefined, 3]}
      >
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </instancedMesh>

      {/* Pink & Pastel-Blue Cat-Face Lounge Pillows */}
      <mesh position={[-1.38, 0.47, 0.0]} rotation={[0.18, Math.PI / 2 + 0.2, 0.12]}>
        <boxGeometry args={[0.25, 0.23, 0.1]} />
        <meshStandardMaterial
          map={textures.pillowPink ?? undefined}
          color={textures.pillowPink ? '#ffffff' : '#f472b6'}
          roughness={0.85}
        />
      </mesh>
      <mesh position={[-1.38, 0.47, 0.68]} rotation={[-0.18, Math.PI / 2 - 0.2, 0.12]}>
        <boxGeometry args={[0.25, 0.23, 0.1]} />
        <meshStandardMaterial
          map={textures.pillowBlue ?? undefined}
          color={textures.pillowBlue ? '#ffffff' : '#7cc4fa'}
          roughness={0.85}
        />
      </mesh>

      {/* Cat Climbing Tower Cubby Cat-Face Entrance Panel (`[-1.908, 0.215, -0.72]`) */}
      {textures.catTowerCubby && (
        <mesh position={[-1.908, 0.215, -0.72]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[0.36, 0.33]} />
          <meshStandardMaterial map={textures.catTowerCubby} roughness={0.9} />
        </mesh>
      )}

      {/* Left-Wall Mounted Floating Soundbar Aurora Visualizer Strip (`[-2.29, 0.96, 1.34]`) */}
      {textures.soundbarViz && (
        <mesh position={[-2.29, 0.96, 1.34]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[0.58, 0.16]} />
          <meshBasicMaterial
            map={textures.soundbarViz}
            transparent
            toneMapped={false}
            color={HDR_SIGN_TINT}
          />
        </mesh>
      )}

      {/* 7 Zero-Draw-Call Invisible Prop Proxy Colliders */}
      <mesh ref={lampProxyRef} position={[-0.36, 0.9, -1.3]} userData={{ propId: 'desk_lamp' }}>
        <sphereGeometry args={[0.24, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={monitorProxyRef} position={[0.24, 1.06, -1.44]} userData={{ propId: 'retro_monitor' }}>
        <boxGeometry args={[1.05, 0.72, 0.34]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={neonProxyRef} position={[2.32, 1.18, -0.34]} userData={{ propId: 'neon_switch' }}>
        <sphereGeometry args={[0.26, 8, 8]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={windowProxyRef} position={[-1.26, 1.54, -1.78]} userData={{ propId: 'window_sill' }}>
        <boxGeometry args={[1.36, 1.84, 0.32]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={sofaProxyRef} position={[-1.26, 0.36, 0.34]} userData={{ propId: 'sofa_cushion' }}>
        <boxGeometry args={[0.78, 0.58, 1.32]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={projectionProxyRef} position={[2.32, 1.48, 0.56]} userData={{ propId: 'projection_wall' }}>
        <boxGeometry args={[0.24, 0.92, 1.46]} />
        <meshBasicMaterial visible={false} />
      </mesh>
      <mesh ref={stageProxyRef} position={[0, 0.03, 0.06]} userData={{ propId: 'stage_rug' }}>
        <cylinderGeometry args={[0.98, 0.98, 0.06, 12]} />
        <meshBasicMaterial visible={false} />
      </mesh>
    </group>
  );
}
