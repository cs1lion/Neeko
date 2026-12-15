import type { ExpressionId, Live2DExpressionWeights, VowelWeights } from "./types.js";

export interface MouthPose {
  /** Opacities for each mouth layer (0..1) */
  closedSmileAlpha: number;
  rigAlpha: number;
  tongueAlpha: number;
  exprHappyAlpha: number;
  exprSurprisedOAlpha: number;
  /** Petite anime AEIOU curvilinear deformation controls */
  openRaw: number; // 0..1 raw speech openness
  openY: number; // 0.12..0.88 effective cavity vertical scale
  widthX: number; // 0.28..1.04 petite anime horizontal width scale
  roundness: number; // 0..1 corner rounding & cute oval shape for O/U/pout
  cornerLiftPx: number; // positive = cute upturned smile corners, negative = frown/angry
  asymmetryPx: number; // positive = sly smirk lifting one corner
  catArchBoost: number; // 0..1 cute "w" cat-smile upper-lip arch
  poutFactor: number; // 0..1 puffed pout pursing
  upperArchPx: number; // subtle cat-smile / bow arch on upper lip
  lowerDropPx: number; // soft lower-lip belly curve
  teethShiftY: number;
  teethVisibility: number; // 0..1 hides teeth cleanly on cute O/U/pout/tongue
  tongueShiftY: number;
  tongueScaleY: number;
}

const VOWEL_SHAPES = {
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
 * Continuous petite anime AEIOU lip-sync & 19-dim expression mouth solver.
 */
export function solveMouthPose(
  mouthOpenY: number,
  mouthForm: number,
  vowels: VowelWeights,
  exprWeights: Record<ExpressionId, number>,
  speaking: boolean,
  channels?: Live2DExpressionWeights,
): MouthPose {
  const openRaw = clamp(mouthOpenY, 0, 1);
  const form = clamp(mouthForm, -1, 1);

  const happyW = channels ? channels.happy : exprWeights.happy;
  const surpW = channels ? channels.surprised : exprWeights.surprised;
  const shyW = channels ? channels.blush : exprWeights.shy;
  const angryW = channels ? channels.angry : 0;
  const sadW = channels ? channels.sad : 0;
  const relaxedW = channels ? channels.relaxed : 0;
  const poutW = channels ? channels.pout : 0;
  const smirkW = channels ? channels.smirk : 0;
  const catSmileW = channels ? channels.CatSmile : 0;
  const tongueOutW = channels ? Math.max(channels.TongueOut, channels.WinkTongue) : 0;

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

  const tongueShiftYBase =
    wa * VOWEL_SHAPES.a.tongueY +
    we * VOWEL_SHAPES.e.tongueY +
    wi * VOWEL_SHAPES.i.tongueY +
    wu * VOWEL_SHAPES.u.tongueY +
    wo * VOWEL_SHAPES.o.tongueY;

  const happyBias = happyW * 0.4 + catSmileW * 0.35 + relaxedW * 0.16;
  const surpBias = surpW * 0.45;
  const shyBias = shyW * 0.2;
  const negativeBias = angryW * 0.55 + sadW * 0.45 + poutW * 0.35;
  const effForm = clamp(
    form + happyBias + smirkW * 0.18 - surpBias * 0.4 - shyBias * 0.1 - negativeBias,
    -1,
    1,
  );

  widthX = clamp(
    widthX + effForm * 0.08 + catSmileW * 0.1 + smirkW * 0.05 - surpBias * 0.1 - poutW * 0.26 - sadW * 0.07,
    0.28,
    1.04,
  );
  roundness = clamp(
    roundness + surpBias * 0.35 + poutW * 0.42 - Math.max(0, effForm) * 0.14 - angryW * 0.18,
    0,
    1,
  );
  cornerLiftPx +=
    effForm * 3.8 +
    catSmileW * 5.0 +
    relaxedW * 2.0 +
    smirkW * 1.8 -
    angryW * 5.2 -
    sadW * 4.6 -
    poutW * 2.8;

  const asymmetryPx = smirkW * 6.5;

  const effectiveOpenRaw = Math.max(openRaw, tongueOutW * 0.46);
  const speakActive = speaking || effectiveOpenRaw > 0.035;
  const closedFadeOut = 1 - smoothstep(0.025, 0.07, effectiveOpenRaw);
  const rigFadeIn = smoothstep(0.04, 0.105, effectiveOpenRaw);

  const speakYield = speakActive ? smoothstep(0.03, 0.12, effectiveOpenRaw) : 0;
  const specializedSuppress = clamp(
    Math.max(catSmileW * 0.9, poutW * 0.95, smirkW * 0.9, tongueOutW, angryW * 0.8, sadW * 0.8),
    0,
    1,
  );
  const exprHappyAlpha = happyW * (1 - speakYield) * (1 - specializedSuppress);
  const exprSurprisedOAlpha = surpW * (1 - speakYield) * (1 - tongueOutW);
  const staticExprCover = clamp(exprHappyAlpha + exprSurprisedOAlpha, 0, 1);

  const closedSmileAlpha = closedFadeOut * (1 - staticExprCover);
  const rigAlpha = rigFadeIn * (1 - staticExprCover * (1 - speakYield));
  const tongueAlpha = clamp(Math.max(rigAlpha, tongueOutW * (1 - exprSurprisedOAlpha * 0.8)), 0, 1);

  const shapedOpen = Math.pow(effectiveOpenRaw, 0.9);
  const effectiveOpenY = clamp(0.12 + shapedOpen * targetOpenScale * 0.84, 0.12, 0.88);
  const teethVis = clamp(
    teethVisBase * smoothstep(0.16, 0.32, effectiveOpenY) * (1 - poutW * 0.85) * (1 - tongueOutW * 0.55),
    0,
    1,
  );

  return {
    closedSmileAlpha,
    rigAlpha,
    tongueAlpha,
    exprHappyAlpha,
    exprSurprisedOAlpha,
    openRaw: effectiveOpenRaw,
    openY: effectiveOpenY,
    widthX,
    roundness,
    cornerLiftPx,
    asymmetryPx,
    catArchBoost: clamp(catSmileW, 0, 1),
    poutFactor: clamp(poutW, 0, 1),
    upperArchPx: upperArchBase * shapedOpen - catSmileW * 2.8,
    lowerDropPx: 2.6 * shapedOpen * (0.55 + 0.65 * roundness) + tongueOutW * 2.4,
    teethShiftY: teethShiftY * shapedOpen,
    teethVisibility: teethVis,
    tongueShiftY: tongueShiftYBase * shapedOpen + (1 - effectiveOpenY) * 5.0 + tongueOutW * 9.5,
    tongueScaleY: clamp(0.52 + 0.42 * effectiveOpenY + tongueOutW * 0.26, 0.44, 1.18),
  };
}
