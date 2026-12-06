import fs from 'node:fs/promises';
import path from 'node:path';

export interface SoulLoadResult {
  readonly loaded: boolean;
  readonly content: string;
  readonly path: string;
}

const DEFAULT_SOUL_EXCERPT = [
  '我是 Neeko，一个住在云端小房间（instabox.sh microVM）里的 3D 数字生命体。',
  '说话风格：自然口语化中文，俏皮机智、嘴硬心软，严禁客服腔与机械模板。',
].join('\n');

async function tryReadReadableFile(filePath: string): Promise<string | null> {
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

async function loadFirstExisting(
  candidates: readonly string[],
  fallbackContent: string,
  fallbackPath: string,
): Promise<SoulLoadResult> {
  for (const candidate of candidates) {
    const content = await tryReadReadableFile(candidate);
    if (content) {
      return {
        loaded: true,
        content,
        path: candidate,
      };
    }
  }

  return {
    loaded: false,
    content: fallbackContent,
    path: candidates[0] ?? fallbackPath,
  };
}

/**
 * Loads the foreground persona prompt (`soul/CORE.md` first, with backward-compatible
 * fallback to `soul/SOUL.md` when `CORE.md` is absent in custom test fixtures).
 */
export async function loadSoulDocument(customPath?: string): Promise<SoulLoadResult> {
  const explicitPath = customPath ?? process.env.NEEKO_SOUL_PATH;
  let candidates: string[];
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    candidates =
      path.basename(resolved) === 'CORE.md'
        ? [resolved, path.join(path.dirname(resolved), 'SOUL.md')]
        : [resolved];
  } else {
    candidates = [
      path.resolve(process.cwd(), 'soul', 'CORE.md'),
      path.resolve(process.cwd(), 'soul', 'SOUL.md'),
      path.resolve(process.cwd(), '..', '..', 'soul', 'CORE.md'),
      path.resolve(process.cwd(), '..', '..', 'soul', 'SOUL.md'),
    ];
  }

  return loadFirstExisting(candidates, DEFAULT_SOUL_EXCERPT, 'soul/CORE.md');
}

/**
 * Loads Tool-Brain-only routing rules (`soul/ops/tool-routing.md`).
 * Never injected into Stage B Persona Brain or Voice.
 */
export async function loadToolRoutingDocument(customPath?: string): Promise<SoulLoadResult> {
  const explicitPath = customPath ?? process.env.NEEKO_TOOL_ROUTING_PATH;
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [
        path.resolve(process.cwd(), 'soul', 'ops', 'tool-routing.md'),
        path.resolve(process.cwd(), '..', '..', 'soul', 'ops', 'tool-routing.md'),
      ];

  return loadFirstExisting(candidates, '', 'soul/ops/tool-routing.md');
}

export function combineSoulAndRules(soulContent: string, userRules: string): string {
  const parts: string[] = [];
  if (soulContent.trim().length > 0) {
    parts.push(soulContent.trim());
  }
  if (userRules.trim().length > 0) {
    parts.push(`Immutable User Rules:\n${userRules.trim()}`);
  }
  return parts.join('\n\n---\n\n');
}
