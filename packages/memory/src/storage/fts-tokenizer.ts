const zhSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;

function extractSpecialSymbolTokens(lower: string): string[] {
  const tokens: string[] = [];

  for (const m of lower.matchAll(/(?:^|[^a-z0-9])(c\+\+)(?=$|[^a-z0-9])/g)) {
    if (m[1]) tokens.push('cplus2x');
  }
  for (const m of lower.matchAll(/(?:^|[^a-z0-9])(c#)(?=$|[^a-z0-9])/g)) {
    if (m[1]) tokens.push('csharp1x');
  }
  for (const m of lower.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g)) {
    const year = m[1]!;
    const month = m[2]!.padStart(2, '0');
    const day = m[3]!.padStart(2, '0');
    tokens.push(`date${year}x${month}x${day}`);
  }
  return tokens;
}

function stripSpecialSymbolsForBaseScan(lower: string): string {
  return lower
    .replace(/(^|[^a-z0-9])c\+\+(?=$|[^a-z0-9])/g, '$1 ')
    .replace(/(^|[^a-z0-9])c#(?=$|[^a-z0-9])/g, '$1 ')
    .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ');
}

function extractCjkTokens(text: string, includeSegmenterWords: boolean): string[] {
  const tokens: string[] = [];
  const cjkRuns = text.match(/[一-鿿㐀-䶿]+/g) ?? [];

  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }

    if (includeSegmenterWords && zhSegmenter) {
      for (const seg of zhSegmenter.segment(run)) {
        const w = seg.segment.trim();
        if (w.length >= 2) {
          tokens.push(w);
        }
      }
    }

    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2));
    }
  }

  return tokens;
}

function extractAsciiTokens(text: string): string[] {
  return (text.match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 0);
}

/**
 * Produces normalized space-separated tokens for SQLite FTS5 indexing:
 * - Special technical/date tokens (`C++` -> `cplus2x`, `C#` -> `csharp1x`, `2026-12-03` -> `date2026x12x03`)
 * - `Intl.Segmenter('zh-CN')` word tokens + overlapping CJK 2-grams
 * - Lowercased alphanumeric words (including date components in index)
 */
export function tokenizeForFtsIndex(rawText: string): string {
  const lower = rawText.toLowerCase();
  const ordered = new Set<string>();

  for (const tok of extractSpecialSymbolTokens(lower)) {
    ordered.add(tok);
  }
  for (const m of lower.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/g)) {
    ordered.add(m[1]!);
    ordered.add(m[2]!.padStart(2, '0'));
    ordered.add(m[3]!.padStart(2, '0'));
  }
  for (const tok of extractCjkTokens(lower, true)) {
    ordered.add(tok);
  }
  for (const tok of extractAsciiTokens(stripSpecialSymbolsForBaseScan(lower))) {
    ordered.add(tok);
  }

  return Array.from(ordered).join(' ');
}

/**
 * Builds a syntax-error-proof SQLite FTS5 `MATCH` expression from arbitrary user text
 * by double-quoting sanitized tokens and joining with `OR`.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  const lower = rawQuery.trim().toLowerCase();
  if (!lower) return null;

  const ordered = new Set<string>();
  for (const tok of extractSpecialSymbolTokens(lower)) {
    ordered.add(tok);
  }
  // Proper nouns / technical tokens before CJK bigrams so the 24-term cap
  // never truncates an ASCII entity in a long mixed-language query.
  for (const tok of extractAsciiTokens(stripSpecialSymbolsForBaseScan(lower))) {
    ordered.add(tok);
  }
  for (const tok of extractCjkTokens(lower, false)) {
    ordered.add(tok);
  }

  const safeTerms = Array.from(ordered)
    .map((term) => term.replace(/[^a-z0-9一-鿿㐀-䶿]/gi, ''))
    .filter((term) => term.length > 0)
    .slice(0, 24)
    .map((term) => `"${term.replace(/"/g, '""')}"`);

  if (safeTerms.length === 0) {
    return null;
  }
  return safeTerms.join(' OR ');
}
