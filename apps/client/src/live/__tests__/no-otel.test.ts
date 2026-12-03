import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const clientRoot = fileURLToPath(new URL('../../../', import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === '__tests__') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe('apps/client zero OTel SDK guarantee', () => {
  it('declares no @opentelemetry dependency in package.json', () => {
    const pkg = JSON.parse(readFileSync(path.join(clientRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    expect(names.filter((name) => name.startsWith('@opentelemetry/'))).toEqual([]);
  });

  it('never imports @opentelemetry in browser source (engine included)', () => {
    const offenders = walk(path.join(clientRoot, 'src')).filter((file) =>
      readFileSync(file, 'utf8').includes('@opentelemetry/'),
    );
    expect(offenders).toEqual([]);
  });

  it(
    'builds a production bundle with no @opentelemetry modules',
    async () => {
      const { build } = await import('vite');
      const result = await build({
        root: clientRoot,
        configFile: path.join(clientRoot, 'vite.config.ts'),
        logLevel: 'silent',
        build: { write: false, emptyOutDir: false },
      });
      const builds = (
        Array.isArray(result) ? result : [result]
      ) as Array<{
        output?: Array<{
          code?: string;
          modules?: Record<string, unknown>;
          fileName?: string;
        }>;
      }>;
      const chunks = builds.flatMap((entry) => entry.output ?? []);
      expect(chunks.length).toBeGreaterThan(0);

      const offenders: string[] = [];
      for (const chunk of chunks) {
        if (chunk.fileName?.includes('@opentelemetry')) offenders.push(chunk.fileName);
        if (chunk.code?.includes('@opentelemetry')) offenders.push(`${chunk.fileName ?? 'chunk'}:code`);
        for (const id of Object.keys(chunk.modules ?? {})) {
          if (id.includes('@opentelemetry')) offenders.push(id);
        }
      }
      expect(offenders).toEqual([]);
    },
    120_000,
  );
});
