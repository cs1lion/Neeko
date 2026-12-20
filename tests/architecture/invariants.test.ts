import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../../scripts/sync-notion.js';
import {
  IMMUTABLE_SECURITY_CORE_RULES,
  classifySelfEvoTier,
  findProtectedSecurityCoreHits,
} from '../../apps/brain/src/self-evo-guard.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const WORKSPACE_PACKAGE_DIRS = [
  'packages/protocol',
  'packages/memory',
  'packages/model-pool',
  'packages/live2d',
  'packages/telemetry',
  'packages/rendering-core',
  'packages/vrm-adapter',
  'apps/client',
  'apps/rendering-lab',
  'apps/showcase',
  'apps/gateway',
  'apps/brain',
  'apps/model-gateway',
  'apps/mcp-host',
] as const;

const FORBIDDEN_AI_SDK_SPECIFIERS = [
  'openai',
  '@anthropic-ai/',
  '@google/genai',
  '@google/generative-ai',
  '@ai-sdk/',
  'cohere-ai',
  'langchain',
  '@langchain/',
] as const;

const NETWORK_SPECIFIERS = new Set([
  'node:http',
  'node:https',
  'node:net',
  'node:tls',
  'node:dgram',
  'node:dns',
  'http',
  'https',
  'net',
  'tls',
  'dgram',
  'dns',
  'undici',
  'ws',
]);

function walkTsFiles(dir: string, options: { includeTests?: boolean } = {}): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      if (!options.includeTests && entry.name === '__tests__') continue;
      results.push(...walkTsFiles(full, options));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      if (!options.includeTests && /\.test\.(ts|tsx)$/.test(entry.name)) continue;
      results.push(full);
    }
  }
  return results;
}

function parseSourceFile(filePath: string): ts.SourceFile {
  const code = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, scriptKind);
}

function extractImportSpecifiers(sf: ts.SourceFile): Array<{ specifier: string; line: number }> {
  const out: Array<{ specifier: string; line: number }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      out.push({ specifier: node.moduleSpecifier.text, line });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      out.push({ specifier: node.arguments[0].text, line });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function matchesForbiddenSdk(specifier: string): boolean {
  return FORBIDDEN_AI_SDK_SPECIFIERS.some((prefix) =>
    prefix.endsWith('/') ? specifier.startsWith(prefix) : specifier === prefix || specifier.startsWith(`${prefix}/`),
  );
}

function rel(filePath: string): string {
  return path.relative(REPO_ROOT, filePath).replace(/\\/g, '/');
}

describe('Monorepo architecture invariants', () => {
  it('Rule 1: zero AI vendor SDK dependencies or imports across all packages and apps', () => {
    const pkgViolations: string[] = [];
    const importViolations: string[] = [];

    for (const pkgDir of WORKSPACE_PACKAGE_DIRS) {
      const pkgJsonPath = path.join(REPO_ROOT, pkgDir, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const depNames = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ];
      for (const dep of depNames) {
        if (matchesForbiddenSdk(dep)) {
          pkgViolations.push(`${pkgDir}/package.json: ${dep}`);
        }
      }

      for (const file of walkTsFiles(path.join(REPO_ROOT, pkgDir, 'src'))) {
        const sf = parseSourceFile(file);
        for (const imp of extractImportSpecifiers(sf)) {
          if (matchesForbiddenSdk(imp.specifier)) {
            importViolations.push(`${rel(file)}:${imp.line} imports "${imp.specifier}"`);
          }
        }
      }
    }

    expect(pkgViolations).toEqual([]);
    expect(importViolations).toEqual([]);
  });

  it('Rule 2: packages/protocol stays zero-network, zero-FS, and zero-OTel', () => {
    const forbidden = new Set([
      ...NETWORK_SPECIFIERS,
      'node:fs',
      'node:fs/promises',
      'fs',
      'fs/promises',
      '@neeko/telemetry',
    ]);
    const violations: string[] = [];

    for (const file of walkTsFiles(path.join(REPO_ROOT, 'packages/protocol/src'))) {
      const sf = parseSourceFile(file);
      for (const imp of extractImportSpecifiers(sf)) {
        if (forbidden.has(imp.specifier) || imp.specifier.startsWith('@opentelemetry/')) {
          violations.push(`${rel(file)}:${imp.line} imports "${imp.specifier}"`);
        }
      }
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'fetch'
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${rel(file)}:${line} calls fetch()`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });

  it('Rule 3: packages/memory stays offline-testable (zero network I/O, zero OTel)', () => {
    const violations: string[] = [];

    for (const file of walkTsFiles(path.join(REPO_ROOT, 'packages/memory/src'))) {
      const sf = parseSourceFile(file);
      for (const imp of extractImportSpecifiers(sf)) {
        if (
          NETWORK_SPECIFIERS.has(imp.specifier) ||
          imp.specifier === '@neeko/telemetry' ||
          imp.specifier.startsWith('@opentelemetry/')
        ) {
          violations.push(`${rel(file)}:${imp.line} imports "${imp.specifier}"`);
        }
      }
      const visit = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'fetch'
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${rel(file)}:${line} calls fetch()`);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });

  it('Rule 4: @neeko/telemetry and @opentelemetry/* are server-only and @opentelemetry/api stays pinned to 1.9.0', () => {
    const telemetryPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'packages/telemetry/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(telemetryPkg.dependencies?.['@opentelemetry/api']).toBe('1.9.0');

    const allowedConsumers = new Set([
      'apps/gateway',
      'apps/brain',
      'apps/model-gateway',
      'apps/mcp-host',
      'packages/telemetry',
    ]);
    const violations: string[] = [];

    for (const pkgDir of WORKSPACE_PACKAGE_DIRS) {
      if (allowedConsumers.has(pkgDir)) continue;
      const pkg = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, pkgDir, 'package.json'), 'utf8'),
      ) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const depNames = [
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ];
      for (const dep of depNames) {
        if (dep === '@neeko/telemetry' || dep.startsWith('@opentelemetry/')) {
          violations.push(`${pkgDir}/package.json depends on ${dep}`);
        }
      }

      for (const file of walkTsFiles(path.join(REPO_ROOT, pkgDir, 'src'))) {
        const sf = parseSourceFile(file);
        for (const imp of extractImportSpecifiers(sf)) {
          if (imp.specifier === '@neeko/telemetry' || imp.specifier.startsWith('@opentelemetry/')) {
            violations.push(`${rel(file)}:${imp.line} imports "${imp.specifier}"`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('Rule 5: apps/client keeps secrets out, engine headless, useFrame allocation/setState-clean, and Bloom gl.info honest', () => {
    const clientSrc = path.join(REPO_ROOT, 'apps/client/src');
    const engineDir = path.join(clientSrc, 'engine');
    const violations: string[] = [];

    for (const file of walkTsFiles(clientSrc)) {
      const sf = parseSourceFile(file);

      // 5a. Zero process.env access in browser source
      const visitEnv = (node: ts.Node) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'process' &&
          node.name.text === 'env'
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${rel(file)}:${line} accesses process.env`);
        }
        ts.forEachChild(node, visitEnv);
      };
      visitEnv(sf);

      // 5b. engine/ must not depend on scene/, audio/, components/, live/, or session/
      if (file.startsWith(engineDir + path.sep)) {
        for (const imp of extractImportSpecifiers(sf)) {
          if (/^\.\.\/(scene|audio|components|live|session)(\/|$)/.test(imp.specifier)) {
            violations.push(`${rel(file)}:${imp.line} engine reverse-imports "${imp.specifier}"`);
          }
        }
      }

      // 5c. Inside useFrame(...) callbacks, forbid new Date(...) and React setXxx(...) state setters
      const visitUseFrame = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'useFrame' &&
          node.arguments[0]
        ) {
          const callback = node.arguments[0];
          const inspectBody = (inner: ts.Node) => {
            if (
              ts.isNewExpression(inner) &&
              ts.isIdentifier(inner.expression) &&
              inner.expression.text === 'Date'
            ) {
              const line = sf.getLineAndCharacterOfPosition(inner.getStart(sf)).line + 1;
              violations.push(`${rel(file)}:${line} allocates new Date() inside useFrame`);
            }
            if (
              ts.isCallExpression(inner) &&
              ts.isIdentifier(inner.expression) &&
              /^set[A-Z]/.test(inner.expression.text)
            ) {
              const line = sf.getLineAndCharacterOfPosition(inner.getStart(sf)).line + 1;
              violations.push(
                `${rel(file)}:${line} calls React setter ${inner.expression.text}() inside useFrame`,
              );
            }
            ts.forEachChild(inner, inspectBody);
          };
          inspectBody(callback);
        }
        ts.forEachChild(node, visitUseFrame);
      };
      visitUseFrame(sf);
    }

    // 5d. SelectiveBloomEffect wraps composer.render() with gl.info.autoReset = false + gl.info.reset()
    const bloomSource = fs.readFileSync(
      path.join(clientSrc, 'scene/SelectiveBloomEffect.tsx'),
      'utf8',
    );
    expect(bloomSource).toContain('gl.info.autoReset = false');
    expect(bloomSource).toContain('gl.info.reset()');

    expect(violations).toEqual([]);
  });

  it('Rule 6: zero explicit `any` types in non-test package/app TypeScript sources', () => {
    const violations: string[] = [];

    for (const pkgDir of WORKSPACE_PACKAGE_DIRS) {
      for (const file of walkTsFiles(path.join(REPO_ROOT, pkgDir, 'src'))) {
        const sf = parseSourceFile(file);
        const visit = (node: ts.Node) => {
          if (node.kind === ts.SyntaxKind.AnyKeyword) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            violations.push(`${rel(file)}:${line} uses explicit any`);
          }
          ts.forEachChild(node, visit);
        };
        visit(sf);
      }
    }

    expect(violations).toEqual([]);
  });

  it('Rule 7: brain-store time ORDER BY queries include deterministic tie-breakers & Promise.allSettled results are never discarded', () => {
    const orderBySources = [
      { relPath: 'apps/brain/src/brain-store.ts', filePath: path.join(REPO_ROOT, 'apps/brain/src/brain-store.ts') },
      {
        relPath: 'packages/memory/src/storage/sqlite-repo.ts',
        filePath: path.join(REPO_ROOT, 'packages/memory/src/storage/sqlite-repo.ts'),
      },
    ];
    const orderByViolations: string[] = [];

    for (const source of orderBySources) {
      if (!fs.existsSync(source.filePath)) continue;
      const storeSf = parseSourceFile(source.filePath);
      const visitSql = (node: ts.Node) => {
        let text: string | null = null;
        if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) {
          text = node.text;
        } else if (ts.isTemplateExpression(node)) {
          text = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ');
        }
        if (text && /\bORDER\s+BY\b/i.test(text)) {
          const idx = text.search(/\bORDER\s+BY\b/i);
          const clause = text.slice(idx);
          if (
            /\b(created_at|next_fire_at|requested_at|updated_at)\b/i.test(clause) &&
            !/\b(rowid|seq|id)\b/i.test(clause)
          ) {
            const line =
              storeSf.getLineAndCharacterOfPosition(node.getStart(storeSf)).line + 1;
            orderByViolations.push(`${source.relPath}:${line} -> ${clause.trim()}`);
          }
        }
        ts.forEachChild(node, visitSql);
      };
      visitSql(storeSf);
    }
    expect(orderByViolations).toEqual([]);

    const allSettledViolations: string[] = [];
    for (const file of walkTsFiles(path.join(REPO_ROOT, 'apps/brain/src'))) {
      const sf = parseSourceFile(file);
      const visitSettled = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'Promise' &&
          node.expression.name.text === 'allSettled'
        ) {
          let cursor: ts.Node | undefined = node.parent;
          while (
            cursor &&
            (ts.isAwaitExpression(cursor) ||
              ts.isParenthesizedExpression(cursor) ||
              ts.isVoidExpression(cursor))
          ) {
            cursor = cursor.parent;
          }
          if (cursor && ts.isExpressionStatement(cursor)) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
            allSettledViolations.push(`${rel(file)}:${line} discards Promise.allSettled result`);
          }
        }
        ts.forEachChild(node, visitSettled);
      };
      visitSettled(sf);
    }
    expect(allSettledViolations).toEqual([]);
  });

  it('Rule 8: gateway has no permissive CORS headers and static-assets never calls readFile/readFileSync', () => {
    const corsViolations: string[] = [];
    for (const file of walkTsFiles(path.join(REPO_ROOT, 'apps/gateway/src'))) {
      const content = fs.readFileSync(file, 'utf8');
      if (/access-control-allow-origin/i.test(content)) {
        corsViolations.push(rel(file));
      }
    }
    expect(corsViolations).toEqual([]);

    const staticAssetsSf = parseSourceFile(path.join(REPO_ROOT, 'apps/gateway/src/static-assets.ts'));
    const readFileViolations: string[] = [];
    const visitStatic = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const fnName = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : '';
        if (fnName === 'readFile' || fnName === 'readFileSync') {
          const line = staticAssetsSf.getLineAndCharacterOfPosition(node.getStart(staticAssetsSf)).line + 1;
          readFileViolations.push(`apps/gateway/src/static-assets.ts:${line} calls ${fnName}()`);
        }
      }
      ts.forEachChild(node, visitStatic);
    };
    visitStatic(staticAssetsSf);
    expect(readFileViolations).toEqual([]);
  });

  it('Rule 9: deploy/mcp-host/docker-compose.yml keeps coding-sandbox and browser-runtime network/secret-isolated', () => {
    const compose = fs.readFileSync(
      path.join(REPO_ROOT, 'deploy/mcp-host/docker-compose.yml'),
      'utf8',
    );
    const servicesIdx = compose.indexOf('\nservices:');
    const networksIdx = compose.indexOf('\nnetworks:');
    expect(servicesIdx).toBeGreaterThanOrEqual(0);
    expect(networksIdx).toBeGreaterThan(servicesIdx);

    const servicesBlock = compose.slice(servicesIdx, networksIdx);
    const extractService = (name: string): string => {
      const marker = `\n  ${name}:`;
      const start = servicesBlock.indexOf(marker);
      expect(start).toBeGreaterThanOrEqual(0);
      const rest = servicesBlock.slice(start + marker.length);
      const next = rest.search(/\n  [a-z0-9-]+:/);
      return next === -1 ? rest : rest.slice(0, next);
    };

    const extractNetworks = (serviceBlock: string): string[] => {
      const match = serviceBlock.match(/\n    networks:\r?\n((?:      - .+\r?\n?)+)/);
      if (!match?.[1]) return [];
      return match[1]
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*-\s*/, '').trim())
        .filter(Boolean);
    };

    const codingSandbox = extractService('coding-sandbox');
    const browserRuntime = extractService('browser-runtime');

    const codingNets = new Set(extractNetworks(codingSandbox));
    const browserNets = new Set(extractNetworks(browserRuntime));
    expect(codingNets.size).toBeGreaterThan(0);
    expect(browserNets.size).toBeGreaterThan(0);
    const overlap = [...codingNets].filter((n) => browserNets.has(n));
    expect(overlap).toEqual([]);

    for (const secret of ['NEEKO_MCP_HOST_AUTH_TOKEN', 'NEEKO_MCP_CALLBACK_SECRET']) {
      expect(codingSandbox).not.toContain(secret);
      expect(browserRuntime).not.toContain(secret);
    }
    expect(codingSandbox).not.toContain('X11VNC_');
  });

  it('Rule 10: optional docs/devlog hygiene and non-broken AGENTS.md markdown links', () => {
    const currentStatePath = path.join(REPO_ROOT, 'docs/CURRENT_STATE.md');
    if (fs.existsSync(currentStatePath)) {
      const lines = fs.readFileSync(currentStatePath, 'utf8').split(/\r?\n/).length;
      expect(lines).toBeLessThanOrEqual(80);
    }

    const devlogDir = path.join(REPO_ROOT, 'devlog');
    if (fs.existsSync(devlogDir)) {
      const devlogs = fs
        .readdirSync(devlogDir)
        .filter((name) => /^\d{3}-.*\.md$/.test(name))
        .sort();
      for (const file of devlogs) {
        const text = fs.readFileSync(path.join(devlogDir, file), 'utf8');
        const { frontmatter } = parseFrontmatter(text);
        for (const field of ['title', 'date', 'phase', 'status'] as const) {
          const val = frontmatter[field];
          expect(typeof val === 'string' && val.trim().length > 0, `devlog/${file} missing ${field}`).toBe(
            true,
          );
        }
      }
    }

    const agentsFiles = [
      'AGENTS.md',
      'apps/brain/AGENTS.md',
      'apps/client/AGENTS.md',
      'apps/gateway/AGENTS.md',
    ]
      .map((p) => path.join(REPO_ROOT, p))
      .filter((p) => fs.existsSync(p));

    const brokenLinks: string[] = [];
    const staleRefs: string[] = [];
    const forbiddenStaleTokens = [
      'hardening.test.ts',
      'CODING_STANDARDS.md',
      'GLOSSARY.md',
    ];
    for (const file of agentsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const token of forbiddenStaleTokens) {
        if (content.includes(token)) {
          staleRefs.push(`${rel(file)} references deleted/stale "${token}"`);
        }
      }
      const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
      for (const match of content.matchAll(linkRegex)) {
        const target = match[1]?.trim() ?? '';
        if (
          !target ||
          target.startsWith('http://') ||
          target.startsWith('https://') ||
          target.startsWith('file://') ||
          target.startsWith('#')
        ) {
          continue;
        }
        const targetPath = target.split('#')[0]!;
        const resolved = path.resolve(path.dirname(file), targetPath);
        if (!fs.existsSync(resolved)) {
          brokenLinks.push(`${rel(file)} -> (${target})`);
        }
      }
    }
    expect(brokenLinks).toEqual([]);
    expect(staleRefs).toEqual([]);
  });

  it('Rule 13: packages/memory/src never reverse-imports apps/*, @neeko brain/gateway/client/mcp-host, or telemetry', () => {
    const memorySrc = path.join(REPO_ROOT, 'packages/memory/src');
    const forbiddenPackage = /^@neeko\/(?:brain|gateway|client|mcp-host)(?:\/|$)/;
    const violations: string[] = [];

    const checkSpecifier = (filePath: string, specifier: string, line: number) => {
      if (
        forbiddenPackage.test(specifier) ||
        specifier === '@neeko/telemetry' ||
        specifier.startsWith('@opentelemetry/') ||
        specifier.startsWith('apps/') ||
        specifier.startsWith('../../apps/') ||
        specifier.startsWith('../../../apps/')
      ) {
        violations.push(`${rel(filePath)}:${line} imports "${specifier}"`);
        return;
      }
      if (specifier.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filePath), specifier);
        const relResolved = rel(resolved);
        if (relResolved.startsWith('apps/') || relResolved.startsWith('packages/telemetry/')) {
          violations.push(`${rel(filePath)}:${line} imports "${specifier}" (-> ${relResolved})`);
        }
      }
    };

    for (const file of walkTsFiles(memorySrc)) {
      const sf = parseSourceFile(file);
      for (const imp of extractImportSpecifiers(sf)) {
        checkSpecifier(file, imp.specifier, imp.line);
      }
    }

    expect(violations).toEqual([]);
  });

  it('Rule 11: governed-brain external tool ToolFacts always keep untrusted: true', () => {
    const gbPath = path.join(REPO_ROOT, 'apps/brain/src/governed-brain.ts');
    const sf = parseSourceFile(gbPath);
    const violations: string[] = [];

    const visit = (node: ts.Node) => {
      if (
        ts.isIfStatement(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'isExternal'
      ) {
        const checkFactsPush = (inner: ts.Node) => {
          if (
            ts.isCallExpression(inner) &&
            ts.isPropertyAccessExpression(inner.expression) &&
            ts.isIdentifier(inner.expression.expression) &&
            inner.expression.expression.text === 'facts' &&
            inner.expression.name.text === 'push' &&
            inner.arguments[0] &&
            ts.isObjectLiteralExpression(inner.arguments[0])
          ) {
            const untrustedProp = inner.arguments[0].properties.find(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ts.isIdentifier(p.name) &&
                p.name.text === 'untrusted',
            );
            const isTrueLiteral =
              untrustedProp &&
              ts.isPropertyAssignment(untrustedProp) &&
              untrustedProp.initializer.kind === ts.SyntaxKind.TrueKeyword;
            if (!isTrueLiteral) {
              const line = sf.getLineAndCharacterOfPosition(inner.getStart(sf)).line + 1;
              violations.push(`apps/brain/src/governed-brain.ts:${line} external facts.push missing untrusted: true`);
            }
          }
          ts.forEachChild(inner, checkFactsPush);
        };
        checkFactsPush(node.thenStatement);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(violations).toEqual([]);
  });

  it('Rule 12: every Immutable Security Core rule names a real file on disk (no dangling auth*/csrf* vacuum)', () => {
    const dangling: string[] = [];
    const missing: string[] = [];
    const matcherViolations: string[] = [];

    for (const rule of IMMUTABLE_SECURITY_CORE_RULES) {
      if (/[*?]/.test(rule.pattern)) {
        dangling.push(`${rule.id}: wildcard pattern "${rule.pattern}" is forbidden`);
        continue;
      }
      if (rule.pattern.includes('\\') || rule.pattern.startsWith('./')) {
        dangling.push(`${rule.id}: non-canonical pattern "${rule.pattern}"`);
      }
      const absolute = path.join(REPO_ROOT, rule.pattern);
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
        missing.push(`${rule.id}: ${rule.pattern}`);
      }
      if (!rule.matches(rule.pattern)) {
        matcherViolations.push(`${rule.id}: matcher does not match its own pattern`);
      }
      if (findProtectedSecurityCoreHits([rule.pattern]).length !== 1) {
        matcherViolations.push(`${rule.id}: protected-hit lookup failed for "${rule.pattern}"`);
      }
      if (classifySelfEvoTier([rule.pattern]) !== 'L4') {
        matcherViolations.push(`${rule.id}: tier classification is not L4 for "${rule.pattern}"`);
      }
    }

    const mustProtect = [
      'apps/gateway/src/owner-auth.ts',
      'apps/gateway/src/feishu-webhook.ts',
      'apps/gateway/src/http-utils.ts',
      'apps/brain/src/http-utils.ts',
      'apps/brain/src/tools/mcp-endpoint-guard.ts',
      'apps/brain/src/tools/mcp-plugin.ts',
      'apps/brain/src/tools/remote-task-plugin.ts',
      'apps/brain/src/tools/ssrf-guard.ts',
      'apps/brain/src/self-evo-guard.ts',
      'apps/mcp-host/src/git-receipt.ts',
      'apps/mcp-host/src/verification-runner.ts',
      'scripts/ci/check-hygiene.mjs',
      'scripts/ci/run-typecheck.mjs',
      'scripts/verify-closure.ts',
      'apps/brain/src/__tests__/brain-core.test.ts',
      'apps/brain/src/__tests__/governed-brain-redlines.test.ts',
      'packages/telemetry/src/__tests__/redacting-span-processor.test.ts',
      'vitest.config.ts',
      'tsconfig.base.json',
      'tsconfig.scripts.json',
      'tsconfig.tests.json',
      'apps/brain/tsconfig.json',
      'packages/protocol/tsconfig.json',
      'tests/architecture/invariants.test.ts',
    ];
    const protectedPatterns = new Set(IMMUTABLE_SECURITY_CORE_RULES.map((rule) => rule.pattern));
    const missingCritical = mustProtect.filter((p) => !protectedPatterns.has(p));

    expect(dangling).toEqual([]);
    expect(missing).toEqual([]);
    expect(matcherViolations).toEqual([]);
    expect(missingCritical).toEqual([]);
    expect(protectedPatterns.size).toBeGreaterThanOrEqual(53);
  });

  it('Rule 14: packages/live2d stays isolated from apps/*, AI SDKs, telemetry, three, and React', () => {
    const live2dRoot = path.join(REPO_ROOT, 'packages/live2d/src');
    expect(fs.existsSync(live2dRoot)).toBe(true);
    const files = walkTsFiles(live2dRoot, { includeTests: true });
    expect(files.length).toBeGreaterThan(0);

    const forbiddenPrefixes = [
      'apps/',
      '@neeko/client',
      '@neeko/gateway',
      '@neeko/brain',
      '@neeko/mcp-host',
      '@neeko/telemetry',
      '@opentelemetry/',
      'three',
      'react',
      'react-dom',
      '@react-three/',
      '@pixiv/',
      ...FORBIDDEN_AI_SDK_SPECIFIERS,
    ];

    const violations: string[] = [];
    for (const filePath of files) {
      const sf = parseSourceFile(filePath);
      const imports = extractImportSpecifiers(sf);
      for (const imp of imports) {
        if (forbiddenPrefixes.some((prefix) => imp.specifier === prefix || imp.specifier.startsWith(prefix))) {
          violations.push(`${rel(filePath)}:${imp.line} forbidden import "${imp.specifier}"`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
