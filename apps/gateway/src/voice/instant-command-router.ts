import type { InstantCommandKind, VoiceBodyOutfit } from '@neeko/protocol';

export const INSTANT_COMMAND_MAX_CHARS = 10;

const STRIP_PUNCT_RE = /[\s。！？!?，,、；;：:~…．.·'"“”‘’（）()【】\[\]-]+/g;

const CANCEL_BG_TASK_RE =
  /(?:别查了|不用查了|不要查了|别找了|不用找了|别管了|算了|取消任务|取消查询|取消吧|cancel|nevermind)/i;

const BARGE_IN_STOP_RE =
  /^(?:停|停下|停一下|停一停|暂停|打住|闭嘴|别说了|先别说|等等|等一下|等下|等会|等一会|等会儿|stop|wait|holdon|quiet|shutup)$/i;

const TOGGLE_MUTE_RE =
  /^(?:静音|闭麦|先静音|帮我静音|开启静音|取消静音|开麦|mute|unmute)$/i;
const UNMUTE_RE = /^(?:取消静音|开麦|unmute)$/i;

const TOGGLE_CAMERA_RE =
  /^(?:开镜头|关镜头|打开摄像头|关闭摄像头|看镜头|关掉镜头|别看镜头)$/i;
const CAMERA_OFF_RE = /^(?:关镜头|关闭摄像头|关掉镜头|别看镜头)$/i;

const SWITCH_BODY_MODE_RE =
  /^(?:切2d|切3d|切换2d|切换3d|换live2d|切live2d|换3d|切回3d|切回2d)$/i;
const BODY_MODE_LIVE2D_RE = /(?:2d|live2d)/i;

const SWITCH_OUTFIT_RE =
  /^(?:换睡衣|换日常服|换休闲装|换工作服|下班装|切工作模式|切下班模式)$/i;
const OUTFIT_WORK_RE = /(?:工作)/i;

export type ClientControlInstantCommandKind =
  | 'toggle_mute'
  | 'toggle_camera'
  | 'switch_body_mode'
  | 'switch_outfit';

export function isClientControlInstantCommand(
  command: InstantCommandKind | undefined,
): command is ClientControlInstantCommandKind {
  return (
    command === 'toggle_mute' ||
    command === 'toggle_camera' ||
    command === 'switch_body_mode' ||
    command === 'switch_outfit'
  );
}

export interface InstantCommandContext {
  readonly assistantBusy: boolean;
  readonly hasActiveBgTasks: boolean;
}

export interface InstantCommandMatch {
  readonly command: InstantCommandKind;
  readonly compactText: string;
  readonly muted?: boolean;
  readonly cameraEnabled?: boolean;
  readonly bodyMode?: 'vrm3d' | 'live2d';
  readonly outfit?: VoiceBodyOutfit;
}

/** Strips whitespace and punctuation for deterministic fast-brain matching. */
export function stripForFastMatch(text: string): string {
  return text.trim().replace(STRIP_PUNCT_RE, '').toLowerCase();
}

/**
 * 0ms deterministic voice control command matcher.
 * Guards against false positives in long conversational sentences via a strict
 * <= 10-char budget and session-context guards (`assistantBusy` / `hasActiveBgTasks`).
 */
export function matchInstantCommand(
  transcript: string,
  ctx: InstantCommandContext,
): InstantCommandMatch | null {
  const compact = stripForFastMatch(transcript);
  if (compact.length === 0 || compact.length > INSTANT_COMMAND_MAX_CHARS) {
    return null;
  }

  if (ctx.hasActiveBgTasks && CANCEL_BG_TASK_RE.test(compact)) {
    return { command: 'cancel_bg_task', compactText: compact };
  }

  if (ctx.assistantBusy && BARGE_IN_STOP_RE.test(compact)) {
    return { command: 'barge_in_stop', compactText: compact };
  }

  if (TOGGLE_MUTE_RE.test(compact)) {
    return { command: 'toggle_mute', compactText: compact, muted: !UNMUTE_RE.test(compact) };
  }

  if (TOGGLE_CAMERA_RE.test(compact)) {
    return {
      command: 'toggle_camera',
      compactText: compact,
      cameraEnabled: !CAMERA_OFF_RE.test(compact),
    };
  }

  if (SWITCH_BODY_MODE_RE.test(compact)) {
    return {
      command: 'switch_body_mode',
      compactText: compact,
      bodyMode: BODY_MODE_LIVE2D_RE.test(compact) ? 'live2d' : 'vrm3d',
    };
  }

  if (SWITCH_OUTFIT_RE.test(compact)) {
    return {
      command: 'switch_outfit',
      compactText: compact,
      outfit: OUTFIT_WORK_RE.test(compact) ? 'work' : 'off_duty',
    };
  }

  return null;
}

/**
 * Computes CJK/Unicode character bigram overlap in [0, 1] using
 * `|A ∩ B| / max(|A|, |B|)` so topic pivots or major continuations penalize reuse.
 */
export function computeCjkBigramOverlap(partialText: string, finalText: string): number {
  const a = stripForFastMatch(partialText);
  const b = stripForFastMatch(finalText);
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;

  const charsA = [...a];
  const charsB = [...b];
  if (charsA.length < 2 || charsB.length < 2) {
    return a === b ? 1 : 0;
  }

  const bigramsA = new Set<string>();
  for (let i = 0; i < charsA.length - 1; i += 1) {
    bigramsA.add(charsA[i]! + charsA[i + 1]!);
  }
  const bigramsB = new Set<string>();
  for (let i = 0; i < charsB.length - 1; i += 1) {
    bigramsB.add(charsB[i]! + charsB[i + 1]!);
  }

  let intersection = 0;
  for (const bg of bigramsA) {
    if (bigramsB.has(bg)) {
      intersection += 1;
    }
  }
  const denom = Math.max(bigramsA.size, bigramsB.size);
  return denom > 0 ? intersection / denom : 0;
}
