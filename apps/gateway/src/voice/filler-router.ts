import fsSync from 'node:fs';
import path from 'node:path';
import type {
  FillerRouteReason,
  VoiceBodyOutfit,
  VoiceBodyState,
  VoiceDirectivePayload,
} from '@neeko/protocol';

export type FillerCategory =
  | 'curious'
  | 'playful'
  | 'confirm'
  | 'off_duty_chill'
  | 'tsundere'
  | 'late_night_soft'
  | 'eureka';

export interface VoiceFillerEntry {
  readonly id: string;
  readonly category: FillerCategory;
  readonly text: string;
  readonly durationMs: number;
  readonly mood: string;
  readonly vfx?: string | null;
  readonly outfitFilter?: VoiceBodyOutfit | null;
  readonly audioUrl: string;
  readonly byteLength: number;
}

export type FillerRouteResult =
  | {
      readonly path: 'C';
      readonly filler: null;
      readonly quietDirective: VoiceDirectivePayload;
      readonly reason: FillerRouteReason;
    }
  | {
      readonly path: 'A';
      readonly filler: null;
      readonly reason: FillerRouteReason;
    }
  | {
      readonly path: 'B';
      readonly filler: VoiceFillerEntry;
      readonly directive: VoiceDirectivePayload;
      readonly reason: FillerRouteReason;
    };

/**
 * Build the ordered manifest lookup list. Cloud all-in-one deploys ship only
 * `apps/client/dist`, so `dist` candidates (plus an explicit
 * `NEEKO_CLIENT_DIST_DIR` override) must come before the `public/` fallbacks.
 */
export function defaultFillerManifestCandidates(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string[] {
  const candidates: string[] = [];
  const distDir = env.NEEKO_CLIENT_DIST_DIR?.trim();
  if (distDir) {
    candidates.push(path.resolve(distDir, 'audio/fillers/manifest.json'));
  }
  candidates.push(
    path.resolve(cwd, 'apps/client/dist/audio/fillers/manifest.json'),
    path.resolve(cwd, '../../apps/client/dist/audio/fillers/manifest.json'),
    path.resolve(cwd, '../client/dist/audio/fillers/manifest.json'),
    path.resolve(cwd, 'apps/client/public/audio/fillers/manifest.json'),
    path.resolve(cwd, '../../apps/client/public/audio/fillers/manifest.json'),
    path.resolve(cwd, '../client/public/audio/fillers/manifest.json'),
  );
  return Array.from(new Set(candidates));
}

const NEGATIVE_OR_SERIOUS_RE =
  /难过|伤心|委屈|焦虑|崩了|崩溃|被骂|骂我|生气|头疼|头痛|算了|好累|好烦|烦死|压力好?大|失眠|抑郁|难受|不开心|出事|完蛋|搞砸/;

const GREETING_OR_SIMPLE_ACK_RE =
  /^(?:你好呀?|哈喽|嗨|hello|hi|hey|早安?|早上好|中午好|下午好|晚上好|晚安|在吗|在不|谢谢(?:你|啦|呀)?|多谢|感谢|拜拜|再见|回头聊|好的呀?|好哒|收到啦?|明白啦?|辛苦了)[呀呢啊哦啦嘛~！!。.?？\s]*$/i;

const CONFIRM_TASK_RE =
  /帮我|查一下|查下|看看|看下|翻一下|发|写|总结|提醒|改|修|跑|打开|搜索|对比|分析|整理|测试|部署|看一眼/;

const PLAYFUL_RE =
  /哈哈|嘿嘿|搞笑|偷懒|摸鱼|笨|傻|傲娇|女仆|猜猜|考考|考你|笑死|离谱|开玩笑|太可爱|卖萌/;

const TSUNDERE_RE = /笨蛋|傲娇|小气|哼|吹牛|才不是|嫌弃|嘴硬|逗你/;

const EUREKA_RE = /搞定|通过|全绿|修好|成功|上线|哇塞|厉害|太棒/;

const LATE_NIGHT_RE = /好晚|熬夜|两点|三点|困了|通宵|睡觉|早点睡/;

export function loadFillerManifest(explicitPath?: string): VoiceFillerEntry[] {
  const candidates = explicitPath
    ? [explicitPath, ...defaultFillerManifestCandidates()]
    : defaultFillerManifestCandidates();
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate)) {
        const parsed = JSON.parse(fsSync.readFileSync(candidate, 'utf8')) as
          | VoiceFillerEntry[]
          | { fillers?: VoiceFillerEntry[] };
        if (Array.isArray(parsed)) return parsed;
        if (Array.isArray(parsed.fillers)) return parsed.fillers;
      }
    } catch {
      // try next path
    }
  }
  return [];
}

/**
 * Pure deterministic `< 5ms` three-way filler router:
 * - Path C (highest): negative/low/serious keywords -> silent listen, zero filler.
 * - Path C short-command fallback: compact `<= 3` chars -> silent listen.
 * - Path A (second): pure greetings / farewells / thanks / short acks -> straight to LLM.
 * - Path B: outfit-filtered selection with 6-turn cooldown rotation.
 *
 * Every result carries a `reason` so the client telemetry can explain, on a real
 * phone within seconds, exactly why a filler did or did not play.
 */
export class FillerRouter {
  private readonly entries: readonly VoiceFillerEntry[];
  private readonly cooldownTurns: number;
  private readonly recentIds: string[] = [];

  constructor(
    options: {
      readonly entries?: readonly VoiceFillerEntry[];
      readonly manifestPath?: string;
      readonly cooldownTurns?: number;
    } = {},
  ) {
    this.entries = options.entries ?? loadFillerManifest(options.manifestPath);
    this.cooldownTurns = options.cooldownTurns ?? 6;
  }

  public resetCooldowns(): void {
    this.recentIds.length = 0;
  }

  public getEntryCount(): number {
    return this.entries.length;
  }

  public buildListeningCue(
    userText: string,
    bodyState: VoiceBodyState,
  ): VoiceDirectivePayload {
    const trimmed = userText.trim();
    if (NEGATIVE_OR_SERIOUS_RE.test(trimmed)) {
      return { mood: 'neutral', quietListen: true, gaze: 'camera' };
    }
    if (PLAYFUL_RE.test(trimmed)) {
      return { mood: 'happy', quietListen: true, gaze: 'camera' };
    }
    if (bodyState.outfit === 'off_duty') {
      return { mood: 'relaxed', quietListen: true, gaze: 'camera' };
    }
    return { mood: 'neutral', quietListen: true, gaze: 'camera' };
  }

  public route(
    userText: string,
    bodyState: VoiceBodyState,
    options: { readonly preferredCategory?: FillerCategory } = {},
  ): FillerRouteResult {
    const trimmed = userText.trim();

    // Path C (highest priority): negative/serious emotion keywords
    if (NEGATIVE_OR_SERIOUS_RE.test(trimmed)) {
      return {
        path: 'C',
        filler: null,
        quietDirective: { mood: 'neutral', quietListen: true },
        reason: 'skip_negative',
      };
    }

    // Path A (second priority): simple greetings, farewells, thanks, short acknowledgements
    if (GREETING_OR_SIMPLE_ACK_RE.test(trimmed)) {
      return {
        path: 'A',
        filler: null,
        reason: 'skip_greeting',
      };
    }

    // Path C short-command fallback (`<= 3` chars, e.g. "停", "算了", "嗯")
    const compactChars = trimmed.replace(/[\s。！？!?，,、；;~]/g, '');
    if (compactChars.length <= 3) {
      return {
        path: 'C',
        filler: null,
        quietDirective: { mood: 'neutral', quietListen: true },
        reason: 'skip_short',
      };
    }

    // Path B: filter by outfit compatibility
    const outfitEligible = this.entries.filter(
      (item) => !item.outfitFilter || item.outfitFilter === bodyState.outfit,
    );
    if (outfitEligible.length === 0) {
      return { path: 'A', filler: null, reason: 'skip_no_manifest' };
    }

    const preferredCategory =
      options.preferredCategory &&
      outfitEligible.some((item) => item.category === options.preferredCategory)
        ? options.preferredCategory
        : this.pickCategory(trimmed, bodyState.outfit, outfitEligible);
    const inCategory = outfitEligible.filter((item) => item.category === preferredCategory);

    // Apply cooldown first inside preferred category, then across all outfit-eligible entries
    const freshInCategory = inCategory.filter((item) => !this.recentIds.includes(item.id));
    const freshOverall = outfitEligible.filter((item) => !this.recentIds.includes(item.id));
    if (freshInCategory.length === 0 && freshOverall.length === 0) {
      // Every eligible filler was used recently: skip one beat, then restart rotation.
      this.recentIds.length = 0;
      return { path: 'A', filler: null, reason: 'skip_cooldown' };
    }

    const pool = freshInCategory.length > 0 ? freshInCategory : freshOverall;
    const chosen = pool[0]!;
    this.recentIds.push(chosen.id);
    if (this.recentIds.length > this.cooldownTurns) {
      this.recentIds.shift();
    }

    const directive: VoiceDirectivePayload = {
      mood: chosen.mood,
      ...(chosen.vfx ? { vfx: chosen.vfx } : {}),
    };

    return {
      path: 'B',
      filler: chosen,
      directive,
      reason: 'emitted',
    };
  }

  private pickCategory(
    text: string,
    outfit: VoiceBodyOutfit,
    eligible: readonly VoiceFillerEntry[],
  ): FillerCategory {
    const hasCategory = (cat: FillerCategory) => eligible.some((item) => item.category === cat);
    if (CONFIRM_TASK_RE.test(text)) return 'confirm';
    if (TSUNDERE_RE.test(text) && hasCategory('tsundere')) return 'tsundere';
    if (EUREKA_RE.test(text) && hasCategory('eureka')) return 'eureka';
    if (LATE_NIGHT_RE.test(text) && hasCategory('late_night_soft')) return 'late_night_soft';
    if (PLAYFUL_RE.test(text)) return 'playful';
    if (outfit === 'off_duty') return 'off_duty_chill';
    return 'curious';
  }
}
