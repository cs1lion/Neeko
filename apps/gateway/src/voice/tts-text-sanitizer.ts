const PUNCTUATION_ONLY_RE =
  /^[。！？!?，,、；;：:…—~\-.\s'"“”‘’·•/\\|()（）[\]{}<>]+$/;

export const FISH_S2_ALLOWED_TAGS: ReadonlySet<string> = new Set([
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

const FISH_EMOTION_ALIASES: Readonly<Record<string, string>> = {
  cheerful: 'happy',
  joy: 'happy',
  joyful: 'happy',
  warm: 'soft',
  gentle: 'soft',
  relaxed: 'calm',
  focused: 'calm',
  serious: 'calm',
  nervous: 'shy',
  timid: 'shy',
  bashful: 'embarrassed',
  whispery: 'whisper',
  excitedly: 'excited',
};

/**
 * Maps an arbitrary per-segment `voiceEmotion` string to a whitelisted Fish S2
 * `[tag]` token, or `undefined` when it is not a safe known tag. Never echoes
 * unvalidated input into TTS control syntax.
 */
export function resolveFishEmotionTag(raw?: string): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 24 || !/^[a-z]+$/.test(normalized)) {
    return undefined;
  }
  if (FISH_S2_ALLOWED_TAGS.has(normalized)) return normalized;
  const mapped = Object.hasOwn(FISH_EMOTION_ALIASES, normalized)
    ? FISH_EMOTION_ALIASES[normalized]
    : undefined;
  return mapped && FISH_S2_ALLOWED_TAGS.has(mapped) ? mapped : undefined;
}

const UI_CHINESE_CUE_TAGS = new Set([
  '叹气',
  '轻笑',
  '笑',
  '偷笑',
  '吸气',
  '抽泣',
  '小声',
  '害羞',
  '打哈欠',
]);

function isUiBracketCue(inner: string): boolean {
  const normalized = inner.trim().toLowerCase();
  return FISH_S2_ALLOWED_TAGS.has(normalized) || UI_CHINESE_CUE_TAGS.has(normalized);
}

function stripBracketControlTokens(text: string, preserveFish: boolean): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === ']') {
      i += 1;
      continue;
    }
    if (ch !== '[') {
      out += ch;
      i += 1;
      continue;
    }
    const close = text.indexOf(']', i + 1);
    if (close === -1) {
      // Unclosed `[tag` / `[tag\n...` fragment: drop the opener instead of
      // forwarding a malformed Stage-Directive control token to TTS.
      i += 1;
      continue;
    }
    const inner = text.slice(i + 1, close);
    const normalized = inner.trim().toLowerCase();
    if (
      preserveFish &&
      inner.length <= 24 &&
      !inner.includes('\n') &&
      FISH_S2_ALLOWED_TAGS.has(normalized)
    ) {
      out += `[${normalized}]`;
    }
    i = close + 1;
  }
  return out;
}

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
  const cleaned = stripBracketControlTokens(
    raw
    // 1. Strip complete/closing `<act...>` / `<seg...>` tags anywhere and trailing truncated tags
    .replace(/<\s*\/?\s*(?:act|seg)\b[^>]*>/gi, '')
    .replace(/<\s*(?:act|seg)\b[^>]*$/gi, '')
    // 2. Strip bracketed stage directions / cues (optionally keeping Fish S2 tags) & Markdown syntax
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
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
    .trim(),
    preserveFish,
  )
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
 * Streaming filter that strips known `[tag]` cues (Fish S2 paralanguage tags and
 * Chinese vocal cues such as `[sigh]`, `[whispering]`, `[叹气]`) from UI text deltas
 * even if a bracket spans multiple SSE tokens, while preserving non-cue brackets
 * such as `[0]` or Markdown links `[label](url)`.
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
        if (closeIdx !== -1) {
          const inner = input.slice(i + 1, closeIdx);
          if (closeIdx - i <= 25 && !inner.includes('\n') && isUiBracketCue(inner)) {
            // Wait for one lookahead char if `]` is at chunk end to avoid stripping `[tag](url)`
            if (closeIdx + 1 >= input.length) {
              this.pending = input.slice(i);
              break;
            }
            if (input[closeIdx + 1] !== '(') {
              i = closeIdx;
              this.skipNextSpace = true;
              continue;
            }
          }
        } else {
          const remaining = input.slice(i);
          if (remaining.length <= 25 && !remaining.includes('\n')) {
            this.pending = remaining;
            break;
          }
        }
      }
      out += ch;
    }
    return out;
  }

  public flush(): string {
    const rest = this.pending;
    this.pending = '';
    const skipSpace = this.skipNextSpace;
    this.skipNextSpace = false;
    if (!rest) return '';
    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1);
      if (rest.length <= 26 && !inner.includes('\n') && isUiBracketCue(inner)) {
        return '';
      }
    }
    return skipSpace && rest.startsWith(' ') ? rest.slice(1) : rest;
  }
}
