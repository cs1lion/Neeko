import type { ExpressionId, VowelWeights } from "./types.js";

export interface MouthPose {
  /** Opacities for each mouth layer (0..1) */
  closedSmileAlpha: number;
  rigAlpha: number;
  exprHappyAlpha: number;
  exprSurprisedOAlpha: number;
  /** Petite anime AEIOU curvilinear deformation controls */
  openRaw: number; // 0..1 raw speech openness
  openY: number; // 0.14..0.88 effective cavity vertical scale
  widthX: number; // 0.36..0.96 petite anime horizontal width scale
  roundness: number; // 0..1 corner rounding & cute oval shape for O/U
  cornerLiftPx: number; // positive = cute upturned smile corners
  upperArchPx: number; // subtle cat-smile / bow arch on upper lip
  lowerDropPx: number; // soft lower-lip belly curve
  teethShiftY: number;
  teethVisibility: number; // 0..1 hides teeth cleanly on cute O/U
  tongueShiftY: number;
  tongueScaleY: number;
}

/**
 * Petite, kawaii anime VTuber AEIOU vowel targets.
 * Base Mouth_Cavity art is a large 102x61px open laugh, so speech targets scale it
 * into delicate, expressive anime proportions (small cute O/U, sweet smiling I/E, peach-shaped A).
 */
const VOWEL_SHAPES = {
  //        openScale  widthX  roundness  cornerLift  upperArch  teethY  teethVis  tongueY
  a: { openScale: 0.86, widthX: 0.74, roundness: 0.22, cornerLift: 3.2, upperArch: -1.4, teethY: 0.0, teethVis: 0.95, tongueY: 1.5 },
  e: { openScale: 0.48, widthX: 0.82, roundness: 0.06, cornerLift: 5.5, upperArch: -0.8, teethY: -1.0, teethVis: 1.0, tongueY: 0.5 },
  i: { openScale: 0.30, widthX: 0.88, roundness: 0.0, cornerLift: 6.8, upperArch: -0.4, teethY: -1.6, teethVis: 0.92, tongueY: -0.5 },
  u: { openScale: 0.38, widthX: 0.40, roundness: 0.98, cornerLift: 0.5, upperArch: -1.0, teethY: -4.2, teethVis: 0.08, tongueY: 3.5 },
  o: { openScale: 0.68, widthX: 0.46, roundness: 0.95, cornerLift: 0.8, upperArch: -1.6, teethY: -3.8, teethVis: 0.16, tongueY: 4.0 },
} as const;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Continuous petite anime AEIOU lip-sync & expression mouth solver.
 */
export function solveMouthPose(
  mouthOpenY: number,
  mouthForm: number,
  vowels: VowelWeights,
  exprWeights: Record<ExpressionId, number>,
  speaking: boolean,
): MouthPose {
  const openRaw = clamp(mouthOpenY, 0, 1);
  const form = clamp(mouthForm, -1, 1);

  const vSum = vowels.a + vowels.e + vowels.i + vowels.u + vowels.o;
  const wa = vSum > 1e-4 ? vowels.a / vSum : 0.72;
  const we = vSum > 1e-4 ? vowels.e / vSum : 0.16;
  const wi = vSum > 1e-4 ? vowels.i / vSum : 0.04;
  const wu = vSum > 1e-4 ? vowels.u / vSum : 0.04;
  const wo = vSum > 1e-4 ? vowels.o / vSum : 0.04;

  const targetOpenScale =
    wa * VOWEL_SHAPES.a.openScale +
    we * VOWEL_SHAPES.e.openScale +
    wi * VOWEL_SHAPES.i.openScale +
    wu * VOWEL_SHAPES.u.openScale +
    wo * VOWEL_SHAPES.o.openScale;

  let widthX =
    wa * VOWEL_SHAPES.a.widthX +
    we * VOWEL_SHAPES.e.widthX +
    wi * VOWEL_SHAPES.i.widthX +
    wu * VOWEL_SHAPES.u.widthX +
    wo * VOWEL_SHAPES.o.widthX;

  let roundness =
    wa * VOWEL_SHAPES.a.roundness +
    we * VOWEL_SHAPES.e.roundness +
    wi * VOWEL_SHAPES.i.roundness +
    wu * VOWEL_SHAPES.u.roundness +
    wo * VOWEL_SHAPES.o.roundness;

  let cornerLiftPx =
    wa * VOWEL_SHAPES.a.cornerLift +
    we * VOWEL_SHAPES.e.cornerLift +
    wi * VOWEL_SHAPES.i.cornerLift +
    wu * VOWEL_SHAPES.u.cornerLift +
    wo * VOWEL_SHAPES.o.cornerLift;

  const upperArchBase =
    wa * VOWEL_SHAPES.a.upperArch +
    we * VOWEL_SHAPES.e.upperArch +
    wi * VOWEL_SHAPES.i.upperArch +
    wu * VOWEL_SHAPES.u.upperArch +
    wo * VOWEL_SHAPES.o.upperArch;

  const teethShiftY =
    wa * VOWEL_SHAPES.a.teethY +
    we * VOWEL_SHAPES.e.teethY +
    wi * VOWEL_SHAPES.i.teethY +
    wu * VOWEL_SHAPES.u.teethY +
    wo * VOWEL_SHAPES.o.teethY;

  const teethVisBase =
    wa * VOWEL_SHAPES.a.teethVis +
    we * VOWEL_SHAPES.e.teethVis +
    wi * VOWEL_SHAPES.i.teethVis +
    wu * VOWEL_SHAPES.u.teethVis +
    wo * VOWEL_SHAPES.o.teethVis;

  const tongueShiftY =
    wa * VOWEL_SHAPES.a.tongueY +
    we * VOWEL_SHAPES.e.tongueY +
    wi * VOWEL_SHAPES.i.tongueY +
    wu * VOWEL_SHAPES.u.tongueY +
    wo * VOWEL_SHAPES.o.tongueY;

  // Blend in emotional mouthForm + expression bias (keep cute upturned corners)
  const happyBias = exprWeights.happy * 0.4;
  const surpBias = exprWeights.surprised * 0.45;
  const shyBias = exprWeights.shy * 0.25;
  const effForm = clamp(form + happyBias - surpBias * 0.4 - shyBias * 0.12, -1, 1);

  widthX = clamp(widthX + effForm * 0.08 - surpBias * 0.1, 0.36, 0.96);
  roundness = clamp(roundness + surpBias * 0.35 - Math.max(0, effForm) * 0.14, 0, 1);
  cornerLiftPx += effForm * 3.8;

  // Tight, clean handoff between closed smile and open AEIOU rig (zero double-mouth ghosting!)
  const speakActive = speaking || openRaw > 0.035;
  const closedFadeOut = 1 - smoothstep(0.025, 0.07, openRaw);
  const rigFadeIn = smoothstep(0.04, 0.105, openRaw);

  const speakYield = speakActive ? smoothstep(0.03, 0.12, openRaw) : 0;
  const exprHappyAlpha = exprWeights.happy * (1 - speakYield);
  const exprSurprisedOAlpha = exprWeights.surprised * (1 - speakYield);
  const staticExprCover = clamp(exprHappyAlpha + exprSurprisedOAlpha, 0, 1);

  const closedSmileAlpha = closedFadeOut * (1 - staticExprCover);
  const rigAlpha = rigFadeIn * (1 - staticExprCover * (1 - speakYield));

  const shapedOpen = Math.pow(openRaw, 0.9);
  const effectiveOpenY = clamp(0.12 + shapedOpen * targetOpenScale * 0.84, 0.12, 0.88);

  return {
    closedSmileAlpha,
    rigAlpha,
    exprHappyAlpha,
    exprSurprisedOAlpha,
    openRaw,
    openY: effectiveOpenY,
    widthX,
    roundness,
    cornerLiftPx,
    upperArchPx: upperArchBase * shapedOpen,
    lowerDropPx: 2.6 * shapedOpen * (0.55 + 0.65 * roundness),
    teethShiftY: teethShiftY * shapedOpen,
    teethVisibility: clamp(teethVisBase * smoothstep(0.16, 0.32, effectiveOpenY), 0, 1),
    tongueShiftY: tongueShiftY * shapedOpen + (1 - effectiveOpenY) * 5.0,
    tongueScaleY: clamp(0.52 + 0.42 * effectiveOpenY, 0.44, 0.96),
  };
}
