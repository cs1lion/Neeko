import { sanitizeTtsText } from './tts-text-sanitizer.js';

/**
 * Strip Markdown formatting, `<act>` headers, emojis, and parenthetical stage
 * directions so TTS speaks clean conversational text without reading `*`, `#`,
 * or `（笑）` literally.
 */
export function stripSpokenMarkdown(raw: string): string {
  return sanitizeTtsText(raw, { keepSingleAsteriskText: true });
}

const STRONG_BREAK_RE = /[。！？!?；;\n～~]/;
const SOFT_BREAK_RE = /[，,]/;

/**
 * Splits streaming LLM text deltas into natural spoken chunks for low-TTFA TTS:
 * - First chunk flushes aggressively once >= 6 chars hit sentence punctuation (or >= 12 chars on comma).
 * - Subsequent chunks flush on sentence-ending punctuation or >= 45 chars at latest comma/space.
 */
export class SentenceChunker {
  private buffer = '';
  private firstSent = false;
  private readonly preserveFishEmotionTags: boolean;

  constructor(options: { readonly preserveFishEmotionTags?: boolean } = {}) {
    this.preserveFishEmotionTags = options.preserveFishEmotionTags === true;
  }

  public reset(): void {
    this.buffer = '';
    this.firstSent = false;
  }

  public push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;

    const emitted: string[] = [];
    while (this.buffer.length > 0) {
      const cleaned = sanitizeTtsText(this.buffer, {
        preserveFishEmotionTags: this.preserveFishEmotionTags,
      });
      if (!cleaned) {
        // Hold partial `[tag` fragments until closing `]` arrives or exceeds tag length
        if (this.preserveFishEmotionTags && /\[[^\]\n]{0,24}$/.test(this.buffer)) {
          break;
        }
        this.buffer = '';
        break;
      }

      const cutIdx = this.findCutIndex(this.buffer);
      if (cutIdx === -1) break;

      const slice = sanitizeTtsText(this.buffer.slice(0, cutIdx + 1), {
        preserveFishEmotionTags: this.preserveFishEmotionTags,
      });
      this.buffer = this.buffer.slice(cutIdx + 1);
      if (slice.length > 0) {
        this.firstSent = true;
        emitted.push(slice);
      }
    }
    return emitted;
  }

  public flush(): string[] {
    const rest = sanitizeTtsText(this.buffer, {
      preserveFishEmotionTags: this.preserveFishEmotionTags,
    });
    this.buffer = '';
    if (!rest) return [];
    this.firstSent = true;
    return [rest];
  }

  private findCutIndex(buf: string): number {
    let inBracket = false;
    if (!this.firstSent) {
      let visibleCount = 0;
      for (let i = 0; i < buf.length; i += 1) {
        const ch = buf[i]!;
        if (ch === '[') inBracket = true;
        else if (ch === ']') {
          inBracket = false;
          continue;
        }
        if (inBracket) continue;
        if (!/[\s*`#()（）]/.test(ch)) {
          visibleCount += 1;
        }
        if (visibleCount >= 6 && STRONG_BREAK_RE.test(ch)) {
          return i;
        }
        if (visibleCount >= 12 && SOFT_BREAK_RE.test(ch)) {
          return i;
        }
      }
      return -1;
    }

    for (let i = 0; i < buf.length; i += 1) {
      const ch = buf[i]!;
      if (ch === '[') inBracket = true;
      else if (ch === ']') inBracket = false;
      if (!inBracket && STRONG_BREAK_RE.test(ch)) {
        return i;
      }
    }

    if (buf.length >= 45 && !/\[[^\]\n]{0,24}$/.test(buf)) {
      for (let i = buf.length - 1; i >= 12; i -= 1) {
        if (SOFT_BREAK_RE.test(buf[i]!) || buf[i] === ' ') {
          return i;
        }
      }
      return buf.length - 1;
    }
    return -1;
  }
}
