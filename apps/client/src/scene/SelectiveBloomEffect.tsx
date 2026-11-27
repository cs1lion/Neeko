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
      gl_FragColor = vec4(min(tex.rgb, vec3(uMaxLuminance)), tex.a);
    }
  `,
};

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    uStrength: { value: 0.16 },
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
      float vig = 1.0 - smoothstep(0.14, 0.72, dist) * uStrength;
      gl_FragColor = vec4(tex.rgb * vig, tex.a);
    }
  `,
};

/**
 * Restrained high-threshold selective bloom (`threshold = 1.35`) for `Standard` and `Ultra` tiers,
 * plus optional QA BloomGuard (0 DC when disabled) and subtle film Vignette after OutputPass.
 */
export function SelectiveBloomEffect({ qualityTier, bridge }: SelectiveBloomEffectProps) {
  const { gl, scene, camera, size } = useThree();

  const pipeline = useMemo(() => {
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);

    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(width * dpr)),
      Math.max(1, Math.floor(height * dpr)),
      {
        type: THREE.HalfFloatType,
        samples: 0,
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
      qualityTier === 'ultra' ? 0.38 : 0.3,
      0.56,
      1.35, // Strict HDR threshold (= 1.35) so Cyber-Cream hoodie and white socks never bloom halo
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
    pipeline.composer.setPixelRatio(dpr);
    pipeline.composer.setSize(Math.max(1, size.width), Math.max(1, size.height));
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
