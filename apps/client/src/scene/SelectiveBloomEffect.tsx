import type { RoomQualityTier } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { SceneBridge } from './scene-bridge.js';

interface SelectiveBloomEffectProps {
  qualityTier: RoomQualityTier;
  bridge: SceneBridge;
}

const BloomGuardShader = {
  uniforms: {
    tDiffuse: { value: null },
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

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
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
const CASSharpenShader = {
  uniforms: {
    tDiffuse: { value: null },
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

/**
 * Desktop-tier post-processing pipeline:
 * - WebGL2 MSAA HalfFloat render target
 * - Strict HDR-only Selective Bloom (`threshold = 1.80`, tight `radius = 0.34`) so character never gets fluorescent haze
 * - Linear-space subtle Vignette + SMAA anti-aliasing + Contrast Adaptive Sharpening (CAS) before OutputPass
 */
export function SelectiveBloomEffect({ qualityTier, bridge }: SelectiveBloomEffectProps) {
  const { gl, scene, camera, size } = useThree();

  const pipeline = useMemo(() => {
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    const maxSamples = gl.capabilities.isWebGL2 ? gl.capabilities.maxSamples : 0;
    const msaaSamples = maxSamples > 0 ? Math.min(4, maxSamples) : 0;

    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
      {
        type: THREE.HalfFloatType,
        samples: msaaSamples,
      },
    );

    const composer = new EffectComposer(gl, target);
    const renderPass = new RenderPass(scene, camera);
    const bloomGuardPass = new ShaderPass(BloomGuardShader);
    bloomGuardPass.enabled = false;

    const bloomRes = new THREE.Vector2(
      qualityTier === 'ultra' ? width : Math.max(1, Math.floor(width * 0.5)),
      qualityTier === 'ultra' ? height : Math.max(1, Math.floor(height * 0.5)),
    );
    const bloomPass = new UnrealBloomPass(
      bloomRes,
      qualityTier === 'ultra' ? 0.24 : 0.18,
      0.34,
      1.80, // Strict HDR threshold (= 1.80) so only room neon/bulbs bloom; Neeko stays 100% crisp
    );
    const vignettePass = new ShaderPass(VignetteShader);
    vignettePass.enabled = true;
    const smaaPass = new SMAAPass();
    smaaPass.enabled = true;
    const casPass = new ShaderPass(CASSharpenShader);
    casPass.enabled = true;
    const outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomGuardPass);
    composer.addPass(bloomPass);
    composer.addPass(vignettePass);
    composer.addPass(smaaPass);
    composer.addPass(casPass);
    composer.addPass(outputPass);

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
    };
  }, [gl, scene, camera, qualityTier]);

  useEffect(() => {
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    const w = Math.max(1, size.width);
    const h = Math.max(1, size.height);
    pipeline.composer.setPixelRatio(dpr);
    pipeline.composer.setSize(w, h);
    const texelUniform = pipeline.casPass.uniforms['uTexelSize'] as { value: THREE.Vector2 } | undefined;
    texelUniform?.value.set(1 / Math.max(1, w * dpr), 1 / Math.max(1, h * dpr));
  }, [pipeline, gl, qualityTier, size.width, size.height]);

  useEffect(() => {
    return () => {
      pipeline.bloomGuardPass.dispose();
      pipeline.bloomPass.dispose();
      pipeline.vignettePass.dispose();
      pipeline.smaaPass.dispose();
      pipeline.casPass.dispose();
      pipeline.outputPass.dispose();
      pipeline.composer.dispose();
      pipeline.target.dispose();
    };
  }, [pipeline]);

  // Render priority 1 replaces R3F default render pass when mounted.
  // Accumulate draw calls & triangles across all composer passes so TelemetryPill is honest.
  useFrame(() => {
    const isNormal = bridge.lookDevQa.viewMode === 'normal';
    pipeline.renderPass.camera = camera;
    pipeline.bloomGuardPass.enabled = isNormal && bridge.lookDevQa.bloomGuard;
    pipeline.bloomPass.enabled = isNormal;
    pipeline.vignettePass.enabled = isNormal;
    pipeline.smaaPass.enabled = isNormal;
    pipeline.casPass.enabled = isNormal;

    const prevAutoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    gl.info.reset();
    pipeline.composer.render();
    gl.info.autoReset = prevAutoReset;
  }, 1);

  return null;
}
