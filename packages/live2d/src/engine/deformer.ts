import type {
  CompiledPartMesh,
  EngineSettings,
  ExpressionId,
  Live2DEarPoseMode,
  Live2DExpressionWeights,
  Live2DEyeVfxMode,
  PartFrameState,
  PartManifestEntry,
  RigManifest,
  RigParameters,
} from "./types.js";
import { clamp, smoothstep } from "./math.js";
import type { PhysicsStateMap } from "./pendulum-physics.js";
import type { MouthPose } from "./mouth-solver.js";
import type { MicroLifeFrame } from "./micro-life.js";


/**
 * Soft-knee ergonomic saturation curve: keeps natural 0..70% range lively while smoothly
 * cushioning the extreme outer 30% so 2D anime ArtMeshes never suffer edge pinching or warp.
 */
function softKnee(u: number, k = 1.1): number {
  return Math.tanh(u * k) / k;
}

/**
 * True 3D skull-space depth (z in px relative to skull spine axis at z=0).
 * Centered on the cervical spine so the face rotates naturally around the neck without
 * swinging off-axis, using a smooth quadratic dome (bounded slope -> zero contour folding).
 */
function getHeadVertexZ(id: string, dx: number, dy: number): number {
  if (id === "Hair_Back_Main") return -110.0;
  if (id === "Hair_Back_Wing_R" || id === "Hair_Back_Wing_L") return -94.0;
  if (id.startsWith("Ear_Cat_")) return 62.0;

  // Smooth C-infinity quadratic dome: gentle bounded slope all the way to the cheek contour
  // so turning to max angle never pinches or folds the face outline.
  const rx = dx / 275.0;
  const ry = dy / 355.0;
  const r2 = Math.min(1.0, rx * rx + ry * ry);
  let domeZ = 18.0 + 46.0 * (1.0 - r2); // 64 at center -> 18 at outer contour

  // Keep the central mouth-to-chin facial plane nearly coplanar with the mouth (z ~ 56..60)
  // while outer cheeks/jawline curve smoothly back -> prevents mouth-to-chin gap from
  // stretching into a long/pointy chin when turning or looking up!
  if (dy > 110.0) {
    const lowerT = smoothstep(110.0, 230.0, dy);
    const centerMask = 1.0 - smoothstep(45.0, 145.0, Math.abs(dx));
    domeZ += (58.0 - domeZ) * lowerT * centerMask * 0.85;
  }

  if (id === "Head_Face") return domeZ;
  if (id.startsWith("Expr_Blush_")) return domeZ + 4.0;
  if (id === "Hair_Bang_Shadow") return domeZ + 7.0;

  if (id.startsWith("Eye_") || id.startsWith("Expr_Eye_")) {
    const ex = clamp(dx / 290.0, -1, 1);
    return 74.0 * (1.0 - 0.14 * ex * ex);
  }
  if (id.startsWith("Eyebrow_")) {
    const ex = clamp(dx / 290.0, -1, 1);
    return 78.0 * (1.0 - 0.14 * ex * ex);
  }
  if (id.startsWith("Mouth_") || id.startsWith("Expr_Mouth_")) {
    // Closely matched to the central chin plane (56..58) so mouth & chin move as one unit
    return 68.0;
  }
  if (id.startsWith("Hair_Side_")) {
    return 58.0;
  }
  if (id === "Hair_Bang_Center") return 70.0;
  if (id.startsWith("Hair_Bang_")) return 66.0;
  if (id === "Hair_Star_Clip") return 78.0;
  return 0.0;
}

/**
 * True 3D torso-space depth (z in px relative to spine center) for lively upper-body turns.
 */
function getBodyPartZ(id: string): number {
  if (id === "Cat_Tail") return -140.0;
  if (id === "Skirt_Inner_Holo" || id === "Skirt_Inner") return -30.0;
  if (id === "Torso_Upper") return 15.0;
  if (id === "Skirt_Outer") return 38.0;
  if (id === "Acc_Waist_Belt") return 62.0;
  if (id === "Acc_Rainbow_Strap_Brooch" || id === "Acc_Chest_Star_Brooch") return 78.0;
  if (
    id === "Pose_Heart_Hands" ||
    id === "Pose_Wave_Hand_L" ||
    id === "Pose_Peace_Hand_L" ||
    id === "Pose_Kiss_Hand_R"
  ) {
    return 60.0;
  }
  if (id.startsWith("Arm_") || id.startsWith("Hand_")) return 55.0;
  if (id.startsWith("Jacket_Strap_")) return 108.0;
  if (id.startsWith("Jacket_")) return 86.0;
  return 0.0;
}

function isHeadAttached(part: PartManifestEntry): boolean {
  return part.parent_bone === "Head" || part.parent_bone === "EyeBall_R" || part.parent_bone === "EyeBall_L";
}

function rotate2D(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = x - px;
  const dy = y - py;
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

/**
 * Shared curvilinear petite anime mouth deformation.
 * Anchors opening downward from `restLipY` (aligned with Mouth_Closed_Smile at y=750)
 * so the mouth NEVER jumps upward when starting to speak, and keeps lips pixel-locked to Cavity.
 */
function deformMouthBoundary(
  x: number,
  y: number,
  mcx: number,
  srcLipLineY: number,
  restLipY: number,
  mouth: MouthPose,
): [number, number] {
  const dx = x - mcx;
  const u = clamp(dx / 51.0, -1.25, 1.25);
  const u2 = clamp(u * u, 0, 1);
  const centerEnv = 1 - u2; // 1 at center, 0 at corners

  // Petite anime width with extra corner rounding on O/U
  const localWidth = mouth.widthX * (1.0 - mouth.roundness * 0.18 * u2);
  const nx = mcx + dx * localWidth;

  // Map relative to srcLipLineY, then place cleanly at restLipY (no vertical pop from closed smile!)
  const dy = y - srcLipLineY;
  let ny: number;
  if (dy >= 0) {
    // Lower cavity + lower lip open smoothly downward in a soft oval / peach curve
    const ovalBulge = mouth.lowerDropPx * centerEnv;
    ny = restLipY + dy * mouth.openY + ovalBulge;
  } else {
    // Cute curved upper lip stays crisp & slightly arched at center
    ny = restLipY + dy * (0.72 + 0.16 * mouth.openY) + mouth.upperArchPx * centerEnv;
  }

  // Cute upturned corners, sly smirk asymmetry & cat-smile W-arch
  ny -= mouth.cornerLiftPx * u2 * 0.58;
  ny -= mouth.asymmetryPx * u * 0.52;
  if (mouth.catArchBoost > 0.01) {
    const centerDip = Math.exp(-u2 * 7.5);
    ny -= mouth.catArchBoost * 3.4 * centerDip;
  }
  return [nx, ny];
}

/**
 * High-precision True 3D-Projected 2.5D Mesh Deformer for Neeko (59 Delaunay ArtMeshes).
 * Key root fixes:
 *   1. True 3D ellipsoidal head rotation + normalized perspective projection (breaks flat-card feel).
 *   2. Eliminates Head_Neck double-ghost by hiding the duplicate Head_Neck layer and elastically
 *      bending Torso_Upper's single unified neck mesh into the head pivot.
 *   3. Petite anime AEIOU mouth anchored directly at Mouth_Closed_Smile's resting lip height.
 *   4. Lively 2.5D upper-body kinematics (real 3D shoulder/torso yaw, chest breathing, arm/hand sway).
 */
export class NeekoMeshDeformer {
  private readonly manifest: RigManifest;
  private readonly meshes: Map<string, CompiledPartMesh>;
  private readonly outBuffers: Map<string, Float32Array>;
  private readonly happyBrowDy: number;
  private readonly happyBlushDy: number;
  private readonly midX: number;
  private readonly skullCenterX: number;
  private readonly skullCenterY: number;
  private readonly headPivotX: number;
  private readonly headPivotY: number;
  private readonly neckPivotX: number;
  private readonly neckPivotY: number;
  private readonly bodyPivotX: number;
  private readonly bodyPivotY: number;
  private readonly eyeCenters: {
    R: [number, number];
    L: [number, number];
  };
  private readonly mouthCenter: [number, number];
  private readonly srcLipLineY: number;
  private readonly restLipY: number;

  constructor(manifest: RigManifest, meshes: Map<string, CompiledPartMesh>) {
    this.manifest = manifest;
    this.meshes = meshes;
    this.outBuffers = new Map();
    for (const [id, mesh] of meshes.entries()) {
      this.outBuffers.set(id, new Float32Array(mesh.basePos.length));
    }

    const ce = manifest.refinements?.closed_eyes_calibration;
    this.happyBrowDy = ce?.enabled ? ce.happy_expr_brow_dy : 6.0;
    this.happyBlushDy = ce?.enabled ? ce.happy_expr_blush_dy : -6.0;

    this.midX = manifest.canvas.mid_x;
    const facePart = manifest.parts.find((p) => p.id === "Head_Face");
    const neckPart = manifest.parts.find((p) => p.id === "Head_Neck");
    const eyeR = manifest.parts.find((p) => p.id === "Eye_Sclera_R");
    const eyeL = manifest.parts.find((p) => p.id === "Eye_Sclera_L");
    const mouthCav = manifest.parts.find((p) => p.id === "Mouth_Cavity");
    const mouthClosed = manifest.parts.find((p) => p.id === "Mouth_Closed_Smile");

    this.skullCenterX = this.midX;
    this.skullCenterY = 600.0;
    this.headPivotX = facePart ? facePart.pivot[0] : this.midX;
    this.headPivotY = facePart ? facePart.pivot[1] : 824.2;
    this.neckPivotX = neckPart ? neckPart.pivot[0] : this.midX;
    this.neckPivotY = neckPart ? neckPart.pivot[1] : 931.0;
    this.bodyPivotX = this.midX;
    this.bodyPivotY = 1980.0;

    this.eyeCenters = {
      R: eyeR ? [eyeR.pivot[0], eyeR.pivot[1]] : [753.5, 618.0],
      L: eyeL ? [eyeL.pivot[0], eyeL.pivot[1]] : [999.0, 617.5],
    };
    this.mouthCenter = mouthCav ? [mouthCav.pivot[0], mouthCav.pivot[1]] : [876.0, 765.5];
    this.srcLipLineY = mouthCav ? mouthCav.bbox[1] + 7.0 : 742.0;
    // Align speaking mouth opening directly with Mouth_Closed_Smile's natural resting height!
    this.restLipY = mouthClosed ? mouthClosed.bbox[1] + 2.0 : 753.0;
  }

  deformAll(
    params: RigParameters,
    physics: PhysicsStateMap,
    mouth: MouthPose,
    exprWeights: Record<ExpressionId, number>,
    micro: MicroLifeFrame,
    settings: EngineSettings,
    timeSec: number,
    channels?: Live2DExpressionWeights,
    eyeVfx: Live2DEyeVfxMode = "none",
    earMode: Live2DEarPoseMode = "neutral",
  ): PartFrameState[] {
    const nx = clamp(params.angleX / 30, -1, 1);
    const ny = clamp(params.angleY / 30, -1, 1);
    const effNx = softKnee(nx, 1.1);
    const effNy = softKnee(ny, 1.1);
    const nzRad = (clamp(params.angleZ, -30, 30) * Math.PI) / 180;

    // Telephoto-matched 3D skull rotation (max ~±18° yaw, ~±12° pitch) -> volumetric without fisheye warp
    const yawRad = effNx * 0.44;
    const pitchRad = effNy * 0.28;
    const sinYaw = Math.sin(yawRad);
    const cosYaw = Math.cos(yawRad);
    const sinPitch = Math.sin(pitchRad);
    const cosPitch = Math.cos(pitchRad);
    const focalHead = 2600.0;

    // Expressive upper-body kinematics sharing the exact same 2600px virtual camera lens.
    // Real biomechanics: turning the head (angleX) induces gentle axial shoulder yaw without
    // sliding the ribcage sideways off the hips; bodyX/bodyY drive full weight shift.
    const bx = clamp(params.bodyX / 10, -1, 1);
    const by = clamp(params.bodyY / 10, -1, 1);
    const effBx = softKnee(bx, 0.95);
    const effBy = softKnee(by, 0.95);
    const bzRad = (clamp(params.bodyZ, -10, 10) * Math.PI) / 180;
    const bodyYawRad = softKnee(clamp(bx + effNx * 0.24, -1.1, 1.1), 0.95) * 0.30;
    const bodyPitchRad = softKnee(clamp(by + effNy * 0.18, -1.1, 1.1), 0.95) * 0.15;
    const sinBodyYaw = Math.sin(bodyYawRad);
    const cosBodyYaw = Math.cos(bodyYawRad);
    const sinBodyPitch = Math.sin(bodyPitchRad);
    const cosBodyPitch = Math.cos(bodyPitchRad);
    const focalBody = 2600.0;
    const breathCentered = params.breath - 0.5; // -0.5..+0.5

    // Subtle underdamped torso physical-inertia follow-through (shared by torso + head anchor -> zero neck split!)
    const torsoPhy = physics["torso_inertia"];
    const torsoInertiaX = torsoPhy ? torsoPhy.seg[0] * 10.5 : 0;
    const torsoInertiaY = torsoPhy ? torsoPhy.bounce * 8.5 : 0;
    const torsoInertiaRot = torsoPhy ? torsoPhy.seg[0] * 0.02 : 0;

    // Lively body global transform + subtle inertial settle/rebound
    const bodyShiftX = effBx * 46.0 + torsoInertiaX;
    const bodyShiftY = -effBy * 26.0 - breathCentered * 16.0 + torsoInertiaY;
    const bodyRot = bzRad * 1.08 + nzRad * 0.10 + torsoInertiaRot;

    // Shared 3D body projection so Torso_Upper, Choker, and the Head anchor share ONE exact transform
    const projectBody3D = (pxIn: number, pyIn: number, zB: number): [number, number] => {
      const dxB = pxIn - this.bodyPivotX;
      const dyB = pyIn - 1350.0;
      const xb1 = dxB * cosBodyYaw + zB * sinBodyYaw;
      const zb1 = -dxB * sinBodyYaw + zB * cosBodyYaw;
      const yb2 = dyB * cosBodyPitch - zb1 * sinBodyPitch;
      const zb2 = dyB * sinBodyPitch + zb1 * cosBodyPitch;
      const pBody = (focalBody - zB) / Math.max(600.0, focalBody - zb2);
      let rx = this.bodyPivotX + xb1 * pBody;
      let ry = 1350.0 + yb2 * pBody;
      [rx, ry] = rotate2D(rx, ry, this.bodyPivotX, this.bodyPivotY, bodyRot);
      return [rx + bodyShiftX, ry + bodyShiftY];
    };

    // Real anatomical skull projection:
    // - Yaw rotates around the vertical cervical spine axis (x = skullCenterX, z = 0)
    // - Pitch rotates around the atlanto-occipital joint (y = 740, base of skull / top of neck)
    //   so looking up/down keeps the jaw seated over the neck instead of ripping the chin upward!
    const pitchPivotY = 740.0;
    const projectHead3D = (pxIn: number, pyIn: number, z0: number): [number, number] => {
      const dx3 = pxIn - this.skullCenterX;
      const dy3 = pyIn - pitchPivotY;
      const x1 = dx3 * cosYaw + z0 * sinYaw;
      const z1 = -dx3 * sinYaw + z0 * cosYaw;
      const y2 = dy3 * cosPitch - z1 * sinPitch;
      const z2 = dy3 * sinPitch + z1 * cosPitch;
      const perspScale = (focalHead - z0) / Math.max(450.0, focalHead - z2);
      return [this.skullCenterX + x1 * perspScale, pitchPivotY + y2 * perspScale];
    };

    // Forward-kinematics Spine -> Neck -> Head chain:
    // 1. Only head roll (angleZ) bends the cervical spine around neckPivot (y=931);
    //    during pure yaw (angleX), the neck stays straight & vertical like a real human spine!
    const neckTilt = nzRad * 0.28;
    const [swungHeadPivX, swungHeadPivY] = rotate2D(
      this.headPivotX,
      this.headPivotY,
      this.neckPivotX,
      this.neckPivotY,
      neckTilt,
    );

    // 2. Head socket rides directly on top of the body-projected curved neck tip (ZERO horizontal slide off the neck!)
    const [bodyHeadAnchorX, bodyHeadAnchorY] = projectBody3D(swungHeadPivX, swungHeadPivY, 15.0);
    const headBaseShiftX = bodyHeadAnchorX - this.headPivotX;
    const headBaseShiftY = (bodyHeadAnchorY - this.headPivotY) - breathCentered * 3.0;
    const headRot = bodyRot + nzRad * 0.92;

    // 3. Subtle chin-to-mouth rounding during yaw/pitch-up (prevents pointy chin)
    const chinTuckX = sinYaw * 4.5;
    const chinTuckY = -(Math.abs(sinYaw) * 6.0 + Math.max(0, sinPitch) * 5.0);

    // 4. Subtle anatomical neck-top tuck on pitch-up ONLY (keeps Torso_Upper top cut edge hidden
    //    behind the raised jaw without stretching the neck or dragging the choker upward!)
    const neckPitchUpTuck = Math.max(0, sinPitch) * 34.0;
    const neckYawMicroShift = sinYaw * 40.0;

    // 19-dim continuous expression + eyeVfx + per-eye wink transition states
    const happyW = channels ? channels.happy : exprWeights.happy;
    const surpW = channels ? channels.surprised : exprWeights.surprised;
    const shyW = channels ? channels.blush : exprWeights.shy;
    const angryW = channels ? channels.angry : 0;
    const sadW = channels ? channels.sad : 0;
    const relaxedW = channels ? channels.relaxed : 0;
    const poutW = channels ? channels.pout : 0;
    const smirkW = channels ? channels.smirk : 0;
    const catSmileW = channels ? channels.CatSmile : 0;
    const winkTongueW = channels ? channels.WinkTongue : 0;
    const tongueOutW = channels ? Math.max(channels.TongueOut, channels.WinkTongue) : 0;
    const blushParam = clamp(params.blush ?? 0, 0, 1);
    const browTilt = clamp(params.browTilt ?? 0, -1, 1);
    const earDroop = clamp(params.earDroop ?? 0, -1, 1);
    const heartW = clamp(params.armPoseHeart ?? 0, 0, 1);
    const waveP = clamp(params.armPoseWaveL ?? 0, 0, 1);
    const peaceP = clamp(params.armPosePeaceL ?? 0, 0, 1);
    const kissP = clamp(params.armPoseKissR ?? 0, 0, 1);
    const bodyLift = params.bodyLift ?? 0;
    const squash = clamp(params.squash ?? 0, -1, 1);
    const eyeDilateW = channels ? channels.EyeDilate : 0;
    const eyeShrinkW = channels ? channels.EyeShrink : 0;
    const eyeSquintW = channels ? channels.EyeSquint : 0;
    const eyeCrossW = channels ? channels.EyeCross : 0;
    const blinkLeftW = channels ? channels.blinkLeft : 0;
    const blinkRightW = channels ? channels.blinkRight : 0;
    const isStarEyes = eyeVfx === "star_eyes";
    const isDarkEyes = eyeVfx === "dark_eyes";
    const isSpiralEyes = eyeVfx === "spiral_eyes";

    const keepOpenForEyeChannel = clamp(
      Math.max(
        isStarEyes ? 1 : 0,
        isDarkEyes ? 1 : 0,
        isSpiralEyes ? 1 : 0,
        eyeDilateW,
        eyeShrinkW,
        eyeSquintW,
        eyeCrossW,
        winkTongueW,
        catSmileW * 0.65,
      ),
      0,
      1,
    );
    const effectiveHappyClosed = happyW * (1 - keepOpenForEyeChannel * 0.85);
    const happyEyeAlpha = smoothstep(0.32, 0.72, effectiveHappyClosed);
    const preHappyClose = 1 - smoothstep(0.0, 0.48, effectiveHappyClosed);

    const paramWinkR = smoothstep(0.42, 0.08, params.eyeOpenR) * smoothstep(0.50, 0.85, params.eyeOpenL);
    const paramWinkL = smoothstep(0.42, 0.08, params.eyeOpenL) * smoothstep(0.50, 0.85, params.eyeOpenR);
    const explicitWinkR = blinkRightW * (1 - blinkLeftW * 0.75);
    const explicitWinkL = Math.max(blinkLeftW, winkTongueW) * (1 - blinkRightW * 0.75);
    const winkR = clamp(Math.max(paramWinkR, explicitWinkR), 0, 1);
    const winkL = clamp(Math.max(paramWinkL, explicitWinkL), 0, 1);
    const smileCrescent =
      smoothstep(0.62, 0.86, params.eyeSmile) *
      smoothstep(0.45, 0.8, Math.min(params.eyeOpenR, params.eyeOpenL)) *
      (1 - keepOpenForEyeChannel * 0.85);
    const closedHappyAlphaR = clamp(Math.max(happyEyeAlpha, winkR, smileCrescent), 0, 1);
    const closedHappyAlphaL = clamp(Math.max(happyEyeAlpha, winkL, smileCrescent), 0, 1);
    const openEyeVisR = 1 - closedHappyAlphaR;
    const openEyeVisL = 1 - closedHappyAlphaL;

    const lidSquintMod = clamp(
      1 - eyeSquintW * 0.42 - relaxedW * 0.24 - angryW * 0.14 - sadW * 0.12 + surpW * 0.1,
      0.35,
      1.08,
    );
    const effEyeOpenR = clamp(params.eyeOpenR * preHappyClose * lidSquintMod, 0, 1.2);
    const effEyeOpenL = clamp(params.eyeOpenL * preHappyClose * lidSquintMod, 0, 1.2);
    const effEyeSmile = clamp(
      Math.max(
        params.eyeSmile,
        happyW,
        catSmileW * 0.72,
        relaxedW * 0.35,
        smirkW * 0.25,
        winkR * 0.75,
        winkL * 0.75,
      ),
      0,
      1,
    );
    const starEyeStrength = clamp(Math.max(isStarEyes ? 1 : 0, surpW, eyeCrossW * 0.85), 0, 1);
    const highlightDim = isDarkEyes ? 0.06 : 1 - starEyeStrength * 0.85;

    const hasCatMouthPlate = this.meshes.has("Expr_Mouth_Cat_W");
    const hasPoutMouthPlate = this.meshes.has("Expr_Mouth_Pout");
    const catMouthPlateAlpha = hasCatMouthPlate
      ? clamp(catSmileW, 0, 1) * (1 - mouth.rigAlpha) * (1 - mouth.exprHappyAlpha) * (1 - mouth.exprSurprisedOAlpha)
      : 0;
    const poutFromForm =
      smoothstep(-0.54, -0.78, params.mouthForm) * (1 - happyW) * (1 - surpW) * (1 - catSmileW);
    const poutMouthPlateAlpha = hasPoutMouthPlate
      ? clamp(Math.max(poutW, poutFromForm), 0, 1) *
        (1 - mouth.rigAlpha) *
        (1 - mouth.exprHappyAlpha) *
        (1 - mouth.exprSurprisedOAlpha) *
        (1 - catMouthPlateAlpha)
      : 0;
    const armRPartManifest = this.manifest.parts.find((p) => p.id === "Arm_Forearm_R");

    const hiddenSet = settings.hiddenPartIds.length > 0 ? new Set(settings.hiddenPartIds) : null;
    const results: PartFrameState[] = [];

    for (const part of this.manifest.parts) {
      const id = part.id;
      const mesh = this.meshes.get(id);
      const out = this.outBuffers.get(id);
      if (!mesh || !out) continue;

      // 1. Determine dynamic visibility & opacity
      let opacity = part.opacity / 255.0;
      // Only manifest-declared pose overlays (v3 `role: "pose"`, e.g. Pose_Heart_Hands)
      // start hidden. Classic v2 also marks its dynamic layers (blush / mouth rig /
      // expression eye layers / bang shadow) `visible: false`, but their visibility is
      // driven explicitly below, so do not blanket-hide `visible: false` parts.
      let visible = !(hiddenSet && hiddenSet.has(id));

      if (visible) {
        if (id === "Head_Neck") {
          // ROOT FIX for neck double-image ghosting:
          // Torso_Upper already contains the complete clean neck (y=830..950); rendering the duplicate
          // Head_Neck layer on top caused a double neck & stray jaw lineart whenever the head moved!
          visible = false;
          opacity = 0;
        } else if (id === "Hair_Bang_Shadow") {
          visible = settings.bangShadowEnabled;
          opacity = settings.bangShadowOpacity;
        } else if (id === "Expr_Blush_R" || id === "Expr_Blush_L") {
          const winkBoost = Math.max(winkR, winkL) * 0.72;
          const blushBase = Math.max(
            happyW * 0.92,
            shyW * 1.0,
            surpW * 0.25,
            poutW * 0.72,
            catSmileW * 0.45,
            winkTongueW * 0.65,
            winkBoost,
            blushParam,
          );
          const blushStrength = clamp(blushBase * clamp(settings.blushSensitivity, 0.5, 1.8), 0, 1);
          opacity = (part.opacity / 255.0) * blushStrength;
          visible = opacity > 0.01;
        } else if (id === "Mouth_Skin_Mask_Upper" || id === "Mouth_Skin_Mask_Lower") {
          visible = false;
          opacity = 0;
        } else if (id === "Mouth_Closed_Smile") {
          opacity = mouth.closedSmileAlpha * (1 - catMouthPlateAlpha) * (1 - poutMouthPlateAlpha);
          visible = opacity > 0.01;
        } else if (id === "Expr_Mouth_Cat_W") {
          opacity = (part.opacity / 255.0) * catMouthPlateAlpha;
          visible = opacity > 0.01;
        } else if (id === "Expr_Mouth_Pout") {
          opacity = (part.opacity / 255.0) * poutMouthPlateAlpha;
          visible = opacity > 0.01;
        } else if (id === "Mouth_Teeth_Upper") {
          opacity = mouth.rigAlpha * mouth.teethVisibility;
          visible = opacity > 0.01;
        } else if (id === "Mouth_Tongue") {
          opacity = mouth.tongueAlpha;
          visible = opacity > 0.01;
        } else if (
          id === "Mouth_Cavity" ||
          id === "Mouth_Lip_Lower" ||
          id === "Mouth_Lip_Upper"
        ) {
          opacity = mouth.rigAlpha;
          visible = opacity > 0.01;
        } else if (id === "Expr_Mouth_Open_Happy") {
          opacity = mouth.exprHappyAlpha;
          visible = opacity > 0.01;
        } else if (id === "Expr_Mouth_Surprised_O") {
          opacity = mouth.exprSurprisedOAlpha;
          visible = opacity > 0.01;
        } else if (id === "Expr_Eye_Closed_Happy_R") {
          opacity = closedHappyAlphaR;
          visible = opacity > 0.01;
        } else if (id === "Expr_Eye_Closed_Happy_L") {
          opacity = closedHappyAlphaL;
          visible = opacity > 0.01;
        } else if (id === "Expr_Eye_Star_R") {
          opacity = starEyeStrength * openEyeVisR;
          visible = opacity > 0.01;
        } else if (id === "Expr_Eye_Star_L") {
          opacity = starEyeStrength * openEyeVisL;
          visible = opacity > 0.01;
        } else if (id === "Eye_Highlight_Main_R" || id === "Eye_Highlight_Sub_R") {
          opacity = openEyeVisR * highlightDim;
          visible = opacity > 0.01;
        } else if (id === "Eye_Highlight_Main_L" || id === "Eye_Highlight_Sub_L") {
          opacity = openEyeVisL * highlightDim;
          visible = opacity > 0.01;
        } else if (
          id === "Eye_Sclera_R" ||
          id === "Eye_Iris_R" ||
          id === "Eye_Lash_Upper_R" ||
          id === "Eye_Lash_Lower_R"
        ) {
          opacity = openEyeVisR;
          visible = opacity > 0.01;
        } else if (
          id === "Eye_Sclera_L" ||
          id === "Eye_Iris_L" ||
          id === "Eye_Lash_Upper_L" ||
          id === "Eye_Lash_Lower_L"
        ) {
          opacity = openEyeVisL;
          visible = opacity > 0.01;
        } else if (id === "Arm_Forearm_L" || id === "Hand_L") {
          opacity *= 1 - smoothstep(0.05, 0.38, Math.max(heartW, waveP, peaceP));
          visible = opacity > 0.01;
        } else if (id === "Arm_Forearm_R" || id === "Hand_R") {
          opacity *= 1 - smoothstep(0.05, 0.38, Math.max(heartW, kissP));
          visible = opacity > 0.01;
        } else if (id === "Pose_Heart_Hands") {
          opacity = (part.opacity / 255.0) * smoothstep(0.18, 0.55, heartW);
          visible = opacity > 0.01 && heartW > 0.02;
        } else if (id === "Pose_Wave_Hand_L") {
          opacity = (part.opacity / 255.0) * smoothstep(0.18, 0.55, waveP);
          visible = opacity > 0.01 && waveP > 0.02;
        } else if (id === "Pose_Peace_Hand_L") {
          opacity = (part.opacity / 255.0) * smoothstep(0.18, 0.55, peaceP);
          visible = opacity > 0.01 && peaceP > 0.02;
        } else if (id === "Pose_Kiss_Hand_R") {
          opacity = (part.opacity / 255.0) * smoothstep(0.18, 0.55, kissP);
          visible = opacity > 0.01 && kissP > 0.02;
        } else if (part.role === "pose") {
          visible = false;
          opacity = 0;
        }
      }

      if (!visible) {
        results.push({
          id,
          visible: false,
          opacity: 0,
          clipping: part.clipping,
          clipBase: part.clip_base,
          blendMode: part.blend_mode,
          role: part.role,
          deformedPos: out,
        });
        continue;
      }

      // 2. Deform every vertex in this part's Delaunay ArtMesh
      const basePos = mesh.basePos;
      const chainT = mesh.chainT;
      const lateral = mesh.lateral;
      const nVerts = mesh.vertexCount;
      const px = part.pivot[0];
      const py = part.pivot[1];
      const phys = part.physics_group ? physics[part.physics_group] : undefined;
      const headAttached = isHeadAttached(part);

      const isRightSide = id.endsWith("_R");
      const isLeftSide = id.endsWith("_L");
      const sideSign = isRightSide ? -1 : isLeftSide ? 1 : 0;
      const isEyePart =
        id.startsWith("Eye_") || id.startsWith("Expr_Eye_") || id.startsWith("Eyebrow_");

      // Gentle far-eye perspective narrowing calibrated for 2600px lens
      const eyePerspX = isEyePart && sideSign !== 0 ? 1.0 - sideSign * sinYaw * 0.20 : 1.0;

      // Expressive arm articulation (responds to body sway, breath, and emotions!)
      const armExprRot =
        sideSign *
        (happyW * -0.075 - surpW * 0.065 + shyW * 0.055 + breathCentered * 0.055 + bx * 0.045);

      const bodyPartZ = !headAttached ? getBodyPartZ(id) : 0;

      for (let i = 0; i < nVerts; i++) {
        let x = basePos[i * 2] ?? 0;
        let y = basePos[i * 2 + 1] ?? 0;
        const t = chainT[i] ?? 0;
        const lat = lateral[i] ?? 0;

        // --- A. Local Part Articulation & Physics Deformation ---
        if (id === "Pose_Wave_Hand_L") {
          const distW = smoothstep(20.0, 220.0, Math.hypot(x - px, y - py));
          const rot = (-0.18 * params.handWaveL + 0.032 * Math.sin(timeSec * 4.4)) * waveP * distW;
          [x, y] = rotate2D(x, y, px, py, rot);
          y += Math.sin(timeSec * 3.1) * 3.5 * waveP * distW;
        } else if (id === "Pose_Peace_Hand_L") {
          const distW = smoothstep(20.0, 220.0, Math.hypot(x - px, y - py));
          const rot = (-0.06 * params.handWaveL + 0.04 * Math.sin(timeSec * 3.6 + 0.4)) * peaceP * distW;
          [x, y] = rotate2D(x, y, px, py, rot);
          y += Math.sin(timeSec * 2.7) * 3.0 * peaceP * distW;
        } else if (id === "Pose_Kiss_Hand_R") {
          const ax = armRPartManifest ? armRPartManifest.pivot[0] : px;
          const ay = armRPartManifest ? armRPartManifest.pivot[1] : py;
          const distW = smoothstep(40.0, 260.0, Math.hypot(x - ax, y - ay));
          const rot = (-0.22 * params.handWaveR + 0.035 * Math.sin(timeSec * 3.3)) * kissP * distW;
          [x, y] = rotate2D(x, y, ax, ay, rot);
          x += params.handWaveR * 28.0 * kissP * distW;
          y -= Math.abs(params.handWaveR) * 8.0 * kissP * distW;
        } else if (id === "Pose_Heart_Hands") {
          const hx = this.midX;
          const hy = 1185.0;
          const centerW = 1.0 - smoothstep(260.0, 440.0, Math.abs(x - this.midX));
          const sc = 1.0 + 0.028 * Math.sin(timeSec * 5.6) * heartW * centerW;
          x = hx + (x - hx) * sc;
          y = hy + (y - hy) * sc + Math.sin(timeSec * 2.8) * 3.0 * heartW * centerW;
        } else if (id === "Cat_Tail") {
          const t2 = t * t;
          const t3 = t2 * t;
          // Direct hip-root rotation + progressive 3-segment feline S-curve whip along tail normal (+0.82, +0.57)
          const rootRot =
            params.tailWag * 0.14 + (phys ? phys.seg[0] * 0.11 : 0);
          [x, y] = rotate2D(x, y, px, py, rootRot * (0.2 + 0.8 * t));
          const directWave = params.tailWag * t2 * 64.0;
          const physWave = phys
            ? phys.seg[0] * t * 44.0 + phys.seg[1] * t2 * 78.0 + phys.seg[2] * t3 * 108.0
            : 0;
          const wave = directWave + physWave;
          const lift = phys ? phys.bounce * t2 * 30.0 : 0;
          x += wave * 0.82;
          y += wave * 0.57 + lift;
        } else if (id === "Hair_Back_Main" || id === "Hair_Back_Wing_R" || id === "Hair_Back_Wing_L") {
          if (phys) {
            const amp = id === "Hair_Back_Main" ? 28.0 : 40.0;
            const sway =
              phys.seg[0] * t * amp * 0.45 +
              phys.seg[1] * t * t * amp * 0.75 +
              phys.seg[2] * t * t * t * amp * 0.95;
            const flare = Math.abs(phys.seg[1]) * t * t * lat * 10.0;
            x += sway + flare;
            y += phys.bounce * t * 10.0 - Math.abs(sway) * 0.08 * t;
          }
        } else if (id.startsWith("Hair_Bang_") && id !== "Hair_Bang_Shadow") {
          if (phys) {
            const amp = id === "Hair_Bang_Center" ? 18.0 : 25.0;
            const sway = phys.seg[0] * t * amp * 0.55 + phys.seg[1] * t * t * amp;
            x += sway;
            y += phys.bounce * t * 6.5 - Math.abs(sway) * 0.06 * t;
          }
        } else if (id === "Hair_Bang_Shadow") {
          const bangPhy = physics["hair_front_center"];
          if (bangPhy) {
            x += bangPhy.seg[0] * t * 11.0 + bangPhy.seg[1] * t * t * 14.0 + sinYaw * 16.0;
            y += bangPhy.bounce * t * 4.5 + sinPitch * 8.0;
          }
        } else if (id === "Hair_Side_R" || id === "Hair_Side_L") {
          if (phys) {
            const lenMul = id === "Hair_Side_L" ? 1.25 : 0.95;
            const amp = 34.0 * lenMul;
            const sway =
              phys.seg[0] * t * amp * 0.45 +
              phys.seg[1] * t * t * amp * 0.8 +
              phys.seg[2] * t * t * t * amp;
            x += sway;
            y += phys.bounce * t * 8.5 - Math.abs(sway) * 0.07 * t;
          }
        } else if (id === "Hair_Star_Clip" && phys) {
          const rot = phys.seg[0] * 0.09;
          [x, y] = rotate2D(x, y, px, py, rot);
          y += phys.bounce * 3.5;
        } else if (id === "Ear_Cat_R" || id === "Ear_Cat_L") {
          const twitch = isRightSide ? micro.earTwitchR : micro.earTwitchL;
          const earPoseRot =
            earMode === "perk"
              ? -0.14
              : earMode === "droop"
                ? 0.22
                : earMode === "flat"
                  ? 0.34
                  : earMode === "flick"
                    ? Math.sin(timeSec * 14.0) * 0.14
                    : 0;
          const emotionRot =
            sideSign *
            (shyW * 0.14 -
              surpW * 0.1 +
              happyW * 0.05 -
              catSmileW * 0.08 +
              sadW * 0.2 +
              angryW * 0.28 +
              poutW * 0.12 +
              earDroop * 0.16 +
              earPoseRot);
          const physRot = phys ? phys.seg[0] * 0.10 + phys.bounce * sideSign * 0.06 : 0;
          const totalRot = emotionRot + physRot + sideSign * twitch * 0.16;
          const tipBend = totalRot * (0.45 + 0.75 * t);
          [x, y] = rotate2D(x, y, px, py, tipBend);
        } else if (id === "Skirt_Outer" || id === "Skirt_Inner_Holo" || id === "Skirt_Inner") {
          if (phys) {
            const amp = id === "Skirt_Inner_Holo" || id === "Skirt_Inner" ? 42.0 : 32.0;
            const sway = phys.seg[0] * t * amp * 0.55 + phys.seg[1] * t * t * amp;
            const flare = (breathCentered * 8.0 + Math.abs(phys.seg[0]) * 12.0) * t * t * lat;
            x += sway + flare;
            y += phys.bounce * t * 8.5 - Math.abs(sway) * 0.06 * t;
          }
        } else if (id === "Acc_Waist_Belt") {
          const sk = physics["skirt_outer"];
          if (sk) {
            x += sk.seg[0] * (0.35 + 0.65 * t) * 20.0 + sk.seg[1] * t * t * 15.0;
            y += sk.bounce * t * 5.5;
          }
        } else if (id === "Jacket_R" || id === "Jacket_L") {
          if (phys) {
            const liftAmt = isRightSide ? params.armLiftR : params.armLiftL;
            const waveAmt = isRightSide ? params.handWaveR : params.handWaveL;
            // Mask articulation to the outer sleeve so the inner torso lapel stays cleanly seated
            const outerSleeveW = isRightSide
              ? smoothstep(590, 420, x)
              : smoothstep(1160, 1330, x);
            if (liftAmt > 1e-3 || Math.abs(waveAmt) > 1e-3) {
              const sleeveRot = -sideSign * (liftAmt * 0.14 + waveAmt * 0.045) * outerSleeveW;
              [x, y] = rotate2D(x, y, px, py, sleeveRot);
              y -= liftAmt * 58.0 * outerSleeveW;
            }
            const sway = phys.seg[0] * t * 20.0 + phys.seg[1] * t * t * 16.0;
            const spread = sideSign * (breathCentered * 8.0 + happyW * 6.0) * (1 - 0.4 * t);
            const shoulderLift = -(breathCentered * 10.0 + surpW * 12.0) * (1 - t);
            const jiggleX = torsoPhy ? torsoPhy.seg[1] * 6.0 * (1 - 0.35 * t) : 0;
            const jiggleY = torsoPhy ? torsoPhy.bounce * 7.5 * (1 - 0.35 * t) : 0;
            x += sway + spread + jiggleX;
            y += phys.bounce * t * 7.0 + shoulderLift + jiggleY;
          }
        } else if (id === "Jacket_Strap_R" || id === "Jacket_Strap_L") {
          if (phys) {
            const lenBoost = id === "Jacket_Strap_L" ? 1.22 : 1.0;
            const amp = 46.0 * lenBoost;
            const whip =
              phys.seg[0] * t * amp * 0.42 +
              phys.seg[1] * t * t * amp * 0.8 +
              phys.seg[2] * t * t * t * amp * 1.15;
            x += whip;
            y += phys.bounce * t * 10.0 - Math.abs(whip) * 0.09 * t;
          }
        } else if (id === "Arm_Forearm_R" || id === "Arm_Forearm_L") {
          const liftAmt = isRightSide ? params.armLiftR : params.armLiftL;
          const waveAmt = isRightSide ? params.handWaveR : params.handWaveL;
          const armRot =
            (phys ? phys.seg[0] * 0.12 : 0) +
            armExprRot +
            -sideSign * (liftAmt * 0.18 + waveAmt * 0.15);
          [x, y] = rotate2D(x, y, px, py, armRot);
          y -= (breathCentered * 7.0 + surpW * 10.0 + liftAmt * 72.0);
        } else if (id === "Hand_R" || id === "Hand_L") {
          const armId = isRightSide ? "Arm_Forearm_R" : "Arm_Forearm_L";
          const armPart = this.manifest.parts.find((p) => p.id === armId);
          const armPhy = physics["arm"];
          const liftAmt = isRightSide ? params.armLiftR : params.armLiftL;
          const waveAmt = isRightSide ? params.handWaveR : params.handWaveL;
          const armRot =
            (armPhy ? armPhy.seg[0] * 0.12 : 0) +
            armExprRot +
            -sideSign * (liftAmt * 0.18 + waveAmt * 0.15);
          if (armPart) {
            [x, y] = rotate2D(x, y, armPart.pivot[0], armPart.pivot[1], armRot);
          }
          const handRot =
            (phys ? phys.seg[0] * 0.15 : 0) +
            armExprRot * 0.8 +
            -sideSign * (liftAmt * 0.08 + waveAmt * 0.28);
          const [wpx, wpy] = armPart
            ? rotate2D(px, py, armPart.pivot[0], armPart.pivot[1], armRot)
            : [px, py];
          [x, y] = rotate2D(x, y, wpx, wpy, handRot);
          y -= (breathCentered * 7.0 + surpW * 10.0 + liftAmt * 72.0);
        } else if (id === "Torso_Upper") {
          // Ribcage breathing expansion + shoulder lift + soft elastic upper-torso inertia micro-jiggle
          // (strictly masked below y=980 so the neck collar stays 100% rigid & locked to the skull!)
          const chestEnv = Math.exp(-Math.pow((y - 1240) / 260, 2));
          const jiggleEnv = Math.exp(-Math.pow((y - 1265) / 185, 2)) * smoothstep(980, 1080, y);
          const jiggleX = torsoPhy ? torsoPhy.seg[1] * 8.0 * jiggleEnv : 0;
          const jiggleY = torsoPhy ? torsoPhy.bounce * 9.5 * jiggleEnv : 0;
          x += (x - this.midX) * breathCentered * 0.032 * chestEnv + jiggleX;
          y -= (breathCentered * 11.0 + surpW * 8.0) * chestEnv - jiggleY;
        } else if (id === "Acc_Rainbow_Strap_Brooch") {
          const chestEnv = Math.exp(-Math.pow((y - 1240) / 260, 2));
          const jiggleEnv = Math.exp(-Math.pow((y - 1265) / 185, 2)) * smoothstep(980, 1080, y);
          const jiggleX = torsoPhy ? torsoPhy.seg[1] * 8.0 * jiggleEnv : 0;
          const jiggleY = torsoPhy ? torsoPhy.bounce * 9.5 * jiggleEnv : 0;
          x += (phys ? phys.seg[0] * t * 10.0 : 0) + (x - this.midX) * breathCentered * 0.032 * chestEnv + jiggleX;
          y += (phys ? phys.bounce * t * 5.5 : 0) - (breathCentered * 11.0 + surpW * 8.0) * chestEnv + jiggleY;
        } else if (id === "Acc_Choker_Pendant" && phys) {
          const swingT = Math.max(0, (t - 0.35) / 0.65);
          x += phys.seg[0] * swingT * 14.0;
          y += phys.bounce * swingT * 5.5;
        } else if (id === "Eye_Sclera_R" || id === "Eye_Sclera_L") {
          const open = isRightSide ? effEyeOpenR : effEyeOpenL;
          const [, ecy] = isRightSide ? this.eyeCenters.R : this.eyeCenters.L;
          const closeLineY = ecy + 12.0 - effEyeSmile * 17.0 + eyeSquintW * 6.0;
          const scaleY = 0.03 + 0.97 * open;
          y = closeLineY + (y - closeLineY) * scaleY;
          if (y < ecy && eyeSquintW > 0.01) {
            y += eyeSquintW * 12.0 * (1 - 0.3 * lat * lat);
          }
          if (y > ecy && effEyeSmile > 0.01) {
            y -= effEyeSmile * 6.0 * Math.max(0, 1 - lat * lat);
          }
        } else if (id === "Eye_Lash_Upper_R" || id === "Eye_Lash_Upper_L") {
          const open = isRightSide ? effEyeOpenR : effEyeOpenL;
          const [, ecy] = isRightSide ? this.eyeCenters.R : this.eyeCenters.L;
          const closeLineY = ecy + 12.0 - effEyeSmile * 17.0 + eyeSquintW * 6.0;
          const closeAmt = 1 - open;
          const archCurve = Math.max(0, 1 - lat * lat);
          const rebound = phys ? phys.bounce * 2.2 : 0;
          const targetY =
            closeLineY +
            (y - (ecy - 26)) * (0.28 + 0.72 * open) -
            effEyeSmile * 5.5 * archCurve * closeAmt;
          y = y * open + targetY * closeAmt + rebound + eyeSquintW * 11.5 * archCurve;
        } else if (id === "Eye_Lash_Lower_R" || id === "Eye_Lash_Lower_L") {
          const archCurve = Math.max(0, 1 - lat * lat);
          const open = isRightSide ? effEyeOpenR : effEyeOpenL;
          y -= effEyeSmile * 7.5 * archCurve + (1 - open) * 5.0 * archCurve;
        } else if (
          id === "Eye_Iris_R" ||
          id === "Eye_Iris_L" ||
          id === "Expr_Eye_Star_R" ||
          id === "Expr_Eye_Star_L"
        ) {
          const [ecx, ecy] = isRightSide ? this.eyeCenters.R : this.eyeCenters.L;
          const gx = params.eyeBallX * 14.0;
          const gy = -params.eyeBallY * 10.0;
          const otherWink = isRightSide ? winkL : winkR;
          const winkSparkle = 1.0 + otherWink * 0.032;
          const jellyX = phys ? 1.0 + clamp(phys.seg[0] * 0.035, -0.05, 0.05) : 1.0;
          const jellyY = phys ? 1.0 - clamp(phys.bounce * 0.04, -0.06, 0.06) : 1.0;
          const starPulse = id.startsWith("Expr_Eye_Star_") ? 1.0 + 0.045 * Math.sin(timeSec * 6.5) : 1.0;
          const pupilScale = clamp(
            1.0 + eyeDilateW * 0.16 - eyeShrinkW * 0.22 - (isDarkEyes ? 0.06 : 0),
            0.72,
            1.22,
          );
          const crossShiftX = -sideSign * eyeCrossW * 5.5;
          const spiralDx = isSpiralEyes ? Math.cos(timeSec * 9.0 + (isRightSide ? 0 : Math.PI)) * 3.8 : 0;
          const spiralDy = isSpiralEyes ? Math.sin(timeSec * 9.0 + (isRightSide ? 0 : Math.PI)) * 3.8 : 0;
          if (eyeCrossW > 0.05 && id.startsWith("Expr_Eye_Star_")) {
            [x, y] = rotate2D(x, y, ecx, ecy, eyeCrossW * 0.785);
          }
          x = ecx + gx + crossShiftX + spiralDx + (x - ecx) * jellyX * starPulse * winkSparkle * pupilScale;
          y = ecy + gy + spiralDy + (y - ecy) * jellyY * starPulse * winkSparkle * pupilScale;
        } else if (
          id === "Eye_Highlight_Main_R" ||
          id === "Eye_Highlight_Sub_R" ||
          id === "Eye_Highlight_Main_L" ||
          id === "Eye_Highlight_Sub_L"
        ) {
          const isMain = id.includes("_Main_");
          const followMul = isMain ? 1.12 : 0.92;
          const jx = phys ? phys.seg[0] * (isMain ? 3.2 : 4.6) : 0;
          const jy = phys ? phys.bounce * (isMain ? 3.2 : 4.8) : 0;
          const twinkle =
            1.0 +
            (isMain ? 0.035 : 0.065) *
              Math.sin(timeSec * (isMain ? 4.2 : 5.6) + (isRightSide ? 0 : 1.4));
          x = px + params.eyeBallX * 14.0 * followMul + jx + (x - px) * twinkle;
          y = py - params.eyeBallY * 10.0 * followMul + jy + (y - py) * twinkle;
        } else if (id === "Expr_Eye_Closed_Happy_R" || id === "Expr_Eye_Closed_Happy_L") {
          const winkSide = isRightSide ? winkR : winkL;
          const happyPulse = Math.sin(timeSec * 3.8) * 0.9 * Math.max(happyW, winkSide);
          // Cheeky upward crescent squeeze & playful micro-tilt during a one-eye wink
          const winkLift = -3.5 * winkSide;
          const winkTilt = sideSign * 0.045 * winkSide;
          if (winkSide > 0.01) {
            [x, y] = rotate2D(x, y, px, py, winkTilt);
          }
          y += happyPulse + winkLift;
        } else if (id === "Eyebrow_R" || id === "Eyebrow_L") {
          const winkSide = isRightSide ? winkR : winkL;
          const winkOther = isRightSide ? winkL : winkR;
          const smirkShiftY = (isLeftSide ? -5.0 : 2.5) * smirkW;
          const browShiftY =
            -params.browY * 12.0 +
            this.happyBrowDy * happyW -
            10.5 * surpW +
            3.0 * shyW +
            10.0 * angryW +
            4.5 * sadW +
            4.5 * poutW +
            5.5 * eyeSquintW -
            2.5 * relaxedW +
            smirkShiftY +
            11.0 * winkSide -
            4.5 * winkOther;
          const browRot =
            sideSign *
            (happyW * -0.045 +
              surpW * 0.06 -
              shyW * 0.11 -
              angryW * 0.22 +
              sadW * 0.19 -
              poutW * 0.1 +
              (isLeftSide ? 0.08 : -0.05) * smirkW -
              winkSide * 0.065 +
              winkOther * 0.035 +
              browTilt * 0.15);
          [x, y] = rotate2D(x, y, px, py, browRot);
          y += browShiftY;
        } else if (id === "Expr_Blush_R" || id === "Expr_Blush_L") {
          const winkSide = isRightSide ? winkR : winkL;
          y += this.happyBlushDy * happyW - 4.5 * winkSide;
        } else if (id === "Mouth_Closed_Smile") {
          const [mcx, mcy] = this.mouthCenter;
          const dx = x - mcx;
          const u = clamp(dx / 40.0, -1.25, 1.25);
          const u2 = clamp(u * u, 0, 1);
          const poutWidthMul = 1.0 - mouth.poutFactor * 0.28;
          x = mcx + dx * (0.94 + 0.08 * mouth.widthX) * poutWidthMul;
          const catWCurve = mouth.catArchBoost > 0.01
            ? -3.8 * mouth.catArchBoost * Math.exp(-u2 * 7.0) + 2.8 * mouth.catArchBoost * u2 * (1 - u2) * 4.0
            : 0;
          const poutLift = -mouth.poutFactor * 3.5 * (1 - u2 * 0.7);
          y =
            mcy +
            (y - mcy) -
            mouth.cornerLiftPx * u2 * 0.55 -
            mouth.asymmetryPx * u * 0.52 +
            catWCurve +
            poutLift +
            mouth.openRaw * 2.5 * (1 - u2);
        } else if (
          id === "Mouth_Cavity" ||
          id === "Mouth_Lip_Upper" ||
          id === "Mouth_Lip_Lower"
        ) {
          // Petite anime mouth anchored at restLipY (no upward jump from Mouth_Closed_Smile!)
          [x, y] = deformMouthBoundary(
            x,
            y,
            this.mouthCenter[0],
            this.srcLipLineY,
            this.restLipY,
            mouth,
          );
        } else if (id === "Mouth_Teeth_Upper") {
          const [mcx] = this.mouthCenter;
          const dx = x - mcx;
          x = mcx + dx * (0.14 + 0.82 * mouth.widthX);
          y = this.restLipY + (y - this.srcLipLineY) * (0.65 + 0.25 * mouth.openY) + mouth.teethShiftY;
        } else if (id === "Mouth_Tongue") {
          const [mcx] = this.mouthCenter;
          const dx = x - mcx;
          x = mcx + dx * mouth.widthX;
          if (tongueOutW > 0.05) {
            y = this.restLipY + (y - this.srcLipLineY) * mouth.tongueScaleY + mouth.tongueShiftY;
          } else {
            const cavH = Math.max(6.0, 39.0 * mouth.openY + mouth.lowerDropPx);
            const tt = clamp((y - this.srcLipLineY) / 39.0, 0.0, 1.02);
            const ttN = clamp((tt - 0.42) / 0.58, 0.0, 1.0);
            y = this.restLipY + cavH * (0.38 + 0.5 * ttN);
          }
        } else if (id === "Expr_Mouth_Open_Happy" || id === "Expr_Mouth_Surprised_O") {
          const [mcx, mcy] = this.mouthCenter;
          const pulse = 1.0 + 0.025 * Math.sin(timeSec * 4.5);
          x = mcx + (x - mcx) * pulse;
          y = mcy + (y - mcy) * pulse;
        }

        // Independent per-eye horizontal perspective narrowing
        if (isEyePart && sideSign !== 0) {
          const [ecx] = isRightSide ? this.eyeCenters.R : this.eyeCenters.L;
          x = ecx + (x - ecx) * eyePerspX;
        }

        // --- B. True 3D Ellipsoidal Projection for Head / Coupled Neck / 3D Body ---
        if (headAttached) {
          const dx3 = x - this.skullCenterX;
          const dy3 = y - this.skullCenterY;
          const z0 = getHeadVertexZ(id, dx3, dy3);

          // 1. True 3D skull rotation + normalized perspective projection
          [x, y] = projectHead3D(x, y, z0);

          // 2. Chin-to-mouth proportion lock & subtle speaking jaw drop on Head_Face
          const baseXHead = basePos[i * 2] ?? 0;
          const baseYHead = basePos[i * 2 + 1] ?? 0;
          if (id === "Head_Face" && baseYHead > 760.0) {
            const chinVert = smoothstep(760.0, 848.0, baseYHead);
            const chinCenter =
              1.0 - smoothstep(40.0, 130.0, Math.abs(baseXHead - this.skullCenterX));
            const tuckAmt = chinVert * chinCenter;
            // Keep mouth-to-chin region compact & softly rounded during yaw/pitch-up (no pointy chin!)
            x += chinTuckX * tuckAmt;
            y += chinTuckY * tuckAmt;
            if (mouth.rigAlpha > 0.05) {
              y += mouth.openY * mouth.rigAlpha * 4.0 * chinVert;
            }
          }

          // 3. Roll around head pivot + inherited 3D body anchor transform
          [x, y] = rotate2D(x, y, this.headPivotX, this.headPivotY, headRot);
          x += headBaseShiftX;
          y += headBaseShiftY;
        } else if (id === "Acc_Choker_Pendant") {
          // Choker stays naturally seated around the lower neck: curves with roll (neckTilt)
          // and shares the exact 3D body transform (never dragged up toward the chin on pitch!).
          const baseY = basePos[i * 2 + 1] ?? 0;
          const neckBendW = smoothstep(965.0, 845.0, baseY);
          [x, y] = rotate2D(x, y, this.neckPivotX, this.neckPivotY, neckTilt * neckBendW);
          x += neckYawMicroShift * neckBendW * 0.5;
          [x, y] = projectBody3D(x, y, 22.0);
        } else {
          // Anatomical neck-spine deformation BEFORE 3D body projection:
          // - On roll (angleZ): neck bends smoothly around neckPivot (y=931), carrying the head socket
          // - On yaw (angleX): neck stays straight & vertical on the spine (zero rubber-hose shear!)
          // - On pitch-up (angleY > 0): only the very top cut edge (y < 900) tucks gently behind the jaw
          const baseX = basePos[i * 2] ?? 0;
          const baseY = basePos[i * 2 + 1] ?? 0;
          if (id === "Torso_Upper" && baseY < 970.0) {
            const neckHoriz = 1.0 - smoothstep(115.0, 210.0, Math.abs(baseX - this.midX));
            const neckBendW = smoothstep(970.0, 840.0, baseY) * neckHoriz;
            if (neckBendW > 1e-4) {
              // Gently taper the very top of the neck inward (4%) so its vertical side outlines
              // stay neatly tucked behind the lower jawline contour during turns
              const topTaper = smoothstep(895.0, 825.0, baseY) * neckHoriz;
              x = this.midX + (x - this.midX) * (1.0 - 0.055 * topTaper);
              [x, y] = rotate2D(x, y, this.neckPivotX, this.neckPivotY, neckTilt * neckBendW);
              x += neckYawMicroShift * neckBendW;
            }
            // Subtle top-edge tuck behind jaw when looking up (keeps choker/lower neck unstretched)
            if (baseY < 905.0 && neckPitchUpTuck > 1e-4) {
              const topEdgeW = smoothstep(905.0, 825.0, baseY) * neckHoriz;
              y -= neckPitchUpTuck * topEdgeW;
            }
          }

          [x, y] = projectBody3D(x, y, bodyPartZ);
        }

        if (bodyLift !== 0 || squash !== 0) {
          const yBase = 2336.0;
          y = yBase + (y - yBase) * (1.0 + 0.06 * squash);
          x = this.midX + (x - this.midX) * (1.0 - 0.035 * squash);
          y -= bodyLift;
        }

        out[i * 2] = x;
        out[i * 2 + 1] = y;
      }

      results.push({
        id,
        visible: true,
        opacity: clamp(opacity, 0, 1),
        clipping: part.clipping,
        clipBase: part.clip_base,
        blendMode: part.blend_mode,
        role: part.role,
        deformedPos: out,
      });
    }

    return results;
  }
}
