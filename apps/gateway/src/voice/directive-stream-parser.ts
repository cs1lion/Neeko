export interface DirectiveStreamParserCallbacks {
  readonly onDirective?: (attrs: Record<string, string>) => void;
  readonly onText?: (text: string) => void;
}

export interface DirectiveStreamParserOptions {
  readonly maxTagLength?: number;
  readonly maxBodyChars?: number;
}

type ParserState = 'INIT_WS' | 'CHECK_PREFIX' | 'BUFFER_TAG' | 'SKIP_BROKEN_TAG' | 'PASSTHROUGH';

const DEFAULT_MAX_TAG_LENGTH = 240;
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
] as const;

const ACT_ATTR_KEY_ALIASES: Readonly<Record<string, string>> = {
  left_arm: 'leftArm',
  leftarm: 'leftArm',
  right_arm: 'rightArm',
  rightarm: 'rightArm',
  quiet_listen: 'quietListen',
  quietlisten: 'quietListen',
};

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
  private readonly onDirective?: (attrs: Record<string, string>) => void;
  private readonly onText?: (text: string) => void;

  private state: ParserState = 'INIT_WS';
  private prefixBuf = '';
  private tagBuf = '';
  private bodyText = '';

  constructor(
    callbacks: DirectiveStreamParserCallbacks = {},
    options: DirectiveStreamParserOptions = {},
  ) {
    this.onDirective = callbacks.onDirective;
    this.onText = callbacks.onText;
    this.maxTagLength = options.maxTagLength ?? DEFAULT_MAX_TAG_LENGTH;
    this.maxBodyChars = options.maxBodyChars ?? Number.POSITIVE_INFINITY;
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
        emitBody(chunk.slice(i));
        break;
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
          emitBody(chunk.slice(i));
          break;
        }
        continue;
      }

      if (this.state === 'CHECK_PREFIX') {
        this.prefixBuf += ch;
        const lower = this.prefixBuf.toLowerCase();

        if (lower.length <= 4) {
          if (!'<act'.startsWith(lower)) {
            const flushed = this.prefixBuf;
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            emitBody(flushed);
          }
          continue;
        }

        // 5th character fast decision: `<act ` / `<act/` / `<act>` (and `\t`/`\n`)
        if (lower.startsWith('<act') && /[\s/>]/.test(lower[4]!)) {
          if (ch === '>') {
            const attrs = parseActAttributes(this.prefixBuf);
            this.prefixBuf = '';
            this.state = 'PASSTHROUGH';
            this.onDirective?.(attrs);
          } else {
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
          emitBody(chunk.slice(i));
          break;
        }
        continue;
      }

      if (this.state === 'BUFFER_TAG') {
        if (this.tagBuf.length >= LEGACY_NON_ASCII_SPILL_THRESHOLD && ch.charCodeAt(0) > 0x7f) {
          // Oversized unclosed ASCII `<act...` spilled into non-ASCII body text: drop tag and emit body
          this.tagBuf = '';
          this.state = 'PASSTHROUGH';
          emitBody(chunk.slice(i));
          break;
        }
        this.tagBuf += ch;
        if (ch === '>') {
          const attrs = parseActAttributes(this.tagBuf);
          this.tagBuf = '';
          this.state = 'PASSTHROUGH';
          this.onDirective?.(attrs);
          continue;
        }
        if (this.tagBuf.length >= this.maxTagLength) {
          // Oversized unclosed tag: safely discard the broken `<act...` buffer & trailing ASCII attrs
          this.tagBuf = '';
          this.state = 'SKIP_BROKEN_TAG';
        }
      }
    }

    return emitted;
  }

  public finish(): string {
    let flushed = '';
    if (this.state === 'CHECK_PREFIX' && this.prefixBuf) {
      if (!this.prefixBuf.toLowerCase().startsWith('<act')) {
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
    this.state = 'PASSTHROUGH';
    return flushed;
  }
}
