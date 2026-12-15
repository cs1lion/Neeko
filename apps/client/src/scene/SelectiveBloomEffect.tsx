import type { RoomQualityTier } from '@neeko/protocol';
import {
  createLookDevComposerPipeline,
  NEEKO_BASELINE_PROFILE,
  type RenderingProfile,
} from '@neeko/rendering-core';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { SceneBridge } from './scene-bridge.js';

interface SelectiveBloomEffectProps {
  qualityTier: RoomQualityTier;
  bridge: SceneBridge;
}

function buildComposerProfile(qualityTier: RoomQualityTier): RenderingProfile {
  const isUltra = qualityTier === 'ultra';
  return {
    ...NEEKO_BASELINE_PROFILE,
    renderer: {
      ...NEEKO_BASELINE_PROFILE.renderer,
      maxDpr: isUltra ? 2 : 1.75,
    },
    postProcessing: {
      ...NEEKO_BASELINE_PROFILE.postProcessing,
      bloom: {
        ...NEEKO_BASELINE_PROFILE.postProcessing.bloom,
        strength: isUltra ? 0.24 : 0.18,
        radius: 0.34,
        threshold: 1.8,
        halfResolution: !isUltra,
      },
    },
  };
}

/**
 * Desktop-tier post-processing pipeline delegated to `@neeko/rendering-core`:
 * - WebGL2 MSAA HalfFloat render target
 * - Strict HDR-only Selective Bloom (`threshold = 1.80`, tight `radius = 0.34`) so character never gets fluorescent haze
 * - Linear-space subtle Vignette + SMAA anti-aliasing + Contrast Adaptive Sharpening (CAS) before OutputPass
 */
export function SelectiveBloomEffect({ qualityTier, bridge }: SelectiveBloomEffectProps) {
  const { gl, scene, camera, size } = useThree();

  const pipeline = useMemo(
    () =>
      createLookDevComposerPipeline({
        renderer: gl,
        scene,
        camera,
        width: Math.max(1, size.width),
        height: Math.max(1, size.height),
        profile: buildComposerProfile(qualityTier),
      }),
    [gl, scene, camera, qualityTier],
  );

  useEffect(() => {
    const dpr = Math.min(gl.getPixelRatio(), qualityTier === 'ultra' ? 2 : 1.75);
    pipeline.resize(Math.max(1, size.width), Math.max(1, size.height), dpr);
  }, [pipeline, gl, qualityTier, size.width, size.height]);

  useEffect(() => {
    return () => {
      pipeline.dispose();
    };
  }, [pipeline]);

  // Render priority 1 replaces R3F default render pass when mounted.
  // Accumulate draw calls & triangles across all composer passes so TelemetryPill is honest.
  useFrame(() => {
    const prevAutoReset = gl.info.autoReset;
    gl.info.autoReset = false;
    gl.info.reset();
    pipeline.render({
      viewMode: bridge.lookDevQa.viewMode,
      bloomGuard: bridge.lookDevQa.bloomGuard,
      camera,
    });
    gl.info.autoReset = prevAutoReset;
  }, 1);

  return null;
}
