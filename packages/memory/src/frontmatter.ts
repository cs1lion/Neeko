export type FrontmatterScalar = string | number | boolean | null;
export type FrontmatterValue = FrontmatterScalar | string[];
export type FrontmatterRecord = Record<string, FrontmatterValue>;

export interface ParsedFrontmatterDocument {
  readonly frontmatter: FrontmatterRecord;
  readonly body: string;
}

function normalizeNewlines(input: string): string {
  return input.replace(/\r\n/g, '\n');
}

function parseQuotedOrScalar(raw: string): FrontmatterScalar {
  const trimmed = raw.trim();
  if (trimmed === 'null' || trimmed === '~') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;

  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }

  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }

  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const trimmed = raw.trim();
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item));
    }
  } catch {
    // Fallback below
  }

  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((part) => String(parseQuotedOrScalar(part) ?? ''))
    .filter((item) => item.length > 0);
}

/**
 * Zero-dependency YAML frontmatter parser compatible with CRLF/LF.
 * Strictly anchored at line 1 (`^---\r?\n`) so body `---` horizontal rules are never misparsed.
 */
export function parseFrontmatterDocument(markdown: string): ParsedFrontmatterDocument {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    return { frontmatter: {}, body: markdown };
  }

  const rawYaml = normalizeNewlines(match[1] ?? '');
  const rawBody = normalizeNewlines(match[2] ?? '');
  const lines = rawYaml.split('\n');
  const frontmatter: FrontmatterRecord = {};

  let currentArrayKey: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    if (currentArrayKey !== null && /^-\s+/.test(trimmed)) {
      const itemVal = parseQuotedOrScalar(trimmed.replace(/^-\s+/, ''));
      const existing = frontmatter[currentArrayKey];
      if (Array.isArray(existing) && itemVal !== null) {
        existing.push(String(itemVal));
      }
      continue;
    }

    currentArrayKey = null;
    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      continue;
    }

    const key = kvMatch[1]!;
    const rawValue = (kvMatch[2] ?? '').trim();

    if (rawValue === '') {
      frontmatter[key] = [];
      currentArrayKey = key;
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      frontmatter[key] = parseInlineArray(rawValue);
    } else {
      frontmatter[key] = parseQuotedOrScalar(rawValue);
    }
  }

  return {
    frontmatter,
    body: rawBody,
  };
}

function serializeValue(value: FrontmatterValue): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return JSON.stringify(value);
}

/**
 * Serializes frontmatter + body with normalized LF endings.
 */
export function serializeFrontmatterDocument(
  frontmatter: FrontmatterRecord,
  body: string,
): string {
  const keys = Object.keys(frontmatter);
  const yamlLines = keys.map((key) => `${key}: ${serializeValue(frontmatter[key] ?? null)}`);
  const cleanBody = normalizeNewlines(body).replace(/^\n+/, '');
  return `---\n${yamlLines.join('\n')}\n---\n${cleanBody}${cleanBody.endsWith('\n') || cleanBody.length === 0 ? '' : '\n'}`;
}
