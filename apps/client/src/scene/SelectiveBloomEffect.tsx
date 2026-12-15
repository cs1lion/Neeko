import type { RoomQualityTier } from '@neeko/protocol';
import {
  createLookDevComposerPipeline,
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  NEEKO_G4_ANIME_PROFILE,
  NEEKO_G7_ANIME_PROFILE,
  type RenderingProfile,
} from '@neeko/rendering-core';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { ClientRenderingProfileId, SceneBridge } from './scene-bridge.js';

interface SelectiveBloomEffectProps {
  qualityTier: RoomQualityTier;
  renderingProfileId?: ClientRenderingProfileId;
  bridge: SceneBridge;
}

function resolveBaseProfile(profileId: ClientRenderingProfileId): RenderingProfile {
  if (profileId === 'g7_anime') return NEEKO_G7_ANIME_PROFILE;
  if (profileId === 'g4_anime') return NEEKO_G4_ANIME_PROFILE;
  if (profileId === 'anime_v1_aces') return NEEKO_ANIME_V1_CAL_ACES_PROFILE;
  if (profileId === 'anime_v1_agx') return NEEKO_ANIME_V1_CAL_AGX_PROFILE;
  return NEEKO_BASELINE_PROFILE;
}

function buildComposerProfile(
  qualityTier: RoomQualityTier,
  profileId: ClientRenderingProfileId,
): RenderingProfile {
  const base = resolveBaseProfile(profileId);
  const isUltra = qualityTier === 'ultra';
  const maxDpr = isUltra || profileId === 'g7_anime' ? 2 : 1.75;
  return {
    ...base,
    renderer: {
      ...base.renderer,
      maxDpr,
    },
    postProcessing: {
      ...base.postProcessing,
      bloom: {
        ...base.postProcessing.bloom,
        strength: isUltra ? Math.max(base.postProcessing.bloom.strength, 0.24) : base.postProcessing.bloom.strength,
        halfResolution: !isUltra,
      },
    },
  };
}

/**
 * Desktop-tier post-processing pipeline delegated to `@neeko/rendering-core`:
 * - WebGL2 MSAA HalfFloat render target (depth + stencil enabled for G7 brow-through pass)
 * - Profile-synchronized HDR-only Selective Bloom + Vignette + SMAA + restrained CAS before OutputPass
 */
export function SelectiveBloomEffect({
  qualityTier,
  renderingProfileId,
  bridge,
}: SelectiveBloomEffectProps) {
  const { gl, scene, camera, size } = useThree();
  const activeProfileId = renderingProfileId ?? bridge.renderingProfileId;
  const resolvedProfile = useMemo(
    () => buildComposerProfile(qualityTier, activeProfileId),
    [qualityTier, activeProfileId],
  );

  const pipeline = useMemo(
    () =>
      createLookDevComposerPipeline({
        renderer: gl,
        scene,
        camera,
        width: Math.max(1, size.width),
        height: Math.max(1, size.height),
        profile: buildComposerProfile(qualityTier, activeProfileId),
      }),
    [gl, scene, camera, qualityTier],
  );

  useEffect(() => {
    pipeline.applyProfile(resolvedProfile);
    const dpr = Math.min(gl.getPixelRatio(), resolvedProfile.renderer.maxDpr);
    pipeline.resize(Math.max(1, size.width), Math.max(1, size.height), dpr);
  }, [pipeline, gl, resolvedProfile, size.width, size.height]);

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
