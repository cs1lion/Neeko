import type { MToonMaterial } from '@pixiv/three-vrm';

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';
const FRAGMENT_ANCHOR_RIM_ADD = 'col += rimMix * rim;';

const HAIR_ANGEL_RING_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // Flagship anime hair: cel-stepped dual-band angel-ring + strand crevice ink + cyan-violet tip glow
      float ndv = saturate( dot( viewDir, normal ) );
      float curv = clamp( length( fwidth( normal ) ) * 2.4, 0.0, 1.0 );

      // Crisp screen-space strand separation & deep indigo silhouette contour (0 extra triangles)
      float strandCrease = smoothstep( 0.16, 0.62, curv );
      float edgeInk = smoothstep( 0.22, 0.06, ndv );
      col = mix( col, col * vec3( 0.66, 0.68, 0.84 ), strandCrease * 0.52 );
      col = mix( col, vec3( 0.045, 0.052, 0.14 ), edgeInk * 0.48 );

      // Dual-band cel-stepped anime angel ring (Honkai / Wuthering Waves style)
      vec3 hairHalf = normalize( viewDir + vec3( 0.18, 0.52, 0.83 ) );
      float strandBreak = 1.0 - strandCrease * 0.42;
      float bandPos = normal.y - 0.34 + normal.x * 0.14;
      float bandSoft = pow( saturate( 1.0 - abs( bandPos ) * 2.2 ), 2.2 );
      float bandCore = smoothstep( 0.56, 0.78, saturate( 1.0 - abs( bandPos - 0.03 ) * 3.8 ) * strandBreak );
      float specBroad = pow( saturate( dot( normal, hairHalf ) ), 8.0 );
      float specCrisp = smoothstep( 0.32, 0.58, pow( saturate( dot( normal, hairHalf ) ), 14.0 ) );
      float strandLit = smoothstep( 0.025, 0.24, dot( col, vec3( 0.2126, 0.7152, 0.0722 ) ) );

      float cyanTip = smoothstep( 0.07, 0.36, diffuseColor.b - diffuseColor.r );
      vec3 angelHaloTint = mix( vec3( 0.96, 0.92, 1.04 ), vec3( 0.58, 0.76, 1.28 ), cyanTip );
      vec3 angelCoreTint = mix( vec3( 1.12, 1.08, 1.18 ), vec3( 0.88, 0.96, 1.38 ), cyanTip );
      float litGate = 0.38 + 0.62 * strandLit;
      col += angelHaloTint * ( bandSoft * specBroad * 0.40 * litGate );
      col += angelCoreTint * ( bandCore * specCrisp * 0.48 * litGate );

      // Crisp silhouette rim light inside the ink edge so hair pops against the night loft
      float innerRim = smoothstep( 0.42, 0.16, ndv ) * ( 1.0 - edgeInk * 0.75 );
      vec3 hairRimTint = mix( vec3( 0.78, 0.74, 0.92 ), vec3( 0.32, 0.52, 1.05 ), cyanTip );
      col += hairRimTint * innerRim * 0.22 * ( 0.4 + 0.6 * saturate( normal.y * 0.5 + 0.5 ) );

      // Vivid blue-violet-cyan hair tip luminescence faithful to 2D Live2D artwork
      col += vec3( 0.06, 0.16, 0.34 ) * cyanTip * ( 0.35 + 0.65 * strandLit );
    }
  #endif
`;

const CLOTH_IRIDESCENCE_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // Linear-space albedo segmentation:
      // 1) Exclude warm bare skin (legs/hands/neck) strictly so rainbow iridescence NEVER stains skin
      // 2) Opaque holographic crystal white jacket (cool/neutral bright white ONLY)
      // 3) Deep velvety obsidian top, 4) Gleaming star charm
      float cMax = max( diffuseColor.r, max( diffuseColor.g, diffuseColor.b ) );
      float cMin = min( diffuseColor.r, min( diffuseColor.g, diffuseColor.b ) );
      float cSat = cMax - cMin;
      float cLuma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );

      float isWarmSkin =
        smoothstep( 0.04, 0.11, diffuseColor.r - diffuseColor.b ) *
        smoothstep( 0.01, 0.06, diffuseColor.r - diffuseColor.g ) *
        smoothstep( 0.18, 0.42, cLuma );
      float jacketMask =
        smoothstep( 0.36, 0.58, cLuma ) *
        ( 1.0 - smoothstep( 0.08, 0.16, cSat ) ) *
        ( 1.0 - isWarmSkin );
      float darkMask = 1.0 - smoothstep( 0.03, 0.16, cLuma );
      float accentMask = smoothstep( 0.20, 0.42, cSat ) * smoothstep( 0.16, 0.40, cLuma ) * ( 1.0 - isWarmSkin );

      float ndv = saturate( dot( normal, viewDir ) );
      float fresnel = pow( 1.0 - ndv, 1.9 );
      float foldCurv = clamp( length( fwidth( normal ) ) * 2.5, 0.0, 1.0 );

      // Crisp anime fold linework & subtle cool silhouette contour on fabric only (keep bare legs smooth & clean)
      float foldInk = smoothstep( 0.18, 0.62, foldCurv ) * ( 1.0 - isWarmSkin );
      float edgeInk = smoothstep( 0.20, 0.05, ndv ) * ( 1.0 - isWarmSkin * 0.75 );
      col = mix( col, col * vec3( 0.74, 0.75, 0.86 ), foldInk * 0.44 );
      col = mix( col, vec3( 0.11, 0.12, 0.24 ), edgeInk * 0.36 );

      if ( isWarmSkin > 0.01 ) {
        // Keep bare legs/hands/neck clean warm porcelain skin with soft peach shadow wrap (zero red stripes)
        float limbSss = pow( 1.0 - ndv, 2.2 ) * ( 0.4 + 0.6 * saturate( normal.y * 0.5 + 0.5 ) );
        col += vec3( 0.12, 0.045, 0.052 ) * limbSss * 0.18 * isWarmSkin;
      }

      if ( jacketMask > 0.01 ) {
        // Multi-band holographic prism-crystal thin-film iridescence (lavender -> sakura -> ice-cyan -> soft-gold)
        float phase = ( 1.0 - ndv ) * 6.4 + normal.y * 2.1 + normal.x * 1.45 + foldCurv * 1.2;
        vec3 irid = 0.54 + 0.46 * cos( phase + vec3( 0.25, 2.05, 4.05 ) );
        vec3 crystalHalf = normalize( viewDir + vec3( 0.26, 0.56, 0.78 ) );
        float crystalSpec = pow( saturate( dot( normal, crystalHalf ) ), 28.0 );
        float facetGlint = smoothstep( 0.58, 0.84, pow( saturate( dot( normal, crystalHalf ) ), 42.0 ) );
        float prismRim = pow( 1.0 - ndv, 3.0 ) * ( 1.0 - edgeInk * 0.5 );

        // Keep white jacket clean & bright while adding luminous rainbow prism along folds & edges
        col += irid * ( 0.14 + 0.42 * fresnel + foldInk * 0.10 ) * jacketMask;
        col += mix( vec3( 0.96, 0.99, 1.15 ), irid, 0.5 ) * ( crystalSpec * 0.36 + facetGlint * 0.28 + prismRim * 0.22 ) * jacketMask;
      }

      if ( darkMask > 0.01 ) {
        // Deep velvety obsidian-navy fabric with sculpted cool satin sheen on fold ridges
        col = mix( col, col * vec3( 0.56, 0.58, 0.70 ), darkMask * 0.72 );
        float velvetSheen = pow( 1.0 - ndv, 2.5 ) * saturate( normal.y * 0.5 + 0.5 );
        col += vec3( 0.18, 0.22, 0.38 ) * ( velvetSheen * 0.46 + foldInk * 0.12 ) * darkMask;
      }

      if ( accentMask > 0.01 ) {
        // Gleaming metallic sparkle on chest star charm, gold trims & holographic badges
        vec3 metalHalf = normalize( viewDir + vec3( 0.22, 0.54, 0.81 ) );
        float metalSpec = pow( saturate( dot( normal, metalHalf ) ), 36.0 );
        col += ( diffuseColor.rgb * 0.28 + vec3( 1.15, 1.06, 0.88 ) * metalSpec * 0.72 ) * accentMask;
      }
    }
  #endif
`;

const CLEAN_CLOTH_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // Clean anime fabric & bare-limb-safe shading (zero rainbow iridescence, zero red stripes)
      float cLuma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
      float isWarmSkin =
        smoothstep( 0.03, 0.09, diffuseColor.r - diffuseColor.b ) *
        smoothstep( 0.005, 0.04, diffuseColor.r - diffuseColor.g ) *
        smoothstep( 0.14, 0.36, cLuma );
      float ndv = saturate( dot( normal, viewDir ) );
      float foldCurv = clamp( length( fwidth( normal ) ) * 2.0, 0.0, 1.0 );
      float foldInk = smoothstep( 0.20, 0.65, foldCurv ) * ( 1.0 - isWarmSkin );
      col = mix( col, col * vec3( 0.80, 0.81, 0.89 ), foldInk * 0.32 );
      float satinRim = pow( 1.0 - ndv, 2.8 ) * saturate( normal.y * 0.5 + 0.5 ) * ( 1.0 - isWarmSkin );
      col += vec3( 0.20, 0.22, 0.32 ) * satinRim * 0.24;
    }
  #endif
`;

const CLEAN_ANIME_SKIN_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // Clean AAA anime porcelain skin pass for standard authored VRM skin materials
      float ndv = saturate( dot( normal, viewDir ) );
      float sssWrap = pow( 1.0 - ndv, 2.4 ) * ( 0.45 + 0.55 * saturate( normal.y * 0.5 + 0.5 ) );
      float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      float shadowZone = 1.0 - smoothstep( 0.26, 0.66, luma );
      col += vec3( 0.14, 0.055, 0.062 ) * ( sssWrap * 0.18 + shadowZone * 0.09 );
    }
  #endif
`;

const SKIN_VERT_DECL = /* glsl */ `
varying vec3 vAnimeSkinLocalPos;
`;

const SKIN_VERT_BODY = /* glsl */ `
  vAnimeSkinLocalPos = position;
`;

const SKIN_FRAG_DECL = /* glsl */ `
varying vec3 vAnimeSkinLocalPos;
`;

const SKIN_VOLUME_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // 2026 linear-space pixel-segmented anime face/skin master pass (Wuthering Waves / NTE / HSR inspired):
      // Note: diffuseColor.rgb is LINEAR space (fair anime skin has dLuma ~0.6-0.8, dSat ~0.25-0.38).
      float dLuma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );

      float absX = abs( vAnimeSkinLocalPos.x );
      float py = vAnimeSkinLocalPos.y;
      float pz = vAnimeSkinLocalPos.z;
      float isFrontFace = smoothstep( 0.110, 0.140, pz );

      // Linear-space pixel-class masks (zero spillover between skin, inked lashes, and heterochromia iris)
      float eyeWindow =
        smoothstep( 0.014, 0.022, absX ) * ( 1.0 - smoothstep( 0.062, 0.072, absX ) ) *
        smoothstep( 1.458, 1.466, py ) * ( 1.0 - smoothstep( 1.495, 1.504, py ) ) * isFrontFace;
      float lashBrowWindow =
        ( 1.0 - smoothstep( 0.068, 0.078, absX ) ) *
        smoothstep( 1.456, 1.464, py ) * ( 1.0 - smoothstep( 1.518, 1.528, py ) ) * isFrontFace;

      float isBlueIris = smoothstep( 0.025, 0.08, diffuseColor.b - diffuseColor.r );
      float isGoldIris = smoothstep( 0.14, 0.24, diffuseColor.g - diffuseColor.b ) * smoothstep( 0.15, 0.35, diffuseColor.r );
      float isPaintedIris = max( isBlueIris, isGoldIris ) * eyeWindow;
      float isInkFeature = ( 1.0 - smoothstep( 0.04, 0.15, dLuma ) ) * lashBrowWindow;
      float skinMask = smoothstep( 0.22, 0.42, dLuma ) * ( 1.0 - isPaintedIris ) * ( 1.0 - eyeWindow * 0.85 );

      // 1) Matte-porcelain anime skin: brighten muddy Tripo base + warm peach SSS strictly on skin pixels
      col = mix( col, pow( max( col, vec3( 0.001 ) ), vec3( 0.92 ) ) * vec3( 1.04, 1.01, 1.00 ), skinMask * 0.45 );
      float ndv = saturate( dot( normal, viewDir ) );
      float sssWrap = pow( 1.0 - ndv, 2.2 ) * ( 0.42 + 0.58 * saturate( normal.y * 0.5 + 0.5 ) );
      float luma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      float shadowZone = 1.0 - smoothstep( 0.24, 0.62, luma );
      col += vec3( 0.18, 0.065, 0.075 ) * ( sssWrap * 0.20 + shadowZone * 0.12 ) * skinMask;

      // Subtle 2026 porcelain nose-tip pinpoint highlight
      vec2 noseDelta = vec2( absX / 0.008, ( py - 1.459 ) / 0.0055 );
      float noseGleam = exp( -dot( noseDelta, noseDelta ) * 1.8 ) * isFrontFace * skinMask;
      col += vec3( 0.16, 0.14, 0.15 ) * noseGleam;

      // Pure bright sclera lift inside painted eye window (non-iris bright pixels)
      float paintedSclera = eyeWindow * ( 1.0 - isPaintedIris ) * smoothstep( 0.30, 0.52, dLuma );
      col = mix( col, max( col, vec3( 0.94, 0.95, 0.99 ) ), paintedSclera * 0.62 );

      // 2) 2026 Anime Forehead Bangs Cast Shadow (soft scalloped lavender-tinted shadow right beneath bangs)
      float foreheadBand =
        smoothstep( 1.490, 1.508, py ) * ( 1.0 - smoothstep( 1.538, 1.562, py ) ) *
        ( 1.0 - smoothstep( 0.056, 0.082, absX ) ) * isFrontFace;
      float strandWave = 0.55 + 0.45 * sin( vAnimeSkinLocalPos.x * 115.0 + 0.6 );
      float bangsShadow = foreheadBand * ( 0.45 + 0.55 * strandWave ) * skinMask;
      col = mix( col, col * vec3( 0.82, 0.79, 0.91 ), bangsShadow * 0.65 );

      // 3) Translucent 2026 sakura-peach cheek blush (strictly localized to apple-cheek ovals)
      vec2 cheekDelta = vec2( ( absX - 0.044 ) / 0.020, ( py - 1.454 ) / 0.013 );
      float cheekBlush = exp( -dot( cheekDelta, cheekDelta ) * 1.35 ) * isFrontFace * skinMask;
      col = mix( col, col * vec3( 1.03, 0.86, 0.89 ) + vec3( 0.05, 0.01, 0.018 ), cheekBlush * 0.55 );

      // 4) Crisp deep-indigo inked eyelashes & eyebrows (zero peach washout)
      col = mix( col, col * vec3( 0.55, 0.58, 0.78 ), isInkFeature * 0.72 );

      // 5) Jewel-like heterochromia iris boost + lower-crescent bounce glow + pinpoint wet-cornea catchlights
      if ( isPaintedIris > 0.01 ) {
        float irisLuma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
        vec3 vividIris = mix( vec3( irisLuma ), col, 1.38 );
        float lowerCrescent = smoothstep( 1.482, 1.466, py );
        vividIris += diffuseColor.rgb * ( 0.55 * lowerCrescent );
        col = mix( col, vividIris, isPaintedIris );

        vec3 irisHalf1 = normalize( viewDir + vec3( 0.26, 0.44, 0.86 ) );
        vec3 irisHalf2 = normalize( viewDir + vec3( -0.32, -0.24, 0.91 ) );
        float c1 = smoothstep( 0.82, 0.95, pow( saturate( dot( normal, irisHalf1 ) ), 50.0 ) );
        float c2 = smoothstep( 0.86, 0.97, pow( saturate( dot( normal, irisHalf2 ) ), 70.0 ) );
        col += vec3( 1.35, 1.40, 1.52 ) * ( c1 * 0.82 + c2 * 0.38 ) * isPaintedIris;
      }
    }
  #endif
`;

const EYE_SPARKLE_SNIPPET = /* glsl */ `
  col += rimMix * rim;
  #ifndef OUTLINE
    {
      // 2026 crystal-clear anime heterochromia eyes: pure luminous sclera, vivid iris, crisp catchlights, zero smudge
      float cMax = max( col.r, max( col.g, col.b ) );
      float cMin = min( col.r, min( col.g, col.b ) );
      float cLuma = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
      float isSclera = smoothstep( 0.46, 0.72, cLuma ) * ( 1.0 - smoothstep( 0.08, 0.22, cMax - cMin ) );

      // Keep eye whites pure & bright with zero dark banding; boost blue/gold iris chroma cleanly
      col = mix( col, max( col, vec3( 0.93, 0.94, 0.98 ) ), isSclera * 0.64 );
      float chromaGain = mix( 1.18, 1.0, isSclera );
      col = mix( vec3( cLuma ), col, chromaGain );

      // Crisp pinpoint anime wet-cornea specular catchlights
      vec3 eyeHalfPrimary = normalize( viewDir + vec3( 0.28, 0.46, 0.84 ) );
      vec3 eyeHalfSecondary = normalize( viewDir + vec3( -0.34, -0.26, 0.90 ) );
      float catch1 = smoothstep( 0.84, 0.96, pow( saturate( dot( normal, eyeHalfPrimary ) ), 56.0 ) );
      float catch2 = smoothstep( 0.88, 0.98, pow( saturate( dot( normal, eyeHalfSecondary ) ), 76.0 ) );
      col += vec3( 1.18, 1.22, 1.32 ) * ( catch1 * 0.68 + catch2 * 0.34 );
    }
  #endif
`;

const patchedAnimeMaterials = new WeakSet<MToonMaterial>();

export function injectHairAngelRingGlsl(fragmentShader: string): {
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('angelHaloTint')) {
    return { fragmentShader, injected: true };
  }
  if (!fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)) {
    return { fragmentShader, injected: false };
  }
  return {
    fragmentShader: fragmentShader.replace(FRAGMENT_ANCHOR_RIM_ADD, HAIR_ANGEL_RING_SNIPPET),
    injected: true,
  };
}

export function injectClothIridescenceGlsl(fragmentShader: string): {
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('jacketMask')) {
    return { fragmentShader, injected: true };
  }
  if (!fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)) {
    return { fragmentShader, injected: false };
  }
  return {
    fragmentShader: fragmentShader.replace(FRAGMENT_ANCHOR_RIM_ADD, CLOTH_IRIDESCENCE_SNIPPET),
    injected: true,
  };
}

export function injectSkinVolumeGlsl(
  vertexShader: string,
  fragmentShader: string,
): {
  vertexShader: string;
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('vAnimeSkinLocalPos')) {
    return { vertexShader, fragmentShader, injected: true };
  }
  if (
    !vertexShader.includes(VERTEX_ANCHOR_MAIN) ||
    !fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT) ||
    !fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)
  ) {
    return { vertexShader, fragmentShader, injected: false };
  }
  return {
    vertexShader: vertexShader.replace(
      VERTEX_ANCHOR_MAIN,
      `${SKIN_VERT_DECL}\n${VERTEX_ANCHOR_MAIN}\n${SKIN_VERT_BODY}`,
    ),
    fragmentShader: fragmentShader
      .replace(FRAGMENT_ANCHOR_STRUCT, `${SKIN_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`)
      .replace(FRAGMENT_ANCHOR_RIM_ADD, SKIN_VOLUME_SNIPPET),
    injected: true,
  };
}

export function injectEyeSparkleGlsl(fragmentShader: string): {
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('eyeHalfPrimary')) {
    return { fragmentShader, injected: true };
  }
  if (!fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)) {
    return { fragmentShader, injected: false };
  }
  return {
    fragmentShader: fragmentShader.replace(FRAGMENT_ANCHOR_RIM_ADD, EYE_SPARKLE_SNIPPET),
    injected: true,
  };
}

function attachFragmentPatch(
  material: MToonMaterial,
  cacheTag: string,
  injector: (frag: string) => { fragmentShader: string; injected: boolean },
): boolean {
  if (material.isOutline || patchedAnimeMaterials.has(material)) return false;
  patchedAnimeMaterials.add(material);

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey?.bind(material);

  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|${cacheTag}` : cacheTag;
  };

  material.onBeforeCompile = (shader, renderer) => {
    prevOnBeforeCompile?.call(material, shader, renderer);
    const patched = injector(shader.fragmentShader);
    if (patched.injected) {
      shader.fragmentShader = patched.fragmentShader;
    }
  };

  material.needsUpdate = true;
  return true;
}

export function injectCleanClothGlsl(fragmentShader: string): {
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('satinRim')) {
    return { fragmentShader, injected: true };
  }
  if (!fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)) {
    return { fragmentShader, injected: false };
  }
  return {
    fragmentShader: fragmentShader.replace(FRAGMENT_ANCHOR_RIM_ADD, CLEAN_CLOTH_SNIPPET),
    injected: true,
  };
}

export function injectCleanAnimeSkinGlsl(fragmentShader: string): {
  fragmentShader: string;
  injected: boolean;
} {
  if (fragmentShader.includes('Clean AAA anime porcelain skin')) {
    return { fragmentShader, injected: true };
  }
  if (!fragmentShader.includes(FRAGMENT_ANCHOR_RIM_ADD)) {
    return { fragmentShader, injected: false };
  }
  return {
    fragmentShader: fragmentShader.replace(FRAGMENT_ANCHOR_RIM_ADD, CLEAN_ANIME_SKIN_SNIPPET),
    injected: true,
  };
}

export function patchHairAngelRingShader(material: MToonMaterial): boolean {
  return attachFragmentPatch(material, 'neeko-hair-angel-ring-v4', injectHairAngelRingGlsl);
}

export function patchClothIridescenceShader(material: MToonMaterial): boolean {
  return attachFragmentPatch(material, 'neeko-cloth-iridescence-v4', injectClothIridescenceGlsl);
}

export function patchCleanClothShader(material: MToonMaterial): boolean {
  return attachFragmentPatch(material, 'neeko-clean-cloth-v1', injectCleanClothGlsl);
}

export function patchCleanAnimeSkinShader(material: MToonMaterial): boolean {
  return attachFragmentPatch(material, 'neeko-clean-skin-v1', injectCleanAnimeSkinGlsl);
}

export function patchSkinVolumeShader(material: MToonMaterial): boolean {
  if (material.isOutline || patchedAnimeMaterials.has(material)) return false;
  patchedAnimeMaterials.add(material);

  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey?.bind(material);

  material.customProgramCacheKey = () => {
    const base = prevCacheKey ? prevCacheKey() : '';
    return base ? `${base}|neeko-skin-volume-v3` : 'neeko-skin-volume-v3';
  };

  material.onBeforeCompile = (shader, renderer) => {
    prevOnBeforeCompile?.call(material, shader, renderer);
    const patched = injectSkinVolumeGlsl(shader.vertexShader, shader.fragmentShader);
    if (patched.injected) {
      shader.vertexShader = patched.vertexShader;
      shader.fragmentShader = patched.fragmentShader;
    }
  };

  material.needsUpdate = true;
  return true;
}

export function patchEyeSparkleShader(material: MToonMaterial): boolean {
  return attachFragmentPatch(material, 'neeko-eye-sparkle-v1', injectEyeSparkleGlsl);
}
