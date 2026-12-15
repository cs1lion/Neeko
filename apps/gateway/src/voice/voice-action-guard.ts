import fsSync from 'node:fs';
import path from 'node:path';
import {
  EAR_DIRECTIVE_TOKENS,
  type CoSpeechBeatMode,
  type EarDirectiveToken,
  type PostureConstraint,
  type SegmentFitPolicy,
  type SkeletalChannel,
  type StructuredVoiceDirectivePayload,
  type VoiceBodyOutfit,
  type VoiceBodyState,
  type VoiceDirectivePayload,
} from '@neeko/protocol';

export interface CapabilityAnimationSlot {
  readonly url?: string;
  readonly loop?: boolean;
  readonly durationSec?: number;
  readonly channels?: readonly SkeletalChannel[];
  readonly postureConstraint?: PostureConstraint;
  readonly priority?: number;
  readonly interruptible?: boolean;
  readonly triggerContext?: string;
  readonly recommendedExpressions?: readonly string[];
}

export interface NeekoCapabilitiesManifest {
  readonly version: string;
  readonly expressions: {
    readonly presets: readonly string[];
    readonly custom: Readonly<
      Record<string, { readonly description?: string; readonly mutuallyExclusiveWith?: readonly string[] }>
    >;
  };
  readonly outfitAndAccessories?: {
    readonly presets?: Readonly<Record<string, unknown>>;
  };
  readonly animations: {
    readonly slots: Readonly<Record<string, CapabilityAnimationSlot>>;
  };
  readonly choreographies: Readonly<
    Record<
      string,
      {
        readonly label?: string;
        readonly triggerContext?: string;
        readonly timeline?: ReadonlyArray<{
          readonly motion?: string;
          readonly outfitPreset?: string;
          readonly expressions?: Readonly<Record<string, number>>;
        }>;
      }
    >
  >;
}

export type GuardedVoiceDirectivePayload = VoiceDirectivePayload & StructuredVoiceDirectivePayload;

const CAPABILITIES_RELATIVE_PATH = 'models/neeko_capabilities.json';

/**
 * Candidate manifest paths in priority order: developer checkout (`public/`) first,
 * then the deployed static bundle (`dist/`, including the explicit
 * `NEEKO_CLIENT_DIST_DIR` root used by the all-in-one cloud deployment).
 */
export function defaultCapabilityCandidates(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const distDir = env.NEEKO_CLIENT_DIST_DIR?.trim();
  return [
    path.resolve(process.cwd(), 'apps/client/public', CAPABILITIES_RELATIVE_PATH),
    ...(distDir ? [path.join(distDir, CAPABILITIES_RELATIVE_PATH)] : []),
    path.resolve(process.cwd(), 'apps/client/dist', CAPABILITIES_RELATIVE_PATH),
    path.resolve(process.cwd(), '../apps/client/public', CAPABILITIES_RELATIVE_PATH),
    path.resolve(process.cwd(), '../client/public', CAPABILITIES_RELATIVE_PATH),
  ];
}

const STANDING_ONLY_MOTIONS = new Set(['walk', 'trip_recover', 'cheer_jump']);
const SIT_ONLY_MOTIONS = new Set(['sit_idle', 'typing_desk']);
const WORK_OUTFIT_ONLY_ITEMS = new Set(['trip_recover', 'flustered_intern', 'adjust_glasses']);
const EYE_VFX_SET = new Set(['star_eyes', 'dark_eyes', 'spiral_eyes']);
const HEAD_VFX_SET = new Set(['vfx_anger', 'vfx_question', 'vfx_bulb']);
const ALLOWED_EAR_SET = new Set<string>(EAR_DIRECTIVE_TOKENS);
const ALLOWED_GAZE_TOKENS = new Set(['camera', 'avoid', 'wander', 'point']);
const ALLOWED_FOLEY_CATEGORIES = new Set([
  'breath_inhale',
  'breath_exhale',
  'sigh_warm',
  'sigh_pout',
  'backchannel_uhhuh',
  'backchannel_curious',
  'backchannel_empathy',
  'thinking_hum',
  'work_mutter',
  'aha_found',
  'emotion_giggle',
  'emotion_gasp',
  'emotion_shy',
  'emotion_pout',
  'interrupted_oh',
  'off_duty_yawn',
  'off_duty_whisper',
]);

function isEyeChannelKey(key: string): boolean {
  if (EYE_VFX_SET.has(key)) return true;
  // Capability v2.4.0 adds EyeDilate/EyeShrink/EyeSquint/EyeCross as eye channels.
  return /^Eye[A-Z]/.test(key);
}

const MOOD_SYNONYMS: Readonly<Record<string, string>> = {
  joy: 'happy',
  cheerful: 'happy',
  excited: 'happy',
  smile: 'happy',
  shy: 'blush',
  embarrassed: 'blush',
  mad: 'angry',
  annoyed: 'angry',
  furious: 'angry',
  tsundere: 'pout',
  sulky: 'pout',
  grumpy: 'pout',
  calm: 'relaxed',
  chill: 'relaxed',
  cozy: 'relaxed',
  confused: 'surprised',
  curious: 'surprised',
  shocked: 'surprised',
  amazed: 'surprised',
  down: 'sad',
  upset: 'sad',
  smug: 'smirk',
  confident: 'smirk',
  teasing: 'smirk',
};

const VFX_SYNONYMS: Readonly<Record<string, string>> = {
  anger: 'vfx_anger',
  angry: 'vfx_anger',
  cross: 'vfx_anger',
  question: 'vfx_question',
  confused: 'vfx_question',
  bulb: 'vfx_bulb',
  idea: 'vfx_bulb',
  eureka: 'vfx_bulb',
};

const EYE_SYNONYMS: Readonly<Record<string, string>> = {
  star: 'star_eyes',
  stars: 'star_eyes',
  dark: 'dark_eyes',
  yandere: 'dark_eyes',
  spiral: 'spiral_eyes',
  dizzy: 'spiral_eyes',
  dilate: 'EyeDilate',
  dilated: 'EyeDilate',
  shrink: 'EyeShrink',
  shrunk: 'EyeShrink',
  squint: 'EyeSquint',
  eyesquint: 'EyeSquint',
  cross: 'EyeCross',
  eyecross: 'EyeCross',
  crossed: 'EyeCross',
};

const EAR_SYNONYMS: Readonly<Record<string, EarDirectiveToken>> = {
  flick: 'happy_flick',
  happy: 'happy_flick',
  focus: 'task_focus',
  quiver: 'airplane',
  flat: 'airplane',
  pout: 'airplane',
  anger: 'airplane',
  angry: 'airplane',
  sad: 'droop',
  dark: 'droop',
  alert: 'perk',
  surprise: 'perk',
  surprised: 'perk',
  shy: 'flutter',
  tearful: 'flutter',
  idle: 'neutral',
};

const BEAT_SYNONYMS: Readonly<Record<string, CoSpeechBeatMode>> = {
  off: 'off',
  false: 'off',
  none: 'off',
  '0': 'off',
  no: 'off',
  subtle: 'subtle',
  low: 'subtle',
  light: 'subtle',
  auto: 'auto',
  true: 'auto',
  on: 'auto',
  '1': 'auto',
  yes: 'auto',
  emphatic: 'emphatic',
  high: 'emphatic',
  strong: 'emphatic',
};

const COMBO_FALLBACK_MOOD: Readonly<Record<string, string>> = {
  tsundere_retort: 'pout',
  eureka_flash: 'happy',
  blank_out: 'surprised',
  flustered_intern: 'surprised',
  off_duty_ritual: 'relaxed',
};

export function loadNeekoCapabilities(explicitPath?: string): NeekoCapabilitiesManifest {
  const candidates = explicitPath
    ? [explicitPath, ...defaultCapabilityCandidates()]
    : defaultCapabilityCandidates();
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate)) {
        return JSON.parse(fsSync.readFileSync(candidate, 'utf8')) as NeekoCapabilitiesManifest;
      }
    } catch {
      // try next path
    }
  }
  throw new Error(
    `Unable to locate neeko_capabilities.json (searched: ${candidates.join(', ')})`,
  );
}

function slotHasAnyChannel(
  slot: CapabilityAnimationSlot,
  targets: readonly SkeletalChannel[],
): boolean {
  if (!slot.channels || slot.channels.length === 0) return true;
  for (const ch of targets) {
    if (slot.channels.includes(ch)) return true;
  }
  return false;
}

/**
 * Deterministic safety & consistency guard for avatar directives parsed from LLMs or fillers:
 * - Strict whitelist loaded from `neeko_capabilities.json` (plus safe synonym mapping).
 * - Multi-channel structured validation for `upper`, `leftArm`, `rightArm`, `lower`, `ear`, `beat`.
 * - Posture mutex: `sit` blocks standing motions (`walk`, `trip_recover`, `cheer_jump`, `flustered_intern`)
 *   while allowing compatible upper/arm channels (`adjust_glasses`, `thinking_chin`, `wave`) alongside `sit_idle` / `typing_desk`.
 * - Outfit mutex: `off_duty` blocks headband/apron motions (`trip_recover`, `flustered_intern`).
 * - Eye VFX mutex: `star_eyes` / `dark_eyes` / `spiral_eyes` keep only the first valid token.
 * - 3-turn combo cooldown: repeating a combo within 3 turns degrades cleanly to mood + light expression.
 */
export class VoiceActionGuard {
  private readonly capabilities: NeekoCapabilitiesManifest;
  private readonly allowedMoods: Set<string>;
  private readonly moodCanonicalByLower = new Map<string, string>();
  private readonly allowedHeadVfx: Set<string>;
  private readonly allowedEyeVfx: Set<string>;
  private readonly headVfxCanonicalByLower = new Map<string, string>();
  private readonly eyeCanonicalByLower = new Map<string, string>();
  private readonly mutexConflicts = new Map<string, Set<string>>();
  private readonly allowedMotions: Set<string>;
  private readonly allowedUpperMotions: Set<string>;
  private readonly allowedLeftArmMotions: Set<string>;
  private readonly allowedRightArmMotions: Set<string>;
  private readonly allowedLowerMotions: Set<string>;
  private readonly standingOnlyMotions = new Set<string>(STANDING_ONLY_MOTIONS);
  private readonly sitOnlyMotions = new Set<string>(SIT_ONLY_MOTIONS);
  private readonly allowedCombos: Set<string>;
  private readonly allowedOutfits: Set<VoiceBodyOutfit>;
  private readonly comboUsesStandingMotion = new Set<string>();
  private readonly comboCooldownTurns: number;
  private readonly recentComboWindow: Array<string | null> = [];

  constructor(
    options: {
      readonly capabilities?: NeekoCapabilitiesManifest;
      readonly capabilitiesPath?: string;
      readonly comboCooldownTurns?: number;
    } = {},
  ) {
    this.capabilities = options.capabilities ?? loadNeekoCapabilities(options.capabilitiesPath);
    this.comboCooldownTurns = options.comboCooldownTurns ?? 3;

    const customMap = this.capabilities.expressions.custom ?? {};
    const customKeys = Object.keys(customMap);
    this.allowedHeadVfx = new Set(customKeys.filter((k) => HEAD_VFX_SET.has(k)));
    this.allowedEyeVfx = new Set(customKeys.filter((k) => isEyeChannelKey(k)));

    for (const k of this.allowedHeadVfx) {
      this.headVfxCanonicalByLower.set(k.toLowerCase(), k);
    }
    for (const k of this.allowedEyeVfx) {
      this.eyeCanonicalByLower.set(k.toLowerCase(), k);
    }
    for (const [syn, canonical] of Object.entries(EYE_SYNONYMS)) {
      const actual = this.eyeCanonicalByLower.get(canonical.toLowerCase());
      if (actual) this.eyeCanonicalByLower.set(syn.toLowerCase(), actual);
    }

    // Build symmetric mutual-exclusion adjacency from capabilities `mutuallyExclusiveWith`.
    const customCanonicalByLower = new Map<string, string>();
    for (const k of customKeys) customCanonicalByLower.set(k.toLowerCase(), k);
    const addConflict = (a: string, b: string) => {
      if (!a || !b || a === b) return;
      let setA = this.mutexConflicts.get(a);
      if (!setA) {
        setA = new Set<string>();
        this.mutexConflicts.set(a, setA);
      }
      setA.add(b);
      let setB = this.mutexConflicts.get(b);
      if (!setB) {
        setB = new Set<string>();
        this.mutexConflicts.set(b, setB);
      }
      setB.add(a);
    };
    for (const [name, def] of Object.entries(customMap)) {
      const canonicalName = customCanonicalByLower.get(name.toLowerCase()) ?? name;
      for (const rawTarget of def.mutuallyExclusiveWith ?? []) {
        const trimmed = rawTarget.trim();
        if (!trimmed) continue;
        const canonicalTarget = customCanonicalByLower.get(trimmed.toLowerCase()) ?? trimmed;
        addConflict(canonicalName, canonicalTarget);
      }
    }

    const presetMoods = (this.capabilities.expressions.presets ?? []).filter(
      (p) => !['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight'].includes(p),
    );
    const customMoods = customKeys.filter(
      (k) => !this.allowedHeadVfx.has(k) && !this.allowedEyeVfx.has(k),
    );
    this.allowedMoods = new Set([...presetMoods, ...customMoods]);
    for (const m of this.allowedMoods) {
      this.moodCanonicalByLower.set(m.toLowerCase(), m);
    }

    const slots = this.capabilities.animations.slots ?? {};
    this.allowedMotions = new Set(Object.keys(slots));
    this.allowedUpperMotions = new Set<string>();
    this.allowedLeftArmMotions = new Set<string>();
    this.allowedRightArmMotions = new Set<string>();
    this.allowedLowerMotions = new Set<string>();

    for (const [slotName, slot] of Object.entries(slots)) {
      if (slot.postureConstraint === 'stand_only' && slotName !== 'idle') {
        this.standingOnlyMotions.add(slotName);
      } else if (slot.postureConstraint === 'sit_only') {
        this.sitOnlyMotions.add(slotName);
      }
      if (slotHasAnyChannel(slot, ['torsoSpine', 'leftArm', 'rightArm'])) {
        this.allowedUpperMotions.add(slotName);
      }
      if (slotHasAnyChannel(slot, ['leftArm'])) {
        this.allowedLeftArmMotions.add(slotName);
      }
      if (slotHasAnyChannel(slot, ['rightArm'])) {
        this.allowedRightArmMotions.add(slotName);
      }
      if (slotHasAnyChannel(slot, ['lowerBody'])) {
        this.allowedLowerMotions.add(slotName);
      }
    }

    this.allowedCombos = new Set(Object.keys(this.capabilities.choreographies ?? {}));
    this.allowedOutfits = new Set(['work', 'off_duty']);

    for (const [comboName, def] of Object.entries(this.capabilities.choreographies ?? {})) {
      const touchesStanding = (def.timeline ?? []).some(
        (step) => step.motion && this.standingOnlyMotions.has(step.motion),
      );
      if (touchesStanding) {
        this.comboUsesStandingMotion.add(comboName);
      }
    }
  }

  public resetCooldowns(): void {
    this.recentComboWindow.length = 0;
  }

  private filterMotionsForBodyState(
    pool: ReadonlySet<string>,
    bodyState: VoiceBodyState,
    options: { readonly allowSitStandOnlyLowerFallback?: boolean } = {},
  ): string[] {
    return [...pool].filter((m) => {
      if (bodyState.posture === 'sit') {
        if (this.standingOnlyMotions.has(m)) return false;
        if (!options.allowSitStandOnlyLowerFallback && m === 'idle') {
          const slot = this.capabilities.animations.slots[m];
          if (slot?.postureConstraint === 'stand_only') return false;
        }
      } else if (bodyState.posture === 'stand' && this.sitOnlyMotions.has(m)) {
        return false;
      }
      if (bodyState.outfit === 'off_duty' && WORK_OUTFIT_ONLY_ITEMS.has(m)) return false;
      return true;
    });
  }

  public buildCapabilitiesPromptBlock(bodyState: VoiceBodyState): string {
    const moods = [...this.allowedMoods].join('|');
    const headVfx = [...this.allowedHeadVfx].join('|');
    const eyeVfx = [...this.allowedEyeVfx].join('|');
    const motions = [...this.allowedMotions]
      .filter((m) => {
        if (bodyState.posture === 'sit' && (this.standingOnlyMotions.has(m) || m === 'idle')) return false;
        if (bodyState.posture === 'stand' && this.sitOnlyMotions.has(m)) return false;
        if (bodyState.outfit === 'off_duty' && WORK_OUTFIT_ONLY_ITEMS.has(m)) return false;
        return true;
      })
      .join('|');
    const upperMotions = this.filterMotionsForBodyState(this.allowedUpperMotions, bodyState).join('|');
    const leftArmMotions = this.filterMotionsForBodyState(this.allowedLeftArmMotions, bodyState).join('|');
    const rightArmMotions = this.filterMotionsForBodyState(this.allowedRightArmMotions, bodyState).join('|');
    const lowerMotions = this.filterMotionsForBodyState(this.allowedLowerMotions, bodyState).join('|');
    const ears = EAR_DIRECTIVE_TOKENS.join('|');
    const combos = [...this.allowedCombos]
      .filter((c) => {
        if (bodyState.posture === 'sit' && this.comboUsesStandingMotion.has(c)) {
          return false;
        }
        if (bodyState.outfit === 'off_duty' && WORK_OUTFIT_ONLY_ITEMS.has(c)) return false;
        return true;
      })
      .join('|');
    const constraints: string[] = [];
    if (bodyState.posture === 'sit') {
      constraints.push('坐姿禁walk/trip_recover/cheer_jump/flustered_intern');
    } else {
      constraints.push('站姿禁sit_idle/typing_desk');
    }
    if (bodyState.outfit === 'off_duty') {
      constraints.push('休闲装禁trip_recover/flustered_intern/adjust_glasses');
    }
    const constraint = constraints.join('；');

    return [
      `【3D控制头】posture=${bodyState.posture}, outfit=${bodyState.outfit}(${constraint})。`,
      `需演出变化时在句首输出<act .../>或分段编排<seg .../>（单回合最多3段），支持属性:mood/vfx/eye/motion/combo/outfit/upper/leftArm/rightArm/lower/ear/beat及对齐/声学属性fit[auto|fit_audio|hold|oneshot]、pause(100-600ms停顿)、voice/speed。例：<seg mood="blush" pause="160" motion="shy_fidget" foley="emotion_shy"/>等一下哦，<seg mood="CatSmile" eye="EyeDilate" motion="eureka_point" foley="emotion_giggle"/>我帮你想好了！`,
      `枚举:mood[${moods}] vfx[${headVfx}] eye[${eyeVfx}] motion[${motions}] upper[${upperMotions}] leftArm[${leftArmMotions}] rightArm[${rightArmMotions}] lower[${lowerMotions}] ear[${ears}] beat[off|subtle|auto|emphatic] combo[${combos}] outfit[work|off_duty]。禁自造属性。`,
    ].join('');
  }

  public guard(
    raw: Record<string, unknown> | GuardedVoiceDirectivePayload,
    bodyState: VoiceBodyState,
    options: { readonly recordCombo?: boolean } = {},
  ): GuardedVoiceDirectivePayload {
    return this.guardWithReport(raw, bodyState, options).directive;
  }

  public guardWithReport(
    raw: Record<string, unknown> | GuardedVoiceDirectivePayload,
    bodyState: VoiceBodyState,
    options: { readonly recordCombo?: boolean } = {},
  ): { readonly directive: GuardedVoiceDirectivePayload; readonly guardFlags: readonly string[] } {
    const guardFlags: string[] = [];
    const rawRec = raw as Record<string, unknown>;
    const readStr = (key: string): string | undefined => {
      const val = rawRec[key];
      return typeof val === 'string' && val.trim().length > 0 ? val.trim().toLowerCase() : undefined;
    };

    const rawMood = readStr('mood');
    const rawVfx = readStr('vfx');
    const rawEye = readStr('eye');
    const rawMotion = readStr('motion');
    const rawCombo = readStr('combo');
    const rawOutfit = readStr('outfit');
    const rawGaze = typeof rawRec.gaze === 'string' && rawRec.gaze.trim().length > 0 ? rawRec.gaze.trim() : undefined;
    let gaze = rawGaze && ALLOWED_GAZE_TOKENS.has(rawGaze.toLowerCase()) ? rawGaze.toLowerCase() : undefined;
    if (rawGaze && !gaze) {
      guardFlags.push('unknown_gaze_dropped');
    }
    const rawBlush = rawRec.blush === true || rawRec.blush === 'true';
    const rawQuietListen = rawRec.quietListen === true || rawRec.quietListen === 'true';

    const rawUpper = readStr('upper');
    const rawLeftArm = readStr('leftArm') ?? readStr('left_arm');
    const rawRightArm = readStr('rightArm') ?? readStr('right_arm');
    const rawLower = readStr('lower');
    const rawEar = readStr('ear');
    const rawFoleyCategory = readStr('foleyCategory') ?? readStr('foley_category');
    let foleyCategory =
      rawFoleyCategory && ALLOWED_FOLEY_CATEGORIES.has(rawFoleyCategory)
        ? rawFoleyCategory
        : undefined;
    if (rawFoleyCategory && !foleyCategory) {
      guardFlags.push('unknown_foley_dropped');
    }
    const rawBeat =
      typeof rawRec.beat === 'boolean'
        ? rawRec.beat
          ? 'auto'
          : 'off'
        : readStr('beat');

    let mood = this.resolveMood(rawMood);
    let blush = rawBlush || rawMood === 'blush' || mood === 'blush';
    const vfx = this.resolveHeadVfx(rawVfx);
    const eyeResult = this.resolveFirstEyeWithReport([rawEye, rawVfx, rawMood]);
    const eye = eyeResult.eye;
    if (eyeResult.deduped) {
      guardFlags.push('eye_vfx_mutex');
    }
    // Allow Eye* capabilities supplied through `mood` while preserving canonical case.
    if (mood === undefined && eye) {
      const rawMoodEye = rawMood ? this.resolveEyeToken(rawMood) : undefined;
      if (rawMoodEye && rawMoodEye === eye) {
        mood = eye;
      }
    }
    let motion = rawMotion && this.allowedMotions.has(rawMotion) ? rawMotion : undefined;
    if (rawMotion && !motion) {
      guardFlags.push('unknown_motion_dropped');
    }
    let combo = rawCombo && this.allowedCombos.has(rawCombo) ? rawCombo : undefined;
    if (rawCombo && !combo) {
      guardFlags.push('unknown_combo_dropped');
    }
    const outfit =
      rawOutfit && this.allowedOutfits.has(rawOutfit as VoiceBodyOutfit)
        ? (rawOutfit as VoiceBodyOutfit)
        : undefined;

    let upper = rawUpper && this.allowedUpperMotions.has(rawUpper) ? rawUpper : undefined;
    if (rawUpper && !upper) {
      guardFlags.push('unknown_upper_dropped');
    }
    let leftArm = rawLeftArm && this.allowedLeftArmMotions.has(rawLeftArm) ? rawLeftArm : undefined;
    if (rawLeftArm && !leftArm) {
      guardFlags.push('unknown_left_arm_dropped');
    }
    let rightArm =
      rawRightArm && this.allowedRightArmMotions.has(rawRightArm) ? rawRightArm : undefined;
    if (rawRightArm && !rightArm) {
      guardFlags.push('unknown_right_arm_dropped');
    }
    let lower = rawLower && this.allowedLowerMotions.has(rawLower) ? rawLower : undefined;
    if (rawLower && !lower) {
      guardFlags.push('unknown_lower_dropped');
    }
    const ear = this.resolveEar(rawEar);
    if (rawEar && !ear) {
      guardFlags.push('unknown_ear_dropped');
    }
    const beat = this.resolveBeat(rawBeat);
    if (rawBeat && !beat) {
      guardFlags.push('unknown_beat_dropped');
    }

    const pushFlag = (flag: string) => {
      if (!guardFlags.includes(flag)) {
        guardFlags.push(flag);
      }
    };

    // Rule 1: Posture mutex — `sit` blocks standing motions (`walk`, `trip_recover`, `cheer_jump`, `flustered_intern`)
    if (bodyState.posture === 'sit') {
      let degraded = false;
      if (motion && (this.standingOnlyMotions.has(motion) || motion === 'idle')) {
        motion = motion === 'idle' ? 'sit_idle' : undefined;
        degraded = true;
      }
      if (upper && this.standingOnlyMotions.has(upper)) {
        upper = undefined;
        degraded = true;
      }
      if (leftArm && this.standingOnlyMotions.has(leftArm)) {
        leftArm = undefined;
        degraded = true;
      }
      if (rightArm && this.standingOnlyMotions.has(rightArm)) {
        rightArm = undefined;
        degraded = true;
      }
      if (lower && (this.standingOnlyMotions.has(lower) || lower === 'idle')) {
        lower = lower === 'idle' ? 'sit_idle' : undefined;
        degraded = true;
      }
      if (combo && this.comboUsesStandingMotion.has(combo)) {
        combo = undefined;
        degraded = true;
      }
      if (degraded) {
        mood = mood && mood !== 'neutral' ? mood : 'surprised';
        blush = true;
        pushFlag('sit_posture_mutex');
      }
    } else if (bodyState.posture === 'stand') {
      let degraded = false;
      if (motion && this.sitOnlyMotions.has(motion)) {
        motion = 'idle';
        degraded = true;
      }
      if (upper && this.sitOnlyMotions.has(upper)) {
        upper = undefined;
        degraded = true;
      }
      if (leftArm && this.sitOnlyMotions.has(leftArm)) {
        leftArm = undefined;
        degraded = true;
      }
      if (rightArm && this.sitOnlyMotions.has(rightArm)) {
        rightArm = undefined;
        degraded = true;
      }
      if (lower && this.sitOnlyMotions.has(lower)) {
        lower = 'idle';
        degraded = true;
      }
      if (degraded) {
        pushFlag('stand_posture_mutex');
      }
    }

    // Rule 2: Outfit mutex — `off_duty` blocks headband/apron motions (`trip_recover`, `flustered_intern`)
    if (bodyState.outfit === 'off_duty') {
      let degraded = false;
      if (motion && WORK_OUTFIT_ONLY_ITEMS.has(motion)) {
        motion = undefined;
        degraded = true;
      }
      if (upper && WORK_OUTFIT_ONLY_ITEMS.has(upper)) {
        upper = undefined;
        degraded = true;
      }
      if (leftArm && WORK_OUTFIT_ONLY_ITEMS.has(leftArm)) {
        leftArm = undefined;
        degraded = true;
      }
      if (rightArm && WORK_OUTFIT_ONLY_ITEMS.has(rightArm)) {
        rightArm = undefined;
        degraded = true;
      }
      if (lower && WORK_OUTFIT_ONLY_ITEMS.has(lower)) {
        lower = undefined;
        degraded = true;
      }
      if (combo && WORK_OUTFIT_ONLY_ITEMS.has(combo)) {
        combo = undefined;
        degraded = true;
      }
      if (degraded) {
        blush = true;
        mood = mood ?? 'blush';
        pushFlag('off_duty_outfit_mutex');
      }
    }

    // Rule 3: 3-turn combo cooldown anti-repeat -> downgrade to mood + lightweight expression
    let triggeredCombo: string | null = null;
    if (combo) {
      if (this.recentComboWindow.includes(combo)) {
        const fallbackMood = COMBO_FALLBACK_MOOD[combo] ?? 'happy';
        mood = mood ?? fallbackMood;
        if (combo === 'flustered_intern' || combo === 'tsundere_retort') {
          blush = true;
        }
        combo = undefined;
        pushFlag('combo_cooldown_degraded');
      } else {
        triggeredCombo = combo;
      }
    }

    if (options.recordCombo !== false) {
      this.recentComboWindow.push(triggeredCombo);
      if (this.recentComboWindow.length > this.comboCooldownTurns) {
        this.recentComboWindow.shift();
      }
    }

    const out: {
      mood?: string;
      vfx?: string;
      eye?: string;
      motion?: string;
      combo?: string;
      outfit?: VoiceBodyOutfit;
      gaze?: string;
      blush?: boolean;
      quietListen?: boolean;
      upper?: string;
      leftArm?: string;
      rightArm?: string;
      lower?: string;
      ear?: EarDirectiveToken;
      beat?: CoSpeechBeatMode;
      foleyCategory?: string;
      fitPolicy?: SegmentFitPolicy;
      anticipationMs?: number;
    } = {};

    const rawFit = typeof rawRec.fitPolicy === 'string' ? rawRec.fitPolicy.trim() : undefined;
    const fitPolicy: SegmentFitPolicy | undefined =
      rawFit === 'auto' || rawFit === 'fit_audio' || rawFit === 'hold' || rawFit === 'oneshot'
        ? rawFit
        : undefined;
    const rawAnticipation =
      typeof rawRec.anticipationMs === 'number'
        ? rawRec.anticipationMs
        : typeof rawRec.anticipationMs === 'string'
          ? Number.parseInt(rawRec.anticipationMs, 10)
          : undefined;
    const anticipationMs =
      typeof rawAnticipation === 'number' && Number.isFinite(rawAnticipation) && rawAnticipation >= 0
        ? Math.min(300, Math.round(rawAnticipation))
        : undefined;

    if (mood) out.mood = mood;
    if (vfx) out.vfx = vfx;
    if (eye) out.eye = eye;
    if (motion) out.motion = motion;
    if (combo) out.combo = combo;
    if (outfit) out.outfit = outfit;
    if (gaze) out.gaze = gaze;
    if (blush) out.blush = true;
    if (rawQuietListen) out.quietListen = true;
    if (upper) out.upper = upper;
    if (leftArm) out.leftArm = leftArm;
    if (rightArm) out.rightArm = rightArm;
    if (lower) out.lower = lower;
    if (ear) out.ear = ear;
    if (beat) out.beat = beat;
    if (foleyCategory) out.foleyCategory = foleyCategory;
    if (fitPolicy) out.fitPolicy = fitPolicy;
    if (anticipationMs !== undefined) out.anticipationMs = anticipationMs;

    return { directive: out, guardFlags };
  }

  private resolveMood(raw?: string): string | undefined {
    if (!raw) return undefined;
    if (this.allowedMoods.has(raw)) return raw;
    const canonical = this.moodCanonicalByLower.get(raw.toLowerCase());
    if (canonical) return canonical;
    const mapped = MOOD_SYNONYMS[raw];
    return mapped && this.allowedMoods.has(mapped) ? mapped : undefined;
  }

  private resolveEar(raw?: string): EarDirectiveToken | undefined {
    if (!raw) return undefined;
    if (ALLOWED_EAR_SET.has(raw)) return raw as EarDirectiveToken;
    return EAR_SYNONYMS[raw];
  }

  private resolveBeat(raw?: string): CoSpeechBeatMode | undefined {
    if (!raw) return undefined;
    return BEAT_SYNONYMS[raw];
  }

  private resolveHeadVfx(raw?: string): string | undefined {
    if (!raw) return undefined;
    for (const token of raw.split(/[,\s|]+/).filter(Boolean)) {
      const canonical = this.headVfxCanonicalByLower.get(token.toLowerCase());
      if (canonical) return canonical;
      const mapped = VFX_SYNONYMS[token];
      if (mapped) {
        const mappedCanonical = this.headVfxCanonicalByLower.get(mapped.toLowerCase());
        if (mappedCanonical) return mappedCanonical;
      }
    }
    return undefined;
  }

  private resolveEyeToken(raw: string): string | undefined {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) return undefined;
    const direct = this.eyeCanonicalByLower.get(normalized);
    if (direct) return direct;
    const mapped = EYE_SYNONYMS[normalized];
    if (!mapped) return undefined;
    return this.eyeCanonicalByLower.get(mapped.toLowerCase());
  }

  private areEyeMutexConflicts(a: string, b: string): boolean {
    const conflicts = this.mutexConflicts.get(a);
    if (conflicts?.has(b)) return true;
    const reverse = this.mutexConflicts.get(b);
    return reverse?.has(a) === true;
  }

  private resolveFirstEyeWithReport(sources: Array<string | undefined>): {
    eye?: string;
    deduped: boolean;
  } {
    let first: string | undefined;
    let count = 0;
    for (const src of sources) {
      if (!src) continue;
      for (const token of src.split(/[,\s|]+/).filter(Boolean)) {
        const resolved = this.resolveEyeToken(token);
        if (!resolved) continue;
        if (!first) {
          first = resolved;
        } else if (this.areEyeMutexConflicts(first, resolved)) {
          count += 1;
          continue;
        }
        count += 1;
      }
    }
    return { eye: first, deduped: count > 1 };
  }
}
