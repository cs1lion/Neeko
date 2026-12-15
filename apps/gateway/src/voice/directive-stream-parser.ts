import type { PerformanceAudioTrack, SegmentFitPolicy } from '@neeko/protocol';

export interface DirectiveStreamParserCallbacks {
  readonly onDirective?: (attrs: Record<string, string>) => void;
  readonly onText?: (text: string) => void;
}

export interface DirectiveStreamParserOptions {
  readonly maxTagLength?: number;
  readonly maxBodyChars?: number;
  /** When true, inline `<seg .../>` (and subsequent `<act .../>`) tags mid-stream start new segments. */
  readonly allowMultiSegment?: boolean;
  /** Hard cap on inline orchestration segments per turn to prevent token bloat. Defaults to 4. */
  readonly maxSegments?: number;
}

type ParserState =
  | 'INIT_WS'
  | 'CHECK_PREFIX'
  | 'BUFFER_TAG'
  | 'SKIP_BROKEN_TAG'
  | 'PASSTHROUGH'
  | 'INLINE_CHECK_PREFIX';

const DEFAULT_MAX_TAG_LENGTH = 240;
const DEFAULT_MAX_SEGMENTS = 4;
const LEGACY_NON_ASCII_SPILL_THRESHOLD = 180;

export const LEGACY_ACT_ATTRIBUTES = [
  'mood',
  'vfx',
  'eye',
  'motion',
  'combo',
  'outfit',
  'gaze',
  'blush',
] as const;

export const STRUCTURED_ACT_ATTRIBUTES = [
  'upper',
  'leftArm',
  'rightArm',
  'lower',
  'ear',
  'beat',
  'fitPolicy',
  'anticipationMs',
] as const;

const ACT_ATTR_KEY_ALIASES: Readonly<Record<string, string>> = {
  left_arm: 'leftArm',
  leftarm: 'leftArm',
  right_arm: 'rightArm',
  rightarm: 'rightArm',
  quiet_listen: 'quietListen',
  quietlisten: 'quietListen',
  fit: 'fitPolicy',
  fit_policy: 'fitPolicy',
  fitpolicy: 'fitPolicy',
  anticipation: 'anticipationMs',
  anticipation_ms: 'anticipationMs',
  anticipationms: 'anticipationMs',
  foley: 'foleyCategory',
  foley_category: 'foleyCategory',
  voice_emotion: 'voice',
  pause_ms: 'pause',
  pre_pause_ms: 'pause',
};

export interface DualTrackSegmentSplit {
  readonly audio: Omit<PerformanceAudioTrack, 'spokenText'>;
  readonly avatarRawAttrs: Record<string, string>;
}

const VALID_FIT_POLICIES = new Set<SegmentFitPolicy>(['auto', 'fit_audio', 'hold', 'oneshot']);

/**
 * Splits a parsed `<seg .../>` / `<act .../>` attribute map into two disjoint tracks:
 * - Audio Track (`voiceEmotion`, `speechSpeed`, `prePauseMs`, `foleyCue`)
 * - Avatar Track (all visual/embodiment attributes forwarded to `VoiceActionGuard`)
 */
export function extractDualTrackSegment(
  rawAttrs: Readonly<Record<string, string>>,
): DualTrackSegmentSplit {
  const avatarRawAttrs: Record<string, string> = {};
  let voiceEmotion: string | undefined;
  let speechSpeed: number | undefined;
  let prePauseMs: number | undefined;
  let foleyCue: string | undefined;

  for (const [rawKey, value] of Object.entries(rawAttrs)) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = ACT_ATTR_KEY_ALIASES[rawKey.toLowerCase()] ?? rawKey;

    if (key === 'voice') {
      voiceEmotion = trimmed;
      continue;
    }
    if (key === 'speed') {
      const parsed = Number.parseFloat(trimmed);
      if (Number.isFinite(parsed)) {
        speechSpeed = Math.min(2.0, Math.max(0.5, parsed));
      }
      continue;
    }
    if (key === 'pause') {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        prePauseMs = Math.min(1_200, Math.max(0, parsed));
      }
      continue;
    }
    if (key === 'foleyCategory') {
      foleyCue = trimmed;
      avatarRawAttrs[key] = trimmed;
      continue;
    }
    if (key === 'fitPolicy') {
      if (VALID_FIT_POLICIES.has(trimmed as SegmentFitPolicy)) {
        avatarRawAttrs[key] = trimmed;
      }
      continue;
    }
    if (key === 'anticipationMs') {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        avatarRawAttrs[key] = String(Math.min(300, Math.max(0, parsed)));
      }
      continue;
    }
    avatarRawAttrs[key] = trimmed;
  }

  return {
    audio: {
      ...(voiceEmotion ? { voiceEmotion } : {}),
      ...(speechSpeed !== undefined ? { speechSpeed } : {}),
      ...(prePauseMs !== undefined ? { prePauseMs } : {}),
      ...(foleyCue ? { foleyCue } : {}),
    },
    avatarRawAttrs,
  };
}

/**
 * Extracts `key="value"` / `key='value'` attributes from a closed `<act .../>` header,
 * normalizing snake_case/lowercase multi-channel aliases (`left_arm` -> `leftArm`, etc.).
 */
export function parseActAttributes(rawTag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawTag)) !== null) {
    const rawKey = match[1]!.trim();
    const key = ACT_ATTR_KEY_ALIASES[rawKey.toLowerCase()] ?? rawKey;
    const val = (match[2] ?? match[3] ?? '').trim();
    if (key && val) {
      attrs[key] = val;
    }
  }
  return attrs;
}

/**
 * Finite-state stream parser that extracts an optional leading `<act .../>`
 * control header across arbitrary LLM token chunk boundaries:
 * - Zero-buffering passthrough if the first non-whitespace char is not `<`.
 * - 5-char fast prefix check (`<act` + whitespace/`/`/`>`) so non-`<act` prefixes
 *   like `<3` flush immediately without waiting for 180 chars.
 * - Drops incomplete/oversized (`> 180` chars) `<act...` buffers safely so zero
 *   control tags or angle brackets ever reach TTS or client captions.
 */
export class DirectiveStreamParser {
  private readonly maxTagLength: number;
  private readonly maxBodyChars: number;
  private readonly allowMultiSegment: boolean;
  private readonly maxSegments: number;
  private readonly onDirective?: (attrs: Record<string, string>) => void;
  private readonly onText?: (text: string) => void;

  private state: ParserState = 'INIT_WS';
  private prefixBuf = '';
  private tagBuf = '';
  private closingTagBuf = false;
  private bodyText = '';
  private emittedDirectives = 0;

  constructor(
    callbacks: DirectiveStreamParserCallbacks = {},
    options: DirectiveStreamParserOptions = {},
  ) {
    this.onDirective = callbacks.onDirective;
    this.onText = callbacks.onText;
    this.maxTagLength = options.maxTagLength ?? DEFAULT_MAX_TAG_LENGTH;
    this.maxBodyChars = options.maxBodyChars ?? Number.POSITIVE_INFINITY;
    this.allowMultiSegment = options.allowMultiSegment === true;
    this.maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  }

  public getEmittedDirectiveCount(): number {
    return this.emittedDirectives;
  }

  private isRecognizedPrefix(lower: string, inline: boolean): boolean {
    if ('<seg'.startsWith(lower)) return true;
    if (!inline || this.allowMultiSegment) {
      if ('<act'.startsWith(lower)) return true;
    }
    return false;
  }

  private isClosingTagPrefix(lower: string): boolean {
    const match = /^<\s*\/\s*([a-z]*)$/.exec(lower);
    if (!match) return false;
    const name = match[1] ?? '';
    return 'seg'.startsWith(name) || 'act'.startsWith(name);
  }

  private isCompleteClosingTag(lower: string): boolean {
    return /^<\s*\/\s*(?:seg|act)$/.test(lower);
  }

  private isRecognizedTagStart(lower: string, inline: boolean): boolean {
    if (lower.startsWith('<seg') && /[\s/>]/.test(lower[4] ?? '')) return true;
    if ((!inline || this.allowMultiSegment) && lower.startsWith('<act') && /[\s/>]/.test(lower[4] ?? '')) {
      return true;
    }
    return false;
  }

  private emitDirectiveAttrs(rawTag: string): void {
    const attrs = parseActAttributes(rawTag);
    if (this.emittedDirectives < this.maxSegments) {
      this.emittedDirectives += 1;
      this.onDirective?.(attrs);
    }
  }

  public getBodyText(): string {
    return this.bodyText;
  }

  public getBodyCharCount(): number {
    return this.bodyText.length;
  }

  public push(chunk: string): string {
    if (!chunk) return '';
    let emitted = '';

    const emitBody = (text: string) => {
      if (!text) return;
      const remaining = this.maxBodyChars - this.bodyText.length;
      if (remaining <= 0) return;
      const sliced = remaining < text.length ? text.slice(0, remaining) : text;
      if (!sliced) return;
      this.bodyText += sliced;
      emitted += sliced;
      this.onText?.(sliced);
    };

    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i]!;

      if (this.state === 'PASSTHROUGH') {
        const nextLt = chunk.indexOf('<', i);
        if (nextLt === -1) {
          emitBody(chunk.slice(i));
          break;
        }
        if (nextLt > i) {
          emitBody(chunk.slice(i, nextLt));
        }
        this.prefixBuf = '<';
        this.state = 'INLINE_CHECK_PREFIX';
        i = nextLt;
        continue;
      }

      if (this.state === 'INLINE_CHECK_PREFIX') {
        this.prefixBuf += ch;
        const lower = this.prefixBuf.toLowerCase();

        if (this.prefixBuf === '<<') {
          // Flush only the first '<' so an escaped/nested `<<seg...` still gets parsed.
          this.prefixBuf = '<';
          emitBody('<');
          continue;
        }
        if (this.isClosingTagPrefix(lower)) {
          if (this.isCompleteClosingTag(lower)) {
            this.tagBuf = this.prefixBuf;
            this.prefixBuf = '';
            this.closingTagBuf = true;
            this.state = 'BUFFER_TAG';
          }
          continue;
        }

        if (lower.length <= 4) {
          if (!this.isRecognizedPrefix(lower, true)) {
            const flushed = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            emitBody(flushed);
          }
          continue;
        }

        if (this.isRecognizedTagStart(lower, true)) {
          if (ch === '>') {
            const raw = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            this.emitDirectiveAttrs(raw);
          } else {
            this.closingTagBuf = false;
            this.tagBuf = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'BUFFER_TAG';
          }
        } else {
          const flushed = this.prefixBuf;
          this.prefixBuf = '';
          this.state = 'PASSTHROUGH';
          emitBody(flushed);
        }
        continue;
      }

      if (this.state === 'INIT_WS') {
        if (/\s/.test(ch)) {
          continue;
        }
        if (ch === '<') {
          this.prefixBuf = '<';
          this.state = 'CHECK_PREFIX';
        } else {
          this.state = 'PASSTHROUGH';
          const nextLt = chunk.indexOf('<', i);
          if (nextLt === -1) {
            emitBody(chunk.slice(i));
            break;
          }
          emitBody(chunk.slice(i, nextLt));
          this.prefixBuf = '<';
          this.state = 'INLINE_CHECK_PREFIX';
          i = nextLt;
        }
        continue;
      }

      if (this.state === 'CHECK_PREFIX') {
        this.prefixBuf += ch;
        const lower = this.prefixBuf.toLowerCase();

        if (this.prefixBuf === '<<') {
          this.prefixBuf = '<';
          emitBody('<');
          continue;
        }
        if (this.isClosingTagPrefix(lower)) {
          if (this.isCompleteClosingTag(lower)) {
            this.tagBuf = this.prefixBuf;
            this.prefixBuf = '';
            this.closingTagBuf = true;
            this.state = 'BUFFER_TAG';
          }
          continue;
        }

        if (lower.length <= 4) {
          if (!this.isRecognizedPrefix(lower, false)) {
            const flushed = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            emitBody(flushed);
          }
          continue;
        }

        // 5th character fast decision: `<act ` / `<seg ` / `/` / `>` (and `\t`/`\n`)
        if (this.isRecognizedTagStart(lower, false)) {
          if (ch === '>') {
            const raw = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            this.emitDirectiveAttrs(raw);
          } else {
            this.closingTagBuf = false;
            this.tagBuf = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'BUFFER_TAG';
          }
        } else {
          const flushed = this.prefixBuf;
          this.prefixBuf = '';
          this.state = 'PASSTHROUGH';
          emitBody(flushed);
        }
        continue;
      }

      if (this.state === 'SKIP_BROKEN_TAG') {
        if (ch === '>' || ch === '\n') {
          this.state = 'PASSTHROUGH';
        } else if (ch.charCodeAt(0) > 0x7f) {
          this.state = 'PASSTHROUGH';
          i -= 1;
        }
        continue;
      }

      if (this.state === 'BUFFER_TAG') {
        if (this.tagBuf.length >= LEGACY_NON_ASCII_SPILL_THRESHOLD && ch.charCodeAt(0) > 0x7f) {
          // Oversized unclosed ASCII `<act...`/`<seg...` spilled into non-ASCII body text: drop tag and emit body
          this.tagBuf = '';
          this.state = 'PASSTHROUGH';
          i -= 1;
          continue;
        }
        this.tagBuf += ch;
        if (ch === '>') {
          const raw = this.tagBuf;
          this.tagBuf = '';
          this.state = 'PASSTHROUGH';
          if (this.closingTagBuf) {
            this.closingTagBuf = false;
          } else {
            this.emitDirectiveAttrs(raw);
          }
          continue;
        }
        if (this.tagBuf.length >= this.maxTagLength) {
          // Oversized unclosed tag: safely discard the broken buffer & trailing ASCII attrs
          this.tagBuf = '';
          this.closingTagBuf = false;
          this.state = 'SKIP_BROKEN_TAG';
        }
      }
    }

    return emitted;
  }

  public finish(): string {
    let flushed = '';
    if ((this.state === 'CHECK_PREFIX' || this.state === 'INLINE_CHECK_PREFIX') && this.prefixBuf) {
      const lower = this.prefixBuf.toLowerCase();
      if (
        !lower.startsWith('<act') &&
        !lower.startsWith('<seg') &&
        !this.isClosingTagPrefix(lower)
      ) {
        const remaining = this.maxBodyChars - this.bodyText.length;
        const safe =
          remaining <= 0
            ? ''
            : remaining < this.prefixBuf.length
              ? this.prefixBuf.slice(0, remaining)
              : this.prefixBuf;
        if (safe) {
          flushed = safe;
          this.bodyText += safe;
          this.onText?.(safe);
        }
      }
    }
    this.prefixBuf = '';
    this.tagBuf = '';
    this.closingTagBuf = false;
    this.state = 'PASSTHROUGH';
    return flushed;
  }
}
