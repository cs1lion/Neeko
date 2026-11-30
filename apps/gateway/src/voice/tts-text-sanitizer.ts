const PUNCTUATION_ONLY_RE =
  /^[。！？!?，,、；;：:…—~\-.\s'"“”‘’·•/\\|()（）[\]{}<>]+$/;

const FISH_S2_ALLOWED_TAGS = new Set([
  'sigh',
  'laughs',
  'laughing',
  'chuckle',
  'giggle',
  'whisper',
  'whispering',
  'tsk',
  'inhale',
  'happy',
  'sad',
  'angry',
  'excited',
  'calm',
  'shy',
  'surprised',
  'proud',
  'teasing',
  'sleepy',
  'soft',
  'softly',
  'breathy',
  'embarrassed',
  'emphasis',
  'playful',
]);

/**
 * Final Gateway defense before sending text to Fish Audio / MiniMax TTS:
 * - Strips any accidental `<act ...>` / `</act>` / unclosed `<act...` anywhere in text.
 * - Strips `*action*`, `（笑）`, `[叹气]`, Markdown syntax, and raw Unicode emojis.
 * - Optionally preserves whitelisted Fish Audio S2 `[...]` paralanguage/emotion tags.
 * - Returns `''` when the cleaned text is empty or punctuation-only so TTS calls are skipped.
 */
export function sanitizeTtsText(
  raw: string,
  options: {
    readonly keepSingleAsteriskText?: boolean;
    readonly preserveFishEmotionTags?: boolean;
  } = {},
): string {
  if (!raw) return '';

  const stageAsteriskReplacement = options.keepSingleAsteriskText ? '$1' : '';
  const preserveFish = options.preserveFishEmotionTags === true;
  const cleaned = raw
    // 1. Strip complete/closing `<act...>` tags anywhere and trailing truncated `<act...`
    .replace(/<\s*\/?\s*act\b[^>]*>/gi, '')
    .replace(/<\s*act\b[^>]*$/gi, '')
    // 2. Strip bracketed stage directions / cues (optionally keeping Fish S2 tags) & Markdown syntax
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]\n]{1,24})\]/g, (full, inner: string) => {
      if (!preserveFish) return '';
      const normalized = inner.trim().toLowerCase();
      return FISH_S2_ALLOWED_TAGS.has(normalized) ? `[${normalized}]` : '';
    })
    .replace(/[（(][^）)\n]{1,18}[）)]/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]{1,24})\*/g, stageAsteriskReplacement)
    .replace(/__([^_]+)__/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(?:^|\s)[-*+]\s+/gm, ' ')
    // 3. Strip raw emojis, variation selectors, and ZWJ joiners
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE0E\uFE0F\u200D]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return '';
  }

  // Strip preserved Fish tags before checking whether any real spoken/vocal content remains
  const withoutFishTags = preserveFish
    ? cleaned.replace(/\[[a-z]+\]/g, '').trim()
    : cleaned;
  const hasPreservedFishTag = preserveFish && /\[[a-z]+\]/.test(cleaned);
  if (!hasPreservedFishTag && PUNCTUATION_ONLY_RE.test(withoutFishTags)) {
    return '';
  }
  if (!withoutFishTags && !hasPreservedFishTag) {
    return '';
  }

  return cleaned;
}

/**
 * Streaming filter that strips `[tag]` cues (such as `[sigh]`, `[whispering]`, `[叹气]`)
 * from UI text deltas even if a bracket spans multiple SSE tokens.
 */
export class StreamingBracketCueStripper {
  private pending = '';
  private skipNextSpace = false;

  public push(delta: string): string {
    if (!delta) return '';
    let out = '';
    const input = this.pending + delta;
    this.pending = '';

    for (let i = 0; i < input.length; i += 1) {
      const ch = input[i]!;
      if (this.skipNextSpace) {
        this.skipNextSpace = false;
        if (ch === ' ') {
          continue;
        }
      }
      if (ch === '[') {
        const closeIdx = input.indexOf(']', i + 1);
        if (closeIdx !== -1 && closeIdx - i <= 25 && !input.slice(i + 1, closeIdx).includes('\n')) {
          i = closeIdx;
          this.skipNextSpace = true;
          continue;
        }
        const remaining = input.slice(i);
        if (remaining.length <= 25 && !remaining.includes('\n') && !remaining.includes(']')) {
          this.pending = remaining;
          break;
        }
      }
      out += ch;
    }
    return out;
  }

  public flush(): string {
    const rest = this.pending;
    this.pending = '';
    this.skipNextSpace = false;
    return rest;
  }
}
