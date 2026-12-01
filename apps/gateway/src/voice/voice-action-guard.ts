import fsSync from 'node:fs';
import path from 'node:path';
import type { VoiceBodyOutfit, VoiceBodyState, VoiceDirectivePayload } from '@neeko/protocol';

export interface NeekoCapabilitiesManifest {
  readonly version: string;
  readonly expressions: {
    readonly presets: readonly string[];
    readonly custom: Readonly<Record<string, { readonly description?: string; readonly mutuallyExclusiveWith?: readonly string[] }>>;
  };
  readonly outfitAndAccessories?: {
    readonly presets?: Readonly<Record<string, unknown>>;
  };
  readonly animations: {
    readonly slots: Readonly<Record<string, { readonly triggerContext?: string; readonly recommendedExpressions?: readonly string[] }>>;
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
const WORK_OUTFIT_ONLY_ITEMS = new Set(['trip_recover', 'flustered_intern']);
const EYE_VFX_SET = new Set(['star_eyes', 'dark_eyes', 'spiral_eyes']);
const HEAD_VFX_SET = new Set(['vfx_anger', 'vfx_question', 'vfx_bulb']);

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

/**
 * Deterministic safety & consistency guard for avatar directives parsed from LLMs or fillers:
 * - Strict whitelist loaded from `neeko_capabilities.json` (plus safe synonym mapping).
 * - Posture mutex: `sit` blocks standing motions (`walk`, `trip_recover`, `flustered_intern`).
 * - Outfit mutex: `off_duty` blocks headband/apron motions (`trip_recover`, `flustered_intern`).
 * - Eye VFX mutex: `star_eyes` / `dark_eyes` / `spiral_eyes` keep only the first valid token.
 * - 3-turn combo cooldown: repeating a combo within 3 turns degrades cleanly to mood + light expression.
 */
export class VoiceActionGuard {
  private readonly capabilities: NeekoCapabilitiesManifest;
  private readonly allowedMoods: Set<string>;
  private readonly allowedHeadVfx: Set<string>;
  private readonly allowedEyeVfx: Set<string>;
  private readonly allowedMotions: Set<string>;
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

    const customKeys = Object.keys(this.capabilities.expressions.custom ?? {});
    this.allowedHeadVfx = new Set(customKeys.filter((k) => HEAD_VFX_SET.has(k)));
    this.allowedEyeVfx = new Set(customKeys.filter((k) => EYE_VFX_SET.has(k)));

    const presetMoods = (this.capabilities.expressions.presets ?? []).filter(
      (p) => !['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight'].includes(p),
    );
    const customMoods = customKeys.filter(
      (k) => !this.allowedHeadVfx.has(k) && !this.allowedEyeVfx.has(k),
    );
    this.allowedMoods = new Set([...presetMoods, ...customMoods]);
    this.allowedMotions = new Set(Object.keys(this.capabilities.animations.slots ?? {}));
    this.allowedCombos = new Set(Object.keys(this.capabilities.choreographies ?? {}));
    this.allowedOutfits = new Set(['work', 'off_duty']);

    for (const [comboName, def] of Object.entries(this.capabilities.choreographies ?? {})) {
      const touchesStanding = (def.timeline ?? []).some(
        (step) => step.motion && STANDING_ONLY_MOTIONS.has(step.motion),
      );
      if (touchesStanding) {
        this.comboUsesStandingMotion.add(comboName);
      }
    }
  }

  public resetCooldowns(): void {
    this.recentComboWindow.length = 0;
  }

  public buildCapabilitiesPromptBlock(bodyState: VoiceBodyState): string {
    const moods = [...this.allowedMoods].join('|');
    const headVfx = [...this.allowedHeadVfx].join('|');
    const eyeVfx = [...this.allowedEyeVfx].join('|');
    const motions = [...this.allowedMotions]
      .filter((m) => {
        if (bodyState.posture === 'sit' && STANDING_ONLY_MOTIONS.has(m)) return false;
        if (bodyState.outfit === 'off_duty' && WORK_OUTFIT_ONLY_ITEMS.has(m)) return false;
        return true;
      })
      .join('|');
    const combos = [...this.allowedCombos]
      .filter((c) => {
        if (bodyState.posture === 'sit' && (this.comboUsesStandingMotion.has(c) || WORK_OUTFIT_ONLY_ITEMS.has(c))) {
          return false;
        }
        if (bodyState.outfit === 'off_duty' && WORK_OUTFIT_ONLY_ITEMS.has(c)) return false;
        return true;
      })
      .join('|');
    const constraint =
      bodyState.posture === 'sit' || bodyState.outfit === 'off_duty'
        ? '禁walk/trip_recover/cheer_jump/flustered_intern'
        : '全动作可用';

    return [
      `【3D控制头】posture=${bodyState.posture}, outfit=${bodyState.outfit}(${constraint})。`,
      `仅需演出变化时在开头输出<act mood="..." vfx="..." eye="..." motion="..." combo="..." outfit="..."/>并紧接正文，例：<act mood="pout" vfx="vfx_anger" motion="hands_on_hips" combo="tsundere_retort"/>哼！`,
      `枚举:mood[${moods}] vfx[${headVfx}] eye[${eyeVfx}] motion[${motions}] combo[${combos}] outfit[work|off_duty]。禁自造属性或多标签。`,
    ].join('');
  }

  public guard(
    raw: Record<string, unknown> | VoiceDirectivePayload,
    bodyState: VoiceBodyState,
    options: { readonly recordCombo?: boolean } = {},
  ): VoiceDirectivePayload {
    return this.guardWithReport(raw, bodyState, options).directive;
  }

  public guardWithReport(
    raw: Record<string, unknown> | VoiceDirectivePayload,
    bodyState: VoiceBodyState,
    options: { readonly recordCombo?: boolean } = {},
  ): { readonly directive: VoiceDirectivePayload; readonly guardFlags: readonly string[] } {
    const guardFlags: string[] = [];
    const rawMood = typeof raw.mood === 'string' ? raw.mood.trim().toLowerCase() : undefined;
    const rawVfx = typeof raw.vfx === 'string' ? raw.vfx.trim().toLowerCase() : undefined;
    const rawEye = typeof raw.eye === 'string' ? raw.eye.trim().toLowerCase() : undefined;
    const rawMotion = typeof raw.motion === 'string' ? raw.motion.trim().toLowerCase() : undefined;
    const rawCombo = typeof raw.combo === 'string' ? raw.combo.trim().toLowerCase() : undefined;
    const rawOutfit = typeof raw.outfit === 'string' ? raw.outfit.trim().toLowerCase() : undefined;
    const rawGaze = typeof raw.gaze === 'string' ? raw.gaze.trim() : undefined;
    const rawBlush = raw.blush === true || raw.blush === 'true';
    const rawQuietListen = raw.quietListen === true || raw.quietListen === 'true';

    let mood = this.resolveMood(rawMood);
    let blush = rawBlush || rawMood === 'blush' || mood === 'blush';
    let vfx = this.resolveHeadVfx(rawVfx);
    const eyeResult = this.resolveFirstEyeWithReport([rawEye, rawVfx, rawMood]);
    let eye = eyeResult.eye;
    if (eyeResult.deduped) {
      guardFlags.push('eye_vfx_mutex');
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

    // Rule 1: Posture mutex — `sit` blocks standing motions (`walk`, `trip_recover`, `flustered_intern`)
    if (bodyState.posture === 'sit') {
      let degraded = false;
      if (motion && STANDING_ONLY_MOTIONS.has(motion)) {
        motion = undefined;
        degraded = true;
      }
      if (combo && (this.comboUsesStandingMotion.has(combo) || WORK_OUTFIT_ONLY_ITEMS.has(combo))) {
        combo = undefined;
        degraded = true;
      }
      if (degraded) {
        mood = mood && mood !== 'neutral' ? mood : 'surprised';
        blush = true;
        guardFlags.push('sit_posture_mutex');
      }
    }

    // Rule 2: Outfit mutex — `off_duty` blocks headband/apron motions (`trip_recover`, `flustered_intern`)
    if (bodyState.outfit === 'off_duty') {
      let degraded = false;
      if (motion && WORK_OUTFIT_ONLY_ITEMS.has(motion)) {
        motion = undefined;
        degraded = true;
      }
      if (combo && WORK_OUTFIT_ONLY_ITEMS.has(combo)) {
        combo = undefined;
        degraded = true;
      }
      if (degraded) {
        blush = true;
        mood = mood ?? 'blush';
        guardFlags.push('off_duty_outfit_mutex');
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
        guardFlags.push('combo_cooldown_degraded');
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
    } = {};

    if (mood) out.mood = mood;
    if (vfx) out.vfx = vfx;
    if (eye) out.eye = eye;
    if (motion) out.motion = motion;
    if (combo) out.combo = combo;
    if (outfit) out.outfit = outfit;
    if (rawGaze) out.gaze = rawGaze;
    if (blush) out.blush = true;
    if (rawQuietListen) out.quietListen = true;

    return { directive: out, guardFlags };
  }

  private resolveMood(raw?: string): string | undefined {
    if (!raw) return undefined;
    if (this.allowedMoods.has(raw)) return raw;
    const mapped = MOOD_SYNONYMS[raw];
    return mapped && this.allowedMoods.has(mapped) ? mapped : undefined;
  }

  private resolveHeadVfx(raw?: string): string | undefined {
    if (!raw) return undefined;
    for (const token of raw.split(/[,\s|]+/).filter(Boolean)) {
      if (this.allowedHeadVfx.has(token)) return token;
      const mapped = VFX_SYNONYMS[token];
      if (mapped && this.allowedHeadVfx.has(mapped)) return mapped;
    }
    return undefined;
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
        const resolved = this.allowedEyeVfx.has(token)
          ? token
          : EYE_SYNONYMS[token] && this.allowedEyeVfx.has(EYE_SYNONYMS[token]!)
            ? EYE_SYNONYMS[token]
            : undefined;
        if (resolved) {
          if (!first) first = resolved;
          count += 1;
        }
      }
    }
    return { eye: first, deduped: count > 1 };
  }
}
