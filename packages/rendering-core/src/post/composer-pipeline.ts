import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { LookDevViewMode } from '../lookdev-qa.js';
import { NEEKO_BASELINE_PROFILE, type RenderingProfile } from '../rendering-profile.js';

export const BloomGuardShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uMaxLuminance: { value: 0.92 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uMaxLuminance;
    varying vec2 vUv;
    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      gl_FragColor = vec4(min(tex.rgb, vec3(uMaxLuminance)), tex.a);
    }
  `,
};

export const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uStrength: { value: 0.08 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uStrength;
    varying vec2 vUv;
    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec2 centered = vUv - vec2(0.5);
      float dist = dot(centered, centered);
      float vig = 1.0 - smoothstep(0.18, 0.78, dist) * uStrength;
      gl_FragColor = vec4(tex.rgb * vig, tex.a);
    }
  `,
};

/**
 * Lightweight Contrast Adaptive Sharpening (CAS-style) pass in linear space
 * before OutputPass to preserve crisp 2K hair strands, eyelashes, and outlines.
 */
export const CASSharpenShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    uSharpness: { value: 0.22 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uTexelSize;
    uniform float uSharpness;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uTexelSize.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, uTexelSize.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(uTexelSize.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(uTexelSize.x, 0.0)).rgb;

      vec3 minN = min(c.rgb, min(min(n, s), min(e, w)));
      vec3 maxN = max(c.rgb, max(max(n, s), max(e, w)));
      vec3 avgN = (n + s + e + w) * 0.25;
      // Adaptive edge weight suppresses halo ringing on sharp 1px outlines
      vec3 contrast = max(vec3(1e-4), maxN - minN);
      vec3 weight = clamp(minN / max(vec3(1e-4), maxN), 0.0, 1.0) * (1.0 - smoothstep(0.25, 0.85, contrast));
      vec3 sharpened = c.rgb + (c.rgb - avgN) * (uSharpness * 1.65 * weight);
      gl_FragColor = vec4(clamp(sharpened, minN * 0.96, maxN * 1.04), c.a);
    }
  `,
};

export interface LookDevComposerOptions {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly width: number;
  readonly height: number;
  readonly profile?: RenderingProfile;
}

export interface LookDevComposerFrameState {
  readonly viewMode?: LookDevViewMode;
  readonly bloomGuard?: boolean;
  readonly camera?: THREE.Camera;
}

export interface LookDevComposerPipeline {
  readonly composer: EffectComposer;
  readonly target: THREE.WebGLRenderTarget;
  readonly renderPass: RenderPass;
  readonly bloomGuardPass: ShaderPass;
  readonly bloomPass: UnrealBloomPass;
  readonly vignettePass: ShaderPass;
  readonly smaaPass: SMAAPass;
  readonly casPass: ShaderPass;
  readonly outputPass: OutputPass;
  applyProfile(profile: RenderingProfile): void;
  resize(width: number, height: number, dpr?: number): void;
  render(frameState?: LookDevComposerFrameState): void;
  dispose(): void;
}

/**
 * Framework-agnostic LookDev EffectComposer pipeline:
 * - WebGL2 MSAA HalfFloat render target
 * - BloomGuard clamp + strict HDR UnrealBloomPass + Vignette + SMAA + CAS + OutputPass
 * - Honest draw-call & triangle accounting via `gl.info.autoReset = false; gl.info.reset()`
 */
export function createLookDevComposerPipeline(
  options: LookDevComposerOptions,
): LookDevComposerPipeline {
  const gl = options.renderer;
  let activeProfile = options.profile ?? NEEKO_BASELINE_PROFILE;
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const dpr = Math.min(gl.getPixelRatio(), activeProfile.renderer.maxDpr);
  const maxSamples = gl.capabilities.isWebGL2 ? gl.capabilities.maxSamples : 0;
  const msaaSamples = maxSamples > 0 ? Math.min(activeProfile.renderer.msaaSamples, maxSamples) : 0;

  const target = new THREE.WebGLRenderTarget(
    Math.max(1, Math.floor(width * dpr)),
    Math.max(1, Math.floor(height * dpr)),
    {
      type: THREE.HalfFloatType,
      samples: msaaSamples,
      depthBuffer: true,
      stencilBuffer: true,
    },
  );

  const composer = new EffectComposer(gl, target);
  const renderPass = new RenderPass(options.scene, options.camera);
  const bloomGuardPass = new ShaderPass(BloomGuardShader);
  const bloomRes = new THREE.Vector2(
    activeProfile.postProcessing.bloom.halfResolution ? Math.max(1, Math.floor(width * 0.5)) : width,
    activeProfile.postProcessing.bloom.halfResolution ? Math.max(1, Math.floor(height * 0.5)) : height,
  );
  const bloomPass = new UnrealBloomPass(
    bloomRes,
    activeProfile.postProcessing.bloom.strength,
    activeProfile.postProcessing.bloom.radius,
    activeProfile.postProcessing.bloom.threshold,
  );
  const vignettePass = new ShaderPass(VignetteShader);
  const smaaPass = new SMAAPass();
  const casPass = new ShaderPass(CASSharpenShader);
  const outputPass = new OutputPass();

  composer.addPass(renderPass);
  composer.addPass(bloomGuardPass);
  composer.addPass(bloomPass);
  composer.addPass(vignettePass);
  composer.addPass(smaaPass);
  composer.addPass(casPass);
  composer.addPass(outputPass);

  const applyProfile = (profile: RenderingProfile): void => {
    activeProfile = profile;
    const post = profile.postProcessing;

    bloomGuardPass.enabled = post.bloomGuard.enabled;
    const maxLumUniform = bloomGuardPass.uniforms['uMaxLuminance'] as { value: number } | undefined;
    if (maxLumUniform) maxLumUniform.value = post.bloomGuard.maxLuminance;

    bloomPass.enabled = post.bloom.enabled;
    bloomPass.threshold = post.bloom.threshold;
    bloomPass.strength = post.bloom.strength;
    bloomPass.radius = post.bloom.radius;

    vignettePass.enabled = post.vignette.enabled;
    const vigUniform = vignettePass.uniforms['uStrength'] as { value: number } | undefined;
    if (vigUniform) vigUniform.value = post.vignette.strength;

    smaaPass.enabled = post.smaa.enabled;

    casPass.enabled = post.cas.enabled;
    const casUniform = casPass.uniforms['uSharpness'] as { value: number } | undefined;
    if (casUniform) casUniform.value = post.cas.sharpness;
  };

  const resize = (nextWidth: number, nextHeight: number, nextDpr?: number): void => {
    const w = Math.max(1, nextWidth);
    const h = Math.max(1, nextHeight);
    const effectiveDpr = nextDpr ?? Math.min(gl.getPixelRatio(), activeProfile.renderer.maxDpr);
    composer.setPixelRatio(effectiveDpr);
    composer.setSize(w, h);
    const texelUniform = casPass.uniforms['uTexelSize'] as { value: THREE.Vector2 } | undefined;
    texelUniform?.value.set(1 / Math.max(1, w * effectiveDpr), 1 / Math.max(1, h * effectiveDpr));
  };

  applyProfile(activeProfile);
  resize(width, height, dpr);

  const render = (frameState?: LookDevComposerFrameState): void => {
    const viewMode = frameState?.viewMode ?? 'normal';
    const isNormal = viewMode === 'normal';
    if (frameState?.camera) {
      renderPass.camera = frameState.camera;
    }

    const post = activeProfile.postProcessing;
    const bloomGuardEnabled = frameState?.bloomGuard ?? post.bloomGuard.enabled;
    bloomGuardPass.enabled = isNormal && bloomGuardEnabled;
    bloomPass.enabled = isNormal && post.bloom.enabled;
    vignettePass.enabled = isNormal && post.vignette.enabled;
    smaaPass.enabled = isNormal && post.smaa.enabled;
    casPass.enabled = isNormal && post.cas.enabled;

    const prevAutoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    gl.info.reset();
    composer.render();
    gl.info.autoReset = prevAutoReset;
  };

  const dispose = (): void => {
    bloomGuardPass.dispose();
    bloomPass.dispose();
    vignettePass.dispose();
    smaaPass.dispose();
    casPass.dispose();
    outputPass.dispose();
    composer.dispose();
    target.dispose();
  };

  return {
    composer,
    target,
    renderPass,
    bloomGuardPass,
    bloomPass,
    vignettePass,
    smaaPass,
    casPass,
    outputPass,
    applyProfile,
    resize,
    render,
    dispose,
  };
}
