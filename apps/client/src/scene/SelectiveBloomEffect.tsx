import type { RoomQualityTier } from '@neeko/protocol';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

interface SelectiveBloomEffectProps {
  qualityTier: RoomQualityTier;
}

/**
 * Restrained high-threshold selective bloom (`threshold > 0.95`) for `Standard` and `Ultra` tiers.
 * Uses HalfFloat WebGLRenderTarget so HDR emissive strips (`toneMapped={false}`) glow gently
 * while character skin/hair (`luminance < 0.92`) NEVER washes out. Completely unmounted in `Eco`.
 */
export function SelectiveBloomEffect({ qualityTier }: SelectiveBloomEffectProps) {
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
    const bloomRes = new THREE.Vector2(
      qualityTier === 'ultra' ? width : Math.max(1, Math.floor(width * 0.5)),
      qualityTier === 'ultra' ? height : Math.max(1, Math.floor(height * 0.5)),
    );
    const bloomPass = new UnrealBloomPass(
      bloomRes,
      qualityTier === 'ultra' ? 0.38 : 0.3,
      0.48,
      0.98, // Strict high threshold (> 0.95) so skin & matte cream walls never bloom
    );
    const outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    return { composer, target, renderPass, bloomPass, outputPass };
  }, [gl, scene, camera, qualityTier]);

  useEffect(() => {
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    pipeline.composer.setPixelRatio(dpr);
    pipeline.composer.setSize(Math.max(1, size.width), Math.max(1, size.height));
  }, [pipeline, gl, qualityTier, size.width, size.height]);

  useEffect(() => {
    return () => {
      pipeline.bloomPass.dispose();
      pipeline.outputPass.dispose();
      pipeline.composer.dispose();
      pipeline.target.dispose();
    };
  }, [pipeline]);

  // Render priority 1 replaces R3F default render pass when mounted.
  // Accumulate draw calls & triangles across all composer passes so TelemetryPill is honest.
  useFrame(() => {
    pipeline.renderPass.camera = camera;
    const prevAutoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    gl.info.reset();
    pipeline.composer.render();
    gl.info.autoReset = prevAutoReset;
  }, 1);

  return null;
}
