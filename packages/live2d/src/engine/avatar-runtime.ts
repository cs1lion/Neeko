import { createEmptyComboPose, getComboExpression, type ComboPose } from "./combo-expressions.js";
import { NeekoMeshDeformer } from "./deformer.js";
import { clamp } from "./math.js";
import { MicroLifeController } from "./micro-life.js";
import { solveMouthPose } from "./mouth-solver.js";
import { PendulumPhysicsEngine } from "./pendulum-physics.js";
import {
  LIVE2D_EXPRESSION_CHANNELS,
  createNeutralLive2DExpressionWeights,
  createZeroLive2DExpressionWeights,
  expressionIdToLive2DWeights,
  type CompiledPartMesh,
  type EngineSettings,
  type ExpressionId,
  type FrameSnapshot,
  type GestureId,
  type Live2DEarPoseMode,
  type Live2DExpressionWeights,
  type Live2DEyeVfxMode,
  type LiveSignalFrame,
  type RigManifest,
  type RigParameters,
  type StudioMeshBundle,
  type VowelWeights,
} from "./types.js";


function lerpExp(cur: number, target: number, rate: number, dt: number): number {
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  return cur + (target - cur) * k;
}

interface SpringState {
  value: number;
  velocity: number;
}

function stepCriticalSpring(
  state: SpringState,
  target: number,
  omega: number,
  dt: number,
): number {
  if (dt <= 0) return state.value;
  const x0 = state.value - target;
  const v0 = state.velocity;
  const exp = Math.exp(-omega * dt);
  const c1 = x0;
  const c2 = v0 + omega * x0;
  state.value = target + (c1 + c2 * dt) * exp;
  state.velocity = (v0 - omega * c2 * dt) * exp;
  return state.value;
}

interface ActiveGesture {
  id: GestureId;
  elapsed: number;
  duration: number;
}

export function compileMeshBundle(bundle: StudioMeshBundle): Map<string, CompiledPartMesh> {
  const map = new Map<string, CompiledPartMesh>();
  for (const [id, raw] of Object.entries(bundle.meshes)) {
    map.set(id, {
      id,
      vertexCount: raw.vertex_count,
      triangleCount: raw.triangle_count,
      basePos: new Float32Array(raw.pos),
      uv: new Float32Array(raw.uv),
      chainT: new Float32Array(raw.t),
      lateral: new Float32Array(raw.side),
      indices: new Uint16Array(raw.indices),
    });
  }
  return map;
}

export function createDefaultSettings(): EngineSettings {
  return {
    autoIdle: true,
    autoBlink: true,
    gazeFollow: true,
    physicsStrength: 1.0,
    physicsHairScale: 1.0,
    physicsClothScale: 1.0,
    physicsAccScale: 1.0,
    holoEnabled: true,
    holoStrength: 0.72,
    depthShadingEnabled: true,
    depthShadingStrength: 0.6,
    bangShadowEnabled: true,
    bangShadowOpacity: 0.28,
    lipSyncGain: 1.0,
    smileBaseline: 0.0,
    blushSensitivity: 1.0,
    hiddenPartIds: [],
  };
}

export function createDefaultSignal(): LiveSignalFrame {
  return {
    pointerX: 0,
    pointerY: 0,
    pointerActive: false,
    speaking: false,
    mouthOpenY: 0,
    mouthForm: 0.2,
    vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 },
    expression: "neutral",
    turnId: 0,
    overrides: {},
    impulseX: 0,
    impulseY: 0,
  };
}

/**
 * Pure headless Live2D Runtime (zero DOM, zero WebGL).
 * Uses critically-damped 2nd-order springs for silky head/body/gaze turns,
 * lively coupled upper-body sway, asymmetric attack/release lip-sync, and one-shot gestures.
 */
export class NeekoLive2DRuntime {
  readonly manifest: RigManifest;
  readonly meshes: Map<string, CompiledPartMesh>;
  readonly settings: EngineSettings;

  private readonly physics = new PendulumPhysicsEngine();
  private readonly microLife: MicroLifeController;
  private readonly deformer: NeekoMeshDeformer;

  private timeSec = 0;
  private activeTurnId = 0;
  private activeGestures: ActiveGesture[] = [];

  private springs = {
    angleX: { value: 0, velocity: 0 },
    angleY: { value: 0, velocity: 0 },
    angleZ: { value: 0, velocity: 0 },
    bodyX: { value: 0, velocity: 0 },
    bodyY: { value: 0, velocity: 0 },
    bodyZ: { value: 0, velocity: 0 },
    eyeBallX: { value: 0, velocity: 0 },
    eyeBallY: { value: 0, velocity: 0 },
  };

  private params: RigParameters = {
    angleX: 0,
    angleY: 0,
    angleZ: 0,
    bodyX: 0,
    bodyY: 0,
    bodyZ: 0,
    eyeBallX: 0,
    eyeBallY: 0,
    eyeOpenR: 1,
    eyeOpenL: 1,
    eyeSmile: 0,
    browY: 0,
    mouthOpenY: 0,
    mouthForm: 0.2,
    breath: 0.5,
    tailWag: 0,
    armLiftR: 0,
    armLiftL: 0,
    handWaveR: 0,
    handWaveL: 0,
    armPoseWaveL: 0,
    armPosePeaceL: 0,
    armPoseKissR: 0,
    blush: 0,
    browTilt: 0,
    earDroop: 0,
    bodyLift: 0,
    squash: 0,
    armPoseHeart: 0,
  };

  private exprWeights: Record<ExpressionId, number> = {
    neutral: 1,
    happy: 0,
    surprised: 0,
    shy: 0,
  };

  private channelWeights: Live2DExpressionWeights = createNeutralLive2DExpressionWeights();
  private eyeVfx: Live2DEyeVfxMode = "none";
  private earMode: Live2DEarPoseMode = "neutral";
  private comboPose: ComboPose = createEmptyComboPose();
  private comboWeight = 0;

  private smoothVowels: VowelWeights = { a: 0, e: 0, i: 0, u: 0, o: 0 };

  constructor(
    manifest: RigManifest,
    meshBundle: StudioMeshBundle,
    initialSettings?: Partial<EngineSettings>,
    seed = 20261211,
  ) {
    this.manifest = manifest;
    this.meshes = compileMeshBundle(meshBundle);
    this.settings = { ...createDefaultSettings(), ...initialSettings };
    this.microLife = new MicroLifeController(seed);
    this.deformer = new NeekoMeshDeformer(manifest, this.meshes);
  }

  triggerGesture(id: GestureId): void {
    const durations: Record<GestureId, number> = {
      blink: 0.21,
      nod: 0.72,
      shake: 0.85,
      earTwitch: 0.34,
      tailSwish: 1.65,
    };
    this.activeGestures = this.activeGestures.filter((g) => g.id !== id);
    this.activeGestures.push({ id, elapsed: 0, duration: durations[id] });
  }

  interruptTurn(newTurnId: number): void {
    if (newTurnId >= this.activeTurnId) {
      this.activeTurnId = newTurnId;
      this.params.mouthOpenY = 0;
      this.smoothVowels = { a: 0, e: 0, i: 0, u: 0, o: 0 };
    }
  }

  reset(): void {
    this.timeSec = 0;
    this.activeGestures = [];
    this.physics.reset();
    this.microLife.reset();
    this.exprWeights = { neutral: 1, happy: 0, surprised: 0, shy: 0 };
    this.channelWeights = createNeutralLive2DExpressionWeights();
    this.eyeVfx = "none";
    this.earMode = "neutral";
    this.comboPose = createEmptyComboPose();
    this.comboWeight = 0;
    this.smoothVowels = { a: 0, e: 0, i: 0, u: 0, o: 0 };
    for (const s of Object.values(this.springs)) {
      s.value = 0;
      s.velocity = 0;
    }
    this.params = {
      angleX: 0,
      angleY: 0,
      angleZ: 0,
      bodyX: 0,
      bodyY: 0,
      bodyZ: 0,
      eyeBallX: 0,
      eyeBallY: 0,
      eyeOpenR: 1,
      eyeOpenL: 1,
      eyeSmile: 0,
      browY: 0,
      mouthOpenY: 0,
      mouthForm: 0.2,
      breath: 0.5,
      tailWag: 0,
      armLiftR: 0,
      armLiftL: 0,
      handWaveR: 0,
      handWaveL: 0,
      armPoseWaveL: 0,
      armPosePeaceL: 0,
      armPoseKissR: 0,
      blush: 0,
      browTilt: 0,
      earDroop: 0,
      bodyLift: 0,
      squash: 0,
      armPoseHeart: 0,
    };
  }

  step(dt: number, signal: LiveSignalFrame): FrameSnapshot {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    this.timeSec += safeDt;

    const staleTurn = signal.turnId < this.activeTurnId;
    if (signal.turnId > this.activeTurnId) {
      this.activeTurnId = signal.turnId;
    }

    const targetChannels = signal.expressionTargets
      ? createZeroLive2DExpressionWeights()
      : expressionIdToLive2DWeights(signal.expression);
    if (signal.expressionTargets) {
      let sum = 0;
      for (const ch of LIVE2D_EXPRESSION_CHANNELS) {
        const raw = signal.expressionTargets[ch];
        if (typeof raw === "number" && Number.isFinite(raw)) {
          const v = clamp(raw, 0, 1);
          targetChannels[ch] = v;
          sum += v;
        }
      }
      if (sum < 1e-4) {
        targetChannels.neutral = 1;
      }
    }
    for (const ch of LIVE2D_EXPRESSION_CHANNELS) {
      const rate =
        ch === "blink" || ch === "blinkLeft" || ch === "blinkRight" ? 18.0 : 9.5;
      this.channelWeights[ch] = lerpExp(this.channelWeights[ch], targetChannels[ch], rate, safeDt);
    }
    this.eyeVfx = signal.eyeVfx ?? "none";
    this.earMode = signal.earMode ?? "neutral";

    if (signal.expressionTargets) {
      this.exprWeights.happy = this.channelWeights.happy;
      this.exprWeights.surprised = this.channelWeights.surprised;
      this.exprWeights.shy = clamp(
        Math.max(
          this.channelWeights.blush * (1 - this.channelWeights.happy * 0.5),
          this.channelWeights.pout * 0.65,
        ),
        0,
        1,
      );
      this.exprWeights.neutral = this.channelWeights.neutral;
    } else {
      const exprIds: ExpressionId[] = ["neutral", "happy", "surprised", "shy"];
      for (const eid of exprIds) {
        const target = signal.expression === eid ? 1 : 0;
        this.exprWeights[eid] = lerpExp(this.exprWeights[eid], target, 9.0, safeDt);
      }
    }

    const micro = this.microLife.step(
      safeDt,
      this.settings.autoIdle,
      this.settings.autoBlink,
      this.exprWeights.happy > 0.3,
    );

    const comboDef = getComboExpression(signal.comboExpression);
    const targetCombo = comboDef ?? createEmptyComboPose();
    for (const key of Object.keys(this.comboPose) as Array<keyof ComboPose>) {
      this.comboPose[key] = lerpExp(this.comboPose[key], targetCombo[key], 9.0, safeDt);
    }
    this.comboWeight = lerpExp(this.comboWeight, comboDef ? 1 : 0, 8.0, safeDt);
    const cp = this.comboPose;
    const cw = this.comboWeight;
    const tSec = this.timeSec;
    const fidget = cp.fidget * cw;
    const fidgetSway = Math.sin(tSec * 2.6) * fidget;
    const fidgetSway2 = Math.sin(tSec * 2.6 + 0.9) * fidget;
    const dartX = (Math.sin(tSec * 1.7) * 0.22 + Math.sin(tSec * 2.9 + 1.0) * 0.13) * cp.gazeDart * cw;
    const dartY = Math.sin(tSec * 2.3 + 0.5) * 0.09 * cp.gazeDart * cw;

    let gAngleX = 0;
    let gAngleY = 0;
    let gAngleZ = 0;
    let gBodyX = 0;
    let gBodyY = 0;
    let gBodyZ = 0;
    let gTail = 0;
    let gBlinkMul = 1;
    let gEarTwitch = 0;

    for (let i = this.activeGestures.length - 1; i >= 0; i--) {
      const g = this.activeGestures[i];
      if (!g) continue;
      g.elapsed += safeDt;
      if (g.elapsed >= g.duration) {
        this.activeGestures.splice(i, 1);
        continue;
      }
      const u = g.elapsed / g.duration;
      const env = Math.sin(u * Math.PI);
      if (g.id === "blink") {
        gBlinkMul = Math.min(gBlinkMul, 1.0 - Math.pow(env, 1.4));
      } else if (g.id === "nod") {
        const wave = -Math.sin(u * Math.PI * 2.0) * env;
        gAngleY += wave * 18.0;
        gBodyY += wave * 4.5;
      } else if (g.id === "shake") {
        const wave = Math.sin(u * Math.PI * 3.0) * env;
        gAngleX += wave * 20.0;
        gAngleZ += -wave * 7.5;
        gBodyX += wave * 4.0;
        gBodyZ += -wave * 3.5;
      } else if (g.id === "earTwitch") {
        gEarTwitch += Math.sin(u * Math.PI * 2.0) * env * 1.35;
      } else if (g.id === "tailSwish") {
        // Two full resonant feline sweeps matching tail pendulum natural frequency
        gTail += Math.sin(u * Math.PI * 4.0) * env * 1.35;
      }
    }

    const combinedMicro =
      gEarTwitch !== 0
        ? {
            ...micro,
            earTwitchR: micro.earTwitchR + gEarTwitch,
            earTwitchL: micro.earTwitchL + gEarTwitch * 0.9,
          }
        : micro;

    const ov = signal.overrides;
    const gazeScale = this.settings.gazeFollow ? 1 : 0;
    const px = clamp(signal.pointerX * gazeScale, -1, 1);
    const py = clamp(signal.pointerY * gazeScale, -1, 1);

    const targetAngleX =
      ov.angleX ?? clamp(px * 27.0 + micro.idleAngleX + gAngleX + cp.headYawDeg * cw + fidgetSway * 2.0, -32, 32);
    const targetAngleY =
      ov.angleY ?? clamp(py * 22.0 + micro.idleAngleY + gAngleY + (cp.headPitchDeg + fidgetSway * 1.8) * cw, -32, 32);
    const targetAngleZ =
      ov.angleZ ??
      clamp(
        px * -11.5 + py * px * -4.5 + micro.idleAngleZ + gAngleZ + (cp.headRollDeg + fidgetSway2 * 3.4) * cw,
        -32,
        32,
      );

    // Lively upper-body follow-through coupled to pointer & idle weight shift
    const targetBodyX = ov.bodyX ?? clamp(px * 9.0 + micro.idleBodyX + gBodyX, -10, 10);
    const targetBodyY = ov.bodyY ?? clamp(py * 6.5 + micro.idleBodyY + gBodyY + cp.bodyPitchDeg * cw, -10, 10);
    const targetBodyZ =
      ov.bodyZ ?? clamp(px * -7.2 + micro.idleBodyZ + gBodyZ + (cp.bodyRollDeg + fidgetSway * 2.2) * cw, -10, 10);

    const targetEyeX = ov.eyeBallX ?? clamp(px * 0.92 + micro.saccadeX + cp.gazeX * cw + dartX, -1, 1);
    const targetEyeY = ov.eyeBallY ?? clamp(py * 0.85 + micro.saccadeY + cp.gazeY * cw + dartY, -1, 1);

    const ch = this.channelWeights;
    const channelBlinkBoth = 1 - clamp(ch.blink, 0, 1);
    const channelBlinkR = 1 - clamp(ch.blinkRight, 0, 1);
    const channelBlinkL = 1 - clamp(Math.max(ch.blinkLeft, ch.WinkTongue), 0, 1);
    const comboEyeOpen = 1 + (cp.eyeOpen - 1) * cw;
    const comboWinkR = clamp(cp.winkR * cw, 0, 1);
    const comboWinkL = clamp(cp.winkL * cw, 0, 1);
    const targetEyeOpenR =
      ov.eyeOpenR ??
      clamp(micro.blinkOpenR * gBlinkMul * channelBlinkBoth * channelBlinkR * comboEyeOpen * (1 - comboWinkR), 0, 1.2);
    const targetEyeOpenL =
      ov.eyeOpenL ??
      clamp(micro.blinkOpenL * gBlinkMul * channelBlinkBoth * channelBlinkL * comboEyeOpen * (1 - comboWinkL), 0, 1.2);
    const targetEyeSmile =
      ov.eyeSmile ??
      clamp(
        Math.max(this.exprWeights.happy, ch.CatSmile * 0.7, ch.relaxed * 0.35, ch.smirk * 0.25) + cp.eyeSmile * cw,
        0,
        1,
      );
    const targetBrowY =
      ov.browY ??
      clamp(
        py * 0.3 +
          ch.surprised * 0.45 +
          ch.happy * 0.15 -
          ch.angry * 0.5 -
          ch.sad * 0.25 -
          ch.EyeSquint * 0.2 +
          cp.browY * cw,
        -1,
        1,
      );

    const lipGain = clamp(this.settings.lipSyncGain, 0.4, 1.8);
    const rawSpeechOpen = signal.speaking ? clamp(signal.mouthOpenY * lipGain, 0, 1) : 0;
    let targetMouthOpen = staleTurn ? 0 : (ov.mouthOpenY ?? rawSpeechOpen);
    if (!staleTurn && ov.mouthOpenY === undefined && rawSpeechOpen < 0.04) {
      targetMouthOpen = Math.max(targetMouthOpen, cp.mouthOpen * cw);
    }
    const smileBias = clamp(this.settings.smileBaseline, -0.5, 0.5);
    const targetMouthForm = staleTurn
      ? clamp(0.2 + smileBias * 0.5, -1, 1)
      : (ov.mouthForm ?? clamp(signal.mouthForm + smileBias * 0.4 + (cp.mouthForm - 0.2) * cw, -1, 1));
    const happyTailEnergy = Math.max(this.exprWeights.happy, ch.CatSmile * 0.8, ch.WinkTongue * 0.65);
    const angryTailFlick = ch.angry * 0.55 * Math.sin(this.timeSec * 7.5);
    const targetTailWag =
      ov.tailWag ??
      clamp(
        micro.idleTailWag * (1 - ch.sad * 0.45) +
          happyTailEnergy * 0.45 * Math.sin(this.timeSec * 4.5) +
          angryTailFlick +
          gTail +
          cp.tailWag * cw * (0.45 + 0.55 * Math.sin(tSec * 4.2 + 0.5)),
        -1.4,
        1.4,
      );

    this.params.angleX = stepCriticalSpring(this.springs.angleX, targetAngleX, 9.8, safeDt);
    this.params.angleY = stepCriticalSpring(this.springs.angleY, targetAngleY, 9.8, safeDt);
    this.params.angleZ = stepCriticalSpring(this.springs.angleZ, targetAngleZ, 8.8, safeDt);
    this.params.bodyX = stepCriticalSpring(this.springs.bodyX, targetBodyX, 6.5, safeDt);
    this.params.bodyY = stepCriticalSpring(this.springs.bodyY, targetBodyY, 6.5, safeDt);
    this.params.bodyZ = stepCriticalSpring(this.springs.bodyZ, targetBodyZ, 6.2, safeDt);
    this.params.eyeBallX = stepCriticalSpring(this.springs.eyeBallX, targetEyeX, 22.0, safeDt);
    this.params.eyeBallY = stepCriticalSpring(this.springs.eyeBallY, targetEyeY, 22.0, safeDt);

    this.params.eyeOpenR = ov.eyeOpenR !== undefined ? ov.eyeOpenR : targetEyeOpenR;
    this.params.eyeOpenL = ov.eyeOpenL !== undefined ? ov.eyeOpenL : targetEyeOpenL;
    this.params.eyeSmile = lerpExp(this.params.eyeSmile, targetEyeSmile, 10.0, safeDt);
    this.params.browY = lerpExp(this.params.browY, targetBrowY, 10.0, safeDt);

    const clampedMouthTarget = clamp(targetMouthOpen, 0, 1);
    const mouthRate = clampedMouthTarget > this.params.mouthOpenY ? 26.0 : 14.0;
    this.params.mouthOpenY = lerpExp(this.params.mouthOpenY, clampedMouthTarget, mouthRate, safeDt);
    this.params.mouthForm = lerpExp(this.params.mouthForm, clamp(targetMouthForm, -1, 1), 12.0, safeDt);
    const breathAmp = 1 + (cp.breathAmp - 1) * cw;
    this.params.breath = ov.breath ?? clamp(0.5 + (micro.breath - 0.5) * breathAmp, 0, 1);
    this.params.tailWag = lerpExp(this.params.tailWag, targetTailWag, 12.0, safeDt);
    this.params.armLiftR = lerpExp(this.params.armLiftR, clamp(ov.armLiftR ?? 0, 0, 1), 10.5, safeDt);
    this.params.armLiftL = lerpExp(this.params.armLiftL, clamp(ov.armLiftL ?? 0, 0, 1), 10.5, safeDt);
    this.params.handWaveR = lerpExp(this.params.handWaveR, clamp(ov.handWaveR ?? 0, -1, 1), 15.0, safeDt);
    this.params.handWaveL = lerpExp(this.params.handWaveL, clamp(ov.handWaveL ?? 0, -1, 1), 15.0, safeDt);
    this.params.armPoseWaveL = lerpExp(this.params.armPoseWaveL, clamp(ov.armPoseWaveL ?? 0, 0, 1), 14.0, safeDt);
    this.params.armPosePeaceL = lerpExp(this.params.armPosePeaceL, clamp(ov.armPosePeaceL ?? 0, 0, 1), 14.0, safeDt);
    this.params.armPoseKissR = lerpExp(this.params.armPoseKissR, clamp(ov.armPoseKissR ?? 0, 0, 1), 14.0, safeDt);
    this.params.blush = lerpExp(this.params.blush ?? 0, clamp(cp.blush * cw + (ov.blush ?? 0), 0, 1), 8.0, safeDt);
    this.params.browTilt = lerpExp(
      this.params.browTilt ?? 0,
      clamp(cp.browTilt * cw + (ov.browTilt ?? 0), -1, 1),
      10.0,
      safeDt,
    );
    this.params.earDroop = lerpExp(
      this.params.earDroop ?? 0,
      clamp(cp.earDroop * cw + (ov.earDroop ?? 0), -1, 1),
      8.0,
      safeDt,
    );
    this.params.bodyLift = lerpExp(this.params.bodyLift ?? 0, ov.bodyLift ?? 0, 34.0, safeDt);
    this.params.squash = lerpExp(this.params.squash ?? 0, clamp(ov.squash ?? 0, -1, 1), 30.0, safeDt);
    this.params.armPoseHeart = lerpExp(this.params.armPoseHeart ?? 0, clamp(ov.armPoseHeart ?? 0, 0, 1), 11.0, safeDt);

    const vIn = staleTurn ? { a: 0, e: 0, i: 0, u: 0, o: 0 } : signal.vowels;
    this.smoothVowels.a = lerpExp(this.smoothVowels.a, vIn.a, 15.0, safeDt);
    this.smoothVowels.e = lerpExp(this.smoothVowels.e, vIn.e, 15.0, safeDt);
    this.smoothVowels.i = lerpExp(this.smoothVowels.i, vIn.i, 15.0, safeDt);
    this.smoothVowels.u = lerpExp(this.smoothVowels.u, vIn.u, 15.0, safeDt);
    this.smoothVowels.o = lerpExp(this.smoothVowels.o, vIn.o, 15.0, safeDt);

    const physMap = this.physics.step(
      safeDt,
      this.params,
      this.settings.physicsStrength,
      signal.impulseX,
      signal.impulseY,
      {
        hair: this.settings.physicsHairScale,
        cloth: this.settings.physicsClothScale,
        acc: this.settings.physicsAccScale,
      },
    );

    const mouthPose = solveMouthPose(
      this.params.mouthOpenY,
      this.params.mouthForm,
      this.smoothVowels,
      this.exprWeights,
      !staleTurn && signal.speaking,
      this.channelWeights,
    );

    const parts = this.deformer.deformAll(
      this.params,
      physMap,
      mouthPose,
      this.exprWeights,
      combinedMicro,
      this.settings,
      this.timeSec,
      this.channelWeights,
      this.eyeVfx,
      this.earMode,
    );

    const skirtInnerPhy = physMap["skirt_inner"];

    return {
      timeSec: this.timeSec,
      turnId: this.activeTurnId,
      params: { ...this.params },
      expressionWeights: { ...this.exprWeights },
      expressionChannels: { ...this.channelWeights },
      eyeVfx: this.eyeVfx,
      earMode: this.earMode,
      vowels: { ...this.smoothVowels },
      parts,
      holoUniforms: {
        enabled: this.settings.holoEnabled,
        strength: this.settings.holoStrength,
        viewAngleX: this.params.angleX / 30 + this.params.bodyX / 15,
        viewAngleY: this.params.angleY / 30 + this.params.bodyY / 15,
        skirtPhase: skirtInnerPhy ? skirtInnerPhy.seg[0] * 0.6 + skirtInnerPhy.seg[1] * 0.4 : 0,
        timeSec: this.timeSec,
      },
      shadingUniforms: {
        enabled: this.settings.depthShadingEnabled,
        strength: this.settings.depthShadingStrength,
        yaw: clamp(this.params.angleX / 30, -1, 1),
        pitch: clamp(this.params.angleY / 30, -1, 1),
      },
    };
  }
}
