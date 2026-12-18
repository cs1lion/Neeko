/**
 * v3.5 综合组合表情（29 个）——「表情是一种综合表现」
 *
 * 每个表情不是单一的眼/嘴参数，而是多通道协同：
 *   腮红 blush · 眉形 browY/browTilt · 眼睛 eyeOpen/eyeSmile/wink ·
 *   嘴型 mouthForm/mouthOpen · 头部姿态 headPitch/Yaw/Roll（低头、歪头、抬头）·
 *   身体 bodyPitch/Roll · 眼神 gazeX/gazeY + gazeDart（躲闪、游移）·
 *   猫耳 earDroop · 尾巴 tailWag · 情绪微晃 fidget · 呼吸幅度 breathAmp
 *
 * 例：害羞 = 脸红(blush≈0.95) + 微微低头(headPitch≈-8°) + 眼神躲闪(gaze 偏开 + 游移)
 *           + 八字眉 + 身体小幅扭捏，而不是把眼睛眯起来。
 *
 * id 与 5188 操作台的 expressions_manifest 对齐，方便 2D/3D 对照。
 */

export interface ComboExpressionDef {
  id: string;
  /** 中文标签（与 5188 操作台一致） */
  label: string;
  /** 眼睛睁开目标（0..1.2，1=正常，>1 瞪大，0 闭眼）；单眼 wink 另用 winkL/winkR */
  eyeOpen: number;
  /** 弯月笑眼 / 下眼睑上扬 0..1（≥0.62 时进入手绘弯月笑眼） */
  eyeSmile: number;
  /** 单眼 wink 力度 0..1（1=该眼闭成弯月） */
  winkL: number;
  winkR: number;
  /** 眉毛整体高低：+ 抬 - 压（-1..1） */
  browY: number;
  /** 眉形情绪：+ 凶/认真（内低外高），- 委屈/八字（内高外低）(-1..1) */
  browTilt: number;
  /** 嘴型：-1 嘟嘴 ~ +1 微笑 */
  mouthForm: number;
  /** 静态张嘴幅度 0..1（惊讶 O、打哈欠、叹气等；说话口型优先） */
  mouthOpen: number;
  /** 腮红 0..1 */
  blush: number;
  /** 头部姿态偏移（度） */
  headPitchDeg: number; // + 抬头 / - 低头
  headYawDeg: number; // + 转向画面右
  headRollDeg: number; // + 向画面右歪头
  /** 身体姿态偏移（度） */
  bodyPitchDeg: number;
  bodyRollDeg: number;
  /** 眼神偏移（-1..1；x>0 看画面右，y>0 看上方） */
  gazeX: number;
  gazeY: number;
  /** 眼神游移（躲闪）幅度 0..1：缓慢左右漂移 */
  gazeDart: number;
  /** 猫耳：+ 下垂（委屈/困） - 竖起（警觉/好奇） */
  earDroop: number;
  /** 尾巴情绪摆动幅度（-1..1） */
  tailWag: number;
  /** 情绪微晃幅度 0..1（害羞扭捏 / 打瞌睡点头的小幅律动） */
  fidget: number;
  /** 呼吸幅度倍数（0.5..1.4，叹气/困倦更深） */
  breathAmp: number;
}

export type ComboPose = Omit<ComboExpressionDef, "id" | "label">;

export function createEmptyComboPose(): ComboPose {
  return {
    eyeOpen: 1,
    eyeSmile: 0,
    winkL: 0,
    winkR: 0,
    browY: 0,
    browTilt: 0,
    mouthForm: 0.2,
    mouthOpen: 0,
    blush: 0,
    headPitchDeg: 0,
    headYawDeg: 0,
    headRollDeg: 0,
    bodyPitchDeg: 0,
    bodyRollDeg: 0,
    gazeX: 0,
    gazeY: 0,
    gazeDart: 0,
    earDroop: 0,
    tailWag: 0,
    fidget: 0,
    breathAmp: 1,
  };
}

type PartialDef = Partial<ComboPose> & { id: string; label: string };

function def(p: PartialDef): ComboExpressionDef {
  return { ...createEmptyComboPose(), ...p };
}

export const COMBO_EXPRESSIONS: ComboExpressionDef[] = [
  // ---------------- 开心 / 温柔 ----------------
  def({
    id: "joy_soft", label: "开心·浅笑",
    eyeOpen: 0.96, eyeSmile: 0.26, browY: 0.28, browTilt: -0.04,
    mouthForm: 0.58, mouthOpen: 0.07, blush: 0.28,
    headPitchDeg: 2, headRollDeg: 3.5, gazeY: 0.05, tailWag: 0.35, breathAmp: 1.0,
  }),
  def({
    id: "smile_gentle", label: "温柔微笑",
    eyeOpen: 0.9, eyeSmile: 0.34, browY: 0.16, browTilt: -0.1,
    mouthForm: 0.5, blush: 0.18,
    headPitchDeg: -0.5, headRollDeg: 7, headYawDeg: -2, gazeX: -0.08, gazeY: -0.04,
    tailWag: 0.16, breathAmp: 0.85,
  }),
  def({
    id: "greet_smile", label: "招呼·灿烂笑",
    eyeOpen: 0.95, eyeSmile: 0.86, browY: 0.5, browTilt: 0.0,
    mouthForm: 0.78, mouthOpen: 0.36, blush: 0.4,
    headPitchDeg: 4, headRollDeg: 6, headYawDeg: 3, bodyRollDeg: 2,
    tailWag: 0.85, fidget: 0.22, breathAmp: 1.05,
  }),
  // ---------------- 害羞系（综合表现：脸红 + 低头 + 眼神躲闪） ----------------
  def({
    id: "shy", label: "害羞",
    eyeOpen: 0.86, eyeSmile: 0.1, browY: 0.08, browTilt: -0.55,
    mouthForm: 0.06, mouthOpen: 0.05, blush: 0.98,
    headPitchDeg: -8, headRollDeg: 7, headYawDeg: -5, bodyRollDeg: 2.2,
    gazeX: -0.6, gazeY: -0.3, gazeDart: 0.55,
    earDroop: 0.4, tailWag: 0.15, fidget: 0.7, breathAmp: 0.82,
  }),
  def({
    id: "shy_happy", label: "害羞笑",
    eyeOpen: 0.9, eyeSmile: 0.36, browY: 0.2, browTilt: -0.42,
    mouthForm: 0.55, mouthOpen: 0.14, blush: 0.88,
    headPitchDeg: -5, headRollDeg: 8, headYawDeg: -4, bodyRollDeg: 2.4,
    gazeX: -0.42, gazeY: -0.18, gazeDart: 0.42,
    earDroop: 0.25, tailWag: 0.42, fidget: 0.55, breathAmp: 0.95,
  }),
  def({
    id: "embarrassed", label: "窘迫",
    eyeOpen: 0.84, eyeSmile: 0.06, browY: -0.04, browTilt: -0.68,
    mouthForm: -0.34, mouthOpen: 0.1, blush: 0.92,
    headPitchDeg: -10, headRollDeg: -6, headYawDeg: 4, bodyRollDeg: -1.8,
    gazeX: 0.55, gazeY: -0.35, gazeDart: 0.78,
    earDroop: 0.52, tailWag: -0.1, fidget: 0.45, breathAmp: 0.72,
  }),
  // ---------------- 生气 / 闹别扭 ----------------
  def({
    id: "pout", label: "鼓嘴",
    eyeOpen: 0.86, eyeSmile: 0, browY: -0.08, browTilt: 0.36,
    mouthForm: -0.82, mouthOpen: 0.07, blush: 0.36,
    headPitchDeg: -3, headRollDeg: -6, headYawDeg: -4,
    gazeX: -0.22, gazeDart: 0.18, earDroop: 0.3, tailWag: -0.16, fidget: 0.2,
  }),
  def({
    id: "sulk", label: "闹别扭",
    eyeOpen: 0.8, eyeSmile: 0, browY: -0.12, browTilt: -0.24,
    mouthForm: -0.62, blush: 0.3,
    headPitchDeg: -6, headYawDeg: 10, headRollDeg: -5, bodyRollDeg: -1.5,
    gazeX: 0.5, gazeY: -0.2, gazeDart: 0.34,
    earDroop: 0.46, tailWag: -0.22, fidget: 0.25, breathAmp: 0.85,
  }),
  def({
    id: "annoyed", label: "不耐烦",
    eyeOpen: 0.78, eyeSmile: 0, browY: -0.1, browTilt: 0.78,
    mouthForm: -0.48, blush: 0.06,
    headPitchDeg: -2, headYawDeg: 6, headRollDeg: -3,
    gazeX: 0.24, gazeDart: 0.1, earDroop: 0.14, tailWag: -0.44, fidget: 0.14,
  }),
  // ---------------- 难过 / 担心 ----------------
  def({
    id: "sad_soft", label: "低落",
    eyeOpen: 0.8, eyeSmile: 0, browY: -0.24, browTilt: -0.72,
    mouthForm: -0.36, blush: 0.06,
    headPitchDeg: -9, headRollDeg: -5, gazeY: -0.5, gazeDart: 0.14,
    earDroop: 0.74, tailWag: -0.25, breathAmp: 0.66,
  }),
  def({
    id: "sad_teary", label: "含泪欲泣",
    eyeOpen: 0.9, eyeSmile: 0, browY: -0.08, browTilt: -0.86,
    mouthForm: -0.46, mouthOpen: 0.13, blush: 0.38,
    headPitchDeg: -7, headRollDeg: -4, gazeY: -0.36, gazeX: 0.08, gazeDart: 0.3,
    earDroop: 0.86, tailWag: -0.2, fidget: 0.24, breathAmp: 0.56,
  }),
  def({
    id: "worried", label: "担心",
    eyeOpen: 0.9, eyeSmile: 0, browY: 0.06, browTilt: -0.68,
    mouthForm: -0.26, blush: 0.06,
    headPitchDeg: -4, headRollDeg: 5, headYawDeg: -3,
    gazeX: 0.14, gazeY: -0.18, gazeDart: 0.3,
    earDroop: 0.52, tailWag: -0.14, fidget: 0.16, breathAmp: 0.85,
  }),
  // ---------------- 惊讶 / 好奇 / 困惑 ----------------
  def({
    id: "surprised_joy", label: "惊喜",
    eyeOpen: 1.14, eyeSmile: 0.34, browY: 0.7, browTilt: -0.08,
    mouthForm: 0.55, mouthOpen: 0.46, blush: 0.46,
    headPitchDeg: 5, headRollDeg: 5, bodyRollDeg: 1.5,
    gazeY: 0.1, earDroop: -0.18, tailWag: 0.9, fidget: 0.36, breathAmp: 0.92,
  }),
  def({
    id: "curious", label: "好奇",
    eyeOpen: 1.08, eyeSmile: 0.14, browY: 0.5, browTilt: -0.14,
    mouthForm: 0.18, mouthOpen: 0.13, blush: 0.12,
    headPitchDeg: 4, headRollDeg: 12, headYawDeg: 4,
    gazeX: 0.16, gazeY: 0.12, gazeDart: 0.26,
    earDroop: -0.12, tailWag: 0.36, fidget: 0.22,
  }),
  def({
    id: "confused", label: "困惑",
    eyeOpen: 0.94, eyeSmile: 0, browY: 0.18, browTilt: -0.38,
    mouthForm: -0.18, mouthOpen: 0.08, blush: 0.06,
    headPitchDeg: 2, headRollDeg: -12, headYawDeg: -5,
    gazeX: -0.24, gazeY: 0.16, gazeDart: 0.44,
    earDroop: 0.2, tailWag: -0.1, fidget: 0.16,
  }),
  def({
    id: "thinking", label: "思考",
    eyeOpen: 0.88, eyeSmile: 0, browY: 0.1, browTilt: -0.28,
    mouthForm: -0.22, mouthOpen: 0.14, blush: 0.02,
    headPitchDeg: 3, headRollDeg: 8, headYawDeg: 7,
    gazeX: 0.5, gazeY: 0.58, gazeDart: 0.2,
    earDroop: 0.08, tailWag: -0.1, fidget: 0.14, breathAmp: 0.72,
  }),
  // ---------------- 困倦 ----------------
  def({
    id: "sleepy", label: "困倦",
    eyeOpen: 0.52, eyeSmile: 0, browY: -0.14, browTilt: -0.22,
    mouthForm: -0.04, mouthOpen: 0.2, blush: 0.14,
    headPitchDeg: -6, headRollDeg: 8, headYawDeg: 2,
    gazeY: -0.34, gazeDart: 0.14,
    earDroop: 0.56, tailWag: -0.1, fidget: 0.2, breathAmp: 1.12,
  }),
  def({
    id: "dozing", label: "打瞌睡",
    eyeOpen: 0.06, eyeSmile: 0, browY: -0.1, browTilt: -0.16,
    mouthForm: -0.1, mouthOpen: 0.26, blush: 0.16,
    headPitchDeg: -13, headRollDeg: 14, headYawDeg: 3,
    gazeY: -0.3, earDroop: 0.66, fidget: 0.65, breathAmp: 1.28,
  }),
  def({
    id: "sigh", label: "叹气",
    eyeOpen: 0.56, eyeSmile: 0, browY: -0.1, browTilt: -0.4,
    mouthForm: -0.14, mouthOpen: 0.28, blush: 0.02,
    headPitchDeg: -5, headRollDeg: -4, gazeY: -0.24, gazeX: 0.06,
    earDroop: 0.46, tailWag: -0.06, fidget: 0.1, breathAmp: 1.3,
  }),
  // ---------------- 得意系 ----------------
  def({
    id: "smug", label: "得意",
    eyeOpen: 0.82, eyeSmile: 0.28, browY: 0.36, browTilt: 0.16,
    mouthForm: 0.7, mouthOpen: 0.04, blush: 0.18,
    headPitchDeg: 7, headRollDeg: -6, headYawDeg: -4, bodyPitchDeg: 2.5,
    gazeY: 0.24, gazeX: -0.1, earDroop: -0.16, tailWag: 0.6, fidget: 0.3,
  }),
  def({
    id: "smirk", label: "坏笑",
    eyeOpen: 0.84, eyeSmile: 0.32, browY: 0.24, browTilt: 0.42,
    mouthForm: 0.62, blush: 0.06,
    headPitchDeg: 2, headRollDeg: -8, headYawDeg: 3,
    gazeX: 0.2, gazeY: 0.06, earDroop: -0.04, tailWag: 0.42, fidget: 0.2,
  }),
  def({
    id: "tease_wink", label: "狡黠眨眼",
    winkR: 1, eyeSmile: 0.4, browY: 0.36, browTilt: 0.14,
    mouthForm: 0.62, mouthOpen: 0.12, blush: 0.28,
    headPitchDeg: 2, headRollDeg: 8, headYawDeg: -3, gazeX: -0.06,
    earDroop: -0.12, tailWag: 0.52, fidget: 0.26,
  }),
  def({
    id: "wink_l", label: "左眼wink",
    winkL: 1, eyeSmile: 0.3, browY: 0.3, browTilt: 0.0,
    mouthForm: 0.64, mouthOpen: 0.12, blush: 0.26,
    headPitchDeg: 2, headRollDeg: -8, earDroop: -0.06, tailWag: 0.48, fidget: 0.22,
  }),
  def({
    id: "wink_r", label: "右眼wink",
    winkR: 1, eyeSmile: 0.3, browY: 0.3, browTilt: 0.0,
    mouthForm: 0.64, mouthOpen: 0.12, blush: 0.26,
    headPitchDeg: 2, headRollDeg: 8, earDroop: -0.06, tailWag: 0.48, fidget: 0.22,
  }),
  // ---------------- 安静 / 赌气 / 安心 / 骄傲 / 慌张 ----------------
  def({
    id: "listening", label: "倾听",
    eyeOpen: 1.02, eyeSmile: 0.16, browY: 0.22, browTilt: -0.1,
    mouthForm: 0.3, blush: 0.12,
    headPitchDeg: 3, headRollDeg: 9, headYawDeg: 6, bodyPitchDeg: 2,
    gazeX: 0.1, gazeY: 0.12, earDroop: -0.24, tailWag: 0.26, fidget: 0.14,
  }),
  def({
    id: "huff", label: "赌气",
    eyeOpen: 0.82, eyeSmile: 0, browY: 0.04, browTilt: 0.3,
    mouthForm: -0.55, mouthOpen: 0.06, blush: 0.42,
    headPitchDeg: -3, headRollDeg: -8, headYawDeg: 12, bodyRollDeg: -1.5,
    gazeX: 0.58, gazeDart: 0.3, earDroop: 0.36, tailWag: -0.36, fidget: 0.3,
  }),
  def({
    id: "relieved", label: "安心",
    eyeOpen: 0.74, eyeSmile: 0.26, browY: 0.1, browTilt: -0.3,
    mouthForm: 0.4, mouthOpen: 0.16, blush: 0.22,
    headPitchDeg: -2, headRollDeg: 4, gazeY: -0.1,
    earDroop: 0.2, tailWag: 0.2, fidget: 0.1, breathAmp: 1.22,
  }),
  def({
    id: "proud", label: "骄傲",
    eyeOpen: 0.9, eyeSmile: 0.46, browY: 0.46, browTilt: 0.06,
    mouthForm: 0.68, mouthOpen: 0.2, blush: 0.28,
    headPitchDeg: 6, headRollDeg: -5, bodyPitchDeg: 3,
    gazeY: 0.16, earDroop: -0.14, tailWag: 0.7, fidget: 0.3,
  }),
  def({
    id: "panic", label: "慌张",
    eyeOpen: 1.16, eyeSmile: 0, browY: 0.34, browTilt: -0.55,
    mouthForm: -0.3, mouthOpen: 0.34, blush: 0.16,
    headPitchDeg: 3, headRollDeg: -4, headYawDeg: -3, bodyRollDeg: -1.5,
    gazeX: -0.3, gazeY: 0.06, gazeDart: 0.95,
    earDroop: 0.24, tailWag: -0.42, fidget: 0.6, breathAmp: 1.15,
  }),
];

export const COMBO_BY_ID: Record<string, ComboExpressionDef> = Object.fromEntries(
  COMBO_EXPRESSIONS.map((c) => [c.id, c]),
);

export function getComboExpression(id: string | null | undefined): ComboExpressionDef | null {
  if (!id) return null;
  return COMBO_BY_ID[id] ?? null;
}