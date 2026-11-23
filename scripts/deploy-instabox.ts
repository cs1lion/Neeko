import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_ALLOWED_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
]);

const ALLOWED_DIR_PREFIXES = [
  'packages/protocol/',
  'packages/memory/',
  'apps/brain/',
  'soul/',
] as const;

export function shouldIncludeInBrainBundle(rawRelPath: string): boolean {
  const normalized = rawRelPath.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized) return false;

  const base = path.posix.basename(normalized);
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base.endsWith('.sqlite') ||
    base.endsWith('.sqlite-wal') ||
    base.endsWith('.sqlite-shm') ||
    base.endsWith('.db') ||
    base.endsWith('.test.ts')
  ) {
    return false;
  }

  if (
    normalized.includes('/node_modules/') ||
    normalized.startsWith('node_modules/') ||
    normalized.includes('/.git/') ||
    normalized.startsWith('.git/') ||
    normalized.includes('/.ryugi/') ||
    normalized.startsWith('.ryugi/') ||
    normalized.includes('/__tests__/') ||
    normalized.includes('/dist/')
  ) {
    return false;
  }

  if (ROOT_ALLOWED_FILES.has(normalized)) {
    return true;
  }

  return ALLOWED_DIR_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export interface BrainRuntimeEnvConfig {
  readonly brainPort?: number;
  readonly brainHost?: string;
  readonly dataDir?: string;
  readonly cloudSleepMode?: boolean;
  readonly llmBaseUrl?: string;
  readonly llmModel?: string;
  readonly llmPersonaBaseUrl?: string;
  readonly llmPersonaModel?: string;
  readonly llmDailyTokenBudget?: number;
  readonly githubAllowedRepos?: string;
  readonly gatewayBaseUrl?: string;
  readonly timezone?: string;
}

export function renderRuntimeEnvFile(config: BrainRuntimeEnvConfig): string {
  // Strictly emit non-secret runtime parameters only; secret values live exclusively in InstaBox Org Secrets
  const entries: Array<[string, string | undefined]> = [
    ['NODE_ENV', 'production'],
    ['NEEKO_BRAIN_HOST', config.brainHost ?? '0.0.0.0'],
    ['NEEKO_BRAIN_PORT', String(config.brainPort ?? 4101)],
    ['NEEKO_DATA_DIR', config.dataDir ?? '/data/neeko'],
    ['NEEKO_CLOUD_SLEEP_MODE', String(config.cloudSleepMode ?? true)],
    ['NEEKO_LLM_BASE_URL', config.llmBaseUrl],
    ['NEEKO_LLM_MODEL', config.llmModel],
    ['NEEKO_LLM_PERSONA_BASE_URL', config.llmPersonaBaseUrl],
    ['NEEKO_LLM_PERSONA_MODEL', config.llmPersonaModel],
    [
      'NEEKO_LLM_DAILY_TOKEN_BUDGET',
      config.llmDailyTokenBudget !== undefined
        ? String(config.llmDailyTokenBudget)
        : undefined,
    ],
    ['NEEKO_GITHUB_ALLOWED_REPOS', config.githubAllowedRepos],
    ['NEEKO_GATEWAY_URL', config.gatewayBaseUrl],
    ['NEEKO_TIMEZONE', config.timezone ?? 'Asia/Shanghai'],
  ];

  const lines = [
    '# Non-secret Neeko Brain runtime configuration (/data/neeko/runtime.env, chmod 600)',
    '# Long-lived API keys MUST be configured as InstaBox Org Secrets, NEVER in this file.',
  ];

  for (const [key, val] of entries) {
    if (val !== undefined && val !== '') {
      const clean = String(val).replace(/[\r\n]/g, ' ');
      lines.push(`${key}=${clean}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export interface BrainSystemdUnitOptions {
  readonly appDir?: string;
  readonly runtimeEnvPath?: string;
  readonly serviceUser?: string;
}

export function renderBrainSystemdUnit(options: BrainSystemdUnitOptions = {}): string {
  const appDir = (options.appDir ?? '/opt/neeko-brain').replace(/\/+$/, '');
  const runtimeEnvPath = options.runtimeEnvPath ?? '/data/neeko/runtime.env';
  const serviceUser = options.serviceUser ?? 'root';

  return [
    `# Setup note: ensure runtime env has strict permissions before starting:`,
    `#   chmod 600 ${runtimeEnvPath}`,
    `[Unit]`,
    `Description=Neeko Always-On Brain Service`,
    `After=network-online.target`,
    `Wants=network-online.target`,
    ``,
    `[Service]`,
    `Type=simple`,
    `User=${serviceUser}`,
    `WorkingDirectory=${appDir}`,
    `ExecStart=/bin/bash -lc 'set -a && source ${runtimeEnvPath} && set +a && exec node ${appDir}/node_modules/tsx/dist/cli.mjs ${appDir}/apps/brain/src/main.ts'`,
    `Restart=always`,
    `RestartSec=5`,
    `StandardOutput=journal`,
    `StandardError=journal`,
    ``,
    `[Install]`,
    `WantedBy=multi-user.target`,
    ``,
  ].join('\n');
}

export function verifyBrainHealthEnvReady(payload: unknown): {
  readonly ok: boolean;
  readonly missing: string[];
} {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, missing: ['invalidHealthSchema'] };
  }
  const h = payload as Record<string, unknown>;
  const envReady =
    typeof h.envReady === 'object' && h.envReady !== null && !Array.isArray(h.envReady)
      ? (h.envReady as Record<string, unknown>)
      : null;

  if (
    h.service !== 'neeko-brain' ||
    typeof h.ok !== 'boolean' ||
    typeof h.dataDirWritable !== 'boolean' ||
    !envReady ||
    typeof envReady.llmKeyPresent !== 'boolean' ||
    typeof envReady.githubTokenPresent !== 'boolean' ||
    typeof envReady.soulLoaded !== 'boolean'
  ) {
    return { ok: false, missing: ['invalidHealthSchema'] };
  }

  const missing: string[] = [];
  if (!h.ok) missing.push('ok');
  if (!h.dataDirWritable) missing.push('dataDirWritable');
  if (!envReady.llmKeyPresent) missing.push('envReady.llmKeyPresent');
  if (!envReady.githubTokenPresent) missing.push('envReady.githubTokenPresent');
  if (!envReady.soulLoaded) missing.push('envReady.soulLoaded');
  return {
    ok: missing.length === 0,
    missing,
  };
}

async function collectBundleFiles(repoRoot: string): Promise<string[]> {
  const files: string[] = [];
  async function walk(relDir: string): Promise<void> {
    const absDir = path.join(repoRoot, relDir);
    const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const clean = `${rel.replace(/\\/g, '/')}/`;
        if (
          clean === 'node_modules/' ||
          clean === '.git/' ||
          clean === '.ryugi/' ||
          clean === 'apps/client/' ||
          clean === 'apps/gateway/' ||
          clean === 'docs/' ||
          clean === 'devlog/'
        ) {
          continue;
        }
        await walk(rel);
      } else if (entry.isFile() && shouldIncludeInBrainBundle(rel)) {
        files.push(rel.replace(/\\/g, '/'));
      }
    }
  }
  await walk('');
  files.sort();
  return files;
}

export interface DeployCliDeps {
  readonly repoRoot?: string;
  readonly log?: (line: string) => void;
  readonly execCmd?: (file: string, args: readonly string[]) => string;
}

export async function runDeployCli(
  argv: readonly string[],
  deps: DeployCliDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const repoRoot = deps.repoRoot ?? process.cwd();
  const dryRun = argv.includes('--dry-run');
  const withSnapshot = argv.includes('--snapshot');

  const boxIdx = argv.indexOf('--box');
  const boxName =
    boxIdx >= 0 && argv[boxIdx + 1]
      ? argv[boxIdx + 1]!
      : process.env.INSTABOX_BOX_NAME ?? 'neeko-brain';

  const bundleFiles = await collectBundleFiles(repoRoot);
  const runtimeEnv = renderRuntimeEnvFile({
    brainPort: Number(process.env.NEEKO_BRAIN_PORT ?? 4101),
    brainHost: '0.0.0.0',
    dataDir: '/data/neeko',
    cloudSleepMode: true,
    llmBaseUrl: process.env.NEEKO_LLM_BASE_URL,
    llmModel: process.env.NEEKO_LLM_MODEL,
    llmPersonaBaseUrl: process.env.NEEKO_LLM_PERSONA_BASE_URL,
    llmPersonaModel: process.env.NEEKO_LLM_PERSONA_MODEL,
    llmDailyTokenBudget: process.env.NEEKO_LLM_DAILY_TOKEN_BUDGET
      ? Number(process.env.NEEKO_LLM_DAILY_TOKEN_BUDGET)
      : 200_000,
    githubAllowedRepos: process.env.NEEKO_GITHUB_ALLOWED_REPOS,
    gatewayBaseUrl: process.env.NEEKO_GATEWAY_URL,
    timezone: process.env.NEEKO_TIMEZONE ?? 'Asia/Shanghai',
  });
  const systemdUnit = renderBrainSystemdUnit({
    appDir: '/opt/neeko-brain',
    runtimeEnvPath: '/data/neeko/runtime.env',
  });

  if (dryRun) {
    log(`[deploy:brain] DRY RUN target box: ${boxName}`);
    log(`[deploy:brain] Bundle includes ${bundleFiles.length} runtime files (excludes client/gateway/.env/sqlite).`);
    log(`[deploy:brain] Target /data/neeko/runtime.env (chmod 600):\n${runtimeEnv}`);
    log(`[deploy:brain] Target /etc/systemd/system/neeko-brain.service:\n${systemdUnit}`);
    if (withSnapshot) {
      log(`[deploy:brain] Snapshot step (--snapshot): instabox snapshot save ${boxName}`);
    }
    return 0;
  }

  const execCmd =
    deps.execCmd ??
    ((file: string, args: readonly string[]) =>
      execFileSync(file, [...args], { encoding: 'utf8', stdio: 'pipe' }));

  const stagingDir = path.join(repoRoot, '.tmp-brain-bundle');
  await fs.rm(stagingDir, { recursive: true, force: true });
  await fs.mkdir(stagingDir, { recursive: true });
  try {
    for (const rel of bundleFiles) {
      const src = path.join(repoRoot, rel);
      const dst = path.join(stagingDir, rel);
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
    }

    log(`[deploy:brain] Uploading runtime bundle (${bundleFiles.length} files) to box "${boxName}"...`);
    execCmd('instabox', ['exec', boxName, '--', 'mkdir -p /opt/neeko-brain /data/neeko/memory /data/neeko/workspace']);
    execCmd('instabox', ['cp', stagingDir, `${boxName}:/opt/neeko-brain`]);

    const runtimeEnvLocal = path.join(stagingDir, 'runtime.env');
    const unitLocal = path.join(stagingDir, 'neeko-brain.service');
    await fs.writeFile(runtimeEnvLocal, runtimeEnv, 'utf8');
    await fs.writeFile(unitLocal, systemdUnit, 'utf8');

    execCmd('instabox', ['cp', runtimeEnvLocal, `${boxName}:/data/neeko/runtime.env`]);
    execCmd('instabox', ['cp', unitLocal, `${boxName}:/etc/systemd/system/neeko-brain.service`]);
    execCmd('instabox', [
      'exec',
      boxName,
      '--',
      'chmod 600 /data/neeko/runtime.env && cd /opt/neeko-brain && pnpm install --frozen-lockfile --filter @neeko/brain... --filter neeko-monorepo && systemctl daemon-reload && systemctl enable --now neeko-brain.service && systemctl restart neeko-brain.service',
    ]);

    const internalToken = process.env.NEEKO_INTERNAL_TOKEN?.trim() ?? '';
    const healthRaw = execCmd('instabox', [
      'exec',
      boxName,
      '--',
      `curl -fsS -H "x-neeko-internal-token: ${internalToken}" http://127.0.0.1:4101/internal/health`,
    ]);
    const healthJson = JSON.parse(healthRaw) as unknown;
    const check = verifyBrainHealthEnvReady(healthJson);
    log(`[deploy:brain] envReady check ok=${check.ok} missing=${JSON.stringify(check.missing)}`);
    if (!check.ok) {
      return 1;
    }

    if (withSnapshot) {
      const snapName = `neeko-brain-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      execCmd('instabox', ['snapshot', 'save', boxName, '--name', snapName]);
      log(`[deploy:brain] Snapshot saved: ${snapName}`);
    }

    return 0;
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

const entrypointArg = process.argv[1];
const isEntrypoint =
  typeof entrypointArg === 'string' &&
  entrypointArg.length > 0 &&
  pathToFileURL(path.resolve(entrypointArg)).href === import.meta.url;

if (isEntrypoint) {
  void runDeployCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
