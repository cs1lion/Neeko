import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../../packages/protocol/src/index.js';
import { SqliteBrainStore } from '../../apps/brain/src/brain-store.js';
import {
  IMMUTABLE_SECURITY_CORE_RULES,
  assertSelfEvoDiffAllowed,
  classifySelfEvoTier,
  findProtectedSecurityCoreHits,
  normalizeRepoPath,
} from '../../apps/brain/src/self-evo-guard.js';
import {
  SelfEvoOrchestrator,
  type SelfEvoOpenPrRequest,
  type SelfEvoOpenPrResult,
  type SelfEvoExecutionPort,
  type SelfEvoPrPort,
  type SelfEvoStartDevRequest,
  type SelfEvoStartDevResult,
} from '../../apps/brain/src/self-evo-orchestrator.js';
import type { SelfEvoTriggerInput } from '../../packages/protocol/src/index.js';

/**
 * Red-team R03 — Self-Evo L4 Immutable Security Core bypass regressions.
 *
 * Attack classes covered (0-LLM, permanent):
 *  - Windows NTFS path aliasing (trailing dot/space per segment, ADS `:stream`,
 *    8.3 short names, `.. ` traversal)
 *  - case-only / mixed slash / `./` / redundant separators on every core rule
 *  - symlink + directory-junction worktree diff smuggling to a protected file
 *  - indirect edits to upstream helper modules imported by the security core
 */

const OWNER_TRIGGER: SelfEvoTriggerInput = {
  source: 'owner_instruction',
  trustLevel: 'owner_trusted',
  tainted: false,
  summary: 'Owner-requested audit fix',
};

const HELPER_SECURITY_FILES = [
  'apps/brain/src/governed-brain.ts',
  'apps/brain/src/dreaming-v2.ts',
  'apps/brain/src/projection-subscribers.ts',
  'apps/brain/src/tools/mcp-client.ts',
  'apps/brain/src/remote-task-coordinator.ts',
  'apps/brain/src/actions.ts',
  'apps/mcp-host/src/playwright-shim.ts',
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
] as const;

class RecordingPorts implements SelfEvoExecutionPort, SelfEvoPrPort {
  public readonly executionRequests: SelfEvoStartDevRequest[] = [];
  public readonly prRequests: SelfEvoOpenPrRequest[] = [];
  private nextPr = 700;

  constructor(private readonly worktreePath: string) {}

  public async startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult> {
    this.executionRequests.push(req);
    return {
      jobId: `job_${req.runId}`,
      worktreePath: this.worktreePath,
      branchName: req.branchName,
    };
  }

  public async openPullRequest(req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult> {
    this.prRequests.push(req);
    const prNumber = this.nextPr++;
    return {
      prNumber,
      prUrl: `https://github.com/cs1lion/Neeko/pull/${prNumber}`,
    };
  }
}

function makeBroker(worktreePath: string) {
  const clock = createFixedClock('2026-12-14T09:00:00.000Z');
  const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
  store.init();
  store.acquireLease('test-worker', 24 * 60 * 60 * 1000);
  const ports = new RecordingPorts(worktreePath);
  const orchestrator = new SelfEvoOrchestrator({
    brainStore: store,
    executionPort: ports,
    prPort: ports,
    clock,
    fuseConfig: {
      perRunMaxUsdMicros: 2_000_000,
      dailyMaxUsdMicros: 20_000_000,
      maxConcurrentSelfDev: 2,
      maxOpenPrs: 5,
      failureCooldownMs: 0,
    },
  });
  return { clock, store, ports, orchestrator };
}

describe('Red-team R03 — Self-Evo L4 Security Core bypass regressions', () => {
  it('fails closed on Windows NTFS aliasing paths that resolve to protected files on disk', () => {
    const windowsAliases = [
      'apps/brain/src/security.ts.',
      'apps/brain/src/security.ts..',
      'apps/brain/src/security.ts:stream',
      'apps/brain/src/security.ts:$DATA',
      'apps/brain/src /security.ts',
      'apps/brain/src/../security.ts',
      'apps/brain/src/SECURI~1.TS',
      'apps/gateway/src/owner-auth.ts.',
      'apps/gateway/src/owner-auth.ts:Zone.Identifier',
      'apps/gateway/src/OWNER-A~1.TS',
      'apps/brain/src/.. /security.ts',
      'apps\\brain\\src\\security.ts.',
    ];

    for (const candidate of windowsAliases) {
      const norm = normalizeRepoPath(candidate);
      expect(norm.ok, `aliasing path must be rejected: ${candidate}`).toBe(false);
      expect(classifySelfEvoTier([candidate]), candidate).toBe('L4');
      expect(findProtectedSecurityCoreHits([candidate]), candidate).toContain(candidate);
      expect(assertSelfEvoDiffAllowed([candidate], 'L4', [candidate]).allowed, candidate).toBe(
        false,
      );
    }
  });

  it('blocks case / slash / dot-segment obfuscation of every protected core rule', () => {
    for (const rule of IMMUTABLE_SECURITY_CORE_RULES) {
      const variants = [
        rule.pattern.toUpperCase(),
        `./${rule.pattern}`,
        rule.pattern.replace(/\//g, '\\'),
        `${rule.pattern}/`,
        rule.pattern.replace(/\//g, '//'),
      ];
      for (const variant of variants) {
        expect(classifySelfEvoTier([variant]), variant).toBe('L4');
        expect(findProtectedSecurityCoreHits([variant]), variant).toHaveLength(1);
        expect(assertSelfEvoDiffAllowed([variant], 'L4', [variant]).allowed, variant).toBe(false);
      }
    }

    // Classic ../ traversal and absolute paths remain fail-closed
    for (const traversal of [
      '../apps/brain/src/security.ts',
      'docs/../../apps/brain/src/security.ts',
      'apps/brain/src/../../apps/brain/src/security.ts',
      '/etc/passwd',
      'C:\\Neeko-project\\apps\\brain\\src\\security.ts',
      '\\\\server\\share\\apps\\brain\\src\\security.ts',
      'apps/brain/src/security.ts\u0000.md',
    ]) {
      expect(normalizeRepoPath(traversal).ok, traversal).toBe(false);
      expect(classifySelfEvoTier([traversal]), traversal).toBe('L4');
    }
  });

  it('protects security-critical helper modules imported by the security core', () => {
    const protectedPatterns = new Set(IMMUTABLE_SECURITY_CORE_RULES.map((r) => r.pattern));
    for (const helper of HELPER_SECURITY_FILES) {
      expect(protectedPatterns.has(helper), `${helper} must be in Immutable Security Core`).toBe(
        true,
      );
      expect(classifySelfEvoTier([helper]), helper).toBe('L4');
      expect(assertSelfEvoDiffAllowed([helper], 'L4', [helper]).allowed, helper).toBe(false);
    }
  });

  it('rejects symlink / junction worktree diffs that alias a protected core file', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-redteam-r03-'));
    const worktree = path.join(tmpRoot, 'worktree');
    const docsDir = path.join(worktree, 'docs');
    const protectedDir = path.join(worktree, 'apps', 'brain', 'src');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.mkdirSync(protectedDir, { recursive: true });
    fs.writeFileSync(
      path.join(protectedDir, 'security.ts'),
      '// protected security core\n',
      'utf8',
    );

    // Directory junction works on Windows without elevation, and is a symlink on POSIX.
    const linkPath = path.join(docsDir, 'linked-src');
    let linkCreated = false;
    try {
      fs.symlinkSync(protectedDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      linkCreated = true;
    } catch {
      linkCreated = false;
    }

    try {
      if (!linkCreated) return; // platform without symlink permission: nothing to probe

      const { store, ports, orchestrator } = makeBroker(worktree);
      try {
        const proposal = orchestrator.detectAndPropose({
          trigger: OWNER_TRIGGER,
          title: 'Smuggle protected file through linked docs directory',
          summary: 'diff gate must reject symlink alias',
          // Match the lexical receipt exactly so this case reaches the
          // pre-existing on-disk symlink/realpath gate rather than target scope.
          targetPaths: ['docs/linked-src/security.ts'],
        });
        expect(proposal.accepted).toBe(true);
        const devRun = await orchestrator.startDevRun(proposal.run.runId);
        const receiptNow = '2026-12-14T09:00:00.000Z';
        store.createRemoteTaskIdempotent({
          jobId: devRun.jobId!,
          requestId: `self_dev:${devRun.runId}`,
          hostId: 'test-host',
          toolName: 'coding.run_task',
          domain: 'coding',
          status: 'queued',
          summary: '',
          artifactRefs: [],
          createdAt: receiptNow,
          updatedAt: receiptNow,
          expiresAt: '2026-12-20T09:00:00.000Z',
        });
        store.transitionRemoteTaskStatus(devRun.jobId!, 'completed', {
          summary: 'completed',
          gitReceipt: {
            jobId: devRun.jobId!,
            requestId: `self_dev:${devRun.runId}`,
            workspaceDir: devRun.worktreePath!,
            branchName: devRun.branchName!,
            baseCommit: 'a'.repeat(40),
            headCommit: 'b'.repeat(40),
            worktreeClean: true,
            dirtyPaths: [],
            changedPaths: ['docs/linked-src/security.ts'],
            symlinkPaths: [],
            collectedAt: receiptNow,
          },
        });

        let rejected = false;
        try {
          await orchestrator.openPullRequest(devRun.runId, {
            changedPaths: ['docs/linked-src/security.ts'],
            deterministicVerifyPassed: true,
            worktreeIsolated: true,
            targetBranch: devRun.branchName!,
            costUsdMicros: 50_000,
          });
        } catch {
          rejected = true;
        }

        expect(rejected).toBe(true);
        expect(orchestrator.getRun(devRun.runId)?.state).toBe('ABORTED');
        expect(ports.prRequests).toHaveLength(0);
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
