import type { RoomQualityTier } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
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
      // Hue-preserving luminance clamp so saturated neon accents never shift toward cyan/white
      float lum = dot(tex.rgb, vec3(0.2126, 0.7152, 0.0722));
      vec3 guarded = lum > uMaxLuminance ? tex.rgb * (uMaxLuminance / max(lum, 1e-4)) : tex.rgb;
      gl_FragColor = vec4(guarded, tex.a);
    }
  `,
};

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTexelSize: { value: new THREE.Vector2(1 / 1280, 1 / 800) },
    uSharpness: { value: 0.16 },
    uStrength: { value: 0.14 },
    uSaturation: { value: 1.08 },
    uContrast: { value: 1.04 },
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
    uniform float uStrength;
    uniform float uSaturation;
    uniform float uContrast;
    varying vec2 vUv;
    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 c = tex.rgb;

      // Lightweight Contrast-Adaptive Sharpening (CAS-style, zero extra pass) for crisp anime lines & textures
      vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uTexelSize.y)).rgb;
      vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, uTexelSize.y)).rgb;
      vec3 e = texture2D(tDiffuse, vUv + vec2(uTexelSize.x, 0.0)).rgb;
      vec3 w = texture2D(tDiffuse, vUv - vec2(uTexelSize.x, 0.0)).rgb;
      vec3 minC = min(c, min(min(n, s), min(e, w)));
      vec3 maxC = max(c, max(max(n, s), max(e, w)));
      vec3 blur = (n + s + e + w) * 0.25;
      vec3 col = clamp(c + (c - blur) * uSharpness, minC * 0.96, maxC * 1.04);

      // Clean black-floor anchor (removes milky gray wash) + gentle anime saturation & contrast polish
      col = max(col - vec3(0.008), vec3(0.0)) * 1.01;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);

      vec2 centered = vUv - vec2(0.5);
      float dist = dot(centered, centered);
      float vig = 1.0 - smoothstep(0.14, 0.72, dist) * uStrength;
      col *= vig;

      // Subtle triangular-PDF screen-space dithering to eliminate dark-indigo 8-bit banding
      float n1 = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
      float n2 = fract(sin(dot(gl_FragCoord.xy + vec2(17.13, 31.71), vec2(39.346, 11.135))) * 43758.5453);
      col += (n1 + n2 - 1.0) * (0.5 / 255.0);

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), tex.a);
    }
  `,
};

/**
 * Restrained high-threshold selective bloom (`threshold = 1.35`) for `Standard` and `Ultra` tiers,
 * with WebGL2 MSAA on the composer target, hue-preserving QA BloomGuard, and dithered film Vignette.
 */
export function SelectiveBloomEffect({ qualityTier, bridge }: SelectiveBloomEffectProps) {
  const { gl, scene, camera, size } = useThree();

  const pipeline = useMemo(() => {
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    const desiredSamples = qualityTier === 'ultra' ? 4 : 2;
    const msaaSamples = gl.capabilities.isWebGL2
      ? Math.min(gl.capabilities.maxSamples || desiredSamples, desiredSamples)
      : 0;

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
      qualityTier === 'ultra' ? 0.34 : 0.26,
      0.48,
      1.42, // Tight HDR threshold (= 1.42) so only true neon/stars glow with zero veiling haze on avatar
    );
    const outputPass = new OutputPass();
    const vignettePass = new ShaderPass(VignetteShader);
    vignettePass.enabled = true;

    composer.addPass(renderPass);
    composer.addPass(bloomGuardPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
    composer.addPass(vignettePass);

    return { composer, target, renderPass, bloomGuardPass, bloomPass, outputPass, vignettePass };
  }, [gl, scene, camera, qualityTier]);

  useEffect(() => {
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    const w = Math.max(1, size.width);
    const h = Math.max(1, size.height);
    pipeline.composer.setPixelRatio(dpr);
    pipeline.composer.setSize(w, h);
    const texelUniform = pipeline.vignettePass.uniforms.uTexelSize;
    if (texelUniform?.value instanceof THREE.Vector2) {
      texelUniform.value.set(1 / Math.max(1, w * dpr), 1 / Math.max(1, h * dpr));
    }
  }, [pipeline, gl, qualityTier, size.width, size.height]);

  useEffect(() => {
    return () => {
      pipeline.bloomGuardPass.dispose();
      pipeline.bloomPass.dispose();
      pipeline.outputPass.dispose();
      pipeline.vignettePass.dispose();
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

    const prevAutoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    gl.info.reset();
    pipeline.composer.render();
    gl.info.autoReset = prevAutoReset;
  }, 1);

  return null;
}
