import { NeekoLive2DRuntime } from "./engine/avatar-runtime.js";
import {
  collectMotionEvents,
  getMotionClip,
  motionSampleToSignal,
  sampleMotionAt,
} from "./engine/acting.js";
import {
  SHOWCASE_CLIP_V1,
  collectShowcaseEvents,
  exportShowcaseClipJson,
  sampleShowcaseAt,
  showcaseSampleToSignal,
} from "./engine/showcase-sequence.js";
import type { SomaticBiasProfile } from "@neeko/protocol";
import type {
  EngineSettings,
  ExpressionId,
  FrameSnapshot,
  GestureId,
  Live2DEarPoseMode,
  Live2DExpressionSetOptions,
  Live2DExpressionWeights,
  Live2DEyeVfxMode,
  RigManifest,
  RigParameters,
  StudioMeshBundle,
} from "./engine/types.js";
import { AudioLipSyncDriver, type LipSyncSample } from "./live/audio-lipsync.js";
import { PointerTracker, type CameraPresetId } from "./live/pointer-tracker.js";
import { SignalBus } from "./live/signal-bus.js";
import { NeekoWebGL2Renderer } from "./renderer/webgl2-renderer.js";

export interface NeekoPlayerOptions {
  assetBaseUrl?: string;
  initialSettings?: Partial<EngineSettings>;
  onProgress?: (loaded: number, total: number) => void;
  onFrame?: (snapshot: FrameSnapshot, fps: number) => void;
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export interface ShowcasePlaybackState {
  playing: boolean;
  loop: boolean;
  timeSec: number;
  durationSec: number;
  phase: string;
}

export interface MotionPlaybackState {
  playing: boolean;
  clipId: string | null;
  label: string;
  loop: boolean;
  timeSec: number;
  durationSec: number;
  phase: string;
}

export interface NeekoLive2DPlayer {
  readonly manifest: RigManifest;
  readonly meshBundle: StudioMeshBundle;
  readonly runtime: NeekoLive2DRuntime;
  readonly renderer: NeekoWebGL2Renderer;
  readonly pointer: PointerTracker;
  readonly lipSync: AudioLipSyncDriver;
  readonly signalBus: SignalBus;
  setExpression: (expr: ExpressionId) => void;
  setComboExpression: (id: string | null) => void;
  setExpressionWeights: (
    weights: Partial<Live2DExpressionWeights> | null,
    options?: Live2DExpressionSetOptions,
  ) => void;
  setEyeVfx: (vfx: Live2DEyeVfxMode) => void;
  setEarMode: (earMode: Live2DEarPoseMode) => void;
  setSomaticBias: (bias: SomaticBiasProfile) => void;
  triggerGesture: (gesture: GestureId) => void;
  playMotion: (id: string, loop?: boolean) => boolean;
  stopMotion: () => void;
  getMotionState: () => MotionPlaybackState;
  setCameraPreset: (preset: CameraPresetId) => void;
  setParamOverride: <K extends keyof RigParameters>(key: K, value: RigParameters[K] | undefined) => void;
  clearOverrides: () => void;
  pushLipSync: (sample: LipSyncSample) => void;
  interruptTurn: () => number;
  triggerGust: (ix?: number, iy?: number) => void;
  startShowcase: (loop?: boolean) => void;
  stopShowcase: () => void;
  toggleShowcase: (loop?: boolean) => boolean;
  seekShowcase: (timeSec: number) => void;
  getShowcaseState: () => ShowcasePlaybackState;
  exportShowcaseJson: () => string;
  captureSnapshotPng: () => string | null;
  dispose: () => void;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

/**
 * Clean, embeddable library entrypoint for integrating Neeko Live2D into any web app.
 * Strictly wires Layer 1 (SignalBus / Pointer / LipSync) -> Layer 2 (Headless Runtime) -> Layer 3 (WebGL2 Renderer).
 */
export async function createNeekoLive2DPlayer(
  canvas: HTMLCanvasElement,
  options: NeekoPlayerOptions = {},
): Promise<NeekoLive2DPlayer> {
  const baseUrl = (options.assetBaseUrl ?? "/neeko-assets/v3").replace(/\/$/, "");

  const [manifestRes, meshesRes] = await Promise.all([
    fetch(`${baseUrl}/neeko_rig_manifest.json`),
    fetch(`${baseUrl}/neeko_studio_meshes.json`),
  ]);
  if (!manifestRes.ok) throw new Error(`Failed to load rig manifest (${manifestRes.status})`);
  if (!meshesRes.ok) throw new Error(`Failed to load studio meshes (${meshesRes.status})`);

  const manifest = (await manifestRes.json()) as RigManifest;
  const meshBundle = (await meshesRes.json()) as StudioMeshBundle;

  const total = manifest.parts.length;
  let loaded = 0;
  const texturesByPartId = new Map<string, HTMLImageElement>();

  await Promise.all(
    manifest.parts.map(async (part) => {
      const img = await loadImage(`${baseUrl}/${part.file}`);
      texturesByPartId.set(part.id, img);
      loaded += 1;
      options.onProgress?.(loaded, total);
    }),
  );

  const runtime = new NeekoLive2DRuntime(manifest, meshBundle, options.initialSettings);
  const renderer = new NeekoWebGL2Renderer(canvas, manifest, runtime.meshes, texturesByPartId);
  const lipSync = new AudioLipSyncDriver();

  let signalBus!: SignalBus;
  const pointer = new PointerTracker(canvas, (ix, iy) => {
    signalBus.triggerImpulse(ix, iy);
  });
  signalBus = new SignalBus(pointer, lipSync);

  let rafId = 0;
  let lastTime = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let currentFps = 60;
  let disposed = false;
  let hidden = typeof document !== "undefined" ? Boolean(document.hidden) : false;
  let contextLost = false;
  let latestSnapshot: FrameSnapshot | null = null;
  let showcasePlaying = false;
  let showcaseLoop = false;
  let showcaseTimeSec = 0;
  let showcasePhase = SHOWCASE_CLIP_V1.keyframes[0]?.phase ?? "";
  let motionPlaying = false;
  let motionClipId: string | null = null;
  let motionLoop = false;
  let motionTimeSec = 0;
  let motionPhase = "";

  const stopLoop = () => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const scheduleNextFrame = () => {
    if (disposed || hidden || contextLost || rafId !== 0) return;
    rafId = requestAnimationFrame(loop);
  };

  const onResize = () => renderer.resize();
  window.addEventListener("resize", onResize);

  const onVisibilityChange = () => {
    hidden = typeof document !== "undefined" ? Boolean(document.hidden) : false;
    if (hidden) {
      stopLoop();
      return;
    }
    lastTime = performance.now();
    scheduleNextFrame();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  const onContextLost = (ev: Event) => {
    ev.preventDefault();
    contextLost = true;
    stopLoop();
    options.onContextLost?.();
  };
  const onContextRestored = () => {
    contextLost = false;
    if (renderer.restoreContext()) {
      lastTime = performance.now();
      scheduleNextFrame();
      options.onContextRestored?.();
    }
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  const loop = (now: number) => {
    rafId = 0;
    if (disposed || hidden || contextLost) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    fpsAccum += dt;
    fpsFrames += 1;
    if (fpsAccum >= 0.4) {
      currentFps = Math.round(fpsFrames / fpsAccum);
      fpsAccum = 0;
      fpsFrames = 0;
    }

    pointer.stepCamera(dt);
    let signal = signalBus.sample(now);
    if (showcasePlaying) {
      const prevT = showcaseTimeSec;
      const nextT = prevT + dt;
      const dur = SHOWCASE_CLIP_V1.durationSec;

      let evImpulseX = 0;
      let evImpulseY = 0;
      const triggerEventsIn = (a: number, b: number) => {
        for (const ev of collectShowcaseEvents(a, b)) {
          if (ev.type === "earTwitch") {
            runtime.triggerGesture("earTwitch");
          } else if (ev.type === "gust") {
            evImpulseX += ev.impulseX ?? 1.2;
            evImpulseY += ev.impulseY ?? -0.25;
          }
        }
      };

      if (nextT >= dur) {
        triggerEventsIn(prevT, dur);
        if (showcaseLoop) {
          showcaseTimeSec = nextT % dur;
          triggerEventsIn(-0.001, showcaseTimeSec);
        } else {
          showcaseTimeSec = dur;
          showcasePlaying = false;
        }
      } else {
        showcaseTimeSec = nextT;
        triggerEventsIn(prevT, showcaseTimeSec);
      }

      const sample = sampleShowcaseAt(showcaseTimeSec, showcaseLoop);
      showcasePhase = sample.phase;
      signal = showcaseSampleToSignal(sample, signalBus.turnId, evImpulseX, evImpulseY);
    } else if (motionPlaying && motionClipId) {
      const clip = getMotionClip(motionClipId);
      if (!clip) {
        motionPlaying = false;
        motionClipId = null;
      } else {
        const prevT = motionTimeSec;
        const nextT = prevT + dt;
        const dur = clip.duration;
        let evImpulseX = 0;
        let evImpulseY = 0;
        const triggerMotionEventsIn = (a: number, b: number) => {
          for (const ev of collectMotionEvents(clip.id, a, b)) {
            if (ev.type === "earTwitch") {
              runtime.triggerGesture("earTwitch");
            } else if (ev.type === "blink") {
              runtime.triggerGesture("blink");
            } else if (ev.type === "gust") {
              evImpulseX += ev.impulseX ?? 1.0;
              evImpulseY += ev.impulseY ?? -0.2;
            }
          }
        };

        if (nextT >= dur) {
          triggerMotionEventsIn(prevT, dur);
          if (motionLoop) {
            motionTimeSec = nextT % dur;
            triggerMotionEventsIn(-0.001, motionTimeSec);
          } else {
            motionTimeSec = dur;
            motionPlaying = false;
          }
        } else {
          motionTimeSec = nextT;
          triggerMotionEventsIn(prevT, motionTimeSec);
        }

        const sample = sampleMotionAt(clip.id, motionTimeSec);
        if (sample) {
          motionPhase = sample.phase;
          signal = motionSampleToSignal(sample, signalBus.turnId, evImpulseX, evImpulseY);
        }
        if (!motionPlaying) {
          motionClipId = null;
        }
      }
    }

    const snapshot = runtime.step(dt, signal);
    latestSnapshot = snapshot;
    renderer.render(snapshot, pointer.camera);
    options.onFrame?.(snapshot, currentFps);

    scheduleNextFrame();
  };
  scheduleNextFrame();

  return {
    manifest,
    meshBundle,
    runtime,
    renderer,
    pointer,
    lipSync,
    signalBus,
    setExpression(expr) {
      signalBus.setExpression(expr);
    },
    setComboExpression(id) {
      signalBus.setComboExpression(id);
    },
    setExpressionWeights(weights, options) {
      signalBus.setExpressionWeights(weights, options);
    },
    setEyeVfx(vfx) {
      signalBus.setEyeVfx(vfx);
    },
    setEarMode(earMode) {
      signalBus.setEarMode(earMode);
    },
    setSomaticBias(bias) {
      runtime.settings.smileBaseline = Math.max(-0.5, Math.min(0.5, bias.smileBaseline));
      runtime.settings.blushSensitivity = Math.max(0.5, Math.min(1.8, 1 + bias.blushSensitivity * 0.6));
    },
    triggerGesture(gesture) {
      runtime.triggerGesture(gesture);
    },
    playMotion(id, loop) {
      const clip = getMotionClip(id);
      if (!clip) return false;
      showcasePlaying = false;
      motionClipId = clip.id;
      motionLoop = loop ?? clip.loop;
      motionTimeSec = 0;
      motionPlaying = true;
      motionPhase = clip.keys[0]?.phase ?? "";
      lipSync.stop();
      return true;
    },
    stopMotion() {
      motionPlaying = false;
      motionClipId = null;
      motionTimeSec = 0;
      motionPhase = "";
    },
    getMotionState() {
      const clip = getMotionClip(motionClipId);
      return {
        playing: motionPlaying,
        clipId: motionClipId,
        label: clip?.label ?? "",
        loop: motionLoop,
        timeSec: motionTimeSec,
        durationSec: clip?.duration ?? 0,
        phase: motionPhase,
      };
    },
    setCameraPreset(preset) {
      pointer.setCameraPreset(preset);
    },
    setParamOverride(key, value) {
      signalBus.setOverride(key, value);
    },
    clearOverrides() {
      signalBus.clearOverrides();
    },
    pushLipSync(sample) {
      lipSync.pushExternalSample(sample);
    },
    interruptTurn() {
      const next = signalBus.advanceTurn();
      runtime.interruptTurn(next);
      return next;
    },
    triggerGust(ix = 1.4, iy = -0.35) {
      signalBus.triggerImpulse(ix, iy);
    },
    startShowcase(loopMode = false) {
      motionPlaying = false;
      motionClipId = null;
      showcaseLoop = loopMode;
      showcaseTimeSec = 0;
      showcasePlaying = true;
      showcasePhase = SHOWCASE_CLIP_V1.keyframes[0]?.phase ?? "";
      signalBus.clearOverrides();
      lipSync.stop();
    },
    stopShowcase() {
      showcasePlaying = false;
    },
    toggleShowcase(loopMode?: boolean) {
      if (showcasePlaying) {
        showcasePlaying = false;
        return false;
      }
      motionPlaying = false;
      motionClipId = null;
      showcaseLoop = loopMode ?? showcaseLoop;
      showcaseTimeSec = 0;
      showcasePlaying = true;
      showcasePhase = SHOWCASE_CLIP_V1.keyframes[0]?.phase ?? "";
      signalBus.clearOverrides();
      lipSync.stop();
      return true;
    },
    seekShowcase(timeSec: number) {
      const dur = SHOWCASE_CLIP_V1.durationSec;
      showcaseTimeSec = Math.max(0, Math.min(dur, timeSec));
      const sample = sampleShowcaseAt(showcaseTimeSec, false);
      showcasePhase = sample.phase;
      const sig = showcaseSampleToSignal(sample, signalBus.turnId);
      const snap = runtime.step(1 / 60, sig);
      latestSnapshot = snap;
      renderer.render(snap, pointer.camera);
    },
    getShowcaseState() {
      return {
        playing: showcasePlaying,
        loop: showcaseLoop,
        timeSec: showcaseTimeSec,
        durationSec: SHOWCASE_CLIP_V1.durationSec,
        phase: showcasePhase,
      };
    },
    exportShowcaseJson() {
      return exportShowcaseClipJson();
    },
    captureSnapshotPng() {
      if (!latestSnapshot) return null;
      return renderer.captureTransparentPng(latestSnapshot, pointer.camera);
    },
    dispose() {
      disposed = true;
      stopLoop();
      window.removeEventListener("resize", onResize);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      lipSync.stop();
      pointer.dispose();
      renderer.dispose();
    },
  };
}
