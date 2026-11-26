const PUNCTUATION_ONLY_RE =
  /^[。！？!?，,、；;：:…—~\-.\s'"“”‘’·•/\\|()（）[\]{}<>]+$/;

/**
 * Final Gateway defense before sending text to Fish Audio / MiniMax TTS:
 * - Strips any accidental `<act ...>` / `</act>` / unclosed `<act...` anywhere in text.
 * - Strips `*action*`, `（笑）`, `[叹气]`, Markdown syntax, and raw Unicode emojis.
 * - Returns `''` when the cleaned text is empty or punctuation-only so TTS calls are skipped.
 */
export function sanitizeTtsText(
  raw: string,
  options: { readonly keepSingleAsteriskText?: boolean } = {},
): string {
  if (!raw) return '';

  const stageAsteriskReplacement = options.keepSingleAsteriskText ? '$1' : '';
  const cleaned = raw
    // 1. Strip complete/closing `<act...>` tags anywhere and trailing truncated `<act...`
    .replace(/<\s*\/?\s*act\b[^>]*>/gi, '')
    .replace(/<\s*act\b[^>]*$/gi, '')
    // 2. Strip bracketed stage directions / cues & Markdown syntax
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[[^\]\n]{1,18}\]/g, '')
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

  if (!cleaned || PUNCTUATION_ONLY_RE.test(cleaned)) {
    return '';
  }

  return cleaned;
}
