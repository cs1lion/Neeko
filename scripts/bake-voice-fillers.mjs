import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFillerAudioUrl, fillerContentHash8 } from './lib/filler-audio-url.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FILLERS_OUTPUT_DIR = path.join(REPO_ROOT, 'apps', 'client', 'public', 'audio', 'fillers');
const FOLEY_OUTPUT_DIR = path.join(REPO_ROOT, 'apps', 'client', 'public', 'audio', 'foley');

const SAMPLE_RATE_HZ = 24_000;
const INTER_REQUEST_DELAY_MS = 650;
const RETRY_BASE_DELAYS_MS = [1_200, 2_500, 4_000];
const TARGET_RMS_MAIN = 32_768 * Math.pow(10, -18 / 20); // ~-18 dBFS (main TTS & loud foley)
const DEFAULT_FISH_SPEED = 1.15;
const MIN_FISH_SPEED = 0.5;
const MAX_FISH_SPEED = 2.0;

function targetRmsFromDbOffset(dbOffset = 0) {
  return TARGET_RMS_MAIN * Math.pow(10, dbOffset / 20);
}

/** Keep in sync with `apps/gateway/src/voice/tts-fish.ts#resolveFishSpeechSpeed`. */
function resolveFishSpeechSpeed(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_FISH_SPEED;
  const value = Number.parseFloat(String(raw).trim());
  if (!Number.isFinite(value)) return DEFAULT_FISH_SPEED;
  return Math.min(MAX_FISH_SPEED, Math.max(MIN_FISH_SPEED, value));
}

/**
 * 60 voice fillers across 7 categories matching `FillerCategory` in
 * `apps/gateway/src/voice/filler-router.ts`.
 * `ttsText` may include Fish S2 `[tag]` paralanguage cues while `text` stays clean for LLM context / subtitles.
 */
const FILLER_SPECS = [
  // curious (9)
  { id: 'curious_01', category: 'curious', text: '诶？让我想想哦……', ttsText: '诶？让我想想哦……', mood: 'neutral', vfx: 'vfx_question', outfitFilter: null },
  { id: 'curious_02', category: 'curious', text: '唔，这个问题嘛……', ttsText: '唔，这个问题嘛……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_03', category: 'curious', text: '等我捋一下思路哦……', ttsText: '等我捋一下思路哦……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_04', category: 'curious', text: '嗯哼，我看看啊……', ttsText: '嗯哼，我看看啊……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'curious_05', category: 'curious', text: '稍等一下下哦……', ttsText: '稍等一下下哦……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_06', category: 'curious', text: '咦，等下，这行我再瞧瞧……', ttsText: '[inhale] 咦，等下，这行我再瞧瞧……', mood: 'curious', vfx: 'vfx_question', outfitFilter: null },
  { id: 'curious_07', category: 'curious', text: '喵呜？怎么会这样……我看看……', ttsText: '喵呜？怎么会这样……我看看……', mood: 'surprised', vfx: 'vfx_question', outfitFilter: null },
  { id: 'curious_08', category: 'curious', text: '唔姆……好像有点意思呢……', ttsText: '唔姆……好像有点意思呢……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'curious_09', category: 'curious', text: '别急别急，我翻一下小本本……', ttsText: '[chuckle] 别急别急，我翻一下小本本……', mood: 'happy', vfx: null, outfitFilter: null },
  // playful (9)
  { id: 'playful_01', category: 'playful', text: '诶——你这么说的话……', ttsText: '[teasing] 诶——你这么说的话……', mood: 'smirk', vfx: null, outfitFilter: null },
  { id: 'playful_02', category: 'playful', text: '嘿嘿，这题我知道一点点……', ttsText: '[giggle] 嘿嘿，这题我知道一点点……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'playful_03', category: 'playful', text: '哎呀，你又考我啦……', ttsText: '[laughs] 哎呀，你又考我啦……', mood: 'pout', vfx: 'vfx_question', outfitFilter: null },
  { id: 'playful_04', category: 'playful', text: '唔，让实习生认真想想……', ttsText: '唔，让实习生认真想想……', mood: 'neutral', vfx: null, outfitFilter: 'work' },
  { id: 'playful_05', category: 'playful', text: '哦？听起来挺有意思的……', ttsText: '[playful] 哦？听起来挺有意思的……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'playful_06', category: 'playful', text: '嘻嘻，被我抓到小把柄了吧……', ttsText: '[giggle] 嘻嘻，被我抓到小把柄了吧……', mood: 'smirk', vfx: null, outfitFilter: null },
  { id: 'playful_07', category: 'playful', text: '哇哦，主人突然这么认真干嘛……', ttsText: '[teasing] 哇哦，主人突然这么认真干嘛……', mood: 'smirk', vfx: null, outfitFilter: null },
  { id: 'playful_08', category: 'playful', text: '呐呐，猜猜我想到什么了……', ttsText: '[playful] 呐呐，猜猜我想到什么了……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'playful_09', category: 'playful', text: '唔呼呼，这个我可太懂了……', ttsText: '[chuckle] 唔呼呼，这个我可太懂了……', mood: 'happy', vfx: null, outfitFilter: null },
  // confirm (9)
  { id: 'confirm_01', category: 'confirm', text: '好嘞，我马上看看……', ttsText: '好嘞，我马上看看……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_02', category: 'confirm', text: '收到！等我一秒……', ttsText: '收到！等我一秒……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_03', category: 'confirm', text: '没问题，让我想想怎么弄……', ttsText: '没问题，让我想想怎么弄……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'confirm_04', category: 'confirm', text: '嗯嗯，交给我来看看……', ttsText: '嗯嗯，交给我来看看……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_05', category: 'confirm', text: '好的哦，马上就来……', ttsText: '好的哦，马上就来……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_06', category: 'confirm', text: '了解了解，正在帮你调出来……', ttsText: '了解了解，正在帮你调出来……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'confirm_07', category: 'confirm', text: '遵命～我这就动手查……', ttsText: '[happy] 遵命～我这就动手查……', mood: 'happy', vfx: null, outfitFilter: 'work' },
  { id: 'confirm_08', category: 'confirm', text: '嗯！等我跑两秒……', ttsText: '嗯！等我跑两秒……', mood: 'happy', vfx: null, outfitFilter: null },
  { id: 'confirm_09', category: 'confirm', text: '行呀，我先帮你盯一下……', ttsText: '行呀，我先帮你盯一下……', mood: 'neutral', vfx: null, outfitFilter: null },
  // off_duty_chill (9)
  { id: 'chill_01', category: 'off_duty_chill', text: '嗯……我想想啊……', ttsText: '[sleepy] 嗯……我想想啊……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_02', category: 'off_duty_chill', text: '哈啊，等我缓一秒……', ttsText: '[sigh] 哈啊，等我缓一秒……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_03', category: 'off_duty_chill', text: '哦对，说到这个……', ttsText: '哦对，说到这个……', mood: 'happy', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_04', category: 'off_duty_chill', text: '唔，我觉得嘛……', ttsText: '唔，我觉得嘛……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_05', category: 'off_duty_chill', text: '让我想想怎么跟你说……', ttsText: '让我想想怎么跟你说……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_06', category: 'off_duty_chill', text: '唔喵……抱枕好软，等我翻个身……', ttsText: '[sleepy] 唔喵……抱枕好软，等我翻个身……', mood: 'sleepy', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_07', category: 'off_duty_chill', text: '唉，下班时间还要动脑筋呀……', ttsText: '[sigh] 唉，下班时间还要动脑筋呀……', mood: 'pout', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_08', category: 'off_duty_chill', text: '呼……慢吞吞地想一下……', ttsText: '[softly] 呼……慢吞吞地想一下……', mood: 'neutral', vfx: null, outfitFilter: 'off_duty' },
  { id: 'chill_09', category: 'off_duty_chill', text: '嗯哼～窝在沙发上想一会儿……', ttsText: '[calm] 嗯哼～窝在沙发上想一会儿……', mood: 'happy', vfx: null, outfitFilter: 'off_duty' },
  // tsundere (8)
  { id: 'tsundere_01', category: 'tsundere', text: '哼，才不是专门帮你记的呢……', ttsText: '[tsk] 哼，才不是专门帮你记的呢……', mood: 'pout', vfx: null, outfitFilter: null },
  { id: 'tsundere_02', category: 'tsundere', text: '笨蛋，别催嘛，我这就看……', ttsText: '[tsk] 笨蛋，别催嘛，我这就看……', mood: 'pout', vfx: null, outfitFilter: null },
  { id: 'tsundere_03', category: 'tsundere', text: '嘁，算我欠你的，等一下……', ttsText: '[sigh] 嘁，算我欠你的，等一下……', mood: 'pout', vfx: null, outfitFilter: null },
  { id: 'tsundere_04', category: 'tsundere', text: '哼嗯？就这么点小事也来问我……', ttsText: '[teasing] 哼嗯？就这么点小事也来问我……', mood: 'smirk', vfx: null, outfitFilter: null },
  { id: 'tsundere_05', category: 'tsundere', text: '呐，仅此一次哦，等我翻一下……', ttsText: '[shy] 呐，仅此一次哦，等我翻一下……', mood: 'shy', vfx: null, outfitFilter: null },
  { id: 'tsundere_06', category: 'tsundere', text: '唔……不要这样盯着我看啦……', ttsText: '[shy] 唔……不要这样盯着我看啦……', mood: 'shy', vfx: null, outfitFilter: null },
  { id: 'tsundere_07', category: 'tsundere', text: '切，啰嗦死了，在查了在查了……', ttsText: '[tsk] 切，啰嗦死了，在查了在查了……', mood: 'pout', vfx: null, outfitFilter: null },
  { id: 'tsundere_08', category: 'tsundere', text: '谁、谁高兴了！快听我说完……', ttsText: '[shy] 谁、谁高兴了！快听我说完……', mood: 'shy', vfx: null, outfitFilter: null },
  // late_night_soft (8)
  { id: 'night_01', category: 'late_night_soft', text: '嘘……这么晚了，我轻一点跟你说……', ttsText: '[whispering] 嘘……这么晚了，我轻一点跟你说……', mood: 'sleepy', vfx: null, outfitFilter: null },
  { id: 'night_02', category: 'late_night_soft', text: '嗯……还没睡呀，等我想想……', ttsText: '[softly] 嗯……还没睡呀，等我想想……', mood: 'sleepy', vfx: null, outfitFilter: null },
  { id: 'night_03', category: 'late_night_soft', text: '呼啊……好困，但我还是帮你看看……', ttsText: '[sigh] 呼啊……好困，但我还是帮你看看……', mood: 'sleepy', vfx: null, outfitFilter: null },
  { id: 'night_04', category: 'late_night_soft', text: '深夜模式启动中，稍微等等我……', ttsText: '[whispering] 深夜模式启动中，稍微等等我……', mood: 'sleepy', vfx: null, outfitFilter: null },
  { id: 'night_05', category: 'late_night_soft', text: '嗯哼……夜深了好安静呀……', ttsText: '[softly] 嗯哼……夜深了好安静呀……', mood: 'neutral', vfx: null, outfitFilter: null },
  { id: 'night_06', category: 'late_night_soft', text: '小声一点哦，让我悄悄翻一下……', ttsText: '[whispering] 小声一点哦，让我悄悄翻一下……', mood: 'shy', vfx: null, outfitFilter: null },
  { id: 'night_07', category: 'late_night_soft', text: '唔……眼睛眯起来了，等一下下……', ttsText: '[sleepy] 唔……眼睛眯起来了，等一下下……', mood: 'sleepy', vfx: null, outfitFilter: null },
  { id: 'night_08', category: 'late_night_soft', text: '呼……陪着你呢，别急哦……', ttsText: '[softly] 呼……陪着你呢，别急哦……', mood: 'happy', vfx: null, outfitFilter: null },
  // eureka (8)
  { id: 'eureka_01', category: 'eureka', text: '啊！我想起来了！等下哦——', ttsText: '[excited] 啊！我想起来了！等下哦——', mood: 'surprised', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_02', category: 'eureka', text: '哦对对对！就是那个！', ttsText: '[excited] 哦对对对！就是那个！', mood: 'happy', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_03', category: 'eureka', text: '哇塞，我刚刚灵光一闪……', ttsText: '[happy] 哇塞，我刚刚灵光一闪……', mood: 'happy', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_04', category: 'eureka', text: '等会——我好像捉住重点了！', ttsText: '[surprised] 等会——我好像捉住重点了！', mood: 'surprised', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_05', category: 'eureka', text: '诶？！原来是这么回事啊——', ttsText: '[surprised] 诶？！原来是这么回事啊——', mood: 'surprised', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_06', category: 'eureka', text: 'Bingo！看我给你揪出来了——', ttsText: '[proud] Bingo！看我给你揪出来了——', mood: 'smirk', vfx: 'vfx_bulb', outfitFilter: null },
  { id: 'eureka_07', category: 'eureka', text: '哼哼，本天才实习生果然没看错！', ttsText: '[proud] 哼哼，本天才实习生果然没看错！', mood: 'smirk', vfx: 'vfx_bulb', outfitFilter: 'work' },
  { id: 'eureka_08', category: 'eureka', text: '啊哈！线索连起来了，听我说——', ttsText: '[excited] 啊哈！线索连起来了，听我说——', mood: 'happy', vfx: 'vfx_bulb', outfitFilter: null },
];

/**
 * 37 short Foley & micro-reaction clips across 6 scenario groups:
 * 1. Breath & Sigh (inhale_soft, exhale_soft, sigh_warm, sigh_pout)
 * 2. Listening Backchannels (uhhuh_soft, oh_curious, aww_empathy)
 * 3. Thinking & MCP Work (think_hum, work_mutter, aha_found)
 * 4. Emotional Micro-voices (giggle_soft, gasp_light, shy_hmm, pout_hmph)
 * 5. Barge-in / Interrupt Reaction (interrupted_oh)
 * 6. Late-night off_duty Companionship (yawn_soft, whisper_hum)
 *
 * High-frequency items keep 2-3 rhythm/pitch variants (`speedDelta`) and explicit `gainDb`
 * relative to -18 dBFS main TTS so close-mic breaths (-8 dB) never sound harsh.
 */
const FOLEY_SPECS = [
  // 1. Breath & Sigh (9)
  { id: 'inhale_soft_01', category: 'breath_inhale', text: '嗯…', ttsText: '[inhale] [soft] 嘶', mood: 'neutral', gainDb: -8, speedDelta: -0.05, outfitFilter: null },
  { id: 'inhale_soft_02', category: 'breath_inhale', text: '唔…', ttsText: '[inhale] [soft] 唔', mood: 'neutral', gainDb: -8, speedDelta: 0.05, outfitFilter: null },
  { id: 'inhale_soft_03', category: 'breath_inhale', text: '呃…', ttsText: '[breathy] [inhale] 啊', mood: 'neutral', gainDb: -9, speedDelta: 0.12, outfitFilter: null },
  { id: 'exhale_soft_01', category: 'breath_exhale', text: '呼……', ttsText: '[breathy] [soft] 呼……', mood: 'neutral', gainDb: -6, speedDelta: -0.05, outfitFilter: null },
  { id: 'exhale_soft_02', category: 'breath_exhale', text: '哈啊……', ttsText: '[soft] 哈啊……', mood: 'sleepy', gainDb: -6, speedDelta: 0.05, outfitFilter: null },
  { id: 'sigh_warm_01', category: 'sigh_warm', text: '呼…还好啦……', ttsText: '[sigh] [soft] 呼…还好啦……', mood: 'happy', gainDb: -5, speedDelta: -0.06, outfitFilter: null },
  { id: 'sigh_warm_02', category: 'sigh_warm', text: '唉…真拿你没办法……', ttsText: '[sigh] [soft] 唉…真拿你没办法……', mood: 'happy', gainDb: -5, speedDelta: 0.04, outfitFilter: null },
  { id: 'sigh_pout_01', category: 'sigh_pout', text: '唉……算了啦……', ttsText: '[sigh] 唉……算了啦……', mood: 'pout', gainDb: -3, speedDelta: -0.04, outfitFilter: null },
  { id: 'sigh_pout_02', category: 'sigh_pout', text: '切，真是的……', ttsText: '[tsk] 切，真是的……', mood: 'pout', gainDb: -3, speedDelta: 0.06, outfitFilter: null },
  // 2. Listening Backchannels (7)
  { id: 'uhhuh_soft_01', category: 'backchannel_uhhuh', text: '嗯~', ttsText: '[soft] 嗯～', mood: 'happy', gainDb: -8, speedDelta: -0.05, outfitFilter: null },
  { id: 'uhhuh_soft_02', category: 'backchannel_uhhuh', text: '嗯嗯~', ttsText: '[soft] [breathy] 嗯嗯～', mood: 'happy', gainDb: -8, speedDelta: 0.02, outfitFilter: null },
  { id: 'uhhuh_soft_03', category: 'backchannel_uhhuh', text: '唔嗯…', ttsText: '[soft] 唔嗯…', mood: 'neutral', gainDb: -9, speedDelta: 0.08, outfitFilter: null },
  { id: 'oh_curious_01', category: 'backchannel_curious', text: '哦？', ttsText: '[surprised] 哦？', mood: 'neutral', gainDb: -4, speedDelta: -0.03, outfitFilter: null },
  { id: 'oh_curious_02', category: 'backchannel_curious', text: '诶？', ttsText: '[surprised] 诶？', mood: 'surprised', gainDb: -4, speedDelta: 0.06, outfitFilter: null },
  { id: 'aww_empathy_01', category: 'backchannel_empathy', text: '啊……', ttsText: '[sad] [soft] 啊……', mood: 'sleepy', gainDb: -5, speedDelta: -0.06, outfitFilter: null },
  { id: 'aww_empathy_02', category: 'backchannel_empathy', text: '唔……抱抱……', ttsText: '[soft] 唔……', mood: 'shy', gainDb: -5, speedDelta: 0.03, outfitFilter: null },
  // 3. Thinking & MCP Work (7)
  { id: 'think_hum_01', category: 'thinking_hum', text: '唔……', ttsText: '唔……', mood: 'neutral', gainDb: -4, speedDelta: -0.08, outfitFilter: null },
  { id: 'think_hum_02', category: 'thinking_hum', text: '嗯——', ttsText: '[soft] 嗯——', mood: 'neutral', gainDb: -4, speedDelta: 0.0, outfitFilter: null },
  { id: 'think_hum_03', category: 'thinking_hum', text: '唔姆…', ttsText: '[soft] 唔姆……', mood: 'neutral', gainDb: -4, speedDelta: 0.08, outfitFilter: null },
  { id: 'work_mutter_01', category: 'work_mutter', text: '我看看哦……', ttsText: '[soft] 我看看哦……', mood: 'neutral', gainDb: -2, speedDelta: -0.04, outfitFilter: 'work' },
  { id: 'work_mutter_02', category: 'work_mutter', text: '稍等一下……', ttsText: '稍等一下……', mood: 'neutral', gainDb: -2, speedDelta: 0.05, outfitFilter: null },
  { id: 'aha_found_01', category: 'aha_found', text: '哎！', ttsText: '[excited] 哎！', mood: 'surprised', gainDb: 0, speedDelta: 0.0, outfitFilter: null },
  { id: 'aha_found_02', category: 'aha_found', text: '找到了~', ttsText: '[happy] 找到了～', mood: 'happy', gainDb: 0, speedDelta: 0.06, outfitFilter: null },
  // 4. Emotional Micro-voices (9)
  { id: 'giggle_soft_01', category: 'emotion_giggle', text: '嘿嘿~', ttsText: '[giggle] 嘿嘿～', mood: 'happy', gainDb: 0, speedDelta: -0.05, outfitFilter: null },
  { id: 'giggle_soft_02', category: 'emotion_giggle', text: '噗嗤…', ttsText: '[chuckle] 噗嗤……', mood: 'happy', gainDb: 0, speedDelta: 0.03, outfitFilter: null },
  { id: 'giggle_soft_03', category: 'emotion_giggle', text: '嘻嘻~', ttsText: '[laughs] 嘻嘻～', mood: 'smirk', gainDb: 0, speedDelta: 0.08, outfitFilter: null },
  { id: 'gasp_light_01', category: 'emotion_gasp', text: '呀！', ttsText: '[surprised] 呀！', mood: 'surprised', gainDb: -2, speedDelta: 0.0, outfitFilter: null },
  { id: 'gasp_light_02', category: 'emotion_gasp', text: '哇！', ttsText: '[inhale] 哇！', mood: 'surprised', gainDb: -2, speedDelta: 0.06, outfitFilter: null },
  { id: 'shy_hmm_01', category: 'emotion_shy', text: '唔…干嘛啦…', ttsText: '[embarrassed] [shy] 唔…', mood: 'shy', gainDb: -4, speedDelta: -0.05, outfitFilter: null },
  { id: 'shy_hmm_02', category: 'emotion_shy', text: '唔唔…别看我…', ttsText: '[embarrassed] 唔唔……', mood: 'shy', gainDb: -4, speedDelta: 0.04, outfitFilter: null },
  { id: 'pout_hmph_01', category: 'emotion_pout', text: '哼！', ttsText: '[tsk] 哼！', mood: 'pout', gainDb: -1, speedDelta: -0.04, outfitFilter: null },
  { id: 'pout_hmph_02', category: 'emotion_pout', text: '哼姆！', ttsText: '[angry] 哼姆！', mood: 'pout', gainDb: -1, speedDelta: 0.05, outfitFilter: null },
  // 5. Interrupted Reaction (2)
  { id: 'interrupted_oh_01', category: 'interrupted_oh', text: '啊？', ttsText: '[soft] 啊？', mood: 'surprised', gainDb: -5, speedDelta: 0.0, outfitFilter: null },
  { id: 'interrupted_oh_02', category: 'interrupted_oh', text: '嗯？', ttsText: '[soft] 嗯？', mood: 'neutral', gainDb: -5, speedDelta: 0.06, outfitFilter: null },
  // 6. Late-night off_duty Companionship (3)
  { id: 'yawn_soft_01', category: 'off_duty_yawn', text: '哈啊——好困喵……', ttsText: '[sleepy] [breathy] 哈啊——好困……', mood: 'sleepy', gainDb: -5, speedDelta: -0.10, outfitFilter: 'off_duty' },
  { id: 'whisper_hum_01', category: 'off_duty_whisper', text: '嗯~我在呢……', ttsText: '[whispering] 嗯～', mood: 'shy', gainDb: -7, speedDelta: -0.06, outfitFilter: 'off_duty' },
  { id: 'whisper_hum_02', category: 'off_duty_whisper', text: '嗯嗯…一直都在哦…', ttsText: '[whispering] [soft] 嗯嗯……', mood: 'sleepy', gainDb: -7, speedDelta: 0.03, outfitFilter: 'off_duty' },
];

function loadEnvIntoProcess() {
  const envPath = path.join(REPO_ROOT, '.env');
  if (!fsSync.existsSync(envPath)) return;
  for (const line of fsSync.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Trim leading/trailing digital silence, normalize RMS loudness by per-clip `gainDb`
 * (relative to ~-18 dBFS main TTS), apply anti-clipping limiter, and smooth fade-in / fade-out.
 */
function processPcm24Le(rawBuf, options = {}) {
  const {
    gainDb = 0,
    silenceThreshold = 260,
    fadeInMs = 15,
    fadeOutMs = 40,
    prePadMs = 20,
    postPadMs = 40,
  } = options;
  const evenLen = rawBuf.byteLength - (rawBuf.byteLength % 2);
  if (evenLen <= 0) {
    throw new Error('Empty PCM buffer returned from TTS');
  }

  const samples = new Int16Array(
    rawBuf.buffer,
    rawBuf.byteOffset,
    evenLen / 2,
  );

  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) >= silenceThreshold) {
      if (first === -1) first = i;
      last = i;
    }
  }

  const startIdx = first === -1 ? 0 : Math.max(0, first - Math.round((SAMPLE_RATE_HZ * prePadMs) / 1000));
  const endIdx =
    last === -1 ? samples.length : Math.min(samples.length, last + Math.round((SAMPLE_RATE_HZ * postPadMs) / 1000));

  const trimmed = samples.subarray(startIdx, Math.max(startIdx + 1, endIdx));
  let sumSq = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    sumSq += trimmed[i] * trimmed[i];
  }
  const rms = Math.sqrt(sumSq / trimmed.length);
  const desiredRms = targetRmsFromDbOffset(gainDb);
  const gain = rms > 40 ? Math.min(2.6, Math.max(0.18, desiredRms / rms)) : 1.0;

  const out = new Int16Array(trimmed.length);
  const fadeInSamples = Math.min(trimmed.length, Math.round((SAMPLE_RATE_HZ * fadeInMs) / 1000));
  const fadeOutSamples = Math.min(trimmed.length, Math.round((SAMPLE_RATE_HZ * fadeOutMs) / 1000));

  for (let i = 0; i < trimmed.length; i += 1) {
    let val = trimmed[i] * gain;
    if (i < fadeInSamples) {
      val *= i / Math.max(1, fadeInSamples);
    }
    const tailRemaining = trimmed.length - 1 - i;
    if (tailRemaining < fadeOutSamples) {
      val *= tailRemaining / Math.max(1, fadeOutSamples);
    }
    if (val > 31_800) val = 31_800;
    if (val < -31_800) val = -31_800;
    out[i] = Math.round(val);
  }

  return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}

async function synthesizeFishHttp(text, { apiKey, voiceId, model, httpUrl, speed }) {
  for (let attempt = 0; attempt <= RETRY_BASE_DELAYS_MS.length; attempt += 1) {
    const res = await fetch(httpUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        model,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text,
        reference_id: voiceId,
        format: 'pcm',
        sample_rate: SAMPLE_RATE_HZ,
        chunk_length: 200,
        latency: 'balanced',
        prosody: { speed, volume: 0 },
      }),
    });

    if (res.status === 429 && attempt < RETRY_BASE_DELAYS_MS.length) {
      const jitter = Math.floor(Math.random() * 400);
      const waitMs = RETRY_BASE_DELAYS_MS[attempt] + jitter;
      console.warn(`[bake-fillers] HTTP 429 rate-limited, backing off ${waitMs}ms (attempt ${attempt + 1}/3)`);
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Fish HTTP ${res.status}: ${errBody.slice(0, 160)}`);
    }

    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }
  throw new Error('Exhausted Fish HTTP 429 retries');
}

async function bakeCollection({
  label,
  specs,
  outputDir,
  buildUrl,
  minDurationMs,
  maxDurationMs,
  pcmOptions,
  force,
  dryRun,
  fishOptions,
}) {
  if (dryRun) {
    console.log(`[dry-run] ${label}: ${specs.length} entries -> ${outputDir}`);
    return;
  }

  await fs.mkdir(outputDir, { recursive: true });
  const manifest = [];
  let synthesizedCount = 0;
  let skippedCount = 0;

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const pcmPath = path.join(outputDir, `${spec.id}.pcm`);
    const exists = fsSync.existsSync(pcmPath);

    let pcmBuf;
    if (exists && !force) {
      pcmBuf = await fs.readFile(pcmPath);
      if (pcmBuf.byteLength > 0) {
        skippedCount += 1;
        const durationMs = Math.round((pcmBuf.byteLength / (SAMPLE_RATE_HZ * 2)) * 1000);
        console.log(`[skip:${label}] ${spec.id}.pcm (${pcmBuf.byteLength} bytes, ${durationMs}ms)`);
        manifest.push({
          id: spec.id,
          category: spec.category,
          text: spec.text,
          durationMs,
          mood: spec.mood,
          ...(spec.gainDb !== undefined ? { gainDb: spec.gainDb } : {}),
          ...(spec.vfx !== undefined ? { vfx: spec.vfx } : {}),
          ...(spec.outfitFilter !== undefined ? { outfitFilter: spec.outfitFilter } : {}),
          audioUrl: buildUrl(spec.id, pcmBuf),
          byteLength: pcmBuf.byteLength,
        });
        continue;
      }
    }

    const ttsInput = spec.ttsText ?? spec.text;
    const itemSpeed = Math.min(
      MAX_FISH_SPEED,
      Math.max(MIN_FISH_SPEED, Number((fishOptions.speed + (spec.speedDelta ?? 0)).toFixed(2))),
    );
    const rawBuf = await synthesizeFishHttp(ttsInput, { ...fishOptions, speed: itemSpeed });
    pcmBuf = processPcm24Le(rawBuf, { ...pcmOptions, gainDb: spec.gainDb ?? 0 });
    await fs.writeFile(pcmPath, pcmBuf);
    synthesizedCount += 1;

    const durationMs = Math.round((pcmBuf.byteLength / (SAMPLE_RATE_HZ * 2)) * 1000);
    if (pcmBuf.byteLength === 0 || durationMs < minDurationMs || durationMs >= maxDurationMs) {
      throw new Error(
        `Duration out of bounds (${minDurationMs}..${maxDurationMs}ms) for ${label} ${spec.id}: ${pcmBuf.byteLength} bytes, ${durationMs}ms`,
      );
    }
    console.log(
      `[baked:${label}] ${spec.id}.pcm (${synthesizedCount}/${specs.length}) -> ${pcmBuf.byteLength} bytes (${durationMs}ms, speed=${itemSpeed}, gainDb=${spec.gainDb ?? 0})`,
    );

    manifest.push({
      id: spec.id,
      category: spec.category,
      text: spec.text,
      durationMs,
      mood: spec.mood,
      ...(spec.gainDb !== undefined ? { gainDb: spec.gainDb } : {}),
      ...(spec.vfx !== undefined ? { vfx: spec.vfx } : {}),
      ...(spec.outfitFilter !== undefined ? { outfitFilter: spec.outfitFilter } : {}),
      audioUrl: buildUrl(spec.id, pcmBuf),
      byteLength: pcmBuf.byteLength,
    });

    if (i < specs.length - 1) {
      await sleep(INTER_REQUEST_DELAY_MS);
    }
  }

  const manifestPath = path.join(outputDir, 'manifest.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const totalBytes = manifest.reduce((acc, m) => acc + m.byteLength, 0);
  const durations = manifest.map((m) => m.durationMs);
  console.log(
    `[done:${label}] ${manifest.length} ready (baked=${synthesizedCount}, skipped=${skippedCount}, totalBytes=${totalBytes}, minMs=${Math.min(...durations)}, maxMs=${Math.max(...durations)})`,
  );
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const dryRun = args.has('--dry-run');
  const onlyFoley = args.has('--only-foley');
  const withFoley = args.has('--with-foley') || onlyFoley;
  const runFillers = !onlyFoley;

  loadEnvIntoProcess();

  const apiKey = process.env.NEEKO_TTS_API_KEY?.trim() || '';
  const voiceId = process.env.NEEKO_TTS_VOICE_ID?.trim() || '';
  const model = process.env.NEEKO_FISH_MODEL?.trim() || 's2.1-pro-free';
  const httpUrl = process.env.NEEKO_FISH_HTTP_URL?.trim() || 'https://api.fish.audio/v1/tts';
  const speed = resolveFishSpeechSpeed(process.env.NEEKO_FISH_SPEED?.trim());

  if (!dryRun && (!apiKey || !voiceId)) {
    throw new Error('Missing NEEKO_TTS_API_KEY or NEEKO_TTS_VOICE_ID in environment / .env');
  }
  console.log(
    `[bake-fillers] model=${model} speed=${speed} sampleRate=${SAMPLE_RATE_HZ} fillers=${FILLER_SPECS.length} foley=${FOLEY_SPECS.length} force=${force} dryRun=${dryRun}`,
  );

  const fishOptions = { apiKey, voiceId, model, httpUrl, speed };

  if (runFillers) {
    await bakeCollection({
      label: 'fillers',
      specs: FILLER_SPECS,
      outputDir: FILLERS_OUTPUT_DIR,
      buildUrl: buildFillerAudioUrl,
      minDurationMs: 400,
      maxDurationMs: 6_000,
      pcmOptions: { silenceThreshold: 260, fadeInMs: 15, fadeOutMs: 40, prePadMs: 20, postPadMs: 40 },
      force,
      dryRun,
      fishOptions,
    });
  }

  if (withFoley) {
    await bakeCollection({
      label: 'foley',
      specs: FOLEY_SPECS,
      outputDir: FOLEY_OUTPUT_DIR,
      buildUrl: (id, buf) => `/audio/foley/${id}.pcm?v=${fillerContentHash8(buf)}`,
      minDurationMs: 150,
      maxDurationMs: 3_000,
      pcmOptions: { silenceThreshold: 110, fadeInMs: 8, fadeOutMs: 8, prePadMs: 10, postPadMs: 15 },
      force,
      dryRun,
      fishOptions,
    });
  }
}

main().catch((err) => {
  console.error('[bake-fillers] failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
