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

export async function loadSoulDocument(customPath?: string): Promise<SoulLoadResult> {
  const explicitPath = customPath ?? process.env.NEEKO_SOUL_PATH;
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [
        path.resolve(process.cwd(), 'soul', 'SOUL.md'),
        path.resolve(process.cwd(), '..', '..', 'soul', 'SOUL.md'),
      ];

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
    content: DEFAULT_SOUL_EXCERPT,
    path: candidates[0] ?? 'soul/SOUL.md',
  };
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
