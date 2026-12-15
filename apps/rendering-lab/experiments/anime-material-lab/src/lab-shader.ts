import type { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import {
  hairShaderMode,
  shadingShaderMode,
  type LabConfig,
} from './config.js';
import { ROLE_IDS, ROLE_SHADER_ID, resolveMaterialRole, type Role } from './roles.js';

/**
 * Anime Material Lab experimental shader layer.
 *
 * Attached AFTER production normalization (MToon -> DesktopCel -> FaceSDF) by
 * chaining `onBeforeCompile`. All mode switches are uniforms except:
 *  - `soft_param` / `flow_dual_color` material parameter tweaks (restored on exit),
 *  - `pbr_reference` hair material swap (handled in scene-lab.ts).
 *
 * The stock baseline takes the pass-through branches:
 *  - `animeLabApplyShading` returns `baseShading` untouched when uLabShadeMode < 1.5,
 *  - `animeLabSpecular` returns vec3(0.0) for baseline/off/pbr hair and baseline accessory,
 *  - production DesktopCel specular intensities stay at their defaults.
 */

export type LabUniform<T> = { value: T };

export interface AnimeLabUniforms {
  uLabShadeMode: LabUniform<number>;
  uLabShadeUniformEdge: LabUniform<number>;
  uLabEdgeSkin: LabUniform<number>;
  uLabEdgeHair: LabUniform<number>;
  uLabEdgeCloth: LabUniform<number>;
  uLabEdgeHard: LabUniform<number>;
  uLabRamp: LabUniform<THREE.Vector4>;
  uLabRampMid: LabUniform<number>;

  uLabHairMode: LabUniform<number>;
  uLabHairUseFlow: LabUniform<number>;
  uLabHairMaskStrength: LabUniform<number>;
  uLabHairMaskLo: LabUniform<number>;
  uLabHairMaskHi: LabUniform<number>;
  uLabHairPower1: LabUniform<number>;
  uLabHairPower2: LabUniform<number>;
  uLabHairShift1: LabUniform<number>;
  uLabHairShift2: LabUniform<number>;
  uLabHairStrength1: LabUniform<number>;
  uLabHairStrength2: LabUniform<number>;
  uLabHairColorA: LabUniform<THREE.Color>;
  uLabHairColorB: LabUniform<THREE.Color>;
  uLabHairGateMin: LabUniform<number>;
  uLabHairGateMax: LabUniform<number>;
  uLabHairRimColor: LabUniform<THREE.Color>;
  uLabHairRimStrength: LabUniform<number>;
  uLabHairFlowMap: LabUniform<THREE.Texture | null>;
  uLabHasHairFlowMap: LabUniform<number>;
  uLabHairStrandMask: LabUniform<THREE.Texture | null>;
  uLabHasHairStrandMask: LabUniform<number>;

  uLabAccMetal: LabUniform<number>;
  uLabAccCrystal: LabUniform<number>;
  uLabAccRibbon: LabUniform<number>;
  uLabCrystalResin: LabUniform<number>;
  uLabMetalStrength: LabUniform<number>;
  uLabMetalEnvStrength: LabUniform<number>;
  uLabMetalGradA: LabUniform<THREE.Color>;
  uLabMetalGradB: LabUniform<THREE.Color>;
  uLabMetalKeyColor: LabUniform<THREE.Color>;
  uLabMetalKeyStrength: LabUniform<number>;
  uLabMetalRimColor: LabUniform<THREE.Color>;
  uLabMetalRimStrength: LabUniform<number>;
  uLabCrystalRimCool: LabUniform<THREE.Color>;
  uLabCrystalRimWarm: LabUniform<THREE.Color>;
  uLabCrystalSpecColor: LabUniform<THREE.Color>;
  uLabCrystalInternalA: LabUniform<THREE.Color>;
  uLabCrystalInternalB: LabUniform<THREE.Color>;
  uLabCrystalRimStrength: LabUniform<number>;
  uLabCrystalGlintStrength: LabUniform<number>;
  uLabCrystalInternalStrength: LabUniform<number>;
  uLabCrystalTranslucencyStrength: LabUniform<number>;
  uLabRibbonSheenColor: LabUniform<THREE.Color>;
  uLabRibbonFuzzColor: LabUniform<THREE.Color>;
  uLabRibbonSheenStrength: LabUniform<number>;
  uLabRibbonFuzzStrength: LabUniform<number>;
}

export interface MaterialSnapshot {
  readonly material: MToonMaterial;
  readonly role: Role;
  readonly baseToony: number;
  readonly baseShift: number;
  readonly baseGi: number;
  readonly baseShadeColor: THREE.Color;
  readonly baseRimColor: THREE.Color;
}

export interface AnimeLabController {
  readonly uniforms: AnimeLabUniforms;
  readonly roleUniforms: Record<Role, LabUniform<number>>;
  readonly snapshots: MaterialSnapshot[];
  readonly attachedMaterials: Set<MToonMaterial>;
  skippedOutlineCount: number;
  hairFlowMap: THREE.Texture | null;
  hairStrandMask: THREE.Texture | null;
  injectionFailures: string[];
}

const VERTEX_ANCHOR_MAIN = 'void main() {';
const FRAGMENT_ANCHOR_STRUCT = 'struct MToonMaterial {';
const SHADING_ANCHOR = 'float shading = getShading( dotNL, shadow, material.shadingShift );';
const SPEC_ANCHOR =
  'reflectedLight.directDiffuse += computeDesktopCelSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor );';

const LAB_FRAG_DECL = /* glsl */ `
#ifndef OUTLINE
uniform float uLabShadeMode;
uniform float uLabRole;
uniform float uLabShadeUniformEdge;
uniform float uLabEdgeSkin;
uniform float uLabEdgeHair;
uniform float uLabEdgeCloth;
uniform float uLabEdgeHard;
uniform vec4 uLabRamp;
uniform float uLabRampMid;

uniform float uLabHairMode;
uniform float uLabHairUseFlow;
uniform float uLabHairMaskStrength;
uniform float uLabHairMaskLo;
uniform float uLabHairMaskHi;
uniform float uLabHairPower1;
uniform float uLabHairPower2;
uniform float uLabHairShift1;
uniform float uLabHairShift2;
uniform float uLabHairStrength1;
uniform float uLabHairStrength2;
uniform vec3 uLabHairColorA;
uniform vec3 uLabHairColorB;
uniform float uLabHairGateMin;
uniform float uLabHairGateMax;
uniform vec3 uLabHairRimColor;
uniform float uLabHairRimStrength;
uniform sampler2D uLabHairFlowMap;
uniform float uLabHasHairFlowMap;
uniform sampler2D uLabHairStrandMask;
uniform float uLabHasHairStrandMask;

uniform float uLabAccMetal;
uniform float uLabAccCrystal;
uniform float uLabAccRibbon;
uniform float uLabCrystalResin;
uniform float uLabMetalStrength;
uniform float uLabMetalEnvStrength;
uniform vec3 uLabMetalGradA;
uniform vec3 uLabMetalGradB;
uniform vec3 uLabMetalKeyColor;
uniform float uLabMetalKeyStrength;
uniform vec3 uLabMetalRimColor;
uniform float uLabMetalRimStrength;
uniform vec3 uLabCrystalRimCool;
uniform vec3 uLabCrystalRimWarm;
uniform vec3 uLabCrystalSpecColor;
uniform vec3 uLabCrystalInternalA;
uniform vec3 uLabCrystalInternalB;
uniform float uLabCrystalRimStrength;
uniform float uLabCrystalGlintStrength;
uniform float uLabCrystalInternalStrength;
uniform float uLabCrystalTranslucencyStrength;
uniform vec3 uLabRibbonSheenColor;
uniform vec3 uLabRibbonFuzzColor;
uniform float uLabRibbonSheenStrength;
uniform float uLabRibbonFuzzStrength;

float animeLabRoleEdge( const in float role ) {
  if ( role < 0.5 ) return uLabEdgeHair;
  if ( role > 0.5 && role < 2.5 ) return uLabEdgeHard; // metal + crystal
  if ( role > 2.5 && role < 5.5 ) return uLabEdgeCloth; // ribbon + cloth + jacket
  return uLabEdgeSkin; // skin + face + other
}

float animeLabApplyShading(
  const in float baseShading,
  const in float dotNL,
  const in float shadow,
  const in float shadingShift,
  const in float role
) {
  if ( uLabShadeMode < 1.5 ) {
    return baseShading;
  }
  float x = dotNL + shadingShift;
  if ( uLabShadeMode < 2.5 ) {
    return smoothstep( -uLabShadeUniformEdge, uLabShadeUniformEdge, x ) * shadow;
  }
  if ( uLabShadeMode < 3.5 ) {
    float e = animeLabRoleEdge( role );
    return smoothstep( -e, e, x ) * shadow;
  }
  // ramp3: shadow -> mid plateau -> lit, both transitions soft.
  float lower = smoothstep( uLabRamp.x, uLabRamp.y, x ) * uLabRampMid;
  float upper = smoothstep( uLabRamp.z, uLabRamp.w, x ) * ( 1.0 - uLabRampMid );
  return clamp( lower + upper, 0.0, 1.0 ) * shadow;
}

vec3 animeLabFlowTangent( const in vec3 N, const in vec2 uv, const in float useFlow ) {
  vec3 upV = normalize( vCelHeadUpView );
  vec3 fallback = -upV - N * dot( -upV, N );
  if ( dot( fallback, fallback ) < 1e-8 ) {
    fallback = cross( N, vec3( 0.0, 1.0, 0.0 ) );
  }
  vec3 T = normalize( fallback + vec3( 1e-5, 1e-5, 0.0 ) );
  if ( useFlow < 0.5 || uLabHasHairFlowMap < 0.5 ) {
    return T;
  }
  // Sidecar encoding: R = du*0.5+0.5, G = dv*0.5+0.5 (glTF UV space, v down
  // the PNG), B = coherence/confidence (0 outside hair UV islands).
  vec3 flowSample = texture2D( uLabHairFlowMap, uv ).rgb;
  vec2 flow = flowSample.rg * 2.0 - 1.0;
  float flowLen = length( flow );
  float coherence = flowSample.b;
  if ( flowLen < 0.05 || coherence < 0.02 ) {
    return T;
  }
  flow /= flowLen;
  // Solve J * [Pu; Pv] = [dPdx; dPdy] for the view-space surface Jacobian,
  // with P = -vViewPosition and J = [[du/dx, dv/dx], [du/dy, dv/dy]].
  // Then T = fu * Pu + fv * Pv.
  vec3 P = -vViewPosition;
  vec3 dPdx = dFdx( P );
  vec3 dPdy = dFdy( P );
  vec2 ux = dFdx( uv );
  vec2 uy = dFdy( uv );
  float det = ux.x * uy.y - ux.y * uy.x;
  if ( abs( det ) < 1e-9 ) {
    return T;
  }
  vec3 flowVec =
    ( flow.x * uy.y - flow.y * uy.x ) * dPdx +
    ( -flow.x * ux.y + flow.y * ux.x ) * dPdy;
  flowVec /= det;
  if ( dot( flowVec, flowVec ) < 1e-12 ) {
    return T;
  }
  vec3 projected = flowVec - N * dot( N, flowVec );
  float len2 = dot( projected, projected );
  if ( len2 < 1e-10 ) {
    return T;
  }
  // Low-coherence pixels smoothly blend toward the head-up fallback instead
  // of flipping to arbitrary flow directions outside hair UV islands.
  float keepFlow = smoothstep( 0.02, 0.22, coherence );
  return normalize( mix( T, normalize( projected ), keepFlow ) );
}

float animeLabHairMaskSample( const in vec2 uv ) {
  if ( uLabHasHairStrandMask > 0.5 ) {
    return texture2D( uLabHairStrandMask, uv ).r;
  }
  // Smooth procedural fallback (no hard thresholds): broad strand-wise waves.
  float w1 = sin( uv.x * 41.0 + sin( uv.y * 17.0 ) * 1.7 );
  float w2 = sin( uv.y * 29.0 + uv.x * 13.0 );
  return clamp( 0.5 + 0.26 * w1 + 0.16 * w2, 0.0, 1.0 );
}

vec3 animeLabHairHighlight(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec2 uv
) {
  if ( uLabHairMode < 0.5 || uLabHairMode > 4.5 ) {
    return vec3( 0.0 );
  }
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float litGate = smoothstep( uLabHairGateMin, uLabHairGateMax, shading );
  if ( litGate <= 0.001 ) {
    return vec3( 0.0 );
  }
  vec3 T = animeLabFlowTangent( N, uv, uLabHairUseFlow );
  float maskSample = animeLabHairMaskSample( uv );
  float maskSmooth = smoothstep( uLabHairMaskLo, uLabHairMaskHi, maskSample );
  float maskMod = mix( 1.0 - 0.6 * uLabHairMaskStrength, 1.0, maskSmooth );

  vec3 col = vec3( 0.0 );
  if ( uLabHairStrength1 > 0.001 ) {
    vec3 T1 = normalize( T + N * uLabHairShift1 );
    float d1 = clamp( dot( T1, H ), -1.0, 1.0 );
    float s1 = sqrt( max( 0.0, 1.0 - d1 * d1 ) );
    float lobe1 = pow( s1, uLabHairPower1 );
    col += uLabHairColorA * ( lobe1 * uLabHairStrength1 * maskMod );
  }
  if ( uLabHairStrength2 > 0.001 ) {
    vec3 T2 = normalize( T + N * uLabHairShift2 );
    float d2 = clamp( dot( T2, H ), -1.0, 1.0 );
    float s2 = sqrt( max( 0.0, 1.0 - d2 * d2 ) );
    float lobe2 = pow( s2, uLabHairPower2 );
    col += uLabHairColorB * ( lobe2 * uLabHairStrength2 * maskMod );
  }
  if ( uLabHairMode > 3.5 && uLabHairRimStrength > 0.001 ) {
    float rim = pow( 1.0 - NdotV, 3.0 ) * mix( 0.2, 1.0, shading );
    col += uLabHairRimColor * ( rim * uLabHairRimStrength );
  }
  return col * litGate * lightColor * RECIPROCAL_PI;
}

vec3 animeLabMetalSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotL = clamp( dot( N, L ), -1.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  vec3 R = reflect( -V, N );
  float band = clamp( 0.5 + 0.5 * R.y + 0.1 * sin( R.x * 2.4 + R.z * 1.8 ), 0.0, 1.0 );
  vec3 envGrad = mix( uLabMetalGradA, uLabMetalGradB, smoothstep( 0.18, 0.84, band ) );
  envGrad *= mix( vec3( 1.0 ), diffuseColor * 1.6 + vec3( 0.12 ), 0.6 );
  float envTerm = ( 0.25 + 0.75 * shading ) * uLabMetalEnvStrength;
  // Clean two-lobe key streak: crisp core + soft halo, both smooth.
  float keyCore = smoothstep( 0.84, 0.95, pow( max( NdotH, 0.0 ), 58.0 ) );
  float keyHalo = smoothstep( 0.42, 0.86, pow( max( NdotH, 0.0 ), 12.0 ) ) * 0.34;
  float keyGate = mix( 0.06, 1.0, shading ) * smoothstep( 0.0, 0.28, NdotL );
  vec3 key = uLabMetalKeyColor * ( ( keyCore + keyHalo ) * keyGate * uLabMetalKeyStrength );
  float fres = pow( 1.0 - NdotV, 2.6 );
  vec3 rim = uLabMetalRimColor * ( fres * uLabMetalRimStrength * mix( 0.15, 1.0, shading ) );
  return ( envGrad * envTerm + key + rim ) * uLabMetalStrength * lightColor * RECIPROCAL_PI;
}

vec3 animeLabCrystalSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float backDot = clamp( dot( -N, L ), 0.0, 1.0 );
  float resin = clamp( uLabCrystalResin, 0.0, 1.0 );
  float litGate = mix( 0.25, 1.0, shading );

  float fresExponent = mix( 2.3, 3.0, resin );
  float fres = pow( 1.0 - NdotV, fresExponent );
  vec3 fresTint = mix( uLabCrystalRimCool, uLabCrystalRimWarm, smoothstep( 0.12, 0.88, 1.0 - NdotV ) );
  vec3 rim = fresTint * ( fres * uLabCrystalRimStrength * mix( 1.0, 0.45, resin ) * mix( 0.35, 1.0, litGate ) );

  float glintCrisp = smoothstep( 0.86, 0.94, pow( max( NdotH, 0.0 ), 58.0 ) ) * 1.15;
  float glintHalo = smoothstep( 0.72, 0.93, pow( max( NdotH, 0.0 ), 22.0 ) );
  float glintSoft = smoothstep( 0.42, 0.82, pow( max( NdotH, 0.0 ), 7.0 ) ) * 0.72;
  float glint = mix( glintCrisp + glintHalo * 0.45, glintSoft, resin );
  float glintGate = smoothstep( 0.06, 0.45, shading ) * ( 1.0 - 0.35 * resin );
  vec3 spec = uLabCrystalSpecColor * ( glint * glintGate * uLabCrystalGlintStrength );

  // Simplified internal gradient / refraction illusion + back-lit translucency.
  vec3 R = refract( -V, N, mix( 0.62, 0.72, resin ) );
  float gradT = clamp( 0.5 + 0.5 * ( R.y * 0.85 + sin( ( R.x + R.z ) * 3.0 + N.y * 2.2 ) * 0.24 ), 0.0, 1.0 );
  vec3 internalGrad = mix( uLabCrystalInternalA, uLabCrystalInternalB, smoothstep( 0.12, 0.88, gradT ) );
  internalGrad *= mix( vec3( 1.0 ), diffuseColor * 2.0 + vec3( 0.25 ), 0.32 );
  float backLit = pow( backDot, mix( 1.7, 0.8, resin ) ) * mix( 1.0, 0.25, resin );
  float internalBase = mix( 0.34, 0.5, resin );
  float internalWeight = internalBase + backLit * uLabCrystalTranslucencyStrength;
  vec3 transmissionTint = mix( vec3( 1.0 ), lightColor, 0.35 ) * ( 0.85 + 0.35 * backDot );
  vec3 internal = internalGrad * ( internalWeight * uLabCrystalInternalStrength * mix( 1.0, 0.86, resin ) ) * transmissionTint;

  return ( rim + spec + internal ) * lightColor * RECIPROCAL_PI;
}

vec3 animeLabRibbonSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading
) {
  vec3 H = normalize( L + V );
  float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
  float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
  float litGate = smoothstep( -0.2, 0.55, shading );
  // Soft, broad satin sheen: low exponents only, never a sharp streak.
  float sheenBand = pow( max( NdotH, 0.0 ), 2.8 ) * ( 0.72 + 0.28 * smoothstep( 0.1, 0.85, NdotV ) );
  float sheenWrap = smoothstep( 0.1, 0.9, NdotH ) * 0.35;
  float sheen = ( sheenBand + sheenWrap ) * uLabRibbonSheenStrength;
  // Fabric edge fuzz: velvety grazing-angle lift, independent of key facing.
  float fuzz = pow( 1.0 - NdotV, 2.4 ) * mix( 0.55, 1.0, litGate );
  vec3 col = uLabRibbonSheenColor * sheen + uLabRibbonFuzzColor * ( fuzz * uLabRibbonFuzzStrength );
  return col * lightColor * RECIPROCAL_PI;
}

vec3 animeLabSpecular(
  const in vec3 N,
  const in vec3 V,
  const in vec3 L,
  const in vec3 lightColor,
  const in float shading,
  const in vec3 diffuseColor,
  const in vec3 shadeColor,
  const in float dotNL
) {
  vec3 col = vec3( 0.0 );
  if ( uLabRole < 0.5 ) {
    col += animeLabHairHighlight( N, V, L, lightColor, shading, vCelUv );
  } else if ( uLabRole > 0.5 && uLabRole < 1.5 ) {
    if ( uLabAccMetal > 0.5 ) {
      col += animeLabMetalSpecular( N, V, L, lightColor, shading, diffuseColor );
    }
  } else if ( uLabRole > 1.5 && uLabRole < 2.5 ) {
    if ( uLabAccCrystal > 0.5 ) {
      col += animeLabCrystalSpecular( N, V, L, lightColor, shading, diffuseColor );
    }
  } else if ( uLabRole > 2.5 && uLabRole < 3.5 ) {
    if ( uLabAccRibbon > 0.5 ) {
      col += animeLabRibbonSpecular( N, V, L, lightColor, shading );
    }
  }
  return col;
}
#endif
`;

const VERTEX_LAB_DECL = /* glsl */ `
#ifndef OUTLINE
// Vertex shader intentionally untouched: experimental shading & specular terms
// live entirely in the fragment stage and reuse production varyings.
#endif
`;

export interface GlslInjectionResult {
  readonly vertexShader: string;
  readonly fragmentShader: string;
  readonly injected: boolean;
  readonly alreadyInjected: boolean;
  readonly reason?: string;
}

export function injectAnimeLabGlsl(vertexShader: string, fragmentShader: string): GlslInjectionResult {
  if (fragmentShader.includes('animeLabApplyShading(') && fragmentShader.includes('animeLabSpecular(')) {
    return { vertexShader, fragmentShader, injected: true, alreadyInjected: true };
  }
  const hasVertAnchor = vertexShader.includes(VERTEX_ANCHOR_MAIN);
  const hasStructAnchor = fragmentShader.includes(FRAGMENT_ANCHOR_STRUCT);
  const hasShadingAnchor = fragmentShader.includes(SHADING_ANCHOR);
  const hasSpecAnchor = fragmentShader.includes(SPEC_ANCHOR);
  const shadingCount = fragmentShader.split(SHADING_ANCHOR).length - 1;
  const specCount = fragmentShader.split(SPEC_ANCHOR).length - 1;

  if (!hasVertAnchor || !hasStructAnchor || !hasShadingAnchor || !hasSpecAnchor) {
    return {
      vertexShader,
      fragmentShader,
      injected: false,
      alreadyInjected: false,
      reason: `anchors missing (vert=${hasVertAnchor}, struct=${hasStructAnchor}, shading=${hasShadingAnchor}, spec=${hasSpecAnchor})`,
    };
  }
  if (shadingCount < 1 || specCount !== 1) {
    return {
      vertexShader,
      fragmentShader,
      injected: false,
      alreadyInjected: false,
      reason: `anchors missing/ambiguous (shading=${shadingCount}, spec=${specCount})`,
    };
  }

  const patchedVert = vertexShader.replace(VERTEX_ANCHOR_MAIN, `${VERTEX_LAB_DECL}\n${VERTEX_ANCHOR_MAIN}`);
  let patchedFrag = fragmentShader.replace(FRAGMENT_ANCHOR_STRUCT, `${LAB_FRAG_DECL}\n${FRAGMENT_ANCHOR_STRUCT}`);
  // The MToon fragment carries two RE_Direct_MToon definitions behind
  // `#if THREE_VRM_THREE_REVISION >= 157 / #else`; production patches the first
  // (active) definition, leaving the other's shading line in the source. We
  // patch every shading occurrence; only the active branch is compiled.
  patchedFrag = patchedFrag.replaceAll(
    SHADING_ANCHOR,
    `${SHADING_ANCHOR}\n    #ifndef OUTLINE\n      shading = animeLabApplyShading( shading, dotNL, shadow, material.shadingShift, uLabRole );\n    #endif`,
  );
  patchedFrag = patchedFrag.replace(
    SPEC_ANCHOR,
    `${SPEC_ANCHOR}\n      #ifndef OUTLINE\n        reflectedLight.directDiffuse += animeLabSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor, material.shadeColor, dotNL );\n      #endif`,
  );

  return { vertexShader: patchedVert, fragmentShader: patchedFrag, injected: true, alreadyInjected: false };
}

function uniform<T>(value: T): LabUniform<T> {
  return { value };
}

export function createAnimeLabController(): AnimeLabController {
  const roleUniforms = {} as Record<Role, LabUniform<number>>;
  for (const role of ROLE_IDS) roleUniforms[role] = { value: ROLE_SHADER_ID[role] };
  const uniforms: AnimeLabUniforms = {
    uLabShadeMode: uniform(0),
    uLabShadeUniformEdge: uniform(0.34),
    uLabEdgeSkin: uniform(0.34),
    uLabEdgeHair: uniform(0.42),
    uLabEdgeCloth: uniform(0.28),
    uLabEdgeHard: uniform(0.08),
    uLabRamp: uniform(new THREE.Vector4(-0.46, -0.24, 0.12, 0.34)),
    uLabRampMid: uniform(0.42),

    uLabHairMode: uniform(0),
    uLabHairUseFlow: uniform(0),
    uLabHairMaskStrength: uniform(0),
    uLabHairMaskLo: uniform(0.06),
    uLabHairMaskHi: uniform(0.86),
    uLabHairPower1: uniform(34),
    uLabHairPower2: uniform(1),
    uLabHairShift1: uniform(0.09),
    uLabHairShift2: uniform(0),
    uLabHairStrength1: uniform(0),
    uLabHairStrength2: uniform(0),
    uLabHairColorA: uniform(new THREE.Color('#84d2ff')),
    uLabHairColorB: uniform(new THREE.Color('#ff9ed6')),
    uLabHairGateMin: uniform(0.04),
    uLabHairGateMax: uniform(0.46),
    uLabHairRimColor: uniform(new THREE.Color('#a9c4ff')),
    uLabHairRimStrength: uniform(0),
    uLabHairFlowMap: uniform<THREE.Texture | null>(null),
    uLabHasHairFlowMap: uniform(0),
    uLabHairStrandMask: uniform<THREE.Texture | null>(null),
    uLabHasHairStrandMask: uniform(0),

    uLabAccMetal: uniform(0),
    uLabAccCrystal: uniform(0),
    uLabAccRibbon: uniform(0),
    uLabCrystalResin: uniform(0),
    uLabMetalStrength: uniform(1.35),
    uLabMetalEnvStrength: uniform(0.62),
    uLabMetalGradA: uniform(new THREE.Color('#2f3a63')),
    uLabMetalGradB: uniform(new THREE.Color('#e3d5ff')),
    uLabMetalKeyColor: uniform(new THREE.Color('#fff4e6')),
    uLabMetalKeyStrength: uniform(1.55),
    uLabMetalRimColor: uniform(new THREE.Color('#b8d4ff')),
    uLabMetalRimStrength: uniform(0.42),
    uLabCrystalRimCool: uniform(new THREE.Color('#6fe6ff')),
    uLabCrystalRimWarm: uniform(new THREE.Color('#ff7bcf')),
    uLabCrystalSpecColor: uniform(new THREE.Color('#fff6ff')),
    uLabCrystalInternalA: uniform(new THREE.Color('#4fd6ff')),
    uLabCrystalInternalB: uniform(new THREE.Color('#ff7fd6')),
    uLabCrystalRimStrength: uniform(1.35),
    uLabCrystalGlintStrength: uniform(1.7),
    uLabCrystalInternalStrength: uniform(0.72),
    uLabCrystalTranslucencyStrength: uniform(1.05),
    uLabRibbonSheenColor: uniform(new THREE.Color('#c4b8ff')),
    uLabRibbonFuzzColor: uniform(new THREE.Color('#ffe0f2')),
    uLabRibbonSheenStrength: uniform(0.7),
    uLabRibbonFuzzStrength: uniform(0.45),
  };
  return {
    uniforms,
    roleUniforms,
    snapshots: [],
    attachedMaterials: new Set<MToonMaterial>(),
    skippedOutlineCount: 0,
    hairFlowMap: null,
    hairStrandMask: null,
    injectionFailures: [],
  };
}

export interface AttachSummary {
  readonly attachedCount: number;
  readonly skippedOutlineCount: number;
  readonly skippedNonMToonCount: number;
  readonly injectionFailures: readonly string[];
}

function isOutline(material: MToonMaterial): boolean {
  return material.isOutline === true;
}

function attachSingleMaterial(controller: AnimeLabController, material: MToonMaterial): boolean {
  if (material.isOutline === true) return false;
  if (controller.attachedMaterials.has(material)) return false;
  const role = resolveMaterialRole(material);
  const prevOnBeforeCompile = material.onBeforeCompile;
  const prevCacheKey = material.customProgramCacheKey;
  const roleUniform = controller.roleUniforms[role];

  material.customProgramCacheKey = function animeLabCacheKey(this: MToonMaterial): string {
    const baseKey = typeof prevCacheKey === 'function' ? prevCacheKey.call(this) : '';
    return `${baseKey}|animeLab:v1`;
  };

  material.onBeforeCompile = function animeLabOnBeforeCompile(
    this: MToonMaterial,
    shader: THREE.WebGLProgramParametersWithUniforms,
    renderer: THREE.WebGLRenderer,
  ): void {
    if (typeof prevOnBeforeCompile === 'function') {
      prevOnBeforeCompile.call(this, shader, renderer);
    }
    const res = injectAnimeLabGlsl(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = res.vertexShader;
    shader.fragmentShader = res.fragmentShader;
    if (!res.injected) {
      const reason = res.reason ?? 'unknown injection failure';
      controller.injectionFailures.push(`${material.name || '(unnamed)'}: ${reason}`);
      throw new Error(`[anime-material-lab] GLSL injection failed for "${material.name}": ${reason}`);
    }
    shader.uniforms.uLabRole = roleUniform;
    const u = controller.uniforms;
    const keys: Array<keyof AnimeLabUniforms> = [
      'uLabShadeMode',
      'uLabShadeUniformEdge',
      'uLabEdgeSkin',
      'uLabEdgeHair',
      'uLabEdgeCloth',
      'uLabEdgeHard',
      'uLabRamp',
      'uLabRampMid',
      'uLabHairMode',
      'uLabHairUseFlow',
      'uLabHairMaskStrength',
      'uLabHairMaskLo',
      'uLabHairMaskHi',
      'uLabHairPower1',
      'uLabHairPower2',
      'uLabHairShift1',
      'uLabHairShift2',
      'uLabHairStrength1',
      'uLabHairStrength2',
      'uLabHairColorA',
      'uLabHairColorB',
      'uLabHairGateMin',
      'uLabHairGateMax',
      'uLabHairRimColor',
      'uLabHairRimStrength',
      'uLabHairFlowMap',
      'uLabHasHairFlowMap',
      'uLabHairStrandMask',
      'uLabHasHairStrandMask',
      'uLabAccMetal',
      'uLabAccCrystal',
      'uLabAccRibbon',
      'uLabCrystalResin',
      'uLabMetalStrength',
      'uLabMetalEnvStrength',
      'uLabMetalGradA',
      'uLabMetalGradB',
      'uLabMetalKeyColor',
      'uLabMetalKeyStrength',
      'uLabMetalRimColor',
      'uLabMetalRimStrength',
      'uLabCrystalRimCool',
      'uLabCrystalRimWarm',
      'uLabCrystalSpecColor',
      'uLabCrystalInternalA',
      'uLabCrystalInternalB',
      'uLabCrystalRimStrength',
      'uLabCrystalGlintStrength',
      'uLabCrystalInternalStrength',
      'uLabCrystalTranslucencyStrength',
      'uLabRibbonSheenColor',
      'uLabRibbonFuzzColor',
      'uLabRibbonSheenStrength',
      'uLabRibbonFuzzStrength',
    ];
    for (const key of keys) {
      shader.uniforms[key] = u[key];
    }
  };

  material.needsUpdate = true;

  controller.snapshots.push({
    material,
    role,
    baseToony: material.shadingToonyFactor,
    baseShift: material.shadingShiftFactor,
    baseGi: material.giEqualizationFactor,
    baseShadeColor: material.shadeColorFactor.clone(),
    baseRimColor: material.parametricRimColorFactor.clone(),
  });
  controller.attachedMaterials.add(material);
  return true;
}

/** Attaches the experimental layer to all non-outline MToon materials under root. */
export function attachAnimeLabToRoot(root: THREE.Object3D, controller: AnimeLabController): AttachSummary {
  let attachedCount = 0;
  let skippedOutlineCount = 0;
  let skippedNonMToonCount = 0;
  const seen = new Set<MToonMaterial>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const raw of mats) {
      const mat = raw as (MToonMaterial & THREE.Material) | null | undefined;
      if (!mat) continue;
      if ((mat as { isMToonMaterial?: unknown }).isMToonMaterial !== true) {
        skippedNonMToonCount += 1;
        continue;
      }
      if (seen.has(mat)) continue;
      seen.add(mat);
      if (isOutline(mat)) {
        skippedOutlineCount += 1;
        continue;
      }
      if (attachSingleMaterial(controller, mat)) attachedCount += 1;
    }
  });
  controller.skippedOutlineCount = skippedOutlineCount;
  return {
    attachedCount,
    skippedOutlineCount,
    skippedNonMToonCount,
    injectionFailures: controller.injectionFailures,
  };
}

/** Shared-uniform sync: called synchronously for every applyExperiment. */
export function syncAnimeLabUniforms(controller: AnimeLabController, config: LabConfig): void {
  const u = controller.uniforms;
  const shading = config.shading;
  u.uLabShadeMode.value = shadingShaderMode(shading.mode);
  u.uLabShadeUniformEdge.value = shading.uniformEdge;
  u.uLabEdgeSkin.value = shading.profileEdges.skin;
  u.uLabEdgeHair.value = shading.profileEdges.hair;
  u.uLabEdgeCloth.value = shading.profileEdges.cloth;
  u.uLabEdgeHard.value = shading.profileEdges.hard;
  u.uLabRamp.value.set(shading.ramp.lowerStart, shading.ramp.lowerEnd, shading.ramp.upperStart, shading.ramp.upperEnd);
  u.uLabRampMid.value = shading.ramp.mid;

  const hair = config.hair;
  u.uLabHairMode.value = hairShaderMode(hair.mode);
  u.uLabHairUseFlow.value = hair.useFlowMap ? 1 : 0;
  u.uLabHairMaskStrength.value = hair.maskStrength;
  u.uLabHairMaskLo.value = hair.maskLo;
  u.uLabHairMaskHi.value = hair.maskHi;
  u.uLabHairPower1.value = hair.lobe1.power;
  u.uLabHairPower2.value = hair.lobe2.power;
  u.uLabHairShift1.value = hair.lobe1.shift;
  u.uLabHairShift2.value = hair.lobe2.shift;
  u.uLabHairStrength1.value = hair.lobe1.strength;
  u.uLabHairStrength2.value = hair.lobe2.strength;
  u.uLabHairColorA.value.set(hair.lobe1.colorHex);
  u.uLabHairColorB.value.set(hair.lobe2.colorHex);
  u.uLabHairGateMin.value = hair.litGateMin;
  u.uLabHairGateMax.value = hair.litGateMax;
  u.uLabHairRimColor.value.set(hair.colorRimHex);
  u.uLabHairRimStrength.value = hair.mode === 'flow_dual_color' ? hair.colorRimStrength : 0;
  u.uLabHairFlowMap.value = controller.hairFlowMap;
  u.uLabHasHairFlowMap.value = controller.hairFlowMap ? 1 : 0;
  u.uLabHairStrandMask.value = controller.hairStrandMask;
  u.uLabHasHairStrandMask.value = controller.hairStrandMask ? 1 : 0;

  const acc = config.accessory;
  const stylized = acc.mode === 'stylized_v1';
  u.uLabAccMetal.value = stylized && acc.metal ? 1 : 0;
  u.uLabAccCrystal.value = stylized && acc.crystal ? 1 : 0;
  u.uLabAccRibbon.value = stylized && acc.ribbon ? 1 : 0;
  u.uLabCrystalResin.value = stylized && acc.crystal && acc.crystalResin ? 1 : 0;

  u.uLabMetalStrength.value = acc.metalStrength;
  u.uLabMetalEnvStrength.value = acc.metalEnvStrength;
  u.uLabMetalGradA.value.set(acc.metalGradAHex);
  u.uLabMetalGradB.value.set(acc.metalGradBHex);
  u.uLabMetalKeyColor.value.set(acc.metalKeyColorHex);
  u.uLabMetalKeyStrength.value = acc.metalKeyStrength;
  u.uLabMetalRimColor.value.set(acc.metalRimColorHex);
  u.uLabMetalRimStrength.value = acc.metalRimStrength;

  u.uLabCrystalRimCool.value.set(acc.crystalRimCoolHex);
  u.uLabCrystalRimWarm.value.set(acc.crystalRimWarmHex);
  u.uLabCrystalSpecColor.value.set(acc.crystalSpecColorHex);
  u.uLabCrystalInternalA.value.set(acc.crystalInternalAHex);
  u.uLabCrystalInternalB.value.set(acc.crystalInternalBHex);
  u.uLabCrystalRimStrength.value = acc.crystalRimStrength;
  u.uLabCrystalGlintStrength.value = acc.crystalGlintStrength;
  u.uLabCrystalInternalStrength.value = acc.crystalInternalStrength;
  u.uLabCrystalTranslucencyStrength.value = acc.crystalTranslucencyStrength;

  u.uLabRibbonSheenColor.value.set(acc.ribbonSheenColorHex);
  u.uLabRibbonFuzzColor.value.set(acc.ribbonFuzzColorHex);
  u.uLabRibbonSheenStrength.value = acc.ribbonSheenStrength;
  u.uLabRibbonFuzzStrength.value = acc.ribbonFuzzStrength;
}

export interface MaterialParamSyncResult {
  readonly changedMaterials: number;
  readonly forcedRecompile: number;
}

function colorDistance(a: THREE.Color, b: THREE.Color): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Applies the two parameter-only material treatments:
 *  - `soft_param` (MToon shadingToony / shadingShift / giEqualization),
 *  - `flow_dual_color` hair shade tint + shading shift.
 * All untouched materials are restored to their load-time snapshot values so
 * switching back to stock is exact.
 */
export function syncAnimeLabMaterialParams(
  controller: AnimeLabController,
  config: LabConfig,
  previousConfig: LabConfig | null,
): MaterialParamSyncResult {
  const softActive = config.shading.mode === 'soft_param';
  const prevSoftActive = previousConfig?.shading.mode === 'soft_param';
  const hairColorActive = config.hair.mode === 'flow_dual_color';
  const prevHairColorActive = previousConfig?.hair.mode === 'flow_dual_color';
  const targetHairShade = new THREE.Color(config.hair.colorShadeHex);
  const soft = config.shading.softParam;
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  let changedMaterials = 0;
  let forcedRecompile = 0;

  for (const snap of controller.snapshots) {
    const mat = snap.material;
    const isHair = snap.role === 'hair';
    const applySoft = softActive;
    const applyHairColor = isHair && hairColorActive;

    let targetToony = snap.baseToony;
    let targetShift = snap.baseShift;
    let targetGi = snap.baseGi;

    if (applySoft) {
      targetToony = clamp(snap.baseToony * soft.toonyScale, 0.05, 1);
      targetShift = clamp(snap.baseShift + soft.shiftDelta, -1, 1);
      targetGi = clamp(snap.baseGi * soft.giScale, 0, 1);
    }
    if (applyHairColor) {
      targetShift = clamp(targetShift + config.hair.colorShadingShiftDelta, -1, 1);
    }

    const toonyChanged = Math.abs(mat.shadingToonyFactor - targetToony) > 1e-6;
    const shiftChanged = Math.abs(mat.shadingShiftFactor - targetShift) > 1e-6;
    const giChanged = Math.abs(mat.giEqualizationFactor - targetGi) > 1e-6;
    const shadeChanged =
      applyHairColor
        ? colorDistance(
            mat.shadeColorFactor,
            snap.baseShadeColor.clone().lerp(targetHairShade, config.hair.colorShadeMix),
          ) > 1e-6
        : colorDistance(mat.shadeColorFactor, snap.baseShadeColor) > 1e-6;

    if (toonyChanged || shiftChanged || giChanged || shadeChanged) {
      mat.shadingToonyFactor = targetToony;
      mat.shadingShiftFactor = targetShift;
      mat.giEqualizationFactor = targetGi;
      if (applyHairColor) {
        const c = snap.baseShadeColor.clone().lerp(targetHairShade, config.hair.colorShadeMix);
        mat.shadeColorFactor.copy(c);
      } else {
        mat.shadeColorFactor.copy(snap.baseShadeColor);
      }
      mat.uniformsNeedUpdate = true;
      changedMaterials += 1;
      const togglingSoft = softActive !== prevSoftActive;
      const togglingHairTint = hairColorActive !== prevHairColorActive;
      if (togglingSoft || togglingHairTint || softActive || prevSoftActive) {
        mat.needsUpdate = true;
        forcedRecompile += 1;
      }
    }
  }

  return { changedMaterials, forcedRecompile };
}
