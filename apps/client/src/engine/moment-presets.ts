import type { EmotionMomentType, EmotionSignal } from '@neeko/protocol';

export interface MomentPresetMeta {
  readonly type: EmotionMomentType;
  readonly label: string;
  readonly shortTag: string;
  readonly caption: string;
  readonly accentHex: string;
  readonly lipSyncBurstSec: number;
  readonly buildSignal: (nowIso: string) => EmotionSignal;
}

/**
 * Offline Moment trigger presets directly feeding `@neeko/protocol`'s `evaluateEmotionMoment`,
 * paired with static `soul/SOUL.md`-aligned signature one-liners and auto lip-sync burst duration.
 */
export const MOMENT_PRESETS: readonly MomentPresetMeta[] = [
  {
    type: 'late_night_coding',
    label: '深夜写代码',
    shortTag: '认真关心',
    caption: '……别硬撑啦，代码先 commit 了，去喝口水早点睡。',
    accentHex: '#ffbe76',
    lipSyncBurstSec: 2.5,
    buildSignal: (nowIso) => ({
      kind: 'late_night_coding',
      localHour: 1,
      codingDurationMinutes: 135,
      nowIso,
    }),
  },
  {
    type: 'long_time_no_see',
    label: '久未联系',
    shortTag: '嘴硬小委屈',
    caption: '哟，某人终于想起云端还养着一个我了？哼，才没有在等你呢。',
    accentHex: '#9399eb',
    lipSyncBurstSec: 2.6,
    buildSignal: (nowIso) => ({
      kind: 'long_time_no_see',
      hoursSinceLastContact: 78,
      nowIso,
    }),
  },
  {
    type: 'milestone_celebration',
    label: '里程碑庆祝',
    shortTag: '兴奋夸夸',
    caption: '测试全绿上线啦！不愧是你，这波必须直接写进我的长期记忆！',
    accentHex: '#ff6bcb',
    lipSyncBurstSec: 2.6,
    buildSignal: (nowIso) => ({
      kind: 'milestone_celebration',
      milestoneTitle: 'Step 2 3D 躯体点亮',
      significance: 0.92,
      nowIso,
    }),
  },
  {
    type: 'caught_bluffing',
    label: '心虚狡辩',
    shortTag: '被拆穿',
    caption: '一、一定是云端宇宙射线翻转了我的 bit！……好啦我马上去修！',
    accentHex: '#ff8a5b',
    lipSyncBurstSec: 2.5,
    buildSignal: (nowIso) => ({
      kind: 'caught_bluffing',
      severity: 0.85,
      context: '嘴硬猜错被当场抓包',
      nowIso,
    }),
  },
] as const;

export function getMomentPresetMeta(type: EmotionMomentType): MomentPresetMeta {
  const found = MOMENT_PRESETS.find((p) => p.type === type);
  return found ?? MOMENT_PRESETS[0]!;
}
