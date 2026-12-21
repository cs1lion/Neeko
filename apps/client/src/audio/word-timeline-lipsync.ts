import type { TtsWordTimestamp } from '@neeko/protocol';
import type { VowelViseme, VisemeWeightMap } from '../engine/types.js';
import type { LipSyncSampleMutable } from './audio-lipsync.js';

/**
 * Word/character → pinyin → vowel-viseme mapping for the vendor word-timeline
 * lip-sync path.
 *
 * Scope (deliberate, zero-dependency): the static table covers the Mandarin
 * calibration corpus (`scripts/calibrate-lipsync-profile.ts`) plus the most
 * common conversational function words. Characters absent from the table are
 * skipped by the timeline player, so the existing MFCC spectrum classifier
 * remains the fallback — no runtime pinyin dictionary is bundled.
 *
 * Mandarin finals are projected onto the five runtime visemes
 * (`aa / ih / ou / ee / oh`). Nasal codas are approximated by the main vowel;
 * bilabial onsets (`b / p / m`) get a short closure lead-in before the vowel
 * arch. This is a rule-based 0-training path, not a phoneme-accurate aligner.
 */

const CHAR_PINYIN: Readonly<Record<string, string>> = {
  一: 'yi', 上: 'shang', 不: 'bu', 个: 'ge', 主: 'zhu', 久: 'jiu', 乖: 'guai',
  书: 'shu', 亮: 'liang', 今: 'jin', 以: 'yi', 休: 'xiu', 会: 'hui', 你: 'ni',
  保: 'bao', 儿: 'er', 先: 'xian', 凉: 'liang', 几: 'ji', 出: 'chu', 别: 'bie',
  厉: 'li', 原: 'yuan', 去: 'qu', 发: 'fa', 只: 'zhi', 可: 'ke', 吗: 'ma',
  吧: 'ba', 听: 'ting', 呀: 'ya', 呃: 'e', 告: 'gao', 呜: 'wu', 周: 'zhou',
  呼: 'hu', 和: 'he', 咕: 'gu', 咯: 'ge', 哇: 'wa', 哈: 'ha', 哦: 'o', 哭: 'ku',
  啊: 'a', 啦: 'la', 喔: 'o', 喝: 'he', 嘻: 'xi', 噜: 'lu', 回: 'hui', 困: 'kun',
  在: 'zai', 声: 'sheng', 多: 'duo', 夜: 'ye', 大: 'da', 天: 'tian', 太: 'tai',
  奶: 'nai', 好: 'hao', 妈: 'ma', 子: 'zi', 安: 'an', 宝: 'bao', 客: 'ke',
  害: 'hai', 家: 'jia', 密: 'mi', 尽: 'jin', 屋: 'wu', 开: 'kai', 影: 'ying',
  很: 'hen', 得: 'de', 心: 'xin', 快: 'kuai', 急: 'ji', 息: 'xi', 意: 'yi',
  慢: 'man', 我: 'wo', 才: 'cai', 把: 'ba', 拜: 'bai', 拿: 'na', 挺: 'ting',
  放: 'fang', 散: 'san', 早: 'zao', 明: 'ming', 星: 'xing', 是: 'shi', 晚: 'wan',
  暖: 'nuan', 有: 'you', 服: 'fu', 末: 'mo', 来: 'lai', 样: 'yang', 桌: 'zhuo',
  梦: 'meng', 棒: 'bang', 歇: 'xie', 步: 'bu', 气: 'qi', 水: 'shui', 没: 'mei',
  注: 'zhu', 温: 'wen', 滴: 'di', 漂: 'piao', 点: 'dian', 熬: 'ao', 特: 'te',
  现: 'xian', 电: 'dian', 的: 'de', 直: 'zhi', 看: 'kan', 真: 'zhen', 眯: 'mi',
  眼: 'yan', 着: 'zhe', 睁: 'zheng', 睡: 'shui', 秘: 'mi', 空: 'kong', 管: 'guan',
  累: 'lei', 舒: 'shu', 茶: 'cha', 被: 'bei', 要: 'yao', 见: 'jian', 觉: 'jue',
  记: 'ji', 诉: 'su', 说: 'shuo', 诶: 'ei', 谢: 'xie', 起: 'qi', 这: 'zhe',
  那: 'na', 都: 'dou', 里: 'li', 重: 'zhong', 错: 'cuo', 陪: 'pei', 雨: 'yu',
  风: 'feng', 马: 'ma',
  // Common conversational function words not present in the calibration corpus.
  他: 'ta', 她: 'ta', 它: 'ta', 人: 'ren', 下: 'xia', 中: 'zhong',
  时: 'shi', 间: 'jian', 什: 'shen', 么: 'me', 怎: 'zen', 谁: 'shui', 哪: 'na',
  为: 'wei', 因: 'yin', 所: 'suo', 于: 'yu', 与: 'yu', 及: 'ji', 但: 'dan',
  而: 'er', 且: 'qie', 又: 'you', 再: 'zai', 最: 'zui', 更: 'geng', 比: 'bi',
  让: 'rang', 给: 'gei', 向: 'xiang', 从: 'cong', 自: 'zi', 到: 'dao',
  读: 'du', 写: 'xie', 唱: 'chang', 笑: 'xiao', 吃: 'chi', 玩: 'wan',
  走: 'zou', 跑: 'pao', 坐: 'zuo',
};

/** Pinyin onset that closes the lips before the vowel (b / p / m). */
const BILABIAL_ONSET_RE = /^(b|p|m)/;

/**
 * Project a pinyin syllable onto the runtime vowel viseme. Order matters: broader
 * finals are matched before the bare vowel.
 */
export function pinyinToVowel(pinyin: string): VowelViseme {
  const p = pinyin.trim().toLowerCase();
  if (!p) return 'aa';
  if (/(ua|ia|ao|ang|ian|ai|an|a)$/.test(p)) return 'aa';
  if (/(uo|ou|o|ong|uang|iang)$/.test(p)) return 'oh';
  if (/(ie|üe|ue|ei|ui|e|en|eng)$/.test(p)) return 'ee';
  if (/(iu|u|ü|un|uan|yuan|yun)$/.test(p)) return 'ou';
  if (/(i|in|ing|er|yi|yin|ying)$/.test(p)) return 'ih';
  return 'aa';
}

export interface WordTimelineEntry {
  readonly word: string;
  readonly beginMs: number;
  readonly endMs: number;
  readonly vowel: VowelViseme;
  readonly bilabial: boolean;
}

/**
 * Convert vendor timestamps into playable viseme entries. Multi-character words
 * are projected by their first recognizable CJK character; words with no table
 * entry are dropped (the spectrum classifier covers them as fallback).
 */
export function buildWordTimeline(words: readonly TtsWordTimestamp[]): WordTimelineEntry[] {
  const entries: WordTimelineEntry[] = [];
  for (const timestamp of words) {
    const cjk = [...timestamp.word].find((ch) => Object.hasOwn(CHAR_PINYIN, ch));
    if (!cjk) continue;
    const pinyin = CHAR_PINYIN[cjk]!;
    entries.push({
      word: timestamp.word,
      beginMs: timestamp.beginMs,
      endMs: timestamp.endMs,
      vowel: pinyinToVowel(pinyin),
      bilabial: BILABIAL_ONSET_RE.test(pinyin),
    });
  }
  entries.sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  return entries;
}

const PEAK_AMPLITUDE = 0.72;
const BILABIAL_CLOSURE_MS = 35;
const MIN_DURATION_MS = 40;

/**
 * Drives the mouth from a vendor word timeline on the playback clock.
 *
 * Envelope per entry: quick attack, sine arch over the word duration, release
 * into the gap between words. Bilabial onsets hold a near-closed mouth for the
 * first `BILABIAL_CLOSURE_MS` before the vowel arch opens. When the clock is
 * outside every entry, `sample` reports an inactive result so the caller falls
 * back to the MFCC spectrum path.
 */
export class TimelineLipsyncPlayer {
  private readonly entries: readonly WordTimelineEntry[];

  constructor(entries: readonly WordTimelineEntry[]) {
    this.entries = [...entries].sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs);
  }

  get entryCount(): number {
    return this.entries.length;
  }

  public isActiveAt(ms: number): boolean {
    return this.entries.some((entry) => ms >= entry.beginMs && ms < entry.endMs);
  }

  public sample(ms: number, out: LipSyncSampleMutable): void {
    const entry = this.entries.find((e) => ms >= e.beginMs && ms < e.endMs);
    if (!entry) {
      out.amplitude = 0;
      out.viseme = 'aa';
      if (out.weights) zeroWeights(out.weights);
      return;
    }

    const duration = Math.max(MIN_DURATION_MS, entry.endMs - entry.beginMs);
    const phase = Math.min(1, Math.max(0, (ms - entry.beginMs) / duration));
    const arch = Math.pow(Math.sin(phase * Math.PI), 0.78);

    let amplitude = arch * PEAK_AMPLITUDE;
    if (entry.bilabial && ms - entry.beginMs < BILABIAL_CLOSURE_MS) {
      // Closed lips before the bilabial release: keep the mouth nearly shut.
      amplitude = Math.min(amplitude, 0.15);
    }

    out.amplitude = Math.min(1, Math.max(0, amplitude));
    out.viseme = entry.vowel;
    if (out.weights) {
      zeroWeights(out.weights);
      out.weights[entry.vowel] = out.amplitude;
    }
  }
}

function zeroWeights(weights: VisemeWeightMap): void {
  weights.aa = 0;
  weights.ih = 0;
  weights.ou = 0;
  weights.ee = 0;
  weights.oh = 0;
}
